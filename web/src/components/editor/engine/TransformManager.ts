import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { TransformMode, TransformSnapshot, TransformSpace } from "./types.js";

export interface TransformManagerCallbacks {
  onDraggingChange?: (dragging: boolean) => void;
  onObjectChange?: (object: THREE.Object3D) => void;
  onTransformCommit?: (
    object: THREE.Object3D,
    before: TransformSnapshot,
    after: TransformSnapshot
  ) => void;
  requestRender: () => void;
}

export function captureTransformSnapshot(obj: THREE.Object3D): TransformSnapshot {
  return {
    position: [obj.position.x, obj.position.y, obj.position.z],
    rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
    scale: [obj.scale.x, obj.scale.y, obj.scale.z],
  };
}

export function applyTransformSnapshot(obj: THREE.Object3D, snap: TransformSnapshot): void {
  obj.position.set(snap.position[0], snap.position[1], snap.position[2]);
  obj.rotation.set(snap.rotation[0], snap.rotation[1], snap.rotation[2]);
  obj.scale.set(snap.scale[0], snap.scale[1], snap.scale[2]);
  obj.updateMatrixWorld(true);
}

/**
 * Wraps THREE.TransformControls with snapping, local/world space,
 * OrbitControls coordination, and undoable drag commit callbacks.
 */
export class TransformManager {
  readonly controls: TransformControls;
  private helper: THREE.Object3D;
  private scene: THREE.Scene;
  private callbacks: TransformManagerCallbacks;
  private mode: TransformMode = "select";
  private snapEnabled = false;
  private dragging = false;
  private recentlyDragged = false;
  private dragStartSnapshot: TransformSnapshot | null = null;

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    domElement: HTMLElement,
    callbacks: TransformManagerCallbacks
  ) {
    this.scene = scene;
    this.callbacks = callbacks;

    this.controls = new TransformControls(camera, domElement);
    this.controls.setSize(0.85);
    this.helper = this.controls.getHelper();
    this.helper.visible = false;
    this.scene.add(this.helper);

    this.controls.addEventListener("dragging-changed", (event) => {
      const isDragging = Boolean((event as { value?: unknown }).value);
      this.dragging = isDragging;
      if (isDragging) {
        this.recentlyDragged = true;
      } else {
        setTimeout(() => {
          this.recentlyDragged = false;
        }, 50);
      }
      this.callbacks.onDraggingChange?.(isDragging);

      const attached = this.controls.object;
      if (isDragging && attached) {
        this.dragStartSnapshot = captureTransformSnapshot(attached);
      } else if (!isDragging && attached && this.dragStartSnapshot) {
        const after = captureTransformSnapshot(attached);
        const before = this.dragStartSnapshot;
        this.dragStartSnapshot = null;
        if (!this.snapshotsEqual(before, after)) {
          this.callbacks.onTransformCommit?.(attached, before, after);
        }
      }
      this.callbacks.requestRender();
    });

    this.controls.addEventListener("objectChange", () => {
      if (this.controls.object) {
        this.callbacks.onObjectChange?.(this.controls.object);
      }
      this.callbacks.requestRender();
    });

    this.controls.addEventListener("change", () => {
      this.callbacks.requestRender();
    });
  }

  private snapshotsEqual(a: TransformSnapshot, b: TransformSnapshot): boolean {
    const eps = 1e-5;
    for (let i = 0; i < 3; i++) {
      if (Math.abs(a.position[i]! - b.position[i]!) > eps) return false;
      if (Math.abs(a.rotation[i]! - b.rotation[i]!) > eps) return false;
      if (Math.abs(a.scale[i]! - b.scale[i]!) > eps) return false;
    }
    return true;
  }

  isDragging(): boolean {
    return this.dragging;
  }

  isPointerOverGizmo(): boolean {
    return Boolean(this.helper.visible && this.controls.enabled && this.controls.axis !== null);
  }

  wasDraggingRecently(): boolean {
    return this.recentlyDragged;
  }

  getMode(): TransformMode {
    return this.mode;
  }

  setMode(mode: TransformMode): void {
    this.mode = mode;
    if (mode === "select") {
      this.helper.visible = false;
      this.controls.enabled = false;
    } else {
      this.controls.setMode(mode);
      const hasObject = Boolean(this.controls.object);
      this.helper.visible = hasObject;
      this.controls.enabled = hasObject;
    }
    this.callbacks.requestRender();
  }

  setSpace(space: TransformSpace): void {
    this.controls.setSpace(space);
    this.callbacks.requestRender();
  }

  setSnapEnabled(enabled: boolean): void {
    this.snapEnabled = enabled;
    if (enabled) {
      this.controls.setTranslationSnap(0.25);
      this.controls.setRotationSnap(THREE.MathUtils.degToRad(15));
      this.controls.setScaleSnap(0.1);
    } else {
      this.controls.setTranslationSnap(null);
      this.controls.setRotationSnap(null);
      this.controls.setScaleSnap(null);
    }
  }

  isSnapEnabled(): boolean {
    return this.snapEnabled;
  }

  attach(object: THREE.Object3D | null): void {
    if (!object || object.userData?.locked) {
      this.controls.detach();
      this.helper.visible = false;
      this.controls.enabled = false;
      this.callbacks.requestRender();
      return;
    }

    this.controls.attach(object);
    const active = this.mode !== "select";
    this.helper.visible = active;
    this.controls.enabled = active;
    this.callbacks.requestRender();
  }

  detach(): void {
    this.controls.detach();
    this.helper.visible = false;
    this.controls.enabled = false;
    this.callbacks.requestRender();
  }

  dispose(): void {
    this.controls.detach();
    this.scene.remove(this.helper);
    this.controls.dispose();
  }
}
