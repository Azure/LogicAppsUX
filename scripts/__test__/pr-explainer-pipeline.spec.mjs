import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createGitHubApiClient,
  decideIdempotency,
  EXPECTED_BOT_IDS,
  evaluateEligibility,
  findSticky,
  parseStickyMetadata,
  recheckSnapshot,
  upsertSticky,
} from '../pr-explainer/publish.mjs';
import {
  buildCitationShortPathMap,
  buildPinnedSourceUrl,
  COMMENT_MARKER,
  compileMermaid,
  escapeMarkdownProse,
  escapeMarkdownTableCell,
  FALLBACK_BANNER,
  formatSafeCodeSpan,
  formatSafeMarkdownFilename,
  MAX_COMMENT_BYTES,
  NOT_ESTABLISHED_TEXT,
  normalizeDiagramForPreview,
  normalizeValidRunId,
  RENDERER_VERSION,
  renderStickyComment,
  sanitizeMermaidLabel,
  stripArtifactRunLink,
} from '../pr-explainer/render-comment.mjs';
import { HTML_CSP, MAX_HTML_BYTES, renderExplainerHtml } from '../pr-explainer/render-html.mjs';
import {
  buildRequest,
  canonicalJson,
  computeRequestId,
  fitRequest,
  invokeOtto,
  MAX_REQUEST_BYTES,
  projectEvidence,
  resolveComparisonBase,
  stripSingleOuterJsonFence,
} from '../pr-explainer/request.mjs';
import {
  buildDiagnostics,
  formatSasExpirySummaryWarning,
  formatStepSummary,
  generate,
  inspectSasExpiry,
  parseRunArgs,
  prepare,
  publish,
  run,
  withLiveRunAttempt,
} from '../pr-explainer/run.mjs';
import { buildEvidenceIndex, createCounters, groundSources, sanitizeText, verifyDiagram, verifyResult } from '../pr-explainer/verify.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const SCHEMA_PATH = path.join(REPO_ROOT, 'scripts/pr-explainer/contract.v1.schema.json');
const FIXTURES_PATH = path.join(REPO_ROOT, 'scripts/pr-explainer/fixtures/v1.json');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/pr-explainer.yml');

const fixtures = JSON.parse(readFileSync(FIXTURES_PATH, 'utf8'));

function runGit(cwd, args, extraEnv = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: '2026-01-15T12:00:00Z',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_COMMITTER_DATE: '2026-01-15T12:00:00Z',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      ...extraEnv,
    },
  }).trim();
}

