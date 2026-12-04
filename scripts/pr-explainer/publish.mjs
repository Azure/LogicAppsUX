/**
 * GitHub PR eligibility gate, sticky-comment discovery, live freshness recheck,
 * and idempotent comment publisher with ambiguous-write reconciliation.
 *
 * Security & correctness invariants:
 * - Trusts sticky markers ONLY when authored by the host's exact Actions bot numeric ID
 *   (`41898282` on `github.com`, `44652` on `msft.ghe.com`) — never checks a `Bot` suffix.
 * - Same-repo PRs qualify on `pull_request_target` when the author holds `write`/`maintain`/`admin`
 *   collaborator permission (covering private org membership where `author_association` is
 *   `"CONTRIBUTOR"`) or has a trusted `author_association`, or via `external-approved` labeling.
 * - Public fork PRs targeting `main` auto-qualify on `opened`/`synchronize`/`reopened`/`ready_for_review`
 *   ONLY when the PR author, triggering actor, and personal (`User`-owned) fork owner all hold
 *   `write`/`maintain`/`admin` permission on this repository and exact `(base.sha, head.sha)` match.
 * - Other fork / external PRs qualify ONLY on a first-attempt (`runAttempt === 1`) `labeled`
 *   event adding `external-approved` by a `write`/`maintain`/`admin` actor whose live PR
 *   still carries the label and matches the exact `(base.sha, head.sha)` snapshot.
 *   Never inherited across `synchronize` pushes, never allowed via `workflow_dispatch`,
 *   and never allowed for private forks in v1.
 * - Live match on `(requestId, rendererVersion)` skips analysis and skips writes; fallback
 *   NEVER suppresses a now-eligible live attempt (only suppresses identical fallback rewrites).
 * - Multiple valid markers update the lowest comment ID and report duplicates without deleting.
 * - Ambiguous POST/PATCH errors reread and reconcile rather than blindly retrying mutations.
 */

import { COMMENT_MARKER, META_PREFIX, META_SUFFIX, RENDERER_VERSION } from './render-comment.mjs';

export const EXPECTED_BOT_IDS = Object.freeze({
  'github.com': 41898282,
  'msft.ghe.com': 44652,
});

export const APPROVAL_LABEL = 'external-approved';
const TRUSTED_ASSOCIATIONS = new Set(['COLLABORATOR', 'MEMBER', 'OWNER']);
const WRITE_OR_HIGHER_PERMISSIONS = new Set(['admin', 'maintain', 'write']);
const TRUSTED_FORK_AUTO_ACTIONS = new Set(['opened', 'ready_for_review', 'reopened', 'synchronize']);
const VALID_FALLBACK_REASONS = new Set(['no_text_evidence', 'otto_invalid', 'otto_unavailable', 'request_too_large', 'unconfigured']);
const SHA40_REGEX = /^[0-9a-f]{40}$/;
const DIGEST64_REGEX = /^[0-9a-f]{64}$/;
const RUN_ID_REGEX = /^[1-9][0-9]{0,19}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve the expected numeric GitHub Actions bot ID for a supported host.
 */
export function getExpectedBotId(host) {
  if (typeof host !== 'string' || !Object.prototype.hasOwnProperty.call(EXPECTED_BOT_IDS, host)) {
    throw new Error(`Unsupported GitHub host for bot verification: ${String(host)}`);
  }
  return EXPECTED_BOT_IDS[host];
}

/**
 * Parse and strictly validate the two-line versioned sticky comment header.
 * Returns null if the comment does not carry valid v1 markers and Sticky metadata.
 */
