# spannercg-local-win

Windows-native fork of [cloudspannerecosystem/spannercg](https://github.com/cloudspannerecosystem/spannercg)
that keeps the **SpannerCG CLI, plugin, and MCP tool names** (`spannercg_explore`,
`spannercg.json`) while storing everything in Node's built-in SQLite
(`node:sqlite` + WAL + FTS5). At runtime with the default `sqlite` backend, **no Google
Cloud Spanner or Spanner Omni server is used** — no Docker, no WSL2, and no
Linux VM on Windows 10 or Windows 11.

## What This Fork Offers

- **100% local SQLite graph + full upstream compatibility:** preserves all 9 MCP
  tools, CLI commands, plugin manifests, and `spannercg.json` format (Cloud
  Spanner and Spanner Omni backends remain intact).
- **Live working-tree sync with ON/OFF toggle:** native recursive `fs.watch` on
  Windows, atomic `storeFileBundle` + cross-file edge reattachment, untracked
  file discovery, and persistent `spannercg working-tree on|off|status` (plus
  `install.ps1 -WorkingTree on|off` / `-NoWorkingTree` and `SPANNERCG_WORKING_TREE=0|1`).
- **Solo-dev graph intelligence:** `spannercg map` (auto-detected communities,
  code hub/"god" symbols, Tarjan circular deps, `--md`, `--mermaid`, `--json`),
  `spannercg audit` (dead code with `--internal-only`, cycles, failed refs,
  ambiguous edges), and `spannercg affected --uncommitted|--staged|--base <ref>`.
- **Opt-in Markdown docs-to-code linking:** `spannercg index --docs` persists
  `"indexDocs": true` in `spannercg.json` so `.md`/`.mdx` headings link to code
  symbols and stay synced automatically (`--no-docs` to remove).
- **4-tier edge confidence:** `[scip]`, `[tree-sitter]`, `[ambiguous]`, and
  `[heuristic]` surfaced in CLI `callers`/`callees`, `map`, and `audit`.
- **Safe Windows git hooks & diagnostics:** idempotent marker-block hooks
  honoring `core.hooksPath` with non-blocking background sync, `spannercg doctor`
  (9 checks), `spannercg compact`, and optional native Rust kernel build
  (`npm run build:kernel:win`).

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
> (e.g. `[build 12-22i rktchip]`) shows which version actually ran.

What the installer does:
1. Verifies git and node (>= 22.16) are installed.
2. Clones and builds this repo into `%LOCALAPPDATA%\spannercg-local-win`, links the `spannercg` CLI globally, and automatically downloads the SHA-256-verified prebuilt Windows native Rust kernel from GitHub Releases when available (falling back cleanly to `web-tree-sitter` WASM if offline or `-NoNativeKernel` is passed).
3. Shows a checkbox menu of agents to configure (Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity, Kiro). Nothing is forced: detected agents are only pre-checked, undetected ones stay selectable for manual picks, and every box can be unchecked — a re-run with a box unchecked removes that agent's wiring. Headless runs take `-Agents claude,codex` / `-Agents all` / `-Agents none`; the no-TTY default is the detected set (Antigravity fallback on a fresh machine).
4. Configures the selected agents with the upstream installer (`spannercg install -t ... -l global -y`); Antigravity additionally gets the `agy` CLI (if missing), Google's official `spannercg` plugin (kept untouched), and a lightweight progressive-disclosure companion skill (`~/.gemini/config/skills/spannercg-local-win/SKILL.md`, opt out with `-NoCompanionSkill`) so Antigravity discovers the fork's solo-dev CLI commands on demand without interfering with `spannercg_explore`.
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

## Setup Instructions for AI Coding Agents

If a user points you at this README to install or configure `spannercg-local-win`
on Windows, follow these exact **non-interactive** steps (do **not** pipe
`irm ... | iex` without flags, or you may block on the TTY agent checkbox menu):

1. **Check prerequisites** (PowerShell):
   ```powershell
   node -v        # MUST be >= 22.16 (provides built-in node:sqlite + FTS5)
   git --version  # required for cloning, hooks, and git-based file scanning
   ```
   If PowerShell blocks `npm`/`npx` scripts due to `ExecutionPolicy`, invoke `npm.cmd` and `npx.cmd`.

2. **Download and run the installer headlessly** (pick the user's agent id(s):
   `antigravity`, `claude`, `cursor`, `codex`, `opencode`, `hermes`, `gemini`, `kiro`,
   `all`, or `none`):
   ```powershell
   $s = "$env:TEMP\spannercg-install.ps1"
   Invoke-WebRequest -UseBasicParsing "https://raw.githubusercontent.com/rktchip/spannercg-local-win/main/install.ps1" -OutFile $s
   powershell -NoProfile -ExecutionPolicy Bypass -File $s -Agents antigravity -WorkingTree on
   Remove-Item $s -Force
   ```
   - Pass `-WorkingTree off` (or `-NoWorkingTree`) only if the user explicitly wants manual / tracked-only indexing.
   - Pass `-RepoPath "C:\path\to\repo"` to wire git hooks during install (safe to re-run; preserves existing user hooks).
   - Pass `-Ref <tag-or-branch>` to pin a specific version.
   - Pass `-NoCompanionSkill` to skip installing the optional Antigravity `spannercg-local-win` companion skill (Google's official `spannercg` plugin is never modified either way).
   - Pass `-UpdatePlugin` to force-reinstall Google's official Antigravity plugin on re-runs (skipped automatically once present).
   - If PowerShell blocks `spannercg.ps1` due to default `Restricted` ExecutionPolicy, run `spannercg.cmd` instead (or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once).

3. **Verify the installation** (must exit 0):
   ```powershell
   spannercg doctor
   spannercg working-tree status
   ```

4. **Onboard a repository** (only after confirming with the user — do not index unsolicited):
   ```powershell
   cd C:\path\to\your-repo
   spannercg census          # preview corpus & suggested excludes
   spannercg index           # add --docs to also link .md/.mdx docs to code
   spannercg hooks           # optional: background sync on checkout/commit/push
   spannercg status          # confirm runtime, watcher, and index counts
   ```

5. **Guardrails for agents:**
   - Tell the user to **restart their agent/IDE** after install so it reloads MCP config (and sign in once via `agy` if using Antigravity on a fresh PC).
   - Never write cloud credentials or machine-local paths into `spannercg.json` (machine config lives in `%APPDATA%\spannercg\config.json`).
   - Do not pass `--store-source` for the local `sqlite` backend (it reads source straight off disk; `--store-source` is only for remote Cloud/Omni Spanner).
   - For solo-dev tasks after onboarding, use `spannercg map --md`, `spannercg audit --internal-only`, and `spannercg affected --uncommitted`.

## Index a Repository

```powershell
cd C:\path\to\your-repo
spannercg census
spannercg index          # local sqlite reads source off disk
```

To also index Markdown docs (`.md`/`.mdx`) and link backticked symbols to code,
pass `--docs` (this persists `"indexDocs": true` in `spannercg.json`; remove
with `--no-docs`). For compiler-verified symbol edges instead of name matching,
pass `--scip path\to\index.scip`. Pass `--store-source` only when publishing to
a remote Cloud Spanner or Spanner Omni backend.

## Auto-Sync on Git Events

Shortest form — the `spannercg` CLI is on PATH after install:

```powershell
cd C:\path\to\your-repo
spannercg hooks
```

That installs idempotent `# >>> spannercg sync hook >>>` marker blocks
(honoring `core.hooksPath`, LF endings preserved, non-blocking background sync,
with Windows Git Bash `$APPDATA/npm/spannercg` fallback) into the repo's hooks
directory:

- `post-checkout` — branch checkouts (`$3 = 1`, skips single-file checkouts) run `spannercg sync` in the background
- `post-commit` — every commit runs `spannercg sync` in the background
- `pre-push` — every push runs `spannercg sync` in the background

Existing user-authored hook content is **never overwritten** (even if it mentions
`spannercg` outside marker blocks). `spannercg hooks C:\path\to\other-repo`
works from anywhere. Remove only SpannerCG's marker blocks with
`spannercg unhooks` (foreign hooks are left untouched). The installer route also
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
- **Native Rust kernel on Windows (prebuilt + optional source build):**
  `install.ps1` automatically fetches the SHA-256-verified prebuilt `win32-x64`
  `codegraph-kernel.node` from GitHub Releases (~2× faster cold indexing; pass
  `-NoNativeKernel` to force WASM, or run `npm run build:kernel:win` to compile
  from source with Rust). Falls back to `web-tree-sitter` WASM automatically if
  absent.

## Maintenance & pinning

- `spannercg working-tree [on|off|status]` — persistently toggle local
  working-tree behavior (live `fs.watch`, MCP catch-up sync, and untracked
  file discovery). Defaults to `on`. Override per process with
  `SPANNERCG_WORKING_TREE=0|1`.
- `spannercg watch [path]` — foreground live watcher using native recursive
  `fs.watch` on Windows (supports `--debounce <ms>` in `100-60000`).
- `install.ps1 -WorkingTree on|off` (or `-NoWorkingTree`) — set the persistent
  working-tree sync mode while installing or re-running the installer.
- `spannercg processes` (aliases `ps`, `running`) — list running SpannerCG `serve --mcp`
  processes and lockfiles that may hold `spannercg.db` open on Windows (`--json`
  supported).
- `spannercg stop [path]` — stop all running SpannerCG daemons and `serve --mcp`
  processes and clear any stale `spannercg.lock` before a full `spannercg index`
  (alias workflow: `spannercg unlock --kill-mcp`; for normal updates, just run
  `spannercg sync` — no stop needed).
- `spannercg doctor` — one-shot health check (10 checks): Node >= 22.16,
  `node:sqlite` + FTS5 probe, BOM-free machine config, backend config,
  `registry.db` readability, `mcp_config.json` wiring, active parser engine
  (`codegraph-kernel` native vs `web-tree-sitter` WASM), `working-tree` sync
  mode, file watcher policy, plus local repo DB counts/SCIP/dirty count when
  run inside an indexed repo. Exit code 1 on any failure.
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
