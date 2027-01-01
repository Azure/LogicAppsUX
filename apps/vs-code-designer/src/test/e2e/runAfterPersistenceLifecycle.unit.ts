import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertRunAfterPersistenceWorkflow,
  readRunAfterPersistenceWorkflow,
  type RunAfterPersistenceIdentity,
} from './runAfterPersistenceOracle';

const identity: RunAfterPersistenceIdentity = {
  requestTriggerId: 'When_a_HTTP_request_is_received',
  firstComposeId: 'Compose',
  secondComposeId: 'Compose_2',
  firstComposeInput: 'upstream-sentinel',
  secondComposeInput: 'downstream-sentinel',
};

function assertOrdered(source: string, values: string[], label: string): void {
  let cursor = 0;
  for (const value of values) {
    const index = source.indexOf(value, cursor);
    assert.ok(index >= cursor, `${label} is missing or out of order: ${value}`);
    cursor = index + value.length;
  }
}

async function main(): Promise<void> {
  testAcceptsExactStatefulFailedOnlyWorkflow();
  testRejectsWrongKind();
  testRejectsWrongPredecessor();
  testRejectsMultipleStatuses();
  testRejectsDisplayStatusCasing();
  testRejectsMissingExtraAndWrongActions();
  testRejectsFalsePositiveStatusMatching();
  await testHashTracksExactSavedBytes();
  testLifecycleUsesProductWizardAndFreshHostContract();
  testLifecyclePinsPostBootstrapFuncResolution();
  testFinalChildEnvironmentKeepsAdmittedFuncAtPathHead();
  console.log('[runAfterPersistenceLifecycle.unit] all tests passed');
}

function workflow(): {
  kind: string;
  definition: {
    triggers: Record<string, { type: string; kind: string }>;
    actions: Record<string, { type: string; inputs: string; runAfter: Record<string, string[]> }>;
  };
} {
  return {
    kind: 'Stateful',
    definition: {
      triggers: {
        [identity.requestTriggerId]: { type: 'Request', kind: 'Http' },
      },
      actions: {
        [identity.firstComposeId]: {
          type: 'Compose',
          inputs: identity.firstComposeInput,
          runAfter: {},
        },
        [identity.secondComposeId]: {
          type: 'Compose',
          inputs: identity.secondComposeInput,
          runAfter: { [identity.firstComposeId]: ['FAILED'] },
        },
      },
    },
  };
}

function testAcceptsExactStatefulFailedOnlyWorkflow(): void {
  assert.doesNotThrow(() => assertRunAfterPersistenceWorkflow(workflow(), identity));
}

function testRejectsWrongKind(): void {
  assert.throws(() => assertRunAfterPersistenceWorkflow({ ...workflow(), kind: 'Stateless' }, identity), /Stateful/);
}

function testRejectsWrongPredecessor(): void {
  const value = workflow();
  value.definition.actions[identity.secondComposeId].runAfter = { WrongCompose: ['FAILED'] };
  assert.throws(() => assertRunAfterPersistenceWorkflow(value, identity), /Failed only/);
}

function testRejectsMultipleStatuses(): void {
  const value = workflow();
  value.definition.actions[identity.secondComposeId].runAfter = {
    [identity.firstComposeId]: ['FAILED', 'SUCCEEDED'],
  };
  assert.throws(() => assertRunAfterPersistenceWorkflow(value, identity), /Failed only/);
}

function testRejectsDisplayStatusCasing(): void {
  const value = workflow();
  value.definition.actions[identity.secondComposeId].runAfter = {
    [identity.firstComposeId]: ['Failed'],
  };
  assert.throws(() => assertRunAfterPersistenceWorkflow(value, identity), /Failed only/);
}

function testRejectsMissingExtraAndWrongActions(): void {
  const missing = workflow();
  delete missing.definition.actions[identity.firstComposeId];
  assert.throws(() => assertRunAfterPersistenceWorkflow(missing, identity), /exactly the two/);

  const extra = workflow();
  extra.definition.actions.Extra = { type: 'Compose', inputs: 'extra', runAfter: {} };
  assert.throws(() => assertRunAfterPersistenceWorkflow(extra, identity), /exactly the two/);

  const wrong = workflow();
  wrong.definition.actions[identity.firstComposeId].type = 'Http';
  assert.throws(() => assertRunAfterPersistenceWorkflow(wrong, identity), /First captured action must be Compose/);
}

function testRejectsFalsePositiveStatusMatching(): void {
  const value = workflow();
  value.definition.actions[identity.secondComposeId].runAfter = {
    [identity.firstComposeId]: ['NotFailed'],
  };
  assert.throws(() => assertRunAfterPersistenceWorkflow(value, identity), /Failed only/);
}

