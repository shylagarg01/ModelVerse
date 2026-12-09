import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import {
  AlertCircle,
  Box,
  Download,
  ExternalLink,
  Grid,
  History,
  Maximize2,
  Minimize2,
  ShieldAlert,
  X,
} from "lucide-react";
import { api, type Asset } from "../search/api";
import {
  universalLoader,
  type PreviewDependency,
  type PreviewDescriptor,
} from "../../lib/loaders/universal-model-loader";
import { EditorScene } from "./engine/EditorScene";
import { CompatibilityAnalyzer } from "./engine/CompatibilityAnalyzer";
import { SelectionManager } from "./engine/SelectionManager";
import {
  TransformManager,
  applyTransformSnapshot,
  captureTransformSnapshot,
} from "./engine/TransformManager";
import { HierarchyManager } from "./engine/HierarchyManager";
import {
  MATERIAL_PRESETS,
  MaterialManager,
  type MaterialInspection,
  type MaterialPatch,
  type TextureSlotName,
} from "./engine/MaterialManager";
import {
  LIGHTING_PRESETS,
  LightingManager,
  createInitialLightingState,
} from "./engine/LightingManager";
import { GeometryManager } from "./engine/GeometryManager";
import {
  ChangeLightingCommand,
  ChangeMaterialCommand,
  DeleteObjectCommand,
  DuplicateObjectCommand,
  HistoryManager,
  RenameObjectCommand,
  ToggleVisibilityCommand,
  TransformObjectCommand,
} from "./engine/HistoryManager";
import type { PerformanceMetrics } from "./engine/PerformanceManager";
import { ExportManager } from "./engine/ExportManager";
import { ProjectStorage, type SavedProjectRecord } from "./storage/ProjectStorage";
import type {
  CompatibilityReport,
  EditorStats,
  HierarchyNode,
  LightingPresetId,
  LightingState,
  MaterialPresetId,
  PerformanceProfileId,
  TransformMode,
  TransformSnapshot,
  ViewportBackground,
} from "./engine/types";
import { PRESETS } from "./presets";
import { LeftToolStrip, TopToolbar } from "./EditorToolbar";
import { PropertiesPanel, type PropertiesTab } from "./PropertiesPanel";

const DEFAULT_TRANSFORM: TransformSnapshot = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
};

