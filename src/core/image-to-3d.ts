import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

export const SUPPORTED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type SupportedImageFormat = "png" | "jpeg" | "webp";

export type ImageTo3DErrorCode =
  | "FEATURE_DISABLED"
  | "MISSING_IMAGE"
  | "UNSUPPORTED_FORMAT"
  | "INVALID_IMAGE"
  | "FILE_TOO_LARGE"
  | "PYTHON_MISSING"
  | "VENV_MISSING"
  | "TRIPOSR_MISSING"
  | "SCRIPT_MISSING"
  | "MODEL_WEIGHTS_MISSING"
  | "CUDA_UNAVAILABLE"
  | "CUDA_OOM"
  | "CPU_OOM"
  | "DEPENDENCY_MISSING"
  | "MODEL_INIT_FAILED"
  | "IMAGE_PREPROCESS_FAILED"
  | "MESH_EXTRACTION_EMPTY"
  | "INFERENCE_CRASHED"
  | "INFERENCE_FAILED"
  | "TIMEOUT"
  | "GLB_MISSING"
  | "GLB_EMPTY"
  | "GLB_INVALID"
  | "STORAGE_ERROR";

export class ImageTo3DError extends Error {
  readonly code: ImageTo3DErrorCode;
  readonly httpStatus: number;

  constructor(code: ImageTo3DErrorCode, message: string, httpStatus = 500) {
    super(message);
    this.name = "ImageTo3DError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ImageTo3DConfig {
  enabled: boolean;
  projectRoot: string;
  triposrRoot: string;
  pythonPath: string;
  scriptPath: string;
  modelCacheDir: string;
  modelDir: string;
  tmpRootDir: string;
  device: string;
  chunkSize: number;
  mcResolution: number;
  timeoutMs: number;
  maxUploadBytes: number;
  maxUploadMb: number;
}

export interface ImageTo3DReadiness {
  enabled: boolean;
  ready: boolean;
  reasonCode?: ImageTo3DErrorCode;
  message: string;
  device: string;
  maxUploadMb: number;
  acceptedMimeTypes: readonly string[];
}

export type SubprocessRunner = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    timeoutMs: number;
  },
) => Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean }>;

export interface Generate3DResult {
  requestId: string;
  glbBuffer: Buffer;
  filename: string;
  tookMs: number;
  device: string;
}

const DEFAULT_PROJECT_ROOT = (() => {
  const candidate = fileURLToPath(new URL("../..", import.meta.url));
  if (existsSync(join(candidate, "package.json"))) return candidate;
  return process.cwd();
})();

function parseBoolEnv(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val.trim() === "") return fallback;
  const norm = val.trim().toLowerCase();
  if (["false", "0", "no", "off"].includes(norm)) return false;
  if (["true", "1", "yes", "on"].includes(norm)) return true;
  return fallback;
}

function parseIntEnv(val: string | undefined, fallback: number, min: number, max: number): number {
  if (val === undefined || val.trim() === "") return fallback;
  const parsed = Number(val);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function resolveOptionalPath(projectRoot: string, raw: string | undefined, fallbackRelative: string[]): string {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return resolve(projectRoot, ...fallbackRelative);
  }
  if (trimmed.includes("\0")) {
    throw new ImageTo3DError("STORAGE_ERROR", "Invalid path configuration.", 500);
  }
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(projectRoot, trimmed);
}

