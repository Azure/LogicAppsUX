/**
 * Wire-request builder, 98,304-byte budget fitter, comparison-base resolver,
 * and bounded HTTPS transport for the reusable PR Review Helper.
 *
 * Security & contract invariants:
 * - Zero npm dependencies; Node >=20 built-ins only.
 * - Imports `collectPrEvidence()` from `./evidence.mjs` and projects into the
 *   canonical v1 wire contract (never uploads raw collector bundles or commit metadata).
 * - Resolves the unique merge-base for divergent histories so explanations cover
 *   only PR changes, never unrelated base-branch commits.
 * - Caps the full serialized UTF-8 request at 98,304 bytes without trimming `files[]`.
 * - Enforces HTTPS-only exact origin/path, `redirect: 'error'`, 110s deadline,
 *   65,536-byte streamed response cap, zero automatic POST retries, and zero SAS logging.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { buildSanitizedGitEnv, collectPrEvidence, truncateUtf8ToByteLimit } from './evidence.mjs';

export const REQUEST_SCHEMA_VERSION = 1;
export const REQUEST_KIND = 'pr-explainer-request';
export const MAX_REQUEST_BYTES = 98304;
export const MAX_RESPONSE_BYTES = 65536;
export const OTTO_DEADLINE_MS = 110000;
export const MAX_PATCH_CHARS = 12000;
export const MAX_WINDOW_LINES = 40;
export const MAX_WINDOWS = 20;

export const COLLECTOR_LIMITS = Object.freeze({
  contextLines: 3,
  maxFilePatchBytes: 12000,
  maxSourceWindows: 20,
  maxTotalPatchBytes: 65536,
});

const SHA40_REGEX = /^[0-9a-f]{40}$/;
const OWNER_REGEX = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const REPO_NAME_REGEX = /^[A-Za-z0-9_.-]{1,100}$/;
const ALLOWED_HOSTS = new Set(['github.com', 'msft.ghe.com']);
const VALID_STATUSES = new Set(['A', 'C', 'D', 'M', 'R', 'T']);
const VALID_MODES = new Set(['000000', '100644', '100755', '120000', '160000']);
const VALID_OMISSION_REASONS = new Set(['binary', 'per_file_cap', 'total_cap', 'request_cap']);
const STATUS_WORD_MAP = Object.freeze({
  added: 'A',
  copied: 'C',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
  typechange: 'T',
});

const BASE_GIT_ARGS = Object.freeze(['-c', 'credential.helper=', '-c', 'http.extraHeader=', '-c', 'protocol.version=2', '-c', 'gc.auto=0']);

function compareOrdinal(left, right) {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Recursively sort object keys in ordinal ASCII order while preserving array order,
 * returning compact UTF-8 JSON with no trailing newline.
 */
export function canonicalJson(value) {
  const sortRecursive = (node) => {
    if (Array.isArray(node)) {
      return node.map((item) => sortRecursive(item));
    }
    if (node !== null && typeof node === 'object') {
      const sorted = {};
      for (const key of Object.keys(node).sort(compareOrdinal)) {
        if (node[key] !== undefined) {
          sorted[key] = sortRecursive(node[key]);
        }
      }
      return sorted;
    }
    return node;
  };
  return JSON.stringify(sortRecursive(value));
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Validate whether a repository path can be faithfully represented and cited.
 * Rejects control characters, bidirectional overrides, leading/trailing slashes,
 * traversal segments (`..`), and backslashes.
 */
export function isSafeRepoPath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 4096) {
    return false;
  }
  if (filePath.startsWith('/') || filePath.endsWith('/') || filePath.includes('\\')) {
    return false;
  }
  for (let i = 0; i < filePath.length; i++) {
    const code = filePath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || code === 0x200e || code === 0x200f || code === 0x061c) {
      return false;
    }
  }
  const segments = filePath.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return false;
    }
  }
  return true;
}

function validateRepository(repository) {
  if (!repository || typeof repository !== 'object') {
    throw new Error('Invalid repository binding: expected object.');
  }
  if (!ALLOWED_HOSTS.has(repository.host)) {
    throw new Error(`Unsupported repository host: ${String(repository.host)}`);
  }
  if (typeof repository.owner !== 'string' || !OWNER_REGEX.test(repository.owner)) {
    throw new Error('Invalid repository owner.');
  }
  if (typeof repository.name !== 'string' || !REPO_NAME_REGEX.test(repository.name)) {
    throw new Error('Invalid repository name.');
  }
  return {
    host: repository.host,
    name: repository.name,
    owner: repository.owner,
  };
}

