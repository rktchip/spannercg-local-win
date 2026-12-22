param(
  [string]$RepoUrl = "https://github.com/rktchip/spannercg-local-win.git",
  [string]$InstallDir = "$env:LOCALAPPDATA\spannercg-local-win",
  [string]$RepoPath = "",
  # Comma-separated agent ids (claude,cursor,codex,opencode,hermes,gemini,antigravity,kiro),
  # "all", or "none". Empty = interactive checkbox menu (TTY) or the default (antigravity).
  [string]$Agents = "",
  # Remove spannerCG completely (CLI + machine config + registry + clone) -
  # offered interactively when the menu ends with nothing selected.
  [switch]$Uninstall,
  # Pin the repo ref (branch or tag) instead of main - e.g. -Ref v0.1.20-win.1.
  [string]$Ref = "",
  # Persistent toggle for local working-tree sync (live watch + MCP catch-up + untracked files).
  [ValidateSet("", "on", "off")]
  [string]$WorkingTree = "",
  # Shorthand for -WorkingTree off (manual/tracked-only mode).
  [switch]$NoWorkingTree,
  # Skip installing the optional Antigravity companion skill (spannercg-local-win).
  [switch]$NoCompanionSkill,
  # Skip downloading the optional prebuilt native Rust kernel (keep WASM fallback).
  [switch]$NoNativeKernel,
  # Force re-running `agy plugin install` even when the official plugin is already present.
  [switch]$UpdatePlugin
)

if ($NoWorkingTree -and $WorkingTree -eq "") {
  $WorkingTree = "off"
}

$ErrorActionPreference = "Stop"

# ============================================================================
# Retro console dressing. Source stays pure ASCII (PS 5.1 misreads non-ASCII
# in BOM-less .ps1 files, and `irm | iex` is BOM-hostile); every Unicode
# glyph is built from [char] codes. Color/VT is skipped when output is
# redirected or NO_COLOR is set.
# ============================================================================
$ESC = [char]0x1B
$EOL = $ESC + "[K"
$script:VT = $false
try {
  # Render Unicode (shade glyphs) correctly even when output is piped/redirected;
  # interactive consoles are unaffected.
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch { }
try {
  $vtApi = Add-Type -MemberDefinition @'
    [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out int m);
    [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, int m);
'@ -Name VtMode -Namespace Win32Retro -PassThru
  $h = [Win32Retro.VtMode]::GetStdHandle(-11)
  $m = 0
  [void][Win32Retro.VtMode]::GetConsoleMode($h, [ref]$m)
  $script:VT = [Win32Retro.VtMode]::SetConsoleMode($h, ($m -bor 0x0004)) -and
              -not [Console]::IsOutputRedirected -and -not $env:NO_COLOR
} catch { $script:VT = $false }

function C([int]$code, [string]$s) {
  if ($script:VT) { return "$ESC[${code}m$s$ESC[0m" } else { return $s }
}
# Box glyphs (0x250c/0x2510/0x2514/0x2518 corners, 0x2500 horizontal,
# 0x2502 vertical, 0x2714 check, 0x2612 ballot x, 0x2610 ballot empty)
$TL = [string][char]0x250C
$TR = [string][char]0x2510
$BL = [string][char]0x2514
$BR = [string][char]0x2518
$HZ = [string][char]0x2500
$VT2 = [string][char]0x2502
$CHECK = [string][char]0x2714
$BOXX = [string][char]0x2612
$BOXO = [string][char]0x2610

# Visible length (ANSI stripped) - for padding inside boxes.
function VisLen([string]$s) { return (($s -replace "$ESC\[[0-9;]*m", "").Length) }
function PadBox([string]$s, [int]$width) {
  $pad = $width - (VisLen $s)
  if ($pad -lt 0) { $pad = 0 }
  return $s + (" " * $pad)
}

$TotalSteps = 8
function Show-Step {
  param([int]$Index, [string]$Label, [string]$Status, [int]$StatusColor = 32)
  Write-Host ("{0}/{1}  {2}  {3}" -f $Index, $TotalSteps, $Label.PadRight(30), (C $StatusColor $Status))
}
function Rule([string]$title) {
  if ($title) {
    $pad = 58 - $title.Length
    $left = [int][math]::Floor($pad / 2); $right = $pad - $left
    Write-Host ((C 35 ([string]$HZ * $left)) + " " + (C 36 $title) + " " + (C 35 ([string]$HZ * $right)))
  } else {
    Write-Host (C 90 ([string]$HZ * 60))
  }
}

# Banner - retro 3D wordmark, generated from the bitmaps below (no blobs to
# decode): each letter is 9 rows of 0/1. The renderer adds a bottom/right
# extrusion skirt, a texture band (solid top / shade bottom), and a vertical
# cyan->blue 256-color gradient. 10 rows x 79 cols - fills an 80-col console.
$letterArt = @{
  S = @("011110","111111","110000","110000","011110","000111","000011","110011","011110")
  P = @("111110","110011","110011","110011","111111","111110","110000","110000","110000")
  A = @("011110","110011","110011","110011","111111","111111","110011","110011","110011")
  N = @("110011","111011","111011","111011","110111","110111","110111","110011","110011")
  E = @("111111","111111","110000","110000","111110","111110","110000","110000","111111")
  R = @("111110","110011","110011","110011","111111","111110","110100","110010","110001")
  C = @("011110","111111","110000","110000","110000","110000","110000","110011","011110")
  G = @("011110","111111","110000","110000","110111","110111","110011","110011","011110")
}
$word = "SPANNERCG"
$LW = 6; $LH = 9; $SP = 3
$ROWS = $LH + 1                                    # 9 letter rows + 1 skirt row
$GW = ($word.Length - 1) * ($LW + $SP) + $LW + 1   # 79: +1 right-skirt col
$BLK = [string][char]0x2588                        # solid block
$SHD = [string][char]0x2593                        # dark shade
$LTS = [string][char]0x2591                        # light shade (skirt)
$grid = @()
for ($r = 0; $r -lt $ROWS; $r++) { $grid += ,((" " * $GW).ToCharArray()) }
for ($i = 0; $i -lt $word.Length; $i++) {
  $base = $i * ($LW + $SP)
  $letterRows = $letterArt[$word.Substring($i, 1)]
  for ($r = 0; $r -lt $LH; $r++) {
    for ($c = 0; $c -lt $LW; $c++) {
      if ($letterRows[$r][$c] -eq "1") { $grid[$r][$base + $c] = "F" }
    }
    if ($letterRows[$r][$LW - 1] -eq "1") { $grid[$r][$base + $LW] = "S" }
  }
  for ($c = 0; $c -lt $LW; $c++) {
    if ($letterRows[$LH - 1][$c] -eq "1") { $grid[$LH][$base + $c] = "S" }
  }
}
function Ban-Lerp([int]$a, [int]$b, [double]$t) { [int][math]::Round($a + ($b - $a) * $t) }
Write-Host ""
for ($r = 0; $r -lt $ROWS; $r++) {
  $t = $r / ($ROWS - 1)
  $fcol = 16 + 6 * (Ban-Lerp 5 2 $t) + 5           # face: bright cyan -> blue
  $bcol = 16 + 6 * (Ban-Lerp 1 0 $t) + 1           # skirt: dark teal -> near-black
  $line = ""
  for ($c = 0; $c -lt $GW; $c++) {
    $cell = $grid[$r][$c]
    if ($cell -eq " ") { $line += " "; continue }
    if ($cell -eq "F") {
      $ch = $(if ($r -lt 6) { $BLK } else { $SHD })
    } else {
      $ch = $LTS
    }
    $col = $(if ($cell -eq "F") { $fcol } else { $bcol })
    $line += $(if ($script:VT) { "$ESC[38;5;${col}m$ch" } else { $ch })
  }
  Write-Host ($line.TrimEnd() + $(if ($script:VT) { "$ESC[0m" } else { "" }))
}
$buildTag = "[build 12-22i rktchip]"
Write-Host (C 90 ($buildTag.PadLeft($GW)))
Write-Host ""
Write-Host (C 37 "   Local code graph for AI agents - SQLite, MCP & Rust kernel")
Write-Host (C 36 "   Windows-native, SpannerCG-compatible  |  No cloud, no Docker")
Write-Host ""

function Require-Command([string]$Name, [string]$Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing required command '$Name'. $Hint"
  }
}
# Native commands run through cmd /c with stderr fully suppressed: under
# $ErrorActionPreference=Stop, ANY native stderr reaching PowerShell becomes
# an error record and aborts the script on warning lines. $LASTEXITCODE is
# checked explicitly. Calls whose output should stay visible run unredirected
# (unredirected native stderr only displays; it never throws).
function Run-Cmd([string]$cmdline) {
  & cmd /c $cmdline
  return $LASTEXITCODE
}

