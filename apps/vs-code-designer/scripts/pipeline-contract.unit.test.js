/* global Buffer, __dirname, console, process, require, structuredClone */
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const { createRequire } = require('module');
const os = require('os');
const path = require('path');
const { SUITE_ALIASES, SUITE_REGISTRY } = require('./e2e-cli-batch');
const { OGF_E2E_SCENARIOS, getOgfScenariosForPhase } = require('./ogf-e2e-registry');
const {
  declareMultiRootEvidenceCheckpoints,
  initializeSuiteEvidenceManifest,
  manifestFileName,
  recordScreenshotMetadata,
} = require('./vscode-e2e-evidence-manifest');
const { getSuiteDescriptor } = require('./vscode-e2e-evidence-plans');
const { publishProductDiagnostics, regenerationDiagnosticIdentity } = require('./regeneration-diagnostic-publication');
const { LIFECYCLE_OBSERVER_FIXTURE_FILES, isOutsideRoot, stageLifecycleObserverFiles } = require('./vscode-lifecycle-fixture-files');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const CANONICAL_FULL_GATE_SUITES = [
  ['linux_unit_tests', 'linuxUnitTestsResult', 'linux-unit-tests', 'unitTests', 1, false],
  [
    'linux_create_workspace_behavior',
    'linuxCreateWorkspaceBehaviorResult',
    'linux-create-workspace-behavior',
    'createWorkspaceBehavior',
    1,
    false,
  ],
  [
    'linux_create_workspace_core_matrix',
    'linuxCreateWorkspaceCoreMatrixResult',
    'linux-create-workspace-core-matrix',
    'createWorkspaceCoreMatrix',
    6,
    true,
  ],
  [
    'linux_create_workspace_preview_matrix',
    'linuxCreateWorkspacePreviewMatrixResult',
    'linux-create-workspace-preview-matrix',
    'createWorkspacePreviewMatrix',
    6,
    true,
  ],
  [
    'linux_create_workspace_codeful',
    'linuxCreateWorkspaceCodefulResult',
    'linux-create-workspace-codeful',
    'createWorkspaceCodeful',
    2,
    true,
  ],
  ['linux_msn_weather_lifecycle', 'linuxMsnWeatherLifecycleResult', 'linux-msn-weather-lifecycle', 'msnWeatherLifecycle', 0, false, true],
  [
    'linux_http_timeout_lifecycle',
    'linuxHttpTimeoutLifecycleResult',
    'linux-http-timeout-lifecycle',
    'httpTimeoutLifecycle',
    0,
    false,
    true,
  ],
  [
    'linux_stateless_variables',
    'linuxStatelessVariablesResult',
    'linux-stateless-variables',
    'statelessVariablesLifecycle',
    0,
    false,
    true,
  ],
  [
    'linux_run_after_persistence',
    'linuxRunAfterPersistenceResult',
    'linux-run-after-persistence',
    'runAfterPersistenceLifecycle',
    0,
    false,
    true,
  ],
  [
    'linux_workspace_regeneration',
    'linuxWorkspaceRegenerationResult',
    'linux-workspace-regeneration',
    'workspaceArtifactRegeneration',
    0,
    false,
    true,
  ],
  ['linux_workspace_multi_root', 'linuxWorkspaceMultiRootResult', 'linux-workspace-multi-root', 'workspaceMultiRoot', 0, false, true],
  ['windows_unit_tests', 'windowsUnitTestsResult', 'windows-unit-tests', 'unitTests', 1, false],
  [
    'windows_create_workspace_behavior',
    'windowsCreateWorkspaceBehaviorResult',
    'windows-create-workspace-behavior',
    'createWorkspaceBehavior',
    1,
    false,
  ],
  [
    'windows_create_workspace_core_matrix',
    'windowsCreateWorkspaceCoreMatrixResult',
    'windows-create-workspace-core-matrix',
    'createWorkspaceCoreMatrix',
    6,
    true,
  ],
  [
    'windows_create_workspace_preview_matrix',
    'windowsCreateWorkspacePreviewMatrixResult',
    'windows-create-workspace-preview-matrix',
    'createWorkspacePreviewMatrix',
    6,
    true,
  ],
  [
    'windows_create_workspace_codeful',
    'windowsCreateWorkspaceCodefulResult',
    'windows-create-workspace-codeful',
    'createWorkspaceCodeful',
    2,
    true,
  ],
  [
    'windows_create_workspace_behavior_smoke',
    'windowsCreateWorkspaceBehaviorSmokeResult',
    'windows-create-workspace-behavior-smoke',
    'createWorkspaceBehaviorSmoke',
    1,
    false,
  ],
  [
    'windows_msn_weather_lifecycle',
    'windowsMsnWeatherLifecycleResult',
    'windows-msn-weather-lifecycle',
    'msnWeatherLifecycle',
    0,
    false,
    true,
  ],
  [
    'windows_http_timeout_lifecycle',
    'windowsHttpTimeoutLifecycleResult',
    'windows-http-timeout-lifecycle',
    'httpTimeoutLifecycle',
    0,
    false,
    true,
  ],
  [
    'windows_stateless_variables',
    'windowsStatelessVariablesResult',
    'windows-stateless-variables',
    'statelessVariablesLifecycle',
    0,
    false,
    true,
  ],
  [
    'windows_run_after_persistence',
    'windowsRunAfterPersistenceResult',
    'windows-run-after-persistence',
    'runAfterPersistenceLifecycle',
    0,
    false,
    true,
  ],
  [
    'windows_workspace_regeneration',
    'windowsWorkspaceRegenerationResult',
    'windows-workspace-regeneration',
    'workspaceArtifactRegeneration',
    0,
    false,
    true,
  ],
  ['windows_workspace_multi_root', 'windowsWorkspaceMultiRootResult', 'windows-workspace-multi-root', 'workspaceMultiRoot', 0, false, true],
].map(([job, variable, artifactSuffix, suite, expectedMochaCompletions, subtractMatrixFooter, terminalReceipt = false]) => ({
  job,
  variable,
  artifact: `vscode-e2e-cli-diagnostics-${artifactSuffix}`,
  suite,
  expectedMochaCompletions,
  subtractMatrixFooter,
  terminalReceipt,
}));

testAzureToolsWrapperContract();
testE2eDependencyInstallRetryContract();
testPackageLocalLintStagedRoutingContract();
testRootNpmrcSourceGuardAllowsGeneratedRuntimeFile();
testLocalAzureToolsWrapperContractIfAvailable();
testConsumerAdmissionContract();
testAdoUnitLifecycleControlContract();
testLifecycleObserverFixtureModuleLoadContract();
testStagedDotnetLaunchParityContract();
testPipelineFixtureBuildersUseSharedLifecycleStaging();
testVSStablePoolContract();
testFullRollupNodeProvisioningContract();
testDownloadedVSCodeRuntimeCleanupContract();
testDependencyProducerContract();
testSelectorResolutionScriptBehavior();
testCanonicalSuiteParityContract();
testFullRollupGateCanonicalInventoryContract();
testLifecycleFamilyRoutingContract();
testRegenerationDiagnosticGatingContract();
testFullRollupGateScriptRejectsNonExecutedResults();
testSuiteAttemptPublicationContract();
testAzureCliIdentityScriptBehavior();
testPipelineSafetyGuards();
testGitHubCoreCancelContract();
testDiagnosticsStagingScriptHandlesDirectSuiteLayout();
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({ http: true });
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({ msn: true });
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
  msn: true,
  terminalOverride: { complete: false },
  expectedPrivateFailure: 'Supplementary family native lifecycle or final cleanup evidence is incomplete',
});
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
  msn: true,
  omitTerminal: true,
  expectedPrivateFailure: 'Supplementary family native lifecycle or final cleanup evidence is incomplete',
});
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({ privatePlatform: 'linux' });
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({ privatePlatform: 'win32' });
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
  privatePlatform: 'linux',
  duplicateCancelRoot: true,
  expectedPrivateFailure: 'Exactly one current workspace Cancel diagnostic invocation is required',
});
for (const privatePlatform of ['linux', 'win32']) {
  for (const omitCancelMetadata of ['invocation.json', 'wizard-handoff.json']) {
    testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
      privatePlatform,
      omitCancelMetadata,
      expectedPrivateFailure: 'Required suite diagnostics were missing',
    });
  }
}
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
  privatePlatform: 'linux',
  admittedPlatform: 'windows',
  expectedPrivateFailure: 'execution-provenance-mismatch',
});
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
  privatePlatform: 'win32',
  admissionVersion: '1.139.0',
  expectedPrivateFailure: 'execution-provenance-mismatch',
});
testDiagnosticsStagingScriptHandlesDirectSuiteLayout({
  privatePlatform: 'linux',
  terminalOverride: { exitCode: 1 },
  expectedPrivateFailure: 'incomplete-or-unclean-execution',
});
testPrivateTraceabilityConfigurationContract();
testGenericEvidencePipelineContract();
testAllPlatformLaneEvidenceStagingFixtures();
testMultiRootBootstrapOnlyStagingContract();
testRegenerationDiagnosticStagingFixtures();
testDiagnosticsStagingScriptPreservesEvidenceBeforeFailing();

console.log('[pipeline-contract.unit] all tests passed');

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function testPackageLocalLintStagedRoutingContract() {
  const rootPackage = JSON.parse(read('package.json'));
  const extensionPackage = JSON.parse(read('apps/vs-code-designer/package.json'));
  const rootConfig = rootPackage['lint-staged'];
  const localConfig = extensionPackage['lint-staged'];
  assert.deepStrictEqual(Object.keys(localConfig), Object.keys(rootConfig));
  const micromatch = createRequire(require.resolve('lint-staged'))('micromatch');
  const files = [
    'source.js',
    'source.ts',
    'component.tsx',
    'nested/source.js',
    'nested/source.d.ts',
    'source.d.ts',
    'source.d.test.ts',
    'package.json',
    'configuration.yml',
  ];
  const route = (config) =>
    Object.entries(config).flatMap(([pattern, commands]) =>
      micromatch(files, pattern, { matchBase: !pattern.includes('/'), dot: true }).map((file) => ({
        file,
        lintAndFormat: commands.slice(1),
      }))
    );
  assert.deepStrictEqual(route(localConfig), route(rootConfig));
  for (const pattern of Object.keys(rootConfig)) {
    assert.deepStrictEqual(localConfig[pattern].slice(1), rootConfig[pattern].slice(1));
    assert.strictEqual(rootConfig[pattern][0], 'npm run extract');
    assert.strictEqual(localConfig[pattern][0], 'npm --prefix ../.. run extract -- --ignore "**/*.d.ts"');
  }
  assert.strictEqual(path.resolve(repoRoot, 'apps', 'vs-code-designer', '..', '..'), repoRoot);
  assert.ok(rootPackage.scripts.extract.startsWith('formatjs extract '));
  const sourcePattern = '*.{js,ts,tsx}';
  assert.deepStrictEqual(micromatch(files, sourcePattern, { matchBase: true }), files.slice(0, 7));
  assert.deepStrictEqual(micromatch(files, '**/*.d.ts'), ['nested/source.d.ts', 'source.d.ts']);
  assert.deepStrictEqual(localConfig[sourcePattern].slice(1), ['eslint --cache --fix', 'biome check --write']);
}

function testFullRollupGateScriptRejectsNonExecutedResults() {
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const runSuite = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  const script = extractFullRollupGateScript(consumer);
  const admittedContext = runAdmissionContextScriptFixture(runSuite);
  assert.strictEqual(admittedContext.artifactVersion, undefined);
  assert.strictEqual(admittedContext.producerBuildNumber, 'unit.1');

  const valid = runFullRollupGateFixture(script, { scenario: 'valid', baseContext: admittedContext });
  assert.strictEqual(valid.status, 0, valid.output);

  const mixedAttempts = { linux_workspace_regeneration: 2, windows_unit_tests: 10, linux_unit_tests: 3 };
  for (const gateAttempt of [1, 4]) {
    const retry = runFullRollupGateFixture(script, {
      scenario: `latest-suite-attempt-gate-${gateAttempt}`,
      baseContext: admittedContext,
      attempts: mixedAttempts,
      gateAttempt,
      previousFailedArtifacts: true,
    });
    assert.strictEqual(retry.status, 0, retry.output);
  }
  for (const values of [
    { artifactName: '', jobAttempt: '' },
    { artifactName: 'vscode-e2e-cli-diagnostics-linux-unit-tests-attempt-1', jobAttempt: '2' },
    { artifactName: 'vscode-e2e-cli-diagnostics-windows-unit-tests-attempt-2', jobAttempt: '2' },
    { artifactName: 'vscode-e2e-cli-diagnostics-linux-unit-tests-attempt-02', jobAttempt: '02' },
    { artifactName: '../stale', jobAttempt: '2' },
  ]) {
    const invalid = runFullRollupGateFixture(script, {
      scenario: 'invalid-output',
      baseContext: admittedContext,
      attempts: { linux_unit_tests: 2 },
      outputOverride: { job: 'linux_unit_tests', values },
      previousFailedArtifacts: true,
    });
    assert.notStrictEqual(invalid.status, 0, invalid.output);
    assert.match(invalid.output, /Invalid canonical suite diagnostics output/);
  }
  for (const [field, value] of [
    ['attempt', '1'],
    ['suite', 'workspaceMultiRoot'],
    ['job', 'windows_unit_tests'],
    ['artifact', 'stale'],
    ['runId', '41'],
    ['definitionId', '1001'],
    ['sourceSHA', 'b'.repeat(40)],
    ['schemaVersion', 0],
  ]) {
    const invalid = runFullRollupGateFixture(script, {
      scenario: `wrong-receipt-${field}`,
      baseContext: admittedContext,
      attempts: { linux_unit_tests: 2 },
      receiptMutation: {
        job: 'linux_unit_tests',
        mutate: (receipt) => {
          receipt[field] = value;
        },
      },
    });
    assert.notStrictEqual(invalid.status, 0, invalid.output);
    assert.match(invalid.output, /Suite diagnostics attempt identity mismatch/);
  }
  const wrongReport = runFullRollupGateFixture(script, {
    scenario: 'wrong-report-artifact',
    baseContext: admittedContext,
    resultOverride: { diagnosticsArtifactName: 'original-attempt' },
  });
  assert.notStrictEqual(wrongReport.status, 0, wrongReport.output);
  assert.match(wrongReport.output, /Suite report diagnostics identity mismatch/);
  const missingLatestWithOldSuccess = runFullRollupGateFixture(script, {
    scenario: 'old-success-must-not-replace-missing-latest',
    baseContext: admittedContext,
    attempts: { linux_unit_tests: 2 },
    previousSuccessfulArtifacts: true,
    omitArtifactJob: 'linux_unit_tests',
  });
  assert.notStrictEqual(missingLatestWithOldSuccess.status, 0, missingLatestWithOldSuccess.output);
  assert.match(missingLatestWithOldSuccess.output, /Missing required full-rollup artifact/);
  for (const file of ['suite-attempt.json', 'unitTests.json']) {
    const missing = runFullRollupGateFixture(script, {
      scenario: 'missing-current-attempt-evidence',
      baseContext: admittedContext,
      attempts: { linux_unit_tests: 2 },
      previousFailedArtifacts: true,
      omit: { job: 'linux_unit_tests', file },
    });
    assert.notStrictEqual(missing.status, 0, missing.output);
    assert.match(missing.output, /Missing required full-rollup artifact/);
  }
  for (const jobResult of ['Failed', 'SucceededWithIssues', 'Skipped', 'Canceled', '']) {
    const failedLatest = runFullRollupGateFixture(script, {
      scenario: 'latest-job-must-succeed',
      baseContext: admittedContext,
      attempts: { linux_unit_tests: 2 },
      previousFailedArtifacts: true,
      jobResultOverride: { job: 'linux_unit_tests', result: jobResult },
    });
    assert.notStrictEqual(failedLatest.status, 0, failedLatest.output);
    assert.match(failedLatest.output, /Canonical suite job did not succeed/);
  }

  const crlfLog = runFullRollupGateFixture(script, {
    scenario: 'crlf-log',
    baseContext: admittedContext,
    logTransform: (value) => value.replaceAll('\n', '\r\n'),
  });
  assert.strictEqual(crlfLog.status, 0, crlfLog.output);

  const ansiLog = runFullRollupGateFixture(script, {
    scenario: 'ansi-log',
    baseContext: admittedContext,
    logTransform: (value) => value.replace(/(^[ \t]*\d+ passing(?: \([^)]+\))?[ \t]*$)/gm, '\u001b[32m$1\u001b[0m'),
  });
  assert.strictEqual(ansiLog.status, 0, ansiLog.output);

  const allPending = runFullRollupGateFixture(script, {
    scenario: 'all-pending',
    baseContext: admittedContext,
    resultOverride: { total: 12, passing: 0, failing: 0, pending: 12 },
  });
  assert.notStrictEqual(allPending.status, 0);
  assert.match(allPending.output, /Suite result is not a successful executed test run/);

  const mixedUnexpectedSkip = runFullRollupGateFixture(script, {
    scenario: 'mixed-unexpected-skip',
    baseContext: admittedContext,
    resultOverride: { total: 12, passing: 11, failing: 0, pending: 1 },
  });
  assert.notStrictEqual(mixedUnexpectedSkip.status, 0);
  assert.match(mixedUnexpectedSkip.output, /Suite result is not a successful executed test run/);

  const syntheticFooterOnly = runFullRollupGateFixture(script, {
    scenario: 'synthetic-footer-only',
    baseContext: admittedContext,
    logOverride: { job: 'linux_create_workspace_core_matrix', text: '\n  6 passing (1s)\n' },
  });
  assert.notStrictEqual(syntheticFooterOnly.status, 0);
  assert.match(syntheticFooterOnly.output, /Suite log does not contain enough positive real Mocha execution evidence/);

  const zeroRealCompletions = runFullRollupGateFixture(script, {
    scenario: 'zero-real-completions',
    baseContext: admittedContext,
    logOverride: {
      job: 'linux_create_workspace_core_matrix',
      text: `${Array.from({ length: 6 }, () => '  0 passing (1s)').join('\n')}\n  6 passing (1s)\n`,
    },
  });
  assert.notStrictEqual(zeroRealCompletions.status, 0);
  assert.match(zeroRealCompletions.output, /Suite log does not contain enough positive real Mocha execution evidence/);

  const missingArtifact = runFullRollupGateFixture(script, {
    scenario: 'missing-artifact',
    baseContext: admittedContext,
    omit: { job: 'linux_unit_tests', file: 'unitTests.summary.md' },
  });
  assert.notStrictEqual(missingArtifact.status, 0);
  assert.match(missingArtifact.output, /Missing required full-rollup artifact/);

  const missingRunAfterArtifact = runFullRollupGateFixture(script, {
    scenario: 'missing-linux-run-after-artifact',
    baseContext: admittedContext,
    omitArtifactJob: 'linux_run_after_persistence',
  });
  assert.notStrictEqual(missingRunAfterArtifact.status, 0);
  assert.match(missingRunAfterArtifact.output, /Missing required full-rollup artifact for linux_run_after_persistence/);

  const failedRunAfterJob = runFullRollupGateFixture(script, {
    scenario: 'failed-windows-run-after-job',
    baseContext: admittedContext,
    jobResultOverride: { job: 'windows_run_after_persistence', result: 'Failed' },
  });
  assert.notStrictEqual(failedRunAfterJob.status, 0);
  assert.match(failedRunAfterJob.output, /Canonical suite job did not succeed: windows_run_after_persistence result=Failed/);

  const missingRunAfterTerminal = runFullRollupGateFixture(script, {
    scenario: 'windows-run-after-missing-terminal',
    baseContext: admittedContext,
    omit: {
      job: 'windows_run_after_persistence',
      file: 'runAfterPersistenceLifecycle.terminal-result.json',
    },
  });
  assert.notStrictEqual(missingRunAfterTerminal.status, 0);
  assert.match(missingRunAfterTerminal.output, /Missing required full-rollup artifact for windows_run_after_persistence/);

  const missingRunAfterPhase = runFullRollupGateFixture(script, {
    scenario: 'linux-run-after-missing-phase',
    baseContext: admittedContext,
    terminalMutation: {
      job: 'linux_run_after_persistence',
      mutate: (terminal) => {
        const missing = terminal.expectedPhaseIds.at(-1);
        terminal.observedPhaseIds.pop();
        terminal.phaseResults.pop();
        terminal.missingPhaseIds = [missing];
        terminal.phaseCompleteness = false;
        terminal.complete = false;
      },
    },
  });
  assert.notStrictEqual(missingRunAfterPhase.status, 0);
  assert.match(missingRunAfterPhase.output, /Suite terminal receipt does not prove complete ordered phases and cleanup/);

  const incompleteRunAfterPhase = runFullRollupGateFixture(script, {
    scenario: 'windows-run-after-incomplete-phase',
    baseContext: admittedContext,
    terminalMutation: {
      job: 'windows_run_after_persistence',
      mutate: (terminal) => {
        terminal.phaseResults[2].complete = false;
        terminal.phaseResults[2].cleanupVerified = false;
      },
    },
  });
  assert.notStrictEqual(incompleteRunAfterPhase.status, 0);
  assert.match(incompleteRunAfterPhase.output, /Suite terminal receipt does not prove complete ordered phases and cleanup/);

  const duplicateRunAfterPhase = runFullRollupGateFixture(script, {
    scenario: 'linux-run-after-duplicate-phase',
    baseContext: admittedContext,
    terminalMutation: {
      job: 'linux_run_after_persistence',
      mutate: (terminal) => {
        const duplicate = terminal.expectedPhaseIds[1];
        terminal.observedPhaseIds.splice(2, 0, duplicate);
        terminal.phaseResults.splice(2, 0, structuredClone(terminal.phaseResults[1]));
        terminal.duplicatePhaseIds = [duplicate];
      },
    },
  });
  assert.notStrictEqual(duplicateRunAfterPhase.status, 0);
  assert.match(duplicateRunAfterPhase.output, /Suite terminal receipt does not prove complete ordered phases and cleanup/);

  const identityMismatch = runFullRollupGateFixture(script, {
    scenario: 'identity-mismatch',
    baseContext: admittedContext,
    contextOverride: { job: 'windows_unit_tests', field: 'artifactSHA256', value: 'different-sha' },
  });
  assert.notStrictEqual(identityMismatch.status, 0);
  assert.match(identityMismatch.output, /Suite admitted identity mismatch/);

  const missingProducerBuildNumber = runFullRollupGateFixture(script, {
    scenario: 'missing-producer-build-number',
    baseContext: admittedContext,
    contextOverride: { job: 'linux_unit_tests', field: 'producerBuildNumber', value: '' },
  });
  assert.notStrictEqual(missingProducerBuildNumber.status, 0);
  assert.match(missingProducerBuildNumber.output, /Suite admitted identity is missing 'producerBuildNumber'/);
}

