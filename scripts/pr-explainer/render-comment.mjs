/**
 * Deterministic GitHub sticky PR comment renderer and theme-native Mermaid compiler (v2).
 *
 * Security & UX invariants:
 * - Compiles native GitHub Mermaid strictly from normalized, verified DiagramIR using
 *   compiler-generated IDs (`l0`.., `n0`..), a conservative label alphabet, and ZERO custom
 *   Mermaid CSS (`classDef`/`class`/`style`/`linkStyle`/`%%{init}%%`) so GitHub's native
 *   Dark and Light Mermaid themes own fills, borders, and text.
 * - First two lines are ALWAYS exact versioned marker (`<!-- pr-explainer:v1 -->`) + compact
 *   Sticky metadata JSON (`rendererVersion: 2`, `schemaVersion: 1`).
 * - Produces a unified modern reviewer layout: snapshot metadata line, Overview,
 *   Architecture & Flow (always `flowchart TB` in comments, or sequence `<= 4` participants
 *   with `autonumber`), Before & After table, numbered Review Checkpoints, and closed sibling
 *   `<details>` sections (Walkthrough, Testing Notes, Changed Files, Coverage & Omissions).
 * - Model prose is strictly literal text (`escapeMarkdownProse`); clickable links are emitted
 *   ONLY for pinned source citations and the trusted workflow-run offline report link.
 * - Fallback mode renders "Evidence-only fallback — automated review analysis unavailable" with verified Git counts,
 *   Changed Files, and Coverage & Omissions (no invented behavior or diagram).
 * - Hard-capped at 48 KiB (49,152 UTF-8 bytes) without cutting links, fences, or HTML tags.
 */

import { canonicalJson, isSafeRepoPath } from './request.mjs';
import { sanitizeText } from './verify.mjs';

export const COMMENT_MARKER = '<!-- pr-explainer:v1 -->';
export const META_PREFIX = '<!-- pr-explainer-meta: ';
export const META_SUFFIX = ' -->';
export const RENDERER_VERSION = 2;
export const MAX_COMMENT_BYTES = 49152;
export const FALLBACK_BANNER = 'Evidence-only fallback — automated review analysis unavailable';
export const NOT_ESTABLISHED_TEXT = 'Not established by the evidence.';

// Map internal contract v1 fallback reason codes to neutral public-facing labels.
// Hidden sticky metadata keeps the canonical schema enum (`contract.v1.schema.json`),
// while visible PR comments, offline HTML, and step summaries never expose internal keywords.
const PUBLIC_FALLBACK_REASON_MAP = Object.freeze({
  otto_invalid: 'analysis_invalid',
  otto_unavailable: 'analysis_unavailable',
});

/**
 * Translate internal fallback reason codes to neutral public-facing codes for visible UI.
 * Passes already-neutral reason codes through unchanged.
 */
export function formatPublicFallbackReason(reason) {
  if (typeof reason !== 'string' || reason.length === 0) {
    return 'analysis_unavailable';
  }
  return PUBLIC_FALLBACK_REASON_MAP[reason] ?? reason;
}

const ALLOWED_HOSTS = new Set(['github.com', 'msft.ghe.com']);
const SHA40_REGEX = /^[0-9a-f]{40}$/;
export const RUN_ID_REGEX = /^[1-9][0-9]{0,19}$/;

const UNICODE_MINUS = '\u2212';
const UNICODE_ARROW = '\u2192';
const MAX_MERMAID_NODE_LABEL_CHARS = 36;
const MAX_MERMAID_EDGE_LABEL_CHARS = 22;
const MAX_SEQUENCE_MERMAID_NODES = 4;

const STATUS_LABELS = Object.freeze({
  A: 'Added',
  C: 'Copied',
  D: 'Deleted',
  M: 'Modified',
  R: 'Renamed',
  T: 'Type changed',
});

/**
 * Normalize and validate a GitHub Actions numeric run ID against `/^[1-9][0-9]{0,19}$/`.
 * Returns null instead of stringifying `null`/`undefined` or accepting non-numeric strings.
 */
export function normalizeValidRunId(runId) {
  if (runId === null || runId === undefined) {
    return null;
  }
  const str = String(runId).trim();
  return RUN_ID_REGEX.test(str) ? str : null;
}

/**
 * Strip stray status or basis annotations that an LLM may append to a diagram label
 * (e.g. `(added)`, `[modified]`, `- inferred`) so the renderer's own shape/prefix grammar
 * remains the single clean visual encoding.
 */
function stripMermaidLabelNoise(input) {
  if (typeof input !== 'string') {
    return '';
  }
  let text = input.trim();
  let prev = null;
  while (text !== prev) {
    prev = text;
    text = text
      .replace(/\s*(?:[-–—]\s*)?\binferred\b\s*$/i, '')
      .replace(/\s*[([]\s*(?:added|modified|removed|unchanged|inferred)\s*[)\]]\s*$/i, '')
      .trim();
  }
  return text;
}

/**
 * Sanitize a node, lane, or edge label for Mermaid syntax using a conservative alphabet.
 * Strips quotes, colons, brackets, braces, angle brackets, semicolons, hashes, pipes,
 * backticks, and newlines, and collapses `--+` to `-` so unquoted `participant id as label`
 * lines and flowchart nodes can never break Mermaid syntax or inject directives.
 */
export function sanitizeMermaidLabel(input, { allowEmpty = false } = {}) {
  if (typeof input !== 'string') {
    return allowEmpty ? '' : 'item';
  }
  const cleaned = input
    .replace(/&lt;|&gt;|&amp;/g, ' ')
    .replace(/[^A-Za-z0-9 _.,/+-]/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();

  if (cleaned.length === 0) {
    return allowEmpty ? '' : 'item';
  }
  return cleaned;
}

/**
 * Fit text to `maxChars` at a word boundary with `...`, never leaving only `prefix` behind.
 */
function fitLabelAtWordBoundary(text, maxChars, prefixLength = 0) {
  if (text.length <= maxChars) {
    return text;
  }
  const budget = maxChars - 3;
  if (budget <= 0) {
    return text.slice(0, maxChars);
  }
  const slice = text.slice(0, budget);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace > prefixLength) {
    return `${slice.slice(0, lastSpace).trimEnd()}...`;
  }
  return `${slice.trimEnd()}...`;
}

