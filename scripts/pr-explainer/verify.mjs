/**
 * Independent response verifier, evidence grounding checker, diagram IR validator,
 * and adversarial text sanitizer for untrusted PR Review Helper output.
 *
 * Security & correctness invariants:
 * - Treats every byte of analysis service output as untrusted data.
 * - Drops invalid/out-of-range/inverted citations and counts them by fixed reason;
 *   NEVER clamps line numbers or joins adjacent source windows.
 * - Removes claims, nodes, and edges that lose all grounded sources; prunes affected
 *   edges and empty lanes.
 * - Omits broken/ambiguous diagrams while preserving valid prose.
 * - Requires at least one surviving `observed` overview claim for live publication.
 * - Neutralizes raw HTML, URLs, Markdown links/images, `@mentions`, bidi/control chars,
 *   and untrusted backticks before rendering.
 */

import { isSafeRepoPath } from './request.mjs';

export const RESULT_SCHEMA_VERSION = 1;
export const RESULT_KIND = 'pr-explainer-result';

const SHA40_REGEX = /^[0-9a-f]{40}$/;
const ID_REGEX = /^[a-z][a-z0-9_]{0,23}$/;
const VALID_BASIS = new Set(['observed', 'inferred']);
const VALID_CHANGES = new Set(['added', 'modified', 'removed', 'unchanged']);
const VALID_DIRECTIONS = new Set(['LR', 'TB']);

const MAX_RAW_SOURCES_INSPECTED = 16;
const MAX_SURVIVING_SOURCES = 4;
const MAX_CLAIM_TEXT_LENGTH = 480;
const MAX_LABEL_LENGTH = 80;

const RESPONSE_ALLOWED_KEYS = new Set([
  'baseSha',
  'beforeAfter',
  'bundleDigest',
  'comparisonBaseSha',
  'diagram',
  'headSha',
  'kind',
  'overview',
  'requestId',
  'reviewCheckpoints',
  'schemaVersion',
  'testingNotes',
  'walkthrough',
]);

const SOURCE_ALLOWED_KEYS = new Set(['commitSha', 'endLine', 'path', 'startLine']);
const CLAIM_ALLOWED_KEYS = new Set(['basis', 'sources', 'text']);
const BEFORE_AFTER_ALLOWED_KEYS = new Set(['after', 'before']);
const LANE_ALLOWED_KEYS = new Set(['id', 'label']);
const NODE_ALLOWED_KEYS = new Set(['basis', 'change', 'id', 'label', 'laneId', 'sources']);
const EDGE_ALLOWED_KEYS = new Set(['basis', 'from', 'label', 'sources', 'to']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(obj, allowedKeys) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return false;
    }
  }
  return true;
}

/**
 * Strip ASCII control characters, Unicode bidirectional overrides, and invisible
 * zero-width characters; neutralize Markdown links/images, autolink URLs, `@mentions`,
 * raw HTML/comment delimiters, and all backticks so model text renders inertly.
 */
