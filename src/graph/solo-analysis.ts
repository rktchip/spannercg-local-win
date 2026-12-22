/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * Solo-Dev Graph Analytics
 *
 * Fast, read-only O(V + E) analytics directly over SpannerCG's local SQLite
 * graph — zero external dependencies, zero schema changes:
 * - 4-tier edge confidence classification (scip / tree-sitter / ambiguous / heuristic)
 * - Community detection (deterministic label propagation) + cohesion metrics
 * - Hub / "god" symbol ranking by fan-in + fan-out
 * - Circular file dependency detection (Tarjan's strongly connected components)
 * - Dead-code / orphan symbol & failed-reference audit
 * - Git diff helper for `spannercg affected --uncommitted|--staged|--base`
 * - Text, Markdown, and Mermaid renderers
 */

import * as path from 'path';
import { execFileSync } from 'child_process';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { normalizePath } from '../utils';

export type EdgeConfidence = 'scip' | 'tree-sitter' | 'ambiguous' | 'heuristic';

export interface EdgeConfidenceInput {
  provenance?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Classify an edge into a 4-tier confidence label without mutating the stored
 * `edges.provenance` column (preserving upstream SCIP/kernel contracts).
 */
export function classifyEdgeConfidence(edge?: EdgeConfidenceInput | null): EdgeConfidence {
  if (!edge) return 'tree-sitter';
  if (edge.provenance === 'scip') return 'scip';
  if (edge.provenance === 'heuristic') return 'heuristic';
  const meta = edge.metadata;
  if (meta) {
    if (meta.resolvedBy === 'fuzzy') return 'ambiguous';
    if (typeof meta.confidence === 'number' && meta.confidence < 0.75) return 'ambiguous';
  }
  return 'tree-sitter';
}

/**
 * SQL-row variant of {@link classifyEdgeConfidence} that safely parses optional
 * JSON metadata only when provenance isn't already `scip` or `heuristic`.
 */
export function classifyEdgeRowConfidence(
  provenance: string | null | undefined,
  metadataJson: string | null | undefined
): EdgeConfidence {
  if (provenance === 'scip') return 'scip';
  if (provenance === 'heuristic') return 'heuristic';
  if (metadataJson) {
    try {
      const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
      return classifyEdgeConfidence({ provenance, metadata: parsed });
    } catch {
      /* malformed metadata falls back to tree-sitter */
    }
  }
  return 'tree-sitter';
}

export interface ProvenanceSummary {
  scip: number;
  treeSitter: number;
  ambiguous: number;
  heuristic: number;
  total: number;
}

export interface HubSymbol {
  id: string;
  name: string;
  kind: string;
  filePath: string;
  startLine: number;
  fanIn: number;
  fanOut: number;
  degree: number;
}

export interface CommunitySummary {
  id: number;
  name: string;
  files: string[];
  fileCount: number;
  symbolCount: number;
  internalEdges: number;
  externalEdges: number;
  cohesion: number;
  topSymbols: Array<{ name: string; kind: string; filePath: string; degree: number }>;
}

export interface CommunityEdge {
  fromCommunity: number;
  toCommunity: number;
  weight: number;
}

export interface CodebaseMap {
  totals: {
    files: number;
    docFiles: number;
    symbols: number;
    crossFileEdges: number;
    communities: number;
    cycles: number;
  };
  provenance: ProvenanceSummary;
  communities: CommunitySummary[];
  communityEdges: CommunityEdge[];
  hubs: HubSymbol[];
  cycles: string[][];
}

export interface DeadSymbol {
  id: string;
  name: string;
  kind: string;
  filePath: string;
  startLine: number;
  isExported: boolean;
}

export interface FileCount {
  filePath: string;
  count: number;
}

export interface RepoAudit {
  deadSymbols: DeadSymbol[];
  deadSymbolTotal: number;
  cycles: string[][];
  failedRefs: {
    total: number;
    byFile: FileCount[];
  };
  ambiguousEdges: {
    total: number;
    byFile: FileCount[];
  };
  provenance: ProvenanceSummary;
}

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?|e2e|spec)\/|\.(?:test|spec)\.[A-Za-z0-9]+$/i;
const ENTRYPOINT_NAMES = new Set([
  'main', 'default', 'constructor', 'init', 'setup', 'teardown',
  'render', 'build', 'ngOnInit', 'componentDidMount', 'componentWillUnmount',
  'toString', 'valueOf', 'toJSON', 'dispose', 'close',
]);

/**
 * Tarjan's strongly connected components algorithm on a directed file graph.
 * Returns only cyclic components (size > 1), sorted deterministically.
 */
function findDirectedCycles(
  nodes: string[],
  adj: Map<string, Set<string>>
): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const sortedNodes = [...nodes].sort();

  const strongConnect = (v: string): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    const neighbors = adj.get(v);
    if (neighbors) {
      for (const w of neighbors) {
        if (!indices.has(w)) {
          strongConnect(w);
          lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        scc.sort();
        cycles.push(scc);
      }
    }
  };

  for (const n of sortedNodes) {
    if (!indices.has(n)) strongConnect(n);
  }

  cycles.sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
  return cycles;
}