function formatMermaidNodeLabel(node) {
  const cleaned = sanitizeMermaidLabel(stripMermaidLabelNoise(node.label));
  const prefix = node.change === 'added' ? '+ ' : node.change === 'removed' ? `${UNICODE_MINUS} ` : '';
  return fitLabelAtWordBoundary(`${prefix}${cleaned}`, MAX_MERMAID_NODE_LABEL_CHARS, prefix.length);
}

function formatMermaidEdgeLabel(rawLabel, { allowEmpty = true } = {}) {
  const cleaned = sanitizeMermaidLabel(stripMermaidLabelNoise(rawLabel ?? ''), { allowEmpty });
  if (!cleaned) {
    return '';
  }
  return fitLabelAtWordBoundary(cleaned, MAX_MERMAID_EDGE_LABEL_CHARS, 0);
}

/**
 * Normalize a verified DiagramIR for comment and offline HTML preview rendering:
 * - Coerces any unknown flowchart `laneId` to `null` (unlaned) rather than dropping the node.
 * - For flowcharts, computes weakly connected components over edges connecting distinct
 *   surviving nodes (`edge.from !== edge.to`) and selects ONE primary connected component by:
 *     (1) most changed nodes (`change !== 'unchanged'`),
 *     (2) most observed edges (`basis === 'observed'`),
 *     (3) renderable connected component over isolated single node on ties,
 *     (4) earliest original node index.
 * - Collects all verified changed (`change !== 'unchanged'`) nodes outside the primary
 *   rendered component into `otherChangedNodes` without inventing connectors.
 * - Marks `renderable = false` when the primary component has `< 2` nodes or no edge
 *   between two distinct nodes.
 */
export function normalizeDiagramForPreview(diagram) {
  if (!diagram || typeof diagram !== 'object' || !Array.isArray(diagram.nodes) || diagram.nodes.length === 0) {
    return null;
  }

  const kind = diagram.kind === 'sequence' ? 'sequence' : diagram.kind === 'flowchart' ? 'flowchart' : null;
  if (!kind) {
    return null;
  }

  const declaredLanes = kind === 'flowchart' && Array.isArray(diagram.lanes) ? diagram.lanes : [];
  const declaredLaneIds = new Set(declaredLanes.map((l) => l.id));

  const origIndexById = new Map();
  const normalizedNodes = [];
  for (let i = 0; i < diagram.nodes.length; i++) {
    const node = diagram.nodes[i];
    if (!node || typeof node.id !== 'string' || origIndexById.has(node.id)) {
      continue;
    }
    origIndexById.set(node.id, i);
    const laneId = kind === 'flowchart' && typeof node.laneId === 'string' && declaredLaneIds.has(node.laneId) ? node.laneId : null;
    normalizedNodes.push({
      ...node,
      laneId,
    });
  }

  if (normalizedNodes.length === 0) {
    return null;
  }

  const validEdges = (Array.isArray(diagram.edges) ? diagram.edges : []).filter(
    (e) => e && origIndexById.has(e.from) && origIndexById.has(e.to)
  );

  if (kind === 'sequence') {
    const hasDistinctEdge = validEdges.some((e) => e.from !== e.to);
    const renderable = normalizedNodes.length >= 2 && hasDistinctEdge;
    const primaryComponent = {
      changedCount: normalizedNodes.filter((n) => n.change !== 'unchanged').length,
      earliestIndex: 0,
      edges: validEdges,
      lanes: [],
      nodes: normalizedNodes,
      observedEdgeCount: validEdges.filter((e) => e.from !== e.to && e.basis === 'observed').length,
      renderable,
    };
    return {
      components: [primaryComponent],
      kind,
      otherChangedNodes: renderable ? [] : normalizedNodes.filter((n) => n.change !== 'unchanged'),
      primaryComponent,
      renderable,
    };
  }

  // Flowchart: compute weakly connected components over edges connecting distinct surviving nodes.
  const adjacency = new Map(normalizedNodes.map((n) => [n.id, new Set()]));
  for (const edge of validEdges) {
    if (edge.from !== edge.to) {
      adjacency.get(edge.from).add(edge.to);
      adjacency.get(edge.to).add(edge.from);
    }
  }

  const visited = new Set();
  const nodeById = new Map(normalizedNodes.map((n) => [n.id, n]));
  const components = [];

  for (const node of normalizedNodes) {
    if (visited.has(node.id)) {
      continue;
    }
    const queue = [node.id];
    visited.add(node.id);
    const compIds = new Set();
    while (queue.length > 0) {
      const current = queue.shift();
      compIds.add(current);
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }

    const compNodes = Array.from(compIds)
      .sort((a, b) => origIndexById.get(a) - origIndexById.get(b))
      .map((id) => nodeById.get(id));
    const compEdges = validEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
    const distinctEdges = compEdges.filter((e) => e.from !== e.to);
    const compLanes = declaredLanes.filter((lane) => compNodes.some((n) => n.laneId === lane.id));
    const changedCount = compNodes.filter((n) => n.change !== 'unchanged').length;
    const observedEdgeCount = distinctEdges.filter((e) => e.basis === 'observed').length;
    const earliestIndex = origIndexById.get(compNodes[0].id);
    const renderable = compNodes.length >= 2 && distinctEdges.length >= 1;

    components.push({
      changedCount,
      earliestIndex,
      edges: compEdges,
      lanes: compLanes,
      nodes: compNodes,
      observedEdgeCount,
      renderable,
    });
  }

  // Pick ONE primary connected component by:
  // (1) most changed nodes, (2) most observed edges, (3) connected over isolated on tie,
  // (4) earliest original node index.
  const ranked = [...components].sort((a, b) => {
    return (
      b.changedCount - a.changedCount ||
      b.observedEdgeCount - a.observedEdgeCount ||
      Number(b.renderable) - Number(a.renderable) ||
      a.earliestIndex - b.earliestIndex
    );
  });

  const primaryComponent = ranked[0] ?? null;
  const renderable = Boolean(primaryComponent?.renderable);
  const primaryIds = new Set(renderable ? primaryComponent.nodes.map((n) => n.id) : []);
  const otherChangedNodes = normalizedNodes.filter((n) => n.change !== 'unchanged' && !primaryIds.has(n.id));

  return {
    components: ranked,
    kind,
    otherChangedNodes,
    primaryComponent,
    renderable,
  };
}

