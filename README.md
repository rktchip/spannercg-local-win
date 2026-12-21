# spannercg-local-win

Windows-native fork of [cloudspannerecosystem/spannercg](https://github.com/cloudspannerecosystem/spannercg)
backed by Node's built-in SQLite (node:sqlite + FTS5) instead of Spanner Omni.
Runs on Windows 10 and Windows 11 with no Docker, no WSL2, and no Linux VM.

## One-Command Install

**PowerShell** (Windows Terminal, or Start → "Windows PowerShell"):

```powershell
irm https://raw.githubusercontent.com/rktchip/spannercg-local-win/main/install.ps1 | iex
```

**CMD** (Command Prompt) — `irm` is a PowerShell alias and does not exist in
CMD; this variant downloads the script and runs it through PowerShell:

```bat
curl -fsSL https://raw.githubusercontent.com/rktchip/spannercg-local-win/main/install.ps1 -o "%TEMP%\spannercg-install.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\spannercg-install.ps1" && del "%TEMP%\spannercg-install.ps1"
```

What the installer does:
1. Verifies git and node (>= 22.16) are installed.
2. Installs Google Antigravity CLI (agy) if missing and adds %LOCALAPPDATA%\agy\bin to your user PATH.
3. Clones and builds this repo into %LOCALAPPDATA%\spannercg-local-win and links the spannercg CLI globally.
4. Installs the Antigravity code-graph plugin (spannercg/plugin).
5. Registers spannercg inside %USERPROFILE%\.gemini\config\mcp_config.json using absolute Windows paths without overwriting existing servers (shared by Antigravity App, IDE UI, and agy CLI), and writes the sqlite machine config to %APPDATA%\spannercg\config.json.

### On a fresh PC — what's left for you

- **The desktop UI is NOT installed by the installer.** It installs the `agy`
  CLI binary only. If the machine doesn't have the Antigravity App or IDE
  yet, run their desktop installer separately — the plugin and the global
  `mcp_config.json` entry work across all three surfaces once they exist.
- **Sign in once** via `agy` (or the desktop app), and **restart Antigravity**
  if it was already open during installation, so it reloads `mcp_config.json`.
- **Index your repos** — next section.

## Index a Repository

```powershell
cd C:\path\to\your-repo
spannercg census
spannercg index --store-source
```

For compiler-verified symbol edges instead of name matching, pass `--scip path\to\index.scip`.

## Auto-Sync on Git Events

`irm ... | iex` cannot pass script parameters — for hooks, run the installed
copy directly. PowerShell:

```powershell
& "$env:LOCALAPPDATA\spannercg-local-win\install.ps1" -RepoPath "C:\path\to\your-repo"
```

CMD:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\spannercg-local-win\install.ps1" -RepoPath "C:\path\to\your-repo"
```

That installs all three hook templates from `hooks/` into that repo's
`.git/hooks/` (LF endings preserved):

- `post-checkout` — branch checkouts (not single-file ones) run `spannercg sync`
- `post-commit` — every commit runs `spannercg sync`
- `pre-push` — every push runs `spannercg sync`

Switching between branches such as development and production in a single
checkout refreshes that repo's graph automatically. Each project repo keeps
its own separate SQLite graph file (`<repo>\.spannercg\spannercg.db`), tracked
by repo id in the registry at `%APPDATA%\spannercg\sqlite\registry.db`.

## What "sqlite backend" means here

`spannercg setup --backend sqlite` (written by the installer) makes this
machine use the built-in local backend:

- The repo graph is `<repo>\.spannercg\spannercg.db` (node:sqlite, WAL, FTS5).
- The repo registry ("phone book" for `repos`, `status`, `drop-repo`, and the
  MCP attach/router paths) is `%APPDATA%\spannercg\sqlite\registry.db`.
- Stored graph paths use forward slashes (path.posix) so keys never carry
  Windows backslashes.
- `.spannercg/` self-ignores — `init` writes its own `.gitignore` (`*` +
  `!.gitignore`), so the graph DB, daemon pid, and logs are never tracked.
- `index`/`sync` build the local graph only — nothing is published anywhere;
  the repo is bound (repoId in spannercg.json) and registered in the local
  registry automatically.
- MCP `spannercg_explore` and friends serve any repo in the local registry,
  checked out or not.

Everything upstream keeps working as documented (Cloud Spanner and Spanner
Omni backends included) — `sqlite` is an additional machine backend, selected
by the machine config, and is never env-pin-able.

## Spanner Omni variant (upstream path, optional)

The upstream shared-graph modes still work if you prefer them
(`spannercg setup --backend omni` / `--backend cloud`). The local Omni server:

   ```bash
   docker run -d --name spannercg-omni --network host --cpus=4 -v spannercg-omni:/spanner \
     us-docker.pkg.dev/spanner-omni/images/spanner-omni:2026.r4-lts.1 start-single-server
   ```