function runFullRollupGateFixture(script, options = {}) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `pipeline-contract-fullgate-${options.scenario ?? 'case'}-`));
  try {
    const pipelineWorkspace = path.join(tempRoot, 'workspace');
    fs.mkdirSync(pipelineWorkspace, { recursive: true });
    const suites = CANONICAL_FULL_GATE_SUITES;
    const baseContext =
      options.baseContext ?? runAdmissionContextScriptFixture(parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml'));

    for (const suite of suites) {
      const attempt = String(options.attempts?.[suite.job] ?? 1);
      const artifact = `${suite.artifact}-attempt-${attempt}`;
      const root = path.join(pipelineWorkspace, artifact);
      const resultRoot = path.join(root, 'results');
      const logRoot = path.join(root, 'log');
      fs.mkdirSync(resultRoot, { recursive: true });
      fs.mkdirSync(logRoot, { recursive: true });
      const passing = suite.terminalReceipt ? 1 : 12;
      const result = {
        label: suite.suite,
        diagnosticsArtifactName: artifact,
        outcome: 'success',
        total: passing,
        passing,
        failing: 0,
        pending: 0,
        ...(options.resultOverride ?? {}),
      };
      const receipt = {
        schemaVersion: 1,
        job: suite.job,
        suite: suite.suite,
        artifact,
        attempt,
        runId: baseContext.producerRunId,
        definitionId: baseContext.producerDefinitionId,
        sourceSHA: baseContext.sourceSHA,
      };
      if (options.receiptMutation?.job === suite.job) {
        options.receiptMutation.mutate(receipt);
      }
      if (options.omit?.job !== suite.job || options.omit.file !== 'suite-attempt.json') {
        fs.writeFileSync(path.join(root, 'suite-attempt.json'), JSON.stringify(receipt));
      }
      const context = { ...baseContext };
      if (options.contextOverride?.job === suite.job) {
        context[options.contextOverride.field] = options.contextOverride.value;
      }
      const files = new Map([
        [`${suite.suite}.json`, `${JSON.stringify(result)}\n`],
        [`${suite.suite}.junit.xml`, `<testsuite tests="${passing}" failures="0" skipped="0" />\n`],
        [`${suite.suite}.summary.md`, '# summary\n'],
        [`admission-context-${suite.suite}.json`, `${JSON.stringify(context)}\n`],
      ]);
      for (const [file, content] of files) {
        if (options.omit?.job === suite.job && options.omit.file === file) {
          continue;
        }
        fs.writeFileSync(path.join(resultRoot, file), content);
      }
      if (suite.terminalReceipt) {
        const phases = [...SUITE_REGISTRY[suite.suite].expectedPhases];
        const terminal = {
          suiteId: suite.suite,
          complete: true,
          lifecycleFinalized: true,
          exitCode: 0,
          signal: null,
          cleanupVerified: true,
          originalProcessClosureVerified: true,
          processClosureProof: 'retained-original-identities',
          diagnosticsError: '',
          phaseCompleteness: true,
          expectedPhaseIds: phases,
          observedPhaseIds: [...phases],
          missingPhaseIds: [],
          unexpectedPhaseIds: [],
          duplicatePhaseIds: [],
          blockedPhaseIds: [],
          phaseResults: phases.map((phaseId) => ({
            phaseId,
            complete: true,
            exitCode: 0,
            signal: null,
            cleanupVerified: true,
            diagnosticsError: '',
            ...(suite.suite === 'msnWeatherLifecycle' && phaseId === 'msnWeatherLifecycle:run' ? { bodyAssertionsPassed: true } : {}),
          })),
        };
        if (options.terminalMutation?.job === suite.job) {
          options.terminalMutation.mutate(terminal);
        }
        const terminalFile = `${suite.suite}.terminal-result.json`;
        if (options.omit?.job !== suite.job || options.omit.file !== terminalFile) {
          fs.writeFileSync(path.join(resultRoot, terminalFile), `${JSON.stringify(terminal)}\n`);
        }
      }
      const logText =
        options.logOverride?.job === suite.job
          ? options.logOverride.text
          : buildRealMochaEvidenceLog({
              suiteId: suite.suite,
              phaseCount: SUITE_REGISTRY[suite.suite].expectedPhases.length,
            });
      fs.writeFileSync(path.join(logRoot, `${suite.suite}.log`), options.logTransform ? options.logTransform(logText) : logText);
      if ((options.previousFailedArtifacts || options.previousSuccessfulArtifacts) && attempt !== '1') {
        const previous = path.join(pipelineWorkspace, `${suite.artifact}-attempt-1`);
        fs.cpSync(root, previous, { recursive: true });
        fs.writeFileSync(
          path.join(previous, 'suite-attempt.json'),
          JSON.stringify({
            ...receipt,
            attempt: '1',
            artifact: `${suite.artifact}-attempt-1`,
          })
        );
        fs.writeFileSync(
          path.join(previous, 'results', `${suite.suite}.json`),
          JSON.stringify({
            ...result,
            diagnosticsArtifactName: `${suite.artifact}-attempt-1`,
            outcome: options.previousSuccessfulArtifacts ? 'success' : 'failure',
            failing: options.previousSuccessfulArtifacts ? 0 : 1,
          })
        );
        fs.writeFileSync(path.join(previous, 'original-failed-evidence.json'), '{"outcome":"failure"}');
        // An unrelated lexicographically higher artifact must not win selection either.
        fs.cpSync(previous, path.join(pipelineWorkspace, `${suite.artifact}-attempt-999`), { recursive: true });
      }
      if (options.omitArtifactJob === suite.job) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }

    let preparedScript = script.replaceAll('$(Pipeline.Workspace)', pipelineWorkspace).replaceAll('$(Build.SourcesDirectory)', repoRoot);
    const env = {
      BUILD_BUILDID: baseContext.producerRunId,
      SYSTEM_DEFINITIONID: baseContext.producerDefinitionId,
      BUILD_SOURCEVERSION: baseContext.sourceSHA,
      SYSTEM_JOBATTEMPT: String(options.gateAttempt ?? 1),
    };
    const gate = getConsumerDirectJob(parseYaml('.config/vscode-e2e-cli.1es.yml'), 'verify_both_os_full_rollup');
    const variables = new Map(gate.variables.map(({ name, value }) => [name, value]));
    const downloads = gate.steps.filter((step) => step.download === 'current');
    const gateStep = gate.steps.find((step) => step.pwsh === script);
    for (const suite of suites) {
      const result = options.jobResultOverride?.job === suite.job ? options.jobResultOverride.result : 'Succeeded';
      preparedScript = preparedScript.replaceAll(`$(${suite.variable})`, result);
      const stem = suite.variable.replace(/Result$/, '');
      const attempt = String(options.attempts?.[suite.job] ?? 1);
      const outputs = {
        artifactName: `${suite.artifact}-attempt-${attempt}`,
        jobAttempt: attempt,
        ...(options.outputOverride?.job === suite.job ? options.outputOverride.values : {}),
      };
      // Evaluate the real dependency-output expressions, then the download and script env macros.
      for (const [suffix, output] of [
        ['Artifact', 'artifactName'],
        ['Attempt', 'jobAttempt'],
      ]) {
        const variable = `${stem}${suffix}`;
        assert.strictEqual(variables.get(variable), `$[ dependencies.${suite.job}.outputs['diagnosticsIdentity.${output}'] ]`);
        if (suffix === 'Artifact') {
          assert.ok(
            downloads.some((step) => step.artifact === `$(${variable})`),
            `${suite.job} must download its output only`
          );
        }
        assert.strictEqual(gateStep.env[variable], `$(${variable})`);
        env[variable] = outputs[output];
        env[variable.toUpperCase()] = outputs[output];
      }
    }
    assert.strictEqual(downloads.length, 23);
    assert.ok(downloads.every((step) => step.condition === 'succeeded()' && !step.continueOnError));
    const preflight = gate.steps.find((step) => step.displayName === 'Validate exact suite artifact outputs before download');
    const preflightResult = runPowerShellScript(preflight.pwsh, env);
    if (!options.outputOverride) {
      assert.strictEqual(preflightResult.status, 0, preflightResult.output);
    } else if (preflightResult.status !== 0) {
      assert.match(preflightResult.output, /Invalid canonical suite diagnostics output before download/);
    }

    function buildRealMochaEvidenceLog({ suiteId, phaseCount }) {
      if (suiteId === 'runAfterPersistenceLifecycle') {
        return '[runAfterPersistenceLifecycle] aggregate lifecycle completed; authoritative phase evidence is in the terminal receipt\n';
      }
      const lines = [];
      for (let index = 0; index < phaseCount; index += 1) {
        lines.push(`phase ${index + 1} ${suiteId}`);
        lines.push('  12 passing (1s)');
      }
      if (['createWorkspaceCoreMatrix', 'createWorkspacePreviewMatrix', 'createWorkspaceCodeful'].includes(suiteId)) {
        lines.push(`  ${phaseCount} passing (1s)`);
      }
      return `${lines.join('\n')}\n`;
    }
    const execution = runPowerShellScript(preparedScript, env);
    if (options.previousFailedArtifacts) {
      for (const suite of suites.filter((entry) => (options.attempts?.[entry.job] ?? 1) !== 1)) {
        assert.strictEqual(
          fs.readFileSync(path.join(pipelineWorkspace, `${suite.artifact}-attempt-1`, 'original-failed-evidence.json'), 'utf8'),
          '{"outcome":"failure"}'
        );
      }
    }
    return execution;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function testSuiteAttemptPublicationContract() {
  const template = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  const job = template.jobs[0];
  assert.strictEqual(
    job.templateContext.outputs[0].artifactName,
    'vscode-e2e-cli-diagnostics-${{ parameters.artifactName }}-attempt-$(System.JobAttempt)'
  );
  const identity = findObjectByDisplayName(template, 'Bind suite diagnostics to producing job attempt');
  assert.strictEqual(identity?.name, 'diagnosticsIdentity');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-contract-attempt-'));
  try {
    const artifacts = new Map();
    for (const attempt of [1, 2, 10]) {
      const script = identity.pwsh
        .replaceAll('$(Build.ArtifactStagingDirectory)', path.join(root, String(attempt)))
        .replaceAll('${{ parameters.artifactName }}', 'linux-workspace-regeneration')
        .replaceAll('${{ parameters.jobName }}', 'linux_workspace_regeneration')
        .replaceAll('${{ parameters.suiteId }}', 'workspaceArtifactRegeneration');
      const execution = runPowerShellScript(script, {
        SYSTEM_JOBATTEMPT: String(attempt),
        BUILD_BUILDID: '42',
        SYSTEM_DEFINITIONID: '1002',
        BUILD_SOURCEVERSION: 'a'.repeat(40),
      });
      assert.strictEqual(execution.status, 0, execution.output);
      const artifact = `vscode-e2e-cli-diagnostics-linux-workspace-regeneration-attempt-${attempt}`;
      assert.match(execution.output, new RegExp(`variable=artifactName;isOutput=true\\]${artifact}`));
      assert.match(execution.output, new RegExp(`variable=jobAttempt;isOutput=true\\]${attempt}`));
      assert.ok(!artifacts.has(artifact), 'publication must never collide with an earlier suite attempt');
      artifacts.set(artifact, attempt);
      const receipt = JSON.parse(
        fs.readFileSync(path.join(root, String(attempt), 'vscode-e2e-cli', 'linux-workspace-regeneration', 'suite-attempt.json'), 'utf8')
      );
      assert.strictEqual(receipt.artifact, artifact);
      assert.strictEqual(receipt.attempt, String(attempt));
    }
    assert.strictEqual(artifacts.size, 3, 'earlier immutable artifacts remain published');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const source = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  assert.strictEqual(
    source.split('--diagnostics-artifact-name "vscode-e2e-cli-diagnostics-${{ parameters.artifactName }}-attempt-$(System.JobAttempt)"')
      .length - 1,
    4,
    'all Linux/Windows Azure/non-Azure CLI surfaces must report the physical artifact'
  );
}
function runAdmissionContextScriptFixture(runSuite) {
  const script = extractRunSuiteStepScript(runSuite, 'Write admitted E2E artifact identity context');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-contract-admission-context-'));
  try {
    const sourcesDirectory = path.join(tempRoot, 'sources');
    const pipelineWorkspace = path.join(tempRoot, 'workspace');
    const artifactRoot = path.join(pipelineWorkspace, 'vscode-e2e-build');
    fs.mkdirSync(artifactRoot, { recursive: true });
    const manifest = {
      producer: {
        definitionId: '1002',
        runId: '1003',
        buildNumber: 'unit.1',
        actualArtifactBuildSha: 'a'.repeat(40),
        checkoutRef: 'a'.repeat(40),
        repositoryName: 'Azure/LogicAppsUX',
        repositoryUri: 'https://github.com/Azure/LogicAppsUX',
      },
      artifact: {
        name: 'vscode-e2e-build',
        version: '',
        sha256: 'same-sha',
      },
    };
    fs.writeFileSync(path.join(artifactRoot, 'vscode-e2e-build-manifest.json'), JSON.stringify(manifest));
    const preparedScript = script
      .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
      .replaceAll('$(Pipeline.Workspace)', pipelineWorkspace)
      .replaceAll('${{ parameters.e2eBuildArtifactName }}', 'vscode-e2e-build')
      .replaceAll('${{ parameters.suiteId }}', 'unitTests')
      .replaceAll('$(ResolvedVSCodeVersion)', '1.139.1');
    const result = runPowerShellScript(preparedScript);
    assert.strictEqual(result.status, 0, result.output);
    return JSON.parse(
      fs.readFileSync(
        path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'results', 'admission-context-unitTests.json'),
        'utf8'
      )
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function extractRunSuiteStepScript(runSuite, displayName) {
  const step = findObjectByDisplayName(runSuite, displayName);
  assert.ok(step?.pwsh, `run-suite template step must have an executable PowerShell script: ${displayName}`);
  return step.pwsh;
}

function findObjectByDisplayName(value, displayName) {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findObjectByDisplayName(entry, displayName);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  if (value.displayName === displayName) {
    return value;
  }
  for (const entry of Object.values(value)) {
    const found = findObjectByDisplayName(entry, displayName);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function extractFullRollupGateScript(consumer) {
  const fullGateJob = getConsumerDirectJob(consumer, 'verify_both_os_full_rollup');
  const step = fullGateJob.steps.find((entry) => entry.displayName === 'Enforce twenty-three-suite both-OS full rollup gate');
  assert.ok(step?.pwsh, 'full rollup gate must have an executable PowerShell script');
  return step.pwsh;
}

function parseYaml(relativePath) {
  const { parse } = require(path.join(repoRoot, 'apps', 'vs-code-designer', 'node_modules', 'yaml'));
  return parse(read(relativePath));
}

function testVSStablePoolContract() {
  const pipelinePath = '.config/vscode-e2e-cli.1es.yml';
  const explicitPools = collectExplicitPools(parseYaml(pipelinePath), pipelinePath);
  const windowsPools = explicitPools.filter(({ pool }) => pool.os === 'windows');
  const linuxPools = explicitPools.filter(({ pool }) => pool.os === 'linux');

  assert.strictEqual(windowsPools.length, 17, 'all 17 registered Windows pool blocks must remain present');
  for (const { objectPath, pool } of windowsPools) {
    assert.strictEqual(pool.name, 'VSEng-MicroBuildVSStable', `${pipelinePath}:${objectPath} must use VSStable`);
    assert.strictEqual(pool.image, undefined, `${pipelinePath}:${objectPath} must not pin a Windows image`);
  }

  assert.strictEqual(linuxPools.length, 12, 'all 12 registered Linux pool blocks must remain present');
  for (const { objectPath, pool } of linuxPools) {
    assert.strictEqual(pool.name, 'AzurePipelines-EO', `${pipelinePath}:${objectPath} must retain the Linux pool`);
    assert.strictEqual(pool.image, '1ESPT-Ubuntu22.04', `${pipelinePath}:${objectPath} must retain the Linux image`);
  }

  const pipelineText = read(pipelinePath);
  assert.doesNotMatch(pipelineText, /VSEngSS-MicroBuild2022-1ES/);
  assert.doesNotMatch(pipelineText, /server2022-microbuildVS2022-1es/);

  const registeredPipeline = parseYaml(pipelinePath);
  const registeredInvocations = collectTemplateInvocations(registeredPipeline).filter(
    ({ template }) => template === '/.config/templates/vscode-e2e-cli-run-suite.yml@self'
  );
  assert.strictEqual(registeredInvocations.length, 23, 'registered pipeline must retain all 23 vscode-test CLI suite invocations');
  for (const { objectPath, parameters } of registeredInvocations) {
    assert.ok(
      parameters.platform === 'windows' || parameters.platform === 'linux',
      `${objectPath} must declare a supported execution platform`
    );
    if (parameters.platform === 'windows') {
      assert.strictEqual(parameters.pool?.name, 'VSEng-MicroBuildVSStable', `${objectPath} must bind Windows execution to VSStable`);
      assert.strictEqual(parameters.pool?.os, 'windows', `${objectPath} must retain the Windows pool OS`);
      assert.strictEqual(parameters.pool?.image, undefined, `${objectPath} must not pin a Windows image`);
    } else {
      assert.strictEqual(parameters.pool?.name, 'AzurePipelines-EO', `${objectPath} must bind Linux execution to the Linux pool`);
      assert.strictEqual(parameters.pool?.os, 'linux', `${objectPath} must retain the Linux pool OS`);
      assert.strictEqual(parameters.pool?.image, '1ESPT-Ubuntu22.04', `${objectPath} must retain the Linux image`);
    }
  }
}

function testFullRollupNodeProvisioningContract() {
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const gate = getConsumerDirectJob(consumer, 'verify_both_os_full_rollup');
  const useNodeIndex = gate.steps.findIndex((step) => step.task === 'UseNode@1');
  const nodeVersionIndex = gate.steps.findIndex((step) => step.displayName === 'Print full rollup Node.js version');
  const validationIndex = gate.steps.findIndex((step) => step.displayName === 'Enforce twenty-three-suite both-OS full rollup gate');

  assert.ok(useNodeIndex >= 0, 'full rollup must explicitly provision Node.js');
  assert.strictEqual(gate.steps[useNodeIndex].inputs.version, '22.x');
  assert.ok(nodeVersionIndex > useNodeIndex, 'full rollup must print the provisioned Node.js version');
  assert.strictEqual(gate.steps[nodeVersionIndex].pwsh, 'node --version');
  assert.ok(validationIndex > nodeVersionIndex, 'full rollup must provision and print Node.js before running validators');
}

function collectExplicitPools(value, pipelinePath, objectPath = '$') {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => collectExplicitPools(entry, pipelinePath, `${objectPath}[${index}]`));
  }
  if (!value || typeof value !== 'object') {
    return [];
  }

  const pools = [];
  if (typeof value.name === 'string' && typeof value.os === 'string') {
    pools.push({ pipelinePath, objectPath, pool: value });
  }
  for (const [key, entry] of Object.entries(value)) {
    pools.push(...collectExplicitPools(entry, pipelinePath, `${objectPath}.${key}`));
  }
  return pools;
}

function collectTemplateInvocations(value, objectPath = '$') {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => collectTemplateInvocations(entry, `${objectPath}[${index}]`));
  }
  if (!value || typeof value !== 'object') {
    return [];
  }

  const invocations = [];
  if (typeof value.template === 'string' && value.parameters && typeof value.parameters === 'object') {
    invocations.push({ objectPath, template: value.template, parameters: value.parameters });
  }
  for (const [key, entry] of Object.entries(value)) {
    invocations.push(...collectTemplateInvocations(entry, `${objectPath}.${key}`));
  }
  return invocations;
}

function testDownloadedVSCodeRuntimeCleanupContract() {
  const runSuitesTemplate = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const runSuites = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  const consumerEntry = read('.config/vscode-e2e-cli.1es.yml');
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const cleanupScriptPath = path.join(__dirname, 'remove-downloaded-vscode-runtime.js');
  const cleanupScript = fs.readFileSync(cleanupScriptPath, 'utf8');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-runtime-cleanup-'));

  try {
    const runtimeRoot = path.join(tempRoot, '.vscode-test');
    const missingRoot = path.join(tempRoot, 'missing-runtime-root');
    const downloadedX64Runtime = path.join(runtimeRoot, 'vscode-win32-x64-archive-1.141.0');
    const downloadedArm64Runtime = path.join(runtimeRoot, 'vscode-win32-arm64-archive-1.142.3');
    const preservedResults = path.join(runtimeRoot, 'results');
    const preservedEvidence = path.join(runtimeRoot, 'evidence');
    const preservedNestedRuntime = path.join(preservedEvidence, 'vscode-win32-x64-archive-9.9.9');
    const preservedLookalikes = [
      path.join(runtimeRoot, 'vscode-win32-x64-archive-current'),
      path.join(runtimeRoot, 'vscode-win32-arm64-archive-1.141.0-preview'),
      path.join(runtimeRoot, 'vscode-win32-ia32-archive-1.141.0'),
      path.join(runtimeRoot, 'vscode-linux-x64-archive-1.141.0'),
    ];
    const preservedMatchingFile = path.join(runtimeRoot, 'vscode-win32-x64-archive-7.8.9');

    fs.mkdirSync(downloadedX64Runtime, { recursive: true });
    fs.mkdirSync(downloadedArm64Runtime, { recursive: true });
    fs.mkdirSync(preservedResults, { recursive: true });
    fs.mkdirSync(preservedNestedRuntime, { recursive: true });
    for (const preservedLookalike of preservedLookalikes) {
      fs.mkdirSync(preservedLookalike, { recursive: true });
    }
    fs.writeFileSync(preservedMatchingFile, 'not a directory\n');

    const missingOutput = execFileSync(process.execPath, [cleanupScriptPath, missingRoot], { encoding: 'utf8' });
    assert.strictEqual(missingOutput, '');
    assert.throws(
      () => execFileSync(process.execPath, [cleanupScriptPath, runtimeRoot], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
      /Refusing to remove unexpected downloaded VS Code runtime entry/
    );
    fs.rmSync(preservedMatchingFile);
    execFileSync(process.execPath, [cleanupScriptPath, runtimeRoot], { encoding: 'utf8' });
    assert.ok(!fs.existsSync(downloadedX64Runtime));
    assert.ok(!fs.existsSync(downloadedArm64Runtime));
    for (const preservedPath of [preservedResults, preservedEvidence, preservedNestedRuntime, ...preservedLookalikes]) {
      assert.ok(fs.existsSync(preservedPath), `cleanup must preserve ${preservedPath}`);
    }

    const cliRuntime = path.join(runtimeRoot, 'vscode-win32-x64-archive-2.3.4');
    fs.mkdirSync(cliRuntime);
    const cliOutput = execFileSync(process.execPath, [cleanupScriptPath, runtimeRoot], { encoding: 'utf8' });
    assert.match(cliOutput, /Removed downloaded VS Code runtime:/);
    assert.ok(!fs.existsSync(cliRuntime));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  assert.match(cleanupScript, /removePathWithRetry/);
  assert.match(cleanupScript, /Downloaded VS Code runtime cleanup left matching entries/);
  assert.match(cleanupScript, /path\.dirname\(runtimeDirectory\) !== resolvedRoot/);

  const windowsCondition = "${{ if eq(parameters.platform, 'windows') }}";
  const cleanupDisplayName = 'Remove downloaded VS Code runtime before Component Governance';
  const expectedCleanupScript =
    'node "$(Build.SourcesDirectory)\\apps\\vs-code-designer\\scripts\\remove-downloaded-vscode-runtime.js" "$(Build.SourcesDirectory)\\apps\\vs-code-designer\\.vscode-test"';
  const templates = [
    {
      name: 'registered suite',
      text: runSuitesTemplate,
      parsed: runSuites,
      stagingDisplayName: 'Stage vscode-test CLI results (${{ parameters.suiteId }})',
    },
  ];

  for (const template of templates) {
    const suiteSteps = template.parsed.jobs[0].steps;
    const stagingIndex = suiteSteps.findIndex((step) => step.displayName === template.stagingDisplayName);
    const cleanupContainerIndex = suiteSteps.findIndex((step) =>
      step[windowsCondition]?.some((conditionalStep) => conditionalStep.displayName === cleanupDisplayName)
    );
    assert.ok(stagingIndex >= 0, `${template.name} template must stage vscode-test CLI results`);
    assert.strictEqual(
      cleanupContainerIndex,
      stagingIndex + 1,
      `${template.name} Windows runtime cleanup must immediately follow result staging`
    );

    const cleanupSteps = suiteSteps[cleanupContainerIndex][windowsCondition];
    assert.strictEqual(cleanupSteps.length, 1, `${template.name} Windows conditional must contain exactly one runtime cleanup step`);
    const cleanupStep = cleanupSteps[0];
    assert.strictEqual(cleanupStep.displayName, cleanupDisplayName);
    assert.strictEqual(cleanupStep.condition, 'always()');
    assert.strictEqual(cleanupStep.script, expectedCleanupScript);
    assert.match(template.text, /\$\{\{ if eq\(parameters\.platform, 'windows'\) \}\}:/);
  }

  assert.strictEqual(
    consumer.extends.parameters.sdl.componentgovernance,
    undefined,
    'registered consumer Component Governance ignoreDirectories must not bypass runtime cleanup'
  );
  assert.doesNotMatch(consumerEntry, /componentgovernance[\s\S]*ignoreDirectories/);
}

function testE2eDependencyInstallRetryContract() {
  const setupSource = read('.azure-pipelines/templates/vscode-e2e-cli-setup.yml');
  const setup = parseYaml('.azure-pipelines/templates/vscode-e2e-cli-setup.yml');
  assert.doesNotMatch(JSON.stringify(setup), /pnpm config set --global fetchTimeout/);
  assert.match(setupSource, /displayName: Configure CFS NuGet registry/);
  assert.match(setupSource, /task: NuGetAuthenticate@1/);
  assert.match(setupSource, /libs\/data-mapper-v3\/NuGet\.config/);
  assert.match(setupSource, /nuget\/v3\/index\.json/);
  assert.doesNotMatch(setupSource, /nuget\.org/);
  const installSteps = setup.steps.filter((step) => step.displayName === 'Install dependencies with pnpm');
  assert.strictEqual(installSteps.length, 1, 'E2E setup must have one unambiguous pnpm dependency install step');
  const install = installSteps[0];
  assert.strictEqual(install.script, 'pnpm install --frozen-lockfile --strict-peer-dependencies --recursive');
  assert.strictEqual(install.retryCountOnTaskFailure, 2, 'Transient feed failures get two bounded whole-install retries');
  assert.ok(install.continueOnError === undefined || install.continueOnError === false, 'Install failures must remain fatal');
  assert.strictEqual(install.timeoutInMinutes, undefined, 'The containing job remains the install retry time limit');
  assert.strictEqual(install.env?.NPM_CONFIG_USERCONFIG, '$(npmrcFile)');
  assert.strictEqual(install.env?.PNPM_CONFIG_FETCH_TIMEOUT, '300000');
  const fetchTimeoutOwners = setup.steps.filter((step) => step.env?.PNPM_CONFIG_FETCH_TIMEOUT !== undefined);
  assert.deepStrictEqual(
    fetchTimeoutOwners.map((step) => step.displayName),
    ['Install dependencies with pnpm'],
    'The process-scoped fetch timeout must apply only to the dependency install'
  );
}

function testAzureToolsWrapperContract() {
  const buildEntry = read('.config/1esmain.yml');
  const registeredBuildEntry = read('.azure-pipelines/1esmain.yml');
  const releaseEntry = read('.config/release.yml');
  const readme = read('.config/README.md');
  const rootPackage = JSON.parse(read('package.json'));
  const workspace = read('pnpm-workspace.yaml');
  const gitignore = read('.gitignore');
  const nvmrc = read('.nvmrc').trim();
  const pipelineScript = read('scripts/vscode-ado-pipeline-script.js');
  const prepareScript = read('scripts/prepare-vscode-ado-build.js');
  const stageScript = read('scripts/stage-vscode-e2e-build-artifact.js');

  assertRootNpmrcIsNotTrackedSource();
  assert.match(gitignore, /^\/\.npmrc$/m);
  assert.strictEqual(nvmrc, '22.13.0');
  assert.strictEqual(rootPackage.packageManager, 'pnpm@11.3.0');
  assert.strictEqual(rootPackage.engines.node, '>=22.13.0');
  assert.strictEqual(rootPackage.engines.pnpm, '>=11.3.0');
  assert.strictEqual(rootPackage.scripts.lint, 'node scripts/vscode-ado-pipeline-script.js lint');
  assert.strictEqual(rootPackage.scripts.build, 'node scripts/vscode-ado-pipeline-script.js build');
  assert.strictEqual(rootPackage.scripts.package, 'node scripts/vscode-ado-pipeline-script.js package');
  assert.strictEqual(rootPackage.scripts.test, 'node scripts/vscode-ado-pipeline-script.js test');
  assert.strictEqual(rootPackage.scripts['build:all'], 'turbo run build');
  assert.ok(!rootPackage.pnpm, 'pnpm overrides must live in pnpm-workspace.yaml for pnpm 11');
  assert.match(workspace, /^autoInstallPeers: true$/m);
  assert.match(workspace, /^resolutionMode: highest$/m);
  assert.match(workspace, /^ignoreWorkspaceRootCheck: true$/m);
  assert.match(workspace, /^strictPeerDependencies: true$/m);
  assert.match(workspace, /^onlyBuiltDependencies:$/m);
  assert.match(workspace, /^allowBuilds:$/m);
  assert.match(workspace, /^\s+'@biomejs\/biome': true$/m);
  assert.match(workspace, /^\s+esbuild: true$/m);
  assert.match(workspace, /^\s+keytar: true$/m);
  assert.doesNotMatch(workspace, /set this to true or false/);
  assert.match(workspace, /overrides:/);
  assert.match(workspace, /'@azure\/core-client': 1\.10\.0/);

  assert.notStrictEqual(registeredBuildEntry, buildEntry, 'canonical producer entry must remain unchanged during the temporary trial');

  assert.match(buildEntry, /template: azdo-pipelines\/1es-mb-main\.yml@azExtTemplates/);
  assert.match(buildEntry, /ref: azext-pt\/v1/);
  assert.match(buildEntry, /packageManager: pnpm/);
  assert.match(buildEntry, /feedBaseUrl: \$\{\{ variables\.feedBaseUrl \}\}/);
  assert.match(buildEntry, /additionalSetupSteps:/);
  assert.match(buildEntry, /LA_VSCODE_ADO_PIPELINE\]true/);
  assert.match(buildEntry, /LA_VSCODE_ADO_PIPELINE: 'true'/);
  assert.doesNotMatch(buildEntry, /LA_VSCODE_ADO_PIPELINE: true/);
  assert.doesNotMatch(buildEntry, /variable=NODE_OPTIONS\]--max-old-space-size=6144/);
  assert.match(buildEntry, /variable=NPM_CONFIG_USERCONFIG/);
  assert.match(buildEntry, /\$npmrcFile = '\$\(npmrcFile\)'/);
  assert.match(buildEntry, /IsPathRooted\(\$npmrcFile\)/);
  assert.match(buildEntry, /Join-Path '\$\(Build\.SourcesDirectory\)' \$npmrcFile/);
  assert.match(buildEntry, /Resolved npmrcFile does not exist/);
  assert.match(buildEntry, /node scripts\/prepare-vscode-ado-build\.js/);
  assert.doesNotMatch(buildEntry, /azureToolsTemplatesRef/);
  assert.doesNotMatch(buildEntry, /packageManagerInstallArgs/);
  assert.doesNotMatch(buildEntry, /preSetupSteps/);
  assert.doesNotMatch(buildEntry, /lintSteps/);
  assert.doesNotMatch(buildEntry, /buildSteps/);
  assert.doesNotMatch(buildEntry, /packageSteps/);
  assert.doesNotMatch(buildEntry, /testSteps/);
  assert.doesNotMatch(buildEntry, /additionalStages/);
  assert.doesNotMatch(buildEntry, /git checkout/);
  assert.doesNotMatch(buildEntry, /publishVersion/);
  assert.doesNotMatch(buildEntry, /prepare-v2-release-signed-files/);
  assert.doesNotMatch(buildEntry, /SignExtension\.signproj/);
  assert.match(registeredBuildEntry, /template: azdo-pipelines\/1es-mb-main\.yml@azExtTemplates/);
  assert.match(registeredBuildEntry, /ref: azext-pt\/v1/);
  assert.match(registeredBuildEntry, /packageManager: pnpm/);
  assert.match(registeredBuildEntry, /variable=NODE_OPTIONS\]--max-old-space-size=6144/);
  assert.doesNotMatch(registeredBuildEntry, /MicroBuild\.1ES\.Official/);
  assert.doesNotMatch(registeredBuildEntry, /publishVersion/);
  assert.doesNotMatch(registeredBuildEntry, /enableVscodeE2E/);

  assert.match(releaseEntry, /ref: azext-pt\/v1/);
  assert.match(releaseEntry, /template: azdo-pipelines\/1es-mb-release-extension\.yml@azExtTemplates/);
  assert.match(releaseEntry, /dryRun: true/);
  assert.match(releaseEntry, /artifactName: Build Root/);
  assert.match(releaseEntry, /releaseApprovalEnvironment: \$\{\{ parameters\.releaseApprovalEnvironment \}\}/);
  assert.match(releaseEntry, /values:\s*\n\s*- VSCodeDeployLAUX/);
  assert.doesNotMatch(releaseEntry, /azureToolsTemplatesRef/);
  assert.doesNotMatch(releaseEntry, /pipelineID:/);
  assert.doesNotMatch(releaseEntry, /runID:/);
  assert.doesNotMatch(releaseEntry, /prePublishSteps/);

  assert.match(pipelineScript, /LA_VSCODE_ADO_PIPELINE === 'true'/);
  assert.match(pipelineScript, /const forwardedArgs = process\.argv\.slice\(3\)/);
  assert.match(pipelineScript, /pnpm.*run.*build:extension/s);
  assert.match(pipelineScript, /build:extension', \.\.\.forwardedArgs/);
  assert.match(pipelineScript, /test:e2e-cli:compile/);
  assert.match(pipelineScript, /pnpm.*exec.*turbo.*run.*build/s);
  assert.match(pipelineScript, /'build', \.\.\.forwardedArgs/);
  assert.match(pipelineScript, /test:e2e-cli:unit/);
  assert.match(pipelineScript, /'run', 'test:extension-unit', \.\.\.forwardedArgs/);
  assert.doesNotMatch(pipelineScript, /'--dir', 'apps\/vs-code-designer', 'run', 'test:extension-unit'/);
  assert.match(pipelineScript, /stage-vscode-e2e-build-artifact\.js/);
  const packageBuild = pipelineScript.indexOf("run(['--dir', 'apps/vs-code-designer', 'run', 'build:e2e-cli:extension-staging'])");
  const packageStage = pipelineScript.indexOf("execFileSync(process.execPath, ['scripts/stage-vscode-e2e-build-artifact.js']");
  assert.ok(
    packageBuild > pipelineScript.indexOf("run(['run', 'vscode:designer:pack'"),
    'VSIX must be packaged before the E2E dist is rebuilt'
  );
  assert.ok(packageStage > packageBuild, 'The staged E2E artifact must use the E2E-specific extension entrypoint');
  assert.match(pipelineScript, /resolvePackageManagerInvocation/);
  assert.match(pipelineScript, /npm_execpath/);
  assert.doesNotMatch(pipelineScript, /__pnpm-version/);
  assert.match(prepareScript, /LA_VSCODE_ADO_PIPELINE !== 'true'/);
  assert.match(prepareScript, /AI_KEY must be set/);
  assert.ok(prepareScript.includes('/^\\$\\([^)]+\\)$/'));
  assert.match(prepareScript, /setInGitHubBuild/);
  assert.match(stageScript, /LA_VSCODE_ADO_PIPELINE !== 'true'/);
  assert.match(stageScript, /BUILD_ARTIFACTSTAGINGDIRECTORY/);
  assert.match(stageScript, /build', 'Root', 'vscode-e2e'/);
  assert.match(stageScript, /apps', 'vs-code-designer', 'e2e-dist'/);
  assert.match(stageScript, /fs\.cpSync\(e2eDistRoot, path\.join\(payloadExtensionRoot, 'dist'\)/);
  assert.match(stageScript, /--artifact-name',\s*'vscode-e2e-build'/);
  assert.match(stageScript, /BUILD_SOURCEVERSION/);
  assert.match(stageScript, /createWorkspace\.test\.js/);
  assert.match(stageScript, /createReadStream/);
  assert.doesNotMatch(stageScript, /readFileSync\(artifactPath\)/);

  assert.match(readme, /azext-pt\/v1/);
  assert.match(readme, /Resource Groups #1447, Docker #334\/#364\/#365/);
  assert.match(readme, /MicroBuild\.1ES\.Unofficial\.yml@1esPipelines/);
  assert.match(readme, /templateContext\.type: validationJob/);
  assert.match(readme, /ordinary 1ES jobs so their outputs go through normal artifact-publication policy/);
  assert.match(readme, /Unofficial\/no-deployment routing is distinct from artifact security classification/);
  assert.match(readme, /test-only, non-release execution path/);
  assert.match(readme, /does not set an explicit `networkIsolationPolicy` override/);
  assert.match(readme, /unofficial wrapper is not an NI-disabled path/);
  assert.match(readme, /centrally required controls/);
  assert.match(readme, /actual connector connectivity/);
  assert.match(readme, /tracked root `\.npmrc` is intentionally absent/);
  assert.match(readme, /`NPM_CONFIG_USERCONFIG` to the absolute authenticated npmrc path/);
  assert.match(readme, /temporary `\.azure-pipelines\/1esmain\.yml` sets `NODE_OPTIONS=--max-old-space-size=6144`/);
  assert.match(readme, /canonical `\.config\/1esmain\.yml` remains unchanged/);
  assert.match(readme, /canonical entry candidate for the registered build definition/);
  assert.match(readme, /entry candidate for the registered release definition/);
  assert.match(readme, /self-contained E2E entry used by the registered E2E definition/);
  assert.match(readme, /fixed `LogicAppsVSCode-E2E-SignIn` service connection/);
  assert.match(readme, /approved `LogicAppsVSCode-E2E-Fixtures` resource group/);
  assert.match(readme, /intended `VSCodeDeployLAUX` environment/);
  assert.match(
    readme,
    /first copy any validated candidate changes from the temporary `\.azure-pipelines\/1esmain\.yml` back into `\.config\/1esmain\.yml`, then restore `\.azure-pipelines\/1esmain\.yml` exactly from the current upstream `origin\/main` version/
  );
  assert.match(readme, /Native `pnpm run build` is not a clean type-check signal yet/);
  assert.match(readme, /tsc` exited 2 with 32 errors in unchanged source\/test files outside this migration diff/);
  assert.match(readme, /duplicate `@azure\/core-client` service-client types/);
  assert.match(readme, /pre-cutover baseline blocker/);
  assert.match(readme, /artifact-publication authorization/);
  assert.doesNotMatch(readme, /validationJob upload allowlist/);
  assert.match(readme, /not a network-policy fix or unlimited-egress guarantee/);
  assert.match(readme, /dryRun: true/);
  assert.match(readme, /current `azext-pt\/v1` source notes that `jobs\.job` cannot enforce the environment binding/);
  assert.doesNotMatch(readme, /Publish a supported AzureTools revision/);
  assert.doesNotMatch(readme, /custom hook contract/);
}

function assertRootNpmrcIsNotTrackedSource(exec = execFileSync) {
  const runGit = (args) => exec('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  const trackedNpmrc = runGit(['ls-files', '--', '.npmrc']);
  if (!trackedNpmrc) {
    return;
  }

  const npmrcStatus = runGit(['status', '--porcelain=v1', '--', '.npmrc']);
  const deletedFromSource = npmrcStatus
    .split(/\r?\n/)
    .filter(Boolean)
    .some((line) => line.endsWith('.npmrc') && line.slice(0, 2).includes('D'));

  assert.ok(
    deletedFromSource,
    'root .npmrc must be removed from tracked source; generated authenticated runtime .npmrc is allowed only when untracked'
  );
}

function testRootNpmrcSourceGuardAllowsGeneratedRuntimeFile() {
  const generatedRuntimeNpmrc = (command, args) => {
    assert.strictEqual(command, 'git');
    if (args[0] === 'ls-files') {
      return '';
    }
    if (args[0] === 'status') {
      return '?? .npmrc\n';
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };

  const locallyDeletedTrackedNpmrc = (command, args) => {
    assert.strictEqual(command, 'git');
    if (args[0] === 'ls-files') {
      return '.npmrc\n';
    }
    if (args[0] === 'status') {
      return ' D .npmrc\n';
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };

  const checkedInNpmrc = (command, args) => {
    assert.strictEqual(command, 'git');
    if (args[0] === 'ls-files') {
      return '.npmrc\n';
    }
    if (args[0] === 'status') {
      return '';
    }
    throw new Error(`Unexpected git args: ${args.join(' ')}`);
  };

  assert.doesNotThrow(() => assertRootNpmrcIsNotTrackedSource(generatedRuntimeNpmrc));
  assert.doesNotThrow(() => assertRootNpmrcIsNotTrackedSource(locallyDeletedTrackedNpmrc));
  assert.throws(() => assertRootNpmrcIsNotTrackedSource(checkedInNpmrc), /root \.npmrc must be removed from tracked source/);
}

function testLocalAzureToolsWrapperContractIfAvailable() {
  const azureToolsRoot = process.env.AZURETOOLS_CONTRACT_ROOT;
  if (!azureToolsRoot) {
    return;
  }

  const mainWrapper = fs.readFileSync(path.join(azureToolsRoot, 'azdo-pipelines', '1es-mb-main.yml'), 'utf8');
  const releaseWrapper = fs.readFileSync(path.join(azureToolsRoot, 'azdo-pipelines', '1es-mb-release-extension.yml'), 'utf8');
  const stageArtifacts = fs.readFileSync(path.join(azureToolsRoot, 'azdo-pipelines', 'templates', 'stage-artifacts.yml'), 'utf8');
  const setup = fs.readFileSync(path.join(azureToolsRoot, 'azdo-pipelines', 'templates', 'setup.yml'), 'utf8');
  const writeNpmrcAuth = fs.readFileSync(path.join(azureToolsRoot, 'azdo-pipelines', 'templates', 'write-npmrc-auth.yml'), 'utf8');

  assert.match(mainWrapper, /- name: jobs[\s\S]*default:\s*\n\s+- name: Root\s*\n\s+working_directory: \./);
  assert.match(mainWrapper, /- name: packageManager[\s\S]*values:[\s\S]*- npm[\s\S]*- pnpm/);
  assert.match(mainWrapper, /- name: feedBaseUrl[\s\S]*type: string/);
  assert.match(mainWrapper, /- name: additionalSetupSteps[\s\S]*type: stepList/);
  assert.match(mainWrapper, /packageManager: \$\{\{ parameters\.packageManager \}\}/);
  assert.match(mainWrapper, /feedBaseUrl: \$\{\{ parameters\.feedBaseUrl \}\}/);
  assert.doesNotMatch(mainWrapper, /preSetupSteps/);
  assert.doesNotMatch(mainWrapper, /packageManagerInstallArgs/);
  assert.doesNotMatch(mainWrapper, /lintSteps/);
  assert.doesNotMatch(mainWrapper, /buildSteps/);
  assert.doesNotMatch(mainWrapper, /packageSteps/);
  assert.doesNotMatch(mainWrapper, /testSteps/);
  assert.doesNotMatch(mainWrapper, /additionalStages/);
  assert.match(setup, /\.nvmrc file not found/);
  assert.match(setup, /\$\(packageManager\) ci/);
  assert.match(setup, /write-npmrc-auth\.yml/);
  assert.match(writeNpmrcAuth, /Using checked-in \.npmrc at repo root/);
  assert.match(writeNpmrcAuth, /elseif \(-not \[string\]::IsNullOrWhiteSpace\(\$feedBaseUrl\)\)/);
  assert.match(writeNpmrcAuth, /Set-Content -Path \$workingNpmrc/);
  assert.match(writeNpmrcAuth, /task\.setvariable variable=npmrcFile/);

  assert.match(releaseWrapper, /- name: releaseApprovalEnvironment[\s\S]*default: ""/);
  assert.match(releaseWrapper, /TODO: not working/);
  assert.doesNotMatch(releaseWrapper, /prePublishSteps/);
  assert.match(releaseWrapper, /templateContext:[\s\S]*type: releaseJob[\s\S]*isProduction: true/);
  assert.match(releaseWrapper, /artifactName: "\$\{\{ parameters\.artifactName \}\}"/);
  assert.doesNotMatch(releaseWrapper, /pipelineID/);
  assert.doesNotMatch(releaseWrapper, /runID/);
  assert.match(stageArtifacts, /TargetFolder: \$\(Build\.ArtifactStagingDirectory\)\/build\/\$\(artifact_name\)/);
  assert.doesNotMatch(stageArtifacts, /CleanTargetFolder/);
  assert.match(stageArtifacts, /\*\*\/\*\.tar\.gz/);
  assert.match(stageArtifacts, /\*\*\/\*\.extension\.manifest/);
  assert.match(stageArtifacts, /\*\*\/\*\.extension\.signature\.p7s/);
}

function testAdoUnitLifecycleControlContract() {
  const pipeline = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const template = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  const packageManifest = JSON.parse(read('apps/vs-code-designer/package.json'));
  const unitSuite = SUITE_REGISTRY.unitTests;
  assert.deepStrictEqual(unitSuite.consumerControlScripts, {
    linux: 'test:e2e-lifecycle-unit-linux',
    win32: 'test:e2e-lifecycle-unit-windows',
  });
  assert.strictEqual(packageManifest.scripts['test:e2e-lifecycle-unit-linux'], 'pnpm run test:e2e-lifecycle-focused');
  assert.strictEqual(
    packageManifest.scripts['test:e2e-lifecycle-unit-windows'],
    'pnpm run test:e2e-lifecycle-focused && pnpm run test:e2e-lifecycle-windows'
  );
  const unitBranch = template.jobs[0].steps.find((step) => Object.hasOwn(step, "${{ if eq(parameters.suiteId, 'unitTests') }}"));
  assert.ok(unitBranch);
  const contractStep = unitBranch["${{ if eq(parameters.suiteId, 'unitTests') }}"][0];
  assert.strictEqual(contractStep.displayName, 'Run registered focused lifecycle controls on consumer OS');
  assert.strictEqual((contractStep.pwsh.match(/'test:e2e-lifecycle-unit-linux'/g) ?? []).length, 1);
  assert.strictEqual((contractStep.pwsh.match(/'test:e2e-lifecycle-unit-windows'/g) ?? []).length, 1);
  assert.strictEqual((contractStep.pwsh.match(/run \$contractScript/g) ?? []).length, 1);
  const assertOsPredicate = (script) =>
    assert.match(
      script,
      /\$contractScript = if \('\$\{\{ parameters\.platform \}\}' -eq 'windows'\) \{\s*'test:e2e-lifecycle-unit-windows'\s*\} else \{\s*'test:e2e-lifecycle-unit-linux'\s*\}/
    );
  assertOsPredicate(contractStep.pwsh);
  assert.throws(() => assertOsPredicate(contractStep.pwsh.replace("-eq 'windows'", "-eq 'linux'")));
  assert.ok(!contractStep.pwsh.includes('test:e2e-cli:unit'));
  const unitConsumers = collectTemplateInvocations(pipeline)
    .filter((entry) => entry.template === '/.config/templates/vscode-e2e-cli-run-suite.yml@self')
    .filter((entry) => entry.parameters.suiteId === 'unitTests');
  assert.deepStrictEqual(unitConsumers.map((entry) => entry.parameters.platform).sort(), ['linux', 'windows']);
  const artifactTemplate = read('.azure-pipelines/templates/vscode-e2e-cli-build-artifacts.yml');
  assert.strictEqual((artifactTemplate.match(/run build:ui/g) ?? []).length, 1);
  assert.strictEqual((artifactTemplate.match(/apps\/vs-code-designer\/out\/test\/run-e2e\.js/g) ?? []).length, 1);
  assert.ok(packageManifest.scripts['test:e2e-cli:build'].endsWith('pnpm run test:e2e-cli:unit'));
}

function stageLifecycleObserverFixture(root, omitted = new Set()) {
  const scriptsRoot = path.join(root, 'scripts');
  const canonicalRoot = fs.realpathSync(root);
  assert.ok(isOutsideRoot(repoRoot, canonicalRoot), 'Fixture must remain outside the repository');
  stageLifecycleObserverFiles({ sourceRoot: __dirname, targetRoot: scriptsRoot, omitted });
  return scriptsRoot;
}

function stagePipelineFixtureScripts(scriptsRoot, files) {
  for (const file of new Set([...files, 'prepare-e2e-extension-dependencies.js'])) {
    fs.copyFileSync(path.join(__dirname, file), path.join(scriptsRoot, file));
  }
  stageLifecycleObserverFiles({ sourceRoot: __dirname, targetRoot: scriptsRoot });
}

function loadStagedLifecycleObserver(scriptsRoot) {
  const observer = path.join(scriptsRoot, 'vscode-lifecycle-observer.js');
  return spawnSync(process.execPath, ['-e', `require(${JSON.stringify(observer)});`], {
    cwd: path.dirname(scriptsRoot),
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

function testLifecycleObserverFixtureModuleLoadContract() {
  const positiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-observer-load-positive-'));
  const negativeRoots = [];
  try {
    const positiveScripts = stageLifecycleObserverFixture(positiveRoot);
    assert.deepStrictEqual(fs.readdirSync(positiveScripts).sort(), [...LIFECYCLE_OBSERVER_FIXTURE_FILES].sort());
    const positive = loadStagedLifecycleObserver(positiveScripts);
    assert.equal(positive.status, 0, `${positive.stdout}\n${positive.stderr}`);

    for (const omitted of LIFECYCLE_OBSERVER_FIXTURE_FILES) {
      const negativeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-observer-load-negative-'));
      negativeRoots.push(negativeRoot);
      const negative = loadStagedLifecycleObserver(stageLifecycleObserverFixture(negativeRoot, new Set([omitted])));
      assert.notEqual(negative.status, 0, `Omitting ${omitted} must fail module loading`);
      assert.match(`${negative.stdout}\n${negative.stderr}`, /MODULE_NOT_FOUND/);
    }

    const runE2eSource = read('apps/vs-code-designer/src/test/ui/run-e2e.ts');
    assert.match(runE2eSource, /require\(path\.join\(projectDir, 'scripts', 'vscode-lifecycle-fixture-files\.js'\)\)/);
    assert.match(runE2eSource, /stageLifecycleObserverFiles\(\{ sourceRoot: path\.join\(projectDir, 'scripts'\), targetRoot: target \}\)/);
    assert.doesNotMatch(runE2eSource, /copyFileSync\(path\.join\(projectDir, 'scripts', 'vscode-lifecycle-observer\.js'/);

    assert.equal(isOutsideRoot('C:\\repo', 'C:\\temp', path.win32), true);
    assert.equal(isOutsideRoot('C:\\repo', 'D:\\temp', path.win32), true, 'Different-drive relative path is absolute and outside');
    assert.equal(isOutsideRoot('C:\\repo', 'C:\\repo', path.win32), false, 'Same root cannot satisfy outside-root isolation');
    assert.equal(isOutsideRoot('C:\\repo', 'C:\\repo\\inside', path.win32), false, 'Inside path cannot satisfy outside-root isolation');
    assert.equal(isOutsideRoot('C:\\repo', 'C:\\parent', path.win32), true);
  } finally {
    fs.rmSync(positiveRoot, { recursive: true, force: true });
    for (const root of negativeRoots) fs.rmSync(root, { recursive: true, force: true });
  }
}

function testStagedDotnetLaunchParityContract() {
  const config = fs.readFileSync(path.join(repoRoot, 'apps', 'vs-code-designer', '.vscode-test.mjs'), 'utf8');
  const cli = fs.readFileSync(path.join(repoRoot, 'apps', 'vs-code-designer', 'scripts', 'run-e2e-cli.js'), 'utf8');
  const extester = fs.readFileSync(path.join(repoRoot, 'apps', 'vs-code-designer', 'src', 'test', 'ui', 'run-e2e.ts'), 'utf8');
  const ado = fs.readFileSync(path.join(repoRoot, '.config', 'templates', 'vscode-e2e-cli-run-suite.yml'), 'utf8');
  const github = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'vscode-e2e.yml'), 'utf8');
  const githubSetup = fs.readFileSync(path.join(repoRoot, '.github', 'actions', 'setup-vscode-e2e-runtime', 'action.yml'), 'utf8');
  const adoSetup = fs.readFileSync(path.join(repoRoot, '.azure-pipelines', 'templates', 'vscode-e2e-cli-setup.yml'), 'utf8');
  assert.match(config, /resolveRuntimeDependenciesRoot/);
  assert.match(cli, /resolveRuntimeDependenciesRoot/);
  assert.match(extester, /resolveRuntimeDependenciesRoot/);
  assert.match(ado, /LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT:/);
  assert.match(ado, /run-e2e-cli\.js/);
  assert.match(github, /src\/test\/ui\/run-e2e\.js|out\/test\/run-e2e\.js/);
  assert.match(github, /scripts\/run-e2e-cli\.js/);
  for (const version of ['6.0.428', '8.0.428', '10.0.405']) {
    assert.ok(adoSetup.includes(version) && githubSetup.includes(version), `CI SDK provisioning is missing ${version}`);
  }
  assert.doesNotMatch(github, /uses: actions\/setup-dotnet@/);
  const jobMatches = [...github.matchAll(/^ {2}([A-Za-z0-9_-]+):\r?$/gm)];
  for (let index = 0; index < jobMatches.length; index++) {
    const block = github.slice(jobMatches[index].index, jobMatches[index + 1]?.index ?? github.length);
    if (/(?:node|pnpm exec node)\s+[^\r\n]*(?:run-e2e(?:-cli)?\.js)/.test(block)) {
      assert.match(block, /uses: \.\/\.github\/actions\/setup-vscode-e2e-runtime/);
    }
  }
  assert.doesNotMatch(`${config}\n${cli}\n${extester}`, /TF_BUILD.*STAGED_DOTNET|STAGED_DOTNET.*TF_BUILD/);
}

function testPipelineFixtureBuildersUseSharedLifecycleStaging() {
  const source = read('apps/vs-code-designer/scripts/pipeline-contract.unit.test.js');
  const sections = [
    source.slice(
      source.lastIndexOf('function testDiagnosticsStagingScriptHandlesDirectSuiteLayout'),
      source.lastIndexOf('function testPrivateTraceabilityConfigurationContract')
    ),
    source.slice(
      source.lastIndexOf('function testAllPlatformLaneEvidenceStagingFixtures'),
      source.lastIndexOf('function testMultiRootBootstrapOnlyStagingContract')
    ),
    source.slice(
      source.lastIndexOf('function testMultiRootBootstrapOnlyStagingContract'),
      source.lastIndexOf('function testRegenerationDiagnosticStagingFixtures')
    ),
    source.slice(
      source.lastIndexOf('function testDiagnosticsStagingScriptPreservesEvidenceBeforeFailing'),
      source.lastIndexOf('function writeScreenshotSidecarFixture')
    ),
  ];
  const assertSharedStaging = (section) => {
    assert.equal((section.match(/stagePipelineFixtureScripts\(scriptsRoot,/g) ?? []).length, 1);
    assert.ok(!section.includes('LIFECYCLE_OBSERVER_FIXTURE_FILES'));
    assert.doesNotMatch(section, /copyFileSync\([^)]*vscode-lifecycle-observer\.js/);
  };
  for (const section of sections) {
    assertSharedStaging(section);
    assert.throws(() => assertSharedStaging(section.replace('stagePipelineFixtureScripts', 'stageIncompleteFixtureScripts')));
  }
}

function testConsumerAdmissionContract() {
  const consumerEntry = read('.config/vscode-e2e-cli.1es.yml');
  const runSuitesTemplate = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const cliBuildArtifactsTemplate = read('.azure-pipelines/templates/vscode-e2e-cli-build-artifacts.yml');
  const selectorScript = read('apps/vs-code-designer/scripts/resolve-e2e-cli-suite-selection.js');
  const readme = read('.config/README.md');
  const e2eReadme = read('apps/vs-code-designer/src/test/e2e/README.md');
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const runSuites = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  assert.strictEqual(consumer.extends.template, 'azure-pipelines/MicroBuild.1ES.Unofficial.yml@1esPipelines');
  assert.strictEqual(
    consumer.extends.parameters.sdl.eslint.nodeVersion,
    '24.x',
    'Guardian ESLint must use a Node runtime that satisfies its engine-strict transitive dependencies'
  );
  assert.ok(
    !consumer.parameters.some((parameter) => parameter.name === 'isOfficialBuild'),
    'consumer must not expose an official build toggle'
  );
  assertConsumerPublicParametersAreMinimal(consumer);
  assertConsumerCurrentRunArtifactContract(consumer);
  assertConsumerParameterGuardRejectsMutations(consumer);
  assert.doesNotMatch(consumerEntry, /MicroBuild\.1ES\.Official/);
  assert.doesNotMatch(consumerEntry, /isOfficialBuild/);
  assert.doesNotMatch(consumerEntry, /networkIsolationPolicy/);
  assert.doesNotMatch(runSuitesTemplate, /networkIsolationPolicy/);
  assert.doesNotMatch(consumerEntry, /type:\s*(buildJob|releaseJob|deploymentJob)/);
  assert.doesNotMatch(runSuitesTemplate, /type:\s*(buildJob|releaseJob|deploymentJob)/);
  assert.doesNotMatch(consumerEntry, /^\s*mb:/m);
  assert.doesNotMatch(runSuitesTemplate, /^\s*mb:/m);
  assert.doesNotMatch(consumerEntry, /signing:/);
  assert.doesNotMatch(runSuitesTemplate, /signing:/);
  for (const consumerText of [consumerEntry, runSuitesTemplate]) {
    assert.doesNotMatch(consumerText, /pnpm\s+run\s+build/);
    assert.doesNotMatch(consumerText, /npm\s+run\s+build/);
    assert.doesNotMatch(consumerText, /vscode:designer:pack/);
    assert.doesNotMatch(consumerText, /vsce\s+package/);
    assert.doesNotMatch(consumerText, /1es-mb-release-extension/);
  }

  assertConsumerJobRoutingContract(consumer, runSuites);
  assertConsumerJobRoutingGuardRejectsMutations(consumer, runSuites);
  assertConsumerHasNoNetworkIsolationPolicyOverride(consumer, runSuites);
  assertNetworkIsolationGuardRejectsMutations(consumer, runSuites);
  assert.strictEqual(
    consumerEntry.match(/\/\.azure-pipelines\/templates\/vscode-e2e-cli-setup\.yml@self/g)?.length,
    2,
    'registered pipeline must use the kept setup template for both dependency producers'
  );
  assert.strictEqual(
    consumerEntry.match(/\/\.azure-pipelines\/templates\/vscode-e2e-cli-build-artifacts\.yml@self/g)?.length,
    1,
    'registered pipeline must use the kept build-artifact template exactly once'
  );
  assert.match(cliBuildArtifactsTemplate, /displayName: Build extension and compile @vscode\/test-cli E2E/);
  assertCliBuildExcludesPrepHarness(parseYaml('.azure-pipelines/templates/vscode-e2e-cli-build-artifacts.yml'));
  assert.match(cliBuildArtifactsTemplate, /NODE_OPTIONS: --max-old-space-size=6144/);
  assert.match(cliBuildArtifactsTemplate, /Missing required E2E artifact payload path before archive staging/);
  assert.match(cliBuildArtifactsTemplate, /apps\/vs-code-designer\/out\/test\/e2e\/createWorkspace\.test\.js/);
  assert.match(cliBuildArtifactsTemplate, /apps\/vs-code-designer\/out\/test\/run-e2e\.js/);
  assert.match(cliBuildArtifactsTemplate, /apps\/vs-code-designer\/dist/);
  assert.match(runSuitesTemplate, /--privileged-admission/);
  assert.doesNotMatch(runSuitesTemplate, /download:[\s\S]*\n\s+path:/);
  assert.match(runSuitesTemplate, /name: e2eBuildArtifactName[\s\S]*default: vscode-e2e-build/);
  assert.match(
    runSuitesTemplate,
    /displayName: Download current-run E2E artifact[\s\S]*displayName: Verify current-run E2E artifact admission/
  );
  assertRunSuitesProvisionsTrustedNodeBeforeVerifier(runSuites);
  assert.match(runSuitesTemplate, /\$\(Pipeline\.Workspace\).*e2eBuildArtifactName/);
  assert.doesNotMatch(runSuitesTemplate, /producerPipelineAlias/);
  assert.match(runSuitesTemplate, /artifactName = \[string\]\$manifest\.artifact\.name/);
  assert.match(runSuitesTemplate, /Unexpected logical E2E artifact name/);
  assert.match(runSuitesTemplate, /Capture trusted artifact verifier before source checkout/);
  assert.doesNotMatch(runSuitesTemplate, /Verify producer build completed and trusted/);
  assert.doesNotMatch(runSuitesTemplate, /_apis\/build\/builds/);
  assertRunSuitesBindsDynamicExpectedValuesToVariables(runSuites);
  assert.match(runSuitesTemplate, /Verify exact admitted source checkout/);
  assert.doesNotMatch(runSuitesTemplate, /compiled ExTester dependency-prep harness/);
  assert.match(runSuitesTemplate, /Write admitted E2E artifact identity context/);
  assert.match(runSuitesTemplate, /admission-context-\$\{\{ parameters\.suiteId \}\}\.json/);
  assert.match(runSuitesTemplate, /producerBuildNumber = \[string\]\$manifest\.producer\.buildNumber/);
  assert.doesNotMatch(runSuitesTemplate, /artifactVersion = \[string\]\$manifest\.artifact\.version/);
  assert.match(runSuitesTemplate, /resolvedVSCodeBuild = '\$\(ResolvedVSCodeVersion\)'/);
  assert.match(runSuitesTemplate, /ResolvedVSCodeVersion must be supplied by the shared consumer context job/);
  assert.doesNotMatch(runSuitesTemplate, /Resolve stable VS Code version once/);
  assert.doesNotMatch(runSuitesTemplate, /az account get-access-token/);
  assert.doesNotMatch(runSuitesTemplate, /Copy-Item \(Join-Path \$batchRootParent '\*'\)/);
  assert.doesNotMatch(runSuitesTemplate, /la-e2e-cli-batch/);
  assert.match(runSuitesTemplate, /\$requiredResultFiles = @\(/);
  assert.match(runSuitesTemplate, /\$\{\{ parameters\.suiteId \}\}\.terminal-result\.json/);
  assert.doesNotMatch(runSuitesTemplate, /LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH/);
  assert.doesNotMatch(runSuitesTemplate, /LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH/);
  assert.match(runSuitesTemplate, /Required suite diagnostics were missing after staging available evidence/);
  assert.match(runSuitesTemplate, /artifactName: vscode-e2e-cli-diagnostics-\$\{\{ parameters\.artifactName \}\}/);
  assert.match(
    runSuitesTemplate,
    /targetPath: \$\(Build\.ArtifactStagingDirectory\)\/vscode-e2e-cli\/\$\{\{ parameters\.artifactName \}\}/
  );
  assert.match(
    runSuitesTemplate,
    /--diagnostics-artifact-name "vscode-e2e-cli-diagnostics-\$\{\{ parameters\.artifactName \}\}-attempt-\$\(System\.JobAttempt\)"/
  );
  assert.doesNotMatch(runSuitesTemplate, /artifactName: vscode-e2e-cli-test-results-\$\{\{ parameters\.artifactName \}\}/);
  assert.doesNotMatch(runSuitesTemplate, /artifactName: vscode-e2e-cli-log-\$\{\{ parameters\.artifactName \}\}/);
  assert.doesNotMatch(runSuitesTemplate, /artifactName: vscode-e2e-cli-screenshots-\$\{\{ parameters\.artifactName \}\}/);
  assert.doesNotMatch(runSuitesTemplate, /artifactName: vscode-e2e-cli-generated-workspaces-\$\{\{ parameters\.artifactName \}\}/);
  assert.match(runSuitesTemplate, /Redact-DiagnosticText/);
  assert.doesNotMatch(runSuitesTemplate, /Copy-SanitizedReportDirectory/);
  assert.doesNotMatch(
    runSuitesTemplate,
    /\$\{\{ parameters\.suiteId \}\}\.cleanup-ledger\.json'[\s\S]*Copy-Item/,
    'Private per-suite process cleanup ledgers must not be published'
  );
  assert.match(runSuitesTemplate, /\.vscode-test\/screenshots\/cli\/\$\{\{ parameters\.suiteId \}\}/);
  assert.match(runSuitesTemplate, /\.vscode-test\/generated-workspaces\/\$\{\{ parameters\.suiteId \}\}/);
  assert.match(runSuitesTemplate, /Publish JUnit result/);
  assert.match(runSuitesTemplate, /failTaskOnMissingResultsFile: true/);
  assert.doesNotMatch(runSuitesTemplate, /JUnit placeholders/);
  assert.match(runSuitesTemplate, /scripts\/summarize-e2e-cli-results\.js/);
  assert.match(runSuitesTemplate, /node scripts\/run-e2e-cli\.js "\$\{cli_args\[@\]\}"/);
  assert.match(runSuitesTemplate, /short_profile_parent="\$\(mktemp -d "\/tmp\/la\$\{\{ parameters\.shortName \}\}\.XXXXXX"\)"/);
  assert.match(runSuitesTemplate, /socket_bytes="\$\(printf '%s' "\$socket_probe" \| wc -c\)"/);
  assert.match(runSuitesTemplate, /Short Linux VS Code profile socket path budget exceeded/);
  assert.match(runSuitesTemplate, /useGlobalConfig: false/);
  assert.match(runSuitesTemplate, /visibleAzLogin: false/);
  assert.match(runSuitesTemplate, /az account show --query id --output tsv/);
  assert.match(runSuitesTemplate, /az account show --query tenantId --output tsv/);
  assert.match(runSuitesTemplate, /AzureCLI service connection did not provide WIF tenant metadata/);
  assert.match(runSuitesTemplate, /AzureCLI service connection did not provide subscription and tenant identity/);
  assert.match(runSuitesTemplate, /AzureCLI service connection identity was malformed/);
  assert.match(runSuitesTemplate, /AzureCLI account tenant does not match the service connection tenant/);
  assert.strictEqual(
    runSuitesTemplate.match(/LA_E2E_CLI_DISABLE_UNOWNED_PORT_KILL: '1'/g)?.length,
    2,
    'MSN lifecycle direct runs must disable unowned port killing on both OS-specific AzureCLI paths'
  );
  assert.doesNotMatch(runSuitesTemplate, /name: azureTenantId/);
  assert.doesNotMatch(runSuitesTemplate, /name: azureSubscriptionId/);
  assert.doesNotMatch(runSuitesTemplate, /LA_E2E_CLI_AZURE_TENANT_ID: \$\{\{ parameters\.azureTenantId \}\}/);
  assert.doesNotMatch(runSuitesTemplate, /LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: \$\{\{ parameters\.azureSubscriptionId \}\}/);
  assertNoGuidLiteralsInExplicitPipelineDocs(consumerEntry, runSuitesTemplate, readme, e2eReadme);
  assertGuidGuardRejectsMutations(consumerEntry);
  assert.match(consumerEntry, /resolve_consumer_context/);
  assert.match(consumerEntry, /resolveStableVSCode/);
  assert.match(consumerEntry, /resolvedVSCodeBuild;isOutput=true/);
  assert.match(consumerEntry, /pinnedSourceSha;isOutput=true/);
  assert.match(consumerEntry, /build_current_run_e2e_artifact/);
  assert.match(consumerEntry, /artifactName: vscode-e2e-build/);
  assert.match(consumerEntry, /targetPath: \$\(Build\.ArtifactStagingDirectory\)\/vscode-e2e/);
  assert.match(consumerEntry, /artifactStagingPath: \$\(Build\.ArtifactStagingDirectory\)\/vscode-e2e/);
  assert.doesNotMatch(consumerEntry, /resources\.pipeline\.producer/);
  assert.match(selectorScript, /At least one OS cohort must be selected for the VS Code E2E consumer/);
  assert.match(selectorScript, /normalizeSuiteSelection/);
  assert.match(selectorScript, /Full VS Code E2E consumer rollup requires canonical/);
  assert.match(consumerEntry, /Validate requested suite selectors before build/);
  assert.match(consumerEntry, /resolve-e2e-cli-suite-selection\.js/);
  assert.match(
    consumerEntry,
    /resolvedVSCodeVersion: \$\[ dependencies\.resolve_consumer_context\.outputs\['resolveStableVSCode\.resolvedVSCodeBuild'\] \]/
  );
  assert.match(consumerEntry, /expectedProducerDefinitionId: \$\(System\.DefinitionId\)/);
  assert.match(consumerEntry, /expectedProducerRunId: \$\(Build\.BuildId\)/);
  assert.match(consumerEntry, /verify_both_os_full_rollup/);
  assert.match(consumerEntry, /report_diagnostic_selected_rerun/);
  assert.match(consumerEntry, /protected checks must bind verify_both_os_full_rollup/);
  assert.match(consumerEntry, /Diagnostic selected rerun failed selected suite job/);
  assert.match(consumerEntry, /Enforce twenty-three-suite both-OS full rollup gate/);
  assert.match(consumerEntry, /Suite result is not a successful executed test run/);
  assert.match(consumerEntry, /Suite log does not contain enough positive real Mocha execution evidence/);
  assert.match(consumerEntry, /vscode-e2e-cli-diagnostics-linux-create-workspace-core-matrix/);
  assert.doesNotMatch(consumerEntry, /\$\{\{ dependencies\.linux_prepared_suites\.result \}\}/);
  assert.doesNotMatch(consumerEntry, /\$\{\{ dependencies\.windows_prepared_suites\.result \}\}/);
  assert.doesNotMatch(consumerEntry, /linux_prepared_suites/);
  assert.doesNotMatch(consumerEntry, /windows_prepared_suites/);
  assert.match(consumerEntry, /vscode-e2e-cli-diagnostics-linux-unit-tests/);
  assert.match(consumerEntry, /vscode-e2e-cli-diagnostics-windows-msn-weather-lifecycle/);
  assert.doesNotMatch(consumerEntry, /vscode-e2e-cli-test-results-linux-unit-tests/);
  assert.doesNotMatch(consumerEntry, /vscode-e2e-cli-log-linux-unit-tests/);
  assert.match(consumerEntry, /\$resultRoot = Join-Path \$root 'results'/);
  assert.match(consumerEntry, /\$logRoot = Join-Path \$root 'log'/);
  assert.match(consumerEntry, /admission-context-\$\(\$suite\.suite\)\.json/);
  assert.match(consumerEntry, /producerDefinitionId/);
  assert.match(consumerEntry, /sourceSHA/);
  assert.match(consumerEntry, /artifactSHA256/);
  assert.match(consumerEntry, /resolvedVSCodeBuild/);
}

function assertConsumerPublicParametersAreMinimal(consumer) {
  assert.deepStrictEqual(
    consumer.parameters.map((parameter) => parameter.name),
    ['diagnosticOnly', 'runLinux', 'runWindows', 'linuxSuites', 'windowsSuites'],
    'consumer Run pipeline surface must expose only genuine OS/suite selectors'
  );
}

function testSelectorResolutionScriptBehavior() {
  const scriptPath = path.join(repoRoot, 'apps', 'vs-code-designer', 'scripts', 'resolve-e2e-cli-suite-selection.js');
  const fullResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'false',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'true',
    LA_E2E_CLI_LINUX_SUITES: 'linux',
    LA_E2E_CLI_WINDOWS_SUITES: 'windows',
  });
  assert.strictEqual(fullResult.status, 0, fullResult.output);
  assert.match(fullResult.output, new RegExp(`variable=linuxSelectedSuites;isOutput=true]${SUITE_ALIASES.linux.join(',')}`));
  assert.match(fullResult.output, new RegExp(`variable=windowsSelectedSuites;isOutput=true]${SUITE_ALIASES.windows.join(',')}`));
  assert.match(fullResult.output, /variable=linux_msnWeatherLifecycle;isOutput=true]true/);
  assert.match(fullResult.output, /variable=linux_runAfterPersistenceLifecycle;isOutput=true]true/);
  assert.match(fullResult.output, /variable=windows_createWorkspaceCoreMatrix;isOutput=true]true/);
  assert.match(fullResult.output, /variable=windows_runAfterPersistenceLifecycle;isOutput=true]true/);
  assert.match(fullResult.output, /variable=windows_createWorkspaceBehaviorSmoke;isOutput=true]true/);

  const explicitCanonicalResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'false',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'true',
    LA_E2E_CLI_LINUX_SUITES: SUITE_ALIASES.linux.join(','),
    LA_E2E_CLI_WINDOWS_SUITES: SUITE_ALIASES.windows.join(','),
  });
  assert.strictEqual(explicitCanonicalResult.status, 0, explicitCanonicalResult.output);

  const diagnosticWindowsSmokeResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'false',
    LA_E2E_CLI_RUN_WINDOWS: 'true',
    LA_E2E_CLI_WINDOWS_SUITES: 'createWorkspaceBehaviorSmoke',
  });
  assert.strictEqual(diagnosticWindowsSmokeResult.status, 0, diagnosticWindowsSmokeResult.output);
  assert.match(diagnosticWindowsSmokeResult.output, /variable=windows_createWorkspaceBehaviorSmoke;isOutput=true]true/);
  assert.match(diagnosticWindowsSmokeResult.output, /variable=windows_createWorkspaceBehavior;isOutput=true]false/);

  const diagnosticWindowsRegenerationResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'false',
    LA_E2E_CLI_RUN_WINDOWS: 'true',
    LA_E2E_CLI_LINUX_SUITES: 'linux',
    LA_E2E_CLI_WINDOWS_SUITES: 'workspaceArtifactRegeneration',
  });
  assert.strictEqual(diagnosticWindowsRegenerationResult.status, 0, diagnosticWindowsRegenerationResult.output);
  assert.match(diagnosticWindowsRegenerationResult.output, /Selected Linux suites: <none>/);
  assert.match(diagnosticWindowsRegenerationResult.output, /Selected Windows suites: workspaceArtifactRegeneration/);
  assert.match(diagnosticWindowsRegenerationResult.output, /variable=windows_workspaceArtifactRegeneration;isOutput=true]true/);
  assert.match(diagnosticWindowsRegenerationResult.output, /variable=windows_workspaceMultiRoot;isOutput=true]false/);

  const diagnosticPartialResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'false',
    LA_E2E_CLI_LINUX_SUITES: 'unitTests',
  });
  assert.strictEqual(diagnosticPartialResult.status, 0, diagnosticPartialResult.output);
  assert.match(diagnosticPartialResult.output, /variable=linux_unitTests;isOutput=true]true/);
  assert.match(diagnosticPartialResult.output, /variable=linux_createWorkspaceBehavior;isOutput=true]false/);
  assert.match(diagnosticPartialResult.output, /variable=windowsSelectedSuites;isOutput=true]/);

  const fullPartialResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'false',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'true',
    LA_E2E_CLI_LINUX_SUITES: 'unitTests',
    LA_E2E_CLI_WINDOWS_SUITES: 'windows',
  });
  assert.notStrictEqual(fullPartialResult.status, 0);
  assert.match(fullPartialResult.output, /Full VS Code E2E consumer rollup requires canonical linux suite inventory/);

  const duplicateResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'false',
    LA_E2E_CLI_LINUX_SUITES: 'unitTests,unitTests',
  });
  assert.notStrictEqual(duplicateResult.status, 0);
  assert.match(duplicateResult.output, /Duplicate or overlapping --suites entry "unitTests"/);

  const wrongOsResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'false',
    LA_E2E_CLI_LINUX_SUITES: 'createWorkspaceBehaviorSmoke',
  });
  assert.notStrictEqual(wrongOsResult.status, 0);
  assert.match(wrongOsResult.output, /is not available on linux/);

  const noOsResult = runSelectorScript(scriptPath, {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'false',
    LA_E2E_CLI_RUN_WINDOWS: 'false',
  });
  assert.notStrictEqual(noOsResult.status, 0);
  assert.match(noOsResult.output, /At least one OS cohort must be selected/);
}

function testCanonicalSuiteParityContract() {
  const expectedLinux = Object.values(SUITE_REGISTRY)
    .filter((suite) => suite.platforms.includes('linux'))
    .map((suite) => suite.id);
  const expectedWindows = Object.values(SUITE_REGISTRY)
    .filter((suite) => suite.platforms.includes('win32'))
    .map((suite) => suite.id);

  assert.deepStrictEqual(SUITE_ALIASES.linux, expectedLinux, 'Linux full alias must equal every Linux-compatible registered suite');
  assert.deepStrictEqual(SUITE_ALIASES.windows, expectedWindows, 'Windows full alias must equal every Windows-compatible registered suite');
  assert.strictEqual(SUITE_ALIASES.linux.length, 11);
  assert.strictEqual(SUITE_ALIASES.windows.length, 12);
  assert.ok(SUITE_ALIASES.windows.includes('createWorkspaceBehaviorSmoke'));
  assert.ok(!SUITE_ALIASES.linux.includes('createWorkspaceBehaviorSmoke'));
}

function testFullRollupGateCanonicalInventoryContract() {
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const gate = getConsumerDirectJob(consumer, 'verify_both_os_full_rollup');
  const script = extractFullRollupGateScript(consumer);

  assert.deepStrictEqual(
    gate.dependsOn,
    CANONICAL_FULL_GATE_SUITES.map((suite) => suite.job),
    'full gate must depend on exactly the 23 registered platform lanes'
  );
  assert.deepStrictEqual(
    gate.variables
      .filter((variable) => variable.name.endsWith('Result'))
      .map((variable) => ({
        name: variable.name,
        value: variable.value,
      })),
    CANONICAL_FULL_GATE_SUITES.map((suite) => ({
      name: suite.variable,
      value: `$[ dependencies.${suite.job}.result ]`,
    })),
    'full gate must consume exactly one result variable for each canonical suite job'
  );
  assert.deepStrictEqual(
    gate.steps.filter((step) => step.download === 'current').map((step) => step.artifact),
    CANONICAL_FULL_GATE_SUITES.map((suite) => `$(${suite.variable.replace(/Result$/, 'Artifact')})`),
    'full gate must download exactly the 23 registered diagnostics artifacts'
  );

  const validationRecords = Array.from(
    script.matchAll(
      /@\{ job = '([^']+)'; result = '\$\(([^)]+)\)'; artifact = \$env:(\w+); attempt = \$env:(\w+); logicalArtifact = '([^']+)'; suite = '([^']+)'; expectedMochaCompletions = (\d+); subtractMatrixFooter = \$(true|false)(?:; terminalReceipt = \$(true|false))? \}/g
    ),
    (match) => ({
      job: match[1],
      variable: match[2],
      artifact: match[5],
      suite: match[6],
      expectedMochaCompletions: Number(match[7]),
      subtractMatrixFooter: match[8] === 'true',
      terminalReceipt: match[9] === 'true',
    })
  );
  assert.deepStrictEqual(validationRecords, CANONICAL_FULL_GATE_SUITES, 'full gate must validate exactly all 23 registered platform lanes');
}

function testRegenerationDiagnosticGatingContract() {
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const suiteTemplate = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  const unitGate = JSON.parse(read('apps/vs-code-designer/package.json')).scripts['test:e2e-cli:unit'];
  assert.ok(
    unitGate.includes('node --unhandled-rejections=strict out/test/e2e/regenerationPhysicalWorkspaceAuthority.unit.js'),
    'Physical-workspace authority controls must run in the mandatory CLI unit gate'
  );
  const consumerParameter = consumer.parameters.find((entry) => entry.name === 'diagnosticOnly');
  assert.strictEqual(consumerParameter?.type, 'boolean');
  assert.strictEqual(consumerParameter?.default, false, 'Pipeline diagnostics must default off');
  const parameter = suiteTemplate.parameters.find((entry) => entry.name === 'diagnosticOnly');
  assert.strictEqual(parameter?.type, 'boolean');
  assert.strictEqual(parameter?.default, false, 'Suite diagnostics must default off');

  const suiteJobs = flattenAzureList(consumer.extends.parameters.stages[0].jobs).filter(
    (entry) => entry.template === '/.config/templates/vscode-e2e-cli-run-suite.yml@self'
  );
  assert.strictEqual(suiteJobs.length, 23);
  assert.deepStrictEqual(
    suiteJobs
      .filter(({ parameters }) => parameters.suiteId === 'workspaceArtifactRegeneration')
      .map(({ parameters }) => parameters.platform),
    ['linux', 'windows'],
    'Only the Linux and Windows regeneration jobs may forward the pipeline opt-in'
  );
  for (const { parameters } of suiteJobs) {
    assert.strictEqual(
      parameters.diagnosticOnly,
      parameters.suiteId === 'workspaceArtifactRegeneration' ? '${{ parameters.diagnosticOnly }}' : undefined,
      `${parameters.jobName} must not inherit another suite's diagnostic opt-in`
    );
  }

  const conditional = "${{ if and(eq(parameters.suiteId, 'workspaceArtifactRegeneration'), eq(parameters.diagnosticOnly, true)) }}";
  const nativeBranches = suiteTemplate.jobs[0].steps.filter((step) =>
    Object.keys(step).some((key) => key.includes('parameters.requiresAzureAccessToken'))
  );
  assert.strictEqual(nativeBranches.length, 4);
  for (const branch of nativeBranches) {
    const nativeStep = Object.values(branch)
      .flat()
      .find((step) => step.displayName === 'Run vscode-test CLI (${{ parameters.suiteId }})');
    assert.ok(nativeStep, 'Every platform/auth path must expose its runner step');
    assert.strictEqual(nativeStep.env[conditional]?.LA_E2E_CLI_DIAGNOSTIC_ONLY, 'true');
    assert.strictEqual(
      nativeStep.env['${{ else }}']?.LA_E2E_CLI_DIAGNOSTIC_ONLY,
      'false',
      'Canonical and non-regeneration runners must override inherited values'
    );
    assert.strictEqual(nativeStep.env.LA_E2E_CLI_DIAGNOSTIC_ONLY, undefined);
  }
  assert.strictEqual(
    findYamlKeyPaths(suiteTemplate, 'LA_E2E_CLI_DIAGNOSTIC_ONLY').length,
    8,
    'Diagnostic opt-in and off overrides must appear only in the four runner environments'
  );
}

function testLifecycleFamilyRoutingContract() {
  const consumer = parseYaml('.config/vscode-e2e-cli.1es.yml');
  const runner = read('apps/vs-code-designer/scripts/run-e2e-cli.js');
  const suiteSteps = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml').jobs[0].steps;
  const nativeBranches = suiteSteps.filter((step) => Object.keys(step).some((key) => key.includes('parameters.requiresAzureAccessToken')));
  assert.strictEqual(nativeBranches.length, 4, 'Both OS and authentication paths must retain isolated multi-root execution');
  for (const branch of nativeBranches) {
    const nativeStep = Object.values(branch)
      .flat()
      .find((step) => step.displayName === 'Run vscode-test CLI (${{ parameters.suiteId }})');
    assert.ok(nativeStep, 'Missing native execution step');
    const runtimeRoot = nativeStep.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
    const nativeScript = nativeStep.bash ?? nativeStep.pwsh ?? nativeStep.inputs?.inlineScript;
    assert.ok(nativeScript, 'Native execution step must expose its launch script');
    assert.strictEqual(runtimeRoot, '$(LA_E2E_RUNTIME_DEPS_ROOT)', 'Native execution must use the directly provisioned job root');
    const multiRootEnvironment = nativeStep.env["${{ if eq(parameters.suiteId, 'workspaceMultiRoot') }}"];
    assert.strictEqual(multiRootEnvironment?.LA_E2E_CLI_MULTI_ROOT_ISOLATED, '1');
    assert.strictEqual(multiRootEnvironment?.LA_E2E_CLI_MULTI_ROOT_DIAGNOSTIC_ONLY, undefined);
    const regenerationEnvironment = nativeStep.env["${{ if eq(parameters.suiteId, 'workspaceArtifactRegeneration') }}"];
    assert.ok(
      [
        '$(Build.SourcesDirectory)/apps/vs-code-designer/.vscode-test/workspace-regeneration-${{ parameters.shortName }}',
        '$(Build.SourcesDirectory)\\apps\\vs-code-designer\\.vscode-test\\workspace-regeneration-${{ parameters.shortName }}',
      ].includes(regenerationEnvironment?.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR),
      'Regeneration diagnostics must remain bound to the current native job workspace'
    );
    assert.strictEqual(nativeStep.env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR, undefined);
    assert.strictEqual(nativeStep.env.LA_E2E_CLI_EVIDENCE_SUITE_ID, '${{ parameters.suiteId }}');
    assert.match(nativeStep.env.LA_E2E_CLI_EVIDENCE_DIR, /\.vscode-test[\\/]evidence[\\/]\$\{\{ parameters\.suiteId \}\}$/);
  }
  const staging = suiteSteps.find((step) => step.displayName === 'Stage vscode-test CLI results (${{ parameters.suiteId }})');
  assert.ok(
    staging?.pwsh?.includes('scripts/family-lifecycle-terminal.js'),
    'Supplementary staging must validate actual finalized evidence'
  );
  assert.match(
    staging.pwsh,
    /family-lifecycle-terminal\.js[\s\S]*if \(\$LASTEXITCODE -ne 0\)[\s\S]*throw 'Supplementary family native lifecycle/
  );
  assert.match(
    runner,
    /requiresDirectFamilyWrapper\(process\.env\)[\s\S]*runDirectFamily\('httpTimeoutLifecycle'\)[\s\S]*runHttpTimeoutLifecycle\(\)/,
    'The direct HTTP selector must delegate to registered suite containment before the wrapper child runs the scenario'
  );
  assert.match(
    runner,
    /requiresDirectFamilyWrapper\(process\.env\)[\s\S]*runDirectFamily\('runAfterPersistenceLifecycle'\)[\s\S]*runRunAfterPersistenceLifecycle\(\)/,
    'The direct Run After selector must delegate to registered suite containment before the wrapper child runs the scenario'
  );
  assert.ok(
    staging.pwsh.includes('workspace-regeneration-${{ parameters.shortName }}'),
    'Regeneration staging must address the direct family evidence root'
  );
  for (const evidencePattern of [
    "'terminal-result.json'",
    "'cleanup-ledger.json'",
    "'phase-results.jsonl'",
    "'code.log'",
    "'prompt-observations.jsonl'",
    "'vscode-logs'",
  ]) {
    assert.ok(staging.pwsh.includes(evidencePattern), `Regeneration staging must preserve ${evidencePattern}`);
  }
  assert.ok(
    staging.pwsh.includes('scripts/stage-vscode-e2e-evidence.js'),
    'Ordered evidence screenshots must be staged by the cross-platform manifest allowlist'
  );
  assert.ok(staging.pwsh.includes('scripts/regeneration-diagnostic-publication.js'), 'Sanitized diagnostic aggregate requires validation');
  assert.ok(
    staging.pwsh.includes('aggregate-missing-or-invalid'),
    'Missing diagnostic aggregation must have an explicit unavailable record'
  );
  assert.ok(!staging.pwsh.includes("Copy-Item (Join-Path $screenshotsRoot '*')"));
  assert.ok(!staging.pwsh.includes("Name -like '*-code.log'"), 'Raw per-phase Code logs must never enter the diagnostics artifact');
  assert.ok(!staging.pwsh.includes("Name -like '*-profile.json'"), 'Raw profile descriptors must never enter the diagnostics artifact');
  assert.match(
    staging.pwsh,
    /workspaceArtifactRegeneration[\s\S]*missingRequiredFiles \+= \$regenerationEvidenceRoot/,
    'A missing regeneration evidence root must fail diagnostics staging'
  );
  const invocations = flattenAzureList(consumer.extends.parameters.stages[0].jobs).filter((entry) => entry.template);
  const diagnostic = getConsumerDirectJob(consumer, 'report_diagnostic_selected_rerun');
  const gate = getConsumerDirectJob(consumer, 'verify_both_os_full_rollup');
  for (const [suiteId, jobSuffix] of [
    ['msnWeatherLifecycle', 'msn_weather_lifecycle'],
    ['httpTimeoutLifecycle', 'http_timeout_lifecycle'],
    ['statelessVariablesLifecycle', 'stateless_variables'],
    ['runAfterPersistenceLifecycle', 'run_after_persistence'],
    ['workspaceArtifactRegeneration', 'workspace_regeneration'],
    ['workspaceMultiRoot', 'workspace_multi_root'],
  ]) {
    assert.ok(SUITE_REGISTRY[suiteId], `Lifecycle family ${suiteId} must have an executable registry entry`);
    assert.ok(staging.pwsh.includes(`'${suiteId}'`), `Lifecycle family ${suiteId} must be covered by the terminal publication guard`);
    for (const os of ['linux', 'windows']) {
      const jobName = `${os}_${jobSuffix}`;
      const job = invocations.find((entry) => entry.parameters.jobName === jobName)?.parameters;
      assert.ok(job, `Missing native ${os} lane for ${suiteId}`);
      assert.strictEqual(job.suiteId, suiteId);
      assert.strictEqual(job.cliArguments, SUITE_REGISTRY[suiteId].args.join(' '));
      if (
        [
          'msnWeatherLifecycle',
          'httpTimeoutLifecycle',
          'statelessVariablesLifecycle',
          'runAfterPersistenceLifecycle',
          'workspaceMultiRoot',
        ].includes(suiteId)
      ) {
        assert.strictEqual(job.requiresAzureAccessToken, true, 'Affirmative connector setup requires the approved Azure fixture context');
        assert.strictEqual(job.testARMServiceConnection, 'LogicAppsVSCode-E2E-SignIn');
        assert.strictEqual(job.azureResourceGroupName, 'LogicAppsVSCode-E2E-Fixtures');
        assert.strictEqual(job.azureLocationName, 'westus');
      } else {
        assert.strictEqual(job.requiresAzureAccessToken, undefined, 'Workspace-only families must not receive live Azure credentials');
        assert.strictEqual(job.testARMServiceConnection, undefined);
        assert.strictEqual(job.azureResourceGroupName, undefined);
        assert.strictEqual(job.azureLocationName, undefined);
      }
      assert.ok(job.selected.includes(`validateSuiteSelection.${os}_${suiteId}`));
      assert.ok(diagnostic.dependsOn.includes(jobName));
      assert.ok(gate.dependsOn.includes(jobName), `Registered family ${suiteId} must participate in the full gate`);
      assert.ok(SUITE_ALIASES[os].includes(suiteId), `Registered family ${suiteId} must participate in the ${os} alias`);
    }
  }
  const selected = runSelectorScript(path.join(__dirname, 'resolve-e2e-cli-suite-selection.js'), {
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    LA_E2E_CLI_RUN_LINUX: 'true',
    LA_E2E_CLI_RUN_WINDOWS: 'true',
    LA_E2E_CLI_LINUX_SUITES:
      'httpTimeoutLifecycle,statelessVariablesLifecycle,runAfterPersistenceLifecycle,workspaceArtifactRegeneration,workspaceMultiRoot',
    LA_E2E_CLI_WINDOWS_SUITES:
      'httpTimeoutLifecycle,statelessVariablesLifecycle,runAfterPersistenceLifecycle,workspaceArtifactRegeneration,workspaceMultiRoot',
  });
  assert.strictEqual(selected.status, 0, selected.output);
  for (const os of ['linux', 'windows']) {
    for (const suiteId of [
      'httpTimeoutLifecycle',
      'statelessVariablesLifecycle',
      'runAfterPersistenceLifecycle',
      'workspaceArtifactRegeneration',
      'workspaceMultiRoot',
    ]) {
      assert.ok(selected.output.includes(`variable=${os}_${suiteId};isOutput=true]true`));
    }
  }
}

function runSelectorScript(scriptPath, env) {
  try {
    const result = execFileSync(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        ...env,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, output: result };
  } catch (error) {
    return {
      status: error.status ?? 1,
      output: `${error.stdout ?? ''}${error.stderr ?? ''}`,
    };
  }
}

function assertConsumerCurrentRunArtifactContract(consumer) {
  const variables = new Map(consumer.variables.filter((variable) => variable.name).map((variable) => [variable.name, variable.value]));
  assert.strictEqual(variables.get('producerSourceSha'), undefined, 'consumer must not depend on selected producer resource metadata');
  assert.strictEqual(variables.get('producerRunId'), undefined, 'consumer must not depend on selected producer resource metadata');
  assert.ok(!consumer.resources?.pipelines, 'consumer must not require manual pipeline resource selection');

  const jobs = flattenAzureList(consumer.extends.parameters.stages[0].jobs);
  const buildJob = jobs.find((entry) => entry.job === 'build_current_run_e2e_artifact');
  assert.ok(buildJob, 'consumer must build the test-only E2E artifact in the same run');
  assert.deepStrictEqual(
    buildJob.dependsOn,
    ['resolve_consumer_context'],
    'The shared build and Linux lanes must not wait on Windows-only dependency preparation'
  );
  assert.strictEqual(buildJob.templateContext?.type, undefined, 'current-run artifact build job must be an ordinary output-producing job');
  const buildOutput = buildJob.templateContext.outputs.find((output) => output.artifactName === 'vscode-e2e-build');
  assert.strictEqual(buildOutput?.targetPath, '$(Build.ArtifactStagingDirectory)/vscode-e2e');
  const linuxDependencies = buildJob.templateContext.outputs.find(
    (output) => output.artifactName === 'vscode-e2e-prepared-extensions-linux'
  );
  assert.strictEqual(
    linuxDependencies?.targetPath,
    '$(Build.ArtifactStagingDirectory)/vscode-e2e-prepared-extensions-linux',
    'Linux Marketplace dependencies must be prepared once in the exact-run build prerequisite'
  );
  const windowsPreparation = jobs.find((entry) => entry.job === 'prepare_windows_extension_dependencies');
  assert.deepStrictEqual(windowsPreparation?.dependsOn, ['resolve_consumer_context']);
  assert.ok(
    String(windowsPreparation?.condition).includes('parameters.runWindows'),
    'Windows dependency preparation must be skipped when Windows lanes are disabled'
  );
  assert.strictEqual(windowsPreparation?.templateContext?.type, undefined);
  assert.strictEqual(windowsPreparation?.templateContext?.outputs?.[0]?.artifactName, 'vscode-e2e-prepared-extensions-windows');
  assert.ok(
    windowsPreparation?.steps?.some((step) => step.displayName === 'Prepare Windows VS Code extension dependencies once'),
    'Windows Marketplace dependencies must be prepared once before the exact-run build prerequisite'
  );
  const linuxPreparation = buildJob.steps.find((step) => step.displayName === 'Prepare Linux VS Code extension dependencies once');
  const linuxPackaging = buildJob.steps.find((step) => step.displayName === 'Package exact-run Linux extension dependencies');
  const windowsDependencyPreparation = windowsPreparation?.steps?.find(
    (step) => step.displayName === 'Prepare Windows VS Code extension dependencies once'
  );
  const windowsPackaging = windowsPreparation?.steps?.find(
    (step) => step.displayName === 'Package exact-run Windows extension dependencies'
  );
  const suiteTemplateSource = fs.readFileSync(path.join(repoRoot, '.config', 'templates', 'vscode-e2e-cli-run-suite.yml'), 'utf8');
  const preparationScript = 'node apps/vs-code-designer/scripts/prepare-e2e-extension-dependencies.js prepare';
  const forbiddenProducerCommands = ['exec tsx', 'exec tsup', 'out/test/run-e2e.js', 'run-e2e.ts', 'ChromeDriver'];
  assert.ok(
    linuxPreparation?.bash?.includes(preparationScript) &&
      windowsDependencyPreparation?.pwsh?.includes(preparationScript) &&
      forbiddenProducerCommands.every(
        (command) => !linuxPreparation?.bash?.includes(command) && !windowsDependencyPreparation?.pwsh?.includes(command)
      ),
    'Dependency producers must use the dedicated VS Code CLI installer without ExTester, tsx, tsup, or ChromeDriver'
  );
  assert.ok(
    [linuxPackaging, windowsPackaging].every(
      (step) => step?.pwsh?.includes('schemaVersion = 2') && step?.pwsh?.includes('contentManifestSHA256')
    ) &&
      suiteTemplateSource.includes('Prepared extension dependency content manifest hash mismatch') &&
      suiteTemplateSource.includes('prepare-e2e-extension-dependencies.js verify') &&
      suiteTemplateSource.indexOf('prepared-extensions-content-manifest.json') <
        suiteTemplateSource.indexOf('prepare-e2e-extension-dependencies.js verify'),
    'Prepared dependency artifacts must bind and revalidate their semantic content manifest after relocation'
  );
  assert.ok(String(linuxPreparation?.condition).includes('parameters.runLinux'));
  assert.ok(String(linuxPackaging?.condition).includes('parameters.runLinux'));
  assert.ok(
    suiteTemplateSource.includes("if eq(parameters.platform, 'windows')") &&
      suiteTemplateSource.includes('prepare_windows_extension_dependencies'),
    'Only Windows suite jobs may depend on the Windows dependency producer'
  );
  assert.ok(
    suiteTemplateSource.includes('Verify pipeline-owned short Linux profile cleanup') &&
      suiteTemplateSource.includes("expected_prefix='/tmp/la${{ parameters.shortName }}.'") &&
      suiteTemplateSource.includes('Verify pipeline-owned short Windows profile cleanup') &&
      suiteTemplateSource.includes('Remove-Item -LiteralPath $profileParent -Recurse -Force -ErrorAction Stop'),
    'Pipeline-owned short profile parents must be removed and verified only after diagnostic staging'
  );
  const checkoutStep = buildJob.steps.find((step) => step.displayName === 'Checkout pinned source SHA for E2E artifact');
  assert.ok(checkoutStep?.pwsh?.includes('git checkout "$(pinnedSourceSha)"'));
  assert.match(checkoutStep?.pwsh ?? '', /git checkout "\$\(pinnedSourceSha\)"[\s\S]*if \(\$LASTEXITCODE -ne 0\)/);
  assert.match(checkoutStep?.pwsh ?? '', /\$rawHead = git rev-parse HEAD[\s\S]*if \(\$LASTEXITCODE -ne 0\)/);
  const buildTemplate = buildJob.steps.find(
    (step) => step.template === '/.azure-pipelines/templates/vscode-e2e-cli-build-artifacts.yml@self'
  );
  assert.strictEqual(buildTemplate?.parameters?.artifactStagingPath, '$(Build.ArtifactStagingDirectory)/vscode-e2e');

  const templateInvocations = flattenAzureList(consumer.extends.parameters.stages[0].jobs).filter((entry) => entry.template);
  assert.strictEqual(templateInvocations.length, 23);
  assert.deepStrictEqual(
    templateInvocations.map((invocation) => invocation.parameters.jobName).sort(),
    [
      'linux_create_workspace_behavior',
      'linux_create_workspace_codeful',
      'linux_create_workspace_core_matrix',
      'linux_create_workspace_preview_matrix',
      'linux_msn_weather_lifecycle',
      'linux_unit_tests',
      'linux_http_timeout_lifecycle',
      'linux_run_after_persistence',
      'linux_stateless_variables',
      'linux_workspace_regeneration',
      'linux_workspace_multi_root',
      'windows_create_workspace_behavior',
      'windows_create_workspace_behavior_smoke',
      'windows_create_workspace_codeful',
      'windows_create_workspace_core_matrix',
      'windows_create_workspace_preview_matrix',
      'windows_msn_weather_lifecycle',
      'windows_unit_tests',
      'windows_http_timeout_lifecycle',
      'windows_run_after_persistence',
      'windows_stateless_variables',
      'windows_workspace_regeneration',
      'windows_workspace_multi_root',
    ].sort()
  );
  for (const invocation of templateInvocations) {
    assert.strictEqual(invocation.template, '/.config/templates/vscode-e2e-cli-run-suite.yml@self');
    assert.deepStrictEqual(invocation.parameters.dependsOn, ['resolve_consumer_context', 'build_current_run_e2e_artifact']);
    assert.strictEqual(invocation.parameters.expectedProducerDefinitionId, '$(System.DefinitionId)');
    assert.strictEqual(invocation.parameters.expectedProducerRunId, '$(Build.BuildId)');
    assert.strictEqual(
      invocation.parameters.expectedSourceSha,
      "$[ dependencies.resolve_consumer_context.outputs['resolveStableVSCode.pinnedSourceSha'] ]"
    );
    assert.strictEqual(
      invocation.parameters.checkoutRef,
      "$[ dependencies.resolve_consumer_context.outputs['resolveStableVSCode.pinnedSourceSha'] ]"
    );
    assert.ok(invocation.parameters.selected.includes('validateSuiteSelection.'));
    assert.match(
      invocation.parameters.cliArguments,
      /^--(label|msn-weather-lifecycle|http-timeout-lifecycle|stateless-variables-lifecycle|run-after-persistence-lifecycle|workspace-artifact-regeneration|workspace-multi-root)/
    );
    assert.ok(invocation.parameters.shortName.length <= 2, 'suite shortName must keep Linux profile/socket paths short');
    assert.strictEqual(invocation.parameters.nodeVersion ?? '22.x', '22.x');
    assert.strictEqual(invocation.parameters.dotnetVersion ?? '8.0.x', '8.0.x');
    if (invocation.parameters.requiresAzureAccessToken === true) {
      assert.strictEqual(invocation.parameters.testARMServiceConnection, 'LogicAppsVSCode-E2E-SignIn');
      assert.strictEqual(invocation.parameters.azureResourceGroupName, 'LogicAppsVSCode-E2E-Fixtures');
      assert.strictEqual(invocation.parameters.azureLocationName, 'westus');
    } else {
      assert.strictEqual(invocation.parameters.testARMServiceConnection, undefined);
      assert.strictEqual(invocation.parameters.azureResourceGroupName, undefined);
      assert.strictEqual(invocation.parameters.azureLocationName, undefined);
    }

    assert.strictEqual(invocation.parameters.azureTenantId, undefined);
    assert.strictEqual(invocation.parameters.azureSubscriptionId, undefined);
  }

  const diagnosticJob = getConsumerDirectJob(consumer, 'report_diagnostic_selected_rerun');
  assert.deepStrictEqual(diagnosticJob.dependsOn, [
    'resolve_consumer_context',
    'linux_unit_tests',
    'linux_create_workspace_behavior',
    'linux_create_workspace_core_matrix',
    'linux_create_workspace_preview_matrix',
    'linux_create_workspace_codeful',
    'linux_msn_weather_lifecycle',
    'windows_unit_tests',
    'windows_create_workspace_behavior',
    'windows_create_workspace_core_matrix',
    'windows_create_workspace_preview_matrix',
    'windows_create_workspace_codeful',
    'windows_create_workspace_behavior_smoke',
    'windows_msn_weather_lifecycle',
    'linux_http_timeout_lifecycle',
    'windows_http_timeout_lifecycle',
    'linux_stateless_variables',
    'windows_stateless_variables',
    'linux_run_after_persistence',
    'windows_run_after_persistence',
    'linux_workspace_regeneration',
    'windows_workspace_regeneration',
    'linux_workspace_multi_root',
    'windows_workspace_multi_root',
  ]);
}

function testDependencyProducerContract() {
  const source = read('.config/vscode-e2e-cli.1es.yml');
  const extensionPackage = JSON.parse(read('apps/vs-code-designer/package.json'));
  const unitGate = extensionPackage.scripts['test:e2e-cli:unit'];
  assert.ok(
    unitGate.startsWith(
      'node --test scripts/ado-consumer-contract.unit.test.js && node --test scripts/prepare-e2e-extension-dependencies.unit.test.js'
    ),
    'The mandatory ADO consumer contract must remain first and the dependency producer contract must run second'
  );
  assert.ok(
    source.includes("Invoke-RestMethod -Method Get -Uri 'https://update.code.visualstudio.com/api/releases/stable'") &&
      source.includes('##vso[task.setvariable variable=resolvedVSCodeBuild;isOutput=true]') &&
      (source.match(/--vscode-version "\$\(resolvedVSCodeBuild\)"/g) ?? []).length === 2,
    'Registered Linux and Windows preparation must share one resolved exact stable version with native execution'
  );
  assert.ok(
    (source.match(/prepare-e2e-extension-dependencies\.js prepare/g) ?? []).length === 2 &&
      !source.includes('exec tsx') &&
      !source.includes('exec tsup') &&
      !source.includes('out/test/run-e2e.js') &&
      !source.includes('ChromeDriver'),
    'Registered preparation must use only the dedicated dependency producer'
  );
}

function runPowerShellScript(script, env = {}) {
  try {
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    return { status: 0, output };
  } catch (error) {
    return {
      status: error.status ?? 1,
      output: `${error.stdout ?? ''}${error.stderr ?? ''}`,
    };
  }
}

function assertRunSuitesBindsDynamicExpectedValuesToVariables(runSuites) {
  const suiteJob = runSuites.jobs[0];
  assert.strictEqual(suiteJob.variables.ExpectedSourceSha, '${{ parameters.expectedSourceSha }}');
  assert.strictEqual(suiteJob.variables.ExpectedCheckoutRef, '${{ parameters.checkoutRef }}');
  assert.strictEqual(suiteJob.variables.ExpectedProducerRunId, '${{ parameters.expectedProducerRunId }}');
  assert.strictEqual(suiteJob.variables.ExpectedProducerDefinitionId, '${{ parameters.expectedProducerDefinitionId }}');
  assert.strictEqual(suiteJob.variables.ExpectedRepositoryName, '${{ parameters.expectedRepositoryName }}');
  assert.strictEqual(suiteJob.variables.ExpectedRepositoryUri, '${{ parameters.expectedRepositoryUri }}');

  const executionText = collectExecutionStrings(suiteJob.steps).join('\n');
  assert.doesNotMatch(executionText, /\$\{\{ parameters\.expectedSourceSha \}\}/);
  assert.doesNotMatch(executionText, /\$\{\{ parameters\.checkoutRef \}\}/);
  assert.doesNotMatch(executionText, /\$\{\{ parameters\.expectedProducerRunId \}\}/);
  assert.doesNotMatch(executionText, /\$\{\{ parameters\.expectedProducerDefinitionId \}\}/);
  assert.doesNotMatch(executionText, /\$\{\{ parameters\.expectedRepositoryName \}\}/);
  assert.doesNotMatch(executionText, /\$\{\{ parameters\.expectedRepositoryUri \}\}/);
  assert.match(executionText, /\$\(ExpectedSourceSha\)/);
  assert.match(executionText, /\$\(ExpectedCheckoutRef\)/);
  assert.match(executionText, /\$\(ExpectedProducerRunId\)/);
  assert.match(executionText, /\$\(ExpectedProducerDefinitionId\)/);
  assert.match(executionText, /\$\(ExpectedRepositoryName\)/);
  assert.match(executionText, /\$\(ExpectedRepositoryUri\)/);
}

function collectExecutionStrings(value) {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => collectExecutionStrings(entry));
  }
  if (!value || typeof value !== 'object') {
    return [];
  }
  const current = [];
  for (const key of ['bash', 'pwsh', 'script']) {
    if (typeof value[key] === 'string') {
      current.push(value[key]);
    }
  }
  if (value.task === 'AzureCLI@2' && typeof value.inputs?.inlineScript === 'string') {
    current.push(value.inputs.inlineScript);
  }
  return [...current, ...Object.values(value).flatMap((entry) => collectExecutionStrings(entry))];
}

function assertConsumerParameterGuardRejectsMutations(consumer) {
  const mutate = (mutator) => {
    const clone = structuredClone(consumer);
    mutator(clone);
    return clone;
  };

  assert.throws(
    () =>
      assertConsumerPublicParametersAreMinimal(
        mutate((copy) => {
          copy.parameters.push({ name: 'expectedProducerRunId', type: 'string', default: '' });
        })
      ),
    /consumer Run pipeline surface must expose only genuine OS\/suite selectors/
  );
  assert.throws(
    () =>
      assertConsumerPublicParametersAreMinimal(
        mutate((copy) => {
          copy.parameters.unshift({ name: 'variableGroups', type: 'object', default: [] });
        })
      ),
    /consumer Run pipeline surface must expose only genuine OS\/suite selectors/
  );
  assert.throws(
    () =>
      assertConsumerCurrentRunArtifactContract(
        mutate((copy) => {
          copy.resources.pipelines = [{ pipeline: 'producer', source: 'vscode-azurelogicapps' }];
        })
      ),
    /consumer must not require manual pipeline resource selection/
  );
  assert.throws(
    () =>
      assertConsumerCurrentRunArtifactContract(
        mutate((copy) => {
          const invocation = flattenAzureList(copy.extends.parameters.stages[0].jobs).find((entry) => entry.template);
          invocation.parameters.expectedProducerDefinitionId = '1001';
        })
      ),
    /Expected values to be strictly equal/
  );
}

function assertNoGuidLiteralsInExplicitPipelineDocs(...texts) {
  const guidPattern = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
  for (const text of texts) {
    assert.doesNotMatch(text, guidPattern);
  }
}

function assertGuidGuardRejectsMutations(text) {
  assert.throws(
    () =>
      assertNoGuidLiteralsInExplicitPipelineDocs(`${text}\n  - name: azureTenantId\n    default: 00000000-0000-4000-8000-000000000001\n`),
    /expected to not match/
  );
  assert.throws(
    () => assertNoGuidLiteralsInExplicitPipelineDocs(`${text}\nLA_E2E_CLI_AZURE_TENANT_ID: 00000000-0000-4000-8000-000000000002\n`),
    /expected to not match/
  );
}

function assertConsumerJobRoutingContract(consumer, runSuites) {
  const stages = consumer.extends.parameters.stages;
  assert.strictEqual(stages.length, 1);
  const jobs = flattenAzureList(stages[0].jobs).filter((entry) => entry.job || entry.template);
  const directJobs = jobs.filter((entry) => entry.job);
  const templateJobs = jobs.filter((entry) => entry.template);

  assert.deepStrictEqual(
    directJobs.map((entry) => entry.job).sort(),
    [
      'build_current_run_e2e_artifact',
      'prepare_windows_extension_dependencies',
      'report_diagnostic_selected_rerun',
      'resolve_consumer_context',
      'verify_both_os_full_rollup',
    ].sort()
  );
  for (const job of directJobs) {
    if (job.job === 'build_current_run_e2e_artifact') {
      assert.strictEqual(job.templateContext?.type, undefined, `${job.job} must be an ordinary output-producing job`);
      assert.strictEqual(job.templateContext.outputs.length, 2, `${job.job} must publish the build and Linux dependency artifacts`);
      const buildOutput = job.templateContext.outputs.find((output) => output.artifactName === 'vscode-e2e-build');
      assert.strictEqual(buildOutput.output, 'pipelineArtifact');
      assert.strictEqual(buildOutput.targetPath, '$(Build.ArtifactStagingDirectory)/vscode-e2e');
      assert.strictEqual(buildOutput.isProduction, undefined, `${job.job} must preserve default artifact classification`);
      assert.strictEqual(buildOutput.sbomEnabled, undefined, `${job.job} must preserve default SBOM handling`);
      continue;
    }
    if (job.job === 'prepare_windows_extension_dependencies') {
      assert.strictEqual(job.templateContext?.type, undefined, `${job.job} must be an ordinary output-producing job`);
      assert.strictEqual(job.templateContext.outputs.length, 1);
      assert.strictEqual(job.templateContext.outputs[0].artifactName, 'vscode-e2e-prepared-extensions-windows');
      continue;
    }
    assert.strictEqual(job.templateContext?.type, 'validationJob', `${job.job} must be a no-output validationJob`);
    assert.strictEqual(job.templateContext.outputs, undefined, `${job.job} must not publish artifacts from a validationJob`);
  }

  assert.strictEqual(templateJobs.length, 23);
  for (const invocation of templateJobs) {
    assert.strictEqual(invocation.template, '/.config/templates/vscode-e2e-cli-run-suite.yml@self');
  }

  assert.strictEqual(runSuites.jobs.length, 1);
  const suiteJob = runSuites.jobs[0];
  assert.strictEqual(suiteJob.templateContext?.type, undefined, 'suite jobs must be ordinary output-producing jobs');
  assert.strictEqual(suiteJob.templateContext.outputs.length, 1, 'suite jobs must preserve diagnostic artifact outputs');
  assert.deepStrictEqual(
    suiteJob.templateContext.outputs.map((output) => output.output),
    ['pipelineArtifact']
  );
  assert.strictEqual(
    suiteJob.templateContext.outputs[0].artifactName,
    'vscode-e2e-cli-diagnostics-${{ parameters.artifactName }}-attempt-$(System.JobAttempt)'
  );
  assert.strictEqual(
    suiteJob.templateContext.outputs[0].targetPath,
    '$(Build.ArtifactStagingDirectory)/vscode-e2e-cli/${{ parameters.artifactName }}'
  );
  assert.strictEqual(
    suiteJob.templateContext.outputs[0].isProduction,
    undefined,
    'suite diagnostic output must preserve default artifact classification'
  );
  assert.strictEqual(
    suiteJob.templateContext.outputs[0].sbomEnabled,
    undefined,
    'suite diagnostic output must preserve default SBOM handling'
  );
}

function assertRunSuitesProvisionsTrustedNodeBeforeVerifier(runSuites) {
  const steps = runSuites.jobs[0].steps;
  const checkoutIndex = steps.findIndex((step) => step.checkout === 'self');
  const nodeToolIndex = steps.findIndex((step) => step.task === 'UseNode@1' && step.inputs?.version === '${{ parameters.nodeVersion }}');
  const nodeVersionIndex = steps.findIndex(
    (step) => step.pwsh === 'node --version' && step.displayName === 'Print E2E artifact admission Node.js version'
  );
  const captureVerifierIndex = steps.findIndex((step) => step.displayName === 'Capture trusted artifact verifier before source checkout');
  const verifyArtifactIndex = steps.findIndex((step) => step.displayName === 'Verify current-run E2E artifact admission');
  const fullSetupIndex = steps.findIndex((step) => step.template === '/.azure-pipelines/templates/vscode-e2e-cli-setup.yml@self');

  assert.ok(checkoutIndex >= 0, 'suite job must start from repository checkout');
  assert.ok(nodeToolIndex > checkoutIndex, 'NodeTool must run after checkout');
  assert.ok(nodeVersionIndex > nodeToolIndex, 'node --version evidence must run after NodeTool');
  assert.ok(captureVerifierIndex > nodeVersionIndex, 'trusted verifier capture must happen after trusted Node is available');
  assert.ok(verifyArtifactIndex > captureVerifierIndex, 'artifact verification must happen after verifier capture');
  assert.ok(
    fullSetupIndex > verifyArtifactIndex,
    'full pnpm/.NET setup and restored-code execution must remain after artifact admission verification'
  );
}

function assertCliBuildExcludesPrepHarness(cliBuildArtifacts) {
  const steps = cliBuildArtifacts.steps;
  const cliBuildIndex = steps.findIndex((step) => step.displayName === 'Build extension and compile @vscode/test-cli E2E');
  const archiveIndex = steps.findIndex((step) => step.displayName === 'Stage reusable @vscode/test-cli build artifact');

  assert.ok(cliBuildIndex >= 0, 'artifact builder must compile the @vscode/test-cli payload');
  assert.strictEqual(
    steps.some((step) => String(step.displayName).includes('ExTester dependency-prep')),
    false,
    'The reusable CLI artifact must not compile the ExTester dependency-preparation harness'
  );
  assert.ok(archiveIndex > cliBuildIndex, 'archive staging must happen after the @vscode/test-cli payload is built');
}

function assertConsumerJobRoutingGuardRejectsMutations(consumer, runSuites) {
  const mutate = (value, mutator) => {
    const clone = structuredClone(value);
    mutator(clone);
    return clone;
  };
  const expectRejection = (description, mutatedConsumer, mutatedRunSuites, pattern) => {
    assert.throws(() => assertConsumerJobRoutingContract(mutatedConsumer ?? consumer, mutatedRunSuites ?? runSuites), pattern, description);
  };

  expectRejection(
    'shared context job must not lose validationJob type',
    mutate(consumer, (copy) => {
      const job = getConsumerDirectJob(copy, 'resolve_consumer_context');
      delete job.templateContext.type;
    }),
    null,
    /resolve_consumer_context must be a no-output validationJob/
  );
  expectRejection(
    'current-run artifact build job must remain ordinary output-producing job',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'build_current_run_e2e_artifact').templateContext.type = 'validationJob';
    }),
    null,
    /build_current_run_e2e_artifact must be an ordinary output-producing job/
  );
  expectRejection(
    'current-run artifact build job must reject other explicit job types',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'build_current_run_e2e_artifact').templateContext.type = 'buildJob';
    }),
    null,
    /build_current_run_e2e_artifact must be an ordinary output-producing job/
  );
  expectRejection(
    'current-run artifact output must remain enabled',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'build_current_run_e2e_artifact').templateContext.outputs = [];
    }),
    null,
    /build_current_run_e2e_artifact must publish the build and Linux dependency artifacts/
  );
  expectRejection(
    'current-run artifact output kind must remain pipelineArtifact',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'build_current_run_e2e_artifact').templateContext.outputs[0].output = 'buildArtifacts';
    }),
    null,
    /Expected values to be strictly equal/
  );
  expectRejection(
    'current-run artifact output must preserve default artifact classification',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'build_current_run_e2e_artifact').templateContext.outputs[0].isProduction = false;
    }),
    null,
    /build_current_run_e2e_artifact must preserve default artifact classification/
  );
  expectRejection(
    'current-run artifact output must preserve default SBOM handling',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'build_current_run_e2e_artifact').templateContext.outputs[0].sbomEnabled = false;
    }),
    null,
    /build_current_run_e2e_artifact must preserve default SBOM handling/
  );
  expectRejection(
    'full-rollup coordinator must reject wrong job type',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'verify_both_os_full_rollup').templateContext.type = 'buildJob';
    }),
    null,
    /verify_both_os_full_rollup must be a no-output validationJob/
  );
  expectRejection(
    'no-output validation jobs must reject artifact outputs',
    mutate(consumer, (copy) => {
      getConsumerDirectJob(copy, 'verify_both_os_full_rollup').templateContext.outputs = [
        { output: 'pipelineArtifact', targetPath: '$(Build.ArtifactStagingDirectory)/unexpected', artifactName: 'unexpected' },
      ];
    }),
    null,
    /verify_both_os_full_rollup must not publish artifacts from a validationJob/
  );
  expectRejection(
    'suite template job must remain ordinary output-producing job',
    null,
    mutate(runSuites, (copy) => {
      copy.jobs[0].templateContext.type = 'validationJob';
    }),
    /suite jobs must be ordinary output-producing jobs/
  );
  expectRejection(
    'suite template job must reject other explicit job types',
    null,
    mutate(runSuites, (copy) => {
      copy.jobs[0].templateContext.type = 'deploymentJob';
    }),
    /suite jobs must be ordinary output-producing jobs/
  );
  expectRejection(
    'unexpected deployment job must not be ignored',
    mutate(consumer, (copy) => {
      copy.extends.parameters.stages[0].jobs.push({
        deployment: 'deploy_accidentally_added',
        templateContext: { type: 'deploymentJob' },
      });
    }),
    null,
    /Unsupported consumer job shape/
  );
  expectRejection(
    'diagnostic artifact outputs must remain enabled',
    null,
    mutate(runSuites, (copy) => {
      copy.jobs[0].templateContext.outputs = [];
    }),
    /suite jobs must preserve diagnostic artifact outputs/
  );
  expectRejection(
    'diagnostic artifact output must preserve default artifact classification',
    null,
    mutate(runSuites, (copy) => {
      copy.jobs[0].templateContext.outputs[0].isProduction = false;
    }),
    /suite diagnostic output must preserve default artifact classification/
  );
  expectRejection(
    'diagnostic artifact output must preserve default SBOM handling',
    null,
    mutate(runSuites, (copy) => {
      copy.jobs[0].templateContext.outputs[0].sbomEnabled = false;
    }),
    /suite diagnostic output must preserve default SBOM handling/
  );
  expectRejection(
    'OS suite template invocation must remain the vetted template',
    mutate(consumer, (copy) => {
      const invocation = flattenAzureList(copy.extends.parameters.stages[0].jobs).find((entry) => entry.template);
      invocation.template = '/.config/templates/unexpected-e2e-template.yml@self';
    }),
    null,
    /Expected values to be strictly equal/
  );
}

