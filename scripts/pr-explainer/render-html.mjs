/**
 * Zero-dependency, script-free, accessible offline HTML explainer generator.
 *
 * Security & accessibility invariants:
 * - Strict CSP: `default-src 'none'; style-src 'unsafe-inline'; img-src data:;`
 * - Zero `<script>` tags, zero inline `on*=` handlers, zero external fonts/CDNs/network loads.
 * - Inline SVG diagram with accessible `<title>`, `<desc>`, and screen-reader text equivalent.
 * - Native `<details>` walkthrough and light/dark CSS via `prefers-color-scheme`.
 * - `includeSourceWindows` defaults to `false` for public-repo safety (no raw diffs,
 *   no source windows, and no request/response payloads in public HTML artifacts).
 * - Hard-capped at 500 KiB (512,000 UTF-8 bytes) with valid closing `</html>`.
 */

import { buildPinnedSourceUrl, FALLBACK_BANNER, NOT_ESTABLISHED_TEXT } from './render-comment.mjs';

export const MAX_HTML_BYTES = 512000;
export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clipEdgeToNodeBorders(from, to, nodeW, nodeH, targetPad = 2) {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) {
    return null;
  }
  const ux = dx / dist;
  const uy = dy / dist;
  const hw = nodeW / 2;
  const hh = nodeH / 2;

  const tFrom = Math.min(
    Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Number.POSITIVE_INFINITY,
    Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Number.POSITIVE_INFINITY
  );
  const tTo = Math.min(
    Math.abs(ux) > 1e-6 ? (hw + targetPad) / Math.abs(ux) : Number.POSITIVE_INFINITY,
    Math.abs(uy) > 1e-6 ? (hh + targetPad) / Math.abs(uy) : Number.POSITIVE_INFINITY
  );

  const x1 = Number((from.cx + ux * Math.min(tFrom, dist * 0.45)).toFixed(1));
  const y1 = Number((from.cy + uy * Math.min(tFrom, dist * 0.45)).toFixed(1));
  const x2 = Number((to.cx - ux * Math.min(tTo, dist * 0.45)).toFixed(1));
  const y2 = Number((to.cy - uy * Math.min(tTo, dist * 0.45)).toFixed(1));
  return { x1, x2, y1, y2 };
}