function validateSha(label, value) {
  if (typeof value !== 'string' || !SHA40_REGEX.test(value)) {
    throw new Error(`Invalid ${label}: expected 40-char lowercase hex SHA.`);
  }
  return value;
}

/**
 * Compute canonical requestId:
 * lowercase SHA-256 of compact JSON for
 * `[1, host, owner, name, number, baseSha, headSha, comparisonBaseSha, bundleDigest]`.
 */
export function computeRequestId({ repository, pr, bundleDigest }) {
  const repo = validateRepository(repository);
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1) {
    throw new Error('Invalid pr.number for requestId.');
  }
  const baseSha = validateSha('pr.baseSha', pr.baseSha);
  const headSha = validateSha('pr.headSha', pr.headSha);
  const comparisonBaseSha = validateSha('pr.comparisonBaseSha', pr.comparisonBaseSha);
  if (typeof bundleDigest !== 'string' || !/^[0-9a-f]{64}$/.test(bundleDigest)) {
    throw new Error('Invalid bundleDigest for requestId.');
  }
  const tupleJson = JSON.stringify([
    REQUEST_SCHEMA_VERSION,
    repo.host,
    repo.owner,
    repo.name,
    pr.number,
    baseSha,
    headSha,
    comparisonBaseSha,
    bundleDigest,
  ]);
  return sha256Hex(tupleJson);
}

/**
 * Resolve the comparison base SHA for a (baseSha, headSha) pair using local Git objects.
 *
 * Invariant: for divergent PR histories, we require a UNIQUE merge-base and pass that
 * ancestor to `collectPrEvidence()` in its normal fail-closed mode, so the explainer
 * covers only PR changes instead of unrelated base-branch commits. Zero or multiple
 * merge-bases fail closed with `code = 'unsupported_history'`.
 */
export function resolveComparisonBase({ repoRoot = process.cwd(), baseSha, headSha, allowNonAncestor = true, env = process.env }) {
  const validBase = validateSha('baseSha', baseSha);
  const validHead = validateSha('headSha', headSha);
  const sanitizedEnv = buildSanitizedGitEnv(env);

  const result = spawnSync('git', [...BASE_GIT_ARGS, 'merge-base', '--all', validBase, validHead], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: sanitizedEnv,
    shell: false,
  });

  if (result.error) {
    const err = new Error(`Failed to execute git merge-base: ${result.error.message}`);
    err.code = 'unsupported_history';
    throw err;
  }
  if (result.status !== 0 && result.status !== 1) {
    const err = new Error(`git merge-base exited with status ${result.status}.`);
    err.code = 'unsupported_history';
    throw err;
  }

  const mergeBaseShas = (result.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => SHA40_REGEX.test(line))
    .sort(compareOrdinal);

  if (mergeBaseShas.length !== 1) {
    const err = new Error(
      `Unsupported PR history: expected exactly 1 merge-base between ${validBase} and ${validHead}, found ${mergeBaseShas.length}.`
    );
    err.code = 'unsupported_history';
    throw err;
  }

  const comparisonBaseSha = mergeBaseShas[0];
  const isDivergent = comparisonBaseSha !== validBase;
  if (isDivergent && !allowNonAncestor) {
    const err = new Error(`Base ${validBase} is not an ancestor of ${validHead} (merge-base is ${comparisonBaseSha}).`);
    err.code = 'unsupported_history';
    throw err;
  }

  return {
    baseSha: validBase,
    comparisonBaseSha,
    headSha: validHead,
    isDivergent,
    mergeBaseShas,
  };
}

// Alias for cross-repo API parity.
export const resolveDiffBase = resolveComparisonBase;

function normalizeStatus(rawStatus, statusField) {
  if (typeof statusField === 'string') {
    if (VALID_STATUSES.has(statusField)) {
      return statusField;
    }
    const mapped = STATUS_WORD_MAP[statusField.toLowerCase()];
    if (mapped) {
      return mapped;
    }
  }
  if (typeof rawStatus === 'string' && rawStatus.length > 0 && VALID_STATUSES.has(rawStatus[0])) {
    return rawStatus[0];
  }
  return null;
}