const FLOWCHART_CLASS_DEFS = Object.freeze([
  'classDef added fill:#113d2a,stroke:#3fb950,stroke-width:2px,color:#d2fadd',
  'classDef modified fill:#132e52,stroke:#58a6ff,stroke-width:2px,color:#dbeafe',
  'classDef removed fill:#4c171d,stroke:#f85149,stroke-width:2px,stroke-dasharray:5 3,color:#ffd8d6',
  'classDef unchanged fill:#21262d,stroke:#8b949e,stroke-width:1.5px,color:#e6edf3',
]);

const FLOWCHART_LANE_STYLES = Object.freeze([
  'fill:#388bfd18,stroke:#58a6ff66,stroke-width:1.5px,stroke-dasharray:4 4',
  'fill:#8957e518,stroke:#a371f766,stroke-width:1.5px,stroke-dasharray:4 4',
  'fill:#1b7c8318,stroke:#39c5cf66,stroke-width:1.5px,stroke-dasharray:4 4',
  'fill:#d2992218,stroke:#e3b34166,stroke-width:1.5px,stroke-dasharray:4 4',
]);

/**
 * Deterministically compile a verified DiagramIR into GitHub Mermaid markup.
 *
 * - Always emits `flowchart TB` in comments so diagrams never collide with GitHub's
 *   bottom-right Mermaid pan/zoom HUD.
 * - Never emits `%%{init}%%` or YAML theme overrides; flowchart nodes use dual-theme
 *   WCAG AAA `classDef`s and emitted subgraphs use translucent tinted glass containers.
 * - Sequence diagrams stay clean without flowchart `classDef` or `style` directives.
 * - Generates fresh `n0`, `n1`, ... node IDs and `l0`, `l1`, ... lane IDs.
 * - Returns `null` when the normalized primary component is not renderable (`< 2` nodes or
 *   no edge between distinct nodes) or when a sequence diagram has `> 4` participants.
 */
export function compileMermaid(diagram) {
  const normalized = normalizeDiagramForPreview(diagram);
  if (!normalized || !normalized.renderable || !normalized.primaryComponent) {
    return null;
  }

  const { primaryComponent } = normalized;
  const nodeIdMap = new Map();
  primaryComponent.nodes.forEach((node, index) => {
    nodeIdMap.set(node.id, `n${index}`);
  });

  if (normalized.kind === 'sequence') {
    if (primaryComponent.nodes.length > MAX_SEQUENCE_MERMAID_NODES) {
      return null;
    }
    const lines = ['sequenceDiagram', '  autonumber'];
    for (const node of primaryComponent.nodes) {
      const safeId = nodeIdMap.get(node.id);
      const label = formatMermaidNodeLabel(node);
      lines.push(`  participant ${safeId} as ${label}`);
    }
    for (const edge of primaryComponent.edges) {
      const fromId = nodeIdMap.get(edge.from);
      const toId = nodeIdMap.get(edge.to);
      if (!fromId || !toId) {
        continue;
      }
      const label = formatMermaidEdgeLabel(edge.label, { allowEmpty: true }) || 'calls';
      lines.push(`  ${fromId}->>${toId}: ${label}`);
    }
    return lines.join('\n');
  }

  // Flowchart: always TB in comments; shape + prefix grammar + dual-theme semantic classes.
  const lines = ['flowchart TB'];
  const laneIdMap = new Map();
  primaryComponent.lanes.forEach((lane, index) => {
    laneIdMap.set(lane.id, `l${index}`);
  });

  const emitNode = (node, indent) => {
    const safeId = nodeIdMap.get(node.id);
    const label = formatMermaidNodeLabel(node);
    if (node.change === 'added') {
      return `${indent}${safeId}(["${label}"]):::added`;
    }
    if (node.change === 'modified') {
      return `${indent}${safeId}("${label}"):::modified`;
    }
    if (node.change === 'removed') {
      return `${indent}${safeId}{{"${label}"}}:::removed`;
    }
    return `${indent}${safeId}["${label}"]:::unchanged`;
  };

  // Nonempty declared lanes in declaration order (no `direction` inside subgraph).
  const emittedLaneIds = [];
  for (const lane of primaryComponent.lanes) {
    const safeLaneId = laneIdMap.get(lane.id);
    const laneNodes = primaryComponent.nodes.filter((n) => n.laneId === lane.id);
    if (laneNodes.length === 0) {
      continue;
    }
    emittedLaneIds.push(safeLaneId);
    const laneLabel = fitLabelAtWordBoundary(sanitizeMermaidLabel(lane.label), MAX_MERMAID_NODE_LABEL_CHARS, 0);
    lines.push(`  subgraph ${safeLaneId}["${laneLabel}"]`);
    for (const node of laneNodes) {
      lines.push(emitNode(node, '    '));
    }
    lines.push('  end');
  }

  // Unlaned nodes (including nodes whose unknown laneId was coerced to null).
  for (const node of primaryComponent.nodes) {
    if (node.laneId !== null) {
      continue;
    }
    lines.push(emitNode(node, '  '));
  }

  const distinctEdges = primaryComponent.edges.filter((e) => e.from !== e.to && nodeIdMap.has(e.from) && nodeIdMap.has(e.to));
  const outDegree = new Map();
  const inDegree = new Map();
  for (const edge of distinctEdges) {
    outDegree.set(edge.from, (outDegree.get(edge.from) ?? 0) + 1);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  for (const edge of distinctEdges) {
    const fromId = nodeIdMap.get(edge.from);
    const toId = nodeIdMap.get(edge.to);
    const arrow = edge.basis === 'inferred' ? '-.->' : '-->';
    const isBranchEdge = (outDegree.get(edge.from) ?? 0) >= 2 || (inDegree.get(edge.to) ?? 0) >= 2;
    const fittedLabel = isBranchEdge ? formatMermaidEdgeLabel(edge.label, { allowEmpty: true }) : '';
    if (fittedLabel.length > 0) {
      lines.push(`  ${fromId} ${arrow}|"${fittedLabel}"| ${toId}`);
    } else {
      lines.push(`  ${fromId} ${arrow} ${toId}`);
    }
  }

  // Dual-theme semantic node palettes (explicit high-contrast fill, stroke, and text color).
  for (const classDef of FLOWCHART_CLASS_DEFS) {
    lines.push(`  ${classDef}`);
  }
  // Translucent tinted glass container styles for each emitted subgraph layer.
  emittedLaneIds.forEach((safeLaneId, index) => {
    lines.push(`  style ${safeLaneId} ${FLOWCHART_LANE_STYLES[index % FLOWCHART_LANE_STYLES.length]}`);
  });

  return lines.join('\n');
}

function encodeMarkdownUrlSegment(segment) {
  // Percent-encode RFC 3986 sub-delims that break Markdown `[label](url)` syntax (notably `)`).
  return encodeURIComponent(segment).replace(/[()'!*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Construct a pinned blob link from verified repository coordinates and source citation.
 * Returns null if the path or revision cannot be encoded unambiguously.
 */
export function buildPinnedSourceUrl(repository, source) {
  if (
    !repository ||
    !ALLOWED_HOSTS.has(repository.host) ||
    !source ||
    !isSafeRepoPath(source.path) ||
    !SHA40_REGEX.test(source.commitSha)
  ) {
    return null;
  }
  const encodedPath = source.path
    .split('/')
    .map((segment) => encodeMarkdownUrlSegment(segment))
    .join('/');
  const anchor = source.startLine === source.endLine ? `L${source.startLine}` : `L${source.startLine}-L${source.endLine}`;
  return `https://${repository.host}/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/blob/${source.commitSha}/${encodedPath}#${anchor}`;
}

/**
 * Strip control, newline, bidi, and zero-width characters from untrusted path strings so
 * PR-controlled filenames cannot split Markdown lines or spoof display direction.
 */
function stripUnsafePathChars(value) {
  const input = String(value ?? '');
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' ';
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    if (
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      (code >= 0x200b && code <= 0x200f) ||
      code === 0x061c ||
      code === 0xfeff
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

/**
 * Neutralize HTML comments/tags, external URLs, scheme-less `www.*` domains, email autolinks,
 * and GitHub `@mentions` inside untrusted PR-controlled path strings.
 */
function neutralizePathAutolinksAndHtml(value) {
  return stripUnsafePathChars(value)
    .replace(/<!--/g, ' ')
    .replace(/--!?>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\b(?:https?|ftp|mailto|javascript|data|vbscript|file):[^\s<>)\]]+/gi, '[link removed]')
    .replace(/\bwww\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>)\]]*)?/gi, '[link removed]')
    .replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, '$1(at)$2')
    .replace(/(^|[^A-Za-z0-9_])@([A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\/[A-Za-z0-9._-]+)?)/g, '$1(at)$2');
}

