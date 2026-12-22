/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import * as path from 'path';
import { Node, Edge, ExtractionResult, ExtractionError, UnresolvedReference } from '../types';
import { generateNodeId } from './tree-sitter-helpers';

const HEADING_RE = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const BACKTICK_RE = /`([^`\r\n]+)`/g;
const IDENT_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_.$:/-]*$/;
const FILE_PATH_RE = /^[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8}$/;
const MAX_DOCSTRING_CHARS = 600;

const STOPWORDS = new Set([
  'true', 'false', 'null', 'undefined', 'void', 'any', 'string', 'number', 'boolean',
  'const', 'let', 'var', 'return', 'async', 'await', 'import', 'export', 'from',
  'class', 'function', 'interface', 'type', 'enum', 'struct', 'impl', 'def',
  'npm', 'npx', 'pnpm', 'yarn', 'git', 'node', 'json', 'yaml', 'yml', 'toml',
  'http', 'https', 'localhost', 'utf8', 'ascii', 'todo', 'fixme', 'note',
  'yes', 'off', 'src', 'dist', 'lib', 'bin', 'tmp',
]);

interface SectionState {
  level: number;
  node: Node;
  headingPath: string;
  proseLines: string[];
  refsSeen: Set<string>;
}

/**
 * Custom extractor for Markdown documentation files (.md / .mdx).
 *
 * Opt-in via `spannercg.json` (`"indexDocs": true`), `SPANNERCG_INDEX_DOCS=1`,
 * or CLI `--docs` flag — default `isSourceFile('README.md')` stays `false` to
 * preserve upstream behavior.
 *
 * Emits:
 * - A `file` node for the document
 * - A `module` node per `#` / `##` / `###` heading (ignoring fenced code blocks)
 * - `contains` edges forming the heading hierarchy
 * - `references` unresolved references for backticked code identifiers and file
 *   paths mentioned in prose, linking design docs directly to code symbols.
 */
export class MarkdownExtractor {
  private readonly filePath: string;
  private readonly source: string;

  constructor(filePath: string, source: string) {
    this.filePath = filePath;
    this.source = source;
  }

