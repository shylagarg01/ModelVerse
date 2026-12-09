import { useState } from "react";
import {
  AlertTriangle,
  Check,
  Info,
  Layers,
  Palette,
  RotateCcw,
  Sliders,
  Sun,
  Wrench,
} from "lucide-react";
import type {
  CompatibilityReport,
  EditorStats,
  HierarchyNode,
  LightingPresetId,
  LightingState,
  MaterialPresetId,
  PerformanceProfileId,
  TransformSnapshot,
} from "./engine/types";
import type { MaterialInspection, MaterialPatch, TextureSlotName } from "./engine/MaterialManager";
import { MATERIAL_PRESETS } from "./engine/MaterialManager";
import { LIGHTING_PRESETS } from "./engine/LightingManager";
import type { PerformanceMetrics } from "./engine/PerformanceManager";
import { COLOR_SWATCHES } from "./presets";
import { ObjectHierarchy } from "./ObjectHierarchy";

export type PropertiesTab = "transform" | "material" | "lighting" | "geometry" | "specs";

interface PropertiesPanelProps {
  activeTab: PropertiesTab;
  onTabChange: (tab: PropertiesTab) => void;
  // Hierarchy
  hierarchy: HierarchyNode[];
  selectedIds: string[];
  targetWholeModel: boolean;
  selectedObjectName: string;
  onSelectNode: (uuid: string, multi?: boolean) => void;
  onSelectAll: () => void;
  onToggleVisibility: (uuid: string) => void;
  onToggleLock: (uuid: string) => void;
  onRenameNode: (uuid: string, name: string) => void;
  onDuplicateNode: (uuid: string) => void;
  onDeleteNode: (uuid: string) => void;
  // Transform
  transform: TransformSnapshot;
  onTransformChange: (next: TransformSnapshot, commit?: boolean) => void;
  onResetTransforms: () => void;
  // Material
  materialSlots: MaterialInspection[];
  selectedMaterialSlot: number;
  onSelectMaterialSlot: (idx: number) => void;
  onMaterialPatch: (patch: MaterialPatch, commit?: boolean, label?: string) => void;
  onApplyMaterialPreset: (preset: MaterialPresetId) => void;
  onConvertToPBR: () => void;
  onUploadTexture: (slot: TextureSlotName, file: File) => void;
  onClearTexture: (slot: TextureSlotName) => void;
  // Lighting
  lighting: LightingState;
  onLightingChange: (next: LightingState, commit?: boolean) => void;
  onApplyLightingPreset: (preset: LightingPresetId) => void;
  // Geometry
  geometryBusy: boolean;
  simplifyRatio: number;
  onSimplifyRatioChange: (ratio: number) => void;
  onRecalculateNormals: () => void;
  onFlipNormals: () => void;
  onCenterGeometry: () => void;
  onWeldVertices: () => void;
  onSimplifyMesh: () => void;
  onMergeMeshes: () => void;
  onCancelGeometry: () => void;
  // Specs & Performance
  stats: EditorStats;
  compatibility: CompatibilityReport | null;
  performanceProfile: PerformanceProfileId;
  performanceMetrics: PerformanceMetrics | null;
  onProfileChange: (profile: PerformanceProfileId) => void;
}

