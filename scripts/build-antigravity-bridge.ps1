param(
    [string]$SourceDir = (Join-Path $PSScriptRoot "..\vendor\antigravity-cli"),
    [string]$OutputDir = (Join-Path $PSScriptRoot "..\artifacts"),
    [string]$RepoUrl = "https://github.com/professional-ALFIE/antigravity-cli.git",
    [switch]$Update
)

$ErrorActionPreference = "Stop"

function Write-Step {
    param([string]$Message)
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Require-Command {
    param([string]$Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Required command not found: $Name"
    }
}

Require-Command git
Require-Command node
Require-Command npm
Require-Command npx

$resolvedSourceDir = (Resolve-Path -Path (Split-Path -Parent $SourceDir) -ErrorAction SilentlyContinue)
if (-not $resolvedSourceDir) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $SourceDir) | Out-Null
}

if (-not (Test-Path $SourceDir)) {
    Write-Step "Cloning antigravity-cli"
    git clone --depth 1 $RepoUrl $SourceDir
} elseif ($Update) {
    Write-Step "Updating antigravity-cli"
    git -C $SourceDir pull --ff-only
}

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

Write-Step "Installing dependencies"
npm --prefix $SourceDir install --no-audit --no-fund

Write-Step "Building SDK"
npm --prefix $SourceDir -w packages/sdk run build

Write-Step "Building Bridge extension"
npm --prefix $SourceDir -w packages/extension run build

Write-Step "Packaging Bridge extension as VSIX"
Push-Location (Join-Path $SourceDir "packages\extension")
try {
    npx @vscode/vsce package --no-dependencies
    $latestVsix = Get-ChildItem *.vsix | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latestVsix) {
        throw "VSIX packaging completed without producing a .vsix file."
    }

    $destination = Join-Path $OutputDir $latestVsix.Name
    Copy-Item $latestVsix.FullName $destination -Force
} finally {
    Pop-Location
}

Write-Host ""
Write-Host "Bridge VSIX ready:" -ForegroundColor Green
Write-Host "  $destination"
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Yellow
Write-Host "  1. Open Antigravity IDE."
Write-Host "  2. Install the VSIX from the Extensions view."
Write-Host "  3. Open your project once in Antigravity so the bridge can register its port."