export function parseStickyMetadata(body) {
  if (typeof body !== 'string') {
    return null;
  }
  const normalized = body.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length < 2 || lines[0] !== COMMENT_MARKER) {
    return null;
  }
  const metaLine = lines[1];
  if (!metaLine.startsWith(META_PREFIX) || !metaLine.endsWith(META_SUFFIX)) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(metaLine.slice(META_PREFIX.length, metaLine.length - META_SUFFIX.length));
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) {
    return null;
  }
  const expectedKeys = ['bundleDigest', 'mode', 'pr', 'reason', 'rendererVersion', 'requestId', 'runId', 'schemaVersion'];
  const actualKeys = Object.keys(parsed).sort();
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((k, i) => k !== expectedKeys[i])) {
    return null;
  }
  if (
    parsed.schemaVersion !== 1 ||
    !Number.isSafeInteger(parsed.rendererVersion) ||
    parsed.rendererVersion < 1 ||
    !DIGEST64_REGEX.test(parsed.requestId ?? '') ||
    !DIGEST64_REGEX.test(parsed.bundleDigest ?? '')
  ) {
    return null;
  }
  if (!isPlainObject(parsed.pr)) {
    return null;
  }
  const prKeys = Object.keys(parsed.pr).sort();
  if (prKeys.join(',') !== 'baseSha,comparisonBaseSha,headSha,number') {
    return null;
  }
  if (
    !Number.isSafeInteger(parsed.pr.number) ||
    parsed.pr.number < 1 ||
    !SHA40_REGEX.test(parsed.pr.baseSha ?? '') ||
    !SHA40_REGEX.test(parsed.pr.headSha ?? '') ||
    !SHA40_REGEX.test(parsed.pr.comparisonBaseSha ?? '')
  ) {
    return null;
  }

  if (parsed.mode === 'live') {
    if (parsed.reason !== null || typeof parsed.runId !== 'string' || !RUN_ID_REGEX.test(parsed.runId)) {
      return null;
    }
    return parsed;
  }
  if (parsed.mode === 'fallback') {
    if (parsed.runId !== null || !VALID_FALLBACK_REASONS.has(parsed.reason)) {
      return null;
    }
    return parsed;
  }
  return null;
}

/**
 * Determine whether a PR comes from the same repository (not a fork/external head).
 */
export function isSameRepoPr(pr, repo) {
  if (!pr?.head?.repo || !pr?.base?.repo) {
    return false;
  }
  if (pr.head.repo.id !== undefined && pr.base.repo.id !== undefined) {
    return pr.head.repo.id === pr.base.repo.id;
  }
  const repoFull = (repo?.full_name ?? pr.base.repo.full_name ?? '').toLowerCase();
  const headFull = (pr.head.repo.full_name ?? '').toLowerCase();
  return repoFull.length > 0 && headFull === repoFull;
}

/**
 * Evaluate PR explainer authorization & public fork-PR TOCTOU rules.
 *
 * Security invariants:
 * - Closed PRs, draft PRs, and bot-authored PRs are never eligible.
 * - `workflow_dispatch` fails closed unless invoked on `refs/heads/main`.
 * - Same-repo PRs: eligible on `workflow_dispatch` (from `refs/heads/main`), or on
 *   `pull_request_target` when the author holds `write`/`maintain`/`admin` collaborator
 *   permission or a trusted repo association (`OWNER`/`MEMBER`/`COLLABORATOR`), or when
 *   explicitly labeled by a maintainer with write+ permission.
 * - Fork/external PRs:
 *   - Private forks are rejected in v1.
 *   - `workflow_dispatch` is rejected for forks.
 *   - Public forks targeting `main` on `opened`/`synchronize`/`reopened`/`ready_for_review`
 *     are auto-allowed ONLY when author, actor, and personal (`User`-owned) fork head owner
 *     all hold `write`/`maintain`/`admin` permission and exact `(eventBaseSha, eventHeadSha)`
 *     match `(pr.base.sha, pr.head.sha)` when provided (`public_fork_trusted_maintainer`).
 *   - Otherwise, ONLY first-attempt (`runAttempt === 1`) `pull_request_target` `labeled`
 *     events adding `external-approved` by an actor with `write`/`maintain`/`admin` permission,
 *     with the label still present on the live PR and exact `(eventBaseSha, eventHeadSha)`
 *     matching `(pr.base.sha, pr.head.sha)`, are eligible (`public_fork_label_approved`).
 *   - Later `synchronize` pushes on non-maintainer forks NEVER inherit a retained
 *     `external-approved` label.
 */