export function PropertiesPanel(props: PropertiesPanelProps) {
  const {
    activeTab,
    onTabChange,
    hierarchy,
    selectedIds,
    targetWholeModel,
    selectedObjectName,
    transform,
    materialSlots,
    selectedMaterialSlot,
    lighting,
    stats,
    compatibility,
    performanceProfile,
    performanceMetrics,
  } = props;

  const [uniformScaleLock, setUniformScaleLock] = useState(true);

  const activeMat = materialSlots[selectedMaterialSlot] ?? materialSlots[0] ?? null;

  const tabs: Array<{ id: PropertiesTab; label: string; icon: typeof Sliders }> = [
    { id: "transform", label: "Transform", icon: Sliders },
    { id: "material", label: "Material", icon: Palette },
    { id: "lighting", label: "Light", icon: Sun },
    { id: "geometry", label: "Mesh", icon: Wrench },
    { id: "specs", label: "Specs", icon: Info },
  ];

  const deg = (rad: number) => Math.round((rad * 180) / Math.PI);
  const rad = (d: number) => (d * Math.PI) / 180;

  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-border/80 bg-card lg:w-80 lg:border-l lg:border-t-0 xl:w-96 max-h-[48vh] lg:max-h-none overflow-hidden">
      {/* Hierarchy section */}
      <div className="border-b border-border/70 p-3.5">
        <ObjectHierarchy
          nodes={hierarchy}
          selectedIds={selectedIds}
          onSelect={props.onSelectNode}
          onSelectAll={props.onSelectAll}
          onToggleVisibility={props.onToggleVisibility}
          onToggleLock={props.onToggleLock}
          onRename={props.onRenameNode}
          onDuplicate={props.onDuplicateNode}
          onDelete={props.onDeleteNode}
        />
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-5 border-b border-border/70 bg-background/40 p-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px] font-medium transition ${
                active
                  ? "bg-card text-primary shadow-sm ring-1 ring-border"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="size-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Target Indicator */}
        <div className="flex items-center justify-between rounded-lg bg-accent/40 px-2.5 py-1.5 text-[11px]">
          <span className="text-muted-foreground">Editing:</span>
          <span className="font-semibold text-foreground truncate max-w-[180px]">
            {targetWholeModel ? "Entire Model" : selectedObjectName}
          </span>
        </div>

        {/* TRANSFORM TAB */}
        {activeTab === "transform" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Position, Rotation &amp; Scale
              </h3>
              <button
                type="button"
                onClick={props.onResetTransforms}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
              >
                <RotateCcw className="size-3" /> Reset
              </button>
            </div>

            {/* Position */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Position (m)</label>
              <div className="grid grid-cols-3 gap-2">
                {(["X", "Y", "Z"] as const).map((axis, idx) => (
                  <div key={axis} className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-muted-foreground">{axis}</span>
                    <input
                      type="number"
                      step="0.1"
                      value={Number(transform.position[idx]!.toFixed(2))}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (Number.isNaN(val)) return;
                        const nextPos: [number, number, number] = [...transform.position];
                        nextPos[idx] = val;
                        props.onTransformChange({ ...transform, position: nextPos }, true);
                      }}
                      className="h-8 w-full rounded-lg border border-border bg-background px-2 font-mono text-xs focus:border-primary focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Rotation */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Rotation (°)</label>
              <div className="grid grid-cols-3 gap-2">
                {(["X", "Y", "Z"] as const).map((axis, idx) => (
                  <div key={axis} className="space-y-1">
                    <span className="text-[10px] font-semibold text-muted-foreground">{axis}</span>
                    <input
                      type="number"
                      step="5"
                      value={deg(transform.rotation[idx]!)}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (Number.isNaN(val)) return;
                        const nextRot: [number, number, number] = [...transform.rotation];
                        nextRot[idx] = rad(val);
                        props.onTransformChange({ ...transform, rotation: nextRot }, true);
                      }}
                      className="h-8 w-full rounded-lg border border-border bg-background px-2 font-mono text-xs focus:border-primary focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const nextRot: [number, number, number] = [...transform.rotation];
                        nextRot[idx] = rad((deg(nextRot[idx]!) + 90) % 360);
                        props.onTransformChange({ ...transform, rotation: nextRot }, true);
                      }}
                      className="w-full rounded border border-border py-0.5 text-[10px] font-medium hover:bg-accent"
                    >
                      +90°
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Scale */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-muted-foreground">Scale</label>
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uniformScaleLock}
                    onChange={(e) => setUniformScaleLock(e.target.checked)}
                    className="accent-primary"
                  />
                  Uniform
                </label>
              </div>

              {uniformScaleLock ? (
                <div>
                  <div className="flex justify-between text-xs font-medium">
                    <span className="text-muted-foreground">Multiplier</span>
                    <span className="font-mono tabular-nums">{transform.scale[0].toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min="0.1"
                    max="4.0"
                    step="0.05"
                    value={transform.scale[0]}
                    onChange={(e) => {
                      const s = parseFloat(e.target.value);
                      props.onTransformChange({ ...transform, scale: [s, s, s] }, false);
                    }}
                    onMouseUp={(e) => {
                      const s = parseFloat((e.target as HTMLInputElement).value);
                      props.onTransformChange({ ...transform, scale: [s, s, s] }, true);
                    }}
                    className="mt-1 w-full accent-primary"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => (
                    <div key={axis} className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-muted-foreground">{axis}</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0.05"
                        value={Number(transform.scale[idx]!.toFixed(2))}
                        onChange={(e) => {
                          const val = Math.max(0.05, parseFloat(e.target.value) || 0.1);
                          const nextScale: [number, number, number] = [...transform.scale];
                          nextScale[idx] = val;
                          props.onTransformChange({ ...transform, scale: nextScale }, true);
                        }}
                        className="h-8 w-full rounded-lg border border-border bg-background px-2 font-mono text-xs focus:border-primary focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* MATERIAL TAB */}
        {activeTab === "material" && (
          <div className="space-y-4">
            {/* Slot selector if multiple material slots */}
            {materialSlots.length > 1 && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Material Slot</label>
                <select
                  value={selectedMaterialSlot}
                  onChange={(e) => props.onSelectMaterialSlot(Number(e.target.value))}
                  className="h-8 w-full rounded-lg border border-border bg-background px-2 text-xs"
                >
                  {materialSlots.map((slot) => (
                    <option key={slot.slotIndex} value={slot.slotIndex}>
                      {slot.name} ({slot.type})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Material Compatibility Banner */}
            {activeMat && !activeMat.isPBR && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs space-y-2">
                <div className="flex items-start gap-2 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Non-PBR Material ({activeMat.type})</p>
                    <p className="mt-0.5 text-[11px] opacity-90">
                      {activeMat.isShader
                        ? "Custom shaders cannot be edited with standard sliders. Converting to PBR enables full editing but may lose custom shader effects."
                        : "Converting to Standard PBR unlocks roughness, metalness, and texture maps."}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={props.onConvertToPBR}
                  className="w-full rounded-lg bg-amber-500/20 py-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/30 transition"
                >
                  Convert to Editable PBR Material
                </button>
              </div>
            )}

            {/* Presets */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Material Presets</label>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(MATERIAL_PRESETS) as MaterialPresetId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => props.onApplyMaterialPreset(id)}
                    className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium transition hover:border-primary/50 hover:bg-accent"
                  >
                    {MATERIAL_PRESETS[id].label}
                  </button>
                ))}
              </div>
            </div>

            {/* Color Swatches */}
            <div className="space-y-2">
              <label className="text-xs font-medium text-muted-foreground">Base Color</label>
              <div className="grid grid-cols-5 gap-2">
                {COLOR_SWATCHES.map((swatch) => {
                  const active = activeMat?.color.toLowerCase() === swatch.toLowerCase();
                  return (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => props.onMaterialPatch({ color: swatch }, true, "Change Color")}
                      style={{ backgroundColor: swatch }}
                      className={`flex h-7 items-center justify-center rounded-lg border transition hover:scale-105 ${
                        active
                          ? "border-foreground ring-2 ring-primary ring-offset-1"
                          : "border-black/10 dark:border-white/10"
                      }`}
                      title={swatch}
                    >
                      {active && <Check className="size-3 text-white mix-blend-difference" />}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={activeMat?.color || "#547a24"}
                  onChange={(e) => props.onMaterialPatch({ color: e.target.value }, true, "Change Color")}
                  className="size-8 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
                />
                <input
                  type="text"
                  value={activeMat?.color || "#547a24"}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (/^#[0-9a-f]{6}$/i.test(val)) {
                      props.onMaterialPatch({ color: val }, true, "Change Color");
                    }
                  }}
                  className="h-8 flex-1 rounded-lg border border-border bg-background px-2.5 font-mono text-xs focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            {/* PBR Sliders */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-accent/25 p-3">
              <div>
                <div className="flex justify-between text-xs font-medium">
                  <span className="text-muted-foreground">Roughness</span>
                  <span className="font-mono tabular-nums">{Math.round((activeMat?.roughness ?? 0.5) * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.02"
                  value={activeMat?.roughness ?? 0.5}
                  onChange={(e) => props.onMaterialPatch({ roughness: parseFloat(e.target.value) }, false)}
                  onMouseUp={(e) =>
                    props.onMaterialPatch({ roughness: parseFloat((e.target as HTMLInputElement).value) }, true, "Change Roughness")
                  }
                  className="mt-1 w-full accent-primary"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs font-medium">
                  <span className="text-muted-foreground">Metalness</span>
                  <span className="font-mono tabular-nums">{Math.round((activeMat?.metalness ?? 0) * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.02"
                  value={activeMat?.metalness ?? 0}
                  onChange={(e) => props.onMaterialPatch({ metalness: parseFloat(e.target.value) }, false)}
                  onMouseUp={(e) =>
                    props.onMaterialPatch({ metalness: parseFloat((e.target as HTMLInputElement).value) }, true, "Change Metalness")
                  }
                  className="mt-1 w-full accent-primary"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs font-medium">
                  <span className="text-muted-foreground">Opacity</span>
                  <span className="font-mono tabular-nums">{Math.round((activeMat?.opacity ?? 1) * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0.05"
                  max="1"
                  step="0.05"
                  value={activeMat?.opacity ?? 1}
                  onChange={(e) => {
                    const op = parseFloat(e.target.value);
                    props.onMaterialPatch({ opacity: op, transparent: op < 1 }, false);
                  }}
                  onMouseUp={(e) => {
                    const op = parseFloat((e.target as HTMLInputElement).value);
                    props.onMaterialPatch({ opacity: op, transparent: op < 1 }, true, "Change Opacity");
                  }}
                  className="mt-1 w-full accent-primary"
                />
              </div>

              {/* Emissive */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-medium text-muted-foreground">Emission Glow</span>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={activeMat?.emissive || "#000000"}
                    onChange={(e) =>
                      props.onMaterialPatch(
                        { emissive: e.target.value, emissiveIntensity: 1.0 },
                        true,
                        "Change Emission"
                      )
                    }
                    className="size-6 cursor-pointer rounded border border-border bg-transparent"
                  />
                </div>
              </div>

              {/* Toggles */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-medium text-muted-foreground">Wireframe</span>
                <input
                  type="checkbox"
                  checked={Boolean(activeMat?.wireframe)}
                  onChange={(e) =>
                    props.onMaterialPatch({ wireframe: e.target.checked }, true, "Toggle Wireframe")
                  }
                  className="size-4 accent-primary"
                />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Flat Shading</span>
                <input
                  type="checkbox"
                  checked={Boolean(activeMat?.flatShading)}
                  onChange={(e) =>
                    props.onMaterialPatch({ flatShading: e.target.checked }, true, "Toggle Flat Shading")
                  }
                  className="size-4 accent-primary"
                />
              </div>
            </div>

            {/* Texture Uploads */}
            <div className="space-y-2">
              <label className="text-xs font-medium text-muted-foreground">Texture Maps</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { slot: "map", label: "Color Map", active: activeMat?.hasMap },
                    { slot: "normalMap", label: "Normal Map", active: activeMat?.hasNormalMap },
                    { slot: "roughnessMap", label: "Roughness Map", active: activeMat?.hasRoughnessMap },
                    { slot: "metalnessMap", label: "Metalness Map", active: activeMat?.hasMetalnessMap },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.slot}
                    className="flex items-center justify-between rounded-lg border border-border bg-background px-2 py-1.5 text-[11px]"
                  >
                    <label className="cursor-pointer truncate font-medium hover:text-primary">
                      {item.label}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) props.onUploadTexture(item.slot, file);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {item.active && (
                      <button
                        type="button"
                        onClick={() => props.onClearTexture(item.slot)}
                        className="ml-1 text-[10px] text-destructive hover:underline"
                        title="Remove texture"
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* LIGHTING TAB */}
        {activeTab === "lighting" && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Environment Presets</label>
              <div className="grid grid-cols-2 gap-1.5">
                {(Object.keys(LIGHTING_PRESETS) as LightingPresetId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => props.onApplyLightingPreset(id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      lighting.preset === id
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background hover:bg-accent"
                    }`}
                  >
                    {LIGHTING_PRESETS[id].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-border/70 bg-accent/25 p-3">
              <div>
                <div className="flex justify-between text-xs font-medium">
                  <span className="text-muted-foreground">Ambient Intensity</span>
                  <span className="font-mono">{lighting.ambientIntensity.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="2.5"
                  step="0.05"
                  value={lighting.ambientIntensity}
                  onChange={(e) =>
                    props.onLightingChange({ ...lighting, ambientIntensity: parseFloat(e.target.value) }, true)
                  }
                  className="mt-1 w-full accent-primary"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs font-medium">
                  <span className="text-muted-foreground">Key Light Intensity</span>
                  <span className="font-mono">{lighting.keyIntensity.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="4"
                  step="0.1"
                  value={lighting.keyIntensity}
                  onChange={(e) =>
                    props.onLightingChange({ ...lighting, keyIntensity: parseFloat(e.target.value) }, true)
                  }
                  className="mt-1 w-full accent-primary"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Key Light Color</span>
                <input
                  type="color"
                  value={lighting.keyColor}
                  onChange={(e) => props.onLightingChange({ ...lighting, keyColor: e.target.value }, true)}
                  className="size-6 cursor-pointer rounded border border-border"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-medium text-muted-foreground">Point Light</span>
                <input
                  type="checkbox"
                  checked={lighting.pointEnabled}
                  onChange={(e) =>
                    props.onLightingChange({ ...lighting, pointEnabled: e.target.checked }, true)
                  }
                  className="size-4 accent-primary"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Spotlight</span>
                <input
                  type="checkbox"
                  checked={lighting.spotEnabled}
                  onChange={(e) =>
                    props.onLightingChange({ ...lighting, spotEnabled: e.target.checked }, true)
                  }
                  className="size-4 accent-primary"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Cast Shadows</span>
                <input
                  type="checkbox"
                  checked={lighting.shadowsEnabled}
                  onChange={(e) =>
                    props.onLightingChange({ ...lighting, shadowsEnabled: e.target.checked }, true)
                  }
                  className="size-4 accent-primary"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Studio Reflections</span>
                <input
                  type="checkbox"
                  checked={lighting.environmentEnabled}
                  disabled={performanceProfile === "economy"}
                  onChange={(e) =>
                    props.onLightingChange({ ...lighting, environmentEnabled: e.target.checked }, true)
                  }
                  className="size-4 accent-primary"
                />
              </div>
              {performanceProfile === "economy" && (
                <p className="text-[10px] text-muted-foreground">
                  Reflections &amp; shadows are disabled in Economy mode to save battery.
                </p>
              )}
            </div>
          </div>
        )}

        {/* GEOMETRY TAB */}
        {activeTab === "geometry" && (
          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Mesh Cleanup &amp; Optimization
            </h3>

            {compatibility?.hasSkinning && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-600 dark:text-amber-400">
                Rigged/skinned meshes detected. Simplification and merging are disabled to protect skeletal animations.
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={props.geometryBusy}
                onClick={props.onRecalculateNormals}
                className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-medium transition hover:bg-accent disabled:opacity-40"
              >
                Recalc Normals
              </button>
              <button
                type="button"
                disabled={props.geometryBusy}
                onClick={props.onFlipNormals}
                className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-medium transition hover:bg-accent disabled:opacity-40"
              >
                Flip Normals
              </button>
              <button
                type="button"
                disabled={props.geometryBusy}
                onClick={props.onCenterGeometry}
                className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-medium transition hover:bg-accent disabled:opacity-40"
              >
                Center Pivot
              </button>
              <button
                type="button"
                disabled={props.geometryBusy || compatibility?.hasSkinning}
                onClick={props.onWeldVertices}
                className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-medium transition hover:bg-accent disabled:opacity-40"
              >
                Weld Vertices
              </button>
            </div>

            {/* Simplify */}
            <div className="space-y-2 rounded-xl border border-border/70 bg-accent/25 p-3">
              <div className="flex justify-between text-xs font-medium">
                <span className="text-muted-foreground">Simplify Reduction</span>
                <span className="font-mono">{Math.round(props.simplifyRatio * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.1"
                max="0.75"
                step="0.05"
                value={props.simplifyRatio}
                onChange={(e) => props.onSimplifyRatioChange(parseFloat(e.target.value))}
                className="w-full accent-primary"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={props.geometryBusy || compatibility?.hasSkinning}
                  onClick={props.onSimplifyMesh}
                  className="flex-1 rounded-lg bg-primary py-1.5 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-40"
                >
                  {props.geometryBusy ? "Simplifying..." : "Simplify Mesh (Worker)"}
                </button>
                {props.geometryBusy && (
                  <button
                    type="button"
                    onClick={props.onCancelGeometry}
                    className="rounded-lg border border-destructive/40 px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={props.geometryBusy || compatibility?.hasSkinning || stats.meshCount < 2}
              onClick={props.onMergeMeshes}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-border bg-background py-2 text-xs font-medium transition hover:bg-accent disabled:opacity-40"
            >
              <Layers className="size-3.5 text-primary" />
              Merge Visible Meshes
            </button>
          </div>
        )}

        {/* SPECS & COMPATIBILITY TAB */}
        {activeTab === "specs" && (
          <div className="space-y-4">
            {/* Geometry Stats */}
            <div className="rounded-xl border border-border/80 bg-background/60 p-3.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Model Specs
              </h3>
              <dl className="mt-2.5 grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-muted-foreground">Triangles</dt>
                  <dd className="font-mono font-medium tabular-nums">{stats.triangles.toLocaleString()}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Vertices</dt>
                  <dd className="font-mono font-medium tabular-nums">{stats.vertices.toLocaleString()}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Mesh Parts</dt>
                  <dd className="font-mono font-medium tabular-nums">{stats.meshCount}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Dimensions</dt>
                  <dd className="font-mono font-medium tabular-nums text-[11px]">
                    {stats.dimensions.x} × {stats.dimensions.y} × {stats.dimensions.z}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Compatibility Report */}
            {compatibility && (
              <div className="rounded-xl border border-border/80 bg-background/60 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Compatibility Report
                  </h3>
                  <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-bold text-primary">
                    {compatibility.format}
                  </span>
                </div>

                <dl className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Geometry</dt>
                    <dd className="font-medium">{compatibility.geometryStatus}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Part Selection</dt>
                    <dd className="font-medium">{compatibility.individualMeshSelection}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Material Editing</dt>
                    <dd className="font-medium">{compatibility.materialEditing}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Geometry Editing</dt>
                    <dd className="font-medium">{compatibility.geometryEditing}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Complexity</dt>
                    <dd className="font-medium">
                      {compatibility.complexity} (~{compatibility.estimatedMemoryMB} MB)
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Animations</dt>
                    <dd className="font-medium">
                      {compatibility.hasAnimations ? `${compatibility.animationCount} clip(s)` : "None"}
                    </dd>
                  </div>
                </dl>

                {compatibility.warnings.length > 0 && (
                  <div className="space-y-1 rounded-lg bg-amber-500/10 p-2 text-[11px] text-amber-600 dark:text-amber-400">
                    {compatibility.warnings.map((w, i) => (
                      <p key={i}>• {w}</p>
                    ))}
                  </div>
                )}

                {compatibility.notes.length > 0 && (
                  <div className="space-y-1 text-[11px] text-muted-foreground">
                    {compatibility.notes.map((n, i) => (
                      <p key={i}>• {n}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Performance Telemetry */}
            {performanceMetrics && (
              <div className="rounded-xl border border-border/80 bg-background/60 p-3.5 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Viewport Performance
                </h3>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Render Speed</span>
                  <span className="font-mono font-medium">
                    {performanceMetrics.fps} FPS ({performanceMetrics.avgFrameMs} ms)
                  </span>
                </div>
                {performanceMetrics.recommendedProfile &&
                  performanceMetrics.recommendedProfile !== performanceProfile && (
                    <button
                      type="button"
                      onClick={() => props.onProfileChange(performanceMetrics.recommendedProfile!)}
                      className="w-full rounded-lg bg-primary/15 py-1.5 text-[11px] font-semibold text-primary hover:bg-primary/25 transition"
                    >
                      Switch to {performanceMetrics.recommendedProfile.toUpperCase()} mode for smoother speed
                    </button>
                  )}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