export function sanitizeText(input, { maxLength = MAX_CLAIM_TEXT_LENGTH } = {}) {
  if (typeof input !== 'string') {
    return '';
  }

  // 1. Strip control characters (normalizing tabs/newlines to spaces) and bidi/zero-width chars.
  let cleaned = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ' ';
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
    cleaned += input[i];
  }

  // 2. Destructive normalization FIRST (strip backticks, HTML comment delimiters including
  // `--!>`, and raw angle brackets) so attackers cannot split URLs, emails, or `@mentions`
  // with backticks/tags and recreate active syntax after later neutralization passes.
  cleaned = cleaned.replace(/`+/g, '');
  cleaned = cleaned.replace(/<!--/g, ' ').replace(/--!?>/g, ' ');
  cleaned = cleaned.replace(/[<>]/g, ' ');

  // 3. Neutralize Markdown images `![alt](url)` and links `[label](url)` by keeping label only.
  cleaned = cleaned.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  cleaned = cleaned.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  // 4. Neutralize autolinked external URLs, dangerous URI schemes (including file:), and bare www domains.
  cleaned = cleaned.replace(/\b(?:https?|ftp|mailto|javascript|data|vbscript|file):[^\s<>)\]]+/gi, '[link removed]');
  cleaned = cleaned.replace(/\bwww\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>)\]]*)?/gi, '[link removed]');

  // 5. Neutralize email addresses (`user@example.com` -> `user(at)example.com`) so GitHub
  // autolinks cannot activate in rendered prose.
  cleaned = cleaned.replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, '$1(at)$2');

  // 6. Neutralize GitHub @mentions (both @user and @org/team) so PR comments cannot ping users.
  cleaned = cleaned.replace(/(^|[^A-Za-z0-9_])@([A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\/[A-Za-z0-9._-]+)?)/g, '$1(at)$2');

  // 7. Collapse repeated spaces and trim to maxLength.
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength).trimEnd();
  }
  return cleaned;
}

export function createCounters() {
  return {
    diagramOmittedReason: null,
    droppedBeforeAfter: 0,
    droppedCitations: {
      malformed: 0,
      missing_window: 0,
      out_of_range: 0,
      revision_mismatch: 0,
      unsafe_path: 0,
    },
    droppedClaims: 0,
    droppedEdges: 0,
    droppedNodes: 0,
    prunedLanes: 0,
  };
}

/**
 * Build an immutable lookup index over transmitted source windows for O(1) path/commit matching.
 */
export function buildEvidenceIndex(request) {
  const byPathAndCommit = new Map();
  const commitsByPath = new Map();
  const allowedCommits = new Set([request.pr.headSha, request.pr.comparisonBaseSha]);

  for (const win of request.evidence.sourceWindows) {
    const key = `${win.path}\0${win.commitSha}`;
    if (!byPathAndCommit.has(key)) {
      byPathAndCommit.set(key, []);
    }
    byPathAndCommit.get(key).push(win);

    if (!commitsByPath.has(win.path)) {
      commitsByPath.set(win.path, new Set());
    }
    commitsByPath.get(win.path).add(win.commitSha);
  }

  return {
    allowedCommits,
    byPathAndCommit,
    commitsByPath,
  };
}

/**
 * Ground a citation list against transmitted source windows.
 *
 * Invariant: keep ONLY exact `(path, commitSha)` matches whose ENTIRE inclusive
 * `[startLine, endLine]` fits inside ONE transmitted window. Drop invalid citations
 * and record the exact fixed reason; NEVER clamp line numbers or join windows.
 */
export function groundSources(rawSources, evidenceIndex, counters = createCounters()) {
  if (!Array.isArray(rawSources) || rawSources.length === 0) {
    counters.droppedCitations.malformed += 1;
    return [];
  }

  const bounded = rawSources.slice(0, MAX_RAW_SOURCES_INSPECTED);
  if (rawSources.length > MAX_RAW_SOURCES_INSPECTED) {
    counters.droppedCitations.malformed += rawSources.length - MAX_RAW_SOURCES_INSPECTED;
  }

  const surviving = [];
  const seen = new Set();

  for (const entry of bounded) {
    if (!isPlainObject(entry) || !hasOnlyKeys(entry, SOURCE_ALLOWED_KEYS)) {
      counters.droppedCitations.malformed += 1;
      continue;
    }
    const { path: srcPath, commitSha, startLine, endLine } = entry;
    if (
      typeof srcPath !== 'string' ||
      typeof commitSha !== 'string' ||
      !SHA40_REGEX.test(commitSha) ||
      !Number.isSafeInteger(startLine) ||
      !Number.isSafeInteger(endLine) ||
      startLine < 1 ||
      endLine < 1 ||
      startLine > endLine
    ) {
      counters.droppedCitations.malformed += 1;
      continue;
    }

    if (!isSafeRepoPath(srcPath)) {
      counters.droppedCitations.unsafe_path += 1;
      continue;
    }

    if (!evidenceIndex.allowedCommits.has(commitSha)) {
      counters.droppedCitations.revision_mismatch += 1;
      continue;
    }

    const key = `${srcPath}\0${commitSha}`;
    const windows = evidenceIndex.byPathAndCommit.get(key);
    if (!windows || windows.length === 0) {
      const otherCommits = evidenceIndex.commitsByPath.get(srcPath);
      if (otherCommits && otherCommits.size > 0) {
        counters.droppedCitations.revision_mismatch += 1;
      } else {
        counters.droppedCitations.missing_window += 1;
      }
      continue;
    }

    // Must fit ENTIRELY within a single transmitted window (no joining, no clamping).
    const fitsSingleWindow = windows.some((w) => w.startLine <= startLine && endLine <= w.endLine);
    if (!fitsSingleWindow) {
      counters.droppedCitations.out_of_range += 1;
      continue;
    }

    const dedupeKey = `${srcPath}\0${commitSha}\0${startLine}\0${endLine}`;
    if (!seen.has(dedupeKey) && surviving.length < MAX_SURVIVING_SOURCES) {
      seen.add(dedupeKey);
      surviving.push({ commitSha, endLine, path: srcPath, startLine });
    }
  }

  return surviving;
}

function verifyClaim(rawClaim, evidenceIndex, counters) {
  if (!isPlainObject(rawClaim) || !hasOnlyKeys(rawClaim, CLAIM_ALLOWED_KEYS)) {
    counters.droppedClaims += 1;
    return null;
  }
  if (!VALID_BASIS.has(rawClaim.basis) || typeof rawClaim.text !== 'string') {
    counters.droppedClaims += 1;
    return null;
  }
  const text = sanitizeText(rawClaim.text, { maxLength: MAX_CLAIM_TEXT_LENGTH });
  if (text.length === 0) {
    counters.droppedClaims += 1;
    return null;
  }
  const sources = groundSources(rawClaim.sources, evidenceIndex, counters);
  if (sources.length === 0) {
    counters.droppedClaims += 1;
    return null;
  }
  return {
    basis: rawClaim.basis,
    sources,
    text,
  };
}

function verifyClaimList(rawList, maxItems, evidenceIndex, counters) {
  if (!Array.isArray(rawList)) {
    return null;
  }
  const verified = [];
  for (const item of rawList.slice(0, maxItems)) {
    const claim = verifyClaim(item, evidenceIndex, counters);
    if (claim) {
      verified.push(claim);
    }
  }
  return verified;
}

/**
 * Validate and ground a DiagramIR (`flowchart` or `sequence`).
 *
 * Invariants:
 * - Ambiguous topology (duplicate IDs, unknown lane/edge endpoints, invalid kind)
 *   omits the entire diagram cleanly rather than guessing.
 * - Nodes and edges that lose all grounded sources are dropped; edges referencing
 *   dropped nodes and lanes with zero surviving nodes are pruned.
 * - A diagram with <2 surviving nodes or <1 surviving edge is omitted without
 *   discarding valid prose claims.
 */
export function verifyDiagram(rawDiagram, evidenceIndex, counters = createCounters()) {
  if (rawDiagram === null) {
    return { diagram: null, omittedReason: null };
  }
  if (!isPlainObject(rawDiagram)) {
    counters.diagramOmittedReason = 'invalid_diagram_shape';
    return { diagram: null, omittedReason: 'invalid_diagram_shape' };
  }

  const isFlowchart = rawDiagram.kind === 'flowchart';
  const isSequence = rawDiagram.kind === 'sequence';
  if (!isFlowchart && !isSequence) {
    counters.diagramOmittedReason = 'invalid_diagram_kind';
    return { diagram: null, omittedReason: 'invalid_diagram_kind' };
  }

  if (isFlowchart) {
    const allowed = new Set(['direction', 'edges', 'kind', 'lanes', 'nodes']);
    if (!hasOnlyKeys(rawDiagram, allowed) || !VALID_DIRECTIONS.has(rawDiagram.direction) || !Array.isArray(rawDiagram.lanes)) {
      counters.diagramOmittedReason = 'invalid_flowchart_shape';
      return { diagram: null, omittedReason: 'invalid_flowchart_shape' };
    }
  } else {
    const allowed = new Set(['edges', 'kind', 'nodes']);
    if (!hasOnlyKeys(rawDiagram, allowed)) {
      counters.diagramOmittedReason = 'invalid_sequence_shape';
      return { diagram: null, omittedReason: 'invalid_sequence_shape' };
    }
  }

  if (!Array.isArray(rawDiagram.nodes) || !Array.isArray(rawDiagram.edges)) {
    counters.diagramOmittedReason = 'invalid_diagram_collections';
    return { diagram: null, omittedReason: 'invalid_diagram_collections' };
  }
  if (rawDiagram.nodes.length > 12 || rawDiagram.edges.length > 16 || (isFlowchart && rawDiagram.lanes.length > 4)) {
    counters.diagramOmittedReason = 'diagram_bounds_exceeded';
    return { diagram: null, omittedReason: 'diagram_bounds_exceeded' };
  }

  // 1. Validate lanes (flowchart only).
  const declaredLanes = new Map();
  if (isFlowchart) {
    for (const lane of rawDiagram.lanes) {
      if (!isPlainObject(lane) || !hasOnlyKeys(lane, LANE_ALLOWED_KEYS) || typeof lane.id !== 'string' || !ID_REGEX.test(lane.id)) {
        counters.diagramOmittedReason = 'invalid_lane';
        return { diagram: null, omittedReason: 'invalid_lane' };
      }
      if (declaredLanes.has(lane.id)) {
        counters.diagramOmittedReason = 'duplicate_lane_id';
        return { diagram: null, omittedReason: 'duplicate_lane_id' };
      }
      const label = sanitizeText(lane.label, { maxLength: MAX_LABEL_LENGTH });
      if (label.length === 0) {
        counters.diagramOmittedReason = 'invalid_lane_label';
        return { diagram: null, omittedReason: 'invalid_lane_label' };
      }
      declaredLanes.set(lane.id, { id: lane.id, label });
    }
  }

  // 2. Validate declared node IDs & lane bindings first (detect ambiguous topology before grounding).
  const declaredNodeIds = new Set();
  const survivingNodes = [];
  const survivingNodeIds = new Set();

  for (const node of rawDiagram.nodes) {
    if (!isPlainObject(node) || !hasOnlyKeys(node, NODE_ALLOWED_KEYS) || typeof node.id !== 'string' || !ID_REGEX.test(node.id)) {
      counters.diagramOmittedReason = 'invalid_node';
      return { diagram: null, omittedReason: 'invalid_node' };
    }
    if (declaredNodeIds.has(node.id)) {
      counters.diagramOmittedReason = 'duplicate_node_id';
      return { diagram: null, omittedReason: 'duplicate_node_id' };
    }
    declaredNodeIds.add(node.id);

    if (!VALID_CHANGES.has(node.change) || !VALID_BASIS.has(node.basis)) {
      counters.diagramOmittedReason = 'invalid_node_metadata';
      return { diagram: null, omittedReason: 'invalid_node_metadata' };
    }

    if (isSequence) {
      if (node.laneId !== null) {
        counters.diagramOmittedReason = 'invalid_sequence_lane';
        return { diagram: null, omittedReason: 'invalid_sequence_lane' };
      }
    } else if (node.laneId !== null) {
      if (typeof node.laneId !== 'string' || !declaredLanes.has(node.laneId)) {
        counters.diagramOmittedReason = 'unknown_lane_reference';
        return { diagram: null, omittedReason: 'unknown_lane_reference' };
      }
    }

    const label = sanitizeText(node.label, { maxLength: MAX_LABEL_LENGTH });
    const sources = groundSources(node.sources, evidenceIndex, counters);
    if (label.length === 0 || sources.length === 0) {
      counters.droppedNodes += 1;
      continue;
    }

    survivingNodeIds.add(node.id);
    survivingNodes.push({
      basis: node.basis,
      change: node.change,
      id: node.id,
      label,
      laneId: node.laneId,
      sources,
    });
  }

  // 3. Validate edges: unknown endpoints fail topology; dropped-node endpoints or sourceless edges prune.
  const survivingEdges = [];
  for (const edge of rawDiagram.edges) {
    if (!isPlainObject(edge) || !hasOnlyKeys(edge, EDGE_ALLOWED_KEYS)) {
      counters.diagramOmittedReason = 'invalid_edge';
      return { diagram: null, omittedReason: 'invalid_edge' };
    }
    if (typeof edge.from !== 'string' || typeof edge.to !== 'string' || !declaredNodeIds.has(edge.from) || !declaredNodeIds.has(edge.to)) {
      counters.diagramOmittedReason = 'unknown_edge_endpoint';
      return { diagram: null, omittedReason: 'unknown_edge_endpoint' };
    }
    if (!VALID_BASIS.has(edge.basis) || typeof edge.label !== 'string') {
      counters.diagramOmittedReason = 'invalid_edge_metadata';
      return { diagram: null, omittedReason: 'invalid_edge_metadata' };
    }

    if (!survivingNodeIds.has(edge.from) || !survivingNodeIds.has(edge.to)) {
      counters.droppedEdges += 1;
      continue;
    }

    const sources = groundSources(edge.sources, evidenceIndex, counters);
    if (sources.length === 0) {
      counters.droppedEdges += 1;
      continue;
    }

    survivingEdges.push({
      basis: edge.basis,
      from: edge.from,
      label: sanitizeText(edge.label, { maxLength: MAX_LABEL_LENGTH }),
      sources,
      to: edge.to,
    });
  }

  // 4. Enforce minimum viable graph size (`Nodes` minItems 2, `Edges` minItems 1).
  if (survivingNodes.length < 2 || survivingEdges.length < 1) {
    counters.diagramOmittedReason = 'insufficient_grounded_graph';
    return { diagram: null, omittedReason: 'insufficient_grounded_graph' };
  }

  if (isFlowchart) {
    const usedLaneIds = new Set(survivingNodes.map((n) => n.laneId).filter((id) => id !== null));
    const survivingLanes = [];
    for (const lane of declaredLanes.values()) {
      if (usedLaneIds.has(lane.id)) {
        survivingLanes.push(lane);
      } else {
        counters.prunedLanes += 1;
      }
    }
    return {
      diagram: {
        direction: rawDiagram.direction,
        edges: survivingEdges,
        kind: 'flowchart',
        lanes: survivingLanes,
        nodes: survivingNodes,
      },
      omittedReason: null,
    };
  }

  return {
    diagram: {
      edges: survivingEdges,
      kind: 'sequence',
      nodes: survivingNodes,
    },
    omittedReason: null,
  };
}

/**
 * Independently verify an analysis service response against the canonical v1 contract and
 * the exact transmitted request evidence.
 */
export function verifyResult(rawResponse, request) {
  const counters = createCounters();
  const errors = [];

  if (!isPlainObject(rawResponse) || !hasOnlyKeys(rawResponse, RESPONSE_ALLOWED_KEYS)) {
    return { counters, errors: ['invalid_response_envelope'], ok: false, reason: 'otto_invalid', result: null };
  }

  if (rawResponse.schemaVersion !== RESULT_SCHEMA_VERSION || rawResponse.kind !== RESULT_KIND) {
    return { counters, errors: ['invalid_schema_or_kind'], ok: false, reason: 'otto_invalid', result: null };
  }

  // Exact identity binding against the request prevents cross-run or spoofed responses.
  if (
    rawResponse.requestId !== request.requestId ||
    rawResponse.baseSha !== request.pr.baseSha ||
    rawResponse.headSha !== request.pr.headSha ||
    rawResponse.comparisonBaseSha !== request.pr.comparisonBaseSha ||
    rawResponse.bundleDigest !== request.bundleDigest
  ) {
    return { counters, errors: ['identity_mismatch'], ok: false, reason: 'otto_invalid', result: null };
  }

  const evidenceIndex = buildEvidenceIndex(request);

  const overview = verifyClaimList(rawResponse.overview, 2, evidenceIndex, counters);
  const walkthrough = verifyClaimList(rawResponse.walkthrough, 8, evidenceIndex, counters);
  const reviewCheckpoints = verifyClaimList(rawResponse.reviewCheckpoints, 3, evidenceIndex, counters);
  const testingNotes = verifyClaimList(rawResponse.testingNotes, 4, evidenceIndex, counters);

  if (
    overview === null ||
    walkthrough === null ||
    reviewCheckpoints === null ||
    testingNotes === null ||
    !Array.isArray(rawResponse.beforeAfter)
  ) {
    return { counters, errors: ['invalid_claim_sections'], ok: false, reason: 'otto_invalid', result: null };
  }

  const beforeAfter = [];
  for (const pair of rawResponse.beforeAfter.slice(0, 4)) {
    if (!isPlainObject(pair) || !hasOnlyKeys(pair, BEFORE_AFTER_ALLOWED_KEYS)) {
      counters.droppedBeforeAfter += 1;
      continue;
    }
    const before = pair.before === null ? null : verifyClaim(pair.before, evidenceIndex, counters);
    const after = pair.after === null ? null : verifyClaim(pair.after, evidenceIndex, counters);
    if (before === null && after === null) {
      counters.droppedBeforeAfter += 1;
      continue;
    }
    beforeAfter.push({ after, before });
  }

  // Live mode requires at least one surviving `observed` overview claim.
  const hasObservedOverview = overview.some((claim) => claim.basis === 'observed');
  if (overview.length === 0 || !hasObservedOverview) {
    errors.push('no_observed_overview_claim');
    return { counters, errors, ok: false, reason: 'otto_invalid', result: null };
  }

  // Diagram errors omit only the diagram; verified prose survives.
  const { diagram } = verifyDiagram(rawResponse.diagram, evidenceIndex, counters);

  return {
    counters,
    errors: [],
    ok: true,
    reason: null,
    result: {
      baseSha: request.pr.baseSha,
      beforeAfter,
      bundleDigest: request.bundleDigest,
      comparisonBaseSha: request.pr.comparisonBaseSha,
      diagram,
      headSha: request.pr.headSha,
      kind: RESULT_KIND,
      overview,
      requestId: request.requestId,
      reviewCheckpoints,
      schemaVersion: RESULT_SCHEMA_VERSION,
      testingNotes,
      walkthrough,
    },
  };
}