export function evaluateEligibility({
  eventName,
  eventAction = null,
  eventRef = null,
  runAttempt = 1,
  actorPermission = null,
  authorPermission = null,
  headOwnerPermission = null,
  authorLogin = null,
  authorType = null,
  isDraft = false,
  labelName = null,
  eventBaseSha = null,
  eventHeadSha = null,
  pr,
  repo,
  isPrivateRepo = false,
}) {
  if (!pr || typeof pr !== 'object') {
    return { eligible: false, isFork: false, reason: 'missing_pr' };
  }
  const sameRepo = isSameRepoPr(pr, repo);
  const isFork = !sameRepo;

  if (pr.state !== 'open') {
    return { eligible: false, isFork, reason: 'pr_not_open' };
  }
  // Defense-in-depth trigger gates: never run on draft PRs or bot-authored PRs.
  const prIsDraft = typeof pr.draft === 'boolean' ? pr.draft : Boolean(isDraft);
  if (prIsDraft) {
    return { eligible: false, isFork, reason: 'pr_draft' };
  }
  const resolvedAuthorType = pr.user?.type ?? authorType ?? null;
  const resolvedAuthorLogin = pr.user?.login ?? authorLogin ?? '';
  if (resolvedAuthorType === 'Bot' || /\[bot\]$/i.test(resolvedAuthorLogin)) {
    return { eligible: false, isFork, reason: 'bot_author' };
  }

  // Enforce default-branch base ref for pull_request_target so non-main/backport PRs
  // skip cleanly before entering the main-restricted `PR-CI` Environment.
  if (eventName === 'pull_request_target') {
    const baseBranchRef = typeof pr.base?.ref === 'string' && pr.base.ref.length > 0 ? pr.base.ref : null;
    if (baseBranchRef !== null && baseBranchRef !== 'main') {
      return { eligible: false, isFork, reason: 'non_default_base_branch' };
    }
    if (eventRef !== null && eventRef !== undefined && eventRef !== 'refs/heads/main') {
      return { eligible: false, isFork, reason: 'non_default_base_branch' };
    }
  }

  if (sameRepo) {
    if (eventName === 'workflow_dispatch') {
      if (eventRef !== null && eventRef !== undefined && eventRef !== 'refs/heads/main') {
        return { eligible: false, isFork: false, reason: 'dispatch_non_default_ref' };
      }
      return { eligible: true, isFork: false, reason: 'same_repo_dispatch' };
    }
    if (eventName !== 'pull_request_target') {
      return { eligible: false, isFork: false, reason: 'unsupported_event' };
    }
    if (eventAction === 'labeled') {
      // Enforce the same revocation and freshness guards as fork `labeled` events so
      // a removed label, stale rerun (`runAttempt > 1`), or moved commit SHA never publishes.
      if (Number(runAttempt) !== 1) {
        return { eligible: false, isFork: false, reason: 'labeled_replay_disallowed' };
      }
      if (labelName !== APPROVAL_LABEL) {
        return { eligible: false, isFork: false, reason: 'irrelevant_label' };
      }
      if (!WRITE_OR_HIGHER_PERMISSIONS.has(actorPermission)) {
        return { eligible: false, isFork: false, reason: 'actor_unauthorized' };
      }
      const hasLabelNow =
        Array.isArray(pr.labels) && pr.labels.some((lbl) => (typeof lbl === 'string' ? lbl : lbl?.name) === APPROVAL_LABEL);
      if (!hasLabelNow) {
        return { eligible: false, isFork: false, reason: 'label_missing' };
      }
      if (eventBaseSha !== null && eventBaseSha !== undefined) {
        if (!SHA40_REGEX.test(eventBaseSha) || pr.base?.sha !== eventBaseSha) {
          return { eligible: false, isFork: false, reason: 'sha_mismatch' };
        }
      }
      if (eventHeadSha !== null && eventHeadSha !== undefined) {
        if (!SHA40_REGEX.test(eventHeadSha) || pr.head?.sha !== eventHeadSha) {
          return { eligible: false, isFork: false, reason: 'sha_mismatch' };
        }
      }
      return { eligible: true, isFork: false, reason: 'same_repo_labeled' };
    }
    if (WRITE_OR_HIGHER_PERMISSIONS.has(authorPermission) || TRUSTED_ASSOCIATIONS.has(pr.author_association)) {
      return { eligible: true, isFork: false, reason: 'same_repo_trusted_author' };
    }
    return { eligible: false, isFork: false, reason: 'untrusted_author_association' };
  }

  // External / fork PR rules (strict TOCTOU binding).
  if (isPrivateRepo || Boolean(repo?.private) || Boolean(pr.head?.repo?.private)) {
    return { eligible: false, isFork: true, reason: 'private_fork_unsupported' };
  }
  if (eventName === 'workflow_dispatch') {
    return { eligible: false, isFork: true, reason: 'fork_dispatch_disallowed' };
  }
  if (eventName !== 'pull_request_target') {
    return { eligible: false, isFork: true, reason: 'fork_requires_label_event' };
  }

  // Public fork PRs from trusted repo maintainers auto-run on lifecycle events only when
  // author, triggering actor, and personal (`User`-owned) fork owner all hold write+ permission.
  if (TRUSTED_FORK_AUTO_ACTIONS.has(eventAction)) {
    const isPersonalHeadFork = pr.head?.repo?.owner?.type === 'User';
    const isTrustedMaintainerFork =
      isPersonalHeadFork &&
      WRITE_OR_HIGHER_PERMISSIONS.has(authorPermission) &&
      WRITE_OR_HIGHER_PERMISSIONS.has(actorPermission) &&
      WRITE_OR_HIGHER_PERMISSIONS.has(headOwnerPermission);

    if (isTrustedMaintainerFork) {
      if (eventBaseSha !== null && eventBaseSha !== undefined) {
        if (!SHA40_REGEX.test(eventBaseSha) || pr.base?.sha !== eventBaseSha) {
          return { eligible: false, isFork: true, reason: 'fork_sha_mismatch' };
        }
      }
      if (eventHeadSha !== null && eventHeadSha !== undefined) {
        if (!SHA40_REGEX.test(eventHeadSha) || pr.head?.sha !== eventHeadSha) {
          return { eligible: false, isFork: true, reason: 'fork_sha_mismatch' };
        }
      }
      return { eligible: true, isFork: true, reason: 'public_fork_trusted_maintainer' };
    }
    return { eligible: false, isFork: true, reason: 'fork_requires_label_event' };
  }

  if (eventAction !== 'labeled') {
    return { eligible: false, isFork: true, reason: 'fork_requires_label_event' };
  }
  if (Number(runAttempt) !== 1) {
    return { eligible: false, isFork: true, reason: 'fork_replay_disallowed' };
  }
  if (labelName !== APPROVAL_LABEL) {
    return { eligible: false, isFork: true, reason: 'fork_wrong_label' };
  }
  if (!WRITE_OR_HIGHER_PERMISSIONS.has(actorPermission)) {
    return { eligible: false, isFork: true, reason: 'fork_actor_unauthorized' };
  }

  const hasLabelNow = Array.isArray(pr.labels) && pr.labels.some((lbl) => (typeof lbl === 'string' ? lbl : lbl?.name) === APPROVAL_LABEL);
  if (!hasLabelNow) {
    return { eligible: false, isFork: true, reason: 'fork_label_missing' };
  }
  if (!SHA40_REGEX.test(eventBaseSha ?? '') || !SHA40_REGEX.test(eventHeadSha ?? '')) {
    return { eligible: false, isFork: true, reason: 'fork_missing_event_shas' };
  }
  if (pr.base?.sha !== eventBaseSha || pr.head?.sha !== eventHeadSha) {
    return { eligible: false, isFork: true, reason: 'fork_sha_mismatch' };
  }

  return { eligible: true, isFork: true, reason: 'public_fork_label_approved' };
}

