/* global __dirname, console, process, require, setTimeout */
const assert = require('assert');
const { Buffer } = require('buffer');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const runE2eCliSource = fs.readFileSync(path.join(__dirname, 'run-e2e-cli.js'), 'utf8');

const {
  runDirectFamily,
  _test: {
    applyInheritedOrderedEvidenceContext,
    collectRuntimeDependencyDiagnostics,
    collectRegenerationProfileLogs,
    cleanupDeferredWorkspaceAfterCancel,
    applyControlledFuncEnvironment,
    collectVscodeProfileLogs,
    canUseInteractiveMsnWeatherAzureTargetEnv,
    captureGeneratedWorkspaceDiagnostics,
    collectGeneratedWorkspaceSnapshotSources,
    copyGeneratedWorkspaceSnapshot,
    copyAzureLogicAppsChannelLogs,
    createIsolatedRuntimeDependenciesRoot,
    managedRuntimeDependenciesAreCold,
    mergeRequiredFailures,
    findAzureLogicAppsChannelLogs,
    getCodefulDebugTasksRunExtraEnv,
    getFuncCoreToolsCandidatePaths,
    getFuncCoreToolsBinaryPath,
    getDirectRegenerationDiagnosticsDestination,
    getMochaPassingCount,
    getDirectExpectedPhaseIds,
    getDirectFamilyUserDataParent,
    finalizeMsnLifecycleCleanup,
    getDirectSuiteComplete,
    getOwnedRootCleanupVerified,
    getSuiteTerminalResultPath,
    hasOwnedWorkspaceParentDiagnosticFailure,
    buildOgfScenariosForPhase,
    collectOgfScenarios,
    getMsnWeatherLifecycleRunExtraEnv,
    getMsnWeatherAzureTargetEnv,
    getMsnWeatherAzureAuthEnv,
    hasHeadlessMsnWeatherAzureAuth,
    getNoGeneratedWorkspaceSnapshotReason,
    getVscodeUserDataDir,
    getWorkspaceSourcesFromManifestPath,
    initializeOrderedEvidenceForProcess,
    invalidateSelectedDirectFamilyStableReceipts,
    redactGeneratedWorkspaceJsonValue,
    redactGeneratedWorkspacePlainText,
    readContainmentReceipt,
    requiresDirectFamilyWrapper,
    resolveActiveVscodeExtensionsDir,
    resolveDesignTimeStartupBinding,
    resolveVscodeTestExtensionsDir,
    finalizeOuterRegenerationStageEvidence,
    publishRegenerationDiagnostics,
    publishRegenerationPromptObservations,
    publishRegenerationStageEvidence,
    retainFailedRegenerationDiagnostics,
    runHttpTimeoutLifecycle,
    runRunAfterPersistenceLifecycle,
    runSuiteWrapperProcess,
    runVscodeTest,
    spawnContainedProcess,
    notifyLifecycleEvidenceRoute,
    shouldFinalizeRegenerationStageEvidence,
    shouldRetainDeferredWorkspaceForOuterContainment,
    createLinePrefixer,
    sanitizeInheritedGitCommandConfigEnv,
    verifySubsequentLifecycleStartup,
    isLifecycleVerificationClosureAccepted,
    boundedErrorDetails,
    verifyFuncCoreToolsAtDependencyRoot,
    writeSuitePhaseResult,
    writeSuiteFinalEvidence,
    writeVscodeProfileLogIndex,
  },
} = require('./run-e2e-cli.js');
const {
  buildBatchAggregate,
  buildSuiteEnvironment,
  classifySuiteRunResult,
  cleanupSuiteTransientRoots,
  createSuiteContext: createRawSuiteContext,
  getBatchExecutionUserDataParent,
  getSuiteScopedCredentialEnv,
  normalizeSuiteSelection,
  prepareSuiteExtensionsDirectory,
  runBatchSuites,
  SUITE_REGISTRY,
  verifySuiteRootContainment,
} = require('./e2e-cli-batch.js');
const {
  _test: { buildAggregate: buildSummaryAggregate, buildSingleSummary, parseMochaLog, writeSingleResult },
} = require('./summarize-e2e-cli-results.js');
const { assertSuccessfulMsnTerminal } = require('./e2e-cli-terminal');
const { regenerationDiagnosticIdentity } = require('./regeneration-diagnostic-publication');
const {
  CONTENT_MANIFEST_NAME,
  DOTNET_RUNTIME_EXTENSION,
  createContentManifest,
  getTargetPlatform,
  readSourceContract,
  rebuildExtensionsJson,
} = require('./prepare-e2e-extension-dependencies');
const TEST_CS_DEV_KIT_VERSION = '3.99.0';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'run-e2e-cli-unit-'));
const unitRuntimeRoot = path.join(tempRoot, 'job-owned-runtime');
const unitRuntimeOwner = 'run-e2e-cli-unit-owner';
const lifecycleVerifierRuns = [];
fs.mkdirSync(path.join(unitRuntimeRoot, 'DotNetSDK'), { recursive: true });
fs.writeFileSync(
  path.join(unitRuntimeRoot, '.e2e-dotnet-provision.json'),
  JSON.stringify({
    schemaVersion: 1,
    runtimeRoot: unitRuntimeRoot,
    requiredSdkVersions: ['6.0.428', '8.0.428', '10.0.405'],
    ownerToken: unitRuntimeOwner,
  })
);
Object.assign(process.env, {
  LA_E2E_RUNTIME_DEPS_ROOT: unitRuntimeRoot,
  LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: unitRuntimeRoot,
  LA_E2E_DOTNET_PROVISION_OWNER: unitRuntimeOwner,
  LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
});
const createSuiteContext = (options) =>
  createRawSuiteContext({
    ...options,
    runtimeRoot: options.runtimeRoot || unitRuntimeRoot,
    runtimeEnvironment: options.runtimeEnvironment || process.env,
  });

function createPreparedExtensionsSeed(seedDir, { vscodeVersion = 'stable' } = {}) {
  const sourceContract = readSourceContract();
  const requiredIds = new Set(sourceContract.requiredDependencies);
  const expectedTargetPlatform = getTargetPlatform();
  fs.mkdirSync(seedDir, { recursive: true });

  for (const extensionId of requiredIds) {
    const [publisher, name] = extensionId.split('.');
    const version = extensionId === 'ms-dotnettools.csdevkit' ? TEST_CS_DEV_KIT_VERSION : '1.0.0';
    const extensionDir = path.join(seedDir, `${extensionId}-${version}`);
    const extensionDependencies =
      extensionId === 'ms-dotnettools.csharp'
        ? [DOTNET_RUNTIME_EXTENSION]
        : extensionId === 'ms-dotnettools.csdevkit'
          ? ['ms-dotnettools.csharp']
          : [];
    fs.mkdirSync(extensionDir, { recursive: true });
    fs.writeFileSync(
      path.join(extensionDir, 'package.json'),
      `${JSON.stringify(
        {
          name,
          publisher,
          version,
          extensionDependencies,
          __metadata: {
            id: extensionId,
            publisherId: publisher,
            publisherDisplayName: publisher,
            targetPlatform: extensionId === 'ms-dotnettools.csdevkit' ? expectedTargetPlatform : 'universal',
          },
        },
        null,
        2
      )}\n`
    );
    fs.writeFileSync(path.join(extensionDir, 'payload.txt'), `${extensionId}\n`);
    if (extensionId === 'ms-dotnettools.csdevkit') {
      const platformPayloadDir =
        process.platform === 'win32'
          ? path.join(extensionDir, 'dist', 'native', expectedTargetPlatform)
          : path.join(extensionDir, 'components', 'server', 'ubuntu', process.arch === 'arm64' ? 'arm64' : 'x64');
      fs.mkdirSync(platformPayloadDir, { recursive: true });
      fs.writeFileSync(path.join(platformPayloadDir, process.platform === 'win32' ? 'NodeAddon.node' : 'payload'), 'platform payload');
      if (process.platform !== 'win32') {
        fs.writeFileSync(path.join(extensionDir, 'components', 'server', 'CSDevKit'), 'server');
      }
    }
  }

  const contentManifest = createContentManifest(seedDir, sourceContract, {
    vscodeVersion,
    platform: process.platform,
    arch: process.arch,
  });
  fs.writeFileSync(path.join(seedDir, CONTENT_MANIFEST_NAME), `${JSON.stringify(contentManifest, null, 2)}\n`);
  rebuildExtensionsJson(
    seedDir,
    contentManifest.extensions.map((entry) => ({
      ...entry,
      packageJson: JSON.parse(fs.readFileSync(path.join(seedDir, entry.relativeLocation, 'package.json'), 'utf8')),
    }))
  );
}

