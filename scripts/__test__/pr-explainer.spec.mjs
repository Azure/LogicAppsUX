import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildSanitizedGitEnv,
  collectPrEvidence,
  computeBundleDigest,
  EVIDENCE_KIND,
  extractMatchingDiffSection,
  mergeRawAndNumstat,
  parseCliArgs,
  parseNumstatZ,
  parseRawDiffZ,
  sanitizeControlChars,
  SCHEMA_VERSION,
  selectSourceWindowsRoundRobin,
  truncateUtf8ToByteLimit,
} from '../pr-explainer/evidence.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../..');
const cliScriptPath = path.resolve(repoRoot, 'scripts/pr-explainer/evidence.mjs');

// Real merged commit pair from Azure/LogicAppsUX (#9715).
const PR_9715_BASE_SHA = 'f7fd6635dc058c0cb202405882e717a2024fc9cd';
const PR_9715_HEAD_SHA = '17e5a6515209add080cd72a4db947cc8abc003ee';

function runCli(args, envOverrides = {}) {
  return spawnSync(process.execPath, [cliScriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
}

function gitIn(dir, args, envOverrides = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: '2026-01-15T12:00:00+00:00',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_COMMITTER_DATE: '2026-01-15T12:00:00+00:00',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test Author',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

describe('scripts/pr-explainer/evidence.mjs', () => {
  describe('real repository revision pair (#9715)', () => {
    it('produces deterministic canonical JSON, verified OIDs, and zero worktree mutation', () => {
      const statusBefore = execFileSync('git', ['status', '--porcelain'], {
        cwd: repoRoot,
        encoding: 'utf8',
      });

      const firstRun = runCli(['--base-sha', PR_9715_BASE_SHA, '--head-sha', PR_9715_HEAD_SHA, '--repo-root', repoRoot], {
        AZURE_DEVOPS_EXT_PAT: 'fake-pat-should-be-stripped',
        GH_TOKEN: 'fake-gh-token-should-be-stripped',
        GIT_ASKPASS: '/nonexistent/askpass',
        GITHUB_TOKEN: 'fake-github-token-should-be-stripped',
      });
      const secondRun = runCli(['--base-sha', PR_9715_BASE_SHA, '--head-sha', PR_9715_HEAD_SHA, '--repo-root', repoRoot]);

      expect(firstRun.status).toBe(0);
      expect(firstRun.stderr).toBe('');
      expect(secondRun.status).toBe(0);
      expect(secondRun.stderr).toBe('');

      // Byte-for-byte determinism across independent runs.
      expect(secondRun.stdout).toBe(firstRun.stdout);

      const firstBundle = JSON.parse(firstRun.stdout);
      const secondBundle = JSON.parse(secondRun.stdout);

      expect(firstBundle.schemaVersion).toBe(SCHEMA_VERSION);
      expect(firstBundle.kind).toBe(EVIDENCE_KIND);
      expect(firstBundle.bundleDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(firstBundle.bundleDigest).toBe(secondBundle.bundleDigest);
      expect(computeBundleDigest(firstBundle)).toBe(firstBundle.bundleDigest);

      // Verify exact commit and tree OIDs against git directly.
      const expectedBaseTree = execFileSync('git', ['rev-parse', '--verify', `${PR_9715_BASE_SHA}^{tree}`], {
        cwd: repoRoot,
        encoding: 'utf8',
      }).trim();
      const expectedHeadTree = execFileSync('git', ['rev-parse', '--verify', `${PR_9715_HEAD_SHA}^{tree}`], {
        cwd: repoRoot,
        encoding: 'utf8',
      }).trim();

      expect(Object.keys(firstBundle)).toEqual([
        'bundleDigest',
        'commit',
        'files',
        'kind',
        'limits',
        'omissions',
        'patches',
        'revisions',
        'schemaVersion',
        'sourceWindows',
        'summary',
      ]);

      expect(firstBundle.revisions).toEqual({
        allowNonAncestor: false,
        baseSha: PR_9715_BASE_SHA,
        baseTreeSha: expectedBaseTree,
        headSha: PR_9715_HEAD_SHA,
        headTreeSha: expectedHeadTree,
        isBaseAncestor: true,
        isSoleParent: true,
        mergeBaseShas: [PR_9715_BASE_SHA],
        parentShas: [PR_9715_BASE_SHA],
      });

      expect(firstBundle.limits).toEqual({
        contextLines: 3,
        maxFilePatchBytes: 12000,
        maxSourceWindows: 20,
        maxTotalPatchBytes: 120000,
      });

      expect(firstBundle.commit.sha).toBe(PR_9715_HEAD_SHA);
      expect(firstBundle.commit.subject).toContain('#9715');
      expect(firstBundle.commit.authorDate).toBeTruthy();

      expect(firstBundle.files.map((file) => file.path)).toEqual([
        'libs/logic-apps-shared/src/designer-client-services/lib/standard/README.md',
        'libs/logic-apps-shared/src/designer-client-services/lib/standard/__tests__/management.spec.ts',
        'libs/logic-apps-shared/src/designer-client-services/lib/standard/management.ts',
        'libs/logic-apps-shared/src/designer-client-services/lib/standard/run.ts',
      ]);

      // Verify exact canonical v1 field shapes across files, patches, omissions, sourceWindows, and summary.
      for (const file of firstBundle.files) {
        expect(Object.keys(file)).toEqual([
          'additions',
          'binary',
          'deletions',
          'newMode',
          'newOid',
          'oldMode',
          'oldOid',
          'path',
          'previousPath',
          'rawStatus',
          'status',
        ]);
        expect(file.oldOid).toMatch(/^[0-9a-f]{40}$/);
        expect(file.newOid).toMatch(/^[0-9a-f]{40}$/);
      }

      for (const patch of firstBundle.patches) {
        expect(Object.keys(patch)).toEqual(['includedBytes', 'originalBytes', 'patch', 'path', 'previousPath', 'status', 'truncated']);
      }

      for (const omission of firstBundle.omissions) {
        expect(Object.keys(omission)).toEqual(['includedBytes', 'originalBytes', 'path', 'reason']);
      }

      for (const window of firstBundle.sourceWindows) {
        expect(Object.keys(window)).toEqual(['baseLine', 'commitSha', 'endLine', 'headLine', 'lines', 'path', 'startLine']);
        expect(window.startLine).toBeGreaterThanOrEqual(1);
        expect(window.endLine).toBeGreaterThanOrEqual(window.startLine);
        expect(window.lines.length).toBe(window.endLine - window.startLine + 1);
        expect(window.lines[0].lineNumber).toBe(window.startLine);
        expect(window.lines[window.lines.length - 1].lineNumber).toBe(window.endLine);
      }

      expect(Object.keys(firstBundle.summary)).toEqual([
        'additions',
        'binaryFiles',
        'deletions',
        'filesChanged',
        'omissionsCount',
        'patchesIncluded',
        'sourceWindowsIncluded',
        'sourceWindowsTruncated',
        'totalPatchBytes',
      ]);
      expect(firstBundle.summary.filesChanged).toBe(4);
      expect(firstBundle.summary.binaryFiles).toBe(0);
      expect(firstBundle.summary.sourceWindowsIncluded).toBe(20);
      expect(firstBundle.summary.sourceWindowsTruncated).toBe(true);

      // All four changed files should have at least one pinned source window via round-robin selection.
      const windowedPaths = new Set(firstBundle.sourceWindows.map((window) => window.path));
      for (const file of firstBundle.files) {
        expect(windowedPaths.has(file.path)).toBe(true);
      }

      // Confirm zero working tree mutation.
      const statusAfter = execFileSync('git', ['status', '--porcelain'], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      expect(statusAfter).toBe(statusBefore);
    });
  });

  describe('synthetic temporary git repository invariants', () => {
    let tempRepoDir;
    let baseSha;
    let headSha;
    let divergedSha;
    let blobSha;
    let treeSha;
    let annotatedTagSha;

    beforeAll(() => {
      tempRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-explainer-evidence-test-'));
      gitIn(tempRepoDir, ['init', '-b', 'main']);
      gitIn(tempRepoDir, ['config', 'user.name', 'Test Author']);
      gitIn(tempRepoDir, ['config', 'user.email', 'test@example.invalid']);

      // Commit 1 (base): seed files for rename, modify, delete, and cap tests.
      fs.writeFileSync(
        path.join(tempRepoDir, 'old-name.txt'),
        ['alpha 1', 'alpha 2', 'alpha 3', 'alpha 4', 'alpha 5', 'alpha 6', 'alpha 7', 'alpha 8'].join('\n') + '\n'
      );
      fs.writeFileSync(path.join(tempRepoDir, 'pure-old.txt'), ['line one', 'line two', 'line three'].join('\n') + '\n');
      fs.writeFileSync(path.join(tempRepoDir, 'to-delete.txt'), ['drop 1', 'drop 2', 'drop 3'].join('\n') + '\n');
      fs.writeFileSync(path.join(tempRepoDir, 'modify.txt'), ['keep 1', 'before change', 'keep 3'].join('\n') + '\n');
      fs.writeFileSync(path.join(tempRepoDir, 'large-a.txt'), `${'a'.repeat(80)}\n`.repeat(30));
      fs.writeFileSync(path.join(tempRepoDir, 'large-b.txt'), `${'b'.repeat(80)}\n`.repeat(30));

      gitIn(tempRepoDir, ['add', '.']);
      gitIn(tempRepoDir, ['commit', '-m', 'chore: initial base commit']);
      baseSha = gitIn(tempRepoDir, ['rev-parse', 'HEAD']);
      treeSha = gitIn(tempRepoDir, ['rev-parse', `${baseSha}^{tree}`]);
      blobSha = gitIn(tempRepoDir, ['rev-parse', `${baseSha}:modify.txt`]);

      // Create an annotated tag pointing at baseSha to verify tag OIDs are rejected.
      gitIn(tempRepoDir, ['tag', '-a', 'v0.0.1', '-m', 'annotated tag', baseSha]);
      annotatedTagSha = gitIn(tempRepoDir, ['rev-parse', 'v0.0.1']);

      // Diverged branch off baseSha for non-ancestor merge-base checks.
      gitIn(tempRepoDir, ['checkout', '-b', 'diverged']);
      fs.writeFileSync(path.join(tempRepoDir, 'diverged.txt'), 'separate branch work\n');
      gitIn(tempRepoDir, ['add', 'diverged.txt']);
      gitIn(tempRepoDir, ['commit', '-m', 'feat: diverged branch commit']);
      divergedSha = gitIn(tempRepoDir, ['rev-parse', 'HEAD']);

      // Return to main and build headSha with rename, pure rename, deletion, addition, binary, and large edits.
      gitIn(tempRepoDir, ['checkout', 'main']);

      // Rename with edit.
      fs.unlinkSync(path.join(tempRepoDir, 'old-name.txt'));
      fs.writeFileSync(
        path.join(tempRepoDir, 'new-name.txt'),
        ['alpha 1', 'alpha 2', 'alpha 3', 'alpha 4 edited', 'alpha 5', 'alpha 6', 'alpha 7', 'alpha 8'].join('\n') + '\n'
      );

      // Pure rename (R100, zero content hunks).
      fs.renameSync(path.join(tempRepoDir, 'pure-old.txt'), path.join(tempRepoDir, 'pure-new.txt'));

      // Deletion.
      fs.unlinkSync(path.join(tempRepoDir, 'to-delete.txt'));

      // Modification.
      fs.writeFileSync(path.join(tempRepoDir, 'modify.txt'), ['keep 1', 'after change', 'keep 3'].join('\n') + '\n');

      // Addition.
      fs.writeFileSync(path.join(tempRepoDir, 'added.txt'), ['brand new 1', 'brand new 2'].join('\n') + '\n');

      // Binary file with NUL bytes and binary signature.
      fs.writeFileSync(
        path.join(tempRepoDir, 'asset.bin'),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xde, 0xad, 0xbe, 0xef])
      );

      // Two large text diffs to trigger per_file_cap and total_cap deterministically.
      fs.writeFileSync(path.join(tempRepoDir, 'large-a.txt'), `${'A'.repeat(80)}\n`.repeat(30));
      fs.writeFileSync(path.join(tempRepoDir, 'large-b.txt'), `${'B'.repeat(80)}\n`.repeat(30));

      gitIn(tempRepoDir, ['add', '-A']);
      // Include ASCII control chars (BEL \x07, ESC \x1b) plus valid \t and \n to verify sanitization.
      gitIn(tempRepoDir, ['commit', '-m', 'feat: synthetic\x07\x1b change\n\nBody\twith\x07tab\nand newline.']);
      headSha = gitIn(tempRepoDir, ['rev-parse', 'HEAD']);
    });

    afterAll(() => {
      if (tempRepoDir) {
        fs.rmSync(tempRepoDir, { force: true, recursive: true });
      }
    });

    it('rejects invalid, uppercase, short, and non-hex SHAs', () => {
      const invalidShas = ['HEAD', '1234567', baseSha.toUpperCase(), `${baseSha.slice(0, 39)}g`, `${baseSha} `, `-c${baseSha.slice(2)}`];

      for (const badSha of invalidShas) {
        expect(() => parseCliArgs(['--base-sha', badSha, '--head-sha', headSha])).toThrow(/Invalid --base-sha/);
        expect(() => parseCliArgs(['--base-sha', baseSha, '--head-sha', badSha])).toThrow(/Invalid --head-sha/);
      }

      // Flag-like inline values must also be rejected as invalid SHAs, and CLI exits non-zero with empty stdout.
      expect(() => parseCliArgs([`--base-sha=--option=${baseSha}`, '--head-sha', headSha])).toThrow(/Invalid --base-sha/);
      const cliFail = runCli(['--base-sha', 'not-a-sha', '--head-sha', headSha, '--repo-root', tempRepoDir]);
      expect(cliFail.status).not.toBe(0);
      expect(cliFail.stdout).toBe('');
      expect(cliFail.stderr).toContain('Invalid --base-sha');
    });

    it('rejects unknown flags, duplicate flags, positional args, leading-zero integers, and injection attempts', () => {
      const badInvocations = [
        ['--base-sha', baseSha, '--head-sha', headSha, '--upload-pack=evil'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--unknown'],
        ['--base-sha', baseSha, '--head-sha', headSha, 'positional'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--'],
        ['--base-sha', baseSha, '--base-sha', baseSha, '--head-sha', headSha],
        ['--base-sha', '--head-sha', headSha],
        ['--base-sha', baseSha, '--head-sha', headSha, '--max-patch-bytes', '-5'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--max-patch-bytes', '00'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--max-patch-bytes', '0120'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--max-file-patch-bytes', '01'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--max-file-patch-bytes', '12.5'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--max-source-windows', '05'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--allow-non-ancestor=true'],
        ['--base-sha', baseSha, '--head-sha', headSha, '--repo-root', 'bad\0path'],
      ];

      for (const argv of badInvocations) {
        expect(() => parseCliArgs(argv)).toThrow();
      }

      // Canonical zero and non-leading-zero integers remain valid.
      const validZero = parseCliArgs([
        '--base-sha',
        baseSha,
        '--head-sha',
        headSha,
        '--max-patch-bytes',
        '0',
        '--max-file-patch-bytes',
        '0',
        '--max-source-windows',
        '0',
      ]);
      expect(validZero.maxTotalPatchBytes).toBe(0);
      expect(validZero.maxFilePatchBytes).toBe(0);
      expect(validZero.maxSourceWindows).toBe(0);
    });

    it('rejects non-commit git objects (blob, tree, and annotated tag OIDs)', () => {
      expect(() => collectPrEvidence({ baseSha: blobSha, headSha, repoRoot: tempRepoDir })).toThrow();
      expect(() => collectPrEvidence({ baseSha: treeSha, headSha, repoRoot: tempRepoDir })).toThrow();
      expect(() => collectPrEvidence({ baseSha: annotatedTagSha, headSha, repoRoot: tempRepoDir })).toThrow();
      expect(() =>
        collectPrEvidence({
          baseSha: 'ffffffffffffffffffffffffffffffffffffffff',
          headSha,
          repoRoot: tempRepoDir,
        })
      ).toThrow();
    });

    it('fails closed on non-ancestor merge-base pairs unless --allow-non-ancestor is set', () => {
      // Diverged commits have merge-base === baseSha, not divergedSha.
      expect(() =>
        collectPrEvidence({
          baseSha: divergedSha,
          headSha,
          repoRoot: tempRepoDir,
        })
      ).toThrow(/Refusing non-ancestor revision pair/);

      // Reversed order (head as base, base as head) must also fail closed.
      expect(() =>
        collectPrEvidence({
          baseSha: headSha,
          headSha: baseSha,
          repoRoot: tempRepoDir,
        })
      ).toThrow(/Refusing non-ancestor revision pair/);

      // Explicit override succeeds and records actual ancestry metadata.
      const overridden = collectPrEvidence({
        allowNonAncestor: true,
        baseSha: divergedSha,
        headSha,
        repoRoot: tempRepoDir,
      });
      expect(overridden.revisions.allowNonAncestor).toBe(true);
      expect(overridden.revisions.isBaseAncestor).toBe(false);
      expect(overridden.revisions.isSoleParent).toBe(false);
      expect(overridden.revisions.mergeBaseShas).toEqual([baseSha]);
      expect('allowNonAncestor' in overridden.limits).toBe(false);
    });

    it('captures renames, deletions, additions, binary exclusion, and control-char sanitization', () => {
      const bundle = collectPrEvidence({
        baseSha,
        headSha,
        repoRoot: tempRepoDir,
      });

      // Control chars (\x07, \x1b) stripped while \t and \n preserved.
      expect(bundle.commit.subject).toBe('feat: synthetic change');
      expect(bundle.commit.body).toBe('Body\twithtab\nand newline.');
      expect(bundle.summary.sourceWindowsTruncated).toBe(false);

      const byPath = new Map(bundle.files.map((file) => [file.path, file]));

      // Rename with edits.
      const editedRename = byPath.get('new-name.txt');
      expect(editedRename).toMatchObject({
        binary: false,
        path: 'new-name.txt',
        previousPath: 'old-name.txt',
        status: 'R',
      });
      const editedRenameWindow = bundle.sourceWindows.find((window) => window.path === 'new-name.txt');
      expect(editedRenameWindow).toBeDefined();
      expect(editedRenameWindow.commitSha).toBe(headSha);
      expect(editedRenameWindow.baseLine).toBeGreaterThanOrEqual(1);
      expect(editedRenameWindow.headLine).toBeGreaterThanOrEqual(1);
      expect(editedRenameWindow.lines.map((entry) => entry.text)).toContain('alpha 4 edited');

      // Pure rename (100% similarity, no diff hunks) still emits a pinned window at line 1.
      const pureRename = byPath.get('pure-new.txt');
      expect(pureRename).toMatchObject({
        path: 'pure-new.txt',
        previousPath: 'pure-old.txt',
        rawStatus: 'R100',
        status: 'R',
      });
      const pureRenameWindow = bundle.sourceWindows.find((window) => window.path === 'pure-new.txt');
      expect(pureRenameWindow).toBeDefined();
      expect(pureRenameWindow.commitSha).toBe(headSha);
      expect(pureRenameWindow.baseLine).toBe(1);
      expect(pureRenameWindow.headLine).toBe(1);
      expect(pureRenameWindow.lines.map((entry) => entry.text)).toContain('line one');

      // Deletion anchored via baseSha/baseLine with headLine null (read via cat-file blob oldOid).
      const deletedFile = byPath.get('to-delete.txt');
      expect(deletedFile).toMatchObject({
        path: 'to-delete.txt',
        previousPath: null,
        status: 'D',
      });
      const deletedWindow = bundle.sourceWindows.find((window) => window.path === 'to-delete.txt');
      expect(deletedWindow).toBeDefined();
      expect(deletedWindow.commitSha).toBe(baseSha);
      expect(deletedWindow.baseLine).toBe(1);
      expect(deletedWindow.headLine).toBeNull();
      expect(deletedWindow.lines.map((entry) => entry.text)).toContain('drop 1');

      // Addition anchored via headSha/headLine with baseLine null.
      const addedWindow = bundle.sourceWindows.find((window) => window.path === 'added.txt');
      expect(addedWindow).toBeDefined();
      expect(addedWindow.commitSha).toBe(headSha);
      expect(addedWindow.baseLine).toBeNull();
      expect(addedWindow.headLine).toBe(1);
      expect(addedWindow.lines.map((entry) => entry.text)).toContain('brand new 1');

      // Binary file excluded from patches and sourceWindows, explicitly logged in omissions.
      const binaryFile = byPath.get('asset.bin');
      expect(binaryFile).toMatchObject({
        additions: null,
        binary: true,
        deletions: null,
        path: 'asset.bin',
        previousPath: null,
        status: 'A',
      });
      expect(bundle.patches.find((patch) => patch.path === 'asset.bin')).toBeUndefined();
      expect(bundle.sourceWindows.find((window) => window.path === 'asset.bin')).toBeUndefined();
      expect(bundle.omissions).toContainEqual({
        includedBytes: 0,
        originalBytes: null,
        path: 'asset.bin',
        reason: 'binary',
      });
    });

    it('enforces per-file and total patch byte caps and logs explicit omission reasons', () => {
      // Per-file cap: small per-file budget with plenty of total budget.
      const perFileCapped = collectPrEvidence({
        baseSha,
        headSha,
        maxFilePatchBytes: 400,
        maxTotalPatchBytes: 50000,
        repoRoot: tempRepoDir,
      });

      const largeAOmission = perFileCapped.omissions.find((entry) => entry.path === 'large-a.txt');
      expect(largeAOmission).toBeDefined();
      expect(largeAOmission.reason).toBe('per_file_cap');
      expect(largeAOmission.includedBytes).toBeLessThanOrEqual(400);
      expect(largeAOmission.originalBytes).toBeGreaterThan(400);

      const largeAPatch = perFileCapped.patches.find((entry) => entry.path === 'large-a.txt');
      expect(largeAPatch).toBeDefined();
      expect(largeAPatch.truncated).toBe(true);
      expect(largeAPatch.includedBytes).toBe(Buffer.byteLength(largeAPatch.patch, 'utf8'));
      expect(largeAPatch.includedBytes).toBeLessThanOrEqual(400);

      // Total cap: budget smaller than combined patches so later files hit total_cap.
      const totalCapped = collectPrEvidence({
        baseSha,
        headSha,
        maxFilePatchBytes: 12000,
        maxTotalPatchBytes: 600,
        repoRoot: tempRepoDir,
      });

      expect(totalCapped.summary.totalPatchBytes).toBeLessThanOrEqual(600);
      expect(totalCapped.omissions.some((entry) => entry.reason === 'total_cap')).toBe(true);
      expect(totalCapped.omissions.some((entry) => entry.reason === 'binary')).toBe(true);
    });

    it('fails closed on --raw/--numstat mismatches and unmatched per-file patch isolation', () => {
      const rawEntries = parseRawDiffZ(
        `:100644 100644 ${'1'.repeat(40)} ${'2'.repeat(40)} M\0alpha.txt\0` +
          `:000000 100644 ${'0'.repeat(40)} ${'3'.repeat(40)} A\0beta.bin\0`
      );
      const missingNumstat = parseNumstatZ('2\t1\talpha.txt\0');
      expect(() => mergeRawAndNumstat(rawEntries, missingNumstat)).toThrow(/Diff inventory mismatch/);

      const mismatchedPathNumstat = parseNumstatZ('2\t1\talpha.txt\0-\t-\tgamma.bin\0');
      expect(() => mergeRawAndNumstat(rawEntries, mismatchedPathNumstat)).toThrow(/Diff inventory mismatch/);

      // Per-file patch isolation must fail closed instead of returning sections[0].
      const unrelatedDiff = ['diff --git a/other.txt b/other.txt', '--- a/other.txt', '+++ b/other.txt', '@@ -1 +1 @@', '-a', '+b'].join(
        '\n'
      );
      expect(() => extractMatchingDiffSection(unrelatedDiff, 'target.txt', 'target.txt')).toThrow(/Per-file patch isolation failed/);
      expect(() => extractMatchingDiffSection('', 'target.txt', 'target.txt')).toThrow(/Per-file patch isolation failed/);
    });

    it('strips auth and git override env vars and truncates UTF-8 safely without splitting multi-byte chars', () => {
      const sanitized = buildSanitizedGitEnv({
        AZURE_DEVOPS_EXT_PAT: 'secret-pat',
        GH_TOKEN: 'secret-gh',
        GIT_ASKPASS: '/bin/false',
        GIT_DIR: '/tmp/wrong-git-dir',
        GITHUB_TOKEN: 'secret-github',
        PATH: '/usr/bin',
      });

      expect(sanitized.GH_TOKEN).toBeUndefined();
      expect(sanitized.GITHUB_TOKEN).toBeUndefined();
      expect(sanitized.AZURE_DEVOPS_EXT_PAT).toBeUndefined();
      expect(sanitized.GIT_ASKPASS).toBeUndefined();
      expect(sanitized.GIT_DIR).toBeUndefined();
      expect(sanitized.GIT_TERMINAL_PROMPT).toBe('0');
      expect(sanitized.PATH).toBe('/usr/bin');

      expect(sanitizeControlChars('a\x00b\x07c\x1bd\te\r\nf\x7fg')).toBe('abcd\te\nfg');

      // Multi-byte UTF-8 euro symbol (3 bytes each) must never produce replacement characters.
      const truncated = truncateUtf8ToByteLimit('€€€', 5);
      expect(truncated).toBe('€');
      expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(5);
    });

    it('stops loading blobs immediately once maxSourceWindows is reached', () => {
      const queues = [
        { file: { path: 'a.txt' }, hunks: [{ id: 'a1' }, { id: 'a2' }] },
        { file: { path: 'b.txt' }, hunks: [{ id: 'b1' }, { id: 'b2' }] },
        { file: { path: 'c.txt' }, hunks: [{ id: 'c1' }] },
        { file: { path: 'd.txt' }, hunks: [{ id: 'd1' }] },
      ];
      const buildSpy = vi.fn((file, hunk) => ({ path: file.path, startLine: 1, endLine: 2, hunkId: hunk.id }));

      // Cap at 2 windows across 6 total hunks: buildSpy MUST only be called twice (never for c.txt/d.txt or round 2).
      const capped = selectSourceWindowsRoundRobin(queues, 2, buildSpy);
      expect(buildSpy).toHaveBeenCalledTimes(2);
      expect(capped.selectedEntries).toHaveLength(2);
      expect(capped.sourceWindowsTruncated).toBe(true);

      // Zero cap MUST load zero blobs while reporting truncation when hunks exist.
      const zeroSpy = vi.fn();
      const zeroCapped = selectSourceWindowsRoundRobin(queues, 0, zeroSpy);
      expect(zeroSpy).not.toHaveBeenCalled();
      expect(zeroCapped.selectedEntries).toHaveLength(0);
      expect(zeroCapped.sourceWindowsTruncated).toBe(true);

      // End-to-end on synthetic git repo: maxSourceWindows = 1 caps windows and sets sourceWindowsTruncated = true.
      const oneWindowBundle = collectPrEvidence({
        baseSha,
        headSha,
        maxSourceWindows: 1,
        repoRoot: tempRepoDir,
      });
      expect(oneWindowBundle.sourceWindows).toHaveLength(1);
      expect(oneWindowBundle.summary.sourceWindowsIncluded).toBe(1);
      expect(oneWindowBundle.summary.sourceWindowsTruncated).toBe(true);
    });
  });
});