# Run a hidden native command while painting a live single-line inline spinner
# with active sub-step name and elapsed time.
function Run-StepCmd {
  param(
    [int]$Index,
    [string]$Label,
    [string]$SubStep,
    [string]$CommandLine,
    [string]$WorkDir = ""
  )
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "cmd.exe"
  $psi.Arguments = "/c $CommandLine >nul 2>&1"
  if ($WorkDir) { $psi.WorkingDirectory = $WorkDir }
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $proc = [System.Diagnostics.Process]::Start($psi)
  $frames = @("|", "/", "-", "\")
  $fi = 0
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $isRedir = $false
  try { $isRedir = [Console]::IsOutputRedirected } catch { $isRedir = $true }
  try {
    while (-not $proc.WaitForExit(150)) {
      if (-not $isRedir) {
        $f = $frames[$fi % $frames.Length]
        $fi++
        $el = "{0:N1}s" -f $sw.Elapsed.TotalSeconds
        $line = "{0}/{1}  {2}  [{3}] {4} ({5})" -f $Index, $TotalSteps, $Label.PadRight(30), $f, $SubStep, $el
        Write-Host ("`r" + (PadBox $line 78)) -NoNewline
      }
    }
    $proc.WaitForExit()
    if (-not $isRedir) {
      Write-Host ("`r" + (" " * 78) + "`r") -NoNewline
    }
    return $proc.ExitCode
  } finally {
    $sw.Stop()
    if ($proc) { $proc.Dispose() }
  }
}

# Strip clack box dressing (border/bullet chars, blank separators) from
# captured installer output so only the meaningful lines print. Glyphs via
# [char] codes - the source stays pure ASCII.
function Clean-Clack([string]$out) {
  $box = ([string][char]0x2502) + ([string][char]0x250C) + ([string][char]0x2510) + ([string][char]0x2514) + ([string][char]0x2518) + ([string][char]0x251C) + ([string][char]0x2524) + ([string][char]0x2500) + ([string][char]0x2501) + ([string][char]0x25C6) + ([string][char]0x25C7) + ([string][char]0x25CF) + ([string][char]0x2714) + ([string][char]0x2718) + ([string][char]0x256D) + ([string][char]0x256E) + ([string][char]0x2570) + ([string][char]0x256F)
  $chars = $box.ToCharArray()
  $lines = @()
  foreach ($ln in ($out -split "`n")) {
    $t = (($ln -replace "$ESC\[[0-9;]*m", "").Trim()).Trim($chars).Trim()
    if ($t) { $lines += $t }
  }
  return ($lines -join [Environment]::NewLine)
}

# -- 1 - prerequisites --------------------------------------------------------
Require-Command "git" "Install Git for Windows first."
Require-Command "node" "Install Node.js 22.16+ first."
$nodeVer = (& node -p "process.versions.node").Trim()
if ([version]$nodeVer -lt [version]"22.16.0") {
  throw "Node.js >= 22.16.0 is required (found $nodeVer)."
}
$gitVerRaw = (& git --version | Select-Object -First 1)
$gitVer = if ($gitVerRaw -match "([0-9]+\.[0-9]+(?:\.[0-9]+)?)") { $Matches[1] } else { "ok" }
$hostPlat = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "win32-arm64" } else { "win32-x64" }
Show-Step 1 "git + node >= 22.16" "OK (node $nodeVer, git $gitVer, $hostPlat)"