/**
 * Project a Phase 1 `collectPrEvidence()` bundle into the canonical v1 wire `Evidence` shape.
 * Strips commit metadata, OIDs, and non-wire fields; normalizes sorting, deduplication,
 * binary nullability, path safety, and optional commit-SHA filtering for `sourceWindows`.
 */
export function projectEvidence(rawBundle, { allowedCommitShas = null } = {}) {
  if (!rawBundle || typeof rawBundle !== 'object') {
    throw new Error('Invalid raw evidence bundle.');
  }

  const rawFiles = Array.isArray(rawBundle.files) ? rawBundle.files : [];
  const rawPatches = Array.isArray(rawBundle.patches) ? rawBundle.patches : [];
  const rawOmissions = Array.isArray(rawBundle.omissions) ? rawBundle.omissions : [];
  const rawWindows = Array.isArray(rawBundle.sourceWindows) ? rawBundle.sourceWindows : [];
  const allowedCommits = Array.isArray(allowedCommitShas)
    ? new Set(allowedCommitShas.filter((sha) => SHA40_REGEX.test(sha ?? '')))
    : allowedCommitShas instanceof Set
      ? allowedCommitShas
      : null;

  // Validate and project file inventory. An unrepresentable path or duplicate entry
  // cannot be silently dropped without misrepresenting the PR's file list.
  const filesByPath = new Map();
  let inventoryRepresentable = true;
  for (const entry of rawFiles) {
    if (!entry || typeof entry !== 'object' || !isSafeRepoPath(entry.path)) {
      inventoryRepresentable = false;
      continue;
    }
    const status = normalizeStatus(entry.rawStatus, entry.status);
    if (!status || !VALID_MODES.has(entry.oldMode) || !VALID_MODES.has(entry.newMode)) {
      inventoryRepresentable = false;
      continue;
    }
    const isRenameOrCopy = status === 'R' || status === 'C';
    let previousPath = null;
    if (isRenameOrCopy) {
      if (!isSafeRepoPath(entry.previousPath)) {
        inventoryRepresentable = false;
        continue;
      }
      previousPath = entry.previousPath;
    }
    if (filesByPath.has(entry.path)) {
      inventoryRepresentable = false;
      continue;
    }
    const binary = Boolean(entry.binary);
    filesByPath.set(entry.path, {
      additions: binary ? null : Number.isSafeInteger(entry.additions) && entry.additions >= 0 ? entry.additions : 0,
      binary,
      deletions: binary ? null : Number.isSafeInteger(entry.deletions) && entry.deletions >= 0 ? entry.deletions : 0,
      newMode: entry.newMode,
      oldMode: entry.oldMode,
      path: entry.path,
      previousPath,
      status,
    });
  }

  const files = Array.from(filesByPath.values()).sort((a, b) => compareOrdinal(a.path, b.path));

  // Project omissions by path (one entry per path).
  const omissionsByPath = new Map();
  for (const omission of rawOmissions) {
    if (!omission || typeof omission !== 'object' || !isSafeRepoPath(omission.path)) {
      continue;
    }
    if (!VALID_OMISSION_REASONS.has(omission.reason)) {
      continue;
    }
    const isBinary = omission.reason === 'binary';
    omissionsByPath.set(omission.path, {
      includedBytes: isBinary ? 0 : Math.max(0, Number.isSafeInteger(omission.includedBytes) ? omission.includedBytes : 0),
      originalBytes: isBinary
        ? null
        : Number.isSafeInteger(omission.originalBytes) && omission.originalBytes >= 0
          ? omission.originalBytes
          : 0,
      path: omission.path,
      reason: omission.reason,
    });
  }

  // Project patches by path (one entry per non-binary path, bounded to MAX_PATCH_CHARS).
  const patchesByPath = new Map();
  for (const patch of rawPatches) {
    if (!patch || typeof patch !== 'object' || !isSafeRepoPath(patch.path)) {
      continue;
    }
    const fileEntry = filesByPath.get(patch.path);
    if (fileEntry?.binary) {
      continue;
    }
    const rawText = typeof patch.text === 'string' ? patch.text : typeof patch.patch === 'string' ? patch.patch : '';
    if (rawText.length === 0) {
      continue;
    }
    let text = rawText;
    const rawBytes = Buffer.byteLength(rawText, 'utf8');
    if (text.length > MAX_PATCH_CHARS || rawBytes > MAX_PATCH_CHARS) {
      text = truncateUtf8ToByteLimit(rawText, MAX_PATCH_CHARS);
      if (text.length > MAX_PATCH_CHARS) {
        text = text.slice(0, MAX_PATCH_CHARS);
      }
      const includedBytes = Buffer.byteLength(text, 'utf8');
      const existingOmission = omissionsByPath.get(patch.path);
      omissionsByPath.set(patch.path, {
        includedBytes,
        originalBytes: existingOmission?.originalBytes ?? rawBytes,
        path: patch.path,
        reason: existingOmission?.reason ?? 'per_file_cap',
      });
    }
    if (text.length > 0 && !patchesByPath.has(patch.path)) {
      patchesByPath.set(patch.path, { path: patch.path, text });
    }
  }

  // Ensure every non-binary omission reflects the actual patch bytes included.
  for (const [omissionPath, omission] of omissionsByPath.entries()) {
    if (omission.reason !== 'binary') {
      const includedPatch = patchesByPath.get(omissionPath);
      omission.includedBytes = includedPatch ? Buffer.byteLength(includedPatch.text, 'utf8') : 0;
    }
  }

  const patches = Array.from(patchesByPath.values()).sort((a, b) => compareOrdinal(a.path, b.path));
  const omissions = Array.from(omissionsByPath.values()).sort((a, b) => compareOrdinal(a.path, b.path));

  // Project contiguous source windows: normalize lines to string[], verify exact range, sort, deduplicate.
  const windowMap = new Map();
  let sourceWindowsTruncated = Boolean(rawBundle.summary?.sourceWindowsTruncated ?? rawBundle.sourceWindowsTruncated);
  for (const win of rawWindows) {
    if (!win || typeof win !== 'object' || !isSafeRepoPath(win.path) || !SHA40_REGEX.test(win.commitSha ?? '')) {
      continue;
    }
    // Restrict transmitted source windows to the PR's pinned revisions when specified.
    if (allowedCommits && !allowedCommits.has(win.commitSha)) {
      continue;
    }
    if (!Array.isArray(win.lines) || win.lines.length === 0 || win.lines.length > MAX_WINDOW_LINES) {
      continue;
    }
    if (!Number.isSafeInteger(win.startLine) || win.startLine < 1 || !Number.isSafeInteger(win.endLine)) {
      continue;
    }
    const lineStrings = [];
    let contiguous = true;
    for (let i = 0; i < win.lines.length; i++) {
      const item = win.lines[i];
      if (typeof item === 'string') {
        lineStrings.push(item);
      } else if (item && typeof item === 'object' && typeof item.text === 'string') {
        if (Number.isSafeInteger(item.lineNumber) && item.lineNumber !== win.startLine + i) {
          contiguous = false;
          break;
        }
        lineStrings.push(item.text);
      } else {
        contiguous = false;
        break;
      }
    }
    if (!contiguous || win.endLine !== win.startLine + lineStrings.length - 1) {
      continue;
    }
    const dedupeKey = `${win.path}\0${win.commitSha}\0${win.startLine}\0${win.endLine}`;
    if (!windowMap.has(dedupeKey)) {
      windowMap.set(dedupeKey, {
        commitSha: win.commitSha,
        endLine: win.endLine,
        lines: lineStrings,
        path: win.path,
        startLine: win.startLine,
      });
    }
  }

  const sortedWindows = Array.from(windowMap.values()).sort((a, b) => {
    return compareOrdinal(a.path, b.path) || compareOrdinal(a.commitSha, b.commitSha) || a.startLine - b.startLine || a.endLine - b.endLine;
  });

  if (sortedWindows.length > MAX_WINDOWS) {
    sourceWindowsTruncated = true;
  }
  const sourceWindows = sortedWindows.slice(0, MAX_WINDOWS);

  return {
    evidence: {
      files,
      omissions,
      patches,
      sourceWindows,
      sourceWindowsTruncated,
    },
    inventoryRepresentable,
  };
}

