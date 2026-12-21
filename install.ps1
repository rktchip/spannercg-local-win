param(
  [string]$RepoUrl = "https://github.com/rktchip/spannercg-local-win.git",
  [string]$InstallDir = "$env:LOCALAPPDATA\spannercg-local-win",
  [string]$RepoPath = ""
)

$ErrorActionPreference = "Stop"

# ============================================================================
# Retro console dressing. Source stays pure ASCII (PS 5.1 misreads non-ASCII
# in BOM-less .ps1 files, and `irm | iex` is BOM-hostile); every Unicode
# glyph is built from [char] codes. Color/VT is skipped when output is
# redirected or NO_COLOR is set.
# ============================================================================
$ESC = [char]0x1B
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
# Shade + box glyphs (0x2588 solid, 0x2593 dark, 0x2592 med, 0x2591 light,
# 0x250c/0x2510/0x2514/0x2518 box corners, 0x2500 horizontal, 0x2502 vertical,
# 0x2714 check)
$SOLID = [string][char]0x2588
$DARK  = [string][char]0x2593
$MED   = [string][char]0x2592
$LIGHT = [string][char]0x2591
$TL = [string][char]0x250C
$TR = [string][char]0x2510
$BL = [string][char]0x2514
$BR = [string][char]0x2518
$HZ = [string][char]0x2500
$VT2 = [string][char]0x2502
$CHECK = [string][char]0x2714

$TotalSteps = 7
$BarW = 22
function Show-Step {
  param([int]$Index, [string]$Label, [string]$Status, [int]$StatusColor = 32)
  $filled = [int][math]::Round($BarW * $Index / $TotalSteps)
  $bar = ([string]$SOLID * $filled) + ([string]$LIGHT * ($BarW - $filled))
  $line = "[{0}] {1}/{2}  {3}" -f (C 32 $bar), $Index, $TotalSteps, $Label.PadRight(30)
  Write-Host ($line + (C $StatusColor $Status))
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

# Banner
Write-Host ""
$banner = "S P A N N E R C G   |   L O C A L - W I N"
$pad = 62 - $banner.Length
$left = [int][math]::Floor($pad / 2); $right = $pad - $left
Write-Host ((C 35 ([string]$DARK * $left)) + (C 96 " $banner ") + (C 35 ([string]$DARK * $right)))
Write-Host (C 36 ("  " + ([string]$MED * 58)))
Write-Host (C 37 "   node:sqlite code graph for Windows - no Docker / no WSL2 / no Spanner")
Write-Host (C 36 ("  " + ([string]$MED * 58)))
Write-Host ""

function Require-Command([string]$Name, [string]$Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing required command '$Name'. $Hint"
  }
}

# -- 1 - prerequisites -------------------------------------------------------
Require-Command "git" "Install Git for Windows first."
Require-Command "node" "Install Node.js 22.16+ first."
$nodeVer = (& node -p "process.versions.node").Trim()
if ([version]$nodeVer -lt [version]"22.16.0") {
  throw "Node.js >= 22.16.0 is required (found $nodeVer)."
}
Show-Step 1 "git + node >= 22.16" "OK (node $nodeVer)"

# -- 2 - Antigravity CLI (agy) ------------------------------------------------
$agyBin = "$env:LOCALAPPDATA\agy\bin"
$agyStatus = "already present"
if (-not (Get-Command "agy" -ErrorAction SilentlyContinue)) {
  if (-not (Test-Path "$agyBin\agy.exe")) {
    # Official Antigravity CLI installer (antigravity.google/docs/getting-started).
    $agyStatus = "installing..."
    Show-Step 2 "Antigravity CLI (agy)" $agyStatus 33
    irm https://antigravity.google/cli/install.ps1 | iex
    $agyStatus = "installed"
  }
  $env:Path = "$agyBin;$env:Path"
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($userPath -notlike "*$agyBin*") {
    [Environment]::SetEnvironmentVariable("Path", "$agyBin;$userPath", "User")
  }
}
Show-Step 2 "Antigravity CLI (agy)" $agyStatus

