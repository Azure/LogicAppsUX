/**
 * CLI orchestrator for the PR Explainer pipeline (`prepare`, `generate`, `publish`, `all`).
 *
 * Security & diagnostics invariants:
 * - Zero new npm dependencies; Node >=20 built-ins only.
 * - Writes strictly redacted `diagnostics.json` and `$GITHUB_STEP_SUMMARY` containing
 *   only fixed stage/outcome codes, byte counts, durations, dropped-citation counters,
 *   and non-secret request/run identifiers — NEVER secrets, callback URLs, raw API
 *   bodies, raw exceptions, or source evidence.
 * - Normal CI degrades cleanly to "Evidence-only fallback — automated review analysis unavailable" on missing
 *   configuration, analysis service timeout/failure, or unusable output.
 * - Strict mode (`--strict`) fails closed (non-zero exit) on degradation and publishes
 *   no fallback comment.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitHubApiClient, decideIdempotency, findSticky, recheckSnapshot, upsertSticky } from './publish.mjs';
import {
  formatPublicFallbackReason,
  normalizeValidRunId,
  RENDERER_VERSION,
  renderStickyComment,
  stripArtifactRunLink,
} from './render-comment.mjs';
import { renderExplainerHtml } from './render-html.mjs';
import { buildRequest, invokeOtto, MAX_REQUEST_BYTES } from './request.mjs';
import { createCounters, verifyResult } from './verify.mjs';

const VALID_MODES = new Set(['all', 'generate', 'prepare', 'publish']);
const SHA40_REGEX = /^[0-9a-f]{40}$/;
const MS_PER_DAY = 86_400_000;
const DEFAULT_SAS_WARN_WINDOW_DAYS = 7;

/**
 * Inspect the `se` (SAS expiry) query parameter on the analysis service callback URL and return a
 * strictly redacted warning descriptor when expired or within `warnWindowDays` of expiry.
 *
 * Security invariants:
 * - Never throws on empty or malformed URLs.
 * - Never echoes the callback URL, origin, path, `sig=`, or raw `se` parameter value.
 */
export function inspectSasExpiry(callbackUrl, { nowMs = Date.now(), warnWindowDays = DEFAULT_SAS_WARN_WINDOW_DAYS } = {}) {
  if (typeof callbackUrl !== 'string' || callbackUrl.trim() === '') {
    return null;
  }
  if (!Number.isFinite(nowMs) || !Number.isFinite(warnWindowDays) || warnWindowDays < 0) {
    return null;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(callbackUrl);
  } catch {
    return null;
  }

  // Look up `se` case-insensitively (Azure SAS tokens format `se` with .NET "o" ISO-8601 UTC).
  let rawSe = null;
  for (const [key, value] of parsedUrl.searchParams.entries()) {
    if (key.toLowerCase() === 'se') {
      rawSe = value;
      break;
    }
  }
  if (!rawSe || rawSe.trim() === '') {
    return null;
  }

  const expiresAtMs = Date.parse(rawSe);
  if (!Number.isFinite(expiresAtMs)) {
    return null;
  }

  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs > warnWindowDays * MS_PER_DAY) {
    return null;
  }

  const expired = remainingMs <= 0;
  return {
    daysRemaining: expired ? 0 : Math.ceil(remainingMs / MS_PER_DAY),
    expiresAt: new Date(expiresAtMs).toISOString(),
    status: expired ? 'expired' : 'expiring_soon',
  };
}

/**
 * Format a concise GitHub Markdown `[!WARNING]` alert for `$GITHUB_STEP_SUMMARY`
 * advising secret rotation in the `PR-CI` GitHub Environment without exposing
 * internal service names or secret identifiers.
 */
export function formatSasExpirySummaryWarning(warning) {
  if (!warning || typeof warning !== 'object') {
    return '';
  }
  const expiresAt = typeof warning.expiresAt === 'string' ? warning.expiresAt : 'unknown';
  if (warning.status === 'expired') {
    return [
      '> [!WARNING]',
      `> PR Review Helper callback SAS token expired on \`${expiresAt}\`. Rotate the callback URL secret in the \`PR-CI\` GitHub Environment.`,
    ].join('\n');
  }
  const days = Number.isFinite(warning.daysRemaining) ? warning.daysRemaining : 0;
  const unit = days === 1 ? 'day' : 'days';
  return [
    '> [!WARNING]',
    `> PR Review Helper callback SAS token expires in ${days} ${unit} (\`${expiresAt}\`). Rotate the callback URL secret in the \`PR-CI\` GitHub Environment.`,
  ].join('\n');
}