function assembleRequest({ repository, pr, evidence }) {
  const bundleDigest = sha256Hex(canonicalJson(evidence));
  const requestId = computeRequestId({ bundleDigest, pr, repository });
  const request = {
    bundleDigest,
    evidence,
    kind: REQUEST_KIND,
    pr: {
      baseSha: pr.baseSha,
      comparisonBaseSha: pr.comparisonBaseSha,
      headSha: pr.headSha,
      number: pr.number,
    },
    repository,
    requestId,
    schemaVersion: REQUEST_SCHEMA_VERSION,
  };
  const serialized = canonicalJson(request);
  return {
    byteLength: Buffer.byteLength(serialized, 'utf8'),
    request,
    serialized,
  };
}

/**
 * Select the least-representative source window to drop when shrinking under the 98,304-byte budget:
 * keep first windows across paths before second windows, using ordinal path and line order as tie-breakers.
 */
function pickWindowDropIndex(sourceWindows) {
  const rankCounts = new Map();
  let dropIndex = sourceWindows.length - 1;
  let maxRank = -1;

  for (let i = 0; i < sourceWindows.length; i++) {
    const win = sourceWindows[i];
    const rank = rankCounts.get(win.path) ?? 0;
    rankCounts.set(win.path, rank + 1);

    if (rank > maxRank) {
      maxRank = rank;
      dropIndex = i;
    } else if (rank === maxRank) {
      const current = sourceWindows[dropIndex];
      const cmp =
        compareOrdinal(win.path, current.path) ||
        compareOrdinal(win.commitSha, current.commitSha) ||
        win.startLine - current.startLine ||
        win.endLine - current.endLine;
      if (cmp > 0) {
        dropIndex = i;
      }
    }
  }

  return dropIndex;
}