  extract(): ExtractionResult {
    const startTime = Date.now();
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const unresolvedReferences: UnresolvedReference[] = [];
    const errors: ExtractionError[] = [];

    try {
      const normalized = this.source.replace(/\r\n/g, '\n');
      const lines = normalized.split('\n');
      const lineCount = Math.max(1, lines.length);
      const now = Date.now();

      const fileNode: Node = {
        id: generateNodeId(this.filePath, 'file', path.basename(this.filePath), 1),
        kind: 'file',
        name: path.basename(this.filePath),
        qualifiedName: this.filePath,
        filePath: this.filePath,
        language: 'markdown',
        startLine: 1,
        endLine: lineCount,
        startColumn: 0,
        endColumn: lines[lineCount - 1]?.length ?? 0,
        updatedAt: now,
      };
      nodes.push(fileNode);

      const fileRefsSeen = new Set<string>();
      const sectionStack: SectionState[] = [];
      let activeFenceChar: string | null = null;
      let activeFenceLen = 0;

      const finalizeSection = (sec: SectionState, endLine: number): void => {
        sec.node.endLine = Math.max(sec.node.startLine, endLine);
        const prose = sec.proseLines.join(' ').replace(/\s+/g, ' ').trim();
        if (prose.length > 0) {
          sec.node.docstring = prose.length > MAX_DOCSTRING_CHARS
            ? prose.slice(0, MAX_DOCSTRING_CHARS)
            : prose;
        }
      };

      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx] ?? '';
        const lineNum = idx + 1;

        // Track fenced code blocks (``` or ~~~) so `#` comments inside code are skipped.
        const fenceMatch = FENCE_RE.exec(line);
        if (fenceMatch) {
          const marker = fenceMatch[1]!;
          const ch = marker[0]!;
          if (activeFenceChar === null) {
            activeFenceChar = ch;
            activeFenceLen = marker.length;
            continue;
          }
          if (ch === activeFenceChar && marker.length >= activeFenceLen && line.trim() === marker) {
            activeFenceChar = null;
            activeFenceLen = 0;
            continue;
          }
        }
        if (activeFenceChar !== null) continue;

        const headingMatch = HEADING_RE.exec(line);
        if (headingMatch) {
          const level = headingMatch[1]!.length;
          const headingText = headingMatch[2]!.replace(/`/g, '').trim();
          if (headingText.length === 0) continue;

          while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1]!.level >= level) {
            const popped = sectionStack.pop()!;
            finalizeSection(popped, lineNum - 1);
          }

          const parent = sectionStack.length > 0 ? sectionStack[sectionStack.length - 1]! : null;
          const headingPath = parent ? `${parent.headingPath} > ${headingText}` : headingText;
          const sectionNode: Node = {
            id: generateNodeId(this.filePath, 'module', headingText, lineNum),
            kind: 'module',
            name: headingText,
            qualifiedName: `${this.filePath}::${headingPath}`,
            filePath: this.filePath,
            language: 'markdown',
            startLine: lineNum,
            endLine: lineNum,
            startColumn: 0,
            endColumn: line.length,
            updatedAt: now,
          };
          nodes.push(sectionNode);
          edges.push({
            source: parent ? parent.node.id : fileNode.id,
            target: sectionNode.id,
            kind: 'contains',
            line: lineNum,
          });
          sectionStack.push({
            level,
            node: sectionNode,
            headingPath,
            proseLines: [],
            refsSeen: new Set<string>(),
          });
          continue;
        }

        const trimmed = line.trim();
        const active = sectionStack.length > 0 ? sectionStack[sectionStack.length - 1]! : null;
        if (active && trimmed.length > 0 && !trimmed.startsWith('<!--')) {
          active.proseLines.push(trimmed);
        }

        // Extract backticked code identifiers / file paths from prose.
        BACKTICK_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = BACKTICK_RE.exec(line)) !== null) {
          const raw = (match[1] ?? '').trim();
          const candidate = cleanReferenceToken(raw);
          if (!candidate) continue;

          const ownerId = active ? active.node.id : fileNode.id;
          const seen = active ? active.refsSeen : fileRefsSeen;
          if (seen.has(candidate)) continue;
          seen.add(candidate);

          unresolvedReferences.push({
            fromNodeId: ownerId,
            referenceName: candidate,
            referenceKind: 'references',
            line: lineNum,
            column: match.index,
            filePath: this.filePath,
            language: 'markdown',
          });
        }
      }

      while (sectionStack.length > 0) {
        const popped = sectionStack.pop()!;
        finalizeSection(popped, lineCount);
      }
    } catch (err) {
      errors.push({
        message: `Markdown extraction error: ${err instanceof Error ? err.message : String(err)}`,
        filePath: this.filePath,
        severity: 'error',
        code: 'parse_error',
      });
    }

    return {
      nodes,
      edges,
      unresolvedReferences,
      errors,
      durationMs: Date.now() - startTime,
    };
  }
}

function cleanReferenceToken(raw: string): string | null {
  if (raw.length < 3 || raw.length > 160) return null;
  if (/\s/.test(raw)) return null;
  if (raw.startsWith('-') || raw.startsWith('#') || raw.startsWith('@')) return null;

  // Strip trailing call parens like `verifyToken()`.
  const token = raw.endsWith('()') ? raw.slice(0, -2) : raw;
  if (token.length < 3) return null;

  const lower = token.toLowerCase();
  if (STOPWORDS.has(lower)) return null;

  if (FILE_PATH_RE.test(token)) {
    return token.replace(/\\/g, '/').replace(/^\.\//, '');
  }
  if (!IDENT_TOKEN_RE.test(token)) return null;
  // Avoid bare all-numeric or punctuation tokens.
  if (!/[A-Za-z]/.test(token)) return null;
  return token;
}
