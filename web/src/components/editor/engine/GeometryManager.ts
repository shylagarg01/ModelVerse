import * as THREE from "three";
import { SimplifyModifier } from "three/examples/jsm/modifiers/SimplifyModifier.js";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { SimplifyWorkerRequest, SimplifyWorkerResponse } from "../workers/mesh.worker";

/**
 * Provides safe, stage-1 geometry operations (recalculate normals, flip normals,
 * center geometry, vertex welding, mesh merging, and Web Worker simplification).
 */
export class GeometryManager {
  private worker: Worker | null = null;
  private pendingJobs = new Map<
    string,
    { resolve: (res: SimplifyWorkerResponse) => void; reject: (err: Error) => void }
  >();

  private isSkinnedOrMorphed(mesh: THREE.Mesh): boolean {
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) return true;
    const geom = mesh.geometry;
    return Boolean(geom?.morphAttributes && Object.keys(geom.morphAttributes).length > 0);
  }

  recalculateNormals(mesh: THREE.Mesh): void {
    if (!mesh.geometry) return;
    mesh.geometry.computeVertexNormals();
    if (mesh.geometry.attributes.normal) {
      mesh.geometry.attributes.normal.needsUpdate = true;
    }
  }

  flipNormals(mesh: THREE.Mesh): void {
    const geom = mesh.geometry;
    if (!geom) return;

    if (geom.index) {
      const idx = geom.index.array;
      for (let i = 0; i < idx.length; i += 3) {
        const tmp = idx[i + 1]!;
        (idx as Uint16Array | Uint32Array)[i + 1] = idx[i + 2]!;
        (idx as Uint16Array | Uint32Array)[i + 2] = tmp;
      }
      geom.index.needsUpdate = true;
    } else if (geom.attributes.position) {
      const pos = geom.attributes.position;
      const arr = pos.array as Float32Array;
      for (let i = 0; i < arr.length; i += 9) {
        for (let k = 0; k < 3; k++) {
          const tmp = arr[i + 3 + k]!;
          arr[i + 3 + k] = arr[i + 6 + k]!;
          arr[i + 6 + k] = tmp;
        }
      }
      pos.needsUpdate = true;
    }

    geom.computeVertexNormals();
  }

  centerGeometry(mesh: THREE.Mesh): void {
    if (!mesh.geometry) return;
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox;
    if (!box || box.isEmpty()) return;

    const offset = new THREE.Vector3();
    box.getCenter(offset);
    mesh.geometry.translate(-offset.x, -offset.y, -offset.z);
    mesh.position.add(offset);
    mesh.updateMatrixWorld(true);
  }

  weldVertices(mesh: THREE.Mesh): { beforeVertices: number; afterVertices: number } {
    if (this.isSkinnedOrMorphed(mesh)) {
      throw new Error("Cannot weld vertices on rigged/skinned or morph-target meshes.");
    }
    const oldGeom = mesh.geometry;
    const beforeVertices = oldGeom.attributes.position?.count ?? 0;
    const welded = mergeVertices(oldGeom, 1e-4);
    if (!welded.attributes.normal) {
      welded.computeVertexNormals();
    }
    mesh.geometry = welded;
    oldGeom.dispose();
    return {
      beforeVertices,
      afterVertices: welded.attributes.position?.count ?? beforeVertices,
    };
  }

  /**
   * Simplifies a mesh by reducing its vertex count by `ratio` (0.1 to 0.8),
   * offloading work to a Web Worker with transferable buffers when available.
   */
  async simplifyMesh(
    mesh: THREE.Mesh,
    ratio: number
  ): Promise<{ beforeTriangles: number; afterTriangles: number }> {
    if (this.isSkinnedOrMorphed(mesh)) {
      throw new Error("Simplification is disabled for rigged/skinned or morph-target meshes.");
    }
    const geom = mesh.geometry;
    const posAttr = geom.attributes.position as THREE.BufferAttribute | undefined;
    if (!posAttr || posAttr.count < 12) {
      throw new Error("Mesh has too few vertices to simplify.");
    }

    const beforeTriangles = geom.index
      ? Math.round(geom.index.count / 3)
      : Math.round(posAttr.count / 3);
    const removeCount = Math.max(1, Math.floor(posAttr.count * Math.min(0.85, Math.max(0.05, ratio))));

    let nextGeom: THREE.BufferGeometry;
    try {
      nextGeom = await this.simplifyInWorker(geom, removeCount);
    } catch {
      // Fallback to main-thread async SimplifyModifier if Worker cannot be initialized
      const modifier = new SimplifyModifier();
      nextGeom = await modifier.modify(geom, removeCount);
      if (!nextGeom.attributes.normal) {
        nextGeom.computeVertexNormals();
      }
    }

    mesh.geometry = nextGeom;
    geom.dispose();

    const afterPos = nextGeom.attributes.position;
    const afterTriangles = nextGeom.index
      ? Math.round(nextGeom.index.count / 3)
      : Math.round((afterPos?.count ?? 0) / 3);

    return { beforeTriangles, afterTriangles };
  }

  private async simplifyInWorker(
    geom: THREE.BufferGeometry,
    removeCount: number
  ): Promise<THREE.BufferGeometry> {
    if (typeof Worker === "undefined") {
      throw new Error("Web Workers unavailable");
    }

    if (!this.worker) {
      this.worker = new Worker(new URL("../workers/mesh.worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = (event: MessageEvent<SimplifyWorkerResponse>) => {
        const res = event.data;
        const job = this.pendingJobs.get(res.id);
        if (!job) return;
        this.pendingJobs.delete(res.id);
        if (res.ok) job.resolve(res);
        else job.reject(new Error(res.error || "Worker simplification failed."));
      };
      this.worker.onerror = (err) => {
        for (const job of this.pendingJobs.values()) {
          job.reject(new Error(err.message || "Worker error"));
        }
        this.pendingJobs.clear();
      };
    }

    const posAttr = geom.attributes.position as THREE.BufferAttribute;
    const normAttr = geom.attributes.normal as THREE.BufferAttribute | undefined;
    const uvAttr = geom.attributes.uv as THREE.BufferAttribute | undefined;
    const idxAttr = geom.index;

    const positions = new Float32Array(posAttr.array as ArrayLike<number>);
    const normals = normAttr ? new Float32Array(normAttr.array as ArrayLike<number>) : undefined;
    const uvs = uvAttr ? new Float32Array(uvAttr.array as ArrayLike<number>) : undefined;
    const indices = idxAttr ? new Uint32Array(idxAttr.array as ArrayLike<number>) : undefined;

    const transfer: Transferable[] = [positions.buffer];
    if (normals) transfer.push(normals.buffer);
    if (uvs) transfer.push(uvs.buffer);
    if (indices) transfer.push(indices.buffer);

    const id = crypto.randomUUID();
    const request: SimplifyWorkerRequest = {
      id,
      type: "simplify",
      positions,
      normals,
      uvs,
      indices,
      removeCount,
    };

    const res = await new Promise<SimplifyWorkerResponse>((resolve, reject) => {
      this.pendingJobs.set(id, { resolve, reject });
      this.worker!.postMessage(request, transfer);
    });

    const resultGeom = new THREE.BufferGeometry();
    if (res.positions) {
      resultGeom.setAttribute("position", new THREE.BufferAttribute(res.positions, 3));
    }
    if (res.normals) {
      resultGeom.setAttribute("normal", new THREE.BufferAttribute(res.normals, 3));
    }
    if (res.uvs) {
      resultGeom.setAttribute("uv", new THREE.BufferAttribute(res.uvs, 2));
    }
    if (res.indices) {
      resultGeom.setIndex(new THREE.BufferAttribute(res.indices, 1));
    }
    return resultGeom;
  }

  cancelWorkerJobs(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const job of this.pendingJobs.values()) {
      job.reject(new Error("Geometry operation cancelled."));
    }
    this.pendingJobs.clear();
  }

  /**
   * Merges all visible, non-skinned meshes in `group` into a single mesh while
   * preserving material groups where compatible.
   */
  mergeCompatibleMeshes(group: THREE.Group): THREE.Mesh {
    const meshes: THREE.Mesh[] = [];
    group.updateMatrixWorld(true);

    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj.visible && !this.isSkinnedOrMorphed(obj as THREE.Mesh)) {
        meshes.push(obj as THREE.Mesh);
      }
    });

    if (meshes.length < 2) {
      throw new Error("At least 2 visible non-rigged meshes are required to merge.");
    }

    const invGroupMatrix = group.matrixWorld.clone().invert();
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    for (const m of meshes) {
      const cloned = m.geometry.clone();
      const relMatrix = invGroupMatrix.clone().multiply(m.matrixWorld);
      cloned.applyMatrix4(relMatrix);
      // Ensure non-indexed for safe multi-attribute merging
      const nonIndexed = cloned.index ? cloned.toNonIndexed() : cloned;
      if (cloned !== nonIndexed) cloned.dispose();
      if (!nonIndexed.attributes.normal) nonIndexed.computeVertexNormals();
      // Remove uv2/tangent if inconsistent across meshes
      geometries.push(nonIndexed);
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      if (mat) materials.push(mat);
    }

    const mergedGeom = mergeGeometries(geometries, true);
    geometries.forEach((g) => g.dispose());

    if (!mergedGeom) {
      throw new Error("Selected meshes have incompatible vertex attributes and could not be merged.");
    }

    const mergedMesh = new THREE.Mesh(mergedGeom, materials.length > 0 ? materials : new THREE.MeshStandardMaterial());
    mergedMesh.name = `${group.name || "Model"} (Merged)`;
    mergedMesh.castShadow = true;
    mergedMesh.receiveShadow = true;
    return mergedMesh;
  }

  dispose(): void {
    this.cancelWorkerJobs();
  }
}