function buildEvidenceSummary(evidence, rawFilesOverride = null) {
  const rawFiles = Array.isArray(rawFilesOverride) ? rawFilesOverride : Array.isArray(evidence?.files) ? evidence.files : [];
  let additions = 0;
  let deletions = 0;
  let binaryFiles = 0;
  const files = [];
  for (const file of rawFiles) {
    if (!file || typeof file !== 'object') {
      continue;
    }
    const binary = Boolean(file.binary);
    const fileAdditions = !binary && Number.isSafeInteger(file.additions) && file.additions >= 0 ? file.additions : 0;
    const fileDeletions = !binary && Number.isSafeInteger(file.deletions) && file.deletions >= 0 ? file.deletions : 0;
    if (binary) {
      binaryFiles += 1;
    } else {
      additions += fileAdditions;
      deletions += fileDeletions;
    }
    if (files.length < 200 && typeof file.path === 'string') {
      files.push({
        additions: binary ? null : fileAdditions,
        binary,
        deletions: binary ? null : fileDeletions,
        path: file.path,
        previousPath: typeof file.previousPath === 'string' ? file.previousPath : null,
        status: typeof file.status === 'string' ? file.status : 'M',
      });
    }
  }
  return {
    additions,
    binaryFiles,
    deletions,
    files,
    filesChanged: rawFiles.length,
    omissions: Array.isArray(evidence?.omissions) ? evidence.omissions.map((item) => ({ ...item })) : [],
    sourceWindowsTruncated: Boolean(evidence?.sourceWindowsTruncated),
  };
}

/**
 * Fit the full serialized request within `maxBytes` (default 98,304 UTF-8 bytes).
 *
 * Dropping order (normative):
 * 1. Whole patch entries in reverse ordinal path order (replacing omission with `request_cap`).
 * 2. Whole source windows starting with least-representative ones (higher per-path rank first),
 *    setting `sourceWindowsTruncated = true`.
 * 3. NEVER trims `files[]`; if the minimum request still exceeds `maxBytes`, signals
 *    `request_too_large` with a deterministic counts-only digest that cannot collide with live results.
 */
