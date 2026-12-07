/**
 * Zero-dependency, script-free, accessible offline HTML explainer generator (v2).
 *
 * Security & accessibility invariants:
 * - Strict CSP: `default-src 'none'; style-src 'unsafe-inline'; img-src data:;`
 * - Zero `<script>` tags, zero inline `on*=` handlers, zero external fonts/CDNs/network loads.
 * - Ranked, lane-aware inline SVG diagrams per connected flowchart component with topological
 *   longest-path ranking, back-edge/self-loop side gutters, smooth cubic Bézier edges clipped
 *   to node borders, 3px top semantic rails, explicit text badges, `<title>`, `<desc>`,
 *   keyboard-focusable `tabindex="0"` scroll containers, and cited text equivalents using
 *   resolved human-readable node labels.
 * - Dual-theme CSS custom properties via `prefers-color-scheme` matching GitHub Light/Dark.
 * - `includeSourceWindows` defaults to `false` for public-repo safety (no raw diffs,
 *   no source windows, and no request/response payloads in public HTML artifacts).
 * - Hard-capped at 500 KiB (512,000 UTF-8 bytes) with valid closing `</html>`.
 */

import {
  buildCitationShortPathMap,
  buildPinnedSourceUrl,
  FALLBACK_BANNER,
  formatPublicFallbackReason,
  NOT_ESTABLISHED_TEXT,
  normalizeDiagramForPreview,
} from './render-comment.mjs';

export const MAX_HTML_BYTES = 512000;
export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";

const UNICODE_MINUS = '\u2212';
const UNICODE_ARROW = '\u2192';

const CHANGE_BADGE_LABELS = Object.freeze({
  added: 'Added',
  modified: 'Modified',
  removed: 'Removed',
  unchanged: 'Unchanged',
});

const STATUS_LABELS = Object.freeze({
  A: 'Added',
  C: 'Copied',
  D: 'Deleted',
  M: 'Modified',
  R: 'Renamed',
  T: 'Type changed',
});

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fitSvgLabel(text, maxChars) {
  const cleaned = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  const budget = maxChars - 3;
  if (budget <= 0) {
    return cleaned.slice(0, maxChars);
  }
  const slice = cleaned.slice(0, budget);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace > 4) {
    return `${slice.slice(0, lastSpace).trimEnd()}...`;
  }
  return `${slice.trimEnd()}...`;
}

/**
 * Compute topological longest-path ranks (top-to-bottom) for a connected flowchart component
 * after breaking cycle back-edges via deterministic DFS in node declaration order.
 */
function computeFlowchartRanks(nodes, edges) {
  const nodeIds = nodes.map((n) => n.id);
  const adj = new Map(nodeIds.map((id) => [id, []]));
  const distinctEdges = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.from !== e.to && adj.has(e.from) && adj.has(e.to)) {
      distinctEdges.push({ edge: e, index: i });
      adj.get(e.from).push({ index: i, to: e.to });
    }
  }

  // Classify back-edges via DFS so ranking always runs on an acyclic graph.
  const color = new Map(nodeIds.map((id) => [id, 0])); // 0=unvisited, 1=visiting, 2=done
  const backEdgeIndices = new Set();

  const dfs = (u) => {
    color.set(u, 1);
    for (const next of adj.get(u) ?? []) {
      const state = color.get(next.to);
      if (state === 1) {
        backEdgeIndices.add(next.index);
      } else if (state === 0) {
        dfs(next.to);
      }
    }
    color.set(u, 2);
  };

  for (const id of nodeIds) {
    if (color.get(id) === 0) {
      dfs(id);
    }
  }

  // Kahn's topological sort + longest-path rank assignment on DAG edges.
  const inDegree = new Map(nodeIds.map((id) => [id, 0]));
  const dagAdj = new Map(nodeIds.map((id) => [id, []]));
  for (const item of distinctEdges) {
    if (backEdgeIndices.has(item.index)) {
      continue;
    }
    dagAdj.get(item.edge.from).push(item.edge.to);
    inDegree.set(item.edge.to, (inDegree.get(item.edge.to) ?? 0) + 1);
  }

  const rankById = new Map(nodeIds.map((id) => [id, 0]));
  const queue = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  while (queue.length > 0) {
    const u = queue.shift();
    const uRank = rankById.get(u) ?? 0;
    for (const v of dagAdj.get(u) ?? []) {
      if (uRank + 1 > (rankById.get(v) ?? 0)) {
        rankById.set(v, uRank + 1);
      }
      const nextIn = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, nextIn);
      if (nextIn === 0) {
        queue.push(v);
      }
    }
  }

  return { backEdgeIndices, rankById };
}

/**
 * Render one connected flowchart component as a ranked, lane-aware inline SVG with:
 * - Columns by declared lanes + unlaned column in stable source order
 * - Topological longest-path ranks top-to-bottom (back-edges broken for ranking)
 * - Smooth cubic Bézier edges clipped to node borders
 * - Dedicated side gutter for back-edges and self-loops
 * - 3px top semantic rails and explicit text badges (`Added`/`Modified`/`Removed`/`Unchanged`)
 */