function assertConsumerHasNoNetworkIsolationPolicyOverride(consumer, runSuites) {
  const overridePaths = [
    ...findYamlKeyPaths(consumer, 'networkIsolationPolicy', ['.config/vscode-e2e-cli.1es.yml']),
    ...findYamlKeyPaths(runSuites, 'networkIsolationPolicy', ['.config/templates/vscode-e2e-cli-run-suite.yml']),
  ];

  assert.deepStrictEqual(
    overridePaths,
    [],
    `consumer must not set explicit networkIsolationPolicy override(s): ${overridePaths.join(', ')}`
  );
}

function assertNetworkIsolationGuardRejectsMutations(consumer, runSuites) {
  const mutate = (value, mutator) => {
    const clone = structuredClone(value);
    mutator(clone);
    return clone;
  };

  assert.throws(
    () =>
      assertConsumerHasNoNetworkIsolationPolicyOverride(
        mutate(consumer, (copy) => {
          copy.extends.parameters.settings = { networkIsolationPolicy: 'Permissive,CFSClean' };
        }),
        runSuites
      ),
    /consumer must not set explicit networkIsolationPolicy override/
  );
  assert.throws(
    () =>
      assertConsumerHasNoNetworkIsolationPolicyOverride(
        consumer,
        mutate(runSuites, (copy) => {
          copy.jobs[0].templateContext.settings = { networkIsolationPolicy: 'Permissive' };
        })
      ),
    /consumer must not set explicit networkIsolationPolicy override/
  );
}