export function fitRequest({ repository, pr, evidence, maxBytes = MAX_REQUEST_BYTES }) {
  const repo = validateRepository(repository);
  const validPr = {
    baseSha: validateSha('pr.baseSha', pr.baseSha),
    comparisonBaseSha: validateSha('pr.comparisonBaseSha', pr.comparisonBaseSha),
    headSha: validateSha('pr.headSha', pr.headSha),
    number: pr.number,
  };
  if (!Number.isSafeInteger(validPr.number) || validPr.number < 1) {
    throw new Error('Invalid pr.number.');
  }

  const working = {
    files: evidence.files.map((item) => ({ ...item })),
    omissions: evidence.omissions.map((item) => ({ ...item })),
    patches: evidence.patches.map((item) => ({ ...item })),
    sourceWindows: evidence.sourceWindows.map((item) => ({ ...item, lines: [...item.lines] })),
    sourceWindowsTruncated: Boolean(evidence.sourceWindowsTruncated),
  };
  // `verify.mjs` grounds every claim strictly against transmitted `sourceWindows`,
  // so patches alone without any source window cannot yield a grounded live response.
  const initialHadCitableText = working.sourceWindows.length > 0;
  let droppedPatches = 0;
  let droppedWindows = 0;

  let assembled = assembleRequest({ evidence: working, pr: validPr, repository: repo });

  while (assembled.byteLength > maxBytes) {
    if (working.patches.length > 0) {
      const removed = working.patches.pop();
      droppedPatches += 1;
      const existingIdx = working.omissions.findIndex((o) => o.path === removed.path);
      const originalBytes =
        existingIdx >= 0 && working.omissions[existingIdx].originalBytes !== null
          ? working.omissions[existingIdx].originalBytes
          : Buffer.byteLength(removed.text, 'utf8');
      const nextOmission = {
        includedBytes: 0,
        originalBytes,
        path: removed.path,
        reason: 'request_cap',
      };
      if (existingIdx >= 0) {
        working.omissions[existingIdx] = nextOmission;
      } else {
        working.omissions.push(nextOmission);
        working.omissions.sort((a, b) => compareOrdinal(a.path, b.path));
      }
      assembled = assembleRequest({ evidence: working, pr: validPr, repository: repo });
      continue;
    }

    if (working.sourceWindows.length > 0) {
      const dropIndex = pickWindowDropIndex(working.sourceWindows);
      working.sourceWindows.splice(dropIndex, 1);
      working.sourceWindowsTruncated = true;
      droppedWindows += 1;
      assembled = assembleRequest({ evidence: working, pr: validPr, repository: repo });
      continue;
    }

    // Even the minimum request (full file inventory, 0 patches, 0 windows) exceeds maxBytes.
    const evidenceSummary = buildEvidenceSummary(working);
    const countsOnlyPayload = {
      additions: evidenceSummary.additions,
      binaryFiles: evidenceSummary.binaryFiles,
      deletions: evidenceSummary.deletions,
      filesChanged: evidenceSummary.filesChanged,
      kind: 'pr-explainer-counts-only',
      omissionsCount: evidenceSummary.omissions.length,
    };
    const countsOnlyBundleDigest = sha256Hex(canonicalJson(countsOnlyPayload));
    const countsOnlyRequestId = computeRequestId({
      bundleDigest: countsOnlyBundleDigest,
      pr: validPr,
      repository: repo,
    });
    return {
      byteLength: assembled.byteLength,
      countsOnlyBundleDigest,
      countsOnlyRequestId,
      droppedPatches,
      droppedWindows,
      evidenceSummary,
      fitted: false,
      hasCitableText: false,
      reason: 'request_too_large',
      request: null,
    };
  }

  const evidenceSummary = buildEvidenceSummary(working);
  const hasCitableText = working.sourceWindows.length > 0;
  const fallbackReason = hasCitableText ? null : initialHadCitableText ? 'request_too_large' : 'no_text_evidence';

  return {
    byteLength: assembled.byteLength,
    droppedPatches,
    droppedWindows,
    evidenceSummary,
    fitted: true,
    hasCitableText,
    reason: fallbackReason,
    request: assembled.request,
    serialized: assembled.serialized,
  };
}

/**
 * End-to-end request builder: resolves comparison base, collects local evidence via
 * `collectPrEvidence()` when `rawBundle` is not supplied, projects into v1 wire format,
 * and fits within the 98,304-byte serialized cap.
 */