(async () => {
  try {
    await testUnconfirmedCancelClosePreservesExistingApp();
    testDeferredWorkspaceCleanupOwnership();
    await testSubsequentStartupUsesOwnedWorkspaceFileAndProject();
    testExistingFolderDesignTimeLanesRetainActualLaunchResource();
    await testSubsequentStartupFailsClosedForInvalidDesignTimeOwnership();
    await testSubsequentStartupRejectsMismatchedOriginalResolution();
    testLifecycleVerificationClosureRequirements();
    await testLifecycleVerificationModeIsInternalOnly();
    testLifecycleEvidenceRouteNotification();
    await testLifecycleEvidenceRouteFailureFailsRunAndTerminal();
    testBoundedNestedLifecycleErrors();
    testLifecycleFailurePropagationAndTerminalCause();
    await testRegenerationDiagnosticsPublication();
    testRegenerationPromptObservationRetention();
    testDiagnosticRegenerationFailurePublication();
    testDirectFamilyShortLinuxProfileParent();
    testVscodeTestExtensionsDirRequiresPreparedDirectory();
    testCliProfilePreservesPreparedExtensionCohort();
    testPreparedExtensionDependencyCohort();
    testCreatesEmptyIsolatedDependencyRoot();
    testAppliesControlledFuncAfterFinalEnvironmentMerge();
    testFailFastMissingFuncDiagnostics();
    testFailFastMissingInProc8Diagnostics();
    testCopiesAzureLogicAppsChannelLogs();
    testVscodeProfileLogsUseSuiteUserDataParentAndRedact();
    testRegenerationProfileCollectionPreservesPrimaryFailure();
    testGeneratedWorkspaceSnapshotCopiesUsefulRedactedTree();
    testGeneratedWorkspaceSnapshotRedactsNestedSecrets();
    testGeneratedWorkspaceSnapshotOmitsUnsafeFormats();
    testGeneratedWorkspaceSnapshotRejectsUnownedManifestSources();
    testGeneratedWorkspaceSnapshotRejectsSymlinkRoots();
    testGeneratedWorkspaceSnapshotOmitsUnparseableJsonWithArbitrarySecrets();
    testGeneratedWorkspaceSnapshotHandlesOwnedRootFiles();
    testGeneratedWorkspaceSnapshotCapturesRunCaseWhenOwnedRootCarriesAcrossPhases();
    testGeneratedWorkspaceSnapshotFailsAndPreservesRejectedRunCaseWithOwnedRoot();
    testGeneratedWorkspaceSnapshotExplainsRejectedRunCaseWithoutOwnedRoot();
    testMsnWeatherLifecycleRunEnvCarriesOwnedRoot();
    testRunAfterFocusedRoutePrecedesHttpRouting();
    await testHttpTimeoutRequestLifecycleUsesIsolatedStartupResources();
    await testRunAfterPersistenceLifecycleUsesFreshOfficialHosts();
    await testRunAfterLifecycleFinalizationRejectsFailedOrMissingPhases();
    testCodefulDebugTasksRunEnvCarriesOwnedRoot();
    testGeneratedWorkspaceSnapshotFallsBackToOwnedRootForPartialManifest();
    testGeneratedWorkspaceSnapshotSourcesSupportLifecycleAndManifestShapes();
    testGeneratedWorkspaceSnapshotWritesNoWorkspaceMarker();
    testGeneratedWorkspaceSnapshotWritesNoWorkspaceMarkerForSmokeLabels();
    testGeneratedWorkspaceSnapshotExplainsBehaviorNoWorkspace();
    testMsnWeatherTargetEnvAllowsLocalInteractiveMode();
    testMsnWeatherTargetEnvBlocksInteractiveModeInCi();
    testBatchMsnWeatherDisablesLocalCliFallback();
    testSanitizesInheritedGitCommandConfigEnv();
    testBatchSuiteRegistryValidation();
    testBatchSuiteEnvironmentIsolation();
    await testExternalRuntimeRootContainmentAndCleanup();
    testRegenerationDiagnosticEnvironmentIsolation();
    await testBatchRegenerationDiagnosticPropagation();
    await testBatchRejectsInvalidExtensionSeedBeforeLaunch();
    testBatchShortProfileParentOwnership();
    await testExternalProfileParentSurvivesSuiteCleanup();
    testSummarizerRetainsErrorStackFrames();
    testHttpDirectSelectorUsesRegisteredContainment();
    testDirectFamilyInheritsCanonicalOrderedEvidenceContext();
    testOrderedEvidenceInitializationRejectsMismatchBeforeMutation();
    await testBatchSuiteScopedCredentials();
    await testBatchContinuesAfterOrdinaryFailure();
    await testBatchStopsAfterRuntimePreflightFailure();
    await testBatchStopsAfterContainmentBreach();
    await testRunSuiteWrapperProcessWritesStructuredResults();
    await testRunSuiteWrapperProcessRejectsMissingLifecycleEvidence();
    await testBatchRegenerationRejectsMissingStagingEvidence();
    await testDirectRegenerationDiagnosticPropagation();
    await testDirectRegenerationRetainsRejectedClosureDiagnostics();
    await testDirectHttpFamilyRetainsWrapperPhaseJournal();
    await testRunSuiteWrapperProcessTimeoutCancelsDisposableChild();
    await testRunSuiteWrapperProcessTimeoutCancelsGrandchildListener();
    await testRunSuiteWrapperProcessTimeoutCancelsSignalResistantDescendant();
    await testContainedWrapperRejectsEscapedDescendant();
    testWindowsContainmentHostRetainsProcessDiagnostics();
    testContainmentReceiptMustMatchHostOutcome();
    testDirectSuitePhaseResultRetainsOgfAcrossMatrixPhases();
    testDirectSuitePhaseResultClearsOgfOnLaterFailure();
    testDirectSuitePhaseResultDoesNotEmitOgfForCleanupFailure();
    testMsnDirectLifecycleEvidence();
    await testMsnLifecycleCleanupRetainsOriginalErrors();
    testMsnBatchLifecycleEvidence();
    testMsnSummaryRejectsIncompleteTerminal();
    testMochaHookReportingUsesOrdinalFailureIdentity();
    testSuitePrefixedMochaSummaryParsing();
    testMsnFailedWrapperAccounting();
    testMsnNativeFailureAccounting();
    testOgfGateControls();
    testAggregateCompletenessAndDiagnosticRerun();
    testAggregateCliOptions();
    testSingleSummarySupportsDiagnosticsArtifactName();
    testSummarizerMergesDirectOgfTerminalResult();
    testSummarizerDoesNotMergeFailedOgfTerminalResult();
    console.log('[run-e2e-cli.unit] all tests passed');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function testUnconfirmedCancelClosePreservesExistingApp() {
  const root = path.join(tempRoot, 'cancel-unconfirmed-close');
  fs.mkdirSync(root);
  const file = path.join(root, 'original-project.json');
  fs.writeFileSync(file, '{"mustRemain":"original"}');
  const result = { originalCodeClose: null, errors: ['original ordinary Close Window timeout'] };
  const cleanup = await cleanupDeferredWorkspaceAfterCancel(root, { LA_E2E_CLI_CREATE_WORKSPACE_PARENT: root }, result);
  assert.strictEqual(cleanup.verified, false);
  assert.strictEqual(cleanup.action, 'preserved');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"mustRemain":"original"}');
  assert.strictEqual(result.errors[0], 'original ordinary Close Window timeout');
  assert.match(result.errors[1], /closure was not confirmed/);
  const closedRoot = path.join(tempRoot, 'cancel-confirmed-close');
  fs.mkdirSync(closedRoot);
  const closed = await cleanupDeferredWorkspaceAfterCancel(closedRoot, {}, { originalCodeClose: { code: 0, signal: null }, errors: [] });
  assert.strictEqual(closed.verified, true);
  assert.strictEqual(closed.action, 'removed');
  assert.ok(!fs.existsSync(closedRoot));
}

function testDeferredWorkspaceCleanupOwnership() {
  const options = { retainWorkspaceForSupplement: true };
  assert.strictEqual(
    shouldRetainDeferredWorkspaceForOuterContainment(options, { LA_E2E_CLI_MULTI_ROOT_HANDOFF: '1' }),
    true,
    'Multi-root retains its workspace for the supplementary outer owner'
  );
  assert.strictEqual(
    shouldRetainDeferredWorkspaceForOuterContainment(options, { LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1' }, {}),
    true,
    'Regeneration wrapper children retain their workspace for outer containment cleanup'
  );
  assert.strictEqual(
    shouldRetainDeferredWorkspaceForOuterContainment(options, { LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1' }),
    false,
    'Ordinary wrapper children do not retain deferred workspaces without regeneration ownership'
  );
  assert.strictEqual(
    shouldFinalizeRegenerationStageEvidence({
      LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1',
      LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: path.join(tempRoot, 'wrapper-phases.jsonl'),
    }),
    false,
    'Regeneration wrapper children defer terminal and cleanup acceptance to the outer containment owner'
  );
  assert.strictEqual(
    shouldFinalizeRegenerationStageEvidence({ LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1' }),
    true,
    'A child without an outer phase journal must retain strict local staging acceptance'
  );
  assert.strictEqual(shouldFinalizeRegenerationStageEvidence({}), true, 'Standalone regeneration staging remains strict');
  assert.strictEqual(
    shouldRetainDeferredWorkspaceForOuterContainment({ retainWorkspaceForSupplement: false }, { LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1' }, {}),
    false,
    'Explicit retention ownership is required'
  );
}

function testRegenerationPromptObservationRetention() {
  const root = path.join(tempRoot, 'regeneration-prompt-retention');
  const reportsRoot = path.join(root, 'reports');
  const source = path.join(reportsRoot, 'workspace-regeneration');
  const destination = path.join(root, 'retained');
  const terminalResultPath = path.join(root, 'outer-terminal.json');
  const cleanupLedgerPath = path.join(root, 'outer-cleanup.json');
  const phaseResultsPath = path.join(root, 'outer-phases.jsonl');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(terminalResultPath, '{"complete":false}\n');
  fs.writeFileSync(cleanupLedgerPath, '{"verified":false}\n');
  fs.writeFileSync(phaseResultsPath, '{"complete":false}\n');
  const context = { reportsRoot, terminalResultPath, cleanupLedgerPath, phaseResultsPath };
  const raw = `${JSON.stringify({
    ready: true,
    containers: [{ text: 'Authorization: Bearer synthetic-prompt-token', nested: { clientSecret: 'synthetic-prompt-secret' } }],
  })}\n`;
  // Create out of phase order; later phases may be absent on a rejected run.
  fs.writeFileSync(path.join(source, 'vscode-single-prompt-observations.jsonl'), raw);
  fs.writeFileSync(path.join(source, 'baseline-prompt-observations.jsonl'), '{"ready":false}\n{"ready":true}\n');
  fs.writeFileSync(path.join(source, 'unregistered-prompt-observations.jsonl'), 'unpublishable raw input');
  retainFailedRegenerationDiagnostics(context, destination);
  const aggregate = fs.readFileSync(path.join(destination, 'prompt-observations.jsonl'), 'utf8');
  const observations = aggregate.trim().split('\n').map(JSON.parse);
  assert.deepStrictEqual(
    observations.map((entry) => entry.phase),
    ['baseline', 'baseline', 'vscode-single']
  );
  assert.deepStrictEqual(
    observations.slice(0, 2).map((entry) => entry.observation.ready),
    [false, true]
  );
  assert.strictEqual(observations[2].observation.containers[0].nested.clientSecret, '<redacted>');
  assert.doesNotMatch(aggregate, /synthetic-prompt-token|synthetic-prompt-secret|unpublishable/);
  assert.strictEqual(fs.readFileSync(path.join(destination, 'vscode-single-prompt-observations.jsonl'), 'utf8'), raw);
  assert.strictEqual(fs.readFileSync(path.join(destination, 'outer-terminal-result.json'), 'utf8'), '{"complete":false}\n');
  assert.strictEqual(fs.existsSync(path.join(destination, 'terminal-result.json')), false);
  assert.strictEqual(fs.existsSync(path.join(destination, 'cleanup-ledger.json')), false);
  publishRegenerationStageEvidence(
    { root: source, resultPath: path.join(source, 'final-result.json'), workspaceParent: root, identity: {}, invocation: 'unit' },
    { complete: false, hosts: [], errors: ['original native rejection'] },
    [],
    { verified: false }
  );
  assert.strictEqual(fs.readFileSync(path.join(source, 'prompt-observations.jsonl'), 'utf8'), aggregate);

  const invalidRoot = path.join(root, 'invalid');
  const input = path.join(invalidRoot, 'vscode-single-prompt-observations.jsonl');
  fs.mkdirSync(invalidRoot);
  publishRegenerationPromptObservations(invalidRoot);
  assert.strictEqual(fs.readFileSync(path.join(invalidRoot, 'prompt-observations.jsonl'), 'utf8'), '');
  fs.mkdirSync(input);
  assert.throws(() => publishRegenerationPromptObservations(invalidRoot), /original regular file/);
  fs.rmdirSync(input);
  fs.writeFileSync(input, '{"secret":"synthetic-malformed-secret"');
  assert.throws(
    () => publishRegenerationPromptObservations(invalidRoot),
    (error) => /invalid JSON/.test(error.message) && !String(error.stack).includes('synthetic-malformed-secret')
  );
  fs.writeFileSync(input, '{}' + ' '.repeat(1024 * 1024 - 2));
  publishRegenerationPromptObservations(invalidRoot);
  fs.appendFileSync(input, ' ');
  assert.throws(() => publishRegenerationPromptObservations(invalidRoot), /safe archive size limit/);
  fs.writeFileSync(input, '{}\n');
  fs.unlinkSync(path.join(invalidRoot, 'prompt-observations.jsonl'));
  fs.mkdirSync(path.join(invalidRoot, 'prompt-observations.jsonl'));
  assert.throws(
    () => publishRegenerationPromptObservations(invalidRoot),
    (error) => ['EISDIR', 'EPERM', 'EACCES'].includes(error.code)
  );

  // Aggregation failure must not discard the original failed-family receipts.
  fs.writeFileSync(path.join(source, 'vscode-single-prompt-observations.jsonl'), '{invalid');
  const finalizedDestination = path.join(root, 'finalized-retained');
  retainFailedRegenerationDiagnostics(context, finalizedDestination);
  assert.strictEqual(fs.readFileSync(path.join(finalizedDestination, 'prompt-observations.jsonl'), 'utf8'), aggregate);
  fs.unlinkSync(path.join(source, 'prompt-observations.jsonl'));
  const rejectedDestination = path.join(root, 'invalid-retained');
  assert.throws(() => retainFailedRegenerationDiagnostics(context, rejectedDestination), /invalid JSON/);
  assert.strictEqual(fs.readFileSync(path.join(rejectedDestination, 'outer-terminal-result.json'), 'utf8'), '{"complete":false}\n');
  assert.strictEqual(fs.readFileSync(path.join(rejectedDestination, 'vscode-single-prompt-observations.jsonl'), 'utf8'), '{invalid');
  assert.strictEqual(fs.existsSync(path.join(rejectedDestination, 'prompt-observations.jsonl')), false);
}

function testDiagnosticRegenerationFailurePublication() {
  const root = path.join(tempRoot, 'regeneration-diagnostic-failure');
  const reportsRoot = path.join(root, 'reports');
  const source = path.join(reportsRoot, 'workspace-regeneration');
  const terminalResultPath = path.join(root, 'terminal.json');
  const cleanupLedgerPath = path.join(root, 'cleanup.json');
  const phaseResultsPath = path.join(root, 'phases.jsonl');
  const evidenceInvocation = 'workspaceArtifactRegeneration-33333333-3333-4333-8333-333333333333';
  const identity = regenerationDiagnosticIdentity(process.env, evidenceInvocation);
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(
    path.join(source, 'invocation.json'),
    JSON.stringify({ schemaVersion: 1, invocation: '11111111-1111-4111-8111-111111111111', identity })
  );
  fs.writeFileSync(terminalResultPath, '{"complete":false}\n');
  fs.writeFileSync(cleanupLedgerPath, '{"verified":false}\n');
  fs.writeFileSync(phaseResultsPath, '{"complete":false}\n');
  const context = { reportsRoot, terminalResultPath, cleanupLedgerPath, phaseResultsPath, evidenceInvocation };
  const previous = process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY;
  process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY = 'true';
  try {
    const destination = path.join(root, 'retained');
    retainFailedRegenerationDiagnostics(context, destination);
    const records = fs.readFileSync(path.join(destination, 'regeneration-diagnostics.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(records.some((record) => record.type === 'product-capture' && record.availability === 'unavailable'));
    assert.ok(records.some((record) => record.type === 'detector-capture' && record.availability === 'unavailable'));
    assert.strictEqual(fs.readFileSync(path.join(destination, 'outer-terminal-result.json'), 'utf8'), '{"complete":false}\n');
  } finally {
    if (previous === undefined) {
      delete process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY;
    } else {
      process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY = previous;
    }
  }
}

async function testRegenerationDiagnosticsPublication() {
  const reportsRoot = path.join(tempRoot, 'regeneration-publication-reports');
  const source = path.join(reportsRoot, 'workspace-regeneration');
  const destination = path.join(tempRoot, 'regeneration-publication-stable');
  const workspaceRoot = path.join(tempRoot, 'regeneration-publication-workspaces');
  const workspaceParent = path.join(workspaceRoot, 'regeneration-workspace');
  const phaseResultsPath = path.join(reportsRoot, 'suite-phase-results.jsonl');
  const evidenceInvocation = 'workspaceArtifactRegeneration-33333333-3333-4333-8333-333333333333';
  const identity = regenerationDiagnosticIdentity(process.env, evidenceInvocation);
  const regenerationContext = {
    schemaVersion: 1,
    root: source,
    identity,
    invocation: '11111111-1111-4111-8111-111111111111',
    workspaceParent,
    resultPath: path.join(source, 'final-result.json'),
  };
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(workspaceParent, { recursive: true });
  const canonicalWorkspaceParent = fs.realpathSync.native(workspaceParent);
  fs.writeFileSync(path.join(source, 'invocation.json'), JSON.stringify(regenerationContext));
  fs.writeFileSync(path.join(source, 'final-result.json'), '{"complete":true}');
  fs.writeFileSync(phaseResultsPath, '{"phaseId":"workspaceArtifactRegeneration:create","complete":true}\n');
  const requiredNames = [
    'invocation.json',
    'final-result.json',
    'terminal-result.json',
    'cleanup-ledger.json',
    'phase-results.jsonl',
    'code.log',
    'prompt-observations.jsonl',
  ];
  const finalized = await finalizeOuterRegenerationStageEvidence(
    { reportsRoot, phaseResultsPath, workspaceRoot },
    {
      publishStageEvidence: (actualContext, result, phases, cleanup) => {
        assert.deepStrictEqual(actualContext, regenerationContext);
        assert.strictEqual(result.complete, true);
        assert.deepStrictEqual(phases, [{ phaseId: 'workspaceArtifactRegeneration:create', complete: true }]);
        assert.strictEqual(cleanup.verified, true);
        assert.strictEqual(cleanup.action, 'removed');
        assert.strictEqual(cleanup.workspaceParent, canonicalWorkspaceParent);
        for (const name of requiredNames) {
          if (!fs.existsSync(path.join(source, name))) {
            fs.writeFileSync(path.join(source, name), '{}');
          }
        }
        return { complete: true };
      },
      assertStageEvidence: (root, actualIdentity) => {
        assert.strictEqual(root, source);
        assert.deepStrictEqual(actualIdentity, identity);
      },
    }
  );
  assert.strictEqual(finalized.root, source);
  assert.strictEqual(finalized.terminal.complete, true);
  assert.strictEqual(fs.existsSync(workspaceParent), false);
  assert.strictEqual(fs.existsSync(workspaceRoot), true, 'Batch containment roots must remain available for the containment check');
  assert.strictEqual(
    publishRegenerationDiagnostics({ reportsRoot }, { LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: destination }),
    destination
  );
  for (const name of requiredNames) {
    assert.ok(fs.statSync(path.join(destination, name)).isFile(), `Published regeneration diagnostics are missing ${name}`);
  }
  assert.strictEqual(fs.existsSync(path.join(destination, 'regeneration-diagnostics.jsonl')), false);
  const diagnosticDestination = path.join(tempRoot, 'regeneration-publication-diagnostic');
  publishRegenerationDiagnostics(
    { reportsRoot, evidenceInvocation },
    { ...process.env, LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: diagnosticDestination, LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true' }
  );
  const records = fs
    .readFileSync(path.join(diagnosticDestination, 'regeneration-diagnostics.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.ok(records.some((record) => record.type === 'product-capture' && record.availability === 'unavailable'));
  assert.ok(records.some((record) => record.type === 'detector-capture' && record.availability === 'unavailable'));
  assert.throws(
    () => publishRegenerationDiagnostics({ reportsRoot }, { LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: destination }),
    /Refusing to overwrite/
  );
  assert.throws(
    () =>
      publishRegenerationDiagnostics(
        { reportsRoot: path.join(tempRoot, 'missing-regeneration-publication') },
        { LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: path.join(tempRoot, 'missing-regeneration-destination') }
      ),
    /were not produced/
  );
  const incompleteReportsRoot = path.join(tempRoot, 'incomplete-regeneration-publication');
  const incompleteSource = path.join(incompleteReportsRoot, 'workspace-regeneration');
  fs.mkdirSync(incompleteSource, { recursive: true });
  fs.writeFileSync(path.join(incompleteSource, 'final-result.json'), '{"complete":true}');
  assert.throws(
    () =>
      publishRegenerationDiagnostics(
        { reportsRoot: incompleteReportsRoot },
        { LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: path.join(tempRoot, 'incomplete-regeneration-destination') }
      ),
    /missing required staged evidence/
  );
  const defaultDestination = getDirectRegenerationDiagnosticsDestination(
    SUITE_REGISTRY.workspaceArtifactRegeneration,
    { evidenceInvocation: 'unit-invocation' },
    path.join(tempRoot, 'direct-results'),
    {}
  );
  assert.strictEqual(
    defaultDestination,
    path.join(tempRoot, 'direct-results', 'workspaceArtifactRegeneration.diagnostics-unit-invocation')
  );
  const explicitDestination = path.join(tempRoot, 'explicit-regeneration-diagnostics');
  assert.strictEqual(
    getDirectRegenerationDiagnosticsDestination(
      SUITE_REGISTRY.workspaceArtifactRegeneration,
      { evidenceInvocation: 'unit-invocation' },
      path.join(tempRoot, 'direct-results'),
      { LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: explicitDestination }
    ),
    explicitDestination
  );
  assert.strictEqual(
    getDirectRegenerationDiagnosticsDestination(
      SUITE_REGISTRY.workspaceMultiRoot,
      { evidenceInvocation: 'unit-invocation' },
      path.join(tempRoot, 'direct-results'),
      {}
    ),
    undefined
  );
  const wrapperStart = runE2eCliSource.indexOf('function runSuiteWrapperProcess');
  const closureIndex = runE2eCliSource.indexOf('readContainmentReceipt(containmentReceiptPath, exitCode, signal,', wrapperStart);
  const stagingIndex = runE2eCliSource.indexOf('await finalizeOuterRegenerationStageEvidence(context);', closureIndex);
  const terminalIndex = runE2eCliSource.indexOf('writeSuiteFinalEvidence({', stagingIndex);
  assert.ok(
    closureIndex >= 0 && stagingIndex > closureIndex && terminalIndex > stagingIndex,
    'Direct and batch regeneration must stage evidence after retained process closure and before terminal publication'
  );
}

function testCliProfilePreservesPreparedExtensionCohort() {
  const profile = path.join(tempRoot, 'immutable-cli-profile');
  const configUrl = pathToFileURL(path.resolve(__dirname, '..', '.vscode-test.mjs')).href;
  // Load the actual config/profile writer, not a copied settings object. This
  // imports defineConfig only; it does not start VS Code or a native test body.
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
       const {default: profiles} = await import(${JSON.stringify(configUrl)});
       for (const profile of profiles) {
         assert.equal(profile.launchArgs.some(arg => arg.startsWith('--disable-extension')), false);
         assert.ok(profile.installExtensions?.includes('ms-azuretools.vscode-azureresourcegroups'));
       }`,
    ],
    {
      env: {
        ...process.env,
        LA_E2E_CONFIG_INSPECTION_ONLY: '1',
        LA_E2E_CLI_USER_DATA_DIR: profile,
        LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: path.join(tempRoot, 'cli-profile-runtime'),
      },
      encoding: 'utf8',
      timeout: 10_000,
    }
  );
  const settings = JSON.parse(fs.readFileSync(path.join(profile, 'User', 'settings.json'), 'utf8'));
  assert.strictEqual(settings['extensions.autoUpdate'], false, 'The prepared extension cohort must not update during a native test');
  assert.strictEqual(settings['extensions.autoCheckUpdates'], false);
  assert.strictEqual(settings['extensions.allowed'], undefined, 'Required product activation dependencies stay enabled');
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
       const {default: profiles} = await import(${JSON.stringify(configUrl)});
       for (const profile of profiles) {
         assert.equal(profile.skipExtensionDependencies, true);
         assert.equal(profile.installExtensions, undefined);
       }`,
    ],
    {
      env: {
        ...process.env,
        LA_E2E_CONFIG_INSPECTION_ONLY: '1',
        LA_E2E_CLI_USER_DATA_DIR: profile,
        LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: path.join(tempRoot, 'cli-profile-runtime'),
        LA_E2E_CLI_EXTENSIONS_DIR: path.join(tempRoot, 'prepared-extensions'),
      },
      encoding: 'utf8',
      timeout: 10_000,
    }
  );
  const product = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'src', 'package.json'), 'utf8'));
  const declaredExtensions = [...(product.extensionDependencies ?? []), ...(product.extensionPack ?? [])];
  assert.ok(declaredExtensions.includes('ms-dotnettools.csharp'));
  assert.ok(declaredExtensions.includes('ms-dotnettools.csdevkit'));
  for (const args of [[], ['--coverage'], ['--label', 'lifecycleStartupProof'], ['--label=lifecycleStartupProof']]) {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
         const {default: profiles} = await import(${JSON.stringify(configUrl)});
         for (const label of ['lifecycleStartupProof']) {
           const selected = process.argv.includes(label) || process.argv.includes('--label=' + label);
           assert.equal(profiles.some(profile => profile.label === label), selected);
         }
         assert.ok(profiles.some(profile => profile.label === 'unitTests'));`,
        '--',
        ...args,
      ],
      {
        env: {
          ...process.env,
          LA_E2E_CONFIG_INSPECTION_ONLY: '1',
          LA_E2E_CLI_USER_DATA_DIR: profile,
          LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: path.join(tempRoot, 'cli-profile-runtime'),
        },
        encoding: 'utf8',
        timeout: 10_000,
      }
    );
  }
}

function testVscodeTestExtensionsDirRequiresPreparedDirectory() {
  const explicit = path.join(tempRoot, 'explicit-extensions');
  assert.strictEqual(
    resolveVscodeTestExtensionsDir({ LA_E2E_CLI_EXTENSIONS_DIR: explicit }, () => false),
    path.resolve(explicit)
  );
  assert.strictEqual(
    resolveVscodeTestExtensionsDir({}, () => false),
    undefined
  );
  assert.strictEqual(
    resolveVscodeTestExtensionsDir({}, (candidate) => candidate.endsWith(path.join('.vscode-test', 'extensions'))),
    path.resolve(__dirname, '..', '.vscode-test', 'extensions')
  );
  assert.strictEqual(
    resolveActiveVscodeExtensionsDir({ HOME: path.join(tempRoot, 'home') }, () => false),
    path.resolve(__dirname, '..', '.vscode-test', 'extensions')
  );
  assert.strictEqual(
    resolveActiveVscodeExtensionsDir({ HOME: path.join(tempRoot, 'home'), LA_E2E_CLI_EXTENSIONS_DIR: explicit }, () => false),
    path.resolve(explicit)
  );
}

function testDirectFamilyShortLinuxProfileParent() {
  const fallback = path.join(tempRoot, 'fallback-profile-parent');
  const directoryStat = { isDirectory: () => true, isSymbolicLink: () => false };
  const mainStart = runE2eCliSource.indexOf('function main()');
  const earlyInvalidationIndex = runE2eCliSource.indexOf('invalidateSelectedDirectFamilyStableReceipts();', mainStart);
  const evidenceInitializationIndex = runE2eCliSource.indexOf('initializeOrderedEvidenceForProcess();', mainStart);
  assert.ok(
    earlyInvalidationIndex >= 0 && evidenceInitializationIndex > earlyInvalidationIndex,
    'Direct-family stable evidence must be invalidated before ordered-evidence initialization can fail'
  );
  const directFamilyStart = runE2eCliSource.indexOf('async function runDirectFamily');
  const invalidationIndex = runE2eCliSource.indexOf('invalidateDirectFamilyStableReceipts(suite, resultsDir);', directFamilyStart);
  const profileValidationIndex = runE2eCliSource.indexOf('const executionUserDataParent = getDirectFamilyUserDataParent(');
  assert.ok(
    invalidationIndex >= 0 && profileValidationIndex > invalidationIndex,
    'Direct-family stable evidence must be invalidated before inherited profile validation can fail'
  );
  assert.ok(
    runE2eCliSource.includes('LA_E2E_CLI_USER_DATA_PARENT: executionUserDataParent') &&
      !runE2eCliSource.includes('context.userDataParent = getDirectFamilyUserDataParent('),
    'An inherited short profile parent may be used for execution but must not become a recursively deleted suite-owned root'
  );
  const preflightResults = path.join(tempRoot, 'direct-preflight-invalidation');
  invalidateSelectedDirectFamilyStableReceipts(
    ['--workspace-artifact-regeneration'],
    { LA_E2E_CLI_SUITE_WRAPPER_CHILD: '0' },
    preflightResults
  );
  assert.strictEqual(
    JSON.parse(fs.readFileSync(path.join(preflightResults, 'workspaceArtifactRegeneration.terminal-result.json'), 'utf8')).complete,
    false
  );
  invalidateSelectedDirectFamilyStableReceipts(
    ['--run-after-persistence-lifecycle', '--workspace-artifact-regeneration', '--http-timeout-lifecycle'],
    { LA_E2E_CLI_SUITE_WRAPPER_CHILD: '0' },
    preflightResults
  );
  for (const suiteId of ['runAfterPersistenceLifecycle', 'workspaceArtifactRegeneration', 'httpTimeoutLifecycle']) {
    assert.strictEqual(
      JSON.parse(fs.readFileSync(path.join(preflightResults, `${suiteId}.terminal-result.json`), 'utf8')).complete,
      false,
      `Every ambiguous direct-family selector must invalidate ${suiteId}`
    );
  }
  assert.strictEqual(
    getDirectFamilyUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: '/tmp/lawr.A1b2c3' }, fallback, {
      platform: 'linux',
      lstat: () => directoryStat,
    }),
    '/tmp/lawr.A1b2c3'
  );
  assert.strictEqual(
    getDirectFamilyUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: 'D:\\a\\_temp\\la\\wr' }, fallback, {
      platform: 'win32',
      lstat: () => directoryStat,
    }),
    'D:\\a\\_temp\\la\\wr'
  );
  assert.throws(
    () =>
      getDirectFamilyUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: '/home/vsts/unsafe' }, fallback, {
        platform: 'linux',
        lstat: () => directoryStat,
      }),
    /unsafe short profile parent/
  );
  assert.throws(
    () =>
      getDirectFamilyUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: '/tmp/lawr.A1b2c3' }, fallback, {
        platform: 'linux',
        lstat: () => ({ isDirectory: () => true, isSymbolicLink: () => true }),
      }),
    /must be an externally owned directory/
  );
  assert.throws(
    () =>
      getDirectFamilyUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: `D:\\${'long\\'.repeat(30)}profiles` }, fallback, {
        platform: 'win32',
        lstat: () => directoryStat,
      }),
    /too long for nested VS Code logs/
  );
}

function testPreparedExtensionDependencyCohort() {
  const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
  const pipeline = fs.readFileSync(path.join(repositoryRoot, '.config', 'vscode-e2e-cli.1es.yml'), 'utf8');
  const suiteTemplate = fs.readFileSync(path.join(repositoryRoot, '.config', 'templates', 'vscode-e2e-cli-run-suite.yml'), 'utf8');
  const dependencyProducer = fs.readFileSync(path.join(__dirname, 'prepare-e2e-extension-dependencies.js'), 'utf8');

  const windowsPrepare = pipeline.indexOf('Prepare Windows VS Code extension dependencies once');
  const buildJob = pipeline.indexOf('job: build_current_run_e2e_artifact');
  const linuxPrepare = pipeline.indexOf('Prepare Linux VS Code extension dependencies once');
  assert.ok(
    windowsPrepare >= 0 && windowsPrepare < buildJob && buildJob < linuxPrepare,
    'Marketplace preparation must be one Windows producer followed by one Linux producer, never one cohort per suite job'
  );
  assert.strictEqual(
    (pipeline.match(/prepare-e2e-extension-dependencies\.js prepare/g) ?? []).length,
    2,
    'The exact run must use one dedicated Marketplace dependency producer per consumer OS'
  );
  assert.ok(
    suiteTemplate.includes('artifact: vscode-e2e-prepared-extensions-${{ parameters.platform }}') &&
      suiteTemplate.includes('Prepared extension dependency archive hash mismatch') &&
      !suiteTemplate.includes('displayName: Prepare VS Code extension dependencies once'),
    'Suite jobs must verify and restore the exact-run prepared artifact instead of creating concurrent Marketplace cohorts'
  );
  assert.ok(
    dependencyProducer.includes("const SOURCE_MANIFEST_PATH = path.resolve(__dirname, '..', 'src', 'package.json')") &&
      dependencyProducer.includes("require('@vscode/test-electron').runVSCodeCommand") &&
      !pipeline.includes('LA_E2E_PREPARE_EXTENSION_DEPENDENCIES_ONLY') &&
      !pipeline.includes('out/test/run-e2e.js'),
    'Dependency producers must read exact-source extension metadata and use the supported VS Code CLI without ExTester'
  );
  assert.ok(
    suiteTemplate.includes('New-Item -ItemType Directory -Force -Path "$(Agent.TempDirectory)\\la\\${{ parameters.shortName }}"') &&
      suiteTemplate.includes('LA_E2E_CLI_USER_DATA_PARENT: $(Agent.TempDirectory)\\la\\${{ parameters.shortName }}'),
    'Windows suite execution must use an existing short externally owned profile parent'
  );
}

function testCreatesEmptyIsolatedDependencyRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logicapps-e2e-runtime-unit-'));
  fs.mkdirSync(path.join(root, 'DotNetSDK'));
  fs.mkdirSync(path.join(root, 'FuncCoreTools'));
  fs.mkdirSync(path.join(root, 'NodeJs'));
  const prior = process.env.LA_E2E_RUNTIME_DEPS_ROOT;
  const priorProvisionOwner = process.env.LA_E2E_DOTNET_PROVISION_OWNER;
  const ownerToken = 'unit-runtime-owner';
  fs.writeFileSync(
    path.join(root, '.e2e-dotnet-provision.json'),
    JSON.stringify({ schemaVersion: 1, runtimeRoot: root, requiredSdkVersions: ['6.0.428', '8.0.428', '10.0.405'], ownerToken })
  );
  process.env.LA_E2E_RUNTIME_DEPS_ROOT = root;
  process.env.LA_E2E_DOTNET_PROVISION_OWNER = ownerToken;
  try {
    assert.strictEqual(createIsolatedRuntimeDependenciesRoot('unit-test'), root);
    assert.deepStrictEqual(fs.readdirSync(root).sort(), ['.e2e-dotnet-provision.json', 'DotNetSDK']);
    fs.mkdirSync(path.join(root, '.nuget'));
    assert.strictEqual(managedRuntimeDependenciesAreCold(root), true);
    fs.mkdirSync(path.join(root, 'FuncCoreTools'));
    assert.strictEqual(managedRuntimeDependenciesAreCold(root), false);
    assert.strictEqual(path.basename(getFuncCoreToolsBinaryPath(root)), process.platform === 'win32' ? 'func.exe' : 'func');
  } finally {
    if (prior === undefined) delete process.env.LA_E2E_RUNTIME_DEPS_ROOT;
    else process.env.LA_E2E_RUNTIME_DEPS_ROOT = prior;
    if (priorProvisionOwner === undefined) delete process.env.LA_E2E_DOTNET_PROVISION_OWNER;
    else process.env.LA_E2E_DOTNET_PROVISION_OWNER = priorProvisionOwner;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testAppliesControlledFuncAfterFinalEnvironmentMerge() {
  const controlledDirectory = path.join(tempRoot, 'controlled-func');
  const inheritedPath = process.platform === 'win32' ? 'C:\\inherited-bin' : '/inherited-bin';
  const result = applyControlledFuncEnvironment({ PATH: inheritedPath }, controlledDirectory);
  const pathKeys = Object.keys(result).filter((key) => (process.platform === 'win32' ? key.toLowerCase() === 'path' : key === 'PATH'));
  assert.strictEqual(pathKeys.length, 1, 'Final child environment must contain one unambiguous PATH key');
  assert.strictEqual(result[pathKeys[0]].split(path.delimiter)[0], controlledDirectory);
}

function testHttpDirectSelectorUsesRegisteredContainment() {
  assert.strictEqual(requiresDirectFamilyWrapper({}), true, 'The direct HTTP selector must launch the registered containment wrapper');
  assert.strictEqual(
    requiresDirectFamilyWrapper({
      LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1',
    }),
    false,
    'The contained HTTP child must execute the scenario instead of recursively launching another wrapper'
  );
}

function testRunAfterFocusedRoutePrecedesHttpRouting() {
  const mainStart = runE2eCliSource.indexOf('function main()');
  const runAfterRoute = runE2eCliSource.indexOf("if (process.argv.includes('--run-after-persistence-lifecycle'))", mainStart);
  const httpRoute = runE2eCliSource.indexOf("if (process.argv.includes('--http-timeout-lifecycle'))", mainStart);
  assert.ok(mainStart >= 0 && runAfterRoute > mainStart, 'Expected the focused Run After route in main');
  assert.ok(httpRoute > runAfterRoute, 'Focused Run After routing must execute before and outside HTTP routing');
}

function testFailFastMissingFuncDiagnostics() {
  const root = path.join(tempRoot, 'missing-func-root');
  fs.mkdirSync(root, { recursive: true });
  assert.throws(
    () => verifyFuncCoreToolsAtDependencyRoot(root, 'unit missing func'),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Missing required Func Core Tools executable/);
      assert.match(error.message, /configured launcher/);
      assert.match(error.message, /in-proc8 worker host/);
      assert.match(error.message, /before opening the designer/);
      assert.match(error.message, /dependencyRoot entries/);
      return true;
    }
  );

  assert.match(collectRuntimeDependencyDiagnostics(root), /FuncCoreTools entries=\["<missing>"\]/);
}

function testFailFastMissingInProc8Diagnostics() {
  const root = path.join(tempRoot, 'missing-inproc8-root');
  const executableName = process.platform === 'win32' ? 'func.exe' : 'func';
  const configuredFunc = path.join(root, 'FuncCoreTools', executableName);
  const optionalInProc6Func = path.join(root, 'FuncCoreTools', 'in-proc6', executableName);
  fs.mkdirSync(path.dirname(optionalInProc6Func), { recursive: true });
  fs.writeFileSync(configuredFunc, 'placeholder');
  fs.writeFileSync(optionalInProc6Func, 'not required by the MSN Weather .NET 8 profile');

  assert.ok(getFuncCoreToolsCandidatePaths(root).includes(optionalInProc6Func), 'optional in-proc6 candidate should be discovered');
  assert.throws(
    () => verifyFuncCoreToolsAtDependencyRoot(root, 'unit missing in-proc8'),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Missing required Func Core Tools executable/);
      assert.match(error.message, /in-proc8 worker host/);
      assert.doesNotMatch(error.message, /in-proc6 worker host/);
      return true;
    }
  );
}

function testCopiesAzureLogicAppsChannelLogs() {
  const logsRoot = path.join(tempRoot, 'logs');
  const channelDir = path.join(logsRoot, '20260928T030206', 'window1', 'exthost', 'output_logging_20260928T030211');
  const channelLog = path.join(channelDir, '11-Azure Logic Apps (Standard).log');
  fs.mkdirSync(channelDir, { recursive: true });
  fs.writeFileSync(channelLog, 'bundle healthy\nAuthorization: Bearer raw-token\nfunc not found\n');

  const profileDestination = path.join(tempRoot, 'profile-destination');
  fs.mkdirSync(profileDestination, { recursive: true });

  const discovered = findAzureLogicAppsChannelLogs(logsRoot);
  assert.deepStrictEqual(discovered, [channelLog]);

  const copied = copyAzureLogicAppsChannelLogs(logsRoot, profileDestination);
  assert.deepStrictEqual(copied, [path.relative(logsRoot, channelLog)]);
  const copiedLogName = fs.readdirSync(path.join(profileDestination, 'azure-logic-apps-channel')).find((name) => name.endsWith('.log'));
  assert.ok(copiedLogName, 'channel log should be copied to top-level channel directory');
  const copiedLog = fs.readFileSync(path.join(profileDestination, 'azure-logic-apps-channel', copiedLogName), 'utf-8');
  assert.doesNotMatch(copiedLog, /raw-token/);
  assert.match(copiedLog, /<redacted>/);

  writeVscodeProfileLogIndex(profileDestination, {
    label: 'msnWeatherLifecycle',
    phase: 'msn-weather-run',
    userDataSuffix: 'msn-weather-run-123',
    sourceLogsDir: logsRoot,
    userDataDir: path.join(tempRoot, 'user-data'),
    channelLogs: copied,
    expectAzureLogicAppsChannel: true,
  });
  assert.match(fs.readFileSync(path.join(profileDestination, 'profile-log-index.md'), 'utf-8'), /msn-weather-run/);
}

function testVscodeProfileLogsUseSuiteUserDataParentAndRedact() {
  const userDataParent = path.join(tempRoot, 'suite-user-data-parent');
  const userDataDir = path.join(userDataParent, 'user-data-phase-a');
  const logsRoot = path.join(userDataDir, 'logs');
  const logDir = path.join(logsRoot, '20260928T030206', 'window1', 'exthost');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, 'exthost.log'), 'Authorization=Bearer top-secret\nregular line\n');
  fs.writeFileSync(path.join(logDir, 'large.log'), 'x'.repeat(1024 * 1024 + 1));
  const channelDir = path.join(logDir, 'output_logging_20260928T030211');
  fs.mkdirSync(channelDir, { recursive: true });
  fs.writeFileSync(path.join(channelDir, '11-Azure Logic Apps (Standard).log'), 'access_token=abc123\nchannel line\n');
  fs.writeFileSync(path.join(logDir, 'ms-azuretools.vscode-azurelogicapps.log'), 'generic extension log\n');

  const env = {
    LA_E2E_CLI_USER_DATA_PARENT: userDataParent,
    LA_E2E_CLI_USER_DATA_SUFFIX: 'phase-a',
    LA_E2E_CLI_PROFILE_PHASE: 'phase-a',
    LA_E2E_CLI_PROFILE_ROLE: 'verifier',
    LA_E2E_CLI_PROFILE_FAMILY_INVOCATION: '11111111-1111-4111-8111-111111111111',
    LA_E2E_CLI_PROFILE_LIFECYCLE_INVOCATION: '22222222-2222-4222-8222-222222222222',
    LA_E2E_CLI_VSCODE_LOG_DIR: path.join(tempRoot, 'profile-log-artifacts'),
    LA_E2E_CLI_VSCODE_LOG_ARTIFACT_LABEL: 'msnWeatherLifecycle',
    LA_E2E_CLI_EXPECT_AZURE_LOGIC_APPS_CHANNEL: '1',
    BUILD_SOURCEVERSION: 'a'.repeat(40),
    BUILD_BUILDID: '42',
    SYSTEM_JOBID: '44444444-4444-4444-8444-444444444444',
  };

  assert.strictEqual(getVscodeUserDataDir(env), userDataDir);
  const actualDestination = collectVscodeProfileLogs('msnWeatherLifecycle', env);

  const destination = path.join(env.LA_E2E_CLI_VSCODE_LOG_DIR, 'msnWeatherLifecycle', 'phase-a__phase-a');
  assert.strictEqual(actualDestination, destination);
  const profileIndex = fs.readFileSync(path.join(destination, 'profile-log-index.md'), 'utf8');
  assert.match(profileIndex, /Role: verifier/);
  assert.match(profileIndex, /Family invocation: 11111111-1111-4111-8111-111111111111/);
  assert.match(profileIndex, /Lifecycle invocation: 22222222-2222-4222-8222-222222222222/);
  assert.match(profileIndex, /Job: 44444444-4444-4444-8444-444444444444/);
  const copiedSummary = JSON.parse(fs.readFileSync(path.join(destination, 'logs', 'copy-summary.json'), 'utf-8'));
  assert.ok(copiedSummary.copiedFiles >= 2, 'safe text logs should be copied');
  assert.ok(
    copiedSummary.skippedFiles.some((entry) => entry.source.endsWith('large.log')),
    'oversized logs should be skipped rather than published'
  );
  const copiedText = fs.readFileSync(path.join(destination, 'logs', '20260928T030206', 'window1', 'exthost', 'exthost-log'), 'utf-8');
  assert.doesNotMatch(copiedText, /top-secret|abc123/);
  assert.match(copiedText, /<redacted>/);
  assert.deepStrictEqual(
    findAzureLogicAppsChannelLogs(logsRoot).map((file) => path.basename(file)),
    ['11-Azure Logic Apps (Standard).log'],
    'Required channel evidence must not accept a generic extension-host log'
  );

  assert.throws(
    () =>
      collectVscodeProfileLogs('msnWeatherLifecycle', {
        ...env,
        LA_E2E_CLI_USER_DATA_SUFFIX: 'missing',
      }),
    /Required VS Code profile logs were not found/
  );
}

function testRegenerationProfileCollectionPreservesPrimaryFailure() {
  const missing = path.join(tempRoot, 'missing-regeneration-profile-root');
  const missingErrors = collectRegenerationProfileLogs(missing, {});
  assert.strictEqual(missingErrors.length, 1, 'Missing evidence roots must be reported without throwing over the primary failure');

  const root = path.join(tempRoot, 'regeneration-profile-root');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'phase-profile.json'), JSON.stringify({ profile: path.join(root, 'profile'), phase: 'phase' }));
  const collectorError = new Error('unit collector failure');
  const collectorErrors = collectRegenerationProfileLogs(root, {}, () => {
    throw collectorError;
  });
  assert.deepStrictEqual(collectorErrors, [collectorError], 'Profile collection failures must remain secondary diagnostics');
}

function testGeneratedWorkspaceSnapshotCopiesUsefulRedactedTree() {
  const source = createSyntheticGeneratedWorkspace('snapshot-source');
  const destination = path.join(tempRoot, 'snapshot-destination');
  const rawSecretMarkers = [
    'live-runtime-connection-key',
    'live-prefixed-runtime-connection-key',
    'live-dash-runtime-connection-key',
    'live-underscore-runtime-connection-key',
    'live-runtime-signature',
    'live-prefixed-runtime-signature',
    'live-dash-runtime-signature',
    'live-underscore-runtime-signature',
  ];
  const destinationWrites = new Map();
  const originalWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = function writeFileSyncWithDestinationAssertion(filePath, content, ...args) {
    if (typeof filePath === 'string' && path.resolve(filePath).startsWith(path.resolve(destination))) {
      const text = Buffer.isBuffer(content) ? content.toString('utf-8') : String(content);
      destinationWrites.set(path.relative(destination, filePath), text);
      for (const marker of rawSecretMarkers) {
        assert.ok(!text.includes(marker), `Raw marker ${marker} must be redacted before writing ${filePath}`);
      }
    }
    return originalWriteFileSync.call(this, filePath, content, ...args);
  };
  let result;
  try {
    result = copyGeneratedWorkspaceSnapshot(source, destination);
  } finally {
    fs.writeFileSync = originalWriteFileSync;
  }

  assert.ok(result.copiedFiles >= 7, `expected useful generated project files to be copied, got ${result.copiedFiles}`);
  assert.ok(
    destinationWrites.has(path.join('LogicApp', 'local.settings.json')),
    'local.settings.json should be redacted before destination write'
  );
  assert.ok(
    destinationWrites.has(path.join('LogicApp', 'connections.json')),
    'connections.json should be redacted before destination write'
  );
  assert.ok(fs.existsSync(path.join(destination, 'test.code-workspace')), '.code-workspace should be copied');
  assert.ok(fs.existsSync(path.join(destination, 'LogicApp', 'host.json')), 'host.json should be copied');
  assert.ok(fs.existsSync(path.join(destination, 'LogicApp', 'Workflow1', 'workflow.json')), 'workflow.json should be copied');
  assert.ok(fs.existsSync(path.join(destination, 'LogicApp', '.vscode', 'tasks.json')), 'tasks.json should be copied');
  assert.ok(fs.existsSync(path.join(destination, 'LogicApp', '.vscode', 'launch.json')), 'launch.json should be copied');
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'bin')), 'bin should be excluded');
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'node_modules')), 'node_modules should be excluded');
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'oversized.txt')), 'bulky file should be excluded');
  assert.ok(
    fs.existsSync(path.join(destination, 'SNAPSHOT_SKIPPED_FILES.md')),
    'snapshot should include skipped-file details for bulky/generated exclusions'
  );
  if (fs.existsSync(path.join(source, 'LogicApp', 'outside-link'))) {
    assert.ok(
      result.skippedFiles.some((entry) => entry.includes('outside-link') && entry.includes('symlink')),
      'symlink/reparse-point entries should be skipped instead of followed'
    );
  }

  const localSettings = JSON.parse(fs.readFileSync(path.join(destination, 'LogicApp', 'local.settings.json'), 'utf-8'));
  assert.strictEqual(localSettings.Values.WORKFLOWS_SUBSCRIPTION_ID, '00000000-0000-4000-8000-000000000001');
  assert.strictEqual(localSettings.Values.WORKFLOWS_RESOURCE_GROUP_NAME, 'LogicAppsVSCode-E2E-Fixtures');
  assert.strictEqual(localSettings.Values.WORKFLOWS_LOCATION_NAME, 'westus');
  assert.strictEqual(localSettings.Values.WORKFLOWS_TENANT_ID, '00000000-0000-4000-8000-000000000002');
  assert.strictEqual(localSettings.Values.AzureWebJobsStorage, '<redacted>');
  assert.strictEqual(localSettings.Values.SECRET_KEY, '<redacted>');
  assert.strictEqual(localSettings.Values.connectionKey, '<redacted>');
  assert.strictEqual(localSettings.Values.MSN_CONNECTION_KEY, '<redacted>');
  assert.strictEqual(localSettings.Values['connection-key'], '<redacted>');
  assert.strictEqual(localSettings.Values.connection_key, '<redacted>');
  const sourceLocalSettings = JSON.parse(fs.readFileSync(path.join(source, 'LogicApp', 'local.settings.json'), 'utf-8'));
  assert.strictEqual(
    sourceLocalSettings.Values.connectionKey,
    'live-runtime-connection-key',
    'live local.settings.json should not be mutated'
  );
  assert.strictEqual(sourceLocalSettings.Values.MSN_CONNECTION_KEY, 'live-prefixed-runtime-connection-key');
  assert.strictEqual(sourceLocalSettings.Values['connection-key'], 'live-dash-runtime-connection-key');
  assert.strictEqual(sourceLocalSettings.Values.connection_key, 'live-underscore-runtime-connection-key');
  const connections = JSON.parse(fs.readFileSync(path.join(destination, 'LogicApp', 'connections.json'), 'utf-8'));
  assert.strictEqual(connections.managedApiConnections.msnweather.connectionRuntimeUrl, '<redacted>');
  assert.strictEqual(connections.managedApiConnections.msnweather.MSN_CONNECTION_RUNTIME_URL, '<redacted>');
  assert.strictEqual(connections.managedApiConnections.msnweather['connection-runtime-url'], '<redacted>');
  assert.strictEqual(connections.managedApiConnections.msnweather.connection_runtime_url, '<redacted>');
  const sourceConnections = JSON.parse(fs.readFileSync(path.join(source, 'LogicApp', 'connections.json'), 'utf-8'));
  assert.strictEqual(
    sourceConnections.managedApiConnections.msnweather.connectionRuntimeUrl,
    'https://example.invalid/runtime/webhooks/workflow/api/secret?sig=live-runtime-signature',
    'live connections.json should not be mutated'
  );
  assert.strictEqual(
    sourceConnections.managedApiConnections.msnweather.MSN_CONNECTION_RUNTIME_URL,
    'https://example.invalid/runtime/webhooks/workflow/api/prefixed?sig=live-prefixed-runtime-signature'
  );
  assert.strictEqual(
    sourceConnections.managedApiConnections.msnweather['connection-runtime-url'],
    'https://example.invalid/runtime/webhooks/workflow/api/dash?sig=live-dash-runtime-signature'
  );
  assert.strictEqual(
    sourceConnections.managedApiConnections.msnweather.connection_runtime_url,
    'https://example.invalid/runtime/webhooks/workflow/api/underscore?sig=live-underscore-runtime-signature'
  );
  const settingsEvidence = JSON.parse(
    fs.readFileSync(path.join(destination, '.vscode-e2e-diagnostics', 'LogicApp', 'msn-weather-local-settings-after-save.json'), 'utf-8')
  );
  assert.deepStrictEqual(settingsEvidence.requiredKeys, [
    'WORKFLOWS_SUBSCRIPTION_ID',
    'WORKFLOWS_RESOURCE_GROUP_NAME',
    'WORKFLOWS_LOCATION_NAME',
    'WORKFLOWS_TENANT_ID',
    'WORKFLOWS_MANAGEMENT_BASE_URI',
  ]);
  const lifecycleTrace = JSON.parse(
    fs.readFileSync(path.join(destination, '.vscode-e2e-diagnostics', 'LogicApp', 'msn-weather-lifecycle-trace.json'), 'utf-8')
  );
  assert.strictEqual(lifecycleTrace[0].phase, 'savedworkflowverified');
  assert.strictEqual(lifecycleTrace[0].detail.accessToken, '<redacted>');
  assert.strictEqual(lifecycleTrace[0].detail.nested.clientSecret, '<redacted>');

  const workflow = fs.readFileSync(path.join(destination, 'LogicApp', 'Workflow1', 'workflow.json'), 'utf-8');
  assert.match(workflow, /sig=%3Credacted%3E/);
}

function testGeneratedWorkspaceSnapshotRedactsNestedSecrets() {
  assert.deepStrictEqual(redactGeneratedWorkspaceJsonValue({ authentication: { value: 'FAKE_TEST_SECRET' } }), {
    authentication: '<redacted>',
  });
  assert.deepStrictEqual(redactGeneratedWorkspaceJsonValue({ apiKey: ['FAKE_TEST_SECRET'] }), { apiKey: '<redacted>' });
  assert.deepStrictEqual(redactGeneratedWorkspaceJsonValue({ credentials: { value: 'FAKE_TEST_SECRET' } }), {
    credentials: '<redacted>',
  });

  const redactedJsonc = redactGeneratedWorkspacePlainText('{"token":"FAKE_TEST_SECRET", // comment\n}');
  assert.doesNotMatch(redactedJsonc, /FAKE_TEST_SECRET/);
  assert.match(redactedJsonc, /<redacted>/);
}

function testGeneratedWorkspaceSnapshotOmitsUnsafeFormats() {
  const source = createSyntheticGeneratedWorkspace('unsafe-formats');
  const appDir = path.join(source, 'LogicApp');
  fs.writeFileSync(path.join(appDir, '.env'), 'TOKEN=FAKE_TEST_SECRET\n');
  fs.writeFileSync(path.join(appDir, 'private.key'), '-----BEGIN PRIVATE KEY-----\nFAKE_TEST_SECRET\n');
  fs.writeFileSync(path.join(appDir, 'fixture.js'), 'const token = "FAKE_TEST_SECRET";\n');
  fs.writeFileSync(path.join(appDir, 'jsonc-settings.json'), '{"token":"FAKE_TEST_SECRET", // comment\n}');
  const destination = path.join(tempRoot, 'unsafe-formats-destination');

  const result = copyGeneratedWorkspaceSnapshot(source, destination);
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', '.env')), '.env files should be omitted');
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'private.key')), '.key files should be omitted');
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'fixture.js')), '.js files should be omitted');
  assert.ok(
    result.skippedFiles.some((entry) => entry.includes('.env') && entry.includes('unsafe')),
    'unsafe omitted files should be listed in snapshot skip details'
  );
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'jsonc-settings.json')), 'unparseable JSON/JSONC should be omitted');
  assert.ok(
    result.skippedFiles.some((entry) => entry.includes('jsonc-settings.json') && entry.includes('unparseable JSON')),
    'unparseable JSON/JSONC omission should be explicit'
  );
}

function testGeneratedWorkspaceSnapshotRejectsUnownedManifestSources() {
  const ownedRoot = path.join(tempRoot, 'owned-root-for-unowned-source');
  fs.mkdirSync(ownedRoot, { recursive: true });
  const outsideWorkspace = createSyntheticGeneratedWorkspace('outside-manifest-source', path.join(tempRoot, 'outside-parent'));
  const manifestPath = path.join(tempRoot, 'outside-manifest.json');
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-unowned-source');
  fs.writeFileSync(manifestPath, JSON.stringify([{ label: 'outside', workspaceDir: outsideWorkspace }], null, 2));

  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
        LA_E2E_CLI_WORKSPACE_PARENT: ownedRoot,
        LA_E2E_CLI_PROFILE_PHASE: 'create',
      },
      label: 'workspaceLifecycle',
      outcome: 'failure',
    });
  });

  assert.strictEqual(findFileByName(artifactRoot, 'workflow.json'), undefined, 'manifest source outside owned root must not be copied');
  const snapshotIndex = findFileByName(artifactRoot, 'index.json');
  assert.ok(snapshotIndex, `expected snapshot index.json under ${artifactRoot}`);
  assert.match(fs.readFileSync(snapshotIndex, 'utf-8'), /outside wrapper-created owned roots/);
}

function testGeneratedWorkspaceSnapshotRejectsSymlinkRoots() {
  const ownedRoot = path.join(tempRoot, 'owned-root-for-linked-source');
  const outsideWorkspace = createSyntheticGeneratedWorkspace('linked-target', path.join(tempRoot, 'linked-target-parent'));
  const linkedSource = path.join(ownedRoot, 'linked-source');
  fs.mkdirSync(ownedRoot, { recursive: true });
  try {
    fs.symlinkSync(outsideWorkspace, linkedSource, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    return;
  }

  const artifactRoot = path.join(tempRoot, 'generated-artifacts-linked-source');
  assert.throws(
    () =>
      withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () =>
        captureGeneratedWorkspaceDiagnostics({
          env: {
            LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify({ label: 'linked', workspaceDir: linkedSource }),
            LA_E2E_CLI_WORKSPACE_PARENT: ownedRoot,
            LA_E2E_CLI_PROFILE_PHASE: 'create',
          },
          label: 'workspaceLifecycle',
          outcome: 'failure',
        })
      ),
    /symlink\/reparse point/
  );
}

function testGeneratedWorkspaceSnapshotOmitsUnparseableJsonWithArbitrarySecrets() {
  const source = createSyntheticGeneratedWorkspace('arbitrary-jsonc-secret');
  const appDir = path.join(source, 'LogicApp');
  const secret = '00000000-0000-4000-8000-000000000099';
  fs.writeFileSync(path.join(appDir, 'credentials.json'), `{"credentials":{"value":"${secret}"}, // comment\n}`);
  fs.writeFileSync(
    path.join(appDir, 'authentication.json'),
    `{"authentication":{"nested":{"type":"basic"},"value":"${secret}"}, // comment\n}`
  );
  fs.writeFileSync(path.join(appDir, 'secrets.xml'), `<settings><password>${secret}</password></settings>`);
  const destination = path.join(tempRoot, 'arbitrary-jsonc-secret-destination');

  copyGeneratedWorkspaceSnapshot(source, destination);
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'credentials.json')), 'unparseable credentials JSONC should be omitted');
  assert.ok(!fs.existsSync(path.join(destination, 'LogicApp', 'authentication.json')), 'unparseable auth JSONC should be omitted');
  const xml = fs.readFileSync(path.join(destination, 'LogicApp', 'secrets.xml'), 'utf-8');
  assert.doesNotMatch(xml, new RegExp(secret));
  assert.match(xml, /<password><redacted><\/password>/);
}

function testGeneratedWorkspaceSnapshotHandlesOwnedRootFiles() {
  const ownedRoot = path.join(tempRoot, 'owned-root-with-files');
  const workspace = createSyntheticGeneratedWorkspace('workspace-with-files', ownedRoot);
  fs.writeFileSync(path.join(ownedRoot, 'manifest.json'), JSON.stringify([{ workspaceDir: workspace }], null, 2));
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-owned-root-files');

  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {
        LA_E2E_CLI_WORKSPACE_PARENT: ownedRoot,
        LA_E2E_CLI_PROFILE_PHASE: 'create',
      },
      label: 'workspaceLifecycle',
      outcome: 'failure',
    });
  });

  assert.ok(findFileByName(artifactRoot, 'test.code-workspace'), 'workspace root files should be preserved');
  assert.strictEqual(
    findFileByName(artifactRoot, 'manifest.json'),
    undefined,
    'owned-root control files should not be copied as workspaces'
  );
}

function testGeneratedWorkspaceSnapshotCapturesRunCaseWhenOwnedRootCarriesAcrossPhases() {
  const ownedRoot = path.join(tempRoot, 'owned-root-run-case');
  const workspace = createSyntheticGeneratedWorkspace('workspace-run-case', ownedRoot);
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-run-case');

  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify({ label: 'standard', workspaceDir: workspace }),
        LA_E2E_CLI_WORKSPACE_PARENT: ownedRoot,
        LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-run',
      },
      label: 'msnWeatherLifecycle',
      outcome: 'failure',
    });
  });

  const copiedWorkflow = findFileByName(artifactRoot, 'workflow.json');
  assert.ok(copiedWorkflow, `expected run case workflow.json to be captured under ${artifactRoot}`);
  assert.match(fs.readFileSync(copiedWorkflow, 'utf-8'), /sig=%3Credacted%3E/, 'expected run case to copy and redact workflow files');
  const index = findFileByName(artifactRoot, 'index.json');
  assert.ok(index, `expected run case index.json under ${artifactRoot}`);
  const indexText = fs.readFileSync(index, 'utf-8');
  assert.match(indexText, /owned-root-run-case/);
  assert.match(indexText, /"label": "standard"/);
}

