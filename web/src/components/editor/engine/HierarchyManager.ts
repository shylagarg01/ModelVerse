import * as THREE from "three";
import type { HierarchyNode } from "./types.js";

/**
 * Builds and manipulates the scene-graph hierarchy tree (rename, visibility,
 * lock, duplicate, delete) without flattening imported groups.
 */
export class HierarchyManager {
  buildTree(root: THREE.Object3D | null): HierarchyNode[] {
    if (!root) return [];
    return root.children.map((child, index) => this.nodeFromObject(child, index));
  }

  private nodeFromObject(obj: THREE.Object3D, index: number): HierarchyNode {
    let type: HierarchyNode["type"] = "Object3D";
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      type = "SkinnedMesh";
    } else if ((obj as THREE.Mesh).isMesh) {
      type = "Mesh";
    } else if ((obj as THREE.Group).isGroup) {
      type = "Group";
    } else if ((obj as THREE.Light).isLight) {
      type = "Light";
    }

    let triangleCount = 0;
    if ((obj as THREE.Mesh).isMesh) {
      const geom = (obj as THREE.Mesh).geometry;
      if (geom) {
        if (geom.index) {
          triangleCount = Math.round(geom.index.count / 3);
        } else if (geom.attributes?.position) {
          triangleCount = Math.round(geom.attributes.position.count / 3);
        }
      }
    }

    const fallbackName =
      type === "Group" ? `Group ${index + 1}` : type === "Mesh" ? `Mesh ${index + 1}` : `Node ${index + 1}`;

    return {
      uuid: obj.uuid,
      name: obj.name?.trim() || fallbackName,
      type,
      visible: obj.visible,
      locked: Boolean(obj.userData?.locked),
      triangleCount,
      children: obj.children.map((c, idx) => this.nodeFromObject(c, idx)),
    };
  }

  findObject(root: THREE.Object3D | null, uuid: string): THREE.Object3D | null {
    if (!root) return null;
    if (root.uuid === uuid) return root;
    return root.getObjectByProperty("uuid", uuid) ?? null;
  }

  /**
   * Clones an object (sharing geometry safely, cloning materials so edits stay independent)
   * and offsets it slightly so the duplicate is immediately visible.
   */
  cloneObject(source: THREE.Object3D): THREE.Object3D {
    const clone = source.clone(true);
    clone.name = `${source.name || "Object"} Copy`;
    clone.position.x += 0.35;
    clone.position.z += 0.35;

    clone.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (mesh.material) {
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((m) => m.clone());
          } else {
            mesh.material = mesh.material.clone();
          }
        }
      }
    });

    return clone;
  }
}
