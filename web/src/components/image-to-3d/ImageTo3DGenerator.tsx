import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
} from "lucide-react";
import { api, formatBytes, getKey } from "@/components/search/api";
import { ModelPreviewViewer, type ModelStats } from "./ModelPreviewViewer";

interface ImageTo3DStatus {
  enabled: boolean;
  ready: boolean;
  reasonCode?: string;
  message: string;
  device: string;
  maxUploadMb: number;
  acceptedMimeTypes: string[];
}

type GenerationStage =
  | "idle"
  | "uploading"
  | "preparing_model"
  | "processing_image"
  | "generating_geometry"
  | "exporting_glb"
  | "completed";

const STAGE_SEQUENCE: { key: GenerationStage; label: string; detail: string }[] = [
  { key: "uploading", label: "Uploading image", detail: "Sending image securely to the ModelVerse server" },
  { key: "preparing_model", label: "Preparing model", detail: "Initializing local TripoSR weights & runtime" },
  { key: "processing_image", label: "Processing image", detail: "Segmenting foreground and normalizing framing" },
  { key: "generating_geometry", label: "Generating geometry", detail: "Running TripoSR neural 3D reconstruction" },
  { key: "exporting_glb", label: "Exporting GLB", detail: "Extracting mesh and encoding binary glTF (.glb)" },
  { key: "completed", label: "Completed", detail: "3D GLB model ready for inspection and download" },
];

const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const ACCEPTED_EXT_RE = /\.(png|jpe?g|webp)$/i;

function extractFilenameFromHeader(disposition: string | null, fallbackName: string): string {
  if (disposition) {
    const match = /filename="?([^";\r\n]+)"?/i.exec(disposition);
    if (match?.[1]) return match[1].trim();
  }
  const stem = fallbackName.replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "");
  return `${stem || "modelverse-3d"}-mesh.glb`;
}