/**
 * Determine whether an existing sticky comment allows skipping analysis generation
 * and/or skipping a GitHub comment write.
 *
 * Renderer upgrade & preservation invariants (v2):
 * - Existing live sticky with matching `requestId` and `rendererVersion >= current`
 *   skips analysis and skips writes (`live_up_to_date` -> `skipped_live_match`).
 * - Existing live sticky with matching `requestId` and `rendererVersion < current` (e.g. v1)
 *   is updated in place (`update_required`) when `targetMode === 'live'`, and preserved
 *   (`skipped_preserve_live` — never downgraded to fallback) when `targetMode === 'fallback'`.
 * - Existing fallback sticky NEVER suppresses a live attempt; it only skips an identical
 *   fallback rewrite with the same `(requestId, rendererVersion, reason)`.
 */
export function decideIdempotency(
  existingSticky,
  { requestId, rendererVersion = RENDERER_VERSION, targetMode = 'live', targetReason = null }
) {
  const meta = existingSticky?.metadata ?? null;
  if (!meta) {
    return { skipOtto: false, skipWrite: false, reason: 'no_existing_sticky' };
  }

  if (meta.mode === 'live' && meta.requestId === requestId) {
    if (meta.rendererVersion >= rendererVersion) {
      // Current (or newer) live sticky skips analysis and skips writes; never downgrades to fallback.
      return { skipOtto: true, skipWrite: true, reason: 'live_up_to_date' };
    }
    if (targetMode === 'fallback') {
      // Older live sticky (e.g. v1) MUST NEVER be downgraded to a fallback comment.
      return { skipOtto: false, skipWrite: true, reason: 'skipped_preserve_live' };
    }
    // Older live sticky (e.g. v1) is upgraded in place when a newer live render is targeted.
    return { skipOtto: false, skipWrite: false, reason: 'update_required' };
  }

  // A fallback sticky NEVER suppresses a live attempt; it only suppresses an identical fallback rewrite.
  if (
    meta.mode === 'fallback' &&
    targetMode === 'fallback' &&
    meta.requestId === requestId &&
    meta.rendererVersion === rendererVersion &&
    meta.reason === targetReason
  ) {
    return { skipOtto: false, skipWrite: true, reason: 'fallback_up_to_date' };
  }

  return { skipOtto: false, skipWrite: false, reason: 'update_required' };
}

