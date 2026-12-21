param(
  [string]$RepoUrl = "https://github.com/rktchip/spannercg-local-win.git",
  [string]$InstallDir = "$env:LOCALAPPDATA\spannercg-local-win",
  [string]$RepoPath = "",
  # Comma-separated agent ids (claude,cursor,codex,opencode,hermes,gemini,antigravity,kiro),
  # "all", or "none". Empty = interactive checkbox menu (TTY) or the default (antigravity).
  [string]$Agents = ""
)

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
# Shade + box glyphs (0x2588 solid, 0x2593 dark, 0x2592 med, 0x2591 light,
# 0x250c/0x2510/0x2514/0x2518 box corners, 0x2500 horizontal, 0x2502 vertical,
# 0x2714 check, 0x2612 ballot x, 0x2610 ballot empty)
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
$BOXX = [string][char]0x2612
$BOXO = [string][char]0x2610

# 256-color gradient across a string (cyan 51 -> magenta 201 by default).
function Grad([string]$s, [int]$from = 51, [int]$to = 201) {
  if (-not $script:VT -or $s.Length -eq 0) { return $s }
  $out = ""
  for ($i = 0; $i -lt $s.Length; $i++) {
    $c = [int]($from + ($to - $from) * $i / [math]::Max(1, $s.Length - 1))
    $out += "$ESC[38;5;${c}m$($s[$i])"
  }
  return $out + "$ESC[0m"
}
# Visible length (ANSI stripped) - for padding inside boxes.
function VisLen([string]$s) { return (($s -replace "$ESC\[[0-9;]*m", "").Length) }
function PadBox([string]$s, [int]$width) {
  $pad = $width - (VisLen $s)
  if ($pad -lt 0) { $pad = 0 }
  return $s + (" " * $pad)
}