/** Seed label derived from the file's directory (up to 2 segments) for stable clustering. */
function seedLabelForFile(filePath: string): string {
  const dir = path.posix.dirname(filePath);
  if (!dir || dir === '.') return path.posix.basename(filePath);
  const parts = dir.split('/').filter(Boolean);
  return parts.length <= 2 ? parts.join('/') : `${parts[0]}/${parts[1]}`;
}

/**
 * Deterministic label propagation over the undirected weighted file graph.
 * Converges quickly on sparse software dependency graphs (usually < 8 passes).
 */
function detectFileCommunities(
  files: string[],
  undirected: Map<string, Map<string, number>>,
  maxIterations = 20
): Map<string, string> {
  const sorted = [...files].sort();
  const labels = new Map<string, string>();
  for (const f of sorted) labels.set(f, seedLabelForFile(f));

  for (let iter = 0; iter < maxIterations; iter++) {
    let changed = 0;
    for (const f of sorted) {
      const nbrs = undirected.get(f);
      if (!nbrs || nbrs.size === 0) continue;

      const weights = new Map<string, number>();
      // Mild self-bias stabilizes small modules against oscillation.
      const own = labels.get(f)!;
      weights.set(own, 0.5);

      for (const [nbr, w] of nbrs) {
        const lbl = labels.get(nbr)!;
        weights.set(lbl, (weights.get(lbl) ?? 0) + w);
      }

      let bestLabel = own;
      let bestWeight = -1;
      for (const [lbl, w] of weights) {
        if (w > bestWeight || (w === bestWeight && lbl.localeCompare(bestLabel) < 0)) {
          bestWeight = w;
          bestLabel = lbl;
        }
      }

      if (bestLabel !== own) {
        labels.set(f, bestLabel);
        changed++;
      }
    }
    if (changed === 0) break;
  }

  return labels;
}

/** Choose a readable name for a community from its member file directories. */
function nameCommunity(files: string[]): string {
  const dirCounts = new Map<string, number>();
  for (const f of files) {
    const dir = path.posix.dirname(f);
    const key = !dir || dir === '.' ? path.posix.basename(f) : dir;
    dirCounts.set(key, (dirCounts.get(key) ?? 0) + 1);
  }
  let best = files[0] ?? 'root';
  let bestCount = -1;
  for (const [k, c] of dirCounts) {
    if (c > bestCount || (c === bestCount && k.localeCompare(best) < 0)) {
      bestCount = c;
      best = k;
    }
  }
  return best;
}

function collectProvenanceSummary(db: SqliteDatabase): ProvenanceSummary {
  const summary: ProvenanceSummary = { scip: 0, treeSitter: 0, ambiguous: 0, heuristic: 0, total: 0 };
  const rows = db.prepare(
    "SELECT provenance, metadata FROM edges WHERE kind != 'contains'"
  ).all() as Array<{ provenance: string | null; metadata: string | null }>;

  for (const r of rows) {
    const tier = classifyEdgeRowConfidence(r.provenance, r.metadata);
    summary.total++;
    if (tier === 'scip') summary.scip++;
    else if (tier === 'heuristic') summary.heuristic++;
    else if (tier === 'ambiguous') summary.ambiguous++;
    else summary.treeSitter++;
  }
  return summary;
}

