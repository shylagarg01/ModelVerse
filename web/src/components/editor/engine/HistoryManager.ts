import * as THREE from "three";
import { applyTransformSnapshot } from "./TransformManager.js";
import type { EditorCommand, LightingState, TransformSnapshot } from "./types.js";
import type { MaterialPatch } from "./MaterialManager.js";

/**
 * Command-based Undo/Redo stack with bounded memory.
 */
export class HistoryManager {
  private undoStack: EditorCommand[] = [];
  private redoStack: EditorCommand[] = [];
  private readonly maxHistory: number;
  private onChange?: () => void;

  constructor(maxHistory = 50, onChange?: () => void) {
    this.maxHistory = maxHistory;
    this.onChange = onChange;
  }

  execute(command: EditorCommand): void {
    command.execute();
    this.pushExecuted(command);
  }

  /**
   * Records a command that has already been applied (e.g., after a gizmo drag finishes).
   */
  pushExecuted(command: EditorCommand): void {
    this.undoStack.push(command);
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.onChange?.();
  }

  undo(): EditorCommand | null {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    cmd.undo();
    this.redoStack.push(cmd);
    this.onChange?.();
    return cmd;
  }

  redo(): EditorCommand | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    cmd.execute();
    this.undoStack.push(cmd);
    this.onChange?.();
    return cmd;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getUndoLabel(): string | null {
    return this.undoStack[this.undoStack.length - 1]?.label ?? null;
  }

  getRedoLabel(): string | null {
    return this.redoStack[this.redoStack.length - 1]?.label ?? null;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.onChange?.();
  }
}

export class TransformObjectCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label: string;

  constructor(
    private object: THREE.Object3D,
    private before: TransformSnapshot,
    private after: TransformSnapshot,
    private onAfter?: () => void
  ) {
    this.label = `Transform ${object.name || "Object"}`;
  }

  execute(): void {
    applyTransformSnapshot(this.object, this.after);
    this.onAfter?.();
  }

  undo(): void {
    applyTransformSnapshot(this.object, this.before);
    this.onAfter?.();
  }
}

export class RenameObjectCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label = "Rename Object";

  constructor(
    private object: THREE.Object3D,
    private oldName: string,
    private newName: string,
    private onAfter?: () => void
  ) {}

  execute(): void {
    this.object.name = this.newName;
    this.onAfter?.();
  }

  undo(): void {
    this.object.name = this.oldName;
    this.onAfter?.();
  }
}

export class ToggleVisibilityCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label = "Toggle Visibility";

  constructor(
    private object: THREE.Object3D,
    private nextVisible: boolean,
    private onAfter?: () => void
  ) {}

  execute(): void {
    this.object.visible = this.nextVisible;
    this.onAfter?.();
  }

  undo(): void {
    this.object.visible = !this.nextVisible;
    this.onAfter?.();
  }
}

export class DuplicateObjectCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label: string;

  constructor(
    private parent: THREE.Object3D,
    private duplicate: THREE.Object3D,
    private onAfter?: (selectUuid?: string) => void
  ) {
    this.label = `Duplicate ${duplicate.name || "Object"}`;
  }

  execute(): void {
    this.parent.add(this.duplicate);
    this.onAfter?.(this.duplicate.uuid);
  }

  undo(): void {
    this.parent.remove(this.duplicate);
    this.onAfter?.();
  }
}

export class DeleteObjectCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label: string;
  private index: number;

  constructor(
    private parent: THREE.Object3D,
    private target: THREE.Object3D,
    private onAfter?: () => void
  ) {
    this.label = `Delete ${target.name || "Object"}`;
    this.index = Math.max(0, parent.children.indexOf(target));
  }

  execute(): void {
    this.parent.remove(this.target);
    this.onAfter?.();
  }

  undo(): void {
    this.parent.add(this.target);
    // Restore original sibling order if possible
    const currentIdx = this.parent.children.indexOf(this.target);
    if (currentIdx !== -1 && this.index < this.parent.children.length) {
      this.parent.children.splice(currentIdx, 1);
      this.parent.children.splice(this.index, 0, this.target);
    }
    this.onAfter?.();
  }
}

export class ChangeMaterialCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label: string;

  constructor(
    private snapshots: Array<{
      material: THREE.Material;
      before: MaterialPatch;
      after: MaterialPatch;
    }>,
    private applyPatch: (mat: THREE.Material, patch: MaterialPatch) => void,
    private onAfter?: () => void,
    label = "Change Material"
  ) {
    this.label = label;
  }

  execute(): void {
    for (const item of this.snapshots) {
      this.applyPatch(item.material, item.after);
    }
    this.onAfter?.();
  }

  undo(): void {
    for (const item of this.snapshots) {
      this.applyPatch(item.material, item.before);
    }
    this.onAfter?.();
  }
}

export class ChangeLightingCommand implements EditorCommand {
  readonly id = crypto.randomUUID();
  readonly label = "Change Lighting";

  constructor(
    private before: LightingState,
    private after: LightingState,
    private applyState: (state: LightingState) => void
  ) {}

  execute(): void {
    this.applyState(this.after);
  }

  undo(): void {
    this.applyState(this.before);
  }
}
