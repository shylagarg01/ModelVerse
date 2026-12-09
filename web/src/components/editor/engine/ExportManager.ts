import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

export interface ExportResult {
  blob: Blob;
  filename: string;
  warnings: string[];
}

/**
 * Exports the customized 3D model to GLB while checking for unsupported
 * shader materials or empty geometry and preserving animations/hierarchy.
 */
export class ExportManager {
  async exportGLB(
    model: THREE.Group,
    modelName: string,
    animations: THREE.AnimationClip[] = []
  ): Promise<ExportResult> {
    const warnings: string[] = [];
    let meshCount = 0;

    model.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshCount++;
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (
            mat instanceof THREE.ShaderMaterial ||
            mat instanceof THREE.RawShaderMaterial
          ) {
            warnings.push(
              `Mesh "${mesh.name || "Unnamed"}" uses a custom shader material which cannot be exported natively to GLB. Convert it to PBR first if needed.`
            );
          }
        }
      }
    });

    if (meshCount === 0) {
      throw new Error("Cannot export an empty model with no meshes.");
    }

    const exporter = new GLTFExporter();
    const cleanName =
      modelName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "modelverse-asset";
    const filename = `${cleanName}-customized.glb`;

    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        model,
        (result) => {
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else {
            const json = JSON.stringify(result);
            resolve(new TextEncoder().encode(json).buffer);
          }
        },
        (error) => {
          reject(error instanceof Error ? error : new Error("Failed to export GLB."));
        },
        {
          binary: true,
          onlyVisible: false,
          animations,
        }
      );
    });

    return {
      blob: new Blob([buffer], { type: "model/gltf-binary" }),
      filename,
      warnings,
    };
  }

  triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}