# -- 2 - clone / update the repo ------------------------------------------------
$step2Label = "repo (clone/update)"
$beforeSha = ""
if (Test-Path "$InstallDir\.git") {
  try { $beforeSha = (& git -C "$InstallDir" rev-parse --short HEAD 2>$null | Select-Object -First 1).Trim() } catch { }
  if ($Ref -ne "") {
    $rc = Run-StepCmd -Index 2 -Label $step2Label -SubStep "git fetch $Ref" -CommandLine "git -C `"$InstallDir`" fetch -q origin `"$Ref`""
    if ($rc -ne 0) { throw "git fetch $Ref failed (exit $rc)" }
    $rc = Run-StepCmd -Index 2 -Label $step2Label -SubStep "git checkout $Ref" -CommandLine "git -C `"$InstallDir`" checkout -q FETCH_HEAD"
    if ($rc -ne 0) { throw "git checkout $Ref failed (exit $rc)" }
    $afterSha = (& git -C "$InstallDir" rev-parse --short HEAD 2>$null | Select-Object -First 1).Trim()
    $repoStatus = "checked out $Ref ($afterSha)"
  } else {
    # A previous -Ref run leaves a detached HEAD; return to the tracking branch.
    Run-Cmd "git -C `"$InstallDir`" symbolic-ref -q HEAD >nul 2>&1" | Out-Null
    if ($LASTEXITCODE -ne 0) {
      $rc = Run-StepCmd -Index 2 -Label $step2Label -SubStep "git checkout main" -CommandLine "git -C `"$InstallDir`" checkout -q main"
      if ($rc -ne 0) { throw "detached HEAD and 'main' checkout failed (exit $rc)" }
    }
    $rc = Run-StepCmd -Index 2 -Label $step2Label -SubStep "git pull --ff-only" -CommandLine "git -C `"$InstallDir`" pull --ff-only"
    if ($rc -ne 0) { throw "git pull failed (exit $rc)" }
    $afterSha = (& git -C "$InstallDir" rev-parse --short HEAD 2>$null | Select-Object -First 1).Trim()
    $repoStatus = if ($beforeSha -and $afterSha -and $beforeSha -eq $afterSha) {
      "already at $afterSha"
    } elseif ($beforeSha -and $afterSha) {
      "updated ($beforeSha -> $afterSha)"
    } else {
      "updated (pull --ff-only)"
    }
  }
} else {
  if ($Ref -ne "") {
    $rc = Run-StepCmd -Index 2 -Label $step2Label -SubStep "git clone $Ref" -CommandLine "git clone --branch `"$Ref`" `"$RepoUrl`" `"$InstallDir`""
    if ($rc -ne 0) { throw "git clone $Ref failed (exit $rc)" }
    $afterSha = (& git -C "$InstallDir" rev-parse --short HEAD 2>$null | Select-Object -First 1).Trim()
    $repoStatus = "cloned $Ref ($afterSha)"
  } else {
    $rc = Run-StepCmd -Index 2 -Label $step2Label -SubStep "git clone" -CommandLine "git clone `"$RepoUrl`" `"$InstallDir`""
    if ($rc -ne 0) { throw "git clone failed (exit $rc)" }
    $afterSha = (& git -C "$InstallDir" rev-parse --short HEAD 2>$null | Select-Object -First 1).Trim()
    $repoStatus = if ($afterSha) { "cloned ($afterSha)" } else { "cloned" }
  }
}
Show-Step 2 $step2Label $repoStatus 36

# -- 3 - build + link the CLI ----------------------------------------------------
$step3Sw = [System.Diagnostics.Stopwatch]::StartNew()
$step3Label = "npm ci + build + link"
$needsBuild = -not (
  ($repoStatus -like "already at *") -and
  (Test-Path (Join-Path $InstallDir "node_modules")) -and
  (Test-Path (Join-Path $InstallDir "dist\bin\codegraph.js")) -and
  [bool](Get-Command "spannercg.cmd" -ErrorAction SilentlyContinue)
)
if ($needsBuild) {
  $rc = Run-StepCmd -Index 3 -Label $step3Label -SubStep "npm ci" -CommandLine "npm ci" -WorkDir $InstallDir
  if ($rc -ne 0) { throw "npm ci failed (exit $rc)" }
  $rc = Run-StepCmd -Index 3 -Label $step3Label -SubStep "npm run build" -CommandLine "npm run build" -WorkDir $InstallDir
  if ($rc -ne 0) { throw "npm run build failed (exit $rc)" }
  $rc = Run-StepCmd -Index 3 -Label $step3Label -SubStep "npm link" -CommandLine "npm link" -WorkDir $InstallDir
  if ($rc -ne 0) { throw "npm link failed (exit $rc)" }
  $buildNote = "spannercg linked"
} else {
  $buildNote = "up to date (build skipped)"
}

# Stream a file download with an inline single-line progress bar (bar, MB, speed, ETA).
# Avoids PowerShell 5.1's top-of-window Invoke-WebRequest byte-counter overlay.
function Download-WithProgress {
  param(
    [string]$Url,
    [string]$OutFile,
    [string]$Label = "download",
    [int]$TimeoutSec = 120
  )
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.ServicePointManager]::SecurityProtocol
  $req = [System.Net.HttpWebRequest]::Create($Url)
  $req.AllowAutoRedirect = $true
  $req.Timeout = $TimeoutSec * 1000
  $req.ReadWriteTimeout = $TimeoutSec * 1000
  $req.UserAgent = "spannercg-local-win-installer"
  $resp = $null
  $inStream = $null
  $outStream = $null
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $isRedirected = $false
  try { $isRedirected = [Console]::IsOutputRedirected } catch { $isRedirected = $true }
  try {
    $resp = $req.GetResponse()
    $total = [int64]$resp.ContentLength
    $inStream = $resp.GetResponseStream()
    $outStream = [System.IO.File]::Create($OutFile)
    $buf = New-Object byte[] 65536
    $done = [int64]0
    $lastDrawMs = -200
    $barW = 22
    while (($read = $inStream.Read($buf, 0, $buf.Length)) -gt 0) {
      $outStream.Write($buf, 0, $read)
      $done += $read
      $elapsedMs = $sw.ElapsedMilliseconds
      if (-not $isRedirected -and (($elapsedMs - $lastDrawMs) -ge 120)) {
        $lastDrawMs = $elapsedMs
        $elapsedSec = [math]::Max(0.001, $sw.Elapsed.TotalSeconds)
        $bps = $done / $elapsedSec
        $spd = if ($bps -ge 1MB) { "{0:N1} MB/s" -f ($bps / 1MB) } else { "{0:N0} KB/s" -f ($bps / 1KB) }
        $doneMb = "{0:N1}" -f ($done / 1MB)
        if ($total -gt 0) {
          $pct = [math]::Min(100, [int][math]::Floor(($done * 100.0) / $total))
          $fill = [int][math]::Floor(($barW * $pct) / 100)
          $bar = ("#" * $fill) + ("-" * ($barW - $fill))
          $totMb = "{0:N1}" -f ($total / 1MB)
          $etaSec = if ($bps -gt 0) { [math]::Max(0, ($total - $done) / $bps) } else { 0 }
          $eta = if ($etaSec -ge 60) {
            "{0}m {1:00}s" -f [int][math]::Floor($etaSec / 60), [int]($etaSec % 60)
          } else {
            "{0:N1}s" -f $etaSec
          }
          $line = "     $Label [$bar] {0,3}%  {1}/{2} MB  {3,9}  ETA {4}" -f $pct, $doneMb, $totMb, $spd, $eta
        } else {
          $line = "     $Label  {0} MB  {1,9}" -f $doneMb, $spd
        }
        Write-Host ("`r" + (PadBox $line 76)) -NoNewline
      }
    }
    if (-not $isRedirected) {
      Write-Host ("`r" + (" " * 76) + "`r") -NoNewline
    }
  } finally {
    if ($outStream) { $outStream.Close() }
    if ($inStream) { $inStream.Close() }
    if ($resp) { $resp.Close() }
    $sw.Stop()
  }
}