function testAzureCliIdentityScriptBehavior() {
  if (process.env.PIPELINE_CONTRACT_RUN_SHELL_PROBES !== '1') {
    console.log('[pipeline-contract.unit] shell identity probes not run; set PIPELINE_CONTRACT_RUN_SHELL_PROBES=1 for strict execution.');
    return;
  }

  assertCommandAvailable('pwsh');
  assertCommandAvailable('bash');

  const runSuites = parseYaml('.config/templates/vscode-e2e-cli-run-suite.yml');
  const scripts = [
    {
      name: 'current-linux',
      shell: 'bash',
      invokesRunner: true,
      script: getAzureCliInlineScript(runSuites, { scriptType: 'bash', displayName: /Run vscode-test CLI/ }),
    },
    {
      name: 'current-windows',
      shell: 'pwsh',
      invokesRunner: true,
      script: getAzureCliInlineScript(runSuites, { scriptType: 'pscore', displayName: /Run vscode-test CLI/ }),
    },
  ].map((script) => prepareInlineScriptForUnit(script));

  try {
    for (const script of scripts) {
      const valid = runIdentityScript(script);
      assert.strictEqual(valid.status, 0, `${script.name}: ${valid.output}`);
      if (script.invokesRunner) {
        assert.ok(fs.existsSync(valid.runnerMarker), `${script.name}: valid identity must invoke runner`);
      }
    }

    const failureCases = [
      { AZ_STUB_FAIL: '1', AZ_STUB_STDOUT: '00000000-0000-4000-8000-000000000010' },
      { tenantId: '' },
      { tenantId: '00000000-0000-4000-8000-000000000011' },
      { AZ_STUB_TENANT: 'not-a-guid', tenantId: 'not-a-guid' },
      { AZ_STUB_SUBSCRIPTION: '' },
    ];
    for (const script of scripts) {
      for (const overrides of failureCases) {
        const failed = runIdentityScript(script, overrides);
        assert.notStrictEqual(failed.status, 0, `${script.name}: identity script should reject ${JSON.stringify(Object.keys(overrides))}`);
        assert.ok(!fs.existsSync(failed.runnerMarker), `${script.name}: runner must not be invoked after identity validation failure`);
      }
    }
  } finally {
    for (const script of scripts) {
      fs.rmSync(script.tempRoot, { recursive: true, force: true });
    }
  }
}

