[CmdletBinding()]
param([switch]$Offline, [switch]$Smoke)

$ErrorActionPreference = 'Stop'
$oldCache = $env:UV_CACHE_DIR
$oldOffline = $env:UV_OFFLINE
$oldSmoke = $env:CAMPUS_TEST_OCR
Push-Location -LiteralPath (Split-Path $PSScriptRoot -Parent)
try {
    $env:UV_CACHE_DIR = '.local/uv-cache'
    if ($Offline) { $env:UV_OFFLINE = '1' }
    $python = '.local/ocr-venv/Scripts/python.exe'
    if (!(Test-Path -LiteralPath $python)) {
        uv venv --python 3.12 .local/ocr-venv
        if ($LASTEXITCODE -ne 0) { throw 'Cannot create the Python 3.12 OCR environment' }
    }
    & $python -B -c 'import sys; sys.exit(sys.version_info[:2] != (3, 12))'
    if ($LASTEXITCODE -ne 0) { throw 'The OCR environment must use Python 3.12' }
    uv pip install --python $python --only-binary ':all:' -r services/risk/requirements-ocr-win.lock
    if ($LASTEXITCODE -ne 0) { throw 'OCR dependency installation failed' }
    uv pip check --python $python
    if ($LASTEXITCODE -ne 0) { throw 'Inconsistent OCR dependencies' }

    $modelArgs = @()
    if ($Offline) { $modelArgs += '--verify' }
    & $python -B scripts/prepare-ocr.py @modelArgs
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify local PaddleOCR models' }
    # PaddleX creates cache directories. Keep these separate from the originals.
    foreach ($model in 'PP-OCRv6_small_det','PP-OCRv6_small_rec') {
        $directory = ".local/ocr-runtime/official_models/$model"
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
        foreach ($file in 'inference.json','inference.yml','inference.pdiparams') {
            $source = ".local/ocr-models/official_models/$model/$file"
            $destination = "$directory/$file"
            if (!(Test-Path -LiteralPath $destination)) {
                Copy-Item -LiteralPath $source -Destination $destination
            }
            if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $destination).Hash) {
                throw "Model cache mismatch: $destination"
            }
        }
    }
    if ($Smoke) {
        $env:CAMPUS_TEST_OCR = '1'
        & $python -B -m unittest services.risk.tests.test_recognize services.risk.tests.test_contract_agent services.risk.tests.test_contract_worker services.risk.tests.test_contract_policy
        if ($LASTEXITCODE -ne 0) { throw 'Local OCR test failed' }
    }
    Write-Host 'Local OCR environment ready.'
} finally {
    $env:UV_CACHE_DIR = $oldCache
    $env:UV_OFFLINE = $oldOffline
    $env:CAMPUS_TEST_OCR = $oldSmoke
    Pop-Location
}