# Optional prebuilt native Rust kernel download (SHA-256 verified, silent WASM fallback).
$kernelStatus = "web-tree-sitter (WASM)"
$kPlat = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "win32-arm64" } else { "win32-x64" }
$kDestDir = Join-Path $InstallDir "codegraph-kernel\prebuilds\$kPlat"
$kDest = Join-Path $kDestDir "codegraph-kernel.node"
if ($NoNativeKernel) {
  if (Test-Path $kDest) { Remove-Item -Force $kDest -ErrorAction SilentlyContinue }
  $kernelStatus = "web-tree-sitter WASM (-NoNativeKernel)"
} elseif ($RepoUrl -match "github\.com/([^/]+/[^/]+?)(?:\.git)?/?$") {
  $ghSlug = $Matches[1]
  $assetName = "codegraph-kernel-$kPlat.node"
  $baseUrl = if ($Ref -like "v*") {
    "https://github.com/$ghSlug/releases/download/$Ref"
  } else {
    "https://github.com/$ghSlug/releases/latest/download"
  }
  $savedProg = $ProgressPreference
  try {
    $ProgressPreference = "SilentlyContinue"
    $isRedir = $false
    try { $isRedir = [Console]::IsOutputRedirected } catch { $isRedir = $true }
    if (-not $isRedir) {
      $chkLine = "{0}/{1}  {2}  checking kernel release..." -f 3, $TotalSteps, $step3Label.PadRight(30)
      Write-Host ("`r" + (PadBox $chkLine 78)) -NoNewline
    }
    $shaResp = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 "$baseUrl/$assetName.sha256"
    $shaRaw = if ($shaResp.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($shaResp.Content) } else { [string]$shaResp.Content }
    $shaText = $shaRaw.Trim()
    $expectedSha = ($shaText -split "\s+")[0].ToLowerInvariant()
    if ($expectedSha -match "^[0-9a-f]{64}$") {
      $alreadyGood = $false
      if (Test-Path $kDest) {
        $curSha = (Get-FileHash -Algorithm SHA256 $kDest).Hash.ToLowerInvariant()
        if ($curSha -eq $expectedSha) { $alreadyGood = $true }
      }
      if ($alreadyGood) {
        $kernelStatus = "native codegraph-kernel (up to date)"
      } else {
        $kTmp = Join-Path $env:TEMP ("spannercg-kernel-" + [guid]::NewGuid().ToString("N").Substring(0,8) + ".node")
        try {
          Download-WithProgress -Url "$baseUrl/$assetName" -OutFile $kTmp -Label "kernel" -TimeoutSec 120
          $gotSha = (Get-FileHash -Algorithm SHA256 $kTmp).Hash.ToLowerInvariant()
          if ($gotSha -ne $expectedSha) {
            throw "SHA-256 mismatch for $assetName"
          }
          New-Item -ItemType Directory -Force -Path $kDestDir | Out-Null
          Move-Item -Force $kTmp $kDest
          $kernelStatus = "native codegraph-kernel (prebuilt)"
        } finally {
          if (Test-Path $kTmp) { Remove-Item -Force $kTmp -ErrorAction SilentlyContinue }
        }
      }
    }
  } catch {
    if (Test-Path $kDest) {
      $kernelStatus = "native codegraph-kernel (local)"
    } else {
      $kernelStatus = "web-tree-sitter (WASM fallback)"
    }
  } finally {
    $ProgressPreference = $savedProg
    $isRedir = $false
    try { $isRedir = [Console]::IsOutputRedirected } catch { $isRedir = $true }
    if (-not $isRedir) {
      Write-Host ("`r" + (" " * 78) + "`r") -NoNewline
    }
  }
}
# Enrich native kernel status with version, ABI, platform, language count, and size.
if ($kernelStatus -like "native*" -and (Test-Path $kDest)) {
  $kSizeMb = "{0:N1} MB" -f ((Get-Item $kDest).Length / 1MB)
  $kMeta = ""
  try {
    $kJson = (& node -e "try{const k=require(process.argv[1]);const i=k.contractInfo();console.log(JSON.stringify({v:i.kernelVersion,a:i.abiVersion,l:(i.languages||[]).length}))}catch{}" $kDest 2>$null | Select-Object -First 1)
    if ($kJson) {
      $ki = $kJson | ConvertFrom-Json
      $kMeta = "v$($ki.v), ABI $($ki.a), $($ki.l) langs, $kPlat, $kSizeMb"
    }
  } catch { }
  if (-not $kMeta) { $kMeta = "$kPlat, $kSizeMb" }
  $kTag = if ($kernelStatus -like "*prebuilt*") { "prebuilt" } elseif ($kernelStatus -like "*up to date*") { "up to date" } else { "local" }
  $kShaShort = ""
  if ($expectedSha -and $expectedSha.Length -ge 8) { $kShaShort = ", sha256:$($expectedSha.Substring(0,8))" }
  $kernelStatus = "native Rust kernel $kMeta$kShaShort ($kTag)"
}
$step3Sw.Stop()
$step3Time = "{0:N1}s" -f $step3Sw.Elapsed.TotalSeconds
Show-Step 3 "npm ci + build + link" "$buildNote ($step3Time); $kernelStatus"