function renderFlowchartComponentSvg(component, compIndex) {
  const { nodes, edges, lanes } = component;
  const { backEdgeIndices, rankById } = computeFlowchartRanks(nodes, edges);

  // Build ordered columns: declared nonempty lanes first, plus unlaned column if needed.
  const columns = [];
  for (const lane of lanes) {
    if (nodes.some((n) => n.laneId === lane.id)) {
      columns.push({ id: lane.id, label: lane.label });
    }
  }
  if (nodes.some((n) => n.laneId === null)) {
    columns.push({ id: null, label: null });
  }
  const colIndexByLaneId = new Map(columns.map((c, idx) => [c.id, idx]));

  const maxRank = Math.max(0, ...nodes.map((n) => rankById.get(n.id) ?? 0));

  // Group nodes by (column, rank) so same-cell nodes stack cleanly without overlapping.
  const cellStacks = new Map();
  for (const node of nodes) {
    const colIdx = colIndexByLaneId.get(node.laneId ?? null) ?? 0;
    const rank = rankById.get(node.id) ?? 0;
    const key = `${colIdx}:${rank}`;
    if (!cellStacks.has(key)) {
      cellStacks.set(key, []);
    }
    cellStacks.get(key).push(node);
  }

  const nodeW = 204;
  const nodeH = 66;
  const stackGapY = 16;
  const rankGapY = 48;
  const colGapX = 48;
  const lanePadX = 16;
  const lanePadBottom = 18;
  const hasLaneHeaders = columns.some((c) => c.label !== null);
  const laneHeaderH = hasLaneHeaders ? 34 : 12;
  const outerPadX = 24;
  const outerPadY = 20;

  // Count gutter-routed edges (back-edges + self-loops + upward edges) to size right side gutter.
  let gutterEdgeCount = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const rFrom = rankById.get(e.from) ?? 0;
    const rTo = rankById.get(e.to) ?? 0;
    if (e.from === e.to || backEdgeIndices.has(i) || rFrom > rTo) {
      gutterEdgeCount += 1;
    }
  }
  const rightGutter = gutterEdgeCount > 0 ? 34 + gutterEdgeCount * 18 : 0;

  // Compute Y coordinate for each rank row based on tallest stack in that rank across all columns.
  const rankTopY = [];
  let cursorY = outerPadY + laneHeaderH;
  for (let r = 0; r <= maxRank; r++) {
    rankTopY.push(cursorY);
    let maxStackInRank = 1;
    for (let c = 0; c < columns.length; c++) {
      const stack = cellStacks.get(`${c}:${r}`);
      if (stack && stack.length > maxStackInRank) {
        maxStackInRank = stack.length;
      }
    }
    const rankHeight = maxStackInRank * nodeH + Math.max(0, maxStackInRank - 1) * stackGapY;
    cursorY += rankHeight + (r < maxRank ? rankGapY : 0);
  }

  const contentBottomY = cursorY + lanePadBottom;
  const colPitchX = nodeW + lanePadX * 2 + colGapX;
  const contentWidth = columns.length * (nodeW + lanePadX * 2) + Math.max(0, columns.length - 1) * colGapX;
  const width = Math.max(460, outerPadX * 2 + contentWidth + rightGutter);
  const height = Math.max(200, contentBottomY + outerPadY);

  const positions = new Map();
  for (const [key, stack] of cellStacks.entries()) {
    const [colStr, rankStr] = key.split(':');
    const colIdx = Number(colStr);
    const rank = Number(rankStr);
    const colLeft = outerPadX + colIdx * colPitchX;
    const x = colLeft + lanePadX;
    stack.forEach((node, stackIdx) => {
      const y = rankTopY[rank] + stackIdx * (nodeH + stackGapY);
      positions.set(node.id, {
        colIdx,
        cx: x + nodeW / 2,
        cy: y + nodeH / 2,
        rank,
        x,
        y,
      });
    });
  }

  const titleId = `diagram-title-${compIndex}`;
  const descId = `diagram-desc-${compIndex}`;
  const arrowId = `arrow-${compIndex}`;
  const titleText = compIndex === 0 ? 'PR architecture flowchart' : `PR architecture flowchart (component ${compIndex + 1})`;
  const descText = `${nodes.length} verified components and ${edges.length} verified relationships.`;

  const parts = [
    `<div class="diagram-scroll" tabindex="0" role="region" aria-label="${escapeHtml(titleText)}">`,
    `<svg role="img" aria-labelledby="${titleId} ${descId}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" class="diagram-svg">`,
    `<title id="${titleId}">${escapeHtml(titleText)}</title>`,
    `<desc id="${descId}">${escapeHtml(descText)}</desc>`,
    `<defs><marker id="${arrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--connector)" /></marker></defs>`,
  ];

  // Lane backgrounds (declared columns only).
  columns.forEach((col, colIdx) => {
    if (!col.label) {
      return;
    }
    const boxX = outerPadX + colIdx * colPitchX;
    const boxW = nodeW + lanePadX * 2;
    const boxH = contentBottomY - outerPadY;
    parts.push(`<rect x="${boxX}" y="${outerPadY}" width="${boxW}" height="${boxH}" rx="12" class="lane-box" />`);
    parts.push(`<text x="${boxX + 14}" y="${outerPadY + 21}" class="lane-label">${escapeHtml(fitSvgLabel(col.label, 28))}</text>`);
  });

  // Edges rendered as smooth cubic Bézier `<path d="M ... C ...">` clipped to node borders.
  const gutterBaseX = outerPadX + contentWidth + 20;
  let gutterSlot = 0;

  edges.forEach((edge, edgeIndex) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) {
      return;
    }
    const cls = edge.basis === 'inferred' ? 'edge edge-inferred' : 'edge';
    const labelText = edge.label ? fitSvgLabel(edge.label, 26) : '';

    if (edge.from === edge.to) {
      // Self-loop in right side gutter exiting and re-entering right node border cleanly.
      const sx = from.x + nodeW;
      const sy = from.cy - 10;
      const ex = from.x + nodeW + 2;
      const ey = from.cy + 10;
      const loopX = from.x + nodeW + 30;
      parts.push(
        `<path d="M ${sx} ${sy} C ${loopX} ${sy - 14} ${loopX} ${ey + 14} ${ex} ${ey}" fill="none" class="${cls}" marker-end="url(#${arrowId})" />`
      );
      if (labelText) {
        parts.push(`<text x="${loopX + 4}" y="${from.cy + 3}" text-anchor="start" class="edge-label">${escapeHtml(labelText)}</text>`);
      }
      return;
    }

    const isGutterEdge = backEdgeIndices.has(edgeIndex) || from.y > to.y;
    if (isGutterEdge) {
      const gx = gutterBaseX + gutterSlot * 18;
      gutterSlot += 1;
      const sx = from.x + nodeW;
      const sy = from.cy;
      const ex = to.x + nodeW + 2;
      const ey = to.cy;
      parts.push(
        `<path d="M ${sx} ${sy} C ${gx} ${sy} ${gx} ${ey} ${ex} ${ey}" fill="none" class="${cls}" marker-end="url(#${arrowId})" />`
      );
      if (labelText) {
        const midY = Number(((sy + ey) / 2).toFixed(1));
        parts.push(`<text x="${gx - 4}" y="${midY - 6}" text-anchor="end" class="edge-label">${escapeHtml(labelText)}</text>`);
      }
      return;
    }

    if (from.y < to.y) {
      // Standard top-to-bottom forward cubic Bézier from bottom border to top border (-2px pad).
      const x1 = Number(from.cx.toFixed(1));
      const y1 = Number((from.y + nodeH).toFixed(1));
      const x2 = Number(to.cx.toFixed(1));
      const y2 = Number((to.y - 2).toFixed(1));
      const midY = Number(((y1 + y2) / 2).toFixed(1));
      parts.push(
        `<path d="M ${x1} ${y1} C ${x1} ${midY} ${x2} ${midY} ${x2} ${y2}" fill="none" class="${cls}" marker-end="url(#${arrowId})" />`
      );
      if (labelText) {
        const midX = Number(((x1 + x2) / 2).toFixed(1));
        parts.push(`<text x="${midX}" y="${midY - 5}" text-anchor="middle" class="edge-label">${escapeHtml(labelText)}</text>`);
      }
      return;
    }

    // Same-rank horizontal transition across columns: exit inner side border, enter opposite side border.
    const goingRight = to.cx >= from.cx;
    const x1 = Number((goingRight ? from.x + nodeW : from.x).toFixed(1));
    const y1 = Number(from.cy.toFixed(1));
    const x2 = Number((goingRight ? to.x - 2 : to.x + nodeW + 2).toFixed(1));
    const y2 = Number(to.cy.toFixed(1));
    const midX = Number(((x1 + x2) / 2).toFixed(1));
    parts.push(
      `<path d="M ${x1} ${y1} C ${midX} ${y1} ${midX} ${y2} ${x2} ${y2}" fill="none" class="${cls}" marker-end="url(#${arrowId})" />`
    );
    if (labelText) {
      parts.push(`<text x="${midX}" y="${y1 - 8}" text-anchor="middle" class="edge-label">${escapeHtml(labelText)}</text>`);
    }
  });

  // Nodes rendered above edges with 3px top semantic rails and explicit text badges.
  for (const node of nodes) {
    const pos = positions.get(node.id);
    if (!pos) {
      continue;
    }
    const change = CHANGE_BADGE_LABELS[node.change] ? node.change : 'unchanged';
    const badgeLabel = CHANGE_BADGE_LABELS[change];
    const displayLabel = fitSvgLabel(node.label, 26);

    parts.push(`<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="10" class="node node-${change}" />`);
    // 3px top semantic rail across the node card.
    parts.push(`<rect x="${pos.x + 1}" y="${pos.y + 1}" width="${nodeW - 2}" height="3" rx="1.5" class="node-rail node-rail-${change}" />`);
    // Explicit text badge (never rely on color alone).
    parts.push(`<text x="${pos.x + 12}" y="${pos.y + 22}" class="node-badge node-badge-${change}">${escapeHtml(badgeLabel)}</text>`);
    if (node.basis === 'inferred') {
      parts.push(`<text x="${pos.x + nodeW - 12}" y="${pos.y + 22}" text-anchor="end" class="node-meta">Inferred</text>`);
    }
    parts.push(`<text x="${pos.x + 12}" y="${pos.y + 46}" class="node-label">${escapeHtml(displayLabel)}</text>`);
  }

  parts.push('</svg>', '</div>');
  return parts.join('\n');
}

