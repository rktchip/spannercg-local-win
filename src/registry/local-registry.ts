/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * LocalRegistryStore — the `sqlite` machine-backend's registry + graph routing.
 *
 * spannercg-local-win runs the whole product on Node's built-in `node:sqlite`
 * (`DatabaseSync`): no Spanner, no Spanner Omni container, no Docker. The
 * per-repo graph database stays exactly where upstream puts it
 * (`<repo>/.spannercg/spannercg.db`); this store replaces the SHARED registry
 * (the Spanner `codegraph-registry` catalog) with a local SQLite file at
 * `<dbDir>/registry.db`, same row shapes (`RegistryRepoRow`), so every
 * registry consumer — `repos`, `status`, `drop-repo`, the attach resolver,
 * the MCP repo router — works unchanged.
 *
 * `graph_database` holds the repo's graph DB path with FORWARD SLASHES
 * (path.posix-normalized) so a stored key never carries a Windows backslash
 * and round-trips identically on every platform.
 *
 * Spanner-only registry operations (symbol bundles, job ledger, zombie-burn
 * verification) have no local meaning and throw — every caller reaches them
 * only behind a `backend !== 'sqlite'` guard.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { RegistryConfig, RegistryRepoRow } from './registry-store';
import { globalConfigDir } from '../setup/global-config';

/** Local registry DDL — mirrors the Spanner `repos` table's columns 1:1 so
 *  `RegistryRepoRow` maps without translation (languages rides as a JSON
 *  array string instead of ARRAY<STRING>). */
const LOCAL_REGISTRY_DDL = `
CREATE TABLE IF NOT EXISTS repos (
    repo_id TEXT PRIMARY KEY,
    git_remote TEXT,
    default_branch TEXT,
    graph_database TEXT NOT NULL,
    languages TEXT,
    head_sha TEXT,
    extractor_version TEXT,
    artifact_policy TEXT NOT NULL DEFAULT 'none',
    writer_epoch INTEGER NOT NULL DEFAULT 0,
    active_job_id TEXT,
    updated_at TEXT NOT NULL
);
`;

/** Default local data directory: `<global config dir>/sqlite` — e.g.
 *  `%APPDATA%\spannercg\sqlite` on Windows, `~/.config/spannercg/sqlite`
 *  elsewhere. `spannercg setup --backend sqlite` and install.ps1 both honor
 *  an explicit `dbDir` in the machine config over this default. */
export function defaultSqliteDbDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(globalConfigDir(env), 'sqlite');
}

/** Resolve the dbDir for a sqlite-backend machine config (config value wins;
 *  the platform default fills in when `dbDir` is absent). */
export function resolveSqliteDbDir(cfgDbDir: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  return cfgDbDir && cfgDbDir.trim() ? path.resolve(cfgDbDir.trim()) : defaultSqliteDbDir(env);
}

/** Stored-key path normalization: forward slashes, always (path.posix). */
export function toStoredGraphPath(nativePath: string): string {
  return path.posix.normalize(nativePath.replace(/\\/g, '/'));
}