function loadFileGraph(db: SqliteDatabase): {
  files: string[];
  directed: Map<string, Set<string>>;
  undirected: Map<string, Map<string, number>>;
  edgeWeights: Array<{ from: string; to: string; weight: number }>;
  totalCrossFileEdges: number;
} {
  const fileRows = db.prepare('SELECT path FROM files ORDER BY path').all() as Array<{ path: string }>;
  const files = fileRows.map((r) => r.path);
  const fileSet = new Set(files);

  const directed = new Map<string, Set<string>>();
  const undirected = new Map<string, Map<string, number>>();
  for (const f of files) {
    directed.set(f, new Set());
    undirected.set(f, new Map());
  }

  const edgeRows = db.prepare(`
    SELECT s.file_path AS from_file, t.file_path AS to_file, COUNT(*) AS weight
    FROM edges e
    JOIN nodes s ON s.id = e.source
    JOIN nodes t ON t.id = e.target
    WHERE e.kind != 'contains' AND s.file_path != t.file_path
    GROUP BY s.file_path, t.file_path
  `).all() as Array<{ from_file: string; to_file: string; weight: number }>;

  let totalCrossFileEdges = 0;
  const edgeWeights: Array<{ from: string; to: string; weight: number }> = [];

  for (const r of edgeRows) {
    if (!fileSet.has(r.from_file) || !fileSet.has(r.to_file)) continue;
    const w = Number(r.weight);
    totalCrossFileEdges += w;
    edgeWeights.push({ from: r.from_file, to: r.to_file, weight: w });

    directed.get(r.from_file)!.add(r.to_file);

    const uA = undirected.get(r.from_file)!;
    uA.set(r.to_file, (uA.get(r.to_file) ?? 0) + w);
    const uB = undirected.get(r.to_file)!;
    uB.set(r.from_file, (uB.get(r.from_file) ?? 0) + w);
  }

  return { files, directed, undirected, edgeWeights, totalCrossFileEdges };
}

/**
 * Compute a high-level architecture map: communities, cohesion, hub symbols,
 * circular dependencies, and edge confidence breakdown.
 */
