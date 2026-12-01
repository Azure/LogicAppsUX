/**
 * Deterministic GitHub sticky PR comment renderer and Mermaid compiler.
 *
 * Security & UX invariants:
 * - Compiles native GitHub Mermaid strictly from verified DiagramIR using generated
 *   safe IDs (`l0`.., `n0`..) and a conservative label alphabet — never emits LLM markup.
 * - First two lines are ALWAYS exact versioned marker + compact Sticky metadata JSON.
 * - Produces a 30-second reviewer layout: overview, Mermaid diagram, before/after
 *   (rendering missing sides as "Not established by the evidence."), review checkpoints,
 *   and collapsible walkthrough/testing details.
 * - Fallback mode explicitly renders "Evidence-only fallback — no Otto analysis" with
 *   verified Git counts and pinned SHAs only (no invented behavior or diagram).
 * - Hard-capped at 48 KiB (49,152 UTF-8 bytes) without breaking UTF-8 or Markdown fences.
 */

import { canonicalJson, isSafeRepoPath } from './request.mjs';
import { sanitizeText } from './verify.mjs';

export const COMMENT_MARKER = '<!-- pr-explainer:v1 -->';
export const META_PREFIX = '<!-- pr-explainer-meta: ';
export const META_SUFFIX = ' -->';
export const RENDERER_VERSION = 1;
export const MAX_COMMENT_BYTES = 49152;
export const FALLBACK_BANNER = 'Evidence-only fallback — no Otto analysis';
export const NOT_ESTABLISHED_TEXT = 'Not established by the evidence.';

const ALLOWED_HOSTS = new Set(['github.com', 'msft.ghe.com']);
const SHA40_REGEX = /^[0-9a-f]{40}$/;
export const RUN_ID_REGEX = /^[1-9][0-9]{0,19}$/;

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
 * Deterministically compile a verified DiagramIR into native GitHub Mermaid markup.
 * Generates fresh `n0`, `n1`, ... node IDs and `l0`, `l1`, ... lane IDs so model-supplied
 * identifiers never appear directly in Mermaid syntax.
 */