$TotalSteps = 8
$BarW = 22
function Show-Step {
  param([int]$Index, [string]$Label, [string]$Status, [int]$StatusColor = 32)
  $filled = [int][math]::Round($BarW * $Index / $TotalSteps)
  # Gradient-shade fill: solid blocks brighten toward the head of the bar.
  $bar = ""
  for ($i = 0; $i -lt $BarW; $i++) {
    if ($i -lt $filled) {
      $shade = if ($i -ge $filled - 3) { $SOLID } elseif ($i -ge $filled - 6) { $DARK } else { $MED }
      $bar += $shade
    } else { $bar += $LIGHT }
  }
  $line = "[{0}] {1}/{2}  {3}" -f (C 36 $bar), $Index, $TotalSteps, $Label.PadRight(30)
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

# Banner - retro 3D block-font logo. Art is base64-embedded (UTF-8) so the
# script source stays pure ASCII: gradient face rows, a cast-shadow band
# (dark shade-block chars, offset right), and a floor gradient. Width <= 57 cols - never
# wraps in an 80-col console.
$faceB64 = "IOKWiOKWiOKWiOKWiCDilojilojilojiloggICDilojilojiloggIOKWiCAgIOKWiCDiloggICDilogg4paI4paI4paI4paI4paIIOKWiOKWiOKWiOKWiCAgIOKWiOKWiOKWiOKWiCAg4paI4paI4paI4paICuKWiCAgICAg4paIICAg4paIIOKWiCAgIOKWiCDilojiloggIOKWiCDilojiloggIOKWiCDiloggICAgIOKWiCAgIOKWiCDiloggICAgIOKWiCAgICAKIOKWiOKWiOKWiCAg4paI4paI4paI4paIICDilojilojilojilojilogg4paIIOKWiCDilogg4paIIOKWiCDilogg4paI4paI4paI4paIICDilojilojilojiloggIOKWiCAgICAg4paIICDilojilogKICAgIOKWiCDiloggICAgIOKWiCAgIOKWiCDiloggIOKWiOKWiCDiloggIOKWiOKWiCDiloggICAgIOKWiCDiloggICDiloggICAgIOKWiCAgIOKWiArilojilojilojiloggIOKWiCAgICAg4paIICAg4paIIOKWiCAgIOKWiCDiloggICDilogg4paI4paI4paI4paI4paIIOKWiCAg4paIICAg4paI4paI4paI4paIICDilojilojilojilog="
$shadowB64 = "ICAgICDilpHilpHilpHilpEg4paR4paR4paR4paRICAg4paR4paR4paRICDilpEgICDilpEg4paRICAg4paRIOKWkeKWkeKWkeKWkeKWkSDilpHilpHilpHilpEgICDilpHilpHilpHilpEgIOKWkeKWkeKWkeKWkQogICAg4paRICAgICDilpEgICDilpEg4paRICAg4paRIOKWkeKWkSAg4paRIOKWkeKWkSAg4paRIOKWkSAgICAg4paRICAg4paRIOKWkSAgICAg4paRICAgIAogICAgIOKWkeKWkeKWkSAg4paR4paR4paR4paRICDilpHilpHilpHilpHilpEg4paRIOKWkSDilpEg4paRIOKWkSDilpEg4paR4paR4paR4paRICDilpHilpHilpHilpEgIOKWkSAgICAg4paRICDilpHilpHilpEKICAgICAgICDilpEg4paRICAgICDilpEgICDilpEg4paRICDilpHilpEg4paRICDilpHilpEg4paRICAgICDilpEg4paRICAg4paRICAgICDilpEgICDilpEKICAgIOKWkeKWkeKWkeKWkSAg4paRICAgICDilpEgICDilpEg4paRICAg4paRIOKWkSAgIOKWkSDilpHilpHilpHilpHilpEg4paRICDilpEgICDilpHilpHilpHilpEgIOKWkeKWkeKWkeKWkQ=="
$floorB64 = "4paR4paS4paT4paI4paI4paI4paT4paS4paR4paR4paS4paT4paI4paI4paI4paT4paS4paR4paR4paS4paT4paI4paI4paI4paT4paS4paR"
$utf8 = [System.Text.Encoding]::UTF8
$faceRows = $utf8.GetString([Convert]::FromBase64String($faceB64)) -split "`n"
$shadowRows = $utf8.GetString([Convert]::FromBase64String($shadowB64)) -split "`n"
$floorRow = $utf8.GetString([Convert]::FromBase64String($floorB64))
Write-Host ""
foreach ($r in $faceRows) { Write-Host (Grad $r) }
foreach ($r in $shadowRows) { Write-Host (C 238 $r) }
Write-Host (C 90 $floorRow)
Write-Host ""
Write-Host (C 37 "   node:sqlite code graph for Windows - no Docker / no WSL2 / no Spanner")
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

# -- 1 - prerequisites --------------------------------------------------------
Require-Command "git" "Install Git for Windows first."
Require-Command "node" "Install Node.js 22.16+ first."
$nodeVer = (& node -p "process.versions.node").Trim()
if ([version]$nodeVer -lt [version]"22.16.0") {
  throw "Node.js >= 22.16.0 is required (found $nodeVer)."
}
Show-Step 1 "git + node >= 22.16" "OK (node $nodeVer)"

# -- 2 - clone / update the repo ------------------------------------------------
if (Test-Path "$InstallDir\.git") {
  $rc = Run-Cmd "git -C `"$InstallDir`" pull --ff-only >nul 2>&1"
  if ($rc -ne 0) { throw "git pull failed in $InstallDir (exit $rc)" }
  $repoStatus = "updated (pull --ff-only)"
} else {
  $rc = Run-Cmd "git clone `"$RepoUrl`" `"$InstallDir`" >nul 2>&1"
  if ($rc -ne 0) { throw "git clone failed (exit $rc)" }
  $repoStatus = "cloned"
}
Show-Step 2 "repo (clone/update)" $repoStatus 36

# -- 3 - build + link the CLI ----------------------------------------------------
Push-Location $InstallDir
try {
  $rc = Run-Cmd "npm ci >nul 2>&1"
  if ($rc -ne 0) { throw "npm ci failed (exit $rc)" }
  $rc = Run-Cmd "npm run build >nul 2>&1"
  if ($rc -ne 0) { throw "npm run build failed (exit $rc)" }
  $rc = Run-Cmd "npm link >nul 2>&1"
  if ($rc -ne 0) { throw "npm link failed (exit $rc)" }
} finally {
  Pop-Location
}
Show-Step 3 "npm ci + build + link" "spannercg linked"

# -- 4 - agent selection (checkbox menu) ------------------------------------------
# Target table mirrors the upstream installer registry (src/installer/targets).
# Detection seeds the menu's defaults; Hermes is opt-in only (never
# pre-checked, even when detected).
$userHome = $env:USERPROFILE
$targets = @(
  [pscustomobject]@{ Id = "claude";      Name = "Claude Code";     Detected = ((Test-Path "$userHome\.claude") -or (Test-Path "$userHome\.claude.json") -or [bool](Get-Command claude -ErrorAction SilentlyContinue)) }
  [pscustomobject]@{ Id = "cursor";      Name = "Cursor";          Detected = ((Test-Path "$userHome\.cursor") -or [bool](Get-Command cursor -ErrorAction SilentlyContinue)) }
  [pscustomobject]@{ Id = "codex";       Name = "Codex CLI";       Detected = ((Test-Path "$userHome\.codex") -or [bool](Get-Command codex -ErrorAction SilentlyContinue)) }
  [pscustomobject]@{ Id = "opencode";    Name = "opencode";        Detected = ((Test-Path "$userHome\.config\opencode") -or (Test-Path "$userHome\.opencode") -or [bool](Get-Command opencode -ErrorAction SilentlyContinue)) }
  [pscustomobject]@{ Id = "hermes";      Name = "Hermes Agent";    Detected = ((Test-Path "$userHome\.hermes") -or [bool](Get-Command hermes -ErrorAction SilentlyContinue)); OptIn = $true }
  [pscustomobject]@{ Id = "gemini";      Name = "Gemini CLI";      Detected = ((Test-Path "$userHome\.gemini") -or [bool](Get-Command gemini -ErrorAction SilentlyContinue)) }
  [pscustomobject]@{ Id = "antigravity"; Name = "Antigravity";     Detected = ((Test-Path "$userHome\.gemini\config") -or (Test-Path "$userHome\.gemini\antigravity") -or (Test-Path "$env:LOCALAPPDATA\agy\bin\agy.exe")) }
  [pscustomobject]@{ Id = "kiro";        Name = "Kiro";            Detected = ((Test-Path "$userHome\.kiro") -or [bool](Get-Command kiro -ErrorAction SilentlyContinue)) }
)
foreach ($t in $targets) { if (-not ($t.PSObject.Properties["OptIn"])) { $t | Add-Member -NotePropertyName OptIn -NotePropertyValue $false } }

function Resolve-AgentSelection {
  param([string]$Spec)
  $ids = @($targets | ForEach-Object { $_.Id })
  if ($Spec.Trim() -eq "") {
    # Non-interactive default = what the menu would accept on Enter: the
    # detected set (Hermes stays opt-in). Nothing detected (fresh machine)
    # falls back to Antigravity - the historical one-command behavior.
    $detected = @($targets | Where-Object { $_.Detected -and -not $_.OptIn } | ForEach-Object { $_.Id })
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
  while ([Console]::KeyAvailable) { [Console]::ReadKey($true) | Out-Null }
  $n = $targets.Count
  $checked = New-Object "bool[]" $n
  for ($i = 0; $i -lt $n; $i++) {
    # Nothing is forced: pre-checks only mirror detection (Hermes opt-in).
    # Undetected targets stay toggleable - a manual pick for agents living
    # at a path detection does not probe (config files are just files).
    $checked[$i] = ($targets[$i].Detected -and -not $targets[$i].OptIn)
  }
  $cursor = 0
  $top = [Console]::CursorTop
  Write-Host (C 36 "Select agents to configure" + (C 90 "  (space: toggle, a: all, n: none, enter: OK, esc: cancel)"))
  $render = {
    [Console]::SetCursorPosition(0, $top + 1)
    for ($i = 0; $i -lt $n; $i++) {
      $box = if ($checked[$i]) { C 32 $BOXX } else { C 90 $BOXO }
      $mark = if ($i -eq $cursor) { C 33 ">" } else { " " }
      $hint = ""
      if ($targets[$i].OptIn) {
        $hint = C 33 "(opt-in)"
        if ($targets[$i].Detected) { $hint += " " + (C 90 "(detected)") }
      } elseif ($targets[$i].Detected) {
        $hint = C 90 "(detected)"
      } else {
        $hint = C 90 "(not detected - selectable)"
      }
      $line = "  {0} {1} {2,-16} {3}" -f $mark, $box, $targets[$i].Name, $hint
      Write-Host ($line + $EOL)
    }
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
        # Move the cursor below the menu before returning.
        [Console]::SetCursorPosition(0, $top + 1 + $n)
        return $sel
      }
      "Escape"    { throw "Cancelled at the agent menu - nothing was changed." }
    }
  }
}