export function computeCodebaseMap(
  db: SqliteDatabase,
  opts: { maxCommunities?: number; maxHubs?: number; maxCycles?: number } = {}
): CodebaseMap {
  const maxCommunities = opts.maxCommunities ?? 12;
  const maxHubs = opts.maxHubs ?? 15;
  const maxCycles = opts.maxCycles ?? 15;

  const { files, directed, undirected, edgeWeights, totalCrossFileEdges } = loadFileGraph(db);
  const docFiles = ((db.prepare(
    "SELECT COUNT(*) AS n FROM files WHERE language = 'markdown'"
  ).get() as { n?: number } | undefined)?.n) ?? 0;
  const symbolTotal = ((db.prepare(
    "SELECT COUNT(*) AS n FROM nodes WHERE language != 'markdown' AND kind NOT IN ('file', 'import', 'export', 'parameter')"
  ).get() as { n?: number } | undefined)?.n) ?? 0;

  const fileSymbolCounts = new Map<string, number>();
  const symCountRows = db.prepare(
    "SELECT file_path, COUNT(*) AS n FROM nodes WHERE language != 'markdown' AND kind NOT IN ('file', 'import', 'export', 'parameter') GROUP BY file_path"
  ).all() as Array<{ file_path: string; n: number }>;
  for (const r of symCountRows) fileSymbolCounts.set(r.file_path, Number(r.n));

  // Symbol degree ranking (fan-in + fan-out across non-contains edges), code symbols only.
  const hubRows = db.prepare(`
    SELECT
      n.id,
      n.name,
      n.kind,
      n.file_path,
      n.start_line,
      COALESCE(fi.cnt, 0) AS fan_in,
      COALESCE(fo.cnt, 0) AS fan_out
    FROM nodes n
    LEFT JOIN (
      SELECT target AS id, COUNT(*) AS cnt FROM edges WHERE kind != 'contains' GROUP BY target
    ) fi ON fi.id = n.id
    LEFT JOIN (
      SELECT source AS id, COUNT(*) AS cnt FROM edges WHERE kind != 'contains' GROUP BY source
    ) fo ON fo.id = n.id
    WHERE n.language != 'markdown'
      AND n.kind NOT IN ('file', 'import', 'export', 'parameter')
      AND (COALESCE(fi.cnt, 0) + COALESCE(fo.cnt, 0)) > 0
    ORDER BY (COALESCE(fi.cnt, 0) + COALESCE(fo.cnt, 0)) DESC, n.file_path ASC, n.start_line ASC
  `).all() as Array<{
    id: string;
    name: string;
    kind: string;
    file_path: string;
    start_line: number;
    fan_in: number;
    fan_out: number;
  }>;

  const allHubs: HubSymbol[] = hubRows.map((r) => {
    const fanIn = Number(r.fan_in);
    const fanOut = Number(r.fan_out);
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      filePath: r.file_path,
      startLine: Number(r.start_line ?? 0),
      fanIn,
      fanOut,
      degree: fanIn + fanOut,
    };
  });

  // Group files into communities via deterministic label propagation.
  const fileLabels = detectFileCommunities(files, undirected);
  const grouped = new Map<string, string[]>();
  for (const f of files) {
    const lbl = fileLabels.get(f)!;
    const arr = grouped.get(lbl);
    if (arr) arr.push(f);
    else grouped.set(lbl, [f]);
  }

  const orderedGroups = [...grouped.values()]
    .map((fs) => fs.sort())
    .sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));

  const fileToCommunity = new Map<string, number>();
  orderedGroups.forEach((group, idx) => {
    for (const f of group) fileToCommunity.set(f, idx);
  });

  const internalCounts = new Array<number>(orderedGroups.length).fill(0);
  const externalCounts = new Array<number>(orderedGroups.length).fill(0);
  const interComm = new Map<string, number>();

  for (const e of edgeWeights) {
    const cFrom = fileToCommunity.get(e.from);
    const cTo = fileToCommunity.get(e.to);
    if (cFrom === undefined || cTo === undefined) continue;
    if (cFrom === cTo) {
      internalCounts[cFrom] = (internalCounts[cFrom] ?? 0) + e.weight;
    } else {
      externalCounts[cFrom] = (externalCounts[cFrom] ?? 0) + e.weight;
      externalCounts[cTo] = (externalCounts[cTo] ?? 0) + e.weight;
      const key = `${cFrom}->${cTo}`;
      interComm.set(key, (interComm.get(key) ?? 0) + e.weight);
    }
  }

  // Top symbols per community.
  const topByCommunity = new Map<number, Array<{ name: string; kind: string; filePath: string; degree: number }>>();
  for (const h of allHubs) {
    const cid = fileToCommunity.get(h.filePath);
    if (cid === undefined) continue;
    let list = topByCommunity.get(cid);
    if (!list) {
      list = [];
      topByCommunity.set(cid, list);
    }
    if (list.length < 3) {
      list.push({ name: h.name, kind: h.kind, filePath: h.filePath, degree: h.degree });
    }
  }

  const allCommunities: CommunitySummary[] = orderedGroups.map((group, idx) => {
    const internalEdges = internalCounts[idx] ?? 0;
    const externalEdges = externalCounts[idx] ?? 0;
    const total = internalEdges + externalEdges;
    const symbolCount = group.reduce((acc, f) => acc + (fileSymbolCounts.get(f) ?? 0), 0);
    return {
      id: idx,
      name: nameCommunity(group),
      files: group,
      fileCount: group.length,
      symbolCount,
      internalEdges,
      externalEdges,
      cohesion: total > 0 ? Number((internalEdges / total).toFixed(2)) : 1,
      topSymbols: topByCommunity.get(idx) ?? [],
    };
  });

  const communities = allCommunities.slice(0, maxCommunities);
  const includedIds = new Set(communities.map((c) => c.id));
  const communityEdges: CommunityEdge[] = [];
  for (const [key, weight] of interComm) {
    const [a, b] = key.split('->').map(Number);
    if (a !== undefined && b !== undefined && includedIds.has(a) && includedIds.has(b)) {
      communityEdges.push({ fromCommunity: a, toCommunity: b, weight });
    }
  }
  communityEdges.sort((a, b) => b.weight - a.weight || a.fromCommunity - b.fromCommunity || a.toCommunity - b.toCommunity);

  const cycles = findDirectedCycles(files, directed).slice(0, maxCycles);
  const provenance = collectProvenanceSummary(db);

  return {
    totals: {
      files: files.length,
      docFiles: Number(docFiles),
      symbols: Number(symbolTotal),
      crossFileEdges: totalCrossFileEdges,
      communities: allCommunities.length,
      cycles: cycles.length,
    },
    provenance,
    communities,
    communityEdges,
    hubs: allHubs.slice(0, maxHubs),
    cycles,
  };
}

