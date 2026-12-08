import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/pr-ai-validation.yml', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

function stepScript(name) {
  const block = workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - name: ')[0];
  assert.ok(block, `Missing workflow step: ${name}`);
  const script = block.split('          script: |\n')[1];
  assert.ok(script, `Missing inline script: ${name}`);
  return script
    .split('\n')
    .map((line) => line.slice(12))
    .join('\n');
}

const checkContributor = new AsyncFunction('github', 'context', 'core', 'console', stepScript('Check if contributor is trusted'));
const gather = new AsyncFunction('github', 'context', 'core', 'require', 'console', 'process', stepScript('Gather PR data'));
const post = new AsyncFunction('github', 'context', 'core', 'require', 'console', 'process', stepScript('Post result and manage labels'));
const pr = {
  number: 9677,
  title: 'feat: shared node rendering',
  body: 'Actual description',
  labels: [{ name: 'risk:medium' }],
  head: { ref: 'feature/shared-node' },
  user: { login: 'contributor' },
};
const request = { owner: 'Azure', repo: 'LogicAppsUX', pull_number: pr.number };

function oversizedDiffError(status = 406, errors = [{ resource: 'PullRequest', field: 'diff', code: 'too_large' }]) {
  return Object.assign(new Error('Diff retrieval failed'), { status, response: { data: { errors } } });
}

function file(filename, patch = '+change') {
  return { filename, status: 'modified', additions: 1, deletions: 0, patch };
}

function fixture({ error, diff = '+normal', pages = [], pageError, manual = false, number = '9677', payloadPr = pr, livePr = pr } = {}) {
  const state = { writes: new Map(), requests: [], pagesFetched: 0, warnings: [], failures: [], logs: [] };
  const listFiles = () => assert.fail('Use the native pagination iterator');
  const github = {
    rest: {
      pulls: {
        listFiles,
        get: async (options) => {
          state.requests.push(options);
          if (!options.mediaType) {
            return { data: livePr };
          }
          if (error) {
            throw error;
          }
          return { data: diff };
        },
      },
    },
    paginate: {
      iterator: async function* (method, options) {
        assert.equal(method, listFiles);
        assert.deepEqual(options, { ...request, per_page: 100 });
        for (const data of pages) {
          state.pagesFetched++;
          yield { data };
        }
        if (pageError) {
          throw pageError;
        }
      },
    },
  };
  const context = { repo: { owner: request.owner, repo: request.repo }, payload: manual ? {} : { pull_request: payloadPr } };
  const core = { warning: (message) => state.warnings.push(message), setFailed: (message) => state.failures.push(message) };
  const require = (name) => {
    assert.equal(name, 'fs');
    return {
      writeFileSync: (path, data) => {
        assert.ok(['/tmp/pr-meta.json', '/tmp/pr-diff.txt'].includes(path), `Unexpected write: ${path}`);
        state.writes.set(path, data);
      },
      readFileSync: (path) => {
        assert.equal(path, '/tmp/validation-result.json');
        throw new Error('No AI verdict was produced');
      },
    };
  };
  const console = { log: (message) => state.logs.push(message) };
  const process = { env: { PR_NUMBER: number } };
  return {
    state,
    run: () => gather(github, context, core, require, console, process),
    post: () => post(github, context, core, require, console, process),
  };
}

test('preserves normal raw-diff sampling and live metadata retrieval without listing files', async () => {
  const input = Array.from({ length: 4005 }, (_, i) => `+line ${i}`).join('\n');
  const { run, state } = fixture({ diff: input });
  await run();
  assert.equal(state.writes.get('/tmp/pr-diff.txt'), input.split('\n').slice(0, 4000).join('\n'));
  assert.deepEqual(JSON.parse(state.writes.get('/tmp/pr-meta.json')), {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    labels: ['risk:medium'],
    head_ref: pr.head.ref,
    author: pr.user.login,
  });
  assert.deepEqual(state.requests, [request, { ...request, mediaType: { format: 'diff' } }]);
  assert.equal(state.pagesFetched, 0);
  assert.deepEqual(state.warnings, []);
});

test('fetches live PR metadata on pull_request_target reruns so newly added labels override stale webhook payloads', async () => {
  const stalePayloadPr = { ...pr, labels: [] };
  const updatedLivePr = { ...pr, labels: [{ name: 'external-approved' }, { name: 'risk:medium' }] };
  const { run, state } = fixture({ payloadPr: stalePayloadPr, livePr: updatedLivePr });
  await run();
  assert.deepEqual(JSON.parse(state.writes.get('/tmp/pr-meta.json')).labels, ['external-approved', 'risk:medium']);
  assert.deepEqual(state.requests, [request, { ...request, mediaType: { format: 'diff' } }]);
});

