import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/playwright.yml', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

function extractChangesScript() {
  const block = workflow.split('      - name: Classify changed files\n')[1]?.split('\n  designer-e2e-shards:')[0];
  assert.ok(block, 'Missing Classify changed files step in playwright.yml');
  const script = block.split('          script: |\n')[1];
  assert.ok(script, 'Missing inline script in Classify changed files step');
  return script
    .split('\n')
    .map((line) => line.slice(12))
    .join('\n');
}

function extractVerifyScript() {
  const block = workflow.split('      - name: Verify Playwright E2E status\n')[1]?.split('\n  chat-client-tests:')[0];
  assert.ok(block, 'Missing Verify Playwright E2E status step in playwright.yml');
  const script = block.split('        run: |\n')[1];
  assert.ok(script, 'Missing inline run block in Verify Playwright E2E status step');
  return script
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');
}

const classify = new AsyncFunction('github', 'context', 'core', extractChangesScript());
const verifyBash = extractVerifyScript();

async function runGate({ eventName = 'pull_request', files = [], changedFiles = files.length, error } = {}) {
  const outputs = {};
  const warnings = [];
  const infos = [];
  const listFiles = () => {};
  const github = {
    rest: { pulls: { listFiles } },
    paginate: async (method, options) => {
      assert.equal(method, listFiles);
      assert.equal(options.per_page, 100);
      if (error) {
        throw error;
      }
      return files;
    },
  };
  const context = {
    eventName,
    repo: { owner: 'Azure', repo: 'LogicAppsUX' },
    payload: eventName === 'pull_request' ? { pull_request: { number: 42, changed_files: changedFiles } } : {},
  };
  const core = {
    setOutput: (k, v) => {
      outputs[k] = v;
    },
    info: (m) => infos.push(m),
    warning: (m) => warnings.push(m),
  };

  await classify(github, context, core);
  return { outputs, warnings, infos };
}

test('skips both E2E suites on docs-only, workflow-only, prompt-only, and VS Code-only PRs', async () => {
  for (const files of [
    [{ filename: 'apps/docs/docs/intro.md' }, { filename: 'README.md' }],
    [{ filename: '.github/workflows/test.yml' }, { filename: '.github/workflows/Deploy-Documentation.yml' }],
    [{ filename: 'prompts/copilot-pr-desc-check.md' }],
    [{ filename: 'apps/vs-code-designer/src/main.ts' }, { filename: 'apps/vs-code-react/src/app/index.tsx' }],
  ]) {
    const { outputs } = await runGate({ files });
    assert.deepEqual(outputs, { run_designer: 'false', run_chat_client: 'false' });
  }
});

test('runs only Designer E2E when designer/UI or mock fixture files change', async () => {
  for (const filename of [
    'libs/designer/src/lib/core/state/workflowSlice.ts',
    'libs/designer-v2/src/lib/ui/Designer.tsx',
    'libs/designer-ui/src/lib/card/index.tsx',
    'libs/logic-apps-shared/src/utils/src/lib/helpers/stringFunctions.ts',
    'apps/Standalone/src/App.tsx',
    '__mocks__/workflows/Switch.json',
    'Localize/lang/strings.json',
    'e2e/designer/app.spec.ts',
    'playwright.designer.config.ts',
  ]) {
    const { outputs } = await runGate({ files: [{ filename }] });
    assert.deepEqual(outputs, { run_designer: 'true', run_chat_client: 'false' }, `Expected designer-only for ${filename}`);
  }
});

test('runs only Chat Client E2E when iframe-app or a2a-core changes', async () => {
  for (const filename of ['apps/iframe-app/src/App.tsx', 'libs/a2a-core/src/index.ts', 'e2e/chatClient/chat.spec.ts']) {
    const { outputs } = await runGate({ files: [{ filename }] });
    assert.deepEqual(outputs, { run_designer: 'false', run_chat_client: 'true' }, `Expected chat-client-only for ${filename}`);
  }
});

test('runs both E2E suites on shared root workspace files, playwright configs/workflow, and push events', async () => {
  for (const filename of [
    'pnpm-lock.yaml',
    'package.json',
    'turbo.json',
    'tsconfig.base.json',
    'playwright.config.ts',
    '.github/workflows/playwright.yml',
  ]) {
    const { outputs } = await runGate({ files: [{ filename }] });
    assert.deepEqual(outputs, { run_designer: 'true', run_chat_client: 'true' }, `Expected both suites for ${filename}`);
  }

  const pushRes = await runGate({ eventName: 'push' });
  assert.deepEqual(pushRes.outputs, { run_designer: 'true', run_chat_client: 'true' });
});