# -- 4 - agent selection (checkbox menu) ------------------------------------------
# Target table mirrors the upstream installer registry (src/installer/targets).
# Detection seeds the menu's defaults; every box is toggleable.
$userHome = $env:USERPROFILE
function Test-SpannerInstalled([string]$Id) {
  $candidates = switch ($Id) {
    "claude"      { @("$userHome\.claude.json") }
    "cursor"      { @("$userHome\.cursor\mcp.json") }
    "codex"       { @("$userHome\.codex\config.toml") }
    "opencode"    { @("$userHome\.config\opencode\opencode.json", "$userHome\.opencode\opencode.json") }
    "hermes"      { @("$userHome\.hermes\config.yaml") }
    "gemini"      { @("$userHome\.gemini\settings.json") }
    "antigravity" { @("$userHome\.gemini\config\mcp_config.json") }
    "kiro"        { @("$userHome\.kiro\settings\mcp.json") }
    default       { @() }
  }
  foreach ($f in $candidates) {
    if (Test-Path $f) {
      try {
        if ((Get-Content $f -Raw -ErrorAction SilentlyContinue) -match "spannercg") { return $true }
      } catch { }
    }
  }
  return $false
}
$targets = @(
  [pscustomobject]@{ Id = "claude";      Name = "Claude Code";     Detected = ((Test-Path "$userHome\.claude") -or (Test-Path "$userHome\.claude.json") -or [bool](Get-Command claude -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "claude") }
  [pscustomobject]@{ Id = "cursor";      Name = "Cursor";          Detected = ((Test-Path "$userHome\.cursor") -or [bool](Get-Command cursor -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "cursor") }
  [pscustomobject]@{ Id = "codex";       Name = "Codex CLI";       Detected = ((Test-Path "$userHome\.codex") -or [bool](Get-Command codex -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "codex") }
  [pscustomobject]@{ Id = "opencode";    Name = "opencode";        Detected = ((Test-Path "$userHome\.config\opencode") -or (Test-Path "$userHome\.opencode") -or [bool](Get-Command opencode -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "opencode") }
  [pscustomobject]@{ Id = "hermes";      Name = "Hermes Agent";     Detected = ((Test-Path "$userHome\.hermes") -or [bool](Get-Command hermes -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "hermes") }
  [pscustomobject]@{ Id = "gemini";      Name = "Gemini CLI";      Detected = ((Test-Path "$userHome\.gemini") -or [bool](Get-Command gemini -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "gemini") }
  [pscustomobject]@{ Id = "antigravity"; Name = "Antigravity";     Detected = ((Test-Path "$userHome\.gemini\config") -or (Test-Path "$userHome\.gemini\antigravity") -or (Test-Path "$env:LOCALAPPDATA\agy\bin\agy.exe")); Installed = (Test-SpannerInstalled "antigravity") }
  [pscustomobject]@{ Id = "kiro";        Name = "Kiro";            Detected = ((Test-Path "$userHome\.kiro") -or [bool](Get-Command kiro -ErrorAction SilentlyContinue)); Installed = (Test-SpannerInstalled "kiro") }
)

function Resolve-AgentSelection {
  param([string]$Spec)
  $ids = @($targets | ForEach-Object { $_.Id })
  if ($Spec.Trim() -eq "") {
    # Non-interactive default = what the menu would accept on Enter: the
    # detected set. Nothing detected (fresh machine) falls back to
    # Antigravity - the historical one-command behavior.
    $detected = @($targets | Where-Object { $_.Detected } | ForEach-Object { $_.Id })
    if ($detected.Count -eq 0) { $detected = @("antigravity") }
    return $detected
  }
  if ($Spec.Trim().ToLower() -eq "all") { return $ids }
  if ($Spec.Trim().ToLower() -eq "none") { return @() }
  $want = $Spec.Split(",") | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ }
  $unknown = $want | Where-Object { $ids -notcontains $_ }
  if ($unknown) { throw "Unknown agent id(s): $($unknown -join ', '). Known: $($ids -join ', ')." }
  return @($want | Select-Object -Unique)
}

function Show-AgentMenu {
  # Returns the selected ids. Interactive checkbox list (ReadKey) when stdin
  # is a real console; otherwise the -Agents spec / default is used by the
  # caller (this function is only invoked on a TTY).
  #
  # Drain the console input buffer first: the buffer is per-terminal-session,
  # not per-process, so Enter/space typed during the previous run (or while
  # this one builds) would otherwise be swallowed here and auto-confirm the
  # menu before the user ever sees it.
  # Drain stale keys first (guarded: a console that rejects KeyAvailable is
  # treated as "no stale keys" - the render/ReadKey below decides).
  try { while ([Console]::KeyAvailable) { [Console]::ReadKey($true) | Out-Null } } catch { }
  $n = $targets.Count
  $anyInstalled = @($targets | Where-Object { $_.Installed }).Count -gt 0
  $checked = New-Object "bool[]" $n
  for ($i = 0; $i -lt $n; $i++) {
    # On re-runs, pre-check what is already wired; on first run, mirror detection.
    $checked[$i] = if ($anyInstalled) { $targets[$i].Installed } else { $targets[$i].Detected }
  }
  $cursor = 0
  Write-Host (C 36 "Select agents" + (C 90 "  (arrows move, space toggle, a/n all/none, enter OK, esc cancel)"))
  # Repaint: the render below paints exactly $n rows (the key hints live in
  # the header, not in the render). Re-renders move up exactly $n rows.
  # NEVER SetCursorPosition with a stale/undefined $top - that once jumped
  # the cursor into the banner and interlaced all following output there.
  $script:menuPainted = $false
  $render = {
    if ($script:menuPainted) {
      $target = [Console]::CursorTop - $n
      if ($target -ge 0) { [Console]::SetCursorPosition(0, $target) }
      else { Write-Host "" }
    }
    for ($i = 0; $i -lt $n; $i++) {
      $box = if ($checked[$i]) { C 32 $BOXX } else { C 90 $BOXO }
      $mark = if ($i -eq $cursor) { C 33 ">" } else { " " }
      $hint = ""
      if ($targets[$i].Installed) { $hint = C 32 "(installed)" }
      elseif ($targets[$i].Detected) { $hint = C 90 "(detected)" }
      else { $hint = C 90 "(not detected - selectable)" }
      $line = "  {0} {1} {2,-16} {3}" -f $mark, $box, $targets[$i].Name, $hint
      Write-Host ($line + $EOL)
    }
    $script:menuPainted = $true
  }
  & $render
  while ($true) {
    $key = [Console]::ReadKey($true)
    switch ($key.Key) {
      "UpArrow"   { if ($cursor -gt 0) { $cursor-- }; & $render }
      "DownArrow" { if ($cursor -lt ($n - 1)) { $cursor++ }; & $render }
      # NOTE: the space key's ConsoleKey is "Spacebar", not "Space".
      "Spacebar" { $checked[$cursor] = -not $checked[$cursor]; & $render }
      "A"         { for ($i = 0; $i -lt $n; $i++) { $checked[$i] = $true }; & $render }
      "N"         { for ($i = 0; $i -lt $n; $i++) { $checked[$i] = $false }; & $render }
      "Enter"     {
        $sel = @()
        for ($i = 0; $i -lt $n; $i++) { if ($checked[$i]) { $sel += $targets[$i].Id } }
        # No cursor juggling here: the last render left the cursor directly
        # below the menu, so subsequent output continues there naturally.
        return $sel
      }
      "Escape"    { throw "Cancelled at the agent menu - nothing was changed." }
    }
  }
}

if ($Agents.Trim() -ne "") {
  $selected = Resolve-AgentSelection $Agents
  $menuMode = "-Agents spec"
} else {
  # Always ATTEMPT the interactive menu (it drains stale keys first, then
  # renders and waits). Only fall back to the default when console input
  # genuinely is not available - never gate on IsInputRedirected, which has
  # been unreliable across hosts/launchers.
  try {
    $selected = Show-AgentMenu
    $menuMode = "menu"
  } catch {
    $selected = Resolve-AgentSelection ""
    $emsg = "$($_.Exception.Message)"
    if ($emsg.Length -gt 70) { $emsg = $emsg.Substring(0, 70) }
    $menuMode = "default (menu unavailable: $emsg)"
  }
}
$selectedNames = if ($selected.Count) { ($selected | ForEach-Object { ($targets | Where-Object Id -eq $_).Name }) -join ", " } else { "none" }
Show-Step 4 "agent selection ($menuMode)" $selectedNames 36

# -- 5 - install for the selected agents ------------------------------------------
# Resolve the .cmd shim first so Restricted ExecutionPolicy never blocks spannercg.ps1.
$spannercgBin = if (Get-Command "spannercg.cmd" -ErrorAction SilentlyContinue) { "spannercg.cmd" } else { "spannercg" }
$agentStatus = @{}
foreach ($t in $targets) { $agentStatus[$t.Id] = "skipped" }
if ($selected.Count -gt 0) {
  $idList = $selected -join ","
  # -y: skip the "Install the spannercg CLI on your PATH?" + location prompts
  # (this script always npm-links the CLI right before; explicit -t/-l win).
  # Pipe stdout: clack then stays in plain-line mode. Its TUI frame redraws
  # use relative cursor moves that land on the banner/steps above it in a
  # real console (the interlacing until its outro finishes).
  $installOut = & $spannercgBin install -t $idList -l global -y | Out-String
  if ($LASTEXITCODE -ne 0) { throw "spannercg install failed (exit $LASTEXITCODE)" }
  $cleaned = Clean-Clack $installOut
  if ($cleaned.Trim()) { Write-Host $cleaned }
  foreach ($id in $selected) { $agentStatus[$id] = "installed" }
  Show-Step 5 "install: spannercg install" "$($selected.Count) agent(s)"
} else {
  Show-Step 5 "install: spannercg install" "none selected" 90
}

# -- 6 - remove deselected agents (re-run with a box unchecked) ---------------------
$deselected = @($targets | ForEach-Object { $_.Id } | Where-Object { $selected -notcontains $_ })
if ($deselected.Count -gt 0) {
  $deselectList = $deselected -join ","
  # --keep-cli: this script manages the CLI via npm link - never let the
  # uninstaller prompt for (or remove) the global package. -y: non-interactive.
  $deselectOut = (& $spannercgBin uninstall -t $deselectList -l global --keep-cli -y | Out-String)
  if ($LASTEXITCODE -ne 0) { throw "spannercg uninstall failed (exit $LASTEXITCODE)" }
  # Per-agent truth from the uninstaller's own report: an agent it found
  # "not configured" was never installed -> report "skipped", not "removed".
  $notCfg = @{}
  foreach ($ln in ($deselectOut -split "`n")) {
    $clean = ($ln -replace "$ESC\[[0-9;]*m", "") -replace "^[^A-Za-z]+", ""
    if ($clean -match "not configured") {
      $nm = ($clean -split ":")[0].Trim()
      if ($nm) { $notCfg[$nm] = $true }
    }
  }
  $nRemoved = 0
  foreach ($id in $deselected) {
    $dn = ($targets | Where-Object Id -eq $id).Name
    if ($dn -eq "Antigravity") { $dn = "Antigravity IDE" }  # CLI display name
    if ($notCfg.ContainsKey($dn)) {
      $agentStatus[$id] = "skipped"
    } else {
      $agentStatus[$id] = "removed"; $nRemoved++
    }
  }
  Show-Step 6 "remove deselected agents" "$nRemoved removed, $($deselected.Count - $nRemoved) already clean" 33
} else {
  Show-Step 6 "remove deselected agents" "nothing to remove" 90
}

# -- 6b - complete-uninstall option when nothing is selected --------------------------
if ($selected.Count -eq 0) {
  $doFull = $Uninstall.IsPresent
  if (-not $doFull -and $menuMode -eq "menu") {
    # Interactive: offer the complete removal (y/N).
    Write-Host ""
    Write-Host ("  " + (C 33 "No agents selected. Uninstall spannerCG completely? [y/N] ")) -NoNewline
    try {
      $k = [Console]::ReadKey($true)
      Write-Host ([string]$k.KeyChar)
      $doFull = ($k.Key -eq "Y")
    } catch { Write-Host "n"; $doFull = $false }
  } elseif (-not $doFull) {
    Write-Host ("  " + (C 90 "hint: -Uninstall removes spannerCG completely (CLI + config + registry + clone)"))
  }
  if ($doFull) {
    Write-Host ("  " + (C 33 "Removing spannerCG completely..."))
    if ((Get-Command "agy" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA\agy\bin\agy.exe")) {
      $env:Path = "$env:LOCALAPPDATA\agy\bin;$env:Path"
      Run-Cmd "agy plugin uninstall spannercg >nul 2>&1" | Out-Null
    }
    $companionSkillDir = "$env:USERPROFILE\.gemini\config\skills\spannercg-local-win"
    if (Test-Path $companionSkillDir) { Remove-Item $companionSkillDir -Recurse -Force -ErrorAction SilentlyContinue }
    Run-Cmd "npm rm -g @google-cloud/spannercg >nul 2>&1" | Out-Null
    if (Test-Path "$env:APPDATA\spannercg") { Remove-Item "$env:APPDATA\spannercg" -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue }
    Write-Host ""
    Write-Host ((C 32 ([string]$CHECK)) + (C 32 " Removed - spannerCG is no longer installed (CLI, machine config, registry, clone)."))
    Write-Host ""
    exit 0
  }
}

# -- 7 - Antigravity extras (agy CLI + official plugin + companion skill) -------------
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\spannercg"
$companionSkillDir = "$env:USERPROFILE\.gemini\config\skills\spannercg-local-win"
$companionSkillSrc = Join-Path $InstallDir "skills\spannercg-local-win\SKILL.md"
$pluginNote = $null
if ($selected -contains "antigravity") {
  $agyBin = "$env:LOCALAPPDATA\agy\bin"
  $agyStatus = "already present"
  if (-not (Get-Command "agy" -ErrorAction SilentlyContinue)) {
    if (-not (Test-Path "$agyBin\agy.exe")) {
      # Official Antigravity CLI installer (antigravity.google/docs/getting-started).
      $agyStatus = "installing..."
      Write-Host (C 33 "  installing Antigravity CLI (agy)...")
      irm https://antigravity.google/cli/install.ps1 | iex
      $agyStatus = "installed"
    }
    $env:Path = "$agyBin;$env:Path"
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ($userPath -notlike "*$agyBin*") {
      [Environment]::SetEnvironmentVariable("Path", "$agyBin;$userPath", "User")
    }
  }
  $pluginLocked = $false
  $pluginLabel = "official plugin"
  if ((Test-Path "$pluginDir\plugin.json") -and (-not $UpdatePlugin)) {
    $pluginLabel = "official plugin (up to date)"
  } else {
    # Capture through cmd with streams nulled: the raw agy output (incl. the
    # scary-looking folder-lock "Error:" line on re-runs) stays out of the
    # console; the step line + summary note carry the truth.
    $plugRc = Run-StepCmd -Index 7 -Label "Antigravity extras" -SubStep "agy plugin install" -CommandLine "agy plugin install https://github.com/cloudspannerecosystem/spannercg/plugin"
    if (-not (Test-Path "$pluginDir\plugin.json")) {
      throw "agy plugin install failed - the spannercg plugin is not present under $pluginDir."
    }
    $pluginLocked = ($plugRc -ne 0)
  }
  $skillStatus = ""
  if ($NoCompanionSkill) {
    if (Test-Path $companionSkillDir) { Remove-Item $companionSkillDir -Recurse -Force -ErrorAction SilentlyContinue }
    $skillStatus = ", companion skill skipped"
  } elseif (Test-Path $companionSkillSrc) {
    $skillDst = Join-Path $companionSkillDir "SKILL.md"
    $skillSame = $false
    if (Test-Path $skillDst) {
      try {
        $srcH = (Get-FileHash -Algorithm SHA256 $companionSkillSrc).Hash
        $dstH = (Get-FileHash -Algorithm SHA256 $skillDst).Hash
        $skillSame = ($srcH -eq $dstH)
      } catch { }
    }
    if ($skillSame) {
      $skillStatus = ", companion skill (up to date)"
    } else {
      New-Item -ItemType Directory -Force -Path $companionSkillDir | Out-Null
      Copy-Item -Force $companionSkillSrc $skillDst
      $skillStatus = ", companion skill installed"
    }
  }
  $agyVerInline = ""
  try {
    $av = (& cmd /c "agy --version 2>nul" | Select-Object -First 1)
    if ($av) { $agyVerInline = " " + ([string]$av).Trim() }
  } catch { }
  if ($pluginLocked) {
    # Cosmetic on re-runs: the already-installed plugin folder is held open by
    # a running Antigravity, so the in-place replace fails. Old copy stays valid.
    $pluginNote = "plugin update skipped - folder locked; copy kept"
    Show-Step 7 "Antigravity extras" "agy$agyVerInline, official plugin (locked-note)$skillStatus" 33
  } else {
    Show-Step 7 "Antigravity extras" "agy$agyVerInline, $pluginLabel$skillStatus" 32
  }
} else {
  # Box unchecked on a re-run: remove the plugin + companion skill too (MCP
  # wiring was already removed by the uninstall step above).
  $pluginRemoved = $false
  if ((Get-Command "agy" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA\agy\bin\agy.exe")) {
    $env:Path = "$env:LOCALAPPDATA\agy\bin;$env:Path"
    $pl = (& cmd /c "agy plugin list 2>nul") -join "`n"
    if ($pl -match "spannercg") {
      Run-StepCmd -Index 7 -Label "Antigravity extras" -SubStep "agy plugin uninstall" -CommandLine "agy plugin uninstall spannercg" | Out-Null
      $pluginRemoved = $true
    }
  }
  if (Test-Path $companionSkillDir) {
    Remove-Item $companionSkillDir -Recurse -Force -ErrorAction SilentlyContinue
    $pluginRemoved = $true
  }
  if ($pluginRemoved) {
    $agentStatus["antigravity"] = "removed"
    Show-Step 7 "Antigravity extras" "agy plugin + companion skill removed" 33
  } else {
    Show-Step 7 "Antigravity extras" "not selected (no plugin present)" 90
  }
}

# -- 8 - machine config (sqlite backend) + repo hooks --------------------------------
$dataDir = "$env:APPDATA\spannercg"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$cfgPath = Join-Path $dataDir "config.json"
$dbDirPath = Join-Path $dataDir "sqlite"
# Use the CLI's own setup (canonical path: writes the machine config AND
# pre-creates the local registry). Fall back to a direct BOM-free JSON write
# if the CLI call did not produce the registry. The sqlite machine config is
# exactly {backend, dbDir} - there are no extra fields (global-config.ts).
& $spannercgBin setup --backend sqlite --db-dir $dbDirPath | Out-Null
if (Test-Path (Join-Path $dbDirPath "registry.db")) {
  $cfgStatus = "sqlite backend (CLI setup)"
} else {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $cfg = [ordered]@{ backend = "sqlite"; dbDir = $dbDirPath }
  if ($WorkingTree -ne "") {
    $cfg["workingTreeSync"] = ($WorkingTree -eq "on")
  }
  [System.IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 4) + "`n", $utf8NoBom)
  $cfgStatus = "sqlite backend (fallback write)"
}

if ($WorkingTree -ne "") {
  & $spannercgBin working-tree $WorkingTree | Out-Null
}
$wtState = "on"
try {
  $parsedCfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
  if ($null -ne $parsedCfg.PSObject.Properties["workingTreeSync"] -and $parsedCfg.workingTreeSync -eq $false) {
    $wtState = "off"
  }
} catch { }
$wtSummary = if ($wtState -eq "on") { "on (live watch + untracked)" } else { "off (manual/tracked-only)" }

$hookStatus = "skipped (no -RepoPath)"
if ($RepoPath -ne "") {
  # Delegate to `spannercg hooks` so marker blocks preserve user hooks and honor core.hooksPath.
  & cmd /c "spannercg hooks `"$RepoPath`" >nul 2>&1"
  if ($LASTEXITCODE -eq 0) {
    $hookStatus = "3 hooks -> $RepoPath"
  } else {
    $hookStatus = "skipped ($RepoPath is not a git repo)"
  }
}
$regCountNote = ""
$regDbPath = Join-Path $dbDirPath "registry.db"
if (Test-Path $regDbPath) {
  try {
    $cnt = (& node -e "try{const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1],{readOnly:true});const r=d.prepare('SELECT COUNT(*) AS n FROM repos').get();d.close();console.log(r.n)}catch{}" $regDbPath 2>$null | Select-Object -First 1)
    if ($cnt -match "^[0-9]+$") {
      $regCountNote = "; $cnt repo(s) in registry"
    }
  } catch { }
}
Show-Step 8 "config (sqlite) + hooks" "$cfgStatus$regCountNote; working-tree: $wtState; hooks: $hookStatus" 36

# -- summary ------------------------------------------------------------------------
function Ver([string]$cmdline, [string]$fallback = "unknown") {
  # Via cmd /c: a native 2>$null redirect under $ErrorActionPreference=Stop
  # would abort on any stderr line.
  try { $v = (& cmd /c "$cmdline 2>nul" | Select-Object -First 1); if ($v) { return ([string]$v).Trim() } } catch { }
  return $fallback
}
$pluginVer = "unknown"
try { $pluginVer = (Get-Content "$pluginDir\plugin.json" -Raw | ConvertFrom-Json).version } catch { }

Write-Host ""
# Boxed summary (width 76 fits the default 80-col console; long paths wrap
# onto their own indented line).
$sumLines = @()
$sumLines += ("  {0,-11} {1}" -f (C 36 "node"), $nodeVer)
$agyVer = Ver "agy --version"
# The agy CLI is only relevant when Antigravity is in play: show it then (or
# whenever it is actually installed) - never a bare "unknown".
if (($selected -contains "antigravity") -or ($agyVer -ne "unknown")) {
  $sumLines += ("  {0,-11} {1}" -f (C 36 "agy"), $agyVer)
}
$sumLines += ("  {0,-11} {1}  {2}" -f (C 36 "spannercg"), (Ver "spannercg --version"), (C 90 $InstallDir))
foreach ($t in $targets) {
  $st = $agentStatus[$t.Id]
  $col = 90
  if ($st -eq "installed") { $col = 32 } elseif ($st -eq "removed") { $col = 33 }
  $det = if ($t.Detected) { (C 90 "detected") } else { "" }
  $sumLines += ("  {0,-11} {1,-10} {2}" -f (C 36 $t.Id), (C $col $st), $det)
}
if ($pluginNote) { $sumLines += ("  {0,-11} {1}" -f (C 33 "note"), (C 33 $pluginNote)) }
$sumLines += ("  {0,-11} {1}" -f (C 36 "config"), (C 32 "backend: sqlite"))
$sumLines += ("  {0,-11} {1}" -f "", (C 90 $cfgPath))
$sumLines += ("  {0,-11} {1}" -f (C 36 "work-tree"), (C $(if ($wtState -eq "on") { 32 } else { 33 }) $wtSummary))
$sumLines += ("  {0,-11} {1}" -f (C 36 "parser"), (C $(if ($kernelStatus -like "native*") { 32 } else { 36 }) $kernelStatus))
$sumLines += ("  {0,-11} {1}" -f (C 36 "data dir"), (C 90 (Join-Path $dataDir "sqlite")))
$bw2 = 76; $in2 = $bw2 - 2
$titleBar = " SUMMARY "
$sideL = [int][math]::Floor(($in2 - $titleBar.Length) / 2); $sideR = $in2 - $titleBar.Length - $sideL
Write-Host ((C 35 $TL) + (C 35 ([string]$HZ * $sideL)) + (C 36 $titleBar) + (C 35 ([string]$HZ * $sideR)) + (C 35 $TR))
foreach ($l in $sumLines) {
  Write-Host ((C 35 $VT2) + (PadBox $l $in2) + (C 35 $VT2))
}
Write-Host ((C 35 $BL) + (C 35 ([string]$HZ * $in2)) + (C 35 $BR))
Write-Host ""
Rule "NEXT"
# Numbered dynamically; the agy sign-in line only appears when Antigravity
# was actually configured (agy is optional otherwise - the MCP wiring in the
# agent configs is what spannercg needs, not the CLI).
$ep = ""
try { $ep = [string](Get-ExecutionPolicy) } catch { }
$epRestricted = ($ep -eq "Restricted" -or $ep -eq "AllSigned")
$cliName = if ($epRestricted) { "spannercg.cmd" } else { "spannercg" }
$nextMain = @()
if ($selected -contains "antigravity") {
  $nextMain += ("sign in once:  " + (C 33 "agy") + (C 90 "   (or the Antigravity desktop app)"))
}
$nextMain += "restart the agent(s) you configured so they reload MCP config"
$nextMain += ("in each project repo:  " + (C 33 "$cliName census") + (C 90 "  then  ") + (C 33 "$cliName index") + (C 90 "  (add --docs to link .md docs)"))
$nextMain += "to remove an agent later: re-run this installer and uncheck its box"
$n = 1
foreach ($nl in $nextMain) { Write-Host ("  {0}. {1}" -f $n, $nl); $n++ }
if ($epRestricted) {
  Write-Host ""
  Write-Host ("  " + (C 33 "PowerShell tip:") + (C 90 " ExecutionPolicy is $ep, so use ") + (C 33 "spannercg.cmd") + (C 90 " (or allow scripts once:"))
  Write-Host ("  " + (C 33 "Set-ExecutionPolicy -Scope CurrentUser RemoteSigned") + (C 90 ")"))
}
Write-Host ""
Write-Host ("  " + (C 36 "solo-dev commands:") + (C 90 "  $cliName doctor | working-tree on/off | map --md | audit --internal-only | affected --uncommitted"))
Write-Host ""
Write-Host ("  " + (C 36 "optional - git hooks:") + (C 90 " auto-refresh the graph on checkout / commit / push"))
Write-Host ("  " + (C 33 "$cliName hooks") + (C 90 "  inside a repo   (or:  $cliName hooks C:\path\to\repo)"))
Write-Host ("  " + (C 90 "(merges 3 non-blocking hooks into .git\hooks; preserves existing user hooks)"))
Write-Host ""
Write-Host ((C 32 ([string]$CHECK)) + (C 32 " Done - everything is local node:sqlite. No server, no Docker.") )
Write-Host ""