/**
 * Find trusted sticky comment(s) authored strictly by the host's expected Actions bot ID.
 * When duplicates exist, selects the lowest numeric comment ID and reports duplicateIds
 * without deleting any comment.
 */
export async function findSticky({ api, comments = null, owner, repo, prNumber, host, expectedBotId = null }) {
  const botId = expectedBotId ?? getExpectedBotId(host);
  const allComments = Array.isArray(comments) ? comments : await api.listIssueComments({ owner, prNumber, repo });

  const matched = [];
  for (const comment of allComments) {
    if (!comment || comment.user?.id !== botId) {
      continue;
    }
    const metadata = parseStickyMetadata(comment.body);
    if (!metadata) {
      continue;
    }
    matched.push({
      body: comment.body,
      id: Number(comment.id),
      metadata,
    });
  }

  matched.sort((a, b) => a.id - b.id);
  if (matched.length === 0) {
    return { duplicateIds: [], primary: null };
  }
  return {
    duplicateIds: matched.slice(1).map((c) => c.id),
    primary: matched[0],
  };
}

/**
 * Find the most recent `labeled` or `unlabeled` timeline event for the approval label.
 * Uses `>=` on parsed `created_at` timestamps so later events in timeline order break ties.
 */
function findLatestApprovalLabelEvent(events) {
  let latest = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const ev of events) {
    if (!ev || (ev.event !== 'labeled' && ev.event !== 'unlabeled')) {
      continue;
    }
    if (ev.label?.name !== APPROVAL_LABEL) {
      continue;
    }
    const parsedTime = typeof ev.created_at === 'string' ? Date.parse(ev.created_at) : Number.NaN;
    if (Number.isFinite(parsedTime)) {
      if (parsedTime >= latestTime) {
        latest = ev;
        latestTime = parsedTime;
      }
    } else if (latest === null || !Number.isFinite(latestTime)) {
      latest = ev;
    }
  }
  return latest;
}

