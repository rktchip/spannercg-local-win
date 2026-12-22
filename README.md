# spannercg-local-win

Windows-native fork of [cloudspannerecosystem/spannercg](https://github.com/cloudspannerecosystem/spannercg)
that keeps the **SpannerCG CLI, plugin, and MCP tool names** (spannercg_explore,
spannercg.json) while storing everything in Node's built-in SQLite
(node:sqlite + FTS5). At runtime with the default sqlite backend, **no Google
Cloud Spanner or Spanner Omni server is used** — no Docker, no WSL2, and no
Linux VM on Windows 10 or Windows 11.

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

> **Just pushed and need the latest immediately?** `raw.githubusercontent.com`
> can serve a CDN-cached copy for a few minutes. Append a dummy query string to
> force a fresh fetch: `.../main/install.ps1?v=2`. The tagline's build stamp
> (e.g. `[build 12-21g rktchip]`) shows which version actually ran.

What the installer does:
1. Verifies git and node (>= 22.16) are installed.
2. Clones and builds this repo into %LOCALAPPDATA%\spannercg-local-win and links the spannercg CLI globally.
3. Shows a checkbox menu of agents to configure (Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity, Kiro). Nothing is forced: detected agents are only pre-checked, undetected ones stay selectable for manual picks, and every box can be unchecked — a re-run with a box unchecked removes that agent's wiring. Headless runs take `-Agents claude,codex` / `-Agents all` / `-Agents none`; the no-TTY default is the detected set (Antigravity fallback on a fresh machine).
4. Configures the selected agents with the upstream installer (`spannercg install -t ... -l global -y`); Antigravity additionally gets the `agy` CLI (if missing) and the code-graph plugin.
5. Re-running with a box unchecked REMOVES that agent's wiring (`spannercg uninstall --keep-cli` + `agy plugin uninstall spannercg`) — sibling servers in shared configs are never touched. Unchecking **all** boxes offers a complete removal (y/N prompt, or `-Uninstall` headless): CLI package, machine config, registry, and the clone.
6. Writes the sqlite machine config to %APPDATA%\spannercg\config.json, and copies the post-checkout / post-commit / pre-push hooks when `-RepoPath` is given.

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

Shortest form — the `spannercg` CLI is on PATH after install:

```powershell
cd C:\path\to\your-repo
spannercg hooks
```

That copies the three hook templates (from this repo's `hooks/`, LF endings
preserved) into `<repo>\.git\hooks\`:

- `post-checkout` — branch checkouts (not single-file ones) run `spannercg sync`
- `post-commit` — every commit runs `spannercg sync`
- `pre-push` — every push runs `spannercg sync`

`spannercg hooks C:\path\to\other-repo` works from anywhere. Remove them
again with `spannercg unhooks` (same path rules; only SpannerCG hooks are
touched — foreign hooks are kept and reported). The installer route also
exists — `& "$env:LOCALAPPDATA\spannercg-local-win\install.ps1"
-RepoPath "C:\path\to\your-repo"` — for wiring hooks during a fresh install.

Switching between branches such as development and production in a single
checkout refreshes that repo's graph automatically. Each project repo keeps
its own separate SQLite graph file (`<repo>\.spannercg\spannercg.db`), tracked
by repo id in the registry at `%APPDATA%\spannercg\sqlite\registry.db`.

## Solo-Dev Graph Workflows

- `spannercg map [path]` — cluster the SQLite graph into subsystem communities,
  rank high-degree code hub ("god") symbols (with Markdown docs counted
  separately), detect circular file dependencies, and summarize 4-tier edge
  confidence (`scip` / `tree-sitter` / `ambiguous` / `heuristic`). Supports
  `--repo <name>`, `--md [file]` (write a portable `ARCHITECTURE.md` brief),
  `--mermaid` (`flowchart LR`), and `--json`.
- `spannercg audit [path]` — find unreferenced symbols, circular file
  dependencies, failed unresolved references, and ambiguous edges (supports
  `--repo <name>`, `--internal-only`, `--exported-only`, `--include-tests`,
  `--limit <n>`, `--json`).
- `spannercg affected --uncommitted` (or `--staged` / `--base <ref>`) — turn
  current git changes directly into impacted test files.
- **Docs-to-code indexing (opt-in):** pass `--docs` to `index`/`sync` to
  persist `"indexDocs": true` in `spannercg.json` and link `.md`/`.mdx` headings
  and backticked symbols to code nodes (disable with `--no-docs`).
- **Native Rust kernel on Windows (optional):** `npm run build:kernel:win`
  builds and stages `codegraph-kernel.node` (falls back to `web-tree-sitter`
  WASM automatically if absent).

## Maintenance & pinning

- `spannercg working-tree [on|off|status]` — persistently toggle local
  working-tree behavior (live `fs.watch`, MCP catch-up sync, and untracked
  file discovery). Defaults to `on`. Override per process with
  `SPANNERCG_WORKING_TREE=0|1`.
- `spannercg watch [path]` — foreground live watcher using native recursive
  `fs.watch` on Windows (supports `--debounce <ms>` in `100-60000`).
- `install.ps1 -WorkingTree on|off` (or `-NoWorkingTree`) — set the persistent
  working-tree sync mode while installing or re-running the installer.
- `spannercg doctor` — one-shot health check: Node >= 22.16, a node:sqlite +
  FTS5 probe, BOM-free machine config, registry.db readability, and the
  `mcp_config.json` wiring. Exit code 1 on any failure.
- `spannercg compact [path]` — `PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM`
  on the repo graph DB (`<repo>\.spannercg\spannercg.db`) and the registry
  (`%APPDATA%\spannercg\sqlite\registry.db`), printing before/after sizes.
  Run it before copying or backing up a graph DB so no pending WAL frames.
- `install.ps1 -Ref <branch|tag>` — pin the installer's repo ref (e.g. a
  known-good tag) instead of `main`; a later plain run returns to the
  default branch automatically before pulling.

## What "sqlite backend" means here

The `spannercg` name stays across commands, config files, and MCP tools, so
upstream plugins work unchanged — but storage is 100% local SQLite.
`spannercg setup --backend sqlite` (written by the installer) makes this
machine use the built-in local backend:

- The repo graph is `<repo>\.spannercg\spannercg.db` (node:sqlite, WAL, FTS5).
- The repo registry ("phone book" for `repos`, `status`, `drop-repo`, and the
  MCP attach/router paths) is `%APPDATA%\spannercg\sqlite\registry.db`.
- Stored graph paths use forward slashes (path.posix) so keys never carry
  Windows backslashes.
- `.spannercg/` self-ignores — `init` writes its own `.gitignore` (`*` +
  `!.gitignore`), so the graph DB, daemon pid, and logs are never tracked.
  No manual `.gitignore` edit needed.
- `index`/`sync` build the local graph only — nothing is published anywhere;
  the repo is bound (repoId in spannercg.json) and registered in the local
  registry automatically.
- MCP `spannercg_explore` and friends serve any repo in the local registry,
  checked out or not.

Everything upstream keeps working as documented (Cloud Spanner and Spanner
Omni backends included) — `sqlite` is an additional machine backend, selected
by the machine config, and is never env-pin-able.

## Licensing

The sqlite backend is plain MIT-licensed local code: no Spanner Omni
container, no Google Cloud project — and therefore **no Omni license and no
expiration prompt, ever**. The optional upstream backends (`--backend omni`
/ `--backend cloud`) are governed by Google's own terms (Spanner Omni
editions/licensing, Cloud Spanner ToS); the installer never enables them.

## Spanner Omni variant (upstream path, optional)

The upstream shared-graph modes still work if you prefer them
(`spannercg setup --backend omni` / `--backend cloud`). The local Omni server:

   ```bash
   docker run -d --name spannercg-omni --network host --cpus=4 -v spannercg-omni:/spanner \
     us-docker.pkg.dev/spanner-omni/images/spanner-omni:2026.r4-lts.1 start-single-server
   ```
