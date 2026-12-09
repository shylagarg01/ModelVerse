import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";

export const imageTo3dRouter = new Hono();

const TRIPOSR_ROOT =
  process.env.TRIPOSR_ROOT ?? "E:\\ModelVerseAI\\TripoSR";

const TRIPOSR_PYTHON =
  process.env.TRIPOSR_PYTHON ??
  "E:\\ModelVerseAI\\.venv\\Scripts\\python.exe";
  const HF_HOME = "E:\\ModelVerseAI\\huggingface_cache";
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const TIMEOUT_MS = 10 * 60 * 1000;

const extensions: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};

imageTo3dRouter.post("/generate", async (c) => {
  let workDir: string | undefined;

  try {
    const form = await c.req.formData();
    const image = form.get("image");

    if (!(image instanceof File)) {
      return c.json({ error: "Upload an image using the 'image' field." }, 400);
    }

    const extension = extensions[image.type];

    if (!extension) {
      return c.json(
        { error: "Supported image formats are PNG, JPEG and WEBP." },
        400,
      );
    }

    if (image.size === 0 || image.size > MAX_IMAGE_SIZE) {
      return c.json({ error: "Image must be between 1 byte and 10 MB." }, 400);
    }

    workDir = await mkdtemp(path.join(tmpdir(), "modelverse-image3d-"));

    const inputPath = path.join(workDir, `input${extension}`);
    const outputDir = path.join(workDir, "output");

    await mkdir(outputDir, { recursive: true });
    await writeFile(inputPath, Buffer.from(await image.arrayBuffer()));

    const args = [
      "-u",
      path.join(TRIPOSR_ROOT, "run.py"),
      inputPath,
      "--device",
      "cpu",
      "--chunk-size",
      "512",
      "--mc-resolution",
      "128",
      "--model-save-format",
      "glb",
      "--output-dir",
      outputDir,
    ];

    await new Promise<void>((resolve, reject) => {
      const child = spawn(TRIPOSR_PYTHON, args, {
        cwd: TRIPOSR_ROOT,
        windowsHide: true,
        shell: false,
        env: {
          ...process.env,
          HF_HOME,
        },
      });

      let stderr = "";
      let stdout = "";
      let settled = false;

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };

      const timer = setTimeout(() => {
        child.kill();
        finish(new Error("Image-to-3D generation timed out after 10 minutes."));
      }, TIMEOUT_MS);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout = (stdout + chunk.toString()).slice(-12000);
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-12000);
      });

      child.on("error", (error) => finish(error));

      child.on("close", (code) => {
        if (code === 0) {
          finish();
        } else {
          finish(
            new Error(
              `TripoSR exited with code ${code}. ${stderr || stdout || "No process output."}`,
            ),
          );
        }
      });
    });

    const modelPath = path.join(outputDir, "0", "mesh.glb");
    const model = await readFile(modelPath);

    return new Response(new Uint8Array(model), {
      status: 200,
      headers: {
        "Content-Type": "model/gltf-binary",
        "Content-Disposition": 'attachment; filename="generated-model.glb"',
        "Content-Length": String(model.length),
      },
    });
  } catch (error) {
    console.error("[image-to-3d]", error);
    return c.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Image-to-3D generation failed.",
      },
      500,
    );
  } finally {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
});