/**
 * Re-fetch live PR state, base/head SHAs, and eligibility immediately before analysis invocation,
 * artifact write, and publishing to guard against force-pushes, base branch moves, closed or
 * draft PRs, revoked approval labels, and triage re-application races.
 */
export async function recheckSnapshot({ api, owner, repo, prNumber, expectedBaseSha, expectedHeadSha, eligibilityInput }) {
  const livePr = await api.getPullRequest({ owner, prNumber, repo });
  if (!livePr || livePr.state !== 'open') {
    return { fresh: false, pr: livePr, reason: 'pr_closed_before_write' };
  }
  if (livePr.draft === true) {
    return { fresh: false, pr: livePr, reason: 'pr_draft' };
  }
  if (livePr.base?.sha !== expectedBaseSha || livePr.head?.sha !== expectedHeadSha) {
    return { fresh: false, pr: livePr, reason: 'snapshot_stale' };
  }

  const permissionCache = new Map();
  async function lookupPermission(username) {
    const normalized = typeof username === 'string' ? username.trim() : '';
    if (!normalized || typeof api.getCollaboratorPermission !== 'function') {
      return null;
    }
    const cacheKey = normalized.toLowerCase();
    if (permissionCache.has(cacheKey)) {
      return permissionCache.get(cacheKey);
    }
    let permission = 'none';
    try {
      permission = (await api.getCollaboratorPermission({ owner, repo, username: normalized })) ?? 'none';
    } catch (err) {
      if (err?.status === 404) {
        permission = 'none';
      } else {
        throw err;
      }
    }
    permissionCache.set(cacheKey, permission);
    return permission;
  }

  const hasPermissionApi = typeof api.getCollaboratorPermission === 'function';
  let actorPermission = eligibilityInput?.actorPermission ?? null;
  if (eligibilityInput?.actor && hasPermissionApi) {
    actorPermission = await lookupPermission(eligibilityInput.actor);
  }

  const resolvedAuthorLogin = livePr.user?.login ?? eligibilityInput?.authorLogin ?? null;
  let authorPermission = eligibilityInput?.authorPermission ?? null;
  if (hasPermissionApi) {
    authorPermission = resolvedAuthorLogin ? await lookupPermission(resolvedAuthorLogin) : 'none';
  }

  // Only personal (`User`-owned) forks can satisfy maintainer fork auto-allow; treat org owners or 404 as 'none'.
  const headOwner = livePr.head?.repo?.owner;
  let headOwnerPermission = 'none';
  if (!isSameRepoPr(livePr, eligibilityInput?.repo) && headOwner?.type === 'User' && typeof headOwner.login === 'string') {
    headOwnerPermission = hasPermissionApi ? await lookupPermission(headOwner.login) : (eligibilityInput?.headOwnerPermission ?? 'none');
  }

  const effectiveAction = eligibilityInput?.eventAction ?? eligibilityInput?.action ?? null;
  const eligibility = evaluateEligibility({
    ...eligibilityInput,
    actorPermission,
    authorPermission,
    eventAction: effectiveAction,
    headOwnerPermission,
    pr: livePr,
  });
  if (!eligibility.eligible) {
    return { fresh: false, pr: livePr, reason: `eligibility_revoked:${eligibility.reason}` };
  }

  // Close the fork label revocation + triage re-add race: whenever authorization relied on
  // the `external-approved` label, inspect the PR timeline and verify the most recent event
  // for that label is `labeled` by a write/maintain/admin actor.
  const requiresLabelTimelineCheck = eligibility.reason === 'public_fork_label_approved' || eligibility.reason === 'same_repo_labeled';
  if (requiresLabelTimelineCheck) {
    if (typeof api.listIssueTimelineEvents !== 'function') {
      return { fresh: false, pr: livePr, reason: 'label_not_verified_on_timeline' };
    }
    const timelineEvents = await api.listIssueTimelineEvents({ owner, prNumber, repo });
    if (!Array.isArray(timelineEvents)) {
      return { fresh: false, pr: livePr, reason: 'label_not_verified_on_timeline' };
    }
    const latestLabelEvent = findLatestApprovalLabelEvent(timelineEvents);
    if (!latestLabelEvent || latestLabelEvent.event !== 'labeled') {
      return { fresh: false, pr: livePr, reason: 'label_not_verified_on_timeline' };
    }
    const latestActorLogin = typeof latestLabelEvent.actor?.login === 'string' ? latestLabelEvent.actor.login.trim() : '';
    if (!latestActorLogin) {
      return { fresh: false, pr: livePr, reason: 'label_reapplied_without_maintainer_approval' };
    }

    const matchesOriginalActor =
      Boolean(eligibilityInput?.actor) && latestActorLogin.toLowerCase() === String(eligibilityInput.actor).trim().toLowerCase();
    let latestActorPermission = matchesOriginalActor ? actorPermission : null;
    if (!matchesOriginalActor) {
      if (!hasPermissionApi) {
        return { fresh: false, pr: livePr, reason: 'label_reapplied_without_maintainer_approval' };
      }
      latestActorPermission = await lookupPermission(latestActorLogin);
    }
    if (!WRITE_OR_HIGHER_PERMISSIONS.has(latestActorPermission)) {
      return { fresh: false, pr: livePr, reason: 'label_reapplied_without_maintainer_approval' };
    }
  }

  return { fresh: true, pr: livePr, reason: 'fresh' };
}