function testGeneratedWorkspaceSnapshotExplainsRejectedRunCaseWithoutOwnedRoot() {
  const workspace = createSyntheticGeneratedWorkspace('workspace-rejected-run-case');
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-rejected-run-case');

  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    assert.throws(
      () =>
        captureGeneratedWorkspaceDiagnostics({
          env: {
            LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify({ label: 'standard', workspaceDir: workspace }),
            LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-run',
          },
          label: 'msnWeatherLifecycle',
          outcome: 'failure',
        }),
      /rejected discovered workspace source/
    );
  });

  const marker = findFileByName(artifactRoot, 'no-workspace-created.txt');
  assert.ok(marker, 'rejected run case should still publish an explicit marker');
  assert.match(fs.readFileSync(marker, 'utf-8'), /discovered but rejected/);
  assert.match(fs.readFileSync(marker, 'utf-8'), /manifest or case paths alone are not trusted/);
}

function testGeneratedWorkspaceSnapshotFailsAndPreservesRejectedRunCaseWithOwnedRoot() {
  const ownedRoot = path.join(tempRoot, 'owned-root-rejected-run-case');
  fs.mkdirSync(ownedRoot, { recursive: true });
  const workspace = createSyntheticGeneratedWorkspace('workspace-rejected-owned-run-case', path.join(tempRoot, 'outside-owned-run-parent'));
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-rejected-owned-run-case');

  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    assert.throws(
      () =>
        captureGeneratedWorkspaceDiagnostics({
          env: {
            LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify({ label: 'standard', workspaceDir: workspace }),
            LA_E2E_CLI_WORKSPACE_PARENT: ownedRoot,
            LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-run',
          },
          label: 'msnWeatherLifecycle',
          outcome: 'failure',
        }),
      /rejected discovered workspace source/
    );
  });

  const marker = findFileByName(artifactRoot, 'no-workspace-created.txt');
  assert.ok(marker, 'rejected owned run case should still publish an explicit marker');
  assert.match(fs.readFileSync(marker, 'utf-8'), /discovered but rejected/);
  assert.strictEqual(
    hasOwnedWorkspaceParentDiagnosticFailure(ownedRoot),
    true,
    'owned parent should be marked for preservation when run-case discovered sources are rejected'
  );
}

function testMsnWeatherLifecycleRunEnvCarriesOwnedRoot() {
  const workspaceParent = path.join(tempRoot, 'msn-weather-run-parent');
  const entry = {
    label: 'standard',
    workspaceFilePath: path.join(workspaceParent, 'workspace.code-workspace'),
    workspaceDir: path.join(workspaceParent, 'workspace'),
  };
  const env = getMsnWeatherLifecycleRunExtraEnv({
    commonEnv: {
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: path.join(tempRoot, 'runtime-deps'),
    },
    workspaceParent,
    lifecycleRunId: 12345,
    entry,
    azureEnv: {
      LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: 'sub',
    },
  });

  assert.strictEqual(env.LA_E2E_CLI_WORKSPACE_PARENT, workspaceParent);
  assert.strictEqual(env.LA_E2E_CLI_PROFILE_PHASE, 'msn-weather-run');
  assert.strictEqual(env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE, 'msn-weather-run');
  assert.strictEqual(env.LA_E2E_CLI_MINIMAL_ACTIVATION, '0', 'Real MSN debug must register owning Functions task-process listeners');
  assert.strictEqual(env.LA_E2E_CLI_VALIDATE_DEPENDENCIES, '1', 'Normal activation must retain the approved isolated runtime binaries');
  assert.strictEqual(
    env.LA_E2E_STRICT_DEPENDENCY_VALIDATION,
    '1',
    'Missing isolated dependencies must fail rather than use ambient defaults'
  );
  assert.strictEqual(env.LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE, '1', 'Keep the separately owned workspace preparation unchanged');
  assert.deepStrictEqual(JSON.parse(env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE), entry);
  assert.strictEqual(env.LA_E2E_CLI_STARTUP_RESOURCE, entry.workspaceFilePath);
  assert.strictEqual(env.LA_E2E_CLI_AZURE_SUBSCRIPTION_ID, 'sub');
}

async function testHttpTimeoutRequestLifecycleUsesIsolatedStartupResources() {
  assert.deepStrictEqual(getDirectExpectedPhaseIds('httpTimeoutLifecycle'), [
    'runtimeDependencyBootstrap:bootstrap',
    'httpTimeoutLifecycle:create',
    'httpTimeoutLifecycle:reopen',
  ]);

  const suiteId = 'httpTimeoutLifecycle';
  const root = fs.mkdtempSync(path.join(tempRoot, 'http-timeout-request-'));
  const workspaceParent = path.join(root, 'workspaces');
  const runtimeRoot = path.join(root, 'runtime');
  const phaseResultsPath = path.join(root, 'phases.jsonl');
  fs.mkdirSync(workspaceParent, { recursive: true });
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const priorPhaseResultsPath = process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  const priorRuntimeRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
  const priorVscodeLogRoot = process.env.LA_E2E_CLI_VSCODE_LOG_DIR;
  const calls = [];
  const processOwner = {
    pid: 101,
    parentPid: 1,
    creationIdentity: '123456789',
    executable: process.execPath,
  };

  process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH = phaseResultsPath;
  process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT = runtimeRoot;
  process.env.LA_E2E_CLI_VSCODE_LOG_DIR = path.join(root, 'vscode-logs');
  try {
    await runHttpTimeoutLifecycle({
      createParent: () => workspaceParent,
      createRuntimeRoot: () => runtimeRoot,
      cleanupRuntime: async () => undefined,
      credentialEnvironment: async () => ({}),
      observeProcessOwner: async () => processOwner,
      cleanup: async (ownedRoot) => {
        fs.rmSync(ownedRoot, { recursive: true, force: true });
      },
      run: async (args, options) => {
        const env = options.extraEnv;
        calls.push({ args, env: { ...env } });
        let phaseId = 'runtimeDependencyBootstrap:bootstrap';
        if (env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE === 'create') {
          phaseId = `${suiteId}:create`;
          const wsName = 'httptimeoutws';
          const appDir = path.join(workspaceParent, wsName, 'httptimeoutapp');
          const wfName = 'httptimeoutwf';
          const workspaceDir = path.join(workspaceParent, wsName);
          const workspaceFilePath = path.join(workspaceDir, `${wsName}.code-workspace`);
          const workflowJsonPath = path.join(appDir, wfName, 'workflow.json');
          fs.mkdirSync(path.dirname(workflowJsonPath), { recursive: true });
          fs.writeFileSync(workspaceFilePath, '{}');
          fs.writeFileSync(workflowJsonPath, '{}');
          fs.writeFileSync(
            env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MANIFEST,
            JSON.stringify([
              {
                label: 'http-timeout-lifecycle',
                appType: 'standard',
                wsName,
                wfName,
                workspaceDir,
                workspaceFilePath,
                appDir,
                workflowJsonPath,
              },
            ])
          );
        } else if (env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE === 'run') {
          phaseId = `${suiteId}:reopen`;
        }
        fs.appendFileSync(
          phaseResultsPath,
          `${JSON.stringify({
            phaseId,
            complete: true,
            exitCode: 0,
            signal: null,
            cleanupVerified: true,
          })}\n`
        );
        return 0;
      },
    });
  } finally {
    if (priorPhaseResultsPath === undefined) {
      delete process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
    } else {
      process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH = priorPhaseResultsPath;
    }
    if (priorRuntimeRoot === undefined) {
      delete process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
    } else {
      process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT = priorRuntimeRoot;
    }
    if (priorVscodeLogRoot === undefined) {
      delete process.env.LA_E2E_CLI_VSCODE_LOG_DIR;
    } else {
      process.env.LA_E2E_CLI_VSCODE_LOG_DIR = priorVscodeLogRoot;
    }
  }

  assert.strictEqual(calls.length, 3);
  const [bootstrap, create, run] = calls;
  assert.strictEqual(bootstrap.env.LA_E2E_CLI_STARTUP_RESOURCE, '');
  assert.strictEqual(create.env.LA_E2E_CLI_STARTUP_RESOURCE, '');
  assert.strictEqual(create.env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE, 'create');
  assert.strictEqual(run.env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE, 'run');
  assert.deepStrictEqual(JSON.parse(run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_OWNER_JSON), processOwner);
  assert.match(run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_INVOCATION, /^[a-f0-9-]{36}$/);
  assert.strictEqual(
    path.basename(run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_EVIDENCE_BASE),
    `owned-processes-${run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_INVOCATION}`
  );
  assert.strictEqual(
    path.dirname(run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_EVIDENCE_BASE),
    path.join(root, 'vscode-logs', suiteId, 'owned-processes'),
    'HTTP ownership evidence must be staged under the already-published suite VS Code log root'
  );
  assert.strictEqual(create.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_INVOCATION, run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_INVOCATION);
  assert.strictEqual(bootstrap.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_OWNER_JSON, run.env.LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_OWNER_JSON);
  const manifest = JSON.parse(fs.readFileSync(create.env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MANIFEST, 'utf8'));
  assert.strictEqual(run.env.LA_E2E_CLI_STARTUP_RESOURCE, manifest[0].workspaceFilePath);
  assert.notStrictEqual(create.env.LA_E2E_CLI_USER_DATA_SUFFIX, run.env.LA_E2E_CLI_USER_DATA_SUFFIX);
}