function renderSequenceSvg(component) {
  const { nodes, edges } = component;
  const colWidth = 196;
  const nodeW = 166;
  const nodeH = 56;
  const width = Math.max(460, nodes.length * colWidth + 48);
  const rowHeight = 52;
  const height = Math.max(200, 108 + edges.length * rowHeight + 36);
  const xByNode = new Map();

  const parts = [
    '<div class="diagram-scroll" tabindex="0" role="region" aria-label="PR sequence diagram">',
    `<svg role="img" aria-labelledby="diagram-title-0 diagram-desc-0" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" class="diagram-svg">`,
    '<title id="diagram-title-0">PR sequence diagram</title>',
    `<desc id="diagram-desc-0">${escapeHtml(`${nodes.length} verified participants and ${edges.length} verified interactions.`)}</desc>`,
    '<defs><marker id="arrow-0" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--connector)" /></marker></defs>',
  ];

  nodes.forEach((node, idx) => {
    const cx = 24 + idx * colWidth + colWidth / 2;
    const x = cx - nodeW / 2;
    const change = CHANGE_BADGE_LABELS[node.change] ? node.change : 'unchanged';
    xByNode.set(node.id, cx);
    parts.push(`<line x1="${cx}" y1="${16 + nodeH}" x2="${cx}" y2="${height - 20}" class="lifeline" />`);
    parts.push(`<rect x="${x}" y="16" width="${nodeW}" height="${nodeH}" rx="10" class="node node-${change}" />`);
    parts.push(`<rect x="${x + 1}" y="17" width="${nodeW - 2}" height="3" rx="1.5" class="node-rail node-rail-${change}" />`);
    parts.push(`<text x="${x + 10}" y="35" class="node-badge node-badge-${change}">${escapeHtml(CHANGE_BADGE_LABELS[change])}</text>`);
    parts.push(`<text x="${x + 10}" y="56" class="node-label">${escapeHtml(fitSvgLabel(node.label, 22))}</text>`);
  });

  edges.forEach((edge, idx) => {
    const x1 = xByNode.get(edge.from);
    const x2 = xByNode.get(edge.to);
    if (x1 === undefined || x2 === undefined) {
      return;
    }
    const y = 104 + idx * rowHeight;
    const cls = edge.basis === 'inferred' ? 'edge edge-inferred' : 'edge';
    const stepText = `${idx + 1}. ${edge.label ? fitSvgLabel(edge.label, 28) : 'calls'}`;
    if (edge.from === edge.to) {
      parts.push(
        `<path d="M ${x1} ${y} C ${x1 + 46} ${y} ${x1 + 46} ${y + 20} ${x1 + 2} ${y + 20}" fill="none" class="${cls}" marker-end="url(#arrow-0)" />`
      );
      parts.push(`<text x="${x1 + 24}" y="${y - 6}" text-anchor="middle" class="edge-label">${escapeHtml(stepText)}</text>`);
    } else {
      const targetX = x2 > x1 ? x2 - 2 : x2 + 2;
      const midX = (x1 + targetX) / 2;
      parts.push(
        `<path d="M ${x1} ${y} C ${midX} ${y} ${midX} ${y} ${targetX} ${y}" fill="none" class="${cls}" marker-end="url(#arrow-0)" />`
      );
      parts.push(`<text x="${midX}" y="${y - 6}" text-anchor="middle" class="edge-label">${escapeHtml(stepText)}</text>`);
    }
  });

  parts.push('</svg>', '</div>');
  return parts.join('\n');
}

