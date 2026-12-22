/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { DatabaseConnection } from '../src/db';
import { QueryBuilder } from '../src/db/queries';
import { CodeGraph } from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import {
  installGitSyncHook,
  removeGitSyncHook,
  isStrictLegacySpannerHook,
  WINDOWS_SYNC_HOOKS,
} from '../src/sync/git-hooks';
import { writeGlobalConfig, resolveWorkingTreeSync } from '../src/setup/global-config';
import { watchDisabledReason } from '../src/sync/watch-policy';

function makeEnv(appData: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    APPDATA: appData,
    XDG_CONFIG_HOME: appData,
    ...extra,
  };
}

function getRawDb(cg: CodeGraph) {
  return (cg as unknown as { db: { getDb(): ReturnType<DatabaseConnection['getDb']> } }).db.getDb();
}

describe('Windows Local-First Hardening', () => {
  it('rolls back deleteFile and cross-file extraEdges inside storeFileBundle on mid-transaction throw', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-rollback-'));
    const dbPath = path.join(tmp, 'spannercg.db');
    const conn = DatabaseConnection.initialize(dbPath);
    try {
      const db = conn.getDb();
      const queries = new QueryBuilder(db);

      queries.storeFileBundle({
        nodes: [
          {
            id: 'caller-node',
            kind: 'function',
            name: 'callerFn',
            qualifiedName: 'callerFn',
            filePath: 'src/caller.ts',
            language: 'typescript',
            startLine: 1,
            endLine: 3,
            startColumn: 0,
            endColumn: 1,
            isExported: true,
            isAsync: false,
            isStatic: false,
            isAbstract: false,
            updatedAt: Date.now(),
          },
        ],
        edges: [],
        refs: [],
        file: {
          path: 'src/caller.ts',
          contentHash: 'hash-caller',
          language: 'typescript',
          size: 40,
          modifiedAt: 1000,
          indexedAt: 1000,
          nodeCount: 1,
        },
      });

      queries.storeFileBundle({
        nodes: [
          {
            id: 'node-old-1',
            kind: 'function',
            name: 'keepMe',
            qualifiedName: 'keepMe',
            filePath: 'src/a.ts',
            language: 'typescript',
            startLine: 1,
            endLine: 3,
            startColumn: 0,
            endColumn: 1,
            isExported: true,
            isAsync: false,
            isStatic: false,
            isAbstract: false,
            updatedAt: Date.now(),
          },
        ],
        edges: [
          {
            source: 'caller-node',
            target: 'node-old-1',
            kind: 'calls',
            line: 2,
          },
        ],
        refs: [],
        file: {
          path: 'src/a.ts',
          contentHash: 'hash-old',
          language: 'typescript',
          size: 42,
          modifiedAt: 1000,
          indexedAt: 1000,
          nodeCount: 1,
        },
      });

      // Force a failure after deleteFile runs inside storeFileBundle's transaction.
      const origUpsert = queries.upsertFile.bind(queries);
      queries.upsertFile = () => {
        throw new Error('simulated crash mid-bundle');
      };

      expect(() =>
        queries.storeFileBundle({
          replaceFilePath: 'src/a.ts',
          nodes: [
            {
              id: 'node-new-1',
              kind: 'function',
              name: 'partial',
              qualifiedName: 'partial',
              filePath: 'src/a.ts',
              language: 'typescript',
              startLine: 1,
              endLine: 2,
              startColumn: 0,
              endColumn: 1,
              isExported: true,
              isAsync: false,
              isStatic: false,
              isAbstract: false,
              updatedAt: Date.now(),
            },
          ],
          edges: [],
          refs: [],
          extraEdges: [
            {
              source: 'caller-node',
              target: 'node-new-1',
              kind: 'calls',
              line: 2,
            },
          ],
          file: {
            path: 'src/a.ts',
            contentHash: 'hash-new',
            language: 'typescript',
            size: 50,
            modifiedAt: 2000,
            indexedAt: 2000,
            nodeCount: 1,
          },
        })
      ).toThrow('simulated crash mid-bundle');

      queries.upsertFile = origUpsert;

      // Old file record, node, AND cross-file incoming edge must still be intact.
      const file = db.prepare('SELECT content_hash FROM files WHERE path = ?').get('src/a.ts') as { content_hash: string } | undefined;
      expect(file?.content_hash).toBe('hash-old');
      expect(queries.getNodesByFile('src/a.ts').map((n) => n.name)).toEqual(['keepMe']);
      const oldEdge = db.prepare('SELECT source, target FROM edges WHERE source = ? AND target = ?').get('caller-node', 'node-old-1');
      expect(oldEdge).toBeDefined();

      // Now let replacement succeed atomically with extraEdges pointing at node-new-2.
      queries.storeFileBundle({
        replaceFilePath: 'src/a.ts',
        nodes: [
          {
            id: 'node-new-2',
            kind: 'function',
            name: 'keepMe',
            qualifiedName: 'keepMe',
            filePath: 'src/a.ts',
            language: 'typescript',
            startLine: 5,
            endLine: 8,
            startColumn: 0,
            endColumn: 1,
            isExported: true,
            isAsync: false,
            isStatic: false,
            isAbstract: false,
            updatedAt: Date.now(),
          },
        ],
        edges: [],
        refs: [],
        extraEdges: [
          {
            source: 'caller-node',
            target: 'node-new-2',
            kind: 'calls',
            line: 2,
          },
        ],
        file: {
          path: 'src/a.ts',
          contentHash: 'hash-new-2',
          language: 'typescript',
          size: 55,
          modifiedAt: 3000,
          indexedAt: 3000,
          nodeCount: 1,
        },
      });
      const newEdge = db.prepare('SELECT source, target FROM edges WHERE source = ? AND target = ?').get('caller-node', 'node-new-2');
      expect(newEdge).toBeDefined();
      const staleEdge = db.prepare('SELECT source, target FROM edges WHERE source = ? AND target = ?').get('caller-node', 'node-old-1');
      expect(staleEdge).toBeUndefined();
    } finally {
      conn.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('handles untracked add, line shift, rename, cross-file move, delete+recreate, and SCIP clear cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-lifecycle-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      fs.writeFileSync(
        path.join(tmp, 'callee.ts'),
        'export function greet(name: string): string { return `hi ${name}`; }\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp, 'caller.ts'),
        "import { greet } from './callee';\nexport function run() { return greet('world'); }\n",
        'utf8'
      );
      execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init'], {
        cwd: tmp,
        stdio: 'ignore',
        windowsHide: true,
      });

      const cg = await CodeGraph.init(tmp, { index: true });
      try {
        const db = getRawDb(cg);
        const queries = new QueryBuilder(db);

        const assertNoOrphanEdges = () => {
          const orphans = db.prepare(`
            SELECT COUNT(*) AS n FROM edges e
            WHERE NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id = e.source)
               OR NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id = e.target)
          `).get() as { n: number };
          expect(orphans.n).toBe(0);
        };

        // 0. Stamp synthetic SCIP overlay on callee.ts.
        const initialCallee = queries.getNodesByFile('callee.ts').find((n) => n.name === 'greet');
        expect(initialCallee).toBeDefined();
        queries.replaceScipRowsForFile(
          'callee.ts',
          [{ symbolFull: 'scip-sym-greet', nodeId: initialCallee!.id, kind: 'function' }],
          [{ symbolFull: 'scip-ext-ref', nodeId: initialCallee!.id, edgeKind: 'calls', firstLine: 1, occCount: 1 }]
        );
        queries.setFileScipDocHash('callee.ts', 'scip-hash-1');

        // 1. Untracked add + line shift on callee.ts (no commit).
        fs.writeFileSync(path.join(tmp, 'untracked.ts'), 'export function addedLater() { return 42; }\n', 'utf8');
        fs.writeFileSync(
          path.join(tmp, 'callee.ts'),
          '\n\n// docstring shift\nexport function greet(name: string): string { return `hello ${name}`; }\n',
          'utf8'
        );
        const s1 = await cg.sync();
        expect(s1.filesAdded).toBeGreaterThanOrEqual(1);
        expect(s1.filesModified).toBeGreaterThanOrEqual(1);

        expect(queries.getNodesByFile('untracked.ts').some((n) => n.name === 'addedLater')).toBe(true);
        const shiftedGreet = queries.getNodesByFile('callee.ts').find((n) => n.name === 'greet');
        expect(shiftedGreet?.startLine).toBe(4);
        const callersAfterShift = await cg.getCallers(shiftedGreet!.id);
        expect(callersAfterShift.some((c) => c.node.name === 'run')).toBe(true);
        expect(queries.getScipDefsByFile('callee.ts')).toEqual([]);
        expect(queries.getScipExtRefsByFile('callee.ts')).toEqual([]);
        const calleeRow = db.prepare('SELECT scip_doc_hash FROM files WHERE path = ?').get('callee.ts') as { scip_doc_hash: string | null } | undefined;
        expect(calleeRow?.scip_doc_hash ?? null).toBeNull();
        assertNoOrphanEdges();

        // 2. Symbol rename (greet -> salute) + caller update.
        fs.writeFileSync(
          path.join(tmp, 'callee.ts'),
          'export function salute(name: string): string { return `salut ${name}`; }\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(tmp, 'caller.ts'),
          "import { salute } from './callee';\nexport function run() { return salute('world'); }\n",
          'utf8'
        );
        await cg.sync();
        expect(queries.getNodesByFile('callee.ts').some((n) => n.name === 'greet')).toBe(false);
        const staleFtsGreet = db.prepare("SELECT COUNT(*) AS n FROM nodes_fts WHERE nodes_fts MATCH 'greet'").get() as { n: number };
        expect(staleFtsGreet.n).toBe(0);
        const saluteNode = queries.getNodesByFile('callee.ts').find((n) => n.name === 'salute');
        expect(saluteNode).toBeDefined();
        expect((await cg.getCallers(saluteNode!.id)).some((c) => c.node.name === 'run')).toBe(true);
        assertNoOrphanEdges();

        // 3. Symbol move across files (callee.ts -> moved.ts).
        fs.unlinkSync(path.join(tmp, 'callee.ts'));
        fs.writeFileSync(
          path.join(tmp, 'moved.ts'),
          'export function salute(name: string): string { return `moved ${name}`; }\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(tmp, 'caller.ts'),
          "import { salute } from './moved';\nexport function run() { return salute('world'); }\n",
          'utf8'
        );
        await cg.sync();
        expect(queries.getNodesByFile('callee.ts')).toEqual([]);
        const movedSalute = queries.getNodesByFile('moved.ts').find((n) => n.name === 'salute');
        expect(movedSalute).toBeDefined();
        expect((await cg.getCallers(movedSalute!.id)).some((c) => c.node.name === 'run')).toBe(true);
        assertNoOrphanEdges();

        // 4. Unstaged delete + recreate of moved.ts.
        const movedSaluteId = movedSalute!.id;
        fs.unlinkSync(path.join(tmp, 'moved.ts'));
        await cg.sync();
        expect(queries.getNodesByFile('moved.ts')).toEqual([]);
        const ftsDeletedRows = db.prepare("SELECT id, name FROM nodes_fts WHERE nodes_fts MATCH 'salute'").all() as Array<{ id: string; name: string }>;
        expect(ftsDeletedRows.some((r) => r.id === movedSaluteId)).toBe(false);
        const ftsOrphans = db.prepare('SELECT COUNT(*) AS n FROM nodes_fts WHERE id NOT IN (SELECT id FROM nodes)').get() as { n: number };
        expect(ftsOrphans.n).toBe(0);
        assertNoOrphanEdges();

        fs.writeFileSync(
          path.join(tmp, 'moved.ts'),
          'export function salute(name: string): string { return `back ${name}`; }\n',
          'utf8'
        );
        await cg.sync();
        const recreatedSalute = queries.getNodesByFile('moved.ts').find((n) => n.name === 'salute');
        expect(recreatedSalute).toBeDefined();
        expect((await cg.getCallers(recreatedSalute!.id)).some((c) => c.node.name === 'run')).toBe(true);
        assertNoOrphanEdges();
      } finally {
        cg.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('serves concurrent MCP explore/node reads during sync without SQLITE_BUSY', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-conc-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      fs.writeFileSync(path.join(tmp, 'a.ts'), 'export function alpha() { return 1; }\n', 'utf8');
      fs.writeFileSync(
        path.join(tmp, 'b.ts'),
        "import { alpha } from './a';\nexport function beta() { return alpha(); }\n",
        'utf8'
      );
      const cg = await CodeGraph.init(tmp, { index: true });
      const handler = new ToolHandler(cg);
      try {
        // Trigger a write-side sync concurrently with read tool calls.
        fs.writeFileSync(path.join(tmp, 'c.ts'), 'export function gamma() { return 3; }\n', 'utf8');
        const results = await Promise.all([
          cg.sync(),
          handler.execute('spannercg_explore', { query: 'alpha beta' }),
          handler.execute('spannercg_node', { file: 'a.ts' }),
          handler.execute('spannercg_node', { symbol: 'alpha', includeCode: true }),
        ]);
        for (const r of results.slice(1)) {
          const res = r as { content: Array<{ text: string }>; isError?: boolean };
          expect(res.isError).not.toBe(true);
          expect(res.content[0]?.text ?? '').not.toMatch(/SQLITE_BUSY|database is locked/i);
        }
      } finally {
        cg.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('installs and removes WINDOWS_SYNC_HOOKS safely without clobbering user hooks mentioning spannercg', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-hooks-safe-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore', windowsHide: true });
      const customHooksDir = path.join(repo, '.githooks');
      fs.mkdirSync(customHooksDir, { recursive: true });
      execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: repo, stdio: 'ignore', windowsHide: true });

      const userHook = '#!/bin/sh\n# Remind devs about spannercg sync before release\necho "custom hook ran"\n';
      fs.writeFileSync(path.join(customHooksDir, 'post-commit'), userHook, 'utf8');

      // Legacy helper rejects custom user hooks that mention spannercg.
      expect(isStrictLegacySpannerHook(userHook)).toBe(false);
      expect(isStrictLegacySpannerHook('#!/bin/sh\nspannercg sync\n')).toBe(true);
      expect(
        isStrictLegacySpannerHook('#!/bin/sh\nif [ "${3:-1}" = "1" ]; then\n  spannercg sync\nfi\n')
      ).toBe(true);

      const installed = installGitSyncHook(repo, WINDOWS_SYNC_HOOKS);
      expect(installed.hooksDir).toBe(customHooksDir);
      expect(installed.installed).toEqual(WINDOWS_SYNC_HOOKS);

      const postCommit = fs.readFileSync(path.join(customHooksDir, 'post-commit'), 'utf8');
      expect(postCommit).toContain('echo "custom hook ran"');
      expect(postCommit).toContain('APPDATA/npm/spannercg');

      const postCheckout = fs.readFileSync(path.join(customHooksDir, 'post-checkout'), 'utf8');
      expect(postCheckout).toContain('if [ "${3:-1}" = "1" ]; then');

      // Remove strips only marker block and preserves the user hook.
      removeGitSyncHook(repo, WINDOWS_SYNC_HOOKS);
      const afterRemove = fs.readFileSync(path.join(customHooksDir, 'post-commit'), 'utf8');
      expect(afterRemove).toContain('echo "custom hook ran"');
      expect(afterRemove).not.toContain('# >>> spannercg sync hook >>>');
      expect(fs.existsSync(path.join(customHooksDir, 'post-checkout'))).toBe(false);
      expect(fs.existsSync(path.join(customHooksDir, 'pre-push'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('persists workingTreeSync toggle and overrides watch policy + untracked discovery', async () => {
    const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-wt-cfg-'));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-wt-repo-'));
    const origEnv = process.env.SPANNERCG_WORKING_TREE;
    const origAppData = process.env.APPDATA;
    const origXdg = process.env.XDG_CONFIG_HOME;
    try {
      const env = makeEnv(appData);
      writeGlobalConfig({ backend: 'sqlite', workingTreeSync: false }, env);
      expect(resolveWorkingTreeSync(env)).toEqual({ enabled: false, source: 'config' });
      expect(watchDisabledReason(repo, { env, isWsl: false })).toMatch(/working-tree sync is disabled/);
      expect(watchDisabledReason(repo, { env: { ...env, SPANNERCG_WORKING_TREE: '1' }, isWsl: false })).toBeNull();
      expect(watchDisabledReason(repo, { env: { ...env, SPANNERCG_FORCE_WATCH: '1' }, isWsl: false })).toBeNull();

      // Verify sync() skips untracked files when workingTreeSync is OFF, and indexes them when ON.
      execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore', windowsHide: true });
      fs.writeFileSync(path.join(repo, 'tracked.ts'), 'export function trackedFn() { return 1; }\n', 'utf8');
      execFileSync('git', ['add', 'tracked.ts'], { cwd: repo, stdio: 'ignore', windowsHide: true });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init'], {
        cwd: repo,
        stdio: 'ignore',
        windowsHide: true,
      });

      process.env.APPDATA = appData;
      process.env.XDG_CONFIG_HOME = appData;
      delete process.env.SPANNERCG_WORKING_TREE;

      const cg = await CodeGraph.init(repo, { index: true });
      try {
        const queries = new QueryBuilder(getRawDb(cg));
        fs.writeFileSync(path.join(repo, 'untracked_toggle.ts'), 'export function hiddenWhileOff() { return 2; }\n', 'utf8');
        await cg.sync();
        expect(queries.getNodesByFile('untracked_toggle.ts')).toEqual([]);

        // Turn working-tree sync back ON -> untracked file is picked up.
        writeGlobalConfig({ workingTreeSync: true }, env);
        await cg.sync();
        expect(queries.getNodesByFile('untracked_toggle.ts').some((n) => n.name === 'hiddenWhileOff')).toBe(true);
      } finally {
        cg.close();
      }
    } finally {
      if (origEnv === undefined) delete process.env.SPANNERCG_WORKING_TREE;
      else process.env.SPANNERCG_WORKING_TREE = origEnv;
      if (origAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = origAppData;
      if (origXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = origXdg;
      fs.rmSync(appData, { recursive: true, force: true });
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