async function testRunAfterPersistenceLifecycleUsesFreshOfficialHosts() {
  assert.deepStrictEqual(getDirectExpectedPhaseIds('runAfterPersistenceLifecycle'), [
    'runtimeDependencyBootstrap:bootstrap',
    'runAfterPersistenceLifecycle:create',
    'runAfterPersistenceLifecycle:author',
    'runAfterPersistenceLifecycle:reopen',
  ]);

  const suiteId = 'runAfterPersistenceLifecycle';
  const root = fs.mkdtempSync(path.join(tempRoot, 'run-after-persistence-'));
  const workspaceParent = path.join(root, 'workspaces');
  const runtimeRoot = path.join(root, 'runtime');
  const phaseResultsPath = path.join(root, 'phases.jsonl');
  fs.mkdirSync(workspaceParent, { recursive: true });
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const priorPhaseResultsPath = process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  const priorRuntimeRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
  const azureEnv = {
    LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'unit-run-after-token',
    LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT: new Date().toISOString(),
    LA_E2E_CLI_AZURE_TENANT_ID: '00000000-0000-4000-8000-000000000002',
    LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: '00000000-0000-4000-8000-000000000001',
    LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: 'LogicAppsVSCode-E2E-Fixtures',
    LA_E2E_CLI_AZURE_LOCATION_NAME: 'westus',
    LA_E2E_CLI_AZURE_MANAGEMENT_BASE_URL: 'https://management.azure.com',
    FC_SERVICE_CONNECTION_TENANT_ID: '00000000-0000-4000-8000-000000000002',
    AzCode_UseAzureFederatedCredentials: 'true',
  };
  const priorAzureEnv = Object.fromEntries(Object.keys(azureEnv).map((key) => [key, process.env[key]]));
  const calls = [];

  process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH = phaseResultsPath;
  process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT = runtimeRoot;
  Object.assign(process.env, azureEnv);
  try {
    await runRunAfterPersistenceLifecycle({
      createParent: () => workspaceParent,
      createRuntimeRoot: () => runtimeRoot,
      cleanupRuntime: async () => undefined,
      cleanup: async (ownedRoot) => {
        fs.rmSync(ownedRoot, { recursive: true, force: true });
      },
      run: async (args, options) => {
        const env = options.extraEnv;
        calls.push({ args, env: { ...env }, controlledFuncDirectory: options.controlledFuncDirectory });
        const mode = env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE;
        const phaseId = mode ? `${suiteId}:${mode}` : 'runtimeDependencyBootstrap:bootstrap';
        if (mode === 'create') {
          const wsName = 'runafterws';
          const appName = 'runafterapp';
          const wfName = 'runafterwf';
          const workspaceDir = path.join(workspaceParent, wsName);
          const appDir = path.join(workspaceDir, appName);
          const workspaceFilePath = path.join(workspaceDir, `${wsName}.code-workspace`);
          const workflowJsonPath = path.join(appDir, wfName, 'workflow.json');
          fs.mkdirSync(path.dirname(workflowJsonPath), { recursive: true });
          fs.writeFileSync(workspaceFilePath, '{}');
          fs.writeFileSync(workflowJsonPath, '{"kind":"Stateful"}');
          fs.writeFileSync(
            env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST,
            JSON.stringify([
              {
                label: 'run-after-persistence',
                appType: 'standard',
                wsName,
                appName,
                wfName,
                workspaceDir,
                workspaceFilePath,
                appDir,
                workflowJsonPath,
              },
            ])
          );
        } else if (mode === 'author') {
          fs.writeFileSync(env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_HANDOFF, JSON.stringify({ schemaVersion: 1, savedSha256: 'unit-hash' }));
        }
        fs.appendFileSync(
          phaseResultsPath,
          `${JSON.stringify({
            phaseId,
            complete: true,
            exitCode: 0,
            signal: null,
            cleanupVerified: true,
          })}\n`
        );
        return 0;
      },
    });
  } finally {
    if (priorPhaseResultsPath === undefined) {
      delete process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
    } else {
      process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH = priorPhaseResultsPath;
    }
    if (priorRuntimeRoot === undefined) {
      delete process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
    } else {
      process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT = priorRuntimeRoot;
    }
    for (const [key, value] of Object.entries(priorAzureEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }

  assert.strictEqual(calls.length, 4);
  const [bootstrap, create, author, reopen] = calls;
  assert.strictEqual(bootstrap.env.LA_E2E_CLI_STARTUP_RESOURCE, '');
  assert.strictEqual(create.env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE, 'create');
  assert.strictEqual(author.env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE, 'author');
  assert.strictEqual(reopen.env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE, 'reopen');
  assert.strictEqual(create.env.LA_E2E_CLI_STARTUP_RESOURCE, '');
  assert.ok(author.env.LA_E2E_CLI_STARTUP_RESOURCE.endsWith('.code-workspace'));
  assert.strictEqual(reopen.env.LA_E2E_CLI_STARTUP_RESOURCE, author.env.LA_E2E_CLI_STARTUP_RESOURCE);
  const runAfterEntry = JSON.parse(author.env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE);
  assert.strictEqual(author.env.LA_E2E_LIFECYCLE_STARTUP_WORKSPACE, runAfterEntry.appDir);
  assert.strictEqual(reopen.env.LA_E2E_LIFECYCLE_STARTUP_WORKSPACE, runAfterEntry.appDir);
  assert.strictEqual(reopen.env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE, author.env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE);
  assert.strictEqual(reopen.env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_HANDOFF, author.env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_HANDOFF);
  assert.strictEqual(new Set(calls.map((call) => call.env.LA_E2E_CLI_USER_DATA_SUFFIX)).size, 4);
  assert.ok(calls.every((call) => call.env.LA_E2E_CLI_INCLUDE_RUN_AFTER_PERSISTENCE_LIFECYCLE === '1'));
  const expectedFuncDirectory = path.join(runtimeRoot, 'FuncCoreTools');
  assert.strictEqual(bootstrap.controlledFuncDirectory, undefined);
  assert.ok(
    [create, author, reopen].every((call) => call.controlledFuncDirectory === expectedFuncDirectory),
    'Every post-bootstrap Run After host must bind plain func resolution to the admitted runtime directory'
  );
  for (const [phase, call] of [
    ['author', author],
    ['reopen', reopen],
  ]) {
    assert.strictEqual(call.env.LA_E2E_CLI_MINIMAL_ACTIVATION, '0', `${phase} must use full Logic Apps activation`);
    assert.strictEqual(call.env.LA_E2E_CLI_VALIDATE_DEPENDENCIES, '1', `${phase} must validate admitted runtime dependencies`);
    assert.strictEqual(call.env.LA_E2E_STRICT_DEPENDENCY_VALIDATION, '1', `${phase} must keep dependency validation fail-closed`);
  }
  for (const [key, value] of Object.entries(azureEnv)) {
    assert.ok(
      calls.every((call) => call.env[key] === value),
      `${key} must reach every Run After child phase`
    );
  }
}

async function testRunAfterLifecycleFinalizationRejectsFailedOrMissingPhases() {
  const suite = SUITE_REGISTRY.runAfterPersistenceLifecycle;
  const expected = [...suite.expectedPhases];
  const azureEnv = {
    LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'unit-run-after-finalization-token',
    LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT: new Date().toISOString(),
    LA_E2E_CLI_AZURE_TENANT_ID: '00000000-0000-4000-8000-000000000002',
    LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: '00000000-0000-4000-8000-000000000001',
    LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: 'LogicAppsVSCode-E2E-Fixtures',
    LA_E2E_CLI_AZURE_LOCATION_NAME: 'westus',
    LA_E2E_CLI_AZURE_MANAGEMENT_BASE_URL: 'https://management.azure.com',
  };
  const seedDir = path.join(tempRoot, 'run-after-finalization-seed');
  fs.mkdirSync(seedDir, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  const phase = (phaseId, exitCode = 0) => ({
    phaseId,
    complete: exitCode === 0,
    exitCode,
    signal: null,
    cleanupVerified: true,
    diagnosticsError: '',
  });

  for (const [name, phases] of [
    ['missing-author-reopen', expected.slice(0, 2).map((phaseId) => phase(phaseId))],
    ['failed-author', expected.map((phaseId) => phase(phaseId, phaseId.endsWith(':author') ? 1 : 0))],
    ['failed-reopen', expected.map((phaseId) => phase(phaseId, phaseId.endsWith(':reopen') ? 1 : 0))],
  ]) {
    const batchRoot = path.join(tempRoot, `run-after-finalization-batch-${name}`);
    const aggregate = await runBatchSuites({
      suites: [suite],
      batchRoot,
      seedDir,
      baseEnv: azureEnv,
      diagnosticOnly: true,
      runSuite: async ({ context }) => {
        fs.writeFileSync(context.phaseResultsPath, phases.map((value) => JSON.stringify(value)).join('\n'));
        writeSuiteFinalEvidence({
          context,
          suite,
          exitCode: 1,
          signal: null,
          processCleanup: { verified: true, retainedOriginalIdentitiesVerified: true },
        });
        return { exitCode: 1, signal: null, output: `${name}\n` };
      },
    });
    const terminalPath = aggregate.suites[0].terminalResultPath;
    const terminal = JSON.parse(fs.readFileSync(terminalPath, 'utf8'));
    assert.strictEqual(terminal.complete, false, `${name} must not produce complete batch terminal evidence`);
    assert.strictEqual(terminal.lifecycleFinalized, true);
    assert.deepStrictEqual(
      terminal.phaseResults.map((value) => value.phaseId),
      phases.map((value) => value.phaseId),
      `${name} must retain the actual incomplete/failed phase evidence`
    );
    assert.notStrictEqual(aggregate.suites[0].classification, 'success');
  }

  const resultsDir = path.join(tempRoot, 'run-after-finalization-direct-results');
  const directBatchRoot = path.join(tempRoot, 'run-after-finalization-direct-batch');
  const previous = Object.fromEntries(Object.keys(azureEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, azureEnv);
  try {
    const code = await runDirectFamily('runAfterPersistenceLifecycle', undefined, {
      resultsDir,
      batchRoot: directBatchRoot,
      seedDir,
      timeoutMs: 10_000,
      scriptPath: createWrapperFixtureScript('missing-run-after-author-reopen'),
    });
    assert.strictEqual(code, 1, 'Direct Run After execution must fail when author/reopen phase evidence is missing');
    const terminal = JSON.parse(fs.readFileSync(path.join(resultsDir, 'runAfterPersistenceLifecycle.terminal-result.json'), 'utf8'));
    assert.strictEqual(terminal.complete, false);
    assert.strictEqual(terminal.lifecycleFinalized, true);
    assert.deepStrictEqual(terminal.missingPhaseIds, ['runAfterPersistenceLifecycle:author', 'runAfterPersistenceLifecycle:reopen']);
    assert.deepStrictEqual(
      terminal.phaseResults.map((value) => value.phaseId),
      expected.slice(0, 2)
    );
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function createDesignTimeStartupFixture(name = 'design-time-startup') {
  const ownedParent = fs.mkdtempSync(path.join(tempRoot, `${name}-`));
  const workspaceDir = path.join(ownedParent, 'workspace');
  const appDir = path.join(workspaceDir, 'logic-app');
  const secondAppDir = path.join(workspaceDir, 'second-logic-app');
  const siblingDir = path.join(workspaceDir, 'functions');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(secondAppDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'host.json'), '{}\n');
  fs.writeFileSync(path.join(secondAppDir, 'host.json'), '{}\n');
  const workspaceFilePath = path.join(workspaceDir, 'workspace.code-workspace');
  fs.writeFileSync(
    workspaceFilePath,
    `${JSON.stringify({ folders: [{ path: './functions' }, { path: './logic-app' }, { path: './second-logic-app' }] }, null, 2)}\n`
  );
  return { ownedParent, workspaceDir, workspaceFilePath, appDir, secondAppDir, siblingDir };
}

async function testSubsequentStartupUsesOwnedWorkspaceFileAndProject() {
  const fixture = createDesignTimeStartupFixture();
  const evidence = {
    requiredStartupDomain: 'design-time',
    startupResource: fixture.workspaceFilePath,
    requiredWorkspace: fixture.appDir,
    ownedWorkspaceParent: fixture.ownedParent,
    resources: {
      workspaceResources: [
        path.join(fixture.ownedParent, 'missing-unrelated-folder'),
        fixture.siblingDir,
        fixture.appDir,
        fixture.secondAppDir,
      ],
    },
  };
  const binding = resolveDesignTimeStartupBinding(evidence);
  assert.strictEqual(binding.startupResource, fs.realpathSync.native(fixture.workspaceFilePath));
  assert.strictEqual(binding.startupWorkspace, fs.realpathSync.native(fixture.appDir));

  const processCleanup = { lifecycleEvidence: evidence };
  const calls = [];
  const controlledFuncDirectory = path.join(fixture.ownedParent, 'runtime', 'FuncCoreTools');
  await verifySubsequentLifecycleStartup(processCleanup, {
    env: { LA_E2E_CLI_STARTUP_RESOURCE: 'must-not-survive' },
    controlledFuncDirectory,
    run: async (_args, options) => {
      calls.push(options);
      return 0;
    },
    evaluate: () => ({ product: 'pending-startup' }),
    isAccepted: () => true,
  });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].lifecycleVerificationOnly, true);
  assert.strictEqual(calls[0].controlledFuncDirectory, controlledFuncDirectory);
  assert.strictEqual(calls[0].extraEnv.LA_E2E_CLI_STARTUP_RESOURCE, fs.realpathSync.native(fixture.workspaceFilePath));
  assert.strictEqual(calls[0].extraEnv.LA_E2E_LIFECYCLE_STARTUP_WORKSPACE, fs.realpathSync.native(fixture.appDir));

  const folderEvidence = {
    requiredStartupDomain: 'design-time',
    startupResource: fixture.appDir,
    requiredWorkspace: fixture.appDir,
    ownedWorkspaceParent: fixture.ownedParent,
    resources: { workspaceResources: [fixture.appDir] },
  };
  const folderBinding = resolveDesignTimeStartupBinding(folderEvidence);
  assert.strictEqual(folderBinding.startupResource, fs.realpathSync.native(fixture.appDir));
  assert.strictEqual(folderBinding.startupWorkspace, fs.realpathSync.native(fixture.appDir));
  const folderCalls = [];
  await verifySubsequentLifecycleStartup(
    { lifecycleEvidence: folderEvidence },
    {
      run: async (_args, options) => {
        folderCalls.push(options);
        return 0;
      },
      evaluate: () => ({ product: 'pending-startup' }),
      isAccepted: () => true,
    }
  );
  assert.strictEqual(folderCalls[0].extraEnv.LA_E2E_CLI_STARTUP_RESOURCE, fs.realpathSync.native(fixture.appDir));
  assert.strictEqual(folderCalls[0].extraEnv.LA_E2E_LIFECYCLE_STARTUP_WORKSPACE, fs.realpathSync.native(fixture.appDir));

  const runtimeCleanup = { lifecycleEvidence: { requiredStartupDomain: 'extension-host' } };
  const runtimeCalls = [];
  await verifySubsequentLifecycleStartup(runtimeCleanup, {
    run: async (_args, options) => {
      runtimeCalls.push(options);
      return 0;
    },
    evaluate: () => ({ product: 'pending-startup' }),
    isAccepted: () => true,
  });
  assert.strictEqual(runtimeCalls[0].extraEnv.LA_E2E_CLI_STARTUP_RESOURCE, '');
  assert.strictEqual(runtimeCalls[0].extraEnv.LA_E2E_LIFECYCLE_STARTUP_WORKSPACE, '');
}

function testExistingFolderDesignTimeLanesRetainActualLaunchResource() {
  const folderLaunches = runE2eCliSource.match(/LA_E2E_CLI_STARTUP_RESOURCE:\s*entry\.appDir/g) ?? [];
  assert.ok(folderLaunches.length >= 2, 'Workspace lifecycle and NuGet design-time launches must retain their actual app-folder resource');
}

async function testSubsequentStartupFailsClosedForInvalidDesignTimeOwnership() {
  const fixture = createDesignTimeStartupFixture('invalid-design-time-startup');
  const outside = fs.mkdtempSync(path.join(tempRoot, 'foreign-design-time-startup-'));
  const foreignWorkspace = path.join(outside, 'foreign.code-workspace');
  fs.writeFileSync(foreignWorkspace, `${JSON.stringify({ folders: [{ path: fixture.appDir }] })}\n`);
  const foreignApp = path.join(outside, 'foreign-app');
  fs.mkdirSync(foreignApp);
  fs.writeFileSync(path.join(foreignApp, 'host.json'), '{}\n');
  const duplicateWorkspace = path.join(fixture.workspaceDir, 'duplicate.code-workspace');
  fs.writeFileSync(duplicateWorkspace, `${JSON.stringify({ folders: [{ path: './logic-app' }, { path: './logic-app' }] })}\n`);

  for (const [name, evidence, pattern] of [
    [
      'missing',
      { requiredStartupDomain: 'design-time', startupResource: '', ownedWorkspaceParent: fixture.ownedParent, resources: {} },
      /startup resource is unavailable/,
    ],
    [
      'foreign',
      {
        requiredStartupDomain: 'design-time',
        startupResource: foreignWorkspace,
        requiredWorkspace: fixture.appDir,
        ownedWorkspaceParent: fixture.ownedParent,
        resources: { workspaceResources: [fixture.appDir] },
      },
      /escapes the owned workspace parent/,
    ],
    [
      'missing-required-workspace',
      {
        requiredStartupDomain: 'design-time',
        startupResource: fixture.workspaceFilePath,
        requiredWorkspace: '',
        ownedWorkspaceParent: fixture.ownedParent,
        resources: { workspaceResources: [fixture.appDir, fixture.secondAppDir] },
      },
      /required workspace is unavailable/,
    ],
    [
      'foreign-required-workspace',
      {
        requiredStartupDomain: 'design-time',
        startupResource: fixture.workspaceFilePath,
        requiredWorkspace: foreignApp,
        ownedWorkspaceParent: fixture.ownedParent,
        resources: { workspaceResources: [fixture.appDir, foreignApp] },
      },
      /required workspace escapes the owned workspace parent/,
    ],
    [
      'duplicate-required-workspace',
      {
        requiredStartupDomain: 'design-time',
        startupResource: duplicateWorkspace,
        requiredWorkspace: fixture.appDir,
        ownedWorkspaceParent: fixture.ownedParent,
        resources: { workspaceResources: [fixture.appDir, fixture.secondAppDir] },
      },
      /required workspace must appear exactly once in the startup workspace folders; found 2/,
    ],
    [
      'zero-match',
      {
        requiredStartupDomain: 'design-time',
        startupResource: fixture.workspaceFilePath,
        requiredWorkspace: fixture.appDir,
        ownedWorkspaceParent: fixture.ownedParent,
        resources: { workspaceResources: [fixture.siblingDir] },
      },
      /required workspace must appear exactly once in original workspace resources; found 0/,
    ],
  ]) {
    let runs = 0;
    const processCleanup = { lifecycleEvidence: evidence };
    await verifySubsequentLifecycleStartup(processCleanup, {
      run: async () => {
        runs += 1;
        return 0;
      },
      evaluate: () => ({ product: 'pending-startup' }),
      isAccepted: () => false,
    });
    assert.strictEqual(runs, 0, `${name} design-time ownership must fail before launch`);
    assert.match(processCleanup.lifecycleEvidence.startupResolutionError, pattern);
    assert.match(processCleanup.lifecycleEvidence.startupResolutionErrorDetails.message, pattern);
  }
}

async function testSubsequentStartupRejectsMismatchedOriginalResolution() {
  const root = fs.mkdtempSync(path.join(tempRoot, 'mismatched-original-startup-'));
  const nextDirectory = path.join(root, 'next');
  const nextStartupLink = path.join(root, 'next-startup.json');
  fs.mkdirSync(nextDirectory);
  const invocation = '11111111-1111-4111-8111-111111111111';
  const nextInvocation = '22222222-2222-4222-8222-222222222222';
  const proof = (source, observedAt) => ({ source, invocation, observedAt, receipt: `${source}.json`, verified: true });
  const processCleanup = {
    mechanism: process.platform === 'linux' ? 'linux-subreaper' : 'windows-job-object',
    rootPid: 101,
    rootExitCode: 0,
    rootSignal: null,
    receiptValidated: true,
    hostOutcomeMatches: true,
    infrastructureCleanupVerified: true,
    forcedTerminationAttempted: false,
    escapedDescendants: [],
    activeContainedProcessCount: 0,
    activeContainedProcesses: [],
    activeContainedProcessesDiagnosticsValid: true,
    activeContainedProcessesTruncated: false,
    lifecycleEvidence: {
      schemaVersion: 1,
      invocation,
      rootPid: 101,
      shutdown: { ...proof('logicapps-owned-shutdown', 10), ownedProcesses: [] },
      resources: { ...proof('logicapps-resource-probe', 20), checked: ['runtime', 'design-time', 'ports', 'locks'] },
      survivorOwners: [],
      survivorLineages: [],
      nextStartupLink,
      requiredStartupDomain: 'extension-host',
    },
  };
  await verifySubsequentLifecycleStartup(processCleanup, {
    run: async (_args, options) => {
      assert.strictEqual(options.lifecycleVerificationOnly, true);
      fs.writeFileSync(nextStartupLink, JSON.stringify({ directory: nextDirectory, invocation: nextInvocation }));
      fs.writeFileSync(path.join(nextDirectory, 'binding.json'), JSON.stringify({ invocation: nextInvocation, rootPid: 201 }));
      fs.writeFileSync(
        path.join(nextDirectory, 'startup.observer.jsonl'),
        `${JSON.stringify({
          schemaVersion: 1,
          invocation: nextInvocation,
          rootPid: 201,
          kind: 'startup',
          source: 'logicapps-subsequent-startup',
          domain: 'extension-host',
          verified: true,
          extensionHostPid: 202,
          observedAt: 30,
          launchId: `${nextInvocation}:202`,
        })}\n`
      );
      return 0;
    },
  });
  assert.match(processCleanup.lifecycleEvidence.startupResolutionError, /native extension-host identity capture/);
  assert.strictEqual(processCleanup.lifecycleAcceptance.reason, 'subsequent-startup-verification-failed');
}

function testLifecycleVerificationClosureRequirements() {
  const accepted = {
    receiptValidated: true,
    hostOutcomeMatches: true,
    infrastructureCleanupVerified: true,
    containmentEmpty: true,
    escapedDescendants: [],
    rootExitCode: 0,
    rootSignal: null,
    forcedTerminationAttempted: false,
  };
  assert.strictEqual(isLifecycleVerificationClosureAccepted(accepted), true);
  for (const mutation of [
    { receiptValidated: false },
    { hostOutcomeMatches: false },
    { infrastructureCleanupVerified: false },
    { containmentEmpty: false },
    { escapedDescendants: [{ pid: 1 }] },
    { rootExitCode: 1 },
    { rootSignal: 'SIGTERM' },
    { forcedTerminationAttempted: true },
  ]) {
    assert.strictEqual(isLifecycleVerificationClosureAccepted({ ...accepted, ...mutation }), false);
  }
}

async function testLifecycleVerificationModeIsInternalOnly() {
  await assert.rejects(
    runVscodeTest(['--label', 'unitTests'], { lifecycleVerificationOnly: true }),
    /reserved for the internal startup verifier/
  );
}

function testLifecycleEvidenceRouteNotification() {
  const route = {
    diagnosticDirectory: path.resolve('unit-lifecycle-directory'),
    diagnosticInvocation: '11111111-2222-4333-8444-555555555555',
  };
  let observed;
  assert.strictEqual(
    notifyLifecycleEvidenceRoute(
      {
        onLifecycleEvidenceRoute: (value) => {
          observed = value;
        },
      },
      route
    ),
    undefined
  );
  assert.deepStrictEqual(observed, {
    directory: route.diagnosticDirectory,
    invocation: route.diagnosticInvocation,
  });
  assert.strictEqual(Object.isFrozen(observed), true);
  const error = notifyLifecycleEvidenceRoute(
    {
      onLifecycleEvidenceRoute: () => {
        throw new Error('route-consumer-failed');
      },
    },
    route
  );
  assert.match(error.message, /route-consumer-failed/);
}

async function testLifecycleEvidenceRouteFailureFailsRunAndTerminal() {
  const root = path.join(tempRoot, 'lifecycle-route-failure');
  const profile = path.join(root, 'profile');
  const terminalPath = path.join(root, 'unitTests.terminal-result.json');
  const cleanupPath = path.join(root, 'unitTests.cleanup-ledger.json');
  const runtimeRoot = path.join(root, 'runtime-dependencies');
  fs.mkdirSync(path.join(profile, 'logs'), { recursive: true });
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.writeFileSync(path.join(profile, 'logs', 'main.log'), 'unit profile log\n');
  const previousRuntimeRoot = process.env.LA_E2E_RUNTIME_DEPS_ROOT;
  const previousStageOwner = process.env.LA_E2E_DOTNET_STAGE_OWNER;
  let exitCode = 0;
  let routeError;
  try {
    await runVscodeTest(
      ['--label', 'unitTests'],
      {
        extraEnv: {
          LA_E2E_CLI_USER_DATA_DIR: profile,
          LA_E2E_CLI_USER_DATA_SUFFIX: 'route-failure',
          LA_E2E_CLI_PROFILE_PHASE: 'route-failure',
          LA_E2E_CLI_VSCODE_LOG_DIR: path.join(root, 'profile-evidence'),
          LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeRoot,
          LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: terminalPath,
          LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: cleanupPath,
        },
        onLifecycleEvidenceRoute: () => {
          throw new Error('unit lifecycle route notification failed');
        },
      },
      {
        commandForArgs: () => ({
          command: process.execPath,
          commandArgs: ['-e', "console.log('  1 passing (1ms)')"],
        }),
        stagedDotnetApi: {
          resolveRuntimeDependenciesRoot: () => ({ root: runtimeRoot }),
          normalizeProvisionedEnvironment: (_root, env) => env,
          ensureStagedDotnetSdk: () => ({ ownerToken: 'unit-lifecycle-route-owner' }),
          stagedDotnetEnvironment: () => ({ PATH: process.env.PATH }),
        },
      }
    );
  } catch (error) {
    exitCode = 1;
    routeError = error;
  } finally {
    restoreProcessEnvironmentValue('LA_E2E_RUNTIME_DEPS_ROOT', previousRuntimeRoot);
    restoreProcessEnvironmentValue('LA_E2E_DOTNET_STAGE_OWNER', previousStageOwner);
  }
  assert.strictEqual(exitCode, 1, 'Lifecycle route notification loss must make runVscodeTest fail');
  assert.match(String(routeError), /lifecycle routing/);
  assert.match(
    routeError.errors.map((entry) => (entry instanceof Error ? entry.message : String(entry))).join('; '),
    /unit lifecycle route notification failed/
  );
  const terminal = JSON.parse(fs.readFileSync(terminalPath, 'utf8'));
  assert.strictEqual(terminal.complete, false);
  assert.match(terminal.diagnosticsError, /unit lifecycle route notification failed/);
  assert.strictEqual(terminal.phaseResults.length, 1);
  assert.strictEqual(terminal.phaseResults[0].complete, false);
  assert.match(terminal.phaseResults[0].diagnosticsError, /unit lifecycle route notification failed/);
}

function testBoundedNestedLifecycleErrors() {
  const nested = new AggregateError(
    Array.from({ length: 12 }, (_value, index) => new Error(`nested-${index}-${'x'.repeat(1200)}`)),
    'outer-lifecycle-control'
  );
  const details = boundedErrorDetails(nested);
  assert.strictEqual(details.message, 'outer-lifecycle-control');
  assert.strictEqual(details.errors.length, 8);
  assert.ok(details.errors.every((entry) => entry.message.length <= 1024));
}

function testLifecycleFailurePropagationAndTerminalCause() {
  const diagnostic = new Error('profile-diagnostic-control');
  const cleanup = new Error('lifecycle-cleanup-control');
  assert.deepStrictEqual(mergeRequiredFailures([diagnostic], cleanup), [diagnostic, cleanup]);
  assert.match(runE2eCliSource, /finalizeCancelResult\(cancelContext,\s*cancelResult,\s*cleanupLedger,\s*requiredFailures\(\)\)/);
  assert.match(
    runE2eCliSource,
    /finalizeWorkspaceArtifactRegeneration\(regenerationContext,\s*regenerationResult,\s*cleanupLedger,\s*\[\s*\.\.\.requiredFailures\(\)/
  );
  assert.match(runE2eCliSource, /const errors = \[\s*\.\.\.requiredFailures\(\)\.map\(String\)/);
  assert.match(runE2eCliSource, /const requiredFailureList = requiredFailures\(\)/);
  assert.match(runE2eCliSource, /requiredFailureList\.length === 0/);
  assert.match(runE2eCliSource, /new AggregateError\(\s*requiredFailureList/);

  const suite = SUITE_REGISTRY.runAfterPersistenceLifecycle;
  const root = fs.mkdtempSync(path.join(tempRoot, 'lifecycle-terminal-cause-'));
  const context = {
    expectedPhaseIds: suite.expectedPhases,
    phaseResultsPath: path.join(root, 'phases.jsonl'),
    cleanupLedgerPath: path.join(root, 'cleanup.json'),
    terminalResultPath: path.join(root, 'terminal.json'),
  };
  const phases = suite.expectedPhases.map((phaseId, index) => ({
    phaseId,
    complete: index !== 0,
    exitCode: 0,
    signal: null,
    cleanupVerified: true,
    diagnosticsError: index === 0 ? cleanup.message : '',
    lifecycleError: index === 0 ? cleanup.message : '',
  }));
  fs.writeFileSync(context.phaseResultsPath, phases.map((phase) => JSON.stringify(phase)).join('\n'));
  writeSuiteFinalEvidence({
    context,
    suite,
    exitCode: 0,
    signal: null,
    processCleanup: { verified: true, retainedOriginalIdentitiesVerified: true },
  });
  const terminal = JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
  assert.strictEqual(terminal.complete, false);
  assert.match(terminal.diagnosticsError, /lifecycle-cleanup-control/);
  assert.strictEqual(terminal.phaseResults[0].complete, false);
  assert.match(terminal.phaseResults[0].diagnosticsError, /lifecycle-cleanup-control/);
}

function testCodefulDebugTasksRunEnvCarriesOwnedRoot() {
  const workspaceParent = path.join(tempRoot, 'codeful-run-parent');
  const entry = {
    label: 'codeful-modern',
    workspaceFilePath: path.join(workspaceParent, 'workspace.code-workspace'),
    workspaceDir: path.join(workspaceParent, 'workspace'),
  };
  const env = getCodefulDebugTasksRunExtraEnv({
    workspaceParent,
    entry,
    now: 12345,
  });

  assert.strictEqual(env.LA_E2E_CLI_WORKSPACE_PARENT, workspaceParent);
  assert.strictEqual(env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE, 'codeful-run');
  assert.deepStrictEqual(JSON.parse(env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE), entry);
  assert.strictEqual(env.LA_E2E_CLI_STARTUP_RESOURCE, entry.workspaceFilePath);
  assert.strictEqual(env.LA_E2E_CLI_CODEFUL_EVIDENCE_NOT_BEFORE, '11345');
}

function testGeneratedWorkspaceSnapshotFallsBackToOwnedRootForPartialManifest() {
  const ownedRoot = path.join(tempRoot, 'owned-root');
  const workspace = createSyntheticGeneratedWorkspace('owned-root', ownedRoot);
  const malformedManifestPath = path.join(tempRoot, 'malformed-manifest.json');
  fs.writeFileSync(malformedManifestPath, '{');
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-partial-manifest');

  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: malformedManifestPath,
        LA_E2E_CLI_WORKSPACE_PARENT: ownedRoot,
        LA_E2E_CLI_PROFILE_PHASE: 'create',
      },
      label: 'workspaceLifecycle',
      outcome: 'failure',
    });
  });

  const rootIndex = fs.readFileSync(path.join(artifactRoot, 'index.md'), 'utf-8');
  assert.match(rootIndex, /workspaceLifecycle/);
  const copiedWorkflow = findFileByName(artifactRoot, 'workflow.json');
  assert.ok(copiedWorkflow, `expected workflow.json to be captured under ${artifactRoot}`);
  assert.ok(copiedWorkflow.includes(path.basename(workspace)), 'expected fallback to copy the owned generated workspace');
  const snapshotIndex = findFileByName(artifactRoot, 'index.json');
  assert.ok(snapshotIndex, `expected snapshot index.json under ${artifactRoot}`);
  assert.match(fs.readFileSync(path.join(path.dirname(snapshotIndex), 'index.md'), 'utf-8'), /WORKFLOWS_SUBSCRIPTION_ID=valid/);
}

function testGeneratedWorkspaceSnapshotSourcesSupportLifecycleAndManifestShapes() {
  const manifestWorkspace = createSyntheticGeneratedWorkspace('manifest-shape');
  const lifecycleWorkspace = createSyntheticGeneratedWorkspace('lifecycle-shape');
  const manifestPath = path.join(tempRoot, 'manifest-shape.json');
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify([
      {
        label: 'manifest-standard',
        workspaceDir: manifestWorkspace,
      },
    ])}\n`
  );
  const lifecycleCaseJson = JSON.stringify({
    label: 'lifecycle-standard',
    workspaceDir: lifecycleWorkspace,
  });

  assert.deepStrictEqual(
    getWorkspaceSourcesFromManifestPath(manifestPath).map((source) => source.path),
    [manifestWorkspace]
  );
  const sources = collectGeneratedWorkspaceSnapshotSources({
    manifestPaths: [manifestPath],
    lifecycleCaseJson,
  });
  assert.deepStrictEqual(sources.map((source) => source.path).sort(), [lifecycleWorkspace, manifestWorkspace].sort());
}

function testGeneratedWorkspaceSnapshotWritesNoWorkspaceMarker() {
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-no-workspace');
  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {
        LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-bootstrap',
      },
      label: 'runtimeDependencyBootstrap',
      outcome: 'failure',
    });
  });

  const marker = findFileByName(artifactRoot, 'no-workspace-created.txt');
  assert.ok(marker, 'bootstrap phase without a workspace should write an explicit marker');
  assert.match(fs.readFileSync(marker, 'utf-8'), /no workspace created/i);
}

function testGeneratedWorkspaceSnapshotWritesNoWorkspaceMarkerForSmokeLabels() {
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-smoke-no-workspace');
  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {},
      label: 'unitTests',
      outcome: 'success',
    });
  });

  const marker = findFileByName(artifactRoot, 'no-workspace-created.txt');
  assert.ok(marker, 'non-workspace smoke labels should still publish an explicit no-workspace marker');
}

function testGeneratedWorkspaceSnapshotExplainsBehaviorNoWorkspace() {
  assert.match(
    getNoGeneratedWorkspaceSnapshotReason({ env: {}, label: 'createWorkspaceBehavior', trustedRootRecords: [] }),
    /without clicking Create/
  );

  const ownedRoot = path.join(tempRoot, 'behavior-owned-root');
  fs.mkdirSync(ownedRoot, { recursive: true });
  const artifactRoot = path.join(tempRoot, 'generated-artifacts-behavior-no-workspace');
  withEnvironment({ LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: artifactRoot }, () => {
    captureGeneratedWorkspaceDiagnostics({
      env: {
        LA_E2E_CLI_CREATE_WORKSPACE_PARENT: ownedRoot,
      },
      label: 'createWorkspaceBehavior',
      outcome: 'success',
      ownedRoots: [ownedRoot],
    });
  });

  const marker = findFileByName(artifactRoot, 'no-workspace-created.txt');
  assert.ok(marker, 'Create Workspace behavior label should write an explicit no-workspace marker');
  assert.match(fs.readFileSync(marker, 'utf-8'), /without clicking Create/);
  const index = findFileByName(artifactRoot, 'index.json');
  assert.ok(index, 'Create Workspace behavior label should write snapshot metadata');
  assert.match(fs.readFileSync(index, 'utf-8'), /No generated Logic App project\/workspace is expected/);
}

function testMsnWeatherTargetEnvAllowsLocalInteractiveMode() {
  withEnvironment(
    {
      LA_E2E_CLI_MSN_WEATHER_ALLOW_INTERACTIVE_AZURE_SETTINGS: '1',
      LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: undefined,
      WORKFLOWS_SUBSCRIPTION_ID: undefined,
      LA_E2E_CLI_AZURE_TENANT_ID: undefined,
      WORKFLOWS_TENANT_ID: undefined,
      LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: undefined,
      WORKFLOWS_RESOURCE_GROUP_NAME: undefined,
      LA_E2E_CLI_AZURE_LOCATION_NAME: undefined,
      WORKFLOWS_LOCATION_NAME: undefined,
      LA_E2E_CLI_AZURE_MANAGEMENT_BASE_URL: undefined,
      WORKFLOWS_MANAGEMENT_BASE_URI: undefined,
      CI: undefined,
      TF_BUILD: undefined,
      GITHUB_ACTIONS: undefined,
    },
    () => {
      assert.deepStrictEqual(getMsnWeatherAzureTargetEnv(), {});
    }
  );
}

function testMsnWeatherTargetEnvBlocksInteractiveModeInCi() {
  assert.strictEqual(
    canUseInteractiveMsnWeatherAzureTargetEnv({
      LA_E2E_CLI_MSN_WEATHER_ALLOW_INTERACTIVE_AZURE_SETTINGS: '1',
      CI: 'true',
    }),
    false
  );
  assert.strictEqual(
    canUseInteractiveMsnWeatherAzureTargetEnv({
      LA_E2E_CLI_MSN_WEATHER_ALLOW_INTERACTIVE_AZURE_SETTINGS: '1',
      TF_BUILD: 'True',
    }),
    false
  );
  assert.strictEqual(
    canUseInteractiveMsnWeatherAzureTargetEnv({
      LA_E2E_CLI_MSN_WEATHER_ALLOW_INTERACTIVE_AZURE_SETTINGS: '1',
      GITHUB_ACTIONS: 'true',
    }),
    false
  );
}

function testBatchMsnWeatherDisablesLocalCliFallback() {
  withEnvironment(
    {
      LA_E2E_CLI_BATCH_MODE: '1',
      LA_E2E_CLI_AZURE_ACCESS_TOKEN: undefined,
      LA_E2E_CLI_DISABLE_AZURE_CLI_TOKEN_FALLBACK: undefined,
      AzCode_UseAzureFederatedCredentials: 'false',
      FC_SERVICE_CONNECTION_ID: undefined,
      AzCode_ServiceConnectionID: undefined,
    },
    () => {
      assert.deepStrictEqual(getMsnWeatherAzureAuthEnv(), {});
      assert.strictEqual(hasHeadlessMsnWeatherAzureAuth(process.env), false);
    }
  );

  withEnvironment(
    {
      LA_E2E_CLI_BATCH_MODE: '1',
      LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: undefined,
      WORKFLOWS_SUBSCRIPTION_ID: undefined,
      LA_E2E_CLI_AZURE_TENANT_ID: undefined,
      WORKFLOWS_TENANT_ID: undefined,
      LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: undefined,
      WORKFLOWS_RESOURCE_GROUP_NAME: undefined,
      LA_E2E_CLI_MSN_WEATHER_ALLOW_INTERACTIVE_AZURE_SETTINGS: '1',
      CI: undefined,
    },
    () => {
      assert.throws(() => getMsnWeatherAzureTargetEnv(), /Set LA_E2E_CLI_AZURE_TENANT_ID/);
    }
  );
}

function testSanitizesInheritedGitCommandConfigEnv() {
  assert.deepStrictEqual(
    sanitizeInheritedGitCommandConfigEnv({
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'safe.bareRepository',
      GIT_CONFIG_VALUE_0: 'explicit',
      GIT_CONFIG_KEY_1: 'credential.interactive',
      GIT_CONFIG_VALUE_1: 'never',
      GIT_CONFIG_KEY_2: 'core.fsmonitor',
      GIT_CONFIG_VALUE_2: '',
      GIT_CONFIG_PARAMETERS: "'credential.https://github.com.helper='",
      GIT_EXEC_PATH: '/git/libexec/git-core',
      GIT_TERMINAL_PROMPT: '0',
      LA_E2E_CLI_LABEL: 'msnWeatherLifecycle',
    }),
    {
      GIT_EXEC_PATH: '/git/libexec/git-core',
      GIT_TERMINAL_PROMPT: '0',
      LA_E2E_CLI_LABEL: 'msnWeatherLifecycle',
    }
  );
}

function testBatchSuiteRegistryValidation() {
  assert.deepStrictEqual(
    normalizeSuiteSelection('linux', { platform: 'linux' }).map((suite) => suite.id),
    Object.values(SUITE_REGISTRY)
      .filter((suite) => suite.platforms.includes('linux'))
      .map((suite) => suite.id)
  );
  assert.deepStrictEqual(
    normalizeSuiteSelection('windows', { platform: 'win32' }).map((suite) => suite.id),
    Object.values(SUITE_REGISTRY)
      .filter((suite) => suite.platforms.includes('win32'))
      .map((suite) => suite.id)
  );
  assert.deepStrictEqual(
    normalizeSuiteSelection('createWorkspaceBehaviorSmoke', { platform: 'win32' }).map((suite) => suite.id),
    ['createWorkspaceBehaviorSmoke']
  );
  assert.deepStrictEqual(
    normalizeSuiteSelection('runAfterPersistenceLifecycle', { platform: 'linux' }).map((suite) => suite.id),
    ['runAfterPersistenceLifecycle']
  );
  assert.deepStrictEqual(
    normalizeSuiteSelection('runAfterPersistenceLifecycle', { platform: 'win32' }).map((suite) => suite.id),
    ['runAfterPersistenceLifecycle']
  );
  assert.strictEqual(SUITE_REGISTRY.runAfterPersistenceLifecycle.requiresAzure, true);
  assert.deepStrictEqual(SUITE_REGISTRY.runAfterPersistenceLifecycle.expectedPhases, [
    'runtimeDependencyBootstrap:bootstrap',
    'runAfterPersistenceLifecycle:create',
    'runAfterPersistenceLifecycle:author',
    'runAfterPersistenceLifecycle:reopen',
  ]);
  assert.throws(() => normalizeSuiteSelection('', { platform: 'linux' }), /requires at least one/);
  assert.throws(() => normalizeSuiteSelection('unitTests,unitTests', { platform: 'linux' }), /Duplicate/);
  assert.throws(() => normalizeSuiteSelection('doesNotExist', { platform: 'linux' }), /Unknown/);
  assert.throws(() => normalizeSuiteSelection('createWorkspaceBehaviorSmoke', { platform: 'linux' }), /not available/);
}

function testBatchSuiteEnvironmentIsolation() {
  const suite = SUITE_REGISTRY.unitTests;
  const batchRoot = path.join(tempRoot, 'batch-env');
  const admittedRuntimeRoot = path.join(tempRoot, 'admitted-batch-runtime');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite, index: 0, total: 1, now: 1, runtimeRoot: admittedRuntimeRoot });
  const env = buildSuiteEnvironment(
    {
      PATH: process.env.PATH,
      LA_E2E_CLI_STARTUP_RESOURCE: 'stale.code-workspace',
      LA_E2E_CLI_INCLUDE_MSN_WEATHER_LIFECYCLE: '1',
      LA_E2E_CLI_USER_DATA_SUFFIX: 'stale-profile',
      LA_E2E_CLI_USER_DATA_DIR: path.join(tempRoot, 'stale-user-data'),
      LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'stale-token',
      WORKFLOWS_SUBSCRIPTION_ID: 'stale-subscription',
    },
    context
  );

  assert.strictEqual(env.LA_E2E_CLI_BATCH_MODE, '1');
  assert.strictEqual(env.LA_E2E_CLI_BATCH_SUITE_ID, 'unitTests');
  assert.strictEqual(env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, admittedRuntimeRoot);
  assert.strictEqual(env.LA_E2E_RUNTIME_DEPS_ROOT, admittedRuntimeRoot);
  assert.ok(env.LA_E2E_CLI_USER_DATA_PARENT.startsWith(context.suiteRoot));
  assert.ok(env.LA_E2E_CLI_EXTENSIONS_DIR.startsWith(context.suiteRoot));
  assert.ok(env.LA_E2E_CLI_WORKSPACE_ROOT.startsWith(context.suiteRoot));
  assert.strictEqual(env.LA_E2E_CLI_VSCODE_LOG_ARTIFACT_LABEL, context.id);
  assert.ok(env.LA_E2E_CLI_VSCODE_LOG_DIR.startsWith(context.reportsRoot));
  assert.ok(env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR.startsWith(context.reportsRoot));
  assert.ok(env.LA_E2E_CLI_CREATE_WORKSPACE_FIXTURE_MANIFEST.startsWith(context.workspaceRoot));
  assert.strictEqual(env.LA_E2E_CLI_STARTUP_RESOURCE, undefined);
  assert.strictEqual(env.LA_E2E_CLI_INCLUDE_MSN_WEATHER_LIFECYCLE, undefined);
  assert.strictEqual(env.LA_E2E_CLI_USER_DATA_SUFFIX, undefined);
  assert.strictEqual(env.LA_E2E_CLI_USER_DATA_DIR, undefined);
  assert.strictEqual(env.LA_E2E_CLI_AZURE_ACCESS_TOKEN, undefined);
  assert.strictEqual(env.WORKFLOWS_SUBSCRIPTION_ID, undefined);
  assert.strictEqual(env.LA_E2E_CLI_DISABLE_UNOWNED_PORT_KILL, '1');

  const seedDir = path.join(tempRoot, 'extensions-seed');
  createPreparedExtensionsSeed(seedDir);
  prepareSuiteExtensionsDirectory({ seedDir, targetDir: context.extensionsDir });
  assert.ok(fs.existsSync(path.join(context.extensionsDir, 'extensions.json')), 'suite extensions dir should be copied from seed');
  const copiedRegistry = JSON.parse(fs.readFileSync(path.join(context.extensionsDir, 'extensions.json'), 'utf8'));
  assert.ok(copiedRegistry.length > 0, 'suite-local extension registry should contain the prepared dependencies');
  assert.ok(
    copiedRegistry.every((entry) => {
      const locationPath =
        process.platform === 'win32' ? entry.location.path.replace(/^\/([A-Za-z]:)/, '$1').replaceAll('/', path.sep) : entry.location.path;
      return path.resolve(locationPath).toLowerCase().startsWith(path.resolve(context.extensionsDir).toLowerCase());
    }),
    'suite-local extension registry should be rebuilt with target-local absolute paths'
  );
}

async function testExternalRuntimeRootContainmentAndCleanup() {
  const batchRoot = path.join(tempRoot, 'batch-external-runtime');
  fs.mkdirSync(batchRoot, { recursive: true });
  const runtimeRoot = path.join(tempRoot, 'batch-external-job-root');
  const ownerToken = 'batch-job-owner';
  fs.mkdirSync(path.join(runtimeRoot, 'DotNetSDK'), { recursive: true });
  fs.writeFileSync(
    path.join(runtimeRoot, '.e2e-dotnet-provision.json'),
    JSON.stringify({ schemaVersion: 1, runtimeRoot, requiredSdkVersions: ['6.0.428', '8.0.428', '10.0.405'], ownerToken })
  );
  const runtimeEnvironment = {
    LA_E2E_RUNTIME_DEPS_ROOT: runtimeRoot,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeRoot,
    LA_E2E_DOTNET_PROVISION_OWNER: ownerToken,
    LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
  };
  const context = createSuiteContext({
    batchRoot,
    suite: SUITE_REGISTRY.unitTests,
    index: 0,
    total: 1,
    runtimeRoot,
    runtimeEnvironment,
  });
  verifySuiteRootContainment(context);
  await cleanupSuiteTransientRoots(context);
  assert.strictEqual(fs.existsSync(runtimeRoot), true, 'External job root must survive suite cleanup');

  const sessionRoot = path.join(context.suiteRoot, 'session-runtime');
  fs.mkdirSync(sessionRoot, { recursive: true });
  await cleanupSuiteTransientRoots({
    ...context,
    runtimeRoot: sessionRoot,
    runtimeRootExternal: false,
    runtimeRootLifetime: 'session',
    tempRoot: path.join(context.suiteRoot, 'already-cleaned-temp'),
    userDataParent: path.join(context.suiteRoot, 'already-cleaned-profile'),
    workspaceRoot: path.join(context.suiteRoot, 'already-cleaned-workspace'),
    extensionsDir: path.join(context.suiteRoot, 'already-cleaned-extensions'),
    lifecycleRoot: path.join(context.suiteRoot, 'already-cleaned-lifecycle'),
  });
  assert.strictEqual(fs.existsSync(sessionRoot), false, 'Session-owned runtime root must be removed');
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
}

function diagnosticEnvironmentKeys(env) {
  return Object.keys(env).filter((key) => key.toLowerCase() === 'la_e2e_cli_diagnostic_only');
}

const REGENERATION_PROBE_VARIABLES = [
  'LA_E2E_CLI_REGENERATION_PROBE',
  'LA_E2E_CLI_REGENERATION_TRACE_FILE',
  'LA_E2E_CLI_REGENERATION_TRACE_PHASE',
  'LA_E2E_CLI_REGENERATION_TRACE_INVOCATION',
];

function regenerationProbeEnvironmentKeys(env) {
  const blocked = new Set(REGENERATION_PROBE_VARIABLES.map((key) => key.toLowerCase()));
  return Object.keys(env).filter((key) => blocked.has(key.toLowerCase()));
}

function testRegenerationDiagnosticEnvironmentIsolation() {
  const batchRoot = path.join(tempRoot, 'regeneration-diagnostic-env');
  fs.mkdirSync(batchRoot, { recursive: true });
  const regeneration = createSuiteContext({
    batchRoot,
    suite: SUITE_REGISTRY.workspaceArtifactRegeneration,
    index: 0,
    total: 2,
  });
  const otherSuite = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 1, total: 2 });
  const inherited = {
    PATH: process.env.PATH,
    LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
    la_e2e_cli_diagnostic_only: 'true',
    ...Object.fromEntries(
      REGENERATION_PROBE_VARIABLES.flatMap((key) => [
        [key, 'inherited'],
        [key.toLowerCase(), 'inherited-lower'],
      ])
    ),
  };
  const extra = {
    La_E2E_Cli_Diagnostic_Only: 'true',
    ...Object.fromEntries(
      REGENERATION_PROBE_VARIABLES.flatMap((key) => [
        [key, 'scoped'],
        [key.replace('LA_E2E_CLI_', 'lA_E2e_ClI_'), 'scoped-mixed'],
      ])
    ),
    LA_E2E_CLI_REGENERATION_PROBE_EXTRA: 'retained',
    UNRELATED_SUITE_VALUE: 'retained',
  };

  for (const options of [{}, { diagnosticOnly: false }, { diagnosticOnly: 'true' }, { diagnosticOnly: 1 }]) {
    const canonical = buildSuiteEnvironment(inherited, regeneration, extra, options);
    assert.deepStrictEqual(diagnosticEnvironmentKeys(canonical), [], 'Inherited and extra diagnostic values must be stripped');
    assert.deepStrictEqual(regenerationProbeEnvironmentKeys(canonical), [], 'Canonical runs must strip inherited and scoped probes');
    assert.strictEqual(canonical.LA_E2E_CLI_REGENERATION_PROBE_EXTRA, 'retained');
    assert.strictEqual(canonical.UNRELATED_SUITE_VALUE, 'retained');
  }
  const optedIn = buildSuiteEnvironment(inherited, regeneration, extra, { diagnosticOnly: true });
  assert.deepStrictEqual(diagnosticEnvironmentKeys(optedIn), ['LA_E2E_CLI_DIAGNOSTIC_ONLY']);
  assert.strictEqual(optedIn.LA_E2E_CLI_DIAGNOSTIC_ONLY, 'true');
  assert.deepStrictEqual(regenerationProbeEnvironmentKeys(optedIn), [], 'The runner must not arm product probes in diagnostic mode');
  const optedInOtherSuite = buildSuiteEnvironment(inherited, otherSuite, extra, { diagnosticOnly: true });
  assert.deepStrictEqual(
    diagnosticEnvironmentKeys(optedInOtherSuite),
    [],
    'Diagnostic mode must not enable product diagnostics for a different suite'
  );
  assert.deepStrictEqual(regenerationProbeEnvironmentKeys(optedInOtherSuite), []);
}

async function testBatchRegenerationDiagnosticPropagation() {
  const seedDir = path.join(tempRoot, 'batch-diagnostic-seed');
  createPreparedExtensionsSeed(seedDir);
  const suites = [SUITE_REGISTRY.unitTests, SUITE_REGISTRY.workspaceArtifactRegeneration];
  for (const diagnosticOnly of [false, true]) {
    const seen = new Map();
    const aggregate = await runBatchSuites({
      suites,
      batchRoot: path.join(tempRoot, `batch-diagnostic-${diagnosticOnly}`),
      seedDir,
      baseEnv: {
        PATH: process.env.PATH,
        LA_E2E_RUNTIME_DEPS_ROOT: unitRuntimeRoot,
        LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: unitRuntimeRoot,
        LA_E2E_DOTNET_PROVISION_OWNER: unitRuntimeOwner,
        LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
        LA_E2E_CLI_DIAGNOSTIC_ONLY: 'true',
        la_e2e_cli_diagnostic_only: 'true',
        ...Object.fromEntries(REGENERATION_PROBE_VARIABLES.map((key, index) => [index % 2 ? key : key.toLowerCase(), 'inherited'])),
      },
      diagnosticOnly,
      runSuite: async ({ suite, context, env }) => {
        seen.set(suite.id, {
          diagnostic: diagnosticEnvironmentKeys(env).map((key) => [key, env[key]]),
          probe: regenerationProbeEnvironmentKeys(env),
        });
        writeSuiteTerminalAndCleanup(context);
        return { exitCode: 0, signal: null, output: '1 passing\n' };
      },
    });
    assert.deepStrictEqual(seen.get('unitTests'), { diagnostic: [], probe: [] });
    assert.deepStrictEqual(seen.get('workspaceArtifactRegeneration'), {
      diagnostic: diagnosticOnly ? [['LA_E2E_CLI_DIAGNOSTIC_ONLY', 'true']] : [],
      probe: [],
    });
    assert.strictEqual(aggregate.diagnosticOnly, diagnosticOnly);
    assert.strictEqual(aggregate.fullRollup, false, 'A partial diagnostic selection cannot become a full rollup');
  }
}

async function testBatchRejectsInvalidExtensionSeedBeforeLaunch() {
  const seedDir = path.join(tempRoot, 'invalid-extensions-seed');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.writeFileSync(path.join(seedDir, 'extensions.json'), '[]');
  let launchCount = 0;

  await assert.rejects(
    runBatchSuites({
      suites: [SUITE_REGISTRY.unitTests],
      batchRoot: path.join(tempRoot, 'invalid-seed-batch'),
      seedDir,
      runSuite: async () => {
        launchCount += 1;
        return { exitCode: 0, signal: null, processCleanup: { verified: true } };
      },
    }),
    /prepared-extensions-content-manifest\.json/
  );
  assert.strictEqual(launchCount, 0, 'invalid prepared dependency seeds must fail before any suite wrapper launches');
}

function testBatchShortProfileParentOwnership() {
  const directoryStat = { isDirectory: () => true, isSymbolicLink: () => false };
  const fallback = path.join(tempRoot, 'batch-owned-profile-parent');
  fs.mkdirSync(fallback, { recursive: true });

  assert.strictEqual(
    getBatchExecutionUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: '/tmp/lalv.A1b2c3' }, fallback, {
      platform: 'linux',
      lstat: () => directoryStat,
    }),
    '/tmp/lalv.A1b2c3'
  );
  assert.throws(
    () =>
      getBatchExecutionUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: '/mnt/vss/_work/_temp/profiles' }, fallback, {
        platform: 'linux',
        lstat: () => directoryStat,
      }),
    /unsafe short profile parent/
  );
  assert.throws(
    () =>
      getBatchExecutionUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: '/tmp/lalv.A1b2c3' }, fallback, {
        platform: 'linux',
        lstat: () => ({ isDirectory: () => true, isSymbolicLink: () => true }),
      }),
    /externally owned directory/
  );

  const windowsParent = 'D:\\a\\_temp\\profiles\\wm';
  assert.strictEqual(
    getBatchExecutionUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: windowsParent }, fallback, {
      platform: 'win32',
      lstat: () => directoryStat,
    }),
    path.win32.resolve(windowsParent)
  );
  assert.throws(
    () =>
      getBatchExecutionUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: `D:\\${'long\\'.repeat(30)}profiles` }, fallback, {
        platform: 'win32',
        lstat: () => directoryStat,
      }),
    /too long for nested VS Code logs/
  );

  const batchSource = fs.readFileSync(path.join(__dirname, 'e2e-cli-batch.js'), 'utf8');
  assert.ok(
    batchSource.includes('LA_E2E_CLI_USER_DATA_PARENT: executionUserDataParent') &&
      !batchSource.includes('context.userDataParent = getBatchExecutionUserDataParent('),
    'An inherited short profile parent may be used for execution but must not become a recursively deleted suite-owned root'
  );
}

async function testExternalProfileParentSurvivesSuiteCleanup() {
  const batchRoot = fs.mkdtempSync(path.join(tempRoot, 'external-profile-cleanup-'));
  const externalParent = fs.mkdtempSync(path.join(os.tmpdir(), 'laexternal.'));
  const sentinel = path.join(externalParent, 'pipeline-owned.sentinel');
  try {
    fs.writeFileSync(sentinel, 'preserve');
    const context = createSuiteContext({
      batchRoot,
      suite: SUITE_REGISTRY.workspaceArtifactRegeneration,
      index: 0,
      total: 1,
    });
    const executionParent = getBatchExecutionUserDataParent({ LA_E2E_CLI_USER_DATA_PARENT: externalParent }, context.userDataParent, {
      platform: process.platform,
      maxWindowsParentLength: 260,
    });
    assert.strictEqual(executionParent, externalParent);

    await cleanupSuiteTransientRoots(context);

    assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), 'preserve');
    assert.strictEqual(fs.existsSync(context.userDataParent), false);
    assert.strictEqual(fs.existsSync(externalParent), true);
  } finally {
    fs.rmSync(externalParent, { recursive: true, force: true });
  }
}

async function testBatchSuiteScopedCredentials() {
  assert.deepStrictEqual(await getSuiteScopedCredentialEnv({ LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'token' }, SUITE_REGISTRY.unitTests), {});
  const scoped = await getSuiteScopedCredentialEnv(
    {
      LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'token',
      LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT: new Date().toISOString(),
      LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: 'subscription',
      WORKFLOWS_SUBSCRIPTION_ID: 'workflow-subscription',
      PATH: process.env.PATH,
    },
    SUITE_REGISTRY.msnWeatherLifecycle
  );
  assert.strictEqual(scoped.LA_E2E_CLI_AZURE_ACCESS_TOKEN, 'token');
  assert.strictEqual(scoped.LA_E2E_CLI_AZURE_SUBSCRIPTION_ID, 'subscription');
  assert.strictEqual(scoped.WORKFLOWS_SUBSCRIPTION_ID, 'workflow-subscription');
  assert.strictEqual(scoped.PATH, undefined);
  const httpScoped = await getSuiteScopedCredentialEnv(
    {
      LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'http-token',
      LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT: new Date().toISOString(),
      LA_E2E_CLI_AZURE_TENANT_ID: 'http-tenant',
      LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: 'http-subscription',
      LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: 'http-resource-group',
      LA_E2E_CLI_AZURE_LOCATION_NAME: 'westus',
      LA_E2E_CLI_AZURE_MANAGEMENT_BASE_URL: 'https://management.azure.com',
    },
    SUITE_REGISTRY.httpTimeoutLifecycle
  );
  assert.strictEqual(httpScoped.LA_E2E_CLI_AZURE_ACCESS_TOKEN, 'http-token');
  assert.strictEqual(httpScoped.LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME, 'http-resource-group');
  await assert.rejects(
    () => getSuiteScopedCredentialEnv({}, SUITE_REGISTRY.msnWeatherLifecycle),
    /refusing to use ambient Azure CLI profile fallback/
  );
  await assert.rejects(
    () => getSuiteScopedCredentialEnv({ LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'token' }, SUITE_REGISTRY.msnWeatherLifecycle),
    /EXPIRES_ON/
  );
  const providerPath = path.join(tempRoot, `azure-token-provider-${Date.now()}.cjs`);
  fs.writeFileSync(
    providerPath,
    `exports.getAccessTokenForSuite = async () => ({ accessToken: 'provider-token', expiresOnTimestamp: ${Date.now() + 60 * 60 * 1000}, expiresOn: '${new Date(
      Date.now() + 60 * 60 * 1000
    ).toISOString()}', mintedAt: '${new Date().toISOString()}' });\n`
  );
  const providerScoped = await getSuiteScopedCredentialEnv(
    { LA_E2E_CLI_AZURE_TOKEN_PROVIDER: providerPath },
    SUITE_REGISTRY.msnWeatherLifecycle
  );
  assert.strictEqual(providerScoped.LA_E2E_CLI_AZURE_ACCESS_TOKEN, 'provider-token');
}