test('retains workflow_dispatch metadata retrieval before the diff request', async () => {
  const { run, state } = fixture({ manual: true });
  await run();
  assert.deepEqual(state.requests, [request, { ...request, mediaType: { format: 'diff' } }]);
});

test('retains the explicit failure when workflow_dispatch has no PR number', async () => {
  const { run, state } = fixture({ manual: true, number: '' });
  await run();
  assert.deepEqual(state.failures, ['No pull_request context and no pr_number input provided.']);
  assert.equal(state.requests.length, 0);
  assert.equal(state.writes.size, 0);
});

test('samples native listFiles pages after only the structured oversized-diff error', async () => {
  const { run, state } = fixture({
    error: oversizedDiffError(),
    pages: [Array.from({ length: 100 }, (_, i) => file(`first-${i}.ts`)), [file('second.ts', '@@ hunk @@\n+actual')]],
  });
  await run();
  assert.equal(state.pagesFetched, 2);
  const sample = state.writes.get('/tmp/pr-diff.txt');
  assert.ok(sample.startsWith('diff --git a/first-0.ts b/first-0.ts\n+change'));
  assert.ok(sample.endsWith('diff --git a/second.ts b/second.ts\n@@ hunk @@\n+actual'));
  assert.equal(state.warnings.length, 1);
});

test('stops pagination at the 4000-line sample bound without fetching the next page', async () => {
  const { run, state } = fixture({
    error: oversizedDiffError(),
    pages: [[file('huge.ts', '+line\n'.repeat(5000))], [file('must-not-fetch.ts')]],
  });
  await run();
  assert.equal(state.pagesFetched, 1);
  assert.equal(state.writes.get('/tmp/pr-diff.txt').split('\n').length, 4000);
  assert.ok(!state.writes.get('/tmp/pr-diff.txt').includes('must-not-fetch'));
});

test('stops within a page when a file exactly fills the remaining sample', async () => {
  const { run, state } = fixture({
    error: oversizedDiffError(),
    pages: [[file('first.ts', Array(3998).fill('+line').join('\n')), file('header-only.ts'), file('excluded.ts')]],
  });
  await run();
  const sample = state.writes.get('/tmp/pr-diff.txt');
  assert.equal(sample.split('\n').length, 4000);
  assert.ok(sample.endsWith('diff --git a/header-only.ts b/header-only.ts'));
  assert.ok(!sample.includes('excluded'));
});

test('identifies unavailable patches explicitly instead of inventing source changes', async () => {
  const { run, state } = fixture({
    error: oversizedDiffError(),
    pages: [[file('binary.png', null), file('omitted.ts', ''), { ...file('renamed.ts'), previous_filename: 'original.ts' }]],
  });
  await run();
  const sample = state.writes.get('/tmp/pr-diff.txt');
  assert.ok(sample.includes('[Patch unavailable: binary.png (modified, +1/-0)]'));
  assert.ok(sample.includes('[Patch unavailable: omitted.ts (modified, +1/-0)]'));
  assert.ok(sample.includes('diff --git a/original.ts b/renamed.ts\n+change'));
  assert.equal(state.warnings.length, 3);
});

for (const [name, error] of [
  ['authentication', oversizedDiffError(401)],
  ['authorization', oversizedDiffError(403)],
  ['not found', oversizedDiffError(404)],
  ['rate limiting', oversizedDiffError(429)],
  ['service failure', oversizedDiffError(500)],
  ['network failure', new Error('ECONNRESET')],
  ['unstructured 406', oversizedDiffError(406, null)],
  ['wrong resource', oversizedDiffError(406, [{ resource: 'Repository', field: 'diff', code: 'too_large' }])],
  ['wrong field', oversizedDiffError(406, [{ resource: 'PullRequest', field: 'body', code: 'too_large' }])],
  ['wrong code', oversizedDiffError(406, [{ resource: 'PullRequest', field: 'diff', code: 'invalid' }])],
  ['malformed errors', oversizedDiffError(406, 'too_large')],
]) {
  test(`rethrows ${name} without fallback or a success-shaped sample`, async () => {
    const { run, state } = fixture({ error });
    await assert.rejects(run, (actual) => actual === error);
    assert.equal(state.pagesFetched, 0);
    assert.ok(!state.writes.has('/tmp/pr-diff.txt'));
    assert.ok(!state.writes.has('/tmp/validation-result.json'));
  });
}

