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

describe('Windows Local-First Hardening', () => {
  it('rolls back deleteFile inside storeFileBundle if replacement throws mid-transaction', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-rollback-'));
    const dbPath = path.join(tmp, 'spannercg.db');
    const conn = DatabaseConnection.initialize(dbPath);
    try {
      const db = conn.getDb();
      const queries = new QueryBuilder(db);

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
        edges: [],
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

      // Old file record and node must still be intact.
      const file = db.prepare('SELECT content_hash FROM files WHERE path = ?').get('src/a.ts') as { content_hash: string } | undefined;
      expect(file?.content_hash).toBe('hash-old');
      const nodes = queries.getNodesByFile('src/a.ts');
      expect(nodes.map((n) => n.name)).toEqual(['keepMe']);
    } finally {
      conn.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('picks up untracked working-tree files and clears stale SCIP rows on local edit sync', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-wt-'));
    try {
      execFileSync('git', ['init'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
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

      const cg = CodeGraph.initSync(tmp);
      try {
        await cg.indexAll();

        // Stamp a synthetic SCIP overlay on callee.ts.
        const queries = new QueryBuilder((cg as any).db.getDb());
        const calleeNodes = queries.getNodesByFile('callee.ts');
        expect(calleeNodes.length).toBeGreaterThan(0);
        queries.replaceScipRowsForFile(
          'callee.ts',
          [{ symbolFull: 'scip-sym-greet', nodeId: calleeNodes[0].id, kind: 'function' }],
          []
        );
        queries.setFileScipDocHash('callee.ts', 'scip-hash-1');

        // Create a brand-new UNTRACKED file and edit callee.ts with a line shift (no commit).
        fs.writeFileSync(
          path.join(tmp, 'untracked.ts'),
          'export function addedLater() { return 42; }\n',
          'utf8'
        );
        fs.writeFileSync(
          path.join(tmp, 'callee.ts'),
          '\n\n// docstring shift\nexport function greet(name: string): string { return `hello ${name}`; }\n',
          'utf8'
        );

        const syncRes = await cg.sync();
        expect(syncRes.filesAdded).toBeGreaterThanOrEqual(1);
        expect(syncRes.filesModified).toBeGreaterThanOrEqual(1);

        // Untracked file is indexed.
        expect(queries.getNodesByFile('untracked.ts').some((n) => n.name === 'addedLater')).toBe(true);
        // Stale SCIP rows on modified callee.ts were cleared by tree-sitter sync.
        expect(queries.getScipDefsByFile('callee.ts')).toEqual([]);
        const calleeRow = (cg as any).db.getDb().prepare('SELECT scip_doc_hash FROM files WHERE path = ?').get('callee.ts') as { scip_doc_hash: string | null } | undefined;
        expect(calleeRow?.scip_doc_hash ?? null).toBeNull();
      } finally {
        cg.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
