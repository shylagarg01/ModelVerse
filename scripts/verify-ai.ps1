<#
.SYNOPSIS
    Verifies the local ModelVerse Image-to-3D (TripoSR) Python environment.
.PARAMETER TestImage
    Optional path to an image file to run an end-to-end TripoSR GLB generation smoke test.
.PARAMETER Device
    Inference device to test (cpu, cuda, cuda:0, auto). Default: cpu.
#>
[CmdletBinding()]
param(
    [string]$TestImage = "",
    [ValidateSet("cpu", "cuda", "cuda:0", "auto")]
    [string]$Device = "cpu"
)

$ErrorActionPreference = "Stop"

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$AiDir = Join-Path $ProjectRoot "ai"
$VenvPython = if ($env:TRIPOSR_PYTHON) { $env:TRIPOSR_PYTHON } else { Join-Path $AiDir ".venv\Scripts\python.exe" }
$TripoSrDir = if ($env:TRIPOSR_ROOT) { $env:TRIPOSR_ROOT } else { Join-Path $AiDir "TripoSR" }
$InferScript = if ($env:TRIPOSR_SCRIPT) { $env:TRIPOSR_SCRIPT } else { Join-Path $AiDir "infer.py" }
$ModelsDir = Join-Path $AiDir "models\TripoSR"
$CacheDir = if ($env:TRIPOSR_MODEL_CACHE) { $env:TRIPOSR_MODEL_CACHE } else { Join-Path $AiDir "cache" }

Write-Host "ModelVerse Image-to-3D Verification" -ForegroundColor Cyan

$checks = @(
    @{ Name = "Python venv executable"; Path = $VenvPython; Type = "File" },
    @{ Name = "TripoSR tsr/system.py"; Path = (Join-Path $TripoSrDir "tsr\system.py"); Type = "File" },
    @{ Name = "Inference wrapper ai/infer.py"; Path = $InferScript; Type = "File" },
    @{ Name = "TripoSR config.yaml"; Path = (Join-Path $ModelsDir "config.yaml"); Type = "File" },
    @{ Name = "TripoSR model.ckpt"; Path = (Join-Path $ModelsDir "model.ckpt"); Type = "File" },
    @{ Name = "rembg u2net.onnx"; Path = (Join-Path $CacheDir "u2net\u2net.onnx"); Type = "File" }
)

$failed = $false
foreach ($c in $checks) {
    if (Test-Path $c.Path) {
        $size = (Get-Item $c.Path).Length
        if ($size -gt 0) {
            Write-Host "[OK]   $($c.Name): $($c.Path) ($size bytes)" -ForegroundColor Green
        } else {
            Write-Host "[FAIL] $($c.Name): $($c.Path) is 0 bytes" -ForegroundColor Red
            $failed = $true
        }
    } else {
        Write-Host "[FAIL] $($c.Name): missing at $($c.Path)" -ForegroundColor Red
        $failed = $true
    }
}

if ($failed) {
    Write-Host "`nRun 'powershell -ExecutionPolicy Bypass -File scripts/setup-ai.ps1' to initialize missing files." -ForegroundColor Yellow
    exit 1
}

Write-Host "`nChecking Python imports, weights, and device ($Device)..." -ForegroundColor Cyan
& $VenvPython $InferScript --triposr-root $TripoSrDir --model-dir $ModelsDir --cache-dir $CacheDir --device $Device --check-only
if ($LASTEXITCODE -ne 0) {
    Write-Host "[FAIL] Python environment check failed (exit code $LASTEXITCODE)." -ForegroundColor Red
    exit $LASTEXITCODE
}

if ($TestImage) {
    if (-not (Test-Path $TestImage)) {
        throw "Test image not found: $TestImage"
    }
    $outFile = Join-Path $AiDir "output\verify-smoke-test.glb"
    Write-Host "`nRunning real TripoSR inference smoke test on '$TestImage'..." -ForegroundColor Cyan
    & $VenvPython $InferScript --input $TestImage --output $outFile --triposr-root $TripoSrDir --model-dir $ModelsDir --cache-dir $CacheDir --device $Device --chunk-size 256 --mc-resolution 128
    if ($LASTEXITCODE -ne 0) {
        throw "Inference smoke test failed with exit code $LASTEXITCODE."
    }
    $glbSize = (Get-Item $outFile).Length
    Write-Host "[OK]   Generated valid GLB: $outFile ($glbSize bytes)" -ForegroundColor Green
}

Write-Host "`nVerification completed successfully." -ForegroundColor Green