describe('PR Explainer W3 Pipeline', () => {
  let tempDir;
  let gitRepoDir;
  let commonBaseSha;
  let movedBaseSha;
  let featureHeadSha;
  let orphanSha;
  let crissCrossA;
  let crissCrossB;

  beforeAll(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'pr-explainer-w3-'));
    gitRepoDir = path.join(tempDir, 'repo');
    runGit(tempDir, ['init', '-b', 'main', gitRepoDir]);

    // Initial commit (common ancestor).
    writeFileSync(path.join(gitRepoDir, 'shared.ts'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');
    writeFileSync(path.join(gitRepoDir, 'base-only.ts'), 'export const untouched = true;\n', 'utf8');
    runGit(gitRepoDir, ['add', '.']);
    runGit(gitRepoDir, ['commit', '-m', 'init']);
    commonBaseSha = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    // Feature branch modifies shared.ts.
    runGit(gitRepoDir, ['checkout', '-b', 'feature']);
    writeFileSync(path.join(gitRepoDir, 'shared.ts'), 'export const a = 10;\nexport const b = 2;\nexport const c = 3;\n', 'utf8');
    runGit(gitRepoDir, ['add', 'shared.ts']);
    runGit(gitRepoDir, ['commit', '-m', 'feature change']);
    featureHeadSha = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    // Main advances independently (divergent target base).
    runGit(gitRepoDir, ['checkout', 'main']);
    writeFileSync(path.join(gitRepoDir, 'base-only.ts'), 'export const untouched = false;\nexport const moved = 1;\n', 'utf8');
    runGit(gitRepoDir, ['add', 'base-only.ts']);
    runGit(gitRepoDir, ['commit', '-m', 'main advances']);
    movedBaseSha = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    // Orphan branch (unrelated history -> 0 merge bases).
    runGit(gitRepoDir, ['checkout', '--orphan', 'orphan-branch']);
    runGit(gitRepoDir, ['rm', '-rf', '.']);
    writeFileSync(path.join(gitRepoDir, 'orphan.ts'), 'export const orphan = 1;\n', 'utf8');
    runGit(gitRepoDir, ['add', 'orphan.ts']);
    runGit(gitRepoDir, ['commit', '-m', 'orphan commit']);
    orphanSha = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    // Criss-cross merge topology (2 merge bases -> unsupported_history).
    runGit(gitRepoDir, ['checkout', '-b', 'cc-left', commonBaseSha]);
    writeFileSync(path.join(gitRepoDir, 'left.ts'), 'export const l = 1;\n', 'utf8');
    runGit(gitRepoDir, ['add', 'left.ts']);
    runGit(gitRepoDir, ['commit', '-m', 'cc left 1']);
    const left1 = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    runGit(gitRepoDir, ['checkout', '-b', 'cc-right', commonBaseSha]);
    writeFileSync(path.join(gitRepoDir, 'right.ts'), 'export const r = 1;\n', 'utf8');
    runGit(gitRepoDir, ['add', 'right.ts']);
    runGit(gitRepoDir, ['commit', '-m', 'cc right 1']);
    const right1 = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    runGit(gitRepoDir, ['checkout', 'cc-left']);
    runGit(gitRepoDir, ['merge', '--no-edit', right1]);
    crissCrossA = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    runGit(gitRepoDir, ['checkout', 'cc-right']);
    runGit(gitRepoDir, ['merge', '--no-edit', left1]);
    crissCrossB = runGit(gitRepoDir, ['rev-parse', 'HEAD']);

    runGit(gitRepoDir, ['checkout', 'main']);
  });

  afterAll(() => {
    if (tempDir) {
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  describe('contract schema and golden fixtures', () => {
    it('loads Draft 2020-12 contract schema with all canonical $defs', () => {
      const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(Object.keys(schema.$defs)).toEqual(
        expect.arrayContaining(['Request', 'Response', 'DiagramIR', 'Sticky', 'FallbackReason', 'Evidence', 'Source'])
      );
    });

    it('verifies the golden valid live fixture with zero dropped citations', () => {
      const verified = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      expect(verified.ok).toBe(true);
      expect(verified.result.overview).toHaveLength(2);
      expect(verified.result.diagram?.kind).toBe('flowchart');
      expect(verified.counters.droppedClaims).toBe(0);
      expect(Object.values(verified.counters.droppedCitations).reduce((a, b) => a + b, 0)).toBe(0);
    });
  });

  describe('request projection, budget fitting, merge-base resolution, and transport', () => {
    it('resolves single merge-base for divergent PRs and excludes unrelated base-branch changes', () => {
      const resolved = resolveComparisonBase({
        allowNonAncestor: true,
        baseSha: movedBaseSha,
        headSha: featureHeadSha,
        repoRoot: gitRepoDir,
      });
      expect(resolved.comparisonBaseSha).toBe(commonBaseSha);
      expect(resolved.isDivergent).toBe(true);

      const built = buildRequest({
        pr: { baseSha: movedBaseSha, headSha: featureHeadSha, number: 42 },
        repoRoot: gitRepoDir,
        repository: { host: 'github.com', name: 'LogicAppsUX', owner: 'Azure' },
      });
      expect(built.fitted).toBe(true);
      expect(built.hasCitableText).toBe(true);
      expect(built.pr.baseSha).toBe(movedBaseSha);
      expect(built.pr.comparisonBaseSha).toBe(commonBaseSha);
      expect(built.request.evidence.files.map((f) => f.path)).toEqual(['shared.ts']);
    });

    it('fails closed with unsupported_history for unrelated (0 merge bases) and criss-cross (2 merge bases) histories', () => {
      let unrelatedErr = null;
      try {
        resolveComparisonBase({
          allowNonAncestor: true,
          baseSha: movedBaseSha,
          headSha: orphanSha,
          repoRoot: gitRepoDir,
        });
      } catch (err) {
        unrelatedErr = err;
      }
      expect(unrelatedErr?.code).toBe('unsupported_history');

      let crissCrossErr = null;
      try {
        resolveComparisonBase({
          allowNonAncestor: true,
          baseSha: crissCrossA,
          headSha: crissCrossB,
          repoRoot: gitRepoDir,
        });
      } catch (err) {
        crissCrossErr = err;
      }
      expect(crissCrossErr?.code).toBe('unsupported_history');
    });

    it('projects Phase 1 evidence with canonical ordering, binary null stats, and safe path filtering', () => {
      const projected = projectEvidence({
        files: [
          {
            additions: 0,
            binary: true,
            deletions: 0,
            newMode: '100644',
            oldMode: '000000',
            path: 'z/icon.png',
            previousPath: null,
            status: 'A',
          },
          {
            additions: 5,
            binary: false,
            deletions: 2,
            newMode: '100644',
            oldMode: '100644',
            path: 'a/renamed.ts',
            previousPath: 'a/old.ts',
            status: 'R',
          },
          {
            additions: 3,
            binary: false,
            deletions: 1,
            newMode: '100644',
            oldMode: '100644',
            path: 'b/mod.ts',
            previousPath: 'ignored.ts',
            status: 'M',
          },
        ],
        omissions: [{ includedBytes: 0, originalBytes: 400, path: 'z/icon.png', reason: 'binary' }],
        patches: [{ includedBytes: 20, originalBytes: 20, patch: '@@ -1 +1 @@\n-a\n+b\n', path: 'b/mod.ts', truncated: false }],
        sourceWindows: [
          {
            commitSha: fixtures.validLiveRequest.pr.headSha,
            endLine: 2,
            lines: [
              { lineNumber: 1, text: 'line1' },
              { lineNumber: 2, text: 'line2' },
            ],
            path: 'b/mod.ts',
            startLine: 1,
          },
          {
            commitSha: fixtures.validLiveRequest.pr.headSha,
            endLine: 1,
            lines: [{ lineNumber: 1, text: 'unsafe' }],
            path: '../escape.ts',
            startLine: 1,
          },
        ],
        summary: { sourceWindowsTruncated: false },
      });

      expect(projected.inventoryRepresentable).toBe(true);
      expect(projected.evidence.files.map((f) => f.path)).toEqual(['a/renamed.ts', 'b/mod.ts', 'z/icon.png']);
      expect(projected.evidence.files[0].previousPath).toBe('a/old.ts');
      expect(projected.evidence.files[1].previousPath).toBeNull();
      expect(projected.evidence.files[2].additions).toBeNull();
      expect(projected.evidence.files[2].deletions).toBeNull();
      expect(projected.evidence.omissions[0].originalBytes).toBeNull();
      expect(projected.evidence.sourceWindows).toHaveLength(1);
    });

    it('fits oversized >98,304-byte request by dropping reverse-order patches without trimming files[] and recomputes digests', () => {
      const oversized = fixtures.oversizedRequest.request;
      expect(Buffer.byteLength(JSON.stringify(oversized), 'utf8')).toBeGreaterThan(MAX_REQUEST_BYTES);

      const fitted = fitRequest({
        evidence: oversized.evidence,
        pr: oversized.pr,
        repository: oversized.repository,
      });

      expect(fitted.fitted).toBe(true);
      expect(fitted.hasCitableText).toBe(true);
      expect(fitted.byteLength).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
      // File inventory is NEVER trimmed.
      expect(fitted.request.evidence.files).toHaveLength(oversized.evidence.files.length);
      // Patches were dropped in reverse path order and recorded as request_cap omissions.
      expect(fitted.request.evidence.patches.length).toBeLessThan(oversized.evidence.patches.length);
      expect(fitted.request.evidence.omissions.some((o) => o.reason === 'request_cap')).toBe(true);
      // Digest and requestId were recomputed AFTER fitting.
      expect(fitted.request.bundleDigest).not.toBe(oversized.bundleDigest);
      expect(fitted.request.requestId).toBe(
        computeRequestId({
          bundleDigest: fitted.request.bundleDigest,
          pr: oversized.pr,
          repository: oversized.repository,
        })
      );
    });

    it('returns no_text_evidence fallback for binary-only PR without invoking Otto', () => {
      const fitted = fitRequest({
        evidence: fixtures.emptyBinaryPr.evidence,
        pr: fixtures.emptyBinaryPr.pr,
        repository: fixtures.emptyBinaryPr.repository,
      });
      expect(fitted.hasCitableText).toBe(false);
      expect(fitted.reason).toBe('no_text_evidence');
      expect(fitted.evidenceSummary.filesChanged).toBe(fixtures.emptyBinaryPr.evidence.files.length);
    });

    it('marks patches without sourceWindows as non-citable (hasCitableText: false)', () => {
      const fitted = fitRequest({
        evidence: {
          files: [
            {
              additions: 4,
              binary: false,
              deletions: 1,
              newMode: '100644',
              oldMode: '100644',
              path: 'src/patch-only.ts',
              previousPath: null,
              status: 'M',
            },
          ],
          omissions: [],
          patches: [{ path: 'src/patch-only.ts', text: '@@ -1,2 +1,5 @@\n-old\n+new\n' }],
          sourceWindows: [],
          sourceWindowsTruncated: false,
        },
        pr: fixtures.validLiveRequest.pr,
        repository: fixtures.validLiveRequest.repository,
      });
      expect(fitted.fitted).toBe(true);
      expect(fitted.hasCitableText).toBe(false);
      expect(fitted.reason).toBe('no_text_evidence');
      expect(fitted.evidenceSummary).toMatchObject({ additions: 4, binaryFiles: 0, deletions: 1, filesChanged: 1 });
    });

    it('preserves verified evidenceSummary file/line counts in fallback comment and HTML on request_too_large', () => {
      const manyFiles = Array.from({ length: 40 }, (_, i) => ({
        additions: 10,
        binary: i === 0,
        deletions: 3,
        newMode: '100644',
        oldMode: '100644',
        path: `packages/module-${String(i).padStart(3, '0')}/very-long-component-name-for-budget-overflow.ts`,
        previousPath: null,
        status: 'M',
      }));
      const fitted = fitRequest({
        evidence: {
          files: manyFiles,
          omissions: [{ includedBytes: 0, originalBytes: null, path: manyFiles[0].path, reason: 'binary' }],
          patches: [{ path: manyFiles[1].path, text: '@@ -1 +1 @@\n-a\n+b\n' }],
          sourceWindows: [
            {
              commitSha: fixtures.validLiveRequest.pr.headSha,
              endLine: 1,
              lines: ['export const x = 1;'],
              path: manyFiles[1].path,
              startLine: 1,
            },
          ],
          sourceWindowsTruncated: false,
        },
        maxBytes: 1500,
        pr: fixtures.validLiveRequest.pr,
        repository: fixtures.validLiveRequest.repository,
      });

      expect(fitted.fitted).toBe(false);
      expect(fitted.hasCitableText).toBe(false);
      expect(fitted.reason).toBe('request_too_large');
      expect(fitted.request).toBeNull();
      expect(fitted.evidenceSummary).toMatchObject({
        additions: 390,
        binaryFiles: 1,
        deletions: 117,
        filesChanged: 40,
      });
      expect(fitted.evidenceSummary.omissions.length).toBeGreaterThanOrEqual(2);

      const comment = renderStickyComment({
        bundleDigest: fitted.countsOnlyBundleDigest,
        evidenceSummary: fitted.evidenceSummary,
        mode: 'fallback',
        pr: fixtures.validLiveRequest.pr,
        reason: fitted.reason,
        repository: fixtures.validLiveRequest.repository,
        request: null,
        requestId: fitted.countsOnlyRequestId,
      });
      expect(comment).toContain(FALLBACK_BANNER);
      expect(comment).toContain('## PR Review Helper');
      expect(comment).toContain('40 files · +390 / \u2212117 · 1 binary');
      expect(comment).toContain('<details><summary>Changed Files (40)</summary>');

      const html = renderExplainerHtml({
        evidenceSummary: fitted.evidenceSummary,
        mode: 'fallback',
        pr: fixtures.validLiveRequest.pr,
        reason: fitted.reason,
        repository: fixtures.validLiveRequest.repository,
        request: null,
      });
      expect(html).toContain('<tr><th>Files changed</th><td>40</td></tr>');
      expect(html).toContain('<tr><th>Additions</th><td>+390</td></tr>');
      expect(html).toContain('<tr><th>Deletions</th><td>\u2212117</td></tr>');
    });

    it('drops second windows across paths before first windows when fitting window budget', () => {
      const headSha = fixtures.validLiveRequest.pr.headSha;
      const hugeLine = 'a'.repeat(18000);
      const evidence = {
        files: [
          {
            additions: 2,
            binary: false,
            deletions: 0,
            newMode: '100644',
            oldMode: '100644',
            path: 'a.ts',
            previousPath: null,
            status: 'M',
          },
          {
            additions: 2,
            binary: false,
            deletions: 0,
            newMode: '100644',
            oldMode: '100644',
            path: 'b.ts',
            previousPath: null,
            status: 'M',
          },
        ],
        omissions: [],
        patches: [],
        sourceWindows: [
          { commitSha: headSha, endLine: 1, lines: [hugeLine], path: 'a.ts', startLine: 1 },
          { commitSha: headSha, endLine: 20, lines: [hugeLine], path: 'a.ts', startLine: 20 },
          { commitSha: headSha, endLine: 1, lines: [hugeLine], path: 'b.ts', startLine: 1 },
          { commitSha: headSha, endLine: 20, lines: [hugeLine], path: 'b.ts', startLine: 20 },
          { commitSha: headSha, endLine: 40, lines: [hugeLine], path: 'b.ts', startLine: 40 },
          { commitSha: headSha, endLine: 60, lines: [hugeLine], path: 'b.ts', startLine: 60 },
        ],
        sourceWindowsTruncated: false,
      };
      const fitted = fitRequest({
        evidence,
        pr: fixtures.validLiveRequest.pr,
        repository: fixtures.validLiveRequest.repository,
      });
      expect(fitted.fitted).toBe(true);
      expect(fitted.hasCitableText).toBe(true);
      expect(fitted.request.evidence.sourceWindowsTruncated).toBe(true);
      const paths = new Set(fitted.request.evidence.sourceWindows.map((w) => w.path));
      expect(paths.has('a.ts')).toBe(true);
      expect(paths.has('b.ts')).toBe(true);
    });

    it('enforces HTTPS-only, origin check, redirect error, 64 KiB cap, single outer fence stripping, and NO blind POST retries', async () => {
      // Reject HTTP URL.
      const httpRes = await invokeOtto({
        expectedOrigin: 'http://example.com',
        request: fixtures.validLiveRequest,
        url: 'http://example.com/hook?sig=secret',
      });
      expect(httpRes.ok).toBe(false);
      expect(httpRes.reason).toBe('unconfigured');

      // Fail closed when expectedOrigin is missing or blank.
      const fetchSpy = vi.fn();
      for (const missingOrigin of [undefined, null, '', '   ']) {
        const missingRes = await invokeOtto({
          expectedOrigin: missingOrigin,
          fetchImpl: fetchSpy,
          request: fixtures.validLiveRequest,
          url: 'https://trusted.example.com/api/trigger',
        });
        expect(missingRes.ok).toBe(false);
        expect(missingRes.reason).toBe('unconfigured');
        expect(missingRes.errorCode).toBe('MISSING_EXPECTED_ORIGIN');
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      // Reject mismatched origin.
      const wrongOrigin = await invokeOtto({
        expectedOrigin: 'https://trusted.example.com',
        request: fixtures.validLiveRequest,
        url: 'https://evil.example.com/hook?sig=secret',
      });
      expect(wrongOrigin.ok).toBe(false);
      expect(wrongOrigin.reason).toBe('unconfigured');

      // Strips single outer JSON fence, rejects prose-wrapped JSON.
      expect(stripSingleOuterJsonFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
      expect(stripSingleOuterJsonFence('Here is your JSON:\n```json\n{"a":1}\n```')).toBeNull();

      // Single attempt only (no blind retry on 503).
      const mock503 = vi.fn(async (_url, init) => {
        expect(init.redirect).toBe('error');
        return new Response('upstream secret body', { status: 503 });
      });
      const failed503 = await invokeOtto({
        expectedOrigin: 'https://trusted.example.com',
        fetchImpl: mock503,
        request: fixtures.validLiveRequest,
        url: 'https://trusted.example.com/api/trigger?sig=TOP_SECRET_SAS',
      });
      expect(mock503).toHaveBeenCalledTimes(1);
      expect(failed503.ok).toBe(false);
      expect(failed503.reason).toBe('otto_unavailable');
      expect(JSON.stringify(failed503)).not.toContain('TOP_SECRET_SAS');
      expect(JSON.stringify(failed503)).not.toContain('upstream secret body');

      // Rejects >65,536 byte response.
      const mockHuge = vi.fn(async () => new Response('x'.repeat(70000), { status: 200 }));
      const hugeRes = await invokeOtto({
        expectedOrigin: 'https://trusted.example.com',
        fetchImpl: mockHuge,
        request: fixtures.validLiveRequest,
        url: 'https://trusted.example.com/api/trigger?sig=TOP_SECRET_SAS',
      });
      expect(hugeRes.ok).toBe(false);
      expect(hugeRes.reason).toBe('otto_invalid');
    });

    it('keeps fixtures/v1.json strictly schema-conformant and matching buildRequest() + verifyResult()', () => {
      for (const file of [
        ...fixtures.validLiveRequest.evidence.files,
        ...fixtures.emptyBinaryPr.evidence.files,
        ...fixtures.oversizedRequest.request.evidence.files,
      ]) {
        expect(file.oldMode).toMatch(/^[0-7]{6}$/);
        expect(file.newMode).toMatch(/^[0-7]{6}$/);
      }
      for (const patch of [...fixtures.validLiveRequest.evidence.patches, ...fixtures.oversizedRequest.request.evidence.patches]) {
        expect(Object.keys(patch).sort()).toEqual(['path', 'text']);
      }

      const built = buildRequest(fixtures.validLiveRequest);
      expect(built.fitted).toBe(true);
      expect(built.hasCitableText).toBe(true);
      expect(built.request.bundleDigest).toBe(fixtures.validLiveRequest.bundleDigest);
      expect(built.request.requestId).toBe(fixtures.validLiveRequest.requestId);

      const verified = verifyResult(fixtures.validLiveResponse, built.request);
      expect(verified.ok).toBe(true);
    });

    it('filters sourceWindows to [pr.headSha, pr.comparisonBaseSha] in projectEvidence() and buildRequest()', () => {
      const foreignSha = '9999999999999999999999999999999999999999';
      const headSha = fixtures.validLiveRequest.pr.headSha;
      const baseSha = fixtures.validLiveRequest.pr.comparisonBaseSha;
      const rawEvidence = {
        ...fixtures.validLiveRequest.evidence,
        sourceWindows: [
          ...fixtures.validLiveRequest.evidence.sourceWindows,
          {
            commitSha: foreignSha,
            endLine: 2,
            lines: ['foreign line 1', 'foreign line 2'],
            path: 'src/routes/handler.ts',
            startLine: 1,
          },
        ],
      };

      const projected = projectEvidence(rawEvidence, { allowedCommitShas: [headSha, baseSha] });
      expect(projected.evidence.sourceWindows.every((win) => win.commitSha === headSha || win.commitSha === baseSha)).toBe(true);
      expect(projected.evidence.sourceWindows.some((win) => win.commitSha === foreignSha)).toBe(false);

      const built = buildRequest({
        evidence: rawEvidence,
        pr: fixtures.validLiveRequest.pr,
        repository: fixtures.validLiveRequest.repository,
      });
      expect(built.request.evidence.sourceWindows.some((win) => win.commitSha === foreignSha)).toBe(false);
    });
  });

  describe('verification, strict citation dropping, diagram pruning, and adversarial sanitization', () => {
    it('drops out-of-range, inverted, unsafe-path, and wrong-commit citations without ever clamping', () => {
      const verified = verifyResult(fixtures.invalidCitationResponse, fixtures.validLiveRequest);
      expect(verified.ok).toBe(true);
      expect(verified.result.overview).toHaveLength(1);
      expect(verified.result.walkthrough).toHaveLength(1);
      expect(verified.counters.droppedCitations.out_of_range).toBe(1);
      expect(verified.counters.droppedCitations.malformed).toBe(1);
      expect(verified.counters.droppedCitations.unsafe_path).toBe(1);
      expect(verified.counters.droppedClaims).toBe(2);
    });

    it('never joins two adjacent source windows to satisfy a spanning citation', () => {
      const headSha = fixtures.validLiveRequest.pr.headSha;
      const req = {
        ...fixtures.validLiveRequest,
        evidence: {
          ...fixtures.validLiveRequest.evidence,
          sourceWindows: [
            { commitSha: headSha, endLine: 3, lines: ['a', 'b', 'c'], path: 'src/a.ts', startLine: 1 },
            { commitSha: headSha, endLine: 6, lines: ['d', 'e', 'f'], path: 'src/a.ts', startLine: 4 },
          ],
        },
      };
      const index = buildEvidenceIndex(req);
      const counters = createCounters();
      const grounded = groundSources([{ commitSha: headSha, endLine: 5, path: 'src/a.ts', startLine: 2 }], index, counters);
      expect(grounded).toHaveLength(0);
      expect(counters.droppedCitations.out_of_range).toBe(1);
    });

    it('omits broken diagrams while preserving verified prose, and rejects overview without observed claims', () => {
      const brokenDiagramResp = {
        ...fixtures.validLiveResponse,
        diagram: {
          ...fixtures.validLiveResponse.diagram,
          edges: [
            {
              basis: 'observed',
              from: 'route_handler',
              label: 'dangling',
              sources: [{ commitSha: fixtures.validLiveRequest.pr.headSha, endLine: 3, path: 'src/routes/handler.ts', startLine: 3 }],
              to: 'nonexistent_node',
            },
          ],
        },
      };
      const verified = verifyResult(brokenDiagramResp, fixtures.validLiveRequest);
      expect(verified.ok).toBe(true);
      expect(verified.result.diagram).toBeNull();
      expect(verified.counters.diagramOmittedReason).toBe('unknown_edge_endpoint');
      expect(verified.result.overview).toHaveLength(2);

      // Inferred-only overview must fail live verification.
      const inferredOnly = {
        ...fixtures.validLiveResponse,
        overview: fixtures.validLiveResponse.overview.map((c) => ({ ...c, basis: 'inferred' })),
      };
      const rejected = verifyResult(inferredOnly, fixtures.validLiveRequest);
      expect(rejected.ok).toBe(false);
      expect(rejected.errors).toContain('no_observed_overview_claim');
    });

    it('prunes empty lanes when nodes drop due to missing grounded sources', () => {
      const index = buildEvidenceIndex(fixtures.validLiveRequest);
      const counters = createCounters();
      const { diagram } = verifyDiagram(
        {
          direction: 'LR',
          edges: [
            {
              basis: 'observed',
              from: 'n_a',
              label: 'calls',
              sources: [{ commitSha: fixtures.validLiveRequest.pr.headSha, endLine: 3, path: 'src/routes/handler.ts', startLine: 3 }],
              to: 'n_b',
            },
          ],
          kind: 'flowchart',
          lanes: [
            { id: 'used_lane', label: 'Used' },
            { id: 'empty_lane', label: 'Empty' },
          ],
          nodes: [
            {
              basis: 'observed',
              change: 'modified',
              id: 'n_a',
              label: 'A',
              laneId: 'used_lane',
              sources: [{ commitSha: fixtures.validLiveRequest.pr.headSha, endLine: 5, path: 'src/routes/handler.ts', startLine: 2 }],
            },
            {
              basis: 'observed',
              change: 'modified',
              id: 'n_b',
              label: 'B',
              laneId: 'used_lane',
              sources: [{ commitSha: fixtures.validLiveRequest.pr.headSha, endLine: 5, path: 'src/auth/guard.ts', startLine: 2 }],
            },
            {
              basis: 'observed',
              change: 'added',
              id: 'n_c',
              label: 'C',
              laneId: 'empty_lane',
              sources: [{ commitSha: fixtures.validLiveRequest.pr.headSha, endLine: 99, path: 'src/auth/guard.ts', startLine: 90 }],
            },
          ],
        },
        index,
        counters
      );
      expect(diagram).not.toBeNull();
      expect(diagram.lanes.map((l) => l.id)).toEqual(['used_lane']);
      expect(counters.prunedLanes).toBe(1);
    });

    it('neutralizes XSS, HTML comments, markdown links/images, URLs (including file:), @mentions, bidi chars, and backticks without HTML double-escaping', () => {
      const hostile =
        'Hello \u202e<script>alert(1)</script> ![pic](https://evil.test/a.png) [go](https://evil.test) file:///etc/passwd @admin ```js\ncode\n``` <!-- x -->';
      const clean = sanitizeText(hostile);
      expect(clean).not.toContain('<script>');
      expect(clean).not.toContain('<');
      expect(clean).not.toContain('>');
      expect(clean).not.toContain('&lt;');
      expect(clean).not.toContain('&gt;');
      expect(clean).not.toContain('https://evil.test');
      expect(clean).not.toContain('file:');
      expect(clean).not.toContain('@admin');
      expect(clean).not.toContain('```');
      expect(clean).not.toContain('\u202e');
      expect(clean).not.toContain('<!--');

      const verifiedHostile = verifyResult(fixtures.hostileResponse, fixtures.validLiveRequest);
      expect(verifiedHostile.ok).toBe(true);
      const html = renderExplainerHtml({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verifiedHostile.result,
        runId: '987654321',
      });
      expect(html).not.toContain('&amp;lt;');
      expect(html).not.toContain('&amp;gt;');
    });
  });

  describe('Mermaid compilation, sticky comment rendering, and offline HTML', () => {
    it('compiles hostile fixture safely with generated n0/n1/l0 IDs and neutralizes breakout attacks', () => {
      const verified = verifyResult(fixtures.hostileResponse, fixtures.validLiveRequest);
      expect(verified.ok).toBe(true);

      const mermaid = compileMermaid(verified.result.diagram);
      expect(mermaid).toContain('flowchart TB');
      expect(mermaid).toContain('subgraph l0[');
      expect(mermaid).toContain('n0("');
      expect(mermaid).toContain('):::modified');
      expect(mermaid).toContain('n1("');
      expect(mermaid).toContain('-.->');
      // Dual-theme semantic classes + tinted glass subgraph style, zero %%{init}%% directives.
      expect(mermaid).toContain('classDef added fill:#113d2a,stroke:#3fb950,stroke-width:2px,color:#d2fadd');
      expect(mermaid).toContain('classDef modified fill:#132e52,stroke:#58a6ff,stroke-width:2px,color:#dbeafe');
      expect(mermaid).toContain('classDef removed fill:#4c171d,stroke:#f85149,stroke-width:2px,stroke-dasharray:5 3,color:#ffd8d6');
      expect(mermaid).toContain('classDef unchanged fill:#21262d,stroke:#8b949e,stroke-width:1.5px,color:#e6edf3');
      expect(mermaid).toContain('style l0 fill:#388bfd18,stroke:#58a6ff66,stroke-width:1.5px,stroke-dasharray:4 4');
      expect(mermaid).not.toMatch(/^\s*class\s/m);
      expect(mermaid).not.toContain('linkStyle');
      expect(mermaid).not.toContain('%%{');
      // Never emits raw LLM node ID as a Mermaid identifier or raw directive line.
      expect(mermaid).not.toMatch(/^\s*node_a[([{"\s]/m);
      expect(mermaid).not.toMatch(/^\s*click\s/m);
      expect(mermaid).not.toContain('javascript:');
      expect(mermaid).not.toContain('<img');
      expect(mermaid).not.toContain('https://evil.example');

      const comment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId: '987654321',
      });
      const lines = comment.split('\n');
      expect(lines[0]).toBe(COMMENT_MARKER);
      const parsedMeta = parseStickyMetadata(comment);
      expect(parsedMeta?.mode).toBe('live');
      expect(parsedMeta?.runId).toBe('987654321');
      expect(comment).not.toContain('<script>');
      expect(comment).not.toContain('@octocat');
      expect(comment).not.toContain('https://evil.example');
      expect(comment).not.toContain('<!-- fake-marker -->');
      // Exactly one opening and one closing code fence (the Mermaid block).
      expect((comment.match(/```/g) ?? []).length).toBe(2);
    });

    it('sanitizes Mermaid sequence labels (: and --), escapes Markdown URL sub-delims, and validates live runId strictly', () => {
      const label = sanitizeMermaidLabel('Auth: step--two-->three');
      expect(label).not.toContain(':');
      expect(label).not.toContain('--');
      expect(label).toBe('Auth step-two- three');

      const seqMermaid = compileMermaid({
        direction: 'LR',
        edges: [{ basis: 'observed', from: 'a', label: 'calls: v1--v2', sources: [], to: 'b' }],
        kind: 'sequence',
        lanes: [],
        nodes: [
          { basis: 'observed', change: 'modified', id: 'a', label: 'Client: web--app', laneId: null, sources: [] },
          { basis: 'observed', change: 'added', id: 'b', label: 'Guard: auth---svc', laneId: null, sources: [] },
        ],
      });
      expect(seqMermaid).toContain('sequenceDiagram\n  autonumber');
      expect(seqMermaid).toContain('participant n0 as Client web-app');
      expect(seqMermaid).toContain('participant n1 as + Guard auth-svc');
      expect(seqMermaid).toContain('n0->>n1: calls v1-v2');
      expect(seqMermaid).not.toContain('Client:');

      const pinnedUrl = buildPinnedSourceUrl(fixtures.validLiveRequest.repository, {
        commitSha: fixtures.validLiveRequest.pr.headSha,
        endLine: 5,
        path: "src/routes/(auth)/it's!a*file.ts",
        startLine: 1,
      });
      expect(pinnedUrl).toContain('%28auth%29');
      expect(pinnedUrl).toContain('it%27s%21a%2Afile.ts');
      expect(pinnedUrl).not.toContain('(auth)');

      // Strict Sticky.runId validation: never stringify null/undefined/invalid IDs.
      expect(normalizeValidRunId('0')).toBeNull();
      expect(normalizeValidRunId('abc')).toBeNull();
      expect(normalizeValidRunId(null)).toBeNull();
      expect(normalizeValidRunId('123456')).toBe('123456');
      expect(() => parseRunArgs(['--run-id', 'not-a-number'])).toThrow(/--run-id/);
      const verified = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      for (const badRunId of [null, undefined, '', '0', 'abc', 'null']) {
        expect(() =>
          renderStickyComment({
            mode: 'live',
            request: fixtures.validLiveRequest,
            result: verified.result,
            runId: badRunId,
          })
        ).toThrow(/runId/);
      }
    });

    it('renders missing before/after side as Not established and enforces 48 KiB hard cap', () => {
      const partialResult = {
        ...fixtures.validLiveResponse,
        beforeAfter: [{ after: fixtures.validLiveResponse.beforeAfter[0].after, before: null }],
      };
      const verified = verifyResult(partialResult, fixtures.validLiveRequest);
      const comment = renderStickyComment({
        maxBytes: 1200,
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId: '12345',
      });
      expect(Buffer.byteLength(comment, 'utf8')).toBeLessThanOrEqual(1200);
      expect(Buffer.byteLength(comment, 'utf8')).toBeLessThanOrEqual(MAX_COMMENT_BYTES);
      expect(parseStickyMetadata(comment)?.mode).toBe('live');

      const fullComment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId: '12345',
      });
      expect(fullComment).toContain(NOT_ESTABLISHED_TEXT);
    });

    it('renders fallback sticky comment with exact banner and valid fallback metadata', () => {
      const body = fixtures.fallbackStickyComment.body;
      expect(body).toContain(FALLBACK_BANNER);
      const meta = parseStickyMetadata(body);
      expect(meta?.mode).toBe('fallback');
      expect(meta?.reason).toBe('unconfigured');
      expect(meta?.runId).toBeNull();
    });

    it('renders script-free CSP-locked offline HTML with inline SVG and excludes raw source windows by default', () => {
      const verified = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      const html = renderExplainerHtml({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId: '987654321',
      });
      expect(Buffer.byteLength(html, 'utf8')).toBeLessThanOrEqual(MAX_HTML_BYTES);
      expect(html).toContain(HTML_CSP);
      expect(html).toContain('<svg ');
      expect(html).toContain('<title id="diagram-title-0">');
      expect(html).toContain('<desc id="diagram-desc-0">');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('prefers-color-scheme: dark');
      expect(html).toContain('<details');
      expect(html).not.toMatch(/<script\b/i);
      expect(html).not.toMatch(/\son\w+=/i);
      // Public-repo safety: raw source window code MUST NOT appear when includeSourceWindows defaults to false.
      expect(html).not.toContain('token.startsWith("tok_")');
    });
  });

  describe('fork-PR TOCTOU eligibility, bot trust, freshness recheck, and idempotent upsert', () => {
    const baseRepo = { full_name: 'Azure/LogicAppsUX', id: 100, private: false };
    const forkRepo = { full_name: 'contributor/LogicAppsUX', id: 999, private: false };
    const baseSha = fixtures.validLiveRequest.pr.baseSha;
    const headSha = fixtures.validLiveRequest.pr.headSha;
    const forkPr = {
      author_association: 'FIRST_TIME_CONTRIBUTOR',
      base: { repo: baseRepo, sha: baseSha },
      head: { repo: forkRepo, sha: headSha },
      labels: [{ name: 'external-approved' }],
      state: 'open',
    };

    it('enforces strict fork-PR TOCTOU approval rules', () => {
      // Unapproved opened / synchronize (even when external-approved label is retained!) -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'synchronize',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          pr: forkPr,
          repo: baseRepo,
          runAttempt: 1,
        }).eligible
      ).toBe(false);

      // workflow_dispatch on fork -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'admin',
          eventName: 'workflow_dispatch',
          pr: forkPr,
          repo: baseRepo,
          runAttempt: 1,
        }).eligible
      ).toBe(false);

      // Replay (runAttempt > 1) -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: forkPr,
          repo: baseRepo,
          runAttempt: 2,
        }).eligible
      ).toBe(false);

      // Non-maintainer actor -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'read',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: forkPr,
          repo: baseRepo,
          runAttempt: 1,
        }).eligible
      ).toBe(false);

      // Private repo fork -> REJECT in v1.
      expect(
        evaluateEligibility({
          actorPermission: 'admin',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          isPrivateRepo: true,
          labelName: 'external-approved',
          pr: forkPr,
          repo: { ...baseRepo, private: true },
          runAttempt: 1,
        }).eligible
      ).toBe(false);

      // Mismatched SHA (TOCTOU race) -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: forkPr,
          repo: baseRepo,
          runAttempt: 1,
        }).eligible
      ).toBe(false);

      // Exact first-attempt labeled event by write maintainer on matching SHAs -> ALLOW.
      const allowed = evaluateEligibility({
        actorPermission: 'write',
        eventAction: 'labeled',
        eventBaseSha: baseSha,
        eventHeadSha: headSha,
        eventName: 'pull_request_target',
        labelName: 'external-approved',
        pr: forkPr,
        repo: baseRepo,
        runAttempt: 1,
      });
      expect(allowed.eligible).toBe(true);
      expect(allowed.reason).toBe('public_fork_label_approved');
    });

    it('enforces label-presence, runAttempt === 1, actor permission, and SHA guards on same-repo labeled events', () => {
      const sameRepoPr = {
        author_association: 'MEMBER',
        base: { repo: baseRepo, sha: baseSha },
        head: { repo: baseRepo, sha: headSha },
        labels: [{ name: 'external-approved' }],
        state: 'open',
      };

      // Revoked label -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: { ...sameRepoPr, labels: [] },
          repo: baseRepo,
          runAttempt: 1,
        })
      ).toEqual({ eligible: false, isFork: false, reason: 'label_missing' });

      // Stale rerun (runAttempt > 1) -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: sameRepoPr,
          repo: baseRepo,
          runAttempt: 2,
        })
      ).toEqual({ eligible: false, isFork: false, reason: 'labeled_replay_disallowed' });

      // SHA mismatch -> REJECT.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: sameRepoPr,
          repo: baseRepo,
          runAttempt: 1,
        })
      ).toEqual({ eligible: false, isFork: false, reason: 'sha_mismatch' });

      // Valid first-attempt same-repo labeled event -> ALLOW.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          pr: sameRepoPr,
          repo: baseRepo,
          runAttempt: 1,
        })
      ).toEqual({ eligible: true, isFork: false, reason: 'same_repo_labeled' });
    });

    it('trusts only host-specific numeric bot IDs, picks lowest duplicate ID, and reconciles ambiguous writes', async () => {
      const liveBody = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: fixtures.validLiveResponse,
        runId: '777',
      });
      const fallbackBody = fixtures.fallbackStickyComment.body;

      // Spoofed human user comment with exact markers MUST be ignored; duplicates pick lowest bot ID.
      const found = await findSticky({
        comments: [
          { body: liveBody, id: 10, user: { id: 999999, login: 'spoof[bot]' } },
          { body: fallbackBody, id: 50, user: { id: EXPECTED_BOT_IDS['github.com'] } },
          { body: fallbackBody, id: 25, user: { id: EXPECTED_BOT_IDS['github.com'] } },
        ],
        host: 'github.com',
      });
      expect(found.primary?.id).toBe(25);
      expect(found.duplicateIds).toEqual([50]);

      // Fallback NEVER suppresses eligible live attempt; live match skips Otto & skips write.
      expect(
        decideIdempotency(found.primary, {
          rendererVersion: RENDERER_VERSION,
          requestId: fixtures.validLiveRequest.requestId,
          targetMode: 'live',
        })
      ).toEqual({ reason: 'update_required', skipOtto: false, skipWrite: false });

      const liveSticky = { id: 25, metadata: parseStickyMetadata(liveBody) };
      expect(
        decideIdempotency(liveSticky, {
          rendererVersion: RENDERER_VERSION,
          requestId: fixtures.validLiveRequest.requestId,
          targetMode: 'live',
        })
      ).toEqual({ reason: 'live_up_to_date', skipOtto: true, skipWrite: true });

      // Ambiguous PATCH failure reconciles via reread instead of blindly retrying PATCH.
      const mockApi = {
        listIssueComments: vi.fn(async () => [{ body: liveBody, id: 25, user: { id: EXPECTED_BOT_IDS['github.com'] } }]),
        updateIssueComment: vi.fn(async () => {
          throw new Error('socket hang up');
        }),
      };
      const reconciled = await upsertSticky({
        api: mockApi,
        body: liveBody,
        existingSticky: found,
        host: 'github.com',
        owner: 'Azure',
        prNumber: 9715,
        repo: 'LogicAppsUX',
      });
      expect(mockApi.updateIssueComment).toHaveBeenCalledTimes(1);
      expect(reconciled.action).toBe('reconciled');
      expect(reconciled.commentId).toBe(25);
    });

    it('aborts write in recheckSnapshot when head SHA moves before publication', async () => {
      const api = {
        getCollaboratorPermission: vi.fn(async () => 'write'),
        getPullRequest: vi.fn(async () => ({
          ...forkPr,
          head: { repo: forkRepo, sha: '9999999999999999999999999999999999999999' },
        })),
      };
      const check = await recheckSnapshot({
        api,
        eligibilityInput: {
          actor: 'maintainer',
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          repo: baseRepo,
          runAttempt: 1,
        },
        expectedBaseSha: baseSha,
        expectedHeadSha: headSha,
        owner: 'Azure',
        prNumber: 9715,
        repo: 'LogicAppsUX',
      });
      expect(check.fresh).toBe(false);
      expect(check.reason).toBe('snapshot_stale');
    });

    it('allows same-repo PRs from private-membership maintainers via authorPermission and rejects read-only contributors', () => {
      const contributorSameRepoPr = {
        author_association: 'CONTRIBUTOR',
        base: { ref: 'main', repo: baseRepo, sha: baseSha },
        draft: false,
        head: { repo: baseRepo, sha: headSha },
        labels: [],
        state: 'open',
        user: { login: 'private-member', type: 'User' },
      };

      for (const perm of ['write', 'maintain', 'admin']) {
        expect(
          evaluateEligibility({
            actorPermission: perm,
            authorPermission: perm,
            eventAction: 'opened',
            eventBaseSha: baseSha,
            eventHeadSha: headSha,
            eventName: 'pull_request_target',
            eventRef: 'refs/heads/main',
            pr: contributorSameRepoPr,
            repo: baseRepo,
          })
        ).toEqual({ eligible: true, isFork: false, reason: 'same_repo_trusted_author' });
      }

      for (const perm of ['read', 'triage', 'none', null]) {
        expect(
          evaluateEligibility({
            actorPermission: perm,
            authorPermission: perm,
            eventAction: 'opened',
            eventBaseSha: baseSha,
            eventHeadSha: headSha,
            eventName: 'pull_request_target',
            eventRef: 'refs/heads/main',
            pr: contributorSameRepoPr,
            repo: baseRepo,
          })
        ).toEqual({ eligible: false, isFork: false, reason: 'untrusted_author_association' });
      }
    });

    it('auto-allows trusted maintainer public fork PRs and rejects all negative-control fork cases', () => {
      const maintainerForkRepo = {
        full_name: 'maintainer-dev/LogicAppsUX',
        id: 888,
        owner: { login: 'maintainer-dev', type: 'User' },
        private: false,
      };
      const maintainerForkPr = {
        author_association: 'CONTRIBUTOR',
        base: { ref: 'main', repo: baseRepo, sha: baseSha },
        draft: false,
        head: { repo: maintainerForkRepo, sha: headSha },
        labels: [],
        state: 'open',
        user: { login: 'maintainer-dev', type: 'User' },
      };

      // Positive: opened / synchronize / reopened / ready_for_review with write/maintain/admin author + actor + personal head owner.
      for (const [action, perm] of [
        ['opened', 'write'],
        ['synchronize', 'maintain'],
        ['reopened', 'admin'],
        ['ready_for_review', 'write'],
      ]) {
        expect(
          evaluateEligibility({
            actorPermission: perm,
            authorPermission: perm,
            eventAction: action,
            eventBaseSha: baseSha,
            eventHeadSha: headSha,
            eventName: 'pull_request_target',
            eventRef: 'refs/heads/main',
            headOwnerPermission: perm,
            pr: maintainerForkPr,
            repo: baseRepo,
          })
        ).toEqual({ eligible: true, isFork: true, reason: 'public_fork_trusted_maintainer' });
      }

      // Negative: any one of author / actor / headOwner lacking write+ permission -> rejected.
      for (const overrides of [
        { authorPermission: 'read' },
        { actorPermission: 'read' },
        { headOwnerPermission: 'read' },
        { headOwnerPermission: 'none' },
      ]) {
        expect(
          evaluateEligibility({
            actorPermission: 'write',
            authorPermission: 'write',
            eventAction: 'opened',
            eventBaseSha: baseSha,
            eventHeadSha: headSha,
            eventName: 'pull_request_target',
            eventRef: 'refs/heads/main',
            headOwnerPermission: 'write',
            pr: maintainerForkPr,
            repo: baseRepo,
            ...overrides,
          })
        ).toEqual({ eligible: false, isFork: true, reason: 'fork_requires_label_event' });
      }

      // Negative: org-owned fork rejected even if headOwnerPermission were write.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          authorPermission: 'write',
          eventAction: 'opened',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          eventRef: 'refs/heads/main',
          headOwnerPermission: 'write',
          pr: {
            ...maintainerForkPr,
            head: {
              ...maintainerForkPr.head,
              repo: { ...maintainerForkRepo, owner: { login: 'some-org', type: 'Organization' } },
            },
          },
          repo: baseRepo,
        })
      ).toEqual({ eligible: false, isFork: true, reason: 'fork_requires_label_event' });

      // Negative: SHA mismatch on eventBaseSha or eventHeadSha -> rejected.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          authorPermission: 'write',
          eventAction: 'synchronize',
          eventBaseSha: baseSha,
          eventHeadSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          eventName: 'pull_request_target',
          eventRef: 'refs/heads/main',
          headOwnerPermission: 'write',
          pr: maintainerForkPr,
          repo: baseRepo,
        })
      ).toEqual({ eligible: false, isFork: true, reason: 'fork_sha_mismatch' });

      // Negative: private fork -> rejected.
      expect(
        evaluateEligibility({
          actorPermission: 'admin',
          authorPermission: 'admin',
          eventAction: 'opened',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          eventRef: 'refs/heads/main',
          headOwnerPermission: 'admin',
          pr: {
            ...maintainerForkPr,
            head: { ...maintainerForkPr.head, repo: { ...maintainerForkRepo, private: true } },
          },
          repo: baseRepo,
        })
      ).toEqual({ eligible: false, isFork: true, reason: 'private_fork_unsupported' });

      // Negative: workflow_dispatch on maintainer fork -> rejected.
      expect(
        evaluateEligibility({
          actorPermission: 'admin',
          authorPermission: 'admin',
          eventName: 'workflow_dispatch',
          eventRef: 'refs/heads/main',
          headOwnerPermission: 'admin',
          pr: maintainerForkPr,
          repo: baseRepo,
        })
      ).toEqual({ eligible: false, isFork: true, reason: 'fork_dispatch_disallowed' });

      // Negative: unrelated labeled event (e.g. needs-pr-update) on maintainer fork -> rejected.
      expect(
        evaluateEligibility({
          actorPermission: 'write',
          authorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: baseSha,
          eventHeadSha: headSha,
          eventName: 'pull_request_target',
          eventRef: 'refs/heads/main',
          headOwnerPermission: 'write',
          labelName: 'needs-pr-update',
          pr: maintainerForkPr,
          repo: baseRepo,
          runAttempt: 1,
        })
      ).toEqual({ eligible: false, isFork: true, reason: 'fork_wrong_label' });
    });

    it('rechecks author/actor/headOwner permissions live in recheckSnapshot, deduplicates lookups, skips timeline for maintainer forks, and handles 404 as none', async () => {
      const maintainerForkRepo = {
        full_name: 'lambrianmsft/LogicAppsUX',
        id: 888,
        owner: { login: 'lambrianmsft', type: 'User' },
        private: false,
      };
      const maintainerForkPr = {
        author_association: 'CONTRIBUTOR',
        base: { ref: 'main', repo: baseRepo, sha: baseSha },
        draft: false,
        head: { repo: maintainerForkRepo, sha: headSha },
        labels: [],
        state: 'open',
        user: { login: 'lambrianmsft', type: 'User' },
      };
      const baseEligibilityInput = {
        actor: 'lambrianmsft',
        actorPermission: 'write',
        authorLogin: 'lambrianmsft',
        authorPermission: 'write',
        authorType: 'User',
        eventAction: 'synchronize',
        eventBaseSha: baseSha,
        eventHeadSha: headSha,
        eventName: 'pull_request_target',
        eventRef: 'refs/heads/main',
        headOwnerPermission: 'write',
        repo: baseRepo,
        runAttempt: 1,
      };

      // Deduplicated lookup (actor === author === headOwner -> 1 call) and NO timeline query needed.
      const timelineSpy = vi.fn(async () => []);
      const maintainerApi = {
        getCollaboratorPermission: vi.fn(async () => 'maintain'),
        getPullRequest: vi.fn(async () => maintainerForkPr),
        listIssueTimelineEvents: timelineSpy,
      };
      const ok = await recheckSnapshot({
        api: maintainerApi,
        eligibilityInput: baseEligibilityInput,
        expectedBaseSha: baseSha,
        expectedHeadSha: headSha,
        owner: 'Azure',
        prNumber: 9783,
        repo: 'LogicAppsUX',
      });
      expect(ok).toEqual({ fresh: true, pr: maintainerForkPr, reason: 'fresh' });
      expect(maintainerApi.getCollaboratorPermission).toHaveBeenCalledTimes(1);
      expect(timelineSpy).not.toHaveBeenCalled();

      // Live downgrade on any of author, actor, or headOwner revokes eligibility.
      const distinctForkPr = {
        ...maintainerForkPr,
        head: {
          ...maintainerForkPr.head,
          repo: { ...maintainerForkRepo, owner: { login: 'fork-owner', type: 'User' } },
        },
        user: { login: 'pr-author', type: 'User' },
      };
      const distinctInput = {
        ...baseEligibilityInput,
        actor: 'trigger-actor',
        authorLogin: 'pr-author',
      };
      for (const downgradedUser of ['pr-author', 'trigger-actor', 'fork-owner']) {
        const downgradedApi = {
          getCollaboratorPermission: vi.fn(async ({ username }) => {
            if (username === downgradedUser) {
              const err = new Error('Not Found');
              err.status = 404;
              throw err;
            }
            return 'write';
          }),
          getPullRequest: vi.fn(async () => distinctForkPr),
          listIssueTimelineEvents: vi.fn(async () => []),
        };
        const revoked = await recheckSnapshot({
          api: downgradedApi,
          eligibilityInput: distinctInput,
          expectedBaseSha: baseSha,
          expectedHeadSha: headSha,
          owner: 'Azure',
          prNumber: 9783,
          repo: 'LogicAppsUX',
        });
        expect(revoked.fresh).toBe(false);
        expect(revoked.reason).toBe('eligibility_revoked:fork_requires_label_event');
      }

      // createGitHubApiClient.getCollaboratorPermission treats HTTP 404 cleanly as 'none'.
      const fetch404 = vi.fn(async () => ({ ok: false, status: 404 }));
      const ghClient = createGitHubApiClient({ fetchImpl: fetch404, token: 'test-token' });
      await expect(ghClient.getCollaboratorPermission({ owner: 'Azure', repo: 'LogicAppsUX', username: 'unknown-user' })).resolves.toBe(
        'none'
      );
    });
  });

  describe('orchestrator, redaction audit, and GitHub Actions workflow security policy', () => {
    it('runs prepare -> generate -> publish cleanly, aborts live publish on failed artifact upload, and redacts diagnostics', async () => {
      const outDir = path.join(tempDir, 'run-out');
      const prep = await prepare({
        baseSha: movedBaseSha,
        headSha: featureHeadSha,
        outDir,
        prNumber: 77,
        repoRoot: gitRepoDir,
        repository: { host: 'github.com', name: 'LogicAppsUX', owner: 'Azure' },
        runId: '4242',
      });
      expect(prep.state.built.ok).toBe(true);

      // Unconfigured strict mode fails closed and produces no fallback comment.
      const strictGen = await generate({
        endpointUrl: '',
        outDir: path.join(tempDir, 'strict-out'),
        state: prep.state,
        strict: true,
      });
      expect(strictGen.ok).toBe(false);
      expect(strictGen.comment).toBeNull();

      // Normal unconfigured run produces fallback cleanly and skips writing bundle/index.html.
      const fallbackGen = await generate({
        endpointUrl: '',
        outDir,
        state: prep.state,
        strict: false,
      });
      expect(fallbackGen.ok).toBe(true);
      expect(fallbackGen.comment).toContain(FALLBACK_BANNER);
      expect(fallbackGen.html).toBeNull();
      expect(existsSync(path.join(outDir, 'bundle/index.html'))).toBe(false);
      expect(existsSync(path.join(outDir, 'bundle/diagnostics.json'))).toBe(true);

      // Redaction audit: diagnostics & step summary contain zero secrets, URLs, or source code lines.
      const diagText = readFileSync(path.join(outDir, 'bundle/diagnostics.json'), 'utf8');
      const summaryText = formatStepSummary(fallbackGen.diagnostics);
      for (const output of [diagText, summaryText]) {
        expect(output).not.toContain('export const a = 10');
        expect(output).not.toContain('https://');
        expect(output).not.toContain('sig=');
      }

      // Live comment publish with artifactUploaded: false:
      // - strict mode aborts without posting;
      // - non-strict mode strips the workflow-run artifact link and publishes cleanly.
      const verifiedLive = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      const liveCommentWithArtifact = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verifiedLive.result,
        runId: '4242',
      });
      expect(liveCommentWithArtifact).toContain('/actions/runs/4242');
      const liveDiag = { ...fallbackGen.diagnostics, mode: 'live', outcome: 'generated_live' };

      const strictAborted = await publish({
        artifactUploaded: false,
        comment: liveCommentWithArtifact,
        diagnostics: liveDiag,
        dryRun: true,
        state: prep.state,
        strict: true,
      });
      expect(strictAborted.ok).toBe(false);
      expect(strictAborted.publishResult.action).toBe('aborted');
      expect(strictAborted.diagnostics.outcome).toBe('aborted_artifact_upload_failed');

      const strippedApi = {
        createIssueComment: vi.fn(async ({ body }) => ({ body, id: 888 })),
        listIssueComments: vi.fn(async () => []),
        updateIssueComment: vi.fn(),
      };
      const nonStrictStripped = await publish({
        api: strippedApi,
        artifactUploaded: false,
        comment: liveCommentWithArtifact,
        diagnostics: liveDiag,
        dryRun: false,
        state: prep.state,
        strict: false,
      });
      expect(nonStrictStripped.ok).toBe(true);
      expect(strippedApi.createIssueComment).toHaveBeenCalledTimes(1);
      const postedBody = strippedApi.createIssueComment.mock.calls[0][0].body;
      expect(postedBody).not.toContain('/actions/runs/4242');
      expect(postedBody).not.toContain('pr-explainer-bundle');
      expect(parseStickyMetadata(postedBody)?.mode).toBe('live');

      // Pre-Otto recheckSnapshot in generate() MUST abort before invoking Otto when fork approval is revoked.
      const fetchBeforeOttoSpy = vi.fn();
      const baseRepo = { full_name: 'Azure/LogicAppsUX', id: 100, private: false };
      const forkRepo = { full_name: 'contributor/LogicAppsUX', id: 999, private: false };
      const revokedApi = {
        getCollaboratorPermission: vi.fn(async () => 'write'),
        getPullRequest: vi.fn(async () => ({
          author_association: 'FIRST_TIME_CONTRIBUTOR',
          base: { repo: baseRepo, sha: movedBaseSha },
          head: { repo: forkRepo, sha: featureHeadSha },
          labels: [], // approval label revoked!
          state: 'open',
        })),
      };
      const preOttoAborted = await generate({
        api: revokedApi,
        dryRun: false,
        eligibilityInput: {
          actor: 'maintainer',
          actorPermission: 'write',
          eventAction: 'labeled',
          eventBaseSha: movedBaseSha,
          eventHeadSha: featureHeadSha,
          eventName: 'pull_request_target',
          labelName: 'external-approved',
          repo: baseRepo,
          runAttempt: 1,
        },
        endpointUrl: 'https://trusted.example.com/api/trigger',
        expectedOrigin: 'https://trusted.example.com',
        fetchImpl: fetchBeforeOttoSpy,
        outDir: path.join(tempDir, 'pre-otto-abort'),
        state: prep.state,
      });
      expect(fetchBeforeOttoSpy).not.toHaveBeenCalled();
      expect(preOttoAborted.shouldPublish).toBe(false);
      expect(preOttoAborted.diagnostics.outcome).toBe('aborted_eligibility_revoked:fork_label_missing');
      expect(existsSync(path.join(tempDir, 'pre-otto-abort/bundle/index.html'))).toBe(false);

      // Live run DOES write bundle/index.html (contrasting with fallback which skips HTML write).
      const liveOutDir = path.join(tempDir, 'live-run');
      const liveState = {
        ...prep.state,
        built: {
          ...prep.state.built,
          bundleDigest: fixtures.validLiveRequest.bundleDigest,
          mode: 'live',
          pr: fixtures.validLiveRequest.pr,
          request: fixtures.validLiveRequest,
          requestId: fixtures.validLiveRequest.requestId,
        },
        repository: fixtures.validLiveRequest.repository,
      };
      const liveGen = await generate({
        endpointUrl: 'https://trusted.example.com/api/trigger',
        expectedOrigin: 'https://trusted.example.com',
        fetchImpl: vi.fn(async () => new Response(JSON.stringify(fixtures.validLiveResponse), { status: 200 })),
        outDir: liveOutDir,
        state: liveState,
      });
      expect(liveGen.ok).toBe(true);
      expect(liveGen.diagnostics.mode).toBe('live');
      expect(liveGen.html).toContain(HTML_CSP);
      expect(existsSync(path.join(liveOutDir, 'bundle/index.html'))).toBe(true);

      // Identical fallback sticky comment skips cleanly during prepare() and generate().
      const binaryRepoDir = path.join(tempDir, 'binary-only-repo');
      mkdirSync(binaryRepoDir, { recursive: true });
      runGit(binaryRepoDir, ['init', '-b', 'main']);
      writeFileSync(path.join(binaryRepoDir, 'readme.txt'), 'init\n');
      runGit(binaryRepoDir, ['add', '.']);
      runGit(binaryRepoDir, ['commit', '-m', 'init']);
      const binBase = runGit(binaryRepoDir, ['rev-parse', 'HEAD']);
      writeFileSync(path.join(binaryRepoDir, 'icon.bin'), Buffer.from([0x00, 0xff, 0x10, 0x00]));
      runGit(binaryRepoDir, ['add', '.']);
      runGit(binaryRepoDir, ['commit', '-m', 'add binary']);
      const binHead = runGit(binaryRepoDir, ['rev-parse', 'HEAD']);

      const firstBinPrep = await prepare({
        baseSha: binBase,
        headSha: binHead,
        prNumber: 78,
        repoRoot: binaryRepoDir,
        repository: { host: 'github.com', name: 'LogicAppsUX', owner: 'Azure' },
        runId: '4242',
      });
      expect(firstBinPrep.state.built.mode).toBe('fallback');
      const existingBinFallback = renderStickyComment({
        bundleDigest: firstBinPrep.state.built.bundleDigest,
        evidenceSummary: firstBinPrep.state.built.evidenceSummary,
        mode: 'fallback',
        pr: firstBinPrep.state.built.pr,
        reason: firstBinPrep.state.built.fallbackReason,
        repository: firstBinPrep.state.repository,
        request: firstBinPrep.state.built.request,
        requestId: firstBinPrep.state.built.requestId,
      });
      const secondBinPrep = await prepare({
        api: {
          listIssueComments: vi.fn(async () => [{ body: existingBinFallback, id: 55, user: { id: EXPECTED_BOT_IDS['github.com'] } }]),
        },
        baseSha: binBase,
        headSha: binHead,
        prNumber: 78,
        repoRoot: binaryRepoDir,
        repository: { host: 'github.com', name: 'LogicAppsUX', owner: 'Azure' },
        runId: '4242',
      });
      expect(secondBinPrep.state.idempotency.skipWrite).toBe(true);
      expect(secondBinPrep.diagnostics.outcome).toBe('skipped_fallback_match');
      const skippedBinGen = await generate({ state: secondBinPrep.state });
      expect(skippedBinGen.shouldPublish).toBe(false);
      expect(skippedBinGen.diagnostics.outcome).toBe('skipped_fallback_match');

      // When `api` is present and not dry-run, `publish` MUST re-read fresh sticky comments
      // rather than trusting potentially stale `prepare`-time `state.existingSticky`.
      const stalePreparedState = {
        ...prep.state,
        existingSticky: { duplicateIds: [], primary: null },
      };
      const existingFallbackBody = renderStickyComment({
        bundleDigest: prep.state.built.bundleDigest,
        evidenceSummary: prep.state.built.evidenceSummary,
        mode: 'fallback',
        pr: prep.state.built.pr,
        reason: 'otto_unavailable',
        repository: prep.state.repository,
        request: prep.state.built.request,
        requestId: prep.state.built.requestId,
      });
      const freshApi = {
        createIssueComment: vi.fn(async () => ({ id: 999 })),
        listIssueComments: vi.fn(async () => [{ body: existingFallbackBody, id: 777, user: { id: EXPECTED_BOT_IDS['github.com'] } }]),
        updateIssueComment: vi.fn(async ({ commentId }) => ({ id: commentId })),
      };
      const livePublish = await publish({
        api: freshApi,
        artifactUploaded: true,
        comment: fallbackGen.comment,
        diagnostics: fallbackGen.diagnostics,
        dryRun: false,
        state: stalePreparedState,
      });
      expect(freshApi.listIssueComments).toHaveBeenCalledTimes(1);
      expect(freshApi.updateIssueComment).toHaveBeenCalledWith(expect.objectContaining({ commentId: 777 }));
      expect(freshApi.createIssueComment).not.toHaveBeenCalled();
      expect(livePublish.publishResult.action).toBe('updated');
    });

    it('enforces all security invariants in .github/workflows/pr-explainer.yml and excludes Otto deployment files', () => {
      const yml = readFileSync(WORKFLOW_PATH, 'utf8');
      expect(yml).toContain('name: PR Review Helper');
      expect(yml).toContain('pull_request_target:');
      expect(yml).toContain('types: [opened, synchronize, reopened, ready_for_review, labeled]');
      expect(yml).toContain('workflow_dispatch:');
      expect(yml).toContain("if: github.ref == 'refs/heads/main'");
      expect(yml).toContain("if: needs.preflight.outputs.eligible == 'true' && github.ref == 'refs/heads/main'");
      expect(yml).toContain('EVENT_REF: ${{ github.ref }}');
      expect(yml).toContain('authorLogin: pr.user?.login ?? null');
      expect(yml).toContain('authorPermission,');
      expect(yml).toContain('authorType: pr.user?.type ?? null');
      expect(yml).toContain('headOwnerPermission,');
      expect(yml).toContain("headOwner?.type === 'User'");
      expect(yml).toContain('isDraft: Boolean(pr.draft)');
      expect(yml).toContain('permissions: {}');
      expect(yml).toContain('environment: PR-CI');
      expect(yml).not.toContain('environment: pr-explainer');
      expect(yml).toContain('cancel-in-progress: false');
      expect(yml).toContain('actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5');
      expect(yml).toContain('actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5');
      expect(yml).toContain('actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6');

      // Every actions/setup-node@v5 step MUST disable package-manager-cache because sparse-checkout
      // cone mode checks out root package.json (which declares packageManager: pnpm), while runners
      // have no pnpm installed and scripts/pr-explainer has zero npm dependencies.
      const lines = yml.split(/\r?\n/);
      const setupNodeWithBlocks = [];
      for (let i = 0; i < lines.length; i++) {
        const usesMatch = lines[i].match(/^(\s*(?:-\s+)?)uses:\s*actions\/setup-node@/);
        if (!usesMatch) {
          continue;
        }
        const keyIndent = usesMatch[1].length;
        let inWith = false;
        const withLines = [];
        for (let j = i + 1; j < lines.length; j++) {
          const line = lines[j];
          if (line.trim() === '' || line.trimStart().startsWith('#')) {
            continue;
          }
          const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
          if (indent < keyIndent) {
            break;
          }
          if (indent === keyIndent) {
            inWith = /^with:\s*(?:#.*)?$/.test(line.trim());
            continue;
          }
          if (inWith) {
            withLines.push(line);
          }
        }
        setupNodeWithBlocks.push(withLines.join('\n'));
      }
      expect(setupNodeWithBlocks).toHaveLength(2);
      for (const withBlock of setupNodeWithBlocks) {
        expect(withBlock).toMatch(/^\s+package-manager-cache:\s*false(?:\s+#.*)?$/m);
        expect(withBlock).not.toMatch(/^\s+cache\s*:/m);
      }
      expect(yml).toContain('persist-credentials: false');
      expect(yml).toContain('submodules: false');
      expect(yml).toContain('lfs: false');
      expect(yml).toContain('pr-explainer-bundle');
      // Scoped git auth header MUST be passed via GIT_CONFIG_* env vars, never -c CLI args.
      expect(yml).toContain("GIT_CONFIG_COUNT: '2'");
      expect(yml).toContain("GIT_CONFIG_KEY_0: 'credential.helper'");
      expect(yml).toContain('GIT_CONFIG_KEY_1: `http.${serverUrl}/.extraHeader`');
      expect(yml).not.toContain('extraHeader=AUTHORIZATION');

      // Artifact upload MUST run only for live mode, gate publish link on artifact-id, and happen BEFORE publish.
      expect(yml).toContain('id: upload_bundle');
      expect(yml).toContain("if: steps.generate.outputs.mode == 'live'");
      expect(yml).toContain(
        "PR_EXPLAINER_ARTIFACT_UPLOADED: ${{ steps.upload_bundle.outcome == 'success' && steps.upload_bundle.outputs.artifact-id != '' }}"
      );
      const uploadIndex = yml.indexOf('actions/upload-artifact@');
      const publishIndex = yml.indexOf('--mode publish');
      expect(uploadIndex).toBeGreaterThan(0);
      expect(publishIndex).toBeGreaterThan(uploadIndex);

      // README documents Vitest command with -c scripts/vitest.config.ts.
      const readme = readFileSync(path.join(REPO_ROOT, 'scripts/pr-explainer/README.md'), 'utf8');
      expect(readme).toContain('npx vitest run -c scripts/vitest.config.ts scripts/__test__/pr-explainer*.spec.mjs');

      // No workflow.json or Otto deployment scripts in LogicAppsUX.
      expect(existsSync(path.join(REPO_ROOT, 'scripts/pr-explainer/workflow.json'))).toBe(false);
    });
  });

  describe('Round 1 review & CodeQL hardening regressions', () => {
    it('escapes backslashes before pipes in Markdown table cells (CodeQL #147/#148)', () => {
      expect(escapeMarkdownTableCell('a\\|b')).toBe('a\\\\\\|b');
      expect(escapeMarkdownTableCell('trailing\\')).toBe('trailing\\\\');
      expect(escapeMarkdownTableCell('line1\nline2|col')).toBe('line1 line2\\|col');

      const verified = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      const customResult = {
        ...verified.result,
        beforeAfter: [
          {
            after: {
              ...verified.result.beforeAfter[0].after,
              text: 'Uses trailing backslash\\ and pipe|delim',
            },
            before: {
              ...verified.result.beforeAfter[0].before,
              text: 'Matched raw\\|pipe directly',
            },
          },
        ],
      };
      const comment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: customResult,
        runId: '4242',
      });
      expect(comment).toContain('Matched raw\\\\\\|pipe directly');
      expect(comment).toContain('Uses trailing backslash\\\\ and pipe\\|delim');
    });

    it('neutralizes --!> HTML comments, backtick-split URLs/mentions, and email autolinks (CodeQL #146)', () => {
      // Backtick-split URLs and mentions must be neutralized AFTER backtick stripping.
      const splitUrl = sanitizeText('Visit https`://evil.example/payload and `www`.evil.example/a');
      expect(splitUrl).not.toContain('https://');
      expect(splitUrl).not.toContain('www.evil.example');
      expect(splitUrl).toContain('[link removed]');

      const splitMention = sanitizeText('Ping `@security-team` and `@@octocat` now');
      expect(splitMention).not.toContain('@security-team');
      expect(splitMention).not.toContain('@octocat');
      expect(splitMention).toContain('(at)security-team');

      // HTML comment closing variant `--!>` and tags must be stripped cleanly.
      const badTag = sanitizeText('<!-- hidden --!> visible <img src=x>');
      expect(badTag).not.toContain('<!--');
      expect(badTag).not.toContain('--!>');
      expect(badTag).not.toContain('<');
      expect(badTag).not.toContain('>');
      expect(badTag).toContain('visible');

      // Email addresses must be neutralized so GitHub autolinks cannot activate.
      const emailText = sanitizeText('Contact alice.smith@example.com for access');
      expect(emailText).not.toContain('alice.smith@example.com');
      expect(emailText).toContain('alice.smith(at)example.com');
    });

    it('safely formats adversarial PR-controlled filenames in citation labels and omission lists', () => {
      const hostilePath = 'dir/[id]/`bad`![img](https://evil.example)@admin/user@example.com/www.evil.example/file.ts';

      const safeLabel = formatSafeMarkdownFilename(hostilePath);
      expect(safeLabel).not.toContain('https://evil.example');
      expect(safeLabel).not.toContain('www.evil.example');
      expect(safeLabel).not.toContain('@admin');
      expect(safeLabel).not.toContain('user@example.com');
      // Link/image/code delimiters are escaped so they cannot break out of `[label](url)`.
      expect(safeLabel).toContain('\\`bad\\`');
      expect(safeLabel).toContain('\\!\\[img\\]');
      expect(safeLabel).toContain('\\[id\\]');
      expect(safeLabel).toContain('user\\(at\\)example.com');

      // Code span uses a backtick fence strictly longer than any contiguous backtick run inside the filename.
      const doubleTickPath = 'src/``triple```![x](https://evil.example)@org/team/www.evil.example.ts';
      const safeSpan = formatSafeCodeSpan(doubleTickPath);
      expect(safeSpan.startsWith('````')).toBe(true);
      expect(safeSpan.endsWith('````')).toBe(true);
      expect(safeSpan).not.toContain('https://evil.example');
      expect(safeSpan).not.toContain('www.evil.example');
      expect(safeSpan).not.toContain('@org/team');

      // Leading backtick filename receives CommonMark space padding.
      const leadingTickSpan = formatSafeCodeSpan('`leading.ts');
      expect(leadingTickSpan).toBe('`` `leading.ts ``');

      // End-to-end comment rendering with a git-legal adversarial filename (no `//` or `..`)
      // in both citations and omissions.
      const gitLegalHostilePath = 'dir/[id]/`bad`![img](www.evil.example)@admin/user@example.com/file.ts';
      const firstWin = fixtures.validLiveRequest.evidence.sourceWindows[0];
      const hostileRequest = {
        ...fixtures.validLiveRequest,
        evidence: {
          ...fixtures.validLiveRequest.evidence,
          files: [{ ...fixtures.validLiveRequest.evidence.files[0], path: gitLegalHostilePath }],
          omissions: [{ path: doubleTickPath, reason: 'per_file_cap' }],
          sourceWindows: [{ ...firstWin, commitSha: fixtures.validLiveRequest.pr.headSha, path: gitLegalHostilePath }],
        },
      };
      const verified = verifyResult(
        {
          ...fixtures.validLiveResponse,
          beforeAfter: [],
          diagram: null,
          overview: [
            {
              basis: 'observed',
              sources: [
                {
                  commitSha: hostileRequest.pr.headSha,
                  endLine: firstWin.startLine + firstWin.lines.length - 1,
                  path: gitLegalHostilePath,
                  startLine: firstWin.startLine,
                },
              ],
              text: 'Updates route handler.',
            },
          ],
          reviewCheckpoints: [],
          testingNotes: [],
          walkthrough: [],
        },
        hostileRequest
      );
      expect(verified.ok).toBe(true);

      const liveComment = renderStickyComment({
        mode: 'live',
        request: hostileRequest,
        result: verified.result,
        runId: '4242',
      });
      expect(liveComment).not.toContain('@admin');
      expect(liveComment).not.toContain('@org/team');
      expect(liveComment).not.toContain('user@example.com');
      expect(liveComment).toContain(safeSpan);
      // Compact citation chip uses safe disambiguated basename (`file.ts:L1-L3`),
      // while the link URL targets the percent-encoded raw GitHub blob path and
      // Changed Files table carries the neutralized full path.
      expect(liveComment).toContain(
        '[`file.ts:L1-L3`](https://github.com/Azure/LogicAppsUX/blob/2222222222222222222222222222222222222222/dir/%5Bid%5D/%60bad%60%21%5Bimg%5D%28www.evil.example%29%40admin/user%40example.com/file.ts#L1-L3)'
      );
      expect(liveComment).not.toContain('www.evil.example)');

      // When a hostile filename IS the basename itself, citation label falls back to fully
      // escaped literal text while still targeting the percent-encoded raw GitHub blob path.
      const hostileBasenamePath = 'dir/[id]`bad`![img](www.evil.example)@admin_user@example.com.ts';
      const hostileBaseReq = {
        ...hostileRequest,
        evidence: {
          ...hostileRequest.evidence,
          files: [{ ...hostileRequest.evidence.files[0], path: hostileBasenamePath }],
          sourceWindows: [{ ...hostileRequest.evidence.sourceWindows[0], path: hostileBasenamePath }],
        },
      };
      const verifiedBase = verifyResult(
        {
          ...fixtures.validLiveResponse,
          beforeAfter: [],
          diagram: null,
          overview: [
            {
              basis: 'observed',
              sources: [
                {
                  commitSha: hostileBaseReq.pr.headSha,
                  endLine: firstWin.startLine + firstWin.lines.length - 1,
                  path: hostileBasenamePath,
                  startLine: firstWin.startLine,
                },
              ],
              text: 'Updates hostile basename.',
            },
          ],
          reviewCheckpoints: [],
          testingNotes: [],
          walkthrough: [],
        },
        hostileBaseReq
      );
      expect(verifiedBase.ok).toBe(true);
      const hostileBaseComment = renderStickyComment({
        mode: 'live',
        request: hostileBaseReq,
        result: verifiedBase.result,
        runId: '4242',
      });
      expect(hostileBaseComment).toContain(
        '[\\[id\\]\\`bad\\`\\!\\[img\\]\\(\\[link removed\\]\\)\\(at\\)admin_user\\(at\\)example.com.ts:L1-L3]'
      );
      expect(hostileBaseComment).not.toContain('@admin');
      expect(hostileBaseComment).not.toContain('user@example.com');

      const fallbackComment = renderStickyComment({
        evidenceSummary: {
          additions: 1,
          binaryFiles: 0,
          deletions: 0,
          filesChanged: 1,
          omissions: [{ path: doubleTickPath, reason: 'binary' }],
        },
        mode: 'fallback',
        pr: hostileRequest.pr,
        reason: 'no_citable_text',
        repository: hostileRequest.repository,
        requestId: hostileRequest.requestId,
      });
      expect(fallbackComment).toContain(safeSpan);
      expect(fallbackComment).not.toContain('https://evil.example');
      expect(fallbackComment).not.toContain('@org/team');
    });

    it('overrides cached runAttempt with live GITHUB_RUN_ATTEMPT in generate() and publish()', async () => {
      expect(withLiveRunAttempt({ runAttempt: 1 }, { GITHUB_RUN_ATTEMPT: '2' })).toEqual({ runAttempt: 2 });
      expect(withLiveRunAttempt({ runAttempt: 1 }, { GITHUB_RUN_ATTEMPT: 'not-a-number' }).runAttempt).toBeNaN();
      expect(withLiveRunAttempt({ runAttempt: 1 }, {})).toEqual({ runAttempt: 1 });

      const prevAttempt = process.env.GITHUB_RUN_ATTEMPT;
      process.env.GITHUB_RUN_ATTEMPT = '2';
      try {
        const baseRepo = { full_name: 'Azure/LogicAppsUX', id: 100, private: false };
        const forkRepo = { full_name: 'contributor/LogicAppsUX', id: 999, private: false };
        const baseSha = fixtures.validLiveRequest.pr.baseSha;
        const headSha = fixtures.validLiveRequest.pr.headSha;
        const api = {
          getCollaboratorPermission: vi.fn(async () => 'write'),
          getPullRequest: vi.fn(async () => ({
            author_association: 'FIRST_TIME_CONTRIBUTOR',
            base: { repo: baseRepo, sha: baseSha },
            head: { repo: forkRepo, sha: headSha },
            labels: [{ name: 'external-approved' }],
            state: 'open',
          })),
        };
        const fetchSpy = vi.fn();
        const state = {
          built: {
            bundleDigest: fixtures.validLiveRequest.bundleDigest,
            evidenceSummary: { additions: 5, binaryFiles: 0, deletions: 1, filesChanged: 1, omissions: [] },
            mode: 'live',
            ok: true,
            pr: fixtures.validLiveRequest.pr,
            request: fixtures.validLiveRequest,
            requestId: fixtures.validLiveRequest.requestId,
            serializedBytes: 1024,
          },
          existingSticky: { duplicateIds: [], primary: null },
          idempotency: { skipOtto: false, skipWrite: false },
          repository: fixtures.validLiveRequest.repository,
          runId: '4242',
        };
        // Cached eligibilityInput claims runAttempt: 1, but live GITHUB_RUN_ATTEMPT=2 MUST block fork execution!
        const res = await generate({
          api,
          dryRun: false,
          eligibilityInput: {
            actor: 'maintainer',
            actorPermission: 'write',
            eventAction: 'labeled',
            eventBaseSha: baseSha,
            eventHeadSha: headSha,
            eventName: 'pull_request_target',
            labelName: 'external-approved',
            repo: baseRepo,
            runAttempt: 1,
          },
          endpointUrl: 'https://trusted.example.com/api/trigger',
          expectedOrigin: 'https://trusted.example.com',
          fetchImpl: fetchSpy,
          state,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(res.shouldPublish).toBe(false);
        expect(res.diagnostics.outcome).toBe('aborted_eligibility_revoked:fork_replay_disallowed');
      } finally {
        if (prevAttempt === undefined) {
          delete process.env.GITHUB_RUN_ATTEMPT;
        } else {
          process.env.GITHUB_RUN_ATTEMPT = prevAttempt;
        }
      }
    });

    it('clips flowchart SVG edges to node borders, renders self-loops, uses node labels in .sr-only, and enforces HTML cap', () => {
      const verified = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      const resultWithSelfLoop = {
        ...verified.result,
        diagram: {
          ...verified.result.diagram,
          edges: [
            ...verified.result.diagram.edges,
            {
              basis: 'observed',
              from: verified.result.diagram.nodes[0].id,
              label: 'retry loop',
              sources: verified.result.diagram.nodes[0].sources,
              to: verified.result.diagram.nodes[0].id,
            },
          ],
          type: 'flowchart',
        },
      };

      const html = renderExplainerHtml({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: resultWithSelfLoop,
        runId: '4242',
      });

      // CSS `.edge` must set `fill: none;` so curved `<path>` edges are never filled.
      expect(html).toContain('.edge { fill: none;');

      // Ranked lane-aware flowchart edges render as smooth cubic Bézier `<path d="M ... C ...">`
      // clipped to node borders (never center-to-center `<line>`).
      expect(html).toMatch(
        /<path d="M [\d.]+ [\d.]+ C [\d.]+ [\d.]+ [\d.]+ [\d.]+ [\d.]+ [\d.]+" fill="none" class="edge" marker-end="url\(#arrow-0\)" \/>/
      );
      expect(html).not.toMatch(/<line [^>]*class="edge"/);

      // Self-loop renders as a cubic Bézier `<path fill="none">` exiting right border and re-entering 2px outside.
      const pathMatches = [
        ...html.matchAll(
          /<path d="M ([\d.]+) ([\d.]+) C [^"]+ ([\d.]+) ([\d.]+)" fill="none" class="edge" marker-end="url\(#arrow-0\)" \/>/g
        ),
      ];
      expect(pathMatches.length).toBe(2);
      // Self-loop ends 2px outside the same right border it exited (`endX === startX + 2`).
      expect(pathMatches.some(([, sx, , ex]) => Number(ex) === Number(sx) + 2)).toBe(true);

      // Screen-reader `.sr-only` text equivalent must emit human-readable node labels, not raw node IDs.
      const srSection = html.slice(
        html.indexOf('<div class="sr-only">'),
        html.indexOf('</section>', html.indexOf('<div class="sr-only">'))
      );
      const firstLabel = resultWithSelfLoop.diagram.nodes[0].label;
      const secondLabel = resultWithSelfLoop.diagram.nodes[1].label;
      expect(srSection).toContain(`<strong>${firstLabel}</strong> \u2192 <strong>${secondLabel}</strong>`);
      expect(srSection).toContain(`<strong>${firstLabel}</strong> \u2192 <strong>${firstLabel}</strong>: retry loop`);
      expect(srSection).not.toContain(`<strong>${resultWithSelfLoop.diagram.nodes[0].id}</strong>`);

      // Tight maxBytes fallback path must strictly stay within maxBytes and close HTML cleanly.
      const tightCap = 320;
      const cappedHtml = renderExplainerHtml({
        maxBytes: tightCap,
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: resultWithSelfLoop,
        runId: '4242',
      });
      expect(Buffer.byteLength(cappedHtml, 'utf8')).toBeLessThanOrEqual(tightCap);
      expect(cappedHtml).toContain(HTML_CSP);
      expect(cappedHtml.trimEnd().endsWith('</html>')).toBe(true);
    });

    it('fails --strict on skipped_fallback_match while passing on skipped_live_match', async () => {
      const baseState = {
        built: {
          bundleDigest: fixtures.validLiveRequest.bundleDigest,
          evidenceSummary: { additions: 0, binaryFiles: 1, deletions: 0, filesChanged: 1, omissions: [] },
          fallbackReason: 'no_citable_text',
          mode: 'fallback',
          ok: true,
          pr: fixtures.validLiveRequest.pr,
          request: null,
          requestId: fixtures.validLiveRequest.requestId,
          serializedBytes: 0,
        },
        existingSticky: { duplicateIds: [], primary: { id: 10 } },
        idempotency: { reason: 'identical_fallback_comment', skipOtto: false, skipWrite: true },
        repository: fixtures.validLiveRequest.repository,
        runId: '4242',
      };

      // Non-strict fallback skip succeeds without republishing.
      const nonStrictFallback = await generate({ state: baseState, strict: false });
      expect(nonStrictFallback.ok).toBe(true);
      expect(nonStrictFallback.shouldPublish).toBe(false);
      expect(nonStrictFallback.diagnostics.outcome).toBe('skipped_fallback_match');

      // Strict fallback skip MUST fail closed (ok: false) in both generate() and publish().
      const strictFallbackGen = await generate({ state: baseState, strict: true });
      expect(strictFallbackGen.ok).toBe(false);
      expect(strictFallbackGen.shouldPublish).toBe(false);
      expect(strictFallbackGen.diagnostics.outcome).toBe('skipped_fallback_match');

      const strictFallbackPub = await publish({
        comment: null,
        diagnostics: strictFallbackGen.diagnostics,
        dryRun: true,
        state: baseState,
        strict: true,
      });
      expect(strictFallbackPub.ok).toBe(false);

      // Confirmed current live match MUST still pass in strict mode (both generate() and publish()).
      const liveMatchState = {
        ...baseState,
        built: { ...baseState.built, fallbackReason: null, mode: 'live', request: fixtures.validLiveRequest },
        idempotency: { reason: 'already_current_live', skipOtto: true, skipWrite: true },
      };
      const strictLiveGen = await generate({ state: liveMatchState, strict: true });
      expect(strictLiveGen.ok).toBe(true);
      expect(strictLiveGen.shouldPublish).toBe(false);
      expect(strictLiveGen.diagnostics.outcome).toBe('skipped_live_match');

      const strictLivePub = await publish({
        comment: null,
        diagnostics: strictLiveGen.diagnostics,
        dryRun: true,
        state: liveMatchState,
        strict: true,
      });
      expect(strictLivePub.ok).toBe(true);
    });
  });

  describe('Security hardening: timeline verification, post-Otto TOCTOU, GFM prose escaping, and trigger gates', () => {
    const baseRepo = { full_name: 'Azure/LogicAppsUX', id: 100, private: false };
    const forkRepo = { full_name: 'contributor/LogicAppsUX', id: 999, private: false };
    const baseSha = fixtures.validLiveRequest.pr.baseSha;
    const headSha = fixtures.validLiveRequest.pr.headSha;
    const forkPr = {
      author_association: 'FIRST_TIME_CONTRIBUTOR',
      base: { repo: baseRepo, sha: baseSha },
      draft: false,
      head: { repo: forkRepo, sha: headSha },
      labels: [{ name: 'external-approved' }],
      state: 'open',
      user: { login: 'external-dev', type: 'User' },
    };
    const sameRepoPr = {
      author_association: 'MEMBER',
      base: { repo: baseRepo, sha: baseSha },
      draft: false,
      head: { repo: baseRepo, sha: headSha },
      labels: [],
      state: 'open',
      user: { login: 'team-member', type: 'User' },
    };

    it('rejects fork label revocation + triage re-add race via PR timeline and accepts valid maintainer timeline event', async () => {
      const eligibilityInput = {
        actor: 'maintainer-a',
        actorPermission: 'write',
        eventAction: 'labeled',
        eventBaseSha: baseSha,
        eventHeadSha: headSha,
        eventName: 'pull_request_target',
        labelName: 'external-approved',
        repo: baseRepo,
        runAttempt: 1,
      };

      // Case 1: Maintainer added -> Maintainer revoked -> Triage user re-added while queued => REJECT.
      const racedApi = {
        getCollaboratorPermission: vi.fn(async ({ username }) => (username === 'maintainer-a' ? 'write' : 'triage')),
        getPullRequest: vi.fn(async () => forkPr),
        listIssueTimelineEvents: vi.fn(async () => [
          {
            actor: { login: 'maintainer-a' },
            created_at: '2026-01-15T12:00:00Z',
            event: 'labeled',
            label: { name: 'external-approved' },
          },
          {
            actor: { login: 'maintainer-a' },
            created_at: '2026-01-15T12:01:00Z',
            event: 'unlabeled',
            label: { name: 'external-approved' },
          },
          {
            actor: { login: 'triage-user' },
            created_at: '2026-01-15T12:02:00Z',
            event: 'labeled',
            label: { name: 'external-approved' },
          },
        ]),
      };
      const raced = await recheckSnapshot({
        api: racedApi,
        eligibilityInput,
        expectedBaseSha: baseSha,
        expectedHeadSha: headSha,
        owner: 'Azure',
        prNumber: 9715,
        repo: 'LogicAppsUX',
      });
      expect(raced.fresh).toBe(false);
      expect(raced.reason).toBe('label_reapplied_without_maintainer_approval');
      expect(racedApi.getCollaboratorPermission).toHaveBeenCalledWith(expect.objectContaining({ username: 'triage-user' }));

      // Case 2: Timeline shows label's latest event is unlabeled (or missing) => REJECT.
      const missingTimelineApi = {
        getCollaboratorPermission: vi.fn(async () => 'write'),
        getPullRequest: vi.fn(async () => forkPr),
        listIssueTimelineEvents: vi.fn(async () => [
          {
            actor: { login: 'maintainer-a' },
            created_at: '2026-01-15T12:00:00Z',
            event: 'labeled',
            label: { name: 'external-approved' },
          },
          {
            actor: { login: 'maintainer-a' },
            created_at: '2026-01-15T12:01:00Z',
            event: 'unlabeled',
            label: { name: 'external-approved' },
          },
        ]),
      };
      const unlabeledResult = await recheckSnapshot({
        api: missingTimelineApi,
        eligibilityInput,
        expectedBaseSha: baseSha,
        expectedHeadSha: headSha,
        owner: 'Azure',
        prNumber: 9715,
        repo: 'LogicAppsUX',
      });
      expect(unlabeledResult.fresh).toBe(false);
      expect(unlabeledResult.reason).toBe('label_not_verified_on_timeline');

      // Case 3: Valid maintainer `labeled` timeline event => PASS.
      const validApi = {
        getCollaboratorPermission: vi.fn(async () => 'write'),
        getPullRequest: vi.fn(async () => forkPr),
        listIssueTimelineEvents: vi.fn(async () => [
          {
            actor: { login: 'maintainer-a' },
            created_at: '2026-01-15T12:00:00Z',
            event: 'labeled',
            label: { name: 'external-approved' },
          },
        ]),
      };
      const valid = await recheckSnapshot({
        api: validApi,
        eligibilityInput,
        expectedBaseSha: baseSha,
        expectedHeadSha: headSha,
        owner: 'Azure',
        prNumber: 9715,
        repo: 'LogicAppsUX',
      });
      expect(valid.fresh).toBe(true);
      expect(valid.reason).toBe('fresh');

      // Case 4: createGitHubApiClient.listIssueTimelineEvents calls the expected REST endpoint.
      const fetchSpy = vi.fn(async () => ({
        json: async () => [{ event: 'labeled', label: { name: 'external-approved' } }],
        ok: true,
        status: 200,
      }));
      const ghClient = createGitHubApiClient({ fetchImpl: fetchSpy, token: 'test-token' });
      const events = await ghClient.listIssueTimelineEvents({ owner: 'Azure', prNumber: 9715, repo: 'LogicAppsUX' });
      expect(events).toHaveLength(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.github.com/repos/Azure/LogicAppsUX/issues/9715/timeline?per_page=100&page=1',
        expect.objectContaining({ method: 'GET' })
      );
    });

    it('aborts generate() AFTER Otto returns and writes NO bundle/index.html if PR head moves or closes mid-generation', async () => {
      const cases = [
        {
          expectedOutcome: 'aborted_snapshot_stale',
          mutatedPr: { ...sameRepoPr, head: { repo: baseRepo, sha: 'f'.repeat(40) } },
          name: 'head SHA force-pushed mid-generation',
        },
        {
          expectedOutcome: 'aborted_pr_closed_before_write',
          mutatedPr: { ...sameRepoPr, state: 'closed' },
          name: 'PR closed mid-generation',
        },
        {
          expectedOutcome: 'aborted_pr_draft',
          mutatedPr: { ...sameRepoPr, draft: true },
          name: 'PR converted to draft mid-generation',
        },
      ];

      for (const tc of cases) {
        const outDir = mkdtempSync(path.join(os.tmpdir(), 'pr-explainer-post-toctou-'));
        try {
          let prReadCount = 0;
          const api = {
            getCollaboratorPermission: vi.fn(async () => 'write'),
            getPullRequest: vi.fn(async () => {
              prReadCount += 1;
              // 1st call (pre-Otto): fresh; 2nd call (post-Otto): mutated mid-generation.
              return prReadCount === 1 ? sameRepoPr : tc.mutatedPr;
            }),
          };
          const fetchSpy = vi.fn(async () => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(fixtures.validLiveResponse),
          }));
          const state = {
            built: {
              bundleDigest: fixtures.validLiveRequest.bundleDigest,
              evidenceSummary: { additions: 1, binaryFiles: 0, deletions: 0, filesChanged: 1, omissions: [] },
              fallbackReason: null,
              mode: 'live',
              ok: true,
              pr: fixtures.validLiveRequest.pr,
              request: fixtures.validLiveRequest,
              requestId: fixtures.validLiveRequest.requestId,
              serializedBytes: 1200,
            },
            existingSticky: { duplicateIds: [], primary: null },
            idempotency: { reason: 'no_existing_sticky', skipOtto: false, skipWrite: false },
            repository: fixtures.validLiveRequest.repository,
            runId: '4242',
          };

          const result = await generate({
            api,
            dryRun: false,
            eligibilityInput: {
              actor: 'team-member',
              actorPermission: 'write',
              eventAction: 'synchronize',
              eventBaseSha: baseSha,
              eventHeadSha: headSha,
              eventName: 'pull_request_target',
              repo: baseRepo,
              runAttempt: 1,
            },
            endpointUrl: 'https://trusted.example.com/api/trigger',
            expectedOrigin: 'https://trusted.example.com',
            fetchImpl: fetchSpy,
            outDir,
            state,
          });

          // Otto was called once (pre-check passed), then post-Otto recheck aborted cleanly.
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(api.getPullRequest).toHaveBeenCalledTimes(2);
          expect(result.shouldPublish).toBe(false);
          expect(result.html).toBeNull();
          expect(result.comment).toBeNull();
          expect(result.diagnostics.mode).toBe('aborted');
          expect(result.diagnostics.outcome).toBe(tc.expectedOutcome);
          expect(existsSync(path.join(outDir, 'bundle', 'index.html'))).toBe(false);
          expect(existsSync(path.join(outDir, 'comment.md'))).toBe(false);
        } finally {
          rmSync(outDir, { force: true, recursive: true });
        }
      }
    });

    it('escapes adversarial GFM prose at all model sinks so zero untrusted clickable links appear', () => {
      // Direct escapeMarkdownProse check covers all GFM metacharacters and table pipes.
      const escapedDirect = escapeMarkdownProse('Use *bold* _em_ ~del~ [ref][1] (x) \\| end', { tableCell: true });
      expect(escapedDirect).toBe('Use \\*bold\\* \\_em\\_ \\~del\\~ \\[ref\\]\\[1\\] \\(x\\) \\\\\\| end');

      const cite = fixtures.validLiveResponse.overview[0].sources;
      const hostileResult = {
        ...fixtures.validLiveResponse,
        beforeAfter: [
          {
            after: { basis: 'observed', sources: cite, text: '![x](https://evil.test/a.png) and **bold** _em_ |pipe|' },
            before: { basis: 'observed', sources: cite, text: '[phish](https://evil.test) and <https://evil.test>' },
          },
        ],
        overview: [
          {
            basis: 'observed',
            sources: cite,
            text: 'Checks [phish](https://evil.test), <https://evil.test>, and [ref][1]\n[1]: https://evil.test',
          },
        ],
        reviewCheckpoints: [
          {
            basis: 'observed',
            sources: cite,
            text: 'Inspect ![x](https://evil.test/a.png) and [nested[link]](https://evil.test)',
          },
        ],
        testingNotes: [
          {
            basis: 'observed',
            sources: cite,
            text: 'Verify [ref][2]\n[2]: https://evil.test/bypass and `raw` _tokens_',
          },
        ],
        walkthrough: [
          {
            basis: 'observed',
            sources: cite,
            text: 'Walks <https://evil.test/raw> and [click](https://evil.test/click)',
          },
        ],
      };

      const verified = verifyResult(hostileResult, fixtures.validLiveRequest);
      expect(verified.ok).toBe(true);

      const runId = '987654321';
      const comment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId,
      });

      // Zero evil.test strings or unescaped reference-link definitions anywhere in comment.
      expect(comment).not.toContain('evil.test');
      expect(comment).not.toMatch(/^\s*\[[^\]]+\]:/m);
      expect(comment).not.toMatch(/!\[[^\]]*\]\([^)]*\)/);
      expect(comment).not.toMatch(/<https?:\/\/[^>]+>/i);

      // Extract EVERY Markdown link `[...](dest)` and verify ALL destinations are strictly
      // pinned LogicAppsUX blob URLs or the trusted Actions run artifact link.
      const linkMatches = [...comment.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)];
      expect(linkMatches.length).toBeGreaterThan(0);
      const allowedBlobPrefix = `https://github.com/Azure/LogicAppsUX/blob/`;
      const allowedRunUrl = `https://github.com/Azure/LogicAppsUX/actions/runs/${runId}`;
      for (const [, dest] of linkMatches) {
        const isPinnedBlob =
          dest.startsWith(allowedBlobPrefix) &&
          (dest.includes(`/${fixtures.validLiveRequest.pr.headSha}/`) ||
            dest.includes(`/${fixtures.validLiveRequest.pr.comparisonBaseSha}/`));
        const isRunLink = dest === allowedRunUrl;
        expect(isPinnedBlob || isRunLink).toBe(true);
      }

      // Also verify direct renderStickyComment (even without verifyResult) leaves zero untrusted links.
      const unverifiedComment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: hostileResult,
        runId,
      });
      expect(unverifiedComment).not.toContain('evil.test');
      const unverifiedLinks = [...unverifiedComment.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)];
      for (const [, dest] of unverifiedLinks) {
        const isPinnedBlob =
          dest.startsWith(allowedBlobPrefix) &&
          (dest.includes(`/${fixtures.validLiveRequest.pr.headSha}/`) ||
            dest.includes(`/${fixtures.validLiveRequest.pr.comparisonBaseSha}/`));
        expect(isPinnedBlob || dest === allowedRunUrl).toBe(true);
      }
    });

    it('rejects draft PRs, bot-authored PRs, and non-main workflow_dispatch events', () => {
      // Draft PR rejected (via pr.draft and via fallback isDraft flag).
      const draftDecision = evaluateEligibility({
        eventAction: 'opened',
        eventName: 'pull_request_target',
        pr: { ...sameRepoPr, draft: true },
        repo: baseRepo,
      });
      expect(draftDecision.eligible).toBe(false);
      expect(draftDecision.reason).toBe('pr_draft');

      const draftFlagDecision = evaluateEligibility({
        eventAction: 'opened',
        eventName: 'pull_request_target',
        isDraft: true,
        pr: { ...sameRepoPr, draft: undefined },
        repo: baseRepo,
      });
      expect(draftFlagDecision.eligible).toBe(false);
      expect(draftFlagDecision.reason).toBe('pr_draft');

      // Bot-authored PR rejected via user.type === 'Bot' or `[bot]` login suffix.
      const botTypeDecision = evaluateEligibility({
        eventAction: 'opened',
        eventName: 'pull_request_target',
        pr: { ...sameRepoPr, user: { login: 'dependabot', type: 'Bot' } },
        repo: baseRepo,
      });
      expect(botTypeDecision.eligible).toBe(false);
      expect(botTypeDecision.reason).toBe('bot_author');

      const botSuffixDecision = evaluateEligibility({
        eventAction: 'opened',
        eventName: 'pull_request_target',
        pr: { ...sameRepoPr, user: { login: 'renovate[bot]', type: 'User' } },
        repo: baseRepo,
      });
      expect(botSuffixDecision.eligible).toBe(false);
      expect(botSuffixDecision.reason).toBe('bot_author');

      // workflow_dispatch rejected on non-main ref and accepted on refs/heads/main.
      const nonMainDispatch = evaluateEligibility({
        eventName: 'workflow_dispatch',
        eventRef: 'refs/heads/feature/untrusted',
        pr: sameRepoPr,
        repo: baseRepo,
      });
      expect(nonMainDispatch.eligible).toBe(false);
      expect(nonMainDispatch.reason).toBe('dispatch_non_default_ref');

      const mainDispatch = evaluateEligibility({
        eventName: 'workflow_dispatch',
        eventRef: 'refs/heads/main',
        pr: sameRepoPr,
        repo: baseRepo,
      });
      expect(mainDispatch.eligible).toBe(true);
      expect(mainDispatch.reason).toBe('same_repo_dispatch');

      // ready_for_review on same-repo non-draft human PR targeting main is eligible.
      const readyDecision = evaluateEligibility({
        eventAction: 'ready_for_review',
        eventName: 'pull_request_target',
        eventRef: 'refs/heads/main',
        pr: { ...sameRepoPr, base: { ...sameRepoPr.base, ref: 'main' } },
        repo: baseRepo,
      });
      expect(readyDecision.eligible).toBe(true);

      // pull_request_target on non-main/backport base branch is rejected cleanly.
      const nonMainBaseRef = evaluateEligibility({
        eventAction: 'opened',
        eventName: 'pull_request_target',
        eventRef: 'refs/heads/main',
        pr: { ...sameRepoPr, base: { ...sameRepoPr.base, ref: 'release/2026-q1' } },
        repo: baseRepo,
      });
      expect(nonMainBaseRef.eligible).toBe(false);
      expect(nonMainBaseRef.reason).toBe('non_default_base_branch');

      const nonMainEventRef = evaluateEligibility({
        eventAction: 'opened',
        eventName: 'pull_request_target',
        eventRef: 'refs/heads/release/2026-q1',
        pr: sameRepoPr,
        repo: baseRepo,
      });
      expect(nonMainEventRef.eligible).toBe(false);
      expect(nonMainEventRef.reason).toBe('non_default_base_branch');

      // Fork PR targeting a non-main branch is also rejected with non_default_base_branch.
      const forkNonMainBase = evaluateEligibility({
        actorPermission: 'write',
        eventAction: 'labeled',
        eventBaseSha: forkPr.base.sha,
        eventHeadSha: forkPr.head.sha,
        eventName: 'pull_request_target',
        eventRef: 'refs/heads/release/2026-q1',
        labelName: 'external-approved',
        pr: { ...forkPr, base: { ...forkPr.base, ref: 'release/2026-q1' } },
        repo: baseRepo,
        runAttempt: 1,
      });
      expect(forkNonMainBase.eligible).toBe(false);
      expect(forkNonMainBase.reason).toBe('non_default_base_branch');
    });
  });

  describe('PR Explainer UX v2 modernization', () => {
    it('upgrades existing v1 live sticky to v2 on live target and preserves v1 live on fallback (never downgrades)', async () => {
      expect(RENDERER_VERSION).toBe(2);
      const reqId = fixtures.validLiveRequest.requestId;
      const v1LiveSticky = {
        id: 501,
        metadata: {
          mode: 'live',
          reason: null,
          rendererVersion: 1,
          requestId: reqId,
          runId: '1000',
          schemaVersion: 1,
        },
      };
      const v2LiveSticky = {
        id: 502,
        metadata: {
          mode: 'live',
          reason: null,
          rendererVersion: 2,
          requestId: reqId,
          runId: '2000',
          schemaVersion: 1,
        },
      };
      const v2FallbackSticky = {
        id: 503,
        metadata: {
          mode: 'fallback',
          reason: 'otto_unavailable',
          rendererVersion: 2,
          requestId: reqId,
          runId: null,
          schemaVersion: 1,
        },
      };

      // Existing live v2 with matching requestId skips both Otto and write.
      expect(decideIdempotency(v2LiveSticky, { rendererVersion: 2, requestId: reqId, targetMode: 'live' })).toEqual({
        reason: 'live_up_to_date',
        skipOtto: true,
        skipWrite: true,
      });

      // Existing live v1 with matching requestId upgrades in place when targetMode is live.
      expect(decideIdempotency(v1LiveSticky, { rendererVersion: 2, requestId: reqId, targetMode: 'live' })).toEqual({
        reason: 'update_required',
        skipOtto: false,
        skipWrite: false,
      });

      // Existing live v1 is PRESERVED (never downgraded to fallback) when targetMode is fallback.
      expect(
        decideIdempotency(v1LiveSticky, {
          rendererVersion: 2,
          requestId: reqId,
          targetMode: 'fallback',
          targetReason: 'otto_unavailable',
        })
      ).toEqual({
        reason: 'skipped_preserve_live',
        skipOtto: false,
        skipWrite: true,
      });

      // Existing fallback v2 with identical requestId + rendererVersion + reason skips write.
      expect(
        decideIdempotency(v2FallbackSticky, {
          rendererVersion: 2,
          requestId: reqId,
          targetMode: 'fallback',
          targetReason: 'otto_unavailable',
        })
      ).toEqual({
        reason: 'fallback_up_to_date',
        skipOtto: false,
        skipWrite: true,
      });

      // End-to-end generate() + publish() with skipped_preserve_live does not overwrite the comment and fails --strict.
      const api = {
        createIssueComment: vi.fn(),
        deleteIssueComment: vi.fn(),
        getPullRequest: vi.fn(async () => ({
          base: { repo: { id: 1 }, sha: fixtures.validLiveRequest.pr.baseSha },
          head: { repo: { id: 1 }, sha: fixtures.validLiveRequest.pr.headSha },
          state: 'open',
        })),
        updateIssueComment: vi.fn(),
      };
      const preserveState = {
        built: {
          bundleDigest: fixtures.validLiveRequest.bundleDigest,
          evidenceSummary: { additions: 1, binaryFiles: 0, deletions: 0, filesChanged: 1, omissions: [] },
          fallbackReason: 'otto_unavailable',
          mode: 'fallback',
          ok: true,
          pr: fixtures.validLiveRequest.pr,
          request: null,
          requestId: reqId,
          serializedBytes: 0,
        },
        existingSticky: { duplicateIds: [], primary: v1LiveSticky },
        idempotency: { reason: 'skipped_preserve_live', skipOtto: false, skipWrite: true },
        repository: fixtures.validLiveRequest.repository,
        runId: '4242',
      };
      const genStrict = await generate({ api, dryRun: false, state: preserveState, strict: true });
      expect(genStrict.ok).toBe(false);
      expect(genStrict.shouldPublish).toBe(false);
      expect(genStrict.diagnostics.outcome).toBe('skipped_preserve_live');

      const strictPreserve = await publish({
        api,
        comment: genStrict.comment,
        diagnostics: genStrict.diagnostics,
        dryRun: false,
        state: preserveState,
        strict: true,
      });
      expect(strictPreserve.ok).toBe(false);
      expect(strictPreserve.diagnostics.outcome).toBe('skipped_preserve_live');
      expect(api.updateIssueComment).not.toHaveBeenCalled();
      expect(api.createIssueComment).not.toHaveBeenCalled();

      const genNonStrict = await generate({ api, dryRun: false, state: preserveState, strict: false });
      expect(genNonStrict.ok).toBe(true);
      expect(genNonStrict.diagnostics.outcome).toBe('skipped_preserve_live');
      const nonStrictPreserve = await publish({
        api,
        comment: genNonStrict.comment,
        diagnostics: genNonStrict.diagnostics,
        dryRun: false,
        state: preserveState,
        strict: false,
      });
      expect(nonStrictPreserve.ok).toBe(true);
      expect(nonStrictPreserve.diagnostics.outcome).toBe('skipped_preserve_live');
    });

    it('normalizes diagrams: coerces unknown laneId to null, picks primary connected component, lists other changed areas, and omits <2 node graphs', () => {
      const src = fixtures.validLiveResponse.overview[0].sources;
      const diagram = {
        direction: 'LR',
        edges: [
          // Smaller unchanged component (2 nodes, 0 changed)
          { basis: 'observed', from: 'u1', label: 'steady', sources: src, to: 'u2' },
          // Primary component: 3 nodes, 2 changed, branching at p1 -> p2 and p1 -> p3
          { basis: 'observed', from: 'p1', label: 'validate token quickly before routing', sources: src, to: 'p2' },
          { basis: 'inferred', from: 'p1', label: 'reject invalid', sources: src, to: 'p3' },
          // Straight-line transition p2 -> p4 (outDegree(p2)=1, inDegree(p4)=1 => label omitted in Mermaid)
          { basis: 'observed', from: 'p2', label: 'straight line label', sources: src, to: 'p4' },
        ],
        kind: 'flowchart',
        lanes: [{ id: 'core', label: 'Core Layer' }],
        nodes: [
          { basis: 'observed', change: 'unchanged', id: 'u1', label: 'Legacy Caller', laneId: null, sources: src },
          { basis: 'observed', change: 'unchanged', id: 'u2', label: 'Legacy Sink', laneId: null, sources: src },
          {
            basis: 'observed',
            change: 'added',
            id: 'p1',
            label: 'Token Guard Service (added)',
            laneId: 'core',
            sources: src,
          },
          {
            basis: 'observed',
            change: 'modified',
            id: 'p2',
            label: 'Session Middleware - inferred',
            laneId: 'nonexistent-lane',
            sources: src,
          },
          { basis: 'observed', change: 'removed', id: 'p3', label: 'Old Bypass', laneId: 'core', sources: src },
          { basis: 'observed', change: 'unchanged', id: 'p4', label: 'Audit Logger', laneId: null, sources: src },
          // Isolated changed node outside primary component -> must appear in Other changed areas.
          { basis: 'observed', change: 'modified', id: 'iso', label: 'Telemetry Config', laneId: null, sources: src },
        ],
      };

      const normalized = normalizeDiagramForPreview(diagram);
      expect(normalized.renderable).toBe(true);
      // Unknown laneId on p2 is coerced to null rather than dropping p2!
      const p2 = normalized.primaryComponent.nodes.find((n) => n.id === 'p2');
      expect(p2).toBeDefined();
      expect(p2.laneId).toBeNull();
      expect(normalized.primaryComponent.nodes.map((n) => n.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
      expect(normalized.otherChangedNodes.map((n) => n.id)).toEqual(['iso']);

      const mermaid = compileMermaid(diagram);
      expect(mermaid.startsWith('flowchart TB\n')).toBe(true);
      expect(mermaid).not.toContain('flowchart LR');
      // Zero %%{init}%%, linkStyle, class, or direction overrides.
      expect(mermaid).not.toMatch(/^\s*(class|linkStyle|direction)\b/m);
      expect(mermaid).not.toContain('%%{');
      // Shape + prefix grammar + :::change semantic classes with stray `(added)` / `- inferred` noise stripped.
      expect(mermaid).toContain('n0(["+ Token Guard Service"]):::added');
      expect(mermaid).toContain('n1("Session Middleware"):::modified');
      expect(mermaid).toContain('n2{{"\u2212 Old Bypass"}}:::removed');
      expect(mermaid).toContain('n3["Audit Logger"]:::unchanged');
      // Dual-theme semantic classDefs and translucent tinted glass subgraph style.
      expect(mermaid).toContain('  classDef added fill:#113d2a,stroke:#3fb950,stroke-width:2px,color:#d2fadd');
      expect(mermaid).toContain('  classDef modified fill:#132e52,stroke:#58a6ff,stroke-width:2px,color:#dbeafe');
      expect(mermaid).toContain('  classDef removed fill:#4c171d,stroke:#f85149,stroke-width:2px,stroke-dasharray:5 3,color:#ffd8d6');
      expect(mermaid).toContain('  classDef unchanged fill:#21262d,stroke:#8b949e,stroke-width:1.5px,color:#e6edf3');
      expect(mermaid).toContain('  style l0 fill:#388bfd18,stroke:#58a6ff66,stroke-width:1.5px,stroke-dasharray:4 4');
      // Branch edge labels emitted (truncated to <=22 chars at word boundary); straight-line label omitted!
      expect(mermaid).toContain('n0 -->|"validate token..."| n1');
      expect(mermaid).toContain('n0 -.->|"reject invalid"| n2');
      expect(mermaid).toContain('n1 --> n3');
      expect(mermaid).not.toContain('straight line label');

      // Subgraph translucent glass container palette cycles across 4+ emitted lanes.
      const fiveLaneDiagram = {
        direction: 'TB',
        edges: [
          { basis: 'observed', from: 'a', label: '', sources: src, to: 'b' },
          { basis: 'observed', from: 'b', label: '', sources: src, to: 'c' },
          { basis: 'observed', from: 'c', label: '', sources: src, to: 'd' },
          { basis: 'observed', from: 'd', label: '', sources: src, to: 'e' },
        ],
        kind: 'flowchart',
        lanes: [
          { id: 'lane0', label: 'Layer 0' },
          { id: 'lane1', label: 'Layer 1' },
          { id: 'lane2', label: 'Layer 2' },
          { id: 'lane3', label: 'Layer 3' },
          { id: 'lane4', label: 'Layer 4' },
        ],
        nodes: [
          { basis: 'observed', change: 'added', id: 'a', label: 'A', laneId: 'lane0', sources: src },
          { basis: 'observed', change: 'modified', id: 'b', label: 'B', laneId: 'lane1', sources: src },
          { basis: 'observed', change: 'removed', id: 'c', label: 'C', laneId: 'lane2', sources: src },
          { basis: 'observed', change: 'unchanged', id: 'd', label: 'D', laneId: 'lane3', sources: src },
          { basis: 'observed', change: 'modified', id: 'e', label: 'E', laneId: 'lane4', sources: src },
        ],
      };
      const fiveLaneMermaid = compileMermaid(fiveLaneDiagram);
      expect(fiveLaneMermaid).toContain('  style l0 fill:#388bfd18,stroke:#58a6ff66,stroke-width:1.5px,stroke-dasharray:4 4');
      expect(fiveLaneMermaid).toContain('  style l1 fill:#8957e518,stroke:#a371f766,stroke-width:1.5px,stroke-dasharray:4 4');
      expect(fiveLaneMermaid).toContain('  style l2 fill:#1b7c8318,stroke:#39c5cf66,stroke-width:1.5px,stroke-dasharray:4 4');
      expect(fiveLaneMermaid).toContain('  style l3 fill:#d2992218,stroke:#e3b34166,stroke-width:1.5px,stroke-dasharray:4 4');
      expect(fiveLaneMermaid).toContain('  style l4 fill:#388bfd18,stroke:#58a6ff66,stroke-width:1.5px,stroke-dasharray:4 4');

      // Comment includes updated flowchart color legend and #### Other changed areas for isolated changed node.
      const comment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: { ...fixtures.validLiveResponse, diagram },
        runId: '4242',
      });
      expect(comment).toContain(
        '<sub>Green = added · Blue = modified · Red = removed · Slate = unchanged · Solid = observed · Dashed = inferred</sub>'
      );
      expect(comment).toContain('#### Other changed areas');
      expect(comment).toContain('Telemetry Config');

      // Single-node or self-loop-only flowchart omits Mermaid fence completely.
      const nonRenderable = {
        direction: 'TB',
        edges: [{ basis: 'observed', from: 'only', label: 'self', sources: src, to: 'only' }],
        kind: 'flowchart',
        lanes: [],
        nodes: [{ basis: 'observed', change: 'modified', id: 'only', label: 'Single Node', laneId: null, sources: src }],
      };
      expect(compileMermaid(nonRenderable)).toBeNull();
      const singleComment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: { ...fixtures.validLiveResponse, diagram: nonRenderable },
        runId: '4242',
      });
      expect(singleComment).not.toContain('```mermaid');
      expect(singleComment).toContain('#### Other changed areas');
      expect(singleComment).toContain('Single Node');
    });

    it('renders sequence diagrams <=4 with autonumber + inference notes, and >4 as numbered cited text', () => {
      const src = fixtures.validLiveResponse.overview[0].sources;
      const smallSeq = {
        direction: 'LR',
        edges: [
          { basis: 'observed', from: 'a', label: 'submit request', sources: src, to: 'b' },
          { basis: 'inferred', from: 'b', label: 'async webhook', sources: src, to: 'c' },
        ],
        kind: 'sequence',
        lanes: [],
        nodes: [
          { basis: 'observed', change: 'added', id: 'a', label: 'Gateway', laneId: null, sources: src },
          { basis: 'observed', change: 'modified', id: 'b', label: 'Validator', laneId: null, sources: src },
          { basis: 'observed', change: 'removed', id: 'c', label: 'Legacy Sink', laneId: null, sources: src },
        ],
      };

      const mermaid = compileMermaid(smallSeq);
      expect(mermaid).toContain('sequenceDiagram\n  autonumber');
      expect(mermaid).toContain('participant n0 as + Gateway');
      expect(mermaid).toContain('participant n1 as Validator');
      expect(mermaid).toContain('participant n2 as \u2212 Legacy Sink');
      expect(mermaid).toContain('n0->>n1: submit request');
      expect(mermaid).toContain('n1->>n2: async webhook');
      // Sequence diagrams stay clean without flowchart classDefs, styles, or %%{init}%%.
      expect(mermaid).not.toContain('classDef');
      expect(mermaid).not.toMatch(/^\s*style\s/m);
      expect(mermaid).not.toContain('%%{');

      const seqComment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: { ...fixtures.validLiveResponse, diagram: smallSeq },
        runId: '4242',
      });
      expect(seqComment).toContain('```mermaid');
      expect(seqComment).toContain('<sub>Solid = observed · dashed = inferred</sub>');
      expect(seqComment).not.toContain('Green = added');
      expect(seqComment).toContain('<sub>Inferred interactions (step numbers match diagram above):</sub>');
      expect(seqComment).toContain('2. **Validator** \u2192 **Legacy Sink**: async webhook *(inferred)*');

      // >4 participants omits Mermaid and emits numbered cited text equivalent in the comment.
      const largeSeq = {
        direction: 'LR',
        edges: [
          { basis: 'observed', from: 'p1', label: 'step one', sources: src, to: 'p2' },
          { basis: 'inferred', from: 'p2', label: 'step two', sources: src, to: 'p3' },
          { basis: 'observed', from: 'p3', label: 'step three', sources: src, to: 'p4' },
          { basis: 'observed', from: 'p4', label: 'step four', sources: src, to: 'p5' },
        ],
        kind: 'sequence',
        lanes: [],
        nodes: [
          { basis: 'observed', change: 'added', id: 'p1', label: 'Alpha', laneId: null, sources: src },
          { basis: 'observed', change: 'modified', id: 'p2', label: 'Beta', laneId: null, sources: src },
          { basis: 'observed', change: 'modified', id: 'p3', label: 'Gamma', laneId: null, sources: src },
          { basis: 'observed', change: 'modified', id: 'p4', label: 'Delta', laneId: null, sources: src },
          { basis: 'observed', change: 'unchanged', id: 'p5', label: 'Epsilon', laneId: null, sources: src },
        ],
      };
      expect(compileMermaid(largeSeq)).toBeNull();
      const largeComment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: { ...fixtures.validLiveResponse, diagram: largeSeq },
        runId: '4242',
      });
      expect(largeComment).not.toContain('```mermaid');
      expect(largeComment).toContain('1. **Alpha** \u2192 **Beta**: step one');
      expect(largeComment).toContain('2. **Beta** \u2192 **Gamma**: step two *(inferred)*');
    });

    it('renders unified v2 sticky layout, disambiguated citation chips, stripArtifactRunLink, and closed <details> sections', () => {
      // Disambiguation: unique basename stays short, colliding basenames expand to parent/basename,
      // and sanitization collisions append ` (2)`.
      const map = buildCitationShortPathMap(['src/a/index.ts', 'src/b/index.ts', 'src/unique.ts', 'docs/file<a>.ts', 'docs/file<b>.ts']);
      expect(map.get('src/unique.ts')).toBe('unique.ts');
      expect(map.get('src/a/index.ts')).toBe('a/index.ts');
      expect(map.get('src/b/index.ts')).toBe('b/index.ts');
      // When sanitization still collides after expanding full path depth, appends ` (2)`.
      const collisionMap = buildCitationShortPathMap(['x/<.ts', 'x/>.ts']);
      expect(collisionMap.get('x/<.ts')).toBe('x/<.ts');
      expect(collisionMap.get('x/>.ts')).toBe('x/>.ts (2)');

      const diffBasePr = {
        ...fixtures.validLiveRequest.pr,
        baseSha: '9999999999999999999999999999999999999999',
        comparisonBaseSha: fixtures.validLiveRequest.pr.comparisonBaseSha,
      };
      const reqWithMergeBase = {
        ...fixtures.validLiveRequest,
        evidence: {
          ...fixtures.validLiveRequest.evidence,
          files: [
            ...fixtures.validLiveRequest.evidence.files,
            {
              additions: null,
              binary: true,
              deletions: null,
              path: 'assets/logo.png',
              previousPath: 'assets/old-logo.png',
              status: 'R',
            },
          ],
          omissions: [...(fixtures.validLiveRequest.evidence.omissions ?? []), { path: 'assets/logo.png', reason: 'binary' }],
        },
        pr: diffBasePr,
      };
      const respWithMergeBase = {
        ...fixtures.validLiveResponse,
        baseSha: diffBasePr.baseSha,
      };
      const verified = verifyResult(respWithMergeBase, reqWithMergeBase);
      expect(verified.ok).toBe(true);

      const comment = renderStickyComment({
        mode: 'live',
        request: reqWithMergeBase,
        result: verified.result,
        runId: '987654321',
      });

      expect(comment).toContain('## PR Review Helper');
      expect(comment).toContain(
        '<sub>Snapshot: `9999999` \u2192 `2222222` (merge-base `1111111`) · 3 files · +10 / \u22123 · 1 binary · [Offline report](https://github.com/Azure/LogicAppsUX/actions/runs/987654321)</sub>'
      );
      expect(comment).toContain('### Overview');
      expect(comment).toContain('### Architecture & Flow');
      expect(comment).toContain('### Before & After');
      expect(comment).toContain('### Review Checkpoints\n\n1. ');
      expect(comment).toContain('<details><summary>Walkthrough</summary>');
      expect(comment).toContain('<details><summary>Testing Notes</summary>');
      expect(comment).toContain('<details><summary>Changed Files (3)</summary>');
      expect(comment).toContain('`assets/old-logo.png` \u2192 `assets/logo.png`');
      expect(comment).toContain('<details><summary>Coverage &amp; Omissions</summary>');
      // Compact citation chip uses basename rather than full path.
      expect(comment).toContain('[`guard.ts:L1-L6`](');

      // stripArtifactRunLink cleanly strips only the Offline report segment without breaking </sub>.
      const stripped = stripArtifactRunLink(comment);
      expect(stripped).not.toContain('[Offline report]');
      expect(stripped).toContain(
        '<sub>Snapshot: `9999999` \u2192 `2222222` (merge-base `1111111`) · 3 files · +10 / \u22123 · 1 binary</sub>'
      );
    });

    it('renders modernized offline HTML with dual-theme tokens, 3px rails, explicit badges, and ranked lane-aware SVGs with cycle gutters', () => {
      const src = fixtures.validLiveResponse.overview[0].sources;
      const multiCompDiagram = {
        direction: 'LR',
        edges: [
          // Component 1: cycle a -> b -> a across two lanes
          { basis: 'observed', from: 'a', label: 'authorize', sources: src, to: 'b' },
          { basis: 'inferred', from: 'b', label: 'retry refresh', sources: src, to: 'a' },
          // Component 2: separate connected component c -> d
          { basis: 'observed', from: 'c', label: 'emit metric', sources: src, to: 'd' },
        ],
        kind: 'flowchart',
        lanes: [
          { id: 'edge', label: 'Edge' },
          { id: 'auth', label: 'Auth' },
        ],
        nodes: [
          { basis: 'observed', change: 'added', id: 'a', label: 'Ingress Proxy', laneId: 'edge', sources: src },
          { basis: 'observed', change: 'modified', id: 'b', label: 'Token Verifier', laneId: 'auth', sources: src },
          { basis: 'observed', change: 'removed', id: 'c', label: 'Legacy Counter', laneId: null, sources: src },
          { basis: 'observed', change: 'unchanged', id: 'd', label: 'Metrics Sink', laneId: null, sources: src },
          { basis: 'observed', change: 'added', id: 'iso', label: 'Isolated Feature Flag', laneId: null, sources: src },
        ],
      };

      const html = renderExplainerHtml({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: { ...fixtures.validLiveResponse, diagram: multiCompDiagram },
        runId: '4242',
      });

      // Exact Light & Dark dual-theme CSS variables.
      for (const token of [
        '--bg: #f6f8fa;',
        '--card: #ffffff;',
        '--border: #d0d7de;',
        '--text: #1f2328;',
        '--muted: #59636e;',
        '--accent: #0969da;',
        '--added: #1a7f37;',
        '--removed: #cf222e;',
        '--connector: #656d76;',
        '--bg: #0d1117;',
        '--card: #161b22;',
        '--border: #30363d;',
        '--text: #e6edf3;',
        '--muted: #9da7b3;',
        '--accent: #58a6ff;',
        '--added: #3fb950;',
        '--removed: #f85149;',
        '--connector: #8b949e;',
      ]) {
        expect(html).toContain(token);
      }

      // 15px / 1.5 typography, 12px card radius, 3px semantic rails (cards + SVG nodes), explicit badges.
      expect(html).toContain('font-size: 15px;');
      expect(html).toContain('line-height: 1.5;');
      expect(html).toContain('border-radius: 12px;');
      expect(html).toContain('border-left: 3px solid var(--accent);');
      expect(html).toContain('height="3" rx="1.5" class="node-rail node-rail-added"');
      expect(html).toContain('>Added</text>');
      expect(html).toContain('>Modified</text>');
      expect(html).toContain('>Removed</text>');
      expect(html).toContain('>Unchanged</text>');

      // Renders BOTH connected components as separate ranked SVGs with unique IDs + tabindex="0" containers.
      expect(html).toContain('<title id="diagram-title-0">PR architecture flowchart</title>');
      expect(html).toContain('<title id="diagram-title-1">PR architecture flowchart (component 2)</title>');
      expect(html).toContain('id="arrow-0"');
      expect(html).toContain('id="arrow-1"');
      expect((html.match(/class="diagram-scroll" tabindex="0"/g) ?? []).length).toBe(2);

      // Cycle back-edge routed via cubic Bézier through side gutter; forward edges also cubic Bézier.
      expect(html).toContain('class="edge edge-inferred" marker-end="url(#arrow-0)"');
      expect(html).not.toMatch(/<line [^>]*class="edge"/);

      // Isolated changed node rendered under Other changed areas with 3px left semantic rail & explicit badge.
      expect(html).toContain('<h3>Other changed areas</h3>');
      expect(html).toContain('class="area-card rail-left-added"');
      expect(html).toContain('Isolated Feature Flag');

      // Security invariants still hold.
      expect(html).toContain(HTML_CSP);
      expect(html).not.toMatch(/<script\b/i);
      expect(html).not.toMatch(/\son\w+=/i);
      expect(html).not.toContain('token.startsWith("tok_")');
    });
  });

  describe('SAS expiry job summary warning', () => {
    const fixedNowMs = Date.parse('2026-12-01T12:00:00.000Z');
    const secretHost = 'https://otto-secret-edge.internal.example/api/pr-explainer/v1';
    const secretSig = 'SUPER_SECRET_SIG_TOKEN_999';

    it('returns null when se is missing, >7 days away, invalid URL, or unparseable se', () => {
      expect(inspectSasExpiry('', { nowMs: fixedNowMs })).toBeNull();
      expect(inspectSasExpiry(null, { nowMs: fixedNowMs })).toBeNull();
      expect(inspectSasExpiry('not-a-valid-url', { nowMs: fixedNowMs })).toBeNull();
      expect(inspectSasExpiry(`${secretHost}?sig=${secretSig}`, { nowMs: fixedNowMs })).toBeNull();
      expect(inspectSasExpiry(`${secretHost}?se=&sig=${secretSig}`, { nowMs: fixedNowMs })).toBeNull();
      expect(inspectSasExpiry(`${secretHost}?se=not-a-date&sig=${secretSig}`, { nowMs: fixedNowMs })).toBeNull();
      // 7 days + 1 second away -> outside default 7-day warning window.
      expect(
        inspectSasExpiry(`${secretHost}?se=2026-12-08T12:00:01.0000000Z&sig=${secretSig}`, {
          nowMs: fixedNowMs,
        })
      ).toBeNull();
      expect(formatSasExpirySummaryWarning(null)).toBe('');
    });

    it('returns expiring_soon within 7 days (including .NET "o" 7-digit ISO and uppercase SE) and renders warning once on generate only', () => {
      // .NET "o" 7-digit fractional-second UTC format, 6.5 days away -> ceil = 7 days.
      const dotNetSe = '2026-12-08T00:00:00.0000000Z';
      const warning = inspectSasExpiry(`${secretHost}?SE=${encodeURIComponent(dotNetSe)}&sig=${secretSig}`, {
        nowMs: fixedNowMs,
      });
      expect(warning).toEqual({
        daysRemaining: 7,
        expiresAt: '2026-12-08T00:00:00.000Z',
        status: 'expiring_soon',
      });

      // Singular `1 day` when < 24 hours remain.
      const oneDayWarning = inspectSasExpiry(`${secretHost}?se=2026-12-02T00:00:00.0000000Z&sig=${secretSig}`, {
        nowMs: fixedNowMs,
      });
      expect(oneDayWarning).toEqual({
        daysRemaining: 1,
        expiresAt: '2026-12-02T00:00:00.000Z',
        status: 'expiring_soon',
      });
      expect(formatSasExpirySummaryWarning(oneDayWarning)).toContain('expires in 1 day (`2026-12-02T00:00:00.000Z`)');

      const generateDiag = buildDiagnostics({
        mode: 'live',
        outcome: 'generated_live',
        sasExpiryWarning: warning,
        stage: 'generate',
      });
      const generateSummary = formatStepSummary(generateDiag);
      expect(generateSummary).toContain('> [!WARNING]');
      expect(generateSummary).toContain('PR Review Helper callback SAS token expires in 7 days (`2026-12-08T00:00:00.000Z`)');
      expect(generateSummary).toContain('Rotate the callback URL secret in the `PR-CI` GitHub Environment.');
      expect(generateSummary).not.toMatch(/otto/i);
      expect(generateSummary).not.toContain('`pr-explainer` GitHub Environment');
      // Zero leakage of URL, origin, path, sig=, or raw 7-digit se string.
      expect(generateSummary).not.toContain(secretHost);
      expect(generateSummary).not.toContain('otto-secret-edge.internal.example');
      expect(generateSummary).not.toContain('/api/pr-explainer/v1');
      expect(generateSummary).not.toContain(secretSig);
      expect(generateSummary).not.toContain('sig=');
      expect(generateSummary).not.toContain(dotNetSe);

      // Must NOT duplicate on `stage: 'publish'`.
      const publishDiag = { ...generateDiag, stage: 'publish' };
      const publishSummary = formatStepSummary(publishDiag);
      expect(publishSummary).not.toContain('> [!WARNING]');
      expect(publishSummary).not.toMatch(/otto/i);
    });

    it('returns expired when se <= nowMs and formats expired warning without leaking URL', () => {
      const exactBoundary = inspectSasExpiry(`${secretHost}?se=2026-12-01T12:00:00.0000000Z&sig=${secretSig}`, {
        nowMs: fixedNowMs,
      });
      expect(exactBoundary).toEqual({
        daysRemaining: 0,
        expiresAt: '2026-12-01T12:00:00.000Z',
        status: 'expired',
      });

      const pastWarning = inspectSasExpiry(`${secretHost}?se=2026-11-28T00:00:00.0000000Z&sig=${secretSig}`, {
        nowMs: fixedNowMs,
      });
      expect(pastWarning).toEqual({
        daysRemaining: 0,
        expiresAt: '2026-11-28T00:00:00.000Z',
        status: 'expired',
      });

      const block = formatSasExpirySummaryWarning(pastWarning);
      expect(block).toContain('> [!WARNING]');
      expect(block).toContain('PR Review Helper callback SAS token expired on `2026-11-28T00:00:00.000Z`');
      expect(block).toContain('Rotate the callback URL secret in the `PR-CI` GitHub Environment.');
      expect(block).not.toMatch(/otto/i);
      expect(block).not.toContain('`pr-explainer` GitHub Environment');
      expect(block).not.toContain(secretHost);
      expect(block).not.toContain(secretSig);
      expect(block).not.toContain('0000000Z');
    });

    it('records sasExpiryWarning in generate() even on idempotent skip (skipOtto: true) and emits once in --mode all', async () => {
      const expiringIso = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const expiringUrl = `${secretHost}?se=${encodeURIComponent(expiringIso)}&sig=${secretSig}`;

      const skipState = {
        built: {
          bundleDigest: fixtures.validLiveRequest.bundleDigest,
          evidenceSummary: { additions: 1, binaryFiles: 0, deletions: 0, files: [], filesChanged: 1, omissions: [] },
          fallbackReason: null,
          isDivergent: false,
          mode: 'live',
          ok: true,
          pr: fixtures.validLiveRequest.pr,
          reason: null,
          request: fixtures.validLiveRequest,
          requestId: fixtures.validLiveRequest.requestId,
          serializedBytes: 1234,
        },
        existingSticky: { duplicateIds: [], primary: { id: 101 } },
        idempotency: { reason: 'skipped_live_match', skipOtto: true, skipWrite: true },
        repository: fixtures.validLiveRequest.repository,
        runId: '4242',
        strict: false,
      };

      const fetchSpy = vi.fn();
      const skippedGen = await generate({
        endpointUrl: expiringUrl,
        fetchImpl: fetchSpy,
        state: skipState,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(skippedGen.diagnostics.outcome).toBe('skipped_live_match');
      expect(skippedGen.diagnostics.sasExpiryWarning).toEqual({
        daysRemaining: 3,
        expiresAt: expiringIso,
        status: 'expiring_soon',
      });
      const serializedDiag = JSON.stringify(skippedGen.diagnostics);
      expect(serializedDiag).not.toContain(secretHost);
      expect(serializedDiag).not.toContain(secretSig);

      // Verify `--mode all` emits the warning once into GITHUB_STEP_SUMMARY without leakage.
      const modeAllTemp = mkdtempSync(path.join(os.tmpdir(), 'pr-explainer-sas-all-'));
      const origSummary = process.env.GITHUB_STEP_SUMMARY;
      const origOttoUrl = process.env.OTTO_PR_EXPLAINER_URL;
      const origOttoOrigin = process.env.OTTO_PR_EXPLAINER_ORIGIN;
      const origToken = process.env.GITHUB_TOKEN;
      try {
        const repoDir = path.join(modeAllTemp, 'repo');
        const outDir = path.join(modeAllTemp, 'out');
        const summaryPath = path.join(modeAllTemp, 'step-summary.md');
        mkdirSync(repoDir, { recursive: true });
        runGit(repoDir, ['init', '-b', 'main']);
        writeFileSync(path.join(repoDir, 'a.txt'), 'v1\n');
        runGit(repoDir, ['add', '.']);
        runGit(repoDir, ['commit', '-m', 'init']);
        const baseSha = runGit(repoDir, ['rev-parse', 'HEAD']);
        writeFileSync(path.join(repoDir, 'a.txt'), 'v2\n');
        runGit(repoDir, ['add', '.']);
        runGit(repoDir, ['commit', '-m', 'update']);
        const headSha = runGit(repoDir, ['rev-parse', 'HEAD']);

        process.env.GITHUB_STEP_SUMMARY = summaryPath;
        process.env.OTTO_PR_EXPLAINER_URL = expiringUrl;
        // Force immediate local fallback without network calls via origin mismatch.
        process.env.OTTO_PR_EXPLAINER_ORIGIN = 'https://expected-other.example';
        delete process.env.GITHUB_TOKEN;

        // Dry-run `--mode all` transitions stage to `publish` after fallback generation
        // and should emit the SAS warning exactly once.
        const res = await run([
          '--mode',
          'all',
          '--base',
          baseSha,
          '--head',
          headSha,
          '--pr',
          '99',
          '--repo-root',
          repoDir,
          '--out-dir',
          outDir,
          '--dry-run',
        ]);
        expect(res.exitCode).toBe(0);
        expect(res.diagnostics.stage).toBe('publish');
        expect(res.diagnostics.sasExpiryWarning?.status).toBe('expiring_soon');

        const writtenSummary = readFileSync(summaryPath, 'utf8');
        expect((writtenSummary.match(/> \[!WARNING\]/g) ?? []).length).toBe(1);
        expect(writtenSummary).toContain('PR Review Helper callback SAS token expires in 3 days');
        expect(writtenSummary).not.toMatch(/otto/i);
        expect(writtenSummary).not.toContain(secretHost);
        expect(writtenSummary).not.toContain(secretSig);
      } finally {
        if (origSummary === undefined) {
          delete process.env.GITHUB_STEP_SUMMARY;
        } else {
          process.env.GITHUB_STEP_SUMMARY = origSummary;
        }
        if (origOttoUrl === undefined) {
          delete process.env.OTTO_PR_EXPLAINER_URL;
        } else {
          process.env.OTTO_PR_EXPLAINER_URL = origOttoUrl;
        }
        if (origOttoOrigin === undefined) {
          delete process.env.OTTO_PR_EXPLAINER_ORIGIN;
        } else {
          process.env.OTTO_PR_EXPLAINER_ORIGIN = origOttoOrigin;
        }
        if (origToken === undefined) {
          delete process.env.GITHUB_TOKEN;
        } else {
          process.env.GITHUB_TOKEN = origToken;
        }
        rmSync(modeAllTemp, { force: true, recursive: true });
      }
    });
  });

  describe('Public branding ("PR Review Helper") and zero visible internal keywords', () => {
    function stripHiddenMetaComment(markdown) {
      return markdown.replace(/<!--\s*pr-explainer-meta:[\s\S]*?-->/g, '');
    }

    it('renders live comment, fallback comments (otto_unavailable & otto_invalid), and offline HTML as PR Review Helper with zero visible "otto"', () => {
      expect(FALLBACK_BANNER).toBe('Evidence-only fallback — automated review analysis unavailable');
      expect(FALLBACK_BANNER).not.toMatch(/otto/i);

      // 1. Live comment (keeps native GitHub ```mermaid rendering).
      const verified = verifyResult(fixtures.validLiveResponse, fixtures.validLiveRequest);
      expect(verified.ok).toBe(true);
      const liveComment = renderStickyComment({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId: '987654321',
      });
      expect(liveComment).toContain('## PR Review Helper');
      expect(liveComment).toContain('```mermaid');
      expect(stripHiddenMetaComment(liveComment)).not.toMatch(/otto/i);

      // 2. Fallback comments for internal reasons preserve schema metadata while mapping visible reason neutrally.
      const stripStyleBlocks = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, '');
      // Matches standalone or prefixed internal keywords (`Otto`, `otto_unavailable`, `OTTO_PR_EXPLAINER_URL`)
      // while avoiding false positives on CSS `margin-bottom`.
      const internalKeywordRe = /(?:^|[^a-z])otto/i;

      for (const [internalReason, expectedPublicReason] of [
        ['otto_unavailable', 'analysis_unavailable'],
        ['otto_invalid', 'analysis_invalid'],
        ['unconfigured', 'unconfigured'],
      ]) {
        const fallbackComment = renderStickyComment({
          mode: 'fallback',
          reason: internalReason,
          request: fixtures.validLiveRequest,
        });
        expect(fallbackComment).toContain('## PR Review Helper');
        expect(fallbackComment).toContain(`> **${FALLBACK_BANNER}** (reason: \`${expectedPublicReason}\`)`);
        // Hidden metadata preserves canonical schema enum compatibility.
        expect(parseStickyMetadata(fallbackComment)?.reason).toBe(internalReason);
        // Visible comment body contains zero "otto".
        expect(stripHiddenMetaComment(fallbackComment)).not.toMatch(/otto/i);

        // 3. Offline HTML (fallback) renders PR Review Helper and maps internal reasons neutrally.
        const fallbackHtml = renderExplainerHtml({
          mode: 'fallback',
          reason: internalReason,
          request: fixtures.validLiveRequest,
        });
        expect(fallbackHtml).toContain('<title>PR Review Helper — PR #');
        expect(fallbackHtml).toContain('<h1>PR Review Helper</h1>');
        expect(fallbackHtml).toContain(`(reason: <code>${expectedPublicReason}</code>)`);
        expect(stripStyleBlocks(fallbackHtml)).not.toMatch(/otto/i);
        expect(fallbackHtml).not.toMatch(internalKeywordRe);
      }

      // 4. Offline HTML (live + ultra-compact cap fallback) renders PR Review Helper with zero "otto".
      const liveHtml = renderExplainerHtml({
        mode: 'live',
        request: fixtures.validLiveRequest,
        result: verified.result,
        runId: '987654321',
      });
      expect(liveHtml).toContain('<title>PR Review Helper — PR #');
      expect(liveHtml).toContain('<h1>PR Review Helper</h1>');
      expect(stripStyleBlocks(liveHtml)).not.toMatch(/otto/i);
      expect(liveHtml).not.toMatch(internalKeywordRe);

      const compactHtml = renderExplainerHtml({
        maxBytes: 260,
        mode: 'fallback',
        reason: 'otto_unavailable',
        request: fixtures.validLiveRequest,
      });
      expect(compactHtml).toContain('<title>PR Review Helper</title>');
      expect(compactHtml).not.toMatch(/otto/i);

      // 5. GitHub Step Summary with fallbackReason: 'otto_unavailable' and SAS warning contains zero "otto".
      const summary = formatStepSummary(
        buildDiagnostics({
          fallbackReason: 'otto_unavailable',
          mode: 'fallback',
          outcome: 'generated_fallback',
          sasExpiryWarning: {
            daysRemaining: 2,
            expiresAt: '2026-12-03T00:00:00.000Z',
            status: 'expiring_soon',
          },
          stage: 'generate',
        })
      );
      expect(summary).toContain('### PR Review Helper Diagnostics');
      expect(summary).toContain('| Fallback reason | `analysis_unavailable` |');
      expect(summary).not.toMatch(/otto/i);
    });
  });

  it('produces identical canonicalJson regardless of key insertion order', () => {
    expect(canonicalJson({ b: 2, a: { y: 1, x: 0 } })).toBe('{"a":{"x":0,"y":1},"b":2}');
  });
});