function parsePositiveInt(raw, flagName) {
  if (!/^[1-9]\d*$/.test(String(raw))) {
    throw new Error(`Invalid ${flagName}: expected positive integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid ${flagName}: integer out of safe range.`);
  }
  return value;
}

export function parseRunArgs(argv) {
  const options = {
    artifactUploaded: process.env.PR_EXPLAINER_ARTIFACT_UPLOADED !== 'false',
    baseSha: null,
    dryRun: false,
    headSha: null,
    host: null,
    mode: 'all',
    name: null,
    outDir: null,
    owner: null,
    prNumber: null,
    repoRoot: process.cwd(),
    runId: normalizeValidRunId(process.env.GITHUB_RUN_ID),
    strict: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode') {
      const value = argv[++i];
      if (!VALID_MODES.has(value)) {
        throw new Error(`Invalid --mode: expected one of ${[...VALID_MODES].join(', ')}.`);
      }
      options.mode = value;
    } else if (arg === '--base') {
      options.baseSha = argv[++i];
    } else if (arg === '--head') {
      options.headSha = argv[++i];
    } else if (arg === '--pr') {
      options.prNumber = parsePositiveInt(argv[++i], '--pr');
    } else if (arg === '--out-dir') {
      options.outDir = argv[++i];
    } else if (arg === '--repo-root') {
      options.repoRoot = argv[++i];
    } else if (arg === '--host') {
      options.host = argv[++i];
    } else if (arg === '--owner') {
      options.owner = argv[++i];
    } else if (arg === '--name') {
      options.name = argv[++i];
    } else if (arg === '--run-id') {
      const validRunId = normalizeValidRunId(argv[++i]);
      if (!validRunId) {
        throw new Error('Invalid --run-id: expected digits matching /^[1-9][0-9]{0,19}$/.');
      }
      options.runId = validRunId;
    } else if (arg === '--strict') {
      options.strict = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--artifact-uploaded') {
      const raw = argv[++i];
      options.artifactUploaded = raw !== 'false';
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return options;
}

function readJsonIfExists(filePath) {
  if (!filePath || !existsSync(filePath)) {
    return null;
  }
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function resolveRepositoryFromEnv(options) {
  const ghRepo = process.env.GITHUB_REPOSITORY ?? '';
  const [envOwner, envName] = ghRepo.includes('/') ? ghRepo.split('/', 2) : [null, null];
  let defaultHost = 'github.com';
  if (process.env.GITHUB_SERVER_URL) {
    try {
      defaultHost = new URL(process.env.GITHUB_SERVER_URL).hostname;
    } catch {
      defaultHost = 'github.com';
    }
  }
  const host = options.host ?? process.env.PR_EXPLAINER_HOST ?? defaultHost;
  const owner = options.owner ?? envOwner ?? 'Azure';
  const name = options.name ?? envName ?? 'LogicAppsUX';
  return { host, name, owner };
}

/**
 * Construct strictly redacted diagnostics payload (zero secrets, URLs, raw bodies, or source).
 */
export function buildDiagnostics({
  stage,
  outcome,
  mode,
  fallbackReason = null,
  requestId = null,
  bundleDigest = null,
  pr = null,
  requestBytes = 0,
  responseBytes = 0,
  commentBytes = 0,
  htmlBytes = 0,
  durationMs = 0,
  counters = createCounters(),
  publishAction = null,
  duplicateCommentCount = 0,
  runId = null,
  sasExpiryWarning = null,
  strict = false,
}) {
  return {
    bundleDigest,
    commentBytes,
    counters,
    durationMs,
    duplicateCommentCount,
    fallbackReason,
    htmlBytes,
    mode,
    outcome,
    pr: pr
      ? {
          baseSha: pr.baseSha,
          comparisonBaseSha: pr.comparisonBaseSha,
          headSha: pr.headSha,
          number: pr.number,
        }
      : null,
    publishAction,
    rendererVersion: RENDERER_VERSION,
    requestBytes,
    requestId,
    responseBytes,
    runId: normalizeValidRunId(runId),
    sasExpiryWarning: sasExpiryWarning ?? null,
    schemaVersion: 1,
    stage,
    strict: Boolean(strict),
  };
}

/**
 * Format a concise, redacted Markdown summary suitable for `$GITHUB_STEP_SUMMARY`.
 * Emits the SAS expiry warning once on `stage: 'generate'` by default (or when explicitly
 * enabled for `--mode all`) so separate `publish` runs do not duplicate it.
 */
export function formatStepSummary(diagnostics, { includeSasWarning = diagnostics?.stage === 'generate' } = {}) {
  const publicFallbackReason = diagnostics.fallbackReason ? formatPublicFallbackReason(diagnostics.fallbackReason) : 'none';
  const lines = [
    '### PR Review Helper Diagnostics',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Stage | \`${diagnostics.stage}\` |`,
    `| Outcome | \`${diagnostics.outcome}\` |`,
    `| Mode | \`${diagnostics.mode}\` |`,
    `| Fallback reason | \`${publicFallbackReason}\` |`,
    `| Request ID | \`${diagnostics.requestId ?? 'n/a'}\` |`,
    `| Request bytes | ${diagnostics.requestBytes} / ${MAX_REQUEST_BYTES} |`,
    `| Comment bytes | ${diagnostics.commentBytes} |`,
    `| HTML bytes | ${diagnostics.htmlBytes} |`,
    `| Duration (ms) | ${diagnostics.durationMs} |`,
    `| Publish action | \`${diagnostics.publishAction ?? 'none'}\` |`,
  ];
  const sasWarningBlock = includeSasWarning ? formatSasExpirySummaryWarning(diagnostics?.sasExpiryWarning) : '';
  if (sasWarningBlock) {
    lines.push('', sasWarningBlock);
  }
  return `${lines.join('\n')}\n`;
}

function writeStepSummaryIfConfigured(diagnostics, summaryPath = process.env.GITHUB_STEP_SUMMARY, options = undefined) {
  if (!summaryPath) {
    return;
  }
  appendFileSync(summaryPath, formatStepSummary(diagnostics, options), 'utf8');
}

function summarizeEvidence(evidence) {
  const rawFiles = Array.isArray(evidence?.files) ? evidence.files : [];
  let additions = 0;
  let deletions = 0;
  let binaryFiles = 0;
  const files = [];
  for (const file of rawFiles) {
    const binary = Boolean(file.binary);
    const fileAdditions = !binary && Number.isSafeInteger(file.additions) ? file.additions : 0;
    const fileDeletions = !binary && Number.isSafeInteger(file.deletions) ? file.deletions : 0;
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
    omissions: Array.isArray(evidence?.omissions) ? evidence.omissions : [],
    sourceWindowsTruncated: Boolean(evidence?.sourceWindowsTruncated),
  };
}

/**
 * Stage 1 (`prepare`): resolve comparison base, collect & fit bounded evidence, and
 * check existing sticky comment metadata so matching live results skip analysis cleanly.
 */
export async function prepare({
  repoRoot = process.cwd(),
  repository,
  prNumber,
  baseSha,
  headSha,
  outDir = null,
  api = null,
  expectedBotId = null,
  runId = null,
  strict = false,
}) {
  const startedAt = Date.now();
  if (!SHA40_REGEX.test(baseSha ?? '') || !SHA40_REGEX.test(headSha ?? '')) {
    throw new Error('prepare() requires valid 40-char lowercase --base and --head SHAs.');
  }

  let built;
  try {
    const rawBuilt = buildRequest({
      pr: { baseSha, headSha, number: prNumber },
      repoRoot,
      repository,
    });
    const isLive = Boolean(rawBuilt.fitted && rawBuilt.hasCitableText && rawBuilt.request);
    built = {
      bundleDigest: rawBuilt.request?.bundleDigest ?? rawBuilt.countsOnlyBundleDigest ?? null,
      evidenceSummary: rawBuilt.evidenceSummary ?? summarizeEvidence(rawBuilt.request?.evidence),
      fallbackReason: isLive ? null : (rawBuilt.reason ?? 'no_text_evidence'),
      isDivergent: Boolean(rawBuilt.isDivergent),
      mode: isLive ? 'live' : 'fallback',
      ok: true,
      pr: rawBuilt.pr,
      reason: null,
      request: isLive ? rawBuilt.request : null,
      requestId: rawBuilt.request?.requestId ?? rawBuilt.countsOnlyRequestId ?? null,
      serializedBytes: rawBuilt.byteLength ?? 0,
    };
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'unsupported_history') {
      built = {
        bundleDigest: null,
        evidenceSummary: null,
        fallbackReason: null,
        isDivergent: false,
        mode: 'unsupported',
        ok: false,
        pr: { baseSha, comparisonBaseSha: baseSha, headSha, number: prNumber },
        reason: 'unsupported_history',
        request: null,
        requestId: null,
        serializedBytes: 0,
      };
    } else {
      throw err;
    }
  }

  let existingSticky = null;
  let idempotency = { reason: 'no_api_client', skipOtto: false, skipWrite: false };
  if (api && built.ok && built.requestId) {
    existingSticky = await findSticky({
      api,
      expectedBotId,
      host: repository.host,
      owner: repository.owner,
      prNumber,
      repo: repository.name,
    });
    idempotency = decideIdempotency(existingSticky.primary, {
      rendererVersion: RENDERER_VERSION,
      requestId: built.requestId,
      targetMode: built.mode,
      targetReason: built.fallbackReason,
    });
  }

  const normalizedRunId = normalizeValidRunId(runId);
  const state = {
    built,
    existingSticky,
    idempotency,
    repository,
    runId: normalizedRunId,
    strict: Boolean(strict),
  };

  const prepareOutcome = !built.ok
    ? built.reason
    : idempotency.skipOtto
      ? 'skipped_live_match'
      : idempotency.reason === 'skipped_preserve_live'
        ? 'skipped_preserve_live'
        : idempotency.skipWrite
          ? 'skipped_fallback_match'
          : 'prepared';

  const diagnostics = buildDiagnostics({
    bundleDigest: built.bundleDigest ?? null,
    durationMs: Date.now() - startedAt,
    duplicateCommentCount: existingSticky?.duplicateIds?.length ?? 0,
    fallbackReason: built.ok ? built.fallbackReason : built.reason,
    mode: built.mode ?? 'unsupported',
    outcome: prepareOutcome,
    pr: built.pr ?? { baseSha, comparisonBaseSha: baseSha, headSha, number: prNumber },
    requestBytes: built.serializedBytes ?? 0,
    requestId: built.requestId ?? null,
    runId: normalizedRunId,
    stage: 'prepare',
    strict,
  });

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeJson(path.join(outDir, 'prepared-state.json'), state);
    writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
  }

  return { diagnostics, state };
}

