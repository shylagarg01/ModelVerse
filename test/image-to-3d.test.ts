import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import {
  ImageTo3DError,
  checkImageTo3DReadiness,
  generate3DFromImage,
  resolveImageTo3DConfig,
  sanitizeOutputBasename,
  validateGlbBuffer,
  validateUploadedImage,
  type ImageTo3DConfig,
  type SubprocessRunner,
} from "../src/core/image-to-3d.js";
import { AssetService } from "../src/core/service.js";
import { fakeProvider } from "./fakes.js";

function createMinimalValidGlb(): Buffer {
  const jsonText = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "TestMesh" }],
  });
  const padLen = (4 - (Buffer.byteLength(jsonText) % 4)) % 4;
  const jsonBuf = Buffer.from(jsonText + " ".repeat(padLen), "utf8");
  const totalLen = 12 + 8 + jsonBuf.length;

  const out = Buffer.alloc(totalLen);
  out.write("glTF", 0, "ascii");
  out.writeUInt32LE(2, 4); // version 2
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON chunk type
  jsonBuf.copy(out, 20);
  return out;
}

async function createSamplePng(width = 64, height = 64): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 84, g: 122, b: 36 },
    },
  })
    .png()
    .toBuffer();
}

const tempDirs: string[] = [];

function makeSandboxProject(opts: { withPython?: boolean; withTripoSr?: boolean; withScript?: boolean; withWeights?: boolean } = {}): {
  root: string;
  config: ImageTo3DConfig;
} {
  const root = mkdtempSync(join(tmpdir(), "mv-i23d-"));
  tempDirs.push(root);

  const pythonPath = join(
    root,
    "ai",
    ".venv",
    process.platform === "win32" ? "Scripts" : "bin",
    process.platform === "win32" ? "python.exe" : "python",
  );
  const triposrRoot = join(root, "ai", "TripoSR");
  const scriptPath = join(root, "ai", "infer.py");
  const modelDir = join(root, "ai", "models", "TripoSR");

  if (opts.withPython) {
    mkdirSync(join(pythonPath, ".."), { recursive: true });
    writeFileSync(pythonPath, "stub");
  }
  if (opts.withTripoSr) {
    mkdirSync(join(triposrRoot, "tsr"), { recursive: true });
    writeFileSync(join(triposrRoot, "tsr", "system.py"), "# stub");
  }
  if (opts.withScript) {
    mkdirSync(join(root, "ai"), { recursive: true });
    writeFileSync(scriptPath, "# stub");
  }
  if (opts.withWeights) {
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(join(modelDir, "config.yaml"), "cond_image_size: 512\n");
    writeFileSync(join(modelDir, "model.ckpt"), "weights");
  }

  const config = resolveImageTo3DConfig(
    {
      IMAGE_TO_3D_ENABLED: "true",
      IMAGE_TO_3D_DEVICE: "cpu",
      IMAGE_TO_3D_CHUNK_SIZE: "256",
      IMAGE_TO_3D_MC_RESOLUTION: "128",
      IMAGE_TO_3D_MAX_UPLOAD_MB: "10",
    },
    root,
  );
  return { root, config };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Image-to-3D configuration, validation, and API", () => {
  it("resolves portable project-relative paths without hardcoded user drives", () => {
    const { root, config } = makeSandboxProject();
    expect(config.projectRoot).toBe(root);
    expect(config.triposrRoot).toBe(join(root, "ai", "TripoSR"));
    expect(config.scriptPath).toBe(join(root, "ai", "infer.py"));
    expect(config.modelCacheDir).toBe(join(root, "ai", "cache"));
    expect(config.device).toBe("cpu");
  });

  it("reports missing setup components gracefully without crashing the app", async () => {
    const { config } = makeSandboxProject({ withPython: false });
    const readiness = checkImageTo3DReadiness(config);
    expect(readiness.ready).toBe(false);
    expect(readiness.reasonCode).toBe("VENV_MISSING");
    expect(readiness.message).not.toContain(config.projectRoot);

    const app = createApp(new AssetService({ providers: [fakeProvider] }), {
      imageTo3DConfig: config,
    });

    const healthRes = await app.request("/health");
    expect(healthRes.status).toBe(200);

    const statusRes = await app.request("/v1/image-to-3d/status");
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { ready: boolean; reasonCode: string };
    expect(statusJson.ready).toBe(false);
    expect(statusJson.reasonCode).toBe("VENV_MISSING");
  });

  it("detects missing TripoSR weights", () => {
    const { config } = makeSandboxProject({
      withPython: true,
      withTripoSr: true,
      withScript: true,
      withWeights: false,
    });
    const readiness = checkImageTo3DReadiness(config);
    expect(readiness.ready).toBe(false);
    expect(readiness.reasonCode).toBe("MODEL_WEIGHTS_MISSING");
  });

  it("validates image format, size, and sanitizes filenames", async () => {
    const png = await createSamplePng();
    const ok = await validateUploadedImage(png, {
      mimeType: "image/png",
      filename: "../../My Chair!!.png",
      maxBytes: 1024 * 1024,
    });
    expect(ok.format).toBe("png");
    expect(ok.outputFilename).toBe("my-chair-mesh.glb");
    expect(sanitizeOutputBasename("..\\..\\evil.webp")).toBe("evil-mesh.glb");

    await expect(
      validateUploadedImage(Buffer.from("not an image"), {
        mimeType: "image/png",
        filename: "fake.png",
        maxBytes: 1024 * 1024,
      }),
    ).rejects.toMatchObject({ code: "INVALID_IMAGE", httpStatus: 400 });

    await expect(
      validateUploadedImage(png, {
        mimeType: "image/gif",
        filename: "anim.gif",
        maxBytes: 1024 * 1024,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT", httpStatus: 415 });

    await expect(
      validateUploadedImage(png, {
        mimeType: "image/png",
        filename: "big.png",
        maxBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE", httpStatus: 413 });
  });

  it("validates binary GLB header and rejects empty/corrupted buffers", () => {
    const valid = createMinimalValidGlb();
    expect(() => validateGlbBuffer(valid)).not.toThrow();

    expect(() => validateGlbBuffer(Buffer.alloc(0))).toThrow(ImageTo3DError);
    expect(() => validateGlbBuffer(Buffer.from("NOT_A_GLB_FILE"))).toThrow(ImageTo3DError);
  });

  it("executes subprocess with per-request dirs, returns valid GLB, and cleans temp files", async () => {
    const { root, config } = makeSandboxProject({
      withPython: true,
      withTripoSr: true,
      withScript: true,
      withWeights: true,
    });
    const png = await createSamplePng();
    const validGlb = createMinimalValidGlb();

    let capturedInputArg = "";
    let capturedOutputArg = "";

    const fakeRunner: SubprocessRunner = async (_cmd, args) => {
      const inIdx = args.indexOf("--input");
      const outIdx = args.indexOf("--output");
      capturedInputArg = args[inIdx + 1]!;
      capturedOutputArg = args[outIdx + 1]!;
      expect(existsSync(capturedInputArg)).toBe(true);
      writeFileSync(capturedOutputArg, validGlb);
      return { exitCode: 0, signal: null, stdout: "STAGE:completed\n", stderr: "", timedOut: false };
    };

    const app = createApp(new AssetService({ providers: [fakeProvider] }), {
      imageTo3DConfig: config,
      imageTo3DRunner: fakeRunner,
    });

    const form = new FormData();
    form.append("image", new File([new Uint8Array(png)], "chair.png", { type: "image/png" }));
    const res = await app.request("/v1/image-to-3d/generate", {
      method: "POST",
      body: form,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("model/gltf-binary");
    expect(res.headers.get("content-disposition")).toContain("chair-mesh.glb");

    const returned = Buffer.from(await res.arrayBuffer());
    expect(returned.equals(validGlb)).toBe(true);

    // Temp input and output request directories must be cleaned up
    expect(existsSync(capturedInputArg)).toBe(false);
    expect(existsSync(capturedOutputArg)).toBe(false);
    expect(readdirSync(join(root, "ai", "input"))).toHaveLength(0);
    expect(readdirSync(join(root, "ai", "output"))).toHaveLength(0);
  });

  it("handles subprocess timeouts, Windows access violation crashes, and cleans temp dirs", async () => {
    const { root, config } = makeSandboxProject({
      withPython: true,
      withTripoSr: true,
      withScript: true,
      withWeights: true,
    });
    const png = await createSamplePng();

    const timeoutRunner: SubprocessRunner = async () => ({
      exitCode: null,
      signal: "SIGTERM",
      stdout: "",
      stderr: "",
      timedOut: true,
    });

    await expect(
      generate3DFromImage(png, { mimeType: "image/png", filename: "a.png", config, runner: timeoutRunner }),
    ).rejects.toMatchObject({ code: "TIMEOUT", httpStatus: 504 });
    expect(readdirSync(join(root, "ai", "input"))).toHaveLength(0);
    expect(readdirSync(join(root, "ai", "output"))).toHaveLength(0);

    const crashRunner: SubprocessRunner = async () => ({
      exitCode: 3221225477,
      signal: null,
      stdout: "",
      stderr: "",
      timedOut: false,
    });

    await expect(
      generate3DFromImage(png, { mimeType: "image/png", filename: "a.png", config, runner: crashRunner }),
    ).rejects.toMatchObject({ code: "INFERENCE_CRASHED", httpStatus: 502 });
    expect(readdirSync(join(root, "ai", "input"))).toHaveLength(0);
    expect(readdirSync(join(root, "ai", "output"))).toHaveLength(0);
  });

  it("rejects missing upload fields with 400", async () => {
    const { config } = makeSandboxProject({
      withPython: true,
      withTripoSr: true,
      withScript: true,
      withWeights: true,
    });
    const app = createApp(new AssetService({ providers: [fakeProvider] }), {
      imageTo3DConfig: config,
    });

    const form = new FormData();
    form.append("other", "value");
    const res = await app.request("/v1/image-to-3d/generate", {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(400);
  });
});