function renderSourcesHtml(repository, sources, pathMap = null) {
  return (sources ?? [])
    .map((source) => {
      const range = source.startLine === source.endLine ? `L${source.startLine}` : `L${source.startLine}-L${source.endLine}`;
      const displayPath = pathMap?.get(source.path) ?? source.path;
      const label = `${displayPath}:${range}`;
      const url = buildPinnedSourceUrl(repository, source);
      return url
        ? `<a class="cite-chip" href="${escapeHtml(url)}" rel="noopener noreferrer"><code>${escapeHtml(label)}</code></a>`
        : `<code class="cite-chip">${escapeHtml(label)}</code>`;
    })
    .join(' ');
}

function renderClaimListHtml(repository, claims, { ordered = false, pathMap = null } = {}) {
  if (!claims || claims.length === 0) {
    return '';
  }
  const tag = ordered ? 'ol' : 'ul';
  const items = claims.map((claim) => {
    const badge = claim.basis === 'inferred' ? ' <span class="badge badge-inferred">Inferred</span>' : '';
    return `<li>${escapeHtml(claim.text)}${badge} <span class="cites">${renderSourcesHtml(repository, claim.sources, pathMap)}</span></li>`;
  });
  return `<${tag}>${items.join('')}</${tag}>`;
}

function renderDiagramTextEquivalentHtml(repository, components, pathMap) {
  const items = [];
  for (const comp of components) {
    const nodeLabelById = new Map(comp.nodes.map((n) => [n.id, n.label]));
    for (const edge of comp.edges) {
      const fromLabel = nodeLabelById.get(edge.from) ?? edge.from;
      const toLabel = nodeLabelById.get(edge.to) ?? edge.to;
      const detail = edge.label ? `: ${escapeHtml(edge.label)}` : '';
      const badge = edge.basis === 'inferred' ? ' <span class="badge badge-inferred">Inferred</span>' : '';
      const cites = renderSourcesHtml(repository, edge.sources, pathMap);
      items.push(
        `<li><strong>${escapeHtml(fromLabel)}</strong> ${UNICODE_ARROW} <strong>${escapeHtml(toLabel)}</strong>${detail}${badge}${cites ? ` <span class="cites">${cites}</span>` : ''}</li>`
      );
    }
  }
  return items.length > 0 ? `<ol>${items.join('')}</ol>` : '';
}