# -- 3 - clone / update the repo ----------------------------------------------
# Native commands run through cmd /c with stderr fully suppressed: under
# $ErrorActionPreference=Stop, ANY native stderr reaching PowerShell (even
# merged with 2>&1) becomes an error record and aborts the script on warning
# lines. $LASTEXITCODE is checked explicitly after each call.
if (Test-Path "$InstallDir\.git") {
  & cmd /c "git -C `"$InstallDir`" pull --ff-only >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { throw "git pull failed in $InstallDir (exit $LASTEXITCODE)" }
  $repoStatus = "updated (pull --ff-only)"
} else {
  & cmd /c "git clone `"$RepoUrl`" `"$InstallDir`" >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { throw "git clone failed (exit $LASTEXITCODE)" }
  $repoStatus = "cloned"
}
Show-Step 3 "repo (clone/update)" $repoStatus 36

# -- 4 - build + link the CLI --------------------------------------------------
Push-Location $InstallDir
try {
  & cmd /c "npm ci >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit $LASTEXITCODE)" }
  & cmd /c "npm run build >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { throw "npm run build failed (exit $LASTEXITCODE)" }
  & cmd /c "npm link >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { throw "npm link failed (exit $LASTEXITCODE)" }
} finally {
  Pop-Location
}
Show-Step 4 "npm ci + build + link" "spannercg linked"

# -- 5 - Antigravity plugin (graceful on re-runs) ------------------------------
& agy plugin install https://github.com/cloudspannerecosystem/spannercg/plugin
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\spannercg"
$pluginNote = $null
if (-not (Test-Path "$pluginDir\plugin.json")) {
  throw "agy plugin install failed - the spannercg plugin is not present under $pluginDir."
}
if ($LASTEXITCODE -ne 0) {
  # Cosmetic on re-runs: the already-installed plugin folder is held open by
  # a running Antigravity, so the in-place replace fails. Old copy stays valid.
  $pluginNote = "plugin update was skipped (folder locked by a running Antigravity); the installed plugin remains in place"
  Show-Step 5 "Antigravity plugin" "already installed (note in summary)" 33
} else {
  Show-Step 5 "Antigravity plugin" "installed"
}

# -- 6 - machine config (sqlite backend) ---------------------------------------
# Written WITHOUT a BOM: the CLI's JSON.parse rejects BOM-prefixed files.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$dataDir = "$env:APPDATA\spannercg"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$cfg = [ordered]@{
  backend = "sqlite"
  dbDir   = (Join-Path $dataDir "sqlite")
}
$cfgPath = Join-Path $dataDir "config.json"
[System.IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 4) + "`n", $utf8NoBom)
Show-Step 6 "machine config (sqlite)" $cfgPath 36

# -- 7 - global MCP registration (+ optional repo hooks) -----------------------
$mcpPath = "$env:USERPROFILE\.gemini\config\mcp_config.json"
New-Item -ItemType Directory -Force -Path (Split-Path $mcpPath) | Out-Null
$mcpRaw = Get-Content $mcpPath -Raw -ErrorAction SilentlyContinue
if ($mcpRaw -and $mcpRaw.Trim()) {
  try {
    $mcp = $mcpRaw | ConvertFrom-Json
  } catch {
    $mcp = [pscustomobject]@{}
  }
} else {
  $mcp = [pscustomobject]@{}
}
if (-not ($mcp -is [System.Management.Automation.PSCustomObject])) {
  $mcp = [pscustomobject]@{}
}
if (-not $mcp.PSObject.Properties["mcpServers"]) {
  $mcp | Add-Member -NotePropertyName "mcpServers" -NotePropertyValue ([pscustomobject]@{})
}
$nodeExe = (Get-Command "node").Source
# The built MCP server entry: the CLI bin driven in stdio MCP mode
# (same shape as plugin/mcp.json: serve --mcp).
$entryJs = (Resolve-Path (Join-Path $InstallDir "dist\bin\codegraph.js")).Path
$serverEntry = [pscustomobject]@{
  command = $nodeExe
  args    = @($entryJs, "serve", "--mcp")
}
if ($mcp.mcpServers.PSObject.Properties["spannercg"]) {
  $mcp.mcpServers.spannercg = $serverEntry
} else {
  $mcp.mcpServers | Add-Member -NotePropertyName "spannercg" -NotePropertyValue $serverEntry
}
[System.IO.File]::WriteAllText($mcpPath, ($mcp | ConvertTo-Json -Depth 10), $utf8NoBom)