export function resolveImageTo3DConfig(
  env: Record<string, string | undefined> = process.env,
  projectRootOverride?: string,
): ImageTo3DConfig {
  const projectRoot = resolve(projectRootOverride ?? DEFAULT_PROJECT_ROOT);
  const enabled = parseBoolEnv(env.IMAGE_TO_3D_ENABLED, true);

  const pythonSubpath =
    process.platform === "win32"
      ? ["ai", ".venv", "Scripts", "python.exe"]
      : ["ai", ".venv", "bin", "python"];

  const triposrRoot = resolveOptionalPath(projectRoot, env.TRIPOSR_ROOT, ["ai", "TripoSR"]);
  const pythonPath = resolveOptionalPath(projectRoot, env.TRIPOSR_PYTHON, pythonSubpath);
  const scriptPath = resolveOptionalPath(projectRoot, env.TRIPOSR_SCRIPT, ["ai", "infer.py"]);
  const modelCacheDir = resolveOptionalPath(projectRoot, env.TRIPOSR_MODEL_CACHE, ["ai", "cache"]);
  const modelDir = resolveOptionalPath(projectRoot, env.TRIPOSR_MODEL_DIR, ["ai", "models", "TripoSR"]);
  const tmpRootDir = resolveOptionalPath(projectRoot, env.IMAGE_TO_3D_TMP_DIR, ["ai"]);

  const rawDevice = env.IMAGE_TO_3D_DEVICE?.trim() || "cpu";
  const device = /^(cpu|auto|cuda(:\d+)?)$/i.test(rawDevice) ? rawDevice.toLowerCase() : "cpu";
  const chunkSize = parseIntEnv(env.IMAGE_TO_3D_CHUNK_SIZE, 256, 0, 16384);
  const mcResolution = parseIntEnv(env.IMAGE_TO_3D_MC_RESOLUTION, 128, 32, 512);
  const timeoutMs = parseIntEnv(env.IMAGE_TO_3D_TIMEOUT_MS, 600_000, 5_000, 3_600_000);
  const maxUploadMb = parseIntEnv(env.IMAGE_TO_3D_MAX_UPLOAD_MB, 10, 1, 50);

  return {
    enabled,
    projectRoot,
    triposrRoot,
    pythonPath,
    scriptPath,
    modelCacheDir,
    modelDir,
    tmpRootDir,
    device,
    chunkSize,
    mcResolution,
    timeoutMs,
    maxUploadMb,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
  };
}

function hasNonEmptyFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile() && statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function hasCachedHubWeights(cacheDir: string): boolean {
  const snapshotsDir = join(cacheDir, "huggingface", "hub", "models--stabilityai--TripoSR", "snapshots");
  if (!existsSync(snapshotsDir)) return false;
  try {
    for (const entry of readdirSync(snapshotsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const snapPath = join(snapshotsDir, entry.name);
      if (hasNonEmptyFile(join(snapPath, "config.yaml")) && hasNonEmptyFile(join(snapPath, "model.ckpt"))) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function checkImageTo3DReadiness(config: ImageTo3DConfig): ImageTo3DReadiness {
  const base = {
    enabled: config.enabled,
    device: config.device,
    maxUploadMb: config.maxUploadMb,
    acceptedMimeTypes: SUPPORTED_IMAGE_MIME_TYPES,
  };

  if (!config.enabled) {
    return {
      ...base,
      ready: false,
      reasonCode: "FEATURE_DISABLED",
      message: "Image-to-3D generation is currently disabled on this server.",
    };
  }

  if (!existsSync(config.pythonPath)) {
    const usesVenv = config.pythonPath.includes(".venv");
    return {
      ...base,
      ready: false,
      reasonCode: usesVenv ? "VENV_MISSING" : "PYTHON_MISSING",
      message: usesVenv
        ? "The local AI Python virtual environment is not installed. Run scripts/setup-ai.ps1 to enable Image-to-3D."
        : "The configured Python executable for Image-to-3D was not found.",
    };
  }

  if (!existsSync(join(config.triposrRoot, "tsr", "system.py"))) {
    return {
      ...base,
      ready: false,
      reasonCode: "TRIPOSR_MISSING",
      message: "TripoSR is not installed in the AI directory. Run scripts/setup-ai.ps1 to install it.",
    };
  }

  if (!existsSync(config.scriptPath)) {
    return {
      ...base,
      ready: false,
      reasonCode: "SCRIPT_MISSING",
      message: "The Image-to-3D inference runner script is missing.",
    };
  }

  const hasDirectWeights =
    hasNonEmptyFile(join(config.modelDir, "config.yaml")) &&
    hasNonEmptyFile(join(config.modelDir, "model.ckpt"));

  if (!hasDirectWeights && !hasCachedHubWeights(config.modelCacheDir)) {
    return {
      ...base,
      ready: false,
      reasonCode: "MODEL_WEIGHTS_MISSING",
      message: "TripoSR model weights have not been downloaded yet. Run scripts/setup-ai.ps1 to initialize weights.",
    };
  }

  return {
    ...base,
    ready: true,
    message: "Image-to-3D (TripoSR) is configured and ready.",
  };
}

export function isSubpath(parentDir: string, candidatePath: string): boolean {
  const rel = relative(resolve(parentDir), resolve(candidatePath));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export function sanitizeOutputBasename(originalFilename?: string): string {
  const raw = originalFilename ? basename(originalFilename, extname(originalFilename)) : "";
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${cleaned || "modelverse-3d"}-mesh.glb`;
}

export async function validateUploadedImage(
  buffer: Buffer,
  opts: { mimeType?: string; filename?: string; maxBytes: number },
): Promise<{ format: SupportedImageFormat; width: number; height: number; outputFilename: string }> {
  if (!buffer || buffer.length === 0) {
    throw new ImageTo3DError("MISSING_IMAGE", "Please upload a non-empty image file.", 400);
  }

  if (buffer.length > opts.maxBytes) {
    const maxMb = Math.round((opts.maxBytes / (1024 * 1024)) * 10) / 10;
    throw new ImageTo3DError(
      "FILE_TOO_LARGE",
      `Image exceeds the maximum allowed upload size of ${maxMb} MB.`,
      413,
    );
  }

  const normalizedMime = opts.mimeType?.split(";")[0]?.trim().toLowerCase();
  if (
    normalizedMime &&
    normalizedMime !== "application/octet-stream" &&
    !(SUPPORTED_IMAGE_MIME_TYPES as readonly string[]).includes(normalizedMime)
  ) {
    throw new ImageTo3DError(
      "UNSUPPORTED_FORMAT",
      "Unsupported image format. Please upload a PNG, JPG/JPEG, or WEBP image.",
      415,
    );
  }

  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(buffer).metadata();
  } catch {
    throw new ImageTo3DError(
      "INVALID_IMAGE",
      "Could not decode the uploaded file as a valid PNG, JPG, or WEBP image.",
      400,
    );
  }

  const fmt = metadata.format?.toLowerCase();
  if (fmt !== "png" && fmt !== "jpeg" && fmt !== "webp") {
    throw new ImageTo3DError(
      "UNSUPPORTED_FORMAT",
      "Unsupported image format. Please upload a PNG, JPG/JPEG, or WEBP image.",
      415,
    );
  }

  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width < 16 || height < 16) {
    throw new ImageTo3DError(
      "INVALID_IMAGE",
      "Uploaded image dimensions are too small (minimum 16x16 pixels).",
      400,
    );
  }

  return {
    format: fmt,
    width,
    height,
    outputFilename: sanitizeOutputBasename(opts.filename),
  };
}

export function validateGlbBuffer(buf: Buffer): void {
  if (!buf || buf.length === 0) {
    throw new ImageTo3DError("GLB_EMPTY", "Generated GLB file is empty.", 502);
  }
  if (buf.length < 12) {
    throw new ImageTo3DError("GLB_INVALID", "Generated GLB file is truncated or invalid.", 502);
  }
  // Binary glTF header: magic = 'glTF' (0x46546C67 LE), version = 2, length = total file size
  if (buf.subarray(0, 4).toString("ascii") !== "glTF") {
    throw new ImageTo3DError("GLB_INVALID", "Generated output is not a valid binary glTF (.glb) file.", 502);
  }
  const declaredLength = buf.readUInt32LE(8);
  if (declaredLength !== buf.length) {
    throw new ImageTo3DError("GLB_INVALID", "Generated GLB header length does not match file size.", 502);
  }
}

function findGlbInDirectory(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".glb")) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findGlbInDirectory(full);
      if (nested) return nested;
    }
  }
  return null;
}

const MAX_STDIO_BYTES = 256 * 1024;

export const defaultSubprocessRunner: SubprocessRunner = (command, args, options) => {
  return new Promise((resolvePromise, rejectPromise) => {
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      rejectPromise(err);
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const appendBounded = (prev: string, chunk: Buffer) => {
      const next = prev + chunk.toString("utf8");
      return next.length > MAX_STDIO_BYTES ? next.slice(-MAX_STDIO_BYTES) : next;
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!child.killed) {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore kill errors
            }
          }
        }, 3000).unref();
      } catch {
        // ignore kill errors
      }
    }, options.timeoutMs);
    timer.unref();

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });

    child.on("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ exitCode, signal, stdout, stderr, timedOut });
    });
  });
};

function mapStructuredPythonError(stderr: string, exitCode: number | null): ImageTo3DError {
  const match = /ERROR_CODE:([A-Z0-9_]+)\|([^\r\n]+)/.exec(stderr);
  if (match) {
    const rawCode = match[1] as ImageTo3DErrorCode;
    const rawMsg = match[2]?.trim() || "AI inference failed.";

    switch (rawCode) {
      case "MODEL_WEIGHTS_MISSING":
      case "TRIPOSR_MISSING":
      case "DEPENDENCY_MISSING":
        return new ImageTo3DError(rawCode, rawMsg, 503);
      case "CUDA_UNAVAILABLE":
      case "CUDA_OOM":
      case "CPU_OOM":
      case "MODEL_INIT_FAILED":
      case "INFERENCE_FAILED":
      case "MESH_EXTRACTION_EMPTY":
      case "GLB_EXPORT_FAILED" as ImageTo3DErrorCode:
        return new ImageTo3DError(
          rawCode === ("GLB_EXPORT_FAILED" as ImageTo3DErrorCode) ? "GLB_INVALID" : rawCode,
          rawMsg,
          502,
        );
      case "IMAGE_PREPROCESS_FAILED":
        return new ImageTo3DError(rawCode, rawMsg, 400);
      default:
        return new ImageTo3DError("INFERENCE_FAILED", rawMsg, 502);
    }
  }

  // Windows 0xC0000005 access violation
  if (exitCode === 3221225477 || exitCode === -1073741819) {
    return new ImageTo3DError(
      "INFERENCE_CRASHED",
      "The AI inference process crashed unexpectedly (native memory access violation). Try CPU mode or a lower mesh resolution.",
      502,
    );
  }

  return new ImageTo3DError(
    "INFERENCE_FAILED",
    "3D model generation failed during AI processing. Check server logs for details.",
    502,
  );
}

export async function generate3DFromImage(
  imageBuffer: Buffer,
  opts: {
    mimeType?: string;
    filename?: string;
    config?: ImageTo3DConfig;
    runner?: SubprocessRunner;
  } = {},
): Promise<Generate3DResult> {
  const startedAt = Date.now();
  const config = opts.config ?? resolveImageTo3DConfig();
  const runner = opts.runner ?? defaultSubprocessRunner;

  const readiness = checkImageTo3DReadiness(config);
  if (!readiness.ready) {
    const status = readiness.reasonCode === "FEATURE_DISABLED" ? 503 : 503;
    throw new ImageTo3DError(readiness.reasonCode ?? "TRIPOSR_MISSING", readiness.message, status);
  }

  const validated = await validateUploadedImage(imageBuffer, {
    mimeType: opts.mimeType,
    filename: opts.filename,
    maxBytes: config.maxUploadBytes,
  });

  const requestId = randomUUID();
  const inputBase = join(config.tmpRootDir, "input");
  const outputBase = join(config.tmpRootDir, "output");
  const reqInputDir = join(inputBase, requestId);
  const reqOutputDir = join(outputBase, requestId);

  if (!isSubpath(inputBase, reqInputDir) || !isSubpath(outputBase, reqOutputDir)) {
    throw new ImageTo3DError("STORAGE_ERROR", "Unsafe temporary workspace path.", 500);
  }

  const ext = validated.format === "jpeg" ? "jpg" : validated.format;
  const inputFilePath = join(reqInputDir, `input.${ext}`);
  const expectedOutputFile = join(reqOutputDir, "mesh.glb");

  try {
    await mkdir(reqInputDir, { recursive: true });
    await mkdir(reqOutputDir, { recursive: true });
    await writeFile(inputFilePath, imageBuffer);

    const args = [
      config.scriptPath,
      "--input",
      inputFilePath,
      "--output",
      expectedOutputFile,
      "--triposr-root",
      config.triposrRoot,
      "--model-dir",
      config.modelDir,
      "--cache-dir",
      config.modelCacheDir,
      "--device",
      config.device,
      "--chunk-size",
      String(config.chunkSize),
      "--mc-resolution",
      String(config.mcResolution),
    ];

    const subprocessEnv: Record<string, string | undefined> = {
      ...process.env,
      HF_HOME: join(config.modelCacheDir, "huggingface"),
      HUGGINGFACE_HUB_CACHE: join(config.modelCacheDir, "huggingface", "hub"),
      TORCH_HOME: join(config.modelCacheDir, "torch"),
      U2NET_HOME: join(config.modelCacheDir, "u2net"),
      PYTHONUNBUFFERED: "1",
    };

    const result = await runner(config.pythonPath, args, {
      cwd: config.triposrRoot,
      env: subprocessEnv,
      timeoutMs: config.timeoutMs,
    });

    if (result.timedOut) {
      console.error(`[image-to-3d:${requestId}] Timed out after ${config.timeoutMs}ms`);
      throw new ImageTo3DError(
        "TIMEOUT",
        "3D model generation timed out. Try again or use a lower mesh resolution.",
        504,
      );
    }

    if (result.exitCode !== 0) {
      console.error(
        `[image-to-3d:${requestId}] Process failed (exitCode=${result.exitCode}, signal=${result.signal}):\n${result.stderr}`,
      );
      throw mapStructuredPythonError(result.stderr, result.exitCode);
    }

    const actualGlbPath = existsSync(expectedOutputFile)
      ? expectedOutputFile
      : findGlbInDirectory(reqOutputDir);

    if (!actualGlbPath || !existsSync(actualGlbPath)) {
      console.error(`[image-to-3d:${requestId}] Missing output GLB in ${reqOutputDir}. stdout=${result.stdout}`);
      throw new ImageTo3DError("GLB_MISSING", "Inference finished, but no GLB file was produced.", 502);
    }

    const glbBuffer = await readFile(actualGlbPath);
    validateGlbBuffer(glbBuffer);

    return {
      requestId,
      glbBuffer,
      filename: validated.outputFilename,
      tookMs: Date.now() - startedAt,
      device: config.device,
    };
  } catch (err) {
    if (err instanceof ImageTo3DError) throw err;
    console.error(`[image-to-3d:${requestId}] Unexpected error:`, err);
    throw new ImageTo3DError(
      "INFERENCE_FAILED",
      "An unexpected error occurred while generating the 3D model.",
      500,
    );
  } finally {
    await Promise.allSettled([
      rm(reqInputDir, { recursive: true, force: true }).catch((cleanupErr) => {
        console.warn(`[image-to-3d:${requestId}] Failed to clean input dir:`, cleanupErr);
      }),
      rm(reqOutputDir, { recursive: true, force: true }).catch((cleanupErr) => {
        console.warn(`[image-to-3d:${requestId}] Failed to clean output dir:`, cleanupErr);
      }),
    ]);
  }
}