function renderOtherChangedNodesHtml(repository, nodes, pathMap) {
  if (!nodes || nodes.length === 0) {
    return '';
  }
  const cards = nodes.map((node) => {
    const change = CHANGE_BADGE_LABELS[node.change] ? node.change : 'modified';
    const badge = `<span class="badge badge-${change}">${escapeHtml(CHANGE_BADGE_LABELS[change])}</span>`;
    const inferredBadge = node.basis === 'inferred' ? ' <span class="badge badge-inferred">Inferred</span>' : '';
    const cites = renderSourcesHtml(repository, node.sources, pathMap);
    return `<li class="area-card rail-left-${change}"><strong>${escapeHtml(node.label)}</strong> ${badge}${inferredBadge} <span class="cites">${cites}</span></li>`;
  });
  return `<h3>Other changed areas</h3><ul class="area-list">${cards.join('')}</ul>`;
}

function collectCitedPathsForHtml(result, normalizedDiagram) {
  const paths = [];
  const addSources = (sources) => {
    for (const s of sources ?? []) {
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
  for (const comp of normalizedDiagram?.components ?? []) {
    for (const node of comp.nodes) {
      addSources(node.sources);
    }
    for (const edge of comp.edges) {
      addSources(edge.sources);
    }
  }
  for (const node of normalizedDiagram?.otherChangedNodes ?? []) {
    addSources(node.sources);
  }
  return paths;
}

function renderStyles() {
  return `<style>
:root {
  color-scheme: light dark;
  --bg: #f6f8fa;
  --card: #ffffff;
  --border: #d0d7de;
  --text: #1f2328;
  --muted: #59636e;
  --accent: #0969da;
  --added: #1a7f37;
  --removed: #cf222e;
  --connector: #656d76;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117;
    --card: #161b22;
    --border: #30363d;
    --text: #e6edf3;
    --muted: #9da7b3;
    --accent: #58a6ff;
    --added: #3fb950;
    --removed: #f85149;
    --connector: #8b949e;
  }
}
* { box-sizing: border-box; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  font-size: 15px;
  line-height: 1.5;
  background: var(--bg);
  color: var(--text);
  margin: 0 auto;
  max-width: 1020px;
  padding: 28px 20px 56px;
}
h1 { font-size: 1.6rem; margin: 0 0 6px; letter-spacing: -0.01em; }
h2 { font-size: 1.15rem; margin: 0 0 12px; }
h3 { font-size: 1rem; margin: 16px 0 8px; }
header, section, details { margin-bottom: 20px; }
.meta { color: var(--muted); font-size: 0.9rem; margin: 0; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 20px;
}
.card-accent { border-left: 3px solid var(--accent); }
.banner {
  background: var(--card);
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  padding: 14px 18px;
}
.rail-left-added { border-left: 3px solid var(--added); }
.rail-left-modified { border-left: 3px solid var(--accent); }
.rail-left-removed { border-left: 3px solid var(--removed); }
.rail-left-unchanged { border-left: 3px solid var(--border); }
details {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 18px;
}
summary { cursor: pointer; font-weight: 600; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th, td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; vertical-align: top; }
th { background: var(--bg); font-weight: 600; }
ul, ol { margin: 8px 0 0; padding-left: 20px; }
li { margin-bottom: 6px; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.87em; }
pre {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  overflow-x: auto;
}
.badge {
  display: inline-block;
  font-size: 0.76em;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  vertical-align: middle;
}
.badge-added { color: var(--added); border-color: var(--added); }
.badge-modified { color: var(--accent); border-color: var(--accent); }
.badge-removed { color: var(--removed); border-color: var(--removed); }
.badge-unchanged { color: var(--muted); border-color: var(--border); }
.badge-inferred { color: var(--muted); border-style: dashed; }
.cites { color: var(--muted); font-size: 0.88em; }
.cite-chip { color: var(--accent); text-decoration: none; }
.cite-chip:hover { text-decoration: underline; }
.legend { color: var(--muted); font-size: 0.86rem; margin: 0 0 10px; }
.diagram-scroll {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--card);
  padding: 8px;
  margin-bottom: 12px;
}
.diagram-scroll:focus { outline: 2px solid var(--accent); outline-offset: 2px; }
.diagram-svg { display: block; max-width: 100%; height: auto; color: var(--text); }
.lane-box { fill: var(--bg); stroke: var(--border); stroke-dasharray: 4 3; }
.lane-label { fill: var(--muted); font-size: 12px; font-weight: 600; }
.node { fill: var(--card); stroke: var(--border); stroke-width: 1.25; }
.node-rail-added { fill: var(--added); }
.node-rail-modified { fill: var(--accent); }
.node-rail-removed { fill: var(--removed); }
.node-rail-unchanged { fill: var(--border); }
.node-badge { font-size: 10.5px; font-weight: 700; letter-spacing: 0.02em; }
.node-badge-added { fill: var(--added); }
.node-badge-modified { fill: var(--accent); }
.node-badge-removed { fill: var(--removed); }
.node-badge-unchanged { fill: var(--muted); }
.node-meta { fill: var(--muted); font-size: 10.5px; font-style: italic; }
.node-label { fill: var(--text); font-size: 12.5px; font-weight: 600; }
.edge { fill: none; stroke: var(--connector); stroke-width: 1.6; }
.edge-inferred { stroke-dasharray: 5 4; }
.edge-label { fill: var(--muted); font-size: 11px; }
.lifeline { stroke: var(--border); stroke-dasharray: 4 4; }
.area-list { list-style: none; padding-left: 0; }
.area-card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 14px;
  margin-bottom: 8px;
}
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
</style>`;
}

/**
 * Render a deterministic, self-contained, script-free offline `index.html`.
 * Defaults `includeSourceWindows` to `false` so public repo artifacts never embed
 * raw diffs, source windows, or request/response payloads.
 */
export function renderExplainerHtml({
  mode,
  reason = null,
  request = null,
  result = null,
  repository,
  pr,
  runId = null,
  includeSourceWindows = false,
  evidenceSummary = null,
  maxBytes = MAX_HTML_BYTES,
}) {
  const resolvedRepo = repository ?? request?.repository;
  const resolvedPr = pr ?? request?.pr;
  const files = Array.isArray(evidenceSummary?.files)
    ? evidenceSummary.files
    : Array.isArray(request?.evidence?.files)
      ? request.evidence.files
      : [];
  const omissions = evidenceSummary?.omissions ?? request?.evidence?.omissions ?? [];
  const stats = evidenceSummary ?? {
    additions: files.reduce((sum, f) => sum + (f.additions ?? 0), 0),
    binaryFiles: files.filter((f) => f.binary).length,
    deletions: files.reduce((sum, f) => sum + (f.deletions ?? 0), 0),
    filesChanged: files.length,
    sourceWindowsTruncated: Boolean(request?.evidence?.sourceWindowsTruncated),
  };

  const title = `PR Review Helper — PR #${resolvedPr.number} (${resolvedRepo.owner}/${resolvedRepo.name})`;
  const head = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">`,
    `<title>${escapeHtml(title)}</title>`,
    renderStyles(),
    '</head>',
    '<body>',
  ].join('\n');

  const mergeBaseHtml =
    resolvedPr.comparisonBaseSha && resolvedPr.comparisonBaseSha !== resolvedPr.baseSha
      ? ` (merge-base <code>${escapeHtml(resolvedPr.comparisonBaseSha.slice(0, 7))}</code>)`
      : '';
  const fileLabel = stats.filesChanged === 1 ? '1 file' : `${stats.filesChanged} files`;
  const binaryHtml = stats.binaryFiles > 0 ? ` · ${stats.binaryFiles} binary` : '';
  const runHtml = runId ? ` · Run <code>${escapeHtml(String(runId))}</code>` : '';
  const headerSection = [
    '<header>',
    '<h1>PR Review Helper</h1>',
    `<p class="meta"><strong>${escapeHtml(`${resolvedRepo.owner}/${resolvedRepo.name}`)}</strong> #${escapeHtml(String(resolvedPr.number))} · Snapshot: <code>${escapeHtml(resolvedPr.baseSha.slice(0, 7))}</code> ${UNICODE_ARROW} <code>${escapeHtml(resolvedPr.headSha.slice(0, 7))}</code>${mergeBaseHtml} · ${fileLabel} · +${stats.additions} / ${UNICODE_MINUS}${stats.deletions}${binaryHtml}${runHtml}</p>`,
    '</header>',
  ].join('\n');

  const coreParts = [head, headerSection];
  const optionalParts = [];

  if (mode !== 'live' || !result) {
    coreParts.push(
      `<section class="banner"><strong>${escapeHtml(FALLBACK_BANNER)}</strong> (reason: <code>${escapeHtml(formatPublicFallbackReason(reason ?? 'otto_unavailable'))}</code>)</section>`,
      '<section class="card"><h2>Verified Git Summary</h2><table><tbody>',
      `<tr><th>Files changed</th><td>${stats.filesChanged}</td></tr>`,
      `<tr><th>Binary files</th><td>${stats.binaryFiles}</td></tr>`,
      `<tr><th>Additions</th><td>+${stats.additions}</td></tr>`,
      `<tr><th>Deletions</th><td>${UNICODE_MINUS}${stats.deletions}</td></tr>`,
      `<tr><th>Omissions</th><td>${omissions.length}</td></tr>`,
      '</tbody></table></section>'
    );
  } else {
    const normalizedDiagram = normalizeDiagramForPreview(result.diagram);
    const pathMap = buildCitationShortPathMap(collectCitedPathsForHtml(result, normalizedDiagram));

    coreParts.push(
      `<section class="card card-accent"><h2>Overview</h2>${renderClaimListHtml(resolvedRepo, result.overview, { pathMap })}</section>`
    );

    if (normalizedDiagram) {
      const renderableComponents = normalizedDiagram.components.filter((c) => c.renderable);
      const renderedNodeIds = new Set(renderableComponents.flatMap((c) => c.nodes.map((n) => n.id)));
      const isolatedChangedNodes = normalizedDiagram.components
        .flatMap((c) => c.nodes)
        .filter((n) => n.change !== 'unchanged' && !renderedNodeIds.has(n.id));

      if (renderableComponents.length > 0 || isolatedChangedNodes.length > 0) {
        const archParts = ['<section><h2>Architecture &amp; Flow</h2>'];
        if (renderableComponents.length > 0) {
          archParts.push(
            '<p class="legend">Solid = observed · dashed = inferred · top rail &amp; badge = Added / Modified / Removed / Unchanged</p>'
          );
          if (normalizedDiagram.kind === 'sequence') {
            archParts.push(renderSequenceSvg(renderableComponents[0]));
          } else {
            renderableComponents.forEach((comp, idx) => {
              archParts.push(renderFlowchartComponentSvg(comp, idx));
            });
          }
          const textEquivHtml = renderDiagramTextEquivalentHtml(resolvedRepo, renderableComponents, pathMap);
          if (textEquivHtml) {
            archParts.push(`<div class="sr-only"><h3>Diagram text equivalent</h3>${textEquivHtml}</div>`);
          }
        }
        if (isolatedChangedNodes.length > 0) {
          archParts.push(renderOtherChangedNodesHtml(resolvedRepo, isolatedChangedNodes, pathMap));
        }
        archParts.push('</section>');
        optionalParts.push(archParts.join('\n'));
      }
    }

    if (result.beforeAfter.length > 0) {
      const rows = result.beforeAfter
        .map((pair) => {
          const beforeHtml = pair.before
            ? `${escapeHtml(pair.before.text)} <span class="cites">${renderSourcesHtml(resolvedRepo, pair.before.sources, pathMap)}</span>`
            : `<em>${escapeHtml(NOT_ESTABLISHED_TEXT)}</em>`;
          const afterHtml = pair.after
            ? `${escapeHtml(pair.after.text)} <span class="cites">${renderSourcesHtml(resolvedRepo, pair.after.sources, pathMap)}</span>`
            : `<em>${escapeHtml(NOT_ESTABLISHED_TEXT)}</em>`;
          return `<tr><td>${beforeHtml}</td><td>${afterHtml}</td></tr>`;
        })
        .join('');
      optionalParts.push(
        `<section class="card"><h2>Before &amp; After</h2><table><thead><tr><th>Before</th><th>After</th></tr></thead><tbody>${rows}</tbody></table></section>`
      );
    }

    if (result.reviewCheckpoints.length > 0) {
      optionalParts.push(
        `<section class="card card-accent"><h2>Review Checkpoints</h2>${renderClaimListHtml(resolvedRepo, result.reviewCheckpoints, { ordered: true, pathMap })}</section>`
      );
    }

    const renderableComponents = normalizedDiagram?.components.filter((c) => c.renderable) ?? [];
    const walkthroughEquivHtml =
      renderableComponents.length > 0 ? renderDiagramTextEquivalentHtml(resolvedRepo, renderableComponents, pathMap) : '';
    if (result.walkthrough.length > 0 || walkthroughEquivHtml) {
      const wtParts = ['<details><summary>Walkthrough</summary>'];
      if (result.walkthrough.length > 0) {
        wtParts.push(renderClaimListHtml(resolvedRepo, result.walkthrough, { pathMap }));
      }
      if (walkthroughEquivHtml) {
        wtParts.push(`<h3>Diagram text equivalent</h3>${walkthroughEquivHtml}`);
      }
      wtParts.push('</details>');
      optionalParts.push(wtParts.join('\n'));
    }

    if (result.testingNotes.length > 0) {
      optionalParts.push(
        `<details><summary>Testing Notes</summary>${renderClaimListHtml(resolvedRepo, result.testingNotes, { pathMap })}</details>`
      );
    }
  }

  if (files.length > 0) {
    const fileRows = files
      .slice(0, 200)
      .map((f) => {
        const statusLabel = STATUS_LABELS[f.status] ?? f.status;
        const pathHtml = f.previousPath
          ? `<code>${escapeHtml(f.previousPath)}</code> ${UNICODE_ARROW} <code>${escapeHtml(f.path)}</code>`
          : `<code>${escapeHtml(f.path)}</code>`;
        const diffHtml = f.binary ? 'binary' : `+${f.additions ?? 0} / ${UNICODE_MINUS}${f.deletions ?? 0}`;
        return `<tr><td>${escapeHtml(statusLabel)}</td><td>${pathHtml}</td><td>${diffHtml}</td></tr>`;
      })
      .join('');
    optionalParts.push(
      `<details><summary>Changed Files (${files.length})</summary><table><thead><tr><th>Status</th><th>Path</th><th>Diff</th></tr></thead><tbody>${fileRows}</tbody></table></details>`
    );
  }

  if (omissions.length > 0 || stats.sourceWindowsTruncated) {
    const omItems = [];
    if (stats.sourceWindowsTruncated) {
      omItems.push('<li>Source windows were truncated to stay within the request budget.</li>');
    }
    for (const o of omissions.slice(0, 100)) {
      omItems.push(`<li><code>${escapeHtml(o.path)}</code> — ${escapeHtml(o.reason)}</li>`);
    }
    optionalParts.push(`<details><summary>Coverage &amp; Omissions</summary><ul>${omItems.join('')}</ul></details>`);
  }

  // Only include bounded verified source windows when explicitly opted in (disabled by default for public repos).
  if (includeSourceWindows && Array.isArray(request?.evidence?.sourceWindows) && request.evidence.sourceWindows.length > 0) {
    const winBlocks = request.evidence.sourceWindows
      .map((w) => {
        const snippet = w.lines.map((line, i) => `${w.startLine + i}: ${line}`).join('\n');
        return `<details><summary><code>${escapeHtml(w.path)}:${w.startLine}-${w.endLine}</code> (${escapeHtml(w.commitSha.slice(0, 7))})</summary><pre>${escapeHtml(snippet)}</pre></details>`;
      })
      .join('\n');
    optionalParts.push(
      `<details><summary>Verified Source Windows (${request.evidence.sourceWindows.length})</summary>${winBlocks}</details>`
    );
  }

  const footer = '\n</body>\n</html>\n';
  let body = coreParts.join('\n');
  for (const section of optionalParts) {
    const candidate = `${body}\n${section}${footer}`;
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      body = `${body}\n${section}`;
    }
  }

  const finalHtml = `${body}${footer}`;
  if (Buffer.byteLength(finalHtml, 'utf8') <= maxBytes) {
    return finalHtml;
  }

  // Fallback minimal valid HTML if core alone somehow exceeded maxBytes.
  const styledFallback = `${head}\n${headerSection}\n<section class="banner">${escapeHtml(FALLBACK_BANNER)} (HTML size cap reached)</section>${footer}`;
  if (Buffer.byteLength(styledFallback, 'utf8') <= maxBytes) {
    return styledFallback;
  }

  // Ultra-compact valid HTML shell (still CSP-locked, no inline scripts) if even styledFallback exceeds a tight cap.
  const compactPrefix = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><title>PR Review Helper</title></head><body><p>`;
  const compactSuffix = '</p></body></html>\n';
  const compactMessage = `${escapeHtml(FALLBACK_BANNER)} (HTML size cap reached)`;
  const compactBudget = Math.max(0, maxBytes - Buffer.byteLength(compactPrefix, 'utf8') - Buffer.byteLength(compactSuffix, 'utf8'));
  const msgBuf = Buffer.from(compactMessage, 'utf8');
  let cut = Math.min(msgBuf.length, compactBudget);
  while (cut > 0 && (msgBuf[cut] & 0xc0) === 0x80) {
    cut -= 1;
  }
  const safeMsg = msgBuf
    .subarray(0, cut)
    .toString('utf8')
    .replace(/&[a-zA-Z0-9#]*$/, '');
  return `${compactPrefix}${safeMsg}${compactSuffix}`;
}
