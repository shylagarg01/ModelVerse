import { Hono } from "hono";
import {
  ImageTo3DError,
  checkImageTo3DReadiness,
  generate3DFromImage,
  resolveImageTo3DConfig,
  type ImageTo3DConfig,
  type SubprocessRunner,
} from "../core/image-to-3d.js";

export interface ImageTo3DRouterOptions {
  config?: ImageTo3DConfig;
  runner?: SubprocessRunner;
}

export function createImageTo3DRouter(opts: ImageTo3DRouterOptions = {}): Hono {
  const router = new Hono();

  const getConfig = () => opts.config ?? resolveImageTo3DConfig();

  router.get("/status", (c) => {
    const readiness = checkImageTo3DReadiness(getConfig());
    return c.json(readiness);
  });

  router.post("/generate", async (c) => {
    const config = getConfig();
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      return c.json(
        {
          error: "Expected multipart/form-data containing an image file.",
          code: "INVALID_CONTENT_TYPE",
        },
        400,
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await c.req.parseBody()) as Record<string, unknown>;
    } catch {
      return c.json(
        {
          error: "Could not parse uploaded form data.",
          code: "INVALID_FORM_DATA",
        },
        400,
      );
    }

    const file = body["image"] ?? body["file"];
    if (!file || typeof file !== "object" || !("arrayBuffer" in file)) {
      return c.json(
        {
          error: "Please upload an image in the 'image' form field.",
          code: "MISSING_IMAGE",
        },
        400,
      );
    }

    const uploaded = file as File;
    let buffer: Buffer;
    try {
      buffer = Buffer.from(await uploaded.arrayBuffer());
    } catch {
      return c.json(
        {
          error: "Failed to read the uploaded image bytes.",
          code: "INVALID_IMAGE",
        },
        400,
      );
    }

    try {
      const result = await generate3DFromImage(buffer, {
        mimeType: uploaded.type || undefined,
        filename: uploaded.name || undefined,
        config,
        runner: opts.runner,
      });

      return new Response(new Uint8Array(result.glbBuffer), {
        status: 200,
        headers: {
          "content-type": "model/gltf-binary",
          "content-length": String(result.glbBuffer.length),
          "content-disposition": `attachment; filename="${result.filename}"`,
          "x-request-id": result.requestId,
          "x-generation-ms": String(result.tookMs),
          "x-image-to-3d-device": result.device,
          "cache-control": "no-store",
        },
      });
    } catch (err) {
      if (err instanceof ImageTo3DError) {
        return c.json(
          {
            error: err.message,
            code: err.code,
          },
          err.httpStatus as 400 | 413 | 415 | 500 | 502 | 503 | 504,
        );
      }

      console.error("[image-to-3d] Unhandled route error:", err);
      return c.json(
        {
          error: "An unexpected error occurred while generating the 3D model.",
          code: "INFERENCE_FAILED",
        },
        500,
      );
    }
  });

  return router;
}
