import * as THREE from "three";

const TEXTURE_SLOTS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "bumpMap",
  "displacementMap",
  "alphaMap",
  "envMap",
  "lightMap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
  "specularMap",
] as const;

/**
 * Safely tracks and disposes Three.js GPU resources (geometries, materials, textures)
 * while respecting shared references still used elsewhere in the active scene.
 */
export class ResourceManager {
  /**
   * Collects all geometries, materials, and textures currently referenced inside a root object.
   */
  private collectResources(root: THREE.Object3D): {
    geometries: Set<THREE.BufferGeometry>;
    materials: Set<THREE.Material>;
    textures: Set<THREE.Texture>;
  } {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && mesh.geometry instanceof THREE.BufferGeometry) {
        geometries.add(mesh.geometry);
      }
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (mat instanceof THREE.Material) {
            materials.add(mat);
            const record = mat as unknown as Record<string, unknown>;
            for (const slot of TEXTURE_SLOTS) {
              const tex = record[slot];
              if (tex instanceof THREE.Texture) {
                textures.add(tex);
              }
            }
          }
        }
      }
    });

    return { geometries, materials, textures };
  }

  /**
   * Disposes all GPU resources in `target` that are NOT still referenced in `activeScene`
   * (after `target` has been removed from `activeScene`).
   */
  disposeObjectTree(target: THREE.Object3D, activeScene?: THREE.Scene | null): {
    geometriesDisposed: number;
    materialsDisposed: number;
    texturesDisposed: number;
  } {
    const targetRes = this.collectResources(target);
    const activeRes = activeScene
      ? this.collectResources(activeScene)
      : {
          geometries: new Set<THREE.BufferGeometry>(),
          materials: new Set<THREE.Material>(),
          textures: new Set<THREE.Texture>(),
        };

    let texturesDisposed = 0;
    for (const tex of targetRes.textures) {
      if (!activeRes.textures.has(tex)) {
        tex.dispose();
        texturesDisposed++;
      }
    }

    let materialsDisposed = 0;
    for (const mat of targetRes.materials) {
      if (!activeRes.materials.has(mat)) {
        mat.dispose();
        materialsDisposed++;
      }
    }

    let geometriesDisposed = 0;
    for (const geom of targetRes.geometries) {
      if (!activeRes.geometries.has(geom)) {
        geom.dispose();
        geometriesDisposed++;
      }
    }

    return { geometriesDisposed, materialsDisposed, texturesDisposed };
  }

  /**
   * Disposes a single material and its textures if no longer referenced in the scene.
   */
  disposeMaterialIfUnused(material: THREE.Material, activeScene?: THREE.Scene | null): void {
    const activeRes = activeScene
      ? this.collectResources(activeScene)
      : {
          geometries: new Set<THREE.BufferGeometry>(),
          materials: new Set<THREE.Material>(),
          textures: new Set<THREE.Texture>(),
        };

    if (activeRes.materials.has(material)) return;

    const record = material as unknown as Record<string, unknown>;
    for (const slot of TEXTURE_SLOTS) {
      const tex = record[slot];
      if (tex instanceof THREE.Texture && !activeRes.textures.has(tex)) {
        tex.dispose();
      }
    }
    material.dispose();
  }
}