function assertCommandAvailable(command) {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' });
  } catch (error) {
    throw new Error(`PIPELINE_CONTRACT_RUN_SHELL_PROBES=1 requires ${command} on PATH: ${error.message}`);
  }
}

function getAzureCliInlineScript(yamlObject, { scriptType, displayName }) {
  const task = findAzureCliTasks(yamlObject).find(
    (candidate) => candidate.inputs?.scriptType === scriptType && displayName.test(candidate.displayName ?? '')
  );
  assert.ok(task, `Expected AzureCLI@2 ${scriptType} task matching ${displayName}`);
  assert.ok(task.inputs?.inlineScript, `Expected inlineScript for ${task.displayName}`);
  return task.inputs.inlineScript;
}

function findAzureCliTasks(value) {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => findAzureCliTasks(entry));
  }
  if (!value || typeof value !== 'object') {
    return [];
  }
  const current = value.task === 'AzureCLI@2' ? [value] : [];
  return [...current, ...Object.values(value).flatMap((entry) => findAzureCliTasks(entry))];
}

function prepareInlineScriptForUnit({ name, shell, script, invokesRunner }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-contract-identity-'));
  const sourcesDirectory = path.join(tempRoot, 'sources');
  const agentTempDirectory = path.join(tempRoot, 'agent-temp');
  fs.mkdirSync(path.join(sourcesDirectory, 'apps', 'vs-code-designer'), { recursive: true });
  fs.mkdirSync(agentTempDirectory, { recursive: true });
  const sourceMacroValue = shell === 'bash' ? sourcesDirectory.replace(/\\/g, '/') : sourcesDirectory;
  const agentTempMacroValue = shell === 'bash' ? agentTempDirectory.replace(/\\/g, '/') : agentTempDirectory;
  let prepared = script
    .replaceAll('${{ parameters.azureResourceGroupName }}', 'LogicAppsVSCode-E2E-Fixtures')
    .replaceAll('${{ parameters.requiresAzureAccessToken }}', 'True')
    .replaceAll('${{ parameters.artifactName }}', 'unitTests')
    .replaceAll('${{ parameters.suiteId }}', 'unitTests')
    .replaceAll('${{ parameters.shortName }}', 'ut')
    .replaceAll('${{ parameters.suites }}', 'unitTests')
    .replaceAll('$(System.JobAttempt)', '2')
    .replaceAll('$(Build.SourcesDirectory)', sourceMacroValue)
    .replaceAll('$(Agent.TempDirectory)', agentTempMacroValue);
  return { name, shell, script: prepared, tempRoot, invokesRunner };
}

