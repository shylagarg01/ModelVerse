<#
.SYNOPSIS
    Sets up the portable local Python + TripoSR Image-to-3D environment for ModelVerse.
.DESCRIPTION
    Idempotent Windows PowerShell setup script. Creates ai/.venv, clones official
    VAST-AI-Research/TripoSR, installs PyTorch + TripoSR dependencies, initializes
    local model weights and caches inside ai/, and verifies imports.
    Never overwrites existing environments or model weights unless -Force is passed.
.PARAMETER TorchFlavor
    PyTorch wheel flavor to install: cpu (default, safest), cu126, cu124, or cu121.
.PARAMETER Force
    Recreate virtual environment or re-download model files if specified.
#>
[CmdletBinding()]
param(
    [ValidateSet("cpu", "cu126", "cu124", "cu121")]
    [string]$TorchFlavor = "cpu",
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$AiDir = Join-Path $ProjectRoot "ai"
$VenvDir = Join-Path $AiDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$TripoSrDir = Join-Path $AiDir "TripoSR"
$ModelsDir = Join-Path $AiDir "models\TripoSR"
$CacheDir = Join-Path $AiDir "cache"
$InputDir = Join-Path $AiDir "input"
$OutputDir = Join-Path $AiDir "output"
$RequirementsPath = Join-Path $AiDir "requirements.txt"
$InferScript = Join-Path $AiDir "infer.py"
$EnvExample = Join-Path $ProjectRoot ".env.example"
$EnvFile = Join-Path $ProjectRoot ".env"

function Write-Step($msg) {
    Write-Host "`n==> $msg" -ForegroundColor Cyan
}

Write-Host "ModelVerse Image-to-3D (TripoSR) Setup" -ForegroundColor Green
Write-Host "Project root: $ProjectRoot"

# 1. Check Python & Git prerequisites
Write-Step "Checking Python and Git prerequisites"
$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $pythonCmd) {
    throw "Python was not found on PATH. Install Python 3.10-3.12 (64-bit) from https://www.python.org/downloads/ and re-run."
}

$pyVersionJson = & python -c "import sys, json, struct; print(json.dumps({'major': sys.version_info[0], 'minor': sys.version_info[1], 'micro': sys.version_info[2], 'bits': struct.calcsize('P')*8}))"
if ($LASTEXITCODE -ne 0) {
    throw "Failed to query Python version."
}
$pyInfo = $pyVersionJson | ConvertFrom-Json
if ($pyInfo.bits -ne 64) {
    throw "64-bit Python is required. Detected $($pyInfo.bits)-bit Python $($pyInfo.major).$($pyInfo.minor).$($pyInfo.micro)."
}
if ($pyInfo.major -ne 3 -or $pyInfo.minor -lt 10 -or $pyInfo.minor -gt 12) {
    Write-Warning "Detected Python $($pyInfo.major).$($pyInfo.minor).$($pyInfo.micro). Python 3.10 - 3.12 is recommended for PyTorch + TripoSR compatibility."
    if ($pyInfo.major -lt 3 -or $pyInfo.minor -lt 10) {
        throw "Python 3.10 or newer is required."
    }
}
Write-Host "Found Python $($pyInfo.major).$($pyInfo.minor).$($pyInfo.micro) ($($pyInfo.bits)-bit)"

$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if (-not $gitCmd) {
    throw "Git was not found on PATH. Install Git for Windows and re-run."
}

# 2. Prepare local AI directories
Write-Step "Preparing local AI directories"
foreach ($dir in @($AiDir, $ModelsDir, $CacheDir, (Join-Path $CacheDir "huggingface"), (Join-Path $CacheDir "torch"), (Join-Path $CacheDir "u2net"), $InputDir, $OutputDir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

# 3. Clone official TripoSR repository if absent
Write-Step "Checking official TripoSR repository"
if (Test-Path (Join-Path $TripoSrDir "tsr\system.py")) {
    Write-Host "TripoSR already present at $TripoSrDir (keeping existing checkout)."
} else {
    if (Test-Path $TripoSrDir) {
        if ($Force) {
            Remove-Item -Recurse -Force $TripoSrDir
        } else {
            throw "Directory '$TripoSrDir' exists but is missing tsr\system.py. Remove it or pass -Force."
        }
    }
    & git clone --depth 1 https://github.com/VAST-AI-Research/TripoSR.git $TripoSrDir
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to clone VAST-AI-Research/TripoSR."
    }
}

# 4. Create or reuse virtual environment
Write-Step "Setting up Python virtual environment ($VenvDir)"
if (Test-Path $VenvPython) {
    if ($Force) {
        Write-Warning "Recreating existing virtual environment because -Force was specified."
        Remove-Item -Recurse -Force $VenvDir
        & python -m venv $VenvDir
    } else {
        Write-Host "Reusing existing virtual environment at $VenvDir."
    }
} else {
    & python -m venv $VenvDir
}
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $VenvPython)) {
    throw "Failed to create Python virtual environment at $VenvDir."
}

# 5. Upgrade pip/setuptools/wheel
Write-Step "Upgrading pip, setuptools, and wheel"
& $VenvPython -m pip install --upgrade pip setuptools wheel
if ($LASTEXITCODE -ne 0) {
    throw "Failed to upgrade pip/setuptools/wheel."
}

# 6. Install PyTorch + torchvision
Write-Step "Installing PyTorch ($TorchFlavor)"
$torchInstalled = $false
if (-not $Force) {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & $VenvPython -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('torch') and importlib.util.find_spec('torchvision') else 1)" 2>$null
    $probeExit = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    if ($probeExit -eq 0) {
        $torchInstalled = $true
        $existingTorch = & $VenvPython -c "import torch; print(torch.__version__)"
        Write-Host "PyTorch already installed ($existingTorch). Pass -Force to reinstall."
    }
}

