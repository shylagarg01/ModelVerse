import * as THREE from "three";

export interface SelectionChangeEvent {
  selectedIds: string[];
  primaryId: string | null;
  primaryObject: THREE.Object3D | null;
}

/**
 * Handles viewport Raycaster picking, multi-selection, and non-destructive
 * bounding-box outline highlighting without modifying object materials.
 */
export class SelectionManager {
  private raycaster = new THREE.Raycaster();
  private pointerDownPos = new THREE.Vector2();
  private selectedIds = new Set<string>();
  private primaryId: string | null = null;
  private boxHelpers: THREE.BoxHelper[] = [];
  private scene: THREE.Scene;
  private camera: THREE.Camera;
  private domElement: HTMLElement;
  private getModelRoot: () => THREE.Group | null;
  private requestRender: () => void;
  private onChange: (event: SelectionChangeEvent) => void;
  private isTransformDragging = () => false;
  private ignorePointerUp = false;

  private readonly handlePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.pointerDownPos.set(e.clientX, e.clientY);
    this.ignorePointerUp = this.isTransformDragging();
  };

  private readonly handlePointerUp = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (this.ignorePointerUp || this.isTransformDragging()) {
      this.ignorePointerUp = false;
      return;
    }

    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    if (Math.hypot(dx, dy) > 5) return; // Was an orbit/pan drag, not a click

    const root = this.getModelRoot();
    if (!root) return;

    const rect = this.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );

    this.raycaster.setFromCamera(ndc, this.camera);
    const intersects = this.raycaster.intersectObject(root, true);

    const hit = intersects.find((i) => {
      if (!i.object.visible) return false;
      if (this.isObjectOrAncestorLocked(i.object, root)) return false;
      return (i.object as THREE.Mesh).isMesh;
    });

    if (!hit) {
      if (!e.shiftKey) {
        this.clear();
      }
      return;
    }

    let target: THREE.Object3D = hit.object;
    // Alt+click selects parent group if available
    if (e.altKey && target.parent && target.parent !== root) {
      target = target.parent;
    }

    if (e.shiftKey) {
      this.toggleSelect(target.uuid);
    } else {
      this.select(target.uuid);
    }
  };

  constructor(options: {
    scene: THREE.Scene;
    camera: THREE.Camera;
    domElement: HTMLElement;
    getModelRoot: () => THREE.Group | null;
    requestRender: () => void;
    onChange: (event: SelectionChangeEvent) => void;
    isTransformDragging?: () => boolean;
  }) {
    this.scene = options.scene;
    this.camera = options.camera;
    this.domElement = options.domElement;
    this.getModelRoot = options.getModelRoot;
    this.requestRender = options.requestRender;
    this.onChange = options.onChange;
    if (options.isTransformDragging) {
      this.isTransformDragging = options.isTransformDragging;
    }

    this.domElement.addEventListener("pointerdown", this.handlePointerDown);
    this.domElement.addEventListener("pointerup", this.handlePointerUp);
  }

  private isObjectOrAncestorLocked(obj: THREE.Object3D, root: THREE.Object3D): boolean {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      if (curr.userData?.locked) return true;
      if (curr === root) break;
      curr = curr.parent;
    }
    return false;
  }

  select(uuid: string | null): void {
    this.selectedIds.clear();
    if (uuid) {
      this.selectedIds.add(uuid);
      this.primaryId = uuid;
    } else {
      this.primaryId = null;
    }
    this.refreshHelpers();
    this.emitChange();
  }

  toggleSelect(uuid: string): void {
    if (this.selectedIds.has(uuid)) {
      this.selectedIds.delete(uuid);
      if (this.primaryId === uuid) {
        this.primaryId = Array.from(this.selectedIds)[0] ?? null;
      }
    } else {
      this.selectedIds.add(uuid);
      this.primaryId = uuid;
    }
    this.refreshHelpers();
    this.emitChange();
  }

  clear(): void {
    if (this.selectedIds.size === 0 && this.primaryId === null) return;
    this.selectedIds.clear();
    this.primaryId = null;
    this.refreshHelpers();
    this.emitChange();
  }

  getSelectedIds(): string[] {
    return Array.from(this.selectedIds);
  }

  getPrimaryId(): string | null {
    return this.primaryId;
  }

  getPrimaryObject(): THREE.Object3D | null {
    if (!this.primaryId) return null;
    const root = this.getModelRoot();
    if (!root) return null;
    if (root.uuid === this.primaryId) return root;
    return root.getObjectByProperty("uuid", this.primaryId) ?? null;
  }

  getSelectedObjects(): THREE.Object3D[] {
    const root = this.getModelRoot();
    if (!root) return [];
    const results: THREE.Object3D[] = [];
    for (const id of this.selectedIds) {
      const obj = root.uuid === id ? root : root.getObjectByProperty("uuid", id);
      if (obj) results.push(obj);
    }
    return results;
  }

  refreshHelpers(): void {
    for (const helper of this.boxHelpers) {
      this.scene.remove(helper);
      helper.dispose();
    }
    this.boxHelpers = [];

    const objects = this.getSelectedObjects();
    for (const obj of objects) {
      const box = new THREE.Box3().setFromObject(obj);
      if (!box.isEmpty()) {
        const helper = new THREE.BoxHelper(obj, obj.uuid === this.primaryId ? 0xc5f467 : 0x547a24);
        this.scene.add(helper);
        this.boxHelpers.push(helper);
      }
    }
    this.requestRender();
  }

  updateHelpers(): void {
    for (const helper of this.boxHelpers) {
      helper.update();
    }
  }

  private emitChange(): void {
    this.onChange({
      selectedIds: this.getSelectedIds(),
      primaryId: this.primaryId,
      primaryObject: this.getPrimaryObject(),
    });
  }

  dispose(): void {
    this.domElement.removeEventListener("pointerdown", this.handlePointerDown);
    this.domElement.removeEventListener("pointerup", this.handlePointerUp);
    for (const helper of this.boxHelpers) {
      this.scene.remove(helper);
      helper.dispose();
    }
    this.boxHelpers = [];
  }
}
