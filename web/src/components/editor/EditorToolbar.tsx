import {
  ArrowLeft,
  Box,
  Camera,
  Check,
  Copy,
  Download,
  Gauge,
  Magnet,
  Maximize,
  MousePointer2,
  Move,
  Redo2,
  RotateCw,
  Save,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import type { PerformanceProfileId, PresetModel, TransformMode } from "./engine/types";
import { PERFORMANCE_PROFILES } from "./engine/PerformanceManager";

interface TopToolbarProps {
  modelName: string;
  selectedPreset: string;
  presets: PresetModel[];
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  saving: boolean;
  lastSavedAt: number | null;
  exporting: boolean;
  exportSuccess: boolean;
  loading: boolean;
  performanceProfile: PerformanceProfileId;
  onSelectPreset: (id: string) => void;
  onUploadClick: () => void;
  onResetCamera: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onExport: () => void;
  onProfileChange: (profile: PerformanceProfileId) => void;
}

export function TopToolbar({
  modelName,
  selectedPreset,
  presets,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  saving,
  lastSavedAt,
  exporting,
  exportSuccess,
  loading,
  performanceProfile,
  onSelectPreset,
  onUploadClick,
  onResetCamera,
  onUndo,
  onRedo,
  onSave,
  onExport,
  onProfileChange,
}: TopToolbarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-card px-3 sm:px-5">
      {/* Left: Back + Title */}
      <div className="flex min-w-0 items-center gap-2.5">
        <a
          href="/search"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground transition hover:border-primary/50 hover:bg-accent hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          <span className="hidden md:inline">Back</span>
        </a>
        <div className="h-4 w-px bg-border/60" />
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Box className="size-4" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight">{modelName}</h1>
            <p className="hidden text-[10px] text-muted-foreground sm:block">
              ModelVerse 3D Studio
              {lastSavedAt ? ` · Saved ${new Date(lastSavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
            </p>
          </div>
        </div>
      </div>

      {/* Center: Undo / Redo / Save / Quality */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo || loading}
          title={undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : "Nothing to undo (Ctrl+Z)"}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-35"
        >
          <Undo2 className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo || loading}
          title={redoLabel ? `Redo: ${redoLabel} (Ctrl+Y)` : "Nothing to redo (Ctrl+Y)"}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-35"
        >
          <Redo2 className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={saving || loading}
          title="Save local project checkpoint"
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <Save className="size-3.5 text-primary" />
          <span className="hidden lg:inline">{saving ? "Saving..." : "Save"}</span>
        </button>

        {/* Quality Profile */}
        <div className="hidden items-center gap-1 rounded-lg border border-border bg-background px-2 sm:flex" title="Rendering quality profile">
          <Gauge className="size-3.5 text-primary" />
          <select
            value={performanceProfile}
            onChange={(e) => onProfileChange(e.target.value as PerformanceProfileId)}
            className="h-8 bg-transparent text-xs font-medium focus:outline-none"
            aria-label="Rendering Quality Profile"
          >
            {Object.values(PERFORMANCE_PROFILES).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Right: Presets, Upload, Camera, Export */}
      <div className="flex items-center gap-1.5">
        <div className="hidden items-center gap-1.5 xl:flex">
          <select
            value={selectedPreset}
            onChange={(e) => onSelectPreset(e.target.value)}
            className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-medium focus:border-primary focus:outline-none"
            aria-label="Preset Models"
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onUploadClick}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-foreground transition hover:bg-accent"
          title="Upload local 3D model (GLB, glTF, OBJ, FBX, STL, PLY, DAE, 3MF, USDZ, ZIP)"
        >
          <Upload className="size-3.5 text-primary" />
          <span className="hidden sm:inline">Upload</span>
        </button>

        <button
          type="button"
          onClick={onResetCamera}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground"
          title="Reset camera view"
        >
          <Camera className="size-3.5" />
        </button>

        <button
          type="button"
          onClick={onExport}
          disabled={exporting || loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition hover:opacity-90 disabled:opacity-50"
        >
          {exportSuccess ? <Check className="size-3.5" /> : <Download className="size-3.5" />}
          <span>{exporting ? "Exporting..." : exportSuccess ? "Saved!" : "Export GLB"}</span>
        </button>
      </div>
    </header>
  );
}

interface LeftToolStripProps {
  mode: TransformMode;
  snapEnabled: boolean;
  targetWholeModel: boolean;
  hasSelection: boolean;
  onModeChange: (mode: TransformMode) => void;
  onToggleSnap: () => void;
  onToggleWholeModel: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export function LeftToolStrip({
  mode,
  snapEnabled,
  targetWholeModel,
  hasSelection,
  onModeChange,
  onToggleSnap,
  onToggleWholeModel,
  onDuplicate,
  onDelete,
}: LeftToolStripProps) {
  const tools: Array<{ id: TransformMode; label: string; shortcut: string; icon: typeof MousePointer2 }> = [
    { id: "select", label: "Select", shortcut: "V", icon: MousePointer2 },
    { id: "translate", label: "Move", shortcut: "W", icon: Move },
    { id: "rotate", label: "Rotate", shortcut: "E", icon: RotateCw },
    { id: "scale", label: "Scale", shortcut: "R", icon: Maximize },
  ];

  return (
    <div className="flex shrink-0 flex-row items-center gap-1 border-b border-border/80 bg-card p-1.5 lg:w-12 lg:flex-col lg:border-b-0 lg:border-r lg:py-3">
      {tools.map((t) => {
        const Icon = t.icon;
        const active = mode === t.id;
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onModeChange(t.id)}
            title={`${t.label} (${t.shortcut})`}
            className={`flex size-9 items-center justify-center rounded-lg transition ${
              active
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            <Icon className="size-4" />
          </button>
        );
      })}

      <div className="mx-1 h-5 w-px bg-border/70 lg:mx-0 lg:my-1 lg:h-px lg:w-6" />

      <button
        type="button"
        onClick={onToggleSnap}
        title={snapEnabled ? "Grid Snapping: ON" : "Grid Snapping: OFF"}
        className={`flex size-9 items-center justify-center rounded-lg transition ${
          snapEnabled
            ? "bg-primary/20 text-primary"
            : "text-muted-foreground hover:bg-accent hover:text-foreground"
        }`}
      >
        <Magnet className="size-4" />
      </button>

      <button
        type="button"
        onClick={onToggleWholeModel}
        title={
          targetWholeModel
            ? "Target: Entire Model (click to switch to Selected Part)"
            : "Target: Selected Part (click to transform Entire Model)"
        }
        className={`flex h-9 px-2 lg:w-9 lg:px-0 items-center justify-center rounded-lg text-[10px] font-bold transition ${
          targetWholeModel
            ? "bg-primary/20 text-primary"
            : "text-muted-foreground hover:bg-accent hover:text-foreground"
        }`}
      >
        {targetWholeModel ? "ALL" : "PART"}
      </button>

      <div className="mx-1 h-5 w-px bg-border/70 lg:mx-0 lg:my-1 lg:h-px lg:w-6" />

      <button
        type="button"
        onClick={onDuplicate}
        disabled={!hasSelection || targetWholeModel}
        title="Duplicate selected part"
        className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-30"
      >
        <Copy className="size-4" />
      </button>

      <button
        type="button"
        onClick={onDelete}
        disabled={!hasSelection || targetWholeModel}
        title="Delete selected part (Del)"
        className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-destructive/15 hover:text-destructive disabled:opacity-30"
      >
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}