if (-not $torchInstalled) {
    $indexUrl = switch ($TorchFlavor) {
        "cpu"   { "https://download.pytorch.org/whl/cpu" }
        "cu126" { "https://download.pytorch.org/whl/cu126" }
        "cu124" { "https://download.pytorch.org/whl/cu124" }
        "cu121" { "https://download.pytorch.org/whl/cu121" }
    }
    & $VenvPython -m pip install torch torchvision --index-url $indexUrl
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install PyTorch ($TorchFlavor)."
    }
}

# 7. Install TripoSR Python dependencies
Write-Step "Installing TripoSR and Image-to-3D requirements"
& $VenvPython -m pip install -r $RequirementsPath
if ($LASTEXITCODE -ne 0) {
    throw "Failed to install requirements from $RequirementsPath."
}

# Optional native torchmcubes build when MSVC cl.exe is available (scikit-image fallback handles systems without MSVC)
$clCmd = Get-Command cl -ErrorAction SilentlyContinue
if ($clCmd) {
    Write-Step "MSVC compiler detected; attempting optional torchmcubes installation"
    & $VenvPython -m pip install --no-build-isolation git+https://github.com/tatsy/torchmcubes.git
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Optional torchmcubes build failed; ai/infer.py will use the scikit-image marching cubes fallback."
    }
} else {
    Write-Host "MSVC cl.exe not detected on PATH; ai/infer.py will use the built-in scikit-image marching cubes backend." -ForegroundColor Yellow
}

# 8. Download and verify TripoSR model weights, DINO tokenizer config, and rembg u2net model
Write-Step "Downloading and verifying model weights into $ModelsDir and $CacheDir"
$env:HF_HOME = Join-Path $CacheDir "huggingface"
$env:HUGGINGFACE_HUB_CACHE = Join-Path $CacheDir "huggingface\hub"
$env:TORCH_HOME = Join-Path $CacheDir "torch"
$env:U2NET_HOME = Join-Path $CacheDir "u2net"
$env:HF_HUB_DISABLE_TELEMETRY = "1"

$downloadScript = @"
import os
import shutil
import sys
from pathlib import Path
from huggingface_hub import hf_hub_download
import rembg

models_dir = Path(sys.argv[1])
force = sys.argv[2].lower() == "true"

models_dir.mkdir(parents=True, exist_ok=True)
required_files = ["config.yaml", "model.ckpt"]

for fname in required_files:
    target = models_dir / fname
    if target.is_file() and target.stat().st_size > 0 and not force:
        print(f"Reusing existing {target} ({target.stat().st_size} bytes)")
        continue
    tmp_target = models_dir / f"{fname}.downloading"
    if tmp_target.exists():
        tmp_target.unlink()
    try:
        cached = hf_hub_download(repo_id="stabilityai/TripoSR", filename=fname)
        shutil.copyfile(cached, tmp_target)
        if tmp_target.stat().st_size == 0:
            raise RuntimeError(f"Downloaded {fname} is empty.")
        tmp_target.replace(target)
        print(f"Downloaded {target} ({target.stat().st_size} bytes)")
    except Exception:
        if tmp_target.exists():
            tmp_target.unlink()
        raise

# Pre-fetch DINO ViT config used by TripoSR image tokenizer
dino_cfg = hf_hub_download(repo_id="facebook/dino-vitb16", filename="config.json")
if not Path(dino_cfg).is_file() or Path(dino_cfg).stat().st_size == 0:
    raise RuntimeError("Failed to download facebook/dino-vitb16 config.json")
print(f"Verified DINO config cache: {dino_cfg}")

# Pre-initialize rembg u2net model inside U2NET_HOME
session = rembg.new_session("u2net")
u2net_path = Path(os.environ["U2NET_HOME"]) / "u2net.onnx"
if not u2net_path.is_file() or u2net_path.stat().st_size == 0:
    raise RuntimeError(f"rembg u2net model was not initialized at {u2net_path}")
print(f"Verified rembg model: {u2net_path} ({u2net_path.stat().st_size} bytes)")
"@

$initScriptFile = Join-Path $CacheDir "_init_weights.py"
try {
    Set-Content -Path $initScriptFile -Value $downloadScript -Encoding UTF8
    & $VenvPython $initScriptFile $ModelsDir ($Force.IsPresent.ToString())
    if ($LASTEXITCODE -ne 0) {
        throw "Model weight download or verification failed. Check network access and try again."
    }
} finally {
    if (Test-Path $initScriptFile) {
        Remove-Item -Force $initScriptFile -ErrorAction SilentlyContinue
    }
}

# 9. Create .env from .env.example if missing
if ((Test-Path $EnvExample) -and -not (Test-Path $EnvFile)) {
    Write-Step "Creating default .env from .env.example"
    Copy-Item $EnvExample $EnvFile
}

# 10. Verify readiness via ai/infer.py --check-only
Write-Step "Running final AI environment verification"
& $VenvPython $InferScript --check-only
if ($LASTEXITCODE -ne 0) {
    throw "Verification check failed."
}

Write-Host "`nImage-to-3D AI environment is READY." -ForegroundColor Green
Write-Host "Next steps:"
Write-Host "  1. Run 'powershell -ExecutionPolicy Bypass -File scripts/verify-ai.ps1' anytime to check readiness."
Write-Host "  2. Start ModelVerse backend: npm run dev"
Write-Host "  3. Start ModelVerse frontend: npm --prefix web run dev"