/**
 * Audit a repository for solo-dev hygiene issues: unreferenced symbols,
 * circular file dependencies, failed unresolved references, and ambiguous edges.
 */
export function computeRepoAudit(
  db: SqliteDatabase,
  opts: { includeTests?: boolean; exportedOnly?: boolean; internalOnly?: boolean; limit?: number } = {}
): RepoAudit {
  const includeTests = opts.includeTests === true;
  const exportedOnly = opts.exportedOnly === true;
  const internalOnly = opts.internalOnly === true;
  const limit = opts.limit ?? 25;

  const { files, directed } = loadFileGraph(db);
  const cycles = findDirectedCycles(files, directed);
  const provenance = collectProvenanceSummary(db);

  const exportFilter = exportedOnly
    ? 'AND n.is_exported = 1'
    : internalOnly
      ? 'AND n.is_exported = 0'
      : '';

  const deadRows = db.prepare(`
    SELECT n.id, n.name, n.kind, n.file_path, n.start_line, n.is_exported
    FROM nodes n
    WHERE n.language != 'markdown'
      AND n.kind IN ('function', 'method', 'class', 'struct', 'interface', 'type_alias')
      AND NOT EXISTS (
        SELECT 1 FROM edges e WHERE e.target = n.id AND e.kind != 'contains'
      )
      ${exportFilter}
    ORDER BY n.file_path ASC, n.start_line ASC
  `).all() as Array<{
    id: string;
    name: string;
    kind: string;
    file_path: string;
    start_line: number;
    is_exported: number;
  }>;

  const filteredDead: DeadSymbol[] = [];
  for (const r of deadRows) {
    if (!includeTests && TEST_FILE_RE.test(r.file_path)) continue;
    if (ENTRYPOINT_NAMES.has(r.name)) continue;
    filteredDead.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      filePath: r.file_path,
      startLine: Number(r.start_line ?? 0),
      isExported: r.is_exported === 1,
    });
  }

  let failedTotal = 0;
  let failedByFile: FileCount[] = [];
  try {
    failedTotal = ((db.prepare(
      "SELECT COUNT(*) AS n FROM unresolved_refs WHERE status = 'failed'"
    ).get() as { n?: number } | undefined)?.n) ?? 0;
    failedByFile = (db.prepare(`
      SELECT file_path, COUNT(*) AS cnt
      FROM unresolved_refs
      WHERE status = 'failed'
      GROUP BY file_path
      ORDER BY cnt DESC, file_path ASC
      LIMIT ?
    `).all(Math.min(limit, 15)) as Array<{ file_path: string; cnt: number }>).map((r) => ({
      filePath: r.file_path,
      count: Number(r.cnt),
    }));
  } catch {
    /* pre-migration schema without status column */
  }

  // Ambiguous edges grouped by source file.
  const ambRows = db.prepare(`
    SELECT n.file_path AS file_path, e.provenance AS provenance, e.metadata AS metadata
    FROM edges e
    JOIN nodes n ON n.id = e.source
    WHERE e.kind != 'contains' AND (e.provenance IS NULL OR e.provenance NOT IN ('scip', 'heuristic'))
  `).all() as Array<{ file_path: string; provenance: string | null; metadata: string | null }>;

  let ambTotal = 0;
  const ambMap = new Map<string, number>();
  for (const r of ambRows) {
    if (classifyEdgeRowConfidence(r.provenance, r.metadata) === 'ambiguous') {
      ambTotal++;
      ambMap.set(r.file_path, (ambMap.get(r.file_path) ?? 0) + 1);
    }
  }
  const ambByFile = [...ambMap.entries()]
    .map(([filePath, count]) => ({ filePath, count }))
    .sort((a, b) => b.count - a.count || a.filePath.localeCompare(b.filePath))
    .slice(0, Math.min(limit, 15));

  return {
    deadSymbols: filteredDead.slice(0, limit),
    deadSymbolTotal: filteredDead.length,
    cycles,
    failedRefs: { total: Number(failedTotal), byFile: failedByFile },
    ambiguousEdges: { total: ambTotal, byFile: ambByFile },
    provenance,
  };
}