test('propagates listFiles failures without writing a partial sample or verdict', async () => {
  const pageError = new Error('Pagination network error');
  const { run, state } = fixture({ error: oversizedDiffError(), pages: [[file('partial.ts')]], pageError });
  await assert.rejects(run, (error) => error === pageError);
  assert.ok(!state.writes.has('/tmp/pr-diff.txt'));
  assert.ok(!state.writes.has('/tmp/validation-result.json'));
});

test('rejects empty oversized-diff file listings instead of silently validating an empty sample', async () => {
  const { run, state } = fixture({ error: oversizedDiffError(), pages: [[]] });
  await assert.rejects(run, /No files returned for the oversized PR diff/);
  assert.ok(!state.writes.has('/tmp/pr-diff.txt'));
});

test('retrieval success alone never posts approval, labels or an AI verdict', async () => {
  const { run, post, state } = fixture({ error: oversizedDiffError(), pages: [[file('actual.ts')]] });
  await run();
  await post();
  assert.deepEqual([...state.writes.keys()], ['/tmp/pr-meta.json', '/tmp/pr-diff.txt']);
  assert.deepEqual(state.failures, []);
  assert.ok(state.logs.includes('No validation result. Skipping.'));
});

function promptSample(input, { missingInput = false, missingTemp = false, unreadableInput = false } = {}) {
  const sampler = workflow.match(/          # Cap the diff sample[\s\S]+?(?=          # Write combined prompt)/)?.[0];
  assert.ok(sampler, 'Missing actual prompt sampling block');
  const directory = mkdtempSync(join(tmpdir(), 'pr-ai-sampler-'));
  try {
    const inputPath = join(directory, 'input.diff');
    writeFileSync(inputPath, input);
    const script = sampler.replace('/tmp/pr-diff.txt', '"$SAMPLE_INPUT"');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', `${script}\nprintf '%s' "$PR_DIFF"`], {
      env: {
        ...process.env,
        RUNNER_TEMP: missingTemp ? join(directory, 'missing-temp') : directory,
        SAMPLE_INPUT: missingInput ? join(directory, 'missing.diff') : unreadableInput ? directory : inputPath,
      },
    });
    assert.ifError(result.error);
    const temporaryFiles = readdirSync(directory).filter((name) => name.startsWith('pr-diff-lines.'));
    return { ...result, temporaryFiles };
  } finally {
    rmSync(directory, { recursive: true });
  }
}

function assertSuccessfulSample(input) {
  const result = promptSample(input);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.signal, null);
  assert.equal(result.stderr.toString(), '');
  assert.deepEqual(result.temporaryFiles, []);
  return result.stdout;
}

test('the actual downstream shell command keeps only the first 2000 lines', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `+line ${i}`);
  assert.equal(assertSuccessfulSample(lines.join('\n')).toString(), lines.slice(0, 2000).join('\n'));
});

test('the actual downstream shell command caps long multibyte lines at 100000 bytes', () => {
  const sample = assertSuccessfulSample('\u00e9'.repeat(60000));
  assert.equal(sample.byteLength, 100000);
  assert.equal(sample.toString().length, 50000);
});

test('strict Actions Bash samples a two-megabyte line without producer SIGPIPE', () => {
  const sample = assertSuccessfulSample('x'.repeat(2000000));
  assert.equal(sample.byteLength, 100000);
  assert.equal(sample.toString(), 'x'.repeat(100000));
});

test('strict Actions Bash preserves the line bound with a multi-megabyte sample', () => {
  const line = `${'x'.repeat(999)}\n`;
  const sample = assertSuccessfulSample(`${line.repeat(2000)}excluded`);
  assert.equal(sample.toString(), line.repeat(100).replace(/\n+$/, ''));
});

test('strict Actions Bash preserves empty input and command-substitution trailing-newline semantics', () => {
  assert.equal(assertSuccessfulSample('').toString(), '');
  assert.equal(assertSuccessfulSample('+first\n+second\n\n').toString(), '+first\n+second');
  assert.equal(assertSuccessfulSample('+first\n+second').toString(), '+first\n+second');
});

