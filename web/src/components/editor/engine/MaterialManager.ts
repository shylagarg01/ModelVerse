import * as THREE from "three";
import type { MaterialPresetId } from "./types.js";

export type TextureSlotName = "map" | "normalMap" | "roughnessMap" | "metalnessMap";

export interface MaterialInspection {
  slotIndex: number;
  name: string;
  type: string;
  isPBR: boolean;
  isShader: boolean;
  color: string;
  roughness: number;
  metalness: number;
  opacity: number;
  transparent: boolean;
  emissive: string;
  emissiveIntensity: number;
  wireframe: boolean;
  flatShading: boolean;
  hasMap: boolean;
  hasNormalMap: boolean;
  hasRoughnessMap: boolean;
  hasMetalnessMap: boolean;
}

export interface MaterialPatch {
  color?: string;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  transparent?: boolean;
  emissive?: string;
  emissiveIntensity?: number;
  wireframe?: boolean;
  flatShading?: boolean;
}

export const MATERIAL_PRESETS: Record<
  MaterialPresetId,
  { label: string; patch: MaterialPatch }
> = {
  chrome: {
    label: "Chrome",
    patch: { color: "#e2e8f0", roughness: 0.08, metalness: 1.0, opacity: 1, transparent: false, emissive: "#000000", emissiveIntensity: 0 },
  },
  glass: {
    label: "Glass",
    patch: { color: "#dff5ff", roughness: 0.05, metalness: 0.1, opacity: 0.35, transparent: true, emissive: "#000000", emissiveIntensity: 0 },
  },
  matte: {
    label: "Matte",
    patch: { roughness: 0.92, metalness: 0.0, opacity: 1, transparent: false, emissive: "#000000", emissiveIntensity: 0 },
  },
  "glossy-metal": {
    label: "Glossy Metal",
    patch: { roughness: 0.2, metalness: 0.9, opacity: 1, transparent: false, emissive: "#000000", emissiveIntensity: 0 },
  },
  wood: {
    label: "Wood",
    patch: { color: "#8c5828", roughness: 0.78, metalness: 0.04, opacity: 1, transparent: false, emissive: "#000000", emissiveIntensity: 0 },
  },
  plastic: {
    label: "Plastic",
    patch: { roughness: 0.38, metalness: 0.05, opacity: 1, transparent: false, emissive: "#000000", emissiveIntensity: 0 },
  },
  neon: {
    label: "Neon",
    patch: { color: "#c5f467", roughness: 0.25, metalness: 0.1, emissive: "#c5f467", emissiveIntensity: 1.4, opacity: 1, transparent: false },
  },
};

/**
 * Inspects, edits, and safely converts Three.js materials while preserving
 * existing textures and handling multi-material meshes.
 */
export class MaterialManager {
  getMaterialsForObject(obj: THREE.Object3D): THREE.Material[] {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return [];
    return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  }

  inspectMaterial(mat: THREE.Material, slotIndex = 0): MaterialInspection {
    const anyMat = mat as unknown as Record<string, unknown>;
    const isPBR =
      mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshPhysicalMaterial;
    const isShader =
      mat instanceof THREE.ShaderMaterial || mat instanceof THREE.RawShaderMaterial;

    let color = "#547a24";
    if (anyMat.color instanceof THREE.Color) {
      color = `#${anyMat.color.getHexString()}`;
    }

    let emissive = "#000000";
    if (anyMat.emissive instanceof THREE.Color) {
      emissive = `#${anyMat.emissive.getHexString()}`;
    }

    return {
      slotIndex,
      name: mat.name || `Material ${slotIndex + 1}`,
      type: mat.type,
      isPBR,
      isShader,
      color,
      roughness: typeof anyMat.roughness === "number" ? anyMat.roughness : 0.5,
      metalness: typeof anyMat.metalness === "number" ? anyMat.metalness : 0.0,
      opacity: typeof mat.opacity === "number" ? mat.opacity : 1.0,
      transparent: Boolean(mat.transparent),
      emissive,
      emissiveIntensity:
        typeof anyMat.emissiveIntensity === "number" ? anyMat.emissiveIntensity : 1.0,
      wireframe: Boolean(anyMat.wireframe),
      flatShading: Boolean(anyMat.flatShading),
      hasMap: anyMat.map instanceof THREE.Texture,
      hasNormalMap: anyMat.normalMap instanceof THREE.Texture,
      hasRoughnessMap: anyMat.roughnessMap instanceof THREE.Texture,
      hasMetalnessMap: anyMat.metalnessMap instanceof THREE.Texture,
    };
  }

