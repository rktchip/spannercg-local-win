/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { tools, ToolHandler } from '../src/mcp/tools';
import CodeGraph from '../src/index';
import { loadExcludePatterns, loadIncludePatterns, clearProjectConfigCache } from '../src/project-config';
import { normalizePath } from '../src/utils';

describe('Upstream Compatibility Contract', () => {
  it('locks the exact 9 upstream MCP tool names, property keys/types, and required params', () => {
    const expected: Record<string, { required: string[]; props: Record<string, string> }> = {
      spannercg_search: {
        required: ['query'],
        props: { query: 'string', kind: 'string', limit: 'number', projectPath: 'string', repo: 'string' },
      },
      spannercg_callers: {
        required: ['symbol'],
        props: { symbol: 'string', file: 'string', limit: 'number', projectPath: 'string', repo: 'string' },
      },
      spannercg_callees: {
        required: ['symbol'],
        props: { symbol: 'string', file: 'string', limit: 'number', projectPath: 'string', repo: 'string' },
      },
      spannercg_impact: {
        required: ['symbol'],
        props: { symbol: 'string', file: 'string', depth: 'number', projectPath: 'string', repo: 'string' },
      },
      spannercg_node: {
        required: [],
        props: {
          symbol: 'string',
          includeCode: 'boolean',
          file: 'string',
          offset: 'number',
          limit: 'number',
          symbolsOnly: 'boolean',
          line: 'number',
          projectPath: 'string',
          repo: 'string',
        },
      },
      spannercg_explore: {
        required: ['query'],
        props: { query: 'string', maxFiles: 'number', projectPath: 'string', repo: 'string' },
      },
      spannercg_status: {
        required: [],
        props: { projectPath: 'string', repo: 'string' },
      },
      spannercg_files: {
        required: [],
        props: {
          path: 'string',
          pattern: 'string',
          format: 'string',
          includeMetadata: 'boolean',
          maxDepth: 'number',
          projectPath: 'string',
          repo: 'string',
        },
      },
      spannercg_list_repos: {
        required: [],
        props: {},
      },
    };

    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(expected).sort());

    for (const tool of tools) {
      const spec = expected[tool.name]!;
      expect(tool.inputSchema.type, `${tool.name}.type`).toBe('object');
      expect(tool.inputSchema.required ?? [], `${tool.name}.required`).toEqual(spec.required);
      const props = (tool.inputSchema.properties ?? {}) as Record<string, { type?: string }>;
      expect(Object.keys(props).sort(), `${tool.name}.properties keys`).toEqual(Object.keys(spec.props).sort());
      for (const [k, expectedType] of Object.entries(spec.props)) {
        expect(props[k]?.type, `${tool.name}.properties.${k}.type`).toBe(expectedType);
      }
    }
  });

  it('keeps ToolHandler construction lazy without opening CodeGraph', () => {
    const openSpy = vi.spyOn(CodeGraph, 'open');
    const openForQueriesSpy = vi.spyOn(CodeGraph, 'openForQueries');
    try {
      const handler = new ToolHandler(null);
      expect(handler).toBeDefined();
      expect(openSpy).not.toHaveBeenCalled();
      expect(openForQueriesSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
      openForQueriesSpy.mockRestore();
    }
  });

  it('registers all core upstream and local-win CLI commands in src/bin/codegraph.ts', () => {
    const cliSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'bin', 'codegraph.ts'), 'utf8');
    const registered = new Set<string>();
    const re = /\.command\(\s*['"]([a-z0-9-]+)(?:[\s'"])/gi;
    for (const m of cliSrc.matchAll(re)) {
      if (m[1]) registered.add(m[1]);
    }
    const requiredCommands = [
      'connect', 'setup', 'uninit', 'census', 'drop-repo', 'install', 'uninstall',
      'upgrade', 'version', 'doctor', 'compact', 'unlock', 'daemon',
      'index', 'sync', 'watch', 'working-tree', 'hooks', 'unhooks',
      'status', 'repos', 'query', 'explore', 'node', 'files', 'callers', 'callees', 'impact', 'affected', 'map', 'audit',
      'serve', 'prompt-hook',
    ];
    for (const cmd of requiredCommands) {
      expect(registered.has(cmd), `missing CLI command: ${cmd}`).toBe(true);
    }
  });

  it('parses spannercg.json with unknown keys and Windows CRLF line endings', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-cfg-'));
    try {
      const cfg = {
        repoId: 'test-repo',
        futureUnknownKey: { enabled: true },
        exclude: ['generated/**'],
        include: ['vendor/first-party/**'],
      };
      const crlf = JSON.stringify(cfg, null, 2).replace(/\n/g, '\r\n') + '\r\n';
      fs.writeFileSync(path.join(tmp, 'spannercg.json'), crlf, 'utf8');
      clearProjectConfigCache();
      expect(loadExcludePatterns(tmp)).toEqual(['generated/**']);
      expect(loadIncludePatterns(tmp)).toEqual(['vendor/first-party/**']);
    } finally {
      clearProjectConfigCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('normalizes Windows backslash paths to POSIX forward slashes in helper and SQLite tables', async () => {
    expect(normalizePath('a\\b\\c.ts')).toBe('a/b/c.ts');
    expect(normalizePath('src\\mcp\\tools.ts')).toBe('src/mcp/tools.ts');
    expect(normalizePath('already/posix.ts')).toBe('already/posix.ts');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spannercg-posix-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmp, stdio: 'ignore', windowsHide: true });
      const subDir = path.join(tmp, 'nested', 'sub');
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, 'mod.ts'), 'export function ping() { return 1; }\n', 'utf8');
      fs.writeFileSync(
        path.join(subDir, 'caller.ts'),
        "import { ping } from './mod';\nexport function run() { return ping(); }\n",
        'utf8'
      );
      const cg = await CodeGraph.init(tmp, { index: true });
      try {
        const db = (cg as unknown as { db: { getDb(): { prepare(s: string): { all(): Array<Record<string, string | null>> } } } }).db.getDb();
        const filePaths = db.prepare('SELECT path FROM files').all().map((r) => r.path ?? '');
        const nodePaths = db.prepare('SELECT file_path FROM nodes').all().map((r) => r.file_path ?? '');
        const edgeRows = db.prepare('SELECT source, target FROM edges').all();
        const refPaths = db.prepare('SELECT file_path FROM unresolved_refs').all().map((r) => r.file_path ?? '');

        expect(filePaths).toContain('nested/sub/mod.ts');
        expect(filePaths).toContain('nested/sub/caller.ts');
        for (const p of [...filePaths, ...nodePaths, ...refPaths]) {
          expect(p.includes('\\'), `backslash found in path: ${p}`).toBe(false);
        }
        for (const e of edgeRows) {
          expect((e.source ?? '').includes('\\'), `backslash in edge.source: ${e.source}`).toBe(false);
          expect((e.target ?? '').includes('\\'), `backslash in edge.target: ${e.target}`).toBe(false);
        }
      } finally {
        cg.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