/**
 * Override any serialized `runAttempt` on `eligibilityInput` with the live
 * `GITHUB_RUN_ATTEMPT` environment variable when set so rerunning only the failed
 * `explain` job cannot reuse preflight's cached `runAttempt: 1` on attempt > 1.
 */
export function withLiveRunAttempt(eligibilityInput, env = process.env) {
  if (!eligibilityInput || typeof eligibilityInput !== 'object') {
    return eligibilityInput;
  }
  const rawAttempt = env?.GITHUB_RUN_ATTEMPT;
  if (rawAttempt === undefined || rawAttempt === null || String(rawAttempt).trim() === '') {
    return eligibilityInput;
  }
  const parsed = Number(rawAttempt);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return { ...eligibilityInput, runAttempt: Number.NaN };
  }
  return { ...eligibilityInput, runAttempt: parsed };
}

/**
 * Stage 2 (`generate`): recheck live PR eligibility/snapshot before invoking the analysis service,
 * invoke the analysis service (when eligible and live), verify output independently, and render
 * `comment.md`, offline `index.html` (live mode only), and redacted `diagnostics.json`.
 */
export async function generate({
  state,
  outDir = null,
  endpointUrl = process.env.OTTO_PR_EXPLAINER_URL ?? '',
  expectedOrigin = process.env.OTTO_PR_EXPLAINER_ORIGIN ?? '',
  fetchImpl = globalThis.fetch,
  api = null,
  eligibilityInput = null,
  dryRun = false,
  strict = false,
  runId = null,
  includeSourceWindows = false,
}) {
  const startedAt = Date.now();
  const effectiveRunId = normalizeValidRunId(runId) ?? normalizeValidRunId(state.runId);
  const built = state.built;
  const repository = state.repository;
  // Evaluate SAS expiry up front before any early return so every run reaching `generate`
  // surfaces an expiring/expired token warning in the job summary (even on skips/aborts).
  const sasExpiryWarning = inspectSasExpiry(endpointUrl);

  if (!built.ok) {
    // Unsupported history (zero or multiple merge bases): NEVER publish in any mode.
    const diagnostics = buildDiagnostics({
      durationMs: Date.now() - startedAt,
      fallbackReason: null,
      mode: 'unsupported',
      outcome: built.reason,
      pr: built.pr ?? null,
      runId: effectiveRunId,
      sasExpiryWarning,
      stage: 'generate',
      strict,
    });
    if (outDir) {
      writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
    }
    return { comment: null, diagnostics, html: null, ok: !strict, shouldPublish: false };
  }

  if (state.idempotency?.skipOtto || state.idempotency?.skipWrite) {
    const isPreserveLiveSkip = state.idempotency?.reason === 'skipped_preserve_live';
    const isFallbackSkip = !state.idempotency.skipOtto && !isPreserveLiveSkip && built.mode === 'fallback';
    const outcome = isPreserveLiveSkip ? 'skipped_preserve_live' : isFallbackSkip ? 'skipped_fallback_match' : 'skipped_live_match';
    const diagnostics = buildDiagnostics({
      bundleDigest: built.bundleDigest,
      durationMs: Date.now() - startedAt,
      duplicateCommentCount: state.existingSticky?.duplicateIds?.length ?? 0,
      fallbackReason: isFallbackSkip || isPreserveLiveSkip ? built.fallbackReason : null,
      mode: isFallbackSkip ? 'fallback' : 'live',
      outcome,
      pr: built.pr,
      requestBytes: built.serializedBytes,
      requestId: built.requestId,
      runId: isFallbackSkip || isPreserveLiveSkip ? null : effectiveRunId,
      sasExpiryWarning,
      stage: 'generate',
      strict,
    });
    if (outDir) {
      writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
    }
    // Identical fallback comments (and fallback runs preserving an older live sticky) must
    // still fail `--strict`; only confirmed live matches pass strict mode via idempotency.
    return { comment: null, diagnostics, html: null, ok: isFallbackSkip || isPreserveLiveSkip ? !strict : true, shouldPublish: false };
  }

  let mode = built.mode;
  let fallbackReason = built.fallbackReason ?? null;
  let verifiedResult = null;
  let counters = createCounters();
  let responseBytes = 0;

  if (mode === 'live') {
    // Recheck live PR approval/freshness BEFORE transmitting any evidence to the analysis
    // service so a revoked fork approval or moved head SHA aborts without calling it.
    if (api && eligibilityInput && !dryRun) {
      const freshness = await recheckSnapshot({
        api,
        eligibilityInput: withLiveRunAttempt(eligibilityInput),
        expectedBaseSha: built.pr.baseSha,
        expectedHeadSha: built.pr.headSha,
        owner: repository.owner,
        prNumber: built.pr.number,
        repo: repository.name,
      });
      if (!freshness.fresh) {
        const diagnostics = buildDiagnostics({
          bundleDigest: built.bundleDigest,
          durationMs: Date.now() - startedAt,
          duplicateCommentCount: state.existingSticky?.duplicateIds?.length ?? 0,
          mode: 'aborted',
          outcome: `aborted_${freshness.reason}`,
          pr: built.pr,
          publishAction: 'aborted',
          requestBytes: built.serializedBytes,
          requestId: built.requestId,
          runId: effectiveRunId,
          sasExpiryWarning,
          stage: 'generate',
          strict,
        });
        if (outDir) {
          writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
        }
        return { comment: null, diagnostics, html: null, ok: true, shouldPublish: false };
      }
    }

    if (!endpointUrl) {
      mode = 'fallback';
      fallbackReason = 'unconfigured';
    } else {
      const invocation = await invokeOtto({
        expectedOrigin: expectedOrigin || null,
        fetchImpl,
        request: built.request,
        url: endpointUrl,
      });
      responseBytes = invocation.responseBytes ?? 0;
      if (!invocation.ok) {
        mode = 'fallback';
        fallbackReason = invocation.reason;
      } else {
        const verification = verifyResult(invocation.payload, built.request);
        counters = verification.counters;
        if (!verification.ok) {
          mode = 'fallback';
          fallbackReason = verification.reason;
        } else {
          verifiedResult = verification.result;
          fallbackReason = null;
        }
      }
    }
  }

  // Strict mode fails closed on any degradation and publishes no fallback.
  if (strict && mode !== 'live') {
    const diagnostics = buildDiagnostics({
      bundleDigest: built.bundleDigest,
      counters,
      durationMs: Date.now() - startedAt,
      duplicateCommentCount: state.existingSticky?.duplicateIds?.length ?? 0,
      fallbackReason,
      mode: 'fallback',
      outcome: 'strict_failed',
      pr: built.pr,
      requestBytes: built.serializedBytes,
      requestId: built.requestId,
      responseBytes,
      runId: effectiveRunId,
      sasExpiryWarning,
      stage: 'generate',
      strict: true,
    });
    if (outDir) {
      writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
    }
    return { comment: null, diagnostics, html: null, ok: false, shouldPublish: false };
  }

  if (mode === 'live' && !effectiveRunId) {
    throw new Error('Live sticky comment requires a valid numeric runId matching /^[1-9][0-9]{0,19}$/.');
  }

  // Close the post-analysis pre-artifact TOCTOU gap: recheck live PR freshness and maintainer
  // approval immediately after the analysis service returns and BEFORE rendering/writing
  // `bundle/index.html` or returning `shouldPublish: true`, so a mid-generation push, close,
  // draft conversion, or approval revocation aborts cleanly without uploading a stale artifact.
  if (mode === 'live' && api && eligibilityInput && !dryRun) {
    const postFreshness = await recheckSnapshot({
      api,
      eligibilityInput: withLiveRunAttempt(eligibilityInput),
      expectedBaseSha: built.pr.baseSha,
      expectedHeadSha: built.pr.headSha,
      owner: repository.owner,
      prNumber: built.pr.number,
      repo: repository.name,
    });
    if (!postFreshness.fresh) {
      const diagnostics = buildDiagnostics({
        bundleDigest: built.bundleDigest,
        counters,
        durationMs: Date.now() - startedAt,
        duplicateCommentCount: state.existingSticky?.duplicateIds?.length ?? 0,
        mode: 'aborted',
        outcome: `aborted_${postFreshness.reason}`,
        pr: built.pr,
        publishAction: 'aborted',
        requestBytes: built.serializedBytes,
        requestId: built.requestId,
        responseBytes,
        runId: effectiveRunId,
        sasExpiryWarning,
        stage: 'generate',
        strict,
      });
      if (outDir) {
        writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
      }
      return { comment: null, diagnostics, html: null, ok: true, shouldPublish: false };
    }
  }

  const comment = renderStickyComment({
    bundleDigest: built.bundleDigest,
    evidenceSummary: built.evidenceSummary,
    mode,
    pr: built.pr,
    reason: fallbackReason,
    repository,
    request: built.request,
    requestId: built.requestId,
    result: verifiedResult,
    runId: mode === 'live' ? effectiveRunId : null,
  });

  // Only render and write the offline HTML bundle in live mode; fallback runs skip artifact upload.
  const html =
    mode === 'live'
      ? renderExplainerHtml({
          evidenceSummary: built.evidenceSummary,
          includeSourceWindows,
          mode,
          pr: built.pr,
          reason: fallbackReason,
          repository,
          request: built.request,
          result: verifiedResult,
          runId: effectiveRunId,
        })
      : null;

  const commentBytes = Buffer.byteLength(comment, 'utf8');
  const htmlBytes = html ? Buffer.byteLength(html, 'utf8') : 0;

  const diagnostics = buildDiagnostics({
    bundleDigest: built.bundleDigest,
    commentBytes,
    counters,
    durationMs: Date.now() - startedAt,
    duplicateCommentCount: state.existingSticky?.duplicateIds?.length ?? 0,
    fallbackReason,
    htmlBytes,
    mode,
    outcome: mode === 'live' ? 'generated_live' : 'generated_fallback',
    pr: built.pr,
    requestBytes: built.serializedBytes,
    requestId: built.requestId,
    responseBytes,
    runId: mode === 'live' ? effectiveRunId : null,
    sasExpiryWarning,
    stage: 'generate',
    strict,
  });

  if (outDir) {
    const bundleDir = path.join(outDir, 'bundle');
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(path.join(outDir, 'comment.md'), comment, 'utf8');
    if (mode === 'live' && html !== null) {
      writeFileSync(path.join(bundleDir, 'index.html'), html, 'utf8');
    }
    writeJson(path.join(bundleDir, 'diagnostics.json'), diagnostics);
    writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
  }

  return { comment, diagnostics, html, ok: true, shouldPublish: true };
}