/**
 * Format an untrusted PR-controlled filename for safe use inside a Markdown link label `[label](url)`.
 * Escapes Markdown link/image/code delimiters after neutralizing HTML, autolinks, and mentions.
 * Raw `source.path` must ONLY be used for evidence matching and `buildPinnedSourceUrl()`.
 */
export function formatSafeMarkdownFilename(filePath) {
  return neutralizePathAutolinksAndHtml(filePath)
    .replace(/\\/g, '\\\\')
    .replace(/([`[\]()!*~|])/g, '\\$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Format an untrusted PR-controlled filename as a safe CommonMark/GFM inline code span.
 * Neutralizes control/newline/bidi/HTML/autolink/mention sequences AND selects a backtick
 * fence strictly longer than any contiguous backtick run in the text (with CommonMark space
 * padding when leading/trailing backtick or space is present) so filenames cannot break out
 * of code spans.
 */
export function formatSafeCodeSpan(text) {
  const safe = neutralizePathAutolinksAndHtml(text).replace(/\s+/g, ' ').trim();
  let maxRun = 0;
  for (const match of safe.matchAll(/`+/g)) {
    if (match[0].length > maxRun) {
      maxRun = match[0].length;
    }
  }
  const fence = '`'.repeat(maxRun + 1);
  const needsPadding = safe.startsWith('`') || safe.endsWith('`') || safe.startsWith(' ') || safe.endsWith(' ');
  return needsPadding ? `${fence} ${safe} ${fence}` : `${fence}${safe}${fence}`;
}

/**
 * Format an untrusted filename for a GFM table cell: uses a safe code span when the path
 * contains no pipes (GFM splits table cells on unescaped `|` even inside code spans),
 * falling back to escaped literal text when pipes are present.
 */
function formatSafeTablePath(filePath) {
  const neutralized = neutralizePathAutolinksAndHtml(filePath).replace(/\s+/g, ' ').trim();
  if (neutralized.includes('|')) {
    return formatSafeMarkdownFilename(filePath);
  }
  return formatSafeCodeSpan(filePath);
}

/**
 * Escape a Markdown table cell value: escapes backslashes BEFORE pipes so a trailing
 * backslash before `|` can never unescape the pipe delimiter.
 */
export function escapeMarkdownTableCell(text) {
  return String(text ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|');
}

/**
 * Context-aware GFM literal-text escaper applied at every model-generated prose sink on
 * top of `sanitizeText`. Normalizes line breaks, neutralizes links/images/HTML/mentions,
 * escapes backslashes first, and escapes GFM Markdown metacharacters
 * (`[`, `]`, `(`, `)`, `*`, `_`, `~`, `` ` ``, `<`, `>`, plus `|` when `tableCell: true`)
 * so model prose always renders strictly as literal text. Clickable links are emitted ONLY
 * by `formatSourceCitations` and the trusted workflow-run artifact link.
 */
export function escapeMarkdownProse(text, { tableCell = false } = {}) {
  const sanitized = sanitizeText(String(text ?? ''), { maxLength: 1000 });
  const escaped = sanitized.replace(/\\/g, '\\\\').replace(/([[\]()*_~`<>])/g, '\\$1');
  return tableCell ? escaped.replace(/\|/g, '\\|') : escaped;
}

/**
 * Build a deterministic map from each distinct cited raw `source.path` to its shortest
 * unique display suffix (`basename` -> `parent/basename` -> longer suffix). If two distinct
 * raw paths still collide after sanitization at full length, appends ` (2)`, ` (3)`, etc.
 */
export function buildCitationShortPathMap(paths) {
  const uniquePaths = Array.from(new Set(paths.filter((p) => typeof p === 'string' && p.length > 0))).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  const segmentsByPath = new Map(uniquePaths.map((p) => [p, p.split('/')]));
  const depthByPath = new Map(uniquePaths.map((p) => [p, 1]));

  const candidateFor = (rawPath) => {
    const segs = segmentsByPath.get(rawPath);
    const depth = depthByPath.get(rawPath);
    return segs.slice(Math.max(0, segs.length - depth)).join('/');
  };

  let progressed = true;
  while (progressed) {
    progressed = false;
    const groups = new Map();
    for (const rawPath of uniquePaths) {
      const key = formatSafeMarkdownFilename(candidateFor(rawPath));
      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key).push(rawPath);
    }
    for (const group of groups.values()) {
      if (group.length <= 1) {
        continue;
      }
      for (const rawPath of group) {
        const segs = segmentsByPath.get(rawPath);
        const currentDepth = depthByPath.get(rawPath);
        if (currentDepth < segs.length) {
          depthByPath.set(rawPath, currentDepth + 1);
          progressed = true;
        }
      }
    }
  }

  // Final collision disambiguation when sanitization normalizes two distinct paths identically.
  const seenKeys = new Map();
  const result = new Map();
  for (const rawPath of uniquePaths) {
    const shortRaw = candidateFor(rawPath);
    const safeKey = formatSafeMarkdownFilename(shortRaw);
    const count = (seenKeys.get(safeKey) ?? 0) + 1;
    seenKeys.set(safeKey, count);
    result.set(rawPath, count === 1 ? shortRaw : `${shortRaw} (${count})`);
  }
  return result;
}

function collectResultCitedPaths(result, normalizedDiagram) {
  const paths = [];
  const addSources = (sources) => {
    if (!Array.isArray(sources)) {
      return;
    }
    for (const s of sources) {
      if (s && typeof s.path === 'string') {
        paths.push(s.path);
      }
    }
  };
  for (const claim of result.overview ?? []) {
    addSources(claim.sources);
  }
  for (const pair of result.beforeAfter ?? []) {
    if (pair.before) {
      addSources(pair.before.sources);
    }
    if (pair.after) {
      addSources(pair.after.sources);
    }
  }
  for (const claim of result.reviewCheckpoints ?? []) {
    addSources(claim.sources);
  }
  for (const claim of result.walkthrough ?? []) {
    addSources(claim.sources);
  }
  for (const claim of result.testingNotes ?? []) {
    addSources(claim.sources);
  }
  if (normalizedDiagram) {
    for (const node of normalizedDiagram.primaryComponent?.nodes ?? []) {
      addSources(node.sources);
    }
    for (const edge of normalizedDiagram.primaryComponent?.edges ?? []) {
      addSources(edge.sources);
    }
    for (const node of normalizedDiagram.otherChangedNodes ?? []) {
      addSources(node.sources);
    }
  }
  return paths;
}

/**
 * Render compact disambiguated citation chips (`[`shortPath:L10-L20`](pinnedUrl)`).
 * Preserves `formatSafeMarkdownFilename` neutralization and exact full `buildPinnedSourceUrl`.
 * Falls back to escaped plain `[label](url)` when the neutralized short label contains
 * backticks (or pipes inside GFM table cells) so neither code spans nor table rows can break.
 */
function formatSourceCitations(repository, sources, { pathMap = null, inTableCell = false } = {}) {
  const parts = [];
  for (const source of sources ?? []) {
    const lineRange = source.startLine === source.endLine ? `L${source.startLine}` : `L${source.startLine}-L${source.endLine}`;
    const shortRaw = pathMap?.get(source.path) ?? source.path;
    const neutralizedShort = neutralizePathAutolinksAndHtml(shortRaw).replace(/\s+/g, ' ').trim();
    const safeEscapedLabel = `${formatSafeMarkdownFilename(shortRaw)}:${lineRange}`;
    const url = buildPinnedSourceUrl(repository, source);

    const hasBacktick = neutralizedShort.includes('`');
    const hasPipe = neutralizedShort.includes('|');
    const usePlainLink = hasBacktick || (inTableCell && hasPipe) || /[[\]\\]/.test(neutralizedShort);

    if (usePlainLink) {
      parts.push(url ? `[${safeEscapedLabel}](${url})` : safeEscapedLabel);
    } else {
      const chipLabel = `${neutralizedShort}:${lineRange}`;
      parts.push(url ? `[\`${chipLabel}\`](${url})` : `\`${chipLabel}\``);
    }
  }
  return parts.join(', ');
}

function formatClaimLine(repository, claim, pathMap) {
  const basisBadge = claim.basis === 'inferred' ? ' *(inferred)*' : '';
  const cites = formatSourceCitations(repository, claim.sources, { pathMap });
  return `${escapeMarkdownProse(claim.text)}${basisBadge} (${cites})`;
}

/**
 * Format a claim for a GFM table cell: escapes all GFM metacharacters and pipes via
 * `escapeMarkdownProse(..., { tableCell: true })` while keeping compact citation links safe
 * for GFM tables (`inTableCell: true`).
 */
function formatClaimTableCell(repository, claim, pathMap) {
  const basisBadge = claim.basis === 'inferred' ? ' *(inferred)*' : '';
  const cites = formatSourceCitations(repository, claim.sources, { inTableCell: true, pathMap });
  return `${escapeMarkdownProse(claim.text, { tableCell: true })}${basisBadge} (${cites})`;
}

function shortSha(sha) {
  return typeof sha === 'string' ? sha.slice(0, 7) : '';
}

function summarizeEvidence(request, evidenceSummary) {
  if (evidenceSummary) {
    return {
      ...evidenceSummary,
      files: Array.isArray(evidenceSummary.files)
        ? evidenceSummary.files
        : Array.isArray(request?.evidence?.files)
          ? request.evidence.files
          : [],
    };
  }
  const files = request?.evidence?.files ?? [];
  const omissions = request?.evidence?.omissions ?? [];
  return {
    additions: files.reduce((sum, f) => sum + (f.additions ?? 0), 0),
    binaryFiles: files.filter((f) => f.binary).length,
    deletions: files.reduce((sum, f) => sum + (f.deletions ?? 0), 0),
    files,
    filesChanged: files.length,
    omissions,
    sourceWindowsTruncated: Boolean(request?.evidence?.sourceWindowsTruncated),
  };
}

function buildStickyMetadata({ mode, reason, pr, requestId, bundleDigest, runId, rendererVersion }) {
  const isLive = mode === 'live';
  if (isLive) {
    const validRunId = normalizeValidRunId(runId);
    if (!validRunId) {
      throw new Error('Live sticky comment requires a valid numeric runId matching /^[1-9][0-9]{0,19}$/.');
    }
    return {
      bundleDigest,
      mode: 'live',
      pr: {
        baseSha: pr.baseSha,
        comparisonBaseSha: pr.comparisonBaseSha,
        headSha: pr.headSha,
        number: pr.number,
      },
      reason: null,
      rendererVersion,
      requestId,
      runId: validRunId,
      schemaVersion: 1,
    };
  }
  return {
    bundleDigest,
    mode: 'fallback',
    pr: {
      baseSha: pr.baseSha,
      comparisonBaseSha: pr.comparisonBaseSha,
      headSha: pr.headSha,
      number: pr.number,
    },
    reason,
    rendererVersion,
    requestId,
    runId: null,
    schemaVersion: 1,
  };
}

function buildArtifactRunLink(repository, runId) {
  const validRunId = normalizeValidRunId(runId);
  if (!validRunId || !repository || !ALLOWED_HOSTS.has(repository.host)) {
    return null;
  }
  return `https://${repository.host}/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/actions/runs/${validRunId}`;
}

function buildSnapshotSubLine(pr, stats, runUrl = null) {
  const mergeBasePart =
    pr.comparisonBaseSha && pr.comparisonBaseSha !== pr.baseSha ? ` (merge-base \`${shortSha(pr.comparisonBaseSha)}\`)` : '';
  const filePart = stats.filesChanged === 1 ? '1 file' : `${stats.filesChanged} files`;
  const binaryPart = stats.binaryFiles > 0 ? ` · ${stats.binaryFiles} binary` : '';
  const reportPart = runUrl ? ` · [Offline report](${runUrl})` : '';
  return `<sub>Snapshot: \`${shortSha(pr.baseSha)}\` ${UNICODE_ARROW} \`${shortSha(pr.headSha)}\`${mergeBasePart} · ${filePart} · +${stats.additions} / ${UNICODE_MINUS}${stats.deletions}${binaryPart}${reportPart}</sub>`;
}

/**
 * Strip the offline HTML workflow-run artifact link from a rendered sticky comment
 * when artifact upload did not succeed, preserving sticky metadata and verified prose.
 */
export function stripArtifactRunLink(comment) {
  if (typeof comment !== 'string') {
    return comment;
  }
  // v2 snapshot line format: ` · [Offline report](https://...)`
  const strippedV2 = comment.replace(/ · \[Offline report\]\([^)]+\)/, '');
  if (strippedV2 !== comment) {
    return strippedV2;
  }
  // Legacy v1 standalone line format.
  return comment.replace(/\n\nOffline HTML explainer: download `pr-explainer-bundle` from \[Actions run [^\n]+\n/, '\n');
}

function formatDiagramTextEquivalentLines(repository, normalizedDiagram, pathMap) {
  const comp = normalizedDiagram?.primaryComponent;
  if (!comp || !Array.isArray(comp.edges) || comp.edges.length === 0) {
    return [];
  }
  const nodeLabelById = new Map(comp.nodes.map((n) => [n.id, n.label]));
  const lines = [];
  let idx = 0;
  for (const edge of comp.edges) {
    idx += 1;
    const fromLabel = escapeMarkdownProse(nodeLabelById.get(edge.from) ?? edge.from);
    const toLabel = escapeMarkdownProse(nodeLabelById.get(edge.to) ?? edge.to);
    const labelPart = edge.label ? `: ${escapeMarkdownProse(edge.label)}` : '';
    const basisPart = edge.basis === 'inferred' ? ' *(inferred)*' : '';
    const cites = formatSourceCitations(repository, edge.sources, { pathMap });
    const citesPart = cites ? ` (${cites})` : '';
    lines.push(`${idx}. **${fromLabel}** ${UNICODE_ARROW} **${toLabel}**${labelPart}${basisPart}${citesPart}`);
  }
  return lines;
}

function formatChangedFilesDetails(files, maxRows = 100) {
  if (!Array.isArray(files) || files.length === 0) {
    return null;
  }
  const lines = ['', `<details><summary>Changed Files (${files.length})</summary>`, '', '| Status | Path | Diff |', '| --- | --- | ---: |'];
  const shown = files.slice(0, maxRows);
  for (const file of shown) {
    const statusLabel = STATUS_LABELS[file.status] ?? escapeMarkdownTableCell(file.status ?? 'Modified');
    const pathCell = file.previousPath
      ? `${formatSafeTablePath(file.previousPath)} ${UNICODE_ARROW} ${formatSafeTablePath(file.path)}`
      : formatSafeTablePath(file.path);
    const diffCell = file.binary ? 'binary' : `+${file.additions ?? 0} / ${UNICODE_MINUS}${file.deletions ?? 0}`;
    lines.push(`| ${statusLabel} | ${pathCell} | ${diffCell} |`);
  }
  if (files.length > shown.length) {
    lines.push('', `*Showing first ${shown.length} of ${files.length} changed files.*`);
  }
  lines.push('', '</details>');
  return lines.join('\n');
}

function formatOmissionsDetails(stats, maxRows = 30) {
  const omissions = Array.isArray(stats.omissions) ? stats.omissions : [];
  if (omissions.length === 0 && !stats.sourceWindowsTruncated) {
    return null;
  }
  const lines = ['', '<details><summary>Coverage &amp; Omissions</summary>', ''];
  if (stats.sourceWindowsTruncated) {
    lines.push('- Source windows were truncated to stay within the request budget.');
  }
  const shown = omissions.slice(0, maxRows);
  for (const omission of shown) {
    lines.push(`- ${formatSafeCodeSpan(omission.path)} (${omission.reason})`);
  }
  if (omissions.length > shown.length) {
    lines.push(`- *${omissions.length - shown.length} additional omissions truncated.*`);
  }
  lines.push('', '</details>');
  return lines.join('\n');
}

/**
 * Render the complete sticky PR comment (live or evidence-only fallback) with exact
 * versioned marker lines and a strict 48 KiB UTF-8 byte ceiling.
 */
export function renderStickyComment({
  mode,
  reason = null,
  request = null,
  result = null,
  repository,
  pr,
  requestId,
  bundleDigest,
  runId = null,
  rendererVersion = RENDERER_VERSION,
  evidenceSummary = null,
  maxBytes = MAX_COMMENT_BYTES,
}) {
  const resolvedPr = pr ?? request?.pr;
  const resolvedRepo = repository ?? request?.repository;
  const resolvedRequestId = requestId ?? request?.requestId;
  const resolvedBundleDigest = bundleDigest ?? request?.bundleDigest;

  const meta = buildStickyMetadata({
    bundleDigest: resolvedBundleDigest,
    mode,
    pr: resolvedPr,
    reason,
    rendererVersion,
    requestId: resolvedRequestId,
    runId,
  });

  const headerLines = [COMMENT_MARKER, `${META_PREFIX}${canonicalJson(meta)}${META_SUFFIX}`];
  const stats = summarizeEvidence(request, evidenceSummary);

  if (mode !== 'live' || !result) {
    const coreSections = [
      ...headerLines,
      '',
      '## PR Review Helper',
      '',
      buildSnapshotSubLine(resolvedPr, stats, null),
      '',
      `> **${FALLBACK_BANNER}** (reason: \`${formatPublicFallbackReason(meta.reason)}\`)`,
    ];

    const optionalBlocks = [];
    const filesDetails = formatChangedFilesDetails(stats.files);
    if (filesDetails) {
      optionalBlocks.push({ priority: 1, text: filesDetails });
    }
    const omissionsDetails = formatOmissionsDetails(stats);
    if (omissionsDetails) {
      optionalBlocks.push({ priority: 2, text: omissionsDetails });
    }

    return assembleUnderBudget(coreSections, optionalBlocks, headerLines, maxBytes);
  }

  const normalizedDiagram = normalizeDiagramForPreview(result.diagram);
  const pathMap = buildCitationShortPathMap(collectResultCitedPaths(result, normalizedDiagram));
  const runUrl = buildArtifactRunLink(resolvedRepo, meta.runId);

  const coreSections = [
    ...headerLines,
    '',
    '## PR Review Helper',
    '',
    buildSnapshotSubLine(resolvedPr, stats, runUrl),
    '',
    '### Overview',
    '',
  ];
  for (const claim of result.overview) {
    coreSections.push(`- ${formatClaimLine(resolvedRepo, claim, pathMap)}`);
  }

  // Optional sections assembled in priority order so we can progressively trim under 48 KiB
  // without ever cutting a link, Mermaid fence, or `<details>` block.
  const optionalBlocks = [];

  // 1. Architecture & Flow (flowchart TB / sequence <= 4 / sequence > 4 text / other changed areas).
  const mermaid = compileMermaid(result.diagram);
  const isWideSequence =
    normalizedDiagram?.kind === 'sequence' &&
    normalizedDiagram.renderable &&
    normalizedDiagram.primaryComponent.nodes.length > MAX_SEQUENCE_MERMAID_NODES;
  const otherChangedNodes = normalizedDiagram?.otherChangedNodes ?? [];

  if (mermaid || isWideSequence || otherChangedNodes.length > 0) {
    const archLines = ['', '### Architecture & Flow'];
    if (mermaid && normalizedDiagram.kind === 'flowchart') {
      archLines.push(
        '',
        '<sub>Green = added · Blue = modified · Red = removed · Slate = unchanged · Solid = observed · Dashed = inferred</sub>',
        '',
        '```mermaid',
        mermaid,
        '```'
      );
    } else if (mermaid && normalizedDiagram.kind === 'sequence') {
      archLines.push('', '<sub>Solid = observed · dashed = inferred</sub>', '', '```mermaid', mermaid, '```');
      const nodeLabelById = new Map(normalizedDiagram.primaryComponent.nodes.map((n) => [n.id, n.label]));
      const inferredNotes = [];
      normalizedDiagram.primaryComponent.edges.forEach((edge, idx) => {
        if (edge.basis === 'inferred') {
          const fromLabel = escapeMarkdownProse(nodeLabelById.get(edge.from) ?? edge.from);
          const toLabel = escapeMarkdownProse(nodeLabelById.get(edge.to) ?? edge.to);
          const detail = edge.label ? `: ${escapeMarkdownProse(edge.label)}` : '';
          const cites = formatSourceCitations(resolvedRepo, edge.sources, { pathMap });
          inferredNotes.push(`${idx + 1}. **${fromLabel}** ${UNICODE_ARROW} **${toLabel}**${detail} *(inferred)* (${cites})`);
        }
      });
      if (inferredNotes.length > 0) {
        archLines.push('', '<sub>Inferred interactions (step numbers match diagram above):</sub>', '', ...inferredNotes);
      }
    } else if (isWideSequence) {
      const seqLines = formatDiagramTextEquivalentLines(resolvedRepo, normalizedDiagram, pathMap);
      if (seqLines.length > 0) {
        archLines.push('', ...seqLines);
      }
    }

    if (otherChangedNodes.length > 0) {
      archLines.push('', '#### Other changed areas', '');
      for (const node of otherChangedNodes) {
        const prefix = node.change === 'added' ? '+ ' : node.change === 'removed' ? `${UNICODE_MINUS} ` : '';
        const cites = formatSourceCitations(resolvedRepo, node.sources, { pathMap });
        const basisPart = node.basis === 'inferred' ? ' *(inferred)*' : '';
        archLines.push(`- ${prefix}**${escapeMarkdownProse(node.label)}** (${node.change})${basisPart} (${cites})`);
      }
    }

    optionalBlocks.push({ priority: 1, text: archLines.join('\n') });
  }

  // 2. Before & After table.
  if (result.beforeAfter.length > 0) {
    const baLines = ['', '### Before & After', '', '| Before | After |', '| --- | --- |'];
    for (const pair of result.beforeAfter) {
      const beforeCell = pair.before ? formatClaimTableCell(resolvedRepo, pair.before, pathMap) : NOT_ESTABLISHED_TEXT;
      const afterCell = pair.after ? formatClaimTableCell(resolvedRepo, pair.after, pathMap) : NOT_ESTABLISHED_TEXT;
      baLines.push(`| ${beforeCell} | ${afterCell} |`);
    }
    optionalBlocks.push({ priority: 2, text: baLines.join('\n') });
  }

  // 3. Review Checkpoints (numbered list).
  if (result.reviewCheckpoints.length > 0) {
    const rcLines = ['', '### Review Checkpoints', ''];
    result.reviewCheckpoints.forEach((claim, idx) => {
      rcLines.push(`${idx + 1}. ${formatClaimLine(resolvedRepo, claim, pathMap)}`);
    });
    optionalBlocks.push({ priority: 3, text: rcLines.join('\n') });
  }

  // 4. Closed sibling `<details>` sections: Walkthrough, Testing Notes, Changed Files, Coverage & Omissions.
  const diagramTextLines = normalizedDiagram?.renderable ? formatDiagramTextEquivalentLines(resolvedRepo, normalizedDiagram, pathMap) : [];
  if (result.walkthrough.length > 0 || diagramTextLines.length > 0) {
    const wtLines = ['', '<details><summary>Walkthrough</summary>'];
    if (result.walkthrough.length > 0) {
      wtLines.push('');
      for (const claim of result.walkthrough) {
        wtLines.push(`- ${formatClaimLine(resolvedRepo, claim, pathMap)}`);
      }
    }
    if (diagramTextLines.length > 0) {
      wtLines.push('', '#### Diagram text equivalent', '', ...diagramTextLines);
    }
    wtLines.push('', '</details>');
    optionalBlocks.push({ priority: 4, text: wtLines.join('\n') });
  }

  if (result.testingNotes.length > 0) {
    const tnLines = ['', '<details><summary>Testing Notes</summary>', ''];
    for (const claim of result.testingNotes) {
      tnLines.push(`- ${formatClaimLine(resolvedRepo, claim, pathMap)}`);
    }
    tnLines.push('', '</details>');
    optionalBlocks.push({ priority: 5, text: tnLines.join('\n') });
  }

  const filesDetails = formatChangedFilesDetails(stats.files);
  if (filesDetails) {
    optionalBlocks.push({ priority: 6, text: filesDetails });
  }

  const omissionsDetails = formatOmissionsDetails(stats);
  if (omissionsDetails) {
    optionalBlocks.push({ priority: 7, text: omissionsDetails });
  }

  return assembleUnderBudget(coreSections, optionalBlocks, headerLines, maxBytes);
}

function assembleUnderBudget(coreSections, optionalBlocks, headerLines, maxBytes) {
  let output = coreSections.join('\n');
  let trimmed = false;
  for (const block of optionalBlocks) {
    const candidate = `${output}\n${block.text}`;
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      output = candidate;
    } else {
      trimmed = true;
    }
  }

  if (trimmed) {
    const note = '\n\n*Some secondary details were omitted to stay within the 48 KiB comment budget.*';
    if (Buffer.byteLength(output + note, 'utf8') <= maxBytes) {
      output += note;
    }
  }

  return enforceCommentByteCap(output, headerLines, maxBytes);
}

function enforceCommentByteCap(text, headerLines, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }
  // Never corrupt the two mandatory header lines or cut mid-link, mid-fence, or mid-tag.
  const headerText = headerLines.join('\n');
  const suffix = '\n\n*(Truncated to fit 48 KiB comment cap.)*';
  const bodyLines = text.slice(headerText.length).trimStart().split('\n');

  const keptLines = [];
  let inFence = false;
  let openDetails = 0;

  for (const line of bodyLines) {
    const candidateLines = [...keptLines, line];
    const isFenceToggle = line.trim().startsWith('```');
    const nextInFence = isFenceToggle ? !inFence : inFence;
    let nextOpenDetails = openDetails;
    if (!nextInFence) {
      if (line.includes('<details')) {
        nextOpenDetails += 1;
      }
      if (line.includes('</details>')) {
        nextOpenDetails = Math.max(0, nextOpenDetails - 1);
      }
    }

    const closeTags = (nextInFence ? '\n```' : '') + (nextOpenDetails > 0 ? '\n</details>'.repeat(nextOpenDetails) : '');
    const candidate = `${headerText}\n\n${candidateLines.join('\n')}${closeTags}${suffix}`;
    if (Buffer.byteLength(candidate, 'utf8') > maxBytes) {
      break;
    }
    keptLines.push(line);
    inFence = nextInFence;
    openDetails = nextOpenDetails;
  }

  // If we stopped inside an open fence or `<details>` block, drop back to before it opened so
  // we never emit a half-truncated Mermaid fence or broken `<details>` block.
  if (inFence) {
    const lastFenceIdx = keptLines.map((l) => l.trim().startsWith('```')).lastIndexOf(true);
    if (lastFenceIdx >= 0) {
      keptLines.length = lastFenceIdx;
    }
  }
  while (openDetails > 0) {
    const lastDetailsIdx = keptLines.map((l) => l.includes('<details')).lastIndexOf(true);
    if (lastDetailsIdx >= 0) {
      keptLines.length = lastDetailsIdx;
    }
    openDetails -= 1;
  }

  const trimmedBody = keptLines.join('\n').trimEnd();
  const assembled = trimmedBody.length > 0 ? `${headerText}\n\n${trimmedBody}${suffix}` : `${headerText}${suffix}`;
  if (Buffer.byteLength(assembled, 'utf8') <= maxBytes) {
    return assembled;
  }

  // Last-resort minimal valid sticky comment under an ultra-tight test cap.
  const minimal = `${headerText}\n\n*(Truncated to fit comment cap.)*`;
  return Buffer.byteLength(minimal, 'utf8') <= maxBytes ? minimal : headerText;
}
