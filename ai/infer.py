#!/usr/bin/env python3
"""
Portable TripoSR Image-to-3D inference entrypoint for ModelVerse.

Invokes the official VAST-AI-Research/TripoSR pipeline to convert a single 2D
image into a binary GLB mesh without hardcoding machine-specific paths.
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import sys
import types
from pathlib import Path
from typing import Tuple


def emit_error(code: str, message: str, exit_code: int = 1) -> None:
    sys.stderr.write(f"ERROR_CODE:{code}|{message}\n")
    sys.stderr.flush()
    raise SystemExit(exit_code)


def emit_stage(stage: str) -> None:
    sys.stdout.write(f"STAGE:{stage}\n")
    sys.stdout.flush()


def configure_environment(cache_dir: Path) -> None:
    """Keep all Hugging Face, PyTorch, and rembg caches inside the project."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    hf_dir = cache_dir / "huggingface"
    torch_dir = cache_dir / "torch"
    u2net_dir = cache_dir / "u2net"
    hf_dir.mkdir(parents=True, exist_ok=True)
    torch_dir.mkdir(parents=True, exist_ok=True)
    u2net_dir.mkdir(parents=True, exist_ok=True)

    os.environ["HF_HOME"] = str(hf_dir)
    os.environ["HUGGINGFACE_HUB_CACHE"] = str(hf_dir / "hub")
    os.environ["TORCH_HOME"] = str(torch_dir)
    os.environ["U2NET_HOME"] = str(u2net_dir)
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    # Limit OpenMP/MKL threads when unset to reduce Windows native crash risk
    os.environ.setdefault("OMP_NUM_THREADS", "4")
    os.environ.setdefault("MKL_NUM_THREADS", "4")

    dino_snapshots = hf_dir / "hub" / "models--facebook--dino-vitb16" / "snapshots"
    if dino_snapshots.is_dir() and any(
        (snap / "config.json").is_file() for snap in dino_snapshots.iterdir() if snap.is_dir()
    ):
        os.environ.setdefault("HF_HUB_OFFLINE", "1")


def ensure_torchmcubes_or_fallback() -> str:
    """
    Use compiled torchmcubes when available; otherwise provide a clean
    scikit-image marching_cubes fallback matching torchmcubes' return contract.
    """
    try:
        import torchmcubes  # noqa: F401
        return "torchmcubes"
    except Exception:
        pass

    try:
        import numpy as np
        import torch
        from skimage import measure
    except Exception as exc:
        emit_error(
            "DEPENDENCY_MISSING",
            f"Neither torchmcubes nor scikit-image fallback is available: {exc}",
            2,
        )

    shim = types.ModuleType("torchmcubes")

    def marching_cubes(
        level: "torch.Tensor", threshold: float = 0.0
    ) -> Tuple["torch.Tensor", "torch.Tensor"]:
        vol = level.detach().cpu().numpy()
        verts, faces, _, _ = measure.marching_cubes(vol, level=float(threshold))
        # TripoSR's MarchingCubeHelper swaps [2, 1, 0] assuming torchmcubes' (z, y, x) order.
        verts_zyx = np.ascontiguousarray(verts[:, [2, 1, 0]], dtype=np.float32)
        faces_i64 = np.ascontiguousarray(faces, dtype=np.int64)
        return torch.from_numpy(verts_zyx), torch.from_numpy(faces_i64)

    shim.marching_cubes = marching_cubes  # type: ignore[attr-defined]
    sys.modules["torchmcubes"] = shim
    return "skimage"


def resolve_device(requested: str) -> str:
    import torch

    req = (requested or "cpu").strip().lower()
    if req == "auto":
        return "cuda:0" if torch.cuda.is_available() else "cpu"
    if req == "cpu":
        return "cpu"
    if req == "cuda" or req.startswith("cuda:"):
        if not torch.cuda.is_available():
            emit_error(
                "CUDA_UNAVAILABLE",
                f"Device '{requested}' was requested, but CUDA is not available in this PyTorch installation.",
                3,
            )
        if ":" in req:
            idx_str = req.split(":", 1)[1]
            try:
                idx = int(idx_str)
            except ValueError:
                emit_error("INVALID_DEVICE", f"Invalid CUDA device specification: {requested}", 3)
            if idx < 0 or idx >= torch.cuda.device_count():
                emit_error(
                    "CUDA_UNAVAILABLE",
                    f"CUDA device index {idx} out of range (available count: {torch.cuda.device_count()}).",
                    3,
                )
        return req
    emit_error("INVALID_DEVICE", f"Unsupported inference device '{requested}'. Use cpu, cuda, cuda:0, or auto.", 3)
    return "cpu"