function renderInlineSvg(diagram) {
  if (!diagram || !Array.isArray(diagram.nodes) || diagram.nodes.length === 0) {
    return '';
  }

  const titleText = diagram.kind === 'sequence' ? 'PR sequence diagram' : 'PR architecture flowchart';
  const descText = `${diagram.nodes.length} verified components and ${diagram.edges.length} verified relationships.`;

  if (diagram.kind === 'sequence') {
    const colWidth = 180;
    const width = Math.max(420, diagram.nodes.length * colWidth + 40);
    const rowHeight = 52;
    const height = Math.max(180, 100 + diagram.edges.length * rowHeight + 40);
    const xByNode = new Map();

    const parts = [
      `<svg role="img" aria-labelledby="diagram-title diagram-desc" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" class="diagram-svg">`,
      `<title id="diagram-title">${escapeHtml(titleText)}</title>`,
      `<desc id="diagram-desc">${escapeHtml(descText)}</desc>`,
      '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>',
    ];

    diagram.nodes.forEach((node, idx) => {
      const cx = 20 + idx * colWidth + colWidth / 2;
      xByNode.set(node.id, cx);
      parts.push(`<line x1="${cx}" y1="62" x2="${cx}" y2="${height - 20}" class="lifeline" />`);
      parts.push(`<rect x="${cx - 75}" y="16" width="150" height="44" rx="8" class="node node-${escapeHtml(node.change)}" />`);
      parts.push(`<text x="${cx}" y="42" text-anchor="middle" class="node-label">${escapeHtml(node.label.slice(0, 26))}</text>`);
    });

    diagram.edges.forEach((edge, idx) => {
      const x1 = xByNode.get(edge.from);
      const x2 = xByNode.get(edge.to);
      if (x1 === undefined || x2 === undefined) {
        return;
      }
      const y = 94 + idx * rowHeight;
      const cls = edge.basis === 'inferred' ? 'edge edge-inferred' : 'edge';
      if (edge.from === edge.to) {
        parts.push(
          `<path d="M ${x1} ${y} C ${x1 + 42} ${y} ${x1 + 42} ${y + 20} ${x1 + 2} ${y + 20}" fill="none" class="${cls}" marker-end="url(#arrow)" />`
        );
        if (edge.label) {
          parts.push(
            `<text x="${x1 + 22}" y="${y - 6}" text-anchor="middle" class="edge-label">${escapeHtml(edge.label.slice(0, 32))}</text>`
          );
        }
      } else {
        parts.push(`<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="${cls}" marker-end="url(#arrow)" />`);
        const midX = (x1 + x2) / 2;
        if (edge.label) {
          parts.push(
            `<text x="${midX}" y="${y - 6}" text-anchor="middle" class="edge-label">${escapeHtml(edge.label.slice(0, 32))}</text>`
          );
        }
      }
    });

    parts.push('</svg>');
    return parts.join('\n');
  }

  // Flowchart layout: group by lane into deterministic rows/columns.
  const groups = [];
  const lanes = Array.isArray(diagram.lanes) ? diagram.lanes : [];
  for (const lane of lanes) {
    const laneNodes = diagram.nodes.filter((n) => n.laneId === lane.id);
    if (laneNodes.length > 0) {
      groups.push({ label: lane.label, nodes: laneNodes });
    }
  }
  const ungrouped = diagram.nodes.filter((n) => n.laneId === null);
  if (ungrouped.length > 0) {
    groups.push({ label: null, nodes: ungrouped });
  }

  const nodeW = 190;
  const nodeH = 54;
  const gapX = 48;
  const gapY = 34;
  const padX = 28;
  const padY = 24;
  const maxCols = Math.max(1, ...groups.map((g) => g.nodes.length));
  const width = Math.max(460, padX * 2 + maxCols * nodeW + Math.max(0, maxCols - 1) * gapX);

  const positions = new Map();
  const laneBoxes = [];
  let cursorY = padY;

  for (const group of groups) {
    const topY = cursorY;
    const headerOffset = group.label ? 28 : 10;
    group.nodes.forEach((node, colIdx) => {
      const x = padX + colIdx * (nodeW + gapX);
      const y = topY + headerOffset;
      positions.set(node.id, { cx: x + nodeW / 2, cy: y + nodeH / 2, x, y });
    });
    const boxHeight = headerOffset + nodeH + 16;
    if (group.label) {
      laneBoxes.push({ height: boxHeight, label: group.label, width: width - padX * 2 + 16, x: padX - 8, y: topY });
    }
    cursorY = topY + boxHeight + gapY;
  }

  const height = Math.max(180, cursorY);
  const parts = [
    `<svg role="img" aria-labelledby="diagram-title diagram-desc" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" class="diagram-svg">`,
    `<title id="diagram-title">${escapeHtml(titleText)}</title>`,
    `<desc id="diagram-desc">${escapeHtml(descText)}</desc>`,
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>',
  ];

  for (const box of laneBoxes) {
    parts.push(`<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="10" class="lane-box" />`);
    parts.push(`<text x="${box.x + 12}" y="${box.y + 19}" class="lane-label">${escapeHtml(box.label)}</text>`);
  }

  for (const edge of diagram.edges) {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) {
      continue;
    }
    const cls = edge.basis === 'inferred' ? 'edge edge-inferred' : 'edge';
    if (edge.from === edge.to) {
      // Render a clean self-loop exiting and re-entering the right node border outside the fill.
      const sx = from.x + nodeW;
      const sy = from.cy - 10;
      const ex = from.x + nodeW + 2;
      const ey = from.cy + 10;
      const cx1 = from.x + nodeW + 26;
      const cy1 = from.cy - 22;
      const cx2 = from.x + nodeW + 26;
      const cy2 = from.cy + 22;
      parts.push(
        `<path d="M ${sx} ${sy} C ${cx1} ${cy1} ${cx2} ${cy2} ${ex} ${ey}" fill="none" class="${cls}" marker-end="url(#arrow)" />`
      );
      if (edge.label) {
        parts.push(
          `<text x="${from.x + nodeW + 10}" y="${from.cy - 18}" text-anchor="middle" class="edge-label">${escapeHtml(edge.label.slice(0, 32))}</text>`
        );
      }
      continue;
    }
    const clipped = clipEdgeToNodeBorders(from, to, nodeW, nodeH, 2);
    if (!clipped) {
      continue;
    }
    parts.push(
      `<line x1="${clipped.x1}" y1="${clipped.y1}" x2="${clipped.x2}" y2="${clipped.y2}" class="${cls}" marker-end="url(#arrow)" />`
    );
    if (edge.label) {
      parts.push(
        `<text x="${Number(((clipped.x1 + clipped.x2) / 2).toFixed(1))}" y="${Number(((clipped.y1 + clipped.y2) / 2 - 6).toFixed(1))}" text-anchor="middle" class="edge-label">${escapeHtml(edge.label.slice(0, 32))}</text>`
      );
    }
  }

  for (const node of diagram.nodes) {
    const pos = positions.get(node.id);
    if (!pos) {
      continue;
    }
    parts.push(`<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="8" class="node node-${escapeHtml(node.change)}" />`);
    parts.push(
      `<text x="${pos.cx}" y="${pos.cy + 4}" text-anchor="middle" class="node-label">${escapeHtml(node.label.slice(0, 28))}</text>`
    );
  }

  parts.push('</svg>');
  return parts.join('\n');
}