  applyPatch(mat: THREE.Material, patch: MaterialPatch): void {
    const anyMat = mat as unknown as Record<string, unknown>;

    if (patch.color !== undefined && anyMat.color instanceof THREE.Color) {
      anyMat.color.set(patch.color);
    }
    if (patch.roughness !== undefined && "roughness" in anyMat) {
      anyMat.roughness = patch.roughness;
    }
    if (patch.metalness !== undefined && "metalness" in anyMat) {
      anyMat.metalness = patch.metalness;
    }
    if (patch.opacity !== undefined) {
      mat.opacity = patch.opacity;
      if (patch.opacity < 1) {
        mat.transparent = true;
      }
    }
    if (patch.transparent !== undefined) {
      mat.transparent = patch.transparent;
    }
    if (patch.emissive !== undefined && anyMat.emissive instanceof THREE.Color) {
      anyMat.emissive.set(patch.emissive);
    }
    if (patch.emissiveIntensity !== undefined && "emissiveIntensity" in anyMat) {
      anyMat.emissiveIntensity = patch.emissiveIntensity;
    }
    if (patch.wireframe !== undefined && "wireframe" in anyMat) {
      anyMat.wireframe = patch.wireframe;
    }
    if (patch.flatShading !== undefined && "flatShading" in anyMat) {
      anyMat.flatShading = patch.flatShading;
    }

    mat.needsUpdate = true;
  }

  /**
   * Applies a material patch to all meshes inside `target` (or a single mesh/slot).
   */
  applyPatchToTarget(
    target: THREE.Object3D,
    patch: MaterialPatch,
    slotIndex?: number
  ): void {
    target.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mats = this.getMaterialsForObject(child);
        mats.forEach((mat, idx) => {
          if (slotIndex === undefined || slotIndex === idx) {
            this.applyPatch(mat, patch);
          }
        });
      }
    });
  }

  /**
   * Converts a non-PBR material (Basic, Phong, Lambert, Shader) into an editable
   * MeshStandardMaterial while preserving color, opacity, and compatible texture maps.
   */
  convertToPBR(mesh: THREE.Mesh, slotIndex = 0): THREE.MeshStandardMaterial | null {
    const mats = this.getMaterialsForObject(mesh);
    const oldMat = mats[slotIndex];
    if (!oldMat) return null;
    if (oldMat instanceof THREE.MeshStandardMaterial) return oldMat;

    const anyOld = oldMat as unknown as Record<string, unknown>;
    const nextMat = new THREE.MeshStandardMaterial({
      name: oldMat.name ? `${oldMat.name} (PBR)` : "Converted PBR",
      color: anyOld.color instanceof THREE.Color ? anyOld.color.clone() : new THREE.Color("#cccccc"),
      map: anyOld.map instanceof THREE.Texture ? anyOld.map : null,
      normalMap: anyOld.normalMap instanceof THREE.Texture ? anyOld.normalMap : null,
      emissive:
        anyOld.emissive instanceof THREE.Color ? anyOld.emissive.clone() : new THREE.Color("#000000"),
      emissiveMap: anyOld.emissiveMap instanceof THREE.Texture ? anyOld.emissiveMap : null,
      roughness: 0.5,
      metalness: 0.1,
      opacity: oldMat.opacity ?? 1,
      transparent: oldMat.transparent ?? false,
      side: oldMat.side,
      wireframe: Boolean(anyOld.wireframe),
    });

    if (Array.isArray(mesh.material)) {
      const updated = [...mesh.material];
      updated[slotIndex] = nextMat;
      mesh.material = updated;
    } else {
      mesh.material = nextMat;
    }

    return nextMat;
  }

  /**
   * Loads a user-uploaded image File as a Three.js Texture and assigns it to the given slot.
   */
  async loadTextureFromFile(file: File, isColorData: boolean): Promise<THREE.Texture> {
    const url = URL.createObjectURL(file);
    try {
      const loader = new THREE.TextureLoader();
      const texture = await loader.loadAsync(url);
      texture.colorSpace = isColorData ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.needsUpdate = true;
      return texture;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  assignTexture(
    mat: THREE.Material,
    slot: TextureSlotName,
    texture: THREE.Texture | null
  ): void {
    const anyMat = mat as unknown as Record<string, unknown>;
    if (!(slot in mat)) return;
    const prev = anyMat[slot];
    if (prev instanceof THREE.Texture && prev !== texture) {
      prev.dispose();
    }
    anyMat[slot] = texture;
    if (slot === "map" && texture && anyMat.color instanceof THREE.Color) {
      // Ensure texture isn't overly darkened if base color was dark
    }
    mat.needsUpdate = true;
  }
}