/**
 * Stage 3 (`publish`): gate the workflow-run artifact link on upload success, recheck live
 * PR freshness & eligibility immediately before write, and upsert the sticky PR comment.
 */
export async function publish({
  state,
  comment,
  diagnostics: prevDiagnostics,
  api = null,
  expectedBotId = null,
  eligibilityInput = null,
  artifactUploaded = true,
  dryRun = false,
  strict = false,
  outDir = null,
}) {
  const startedAt = Date.now();
  const isLiveSkip = prevDiagnostics?.outcome === 'skipped_live_match';
  const isFallbackSkip = prevDiagnostics?.outcome === 'skipped_fallback_match';
  const isPreserveLiveSkip = prevDiagnostics?.outcome === 'skipped_preserve_live';
  const isAborted = Boolean(prevDiagnostics?.outcome?.startsWith('aborted_'));
  const skipOutcome = isLiveSkip || isFallbackSkip || isPreserveLiveSkip || isAborted;

  if (!comment || !prevDiagnostics || skipOutcome) {
    // In strict mode, only a confirmed live match or intentional abort succeeds;
    // a skipped fallback match (or preserved older live sticky during fallback) MUST fail closed.
    return {
      diagnostics: prevDiagnostics,
      ok: !strict || isLiveSkip || isAborted,
      publishResult: { action: 'skipped', reason: isPreserveLiveSkip ? 'skipped_preserve_live' : 'nothing_to_publish' },
    };
  }

  // When artifact upload did not succeed for a live comment: fail closed in strict mode,
  // or strip the workflow-run artifact link before posting so the comment has no dead link.
  let finalComment = comment;
  if (prevDiagnostics.mode === 'live' && !artifactUploaded) {
    if (strict) {
      const diagnostics = {
        ...prevDiagnostics,
        durationMs: prevDiagnostics.durationMs + (Date.now() - startedAt),
        outcome: 'aborted_artifact_upload_failed',
        publishAction: 'aborted',
        stage: 'publish',
      };
      if (outDir) {
        writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
      }
      return { diagnostics, ok: false, publishResult: { action: 'aborted', reason: 'artifact_upload_failed' } };
    }
    finalComment = stripArtifactRunLink(comment);
  }

  if (api && eligibilityInput && !dryRun) {
    const freshness = await recheckSnapshot({
      api,
      eligibilityInput: withLiveRunAttempt(eligibilityInput),
      expectedBaseSha: state.built.pr.baseSha,
      expectedHeadSha: state.built.pr.headSha,
      owner: state.repository.owner,
      prNumber: state.built.pr.number,
      repo: state.repository.name,
    });
    if (!freshness.fresh) {
      const diagnostics = {
        ...prevDiagnostics,
        durationMs: prevDiagnostics.durationMs + (Date.now() - startedAt),
        outcome: `aborted_${freshness.reason}`,
        publishAction: 'aborted',
        stage: 'publish',
      };
      if (outDir) {
        writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
      }
      return { diagnostics, ok: true, publishResult: { action: 'aborted', reason: freshness.reason } };
    }
  }

  const publishResult = await upsertSticky({
    api,
    body: finalComment,
    dryRun: dryRun || !api,
    // Always re-read live PR comments before mutating so concurrent or stale `prepare`-time
    // sticky state cannot cause duplicate comments or stale overwrites.
    existingSticky: api && !dryRun ? null : state.existingSticky,
    expectedBotId,
    host: state.repository.host,
    owner: state.repository.owner,
    prNumber: state.built.pr.number,
    repo: state.repository.name,
  });

  const diagnostics = {
    ...prevDiagnostics,
    commentBytes: Buffer.byteLength(finalComment, 'utf8'),
    durationMs: prevDiagnostics.durationMs + (Date.now() - startedAt),
    duplicateCommentCount: publishResult.duplicateIds?.length ?? 0,
    outcome: publishResult.action === 'skipped' ? 'skipped_up_to_date' : 'published',
    publishAction: publishResult.action,
    stage: 'publish',
  };

  if (outDir) {
    writeJson(path.join(outDir, 'diagnostics.json'), diagnostics);
  }

  return { diagnostics, ok: true, publishResult };
}