function renderSourcesHtml(repository, sources) {
  return sources
    .map((source) => {
      const range = source.startLine === source.endLine ? `L${source.startLine}` : `L${source.startLine}-L${source.endLine}`;
      const label = `${source.path}:${range}`;
      const url = buildPinnedSourceUrl(repository, source);
      return url ? `<a href="${escapeHtml(url)}" rel="noopener noreferrer">${escapeHtml(label)}</a>` : `<code>${escapeHtml(label)}</code>`;
    })
    .join(', ');
}

function renderClaimListHtml(repository, claims) {
  if (!claims || claims.length === 0) {
    return '';
  }
  const items = claims.map((claim) => {
    const badge = claim.basis === 'inferred' ? ' <span class="badge inferred">inferred</span>' : '';
    return `<li>${escapeHtml(claim.text)}${badge} <span class="cites">(${renderSourcesHtml(repository, claim.sources)})</span></li>`;
  });
  return `<ul>${items.join('')}</ul>`;
}

function renderStyles() {
  return `<style>
:root { color-scheme: light dark; --bg: #ffffff; --surface: #f6f8fa; --fg: #1f2328; --muted: #59636e; --border: #d0d7de; --accent: #0969da; --added-bg: #dafbe1; --added-bd: #1a7f37; --mod-bg: #ddf4ff; --mod-bd: #0969da; --rem-bg: #ffebe9; --rem-bd: #cf222e; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --surface: #161b22; --fg: #e6edf3; --muted: #8b949e; --border: #30363d; --accent: #58a6ff; --added-bg: #12261e; --added-bd: #3fb950; --mod-bg: #122136; --mod-bd: #58a6ff; --rem-bg: #2d1418; --rem-bd: #f85149; } }
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; background: var(--bg); color: var(--fg); margin: 0 auto; max-width: 980px; padding: 24px 20px 48px; line-height: 1.5; }
header, section, details { margin-bottom: 20px; }
.meta { color: var(--muted); font-size: 0.9rem; }
.banner { background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--accent); padding: 12px 16px; border-radius: 6px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th, td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; vertical-align: top; }
th { background: var(--surface); }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.88em; }
pre { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 10px; overflow-x: auto; }
.badge { display: inline-block; font-size: 0.78em; padding: 1px 6px; border-radius: 12px; border: 1px solid var(--border); }
.badge.inferred { background: var(--mod-bg); border-color: var(--mod-bd); }
.cites { color: var(--muted); font-size: 0.88em; }
.cites a { color: var(--accent); }
.diagram-svg { width: 100%; height: auto; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; color: var(--fg); }
.lane-box { fill: none; stroke: var(--border); stroke-dasharray: 4 3; }
.lane-label { fill: var(--muted); font-size: 12px; font-weight: 600; }
.node { stroke-width: 1.5; }
.node-added { fill: var(--added-bg); stroke: var(--added-bd); }
.node-modified { fill: var(--mod-bg); stroke: var(--mod-bd); }
.node-removed { fill: var(--rem-bg); stroke: var(--rem-bd); }
.node-unchanged { fill: var(--bg); stroke: var(--border); }
.node-label { fill: var(--fg); font-size: 12px; font-weight: 600; }
.edge { fill: none; stroke: currentColor; stroke-width: 1.5; }
.edge-inferred { stroke-dasharray: 5 4; }
.edge-label { fill: var(--muted); font-size: 11px; }
.lifeline { stroke: var(--border); stroke-dasharray: 4 4; }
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
  const files = request?.evidence?.files ?? [];
  const omissions = evidenceSummary?.omissions ?? request?.evidence?.omissions ?? [];
  const stats = evidenceSummary ?? {
    additions: files.reduce((sum, f) => sum + (f.additions ?? 0), 0),
    binaryFiles: files.filter((f) => f.binary).length,
    deletions: files.reduce((sum, f) => sum + (f.deletions ?? 0), 0),
    filesChanged: files.length,
  };

  const title = `PR #${resolvedPr.number} Explainer — ${resolvedRepo.owner}/${resolvedRepo.name}`;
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

  const headerSection = [
    '<header>',
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="meta">Comparison base <code>${escapeHtml(resolvedPr.comparisonBaseSha.slice(0, 12))}</code> &rarr; Head <code>${escapeHtml(resolvedPr.headSha.slice(0, 12))}</code> (target base <code>${escapeHtml(resolvedPr.baseSha.slice(0, 12))}</code>) · ${stats.filesChanged} files, +${stats.additions}/-${stats.deletions}${runId ? ` · Run ${escapeHtml(String(runId))}` : ''}</p>`,
    '</header>',
  ].join('\n');

  const coreParts = [head, headerSection];
  const optionalParts = [];

  if (mode !== 'live' || !result) {
    coreParts.push(
      `<section class="banner"><strong>${escapeHtml(FALLBACK_BANNER)}</strong> (reason: <code>${escapeHtml(reason ?? 'otto_unavailable')}</code>)</section>`,
      '<section class="card"><h2>Verified Git Summary</h2><table><tbody>',
      `<tr><th>Files changed</th><td>${stats.filesChanged}</td></tr>`,
      `<tr><th>Binary files</th><td>${stats.binaryFiles}</td></tr>`,
      `<tr><th>Additions</th><td>+${stats.additions}</td></tr>`,
      `<tr><th>Deletions</th><td>-${stats.deletions}</td></tr>`,
      `<tr><th>Omissions</th><td>${omissions.length}</td></tr>`,
      '</tbody></table></section>'
    );
  } else {
    coreParts.push(`<section class="card"><h2>Overview</h2>${renderClaimListHtml(resolvedRepo, result.overview)}</section>`);

    if (result.diagram) {
      const svg = renderInlineSvg(result.diagram);
      const nodeLabelById = new Map(result.diagram.nodes.map((n) => [n.id, n.label]));
      const textEquiv = result.diagram.edges
        .map((e) => {
          const fromLabel = nodeLabelById.get(e.from) ?? e.from;
          const toLabel = nodeLabelById.get(e.to) ?? e.to;
          return `<li>${escapeHtml(fromLabel)} &rarr; ${escapeHtml(toLabel)}${e.label ? `: ${escapeHtml(e.label)}` : ''} (${escapeHtml(e.basis)})</li>`;
        })
        .join('');
      optionalParts.push(
        `<section><h2>Architecture &amp; Flow</h2>${svg}<div class="sr-only"><h3>Diagram text equivalent</h3><ul>${textEquiv}</ul></div></section>`
      );
    }

    if (result.beforeAfter.length > 0) {
      const rows = result.beforeAfter
        .map((pair) => {
          const beforeHtml = pair.before
            ? `${escapeHtml(pair.before.text)} <span class="cites">(${renderSourcesHtml(resolvedRepo, pair.before.sources)})</span>`
            : `<em>${escapeHtml(NOT_ESTABLISHED_TEXT)}</em>`;
          const afterHtml = pair.after
            ? `${escapeHtml(pair.after.text)} <span class="cites">(${renderSourcesHtml(resolvedRepo, pair.after.sources)})</span>`
            : `<em>${escapeHtml(NOT_ESTABLISHED_TEXT)}</em>`;
          return `<tr><td>${beforeHtml}</td><td>${afterHtml}</td></tr>`;
        })
        .join('');
      optionalParts.push(
        `<section><h2>Before &amp; After</h2><table><thead><tr><th>Before</th><th>After</th></tr></thead><tbody>${rows}</tbody></table></section>`
      );
    }

    if (result.reviewCheckpoints.length > 0) {
      optionalParts.push(
        `<section class="card"><h2>Review Checkpoints</h2>${renderClaimListHtml(resolvedRepo, result.reviewCheckpoints)}</section>`
      );
    }

    if (result.walkthrough.length > 0) {
      optionalParts.push(
        `<details open><summary><strong>Walkthrough (${result.walkthrough.length})</strong></summary>${renderClaimListHtml(resolvedRepo, result.walkthrough)}</details>`
      );
    }

    if (result.testingNotes.length > 0) {
      optionalParts.push(
        `<details><summary><strong>Testing Notes (${result.testingNotes.length})</strong></summary>${renderClaimListHtml(resolvedRepo, result.testingNotes)}</details>`
      );
    }
  }

  if (files.length > 0) {
    const fileRows = files
      .slice(0, 200)
      .map(
        (f) =>
          `<tr><td><code>${escapeHtml(f.path)}</code></td><td>${escapeHtml(f.status)}</td><td>${f.binary ? 'binary' : `+${f.additions}/-${f.deletions}`}</td></tr>`
      )
      .join('');
    optionalParts.push(
      `<details><summary><strong>Changed Files (${files.length})</strong></summary><table><thead><tr><th>Path</th><th>Status</th><th>Delta</th></tr></thead><tbody>${fileRows}</tbody></table></details>`
    );
  }

  if (omissions.length > 0) {
    const omItems = omissions
      .slice(0, 100)
      .map((o) => `<li><code>${escapeHtml(o.path)}</code> — ${escapeHtml(o.reason)}</li>`)
      .join('');
    optionalParts.push(
      `<details><summary><strong>Coverage Limits &amp; Omissions (${omissions.length})</strong></summary><ul>${omItems}</ul></details>`
    );
  }

  // Only include bounded verified source windows when explicitly opted in (disabled by default for public repos).
  if (includeSourceWindows && Array.isArray(request?.evidence?.sourceWindows) && request.evidence.sourceWindows.length > 0) {
    const winBlocks = request.evidence.sourceWindows
      .map((w) => {
        const snippet = w.lines.map((line, i) => `${w.startLine + i}: ${line}`).join('\n');
        return `<details><summary><code>${escapeHtml(w.path)}:${w.startLine}-${w.endLine}</code> (${escapeHtml(w.commitSha.slice(0, 8))})</summary><pre>${escapeHtml(snippet)}</pre></details>`;
      })
      .join('\n');
    optionalParts.push(
      `<details><summary><strong>Verified Source Windows (${request.evidence.sourceWindows.length})</strong></summary>${winBlocks}</details>`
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
  const compactPrefix = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><title>PR Explainer</title></head><body><p>`;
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