async function testBatchContinuesAfterOrdinaryFailure() {
  const suites = [SUITE_REGISTRY.unitTests, SUITE_REGISTRY.createWorkspaceBehavior];
  const batchRoot = path.join(tempRoot, 'batch-ordinary-failure');
  const seedDir = path.join(tempRoot, 'batch-ordinary-seed');
  fs.mkdirSync(seedDir, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  const launched = [];
  const aggregate = await runBatchSuites({
    suites,
    batchRoot,
    seedDir,
    baseEnv: unitBatchRuntimeEnvironment(),
    runSuite: async ({ suite, context, env }) => {
      assert.strictEqual(fs.existsSync(path.join(context.extensionsDir, CONTENT_MANIFEST_NAME)), true);
      assert.strictEqual(env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR, seedDir);
      assert.strictEqual(env.LA_E2E_CLI_EXTENSIONS_DIR, context.extensionsDir);
      launched.push(suite.id);
      writeSuiteTerminalAndCleanup(context, { exitCode: suite.id === 'unitTests' ? 1 : 0 });
      return suite.id === 'unitTests'
        ? { exitCode: 1, signal: null, output: '1 failing\n' }
        : { exitCode: 0, signal: null, output: '1 passing\n' };
    },
  });

  assert.deepStrictEqual(launched, ['unitTests', 'createWorkspaceBehavior']);
  assert.strictEqual(aggregate.aggregateOutcome, 'failed');
  assert.strictEqual(aggregate.complete, true);
  assert.deepStrictEqual(
    aggregate.suites.map((suite) => suite.classification),
    ['ordinaryFailure', 'success']
  );
}

async function testBatchStopsAfterRuntimePreflightFailure() {
  const suites = [SUITE_REGISTRY.unitTests, SUITE_REGISTRY.createWorkspaceBehavior];
  const batchRoot = path.join(tempRoot, 'batch-runtime-preflight-failure');
  const seedDir = path.join(tempRoot, 'batch-runtime-preflight-seed');
  const invalidRuntimeRoot = path.join(tempRoot, 'batch-runtime-preflight-unprovisioned');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.mkdirSync(invalidRuntimeRoot, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  const launched = [];
  const aggregate = await runBatchSuites({
    suites,
    batchRoot,
    seedDir,
    baseEnv: {
      LA_E2E_RUNTIME_DEPS_ROOT: invalidRuntimeRoot,
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: invalidRuntimeRoot,
      LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
    },
    runSuite: async ({ suite, context }) => {
      launched.push(suite.id);
      writeSuiteTerminalAndCleanup(context, { exitCode: 1 });
      return { exitCode: 1, signal: null, output: '1 failing\n' };
    },
  });

  assert.deepStrictEqual(launched, ['unitTests']);
  assert.strictEqual(aggregate.containmentBreach, true);
  assert.strictEqual(aggregate.stoppedAfter, 'unitTests');
  assert.match(aggregate.suites[0].reason, /lacks provisioning\/admission identity/);
  assert.deepStrictEqual(
    aggregate.suites.map((suite) => suite.finalOutcome),
    ['infrastructureFailure', 'blocked']
  );
}

async function testBatchStopsAfterContainmentBreach() {
  const suites = [SUITE_REGISTRY.unitTests, SUITE_REGISTRY.createWorkspaceBehavior];
  const batchRoot = path.join(tempRoot, 'batch-breach');
  const seedDir = path.join(tempRoot, 'batch-breach-seed');
  fs.mkdirSync(seedDir, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  const launched = [];
  const aggregate = await runBatchSuites({
    suites,
    batchRoot,
    seedDir,
    baseEnv: unitBatchRuntimeEnvironment(),
    runSuite: async ({ suite, context }) => {
      launched.push(suite.id);
      writeSuiteTerminalAndCleanup(context, { exitCode: 1, cleanupVerified: false });
      return {
        exitCode: 1,
        signal: null,
        output: '[generated-workspace-diagnostics] Unable to remove owned workspace parent after test',
      };
    },
  });

  assert.deepStrictEqual(launched, ['unitTests']);
  assert.strictEqual(aggregate.containmentBreach, true);
  assert.strictEqual(aggregate.stoppedAfter, 'unitTests');
  assert.deepStrictEqual(
    aggregate.suites.map((suite) => suite.finalOutcome),
    ['infrastructureFailure', 'blocked']
  );
  const verifiedCleanup = { schemaVersion: 1, verified: true, phaseCleanupVerified: true, processTreeVerified: true };
  const completeTerminal = {
    schemaVersion: 1,
    complete: true,
    cleanupVerified: true,
    exitCode: 1,
    signal: null,
    diagnosticsError: '',
    phaseCompleteness: true,
  };
  assert.strictEqual(
    classifySuiteRunResult({
      exitCode: 1,
      signal: null,
      output: '2 failing\n',
      terminalResult: completeTerminal,
      cleanupLedger: verifiedCleanup,
    }).category,
    'ordinaryFailure'
  );
  assert.strictEqual(
    classifySuiteRunResult({
      exitCode: 1,
      signal: null,
      output: 'source is outside wrapper-created owned roots',
      terminalResult: completeTerminal,
      cleanupLedger: verifiedCleanup,
    }).category,
    'containmentBreach'
  );
  assert.strictEqual(classifySuiteRunResult({ exitCode: 0, signal: null, output: '' }).category, 'containmentBreach');
  assert.strictEqual(
    classifySuiteRunResult({
      exitCode: 1,
      signal: null,
      output: '1 failing\n',
      terminalResult: { ...completeTerminal, duplicatePhaseIds: [], blockedPhaseIds: ['phase-b'] },
      cleanupLedger: verifiedCleanup,
    }).category,
    'ordinaryFailure'
  );
  assert.strictEqual(
    classifySuiteRunResult({
      exitCode: 0,
      signal: null,
      output: '0 passing\n',
      terminalResult: { ...completeTerminal, exitCode: 0, duplicatePhaseIds: [] },
      cleanupLedger: verifiedCleanup,
    }).category,
    'containmentBreach'
  );
  assert.strictEqual(
    classifySuiteRunResult({
      exitCode: 0,
      signal: null,
      output: '1 passing\n',
      terminalResult: { ...completeTerminal, exitCode: 0, duplicatePhaseIds: ['unitTests'] },
      cleanupLedger: verifiedCleanup,
    }).category,
    'containmentBreach'
  );
}

function unitBatchRuntimeEnvironment() {
  return {
    LA_E2E_RUNTIME_DEPS_ROOT: unitRuntimeRoot,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: unitRuntimeRoot,
    LA_E2E_DOTNET_PROVISION_OWNER: unitRuntimeOwner,
    LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
  };
}

function restoreProcessEnvironmentValue(name, value) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

async function runContainedLifecycleStartupVerification(args, options) {
  assert.deepStrictEqual(args, ['--label', 'lifecycleStartupProof']);
  assert.strictEqual(options.lifecycleVerificationOnly, true);
  const launch = spawnContainedProcess(process.execPath, [createWrapperFixtureScript('lifecycle-verifier')], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, ...options.extraEnv },
    lifecycleVerificationOnly: true,
  });
  const { code, signal } = await new Promise((resolve, reject) => {
    launch.child.once('error', reject);
    launch.child.once('close', (childCode, childSignal) => resolve({ code: childCode, signal: childSignal }));
  });
  const closure = launch.readClosure(code, signal);
  assert.strictEqual(isLifecycleVerificationClosureAccepted(closure), true);
  assert.strictEqual(closure.rootExitCode, 0);
  assert.strictEqual(closure.rootSignal, null);
  lifecycleVerifierRuns.push({
    directory: launch.diagnosticDirectory,
    invocation: launch.diagnosticInvocation,
    rootPid: closure.rootPid,
  });
  return closure.rootExitCode;
}

async function testRunSuiteWrapperProcessWritesStructuredResults() {
  const batchRoot = path.join(tempRoot, 'wrapper-process-success');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 });
  const result = await runSuiteWrapperProcess({
    suite: SUITE_REGISTRY.unitTests,
    context,
    env: buildSuiteEnvironment(process.env, context),
    timeoutMs: 10_000,
    scriptPath: createWrapperFixtureScript('success'),
    lifecycleVerificationRun: runContainedLifecycleStartupVerification,
  });

  assert.strictEqual(result.exitCode, 0);
  assert.strictEqual(result.error, undefined);
  const terminal = JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
  const cleanup = JSON.parse(fs.readFileSync(context.cleanupLedgerPath, 'utf8'));
  assert.strictEqual(terminal.complete, true);
  assert.strictEqual(terminal.cleanupVerified, true);
  assert.strictEqual(terminal.originalProcessClosureVerified, true);
  assert.strictEqual(terminal.processClosureProof, 'retained-original-identities');
  assert.strictEqual(cleanup.verified, true);
  assert.strictEqual(cleanup.processCleanup.retainedOriginalIdentitiesVerified, true);
  assert.match(cleanup.processCleanup.mechanism, /^(windows-job-object|linux-subreaper)$/);
  const lifecycleEvidence = cleanup.processCleanup.lifecycleEvidence;
  const verifier = lifecycleVerifierRuns.at(-1);
  assert.notStrictEqual(lifecycleEvidence.startup.actualInvocation, lifecycleEvidence.invocation);
  assert.notStrictEqual(lifecycleEvidence.startup.rootPid, lifecycleEvidence.rootPid);
  assert.strictEqual(lifecycleEvidence.startup.actualInvocation, verifier.invocation);
  assert.strictEqual(lifecycleEvidence.startup.rootPid, verifier.rootPid);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(lifecycleEvidence.nextStartupLink, 'utf8')), {
    directory: verifier.directory,
    invocation: verifier.invocation,
  });
  assert.strictEqual(
    lifecycleEvidence.startup.nativeIdentity.processes.some(
      (processRecord) => processRecord.pid === verifier.rootPid && processRecord.metadataStatus === 'captured'
    ),
    true
  );
  assert.strictEqual(fs.existsSync(path.join(context.workspaceRoot, 'wrapper-owned-control.txt')), true);
  assert.strictEqual(fs.existsSync(path.join(context.runtimeRoot, 'wrapper-owned-control.txt')), true);
}