function runIdentityScript(scriptInfo, overrides = {}) {
  const runnerMarker = path.join(scriptInfo.tempRoot, `runner-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  const env = {
    ...process.env,
    AZURESUBSCRIPTION_SERVICE_CONNECTION_ID: 'service-connection-id',
    servicePrincipalId: 'service-principal-id',
    tenantId: '00000000-0000-4000-8000-000000000010',
    AZ_STUB_SUBSCRIPTION: '00000000-0000-4000-8000-000000000020',
    AZ_STUB_TENANT: '00000000-0000-4000-8000-000000000010',
    AZ_STUB_TOKEN: 'stub-token',
    LA_E2E_CLI_DIRECT_ARGS: '--label unitTests',
    RUNNER_MARKER: runnerMarker,
    ...overrides,
  };
  const command =
    scriptInfo.shell === 'bash'
      ? `
az() {
  local joined="$*"
  if [[ "\${AZ_STUB_FAIL:-}" == "1" ]]; then
    if [[ -n "\${AZ_STUB_STDOUT:-}" ]]; then printf '%s\\n' "$AZ_STUB_STDOUT"; fi
    return 1
  fi
  if [[ "$joined" == *"account show"* && "$joined" == *"tenantId"* ]]; then
    printf '%s\\n' "\${AZ_STUB_TENANT:-}"
    return 0
  fi
  if [[ "$joined" == *"account show"* && "$joined" == *"--query id"* ]]; then
    printf '%s\\n' "\${AZ_STUB_SUBSCRIPTION:-}"
    return 0
  fi
  if [[ "$joined" == *"get-access-token"* ]]; then
    printf '%s\\n' "\${AZ_STUB_TOKEN:-}"
    return 0
  fi
  echo 'Unexpected az invocation' >&2
  return 1
}
node() {
  printf 'runner invoked\\n' > "$RUNNER_MARKER"
  return 0
}
xvfb-run() {
  while [[ "$#" -gt 0 && "$1" == --* ]]; do
    shift
  done
  "$@"
}
bash() {
  if [[ "$1" == scripts/run-e2e-cli-linux-secure-session.sh ]]; then
    shift
    "$@"
  else
    command bash "$@"
  fi
}
${scriptInfo.script}
`
      : `
function az {
  $joined = $args -join ' '
  if ($env:AZ_STUB_FAIL -eq '1') {
    if ($env:AZ_STUB_STDOUT) { Write-Output $env:AZ_STUB_STDOUT }
    $global:LASTEXITCODE = 1
    return
  }
  if ($joined -match 'account show' -and $joined -match 'tenantId') {
    Write-Output $env:AZ_STUB_TENANT
    $global:LASTEXITCODE = 0
    return
  }
  if ($joined -match 'account show' -and $joined -match '--query id') {
    Write-Output $env:AZ_STUB_SUBSCRIPTION
    $global:LASTEXITCODE = 0
    return
  }
  if ($joined -match 'get-access-token') {
    Write-Output $env:AZ_STUB_TOKEN
    $global:LASTEXITCODE = 0
    return
  }
  throw "Unexpected az invocation"
}
function node {
  "runner invoked" | Set-Content -Path $env:RUNNER_MARKER
  $global:LASTEXITCODE = 0
}
${scriptInfo.script}
`;
  try {
    const executable = scriptInfo.shell === 'bash' ? 'bash' : 'pwsh';
    const args = scriptInfo.shell === 'bash' ? ['-euo', 'pipefail', '-c', command] : ['-NoProfile', '-NonInteractive', '-Command', command];
    const output = execFileSync(executable, args, {
      cwd: repoRoot,
      encoding: 'utf8',
      env,
      stdio: 'pipe',
    });
    return { status: 0, output, runnerMarker };
  } catch (error) {
    return {
      status: error.status ?? 1,
      output: `${error.stdout?.toString() ?? ''}${error.stderr?.toString() ?? ''}`,
      runnerMarker,
    };
  }
}

function findYamlKeyPaths(value, targetKey, pathParts = []) {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => findYamlKeyPaths(entry, targetKey, [...pathParts, `[${index}]`]));
  }
  if (!value || typeof value !== 'object') {
    return [];
  }

  return Object.entries(value).flatMap(([key, child]) => {
    const childPath = [...pathParts, key];
    const matches = key === targetKey ? [childPath.join('.')] : [];
    return [...matches, ...findYamlKeyPaths(child, targetKey, childPath)];
  });
}

function getConsumerDirectJob(consumer, jobName) {
  const job = flattenAzureList(consumer.extends.parameters.stages[0].jobs).find((entry) => entry.job === jobName);
  assert.ok(job, `Expected consumer job ${jobName}`);
  return job;
}

function flattenAzureList(value) {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => flattenAzureList(entry));
  }
  if (!value || typeof value !== 'object') {
    return [];
  }
  if (value.deployment) {
    throw new Error(`Unsupported consumer job shape: deployment ${value.deployment}`);
  }
  if (value.job || value.template) {
    return [value];
  }
  return Object.values(value).flatMap((entry) => flattenAzureList(entry));
}

function testPipelineSafetyGuards() {
  const stagedReleaseEntry = read('.config/release.yml');

  assert.match(stagedReleaseEntry, /dryRun: true/);
  assert.doesNotMatch(stagedReleaseEntry, /dryRun: \$\{\{ parameters\.dryRun \}\}/);
  assert.match(stagedReleaseEntry, /values:\s*\n\s*- VSCodeDeployLAUX/);
  assert.match(stagedReleaseEntry, /releaseApprovalEnvironment: \$\{\{ parameters\.releaseApprovalEnvironment \}\}/);
}

function testDiagnosticsStagingScriptHandlesDirectSuiteLayout(options = {}) {
  const runSuitesTemplate = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const script = extractStageDiagnosticsScript(runSuitesTemplate);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-contract-staging-'));
  try {
    const sourcesDirectory = path.join(tempRoot, 'sources');
    const agentTempDirectory = path.join(tempRoot, 'agent-temp');
    const artifactStagingDirectory = path.join(tempRoot, 'artifact-staging');
    const artifactName = 'linux-unit-tests';
    const suiteId = options.http
      ? 'httpTimeoutLifecycle'
      : options.msn
        ? 'msnWeatherLifecycle'
        : options.privatePlatform
          ? 'createWorkspaceCoreMatrix'
          : 'unitTests';
    const resultRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'results');
    const ogfScenarios = options.privatePlatform
      ? getOgfScenariosForPhase('createWorkspaceCoreMatrix:standard-stateful', {
          passed: true,
          executedVariant: 'standard-stateful',
          platform: options.privatePlatform,
          vscodeVersion: '1.140.0',
          sourceVersion: 'a'.repeat(40),
          buildId: '42',
        })
      : options.msn
        ? []
        : [
            {
              scenarioId: 'ogf-launch-config-generated-name-standard-stateful',
              executedVariant: 'standard-stateful',
              assertionIdentities: ['launch-configuration-name-ends-with-created-logic-app-name'],
            },
          ];
    const scriptsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', 'scripts');
    fs.mkdirSync(scriptsRoot, { recursive: true });
    fs.mkdirSync(agentTempDirectory, { recursive: true });
    const scripts = [
      'vscode-e2e-evidence-report.js',
      'vscode-e2e-evidence-manifest.js',
      'vscode-e2e-evidence-plans.js',
      'stage-vscode-e2e-evidence.js',
      'e2e-cli-batch.js',
      'e2e-cli-path-cleanup.js',
      'family-lifecycle-terminal.js',
      'vscode-lifecycle-acceptance.js',
      'vscode-lifecycle-producer.js',
      ...(options.privatePlatform || options.msn
        ? ['enrich-e2e-traceability.js', 'ogf-e2e-registry.js', 'e2e-cli-terminal.js', 'workspace-prompt-cancel.js']
        : []),
    ];
    stagePipelineFixtureScripts(scriptsRoot, scripts);
    if (options.privatePlatform || options.msn) {
      const scenario = OGF_E2E_SCENARIOS[0];
      fs.writeFileSync(
        path.join(agentTempDirectory, `e2e-traceability-crosswalk-${suiteId}.json`),
        JSON.stringify({
          schemaVersion: 1,
          workspacePromptCancel: {
            scenarioId: 'workspace-prompt-cancel',
            source: {
              system: 'tracking.example.test',
              caseId: 812,
              caseRevision: 3,
              stepMappings: [{ stepId: 'synthetic', stepOrdinal: 4 }],
            },
          },
          scenarios: [
            {
              scenarioId: scenario.scenarioId,
              suiteId: scenario.suiteId,
              expectedPhase: scenario.expectedPhase,
              executedVariant: scenario.executedVariant,
              assertionIdentities: scenario.assertions,
              source: {
                system: 'tracking.example.test',
                caseId: 812,
                caseRevision: 3,
                stepMappings: [{ stepId: 'synthetic', stepOrdinal: 4 }],
              },
            },
          ],
        })
      );
    }
    fs.mkdirSync(resultRoot, { recursive: true });
    const msnJournalName = 'msnWeatherLifecycle.phases-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl';
    const cleanupReportName = 'msnWeatherLifecycle.cleanup-finalization.txt';
    fs.writeFileSync(path.join(resultRoot, cleanupReportName), 'Error: EPERM cleanup Authorization: Bearer raw-cleanup-token\n');
    if (options.msn) {
      fs.writeFileSync(path.join(resultRoot, msnJournalName), '{"phaseId":"msnWeatherLifecycle:run","complete":true}\n');
    }
    fs.writeFileSync(
      path.join(resultRoot, `${suiteId}.json`),
      `${JSON.stringify({
        label: suiteId,
        outcome: options.http ? 'failure' : 'success',
        total: options.msn ? 1 : options.privatePlatform ? 6 : options.http ? 1 : 12,
        passing: options.msn ? 1 : options.privatePlatform ? 6 : options.http ? 0 : 12,
        failing: options.http ? 1 : 0,
        pending: 0,
        ogfScenarios,
      })}\n`
    );
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.junit.xml`), '<testsuite tests="12" failures="0" />\n');
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.summary.md`), '# summary\n');
    fs.writeFileSync(
      path.join(resultRoot, `${suiteId}.terminal-result.json`),
      `${JSON.stringify({
        label: suiteId,
        suiteId,
        complete: true,
        lifecycleFinalized: options.msn ? true : undefined,
        cleanupVerified: true,
        originalProcessClosureVerified: options.msn ? true : undefined,
        processClosureProof: options.msn ? 'retained-original-identities' : undefined,
        exitCode: 0,
        signal: null,
        diagnosticsError: '',
        phaseCompleteness: true,
        expectedPhaseIds: SUITE_REGISTRY[suiteId].expectedPhases,
        observedPhaseIds: SUITE_REGISTRY[suiteId].expectedPhases,
        missingPhaseIds: [],
        unexpectedPhaseIds: [],
        duplicatePhaseIds: [],
        blockedPhaseIds: [],
        ogfScenarios,
        phaseResults: SUITE_REGISTRY[suiteId].expectedPhases.map((phaseId) => ({
          phaseId,
          complete: true,
          cleanupVerified: true,
          exitCode: 0,
          signal: null,
          diagnosticsError: '',
          ...(options.msn && phaseId === 'msnWeatherLifecycle:run' ? { bodyAssertionsPassed: true } : {}),
        })),
        ...(options.msn ? { phaseResultsPath: path.join(resultRoot, msnJournalName) } : {}),
        ...options.terminalOverride,
      })}\n`
    );
    if (options.omitTerminal) {
      fs.unlinkSync(path.join(resultRoot, `${suiteId}.terminal-result.json`));
    }
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.cleanup-ledger.json`), '{"privateProcessIds":[1234]}\n');
    fs.writeFileSync(
      path.join(resultRoot, `admission-context-${suiteId}.json`),
      JSON.stringify({ sourceSHA: 'a'.repeat(40), resolvedVSCodeBuild: options.admissionVersion || '1.140.0' })
    );
    fs.writeFileSync(
      path.join(resultRoot, `${suiteId}.log`),
      'Authorization: Bearer raw-token https://example.test/callback?sig=secret-sas\n'
    );

    const vscodeLogsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'vscode-logs', 'cli', suiteId);
    const screenshotsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'screenshots', 'cli', suiteId);
    const workspaceSnapshotsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'generated-workspaces', suiteId);
    fs.mkdirSync(vscodeLogsRoot, { recursive: true });
    fs.mkdirSync(workspaceSnapshotsRoot, { recursive: true });
    fs.writeFileSync(path.join(vscodeLogsRoot, 'profile.log'), 'already redacted log\n');
    if (options.http) {
      const httpProcessEvidenceRoot = path.join(vscodeLogsRoot, 'owned-processes');
      fs.mkdirSync(httpProcessEvidenceRoot);
      fs.writeFileSync(
        path.join(httpProcessEvidenceRoot, 'owned-processes-fixture.runtime-1.before-teardown.json'),
        '{"processExitVerified":false,"filesystemCleanupVerified":false}\n'
      );
    }
    const screenshotFixture = writeScreenshotSidecarFixture(screenshotsRoot);
    const orderedEvidenceFixture = writeOrderedEvidenceFixture({
      extensionRoot: path.join(sourcesDirectory, 'apps', 'vs-code-designer'),
      suiteId,
      outcome: options.http ? 'failure' : 'success',
      diagnosticFixture: screenshotFixture,
    });
    fs.writeFileSync(path.join(workspaceSnapshotsRoot, 'index.md'), '# redacted workspace\n');
    let cancelRoot;
    if (options.privatePlatform) {
      cancelRoot = path.join(
        sourcesDirectory,
        'apps',
        'vs-code-designer',
        '.vscode-test',
        'evidence',
        suiteId,
        'workspace-cancel-unit-owned'
      );
      fs.mkdirSync(path.join(cancelRoot, 'screenshots'), { recursive: true });
      fs.mkdirSync(path.join(cancelRoot, 'vscode-logs'));
      fs.writeFileSync(path.join(cancelRoot, 'code.log'), 'synthetic contract log, not real UI\n');
      fs.writeFileSync(path.join(cancelRoot, 'cancel.log'), 'synthetic contract log\n');
      for (const name of ['invocation.json', 'wizard-handoff.json']) {
        fs.writeFileSync(
          path.join(cancelRoot, name),
          JSON.stringify({
            schemaVersion: 1,
            invocation: 'unit-owned-staging-only',
            identity: { source: 'a'.repeat(40), run: '42', job: 'contract', platform: options.privatePlatform },
            launch: { executable: 'unit-owned-not-Code', sha256: 'b'.repeat(64) },
            entries: [{ fixture: 'unit-owned-staging-only' }],
          })
        );
      }
      if (options.omitCancelMetadata) {
        fs.unlinkSync(path.join(cancelRoot, options.omitCancelMetadata));
      }
      const names = ['open-folder', 'before', 'after', 'preceding-no'];
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1kAAAAASUVORK5CYII=', 'base64');
      for (const name of names) {
        fs.writeFileSync(path.join(cancelRoot, 'screenshots', `workspace-prompt-cancel-ui-${name}.png`), png);
        fs.writeFileSync(
          path.join(cancelRoot, 'screenshots', `workspace-prompt-cancel-ui-${name}.json`),
          JSON.stringify({
            schemaVersion: 1,
            checkpoint: `workspace-prompt-cancel-ui-${name}`,
            classification: 'evidence',
            verdict: 'accepted',
            target: { owner: 'workbench', opaqueTargetId: 'id-unit', opaqueFrameId: 'id-unit', generation: 1 },
            timing: { samples: 3, captureAttempts: 1 },
            geometry: { viewport: { width: 1, height: 1 } },
            events: [{ name: 'accepted', attempt: 1, generation: 1 }],
          })
        );
      }
      const screenshots = require('./workspace-prompt-cancel').assertRequiredScreenshots(cancelRoot);
      const unitBaseline = {
        files: Array.from({ length: 8 }, (_, index) => ({ name: `unit-${index}.json`, sha256: 'a'.repeat(64) })),
        entries: { app: ['workflow'], vscode: ['launch.json'], workspace: ['app'] },
      };
      fs.writeFileSync(
        path.join(cancelRoot, 'final-result.json'),
        JSON.stringify({
          schemaVersion: 1,
          scenario: 'workspace-prompt-cancel',
          invocationCount: 1,
          complete: true,
          errors: [],
          identity: { source: 'a'.repeat(40), run: '42', job: 'contract', platform: options.privatePlatform },
          code: { version: '1.140.0', sha256: 'c'.repeat(64) },
          observation: {
            realCancelMouseInput: true,
            realPrecedingNoMouseInput: true,
            noReload: true,
            samples: 7,
            initialFiles: unitBaseline.files,
            initialDirectories: unitBaseline.entries,
            postNoDirectories: unitBaseline.entries,
            before: unitBaseline,
            after: unitBaseline,
          },
          originalCodeClose: { code: 0, signal: null },
          processCleanup: { verified: true },
          cleanup: { verified: true },
          screenshots,
        })
      );
      if (options.duplicateCancelRoot) {
        fs.mkdirSync(path.join(path.dirname(cancelRoot), 'workspace-cancel-duplicate'));
      }
    }
    const processEvidenceRoot = path.join(
      sourcesDirectory,
      'apps',
      'vs-code-designer',
      '.vscode-test',
      'lifecycle',
      suiteId,
      'msn-weather-lifecycle'
    );
    const processNames = ['owned-processes-fixture.before-teardown.json', 'owned-processes-fixture.after-teardown.json'];
    fs.mkdirSync(processEvidenceRoot, { recursive: true });
    for (const name of processNames) {
      fs.writeFileSync(path.join(processEvidenceRoot, name), '{"processExitVerified":false,"filesystemCleanupVerified":false}\n');
    }
    fs.writeFileSync(path.join(processEvidenceRoot, 'unrelated.json'), '{"mustNotStage":true}\n');
    const lockObservationName = 'msn-cleanup-observations-control';
    const lockObservationDir = path.join(processEvidenceRoot, lockObservationName);
    fs.mkdirSync(lockObservationDir);
    fs.writeFileSync(path.join(lockObservationDir, 'before-task-teardown.json'), '{"originalProcessClosureVerified":false}\n');

    const stage = () =>
      execFileSync(
        'pwsh',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          script
            .replaceAll('$(Build.ArtifactStagingDirectory)', artifactStagingDirectory)
            .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
            .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
            .replaceAll('$(Build.BuildId)', '42')
            .replaceAll(
              '${{ parameters.platform }}',
              options.admittedPlatform || (options.privatePlatform === 'win32' ? 'windows' : 'linux')
            )
            .replaceAll('${{ parameters.artifactName }}', artifactName)
            .replaceAll('${{ parameters.suiteId }}', suiteId),
        ],
        { stdio: 'pipe', env: { ...process.env, BUILD_SOURCEVERSION: 'a'.repeat(40), BUILD_BUILDID: '42', SYSTEM_JOBID: 'contract' } }
      );
    if (options.expectedPrivateFailure) {
      assert.throws(stage, new RegExp(options.expectedPrivateFailure));
      const failedDiagnosticsRoot = path.join(artifactStagingDirectory, 'vscode-e2e-cli', artifactName);
      assert.ok(fs.existsSync(path.join(failedDiagnosticsRoot, 'results', `${suiteId}.json`)));
      assert.ok(fs.existsSync(path.join(failedDiagnosticsRoot, 'log', `${suiteId}.log`)));
      assert.ok(fs.existsSync(path.join(failedDiagnosticsRoot, 'evidence.html')));
      assert.ok(fs.existsSync(path.join(failedDiagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.md')));
      assert.ok(fs.existsSync(path.join(failedDiagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.json')));
      assert.ok(
        !fs.existsSync(path.join(artifactStagingDirectory, 'vscode-e2e-cli', artifactName, 'private-traceability', `${suiteId}.json`))
      );
      if (options.msn) {
        const stagedCleanup = fs.readFileSync(path.join(failedDiagnosticsRoot, 'log', cleanupReportName), 'utf8');
        assert.match(stagedCleanup, /EPERM cleanup/);
        assert.doesNotMatch(stagedCleanup, /raw-cleanup-token/);
        if (!options.omitTerminal) {
          assert.strictEqual(
            fs.readFileSync(path.join(failedDiagnosticsRoot, 'log', msnJournalName), 'utf8'),
            fs.readFileSync(path.join(resultRoot, msnJournalName), 'utf8')
          );
        }
        assert.strictEqual(
          fs.readFileSync(path.join(failedDiagnosticsRoot, 'log', lockObservationName, 'before-task-teardown.json'), 'utf8'),
          fs.readFileSync(path.join(lockObservationDir, 'before-task-teardown.json'), 'utf8'),
          'Failed MSN staging must preserve read-only lock diagnostics'
        );
        for (const name of processNames) {
          assert.strictEqual(
            fs.readFileSync(path.join(failedDiagnosticsRoot, 'owned-processes', name), 'utf8'),
            fs.readFileSync(path.join(processEvidenceRoot, name), 'utf8'),
            'Failed MSN staging must preserve process observations byte-for-byte'
          );
        }
      }
      return;
    }
    stage();

    const diagnosticsRoot = path.join(artifactStagingDirectory, 'vscode-e2e-cli', artifactName);
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.json`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.junit.xml`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.summary.md`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.terminal-result.json`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `admission-context-${suiteId}.json`)));
    const stagedResult = JSON.parse(fs.readFileSync(path.join(diagnosticsRoot, 'results', `${suiteId}.json`), 'utf-8'));
    const stagedTerminal = JSON.parse(fs.readFileSync(path.join(diagnosticsRoot, 'results', `${suiteId}.terminal-result.json`), 'utf-8'));
    assert.deepStrictEqual(stagedResult.ogfScenarios, ogfScenarios);
    assert.deepStrictEqual(stagedTerminal.ogfScenarios, ogfScenarios);
    if (ogfScenarios.length > 0) {
      assert.strictEqual(stagedResult.ogfScenarios[0].source, undefined);
    }
    if (options.privatePlatform) {
      for (const name of ['invocation.json', 'wizard-handoff.json']) {
        assert.strictEqual(
          fs.readFileSync(path.join(diagnosticsRoot, 'workspace-cancel', name), 'utf8'),
          fs.readFileSync(path.join(cancelRoot, name), 'utf8'),
          'The existing original wizard/Code handoff must be staged byte-for-byte'
        );
      }
      const privateResult = JSON.parse(fs.readFileSync(path.join(diagnosticsRoot, 'private-traceability', `${suiteId}.json`), 'utf-8'));
      assert.strictEqual(privateResult.scenarios[0].source.caseId, 812);
      assert.strictEqual(privateResult.scenarios[0].provenance.platform, options.privatePlatform);
      assert.strictEqual(privateResult.scenarios[0].provenance.sourceVersion, 'a'.repeat(40));
      assert.strictEqual(privateResult.scenarios[0].provenance.buildId, '42');
      assert.doesNotMatch(JSON.stringify(stagedResult), /tracking\.example|synthetic/);
      assert.doesNotMatch(JSON.stringify(stagedTerminal), /tracking\.example|synthetic/);
    }
    assert.ok(
      !fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.cleanup-ledger.json`)),
      'private cleanup ledger must not be published'
    );

    const sanitizedLog = fs.readFileSync(path.join(diagnosticsRoot, 'log', `${suiteId}.log`), 'utf-8');
    assert.doesNotMatch(sanitizedLog, /raw-token|secret-sas/);
    assert.match(sanitizedLog, /<redacted>/);

    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'log', 'vscode-logs', 'profile.log')));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'evidence.html')));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.md')));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.json')));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(diagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.json'), 'utf8')).suiteId, suiteId);
    if (options.http) {
      assert.strictEqual(
        fs.readFileSync(
          path.join(diagnosticsRoot, 'log', 'vscode-logs', 'owned-processes', 'owned-processes-fixture.runtime-1.before-teardown.json'),
          'utf8'
        ),
        '{"processExitVerified":false,"filesystemCleanupVerified":false}\n',
        'HTTP teardown evidence must remain published even when it is nested beside the suite profile logs'
      );
      const reportPath = path.join(diagnosticsRoot, 'HTTP_TIMEOUT_LIFECYCLE_EVIDENCE.md');
      const manifestPath = path.join(diagnosticsRoot, 'HTTP_TIMEOUT_LIFECYCLE_EVIDENCE.json');
      assert.ok(fs.existsSync(reportPath), 'HTTP timeout Markdown evidence must be retained at the artifact root');
      assert.ok(fs.existsSync(manifestPath), 'HTTP timeout machine-readable evidence must be retained at the artifact root');
      const evidenceManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      assert.strictEqual(evidenceManifest.canonicalStepCount, 34);
      assert.strictEqual(evidenceManifest.summary.testResult.outcome, 'failure');
      assert.strictEqual(evidenceManifest.groups[0].steps[0].status, 'not-reached');
      assert.strictEqual(evidenceManifest.diagnosticExtras.length, 1);
      assert.match(fs.readFileSync(reportPath, 'utf8'), /Additional diagnostic screenshots/);
    }
    assertOrderedEvidenceFixturePreserved(diagnosticsRoot, orderedEvidenceFixture);
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'generated-workspaces', 'index.md')));
    if (options.msn) {
      const stagedCleanup = fs.readFileSync(path.join(diagnosticsRoot, 'log', cleanupReportName), 'utf8');
      assert.match(stagedCleanup, /EPERM cleanup/);
      assert.doesNotMatch(stagedCleanup, /raw-cleanup-token/);
      assert.strictEqual(
        fs.readFileSync(path.join(diagnosticsRoot, 'log', msnJournalName), 'utf8'),
        fs.readFileSync(path.join(resultRoot, msnJournalName), 'utf8')
      );
      assert.strictEqual(
        fs.readFileSync(path.join(diagnosticsRoot, 'log', lockObservationName, 'before-task-teardown.json'), 'utf8'),
        fs.readFileSync(path.join(lockObservationDir, 'before-task-teardown.json'), 'utf8')
      );
      assert.deepStrictEqual(fs.readdirSync(path.join(diagnosticsRoot, 'owned-processes')).sort(), processNames.sort());
      for (const name of processNames) {
        assert.strictEqual(
          fs.readFileSync(path.join(diagnosticsRoot, 'owned-processes', name), 'utf8'),
          fs.readFileSync(path.join(processEvidenceRoot, name), 'utf8')
        );
      }
    } else {
      assert.ok(!fs.existsSync(path.join(diagnosticsRoot, 'log', cleanupReportName)));
      assert.ok(!fs.existsSync(path.join(diagnosticsRoot, 'log', lockObservationName)));
      assert.ok(
        !fs.existsSync(path.join(diagnosticsRoot, 'owned-processes')),
        'Other suite diagnostics must not adopt MSN process evidence'
      );
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function testPrivateTraceabilityConfigurationContract() {
  const template = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const validation = template.indexOf('displayName: Validate required private traceability configuration');
  const dependencyRestore = template.indexOf('displayName: Verify and restore exact-run extension dependencies');
  assert.ok(validation > dependencyRestore, 'required private input must be validated before suite GUI startup');
  assert.doesNotMatch(template, /displayName: Prepare VS Code extension dependencies once/);
  assert.strictEqual(
    (template.match(/E2E_TRACEABILITY_CROSSWALK_JSON: \$\(E2E_TRACEABILITY_CROSSWALK_JSON\)/g) || []).length,
    1,
    'secret must not be passed to VS Code or suite runner steps'
  );
  assert.match(template, /private-traceability\/\$\{\{ parameters\.suiteId \}\}\.json/);
  assert.match(template, /if \(\$nativeResult\.outcome -eq 'success'\)/);
  assert.match(template, /--source-version "\$\(\$admissionContext\.sourceSHA\)"/);
  assert.match(template, /--build-id "\$\(Build\.BuildId\)"/);
  assert.match(template, /--platform '\$\{\{ parameters\.platform \}\}'/);
  assert.match(template, /--vscode-version "\$\(\$admissionContext\.resolvedVSCodeBuild\)"/);
}

function testGenericEvidencePipelineContract() {
  const template = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const regenerationStaging = template.indexOf("if ('${{ parameters.suiteId }}' -eq 'workspaceArtifactRegeneration')");
  const multiRootStaging = template.indexOf("if ('${{ parameters.suiteId }}' -eq 'workspaceMultiRoot')", regenerationStaging);
  const manifestStaging = template.indexOf('scripts/stage-vscode-e2e-evidence.js', multiRootStaging);
  const generator = template.indexOf('scripts/vscode-e2e-evidence-report.js', manifestStaging);
  const missingEvidenceFailure = template.indexOf('if ($missingRequiredFiles.Count -gt 0)', generator);
  const strictAcceptance = template.indexOf('scripts/family-lifecycle-terminal.js', generator);
  assert.doesNotMatch(template, /Copy-Item \(Join-Path \$screenshotsRoot '\*'\)/);
  assert.ok(regenerationStaging < multiRootStaging, 'Regeneration staging must precede multi-root staging');
  assert.ok(multiRootStaging < manifestStaging, 'Suite diagnostics must precede ordered evidence staging');
  assert.ok(manifestStaging < generator, 'Manifest allowlisting must precede report generation');
  assert.ok(generator < missingEvidenceFailure, 'Incomplete runs must publish the report before staging fails closed');
  assert.ok(generator < strictAcceptance, 'The report must not replace or follow strict lifecycle acceptance');
  assert.strictEqual((template.match(/scripts\/vscode-e2e-evidence-report\.js/g) || []).length, 1);
  assert.doesNotMatch(
    template.slice(Math.max(0, generator - 200), generator),
    /httpTimeoutLifecycle/,
    'Generic report invocation must not be HTTP guarded'
  );
  assert.match(template, /--suite-id '\$\{\{ parameters\.suiteId \}\}'/);
  assert.match(template, /--artifact-root "\$diagnosticsRoot"/);
  assert.match(template, /--evidence-manifest "\$diagnosticsRoot\/suite-evidence-manifest\.json"/);
  assert.match(template, /throw 'VS Code CLI evidence report generation failed\.'/);
  const coreGuardStart = template.indexOf("if ('${{ parameters.suiteId }}' -eq 'createWorkspaceCoreMatrix')");
  const coreGuardEnd = template.indexOf("if ('${{ parameters.suiteId }}' -eq 'workspaceMultiRoot')", coreGuardStart);
  assert.ok(coreGuardStart >= 0 && coreGuardEnd > coreGuardStart);
  const coreStaging = template.slice(coreGuardStart, coreGuardEnd);
  assert.match(coreStaging, /Split-Path -Parent \$evidenceManifestSource/);
  assert.match(coreStaging, /-Filter 'workspace-cancel-\*'/);
  assert.match(coreStaging, /\$cancelRoots\.Count -eq 1/);
  assert.match(coreStaging, /Workspace Cancel diagnostics root escapes the suite evidence directory/);
  assert.doesNotMatch(coreStaging, /\.vscode-test\/workspace-cancel'/);
  assert.doesNotMatch(
    coreStaging,
    /workspaceMultiRoot/,
    'workspaceMultiRoot staging must not remain nested under createWorkspaceCoreMatrix'
  );
}

function testGitHubCoreCancelContract() {
  const workflow = read('.github/workflows/vscode-e2e.yml');
  const jobStart = workflow.indexOf('  vscode-e2e-cli-create-workspace:');
  const jobEnd = workflow.indexOf('\n  vscode-e2e-cli-create-workspace-report:', jobStart);
  assert.ok(jobStart >= 0 && jobEnd > jobStart, 'GitHub Create Workspace job must be present');
  const job = workflow.slice(jobStart, jobEnd);
  assert.match(job, /apt-get install -y --no-install-recommends[\s\S]*?dbus[\s\S]*?gnome-keyring[\s\S]*?libsecret-tools/);
  assert.match(job, /LA_E2E_CLI_USER_DATA_PARENT="\$short_profile_parent"/);
  assert.match(job, /bash scripts\/run-e2e-cli-linux-secure-session\.sh[\s\S]*?xvfb-run/);
  assert.match(job, /LA_E2E_CLI_REQUIRE_WORKSPACE_CANCEL:.*createWorkspaceCoreMatrix/);

  const uploadStart = job.indexOf('- name: Upload workspace Cancel diagnostics (always)');
  const uploadEnd = job.indexOf('\n      - name:', uploadStart + 1);
  assert.ok(uploadStart >= 0 && uploadEnd > uploadStart, 'GitHub Cancel diagnostics upload step must be present');
  const upload = job.slice(uploadStart, uploadEnd);
  const cancelRoot = 'apps/vs-code-designer/.vscode-test/evidence/createWorkspaceCoreMatrix/workspace-cancel-*/';
  for (const entry of [
    'invocation.json',
    'wizard-handoff.json',
    'final-result.json',
    'code.log',
    'cancel.log',
    'screenshots/',
    'vscode-logs/',
  ]) {
    assert.ok(upload.includes(cancelRoot + entry), `GitHub Cancel diagnostics upload is missing ${entry}`);
  }
  assert.match(upload, /if: always\(\) && matrix\.label == 'createWorkspaceCoreMatrix'/);
  assert.doesNotMatch(upload, /workspace-cancel-\*\/\s*$/m, 'Cancel upload must remain an exact whitelist');
}

function testAllPlatformLaneEvidenceStagingFixtures() {
  const template = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const script = extractStageDiagnosticsScript(template)
    .replaceAll('$(Build.SourceVersion)', 'a'.repeat(40))
    .replaceAll('$(System.JobId)', '44444444-4444-4444-8444-444444444444');
  const lanes = Object.values(SUITE_REGISTRY).flatMap((suite) => suite.platforms.map((platform) => ({ suiteId: suite.id, platform })));
  assert.strictEqual(lanes.length, 23);
  assert.deepStrictEqual(
    [...new Set(lanes.map((lane) => lane.suiteId))],
    Object.keys(SUITE_REGISTRY),
    'Every registered descriptor must have at least one executable platform lane'
  );

  for (const lane of lanes) {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `pipeline-evidence-${lane.platform}-${lane.suiteId}-`));
    try {
      const sourcesDirectory = path.join(tempRoot, 'sources');
      const agentTempDirectory = path.join(tempRoot, 'agent-temp');
      const artifactStagingDirectory = path.join(tempRoot, 'artifact-staging');
      const shortName = `${lane.platform}-${lane.suiteId}`;
      const artifactName = `evidence-${shortName}`;
      const extensionRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer');
      const scriptsRoot = path.join(extensionRoot, 'scripts');
      const resultRoot = path.join(extensionRoot, '.vscode-test', 'results');
      const screenshotsRoot = path.join(extensionRoot, '.vscode-test', 'screenshots', 'cli', lane.suiteId);
      const vscodeLogsRoot = path.join(extensionRoot, '.vscode-test', 'vscode-logs', 'cli', lane.suiteId);
      const workspaceRoot = path.join(extensionRoot, '.vscode-test', 'generated-workspaces', lane.suiteId);
      for (const directory of [scriptsRoot, resultRoot, screenshotsRoot, vscodeLogsRoot, workspaceRoot, agentTempDirectory]) {
        fs.mkdirSync(directory, { recursive: true });
      }
      stagePipelineFixtureScripts(scriptsRoot, [
        'vscode-e2e-evidence-report.js',
        'vscode-lifecycle-acceptance.js',
        'vscode-lifecycle-producer.js',
        'vscode-e2e-evidence-manifest.js',
        'vscode-e2e-evidence-plans.js',
        'stage-vscode-e2e-evidence.js',
        'e2e-cli-batch.js',
        'e2e-cli-path-cleanup.js',
      ]);
      fs.writeFileSync(
        path.join(resultRoot, `${lane.suiteId}.json`),
        `${JSON.stringify({ label: lane.suiteId, outcome: 'failure', total: 1, passing: 0, failing: 1, pending: 0 })}\n`
      );
      fs.writeFileSync(path.join(resultRoot, `${lane.suiteId}.junit.xml`), '<testsuite tests="1" failures="1" />\n');
      fs.writeFileSync(path.join(resultRoot, `${lane.suiteId}.summary.md`), '# failed fixture\n');
      fs.writeFileSync(
        path.join(resultRoot, `${lane.suiteId}.terminal-result.json`),
        `${JSON.stringify({
          label: lane.suiteId,
          complete: false,
          cleanupVerified: false,
          exitCode: 1,
          phaseResults: SUITE_REGISTRY[lane.suiteId].expectedPhases.map((phaseId) => ({
            phaseId,
            complete: false,
            cleanupVerified: false,
            exitCode: 1,
          })),
        })}\n`
      );
      fs.writeFileSync(
        path.join(resultRoot, `admission-context-${lane.suiteId}.json`),
        `${JSON.stringify({ sourceSHA: 'a'.repeat(40), resolvedVSCodeBuild: '1.140.0' })}\n`
      );
      fs.writeFileSync(path.join(resultRoot, `${lane.suiteId}.log`), 'sanitized lane fixture\n');
      fs.writeFileSync(path.join(vscodeLogsRoot, 'profile.log'), 'sanitized profile fixture\n');
      fs.writeFileSync(path.join(workspaceRoot, 'index.md'), '# workspace fixture\n');
      const laneScreenshotFixture = writeScreenshotSidecarFixture(screenshotsRoot);
      writeOrderedEvidenceFixture({
        extensionRoot,
        suiteId: lane.suiteId,
        outcome: 'failure',
        diagnosticFixture: laneScreenshotFixture,
      });

      if (lane.suiteId === 'createWorkspaceCoreMatrix') {
        const cancelRoot = path.join(extensionRoot, '.vscode-test', 'evidence', lane.suiteId, 'workspace-cancel-unit-lane');
        for (const name of ['invocation.json', 'wizard-handoff.json', 'final-result.json']) {
          fs.mkdirSync(cancelRoot, { recursive: true });
          fs.writeFileSync(path.join(cancelRoot, name), '{}\n');
        }
        for (const name of ['code.log', 'cancel.log']) {
          fs.writeFileSync(path.join(cancelRoot, name), 'sanitized\n');
        }
        fs.mkdirSync(path.join(cancelRoot, 'screenshots'));
        fs.mkdirSync(path.join(cancelRoot, 'vscode-logs'));
      }
      if (lane.suiteId === 'workspaceArtifactRegeneration') {
        const regenerationRoot = path.join(extensionRoot, '.vscode-test', `workspace-regeneration-${shortName}`);
        fs.mkdirSync(regenerationRoot, { recursive: true });
        for (const name of [
          'invocation.json',
          'final-result.json',
          'terminal-result.json',
          'cleanup-ledger.json',
          'phase-results.jsonl',
          'code.log',
          'prompt-observations.jsonl',
        ]) {
          fs.writeFileSync(path.join(regenerationRoot, name), name.endsWith('.log') || name.endsWith('.jsonl') ? 'sanitized\n' : '{}\n');
        }
        fs.mkdirSync(path.join(regenerationRoot, 'screenshots'));
        fs.mkdirSync(path.join(regenerationRoot, 'vscode-logs'));
      }
      if (lane.suiteId === 'workspaceMultiRoot') {
        const invocationRoot = path.join(extensionRoot, '.vscode-test', 'lifecycle', 'workspaceMultiRoot', 'multi-root-fixture');
        const multiRootIdentity = {
          source: 'a'.repeat(40),
          run: '42',
          job: '44444444-4444-4444-8444-444444444444',
          platform: lane.platform,
        };
        fs.mkdirSync(invocationRoot, { recursive: true });
        for (const name of ['invocation.json', 'func-bootstrap.json', 'wizard-handoff.json']) {
          fs.writeFileSync(path.join(invocationRoot, name), '{}\n');
        }
        fs.writeFileSync(
          path.join(invocationRoot, 'invocation-sanitized.json'),
          `${JSON.stringify({ schemaVersion: 1, suiteId: 'workspaceMultiRoot', invocation: 'unit-invocation', identity: multiRootIdentity })}\n`
        );
        fs.writeFileSync(
          path.join(invocationRoot, 'phase-starts.jsonl'),
          ['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen']
            .map((phaseId) =>
              JSON.stringify({
                schemaVersion: 1,
                suiteId: 'workspaceMultiRoot',
                invocation: 'unit-invocation',
                identity: multiRootIdentity,
                phaseId,
              })
            )
            .join('\n') + '\n'
        );
        fs.writeFileSync(
          path.join(invocationRoot, 'debug-events.jsonl'),
          '{"kind":"activation","boot":"original-generated-boot","roots":[]}\n'
        );
        fs.writeFileSync(path.join(invocationRoot, 'population-observations.jsonl'), '{"kind":"diagnostic-operation","count":6}\n');
        fs.writeFileSync(
          path.join(invocationRoot, 'design-time-observations.jsonl'),
          '{"kind":"diagnostic-operation","operation":"design-time-spawn","state":{"hostPid":42,"pid":43}}\n'
        );
        fs.writeFileSync(path.join(invocationRoot, 'not-allowlisted.json'), '{"credential":"must-not-stage"}\n');
        fs.writeFileSync(
          path.join(invocationRoot, 'code.log'),
          'D:\\agent\\_work\\1\\s\\private-workspace\\app /home/agent/private-workspace/app token=must-redact\n'
        );
        fs.writeFileSync(
          path.join(invocationRoot, 'final-result.json'),
          `${JSON.stringify(
            {
              schemaVersion: 1,
              suiteId: 'workspaceMultiRoot',
              invocation: 'unit-invocation',
              identity: multiRootIdentity,
              complete: true,
              observationPassed: true,
              evidenceVerified: true,
              diagnosticsVerified: true,
              cleanupVerified: false,
              lifecycleFinalized: true,
              exitCode: 1,
              signal: null,
              expectedPhaseIds: ['workspaceMultiRoot:create', 'workspaceMultiRoot:reopen'],
              observedPhaseIds: ['workspaceMultiRoot:create', 'workspaceMultiRoot:reopen'],
              observation: { roots: ['D:\\private\\alpha', 'D:\\private\\beta'] },
              runtimeRoot: 'D:\\private\\runtime',
              targetId: 'must-not-stage',
            },
            null,
            2
          )}\n`
        );
        fs.mkdirSync(path.join(invocationRoot, 'screenshots'));
        fs.mkdirSync(path.join(invocationRoot, 'vscode-logs'));
        fs.writeFileSync(path.join(invocationRoot, 'vscode-logs', 'private.log'), 'credential=must-not-stage\n');
        const bootstrapProfile = path.join(vscodeLogsRoot, 'workspace-multi-root-bootstrap__unit');
        const verifierProfile = path.join(vscodeLogsRoot, 'lifecycle-startup-unit');
        fs.mkdirSync(bootstrapProfile, { recursive: true });
        fs.mkdirSync(verifierProfile, { recursive: true });
        fs.writeFileSync(path.join(bootstrapProfile, 'profile-log-index.md'), '# bootstrap profile\n');
        fs.writeFileSync(path.join(verifierProfile, 'profile-log-index.md'), '# verifier profile\n');
      }

      const result = runPowerShellScript(
        script
          .replaceAll('$(Build.ArtifactStagingDirectory)', artifactStagingDirectory)
          .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
          .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
          .replaceAll('$(Build.BuildId)', '42')
          .replaceAll('${{ parameters.platform }}', lane.platform === 'win32' ? 'windows' : 'linux')
          .replaceAll('${{ parameters.shortName }}', shortName)
          .replaceAll('${{ parameters.artifactName }}', artifactName)
          .replaceAll('${{ parameters.suiteId }}', lane.suiteId)
      );
      assert.strictEqual(result.status, 0, `${lane.platform}/${lane.suiteId}\n${result.output}`);
      const diagnosticsRoot = path.join(artifactStagingDirectory, 'vscode-e2e-cli', artifactName);
      const manifest = JSON.parse(fs.readFileSync(path.join(diagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.json'), 'utf8'));
      assert.strictEqual(manifest.suiteId, lane.suiteId);
      assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'evidence.html')));
      assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'VS_CODE_CLI_EVIDENCE.md')));
      if (lane.suiteId === 'workspaceMultiRoot') {
        const multiRootDestination = path.join(diagnosticsRoot, 'workspace-multi-root');
        const projection = JSON.parse(fs.readFileSync(path.join(multiRootDestination, 'final-result.json'), 'utf8'));
        assert.deepStrictEqual(projection.observation.roots, ['alpha', 'beta']);
        assert.doesNotMatch(JSON.stringify(projection), /private|runtimeRoot|targetId/);
        const invocationRoot = path.join(extensionRoot, '.vscode-test', 'lifecycle', 'workspaceMultiRoot', 'multi-root-fixture');
        for (const preserved of [
          'phase-starts.jsonl',
          'func-bootstrap.json',
          'debug-events.jsonl',
          'population-observations.jsonl',
          'design-time-observations.jsonl',
        ]) {
          assert.deepStrictEqual(
            fs.readFileSync(path.join(multiRootDestination, preserved)),
            fs.readFileSync(path.join(invocationRoot, preserved)),
            `Original ${preserved} must survive a rejected family's projection byte-for-byte`
          );
        }
        assert.deepStrictEqual(
          JSON.parse(fs.readFileSync(path.join(multiRootDestination, 'invocation.json'), 'utf8')),
          JSON.parse(fs.readFileSync(path.join(invocationRoot, 'invocation-sanitized.json'), 'utf8'))
        );
        const diagnosticStatus = JSON.parse(fs.readFileSync(path.join(multiRootDestination, 'diagnostic-status.json'), 'utf8'));
        assert.deepStrictEqual(diagnosticStatus.phaseStartIds, [
          'runtimeDependencyBootstrap:bootstrap',
          'workspaceMultiRoot:create',
          'workspaceMultiRoot:reopen',
        ]);
        assert.strictEqual(diagnosticStatus.files['wizard-handoff.json'], 'available');
        assert.strictEqual(diagnosticStatus.files['debug-events.jsonl'], 'available');
        assert.strictEqual(diagnosticStatus.notReachedCanSatisfyCompleteness, false);
        assert.strictEqual(diagnosticStatus.producerSanitizedProfileEvidence.length, 2);
        for (const omitted of ['wizard-handoff.json', 'code.log', 'vscode-logs', 'not-allowlisted.json']) {
          assert.ok(!fs.existsSync(path.join(multiRootDestination, omitted)), `Raw multi-root ${omitted} must not be staged`);
        }
      }
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

function testMultiRootBootstrapOnlyStagingContract() {
  const template = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const script = extractStageDiagnosticsScript(template)
    .replaceAll('$(Build.SourceVersion)', 'a'.repeat(40))
    .replaceAll('$(System.JobId)', '44444444-4444-4444-8444-444444444444');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-multi-root-bootstrap-only-'));
  try {
    const sourcesDirectory = path.join(tempRoot, 'sources');
    const agentTempDirectory = path.join(tempRoot, 'agent-temp');
    const artifactStagingDirectory = path.join(tempRoot, 'artifact-staging');
    const artifactName = 'linux-workspace-multi-root';
    const suiteId = 'workspaceMultiRoot';
    const extensionRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer');
    const scriptsRoot = path.join(extensionRoot, 'scripts');
    const resultRoot = path.join(extensionRoot, '.vscode-test', 'results');
    const vscodeLogsRoot = path.join(extensionRoot, '.vscode-test', 'vscode-logs', 'cli', suiteId);
    const workspaceRoot = path.join(extensionRoot, '.vscode-test', 'generated-workspaces', suiteId);
    const screenshotsRoot = path.join(extensionRoot, '.vscode-test', 'screenshots', 'cli', suiteId);
    const invocationRoot = path.join(extensionRoot, '.vscode-test', 'lifecycle', suiteId, 'multi-root-bootstrap-only');
    for (const directory of [scriptsRoot, resultRoot, vscodeLogsRoot, workspaceRoot, screenshotsRoot, invocationRoot, agentTempDirectory]) {
      fs.mkdirSync(directory, { recursive: true });
    }
    stagePipelineFixtureScripts(scriptsRoot, [
      'vscode-e2e-evidence-report.js',
      'vscode-lifecycle-acceptance.js',
      'vscode-lifecycle-producer.js',
      'vscode-e2e-evidence-manifest.js',
      'vscode-e2e-evidence-plans.js',
      'stage-vscode-e2e-evidence.js',
      'e2e-cli-batch.js',
      'e2e-cli-path-cleanup.js',
    ]);
    fs.writeFileSync(
      path.join(resultRoot, `${suiteId}.json`),
      `${JSON.stringify({ label: suiteId, outcome: 'failure', total: 2, passing: 1, failing: 1, pending: 0 })}\n`
    );
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.junit.xml`), '<testsuite tests="2" failures="1" />\n');
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.summary.md`), '# bootstrap-only failure\n');
    fs.writeFileSync(
      path.join(resultRoot, `${suiteId}.terminal-result.json`),
      `${JSON.stringify({
        suiteId,
        complete: false,
        cleanupVerified: false,
        exitCode: 1,
        phaseResults: [
          {
            phaseId: 'runtimeDependencyBootstrap:bootstrap',
            complete: false,
            cleanupVerified: true,
            exitCode: 0,
            diagnosticsError: '',
          },
        ],
      })}\n`
    );
    fs.writeFileSync(
      path.join(resultRoot, `admission-context-${suiteId}.json`),
      `${JSON.stringify({ sourceSHA: 'a'.repeat(40), resolvedVSCodeBuild: '1.151.1' })}\n`
    );
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.log`), 'sanitized bootstrap-only log\n');
    fs.writeFileSync(path.join(workspaceRoot, 'index.md'), '# no workspace created\n');
    const bootstrapProfile = path.join(vscodeLogsRoot, 'workspace-multi-root-bootstrap__unit');
    const verifierProfile = path.join(vscodeLogsRoot, 'lifecycle-startup-unit');
    fs.mkdirSync(bootstrapProfile, { recursive: true });
    fs.mkdirSync(verifierProfile, { recursive: true });
    fs.writeFileSync(path.join(bootstrapProfile, 'profile-log-index.md'), '# bootstrap\n');
    fs.writeFileSync(path.join(verifierProfile, 'profile-log-index.md'), '# verifier\n');
    const screenshotFixture = writeScreenshotSidecarFixture(screenshotsRoot);
    writeOrderedEvidenceFixture({ extensionRoot, suiteId, outcome: 'failure', diagnosticFixture: screenshotFixture });
    const resetOrderedEvidence = () => {
      fs.rmSync(path.join(extensionRoot, '.vscode-test', 'evidence', suiteId), { recursive: true, force: true });
      writeOrderedEvidenceFixture({ extensionRoot, suiteId, outcome: 'failure', diagnosticFixture: screenshotFixture });
    };
    const runStagingScenario = (name) => {
      const stagingDirectory = path.join(tempRoot, `artifact-staging-${name}`);
      const result = runPowerShellScript(
        script
          .replaceAll('$(Build.ArtifactStagingDirectory)', stagingDirectory)
          .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
          .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
          .replaceAll('$(Build.BuildId)', '42')
          .replaceAll('${{ parameters.platform }}', 'linux')
          .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
          .replaceAll('${{ parameters.artifactName }}', artifactName)
          .replaceAll('${{ parameters.suiteId }}', suiteId)
      );
      return {
        result,
        familyRoot: path.join(stagingDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root'),
      };
    };

    fs.writeFileSync(
      path.join(invocationRoot, 'invocation-sanitized.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'bootstrap-only-invocation',
        identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
      })}\n`
    );
    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'bootstrap-only-invocation',
        identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
        phaseId: 'runtimeDependencyBootstrap:bootstrap',
      })}\n`
    );
    fs.writeFileSync(
      path.join(invocationRoot, 'func-bootstrap.json'),
      '{"schemaVersion":1,"phaseId":"runtimeDependencyBootstrap:bootstrap"}\n'
    );
    fs.writeFileSync(
      path.join(invocationRoot, 'final-result.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'bootstrap-only-invocation',
        identity: {
          source: 'a'.repeat(40),
          run: '42',
          job: '44444444-4444-4444-8444-444444444444',
          platform: 'linux',
        },
        complete: false,
        observationPassed: false,
        evidenceVerified: false,
        diagnosticsVerified: false,
        cleanupVerified: false,
        lifecycleFinalized: true,
        exitCode: 1,
        signal: null,
        expectedPhaseIds: SUITE_REGISTRY[suiteId].expectedPhases,
        observedPhaseIds: ['runtimeDependencyBootstrap:bootstrap'],
        observation: { roots: [] },
      })}\n`
    );

    const result = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', artifactStagingDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.strictEqual(result.status, 0, result.output);

    const diagnosticsRoot = path.join(artifactStagingDirectory, 'vscode-e2e-cli', artifactName);
    const familyDestination = path.join(diagnosticsRoot, 'workspace-multi-root');
    assert.ok(fs.existsSync(path.join(familyDestination, 'invocation.json')));
    assert.ok(fs.existsSync(path.join(familyDestination, 'func-bootstrap.json')));
    assert.ok(fs.existsSync(path.join(familyDestination, 'phase-starts.jsonl')));
    assert.ok(
      fs.existsSync(path.join(diagnosticsRoot, 'log', 'vscode-logs', 'workspace-multi-root-bootstrap__unit', 'profile-log-index.md'))
    );
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'log', 'vscode-logs', 'lifecycle-startup-unit', 'profile-log-index.md')));
    for (const later of ['wizard-handoff.json', 'debug-events.jsonl', 'code.log', 'vscode-logs']) {
      assert.ok(!fs.existsSync(path.join(familyDestination, later)), `${later} must not be fabricated for bootstrap-only failure`);
    }
    const status = JSON.parse(fs.readFileSync(path.join(familyDestination, 'diagnostic-status.json'), 'utf8'));
    assert.deepStrictEqual(status.phaseStartIds, ['runtimeDependencyBootstrap:bootstrap']);
    assert.strictEqual(status.files['wizard-handoff.json'], 'not-reached-create');
    assert.strictEqual(status.files['debug-events.jsonl'], 'not-reached-reopen');
    assert.strictEqual(status.files['code.log'], 'not-reached-reopen');
    assert.strictEqual(status.files['vscode-logs'], 'not-reached-reopen');
    assert.strictEqual(status.notReachedCanSatisfyCompleteness, false);
    assert.strictEqual(status.complete, false);
    const stagedResult = JSON.parse(fs.readFileSync(path.join(diagnosticsRoot, 'results', `${suiteId}.json`), 'utf8'));
    assert.strictEqual(stagedResult.outcome, 'failure');
    assert.strictEqual(stagedResult.passing, 1);
    assert.strictEqual(stagedResult.failing, 1);

    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'foreign-invocation',
        identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
        phaseId: 'runtimeDependencyBootstrap:bootstrap',
      })}\n`
    );
    resetOrderedEvidence();
    const rejectedStagingDirectory = path.join(tempRoot, 'artifact-staging-rejected');
    const rejected = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', rejectedStagingDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(rejected.status, 0);
    assert.match(rejected.output, /phase-start marker is stale, malformed or bound to another invocation/);
    const rejectedStatus = JSON.parse(
      fs.readFileSync(
        path.join(rejectedStagingDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'diagnostic-status.json'),
        'utf8'
      )
    );
    assert.ok(rejectedStatus.validationErrors.some((error) => /phase-start marker is stale/.test(error)));

    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'bootstrap-only-invocation',
        identity: {},
        phaseId: 'runtimeDependencyBootstrap:bootstrap',
      })}\n`
    );
    resetOrderedEvidence();
    const emptyPhaseIdentityDirectory = path.join(tempRoot, 'artifact-staging-empty-phase-identity');
    const emptyPhaseIdentity = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', emptyPhaseIdentityDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(emptyPhaseIdentity.status, 0);
    assert.match(emptyPhaseIdentity.output, /phase-start marker is stale, malformed or bound to another invocation/);
    const emptyPhaseIdentityStatus = JSON.parse(
      fs.readFileSync(
        path.join(emptyPhaseIdentityDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'diagnostic-status.json'),
        'utf8'
      )
    );
    assert.strictEqual(emptyPhaseIdentityStatus.complete, false);
    assert.ok(emptyPhaseIdentityStatus.validationErrors.some((error) => /phase-start marker is stale/.test(error)));

    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'bootstrap-only-invocation',
        identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
        phaseId: 'runtimeDependencyBootstrap:bootstrap',
      })}\n`
    );
    const completeFinal = JSON.parse(fs.readFileSync(path.join(invocationRoot, 'final-result.json'), 'utf8'));
    completeFinal.complete = true;
    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify(completeFinal)}\n`);
    resetOrderedEvidence();
    const truncatedCompleteStagingDirectory = path.join(tempRoot, 'artifact-staging-truncated-complete');
    const truncatedComplete = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', truncatedCompleteStagingDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(truncatedComplete.status, 0);
    assert.match(truncatedComplete.output, /Complete multi-root evidence requires the full ordered phase-start sequence/);
    const truncatedStatus = JSON.parse(
      fs.readFileSync(
        path.join(truncatedCompleteStagingDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'diagnostic-status.json'),
        'utf8'
      )
    );
    assert.ok(truncatedStatus.validationErrors.some((error) => /full ordered phase-start sequence/.test(error)));
    assert.strictEqual(truncatedStatus.complete, false);
    const truncatedProjection = JSON.parse(
      fs.readFileSync(
        path.join(truncatedCompleteStagingDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'final-result.json'),
        'utf8'
      )
    );
    assert.strictEqual(truncatedProjection.complete, false);

    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      ['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen']
        .map((phaseId) =>
          JSON.stringify({
            schemaVersion: 1,
            suiteId,
            invocation: 'bootstrap-only-invocation',
            identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
            phaseId,
          })
        )
        .join('\n') + '\n'
    );
    completeFinal.complete = true;
    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify(completeFinal)}\n`);
    resetOrderedEvidence();
    const completeMissingEvidenceDirectory = path.join(tempRoot, 'artifact-staging-complete-missing-evidence');
    const completeMissingEvidence = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', completeMissingEvidenceDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(completeMissingEvidence.status, 0);
    assert.match(completeMissingEvidence.output, /wizard-handoff\.json/);
    const completeMissingEvidenceRoot = path.join(completeMissingEvidenceDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root');
    const completeMissingStatus = JSON.parse(fs.readFileSync(path.join(completeMissingEvidenceRoot, 'diagnostic-status.json'), 'utf8'));
    const completeMissingProjection = JSON.parse(fs.readFileSync(path.join(completeMissingEvidenceRoot, 'final-result.json'), 'utf8'));
    assert.strictEqual(completeMissingStatus.complete, false);
    assert.strictEqual(completeMissingProjection.complete, false);
    assert.strictEqual(completeMissingStatus.files['wizard-handoff.json'], 'missing-after-phase-start');

    const validIdentity = {
      source: 'a'.repeat(40),
      run: '42',
      job: '44444444-4444-4444-8444-444444444444',
      platform: 'linux',
    };
    const writeBoundProvenance = (identity, finalOverrides = {}) => {
      fs.writeFileSync(
        path.join(invocationRoot, 'invocation-sanitized.json'),
        `${JSON.stringify({ schemaVersion: 1, suiteId, invocation: 'bootstrap-only-invocation', identity })}\n`
      );
      fs.writeFileSync(
        path.join(invocationRoot, 'phase-starts.jsonl'),
        ['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen']
          .map((phaseId) =>
            JSON.stringify({
              schemaVersion: 1,
              suiteId,
              invocation: 'bootstrap-only-invocation',
              identity,
              phaseId,
            })
          )
          .join('\n') + '\n'
      );
      fs.writeFileSync(
        path.join(invocationRoot, 'final-result.json'),
        `${JSON.stringify({ ...completeFinal, complete: true, invocation: 'bootstrap-only-invocation', identity, ...finalOverrides })}\n`
      );
    };
    fs.writeFileSync(path.join(invocationRoot, 'wizard-handoff.json'), '{}\n');
    fs.writeFileSync(path.join(invocationRoot, 'debug-events.jsonl'), '{"kind":"activation"}\n');
    fs.writeFileSync(path.join(invocationRoot, 'code.log'), 'sanitized code log\n');
    fs.mkdirSync(path.join(invocationRoot, 'vscode-logs'));

    writeBoundProvenance(validIdentity);
    const validInvocation = JSON.parse(fs.readFileSync(path.join(invocationRoot, 'invocation-sanitized.json'), 'utf8'));
    fs.writeFileSync(path.join(invocationRoot, 'invocation-sanitized.json'), `${JSON.stringify([validInvocation])}\n`);
    resetOrderedEvidence();
    const arrayInvocation = runStagingScenario('array-invocation');
    assert.notStrictEqual(arrayInvocation.result.status, 0);
    assert.match(arrayInvocation.result.output, /sanitized invocation is malformed or unbound/);
    const arrayInvocationStatus = JSON.parse(fs.readFileSync(path.join(arrayInvocation.familyRoot, 'diagnostic-status.json'), 'utf8'));
    const arrayInvocationProjection = JSON.parse(fs.readFileSync(path.join(arrayInvocation.familyRoot, 'final-result.json'), 'utf8'));
    assert.strictEqual(arrayInvocationStatus.complete, false);
    assert.strictEqual(arrayInvocationProjection.complete, false);

    writeBoundProvenance(validIdentity);
    const bootstrapMarker = {
      schemaVersion: 1,
      suiteId,
      invocation: 'bootstrap-only-invocation',
      identity: validIdentity,
      phaseId: 'runtimeDependencyBootstrap:bootstrap',
    };
    fs.writeFileSync(path.join(invocationRoot, 'phase-starts.jsonl'), `${JSON.stringify([bootstrapMarker])}\n`);
    resetOrderedEvidence();
    const arrayPhaseMarker = runStagingScenario('array-phase-marker');
    assert.notStrictEqual(arrayPhaseMarker.result.status, 0);
    assert.match(arrayPhaseMarker.result.output, /phase-start marker must be one non-array object/);
    const arrayPhaseMarkerStatus = JSON.parse(fs.readFileSync(path.join(arrayPhaseMarker.familyRoot, 'diagnostic-status.json'), 'utf8'));
    const arrayPhaseMarkerProjection = JSON.parse(fs.readFileSync(path.join(arrayPhaseMarker.familyRoot, 'final-result.json'), 'utf8'));
    assert.strictEqual(arrayPhaseMarkerStatus.complete, false);
    assert.strictEqual(arrayPhaseMarkerProjection.complete, false);

    writeBoundProvenance(validIdentity);
    const validFinalResult = JSON.parse(fs.readFileSync(path.join(invocationRoot, 'final-result.json'), 'utf8'));
    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify([validFinalResult])}\n`);
    resetOrderedEvidence();
    const arrayFinalResult = runStagingScenario('array-final-result');
    assert.notStrictEqual(arrayFinalResult.result.status, 0);
    assert.match(arrayFinalResult.result.output, /final result must be one non-array object/);
    const arrayFinalResultStatus = JSON.parse(fs.readFileSync(path.join(arrayFinalResult.familyRoot, 'diagnostic-status.json'), 'utf8'));
    assert.strictEqual(arrayFinalResultStatus.complete, false);
    assert.strictEqual(arrayFinalResultStatus.finalResult, 'invalid-shape');

    for (const invalidKind of ['identity-array', 'numeric-run', 'run-array']) {
      for (const target of ['invocation', 'phase', 'final']) {
        writeBoundProvenance(validIdentity);
        const invalidIdentity =
          invalidKind === 'identity-array' ? [validIdentity] : { ...validIdentity, run: invalidKind === 'numeric-run' ? 42 : ['42'] };
        if (target === 'invocation') {
          const value = JSON.parse(fs.readFileSync(path.join(invocationRoot, 'invocation-sanitized.json'), 'utf8'));
          value.identity = invalidIdentity;
          fs.writeFileSync(path.join(invocationRoot, 'invocation-sanitized.json'), `${JSON.stringify(value)}\n`);
        } else if (target === 'phase') {
          const values = fs.readFileSync(path.join(invocationRoot, 'phase-starts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
          values[0].identity = invalidIdentity;
          fs.writeFileSync(path.join(invocationRoot, 'phase-starts.jsonl'), `${values.map((value) => JSON.stringify(value)).join('\n')}\n`);
        } else {
          const value = JSON.parse(fs.readFileSync(path.join(invocationRoot, 'final-result.json'), 'utf8'));
          value.identity = invalidIdentity;
          fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify(value)}\n`);
        }
        resetOrderedEvidence();
        const invalidNestedProvenance = runStagingScenario(`${invalidKind}-${target}`);
        assert.notStrictEqual(invalidNestedProvenance.result.status, 0);
        const invalidNestedStatus = JSON.parse(
          fs.readFileSync(path.join(invalidNestedProvenance.familyRoot, 'diagnostic-status.json'), 'utf8')
        );
        const invalidNestedProjection = JSON.parse(
          fs.readFileSync(path.join(invalidNestedProvenance.familyRoot, 'final-result.json'), 'utf8')
        );
        assert.strictEqual(invalidNestedStatus.complete, false);
        assert.strictEqual(invalidNestedProjection.complete, false);
        assert.ok(invalidNestedStatus.validationErrors.length > 0);
      }
    }

    for (const [name, overrides, invalidField] of [
      ['string-complete', { complete: 'true' }, 'complete'],
      ['numeric-complete', { complete: 1 }, 'complete'],
      ['numeric-evidence', { evidenceVerified: 1 }, 'evidenceVerified'],
    ]) {
      writeBoundProvenance(validIdentity, overrides);
      resetOrderedEvidence();
      const truthyBoolean = runStagingScenario(name);
      assert.notStrictEqual(truthyBoolean.result.status, 0);
      assert.match(truthyBoolean.result.output, /boolean fields must be JSON booleans/);
      const truthyBooleanStatus = JSON.parse(fs.readFileSync(path.join(truthyBoolean.familyRoot, 'diagnostic-status.json'), 'utf8'));
      const truthyBooleanProjection = JSON.parse(fs.readFileSync(path.join(truthyBoolean.familyRoot, 'final-result.json'), 'utf8'));
      assert.strictEqual(truthyBooleanStatus.complete, false);
      assert.strictEqual(truthyBooleanProjection.complete, false);
      assert.strictEqual(typeof truthyBooleanProjection[invalidField], 'boolean');
      assert.strictEqual(truthyBooleanProjection[invalidField], false);
    }

    writeBoundProvenance(validIdentity, { invocation: undefined, identity: undefined });
    resetOrderedEvidence();
    const missingFinalProvenance = runStagingScenario('missing-final-provenance');
    assert.notStrictEqual(missingFinalProvenance.result.status, 0);
    assert.match(missingFinalProvenance.result.output, /final result provenance is missing/);
    const missingFinalProvenanceStatus = JSON.parse(
      fs.readFileSync(path.join(missingFinalProvenance.familyRoot, 'diagnostic-status.json'), 'utf8')
    );
    const missingFinalProvenanceProjection = JSON.parse(
      fs.readFileSync(path.join(missingFinalProvenance.familyRoot, 'final-result.json'), 'utf8')
    );
    assert.strictEqual(missingFinalProvenanceStatus.complete, false);
    assert.strictEqual(missingFinalProvenanceProjection.complete, false);

    for (const [name, identity] of [
      ['source', { ...validIdentity, source: 'b'.repeat(40) }],
      ['run', { ...validIdentity, run: '43' }],
      ['job', { ...validIdentity, job: '55555555-5555-4555-8555-555555555555' }],
      ['platform', { ...validIdentity, platform: 'win32' }],
    ]) {
      writeBoundProvenance(identity);
      resetOrderedEvidence();
      const foreign = runStagingScenario(`foreign-${name}`);
      assert.notStrictEqual(foreign.result.status, 0);
      assert.match(foreign.result.output, /does not match the current pipeline source, run, job and lane/);
      const foreignStatus = JSON.parse(fs.readFileSync(path.join(foreign.familyRoot, 'diagnostic-status.json'), 'utf8'));
      const foreignProjection = JSON.parse(fs.readFileSync(path.join(foreign.familyRoot, 'final-result.json'), 'utf8'));
      assert.strictEqual(foreignStatus.complete, false);
      assert.strictEqual(foreignProjection.complete, false);
    }

    writeBoundProvenance(validIdentity);
    fs.rmSync(path.join(invocationRoot, 'final-result.json'));
    fs.mkdirSync(path.join(invocationRoot, 'final-result.json'));
    resetOrderedEvidence();
    const directoryFinal = runStagingScenario('directory-final');
    assert.notStrictEqual(directoryFinal.result.status, 0);
    const directoryFinalStatus = JSON.parse(fs.readFileSync(path.join(directoryFinal.familyRoot, 'diagnostic-status.json'), 'utf8'));
    assert.strictEqual(directoryFinalStatus.finalResult, 'invalid-object-type');
    assert.strictEqual(directoryFinalStatus.complete, false);

    fs.rmSync(path.join(invocationRoot, 'final-result.json'), { recursive: true, force: true });
    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), '{"malformed":');
    resetOrderedEvidence();
    const malformedFinal = runStagingScenario('malformed-final');
    assert.notStrictEqual(malformedFinal.result.status, 0);
    const malformedFinalStatus = JSON.parse(fs.readFileSync(path.join(malformedFinal.familyRoot, 'diagnostic-status.json'), 'utf8'));
    assert.strictEqual(malformedFinalStatus.finalResult, 'invalid-json');
    assert.strictEqual(malformedFinalStatus.complete, false);

    writeBoundProvenance(validIdentity);
    fs.rmSync(path.join(invocationRoot, 'wizard-handoff.json'), { force: true });
    fs.mkdirSync(path.join(invocationRoot, 'wizard-handoff.json'));
    fs.rmSync(path.join(invocationRoot, 'vscode-logs'), { recursive: true, force: true });
    fs.writeFileSync(path.join(invocationRoot, 'vscode-logs'), 'wrong object type\n');
    resetOrderedEvidence();
    const wrongObjectTypesDirectory = path.join(tempRoot, 'artifact-staging-wrong-object-types');
    const wrongObjectTypes = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', wrongObjectTypesDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(wrongObjectTypes.status, 0);
    assert.match(wrongObjectTypes.output, /expected Leaf/);
    assert.match(wrongObjectTypes.output, /expected Container/);
    const wrongObjectTypesRoot = path.join(wrongObjectTypesDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root');
    const wrongObjectTypesStatus = JSON.parse(fs.readFileSync(path.join(wrongObjectTypesRoot, 'diagnostic-status.json'), 'utf8'));
    const wrongObjectTypesProjection = JSON.parse(fs.readFileSync(path.join(wrongObjectTypesRoot, 'final-result.json'), 'utf8'));
    assert.strictEqual(wrongObjectTypesStatus.files['wizard-handoff.json'], 'invalid-object-type-after-phase-start');
    assert.strictEqual(wrongObjectTypesStatus.files['vscode-logs'], 'invalid-object-type-after-phase-start');
    assert.strictEqual(wrongObjectTypesStatus.complete, false);
    assert.strictEqual(wrongObjectTypesProjection.complete, false);
    fs.rmSync(path.join(invocationRoot, 'wizard-handoff.json'), { recursive: true, force: true });
    fs.rmSync(path.join(invocationRoot, 'debug-events.jsonl'), { force: true });
    fs.rmSync(path.join(invocationRoot, 'code.log'), { force: true });
    fs.rmSync(path.join(invocationRoot, 'vscode-logs'), { force: true });

    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      ['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create']
        .map((phaseId) =>
          JSON.stringify({
            schemaVersion: 1,
            suiteId,
            invocation: 'bootstrap-only-invocation',
            identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
            phaseId,
          })
        )
        .join('\n') + '\n'
    );
    completeFinal.complete = false;
    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify(completeFinal)}\n`);
    resetOrderedEvidence();
    const missingCreateEvidenceDirectory = path.join(tempRoot, 'artifact-staging-create-started-missing-handoff');
    const missingCreateEvidence = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', missingCreateEvidenceDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(missingCreateEvidence.status, 0);
    assert.match(missingCreateEvidence.output, /wizard-handoff\.json/);
    const missingCreateStatus = JSON.parse(
      fs.readFileSync(
        path.join(missingCreateEvidenceDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'diagnostic-status.json'),
        'utf8'
      )
    );
    assert.strictEqual(missingCreateStatus.files['wizard-handoff.json'], 'missing-after-phase-start');
    assert.notStrictEqual(missingCreateStatus.files['wizard-handoff.json'], 'not-reached-create');

    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        suiteId,
        invocation: 'bootstrap-only-invocation',
        identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
        phaseId: 'runtimeDependencyBootstrap:bootstrap',
      })}\n`
    );
    fs.rmSync(path.join(invocationRoot, 'final-result.json'));
    resetOrderedEvidence();
    const missingFinalDirectory = path.join(tempRoot, 'artifact-staging-missing-final');
    const missingFinal = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', missingFinalDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(missingFinal.status, 0);
    assert.match(missingFinal.output, /final-result\.json/);
    const missingFinalStatus = JSON.parse(
      fs.readFileSync(
        path.join(missingFinalDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'diagnostic-status.json'),
        'utf8'
      )
    );
    assert.strictEqual(missingFinalStatus.finalResult, 'missing');
    assert.strictEqual(missingFinalStatus.complete, false);

    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify(completeFinal)}\n`);
    fs.writeFileSync(
      path.join(invocationRoot, 'invocation-sanitized.json'),
      `${JSON.stringify({ schemaVersion: 1, suiteId, invocation: 'bootstrap-only-invocation', identity: {} })}\n`
    );
    resetOrderedEvidence();
    const malformedInvocationDirectory = path.join(tempRoot, 'artifact-staging-malformed-invocation');
    const malformedInvocation = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', malformedInvocationDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('$(Build.BuildId)', '42')
        .replaceAll('${{ parameters.platform }}', 'linux')
        .replaceAll('${{ parameters.shortName }}', 'linux-workspace-multi-root')
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(malformedInvocation.status, 0);
    assert.match(malformedInvocation.output, /sanitized invocation is malformed or unbound/);
    const malformedInvocationStatus = JSON.parse(
      fs.readFileSync(
        path.join(malformedInvocationDirectory, 'vscode-e2e-cli', artifactName, 'workspace-multi-root', 'diagnostic-status.json'),
        'utf8'
      )
    );
    assert.ok(malformedInvocationStatus.validationErrors.some((error) => /sanitized invocation is malformed/.test(error)));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function testRegenerationDiagnosticStagingFixtures() {
  const script = extractStageDiagnosticsScript(read('.config/templates/vscode-e2e-cli-run-suite.yml'));
  const begin = script.indexOf("if ('${{ parameters.suiteId }}' -eq 'workspaceArtifactRegeneration')");
  const end = script.indexOf("if ('${{ parameters.suiteId }}' -eq 'msnWeatherLifecycle'", begin);
  assert.ok(begin >= 0 && end > begin, 'Expected a separate regeneration staging block');
  const block = script.slice(begin, end);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-regeneration-diagnostics-'));
  try {
    const source = path.join(root, 'source');
    const evidenceManifest = path.join(root, 'suite-evidence-manifest.json');
    const evidenceInvocation = 'workspaceArtifactRegeneration-33333333-3333-4333-8333-333333333333';
    const pipelineEnv = {
      BUILD_SOURCEVERSION: 'a'.repeat(40),
      BUILD_BUILDID: '42',
      SYSTEM_JOBID: '44444444-4444-4444-8444-444444444444',
      SYSTEM_JOBATTEMPT: '1',
    };
    const identity = regenerationDiagnosticIdentity(pipelineEnv, evidenceInvocation);
    fs.mkdirSync(source);
    fs.writeFileSync(
      evidenceManifest,
      JSON.stringify({
        schemaVersion: 2,
        kind: 'logicappsux.vscodeE2E.orderedEvidence',
        suiteId: 'workspaceArtifactRegeneration',
        invocation: evidenceInvocation,
        platform: process.platform,
      })
    );
    for (const name of [
      'invocation.json',
      'final-result.json',
      'terminal-result.json',
      'cleanup-ledger.json',
      'phase-results.jsonl',
      'code.log',
      'prompt-observations.jsonl',
    ]) {
      fs.writeFileSync(
        path.join(source, name),
        name === 'invocation.json'
          ? JSON.stringify({ schemaVersion: 1, invocation: '11111111-1111-4111-8111-111111111111', identity })
          : '{}\n'
      );
    }
    fs.writeFileSync(path.join(source, 'vscode-single-product-events.jsonl'), '{"raw":"synthetic-private-do-not-stage"}\n');
    const phaseNames = SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases
      .filter((name) => name !== 'workspaceArtifactRegeneration:create')
      .map((name) => name.slice('workspaceArtifactRegeneration:'.length));
    publishProductDiagnostics(source, phaseNames, true, identity);
    const run = (name, enabled, nodeUnavailable = false, overrides = {}) => {
      const logDestination = path.join(root, name);
      fs.mkdirSync(logDestination);
      const powershell = [
        "$ErrorActionPreference = 'Stop'",
        ...(nodeUnavailable ? ['function Get-Command { return $null }'] : []),
        '$regenerationEvidenceRoot = $env:REGEN_SOURCE',
        '$logDestination = $env:REGEN_LOG',
        '$evidenceManifestSource = $env:REGEN_MANIFEST',
        '$missingRequiredFiles = @()',
        'function Redact-DiagnosticText { param([string]$Value) return $Value }',
        block
          .replaceAll('${{ parameters.suiteId }}', 'workspaceArtifactRegeneration')
          .replaceAll('${{ parameters.diagnosticOnly }}', enabled ? 'true' : 'false')
          .replaceAll('$(Build.SourcesDirectory)', repoRoot),
        'Write-Output ("missing=" + $missingRequiredFiles.Count)',
      ].join('\n');
      const result = runPowerShellScript(powershell, {
        ...pipelineEnv,
        REGEN_SOURCE: source,
        REGEN_LOG: logDestination,
        REGEN_MANIFEST: evidenceManifest,
        ...overrides,
      });
      assert.strictEqual(result.status, 0, result.output);
      return { result, destination: path.join(logDestination, 'regeneration') };
    };

    const canonical = run('canonical', false);
    assert.match(canonical.result.output, /missing=0/);
    assert.strictEqual(fs.existsSync(path.join(canonical.destination, 'regeneration-diagnostics.jsonl')), false);

    const diagnostic = run('diagnostic', true);
    assert.match(diagnostic.result.output, /missing=0/);
    const staged = fs.readFileSync(path.join(diagnostic.destination, 'regeneration-diagnostics.jsonl'), 'utf8');
    assert.doesNotMatch(staged, /synthetic-private/);
    assert.strictEqual(fs.existsSync(path.join(diagnostic.destination, 'vscode-single-product-events.jsonl')), false);

    for (const [name, overrides] of [
      ['different-attempt', { SYSTEM_JOBATTEMPT: '2' }],
      ['missing-attempt', { SYSTEM_JOBATTEMPT: '' }],
      ['different-job', { SYSTEM_JOBID: '55555555-5555-4555-8555-555555555555' }],
    ]) {
      const stale = run(name, true, false, overrides);
      assert.match(stale.result.output, /missing=1/);
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(stale.destination, 'regeneration-diagnostics.jsonl'), 'utf8')).reason,
        'aggregate-missing-or-invalid'
      );
    }

    const otherManifest = path.join(root, 'other-evidence-manifest.json');
    const other = JSON.parse(fs.readFileSync(evidenceManifest, 'utf8'));
    other.invocation = 'workspaceArtifactRegeneration-66666666-6666-4666-8666-666666666666';
    fs.writeFileSync(otherManifest, JSON.stringify(other));
    const wrongManifest = run('different-invocation', true, false, { REGEN_MANIFEST: otherManifest });
    assert.match(wrongManifest.result.output, /missing=1/);

    const noNode = run('no-node', true, true);
    assert.match(noNode.result.output, /node-unavailable/);
    assert.match(noNode.result.output, /missing=1/);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(noNode.destination, 'regeneration-diagnostics.jsonl'), 'utf8')).reason,
      'aggregate-missing-or-invalid'
    );

    fs.appendFileSync(path.join(source, 'regeneration-diagnostics.jsonl'), '{"synthetic-private":"raw"}\n');
    const invalid = run('invalid', true);
    assert.match(invalid.result.output, /missing=1/);
    const status = JSON.parse(fs.readFileSync(path.join(invalid.destination, 'regeneration-diagnostics.jsonl'), 'utf8'));
    assert.deepStrictEqual(status, {
      schemaVersion: 1,
      type: 'publication',
      availability: 'unavailable',
      reason: 'aggregate-missing-or-invalid',
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testDiagnosticsStagingScriptPreservesEvidenceBeforeFailing() {
  const runSuitesTemplate = read('.config/templates/vscode-e2e-cli-run-suite.yml');
  const script = extractStageDiagnosticsScript(runSuitesTemplate);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-contract-staging-incomplete-'));
  try {
    const sourcesDirectory = path.join(tempRoot, 'sources');
    const agentTempDirectory = path.join(tempRoot, 'agent-temp');
    const artifactStagingDirectory = path.join(tempRoot, 'artifact-staging');
    const artifactName = 'linux-unit-tests';
    const suiteId = 'unitTests';
    const scriptsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', 'scripts');
    const resultRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'results');
    fs.mkdirSync(scriptsRoot, { recursive: true });
    stagePipelineFixtureScripts(scriptsRoot, [
      'vscode-e2e-evidence-report.js',
      'vscode-lifecycle-acceptance.js',
      'vscode-lifecycle-producer.js',
      'vscode-e2e-evidence-manifest.js',
      'vscode-e2e-evidence-plans.js',
      'stage-vscode-e2e-evidence.js',
      'e2e-cli-batch.js',
      'e2e-cli-path-cleanup.js',
    ]);
    fs.mkdirSync(resultRoot, { recursive: true });
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.junit.xml`), '<testsuite tests="12" failures="0" />\n');
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.summary.md`), '# summary\n');
    fs.writeFileSync(path.join(resultRoot, `${suiteId}.terminal-result.json`), '{"complete":true,"cleanupVerified":true}\n');
    fs.writeFileSync(path.join(resultRoot, `admission-context-${suiteId}.json`), '{"sourceSHA":"abc"}\n');
    fs.writeFileSync(
      path.join(resultRoot, `${suiteId}.log`),
      'Authorization: Bearer raw-token https://example.test/callback?sig=secret-sas\n'
    );

    const vscodeLogsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'vscode-logs', 'cli', suiteId);
    const screenshotsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'screenshots', 'cli', suiteId);
    const workspaceSnapshotsRoot = path.join(sourcesDirectory, 'apps', 'vs-code-designer', '.vscode-test', 'generated-workspaces', suiteId);
    fs.mkdirSync(vscodeLogsRoot, { recursive: true });
    fs.mkdirSync(workspaceSnapshotsRoot, { recursive: true });
    fs.writeFileSync(path.join(vscodeLogsRoot, 'profile.log'), 'already redacted log\n');
    const screenshotFixture = writeScreenshotSidecarFixture(screenshotsRoot);
    const orderedEvidenceFixture = writeOrderedEvidenceFixture({
      extensionRoot: path.join(sourcesDirectory, 'apps', 'vs-code-designer'),
      suiteId,
      outcome: 'failure',
      diagnosticFixture: screenshotFixture,
    });
    fs.writeFileSync(path.join(workspaceSnapshotsRoot, 'index.md'), '# redacted workspace\n');

    const result = runPowerShellScript(
      script
        .replaceAll('$(Build.ArtifactStagingDirectory)', artifactStagingDirectory)
        .replaceAll('$(Build.SourcesDirectory)', sourcesDirectory)
        .replaceAll('$(Agent.TempDirectory)', agentTempDirectory)
        .replaceAll('${{ parameters.artifactName }}', artifactName)
        .replaceAll('${{ parameters.suiteId }}', suiteId)
    );
    assert.notStrictEqual(result.status, 0);
    assert.match(result.output, /Required suite diagnostics were missing after staging available evidence/);

    const diagnosticsRoot = path.join(artifactStagingDirectory, 'vscode-e2e-cli', artifactName);
    assert.ok(!fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.json`)), 'missing required JSON result must stay missing');
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.junit.xml`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.summary.md`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `${suiteId}.terminal-result.json`)));
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'results', `admission-context-${suiteId}.json`)));

    const sanitizedLog = fs.readFileSync(path.join(diagnosticsRoot, 'log', `${suiteId}.log`), 'utf-8');
    assert.doesNotMatch(sanitizedLog, /raw-token|secret-sas/);
    assert.match(sanitizedLog, /<redacted>/);
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'log', 'vscode-logs', 'profile.log')));
    assertOrderedEvidenceFixturePreserved(diagnosticsRoot, orderedEvidenceFixture);
    assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'generated-workspaces', 'index.md')));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function writeScreenshotSidecarFixture(screenshotsRoot) {
  const relativeDirectory = path.join('owner-switch', 'wizard');
  const directory = path.join(screenshotsRoot, relativeDirectory);
  fs.mkdirSync(directory, { recursive: true });
  const fileName = 'visible-wizard.png';
  const sidecarName = 'visible-wizard.json';
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');
  const sidecarJson = `${JSON.stringify(
    {
      schemaVersion: 1,
      expectation: 'createWorkspaceBehavior.visibleWizard',
      semanticFrameId: 'frame-visible-wizard',
      ownerFrameId: 'frame-workbench-owner',
    },
    null,
    2
  )}\n`;
  fs.writeFileSync(path.join(directory, fileName), pngBytes);
  fs.writeFileSync(path.join(directory, sidecarName), sidecarJson);
  return {
    relativeDirectory,
    fileName,
    sidecarName,
    pngBytes,
    sidecarJson,
  };
}

function writeOrderedEvidenceFixture({ extensionRoot, suiteId, outcome, diagnosticFixture }) {
  const evidenceDir = path.join(extensionRoot, '.vscode-test', 'evidence', suiteId);
  const manifestPath = path.join(evidenceDir, manifestFileName);
  initializeSuiteEvidenceManifest({
    suiteId,
    invocation: `pipeline-contract-${suiteId}`,
    platform: 'linux',
    evidenceDir,
    expectedPhaseIds: SUITE_REGISTRY[suiteId].expectedPhases,
  });
  if (suiteId === 'workspaceMultiRoot') {
    declareMultiRootEvidenceCheckpoints({
      manifestPath,
      rootLabels: ['alpha', 'zeta', 'omega'],
      expectedInvocation: `pipeline-contract-${suiteId}`,
    });
  }
  const sourceRoot = path.join(extensionRoot, '.vscode-test', 'ordered-evidence-fixture-source', suiteId);
  fs.mkdirSync(sourceRoot, { recursive: true });
  const checkpoints = getSuiteDescriptor(suiteId)
    .buildCatalog({})
    .flatMap((group) => group.steps);
  if (suiteId === 'workspaceMultiRoot') {
    checkpoints.splice(
      2,
      0,
      ...['01', '02', '03'].map((ordinal) => ({
        checkpoint: `workspace-multi-root-debug-root-${ordinal}`,
        expectedClassification: 'evidence',
      }))
    );
  }
  if (outcome === 'success') {
    for (const checkpoint of checkpoints) {
      const metadataPath = path.join(sourceRoot, `${checkpoint.checkpoint}.json`);
      fs.writeFileSync(path.join(sourceRoot, `${checkpoint.checkpoint}.png`), diagnosticFixture.pngBytes);
      const metadata = {
        schemaVersion: 1,
        checkpoint: checkpoint.checkpoint,
        phase: 'pipeline-contract',
        classification: checkpoint.expectedClassification,
        verdict: checkpoint.expectedClassification === 'diagnostic' ? 'diagnostic' : 'accepted',
        reasonCodes: [],
      };
      fs.writeFileSync(metadataPath, `${JSON.stringify(metadata)}\n`);
      recordScreenshotMetadata({
        manifestPath,
        metadataPath,
        metadata,
        expectedInvocation: `pipeline-contract-${suiteId}`,
      });
    }
  } else {
    const diagnosticRoot = path.join(extensionRoot, '.vscode-test', 'screenshots', 'cli', suiteId, diagnosticFixture.relativeDirectory);
    const metadataPath = path.join(diagnosticRoot, diagnosticFixture.sidecarName);
    const metadata = {
      schemaVersion: 1,
      checkpoint: path.basename(diagnosticFixture.sidecarName, '.json'),
      phase: 'pipeline-contract-failure',
      classification: 'diagnostic',
      verdict: 'diagnostic',
      reasonCodes: ['fixture-failure'],
    };
    recordScreenshotMetadata({
      manifestPath,
      metadataPath,
      metadata,
      expectedInvocation: `pipeline-contract-${suiteId}`,
    });
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const reference =
    outcome === 'success'
      ? manifest.groups.flatMap((group) => group.checkpoints).find((checkpoint) => checkpoint.evidence)?.evidence.screenshot
      : manifest.attachments[0].evidence.screenshot;
  return {
    path: reference.path,
    bytes: fs.readFileSync(path.join(evidenceDir, ...reference.path.split('/'))),
  };
}

function assertOrderedEvidenceFixturePreserved(diagnosticsRoot, fixture) {
  assert.deepStrictEqual(fs.readFileSync(path.join(diagnosticsRoot, ...fixture.path.split('/'))), fixture.bytes);
  assert.ok(fs.existsSync(path.join(diagnosticsRoot, manifestFileName)));
  assert.ok(fs.existsSync(path.join(diagnosticsRoot, 'ORDERED_EVIDENCE_VALIDATION.json')));
}

function extractStageDiagnosticsScript(templateText) {
  const displayName = '        displayName: Stage vscode-test CLI results (${{ parameters.suiteId }})';
  const displayNameIndex = templateText.indexOf(displayName);
  assert.notStrictEqual(displayNameIndex, -1, 'Stage vscode-test CLI results step should be present');
  const beforeDisplayName = templateText.slice(0, displayNameIndex);
  const blockStart = beforeDisplayName.lastIndexOf('      - pwsh: |');
  assert.notStrictEqual(blockStart, -1, 'Stage isolated suite diagnostics script should have a pwsh block');
  return beforeDisplayName
    .slice(blockStart)
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
}