export function buildRequest({
  repoRoot = process.cwd(),
  repository,
  pr,
  rawBundle = null,
  evidence = null,
  maxBytes = MAX_REQUEST_BYTES,
  env = process.env,
}) {
  const repo = validateRepository(repository);
  const baseSha = validateSha('pr.baseSha', pr.baseSha);
  const headSha = validateSha('pr.headSha', pr.headSha);

  let comparisonBaseSha = pr.comparisonBaseSha ? validateSha('pr.comparisonBaseSha', pr.comparisonBaseSha) : null;
  let isDivergent = comparisonBaseSha !== null && comparisonBaseSha !== baseSha;

  if (!comparisonBaseSha) {
    const resolved = resolveComparisonBase({ allowNonAncestor: true, baseSha, env, headSha, repoRoot });
    comparisonBaseSha = resolved.comparisonBaseSha;
    isDivergent = resolved.isDivergent;
  }

  const bundle =
    rawBundle ??
    evidence ??
    collectPrEvidence(
      {
        allowNonAncestor: false,
        baseSha: comparisonBaseSha,
        headSha,
        maxFilePatchBytes: COLLECTOR_LIMITS.maxFilePatchBytes,
        maxSourceWindows: COLLECTOR_LIMITS.maxSourceWindows,
        maxTotalPatchBytes: COLLECTOR_LIMITS.maxTotalPatchBytes,
        repoRoot,
      },
      env
    );

  const projected = projectEvidence(bundle, {
    allowedCommitShas: [headSha, comparisonBaseSha],
  });
  const resolvedPr = {
    baseSha,
    comparisonBaseSha,
    headSha,
    number: pr.number,
  };

  if (!projected.inventoryRepresentable) {
    const rawFiles = Array.isArray(bundle.files) ? bundle.files : [];
    const evidenceSummary = buildEvidenceSummary(projected.evidence, rawFiles);
    const countsOnlyPayload = {
      additions: evidenceSummary.additions,
      binaryFiles: evidenceSummary.binaryFiles,
      deletions: evidenceSummary.deletions,
      filesChanged: evidenceSummary.filesChanged,
      kind: 'pr-explainer-counts-only-unrepresentable',
      omissionsCount: evidenceSummary.omissions.length,
    };
    const countsOnlyBundleDigest = sha256Hex(canonicalJson(countsOnlyPayload));
    const countsOnlyRequestId = computeRequestId({
      bundleDigest: countsOnlyBundleDigest,
      pr: resolvedPr,
      repository: repo,
    });
    return {
      byteLength: 0,
      countsOnlyBundleDigest,
      countsOnlyRequestId,
      droppedPatches: 0,
      droppedWindows: 0,
      evidenceSummary,
      fitted: false,
      hasCitableText: false,
      inventoryRepresentable: false,
      isDivergent,
      pr: resolvedPr,
      reason: 'no_text_evidence',
      request: null,
    };
  }

  const fitted = fitRequest({
    evidence: projected.evidence,
    maxBytes,
    pr: resolvedPr,
    repository: repo,
  });

  return {
    ...fitted,
    inventoryRepresentable: true,
    isDivergent,
    pr: resolvedPr,
  };
}

/**
 * Strip at most ONE complete outer JSON code fence (` ```json ... ``` ` or ` ``` ... ``` `).
 * Never extracts JSON from surrounding prose (fail closed).
 */
export function stripSingleOuterJsonFence(rawText) {
  if (typeof rawText !== 'string') {
    return null;
  }
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  const fenceMatch = /^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  if (!fenceMatch) {
    return null;
  }
  const inner = fenceMatch[1].trim();
  // Reject multiple fences or non-object payloads.
  if (inner.includes('```') || !inner.startsWith('{') || !inner.endsWith('}')) {
    return null;
  }
  return inner;
}

function validateCallbackUrl(urlString, expectedOrigin) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error('INVALID_CALLBACK_URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('CALLBACK_MUST_BE_HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('CALLBACK_EMBEDDED_CREDENTIALS_FORBIDDEN');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw new Error('CALLBACK_PATH_REQUIRED');
  }
  // Fail closed when callback URL is configured without an explicit HTTPS origin pin.
  if (typeof expectedOrigin !== 'string' || expectedOrigin.trim().length === 0) {
    throw new Error('MISSING_EXPECTED_ORIGIN');
  }
  let expected;
  try {
    expected = new URL(expectedOrigin.trim());
  } catch {
    throw new Error('INVALID_EXPECTED_ORIGIN');
  }
  if (expected.protocol !== 'https:' || expected.username || expected.password || expected.search || expected.hash) {
    throw new Error('INVALID_EXPECTED_ORIGIN');
  }
  if (parsed.origin !== expected.origin) {
    throw new Error('CALLBACK_ORIGIN_MISMATCH');
  }
  if (expected.pathname && expected.pathname !== '/') {
    const prefix = expected.pathname.endsWith('/') ? expected.pathname : `${expected.pathname}/`;
    if (parsed.pathname !== expected.pathname && !parsed.pathname.startsWith(prefix)) {
      throw new Error('CALLBACK_ORIGIN_MISMATCH');
    }
  }
  return parsed;
}