async function testRunSuiteWrapperProcessRejectsMissingLifecycleEvidence() {
  const batchRoot = path.join(tempRoot, 'wrapper-process-missing-lifecycle');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 });
  const result = await runSuiteWrapperProcess({
    suite: SUITE_REGISTRY.unitTests,
    context,
    env: buildSuiteEnvironment(process.env, context),
    timeoutMs: 10_000,
    scriptPath: createWrapperFixtureScript('missing-lifecycle-evidence'),
  });

  assert.strictEqual(result.exitCode, 0, 'The fixture body and retained-process closure succeed');
  assert.strictEqual(result.processCleanup.lifecycleEvidenceProductionAttempted, true);
  assert.match(result.processCleanup.lifecycleProducerError, /authenticated extension-host lifecycle records|without evidence/);
  const terminal = JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
  const cleanup = JSON.parse(fs.readFileSync(context.cleanupLedgerPath, 'utf8'));
  assert.strictEqual(terminal.complete, false, 'Contained closure cannot replace mandatory lifecycle evidence');
  assert.strictEqual(terminal.cleanupVerified, false);
  assert.strictEqual(cleanup.verified, false);
  assert.strictEqual(cleanup.processAcceptanceVerified, false);
}

async function testBatchRegenerationRejectsMissingStagingEvidence() {
  const batchRoot = path.join(tempRoot, 'batch-regeneration-missing-staging');
  fs.mkdirSync(batchRoot, { recursive: true });
  const suite = SUITE_REGISTRY.workspaceArtifactRegeneration;
  const context = createSuiteContext({ batchRoot, suite, index: 0, total: 1 });
  const result = await runSuiteWrapperProcess({
    suite,
    context,
    env: buildSuiteEnvironment(process.env, context),
    timeoutMs: 10_000,
    scriptPath: createWrapperFixtureScript('success'),
    lifecycleVerificationRun: runContainedLifecycleStartupVerification,
  });
  assert.strictEqual(result.exitCode, 0, 'The fixture body and retained-process closure succeed');
  assert.match(result.error?.message, /diagnostics are incomplete before outer staging/);
  const terminal = JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
  const cleanup = JSON.parse(fs.readFileSync(context.cleanupLedgerPath, 'utf8'));
  assert.strictEqual(terminal.complete, false, 'A successful batch body cannot replace required family staging');
  assert.strictEqual(terminal.cleanupVerified, false);
  assert.strictEqual(cleanup.verified, false);
  assert.match(terminal.diagnosticsError, /diagnostics are incomplete before outer staging/);
  const seedDir = path.join(batchRoot, 'prepared-extensions');
  createPreparedExtensionsSeed(seedDir);
  const resultsDir = path.join(batchRoot, 'direct-results');
  const directCode = await runDirectFamily(suite.id, undefined, {
    batchRoot,
    resultsDir,
    seedDir,
    timeoutMs: 10_000,
    scriptPath: createWrapperFixtureScript('success'),
    lifecycleVerificationRun: runContainedLifecycleStartupVerification,
  });
  assert.strictEqual(directCode, 1, 'Direct regeneration must also reject successful bodies without staged evidence');
  const directTerminal = JSON.parse(fs.readFileSync(path.join(resultsDir, `${suite.id}.terminal-result.json`), 'utf8'));
  assert.strictEqual(directTerminal.complete, false);
  assert.strictEqual(directTerminal.cleanupVerified, false);
}

async function testDirectRegenerationDiagnosticPropagation() {
  const root = path.join(tempRoot, 'direct-regeneration-diagnostic-env');
  const seedDir = path.join(root, 'seed');
  const scriptPath = path.join(root, 'capture-environment.js');
  fs.mkdirSync(root, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  fs.writeFileSync(
    scriptPath,
    [
      "const fs = require('node:fs');",
      "const keys = Object.keys(process.env).filter((key) => key.toLowerCase() === 'la_e2e_cli_diagnostic_only');",
      'const probes = Object.keys(process.env).filter((key) => /^la_e2e_cli_regeneration_(?:probe|trace_(?:file|phase|invocation))$/i.test(key));',
      'fs.writeFileSync(process.env.E2E_GATE_TEST_OUTPUT, JSON.stringify({ diagnostic: keys.map((key) => [key, process.env[key]]), probes }));',
      'process.exit(1);',
    ].join('\n')
  );
  const previousFlag = process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY;
  const previousOutput = process.env.E2E_GATE_TEST_OUTPUT;
  const inheritedProbeKeys = REGENERATION_PROBE_VARIABLES.map((key, index) => (index % 2 ? key : key.toLowerCase()));
  const previousProbeValues = Object.fromEntries(inheritedProbeKeys.map((key) => [key, process.env[key]]));
  try {
    for (const key of inheritedProbeKeys) process.env[key] = 'inherited-untrusted';
    for (const value of ['false', '1', 'true']) {
      const capturePath = path.join(root, `capture-${value}.json`);
      process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY = value;
      process.env.E2E_GATE_TEST_OUTPUT = capturePath;
      const exitCode = await runDirectFamily('workspaceArtifactRegeneration', undefined, {
        batchRoot: path.join(root, `batch-${value}`),
        resultsDir: path.join(root, `results-${value}`),
        seedDir,
        timeoutMs: 10_000,
        scriptPath,
      });
      assert.strictEqual(exitCode, 1, 'The intentionally failing fixture must remain a failed suite');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(capturePath, 'utf8')), {
        diagnostic: value === 'true' ? [['LA_E2E_CLI_DIAGNOSTIC_ONLY', 'true']] : [],
        probes: [],
      });
    }
  } finally {
    if (previousFlag === undefined) delete process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY;
    else process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY = previousFlag;
    if (previousOutput === undefined) delete process.env.E2E_GATE_TEST_OUTPUT;
    else process.env.E2E_GATE_TEST_OUTPUT = previousOutput;
    for (const key of inheritedProbeKeys) {
      if (previousProbeValues[key] === undefined) delete process.env[key];
      else process.env[key] = previousProbeValues[key];
    }
  }
}

async function testDirectRegenerationRetainsRejectedClosureDiagnostics() {
  const root = path.join(tempRoot, 'regeneration-rejected-closure');
  const seedDir = path.join(root, 'seed');
  const resultsDir = path.join(root, 'results');
  const destination = path.join(root, 'published-diagnostics');
  const scriptPath = path.join(root, 'original-wrapper.js');
  const previousDestination = process.env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR;
  const rawResult = '{"scenario":"workspace-artifact-regeneration","observationPassed":true,"complete":false}\n';
  fs.mkdirSync(root, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  fs.writeFileSync(
    scriptPath,
    [
      "const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');",
      'const diagnosticRoot=process.env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR;',
      "const workspace=path.join(process.env.LA_E2E_CLI_WORKSPACE_ROOT,'original-workspace');",
      "const pidFile=path.join(diagnosticRoot,'original-descendant.pid');",
      "if(process.argv[2]==='descendant'){",
      'fs.writeFileSync(pidFile,String(process.pid));',
      'setTimeout(()=>{},60000);',
      '}else{',
      'fs.mkdirSync(workspace,{recursive:true});',
      "fs.writeFileSync(path.join(workspace,'original.txt'),'retain original workspace');",
      "fs.mkdirSync(path.join(diagnosticRoot,'vscode-logs'),{recursive:true});",
      `fs.writeFileSync(path.join(diagnosticRoot,'final-result.json'),${JSON.stringify(rawResult)});`,
      "fs.writeFileSync(path.join(diagnosticRoot,'code.log'),'original regular Code diagnostics\\n');",
      'fs.writeFileSync(path.join(diagnosticRoot,\'vscode-single-prompt-observations.jsonl\'),\'{"ready":true,"containers":[]}\\n\');',
      "fs.writeFileSync(path.join(diagnosticRoot,'vscode-logs','original.log'),'original extension activation diagnostics\\n');",
      "const child=spawn(process.execPath,[__filename,'descendant'],{detached:true,stdio:'ignore',cwd:workspace});",
      'child.unref();',
      'const timer=setInterval(()=>{if(fs.existsSync(pidFile)){clearInterval(timer);process.exit(0);}},20);',
      '}',
    ].join('\n')
  );
  process.env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR = destination;
  try {
    const code = await runDirectFamily('workspaceArtifactRegeneration', undefined, {
      batchRoot: path.join(root, 'batch'),
      resultsDir,
      seedDir,
      scriptPath,
      timeoutMs: 20_000,
    });
    assert.strictEqual(code, 1, 'Recovered descendants must still fail the direct family');
    const terminalPath = path.join(resultsDir, 'workspaceArtifactRegeneration.terminal-result.json');
    const cleanupPath = path.join(resultsDir, 'workspaceArtifactRegeneration.cleanup-ledger.json');
    const terminal = JSON.parse(fs.readFileSync(terminalPath, 'utf8'));
    const cleanup = JSON.parse(fs.readFileSync(cleanupPath, 'utf8'));
    assert.strictEqual(terminal.complete, false);
    assert.strictEqual(terminal.originalProcessClosureVerified, false);
    assert.strictEqual(cleanup.verified, false);
    assert.strictEqual(cleanup.processCleanup.rootExitCode, 0);
    assert.strictEqual(cleanup.processCleanup.forcedTerminationAttempted, true);
    assert.match(terminal.diagnosticsError, /ownership containment was not empty/);
    const batch = path.join(root, 'batch', fs.readdirSync(path.join(root, 'batch'))[0]);
    const suiteRoot = path.join(
      batch,
      fs.readdirSync(batch).find((name) => name.startsWith('01-'))
    );
    assert.strictEqual(fs.existsSync(path.join(suiteRoot, 'workspaces', 'original-workspace', 'original.txt')), true);
    assert.strictEqual(fs.existsSync(unitRuntimeRoot), true);
    assert.strictEqual(fs.existsSync(path.join(unitRuntimeRoot, '.e2e-dotnet-provision.json')), true);
    assert.strictEqual(fs.readFileSync(path.join(destination, 'final-result.json'), 'utf8'), rawResult);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(destination, 'prompt-observations.jsonl'), 'utf8')), {
      phase: 'vscode-single',
      observation: { ready: true, containers: [] },
    });
    assert.strictEqual(
      fs.readFileSync(path.join(destination, 'vscode-logs', 'original.log'), 'utf8'),
      'original extension activation diagnostics\n'
    );
    assert.strictEqual(
      fs.readFileSync(path.join(destination, 'outer-terminal-result.json'), 'utf8'),
      fs.readFileSync(terminalPath, 'utf8')
    );
    assert.strictEqual(fs.readFileSync(path.join(destination, 'outer-cleanup-ledger.json'), 'utf8'), fs.readFileSync(cleanupPath, 'utf8'));
    assert.strictEqual(
      fs.existsSync(path.join(destination, 'terminal-result.json')),
      false,
      'Do not manufacture missing family staging receipts'
    );
    assert.strictEqual(fs.existsSync(path.join(destination, 'cleanup-ledger.json')), false);
    const pid = Number(fs.readFileSync(path.join(destination, 'original-descendant.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), 'The retained original must really have been contained and recovered');
  } finally {
    if (previousDestination === undefined) {
      delete process.env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR;
    } else {
      process.env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR = previousDestination;
    }
  }
}

async function testDirectHttpFamilyRetainsWrapperPhaseJournal() {
  const resultsDir = path.join(tempRoot, 'direct-http-results');
  const batchRoot = path.join(tempRoot, 'direct-http-batch');
  const seedDir = path.join(tempRoot, 'direct-http-extensions');
  fs.mkdirSync(batchRoot, { recursive: true });
  fs.mkdirSync(seedDir, { recursive: true });
  createPreparedExtensionsSeed(seedDir);
  const credentialKeys = [
    'LA_E2E_CLI_AZURE_ACCESS_TOKEN',
    'LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON',
    'LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT',
  ];
  const previous = Object.fromEntries(credentialKeys.map((key) => [key, process.env[key]]));
  process.env.LA_E2E_CLI_AZURE_ACCESS_TOKEN = 'unit-http-token';
  process.env.LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  process.env.LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT = new Date().toISOString();
  try {
    const code = await runDirectFamily('httpTimeoutLifecycle', undefined, {
      resultsDir,
      batchRoot,
      seedDir,
      timeoutMs: 10_000,
      scriptPath: createWrapperFixtureScript('success'),
      lifecycleVerificationRun: runContainedLifecycleStartupVerification,
    });
    assert.strictEqual(code, 0);
    const terminal = JSON.parse(fs.readFileSync(path.join(resultsDir, 'httpTimeoutLifecycle.terminal-result.json'), 'utf8'));
    assert.deepStrictEqual(terminal.expectedPhaseIds, SUITE_REGISTRY.httpTimeoutLifecycle.expectedPhases);
    assert.deepStrictEqual(terminal.observedPhaseIds, SUITE_REGISTRY.httpTimeoutLifecycle.expectedPhases);
    assert.strictEqual(terminal.complete, true);
    assert.strictEqual(terminal.cleanupVerified, true);
    assert.strictEqual(terminal.originalProcessClosureVerified, true);
    assert.strictEqual(terminal.processClosureProof, 'retained-original-identities');
    const suiteRoot = fs.readdirSync(batchRoot).map((entry) => path.join(batchRoot, entry))[0];
    assert.strictEqual(fs.existsSync(path.join(suiteRoot, 'workspaces')), false);
    assert.strictEqual(fs.existsSync(path.join(suiteRoot, 'runtime-dependencies')), false);
  } finally {
    for (const key of credentialKeys) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

function testDirectFamilyInheritsCanonicalOrderedEvidenceContext() {
  const suite = SUITE_REGISTRY.httpTimeoutLifecycle;
  const generated = {
    evidenceDir: path.join(tempRoot, 'generated-evidence'),
    evidenceInvocation: 'generated-invocation',
    stableField: 'preserved',
  };
  assert.strictEqual(applyInheritedOrderedEvidenceContext(generated, suite, {}), generated);

  const inheritedDir = path.join(tempRoot, 'canonical-evidence');
  assert.deepStrictEqual(
    applyInheritedOrderedEvidenceContext(generated, suite, {
      LA_E2E_CLI_EVIDENCE_DIR: inheritedDir,
      LA_E2E_CLI_EVIDENCE_INVOCATION: 'canonical-invocation',
      LA_E2E_CLI_EVIDENCE_SUITE_ID: suite.id,
    }),
    {
      ...generated,
      evidenceDir: path.resolve(inheritedDir),
      evidenceInvocation: 'canonical-invocation',
    }
  );
  assert.throws(
    () =>
      applyInheritedOrderedEvidenceContext(generated, suite, {
        LA_E2E_CLI_EVIDENCE_DIR: inheritedDir,
      }),
    /incomplete or mismatched/
  );
  assert.throws(
    () =>
      applyInheritedOrderedEvidenceContext(generated, suite, {
        LA_E2E_CLI_EVIDENCE_DIR: inheritedDir,
        LA_E2E_CLI_EVIDENCE_INVOCATION: 'canonical-invocation',
        LA_E2E_CLI_EVIDENCE_SUITE_ID: 'statelessVariablesLifecycle',
      }),
    /incomplete or mismatched/
  );
}

function testOrderedEvidenceInitializationRejectsMismatchBeforeMutation() {
  const evidenceDir = path.join(tempRoot, 'mismatched-inherited-evidence');
  const screenshotDir = path.join(evidenceDir, 'screenshots');
  const markerPath = path.join(screenshotDir, 'existing.png');
  fs.mkdirSync(screenshotDir, { recursive: true });
  fs.writeFileSync(markerPath, 'existing-evidence');
  const env = {
    LA_E2E_CLI_EVIDENCE_DIR: evidenceDir,
    LA_E2E_CLI_EVIDENCE_INVOCATION: 'existing-invocation',
    LA_E2E_CLI_EVIDENCE_SUITE_ID: 'statelessVariablesLifecycle',
  };
  assert.throws(
    () => initializeOrderedEvidenceForProcess(['--http-timeout-lifecycle'], env),
    /does not match selected suite httpTimeoutLifecycle/
  );
  assert.equal(fs.readFileSync(markerPath, 'utf8'), 'existing-evidence');

  const pipelineEvidenceDir = path.join(tempRoot, 'pipeline-initialized-evidence');
  const pipelineEnv = {
    LA_E2E_CLI_EVIDENCE_DIR: pipelineEvidenceDir,
    LA_E2E_CLI_EVIDENCE_SUITE_ID: 'httpTimeoutLifecycle',
  };
  const manifestPath = initializeOrderedEvidenceForProcess(['--http-timeout-lifecycle'], pipelineEnv);
  assert.equal(typeof pipelineEnv.LA_E2E_CLI_EVIDENCE_INVOCATION, 'string');
  assert.ok(pipelineEnv.LA_E2E_CLI_EVIDENCE_INVOCATION);
  assert.equal(manifestPath, path.join(pipelineEvidenceDir, 'suite-evidence-manifest.json'));
  assert.equal(fs.existsSync(manifestPath), true);

  const runAfterEvidenceDir = path.join(tempRoot, 'run-after-initialized-evidence');
  const runAfterEnv = {
    LA_E2E_CLI_EVIDENCE_DIR: runAfterEvidenceDir,
    LA_E2E_CLI_EVIDENCE_SUITE_ID: 'runAfterPersistenceLifecycle',
  };
  const runAfterManifest = initializeOrderedEvidenceForProcess(['--run-after-persistence-lifecycle'], runAfterEnv);
  assert.equal(runAfterManifest, path.join(runAfterEvidenceDir, 'suite-evidence-manifest.json'));
  assert.equal(typeof runAfterEnv.LA_E2E_CLI_EVIDENCE_INVOCATION, 'string');
  assert.ok(runAfterEnv.LA_E2E_CLI_EVIDENCE_INVOCATION);
}

async function testRunSuiteWrapperProcessTimeoutCancelsDisposableChild() {
  const batchRoot = path.join(tempRoot, 'wrapper-process-timeout');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 });
  const startedAt = Date.now();
  const result = await runSuiteWrapperProcess({
    suite: SUITE_REGISTRY.unitTests,
    context,
    env: process.env,
    timeoutMs: 100,
    scriptPath: createWrapperFixtureScript('sleep'),
  });

  assert.ok(Date.now() - startedAt < 7000, 'timeout test should not wait for the fallback SIGKILL window');
  assert.ok(result.error instanceof Error);
  assert.match(result.error.message, /suite timed out/);
  assert.ok(result.signal || result.exitCode !== 0, 'timed-out child should not report successful exit');
}

async function testRunSuiteWrapperProcessTimeoutCancelsGrandchildListener() {
  const batchRoot = path.join(tempRoot, 'wrapper-process-grandchild-timeout');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 });
  const processRecordsPath = path.join(context.reportsRoot, 'owned-processes.jsonl');
  const result = await runSuiteWrapperProcess({
    suite: SUITE_REGISTRY.unitTests,
    context,
    env: {
      ...process.env,
      LA_E2E_CLI_PROCESS_RECORDS_PATH: processRecordsPath,
    },
    timeoutMs: 1500,
    scriptPath: createWrapperFixtureScript('descendant'),
  });

  assert.ok(result.error instanceof Error);
  assert.match(result.error.message, /suite timed out/);
  const records = readJsonLines(processRecordsPath);
  assert.ok(
    records.some((record) => record.role === 'parent'),
    'fixture should record parent process'
  );
  assert.ok(
    records.some((record) => record.role === 'grandchild'),
    'fixture should record grandchild process'
  );
  await delay(500);
  for (const record of records.filter((entry) => entry.pid)) {
    assert.strictEqual(isAlive(record.pid), false, `fixture process should be terminated: ${JSON.stringify(record)}`);
  }
  for (const record of records.filter((entry) => entry.port)) {
    assert.strictEqual(await listenerAvailable(record.port), false, `fixture listener should be closed: ${JSON.stringify(record)}`);
  }
}

async function testRunSuiteWrapperProcessTimeoutCancelsSignalResistantDescendant() {
  const batchRoot = path.join(tempRoot, 'wrapper-process-signal-resistant-timeout');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 });
  const processRecordsPath = path.join(context.reportsRoot, 'signal-resistant-processes.jsonl');
  const result = await runSuiteWrapperProcess({
    suite: SUITE_REGISTRY.unitTests,
    context,
    env: {
      ...process.env,
      LA_E2E_CLI_PROCESS_RECORDS_PATH: processRecordsPath,
    },
    timeoutMs: 1500,
    scriptPath: createWrapperFixtureScript('signal-resistant-descendant'),
  });

  assert.ok(result.error instanceof Error);
  assert.match(result.error.message, /suite timed out/);
  const records = readJsonLines(processRecordsPath);
  assert.ok(
    records.some((record) => record.role === 'grandchild'),
    'fixture should record the signal-resistant grandchild'
  );
  await delay(500);
  for (const record of records.filter((entry) => entry.pid)) {
    assert.strictEqual(isAlive(record.pid), false, `signal-resistant fixture should be terminated: ${JSON.stringify(record)}`);
  }
}

async function testContainedWrapperRejectsEscapedDescendant() {
  const batchRoot = path.join(tempRoot, 'wrapper-process-escaped-descendant');
  fs.mkdirSync(batchRoot, { recursive: true });
  const context = createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 });
  const processRecordsPath = path.join(context.reportsRoot, 'escaped-processes.jsonl');
  const result = await runSuiteWrapperProcess({
    suite: SUITE_REGISTRY.unitTests,
    context,
    env: {
      ...process.env,
      LA_E2E_CLI_PROCESS_RECORDS_PATH: processRecordsPath,
    },
    timeoutMs: 15_000,
    scriptPath: createWrapperFixtureScript('escaped-descendant'),
  });
  assert.notStrictEqual(result.exitCode, 0);
  assert.ok(result.error instanceof Error);
  assert.match(result.error.message, /ownership containment was not empty/i);
  assert.strictEqual(result.processCleanup.verified, false);
  assert.strictEqual(result.processCleanup.retainedOriginalIdentitiesVerified, false);
  assert.strictEqual(result.processCleanup.containmentEmpty, false);
  const records = readJsonLines(processRecordsPath);
  const escaped = records.find((record) => record.role === 'grandchild');
  assert.ok(escaped?.pid, 'fixture must record the detached descendant');
  if (process.platform === 'win32') {
    assert.ok(Array.isArray(result.processCleanup.activeContainedProcesses));
    const retained = result.processCleanup.activeContainedProcesses.find((entry) => entry.pid === escaped.pid);
    assert.ok(retained, 'Windows containment receipt must identify the retained original process');
    assert.ok(retained.metadataStatus, 'Windows containment receipt must retain an explicit metadata status');
    assert.strictEqual('commandLine' in retained, false, 'Windows containment receipt must not publish raw command lines');
    assert.strictEqual('executablePath' in retained, false, 'Windows containment receipt must not publish executable paths');
    if (retained.metadataStatus === 'captured') {
      assert.ok(retained.imageName && path.basename(retained.imageName) === retained.imageName);
      assert.match(retained.commandSummary.sha256, /^[0-9a-f]{64}$/);
      assert.ok(retained.commandSummary.safeMarkers.includes('--utility-sub-type=node.mojom.NodeService'));
      assert.ok(retained.commandSummary.scriptOrModuleBasenames.includes('private-module.js'));
    }
    const serializedCleanup = JSON.stringify(result.processCleanup);
    assert.doesNotMatch(serializedCleanup, /fake-secret-signature/);
    assert.doesNotMatch(serializedCleanup, /private[\\/]path/);
  }
  await delay(250);
  assert.strictEqual(isAlive(escaped.pid), false, 'containment host must terminate the rejected escaped descendant');
}

