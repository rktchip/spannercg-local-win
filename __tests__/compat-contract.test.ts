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
import { tools } from '../src/mcp/tools';
import { loadExcludePatterns, loadIncludePatterns, clearProjectConfigCache } from '../src/project-config';
import { normalizePath } from '../src/utils';

describe('Upstream Compatibility Contract', () => {
  it('exposes the exact 9 upstream MCP tool names and non-breaking required params', () => {
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'spannercg_callees',
      'spannercg_callers',
      'spannercg_explore',
      'spannercg_files',
      'spannercg_impact',
      'spannercg_list_repos',
      'spannercg_node',
      'spannercg_search',
      'spannercg_status',
    ]);

    const byName = new Map(tools.map((t) => [t.name, t.inputSchema]));
    expect(byName.get('spannercg_explore')?.required).toEqual(['query']);
    expect(byName.get('spannercg_search')?.required).toEqual(['query']);
    expect(byName.get('spannercg_callers')?.required).toEqual(['symbol']);
    expect(byName.get('spannercg_callees')?.required).toEqual(['symbol']);
    expect(byName.get('spannercg_impact')?.required).toEqual(['symbol']);
    expect(byName.get('spannercg_status')?.required ?? []).toEqual([]);
    expect(byName.get('spannercg_files')?.required ?? []).toEqual([]);
    expect(byName.get('spannercg_list_repos')?.required ?? []).toEqual([]);
    for (const [name, schema] of byName) {
      expect(schema.type, `${name} schema.type`).toBe('object');
      expect(schema.properties, `${name} schema.properties`).toBeDefined();
    }
  });

  it('registers all core CLI commands in src/bin/codegraph.ts', () => {
    const cliSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'bin', 'codegraph.ts'), 'utf8');
    const requiredCommands = [
      'connect', 'setup', 'uninit', 'census', 'drop-repo', 'install', 'uninstall',
      'upgrade', 'version', 'doctor', 'compact', 'unlock', 'daemon',
      'index', 'sync', 'hooks', 'unhooks',
      'status', 'repos', 'query', 'explore', 'node', 'files', 'callers', 'callees', 'impact', 'affected',
      'serve', 'prompt-hook',
    ];
    for (const cmd of requiredCommands) {
      expect(
        cliSrc.includes(`.command('${cmd}`) || cliSrc.includes(`.command("${cmd}`),
        `missing CLI command: ${cmd}`
      ).toBe(true);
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

  it('normalizes Windows backslash paths to POSIX forward slashes', () => {
    expect(normalizePath('a\\b\\c.ts')).toBe('a/b/c.ts');
    expect(normalizePath('src\\mcp\\tools.ts')).toBe('src/mcp/tools.ts');
    expect(normalizePath('already/posix.ts')).toBe('already/posix.ts');
  });
});