export function compileMermaid(diagram) {
  if (!diagram || typeof diagram !== 'object') {
    return null;
  }

  const nodeIdMap = new Map();
  diagram.nodes.forEach((node, index) => {
    nodeIdMap.set(node.id, `n${index}`);
  });

  if (diagram.kind === 'sequence') {
    const lines = ['sequenceDiagram'];
    for (const node of diagram.nodes) {
      const safeId = nodeIdMap.get(node.id);
      const suffix = node.change === 'unchanged' ? '' : ` [${node.change}]`;
      const label = sanitizeMermaidLabel(`${node.label}${suffix}`);
      lines.push(`  participant ${safeId} as ${label}`);
    }
    for (const edge of diagram.edges) {
      const fromId = nodeIdMap.get(edge.from);
      const toId = nodeIdMap.get(edge.to);
      if (!fromId || !toId) {
        continue;
      }
      const arrow = edge.basis === 'inferred' ? '-->>' : '->>';
      const rawLabel =
        edge.basis === 'inferred' && edge.label
          ? `${edge.label} inferred`
          : edge.label || (edge.basis === 'inferred' ? 'inferred' : 'calls');
      const label = sanitizeMermaidLabel(rawLabel);
      lines.push(`  ${fromId}${arrow}${toId}: ${label}`);
    }
    return lines.join('\n');
  }

  if (diagram.kind === 'flowchart') {
    const direction = diagram.direction === 'TB' ? 'TB' : 'LR';
    const lines = [`flowchart ${direction}`];
    const laneIdMap = new Map();
    const lanes = Array.isArray(diagram.lanes) ? diagram.lanes : [];
    lanes.forEach((lane, index) => {
      laneIdMap.set(lane.id, `l${index}`);
    });

    // Emit nodes grouped into declared lanes first, then ungrouped nodes.
    for (const lane of lanes) {
      const safeLaneId = laneIdMap.get(lane.id);
      const laneNodes = diagram.nodes.filter((n) => n.laneId === lane.id);
      if (laneNodes.length === 0) {
        continue;
      }
      lines.push(`  subgraph ${safeLaneId}["${sanitizeMermaidLabel(lane.label)}"]`);
      for (const node of laneNodes) {
        const safeId = nodeIdMap.get(node.id);
        const inferredTag = node.basis === 'inferred' ? ' - inferred' : '';
        lines.push(`    ${safeId}["${sanitizeMermaidLabel(`${node.label}${inferredTag}`)}"]`);
      }
      lines.push('  end');
    }

    for (const node of diagram.nodes) {
      if (node.laneId !== null) {
        continue;
      }
      const safeId = nodeIdMap.get(node.id);
      const inferredTag = node.basis === 'inferred' ? ' - inferred' : '';
      lines.push(`  ${safeId}["${sanitizeMermaidLabel(`${node.label}${inferredTag}`)}"]`);
    }

    for (const edge of diagram.edges) {
      const fromId = nodeIdMap.get(edge.from);
      const toId = nodeIdMap.get(edge.to);
      if (!fromId || !toId) {
        continue;
      }
      const arrow = edge.basis === 'inferred' ? '-.->' : '-->';
      const labelText = sanitizeMermaidLabel(edge.label, { allowEmpty: true });
      const taggedLabel = edge.basis === 'inferred' ? (labelText ? `${labelText} inferred` : 'inferred') : labelText;
      if (taggedLabel.length > 0) {
        lines.push(`  ${fromId} ${arrow}|"${taggedLabel}"| ${toId}`);
      } else {
        lines.push(`  ${fromId} ${arrow} ${toId}`);
      }
    }

    // Accessible high-contrast classes that remain legible in GitHub light and dark themes.
    const classesByChange = {
      added: [],
      modified: [],
      removed: [],
      unchanged: [],
    };
    for (const node of diagram.nodes) {
      classesByChange[node.change]?.push(nodeIdMap.get(node.id));
    }
    lines.push('  classDef added fill:#dafbe1,stroke:#1a7f37,color:#1f2328');
    lines.push('  classDef modified fill:#ddf4ff,stroke:#0969da,color:#1f2328');
    lines.push('  classDef removed fill:#ffebe9,stroke:#cf222e,color:#1f2328');
    lines.push('  classDef unchanged fill:#f6f8fa,stroke:#6e7781,color:#1f2328');
    for (const [change, ids] of Object.entries(classesByChange)) {
      if (ids.length > 0) {
        lines.push(`  class ${ids.join(',')} ${change}`);
      }
    }

    return lines.join('\n');
  }

  return null;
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

function formatSourceCitations(repository, sources) {
  const parts = [];
  for (const source of sources) {
    const lineRange = source.startLine === source.endLine ? `L${source.startLine}` : `L${source.startLine}-L${source.endLine}`;
    const safePathLabel = formatSafeMarkdownFilename(source.path);
    const label = `${safePathLabel}:${lineRange}`;
    const url = buildPinnedSourceUrl(repository, source);
    parts.push(url ? `[${label}](${url})` : label);
  }
  return parts.join(', ');
}

function formatClaimLine(repository, claim) {
  const basisBadge = claim.basis === 'inferred' ? ' *(inferred)*' : '';
  const cites = formatSourceCitations(repository, claim.sources);
  return `${escapeMarkdownProse(claim.text)}${basisBadge} (${cites})`;
}

/**
 * Format a claim for a GFM table cell: escapes all GFM metacharacters and pipes via
 * `escapeMarkdownProse(..., { tableCell: true })` while keeping `formatSourceCitations`
 * single-escaped (citation labels already escape `\` before `|` and link delimiters, and
 * URLs percent-encode both).
 */
function formatClaimTableCell(repository, claim) {
  const basisBadge = claim.basis === 'inferred' ? ' *(inferred)*' : '';
  const cites = formatSourceCitations(repository, claim.sources);
  return `${escapeMarkdownProse(claim.text, { tableCell: true })}${basisBadge} (${cites})`;
}

function shortSha(sha) {
  return typeof sha === 'string' ? sha.slice(0, 8) : '';
}

function summarizeEvidence(request, evidenceSummary) {
  if (evidenceSummary) {
    return evidenceSummary;
  }
  const files = request?.evidence?.files ?? [];
  const omissions = request?.evidence?.omissions ?? [];
  return {
    additions: files.reduce((sum, f) => sum + (f.additions ?? 0), 0),
    binaryFiles: files.filter((f) => f.binary).length,
    deletions: files.reduce((sum, f) => sum + (f.deletions ?? 0), 0),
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

/**
 * Strip the offline HTML workflow-run artifact link line from a rendered sticky comment
 * when artifact upload did not succeed, preserving sticky metadata and verified prose.
 */
export function stripArtifactRunLink(comment) {
  if (typeof comment !== 'string') {
    return comment;
  }
  return comment.replace(/\n\nOffline HTML explainer: download `pr-explainer-bundle` from \[Actions run [^\n]+\n/, '\n');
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
  const revisionLine = `Pinned snapshot: \`${shortSha(resolvedPr.comparisonBaseSha)}..${shortSha(resolvedPr.headSha)}\` (target base \`${shortSha(resolvedPr.baseSha)}\`) · ${stats.filesChanged} file(s), +${stats.additions}/-${stats.deletions}${stats.binaryFiles > 0 ? `, ${stats.binaryFiles} binary` : ''}`;

  if (mode !== 'live' || !result) {
    const sections = [
      ...headerLines,
      '',
      '## PR Explainer',
      '',
      `> **${FALLBACK_BANNER}** (reason: \`${meta.reason}\`)`,
      '',
      revisionLine,
      '',
      '| Metric | Verified Value |',
      '| --- | ---: |',
      `| Files changed | ${stats.filesChanged} |`,
      `| Binary files | ${stats.binaryFiles} |`,
      `| Lines added | +${stats.additions} |`,
      `| Lines deleted | -${stats.deletions} |`,
      `| Omissions logged | ${stats.omissions?.length ?? 0} |`,
      '',
      `Pinned revisions: base \`${resolvedPr.baseSha}\`, comparison base \`${resolvedPr.comparisonBaseSha}\`, head \`${resolvedPr.headSha}\`.`,
    ];
    if (stats.omissions && stats.omissions.length > 0) {
      const omissionPreview = stats.omissions
        .slice(0, 15)
        .map((o) => `- ${formatSafeCodeSpan(o.path)} (${o.reason})`)
        .join('\n');
      sections.push('', '<details><summary>Coverage limits & omissions</summary>', '', omissionPreview, '', '</details>');
    }
    return enforceCommentByteCap(sections.join('\n'), headerLines, maxBytes);
  }

  const runUrl = buildArtifactRunLink(resolvedRepo, meta.runId);
  const artifactLine = runUrl
    ? `Offline HTML explainer: download \`pr-explainer-bundle\` from [Actions run ${meta.runId}](${runUrl}) and open \`index.html\` locally (artifacts expire per repo retention policy).`
    : null;

  const coreSections = [...headerLines, '', '## PR Explainer', '', revisionLine];
  if (artifactLine) {
    coreSections.push('', artifactLine);
  }

  // 1. Overview (always included in 30-second layout).
  coreSections.push('', '### Overview', '');
  for (const claim of result.overview) {
    coreSections.push(`- ${formatClaimLine(resolvedRepo, claim)}`);
  }

  // Optional sections assembled in priority order so we can gracefully trim under 48 KiB.
  const optionalBlocks = [];

  // 2. Native GitHub Mermaid diagram.
  const mermaid = compileMermaid(result.diagram);
  if (mermaid) {
    optionalBlocks.push({
      priority: 1,
      text: ['', '### Architecture & Flow', '', '```mermaid', mermaid, '```'].join('\n'),
    });
  }

  // 3. Before / After table.
  if (result.beforeAfter.length > 0) {
    const baLines = ['', '### Before & After', '', '| Before | After |', '| --- | --- |'];
    for (const pair of result.beforeAfter) {
      const beforeCell = pair.before ? formatClaimTableCell(resolvedRepo, pair.before) : NOT_ESTABLISHED_TEXT;
      const afterCell = pair.after ? formatClaimTableCell(resolvedRepo, pair.after) : NOT_ESTABLISHED_TEXT;
      baLines.push(`| ${beforeCell} | ${afterCell} |`);
    }
    optionalBlocks.push({ priority: 2, text: baLines.join('\n') });
  }

  // 4. Review checkpoints.
  if (result.reviewCheckpoints.length > 0) {
    const rcLines = ['', '### Review Checkpoints', ''];
    for (const claim of result.reviewCheckpoints) {
      rcLines.push(`- ${formatClaimLine(resolvedRepo, claim)}`);
    }
    optionalBlocks.push({ priority: 3, text: rcLines.join('\n') });
  }

  // 5. Collapsible walkthrough & testing notes.
  if (result.walkthrough.length > 0 || result.testingNotes.length > 0) {
    const detailLines = ['', '<details><summary>Detailed walkthrough &amp; testing notes</summary>'];
    if (result.walkthrough.length > 0) {
      detailLines.push('', '#### Walkthrough', '');
      for (const claim of result.walkthrough) {
        detailLines.push(`- ${formatClaimLine(resolvedRepo, claim)}`);
      }
    }
    if (result.testingNotes.length > 0) {
      detailLines.push('', '#### Testing Notes', '');
      for (const claim of result.testingNotes) {
        detailLines.push(`- ${formatClaimLine(resolvedRepo, claim)}`);
      }
    }
    detailLines.push('', '</details>');
    optionalBlocks.push({ priority: 4, text: detailLines.join('\n') });
  }

  // 6. Coverage limits & omissions notice.
  if ((stats.omissions && stats.omissions.length > 0) || stats.sourceWindowsTruncated) {
    const covLines = ['', '<details><summary>Coverage limits &amp; omissions</summary>', ''];
    if (stats.sourceWindowsTruncated) {
      covLines.push('- Source windows were truncated to stay within the request budget.');
    }
    for (const omission of (stats.omissions ?? []).slice(0, 20)) {
      covLines.push(`- ${formatSafeCodeSpan(omission.path)} (${omission.reason})`);
    }
    covLines.push('', '</details>');
    optionalBlocks.push({ priority: 5, text: covLines.join('\n') });
  }

  // Assemble from highest priority down while staying strictly within maxBytes.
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
  // Never truncate mid-fence or corrupt the two mandatory header lines.
  const prefix = `${headerLines.join('\n')}\n\n`;
  const suffix = '\n\n*(Truncated to fit 48 KiB comment cap.)*';
  const bodyBudget = Math.max(0, maxBytes - Buffer.byteLength(prefix, 'utf8') - Buffer.byteLength(suffix, 'utf8'));
  const body = text.slice(headerLines.join('\n').length).trimStart();
  const buf = Buffer.from(body, 'utf8');
  let cut = Math.min(buf.length, bodyBudget);
  while (cut > 0 && (buf[cut] & 0xc0) === 0x80) {
    cut -= 1;
  }
  let safeBody = buf.subarray(0, cut).toString('utf8');
  const fenceCount = (safeBody.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    const lastFence = safeBody.lastIndexOf('```');
    safeBody = safeBody.slice(0, lastFence).trimEnd();
  }
  return `${prefix}${safeBody}${suffix}`;
}