export default function ImageTo3DGenerator({ compact = false }: { compact?: boolean }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);
  const stageTimersRef = useRef<number[]>([]);

  const [status, setStatus] = useState<ImageTo3DStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [stage, setStage] = useState<GenerationStage>("idle");
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [generatedGlb, setGeneratedGlb] = useState<ArrayBuffer | null>(null);
  const [generatedFilename, setGeneratedFilename] = useState<string>("modelverse-3d-mesh.glb");
  const [generationMeta, setGenerationMeta] = useState<{
    tookMs?: number;
    device?: string;
    bytes: number;
  } | null>(null);
  const [modelStats, setModelStats] = useState<ModelStats | null>(null);

  const maxUploadMb = status?.maxUploadMb ?? 10;
  const maxUploadBytes = maxUploadMb * 1024 * 1024;

  const clearStageTimers = useCallback(() => {
    for (const id of stageTimersRef.current) {
      window.clearTimeout(id);
    }
    stageTimersRef.current = [];
  }, []);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const data = await api<ImageTo3DStatus>("/v1/image-to-3d/status");
      setStatus(data);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Could not check Image-to-3D server readiness.");
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    return () => clearStageTimers();
  }, [loadStatus, clearStageTimers]);

  const validateAndSelectFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      setErrorMsg(null);

      const typeOk = file.type ? ACCEPTED_TYPES.has(file.type.toLowerCase()) : ACCEPTED_EXT_RE.test(file.name);
      if (!typeOk && !ACCEPTED_EXT_RE.test(file.name)) {
        setErrorMsg("Unsupported image format. Please choose a PNG, JPG/JPEG, or WEBP image.");
        return;
      }

      if (file.size === 0) {
        setErrorMsg("The selected file is empty. Please choose a valid image.");
        return;
      }

      if (file.size > maxUploadBytes) {
        setErrorMsg(`Image exceeds the maximum allowed size of ${maxUploadMb} MB.`);
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        setPreviewDataUrl(typeof reader.result === "string" ? reader.result : null);
        setSelectedFile(file);
        setGeneratedGlb(null);
        setGenerationMeta(null);
        setModelStats(null);
        setStage("idle");
      };
      reader.onerror = () => {
        setErrorMsg("Could not read the selected image file.");
      };
      reader.readAsDataURL(file);
    },
    [maxUploadBytes, maxUploadMb],
  );

  function handleClearImage() {
    if (isGenerating) return;
    setSelectedFile(null);
    setPreviewDataUrl(null);
    setGeneratedGlb(null);
    setGenerationMeta(null);
    setModelStats(null);
    setErrorMsg(null);
    setStage("idle");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleOpenPicker() {
    if (isGenerating) return;
    fileInputRef.current?.click();
  }

  function startHonestPostUploadStages() {
    clearStageTimers();
    setStage("preparing_model");
    stageTimersRef.current.push(
      window.setTimeout(() => setStage("processing_image"), 2500),
      window.setTimeout(() => setStage("generating_geometry"), 6500),
      window.setTimeout(() => setStage("exporting_glb"), 18000),
    );
  }

  async function handleGenerate() {
    if (!selectedFile || isGenerating || inFlightRef.current) return;
    if (status && !status.ready) {
      setErrorMsg(status.message);
      return;
    }

    inFlightRef.current = true;
    setIsGenerating(true);
    setErrorMsg(null);
    setGeneratedGlb(null);
    setGenerationMeta(null);
    setModelStats(null);
    setStage("uploading");

    try {
      const formData = new FormData();
      formData.append("image", selectedFile, selectedFile.name);

      const responseData = await new Promise<{
        buffer: ArrayBuffer;
        filename: string;
        tookMs?: number;
        device?: string;
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/v1/image-to-3d/generate");
        xhr.responseType = "arraybuffer";
        xhr.setRequestHeader("x-asset-client", "web");
        const apiKey = getKey();
        if (apiKey) xhr.setRequestHeader("x-api-key", apiKey);

        xhr.upload.onload = () => {
          startHonestPostUploadStages();
        };

        xhr.onload = () => {
          clearStageTimers();
          if (xhr.status >= 200 && xhr.status < 300) {
            const buffer = xhr.response as ArrayBuffer;
            if (!buffer || buffer.byteLength < 12) {
              reject(new Error("Server returned an empty GLB response."));
              return;
            }
            const filename = extractFilenameFromHeader(
              xhr.getResponseHeader("content-disposition"),
              selectedFile.name,
            );
            const tookHeader = xhr.getResponseHeader("x-generation-ms");
            const deviceHeader = xhr.getResponseHeader("x-image-to-3d-device") ?? undefined;
            resolve({
              buffer,
              filename,
              tookMs: tookHeader ? Number(tookHeader) : undefined,
              device: deviceHeader,
            });
            return;
          }

          let message = `Generation failed (HTTP ${xhr.status}).`;
          try {
            const text = new TextDecoder().decode(xhr.response as ArrayBuffer);
            const parsed = JSON.parse(text) as { error?: string };
            if (parsed.error) message = parsed.error;
          } catch {
            // keep generic HTTP message
          }
          reject(new Error(message));
        };

        xhr.onerror = () => {
          clearStageTimers();
          reject(new Error("Network error while communicating with the ModelVerse backend."));
        };

        xhr.ontimeout = () => {
          clearStageTimers();
          reject(new Error("Request timed out waiting for 3D generation to complete."));
        };

        xhr.send(formData);
      });

      setGeneratedGlb(responseData.buffer);
      setGeneratedFilename(responseData.filename);
      setGenerationMeta({
        tookMs: responseData.tookMs,
        device: responseData.device,
        bytes: responseData.buffer.byteLength,
      });
      setStage("completed");
    } catch (err) {
      clearStageTimers();
      setStage("idle");
      setErrorMsg(err instanceof Error ? err.message : "Failed to generate 3D model.");
    } finally {
      clearStageTimers();
      inFlightRef.current = false;
      setIsGenerating(false);
    }
  }

  function handleDownloadGlb() {
    if (!generatedGlb) return;
    const blob = new Blob([generatedGlb], { type: "model/gltf-binary" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = generatedFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const handleViewerError = useCallback((message: string) => {
    setErrorMsg(message);
  }, []);

  const handleModelLoaded = useCallback((stats: ModelStats) => {
    setModelStats(stats);
  }, []);

  const currentStageIndex = STAGE_SEQUENCE.findIndex((s) => s.key === stage);

  return (
    <div className={compact ? "space-y-6" : "mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8 space-y-6"}>
      {/* Header Banner */}
      <div className="flex flex-col justify-between gap-4 rounded-3xl border border-border/80 bg-card p-6 shadow-xs sm:flex-row sm:items-center">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-xs font-bold text-primary">
            <Sparkles className="size-3.5" />
            <span>TripoSR AI Reconstruction</span>
          </div>
          <h1 className="mt-2 text-2xl font-black tracking-tight text-foreground sm:text-3xl">
            Image to 3D Generator
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Upload a single 2D object image to reconstruct a 3D mesh with local TripoSR AI inference, inspect it interactively, and export a GLB file.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {statusLoading ? (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-muted/50 px-3 py-2 text-xs font-semibold text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              Checking AI Engine...
            </span>
          ) : status?.ready ? (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-bold text-primary">
              <CheckCircle2 className="size-3.5" />
              AI Ready ({status.device.toUpperCase()})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-600 dark:text-amber-400">
              <Wrench className="size-3.5" />
              AI Setup Required
            </span>
          )}

          <button
            type="button"
            onClick={() => void loadStatus()}
            disabled={statusLoading || isGenerating}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-accent disabled:opacity-50"
            title="Refresh AI status"
          >
            <RefreshCw className={`size-3.5 ${statusLoading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* AI Setup / Status Notice when not ready */}
      {!statusLoading && (statusError || (status && !status.ready)) && (
        <div
          role="status"
          className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-5 text-sm"
        >
          <div className="flex items-start gap-3">
            <Wrench className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-2">
              <p className="font-bold text-foreground">
                {statusError ? "Unable to reach Image-to-3D status endpoint" : "Local TripoSR AI environment is not ready"}
              </p>
              <p className="text-xs text-muted-foreground">
                {statusError ?? status?.message}
              </p>
              <div className="rounded-xl border border-border/80 bg-card px-3.5 py-2.5 font-mono text-xs text-foreground">
                powershell -ExecutionPolicy Bypass -File scripts/setup-ai.ps1
              </div>
              <p className="text-[11px] text-muted-foreground">
                The rest of ModelVerse (search, marketplace, 3D editor, and downloads) works normally without AI setup.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Error Alert */}
      {errorMsg && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-2xl border border-destructive/35 bg-destructive/10 p-4 text-xs text-destructive"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-bold">Generation Error</p>
              <p className="mt-0.5">{errorMsg}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="font-bold hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Column: Upload + Generate + Stage Tracker */}
        <div className="space-y-5 lg:col-span-5">
          <section className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-foreground">1. Upload Reference Image</h2>
              <span className="text-[11px] font-medium text-muted-foreground">
                PNG, JPG, WEBP · Max {maxUploadMb} MB
              </span>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => validateAndSelectFile(e.target.files?.[0])}
            />

            {!selectedFile || !previewDataUrl ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!isGenerating) setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (!isGenerating) {
                    validateAndSelectFile(e.dataTransfer.files?.[0]);
                  }
                }}
                onClick={handleOpenPicker}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenPicker();
                  }
                }}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 text-center transition ${
                  isDragging
                    ? "border-primary bg-primary/10"
                    : "border-border bg-muted/25 hover:border-primary/60 hover:bg-muted/45"
                }`}
              >
                <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <Upload className="size-6" />
                </div>
                <p className="mt-3 text-sm font-bold text-foreground">
                  Drop your image here or click to browse
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Best results: single centered object with clear silhouette
                </p>
                <span className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground shadow-xs">
                  <ImageIcon className="size-3.5" />
                  Browse Files
                </span>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="relative overflow-hidden rounded-2xl border border-border bg-muted/40">
                  <img
                    src={previewDataUrl}
                    alt={`Uploaded reference: ${selectedFile.name}`}
                    className="max-h-64 w-full object-contain bg-muted/20"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-bold text-foreground" title={selectedFile.name}>
                      {selectedFile.name}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {formatBytes(selectedFile.size)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleOpenPicker}
                      disabled={isGenerating}
                      className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11px] font-semibold text-foreground transition hover:bg-accent disabled:opacity-50"
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      onClick={handleClearImage}
                      disabled={isGenerating}
                      className="inline-flex items-center gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] font-semibold text-destructive transition hover:bg-destructive/15 disabled:opacity-50"
                    >
                      <Trash2 className="size-3" />
                      Remove
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Generate Action & Honest Processing Stages */}
          <section className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs space-y-4">
            <h2 className="text-sm font-bold text-foreground">2. Generate 3D Model</h2>

            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={!selectedFile || isGenerating || (status !== null && !status.ready)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-bold text-primary-foreground shadow-sm transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  <span>Generating 3D Mesh...</span>
                </>
              ) : (
                <>
                  <Sparkles className="size-4" />
                  <span>Generate 3D Model</span>
                </>
              )}
            </button>

            <p className="text-[11px] leading-relaxed text-muted-foreground">
              TripoSR estimates plausible 3D geometry from a single 2D view; hidden back surfaces are inferred by the model. CPU generation typically takes 30–120 seconds.
            </p>

            {stage !== "idle" && (
              <div className="space-y-2 rounded-xl border border-border/70 bg-muted/25 p-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  Processing Status
                </p>
                <ul className="space-y-1.5 text-xs">
                  {STAGE_SEQUENCE.map((step, idx) => {
                    const isDone =
                      stage === "completed" || (currentStageIndex > idx && currentStageIndex !== -1);
                    const isActive = stage === step.key && stage !== "completed";

                    return (
                      <li key={step.key} className="flex items-start gap-2">
                        {isDone ? (
                          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        ) : isActive ? (
                          <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-primary" />
                        ) : (
                          <span className="mt-1.5 ml-1 size-1.5 shrink-0 rounded-full bg-border" />
                        )}
                        <div>
                          <span
                            className={
                              isDone || isActive
                                ? "font-semibold text-foreground"
                                : "text-muted-foreground"
                            }
                          >
                            {step.label}
                          </span>
                          {isActive && (
                            <p className="text-[11px] text-muted-foreground">{step.detail}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Interactive 3D Viewer & Download */}
        <div className="space-y-4 lg:col-span-7">
          <ModelPreviewViewer
            glbBuffer={generatedGlb}
            onViewerError={handleViewerError}
            onModelLoaded={handleModelLoaded}
          />

          {generatedGlb && generationMeta && (
            <div className="flex flex-col justify-between gap-4 rounded-2xl border border-primary/30 bg-primary/5 p-5 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-primary">
                  <CheckCircle2 className="size-4" />
                  <span>GLB Model Ready</span>
                </div>
                <p className="font-mono text-xs font-semibold text-foreground">
                  {generatedFilename}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Size: {formatBytes(generationMeta.bytes)}
                  {generationMeta.tookMs ? ` · Generated in ${(generationMeta.tookMs / 1000).toFixed(1)}s` : ""}
                  {generationMeta.device ? ` · Device: ${generationMeta.device.toUpperCase()}` : ""}
                  {modelStats ? ` · ${modelStats.triangles.toLocaleString()} triangles` : ""}
                </p>
              </div>

              <button
                type="button"
                onClick={handleDownloadGlb}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-xs font-bold text-primary-foreground shadow-sm transition hover:opacity-95"
              >
                <Download className="size-4" />
                <span>Download GLB</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