/** Render a concise plain-text architecture map for terminal use. */
export function renderMapText(map: CodebaseMap): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('SpannerCG Codebase Map');
  const docSuffix = map.totals.docFiles > 0 ? ` (${map.totals.docFiles} doc)` : '';
  lines.push(
    `  ${map.totals.files} files${docSuffix} | ${map.totals.symbols} symbols | ` +
    `${map.totals.crossFileEdges} cross-file edges | ${map.totals.communities} communities | ${map.totals.cycles} cycle(s)`
  );
  lines.push(
    `  Confidence: scip=${map.provenance.scip} tree-sitter=${map.provenance.treeSitter} ` +
    `ambiguous=${map.provenance.ambiguous} heuristic=${map.provenance.heuristic}`
  );
  lines.push('');

  lines.push('Communities:');
  for (const c of map.communities) {
    const hubs = c.topSymbols.map((s) => s.name).join(', ');
    lines.push(
      `  [c${c.id}] ${c.name} (${c.fileCount} files, ${c.symbolCount} symbols, cohesion ${c.cohesion.toFixed(2)})` +
      (hubs ? ` — ${hubs}` : '')
    );
  }
  lines.push('');

  if (map.hubs.length > 0) {
    lines.push('Hub Symbols (highest fan-in + fan-out):');
    for (const h of map.hubs) {
      lines.push(
        `  ${h.kind.padEnd(11)} ${h.name}  (in:${h.fanIn} out:${h.fanOut})  ${h.filePath}:${h.startLine}`
      );
    }
    lines.push('');
  }

  if (map.cycles.length > 0) {
    lines.push('Circular Dependencies:');
    for (const cyc of map.cycles) {
      lines.push(`  - ${cyc.join(' <-> ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Render a portable Markdown architecture brief (pasteable into AI sessions). */
export function renderMapMarkdown(map: CodebaseMap, projectName = 'Repository'): string {
  const lines: string[] = [];
  lines.push(`# Architecture Map: ${projectName}`);
  lines.push('');
  const docSuffix = map.totals.docFiles > 0 ? ` (${map.totals.docFiles} doc)` : '';
  lines.push(
    `- **Files:** ${map.totals.files}${docSuffix}  |  **Symbols:** ${map.totals.symbols}  |  ` +
    `**Cross-file edges:** ${map.totals.crossFileEdges}  |  **Communities:** ${map.totals.communities}  |  ` +
    `**Cycles:** ${map.totals.cycles}`
  );
  lines.push(
    `- **Edge confidence:** \`scip\`: ${map.provenance.scip}, \`tree-sitter\`: ${map.provenance.treeSitter}, ` +
    `\`ambiguous\`: ${map.provenance.ambiguous}, \`heuristic\`: ${map.provenance.heuristic}`
  );
  lines.push('');
  lines.push('## Subsystems (Communities)');
  lines.push('');
  lines.push('| ID | Subsystem | Files | Symbols | Cohesion | Key Symbols |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | :--- |');
  for (const c of map.communities) {
    const hubs = c.topSymbols.map((s) => `\`${s.name}\``).join(', ') || '—';
    lines.push(`| c${c.id} | \`${c.name}\` | ${c.fileCount} | ${c.symbolCount} | ${c.cohesion.toFixed(2)} | ${hubs} |`);
  }
  lines.push('');
  if (map.hubs.length > 0) {
    lines.push('## Hub Symbols (High Edit Blast Radius)');
    lines.push('');
    lines.push('| Symbol | Kind | Fan-In | Fan-Out | Location |');
    lines.push('| :--- | :--- | ---: | ---: | :--- |');
    for (const h of map.hubs) {
      lines.push(`| \`${h.name}\` | ${h.kind} | ${h.fanIn} | ${h.fanOut} | \`${h.filePath}:${h.startLine}\` |`);
    }
    lines.push('');
  }
  if (map.cycles.length > 0) {
    lines.push('## Circular File Dependencies');
    lines.push('');
    for (const cyc of map.cycles) {
      lines.push(`- ${cyc.map((f) => `\`${f}\``).join(' <-> ')}`);
    }
    lines.push('');
  }
  if (map.communityEdges.length > 0) {
    lines.push('## Subsystem Coupling Diagram');
    lines.push('');
    lines.push('```mermaid');
    lines.push(renderMapMermaid(map));
    lines.push('```');
    lines.push('');
  }
  return lines.join('\n');
}

/** Render a valid Mermaid flowchart of communities and inter-community coupling. */
export function renderMapMermaid(map: CodebaseMap): string {
  const lines: string[] = ['flowchart LR'];
  for (const c of map.communities) {
    const safeName = c.name.replace(/"/g, "'");
    lines.push(`  c${c.id}["${safeName} (${c.fileCount} files)"]`);
  }
  for (const e of map.communityEdges.slice(0, 30)) {
    lines.push(`  c${e.fromCommunity} -->|${e.weight}| c${e.toCommunity}`);
  }
  return lines.join('\n');
}

/** Render a plain-text solo-dev hygiene audit report. */
export function renderAuditText(audit: RepoAudit): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('SpannerCG Repository Audit');
  lines.push(
    `  Unreferenced symbols: ${audit.deadSymbolTotal} | Circular deps: ${audit.cycles.length} | ` +
    `Failed refs: ${audit.failedRefs.total} | Ambiguous edges: ${audit.ambiguousEdges.total}`
  );
  lines.push('');

  if (audit.deadSymbols.length > 0) {
    lines.push(`Unreferenced Symbols (showing ${audit.deadSymbols.length}/${audit.deadSymbolTotal}):`);
    for (const s of audit.deadSymbols) {
      const exp = s.isExported ? ' [exported]' : '';
      lines.push(`  ${s.kind.padEnd(11)} ${s.name}${exp}  ${s.filePath}:${s.startLine}`);
    }
    lines.push('');
  } else {
    lines.push('Unreferenced Symbols: none detected.');
    lines.push('');
  }

  if (audit.cycles.length > 0) {
    lines.push(`Circular File Dependencies (${audit.cycles.length}):`);
    for (const cyc of audit.cycles) {
      lines.push(`  - ${cyc.join(' <-> ')}`);
    }
    lines.push('');
  }

  if (audit.failedRefs.byFile.length > 0) {
    lines.push(`Failed Unresolved References (${audit.failedRefs.total} total):`);
    for (const f of audit.failedRefs.byFile) {
      lines.push(`  ${String(f.count).padStart(5)}  ${f.filePath}`);
    }
    lines.push('');
  }

  if (audit.ambiguousEdges.byFile.length > 0) {
    lines.push(`Ambiguous Edges (${audit.ambiguousEdges.total} total):`);
    for (const f of audit.ambiguousEdges.byFile) {
      lines.push(`  ${String(f.count).padStart(5)}  ${f.filePath}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Collect git-changed repo-relative POSIX paths for `spannercg affected`.
 * Supports `--staged`, `--base <ref>` (diff + working-tree edits), and `--uncommitted`.
 */
export function collectGitChangedFiles(
  projectRoot: string,
  mode: { uncommitted?: boolean; staged?: boolean; base?: string }
): string[] {
  const out = new Set<string>();
  const gitOpts = {
    cwd: projectRoot,
    encoding: 'utf8' as const,
    windowsHide: true,
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
  };

  const addNullList = (raw: string): void => {
    for (const entry of raw.split('\0')) {
      const cleaned = normalizePath(entry.trim()).replace(/^\.\//, '');
      if (cleaned) out.add(cleaned);
    }
  };

  const runGit = (args: string[], context: string): string => {
    try {
      return execFileSync('git', args, gitOpts);
    } catch (err) {
      const stderr = (err as { stderr?: string | Buffer })?.stderr;
      const detail = stderr ? String(stderr).trim() : (err instanceof Error ? err.message : String(err));
      throw new Error(`git ${context} failed in ${projectRoot}: ${detail}`);
    }
  };

  if (mode.staged) {
    addNullList(runGit(['diff', '--cached', '--name-only', '-z'], 'diff --cached'));
  }

  if (mode.base) {
    addNullList(runGit(['diff', '--name-only', '-z', `${mode.base}...HEAD`], `diff ${mode.base}...HEAD`));
  }

  if (mode.uncommitted || mode.base) {
    const status = runGit(['status', '--porcelain', '-z'], 'status');
    const parts = status.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const rec = parts[i];
      if (!rec || rec.length < 4) continue;
      const xy = rec.slice(0, 2);
      const filePart = rec.slice(3);
      if (filePart) {
        const cleaned = normalizePath(filePart).replace(/^\.\//, '');
        if (cleaned) out.add(cleaned);
      }
      // In `-z` porcelain output, renames/copies (`R`/`C`) emit the source path as the next NUL field.
      if (xy.includes('R') || xy.includes('C')) {
        i++;
      }
    }
  }

  return [...out].sort();
}
