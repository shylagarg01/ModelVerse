import * as THREE from "three";
import { SimplifyModifier } from "three/examples/jsm/modifiers/SimplifyModifier.js";

export interface SimplifyWorkerRequest {
  id: string;
  type: "simplify";
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  indices?: Uint32Array;
  removeCount: number;
}

export interface SimplifyWorkerResponse {
  id: string;
  ok: boolean;
  error?: string;
  positions?: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  indices?: Uint32Array;
}

const modifier = new SimplifyModifier();

self.onmessage = async (event: MessageEvent<SimplifyWorkerRequest>) => {
  const req = event.data;
  if (req.type !== "simplify") return;

  try {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(req.positions, 3));
    if (req.normals) {
      geom.setAttribute("normal", new THREE.BufferAttribute(req.normals, 3));
    }
    if (req.uvs) {
      geom.setAttribute("uv", new THREE.BufferAttribute(req.uvs, 2));
    }
    if (req.indices) {
      geom.setIndex(new THREE.BufferAttribute(req.indices, 1));
    }

    const simplified = await modifier.modify(geom, req.removeCount);
    if (!simplified.attributes.normal) {
      simplified.computeVertexNormals();
    }

    const posAttr = simplified.attributes.position as THREE.BufferAttribute;
    const normAttr = simplified.attributes.normal as THREE.BufferAttribute | undefined;
    const uvAttr = simplified.attributes.uv as THREE.BufferAttribute | undefined;
    const idxAttr = simplified.index;

    const positions = new Float32Array(posAttr.array as ArrayLike<number>);
    const normals = normAttr ? new Float32Array(normAttr.array as ArrayLike<number>) : undefined;
    const uvs = uvAttr ? new Float32Array(uvAttr.array as ArrayLike<number>) : undefined;
    const indices = idxAttr ? new Uint32Array(idxAttr.array as ArrayLike<number>) : undefined;

    const transfer: Transferable[] = [positions.buffer];
    if (normals) transfer.push(normals.buffer);
    if (uvs) transfer.push(uvs.buffer);
    if (indices) transfer.push(indices.buffer);

    geom.dispose();
    simplified.dispose();

    const response: SimplifyWorkerResponse = {
      id: req.id,
      ok: true,
      positions,
      normals,
      uvs,
      indices,
    };
    self.postMessage(response, { transfer });
  } catch (err) {
    const response: SimplifyWorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : "Mesh simplification failed in worker.",
    };
    self.postMessage(response);
  }
};
