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
import CodeGraph from '../src/index';
import { isSourceFile } from '../src/extraction/grammars';
import { clearProjectConfigCache, setIndexDocs } from '../src/project-config';
import {
  classifyEdgeConfidence,
  computeCodebaseMap,
  computeRepoAudit,
  renderMapMarkdown,
  renderMapMermaid,
  renderMapText,
  renderAuditText,
  collectGitChangedFiles,
} from '../src/graph/solo-analysis';

function getRawDb(cg: CodeGraph) {
  return (cg as unknown as { db: { getDb(): import('../src/db/sqlite-adapter').SqliteDatabase } }).db.getDb();
}

describe('Solo-Dev Graph Features', () => {
  it('classifies 4-tier edge confidence accurately without mutating provenance', () => {
    expect(classifyEdgeConfidence({ provenance: 'scip', metadata: { confidence: 0.2 } })).toBe('scip');
    expect(classifyEdgeConfidence({ provenance: 'heuristic', metadata: { confidence: 0.99 } })).toBe('heuristic');
    expect(classifyEdgeConfidence({ provenance: undefined, metadata: { resolvedBy: 'fuzzy', confidence: 0.9 } })).toBe('ambiguous');
    expect(classifyEdgeConfidence({ provenance: undefined, metadata: { resolvedBy: 'name', confidence: 0.5 } })).toBe('ambiguous');
    expect(classifyEdgeConfidence({ provenance: 'tree-sitter', metadata: { resolvedBy: 'import', confidence: 0.9 } })).toBe('tree-sitter');
    expect(classifyEdgeConfidence(null)).toBe('tree-sitter');
  });

  it('indexes Markdown docs opt-in and links backticked symbols while keeping default isSourceFile false', async () => {
    expect(isSourceFile('README.md')).toBe(false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-docs-'));
    try {
      clearProjectConfigCache();
      execFileSync('git', ['init', '-q'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      fs.writeFileSync(path.join(tmp, 'spannercg.json'), JSON.stringify({ indexDocs: true }), 'utf8');
      fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, 'src', 'auth.ts'),
        'export function verifyToken(raw: string): boolean { return raw.length > 0; }\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp, 'docs', 'design.md'),
        [
          '# Auth Design',
          'Calls `verifyToken()` from `src/auth.ts` to validate sessions.',
          '',
          '```python',
          '# not a heading inside code fence',
          '```',
          '',
          '## Edge Cases',
          'See `verifyToken` notes.',
        ].join('\n'),
        'utf8'
      );

      const cg = await CodeGraph.init(tmp, { index: true });
      try {
        const db = getRawDb(cg);
        const docNodes = db.prepare("SELECT kind, name FROM nodes WHERE file_path = 'docs/design.md'").all() as Array<{ kind: string; name: string }>;
        expect(docNodes.some((n) => n.kind === 'file' && n.name === 'design.md')).toBe(true);
        expect(docNodes.some((n) => n.kind === 'module' && n.name === 'Auth Design')).toBe(true);
        expect(docNodes.some((n) => n.kind === 'module' && n.name === 'Edge Cases')).toBe(true);
        expect(docNodes.some((n) => n.name.includes('not a heading'))).toBe(false);

        const docLinks = db.prepare(`
          SELECT s.file_path AS src_file, t.file_path AS tgt_file, t.name AS tgt_name, e.kind, e.provenance, e.metadata
          FROM edges e
          JOIN nodes s ON s.id = e.source
          JOIN nodes t ON t.id = e.target
          WHERE s.file_path = 'docs/design.md' AND t.file_path = 'src/auth.ts'
        `).all() as Array<{ src_file: string; tgt_file: string; tgt_name: string; kind: string; provenance: string | null; metadata: string | null }>;
        const verifyLink = docLinks.find((l) => l.tgt_name === 'verifyToken' && l.kind === 'references');
        expect(verifyLink).toBeDefined();
        const verifyMeta = verifyLink?.metadata ? JSON.parse(verifyLink.metadata) as Record<string, unknown> : null;
        expect(classifyEdgeConfidence({ provenance: verifyLink?.provenance, metadata: verifyMeta })).toBe('tree-sitter');

        // Map counts docFiles separately and keeps markdown headings out of code hubs.
        const docMap = computeCodebaseMap(db);
        expect(docMap.totals.docFiles).toBe(1);
        expect(docMap.hubs.some((h) => h.filePath === 'docs/design.md')).toBe(false);
      } finally {
        cg.close();
      }
    } finally {
      clearProjectConfigCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('persists and removes indexDocs cleanly in spannercg.json without losing other keys', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-indexdocs-'));
    try {
      fs.writeFileSync(path.join(tmp, 'spannercg.json'), JSON.stringify({ repoId: 'demo', exclude: ['dist/**'] }, null, 2), 'utf8');
      setIndexDocs(tmp, true);
      const afterOn = JSON.parse(fs.readFileSync(path.join(tmp, 'spannercg.json'), 'utf8')) as Record<string, unknown>;
      expect(afterOn.repoId).toBe('demo');
      expect(afterOn.exclude).toEqual(['dist/**']);
      expect(afterOn.indexDocs).toBe(true);

      setIndexDocs(tmp, false);
      const afterOff = JSON.parse(fs.readFileSync(path.join(tmp, 'spannercg.json'), 'utf8')) as Record<string, unknown>;
      expect(afterOff.repoId).toBe('demo');
      expect(afterOff.indexDocs).toBeUndefined();
    } finally {
      clearProjectConfigCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('computes codebase map (communities, hubs, cycles) and audit (dead symbols, failed refs, ambiguous edges)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-solo-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      fs.mkdirSync(path.join(tmp, 'src', 'auth'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src', 'billing'), { recursive: true });
      fs.mkdirSync(path.join(tmp, '__tests__'), { recursive: true });

      fs.writeFileSync(
        path.join(tmp, 'src', 'auth', 'core.ts'),
        'export function sharedHub(): number { return 1; }\nexport function orphanHelper(): number { return 99; }\nfunction privateDeadFn(): number { return -1; }\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp, 'src', 'auth', 'login.ts'),
        "import { sharedHub } from './core';\nexport function login() { return sharedHub(); }\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp, 'src', 'billing', 'cycleA.ts'),
        "import { fnB } from './cycleB';\nimport { sharedHub } from '../auth/core';\nexport function fnA(n: number): number { return n > 0 ? fnB(n - 1) : sharedHub(); }\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp, 'src', 'billing', 'cycleB.ts'),
        "import { fnA } from './cycleA';\nexport function fnB(n: number): number { return n > 0 ? fnA(n - 1) : 0; }\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmp, '__tests__', 'auth.test.ts'),
        'export function testOnlyHelper() { return 0; }\n',
        'utf8'
      );

      const cg = await CodeGraph.init(tmp, { index: true });
      try {
        const db = getRawDb(cg);
        const map = computeCodebaseMap(db);
        expect(map.totals.files).toBe(5);
        expect(map.communities.length).toBeGreaterThanOrEqual(1);
        expect(map.hubs[0]?.name).toBe('sharedHub');
        expect(map.cycles.some((c) => c.includes('src/billing/cycleA.ts') && c.includes('src/billing/cycleB.ts'))).toBe(true);

        const md = renderMapMarkdown(map, 'solo-test');
        expect(md).toContain('# Architecture Map: solo-test');
        expect(md).toContain('sharedHub');
        const mermaid = renderMapMermaid(map);
        expect(mermaid.startsWith('flowchart LR')).toBe(true);
        expect(renderMapText(map)).toContain('SpannerCG Codebase Map');

        // Insert a failed ref and an ambiguous edge for audit verification.
        const loginNode = db.prepare("SELECT id FROM nodes WHERE name = 'login' LIMIT 1").get() as { id: string };
        const hubNode = db.prepare("SELECT id FROM nodes WHERE name = 'sharedHub' LIMIT 1").get() as { id: string };
        db.prepare(
          "INSERT INTO unresolved_refs (from_node_id, reference_name, reference_kind, line, col, file_path, language, status) VALUES (?, 'missingFn', 'calls', 1, 0, 'src/auth/login.ts', 'typescript', 'failed')"
        ).run(loginNode.id);
        db.prepare(
          "INSERT OR IGNORE INTO edges (source, target, kind, metadata, line, col, provenance) VALUES (?, ?, 'references', ?, 2, 0, NULL)"
        ).run(loginNode.id, hubNode.id, JSON.stringify({ resolvedBy: 'fuzzy', confidence: 0.5 }));

        const audit = computeRepoAudit(db);
        expect(audit.deadSymbols.some((s) => s.name === 'orphanHelper')).toBe(true);
        expect(audit.deadSymbols.some((s) => s.name === 'privateDeadFn')).toBe(true);
        expect(audit.deadSymbols.some((s) => s.name === 'sharedHub')).toBe(false);
        expect(audit.deadSymbols.some((s) => s.name === 'testOnlyHelper')).toBe(false);
        expect(audit.cycles.length).toBeGreaterThanOrEqual(1);
        expect(audit.failedRefs.total).toBe(1);
        expect(audit.ambiguousEdges.total).toBe(1);
        expect(renderAuditText(audit)).toContain('orphanHelper');

        const internalAudit = computeRepoAudit(db, { internalOnly: true });
        expect(internalAudit.deadSymbols.some((s) => s.name === 'privateDeadFn')).toBe(true);
        expect(internalAudit.deadSymbols.some((s) => s.name === 'orphanHelper')).toBe(false);
      } finally {
        cg.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('collects git changed files cleanly for uncommitted, staged, and base modes on Windows', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-diff-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'base.ts'), 'export const a = 1;\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init'], {
        cwd: tmp,
        stdio: 'ignore',
        windowsHide: true,
      });

      fs.writeFileSync(path.join(tmp, 'src', 'staged.ts'), 'export const b = 2;\n', 'utf8');
      execFileSync('git', ['add', 'src/staged.ts'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      fs.writeFileSync(path.join(tmp, 'src', 'untracked.ts'), 'export const c = 3;\n', 'utf8');

      const staged = collectGitChangedFiles(tmp, { staged: true });
      expect(staged).toEqual(['src/staged.ts']);

      const uncommitted = collectGitChangedFiles(tmp, { uncommitted: true });
      expect(uncommitted).toContain('src/staged.ts');
      expect(uncommitted).toContain('src/untracked.ts');
      for (const f of uncommitted) expect(f.includes('\\')).toBe(false);

      const fromBase = collectGitChangedFiles(tmp, { base: 'HEAD' });
      expect(fromBase).toContain('src/staged.ts');
      expect(fromBase).toContain('src/untracked.ts');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('throws a friendly error when collectGitChangedFiles runs outside a git repository', () => {
    const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-nongit-'));
    try {
      expect(() => collectGitChangedFiles(nonGit, { uncommitted: true })).toThrow(/git status failed/i);
    } finally {
      fs.rmSync(nonGit, { recursive: true, force: true });
    }
  });

  it('keeps scripts/build-kernel.ps1 strictly pure ASCII', () => {
    const scriptPath = path.join(__dirname, '..', 'scripts', 'build-kernel.ps1');
    const bytes = fs.readFileSync(scriptPath);
    for (const b of bytes) {
      expect(b).toBeLessThanOrEqual(127);
    }
  });
});
