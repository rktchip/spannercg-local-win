param(
  [string]$RepoUrl = "https://github.com/rktchip/spannercg-local-win.git",
  [string]$InstallDir = "$env:LOCALAPPDATA\spannercg-local-win",
  [string]$RepoPath = ""
)

$ErrorActionPreference = "Stop"

function Require-Command([string]$Name, [string]$Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing required command '$Name'. $Hint"
  }
}

Require-Command "git" "Install Git for Windows first."
Require-Command "node" "Install Node.js 22.16+ first."

$nodeVer = (& node -p "process.versions.node").Trim()
if ([version]$nodeVer -lt [version]"22.16.0") {
  throw "Node.js >= 22.16.0 is required (found $nodeVer)."
}

$agyBin = "$env:LOCALAPPDATA\agy\bin"
if (-not (Get-Command "agy" -ErrorAction SilentlyContinue)) {
  if (-not (Test-Path "$agyBin\agy.exe")) {
    # Official Antigravity CLI installer (antigravity.google/docs/getting-started).
    irm https://antigravity.google/cli/install.ps1 | iex
  }
  $env:Path = "$agyBin;$env:Path"
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($userPath -notlike "*$agyBin*") {
    [Environment]::SetEnvironmentVariable("Path", "$agyBin;$userPath", "User")
  }
}

if (Test-Path "$InstallDir\.git") {
  git -C $InstallDir pull --ff-only
} else {
  git clone $RepoUrl $InstallDir
}

Push-Location $InstallDir
try {
  npm ci
  npm run build
  npm link
} finally {
  Pop-Location
}

& agy plugin install https://github.com/cloudspannerecosystem/spannercg/plugin

# Machine config — where spannercg actually reads it on Windows
# (globalConfigDir(): %APPDATA%\spannercg, NOT ~/.config/spannercg).
# Written WITHOUT a BOM: the CLI's JSON.parse rejects BOM-prefixed files.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$dataDir = "$env:APPDATA\spannercg"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$cfg = [ordered]@{
  backend = "sqlite"
  dbDir   = (Join-Path $dataDir "sqlite")
}
[System.IO.File]::WriteAllText((Join-Path $dataDir "config.json"), ($cfg | ConvertTo-Json -Depth 4) + "`n", $utf8NoBom)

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

if ($RepoPath -ne "") {
  $hookDir = Join-Path $RepoPath ".git\hooks"
  New-Item -ItemType Directory -Force -Path $hookDir | Out-Null
  # Copy-Item is a byte copy: LF endings land as-is (.gitattributes pins
  # hooks/* to eol=lf inside the clone, so autocrlf can't CRLF-ify them).
  foreach ($hook in @("post-checkout", "post-commit", "pre-push")) {
    Copy-Item -Force (Join-Path $InstallDir "hooks\$hook") (Join-Path $hookDir $hook)
  }
}

Write-Host "Done. Run 'spannercg census' and 'spannercg index --store-source' inside each repo."