test('detects renames out of UI paths via previous_filename', async () => {
  const { outputs } = await runGate({
    files: [{ filename: 'docs/archived.ts', previous_filename: 'libs/designer/src/old.ts' }],
  });
  assert.deepEqual(outputs, { run_designer: 'true', run_chat_client: 'false' });
});

test('fails open when listFiles errors, returns empty, or is truncated', async () => {
  const errRes = await runGate({ error: new Error('API rate limit') });
  assert.deepEqual(errRes.outputs, { run_designer: 'true', run_chat_client: 'true' });
  assert.equal(errRes.warnings.length, 1);

  const emptyRes = await runGate({ files: [], changedFiles: 0 });
  assert.deepEqual(emptyRes.outputs, { run_designer: 'true', run_chat_client: 'true' });

  const truncatedRes = await runGate({ files: [{ filename: 'README.md' }], changedFiles: 3500 });
  assert.deepEqual(truncatedRes.outputs, { run_designer: 'true', run_chat_client: 'true' });
});

test('required test aggregator enforces path-gate, designer shards, and chat client shards', () => {
  assert.ok(workflow.includes('pull-requests: read'));
  const testJob = workflow.split('\n  test:\n')[1]?.split('\n  chat-client-tests:\n')[0];
  assert.ok(testJob, 'Missing required test job');
  assert.ok(testJob.includes('if: ${{ always() && !cancelled() }}'));
  assert.ok(testJob.includes('needs: [changes, designer-e2e-shards, chat-client-tests]'));

  const runVerify = (env) =>
    spawnSync('bash', ['-euo', 'pipefail', '-c', verifyBash], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });

  // Non-UI PR: both suites intentionally skipped -> passes.
  assert.equal(
    runVerify({
      CHANGES_RESULT: 'success',
      RUN_DESIGNER: 'false',
      DESIGNER_SHARDS_RESULT: 'skipped',
      RUN_CHAT_CLIENT: 'false',
      CHAT_SHARDS_RESULT: 'skipped',
    }).status,
    0
  );

  // Designer-only PR: designer passes, chat skipped -> passes; designer fails/cancels -> fails.
  assert.equal(
    runVerify({
      CHANGES_RESULT: 'success',
      RUN_DESIGNER: 'true',
      DESIGNER_SHARDS_RESULT: 'success',
      RUN_CHAT_CLIENT: 'false',
      CHAT_SHARDS_RESULT: 'skipped',
    }).status,
    0
  );
  assert.notEqual(
    runVerify({
      CHANGES_RESULT: 'success',
      RUN_DESIGNER: 'true',
      DESIGNER_SHARDS_RESULT: 'failure',
      RUN_CHAT_CLIENT: 'false',
      CHAT_SHARDS_RESULT: 'skipped',
    }).status,
    0
  );
  assert.notEqual(
    runVerify({
      CHANGES_RESULT: 'success',
      RUN_DESIGNER: 'true',
      DESIGNER_SHARDS_RESULT: 'cancelled',
      RUN_CHAT_CLIENT: 'false',
      CHAT_SHARDS_RESULT: 'skipped',
    }).status,
    0
  );

  // Chat-only PR: designer skipped, chat fails -> fails required test check.
  assert.notEqual(
    runVerify({
      CHANGES_RESULT: 'success',
      RUN_DESIGNER: 'false',
      DESIGNER_SHARDS_RESULT: 'skipped',
      RUN_CHAT_CLIENT: 'true',
      CHAT_SHARDS_RESULT: 'failure',
    }).status,
    0
  );
  assert.equal(
    runVerify({
      CHANGES_RESULT: 'success',
      RUN_DESIGNER: 'false',
      DESIGNER_SHARDS_RESULT: 'skipped',
      RUN_CHAT_CLIENT: 'true',
      CHAT_SHARDS_RESULT: 'success',
    }).status,
    0
  );

  // Path-gate failure -> fails required test check even if shards skipped.
  assert.notEqual(
    runVerify({
      CHANGES_RESULT: 'failure',
      RUN_DESIGNER: '',
      DESIGNER_SHARDS_RESULT: 'skipped',
      RUN_CHAT_CLIENT: '',
      CHAT_SHARDS_RESULT: 'skipped',
    }).status,
    0
  );
});
