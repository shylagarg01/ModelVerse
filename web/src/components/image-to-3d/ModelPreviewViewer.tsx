import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Grid, RotateCcw, SunMedium, Moon, Box } from "lucide-react";
import { EditorScene } from "@/components/editor/engine/EditorScene";
import {
  LightingManager,
  createInitialLightingState,
} from "@/components/editor/engine/LightingManager";
import type { ViewportBackground } from "@/components/editor/engine/types";
import { normalizeSceneObject } from "@/lib/loaders/universal-model-loader";

export interface ModelStats {
  meshes: number;
  vertices: number;
  triangles: number;
}

interface ModelPreviewViewerProps {
  glbBuffer: ArrayBuffer | null;
  onViewerError?: (message: string) => void;
  onModelLoaded?: (stats: ModelStats) => void;
}

export function ModelPreviewViewer({
  glbBuffer,
  onViewerError,
  onModelLoaded,
}: ModelPreviewViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorSceneRef = useRef<EditorScene | null>(null);
  const lightingRef = useRef<LightingManager | null>(null);

  const [showGrid, setShowGrid] = useState(true);
  const [background, setBackground] = useState<ViewportBackground>("studio");
  const [parsing, setParsing] = useState(false);
  const [stats, setStats] = useState<ModelStats | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new EditorScene(container, "balanced");
    const lighting = new LightingManager(scene.scene, scene.renderer);
    const lightingState = createInitialLightingState();
    lighting.applyState(lightingState, true);
    scene.setManagedLights(lighting.getShadowCastingLights(), true);
    scene.setBackground("studio");
    scene.setGridVisible(true);

    editorSceneRef.current = scene;
    lightingRef.current = lighting;

    return () => {
      lighting.dispose();
      scene.dispose();
      lightingRef.current = null;
      editorSceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    editorSceneRef.current?.setGridVisible(showGrid);
  }, [showGrid]);

  useEffect(() => {
    editorSceneRef.current?.setBackground(background);
  }, [background]);

  useEffect(() => {
    const scene = editorSceneRef.current;
    if (!scene || !glbBuffer) {
      setStats(null);
      return;
    }

    let cancelled = false;
    setParsing(true);
    const loader = new GLTFLoader();

    // Clone the ArrayBuffer because GLTFLoader.parse may transfer or read slices
    const copy = glbBuffer.slice(0);

    loader.parse(
      copy,
      "",
      (gltf) => {
        if (cancelled) return;
        const root = gltf.scene || new THREE.Group();
        const group = new THREE.Group();
        group.add(root);
        normalizeSceneObject(group);

        let meshes = 0;
        let vertices = 0;
        let triangles = 0;
        group.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            meshes += 1;
            const pos = mesh.geometry?.attributes?.position;
            if (pos) vertices += pos.count;
            if (mesh.geometry?.index) {
              triangles += Math.floor(mesh.geometry.index.count / 3);
            } else if (pos) {
              triangles += Math.floor(pos.count / 3);
            }
          }
        });

        scene.setModel(group);
        const computed = { meshes, vertices, triangles };
        setStats(computed);
        onModelLoaded?.(computed);
        setParsing(false);
      },
      (err) => {
        if (cancelled) return;
        setParsing(false);
        const message =
          err instanceof Error
            ? `Could not render generated GLB: ${err.message}`
            : "Could not render the generated GLB model.";
        onViewerError?.(message);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [glbBuffer, onModelLoaded, onViewerError]);

  function handleResetView() {
    editorSceneRef.current?.fitCameraToModel();
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-border/80 bg-card shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <Box className="size-4 text-primary" />
          <span>Interactive 3D Preview</span>
          {stats && (
            <span className="rounded-md bg-primary/10 px-2 py-0.5 font-mono text-[11px] text-primary">
              {stats.vertices.toLocaleString()} verts · {stats.triangles.toLocaleString()} tris
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
              showGrid
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            }`}
            title="Toggle floor grid"
          >
            <Grid className="size-3.5" />
            <span>Grid</span>
          </button>

          <button
            type="button"
            onClick={() => setBackground((b) => (b === "light" ? "studio" : "light"))}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-muted-foreground transition hover:text-foreground"
            title="Toggle viewport background"
          >
            {background === "light" ? <Moon className="size-3.5" /> : <SunMedium className="size-3.5" />}
            <span>{background === "light" ? "Dark BG" : "Light BG"}</span>
          </button>

          <button
            type="button"
            onClick={handleResetView}
            disabled={!glbBuffer}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-foreground transition hover:bg-accent disabled:opacity-50"
            title="Reset camera view"
          >
            <RotateCcw className="size-3.5" />
            <span>Reset View</span>
          </button>
        </div>
      </div>

      <div className="relative h-[380px] w-full sm:h-[440px]">
        <div ref={containerRef} className="size-full cursor-grab active:cursor-grabbing" />

        {!glbBuffer && !parsing && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
            <div className="rounded-2xl border border-border/60 bg-background/85 px-6 py-5 backdrop-blur-sm">
              <Box className="mx-auto size-8 text-primary/70" />
              <p className="mt-2 text-sm font-bold text-foreground">No 3D model generated yet</p>
              <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                Upload a 2D image and click Generate 3D Model to inspect the AI-reconstructed mesh here.
              </p>
            </div>
          </div>
        )}

        {parsing && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/70 backdrop-blur-xs">
            <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-foreground shadow-sm">
              <div className="size-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <span>Parsing GLB geometry...</span>
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-border/70 bg-muted/30 px-4 py-2 text-[11px] text-muted-foreground">
        Drag to rotate · Scroll to zoom · Right-drag to pan
      </div>
    </div>
  );
}
