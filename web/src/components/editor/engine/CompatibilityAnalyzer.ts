import * as THREE from "three";
import type { CompatibilityReport, FeatureSupportLevel } from "./types.js";

const TEXTURE_KEYS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "bumpMap",
  "alphaMap",
] as const;

/**
 * Inspects a loaded Three.js model and produces an honest, beginner-friendly
 * compatibility and resource report.
 */
export class CompatibilityAnalyzer {
  analyze(
    root: THREE.Object3D,
    format: string,
    animations: THREE.AnimationClip[] = []
  ): CompatibilityReport {
    let meshCount = 0;
    let groupCount = 0;
    let triangleCount = 0;
    let vertexCount = 0;
    let hasSkinning = false;
    let hasMorphTargets = false;
    let invalidGeometryCount = 0;
    let geometryBytes = 0;

    const materials = new Set<THREE.Material>();
    const materialTypes = new Set<string>();
    const textures = new Set<THREE.Texture>();
    const warnings: string[] = [];
    const notes: string[] = [];

    root.traverse((obj) => {
      if ((obj as THREE.Group).isGroup && obj !== root) {
        groupCount++;
      }

      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
        hasSkinning = true;
      }

      if ((obj as THREE.Mesh).isMesh) {
        meshCount++;
        const mesh = obj as THREE.Mesh;
        const geom = mesh.geometry;

        if (!geom || !geom.attributes?.position || geom.attributes.position.count === 0) {
          invalidGeometryCount++;
        } else {
          const pos = geom.attributes.position;
          vertexCount += pos.count;

          if (geom.index) {
            triangleCount += Math.round(geom.index.count / 3);
            geometryBytes += geom.index.array.byteLength;
          } else {
            triangleCount += Math.round(pos.count / 3);
          }

          for (const attr of Object.values(geom.attributes)) {
            if (attr && "array" in attr && attr.array) {
              geometryBytes += (attr.array as ArrayBufferView).byteLength;
            }
          }

          if (geom.morphAttributes && Object.keys(geom.morphAttributes).length > 0) {
            hasMorphTargets = true;
          }
        }

        if (mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (mat instanceof THREE.Material) {
              materials.add(mat);
              materialTypes.add(mat.type);
              const rec = mat as unknown as Record<string, unknown>;
              for (const key of TEXTURE_KEYS) {
                const tex = rec[key];
                if (tex instanceof THREE.Texture) {
                  textures.add(tex);
                }
              }
            }
          }
        }
      }
    });

    // Estimate texture memory roughly (RGBA 4 bytes per pixel + mipmaps ~1.33x)
    let textureBytes = 0;
    for (const tex of textures) {
      const img = tex.image as { width?: number; height?: number } | undefined;
      if (img && typeof img.width === "number" && typeof img.height === "number") {
        textureBytes += img.width * img.height * 4 * 1.33;
      } else {
        textureBytes += 512 * 512 * 4; // conservative fallback estimate
      }
    }

    const estimatedMemoryMB = Math.max(
      1,
      Math.round(((geometryBytes + textureBytes) / (1024 * 1024)) * 10) / 10
    );

    const complexity: CompatibilityReport["complexity"] =
      triangleCount < 25_000
        ? "Low"
        : triangleCount < 150_000
          ? "Medium"
          : triangleCount < 500_000
            ? "High"
            : "Very High";

    const hasPBR =
      materialTypes.has("MeshStandardMaterial") || materialTypes.has("MeshPhysicalMaterial");
    const hasCustomShader = materialTypes.has("ShaderMaterial") || materialTypes.has("RawShaderMaterial");
    const hasNonPBR =
      materialTypes.has("MeshBasicMaterial") ||
      materialTypes.has("MeshPhongMaterial") ||
      materialTypes.has("MeshLambertMaterial");

    let geometryStatus: FeatureSupportLevel = "Supported";
    if (meshCount === 0) {
      geometryStatus = "Unsupported";
      warnings.push("No renderable meshes were found in this file.");
    } else if (invalidGeometryCount > 0) {
      geometryStatus = "Partially supported";
      warnings.push(`${invalidGeometryCount} mesh(es) have empty or missing vertex positions.`);
    }

    const individualMeshSelection: FeatureSupportLevel =
      meshCount > 1 ? "Supported" : meshCount === 1 ? "Limited" : "Unsupported";
    if (meshCount === 1) {
      notes.push("This model contains a single combined mesh, so sub-parts cannot be selected separately.");
    }

    let materialEditing: FeatureSupportLevel = "Supported";
    if (hasCustomShader) {
      materialEditing = "Partially supported";
      warnings.push(
        "Custom shader materials cannot be edited directly. You can convert them to standard PBR materials, which may lose custom shader effects."
      );
    } else if (hasNonPBR && !hasPBR) {
      materialEditing = "Partially supported";
      notes.push(
        "This model uses legacy (Basic/Phong/Lambert) materials. Convert to PBR in the Material tab for roughness and metalness controls."
      );
    }

    const textureEditing: FeatureSupportLevel =
      textures.size > 0 ? "Supported" : "Partially supported";
    if (textures.size === 0) {
      notes.push("No embedded textures found; you can upload custom texture maps in the Material tab.");
    }

    let geometryEditing: FeatureSupportLevel = "Supported";
    if (hasSkinning || hasMorphTargets) {
      geometryEditing = "Limited";
      warnings.push(
        "This model uses skeletal skinning or morph targets. Destructive geometry edits (like simplification) are disabled to avoid breaking rigging."
      );
    } else if (triangleCount > 250_000) {
      geometryEditing = "Supported with limitations" as unknown as FeatureSupportLevel;
      // Keep strict union type:
      geometryEditing = "Partially supported";
      warnings.push(
        "High polygon count detected. Geometry operations may take a few seconds on laptop CPUs."
      );
    }

    if (animations.length > 0) {
      notes.push(`${animations.length} animation clip(s) detected and preserved for GLB export.`);
    }

    if (complexity === "High" || complexity === "Very High") {
      notes.push(
        `High triangle count (${triangleCount.toLocaleString()}). Consider using Economy or Balanced quality mode on laptops.`
      );
    }

    return {
      format: format.toUpperCase(),
      geometryStatus,
      individualMeshSelection,
      materialEditing,
      textureEditing,
      geometryEditing,
      meshCount,
      groupCount,
      materialCount: materials.size,
      materialTypes: Array.from(materialTypes),
      textureCount: textures.size,
      hasAnimations: animations.length > 0,
      animationCount: animations.length,
      hasSkinning,
      hasMorphTargets,
      triangleCount,
      vertexCount,
      complexity,
      estimatedMemoryMB,
      warnings,
      notes,
    };
  }
}