export default function ModelEditor() {
  const mountRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Engine manager refs
  const editorSceneRef = useRef<EditorScene | null>(null);
  const selectionRef = useRef<SelectionManager | null>(null);
  const transformRef = useRef<TransformManager | null>(null);
  const lightingRef = useRef<LightingManager | null>(null);
  const hierarchyMgr = useRef(new HierarchyManager());
  const materialMgr = useRef(new MaterialManager());
  const geometryMgr = useRef(new GeometryManager());
  const analyzerRef = useRef(new CompatibilityAnalyzer());
  const exportMgr = useRef(new ExportManager());
  const storageRef = useRef(new ProjectStorage());
  const historyRef = useRef<HistoryManager | null>(null);

  const loaderCleanupRef = useRef<(() => void) | null>(null);
  const animationsRef = useRef<THREE.AnimationClip[]>([]);
  const currentFormatRef = useRef<string>("procedural");
  const dragMaterialBeforeRef = useRef<Map<THREE.Material, MaterialPatch> | null>(null);
  const dragTransformBeforeRef = useRef<TransformSnapshot | null>(null);

  // UI state
  const [modelName, setModelName] = useState("Geometric Prism");
  const [selectedPreset, setSelectedPreset] = useState("prism");
  const [loading, setLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState("Loading model...");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [previewModal, setPreviewModal] = useState<{
    isOpen: boolean;
    code?: string;
    title: string;
    description: string;
    canDownload: boolean;
    downloadUrl?: string;
    externalUrl?: string;
    actionLabel?: string;
    actionUrl?: string;
    assetTitle?: string;
    provider?: string;
  }>({
    isOpen: false,
    title: "",
    description: "",
    canDownload: false,
  });

  // Viewport & Performance
  const [showGrid, setShowGrid] = useState(true);
  const [viewportBg, setViewportBg] = useState<ViewportBackground>("light");
  const [performanceProfile, setPerformanceProfile] = useState<PerformanceProfileId>("balanced");
  const [performanceMetrics, setPerformanceMetrics] = useState<PerformanceMetrics | null>(null);

  // Hierarchy & Selection
  const [hierarchy, setHierarchy] = useState<HierarchyNode[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(null);
  const [targetWholeModel, setTargetWholeModel] = useState(false);
  const [activeTab, setActiveTab] = useState<PropertiesTab>("material");

  // Transform
  const [transformMode, setTransformMode] = useState<TransformMode>("select");
  const [snapEnabled, setSnapEnabled] = useState(false);
  const [transformSnap, setTransformSnap] = useState<TransformSnapshot>(DEFAULT_TRANSFORM);

  // Material
  const [materialSlots, setMaterialSlots] = useState<MaterialInspection[]>([]);
  const [selectedMaterialSlot, setSelectedMaterialSlot] = useState(0);

  // Lighting
  const [lightingState, setLightingState] = useState<LightingState>(createInitialLightingState);

  // Geometry
  const [geometryBusy, setGeometryBusy] = useState(false);
  const [simplifyRatio, setSimplifyRatio] = useState(0.35);

  // Stats & Compatibility
  const [stats, setStats] = useState<EditorStats>({
    triangles: 0,
    vertices: 0,
    meshCount: 0,
    dimensions: { x: 0, y: 0, z: 0 },
  });
  const [compatibility, setCompatibility] = useState<CompatibilityReport | null>(null);

  // History & Storage & Export
  const [historyTick, setHistoryTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [recoverableProject, setRecoverableProject] = useState<SavedProjectRecord | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportSuccess, setExportSuccess] = useState(false);

  const getActiveTargetObject = useCallback((): THREE.Object3D | null => {
    const root = editorSceneRef.current?.getModel() ?? null;
    if (!root) return null;
    if (targetWholeModel || !primarySelectedId) return root;
    return hierarchyMgr.current.findObject(root, primarySelectedId) ?? root;
  }, [primarySelectedId, targetWholeModel]);

  const refreshStatsAndHierarchy = useCallback(() => {
    const sceneMgr = editorSceneRef.current;
    const root = sceneMgr?.getModel() ?? null;
    if (!root) {
      setHierarchy([]);
      setStats({ triangles: 0, vertices: 0, meshCount: 0, dimensions: { x: 0, y: 0, z: 0 } });
      setCompatibility(null);
      return;
    }

    setHierarchy(hierarchyMgr.current.buildTree(root));

    let triangles = 0;
    let vertices = 0;
    let meshCount = 0;
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshCount++;
        const g = (obj as THREE.Mesh).geometry;
        if (g) {
          if (g.index) triangles += g.index.count / 3;
          else if (g.attributes.position) triangles += g.attributes.position.count / 3;
          if (g.attributes.position) vertices += g.attributes.position.count;
        }
      }
    });

    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    if (!box.isEmpty()) box.getSize(size);

    setStats({
      triangles: Math.round(triangles),
      vertices: Math.round(vertices),
      meshCount,
      dimensions: {
        x: Number(size.x.toFixed(2)),
        y: Number(size.y.toFixed(2)),
        z: Number(size.z.toFixed(2)),
      },
    });

    setCompatibility(
      analyzerRef.current.analyze(root, currentFormatRef.current, animationsRef.current)
    );
  }, []);

  const syncTargetInspector = useCallback(() => {
    const target = getActiveTargetObject();
    if (!target) {
      setTransformSnap(DEFAULT_TRANSFORM);
      setMaterialSlots([]);
      return;
    }

    setTransformSnap(captureTransformSnapshot(target));

    let mats: THREE.Material[] = [];
    if ((target as THREE.Mesh).isMesh) {
      mats = materialMgr.current.getMaterialsForObject(target);
    } else {
      target.traverse((child) => {
        if (mats.length === 0 && (child as THREE.Mesh).isMesh) {
          mats = materialMgr.current.getMaterialsForObject(child);
        }
      });
    }

    setMaterialSlots(mats.map((m, i) => materialMgr.current.inspectMaterial(m, i)));
    setSelectedMaterialSlot(0);
  }, [getActiveTargetObject]);

  // Sync inspector & TransformControls whenever selection or whole-model toggle changes
  useEffect(() => {
    syncTargetInspector();
    const target = getActiveTargetObject();
    transformRef.current?.attach(target);
  }, [primarySelectedId, targetWholeModel, getActiveTargetObject, syncTargetInspector]);

  // Initialize Three.js engine once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const history = new HistoryManager(50, () => setHistoryTick((t) => t + 1));
    historyRef.current = history;

    const editorScene = new EditorScene(container, performanceProfile, {
      onFrameMetrics: (metrics) => setPerformanceMetrics(metrics),
    });
    editorSceneRef.current = editorScene;

    const lighting = new LightingManager(editorScene.scene, editorScene.renderer);
    lightingRef.current = lighting;
    editorScene.setManagedLights(lighting.getShadowCastingLights(), lightingState.shadowsEnabled);
    lighting.applyState(lightingState, performanceProfile !== "economy");

    const transformMgr = new TransformManager(
      editorScene.scene,
      editorScene.camera,
      editorScene.renderer.domElement,
      {
        onDraggingChange: (dragging) => editorScene.setTransformDragging(dragging),
        onObjectChange: (obj) => {
          setTransformSnap(captureTransformSnapshot(obj));
          selectionRef.current?.updateHelpers();
        },
        onTransformCommit: (obj, before, after) => {
          const cmd = new TransformObjectCommand(obj, before, after, () => {
            syncTargetInspector();
            selectionRef.current?.updateHelpers();
            editorScene.requestRender();
          });
          history.pushExecuted(cmd);
        },
        requestRender: editorScene.requestRender,
      }
    );
    transformRef.current = transformMgr;

    const selectionMgr = new SelectionManager({
      scene: editorScene.scene,
      camera: editorScene.camera,
      domElement: editorScene.renderer.domElement,
      getModelRoot: () => editorScene.getModel(),
      requestRender: editorScene.requestRender,
      isTransformDragging: () =>
        transformMgr.isDragging() ||
        transformMgr.isPointerOverGizmo() ||
        transformMgr.wasDraggingRecently(),
      onChange: (ev) => {
        setSelectedIds(ev.selectedIds);
        setPrimarySelectedId(ev.primaryId);
        if (ev.primaryId) {
          setTargetWholeModel(false);
        }
      },
    });
    selectionRef.current = selectionMgr;

    return () => {
      selectionMgr.dispose();
      transformMgr.dispose();
      lighting.dispose();
      geometryMgr.current.dispose();
      loaderCleanupRef.current?.();
      editorScene.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setupModelInScene = useCallback(
    (group: THREE.Group, name: string, format = "procedural", animations: THREE.AnimationClip[] = []) => {
      const editorScene = editorSceneRef.current;
      if (!editorScene) return;

      currentFormatRef.current = format;
      animationsRef.current = animations;

      selectionRef.current?.clear();
      transformRef.current?.detach();
      historyRef.current?.clear();

      editorScene.setModel(group);
      setModelName(name);
      setSelectedIds([]);
      setPrimarySelectedId(null);
      setTargetWholeModel(false);

      refreshStatsAndHierarchy();
      syncTargetInspector();
    },
    [refreshStatsAndHierarchy, syncTargetInspector]
  );

  const loadPreset = useCallback(
    (presetId: string) => {
      const preset = PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      setError(null);
      setSelectedPreset(presetId);
      loaderCleanupRef.current?.();
      loaderCleanupRef.current = null;
      setupModelInScene(preset.create(), preset.name, "procedural", []);
    },
    [setupModelInScene]
  );

  const loadModelFromUrl = useCallback(
    async (url: string, name: string, dependencies?: PreviewDependency[]) => {
      setLoading(true);
      setLoadingMessage(`Loading ${name}...`);
      setError(null);

      try {
        const result = await universalLoader.loadFromUrl(url, undefined, {
          dependencies,
          onProgress: (_pct, msg) => setLoadingMessage(msg),
        });
        loaderCleanupRef.current?.();
        loaderCleanupRef.current = result.cleanup;
        setupModelInScene(result.scene, name, result.format, result.animations ?? []);
        setLoading(false);
      } catch (err: unknown) {
        console.error("Error loading 3D model:", err);
        setError(
          err instanceof Error
            ? err.message
            : "Failed to load the 3D model. It may require cross-origin access or direct download."
        );
        setLoading(false);
      }
    },
    [setupModelInScene]
  );

  const hasInitializedRef = useRef(false);

  // Initial URL query parameter handling + IndexedDB recovery check (runs once on mount)
  useEffect(() => {
    if (hasInitializedRef.current) return;
    hasInitializedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const assetId = params.get("asset");
    const modelParam = params.get("model");
    const titleParam = params.get("title");

    if (modelParam) {
      const matchingPreset = PRESETS.find((p) => p.id === modelParam.toLowerCase());
      if (matchingPreset) {
        loadPreset(matchingPreset.id);
        return;
      }
      loadModelFromUrl(modelParam, titleParam || "Custom Model");
      return;
    }

    if (assetId) {
      setLoading(true);
      setLoadingMessage("Resolving 3D model preview...");
      setError(null);

      api<PreviewDescriptor>(`/v1/assets/${encodeURIComponent(assetId)}/preview`)
        .then(async (descriptor) => {
          const title = titleParam || descriptor.title || "3D Model";
          setModelName(title);

          if (descriptor.previewMode === "restricted") {
            setLoading(false);
            setPreviewModal({
              isOpen: true,
              code: descriptor.restrictedReason?.code,
              title: descriptor.restrictedReason?.title || "Direct 3D Preview Unavailable",
              description:
                descriptor.restrictedReason?.description ||
                "This model cannot be displayed directly in the browser editor.",
              canDownload: descriptor.canDownload,
              downloadUrl: descriptor.downloadUrl,
              externalUrl: descriptor.externalUrl,
              actionLabel: descriptor.restrictedReason?.actionLabel,
              actionUrl: descriptor.restrictedReason?.actionUrl,
              assetTitle: title,
              provider: descriptor.provider,
            });
            return;
          }

          try {
            setLoadingMessage(`Loading ${descriptor.format.toUpperCase()} model...`);
            const result = await universalLoader.loadFromDescriptor(descriptor, {
              onProgress: (_pct, msg) => setLoadingMessage(msg),
            });
            loaderCleanupRef.current?.();
            loaderCleanupRef.current = result.cleanup;
            setupModelInScene(result.scene, title, result.format, result.animations ?? []);
            setLoading(false);
          } catch (loadErr: unknown) {
            if (descriptor.canDownload && descriptor.downloadUrl) {
              try {
                const fallbackResult = await universalLoader.loadFromUrl(
                  descriptor.downloadUrl,
                  descriptor.format,
                  {
                    dependencies: descriptor.dependencies,
                    onProgress: (_pct, msg) => setLoadingMessage(msg),
                  }
                );
                loaderCleanupRef.current?.();
                loaderCleanupRef.current = fallbackResult.cleanup;
                setupModelInScene(
                  fallbackResult.scene,
                  title,
                  fallbackResult.format,
                  fallbackResult.animations ?? []
                );
                setLoading(false);
                return;
              } catch {
                // Fall through to modal
              }
            }

            setLoading(false);
            setPreviewModal({
              isOpen: true,
              code: "UNSUPPORTED_FORMAT",
              title: "Model Failed to Display",
              description: `The 3D model files from ${descriptor.provider} could not be parsed for live WebGL editing (${
                loadErr instanceof Error ? loadErr.message : "format error"
              }). You can still download the original files or view them on the source provider.`,
              canDownload: descriptor.canDownload,
              downloadUrl: descriptor.downloadUrl,
              externalUrl: descriptor.externalUrl,
              assetTitle: title,
              provider: descriptor.provider,
            });
          }
        })
        .catch(async () => {
          try {
            const asset = await api<Asset>(`/v1/assets/${encodeURIComponent(assetId)}`);
            const title = titleParam || asset.title;
            const fallbackUrl = `/v1/assets/${encodeURIComponent(assetId)}/download`;
            const result = await universalLoader.loadFromUrl(fallbackUrl, undefined, {
              onProgress: (_pct, msg) => setLoadingMessage(msg),
            });
            loaderCleanupRef.current?.();
            loaderCleanupRef.current = result.cleanup;
            setupModelInScene(result.scene, title, result.format, result.animations ?? []);
            setLoading(false);
          } catch {
            setLoading(false);
            setPreviewModal({
              isOpen: true,
              code: "PROVIDER_UNAVAILABLE",
              title: "Could Not Retrieve Asset",
              description:
                "The 3D model could not be loaded from the provider. You can load a sample model to explore the 3D Studio.",
              canDownload: false,
              assetTitle: titleParam || "Requested Model",
              provider: assetId.split(":")[0] || "Unknown",
            });
          }
        });
      return;
    }

    loadPreset("prism");

    // Check for recoverable autosave
    storageRef.current.loadLatestCheckpoint().then((saved) => {
      if (saved && saved.glbBuffer) {
        setRecoverableProject(saved);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave every 45 seconds when edits have been made
  useEffect(() => {
    if (historyTick === 0) return;
    const timer = window.setTimeout(async () => {
      const model = editorSceneRef.current?.getModel();
      if (!model) return;
      try {
        const res = await storageRef.current.saveCheckpoint({
          name: modelName,
          model,
          lighting: lightingState,
          viewportBg,
          showGrid,
        });
        setLastSavedAt(res.savedAt);
      } catch {
        // Silent autosave failure (user can still manual-save or export)
      }
    }, 45_000);
    return () => window.clearTimeout(timer);
  }, [historyTick, modelName, lightingState, viewportBg, showGrid]);

  // File upload handler
  const handleFileUpload = async (file: File) => {
    const validExts = /\.(glb|gltf|obj|fbx|stl|ply|dae|3mf|usdz|zip)$/i;
    if (!file.name.match(validExts)) {
      setError(
        "Please select a supported 3D file (.glb, .gltf, .obj, .fbx, .stl, .ply, .dae, .3mf, .usdz, .zip)."
      );
      return;
    }
    setLoading(true);
    setLoadingMessage(`Loading ${file.name}...`);
    setError(null);
    try {
      const result = await universalLoader.loadFromFile(file, {
        onProgress: (_pct, msg) => setLoadingMessage(msg),
      });
      loaderCleanupRef.current?.();
      loaderCleanupRef.current = result.cleanup;
      const cleanName = file.name.replace(/\.[^/.]+$/, "");
      setupModelInScene(result.scene, cleanName, result.format, result.animations ?? []);
      setLoading(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load the uploaded 3D file.");
      setLoading(false);
    }
  };

  // Actions
  const handleUndo = useCallback(() => {
    historyRef.current?.undo();
    refreshStatsAndHierarchy();
    syncTargetInspector();
    selectionRef.current?.refreshHelpers();
    editorSceneRef.current?.requestRender();
  }, [refreshStatsAndHierarchy, syncTargetInspector]);

  const handleRedo = useCallback(() => {
    historyRef.current?.redo();
    refreshStatsAndHierarchy();
    syncTargetInspector();
    selectionRef.current?.refreshHelpers();
    editorSceneRef.current?.requestRender();
  }, [refreshStatsAndHierarchy, syncTargetInspector]);

  const handleDeleteNode = useCallback(
    (uuid: string) => {
      const root = editorSceneRef.current?.getModel();
      if (!root) return;
      const target = hierarchyMgr.current.findObject(root, uuid);
      if (!target || target === root || !target.parent) return;

      const cmd = new DeleteObjectCommand(target.parent, target, () => {
        selectionRef.current?.clear();
        transformRef.current?.detach();
        refreshStatsAndHierarchy();
        editorSceneRef.current?.requestRender();
      });
      historyRef.current?.execute(cmd);
    },
    [refreshStatsAndHierarchy]
  );

  const handleDuplicateNode = useCallback(
    (uuid: string) => {
      const root = editorSceneRef.current?.getModel();
      if (!root) return;
      const target = hierarchyMgr.current.findObject(root, uuid);
      if (!target || target === root || !target.parent) return;

      const dup = hierarchyMgr.current.cloneObject(target);
      const cmd = new DuplicateObjectCommand(target.parent, dup, (selectId) => {
        refreshStatsAndHierarchy();
        if (selectId) {
          selectionRef.current?.select(selectId);
        }
        editorSceneRef.current?.requestRender();
      });
      historyRef.current?.execute(cmd);
    },
    [refreshStatsAndHierarchy]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
        return;
      }

      switch (e.key.toLowerCase()) {
        case "v":
          setTransformMode("select");
          transformRef.current?.setMode("select");
          break;
        case "w":
          setTransformMode("translate");
          transformRef.current?.setMode("translate");
          break;
        case "e":
          setTransformMode("rotate");
          transformRef.current?.setMode("rotate");
          break;
        case "r":
          setTransformMode("scale");
          transformRef.current?.setMode("scale");
          break;
        case "delete":
        case "backspace":
          if (primarySelectedId && !targetWholeModel) {
            handleDeleteNode(primarySelectedId);
          }
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo, handleRedo, handleDeleteNode, primarySelectedId, targetWholeModel]);

  // Transform panel handler
  const handleTransformChange = (next: TransformSnapshot, commit = false) => {
    const target = getActiveTargetObject();
    if (!target) return;
    if (!dragTransformBeforeRef.current) {
      dragTransformBeforeRef.current = captureTransformSnapshot(target);
    }
    applyTransformSnapshot(target, next);
    setTransformSnap(next);
    selectionRef.current?.updateHelpers();
    editorSceneRef.current?.requestRender();

    if (commit && dragTransformBeforeRef.current) {
      const before = dragTransformBeforeRef.current;
      dragTransformBeforeRef.current = null;
      const cmd = new TransformObjectCommand(target, before, next, () => {
        syncTargetInspector();
        selectionRef.current?.updateHelpers();
        editorSceneRef.current?.requestRender();
      });
      historyRef.current?.pushExecuted(cmd);
    }
  };

  // Material handlers
  const handleMaterialPatch = (patch: MaterialPatch, commit = false, label = "Change Material") => {
    const target = getActiveTargetObject();
    if (!target) return;

    const targetMats: THREE.Material[] = [];
    target.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mats = materialMgr.current.getMaterialsForObject(obj);
        if (targetWholeModel || !primarySelectedId) {
          targetMats.push(...mats);
        } else {
          const mat = mats[selectedMaterialSlot] ?? mats[0];
          if (mat) targetMats.push(mat);
        }
      }
    });

    const uniqueMats = Array.from(new Set(targetMats));
    if (uniqueMats.length === 0) return;

    if (!dragMaterialBeforeRef.current) {
      const map = new Map<THREE.Material, MaterialPatch>();
      for (const m of uniqueMats) {
        const insp = materialMgr.current.inspectMaterial(m);
        map.set(m, {
          color: insp.color,
          roughness: insp.roughness,
          metalness: insp.metalness,
          opacity: insp.opacity,
          transparent: insp.transparent,
          emissive: insp.emissive,
          emissiveIntensity: insp.emissiveIntensity,
          wireframe: insp.wireframe,
          flatShading: insp.flatShading,
        });
      }
      dragMaterialBeforeRef.current = map;
    }

    for (const m of uniqueMats) {
      materialMgr.current.applyPatch(m, patch);
    }
    syncTargetInspector();
    editorSceneRef.current?.requestRender();

    if (commit && dragMaterialBeforeRef.current) {
      const beforeMap = dragMaterialBeforeRef.current;
      dragMaterialBeforeRef.current = null;
      const snapshots = uniqueMats.map((m) => {
        const insp = materialMgr.current.inspectMaterial(m);
        return {
          material: m,
          before: beforeMap.get(m) ?? {},
          after: {
            color: insp.color,
            roughness: insp.roughness,
            metalness: insp.metalness,
            opacity: insp.opacity,
            transparent: insp.transparent,
            emissive: insp.emissive,
            emissiveIntensity: insp.emissiveIntensity,
            wireframe: insp.wireframe,
            flatShading: insp.flatShading,
          },
        };
      });
      const cmd = new ChangeMaterialCommand(
        snapshots,
        (m, p) => materialMgr.current.applyPatch(m, p),
        () => {
          syncTargetInspector();
          editorSceneRef.current?.requestRender();
        },
        label
      );
      historyRef.current?.pushExecuted(cmd);
    }
  };

  const handleApplyMaterialPreset = (presetId: MaterialPresetId) => {
    const preset = MATERIAL_PRESETS[presetId];
    handleMaterialPatch(preset.patch, true, `Apply ${preset.label}`);
  };

  const handleConvertToPBR = () => {
    const target = getActiveTargetObject();
    if (!target) return;
    let converted = 0;
    target.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const res = materialMgr.current.convertToPBR(obj as THREE.Mesh, selectedMaterialSlot);
        if (res) converted++;
      }
    });
    if (converted > 0) {
      syncTargetInspector();
      refreshStatsAndHierarchy();
      editorSceneRef.current?.requestRender();
      setNotice("Converted material(s) to editable Standard PBR.");
    }
  };

  const handleUploadTexture = async (slot: TextureSlotName, file: File) => {
    const target = getActiveTargetObject();
    if (!target) return;
    try {
      const tex = await materialMgr.current.loadTextureFromFile(file, slot === "map");
      target.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mats = materialMgr.current.getMaterialsForObject(obj);
          const mat = mats[selectedMaterialSlot] ?? mats[0];
          if (mat) materialMgr.current.assignTexture(mat, slot, tex);
        }
      });
      syncTargetInspector();
      refreshStatsAndHierarchy();
      editorSceneRef.current?.requestRender();
    } catch {
      setError("Failed to load texture image.");
    }
  };

  const handleClearTexture = (slot: TextureSlotName) => {
    const target = getActiveTargetObject();
    if (!target) return;
    target.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mats = materialMgr.current.getMaterialsForObject(obj);
        const mat = mats[selectedMaterialSlot] ?? mats[0];
        if (mat) materialMgr.current.assignTexture(mat, slot, null);
      }
    });
    syncTargetInspector();
    refreshStatsAndHierarchy();
    editorSceneRef.current?.requestRender();
  };

  // Lighting handlers
  const applyLighting = (next: LightingState, commit = false) => {
    const prev = lightingState;
    setLightingState(next);
    const allowEnv = performanceProfile !== "economy";
    lightingRef.current?.applyState(next, allowEnv);
    if (lightingRef.current && editorSceneRef.current) {
      editorSceneRef.current.setManagedLights(
        lightingRef.current.getShadowCastingLights(),
        next.shadowsEnabled
      );
    }
    if (commit) {
      historyRef.current?.pushExecuted(
        new ChangeLightingCommand(prev, next, (s) => {
          setLightingState(s);
          lightingRef.current?.applyState(s, performanceProfile !== "economy");
          editorSceneRef.current?.requestRender();
        })
      );
    }
  };

  // Geometry handlers
  const getTargetMeshes = (): THREE.Mesh[] => {
    const target = getActiveTargetObject();
    if (!target) return [];
    const list: THREE.Mesh[] = [];
    target.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) list.push(obj as THREE.Mesh);
    });
    return list;
  };

  const handleSimplifyMesh = async () => {
    const meshes = getTargetMeshes();
    if (meshes.length === 0) return;
    setGeometryBusy(true);
    setError(null);
    try {
      for (const m of meshes) {
        await geometryMgr.current.simplifyMesh(m, simplifyRatio);
      }
      refreshStatsAndHierarchy();
      selectionRef.current?.refreshHelpers();
      editorSceneRef.current?.requestRender();
      setNotice("Mesh simplified successfully.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to simplify mesh.");
    } finally {
      setGeometryBusy(false);
    }
  };

  const handleMergeMeshes = () => {
    const root = editorSceneRef.current?.getModel();
    if (!root) return;
    try {
      const merged = geometryMgr.current.mergeCompatibleMeshes(root);
      const group = new THREE.Group();
      group.name = root.name;
      group.add(merged);
      setupModelInScene(group, modelName, currentFormatRef.current, animationsRef.current);
      setNotice("Visible meshes merged into a single mesh.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to merge meshes.");
    }
  };

  // Save & Recover & Export
  const handleManualSave = async () => {
    const model = editorSceneRef.current?.getModel();
    if (!model) return;
    setSaving(true);
    setError(null);
    try {
      const res = await storageRef.current.saveCheckpoint({
        name: modelName,
        model,
        lighting: lightingState,
        viewportBg,
        showGrid,
      });
      setLastSavedAt(res.savedAt);
      setNotice(`Saved locally (${res.sizeKB} KB).`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save project locally.");
    } finally {
      setSaving(false);
    }
  };

  const handleRecoverSession = async () => {
    if (!recoverableProject) return;
    setLoading(true);
    setLoadingMessage("Restoring saved session...");
    try {
      const model = await storageRef.current.parseSavedModel(recoverableProject);
      if (model) {
        setupModelInScene(model, recoverableProject.name, "glb", []);
        applyLighting(recoverableProject.lighting, false);
        setViewportBg(recoverableProject.viewportBg);
        editorSceneRef.current?.setBackground(recoverableProject.viewportBg);
        setShowGrid(recoverableProject.showGrid);
        editorSceneRef.current?.setGridVisible(recoverableProject.showGrid);
        setLastSavedAt(recoverableProject.updatedAt);
      }
      setRecoverableProject(null);
    } catch {
      setError("Could not restore the saved project.");
    } finally {
      setLoading(false);
    }
  };

  const handleExportGLB = async () => {
    const model = editorSceneRef.current?.getModel();
    if (!model) return;
    setExporting(true);
    setError(null);
    try {
      const res = await exportMgr.current.exportGLB(model, modelName, animationsRef.current);
      exportMgr.current.triggerDownload(res.blob, res.filename);
      if (res.warnings.length > 0) {
        setNotice(res.warnings[0]!);
      }
      setExportSuccess(true);
      setTimeout(() => setExportSuccess(false), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Error exporting GLB model.");
    } finally {
      setExporting(false);
    }
  };

  const activeTargetObj = getActiveTargetObject();
  const selectedObjectName = activeTargetObj?.name || "Selected Part";

  return (
    <div
      className={`flex flex-col bg-background text-foreground ${
        isFullscreen ? "fixed inset-0 z-50 h-screen" : "min-h-[calc(100vh-3.5rem)]"
      }`}
    >
      <input
        type="file"
        ref={fileInputRef}
        accept=".glb,.gltf,.obj,.fbx,.stl,.ply,.dae,.3mf,.usdz,.zip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFileUpload(file);
          e.target.value = "";
        }}
      />

      <TopToolbar
        modelName={modelName}
        selectedPreset={selectedPreset}
        presets={PRESETS}
        canUndo={historyRef.current?.canUndo() ?? false}
        canRedo={historyRef.current?.canRedo() ?? false}
        undoLabel={historyRef.current?.getUndoLabel() ?? null}
        redoLabel={historyRef.current?.getRedoLabel() ?? null}
        saving={saving}
        lastSavedAt={lastSavedAt}
        exporting={exporting}
        exportSuccess={exportSuccess}
        loading={loading}
        performanceProfile={performanceProfile}
        onSelectPreset={loadPreset}
        onUploadClick={() => fileInputRef.current?.click()}
        onResetCamera={() => editorSceneRef.current?.fitCameraToModel()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSave={handleManualSave}
        onExport={handleExportGLB}
        onProfileChange={(profile) => {
          setPerformanceProfile(profile);
          editorSceneRef.current?.setPerformanceProfile(profile, lightingState.shadowsEnabled);
          lightingRef.current?.applyState(lightingState, profile !== "economy");
        }}
      />

      <div className="relative flex flex-1 flex-col overflow-hidden lg:flex-row">
        <LeftToolStrip
          mode={transformMode}
          snapEnabled={snapEnabled}
          targetWholeModel={targetWholeModel}
          hasSelection={Boolean(primarySelectedId)}
          onModeChange={(m) => {
            setTransformMode(m);
            transformRef.current?.setMode(m);
            if (m !== "select" && !primarySelectedId && !targetWholeModel) {
              setTargetWholeModel(true);
            }
          }}
          onToggleSnap={() => {
            const next = !snapEnabled;
            setSnapEnabled(next);
            transformRef.current?.setSnapEnabled(next);
          }}
          onToggleWholeModel={() => setTargetWholeModel((v) => !v)}
          onDuplicate={() => primarySelectedId && handleDuplicateNode(primarySelectedId)}
          onDelete={() => primarySelectedId && handleDeleteNode(primarySelectedId)}
        />

        {/* Center 3D Viewport */}
        <div
          className="relative flex-1 bg-slate-50 dark:bg-zinc-950"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files[0];
            if (file) handleFileUpload(file);
          }}
        >
          <div ref={mountRef} className="size-full cursor-grab active:cursor-grabbing" />

          {/* Floating Viewport Controls */}
          <div className="absolute left-4 top-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-background/85 p-1.5 shadow-lg backdrop-blur-md">
            <button
              type="button"
              onClick={() => {
                const next = !showGrid;
                setShowGrid(next);
                editorSceneRef.current?.setGridVisible(next);
              }}
              className={`flex size-8 items-center justify-center rounded-lg text-xs transition ${
                showGrid ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-accent"
              }`}
              title="Toggle Grid"
            >
              <Grid className="size-4" />
            </button>
            <div className="h-4 w-px bg-border/60" />
            {(
              [
                { id: "light", icon: "☀️", title: "Studio Bright" },
                { id: "studio", icon: "🌲", title: "Forest Studio" },
                { id: "dark", icon: "🌙", title: "Dark Room" },
              ] as const
            ).map((bg) => (
              <button
                key={bg.id}
                type="button"
                onClick={() => {
                  setViewportBg(bg.id);
                  editorSceneRef.current?.setBackground(bg.id);
                }}
                className={`flex size-8 items-center justify-center rounded-lg text-xs transition ${
                  viewportBg === bg.id
                    ? "bg-primary/15 text-primary font-bold"
                    : "text-muted-foreground hover:bg-accent"
                }`}
                title={bg.title}
              >
                {bg.icon}
              </button>
            ))}
            <div className="h-4 w-px bg-border/60" />
            <button
              type="button"
              onClick={() => setIsFullscreen((f) => !f)}
              className="flex size-8 items-center justify-center rounded-lg text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </button>
          </div>

          {/* Session Recovery Banner */}
          {recoverableProject && (
            <div className="absolute right-4 top-4 z-10 flex items-center gap-3 rounded-xl border border-primary/40 bg-card/95 px-3.5 py-2.5 text-xs shadow-lg backdrop-blur">
              <History className="size-4 text-primary shrink-0" />
              <div>
                <p className="font-semibold">Unsaved session found</p>
                <p className="text-[11px] text-muted-foreground">
                  {recoverableProject.name} ·{" "}
                  {new Date(recoverableProject.updatedAt).toLocaleTimeString()}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRecoverSession}
                className="rounded-lg bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90"
              >
                Restore
              </button>
              <button
                type="button"
                onClick={() => {
                  storageRef.current.clearLatestCheckpoint();
                  setRecoverableProject(null);
                }}
                className="text-muted-foreground hover:text-foreground"
                title="Dismiss"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {/* Bottom help bar */}
          <div className="pointer-events-none absolute bottom-4 left-4 hidden rounded-lg border border-border/60 bg-background/80 px-3 py-1.5 text-[11px] text-muted-foreground backdrop-blur-sm sm:block">
            Click part to select · V Select · W Move · E Rotate · R Scale · Ctrl+Z Undo · Drop 3D file to load
          </div>

          {/* Loading Overlay */}
          {loading && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-background/70 backdrop-blur-sm">
              <div className="size-10 animate-spin rounded-full border-4 border-primary/20 border-t-primary" />
              <p className="mt-4 text-sm font-medium text-foreground">{loadingMessage}</p>
            </div>
          )}

          {/* Error Toast */}
          {error && (
            <div className="absolute left-1/2 top-6 z-20 -translate-x-1/2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive shadow-lg backdrop-blur">
              <div className="flex items-center gap-2">
                <AlertCircle className="size-4" />
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="ml-2 underline hover:opacity-80"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Notice Toast */}
          {notice && !error && (
            <div className="absolute left-1/2 top-6 z-20 -translate-x-1/2 rounded-xl border border-primary/30 bg-card/95 px-4 py-2 text-xs font-medium text-foreground shadow-lg backdrop-blur">
              <div className="flex items-center gap-2">
                <span>{notice}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="ml-2 text-primary underline"
                >
                  OK
                </button>
              </div>
            </div>
          )}

          {/* Restricted / Error Preview Modal */}
          {previewModal.isOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
              <div className="relative w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-2xl">
                <button
                  type="button"
                  onClick={() => setPreviewModal((prev) => ({ ...prev, isOpen: false }))}
                  className="absolute right-4 top-4 rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Close dialog"
                >
                  <X className="size-5" />
                </button>

                <div className="flex items-start gap-4">
                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-amber-500">
                    <ShieldAlert className="size-6" />
                  </div>
                  <div>
                    <span className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                      {previewModal.provider
                        ? `${previewModal.provider.toUpperCase()} ASSET`
                        : "MODEL NOTICE"}
                    </span>
                    <h2 className="mt-1 text-lg font-bold text-foreground">{previewModal.title}</h2>
                    {previewModal.assetTitle && (
                      <p className="line-clamp-1 text-xs text-muted-foreground">
                        {previewModal.assetTitle}
                      </p>
                    )}
                  </div>
                </div>

                <div className="mt-4 rounded-xl border border-border/80 bg-background/60 p-4">
                  <p className="text-sm leading-relaxed text-foreground/90">
                    {previewModal.description}
                  </p>
                </div>

                <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
                  {previewModal.canDownload && previewModal.downloadUrl && (
                    <a
                      href={previewModal.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground shadow hover:opacity-95"
                    >
                      <Download className="size-4" />
                      Download Original File
                    </a>
                  )}
                  {previewModal.actionUrl && (
                    <a
                      href={previewModal.actionUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-xs font-semibold text-primary hover:bg-primary/20"
                    >
                      <ExternalLink className="size-4" />
                      {previewModal.actionLabel || "Open Provider Page"}
                    </a>
                  )}
                  {previewModal.externalUrl && !previewModal.actionUrl && (
                    <a
                      href={previewModal.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-2.5 text-xs font-semibold text-foreground hover:bg-accent"
                    >
                      <ExternalLink className="size-4" />
                      View Source Page
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewModal((prev) => ({ ...prev, isOpen: false }));
                      loadPreset("prism");
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-2.5 text-xs font-semibold text-foreground hover:bg-accent"
                  >
                    <Box className="size-4 text-primary" />
                    Load Sample Model
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Properties Panel */}
        <PropertiesPanel
          activeTab={activeTab}
          onTabChange={setActiveTab}
          hierarchy={hierarchy}
          selectedIds={selectedIds}
          targetWholeModel={targetWholeModel}
          selectedObjectName={selectedObjectName}
          onSelectNode={(uuid, multi) => {
            if (multi) selectionRef.current?.toggleSelect(uuid);
            else selectionRef.current?.select(uuid);
            setTargetWholeModel(false);
          }}
          onSelectAll={() => {
            selectionRef.current?.clear();
            setTargetWholeModel(true);
          }}
          onToggleVisibility={(uuid) => {
            const root = editorSceneRef.current?.getModel();
            const obj = hierarchyMgr.current.findObject(root ?? null, uuid);
            if (!obj) return;
            historyRef.current?.execute(
              new ToggleVisibilityCommand(obj, !obj.visible, () => {
                refreshStatsAndHierarchy();
                editorSceneRef.current?.requestRender();
              })
            );
          }}
          onToggleLock={(uuid) => {
            const root = editorSceneRef.current?.getModel();
            const obj = hierarchyMgr.current.findObject(root ?? null, uuid);
            if (!obj) return;
            obj.userData.locked = !obj.userData.locked;
            if (obj.userData.locked && primarySelectedId === uuid) {
              transformRef.current?.detach();
            }
            refreshStatsAndHierarchy();
          }}
          onRenameNode={(uuid, newName) => {
            const root = editorSceneRef.current?.getModel();
            const obj = hierarchyMgr.current.findObject(root ?? null, uuid);
            if (!obj) return;
            historyRef.current?.execute(
              new RenameObjectCommand(obj, obj.name, newName, () => {
                refreshStatsAndHierarchy();
              })
            );
          }}
          onDuplicateNode={handleDuplicateNode}
          onDeleteNode={handleDeleteNode}
          transform={transformSnap}
          onTransformChange={handleTransformChange}
          onResetTransforms={() => handleTransformChange(DEFAULT_TRANSFORM, true)}
          materialSlots={materialSlots}
          selectedMaterialSlot={selectedMaterialSlot}
          onSelectMaterialSlot={setSelectedMaterialSlot}
          onMaterialPatch={handleMaterialPatch}
          onApplyMaterialPreset={handleApplyMaterialPreset}
          onConvertToPBR={handleConvertToPBR}
          onUploadTexture={handleUploadTexture}
          onClearTexture={handleClearTexture}
          lighting={lightingState}
          onLightingChange={applyLighting}
          onApplyLightingPreset={(preset: LightingPresetId) =>
            applyLighting({ preset, ...LIGHTING_PRESETS[preset].state }, true)
          }
          geometryBusy={geometryBusy}
          simplifyRatio={simplifyRatio}
          onSimplifyRatioChange={setSimplifyRatio}
          onRecalculateNormals={() => {
            getTargetMeshes().forEach((m) => geometryMgr.current.recalculateNormals(m));
            editorSceneRef.current?.requestRender();
            setNotice("Recalculated vertex normals.");
          }}
          onFlipNormals={() => {
            getTargetMeshes().forEach((m) => geometryMgr.current.flipNormals(m));
            editorSceneRef.current?.requestRender();
            setNotice("Flipped face normals.");
          }}
          onCenterGeometry={() => {
            getTargetMeshes().forEach((m) => geometryMgr.current.centerGeometry(m));
            selectionRef.current?.refreshHelpers();
            syncTargetInspector();
            editorSceneRef.current?.requestRender();
          }}
          onWeldVertices={() => {
            try {
              getTargetMeshes().forEach((m) => geometryMgr.current.weldVertices(m));
              refreshStatsAndHierarchy();
              editorSceneRef.current?.requestRender();
              setNotice("Welded duplicate vertices.");
            } catch (err: unknown) {
              setError(err instanceof Error ? err.message : "Failed to weld vertices.");
            }
          }}
          onSimplifyMesh={handleSimplifyMesh}
          onMergeMeshes={handleMergeMeshes}
          onCancelGeometry={() => {
            geometryMgr.current.cancelWorkerJobs();
            setGeometryBusy(false);
          }}
          stats={stats}
          compatibility={compatibility}
          performanceProfile={performanceProfile}
          performanceMetrics={performanceMetrics}
          onProfileChange={(profile) => {
            setPerformanceProfile(profile);
            editorSceneRef.current?.setPerformanceProfile(profile, lightingState.shadowsEnabled);
            lightingRef.current?.applyState(lightingState, profile !== "economy");
          }}
        />
      </div>
    </div>
  );
}