/** Inverse of {@link toStoredGraphPath} — a stored key back to a native path. */
export function fromStoredGraphPath(stored: string): string {
  return stored.replace(/\//g, path.sep);
}

interface RepoRowRaw {
  repo_id: string;
  git_remote: string | null;
  default_branch: string | null;
  graph_database: string;
  languages: string | null;
  head_sha: string | null;
  extractor_version: string | null;
  artifact_policy: string;
  writer_epoch: number;
  active_job_id: string | null;
  updated_at: string;
}

function toRepoRow(r: RepoRowRaw): RegistryRepoRow {
  let languages: string[] | null = null;
  if (r.languages) {
    try {
      const parsed = JSON.parse(r.languages) as unknown;
      if (Array.isArray(parsed)) languages = parsed.map(String);
    } catch { /* malformed vocab — serve null */ }
  }
  return {
    repo_id: r.repo_id,
    git_remote: r.git_remote,
    default_branch: r.default_branch,
    graph_database: r.graph_database,
    languages,
    head_sha: r.head_sha,
    extractor_version: r.extractor_version,
    artifact_policy: r.artifact_policy,
    writer_epoch: Number(r.writer_epoch ?? 0),
    active_job_id: r.active_job_id,
    updated_at: r.updated_at,
  };
}

const SELECT_COLS =
  'repo_id, git_remote, default_branch, graph_database, languages, head_sha, extractor_version, artifact_policy, writer_epoch, active_job_id, updated_at';

const NOT_SUPPORTED = (op: string): Error =>
  new Error(
    `The local sqlite backend does not support "${op}" — it is a Spanner-shared-instance operation. ` +
    'This is an internal error: every caller guards it behind a backend check.'
  );

/** better-sqlite3-shaped shim over a raw node:sqlite DatabaseSync — same
 *  conveniences sqlite-adapter's NodeSqliteAdapter provides, kept local so
 *  the registry has zero db-layer imports. */
function wrapSqlite(raw: any): import('../db/sqlite-adapter').SqliteDatabase {
  return {
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        run: (...params: any[]) => {
          const r = stmt.run(...params);
          return { changes: Number(r?.changes ?? 0), lastInsertRowid: r?.lastInsertRowid ?? 0 };
        },
        get: (...params: any[]) => stmt.get(...params),
        all: (...params: any[]) => stmt.all(...params),
        iterate: (...params: any[]) => stmt.iterate(...params),
      };
    },
    exec: (sql: string) => raw.exec(sql),
    pragma: () => undefined,
    transaction: <T,>(fn: (...args: any[]) => T) => (...args: any[]): T => {
      raw.exec('BEGIN');
      try { const r = fn(...args); raw.exec('COMMIT'); return r; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
    close: () => { if (raw.isOpen) raw.close(); },
    get open() { return Boolean(raw.isOpen); },
  };
}

/**
 * SQLite-backed registry for the `sqlite` machine backend. Duck-typed against
 * the subset of {@link RegistryStore} the CLI, attach resolver, repo router,
 * and status portal use; the Spanner-only surface throws.
 */
export class LocalRegistryStore {
  private closed = false;

  private constructor(private readonly db: import('../db/sqlite-adapter').SqliteDatabase) {}

  /** Open (creating + schema'ing when absent) the local registry at dbDir. */
  static open(dbDir: string): LocalRegistryStore {
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'registry.db');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite');
    const raw = new DatabaseSync(dbPath);
    // Mirror db/index.ts: busy_timeout FIRST (wait out a racing writer -
    // e.g. an MCP query while a git hook syncs), then WAL + sane defaults.
    // The shim's pragma() is a no-op, so these go through raw.exec().
    raw.exec('PRAGMA busy_timeout = 5000');
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec('PRAGMA journal_mode = WAL');
    raw.exec('PRAGMA synchronous = NORMAL');
    const db = wrapSqlite(raw);
    db.exec(LOCAL_REGISTRY_DDL);
    return new LocalRegistryStore(db);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('LocalRegistryStore is closed');
  }

  private nowIso(): string {
    return new Date().toISOString();
  }

  /** Every repo, newest activity first — same contract as RegistryStore. */
  async listRepos(): Promise<RegistryRepoRow[]> {
    this.assertOpen();
    const rows = this.db.prepare(`SELECT ${SELECT_COLS} FROM repos ORDER BY updated_at DESC`).all() as RepoRowRaw[];
    return rows.map(toRepoRow);
  }

  /** One repos row, or null. */
  async getRepo(repoId: string): Promise<RegistryRepoRow | null> {
    this.assertOpen();
    const row = this.db.prepare(`SELECT ${SELECT_COLS} FROM repos WHERE repo_id = ?`).get(repoId) as RepoRowRaw | undefined;
    return row ? toRepoRow(row) : null;
  }

  /** head_sha as recorded (null when no index has completed). */
  async getRepoHeadSha(repoId: string): Promise<string | null> {
    this.assertOpen();
    const row = this.db.prepare('SELECT head_sha FROM repos WHERE repo_id = ?').get(repoId) as { head_sha: string | null } | undefined;
    return row?.head_sha ?? null;
  }

  /**
   * Register a repo (idempotent): insert, or refresh the benign directory
   * fields on conflict. `graph_database` is a stored key — callers pass a
   * path.posix-normalized path (see {@link toStoredGraphPath}).
   */
  async ensureRepo(repoId: string, info: { graphDatabase: string; gitRemote?: string; defaultBranch?: string }): Promise<void> {
    this.assertOpen();
    const now = this.nowIso();
    this.db.prepare(
      `INSERT INTO repos (repo_id, graph_database, git_remote, default_branch, writer_epoch, updated_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(repo_id) DO UPDATE SET
         graph_database = excluded.graph_database,
         git_remote = COALESCE(excluded.git_remote, repos.git_remote),
         default_branch = COALESCE(excluded.default_branch, repos.default_branch),
         updated_at = excluded.updated_at`
    ).run(repoId, info.graphDatabase, info.gitRemote ?? null, info.defaultBranch ?? null, now);
  }

  /**
   * Refresh a repo's directory fields after an index/sync: updated_at always;
   * languages/head_sha/extractor_version only when supplied (null keeps the
   * prior value).
   */
  async touchRepo(
    repoId: string,
    updates: { languages?: string[] | null; headSha?: string | null; extractorVersion?: string | null; gitRemote?: string | null; defaultBranch?: string | null }
  ): Promise<void> {
    this.assertOpen();
    const row = await this.getRepo(repoId);
    if (!row) return; // nothing to touch — ensureRepo owns creation
    this.db.prepare(
      `UPDATE repos SET
         updated_at = ?,
         languages = CASE WHEN ? IS NULL THEN languages ELSE ? END,
         head_sha = CASE WHEN ? IS NULL THEN head_sha ELSE ? END,
         extractor_version = CASE WHEN ? IS NULL THEN extractor_version ELSE ? END,
         git_remote = CASE WHEN ? IS NULL THEN git_remote ELSE ? END,
         default_branch = CASE WHEN ? IS NULL THEN default_branch ELSE ? END
       WHERE repo_id = ?`
    ).run(
      this.nowIso(),
      updates.languages === undefined ? null : JSON.stringify(updates.languages ?? null), updates.languages === undefined ? null : JSON.stringify(updates.languages ?? null),
      updates.headSha ?? null, updates.headSha ?? null,
      updates.extractorVersion ?? null, updates.extractorVersion ?? null,
      updates.gitRemote ?? null, updates.gitRemote ?? null,
      updates.defaultBranch ?? null, updates.defaultBranch ?? null,
      repoId
    );
  }

  /** Row counts — local mode keeps no symbol/job tables; always zeros. */
  async countRepoData(_repoId: string): Promise<{ files: number; defs: number; refs: number; jobs: number }> {
    this.assertOpen();
    return { files: 0, defs: 0, refs: 0, jobs: 0 };
  }

  /** No job history locally — the portal renders an empty strip. */
  async listRecentJobs(_repoId: string, _limit = 20): Promise<import('./registry-store').RegistryJobRow[]> {
    this.assertOpen();
    return [];
  }

  async getJobEvents(_repoId: string, _jobId: string): Promise<import('./registry-store').RegistryJobEventRow[]> {
    this.assertOpen();
    return [];
  }

  /** The receipt wall is a Spanner push-path artifact — empty locally. */
  async getRegistryFiles(_repoId: string): Promise<Map<string, string>> {
    this.assertOpen();
    return new Map();
  }

  /**
   * Purge a repo: delete its registry row. The local graph database file is
   * the CALLER's to delete (drop-repo does it from the plan's path) — the
   * registry never touches files outside dbDir.
   */
  async purgeRepo(
    repoId: string,
    onProgress?: (table: string, deleted: number) => void
  ): Promise<{ refs: number; defs: number; files: number; jobs: number }> {
    this.assertOpen();
    const r = this.db.prepare('DELETE FROM repos WHERE repo_id = ?').run(repoId);
    onProgress?.('repos', Number(r.changes ?? 0));
    return { refs: 0, defs: 0, files: 0, jobs: 0 };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch { /* already gone */ }
  }

  // ── Spanner-only surface: guarded upstream, never reachable locally ──────
  async dropDatabase(): Promise<void> { throw NOT_SUPPORTED('dropDatabase'); }
  async runTransaction<T>(_fn: (txn: unknown) => Promise<T>): Promise<T> { throw NOT_SUPPORTED('runTransaction'); }
  async pushFileBundles(): Promise<void> { throw NOT_SUPPORTED('pushFileBundles'); }
  async getExistingSymbolKeys(): Promise<never> { throw NOT_SUPPORTED('getExistingSymbolKeys'); }
  async lookupSymbol(): Promise<never> { throw NOT_SUPPORTED('lookupSymbol'); }
}

/** True when registry coordinates target the local sqlite backend. */
export function isSqliteRegistryConfig(cfg: RegistryConfig | null | undefined): boolean {
  return Boolean(cfg && cfg.backend === 'sqlite');
}