async function readBoundedResponseText(response, maxBytes) {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const chunk = value instanceof Uint8Array ? value : Buffer.from(value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { bytes: totalBytes, exceeded: true, text: '' };
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock();
    }
    return { bytes: totalBytes, exceeded: false, text: Buffer.concat(chunks).toString('utf8') };
  }

  const rawText = await response.text();
  const bytes = Buffer.byteLength(rawText, 'utf8');
  if (bytes > maxBytes) {
    return { bytes, exceeded: true, text: '' };
  }
  return { bytes, exceeded: false, text: rawText };
}

/**
 * Invoke the deployed analysis service HTTP callback once (NO automatic POST retry).
 * Enforces HTTPS-only exact origin, `redirect: 'error'`, 110s deadline,
 * 65,536-byte streamed response cap, and strict non-sensitive error reporting.
 */
export async function invokeOtto({
  url,
  expectedOrigin = null,
  request,
  deadlineMs = OTTO_DEADLINE_MS,
  maxResponseBytes = MAX_RESPONSE_BYTES,
  fetchImpl = globalThis.fetch,
}) {
  const startedAt = Date.now();
  if (!url || typeof url !== 'string' || url.trim().length === 0) {
    return { durationMs: 0, errorCode: 'UNCONFIGURED', ok: false, reason: 'unconfigured', responseBytes: 0, status: null };
  }

  try {
    validateCallbackUrl(url, expectedOrigin);
  } catch (err) {
    return {
      durationMs: Date.now() - startedAt,
      errorCode: err instanceof Error ? err.message : 'INVALID_CALLBACK_URL',
      ok: false,
      reason: 'unconfigured',
      responseBytes: 0,
      status: null,
    };
  }

  const body = canonicalJson(request);
  const requestBytes = Buffer.byteLength(body, 'utf8');
  if (requestBytes > MAX_REQUEST_BYTES) {
    return {
      durationMs: Date.now() - startedAt,
      errorCode: 'PAYLOAD_TOO_LARGE',
      ok: false,
      reason: 'request_too_large',
      responseBytes: 0,
      status: null,
    };
  }

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), deadlineMs);

  try {
    const response = await fetchImpl(url, {
      body,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
    });

    const bounded = await readBoundedResponseText(response, maxResponseBytes);
    const durationMs = Date.now() - startedAt;

    if (bounded.exceeded) {
      return {
        durationMs,
        errorCode: 'RESPONSE_TOO_LARGE',
        ok: false,
        reason: 'otto_invalid',
        responseBytes: bounded.bytes,
        status: response.status,
      };
    }

    if (response.status !== 200) {
      // Never leak raw infrastructure bodies; inspect only the fixed error.code field if JSON.
      let knownCode = `HTTP_${response.status}`;
      try {
        const parsedError = JSON.parse(bounded.text);
        if (typeof parsedError?.error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(parsedError.error.code)) {
          knownCode = parsedError.error.code;
        }
      } catch {
        // Ignore non-JSON infrastructure error body.
      }
      const reason = response.status === 413 ? 'request_too_large' : response.status === 502 ? 'otto_invalid' : 'otto_unavailable';
      return {
        durationMs,
        errorCode: knownCode,
        ok: false,
        reason,
        responseBytes: bounded.bytes,
        status: response.status,
      };
    }

    const jsonCandidate = stripSingleOuterJsonFence(bounded.text);
    if (!jsonCandidate) {
      return {
        durationMs,
        errorCode: 'MODEL_OUTPUT_INVALID',
        ok: false,
        reason: 'otto_invalid',
        responseBytes: bounded.bytes,
        status: 200,
      };
    }

    let payload;
    try {
      payload = JSON.parse(jsonCandidate);
    } catch {
      return {
        durationMs,
        errorCode: 'MODEL_OUTPUT_INVALID',
        ok: false,
        reason: 'otto_invalid',
        responseBytes: bounded.bytes,
        status: 200,
      };
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        durationMs,
        errorCode: 'MODEL_OUTPUT_INVALID',
        ok: false,
        reason: 'otto_invalid',
        responseBytes: bounded.bytes,
        status: 200,
      };
    }

    return {
      durationMs,
      errorCode: null,
      ok: true,
      payload,
      reason: null,
      responseBytes: bounded.bytes,
      status: 200,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const isAbort = err instanceof Error && (err.name === 'AbortError' || controller.signal.aborted);
    return {
      durationMs,
      errorCode: isAbort ? 'CALLER_TIMEOUT' : 'TRANSPORT_ERROR',
      ok: false,
      reason: 'otto_unavailable',
      responseBytes: 0,
      status: null,
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}