/**
 * Create or update the sticky PR comment with ambiguous-write reconciliation.
 * Never blindly retries a mutating POST/PATCH — on an uncertain response, rereads
 * existing comments and confirms whether the target metadata already landed.
 */
export async function upsertSticky({
  api,
  owner,
  repo,
  prNumber,
  host,
  body,
  existingSticky = null,
  expectedBotId = null,
  dryRun = false,
}) {
  const targetMeta = parseStickyMetadata(body);
  if (!targetMeta) {
    throw new Error('Refusing to publish sticky comment without valid v1 header metadata.');
  }

  const found =
    existingSticky ??
    (dryRun && !api ? { duplicateIds: [], primary: null } : await findSticky({ api, expectedBotId, host, owner, prNumber, repo }));
  const decision = decideIdempotency(found.primary, {
    rendererVersion: targetMeta.rendererVersion,
    requestId: targetMeta.requestId,
    targetMode: targetMeta.mode,
    targetReason: targetMeta.reason,
  });

  if (decision.skipWrite) {
    return {
      action: 'skipped',
      commentId: found.primary?.id ?? null,
      duplicateIds: found.duplicateIds,
      reason: decision.reason,
    };
  }

  if (dryRun) {
    return {
      action: found.primary ? 'dry_run_update' : 'dry_run_create',
      commentId: found.primary?.id ?? null,
      duplicateIds: found.duplicateIds,
      reason: 'dry_run',
    };
  }

  try {
    if (found.primary) {
      const updated = await api.updateIssueComment({
        body,
        commentId: found.primary.id,
        owner,
        repo,
      });
      return {
        action: 'updated',
        commentId: Number(updated?.id ?? found.primary.id),
        duplicateIds: found.duplicateIds,
        reason: 'updated',
      };
    }

    const created = await api.createIssueComment({
      body,
      owner,
      prNumber,
      repo,
    });
    return {
      action: 'created',
      commentId: Number(created?.id ?? 0) || null,
      duplicateIds: found.duplicateIds,
      reason: 'created',
    };
  } catch (writeError) {
    // Ambiguous write failure: reread and reconcile instead of blindly retrying POST/PATCH.
    const reread = await findSticky({ api, expectedBotId, host, owner, prNumber, repo });
    const landed =
      reread.primary?.metadata &&
      reread.primary.metadata.requestId === targetMeta.requestId &&
      reread.primary.metadata.rendererVersion === targetMeta.rendererVersion &&
      reread.primary.metadata.mode === targetMeta.mode &&
      reread.primary.metadata.reason === targetMeta.reason;

    if (landed) {
      return {
        action: 'reconciled',
        commentId: reread.primary.id,
        duplicateIds: reread.duplicateIds,
        reason: 'reconciled_after_ambiguous_write',
      };
    }

    const status = writeError?.status ?? 'network_error';
    throw new Error(`Sticky comment write failed and reconciliation confirmed no update (status: ${status}).`);
  }
}