async function testHashTracksExactSavedBytes(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-after-oracle-unit-'));
  const workflowPath = path.join(root, 'workflow.json');
  try {
    fs.writeFileSync(workflowPath, `${JSON.stringify(workflow(), null, 2)}\n`);
    const first = await readRunAfterPersistenceWorkflow(workflowPath, identity);
    const second = await readRunAfterPersistenceWorkflow(workflowPath, identity);
    assert.strictEqual(first.sha256, second.sha256);
    fs.appendFileSync(workflowPath, ' ');
    const changed = await readRunAfterPersistenceWorkflow(workflowPath, identity);
    assert.notStrictEqual(changed.sha256, first.sha256, 'Byte-level mutation must change the saved workflow hash');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testLifecycleUsesProductWizardAndFreshHostContract(): void {
  const lifecyclePath = path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'e2e', 'runAfterPersistenceLifecycle.test.ts');
  const source = fs.readFileSync(lifecyclePath, 'utf8');
  assert.match(source, /helpers\.createWorkspaceThroughWebview/);
  assert.match(source, /wfType: 'Stateful'/);
  assert.strictEqual((source.match(/operationName: 'Compose',\s*variants: \['compose'\]/g) ?? []).length, 2);
  assert.doesNotMatch(source, /operationId:/, 'Run After insertion must not depend on internal operation automation IDs');
  assert.doesNotMatch(source, /afterNodeId:/, 'Run After insertion must reuse the shared append-action flow');
  assertOrdered(
    source,
    [
      'run-after-persistence-author-designer-ready',
      'run-after-persistence-author-request-discovery-open',
      'run-after-persistence-author-request-search-entered',
      'run-after-persistence-author-request-inserted',
      'run-after-persistence-author-first-compose-discovery-open',
      'run-after-persistence-author-first-compose-search-entered',
      'run-after-persistence-author-first-compose-inserted',
      'run-after-persistence-author-first-compose-input-configured',
      'run-after-persistence-author-second-compose-discovery-open',
      'run-after-persistence-author-second-compose-search-entered',
      'run-after-persistence-author-second-compose-inserted',
      'run-after-persistence-author-second-compose-input-configured',
      'run-after-persistence-author-canvas',
      'run-after-persistence-author-settings-open',
      'run-after-persistence-author-run-after-section-open',
      'run-after-persistence-author-predecessor-expanded',
      'run-after-persistence-author-failed-enabled',
      'run-after-persistence-author-failed-only',
      'run-after-persistence-author-saved',
      'run-after-persistence-reopen-canvas',
      'run-after-persistence-reopen-first-compose-input',
      'run-after-persistence-reopen-second-compose-input',
      'run-after-persistence-reopen-settings-open',
      'run-after-persistence-reopen-run-after-section-open',
      'run-after-persistence-reopen-predecessor-expanded',
      'run-after-persistence-reopen-failed-only',
    ],
    'Run After ordered semantic evidence'
  );
  assert.match(source, /workspaceLifecycleEvidenceHelpers as helpers/);
  assert.match(source, /normalizeRunAfterCanvas\(session, 'Request insertion', \[request\.nodeId\]\)/);
  assert.match(source, /normalizeRunAfterCanvas\(session, 'complete authoring canvas', nodeIds\)/);
  assert.match(
    source,
    /normalizeRunAfterCanvas\(session, 'fresh reopen canvas', \[\s*handoff\.identity\.requestTriggerId,\s*handoff\.identity\.firstComposeId,\s*handoff\.identity\.secondComposeId/
  );
  assert.strictEqual(
    (source.match(/normalizeRunAfterCanvas\(/g) ?? []).length,
    5,
    'Run After must normalize the canvas helper definition plus every author/reopen canvas capture'
  );
  assert.match(source, /fields: \[\{ labels: \['Inputs', 'inputs'\], value: firstComposeInput \}\]/);
  assert.match(source, /fields: \[\{ labels: \['Inputs', 'inputs'\], value: secondComposeInput \}\]/);
  assert.match(source, /setRunAfterStatus\(secondCompose\.nodeId, firstCompose\.nodeId, 'Failed', true\)/);
  assert.match(source, /setRunAfterStatus\(secondCompose\.nodeId, firstCompose\.nodeId, 'Succeeded', false\)/);
  assert.match(source, /LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE/);
  assert.match(source, /LA_E2E_CLI_RUN_AFTER_PERSISTENCE_HANDOFF/);
  assert.match(source, /requiredNodeIds/);
  assert.doesNotMatch(source, /Compose 2/, 'Fresh-host readiness must use persisted node IDs instead of guessing generated display titles');
  assert.match(source, /readRunAfterPersistenceWorkflow/);
  assert.match(source, /session\.actions\.saveWithExternalOracle\(\)/);
  assert.doesNotMatch(source, /session\.actions\.save\(\)/);
  assert.match(
    source,
    /captureRunAfterEvidence\(session, 'run-after-persistence-author-saved', \{\s*kind: 'designerCanvas',[\s\S]*?requiredNodeIds: nodeIds/,
    'Post-save evidence must rebind to the visible Designer canvas rather than the Settings panel closed by Save'
  );
  assert.match(source, /readApprovedAzureConnectorFixture/);
  assert.match(source, /readApprovedExistingResourceGroup/);
  assert.match(source, /installApprovedAzureFixture/);
  assert.match(source, /assertApprovedAzureFixture/);
  assert.match(source, /handleAffirmativeConnectorWorkbenchPrompt/);
  assert.match(source, /selectApprovedAzureConnectorFixturePrompt/);
  assert.match(source, /readApprovedAzureSubscriptionName/);
  assert.match(source, /workflow-designtime', 'local\.settings\.json/);
  assert.match(source, /approvedTarget: azureFixture/);
  assert.match(source, /must never persist the access token/);
  assert.match(source, /allTextIncludes: \['Save'\]/, 'Designer frame selection must use the proven stable Save marker');
  assert.match(
    source,
    /designerCdp = await connectToVsCodeCdp\(\{ targetName \}\)/,
    'Designer frame selection must use the common activated Logic Apps CDP target path'
  );
  assert.match(
    source,
    /contextId = await waitForWebviewFrameContext\(designerCdp,\s*\{\s*allTextIncludes: \['Save'\]/,
    'Designer frame selection must use the common shared webview frame binding'
  );
  assert.match(
    source,
    /beforePoll: async \(\) => \{\s*await handlePrompt\(\);\s*if \(commandError\) \{\s*throw commandError;/,
    'Designer frame binding must continue servicing delayed affirmative connector prompts and command rejection'
  );
  const openDesignerBody = source.slice(
    source.indexOf('async function openExactDesignerV2'),
    source.indexOf('async function prepareApprovedAzureTarget')
  );
  assert.doesNotMatch(
    openDesignerBody,
    /document\.visibilityState|document\.hidden/,
    'Designer binding must not use target-local Page Visibility state before the candidate is accepted and activated'
  );
  assert.doesNotMatch(openDesignerBody, /connectToVsCodeCdpByText|acceptCandidate/);
  assert.match(openDesignerBody, /openingTabs\[0\]\.isActive && openingTabs\[0\]\.label\.includes\(entry\.wfName\)/);
  assert.match(openDesignerBody, /existingNodeIds\.length > 0/);
  assert.match(openDesignerBody, /actions\.waitForPersistedDesignerReady\(\)/);
  assert.match(openDesignerBody, /actions\.waitForDesignerReady\(\)/);
  assert.match(source, /Fresh-host UI verification must not save or mutate workflow\.json/);
  assert.doesNotMatch(source, /Skip for now|optionText: 'No'|optionText: 'Cancel'/);
  const reopenBody = source.slice(source.indexOf('async function reopenAndVerify'), source.indexOf('async function openExactDesignerV2'));
  assert.doesNotMatch(reopenBody, /\.save\(/, 'Fresh reopen verification must never save');
  assert.doesNotMatch(source, /writeFileSync\(entry\.workflowJsonPath/, 'Lifecycle must never synthesize workflow.json');
}

function testLifecyclePinsPostBootstrapFuncResolution(): void {
  const runnerPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'run-e2e-cli.js');
  const source = fs.readFileSync(runnerPath, 'utf8');
  const start = source.indexOf('async function runRunAfterPersistenceLifecycle(');
  const end = source.indexOf('\nasync function runStatelessVariablesLifecycle(', start);
  assert.ok(start >= 0 && end > start, 'Run After lifecycle runner source must be available');
  const lifecycle = source.slice(start, end);
  const bootstrapComplete = lifecycle.indexOf('if (bootstrapExit !== 0)');
  const controlledDirectory = lifecycle.indexOf(
    'const controlledFuncDirectory = path.dirname(getFuncCoreToolsBinaryPath(runtimeDependenciesRoot));'
  );
  const create = lifecycle.indexOf("const createExit = await run(['--label', suiteId]");
  assert.ok(
    bootstrapComplete >= 0 && controlledDirectory > bootstrapComplete && create > controlledDirectory,
    'Run After must bind Func resolution only after the admitted bootstrap completes and before post-bootstrap hosts launch'
  );
  assert.strictEqual(
    (lifecycle.match(/\n\s+controlledFuncDirectory,\n\s+extraEnv:/g) ?? []).length,
    3,
    'Create, author, and reopen hosts must all carry the admitted Func directory into their subsequent-startup verifier'
  );
  const authorStart = lifecycle.indexOf("const authorExit = await run(['--label', suiteId]");
  const reopenStart = lifecycle.indexOf("const reopenExit = await run(['--label', suiteId]");
  assert.ok(authorStart > create && reopenStart > authorStart, 'Run After author and reopen orchestration blocks must be available');
  for (const [phase, block] of [
    ['author', lifecycle.slice(authorStart, reopenStart)],
    ['reopen', lifecycle.slice(reopenStart)],
  ]) {
    assert.match(block, /LA_E2E_CLI_MINIMAL_ACTIVATION: '0'/, `${phase} must use full Logic Apps activation`);
    assert.match(block, /LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1'/, `${phase} must validate admitted runtime dependencies`);
    assert.match(block, /LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1'/, `${phase} must keep dependency validation fail-closed`);
  }
}

function testFinalChildEnvironmentKeepsAdmittedFuncAtPathHead(): void {
  const { finalizeVscodeTestChildEnvironment } = require(path.resolve(__dirname, '..', '..', '..', 'scripts', 'run-e2e-cli.js'))._test as {
    finalizeVscodeTestChildEnvironment(
      childEnv: NodeJS.ProcessEnv,
      stagedEnvironment: NodeJS.ProcessEnv,
      runtimeDependenciesRoot: string,
      controlledFuncDirectory: string
    ): NodeJS.ProcessEnv;
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-after-final-env-unit-'));
  try {
    const funcDirectory = path.join(root, 'FuncCoreTools');
    const stagedDotnetRoot = path.join(root, 'DotNetSDK');
    fs.mkdirSync(funcDirectory);
    fs.mkdirSync(stagedDotnetRoot);
    const funcExecutable = path.join(funcDirectory, process.platform === 'win32' ? 'func.exe' : 'func');
    const stagedDotnetBinary = path.join(stagedDotnetRoot, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
    fs.writeFileSync(funcExecutable, 'unit-func');
    fs.writeFileSync(stagedDotnetBinary, 'unit-dotnet');
    const inheritedDirectory = path.join(root, 'inherited');
    fs.mkdirSync(inheritedDirectory);
    const pathKey = process.platform === 'win32' ? 'Path' : 'PATH';
    const finalEnvironment = finalizeVscodeTestChildEnvironment(
      { [pathKey]: inheritedDirectory, RUN_AFTER_SENTINEL: 'preserved' },
      {
        [pathKey]: [stagedDotnetRoot, inheritedDirectory].join(path.delimiter),
        DOTNET_ROOT: stagedDotnetRoot,
        LA_E2E_STAGED_DOTNET_BINARY: stagedDotnetBinary,
        LA_E2E_REQUIRE_STAGED_DOTNET: '1',
      },
      root,
      funcDirectory
    );
    const pathKeys = Object.keys(finalEnvironment).filter((key) => key.toLowerCase() === 'path');
    assert.strictEqual(pathKeys.length, 1, 'Final Run After child environment must contain one PATH key');
    const pathEntries = String(finalEnvironment[pathKeys[0]]).split(path.delimiter);
    assert.strictEqual(pathEntries[0], funcDirectory, 'Admitted Func directory must remain final PATH head');
    assert.strictEqual(
      fs.realpathSync.native(path.join(pathEntries[0], path.basename(funcExecutable))),
      fs.realpathSync.native(funcExecutable),
      'Final PATH head must resolve the exact admitted Func executable'
    );
    assert.ok(pathEntries.includes(stagedDotnetRoot), 'Staged .NET root must remain available after Func PATH control');
    assert.strictEqual(finalEnvironment.DOTNET_ROOT, stagedDotnetRoot);
    assert.strictEqual(finalEnvironment.LA_E2E_STAGED_DOTNET_BINARY, stagedDotnetBinary);
    assert.strictEqual(finalEnvironment.LA_E2E_REQUIRE_STAGED_DOTNET, '1');
    assert.strictEqual(finalEnvironment.RUN_AFTER_SENTINEL, 'preserved');
    assert.strictEqual(finalEnvironment.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, root);
    assert.strictEqual(finalEnvironment.LA_E2E_RUNTIME_DEPS_ROOT, root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
