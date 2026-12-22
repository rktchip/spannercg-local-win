param(
  [string]$Target = "",
  [string]$Platform = ""
)

$ErrorActionPreference = "Stop"

# Build the optional native Rust extraction kernel (codegraph-kernel) on Windows
# and stage the compiled DLL as codegraph-kernel.node where
# src/extraction/kernel/loader.ts discovers it.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-kernel.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-kernel.ps1 -Target x86_64-pc-windows-msvc

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  Write-Error "cargo not found on PATH. Install the Rust toolchain from https://rustup.rs and re-run."
  exit 1
}

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Crate = Join-Path $Root "codegraph-kernel"

if (-not $Platform) {
  if ($Target) {
    switch ($Target) {
      "x86_64-pc-windows-msvc"  { $Platform = "win32-x64" }
      "aarch64-pc-windows-msvc" { $Platform = "win32-arm64" }
      default {
        Write-Error "Cannot map rust target '$Target' to a platform name; pass -Platform explicitly."
        exit 1
      }
    }
  } else {
    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($arch -eq "ARM64") {
      $Platform = "win32-arm64"
    } else {
      $Platform = "win32-x64"
    }
  }
}

Write-Host "[kernel] building codegraph-kernel for $Platform"
Push-Location $Crate
try {
  if ($Target) {
    rustup target add $Target | Out-Null
    cargo build --release --target $Target
    $OutDir = Join-Path $Crate "target\$Target\release"
  } else {
    cargo build --release
    $OutDir = Join-Path $Crate "target\release"
  }
  if ($LASTEXITCODE -ne 0) {
    throw "cargo build failed with exit code $LASTEXITCODE"
  }

  $Lib = Join-Path $OutDir "codegraph_kernel.dll"
  if (-not (Test-Path $Lib)) {
    throw "Built library not found at $Lib"
  }

  $Dest = Join-Path $Crate "prebuilds\$Platform"
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  $NodeFile = Join-Path $Dest "codegraph-kernel.node"
  if (Test-Path $NodeFile) {
    Remove-Item -Force $NodeFile
  }
  Copy-Item -Force $Lib $NodeFile
  $SizeMb = [math]::Round((Get-Item $NodeFile).Length / 1MB, 2)
  Write-Host "[kernel] staged $NodeFile ($SizeMb MB)"
} finally {
  Pop-Location
}