/**
 * High-level orchestrator used by the CLI for `--mode prepare|generate|publish|all`.
 */
export async function run(argv = process.argv.slice(2)) {
  const options = parseRunArgs(argv);
  const repository = resolveRepositoryFromEnv(options);
  const outDir = options.outDir ? path.resolve(options.outDir) : path.resolve(options.repoRoot, '.pr-explainer-out');
  const token = process.env.GITHUB_TOKEN ?? '';
  const apiBaseUrl = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const api = token && !options.dryRun ? createGitHubApiClient({ apiBaseUrl, token }) : null;

  let eligibilityInput = null;
  if (process.env.PR_EXPLAINER_ELIGIBILITY_JSON) {
    eligibilityInput = withLiveRunAttempt(JSON.parse(process.env.PR_EXPLAINER_ELIGIBILITY_JSON));
  }

  if (options.mode === 'prepare') {
    const prepared = await prepare({
      api,
      baseSha: options.baseSha,
      headSha: options.headSha,
      outDir,
      prNumber: options.prNumber,
      repoRoot: options.repoRoot,
      repository,
      runId: options.runId,
      strict: options.strict,
    });
    writeStepSummaryIfConfigured(prepared.diagnostics);
    return { diagnostics: prepared.diagnostics, exitCode: !prepared.state.built.ok && options.strict ? 1 : 0 };
  }

  if (options.mode === 'generate') {
    const state = readJsonIfExists(path.join(outDir, 'prepared-state.json'));
    if (!state) {
      throw new Error(`Missing prepared-state.json in ${outDir}; run --mode prepare first.`);
    }
    const generated = await generate({
      api,
      dryRun: options.dryRun,
      eligibilityInput,
      outDir,
      runId: options.runId,
      state,
      strict: options.strict,
    });
    if (process.env.GITHUB_OUTPUT) {
      const outputMode = generated.shouldPublish ? generated.diagnostics.mode : 'skipped';
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `mode=${outputMode}\nshould_publish=${generated.shouldPublish ? 'true' : 'false'}\n`,
        'utf8'
      );
    }
    writeStepSummaryIfConfigured(generated.diagnostics);
    return { diagnostics: generated.diagnostics, exitCode: generated.ok ? 0 : 1 };
  }

  if (options.mode === 'publish') {
    const state = readJsonIfExists(path.join(outDir, 'prepared-state.json'));
    const prevDiagnostics = readJsonIfExists(path.join(outDir, 'diagnostics.json'));
    const commentPath = path.join(outDir, 'comment.md');
    const comment = existsSync(commentPath) ? readFileSync(commentPath, 'utf8') : null;
    if (!state || !prevDiagnostics) {
      throw new Error(`Missing prepared-state.json or diagnostics.json in ${outDir}.`);
    }
    const published = await publish({
      api,
      artifactUploaded: options.artifactUploaded,
      comment,
      diagnostics: prevDiagnostics,
      dryRun: options.dryRun,
      eligibilityInput,
      outDir,
      state,
      strict: options.strict,
    });
    // Separate `--mode publish` runs never duplicate the SAS warning already emitted in `generate`.
    writeStepSummaryIfConfigured(published.diagnostics, process.env.GITHUB_STEP_SUMMARY, { includeSasWarning: false });
    return { diagnostics: published.diagnostics, exitCode: published.ok ? 0 : 1 };
  }

  // `--mode all`: prepare -> generate -> publish
  const prepared = await prepare({
    api,
    baseSha: options.baseSha,
    headSha: options.headSha,
    outDir,
    prNumber: options.prNumber,
    repoRoot: options.repoRoot,
    repository,
    runId: options.runId,
    strict: options.strict,
  });
  const generated = await generate({
    api,
    dryRun: options.dryRun,
    eligibilityInput,
    outDir,
    runId: options.runId,
    state: prepared.state,
    strict: options.strict,
  });
  if (!generated.ok) {
    writeStepSummaryIfConfigured(generated.diagnostics);
    return { diagnostics: generated.diagnostics, exitCode: 1 };
  }
  const published = await publish({
    api,
    artifactUploaded: options.artifactUploaded,
    comment: generated.comment,
    diagnostics: generated.diagnostics,
    dryRun: options.dryRun,
    eligibilityInput,
    outDir,
    state: prepared.state,
    strict: options.strict,
  });
  // Emit the SAS expiry warning once in `--mode all` even when `publish` transitions stage to `publish`.
  writeStepSummaryIfConfigured(published.diagnostics, process.env.GITHUB_STEP_SUMMARY, { includeSasWarning: true });
  return { diagnostics: published.diagnostics, exitCode: published.ok ? 0 : 1 };
}

function safeRealpath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' && safeRealpath(fileURLToPath(import.meta.url)) === safeRealpath(process.argv[1]);

if (isDirectExecution) {
  run(process.argv.slice(2))
    .then(({ diagnostics, exitCode }) => {
      process.stdout.write(`${JSON.stringify(diagnostics)}\n`);
      process.exitCode = exitCode;
    })
    .catch((error) => {
      process.stderr.write(`pr-explainer error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