function testWindowsContainmentHostRetainsProcessDiagnostics() {
  const source = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.cs'), 'utf8');
  assert.ok(source.includes('JobObjectBasicProcessIdList'));
  assert.ok(source.includes('QueryProcessCommandLine'));
  assert.ok(source.includes('\\"activeContainedProcesses\\":'));
  assert.ok(source.includes('if (code != 32 && code != 33) { throw; }'));
  if (process.platform !== 'win32') {
    return;
  }
  const request = path.join(tempRoot, 'locked-lifecycle.request');
  fs.writeFileSync(request, '123\nport:7071');
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -Path ${quote(path.join(__dirname, 'e2e-cli-containment-host.cs'))}
$method = [E2eCliContainmentHost].GetMethod('TryReadLifecycleRequest', [Reflection.BindingFlags]'NonPublic,Static')
$request = ${quote(request)}
$lock = [IO.File]::Open($request, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
try {
  $arguments = [object[]]@($request, $null)
  if ($method.Invoke($null, $arguments) -ne $false -or $null -ne $arguments[1]) { throw 'Locked request must remain pending' }
} finally { $lock.Dispose() }
$arguments = [object[]]@($request, $null)
if ($method.Invoke($null, $arguments) -ne $true) { throw 'Released request was not readable' }
if (($arguments[1] -join ',') -ne '123,port:7071') { throw 'Request contents changed' }
$arguments = [object[]]@($request + '.missing', $null)
$missingFailed = $false
try { $null = $method.Invoke($null, $arguments) }
catch { $missingFailed = $true }
if (!$missingFailed) { throw 'Non-sharing IO failure must not be deferred' }
Write-Output 'native-sharing-controls-passed'
`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.strictEqual(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /native-sharing-controls-passed/);
  assert.match(result.stderr, /native read deferred; Win32 sharing error 32/);
}

function testContainmentReceiptMustMatchHostOutcome() {
  const receiptPath = path.join(tempRoot, 'forged-containment-receipt.json');
  fs.writeFileSync(
    receiptPath,
    JSON.stringify({
      schemaVersion: 1,
      mechanism: process.platform === 'win32' ? 'windows-job-object' : 'linux-subreaper',
      containmentEstablished: true,
      ownershipComplete: true,
      rootPid: 1234,
      rootExitCode: 0,
      rootSignal: null,
      containmentEmpty: true,
      retainedOriginalIdentitiesVerified: true,
      escapedDescendants: [],
      activeContainedProcessCount: 0,
      activeContainedProcesses: [],
      activeContainedProcessesTruncated: false,
    })
  );
  const cleanup = readContainmentReceipt(receiptPath, 126, null);
  assert.strictEqual(cleanup.verified, false);
  assert.match(cleanup.error, /did not match host outcome/);
}

function testDirectSuitePhaseResultRetainsOgfAcrossMatrixPhases() {
  const previousCwd = process.cwd();
  const cwd = path.join(tempRoot, 'direct-ogf-retained');
  fs.mkdirSync(cwd, { recursive: true });
  process.chdir(cwd);
  try {
    const label = 'createWorkspaceCoreMatrix';
    const phaseId = 'createWorkspaceCoreMatrix:standard-stateful';
    const ogfScenarios = buildOgfScenariosForPhase(
      phaseId,
      {
        LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful',
        LA_E2E_CLI_VSCODE_VERSION: '1.140.0',
        BUILD_SOURCEVERSION: 'a'.repeat(40),
        BUILD_BUILDID: '1004',
        SYSTEM_DEFINITIONID: '1002',
      },
      { passed: true }
    );

    for (const matrixPhaseId of [
      phaseId,
      'createWorkspaceCoreMatrix:standard-stateless',
      'createWorkspaceCoreMatrix:custom-code-stateful',
      'createWorkspaceCoreMatrix:custom-code-stateless',
      'createWorkspaceCoreMatrix:rules-engine-stateful',
      'createWorkspaceCoreMatrix:rules-engine-stateless',
    ]) {
      writeDirectPhaseResult({
        phaseId: matrixPhaseId,
        label,
        ogfScenarios: matrixPhaseId === phaseId ? ogfScenarios : [],
      });
    }

    const terminal = JSON.parse(fs.readFileSync(getSuiteTerminalResultPath({}, label), 'utf-8'));
    assert.strictEqual(terminal.complete, true);
    assert.strictEqual(terminal.phaseResults.length, 6);
    assert.strictEqual(terminal.ogfScenarios.length, 1);
    assert.strictEqual(terminal.ogfScenarios[0].scenarioId, 'ogf-launch-config-generated-name-standard-stateful');
    assert.strictEqual(terminal.ogfScenarios[0].source, undefined);
    assert.strictEqual(terminal.ogfScenarios[0].executedVariant, 'standard-stateful');
    assert.ok(terminal.ogfScenarios[0].assertionIdentities.includes('launch-configuration-name-ends-with-created-logic-app-name'));
  } finally {
    process.chdir(previousCwd);
  }
}

function testDirectSuitePhaseResultClearsOgfOnLaterFailure() {
  const previousCwd = process.cwd();
  const cwd = path.join(tempRoot, 'direct-ogf-cleared');
  fs.mkdirSync(cwd, { recursive: true });
  process.chdir(cwd);
  try {
    const label = 'createWorkspaceCoreMatrix';
    const phaseId = 'createWorkspaceCoreMatrix:standard-stateful';
    writeDirectPhaseResult({
      phaseId,
      label,
      ogfScenarios: buildOgfScenariosForPhase(phaseId, { LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful' }, { passed: true }),
    });
    writeDirectPhaseResult({
      phaseId: 'createWorkspaceCoreMatrix:standard-stateless',
      label,
      exitCode: 1,
      complete: false,
    });

    const terminal = JSON.parse(fs.readFileSync(getSuiteTerminalResultPath({}, label), 'utf-8'));
    assert.strictEqual(terminal.complete, false);
    assert.strictEqual(terminal.ogfScenarios, undefined);
    assert.strictEqual(terminal.phaseResults.length, 2);
    assert.strictEqual(terminal.phaseResults[0].ogfScenarios, undefined);
    assert.strictEqual(terminal.phaseResults[1].ogfScenarios, undefined);
  } finally {
    process.chdir(previousCwd);
  }
}

function writeDirectPhaseResult(options) {
  writeSuitePhaseResult(
    {},
    {
      phaseId: options.phaseId,
      label: options.label,
      exitCode: options.exitCode ?? 0,
      signal: null,
      cleanupVerified: options.cleanupVerified ?? true,
      diagnosticsError: options.diagnosticsError ?? '',
      complete: options.complete ?? true,
      mochaPassingCount: options.mochaPassingCount ?? 1,
      cleanupLedger: { verified: options.cleanupVerified ?? true },
      ogfScenarios: options.ogfScenarios ?? [],
    }
  );
}

function testDirectSuitePhaseResultDoesNotEmitOgfForCleanupFailure() {
  const previousCwd = process.cwd();
  const cwd = path.join(tempRoot, 'direct-ogf-cleanup-failed');
  fs.mkdirSync(cwd, { recursive: true });
  process.chdir(cwd);
  try {
    const label = 'createWorkspaceCoreMatrix';
    const phaseId = 'createWorkspaceCoreMatrix:standard-stateful';
    writeSuitePhaseResult(
      {},
      {
        phaseId,
        label,
        exitCode: 0,
        signal: null,
        cleanupVerified: false,
        diagnosticsError: '',
        complete: false,
        mochaPassingCount: 1,
        cleanupLedger: { verified: false },
        ogfScenarios: buildOgfScenariosForPhase(phaseId, { LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful' }, { passed: true }),
      }
    );

    const terminal = JSON.parse(fs.readFileSync(getSuiteTerminalResultPath({}, label), 'utf-8'));
    assert.strictEqual(terminal.complete, false);
    assert.strictEqual(terminal.cleanupVerified, false);
    assert.strictEqual(terminal.ogfScenarios, undefined);
  } finally {
    process.chdir(previousCwd);
  }
}

function msnPhase(phaseId, override = {}) {
  return {
    phaseId,
    label: phaseId.startsWith('runtimeDependencyBootstrap:') ? 'runtimeDependencyBootstrap' : 'msnWeatherLifecycle',
    exitCode: 0,
    signal: null,
    cleanupVerified: true,
    diagnosticsError: '',
    complete: true,
    mochaPassingCount: 0,
    ...override,
  };
}

function msnSummary() {
  return { label: 'msnWeatherLifecycle', outcome: 'success', total: 1, passing: 1, failing: 0, pending: 0 };
}

function testMsnDirectLifecycleEvidence() {
  const previousCwd = process.cwd();
  try {
    for (const platform of ['linux', 'win32']) {
      const cwd = path.join(tempRoot, `msn-direct-${platform}`);
      fs.mkdirSync(cwd, { recursive: true });
      process.chdir(cwd);
      const env = { LA_E2E_CLI_DIRECT_SUITE_LABEL: 'msnWeatherLifecycle' };
      const ownedRoot = path.join(cwd, 'owned-runtime-root');
      const otherOwnedRoot = path.join(cwd, 'owned-workspace-root');
      fs.mkdirSync(ownedRoot);
      fs.mkdirSync(otherOwnedRoot);
      assert.strictEqual(getOwnedRootCleanupVerified([]), false);
      assert.strictEqual(getOwnedRootCleanupVerified([ownedRoot, undefined]), false);
      fs.rmdirSync(ownedRoot);
      assert.strictEqual(getOwnedRootCleanupVerified([ownedRoot, undefined]), false);
      assert.strictEqual(getOwnedRootCleanupVerified([ownedRoot]), true);
      assert.strictEqual(getOwnedRootCleanupVerified([ownedRoot, otherOwnedRoot]), false);
      fs.rmdirSync(otherOwnedRoot);
      assert.strictEqual(getOwnedRootCleanupVerified([ownedRoot, otherOwnedRoot]), true);
      const danglingRoot = `${ownedRoot}-link`;
      fs.symlinkSync(ownedRoot, danglingRoot, process.platform === 'win32' ? 'junction' : 'dir');
      assert.strictEqual(getOwnedRootCleanupVerified([danglingRoot]), false, 'A dangling root link is not verified absence');
      fs.unlinkSync(danglingRoot);
      const lstat = fs.lstatSync;
      try {
        fs.lstatSync = () => {
          throw Object.assign(new Error('private-root-observation-control'), { code: 'EACCES' });
        };
        assert.throws(
          () => getOwnedRootCleanupVerified([ownedRoot, otherOwnedRoot]),
          (error) => {
            assert.strictEqual(error.message, 'Owned lifecycle cleanup failed: root-absence-observation-failed');
            return true;
          }
        );
      } finally {
        fs.lstatSync = lstat;
      }
      const terminalPath = getSuiteTerminalResultPath(env, 'msnWeatherLifecycle');
      const readTerminal = () => JSON.parse(fs.readFileSync(terminalPath, 'utf8'));
      const phases = SUITE_REGISTRY.msnWeatherLifecycle.expectedPhases.map((phaseId) => msnPhase(phaseId));
      // The published pre-fix shape retained create/run but no bootstrap and was not complete.
      const publishedShape = {
        ...msnSummary(),
        exitCode: 0,
        signal: null,
        cleanupVerified: true,
        diagnosticsError: '',
        complete: false,
        phaseResults: phases.slice(1),
      };
      assert.throws(() => assertSuccessfulMsnTerminal(msnSummary(), publishedShape), /incomplete-or-unclean-terminal/);
      assert.strictEqual(getDirectSuiteComplete('msnWeatherLifecycle', phases.slice(1)), true);

      const lifecyclePhases = phases.slice(1);
      writeSuitePhaseResult({}, phases[0]);
      for (const phase of lifecyclePhases) {
        writeSuitePhaseResult(env, phase);
        assert.strictEqual(readTerminal().complete, false, 'Phase success cannot finalize outer cleanup');
        assert.strictEqual(readTerminal().lifecycleFinalized, false);
      }
      const bootstrap = JSON.parse(fs.readFileSync(getSuiteTerminalResultPath({}, 'runtimeDependencyBootstrap'), 'utf8'));
      assert.strictEqual(bootstrap.complete, true);
      assert.deepStrictEqual(
        bootstrap.phaseResults.map((phase) => phase.phaseId),
        ['runtimeDependencyBootstrap:bootstrap']
      );
      const terminal = readTerminal();
      assert.throws(() => assertSuccessfulMsnTerminal(msnSummary(), terminal), /incomplete-or-unclean-terminal/);
      for (const override of [
        { exitCode: 1 },
        { exitCode: null },
        { signal: 'SIGTERM' },
        { cleanupVerified: false },
        { complete: false },
        { lifecycleFinalized: false },
        { diagnosticsError: 'postprocessing-failed' },
        { phaseResults: lifecyclePhases.slice(1) },
        { phaseResults: [...lifecyclePhases, lifecyclePhases[0]] },
      ]) {
        assert.throws(() => assertSuccessfulMsnTerminal(msnSummary(), { ...terminal, ...override }));
      }
      for (const override of [{ passing: 0 }, { total: 0 }, { failing: 1 }, { pending: 1 }, { outcome: 'failure' }]) {
        assert.throws(() => assertSuccessfulMsnTerminal({ ...msnSummary(), ...override }, terminal));
      }
      assert.strictEqual(terminal.phaseId, 'msnWeatherLifecycle:run');
      assert.strictEqual(terminal.lifecycleFinalized, false);
      assert.deepStrictEqual(
        terminal.phaseResults.map((phase) => phase.phaseId),
        SUITE_REGISTRY.msnWeatherLifecycle.expectedPhases.slice(1)
      );
      assert.strictEqual(terminal.ogfScenarios, undefined);

      const log = path.join(cwd, 'msn.log');
      fs.writeFileSync(log, '\n  1 passing (1s)\n');
      assert.throws(
        () => writeSingleResult({ label: 'msnWeatherLifecycle', log, outDir: path.dirname(terminalPath), outcome: 'success' }),
        /incomplete-or-unclean-terminal/
      );
      const summary = JSON.parse(fs.readFileSync(path.join(path.dirname(terminalPath), 'msnWeatherLifecycle.json'), 'utf8'));
      assert.strictEqual(summary.passing, 1, 'Preparation phases are not additional logical scenarios');
      assert.strictEqual(summary.terminalPhaseId, undefined, 'An intermediate receipt must not be advertised as final acceptance');
      assert.deepStrictEqual(summary.executedTestCounts, { total: 1, passing: 1, failing: 0, pending: 0 });
      assert.strictEqual(summary.harnessFailures[0].kind, 'lifecycle-evidence');

      const failedPhaseOverrides = [
        { exitCode: 1 },
        { exitCode: null },
        { signal: 'SIGTERM' },
        { cleanupVerified: false },
        { complete: false },
        { diagnosticsError: 'required-profile-capture-failed' },
      ];
      for (const [index, phase] of lifecyclePhases.entries()) {
        for (const override of failedPhaseOverrides) {
          const changed = lifecyclePhases.map((entry, entryIndex) => (entryIndex === index ? { ...entry, ...override } : entry));
          assert.strictEqual(getDirectSuiteComplete('msnWeatherLifecycle', changed), false);
        }
        assert.strictEqual(
          getDirectSuiteComplete(
            'msnWeatherLifecycle',
            lifecyclePhases.filter((_, phaseIndex) => phaseIndex !== index)
          ),
          false
        );
        assert.strictEqual(getDirectSuiteComplete('msnWeatherLifecycle', [...lifecyclePhases, phase]), false);
      }
      assert.strictEqual(getDirectSuiteComplete('msnWeatherLifecycle', [...phases, msnPhase('unexpected')]), false);
      assert.strictEqual(getDirectSuiteComplete('msnWeatherLifecycle', [...phases, msnPhase('')]), false);

      writeSuitePhaseResult(env, lifecyclePhases[0]);
      assert.strictEqual(readTerminal().complete, false, 'Duplicate retained observations must not be silently reset');
      assert.strictEqual(readTerminal().phaseResults.length, 3);
      assert.throws(() => assertSuccessfulMsnTerminal(msnSummary(), readTerminal()));
    }
  } finally {
    process.chdir(previousCwd);
  }
}

function testMsnBatchLifecycleEvidence() {
  const suite = SUITE_REGISTRY.msnWeatherLifecycle;
  const root = path.join(tempRoot, 'msn-batch-terminal');
  fs.mkdirSync(root, { recursive: true });
  const context = {
    expectedPhaseIds: suite.expectedPhases,
    phaseResultsPath: path.join(root, 'phases.jsonl'),
    cleanupLedgerPath: path.join(root, 'cleanup.json'),
    terminalResultPath: path.join(root, 'terminal.json'),
  };
  const phases = suite.expectedPhases.map((phaseId) =>
    msnPhase(phaseId, phaseId === 'msnWeatherLifecycle:run' ? { bodyAssertionsPassed: true } : {})
  );
  const write = (phaseResults, options = {}) => {
    fs.writeFileSync(context.phaseResultsPath, phaseResults.map((phase) => JSON.stringify(phase)).join('\n'));
    writeSuiteFinalEvidence({
      context,
      suite,
      exitCode: Object.prototype.hasOwnProperty.call(options, 'exitCode') ? options.exitCode : 0,
      signal: options.signal ?? null,
      error: options.error,
      processCleanup: {
        verified: options.cleanupVerified ?? true,
        retainedOriginalIdentitiesVerified: options.cleanupVerified ?? true,
      },
    });
    return JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
  };
  const finalized = write(phases);
  assert.strictEqual(finalized.lifecycleBodySucceeded, true);
  assert.strictEqual(finalized.complete, true);
  assert.strictEqual(finalized.cleanupVerified, true);
  assert.strictEqual(finalized.originalProcessClosureVerified, true);
  assertSuccessfulMsnTerminal(msnSummary(), finalized);
  assert.strictEqual(JSON.parse(fs.readFileSync(context.cleanupLedgerPath)).verified, true);
  for (const badPhases of [
    phases.slice(1),
    [...phases].reverse(),
    [...phases, phases[0]],
    [...phases, msnPhase('unexpected')],
    phases.map((phase, index) => (index === 1 ? { ...phase, exitCode: 1 } : phase)),
    phases.map((phase, index) => (index === 2 ? { ...phase, complete: false } : phase)),
  ]) {
    assert.strictEqual(write(badPhases).complete, false);
  }
  for (const options of [
    { exitCode: 1 },
    { exitCode: null },
    { signal: 'SIGTERM' },
    { error: new Error('outer-runtime-probe-failed') },
    { cleanupVerified: false },
  ]) {
    const terminal = write(phases, options);
    assert.strictEqual(terminal.complete, false);
    assert.throws(() => assertSuccessfulMsnTerminal(msnSummary(), terminal));
  }
}

function testMsnSummaryRejectsIncompleteTerminal() {
  const cases = [
    { name: 'incomplete', terminalText: '{"complete":false}', category: 'incomplete-or-unclean-terminal' },
    { name: 'missing', category: 'missing-required-terminal' },
    { name: 'malformed', terminalText: '{"private-sentinel":bad-json}', category: 'malformed-terminal' },
    { name: 'null', terminalText: 'null', category: 'incomplete-or-unclean-terminal' },
    { name: 'unreadable', directory: true, category: 'unreadable-terminal' },
  ];
  for (const fixture of cases) {
    const root = path.join(tempRoot, `msn-invalid-summary-${fixture.name}`);
    fs.mkdirSync(root, { recursive: true });
    const log = path.join(root, 'msn.log');
    fs.writeFileSync(log, '\n  ✔ Actual MSN runtime scenario (5ms)\n  1 passing (1s)\n');
    const terminalPath = path.join(root, 'msnWeatherLifecycle.terminal-result.json');
    if (fixture.terminalText !== undefined) {
      fs.writeFileSync(terminalPath, fixture.terminalText);
    } else if (fixture.directory) {
      fs.mkdirSync(terminalPath);
    }
    const cli = spawnSync(
      process.execPath,
      [
        path.join(__dirname, 'summarize-e2e-cli-results.js'),
        '--label',
        'msnWeatherLifecycle',
        '--log',
        log,
        '--out-dir',
        root,
        '--outcome',
        'success',
      ],
      { encoding: 'utf8' }
    );
    assert.strictEqual(cli.error, undefined);
    assert.strictEqual(cli.status, 1);
    assert.match(cli.stderr, new RegExp(fixture.category));
    const summary = JSON.parse(fs.readFileSync(path.join(root, 'msnWeatherLifecycle.json'), 'utf8'));
    assert.strictEqual(summary.outcome, 'failure');
    assert.strictEqual(summary.passing, 1);
    assert.strictEqual(summary.failing, 1);
    assert.strictEqual(summary.total, 2);
    assert.strictEqual(summary.passRate, 50);
    assert.deepStrictEqual(summary.executedTestCounts, { total: 1, passing: 1, failing: 0, pending: 0 });
    assert.deepStrictEqual(summary.passedTests, ['Actual MSN runtime scenario']);
    assert.deepStrictEqual(summary.failedTests, ['MSN lifecycle evidence']);
    assert.strictEqual(summary.terminalPhaseId, undefined);
    assert.strictEqual(summary.ogfScenarios, undefined);
    assert.strictEqual(summary.harnessFailures[0].kind, 'lifecycle-evidence');
    assert.match(summary.failureExcerpt.join('\n'), new RegExp(fixture.category));
    const xml = fs.readFileSync(path.join(root, 'msnWeatherLifecycle.junit.xml'), 'utf8');
    assert.match(xml, /tests="2" failures="1"/);
    assert.match(xml, /name="Actual MSN runtime scenario" \/>/);
    assert.match(xml, /<failure message="MSN lifecycle evidence">/);
    assert.match(xml, new RegExp(fixture.category));
    assert.strictEqual((xml.match(/<testcase /g) || []).length, 2);
    const markdown = fs.readFileSync(path.join(root, 'msnWeatherLifecycle.summary.md'), 'utf8');
    assert.match(markdown, /Harness evidence failure/);
    assert.match(markdown, /Executed Mocha tests: 1 passing, 0 failing, 0 pending/);
    assert.match(markdown, /Failure excerpt/);
    assert.match(markdown, new RegExp(fixture.category));
    assert.doesNotMatch(`${cli.stderr}\n${JSON.stringify(summary)}\n${xml}\n${markdown}`, /private-sentinel|bad-json/);
    const aggregate = buildSummaryAggregate([summary], { expectedLabels: ['msnWeatherLifecycle'] });
    assert.strictEqual(aggregate.failing, 1);
    assert.deepStrictEqual(aggregate.failedLabels, ['msnWeatherLifecycle']);
  }
}

function testMochaHookReportingUsesOrdinalFailureIdentity() {
  const passed = [
    'VS Code is running',
    'Test runner environment is configured',
    'Logic Apps extension is present with package metadata',
    'Logic Apps extension is loaded from the development dist folder',
    'Logic Apps extension dependencies are installed and visible to VS Code',
    'Logic Apps extension activates successfully',
    'Logic Apps extension activation does not attempt startup dialogs',
    'VS Code starts without a folder or saved workspace loaded',
  ];
  const logText = [
    ...passed.map((name) => `    ✔ ${name}`),
    '  Logic Apps Commands Tests',
    '    1) "before all" hook for "Should register expected Logic Apps commands"',
    '  8 passing (26s)',
    '  1 failing',
    '  1) Logic Apps Commands Tests',
    '       "before all" hook for "Should register expected Logic Apps commands":',
    '     Error: absent-settling workbench Chat state read failed. Reason: deadline-exceeded',
  ].join('\n');
  const root = path.join(tempRoot, 'actual-unit-hook-reporting');
  fs.mkdirSync(root);
  const log = path.join(root, 'native.log');
  fs.writeFileSync(log, logText);
  writeSingleResult({ label: 'unitTests', outcome: 'failure', log, outDir: root });
  const result = JSON.parse(fs.readFileSync(path.join(root, 'unitTests.json'), 'utf8'));
  assert.strictEqual(result.total, 9);
  assert.strictEqual(result.passing, 8);
  assert.strictEqual(result.failing, 1);
  assert.deepStrictEqual(result.executedTestCounts, { total: 8, passing: 8, failing: 0, pending: 0 });
  assert.deepStrictEqual(result.passedTests, passed);
  assert.deepStrictEqual(result.failedTests, [
    'Logic Apps Commands Tests: "before all" hook for "Should register expected Logic Apps commands"',
  ]);
  assert.strictEqual(result.harnessFailures.length, 1);
  assert.strictEqual(result.harnessFailures[0].kind, 'mocha-hook');
  const xml = fs.readFileSync(path.join(root, 'unitTests.junit.xml'), 'utf8');
  assert.match(xml, /tests="9" failures="1"/);
  assert.strictEqual((xml.match(/<testcase /g) || []).length, 9);
  assert.strictEqual((xml.match(/<failure /g) || []).length, 1);
  const markdown = fs.readFileSync(path.join(root, 'unitTests.summary.md'), 'utf8');
  assert.match(markdown, /Executed Mocha tests: 8 passing, 0 failing, 0 pending/);
  assert.match(markdown, /not additional executed feature tests/);

  const identicalTitles = parseMochaLog(
    'unitTests',
    'failure',
    '  0 passing (1s)\n  2 failing\n  1) Same suite\n       Same body:\n     Error: first\n  2) Same suite\n       Same body:\n     Error: second\n'
  );
  assert.strictEqual(identicalTitles.failing, 2);
  assert.deepStrictEqual(identicalTitles.failedTests, ['Same suite: Same body', 'Same suite: Same body']);
  assert.deepStrictEqual(identicalTitles.executedTestCounts, { total: 2, passing: 0, failing: 2, pending: 0 });
  const missingDetail = parseMochaLog('unitTests', 'failure', '  0 passing (1s)\n  2 failing\n  1) Only detail:\n     Error: failure\n');
  assert.deepStrictEqual(missingDetail.failedTests, ['Only detail', 'Failure 2']);
  assert.strictEqual(missingDetail.total, 2);
  assert.strictEqual(missingDetail.unclassifiedMochaFailureCount, 1);
  assert.deepStrictEqual(missingDetail.executedTestCounts, { total: 1, passing: 0, failing: 1, pending: 0 });
  const duplicatePasses = parseMochaLog('unitTests', 'success', '  ✔ Same title\n  ✔ Same title\n  2 passing (1s)\n');
  assert.deepStrictEqual(duplicatePasses.passedTests, ['Same title', 'Same title']);
  assert.strictEqual(duplicatePasses.total, 2);
  for (const detail of [
    '  1) "before all" hook reporting\n       Should fail as an ordinary body:',
    '  1) Ordinary suite\n       Should render "before all" hook text:',
  ]) {
    const bodyResult = parseMochaLog(
      'unitTests',
      'failure',
      `  0 passing (1s)\n  1 failing\n${detail}\n     Error: ordinary body failure\n`
    );
    assert.deepStrictEqual(bodyResult.executedTestCounts, { total: 1, passing: 0, failing: 1, pending: 0 });
    assert.strictEqual(bodyResult.harnessFailures, undefined, 'Hook words in suite/body prose do not make a Mocha hook');
  }

  const nestedNumbering = parseMochaLog(
    'unitTests',
    'failure',
    '  0 passing (1s)\n  2 failing\n  1) Ordinary suite\n       Actual body:\n     Error: multiline detail\n         2) This is error text, not another body:\n  2) Owned suite\n       "after all" hook for "Actual body":\n     Error: teardown failed\n'
  );
  assert.deepStrictEqual(nestedNumbering.executedTestCounts, { total: 1, passing: 0, failing: 1, pending: 0 });
  assert.deepStrictEqual(nestedNumbering.failedTests, ['Ordinary suite: Actual body', 'Owned suite: "after all" hook for "Actual body"']);
  assert.strictEqual(nestedNumbering.harnessFailures.length, 1);
  assert.strictEqual(nestedNumbering.harnessFailures[0].kind, 'mocha-hook');
}

function testSuitePrefixedMochaSummaryParsing() {
  const productionLog = [];
  const foreignPrefixer = createLinePrefixer('[otherSuite] ', (text) => productionLog.push(text));
  foreignPrefixer.push('    ✔ Must not be counted\n  9 pass');
  foreignPrefixer.push('ing (9s)\n');
  foreignPrefixer.flush();
  const currentPrefixer = createLinePrefixer('[statelessVariablesLifecycle] ', (text) => productionLog.push(text));
  currentPrefixer.push('    ✔ verifies callback, history, restart, and recovery (25ms)\n  1 pass');
  currentPrefixer.push('ing (2m)\n');
  currentPrefixer.flush();
  assert.ok(
    productionLog
      .join('')
      .split(/\r?\n/)
      .filter(Boolean)
      .every((line) => /^\[(?:otherSuite|statelessVariablesLifecycle)\] /.test(line)),
    'Every complete line from a production-shaped multi-line chunk must retain its suite owner'
  );
  const accepted = parseMochaLog('statelessVariablesLifecycle', 'success', productionLog.join(''));
  assert.strictEqual(accepted.passing, 1);
  assert.strictEqual(accepted.total, 1);
  assert.deepStrictEqual(accepted.passedTests, ['verifies callback, history, restart, and recovery']);
  assert.strictEqual(accepted.duration, '2m');

  const rejected = parseMochaLog(
    'statelessVariablesLifecycle',
    'success',
    '[statelessVariablesLifecycleOther]     ✔ Wrong suite\n[statelessVariablesLifecycleOther]   1 passing (1s)\n'
  );
  assert.strictEqual(rejected.passing, 0);
  assert.strictEqual(rejected.total, 0);
  assert.deepStrictEqual(rejected.passedTests, []);

  const unprefixed = parseMochaLog('statelessVariablesLifecycle', 'success', '    ✔ Single suite compatibility\n  1 passing (1s)\n');
  assert.strictEqual(unprefixed.passing, 1);
  assert.deepStrictEqual(unprefixed.passedTests, ['Single suite compatibility']);

  const unprefixedWithDiagnostics = parseMochaLog(
    'statelessVariablesLifecycle',
    'success',
    '    ✔ Single suite with diagnostics\n  1 passing (1s)\n[runtime-deps] Error: cleanup diagnostic\n'
  );
  assert.strictEqual(unprefixedWithDiagnostics.passing, 1);
  assert.deepStrictEqual(unprefixedWithDiagnostics.passedTests, ['Single suite with diagnostics']);
}

function testMsnFailedWrapperAccounting() {
  for (const platform of ['linux', 'win32']) {
    for (const failure of ['cleanup', 'missing', 'malformed', 'signal', 'phase', 'unexpected-wrapper']) {
      const root = path.join(tempRoot, `msn-failed-wrapper-${platform}-${failure}`);
      fs.mkdirSync(root);
      const log = path.join(root, 'native.log');
      fs.writeFileSync(
        log,
        '\n  ✔ Bootstrap preparation\n  1 passing (1s)\n  ✔ Workspace creation\n  1 passing (1s)\n  ✔ Should open generated designers and run saved workflows for Standard, custom code, and rules engine projects (106059ms)\n  1 passing (2m)\n'
      );
      const terminal = {
        schemaVersion: 1,
        label: 'msnWeatherLifecycle',
        phaseId: 'msnWeatherLifecycle:run',
        exitCode: failure === 'cleanup' ? 1 : 0,
        signal: failure === 'signal' ? 'SIGTERM' : null,
        cleanupVerified: failure !== 'cleanup',
        diagnosticsError: failure === 'cleanup' ? 'lifecycle-cleanup-failed' : '',
        complete: failure !== 'cleanup',
        mochaPassingCount: 0,
        phaseResults: SUITE_REGISTRY.msnWeatherLifecycle.expectedPhases.map((phaseId) =>
          msnPhase(phaseId, failure === 'phase' && phaseId.endsWith(':run') ? { exitCode: 1, complete: false } : {})
        ),
        lifecycleFinalized: true,
      };
      if (failure !== 'missing') {
        fs.writeFileSync(
          path.join(root, 'msnWeatherLifecycle.terminal-result.json'),
          failure === 'malformed' ? '{"private-sentinel":bad-json}' : JSON.stringify(terminal)
        );
      }
      const cli = spawnSync(
        process.execPath,
        [
          path.join(__dirname, 'summarize-e2e-cli-results.js'),
          '--label',
          'msnWeatherLifecycle',
          '--log',
          log,
          '--out-dir',
          root,
          '--outcome',
          'failure',
        ],
        { encoding: 'utf8' }
      );
      assert.strictEqual(cli.error, undefined);
      assert.strictEqual(cli.status, 1, 'An already-failed wrapper must not bypass terminal validation');
      const result = JSON.parse(fs.readFileSync(path.join(root, 'msnWeatherLifecycle.json'), 'utf8'));
      assert.strictEqual(result.outcome, 'failure');
      assert.strictEqual(result.passing, 1);
      assert.strictEqual(result.failing, 1);
      assert.strictEqual(result.total, 2);
      assert.deepStrictEqual(result.executedTestCounts, { total: 1, passing: 1, failing: 0, pending: 0 });
      assert.deepStrictEqual(result.failedTests, ['MSN lifecycle evidence']);
      assert.strictEqual(result.harnessFailures.length, 1);
      assert.strictEqual(result.harnessFailures[0].kind, 'lifecycle-evidence');
      assert.strictEqual(result.ogfScenarios, undefined);
      const xml = fs.readFileSync(path.join(root, 'msnWeatherLifecycle.junit.xml'), 'utf8');
      assert.match(xml, /tests="2" failures="1"/);
      assert.match(xml, /<failure message="MSN lifecycle evidence">/);
      assert.strictEqual((xml.match(/<testcase /g) || []).length, 2);
      assert.doesNotMatch(`${cli.stderr}${JSON.stringify(result)}${xml}`, /private-sentinel|bad-json/);
    }
  }
}

function testMsnNativeFailureAccounting() {
  const root = path.join(tempRoot, 'msn-native-failed-reporting');
  fs.mkdirSync(root);
  const log = path.join(root, 'native.log');
  fs.writeFileSync(
    log,
    '  ✔ Bootstrap preparation\n  1 passing (1s)\n  ✔ Workspace creation\n  1 passing (1s)\n  0 passing (1s)\n  1 failing\n  1) Runtime scenario:\n     Error: native assertion failed\n'
  );
  fs.writeFileSync(
    path.join(root, 'msnWeatherLifecycle.terminal-result.json'),
    JSON.stringify({
      label: 'msnWeatherLifecycle',
      complete: false,
      exitCode: 1,
      cleanupVerified: true,
      diagnosticsError: '',
      phaseResults: [],
    })
  );
  writeSingleResult({ label: 'msnWeatherLifecycle', outcome: 'failure', log, outDir: root });
  const result = JSON.parse(fs.readFileSync(path.join(root, 'msnWeatherLifecycle.json'), 'utf8'));
  assert.deepStrictEqual(result.executedTestCounts, { total: 1, passing: 0, failing: 1, pending: 0 });
  assert.strictEqual(result.total, 1);
  assert.strictEqual(result.failing, 1);
  assert.deepStrictEqual(result.failedTests, ['Runtime scenario']);
  assert.deepStrictEqual(result.passedTests, [], 'Earlier preparation passes must not appear as passed run-phase tests');
  assert.strictEqual(result.harnessFailures, undefined, 'The native assertion failure must not be counted twice as a harness failure');
  const xml = fs.readFileSync(path.join(root, 'msnWeatherLifecycle.junit.xml'), 'utf8');
  assert.strictEqual((xml.match(/<testcase /g) || []).length, 1);

  fs.writeFileSync(
    log,
    '  ✔ Actual runtime body\n  1) "after all" hook for "Actual runtime body"\n  1 passing (1s)\n  1 failing\n  1) Generated Workspace Designer Lifecycle Tests\n       "after all" hook for "Actual runtime body":\n     AggregateError: owned host teardown failed\n'
  );
  writeSingleResult({ label: 'msnWeatherLifecycle', outcome: 'failure', log, outDir: root });
  const hookResult = JSON.parse(fs.readFileSync(path.join(root, 'msnWeatherLifecycle.json'), 'utf8'));
  assert.deepStrictEqual(hookResult.executedTestCounts, { total: 1, passing: 1, failing: 0, pending: 0 });
  assert.strictEqual(hookResult.total, 2);
  assert.strictEqual(hookResult.failing, 1);
  assert.deepStrictEqual(hookResult.failedTests, [
    'Generated Workspace Designer Lifecycle Tests: "after all" hook for "Actual runtime body"',
  ]);
  assert.strictEqual(hookResult.harnessFailures.length, 1);
  assert.strictEqual(hookResult.harnessFailures[0].kind, 'mocha-hook');
}

function testOgfGateControls() {
  assert.strictEqual(getMochaPassingCount('\n  0 passing (10ms)\n'), 0);
  assert.strictEqual(getMochaPassingCount('\n  1 passing (1s)\n  6 passing (2s)\n'), 6);
  assert.strictEqual(getMochaPassingCount('\n\u001b[92m \u001b[0m\u001b[32m 1 passing\u001b[0m\u001b[90m (35s)\u001b[0m\n'), 1);
  assert.deepStrictEqual(buildOgfScenariosForPhase('createWorkspaceCoreMatrix:standard-stateful', {}, { passed: false }), []);
  assert.deepStrictEqual(buildOgfScenariosForPhase('createWorkspaceCoreMatrix:custom-code-stateful', {}, { passed: true }), []);
  assert.strictEqual(
    buildOgfScenariosForPhase(
      'createWorkspaceCoreMatrix:standard-stateful',
      { LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful' },
      { passed: true }
    ).length,
    1
  );
  assert.deepStrictEqual(collectOgfScenarios([{ ogfScenarios: [] }, { phaseId: 'unmapped' }]), []);
}

function testAggregateCompletenessAndDiagnosticRerun() {
  const suites = [SUITE_REGISTRY.unitTests, SUITE_REGISTRY.msnWeatherLifecycle];
  const incomplete = buildBatchAggregate({
    batchRoot: tempRoot,
    suites,
    observed: [
      {
        id: 'unitTests',
        finalOutcome: 'success',
        classification: 'success',
      },
    ],
  });
  assert.strictEqual(incomplete.complete, false);
  assert.strictEqual(incomplete.fullRollup, false);
  assert.deepStrictEqual(incomplete.missingSuiteIds, ['msnWeatherLifecycle']);

  const diagnostic = buildBatchAggregate({
    batchRoot: tempRoot,
    suites: [SUITE_REGISTRY.unitTests],
    observed: [{ id: 'unitTests', finalOutcome: 'success', classification: 'success' }],
    diagnosticOnly: true,
  });
  assert.strictEqual(diagnostic.complete, true);
  assert.strictEqual(diagnostic.fullRollup, false);
  assert.strictEqual(diagnostic.aggregateOutcome, 'success');
  assert.strictEqual(diagnostic.selectedRunSuccess, true);

  const selectedOnly = buildBatchAggregate({
    batchRoot: tempRoot,
    suites: [SUITE_REGISTRY.unitTests],
    observed: [{ id: 'unitTests', finalOutcome: 'success', classification: 'success' }],
    trustedFullExecution: true,
    platform: 'linux',
  });
  assert.strictEqual(selectedOnly.complete, true);
  assert.strictEqual(selectedOnly.canonicalInventory, false);
  assert.strictEqual(selectedOnly.fullRollup, false);

  const fullLinux = buildBatchAggregate({
    batchRoot: tempRoot,
    suites: Object.values(SUITE_REGISTRY).filter((suite) => suite.platforms.includes('linux')),
    observed: Object.values(SUITE_REGISTRY)
      .filter((suite) => suite.platforms.includes('linux'))
      .map(({ id }) => ({ id, finalOutcome: 'success', classification: 'success' })),
    trustedFullExecution: true,
    platform: 'linux',
    admissionContext: {
      producerDefinitionId: '1001',
      producerRunId: '123',
      sourceSHA: 'a'.repeat(40),
      artifactSHA256: 'b'.repeat(64),
      resolvedVSCodeBuild: '1.100.0',
    },
  });
  assert.strictEqual(fullLinux.canonicalInventory, true);
  assert.strictEqual(fullLinux.hasAdmissionContext, true);
  assert.strictEqual(fullLinux.fullRollup, true);
  assert.strictEqual(fullLinux.aggregateOutcome, 'success');

  const summaryAggregate = buildSummaryAggregate(
    [
      {
        label: 'unitTests',
        outcome: 'success',
        total: 2,
        passing: 2,
        failing: 0,
        pending: 0,
        passRate: 100,
      },
    ],
    { expectedLabels: ['unitTests', 'msnWeatherLifecycle'], diagnosticOnly: true }
  );
  assert.strictEqual(summaryAggregate.complete, false);
  assert.strictEqual(summaryAggregate.fullRollup, false);
  assert.deepStrictEqual(summaryAggregate.missingLabels, ['msnWeatherLifecycle']);
  assert.ok(summaryAggregate.failedLabels.some((label) => label.includes('diagnosticOnly')));
}

function testAggregateCliOptions() {
  const resultsDir = path.join(tempRoot, 'aggregate-cli-input');
  const outDir = path.join(tempRoot, 'aggregate-cli-output');
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(
    path.join(resultsDir, 'unitTests.json'),
    `${JSON.stringify(
      {
        label: 'unitTests',
        outcome: 'success',
        total: 1,
        passing: 1,
        failing: 0,
        pending: 0,
        passRate: 100,
      },
      null,
      2
    )}\n`
  );

  execFileSync(
    process.execPath,
    [
      path.join(__dirname, 'summarize-e2e-cli-results.js'),
      '--aggregate',
      '--results-dir',
      resultsDir,
      '--out-dir',
      outDir,
      '--expected-suites',
      'unitTests,msnWeatherLifecycle',
      '--diagnostic-only',
      'true',
    ],
    { stdio: 'pipe' }
  );

  const aggregate = JSON.parse(fs.readFileSync(path.join(outDir, 'vscode-e2e-cli-create-workspace-results.json'), 'utf-8'));
  assert.deepStrictEqual(aggregate.expectedLabels, ['unitTests', 'msnWeatherLifecycle']);
  assert.deepStrictEqual(aggregate.missingLabels, ['msnWeatherLifecycle']);
  assert.strictEqual(aggregate.diagnosticOnly, true);
  assert.strictEqual(aggregate.fullRollup, false);
  assert.ok(aggregate.failedLabels.includes('diagnosticOnly (not a full rollup)'));
}

function testSingleSummarySupportsDiagnosticsArtifactName() {
  const result = {
    label: 'unitTests',
    outcome: 'success',
    passing: 12,
    failing: 0,
    pending: 0,
    passRate: 100,
  };
  const defaultSummary = buildSingleSummary(result);
  assert.match(defaultSummary, /vscode-e2e-cli-test-results-unitTests/);
  assert.match(defaultSummary, /vscode-e2e-cli-log-unitTests/);
  assert.match(defaultSummary, /vscode-e2e-cli-screenshots-unitTests/);

  const diagnosticsSummary = buildSingleSummary({
    ...result,
    diagnosticsArtifactName: 'vscode-e2e-cli-diagnostics-linux-unit-tests',
  });
  assert.match(diagnosticsSummary, /vscode-e2e-cli-diagnostics-linux-unit-tests/);
  assert.match(diagnosticsSummary, /self-contained `evidence\.html`/);
  assert.match(diagnosticsSummary, /compact ordered evidence under `e\/` and `d\/`/);
  assert.match(diagnosticsSummary, /structured results under `results\/`/);
  assert.match(diagnosticsSummary, /logs under `log\/`/);
  assert.doesNotMatch(diagnosticsSummary, /vscode-e2e-cli-test-results-unitTests/);
  assert.doesNotMatch(diagnosticsSummary, /vscode-e2e-cli-log-unitTests/);
  assert.doesNotMatch(diagnosticsSummary, /vscode-e2e-cli-screenshots-unitTests/);
}

function testSummarizerMergesDirectOgfTerminalResult() {
  const outDir = path.join(tempRoot, 'summarizer-ogf-success');
  fs.mkdirSync(outDir, { recursive: true });
  const label = 'createWorkspaceCoreMatrix';
  const log = path.join(outDir, `${label}.log`);
  fs.writeFileSync(log, '\n  ✔ creates Standard Stateful workspace and generated debug launch config\n\n  1 passing (1s)\n');
  fs.writeFileSync(
    path.join(outDir, `${label}.terminal-result.json`),
    `${JSON.stringify(
      {
        complete: true,
        phaseId: 'createWorkspaceCoreMatrix:rules-engine-stateless',
        mochaPassingCount: 1,
        ogfScenarios: buildOgfScenariosForPhase(
          'createWorkspaceCoreMatrix:standard-stateful',
          { LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful', BUILD_SOURCEVERSION: 'a'.repeat(40) },
          { passed: true }
        ).map((evidence) => ({ ...evidence, source: { system: 'tracking.example.test', caseId: 812 } })),
      },
      null,
      2
    )}\n`
  );

  writeSingleResult({ label, log, outDir, outcome: 'success' });
  const result = JSON.parse(fs.readFileSync(path.join(outDir, `${label}.json`), 'utf-8'));
  assert.strictEqual(result.outcome, 'success');
  assert.strictEqual(result.ogfScenarios.length, 1);
  assert.strictEqual(result.ogfScenarios[0].source, undefined);
  const terminal = JSON.parse(fs.readFileSync(path.join(outDir, `${label}.terminal-result.json`), 'utf-8'));
  assert.strictEqual(terminal.ogfScenarios[0].source, undefined);
  assert.strictEqual(result.ogfScenarios[0].executedVariant, 'standard-stateful');
}

function testSummarizerDoesNotMergeFailedOgfTerminalResult() {
  const outDir = path.join(tempRoot, 'summarizer-ogf-failure');
  fs.mkdirSync(outDir, { recursive: true });
  const label = 'createWorkspaceCoreMatrix';
  const log = path.join(outDir, `${label}.log`);
  fs.writeFileSync(log, '\n  0 passing (1s)\n');
  fs.writeFileSync(
    path.join(outDir, `${label}.terminal-result.json`),
    `${JSON.stringify(
      {
        complete: false,
        ogfScenarios: [{ scenarioId: 'must-not-merge' }],
        phaseResults: [
          {
            phaseId: 'createWorkspaceCoreMatrix:standard-stateful',
            ogfScenarios: [{ scenarioId: 'must-not-retain-in-phase-history' }],
          },
        ],
      },
      null,
      2
    )}\n`
  );

  writeSingleResult({ label, log, outDir, outcome: 'failure' });
  const result = JSON.parse(fs.readFileSync(path.join(outDir, `${label}.json`), 'utf-8'));
  const terminal = JSON.parse(fs.readFileSync(path.join(outDir, `${label}.terminal-result.json`), 'utf-8'));
  assert.strictEqual(result.ogfScenarios, undefined);
  assert.strictEqual(terminal.ogfScenarios, undefined);
  assert.strictEqual(terminal.phaseResults[0].ogfScenarios, undefined);
}

function testSummarizerRetainsErrorStackFrames() {
  const result = parseMochaLog(
    'workspaceMultiRoot',
    'failure',
    [
      '[workspaceMultiRoot] TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined',
      '[workspaceMultiRoot]     at spawnContainedSuiteProcess (run-e2e-cli.js:874:13)',
      '[workspaceMultiRoot]     at runSuiteWrapperProcess (run-e2e-cli.js:675:14)',
      '[workspaceMultiRoot] unrelated output',
    ].join('\n')
  );
  assert.deepStrictEqual(result.failureExcerpt, [
    '[workspaceMultiRoot] TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined',
    '[workspaceMultiRoot]     at spawnContainedSuiteProcess (run-e2e-cli.js:874:13)',
    '[workspaceMultiRoot]     at runSuiteWrapperProcess (run-e2e-cli.js:675:14)',
  ]);
}

function writeSuiteTerminalAndCleanup(context, options = {}) {
  fs.mkdirSync(path.dirname(context.terminalResultPath), { recursive: true });
  fs.writeFileSync(
    context.terminalResultPath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        complete: true,
        cleanupVerified: options.cleanupVerified !== false,
        exitCode: options.exitCode ?? 0,
        signal: null,
        diagnosticsError: '',
        phaseCompleteness: true,
      },
      null,
      2
    )}\n`
  );
  fs.writeFileSync(
    context.cleanupLedgerPath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        verified: options.cleanupVerified !== false,
        phaseCleanupVerified: options.cleanupVerified !== false,
        processTreeVerified: options.cleanupVerified !== false,
      },
      null,
      2
    )}\n`
  );
}

function createWrapperFixtureScript(mode) {
  const scriptPath = path.join(tempRoot, `wrapper-fixture-${mode}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  const lifecycleObserverPath = path.join(__dirname, 'vscode-lifecycle-observer.js');
  fs.writeFileSync(
    scriptPath,
    [
      "const fs = require('fs');",
      "const net = require('net');",
      "const path = require('path');",
      "const { spawn } = require('child_process');",
      `const { observeProcesses, observeProcessTree } = require(${JSON.stringify(lifecycleObserverPath)});`,
      `const mode = ${JSON.stringify(mode)};`,
      "const role = process.argv.includes('--grandchild') ? 'grandchild' : 'parent';",
      'const recordsPath = process.env.LA_E2E_CLI_PROCESS_RECORDS_PATH;',
      'function record(value) { if (recordsPath) { fs.mkdirSync(path.dirname(recordsPath), { recursive: true }); fs.appendFileSync(recordsPath, `${JSON.stringify(value)}\\n`); } }',
      'async function writePrimaryLifecycleEvidence() {',
      '  const directory = process.env.LA_E2E_LIFECYCLE_DIR;',
      "  if (!directory) { throw new Error('Lifecycle fixture owner directory unavailable'); }",
      "  const binding = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8'));",
      '  if (binding.invocation !== process.env.LA_E2E_LIFECYCLE_INVOCATION || binding.rootPid !== process.pid) {',
      "    throw new Error('Lifecycle fixture binding differs from the contained root');",
      '  }',
      '  const originalIdentity = await observeProcesses(directory, [process.pid]);',
      '  const startupObservedAt = Date.now();',
      '  const shutdownObservedAt = Date.now();',
      '  const releasedResources = await observeProcesses(directory, [process.pid]);',
      '  const resourcesObservedAt = Date.now();',
      '  const descendantLineageBefore = await observeProcessTree(directory, process.pid);',
      '  const startup = {',
      '    schemaVersion: 1,',
      '    ...binding,',
      "    kind: 'startup',",
      "    source: 'logicapps-subsequent-startup',",
      '    verified: true,',
      "    receipt: 'unit-contained-primary-startup',",
      "    domain: 'extension-host',",
      '    extensionHostPid: process.pid,',
      '    observedAt: startupObservedAt,',
      '    nativeIdentity: originalIdentity,',
      '  };',
      '  const shutdown = {',
      '    schemaVersion: 1,',
      '    ...binding,',
      "    kind: 'shutdown',",
      '    extensionHostPid: process.pid,',
      '    nativeIdentity: originalIdentity,',
      '    shutdown: {',
      "      source: 'logicapps-owned-shutdown',",
      '      invocation: binding.invocation,',
      '      verified: true,',
      '      observedAt: shutdownObservedAt,',
      "      receipt: 'unit-contained-shutdown',",
      '      ownedProcesses: [],',
      '      processCaptureReceipt: originalIdentity.receipt,',
      '    },',
      '    resources: {',
      "      source: 'logicapps-resource-probe',",
      '      invocation: binding.invocation,',
      '      verified: true,',
      '      observedAt: resourcesObservedAt,',
      '      receipt: releasedResources.receipt,',
      '      ports: [],',
      '      portProbes: [],',
      "      checked: ['runtime', 'design-time', 'ports', 'locks'],",
      '      compilerIsolation: {',
      "        source: 'contained-extension-host-environment',",
      '        values: {',
      '          UseSharedCompilation: process.env.UseSharedCompilation,',
      '          DOTNET_CLI_USE_MSBUILD_SERVER: process.env.DOTNET_CLI_USE_MSBUILD_SERVER,',
      '          MSBUILDDISABLENODEREUSE: process.env.MSBUILDDISABLENODEREUSE,',
      '        },',
      '        verified: true,',
      '      },',
      '      descendantLineageBefore,',
      '      taskLineageRecords: [],',
      '      wrapperRecords: [],',
      '      wrapperRelease: { processes: [], observedAtUtc: new Date(resourcesObservedAt).toISOString() },',
      '    },',
      '  };',
      "  fs.writeFileSync(path.join(directory, 'unit-accepted.observer.jsonl'), `${JSON.stringify(startup)}\\n${JSON.stringify(shutdown)}\\n`);",
      '}',
      'async function writeLifecycleStartupEvidence() {',
      '  const directory = process.env.LA_E2E_LIFECYCLE_DIR;',
      "  if (!directory) { throw new Error('Lifecycle verifier owner directory unavailable'); }",
      "  const binding = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8'));",
      '  if (binding.invocation !== process.env.LA_E2E_LIFECYCLE_INVOCATION || binding.rootPid !== process.pid) {',
      "    throw new Error('Lifecycle verifier binding differs from its contained root');",
      '  }',
      '  const nativeIdentity = await observeProcesses(directory, [process.pid]);',
      '  const startup = {',
      '    schemaVersion: 1,',
      '    ...binding,',
      "    kind: 'startup',",
      "    source: 'logicapps-subsequent-startup',",
      '    verified: true,',
      "    receipt: 'unit-contained-verifier-startup',",
      '    launchId: binding.invocation,',
      '    domain: process.env.LA_E2E_LIFECYCLE_STARTUP_DOMAIN,',
      '    extensionHostPid: process.pid,',
      '    observedAt: Date.now(),',
      '    nativeIdentity,',
      '  };',
      "  fs.writeFileSync(path.join(directory, 'unit-verifier.observer.jsonl'), `${JSON.stringify(startup)}\\n`);",
      '}',
      'function appendPhase(exitCode) {',
      '  const target = process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;',
      '  if (!target) { return; }',
      '  fs.mkdirSync(path.dirname(target), { recursive: true });',
      '  let phaseIds = JSON.parse(process.env.LA_E2E_CLI_BATCH_EXPECTED_PHASES || \'["unitTests"]\');',
      "  if (mode === 'missing-run-after-author-reopen') { phaseIds = phaseIds.filter((phaseId) => !phaseId.endsWith(':author') && !phaseId.endsWith(':reopen')); }",
      "  for (const phaseId of phaseIds) { fs.appendFileSync(target, `${JSON.stringify({ schemaVersion: 1, phaseId, exitCode, signal: null, cleanupVerified: true, diagnosticsError: '', complete: true })}\\n`); }",
      '}',
      "if (role === 'parent') {",
      '  for (const root of [process.env.LA_E2E_CLI_WORKSPACE_ROOT, process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT].filter(Boolean)) {',
      "    fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(path.join(root, 'wrapper-owned-control.txt'), 'retained until outer cleanup');",
      '  }',
      '}',
      "if (mode === 'sleep') { setInterval(() => undefined, 1000); }",
      "else if (mode === 'descendant') {",
      '  record({ pid: process.pid, role });',
      '  const server = net.createServer();',
      "  server.listen(0, '127.0.0.1', () => record({ pid: process.pid, role, port: server.address().port }));",
      "  if (role === 'parent') { spawn(process.execPath, [__filename, '--grandchild'], { stdio: 'ignore', env: process.env }); }",
      '  setInterval(() => undefined, 1000);',
      '}',
      "else if (mode === 'signal-resistant-descendant') {",
      "  process.on('SIGTERM', () => undefined);",
      '  record({ pid: process.pid, role });',
      "  if (role === 'parent') { spawn(process.execPath, [__filename, '--grandchild'], { stdio: 'ignore', env: process.env }); }",
      '  setInterval(() => undefined, 1000);',
      '}',
      "else if (mode === 'escaped-descendant') {",
      '  record({ pid: process.pid, role });',
      "  if (role === 'grandchild') { setInterval(() => undefined, 1000); }",
      '  else {',
      "    const privateModule = path.join('C:\\\\private', 'path', 'private-module.js');",
      "    const escaped = spawn(process.execPath, [__filename, '--grandchild', '--utility-sub-type=node.mojom.NodeService', privateModule, 'https://example.test/callback?sig=fake-secret-signature'], { detached: true, stdio: 'ignore', env: process.env });",
      '    escaped.unref();',
      '    setTimeout(() => { appendPhase(0); process.exit(0); }, 250);',
      '  }',
      '}',
      "else if (mode === 'missing-lifecycle-evidence') { setTimeout(() => { appendPhase(0); process.exit(0); }, 1500); }",
      "else if (mode === 'lifecycle-verifier') {",
      '  writeLifecycleStartupEvidence()',
      '    .then(() => process.exit(0))',
      '    .catch((error) => { console.error(error); process.exit(1); });',
      '}',
      'else {',
      '  setTimeout(() => {',
      '    writePrimaryLifecycleEvidence()',
      '      .then(() => { appendPhase(0); process.exit(0); })',
      '      .catch((error) => { console.error(error); appendPhase(1); process.exit(1); });',
      '  }, 250);',
      '}',
    ].join('\n')
  );
  return scriptPath;
}