$hookStatus = "skipped (no -RepoPath)"
if ($RepoPath -ne "") {
  $hookDir = Join-Path $RepoPath ".git\hooks"
  New-Item -ItemType Directory -Force -Path $hookDir | Out-Null
  # Copy-Item is a byte copy: LF endings land as-is (.gitattributes pins
  # hooks/* to eol=lf inside the clone, so autocrlf can't CRLF-ify them).
  foreach ($hook in @("post-checkout", "post-commit", "pre-push")) {
    Copy-Item -Force (Join-Path $InstallDir "hooks\$hook") (Join-Path $hookDir $hook)
  }
  $hookStatus = "3 hooks -> $RepoPath"
}
Show-Step 7 "MCP config + hooks" $hookStatus 36

# -- summary --------------------------------------------------------------------
function Ver([scriptblock]$cmd, [string]$fallback = "unknown") {
  try { $v = (& $cmd 2>$null | Select-Object -First 1); if ($v) { return ([string]$v).Trim() } } catch { }
  return $fallback
}
$pluginVer = "unknown"
try { $pluginVer = (Get-Content "$pluginDir\plugin.json" -Raw | ConvertFrom-Json).version } catch { }

Write-Host ""
Rule "SUMMARY"
Write-Host ("  {0,-11} {1}" -f (C 36 "node"), $nodeVer)
Write-Host ("  {0,-11} {1}" -f (C 36 "agy"), (Ver { agy --version }))
Write-Host ("  {0,-11} {1}  {2}" -f (C 36 "spannercg"), (Ver { spannercg --version }), (C 90 $InstallDir))
Write-Host ("  {0,-11} {1}  {2}" -f (C 36 "plugin"), $pluginVer, (C 90 $pluginDir))
Write-Host ("  {0,-11} {1}  {2}" -f (C 36 "config"), (C 32 "backend: sqlite"), (C 90 $cfgPath))
Write-Host ("  {0,-11} {1}" -f (C 36 "data dir"), (C 90 (Join-Path $dataDir "sqlite")))
Write-Host ("  {0,-11} {1}" -f (C 36 "MCP entry"), (C 90 $mcpPath))
if ($pluginNote) { Write-Host ("  {0,-11} {1}" -f (C 33 "note"), (C 33 $pluginNote)) }
Write-Host ""
Rule "NEXT"
Write-Host ("  1. sign in once:  " + (C 33 "agy") + (C 90 "   (or the Antigravity desktop app)"))
Write-Host ("  2. restart Antigravity if it was open during install (reloads mcp_config.json)")
Write-Host ("  3. per repo:     " + (C 33 "spannercg census") + (C 90 "  then  ") + (C 33 "spannercg index --store-source"))
Write-Host ("  4. git hooks:    " + (C 90 '& "$env:LOCALAPPDATA\spannercg-local-win\install.ps1" -RepoPath C:\path\to\your-repo'))
Write-Host ""
Write-Host ((C 32 ([string]$CHECK)) + (C 32 " Done - everything is local node:sqlite. No server, no Docker.") )
Write-Host ""
