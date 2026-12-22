---
name: spannercg-local-win
description: >-
  Companion CLI reference for the local Windows SQLite fork (`spannercg-local-win`).
  Use when the user asks for an architecture map or Mermaid diagram (`spannercg map`),
  dead-code or circular-dependency hygiene audits (`spannercg audit`), impacted test
  selection for git diffs (`spannercg affected --uncommitted`), opt-in Markdown
  docs-to-code indexing (`--docs`), toggling local working-tree sync
  (`spannercg working-tree`), foreground watching (`spannercg watch`), or local
  SQLite diagnostics/maintenance (`spannercg doctor`, `spannercg compact`). For all
  normal code search, call paths, and edits, keep using Google's official `spannercg`
  plugin (`spannercg_explore`, `spannercg_node`, etc.).
---

# `spannercg-local-win` Local CLI Companions

Google's official `spannercg` plugin handles code search, call trails, and impact
analysis via MCP (`spannercg_explore`, `spannercg_node`, `spannercg_callers`,
`spannercg_impact`, `spannercg_list_repos`). Keep using those MCP tools as the
default.

Use these additive local CLI commands on Windows (`node:sqlite` backend) when
specifically relevant:

## Architecture, Hygiene & Test Targeting

- **Architecture map & subsystems:**
  ```powershell
  spannercg map --md                # Markdown brief (or `--md ARCHITECTURE.md`)
  spannercg map --mermaid           # Mermaid flowchart LR of subsystem coupling
  spannercg map --repo <name>       # Query another locally registered repo
  ```
- **Dead-code, cycles & ref hygiene audit:**
  ```powershell
  spannercg audit --internal-only   # Unreferenced non-exported helpers (lowest noise)
  spannercg audit --repo <name>     # Audit another locally registered repo
  ```
- **Diff-to-test selection:**
  ```powershell
  spannercg affected --uncommitted  # Modified, staged, and untracked files
  spannercg affected --staged       # Staged files only
  spannercg affected --base main    # Changes since main + working tree
  ```

## Indexing, Working-Tree Sync & Maintenance

- **Opt-in Markdown docs-to-code linking:** `spannercg index --docs` (persists
  `"indexDocs": true` in `spannercg.json`; remove with `--no-docs`).
- **Working-tree sync toggle:** `spannercg working-tree status|on|off` (toggles
  live `fs.watch`, MCP catch-up sync, and untracked discovery; per-process
  override via `SPANNERCG_WORKING_TREE=0|1`).
- **Foreground watcher:** `spannercg watch [path]` (`--debounce <ms>` in `100-60000`).
- **Git sync hooks:** `spannercg hooks [path]` / `spannercg unhooks [path]`
  (non-destructive marker blocks honoring `core.hooksPath`).
- **Health, processes & compaction:** `spannercg doctor` (10 checks),
  `spannercg processes` (alias `ps` — lists live `serve --mcp` processes and
  lock files), `spannercg stop` (stops daemons + MCP processes + clears stale
  locks before a full `index`), and `spannercg compact` (WAL checkpoint + `VACUUM`).

## Guardrails

- Never bypass or replace `spannercg_explore` for ordinary code questions.
- Never run `spannercg index` unsolicited without user confirmation.
- Do not pass `--store-source` on the local `sqlite` backend (source is read off disk).