def find_local_model_dir(model_dir: Path, cache_dir: Path) -> Path | None:
    """Check whether TripoSR config.yaml and model.ckpt exist locally."""
    if (model_dir / "config.yaml").is_file() and (model_dir / "model.ckpt").is_file():
        return model_dir

    # Also check Hugging Face hub snapshot cache if previously downloaded there
    hub_dir = cache_dir / "huggingface" / "hub" / "models--stabilityai--TripoSR" / "snapshots"
    if hub_dir.is_dir():
        for snap in hub_dir.iterdir():
            if (snap / "config.yaml").is_file() and (snap / "model.ckpt").is_file():
                return snap
    return None


def parse_args() -> argparse.Namespace:
    ai_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description="ModelVerse TripoSR Image-to-3D Runner")
    parser.add_argument("--input", type=str, help="Path to input 2D image file")
    parser.add_argument("--output", type=str, help="Path to output .glb file")
    parser.add_argument(
        "--triposr-root",
        type=str,
        default=str(ai_dir / "TripoSR"),
        help="Path to cloned VAST-AI-Research/TripoSR repository",
    )
    parser.add_argument(
        "--model-dir",
        type=str,
        default=str(ai_dir / "models" / "TripoSR"),
        help="Directory containing TripoSR config.yaml and model.ckpt",
    )
    parser.add_argument(
        "--cache-dir",
        type=str,
        default=str(ai_dir / "cache"),
        help="Directory for Hugging Face, PyTorch, and rembg caches",
    )
    parser.add_argument("--device", type=str, default="cpu", help="cpu | cuda | cuda:0 | auto")
    parser.add_argument("--chunk-size", type=int, default=256, help="TripoSR renderer chunk size")
    parser.add_argument("--mc-resolution", type=int, default=128, help="Marching cubes resolution")
    parser.add_argument("--foreground-ratio", type=float, default=0.85, help="Foreground ratio after bg removal")
    parser.add_argument("--no-remove-bg", action="store_true", help="Skip rembg background removal")
    parser.add_argument("--check-only", action="store_true", help="Verify imports, weights, and device then exit")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    triposr_root = Path(args.triposr_root).resolve()
    model_dir = Path(args.model_dir).resolve()
    cache_dir = Path(args.cache_dir).resolve()

    configure_environment(cache_dir)

    if not triposr_root.is_dir() or not (triposr_root / "tsr" / "system.py").is_file():
        emit_error(
            "TRIPOSR_MISSING",
            f"TripoSR repository not found at '{triposr_root}'. Run scripts/setup-ai.ps1.",
            4,
        )

    if str(triposr_root) not in sys.path:
        sys.path.insert(0, str(triposr_root))

    try:
        import numpy as np
        import rembg
        import torch
        import trimesh  # noqa: F401
        from PIL import Image
    except Exception as exc:
        emit_error("DEPENDENCY_MISSING", f"Required Python AI package failed to import: {exc}", 2)

    mc_backend = ensure_torchmcubes_or_fallback()

    try:
        from tsr.system import TSR
        from tsr.utils import remove_background, resize_foreground
    except Exception as exc:
        emit_error("TRIPOSR_IMPORT_FAILED", f"Failed to import TripoSR modules: {exc}", 4)

    resolved_model_dir = find_local_model_dir(model_dir, cache_dir)
    if resolved_model_dir is None:
        emit_error(
            "MODEL_WEIGHTS_MISSING",
            f"TripoSR model weights (config.yaml, model.ckpt) not found in '{model_dir}'. Run scripts/setup-ai.ps1.",
            5,
        )

    device = resolve_device(args.device)

    if args.check_only:
        u2net_model = cache_dir / "u2net" / "u2net.onnx"
        info = {
            "ok": True,
            "python": sys.version.split()[0],
            "torch": torch.__version__,
            "cudaAvailable": bool(torch.cuda.is_available()),
            "cudaDeviceName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
            "resolvedDevice": device,
            "marchingCubesBackend": mc_backend,
            "triposrRoot": str(triposr_root),
            "modelDir": str(resolved_model_dir),
            "u2netCached": u2net_model.is_file(),
        }
        print(json.dumps(info, indent=2))
        return

    if not args.input or not args.output:
        emit_error("INVALID_ARGS", "Both --input and --output are required unless --check-only is used.", 6)

    input_path = Path(args.input).resolve()
    output_path = Path(args.output).resolve()
    if not input_path.is_file():
        emit_error("INPUT_NOT_FOUND", f"Input image not found: '{input_path}'", 6)

    output_path.parent.mkdir(parents=True, exist_ok=True)

    emit_stage("processing_image")
    try:
        pil_img = Image.open(input_path)
        if max(pil_img.size) > 1024:
            pil_img.thumbnail((1024, 1024), Image.Resampling.LANCZOS)

        if args.no_remove_bg:
            image = np.array(pil_img.convert("RGB"))
        else:
            rembg_session = rembg.new_session("u2net")
            rgba = remove_background(pil_img, rembg_session)
            del rembg_session
            resized = resize_foreground(rgba, float(args.foreground_ratio))
            arr = np.array(resized).astype(np.float32) / 255.0
            arr = arr[:, :, :3] * arr[:, :, 3:4] + (1.0 - arr[:, :, 3:4]) * 0.5
            image = Image.fromarray((arr * 255.0).astype(np.uint8))
        pil_img.close()
        gc.collect()
    except Exception as exc:
        emit_error("IMAGE_PREPROCESS_FAILED", f"Failed to preprocess input image: {exc}", 8)

    emit_stage("preparing_model")
    try:
        from omegaconf import OmegaConf

        config_file = resolved_model_dir / "config.yaml"
        weight_file = resolved_model_dir / "model.ckpt"
        if config_file.is_file() and weight_file.is_file():
            cfg = OmegaConf.load(str(config_file))
            OmegaConf.resolve(cfg)
            with torch.device("meta"):
                model = TSR(cfg)
            ckpt = torch.load(
                str(weight_file),
                map_location="cpu",
                mmap=True,
                weights_only=False,
            )
            model.load_state_dict(ckpt, assign=True)
            del ckpt
            if hasattr(model, "image_tokenizer"):
                tok = model.image_tokenizer
                if hasattr(tok, "image_mean") and tok.image_mean.is_meta:
                    tok.image_mean = torch.as_tensor([0.485, 0.456, 0.406], device="cpu").reshape(1, 1, 3, 1, 1)
                if hasattr(tok, "image_std") and tok.image_std.is_meta:
                    tok.image_std = torch.as_tensor([0.229, 0.224, 0.225], device="cpu").reshape(1, 1, 3, 1, 1)
            for buf_name, buf in model.named_buffers():
                if buf.is_meta:
                    raise RuntimeError(f"Unmaterialized meta buffer remains: {buf_name}")
        else:
            model = TSR.from_pretrained(
                str(resolved_model_dir),
                config_name="config.yaml",
                weight_name="model.ckpt",
            )
        model.renderer.set_chunk_size(int(args.chunk_size))
        model.to(device)
    except torch.cuda.OutOfMemoryError as exc:
        emit_error("CUDA_OOM", f"GPU out of memory while loading TripoSR: {exc}", 7)
    except Exception as exc:
        msg = str(exc)
        if "not enough memory" in msg.lower() or "out of memory" in msg.lower():
            emit_error("CPU_OOM", f"Insufficient RAM while initializing TripoSR model: {msg}", 7)
        emit_error("MODEL_INIT_FAILED", f"Failed to initialize TripoSR model: {exc}", 7)

    emit_stage("generating_geometry")
    try:
        with torch.no_grad():
            scene_codes = model([image], device=device)
        del image
        gc.collect()
        meshes = model.extract_mesh(
            scene_codes,
            has_vertex_color=True,
            resolution=int(args.mc_resolution),
        )
    except torch.cuda.OutOfMemoryError as exc:
        emit_error(
            "CUDA_OOM",
            f"GPU out of memory during inference (try IMAGE_TO_3D_DEVICE=cpu or smaller chunk/resolution): {exc}",
            7,
        )
    except MemoryError as exc:
        emit_error("CPU_OOM", f"System out of memory during inference: {exc}", 7)
    except ValueError as exc:
        emit_error("MESH_EXTRACTION_EMPTY", f"Could not extract a 3D surface from the image: {exc}", 9)
    except Exception as exc:
        msg = str(exc)
        if "not enough memory" in msg.lower() or "out of memory" in msg.lower():
            emit_error("CPU_OOM", f"Insufficient RAM during inference: {msg}", 7)
        emit_error("INFERENCE_FAILED", f"TripoSR inference failed: {exc}", 9)

    if not meshes or len(meshes[0].vertices) == 0 or len(meshes[0].faces) == 0:
        emit_error("MESH_EXTRACTION_EMPTY", "Generated 3D mesh contained no vertices or faces.", 9)

    emit_stage("exporting_glb")
    try:
        meshes[0].export(str(output_path), file_type="glb")
    except Exception as exc:
        emit_error("GLB_EXPORT_FAILED", f"Failed to export GLB mesh: {exc}", 10)

    if not output_path.is_file() or output_path.stat().st_size < 12:
        emit_error("GLB_EXPORT_FAILED", "Exported GLB file is missing or empty.", 10)

    with output_path.open("rb") as f:
        header = f.read(4)
    if header != b"glTF":
        emit_error("GLB_EXPORT_FAILED", "Exported file is not a valid binary glTF (.glb) container.", 10)

    emit_stage("completed")


if __name__ == "__main__":
    main()