function readJsonLines(filePath) {
  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') {
      return false;
    }
    throw error;
  }
}

function listenerAvailable(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createSyntheticGeneratedWorkspace(name, parent = tempRoot) {
  const workspaceDir = path.join(parent, name);
  const appDir = path.join(workspaceDir, 'LogicApp');
  const workflowDir = path.join(appDir, 'Workflow1');
  fs.mkdirSync(path.join(appDir, '.vscode'), { recursive: true });
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'test.code-workspace'), JSON.stringify({ folders: [{ path: 'LogicApp' }] }, null, 2));
  fs.writeFileSync(path.join(appDir, 'host.json'), `${JSON.stringify({ version: '2.0' }, null, 2)}\n`);
  fs.writeFileSync(
    path.join(appDir, 'local.settings.json'),
    `${JSON.stringify(
      {
        Values: {
          AzureWebJobsStorage: 'UseDevelopmentStorage=true;AccountKey=secret-account-key',
          WORKFLOWS_SUBSCRIPTION_ID: '00000000-0000-4000-8000-000000000001',
          WORKFLOWS_RESOURCE_GROUP_NAME: 'LogicAppsVSCode-E2E-Fixtures',
          WORKFLOWS_LOCATION_NAME: 'westus',
          WORKFLOWS_TENANT_ID: '00000000-0000-4000-8000-000000000002',
          WORKFLOWS_MANAGEMENT_BASE_URI: 'https://management.azure.com/',
          connectionKey: 'live-runtime-connection-key',
          MSN_CONNECTION_KEY: 'live-prefixed-runtime-connection-key',
          'connection-key': 'live-dash-runtime-connection-key',
          connection_key: 'live-underscore-runtime-connection-key',
          SECRET_KEY: 'should-not-appear',
        },
      },
      null,
      2
    )}\n`
  );
  fs.writeFileSync(
    path.join(appDir, 'connections.json'),
    `${JSON.stringify(
      {
        managedApiConnections: {
          msnweather: {
            api: {
              id: '/subscriptions/00000000-0000-4000-8000-000000000001/providers/Microsoft.Web/locations/westus/managedApis/msnweather',
            },
            connection: {
              id: '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.Web/connections/msnweather',
            },
            connectionRuntimeUrl: 'https://example.invalid/runtime/webhooks/workflow/api/secret?sig=live-runtime-signature',
            MSN_CONNECTION_RUNTIME_URL:
              'https://example.invalid/runtime/webhooks/workflow/api/prefixed?sig=live-prefixed-runtime-signature',
            'connection-runtime-url': 'https://example.invalid/runtime/webhooks/workflow/api/dash?sig=live-dash-runtime-signature',
            connection_runtime_url:
              'https://example.invalid/runtime/webhooks/workflow/api/underscore?sig=live-underscore-runtime-signature',
          },
        },
      },
      null,
      2
    )}\n`
  );
  fs.writeFileSync(path.join(appDir, '.vscode', 'tasks.json'), `${JSON.stringify({ version: '2.0.0', tasks: [] }, null, 2)}\n`);
  fs.writeFileSync(path.join(appDir, '.vscode', 'launch.json'), `${JSON.stringify({ version: '0.2.0', configurations: [] }, null, 2)}\n`);
  fs.writeFileSync(
    path.join(appDir, '.vscode', 'settings.json'),
    `${JSON.stringify({ 'azureLogicAppsStandard.projectRuntime': '~4' }, null, 2)}\n`
  );
  fs.mkdirSync(path.join(workspaceDir, '.vscode-e2e-diagnostics', 'LogicApp'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, '.vscode-e2e-diagnostics', 'LogicApp', 'msn-weather-local-settings-after-save.json'),
    `${JSON.stringify(
      {
        stage: 'after-save',
        requiredKeys: [
          'WORKFLOWS_SUBSCRIPTION_ID',
          'WORKFLOWS_RESOURCE_GROUP_NAME',
          'WORKFLOWS_LOCATION_NAME',
          'WORKFLOWS_TENANT_ID',
          'WORKFLOWS_MANAGEMENT_BASE_URI',
        ],
        keys: {
          WORKFLOWS_SUBSCRIPTION_ID: {
            expected: '00000000-0000-4000-8000-000000000001',
            actual: '00000000-0000-4000-8000-000000000001',
            status: 'valid',
          },
          WORKFLOWS_RESOURCE_GROUP_NAME: {
            expected: 'LogicAppsVSCode-E2E-Fixtures',
            actual: 'LogicAppsVSCode-E2E-Fixtures',
            status: 'valid',
          },
          WORKFLOWS_LOCATION_NAME: { expected: 'westus', actual: 'westus', status: 'valid' },
          WORKFLOWS_TENANT_ID: {
            expected: '00000000-0000-4000-8000-000000000002',
            actual: '00000000-0000-4000-8000-000000000002',
            status: 'valid',
          },
          WORKFLOWS_MANAGEMENT_BASE_URI: {
            expected: 'https://management.azure.com',
            actual: 'https://management.azure.com',
            status: 'valid',
          },
        },
      },
      null,
      2
    )}\n`
  );
  fs.writeFileSync(
    path.join(workspaceDir, '.vscode-e2e-diagnostics', 'LogicApp', 'msn-weather-lifecycle-trace.json'),
    `${JSON.stringify(
      [
        {
          phase: 'savedworkflowverified',
          status: 'FAILED',
          timestamp: '2026-09-28T00:00:00.000Z',
          detail: {
            accessToken: 'trace-access-token',
            nested: {
              clientSecret: 'trace-client-secret',
            },
          },
        },
      ],
      null,
      2
    )}\n`
  );
  fs.writeFileSync(
    path.join(workflowDir, 'workflow.json'),
    `${JSON.stringify(
      {
        definition: {
          triggers: {
            manual: {
              type: 'Request',
              inputs: {
                callbackUrl: 'https://example.invalid/workflows/run?api-version=2019-10-01&sig=secret-signature',
              },
            },
          },
        },
      },
      null,
      2
    )}\n`
  );
  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'bin', 'generated.dll'), 'binary');
  fs.mkdirSync(path.join(appDir, 'node_modules', 'package'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'node_modules', 'package', 'index.js'), 'module');
  fs.writeFileSync(path.join(appDir, 'oversized.txt'), Buffer.alloc(1024 * 1024 + 1, 'x'));
  try {
    fs.symlinkSync(path.dirname(workspaceDir), path.join(appDir, 'outside-link'), 'junction');
  } catch {
    // Symlink creation can require privileges on Windows; bulky/generated exclusion coverage remains deterministic.
  }
  return workspaceDir;
}

function findFileByName(root, name) {
  if (!fs.existsSync(root)) {
    return undefined;
  }

  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.name === name) {
        return entryPath;
      }
    }
  }
  return undefined;
}

function withEnvironment(values, callback) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    callback();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function testMsnLifecycleCleanupRetainsOriginalErrors() {
  const sequence = [];
  const original = new Error('original-native-phase-control');
  const workspace = new Error('workspace-removal-control');
  const dependencies = new Error('dependency-removal-control');
  const observation = new Error('root-observation-control');
  const persistence = new Error('terminal-persistence-control');
  await assert.rejects(
    finalizeMsnLifecycleCleanup({
      lifecycleError: original,
      cleanupSteps: [
        async () => {
          sequence.push('workspace');
          throw workspace;
        },
        async () => {
          sequence.push('dependencies');
          throw dependencies;
        },
      ],
      observeCleanup: () => {
        sequence.push('observe-both-roots');
        throw observation;
      },
      finalizeEvidence: (outcome) => {
        sequence.push('finalize-terminal');
        assert.deepStrictEqual(outcome, {
          cleanupVerified: false,
          lifecycleError: true,
          errors: [original, workspace, dependencies, observation],
        });
        throw persistence;
      },
    }),
    (error) => {
      assert.deepStrictEqual(error.errors, [original, workspace, dependencies, observation, persistence]);
      return true;
    }
  );
  assert.deepStrictEqual(sequence, ['workspace', 'dependencies', 'observe-both-roots', 'finalize-terminal']);
  const options = { cleanupSteps: [], observeCleanup: () => false, finalizeEvidence: () => ({ complete: true }) };
  await assert.rejects(finalizeMsnLifecycleCleanup(options), /incomplete-or-unclean-lifecycle/);
  await assert.rejects(
    finalizeMsnLifecycleCleanup({ ...options, observeCleanup: () => true, finalizeEvidence: () => ({ complete: false }) }),
    /incomplete-or-unclean-lifecycle/
  );
  const success = await finalizeMsnLifecycleCleanup({ ...options, observeCleanup: () => true });
  assert.deepStrictEqual(success, { cleanupVerified: true, terminal: { complete: true } });
}