for (const [name, options] of [
  ['missing diff', { missingInput: true }],
  ['unreadable diff', { unreadableInput: true }],
  ['temporary-file creation failure', { missingTemp: true }],
]) {
  test(`strict Actions Bash propagates ${name} without printing a successful sample`, () => {
    const result = promptSample('+actual', options);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout.byteLength, 0);
    assert.notEqual(result.stderr.byteLength, 0);
  });
}

test('runs the regression suite from the existing trusted checkout before gathering data', () => {
  const checkout = workflow.split('      - name: Checkout for prompt access\n')[1]?.split('\n      - name: ')[0];
  assert.ok(checkout && /uses: actions\/checkout@[0-9a-f]{40} # v5/.test(checkout));
  assert.ok(!checkout.includes('ref:'));
  assert.ok(!checkout.includes('repository:'));
  assert.ok(checkout.includes('            prompts/copilot-pr-desc-check.md'));
  assert.ok(checkout.includes('            .github/workflows/pr-ai-validation.yml'));
  assert.ok(checkout.includes('            scripts/pr-ai-validation.test.mjs'));
  assert.ok(checkout.includes('          sparse-checkout-cone-mode: false'));
  assert.ok(
    workflow.includes('      - name: Test PR validation data gathering\n        run: node --test scripts/pr-ai-validation.test.mjs')
  );
  assert.ok(workflow.indexOf('      - name: Test PR validation data gathering') < workflow.indexOf('      - name: Gather PR data'));
  assert.ok(workflow.includes('  pull_request_target:'));
});

test('reads fallback Logic App URL from secrets only, never repository variables', () => {
  assert.ok(workflow.includes('LOGIC_APP_URL: ${{ secrets.PR_VALIDATION_LOGIC_APP_URL }}'));
  assert.ok(!workflow.includes('vars.PR_VALIDATION_LOGIC_APP_URL'));
});

test('configures S2STOKENS, non-retired default Copilot models, and dynamic CLI_MODEL reporting', () => {
  assert.ok(workflow.includes('S2STOKENS: true'));
  assert.ok(workflow.includes('MODELS="${COPILOT_MODELS:-auto '));
  assert.ok(workflow.includes('copilot --yolo -s --no-custom-instructions --disable-builtin-mcps'));
  assert.ok(!workflow.includes('claude-opus-4.8'));
  assert.ok(!workflow.includes('gpt-5-mini'));
  assert.ok(workflow.includes('CLI_MODEL: ${{ steps.validate.outputs.used_model }}'));
  assert.ok(workflow.includes("`Copilot CLI (${process.env.CLI_MODEL || 'auto'})`"));
});

test('extracts verdict JSON from noisy Copilot CLI output and logs diagnostics on failure', () => {
  const marker = 'python3 - /tmp/copilot-raw-output.txt <<\'EOF\' >> "$GITHUB_OUTPUT"\n';
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0, 'Missing Python verdict extractor in workflow');
  const end = workflow.indexOf('\n          EOF\n', start);
  assert.ok(end > start, 'Missing end of Python verdict extractor');
  const pythonScript = workflow
    .slice(start + marker.length, end)
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');

  const dir = mkdtempSync(join(tmpdir(), 'pr-ai-verdict-'));
  const rawPath = join(dir, 'copilot-raw-output.txt');
  const outPath = join(dir, 'validation-result.json');
  try {
    // 1. Noisy output with extra {braces} before and after raw verdict JSON
    writeFileSync(rawPath, 'Debug {not json} {"meta": 1}\n{"passes": true, "message": "Looks good!"}\nSummary {elapsed: 17s}\n');
    const rawRes = spawnSync('python3', ['-', rawPath], {
      input: pythonScript,
      encoding: 'utf8',
      env: { ...process.env, USED_MODEL: 'auto', VALIDATION_RESULT_PATH: outPath },
    });
    assert.equal(rawRes.status, 0, rawRes.stderr);
    assert.equal(rawRes.stdout, 'cli_success=true\nused_model=auto\n');
    assert.deepEqual(JSON.parse(readFileSync(outPath, 'utf8')), { passes: true, message: 'Looks good!' });

    // 2. Fenced ```json block surrounded by unrelated JSON and braces
    writeFileSync(rawPath, 'Noise {x}\n```json\n{"passes": false, "message": "Needs details"}\n```\nFooter {"other": true}\n');
    const fencedRes = spawnSync('python3', ['-', rawPath], {
      input: pythonScript,
      encoding: 'utf8',
      env: { ...process.env, USED_MODEL: 'claude-sonnet-5.5', VALIDATION_RESULT_PATH: outPath },
    });
    assert.equal(fencedRes.status, 0, fencedRes.stderr);
    assert.equal(fencedRes.stdout, 'cli_success=true\nused_model=claude-sonnet-5.5\n');
    assert.deepEqual(JSON.parse(readFileSync(outPath, 'utf8')), { passes: false, message: 'Needs details' });

    // 3. Invalid/non-verdict output emits cli_success=false on stdout and diagnostics on stderr
    writeFileSync(rawPath, 'No verdict here {"passes": "not-a-bool"}\n');
    const invalidRes = spawnSync('python3', ['-', rawPath], {
      input: pythonScript,
      encoding: 'utf8',
      env: { ...process.env, USED_MODEL: 'auto', VALIDATION_RESULT_PATH: outPath },
    });
    assert.equal(invalidRes.status, 0);
    assert.equal(invalidRes.stdout, 'cli_success=false\n');
    assert.ok(invalidRes.stderr.includes('no valid verdict JSON was extracted'));
    assert.ok(invalidRes.stderr.includes('No verdict here'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pull_request_target omits labeled and unlabeled triggers to avoid label-churn cancellations', () => {
  const triggerMatch = workflow.match(/pull_request_target:\s*\n(?:\s*#.*\n)*\s*types:\s*\[([^\]]+)\]/);
  assert.ok(triggerMatch, 'Missing pull_request_target types declaration');
  const types = triggerMatch[1].split(',').map((t) => t.trim());
  assert.deepEqual(types, ['opened', 'edited', 'synchronize']);
});

test('external contributor trust check fetches live PR labels on workflow rerun', async () => {
  const runTrustCheck = async ({ payloadLabels = [], liveLabels = [], existingComments = [] }) => {
    const calls = { pullsGet: 0, createdComments: [], failures: [] };
    const github = {
      rest: {
        pulls: {
          get: async (opts) => {
            calls.pullsGet += 1;
            assert.deepEqual(opts, request);
            return { data: { labels: liveLabels.map((name) => ({ name })) } };
          },
        },
        issues: {
          listComments: async () => ({ data: existingComments }),
          createComment: async (opts) => calls.createdComments.push(opts),
        },
      },
    };
    const context = {
      repo: { owner: request.owner, repo: request.repo },
      payload: {
        pull_request: {
          number: pr.number,
          author_association: 'FIRST_TIME_CONTRIBUTOR',
          labels: payloadLabels.map((name) => ({ name })),
        },
      },
    };
    const core = { setFailed: (msg) => calls.failures.push(msg) };
    await checkContributor(github, context, core, { log: () => {} });
    return calls;
  };

  // Re-running a previously unapproved PR replays empty payload labels, so live PR labels must unblock it.
  const approvedOnRerun = await runTrustCheck({ payloadLabels: [], liveLabels: ['external-approved'] });
  assert.equal(approvedOnRerun.pullsGet, 1);
  assert.deepEqual(approvedOnRerun.failures, []);
  assert.equal(approvedOnRerun.createdComments.length, 0);

  // If external-approved is still absent on the live PR, fail and post the pending comment once.
  const stillUnapproved = await runTrustCheck({ payloadLabels: [], liveLabels: [] });
  assert.equal(stillUnapproved.pullsGet, 1);
  assert.equal(stillUnapproved.failures.length, 1);
  assert.equal(stillUnapproved.createdComments.length, 1);
  assert.ok(stillUnapproved.createdComments[0].body.includes('<!-- AI_VALIDATION_PENDING -->'));
});

function postFixture({ result, comments = [], deleteError, summaryPath = '/tmp/step-summary.md', cliSuccess = 'true', cliModel = 'auto' }) {
  const calls = {
    summaries: [],
    createdComments: [],
    updatedComments: [],
    deletedComments: [],
    addedLabels: [],
    removedLabels: [],
    failures: [],
  };
  const listComments = async () => ({ data: comments });
  const github = {
    paginate: async (method) => {
      assert.equal(method, listComments);
      return comments;
    },
    rest: {
      issues: {
        listComments,
        createComment: async (opts) => calls.createdComments.push(opts),
        updateComment: async (opts) => calls.updatedComments.push(opts),
        deleteComment: async (opts) => {
          calls.deletedComments.push(opts);
          if (deleteError) {
            throw deleteError;
          }
        },
        addLabels: async (opts) => calls.addedLabels.push(opts),
        removeLabel: async (opts) => calls.removedLabels.push(opts),
      },
    },
  };
  const context = { repo: { owner: request.owner, repo: request.repo } };
  const core = { setFailed: (message) => calls.failures.push(message) };
  const require = (name) => {
    assert.equal(name, 'fs');
    return {
      readFileSync: (path) => {
        assert.equal(path, '/tmp/validation-result.json');
        return JSON.stringify(result);
      },
      appendFileSync: (path, data) => {
        calls.summaries.push({ path, data });
      },
    };
  };
  const console = { log: () => {} };
  const process = {
    env: {
      PR_NUMBER: String(pr.number),
      CLI_SUCCESS: cliSuccess,
      CLI_MODEL: cliModel,
      GITHUB_STEP_SUMMARY: summaryPath,
    },
  };
  return {
    calls,
    run: () => post(github, context, core, require, console, process),
  };
}

test('passing validation writes to GITHUB_STEP_SUMMARY without posting a PR comment', async () => {
  const { run, calls } = postFixture({ result: { passes: true, message: 'All checks passed.' } });
  await run();
  assert.equal(calls.summaries.length, 1);
  assert.equal(calls.summaries[0].path, '/tmp/step-summary.md');
  assert.ok(calls.summaries[0].data.includes('All checks passed.'));
  assert.equal(calls.createdComments.length, 0);
  assert.equal(calls.updatedComments.length, 0);
  assert.equal(calls.deletedComments.length, 0);
  assert.deepEqual(calls.addedLabels, [{ owner: 'Azure', repo: 'LogicAppsUX', issue_number: pr.number, labels: ['pr-validated'] }]);
  assert.deepEqual(calls.failures, []);
});

test('passing validation deletes an existing stale failure comment and pending approval comment', async () => {
  const { run, calls } = postFixture({
    result: { passes: true, message: 'Now passing.' },
    comments: [
      { id: 500, user: { type: 'Bot' }, body: '<!-- AI_VALIDATION_PENDING -->\n## 🔒 AI Validation Pending' },
      { id: 501, user: { type: 'Bot' }, body: '## 🤖 AI PR Validation Report\n\nOld failure' },
    ],
  });
  await run();
  assert.deepEqual(
    calls.deletedComments.map((c) => c.comment_id),
    [500, 501]
  );
  assert.equal(calls.createdComments.length, 0);
  assert.equal(calls.updatedComments.length, 0);
  assert.deepEqual(calls.failures, []);
});

test('passing validation falls back to updating stale failure comment when deleteComment fails', async () => {
  const { run, calls } = postFixture({
    result: { passes: true, message: 'Resolved.' },
    comments: [{ id: 502, user: { type: 'Bot' }, body: '## 🤖 AI PR Validation Report\n\nOld failure' }],
    deleteError: new Error('delete forbidden'),
  });
  await run();
  assert.equal(calls.deletedComments.length, 1);
  assert.equal(calls.updatedComments.length, 1);
  assert.equal(calls.updatedComments[0].comment_id, 502);
  assert.ok(calls.updatedComments[0].body.includes('Resolved.'));
  assert.deepEqual(calls.failures, []);
});

test('failing validation creates or updates the PR comment and marks the check failed', async () => {
  const first = postFixture({ result: { passes: false, message: 'Missing test plan.' } });
  await first.run();
  assert.equal(first.calls.createdComments.length, 1);
  assert.ok(first.calls.createdComments[0].body.includes('Missing test plan.'));
  assert.equal(first.calls.summaries.length, 1);
  assert.deepEqual(first.calls.addedLabels, [
    { owner: 'Azure', repo: 'LogicAppsUX', issue_number: pr.number, labels: ['needs-pr-update'] },
  ]);
  assert.equal(first.calls.failures.length, 1);

  const second = postFixture({
    result: { passes: false, message: 'Still missing test plan.' },
    comments: [{ id: 601, user: { type: 'Bot' }, body: '## 🤖 AI PR Validation Report\n\nMissing test plan.' }],
  });
  await second.run();
  assert.equal(second.calls.createdComments.length, 0);
  assert.equal(second.calls.updatedComments.length, 1);
  assert.equal(second.calls.updatedComments[0].comment_id, 601);
  assert.ok(second.calls.updatedComments[0].body.includes('Still missing test plan.'));
  assert.equal(second.calls.failures.length, 1);
});