/**
 * Minimal built-in GitHub REST API client using Node 20+ native fetch with bounded
 * read retries on transient 5xx/429 responses and zero automatic mutation retries.
 */
export function createGitHubApiClient({ token, apiBaseUrl = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
  const normalizedBase = apiBaseUrl.replace(/\/+$/, '');

  async function requestJson(method, path, body = undefined, { allowReadRetry = false } = {}) {
    const maxAttempts = allowReadRetry ? 3 : 1;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await fetchImpl(`${normalizedBase}${path}`, {
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          method,
          redirect: 'error',
        });

        if (response.ok) {
          return await response.json();
        }

        const retryable = allowReadRetry && (response.status === 429 || response.status >= 500) && attempt < maxAttempts;
        if (retryable) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          continue;
        }

        const error = new Error(`GitHub API ${method} ${path} failed with HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      } catch (err) {
        lastError = err;
        if (allowReadRetry && !err?.status && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          continue;
        }
        throw err;
      }
    }

    throw lastError;
  }

  return {
    async createIssueComment({ owner, repo, prNumber, body }) {
      return requestJson(
        'POST',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${prNumber}/comments`,
        { body },
        { allowReadRetry: false }
      );
    },

    async getCollaboratorPermission({ owner, repo, username }) {
      try {
        const data = await requestJson(
          'GET',
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/collaborators/${encodeURIComponent(username)}/permission`,
          undefined,
          { allowReadRetry: true }
        );
        return data?.permission ?? 'none';
      } catch (err) {
        if (err?.status === 404) {
          return 'none';
        }
        throw err;
      }
    },

    async getPullRequest({ owner, repo, prNumber }) {
      return requestJson('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`, undefined, {
        allowReadRetry: true,
      });
    },

    async listIssueComments({ owner, repo, prNumber }) {
      const all = [];
      for (let page = 1; page <= 20; page++) {
        const batch = await requestJson(
          'GET',
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${prNumber}/comments?per_page=100&page=${page}`,
          undefined,
          { allowReadRetry: true }
        );
        if (!Array.isArray(batch) || batch.length === 0) {
          break;
        }
        all.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return all;
    },

    async listIssueTimelineEvents({ owner, repo, prNumber }) {
      const all = [];
      for (let page = 1; page <= 20; page++) {
        const batch = await requestJson(
          'GET',
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${prNumber}/timeline?per_page=100&page=${page}`,
          undefined,
          { allowReadRetry: true }
        );
        if (!Array.isArray(batch) || batch.length === 0) {
          break;
        }
        all.push(...batch);
        if (batch.length < 100) {
          break;
        }
      }
      return all;
    },

    async updateIssueComment({ owner, repo, commentId, body }) {
      return requestJson(
        'PATCH',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/comments/${commentId}`,
        { body },
        { allowReadRetry: false }
      );
    },
  };
}