if ($Agents.Trim() -ne "") {
  $selected = Resolve-AgentSelection $Agents
  $menuMode = "-Agents spec"
} elseif (-not [Console]::IsInputRedirected) {
  try {
    $selected = Show-AgentMenu
    $menuMode = "menu"
  } catch [System.Management.Automation.MethodInvocationException] {
    # ReadKey unavailable after all - fall back to the default.
    $selected = Resolve-AgentSelection ""
    $menuMode = "default (no console input)"
  }
} else {
  $selected = Resolve-AgentSelection ""
  $menuMode = "default (non-interactive)"
}
$selectedNames = if ($selected.Count) { ($selected | ForEach-Object { ($targets | Where-Object Id -eq $_).Name }) -join ", " } else { "none" }
Show-Step 4 "agent selection ($menuMode)" $selectedNames 36

# -- 5 - install for the selected agents ------------------------------------------
$agentStatus = @{}
foreach ($t in $targets) { $agentStatus[$t.Id] = "skipped" }
if ($selected.Count -gt 0) {
  $idList = $selected -join ","
  # -y: skip the "Install the spannercg CLI on your PATH?" + location prompts
  # (this script always npm-links the CLI right before; explicit -t/-l win).
  spannercg install -t $idList -l global -y
  if ($LASTEXITCODE -ne 0) { throw "spannercg install failed (exit $LASTEXITCODE)" }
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
  $deselectOut = (spannercg uninstall -t $deselectList -l global --keep-cli -y | Out-String)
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

# -- 7 - Antigravity extras (agy CLI + plugin) ---------------------------------------
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\spannercg"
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
  & agy plugin install https://github.com/cloudspannerecosystem/spannercg/plugin
  if (-not (Test-Path "$pluginDir\plugin.json")) {
    throw "agy plugin install failed - the spannercg plugin is not present under $pluginDir."
  }
  if ($LASTEXITCODE -ne 0) {
    # Cosmetic on re-runs: the already-installed plugin folder is held open by
    # a running Antigravity, so the in-place replace fails. Old copy stays valid.
    $pluginNote = "plugin update skipped - folder locked; copy kept"
    Show-Step 7 "Antigravity extras" "agy $agyStatus, plugin locked-note" 33
  } else {
    Show-Step 7 "Antigravity extras" "agy $agyStatus, plugin installed"
  }
} else {
  # Box unchecked on a re-run: remove the plugin too (MCP wiring was already
  # removed by the uninstall step above).
  $pluginRemoved = $false
  if ((Get-Command "agy" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA\agy\bin\agy.exe")) {
    $env:Path = "$env:LOCALAPPDATA\agy\bin;$env:Path"
    $pl = (& cmd /c "agy plugin list 2>nul") -join "`n"
    if ($pl -match "spannercg") {
      Run-Cmd "agy plugin uninstall spannercg >nul 2>&1" | Out-Null
      $pluginRemoved = $true
    }
  }
  if ($pluginRemoved) {
    $agentStatus["antigravity"] = "removed"
    Show-Step 7 "Antigravity extras" "agy plugin uninstalled" 33
  } else {
    Show-Step 7 "Antigravity extras" "not selected (no plugin present)" 90
  }
}

# -- 8 - machine config (sqlite backend) + repo hooks --------------------------------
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
Show-Step 8 "config (sqlite) + hooks" "sqlite backend; hooks: $hookStatus" 36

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
$nextLines = @()
if ($selected -contains "antigravity") {
  $nextLines += ("sign in once:  " + (C 33 "agy") + (C 90 "   (or the Antigravity desktop app)"))
}
$nextLines += "restart the agent(s) you configured so they reload MCP config"
$nextLines += ("per repo:     " + (C 33 "spannercg census") + (C 90 "  then  ") + (C 33 "spannercg index --store-source"))
$nextLines += ('git hooks:    ' + (C 90 '& "$env:LOCALAPPDATA\spannercg-local-win\install.ps1" -RepoPath C:\path\to\your-repo'))
$nextLines += "re-run with a box unchecked to remove that agent's wiring"
$n = 1
foreach ($nl in $nextLines) { Write-Host ("  {0}. {1}" -f $n, $nl); $n++ }
Write-Host ""
Write-Host ((C 32 ([string]$CHECK)) + (C 32 " Done - everything is local node:sqlite. No server, no Docker.") )
Write-Host ""
