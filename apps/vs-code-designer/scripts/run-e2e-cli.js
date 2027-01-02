/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
/* global __dirname, __filename, clearTimeout, console, module, process, require, setTimeout */
const { execFileSync, spawn } = require('child_process');
const assert = require('node:assert/strict');
const { Buffer } = require('buffer');
const { createHash, randomUUID } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const {
  formatErrorForDiagnostics,
  createDiagnosticProducer,
  diagnosticBinding,
  relayObserverDiagnostics,
} = require('./e2e-cli-diagnostics');
const { removePathWithRetry } = require('./e2e-cli-path-cleanup');
const {
  evaluateLifecycleAcceptance,
  isProcessCleanupAccepted,
  isTerminalProcessClosureAccepted,
  canContinueAfterProcessCleanup,
} = require('./vscode-lifecycle-acceptance');
const { prepareLifecycleLaunch, produceLifecycleEvidence, resolveSubsequentStartup } = require('./vscode-lifecycle-producer');
const stagedDotnet = require('./vscode-staged-dotnet');
const {
  createBatchRoot,
  createSuiteContext,
  buildSuiteEnvironment,
  prepareSuiteExtensionsDirectory,
  cleanupSuiteTransientRoots,
  getSuiteScopedAzureEnv,
  getSuiteScopedCredentialEnv,
  normalizeSuiteSelection,
  runBatchSuites,
  stripRegenerationProbeEnvironment,
  SUITE_REGISTRY,
} = require('./e2e-cli-batch');
const { getOgfScenariosForPhase } = require('./ogf-e2e-registry');
const cancelCheck = require('./workspace-prompt-cancel');
const { getEvidenceManifestPath, initializeSuiteEvidenceManifest } = require('./vscode-e2e-evidence-manifest');
const { publishProductDiagnostics, regenerationDiagnosticIdentity } = require('./regeneration-diagnostic-publication');
const compilerIsolationEnvironment = Object.freeze({
  UseSharedCompilation: 'false',
  DOTNET_CLI_USE_MSBUILD_SERVER: '0',
  MSBUILDDISABLENODEREUSE: '1',
});

const forbiddenOutputPatterns = [
  {
    name: 'VS Code DialogService refusal',
    pattern: /DialogService:.*refused to show dialog/i,
  },
  {
    name: 'Unexpected VS Code dialog attempt',
    pattern: /Unexpected VS Code dialog attempted/i,
  },
];
const generatedWorkspaceSnapshotDirectoryName = 'generated-workspaces';
const generatedWorkspaceSnapshotMaxFileBytes = 1024 * 1024;
const generatedWorkspaceSnapshotExcludedNames = new Set([
  '.git',
  '.vscode-test',
  'bin',
  'obj',
  'node_modules',
  'extensions',
  'globalStorage',
  'workspaceStorage',
  'credentials',
  'CachedData',
  'GPUCache',
  'Service Worker',
]);
const generatedWorkspaceSnapshotSecretKeyPattern =
  /(access[_-]?token|account[_-]?key|api[_-]?key|authorization|authentication|azurewebjobsstorage|client[_-]?secret|connection[_-]?key|connection[_-]?runtime[_-]?url|connection[_-]?string|credential|password|sas|secret|sig|signature|token)/i;
const generatedWorkspaceSnapshotSecretQueryPattern =
  /^(code|sig|signature|se|sp|spr|sr|st|sv|skoid|sktid|skt|ske|sks|skv|access_token|refresh_token|id_token)$/i;
const generatedWorkspaceSnapshotSafeTextExtensions = new Set([
  '',
  '.code-workspace',
  '.cs',
  '.csproj',
  '.funcignore',
  '.gitignore',
  '.json',
  '.md',
  '.ps1',
  '.sln',
  '.txt',
  '.xml',
  '.yaml',
  '.yml',
]);
const vscodeProfileLogMaxFileBytes = 1024 * 1024;
const vscodeProfileLogSafeExtensions = new Set(['', '.json', '.jsonl', '.log', '.md', '.txt']);
const vscodeProfileLogSafeFileNames = new Set(['telemetry.log', 'exthost.log', 'renderer.log', 'main.log', 'sharedprocess.log']);
const generatedWorkspaceSnapshotDangerousExtensions = new Set([
  '.cer',
  '.crt',
  '.der',
  '.env',
  '.jks',
  '.js',
  '.key',
  '.pem',
  '.pfx',
  '.p12',
  '.ts',
]);
const generatedWorkspaceSnapshotDangerousFileNames = new Set(['.env', '.env.local', '.npmrc']);
const workspaceParentsWithDiagnosticFailures = new Set();
const regenerationDiagnosticPhases = SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases
  .filter((phase) => phase !== 'workspaceArtifactRegeneration:create')
  .map((phase) => phase.slice('workspaceArtifactRegeneration:'.length));
const directFamilySuiteIds = new Set([
  'httpTimeoutLifecycle',
  'workspaceArtifactRegeneration',
  'workspaceMultiRoot',
  'statelessVariablesLifecycle',
  'runAfterPersistenceLifecycle',
  'msnWeatherLifecycle',
]);
const orderedEvidenceFlagEntries = [
  ['--http-timeout-lifecycle', 'httpTimeoutLifecycle'],
  ['--workspace-artifact-regeneration', 'workspaceArtifactRegeneration'],
  ['--workspace-multi-root', 'workspaceMultiRoot'],
  ['--stateless-variables-lifecycle', 'statelessVariablesLifecycle'],
  ['--run-after-persistence-lifecycle', 'runAfterPersistenceLifecycle'],
  ['--msn-weather-lifecycle', 'msnWeatherLifecycle'],
  ['--workspace-prompt-cancel', 'createWorkspaceCoreMatrix'],
];

function main() {
  invalidateSelectedDirectFamilyStableReceipts();
  initializeOrderedEvidenceForProcess();
  if (process.argv.includes('--run-after-persistence-lifecycle')) {
    if (process.argv.length !== 3) {
      exitWithError(
        new Error('--run-after-persistence-lifecycle is a focused bootstrap/create/author/reopen route; do not combine flags.')
      );
      return;
    }
    const run = requiresDirectFamilyWrapper(process.env)
      ? runDirectFamily('runAfterPersistenceLifecycle')
      : runRunAfterPersistenceLifecycle();
    Promise.resolve(run)
      .then((code) => process.exit(code))
      .catch(exitWithError);
    return;
  }
  if (process.argv.includes('--http-timeout-lifecycle')) {
    if (process.argv.length !== 3) {
      exitWithError(new Error('--http-timeout-lifecycle is a focused create + reopen route; do not combine it with other flags.'));
      return;
    }
    const run = requiresDirectFamilyWrapper(process.env) ? runDirectFamily('httpTimeoutLifecycle') : runHttpTimeoutLifecycle();
    Promise.resolve(run)
      .then((code) => process.exit(code))
      .catch(exitWithError);
    return;
  }
  if (process.argv[2] === '--check-workspace-artifact-regeneration') {
    if (process.argv.length !== 4) {
      exitWithError(new Error('--check-workspace-artifact-regeneration requires only the archived family diagnostic root.'));
      return;
    }
    try {
      const identity =
        process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY === 'true'
          ? regenerationDiagnosticIdentity(process.env)
          : {
              source: process.env.BUILD_SOURCEVERSION || 'local',
              run: process.env.BUILD_BUILDID || 'local',
              job: process.env.SYSTEM_JOBID || 'local',
              platform: process.platform,
            };
      assertRegenerationStageEvidence(path.resolve(process.argv[3]), identity);
      console.log(
        '[workspace-regeneration] Diagnostic evidence structure complete; original identities unverified; no supplementary acceptance.'
      );
    } catch (error) {
      exitWithError(error);
    }
    return;
  }
  if (process.argv.includes('--workspace-artifact-regeneration')) {
    if (process.argv.length !== 3) {
      exitWithError(
        new Error('--workspace-artifact-regeneration is a focused wizard + fresh regular-workbench route; do not combine flags.')
      );
      return;
    }
    const run = requiresDirectFamilyWrapper(process.env)
      ? runDirectFamily('workspaceArtifactRegeneration')
      : runWorkspaceArtifactRegeneration();
    Promise.resolve(run)
      .then((code) => process.exit(code))
      .catch(exitWithError);
    return;
  }
  if (process.argv.includes('--workspace-multi-root')) {
    if (process.argv.length !== 3) {
      exitWithError(new Error('--workspace-multi-root is a focused official-wizard + real-reload family; do not combine flags.'));
      return;
    }
    if (requiresDirectFamilyWrapper(process.env)) {
      runDirectFamily('workspaceMultiRoot')
        .then((code) => process.exit(code))
        .catch(exitWithError);
      return;
    }
    require('./workspace-multi-root')
      .runWorkspaceMultiRoot({
        runVscodeTest,
        collectVscodeProfileLogs,
        writeSuitePhaseResult,
        createWorkspaceParent: createOwnedWorkspaceParent,
        spawnContainedProcess,
      })
      .then((code) => process.exit(code))
      .catch(exitWithError);
    return;
  }
  if (process.argv.includes('--workspace-prompt-cancel')) {
    if (process.argv.length !== 3) {
      exitWithError(new Error('--workspace-prompt-cancel is a focused setup + regular UI route; do not combine it with other flags.'));
      return;
    }
    runVscodeTest(['--label', 'createWorkspaceCoreMatrix'], {
      extraEnv: { LA_E2E_CLI_REQUIRE_WORKSPACE_CANCEL: '1', LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful' },
    })
      .then((code) => process.exit(code))
      .catch(exitWithError);
    return;
  }
  const {
    args,
    azureAuthWarmup,
    codefulDebugTasks,
    createWorkspaceFull,
    msnWeatherLifecycle,
    nugetConversionLifecycle,
    statelessVariablesLifecycle,
    suites,
    variablesPickerLifecycle,
    visibleDelayMs,
    workspaceLifecycle,
  } = parseArgs(process.argv.slice(2));

  if (
    statelessVariablesLifecycle &&
    (azureAuthWarmup ||
      codefulDebugTasks ||
      createWorkspaceFull ||
      msnWeatherLifecycle ||
      nugetConversionLifecycle ||
      variablesPickerLifecycle ||
      workspaceLifecycle ||
      suites !== undefined ||
      args.length > 0)
  ) {
    exitWithError(new Error('--stateless-variables-lifecycle is a focused bootstrap/create/reopen family; do not combine selectors.'));
  } else if (
    suites !== undefined &&
    (azureAuthWarmup ||
      codefulDebugTasks ||
      createWorkspaceFull ||
      msnWeatherLifecycle ||
      nugetConversionLifecycle ||
      statelessVariablesLifecycle ||
      variablesPickerLifecycle ||
      workspaceLifecycle ||
      args.length > 0)
  ) {
    exitWithError(new Error('--suites cannot be combined with --label or lifecycle flags; select registered logical suite ids only.'));
  } else if (suites !== undefined) {
    runSuitesBatch(suites, visibleDelayMs)
      .then((code) => process.exit(code))
      .catch(exitWithError);
  } else if (azureAuthWarmup) {
    runAzureAuthWarmup(visibleDelayMs)
      .then((code) => process.exit(code))
      .catch(exitWithError);
  } else if (createWorkspaceFull) {
    runCreateWorkspaceFull(visibleDelayMs).catch(exitWithError);
  } else if (nugetConversionLifecycle) {
    runNugetConversionLifecycle(visibleDelayMs).catch(exitWithError);
  } else if (codefulDebugTasks) {
    runCodefulDebugTasks(visibleDelayMs).catch(exitWithError);
  } else if (msnWeatherLifecycle) {
    const run = requiresDirectFamilyWrapper(process.env)
      ? runDirectFamily('msnWeatherLifecycle', visibleDelayMs)
      : runMsnWeatherLifecycle(visibleDelayMs);
    Promise.resolve(run)
      .then((code) => process.exit(code))
      .catch(exitWithError);
  } else if (variablesPickerLifecycle) {
    runVariablesPickerLifecycle(visibleDelayMs).catch(exitWithError);
  } else if (statelessVariablesLifecycle) {
    if (process.env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1') {
      runStatelessVariablesLifecycle(visibleDelayMs).catch(exitWithError);
    } else {
      runDirectFamily('statelessVariablesLifecycle', visibleDelayMs)
        .then((code) => process.exit(code))
        .catch(exitWithError);
    }
  } else if (workspaceLifecycle) {
    runWorkspaceLifecycle(visibleDelayMs).catch(exitWithError);
  } else if (args.length === 0) {
    runDefaultBaseline(visibleDelayMs).catch(exitWithError);
  } else if (getCreateWorkspaceMatrixCaseLabels(args)) {
    runCreateWorkspaceMatrixCases(args, visibleDelayMs).catch(exitWithError);
  } else {
    runVscodeTest(args, { visibleDelayMs })
      .then((code) => process.exit(code))
      .catch(exitWithError);
  }
}

function initializeOrderedEvidenceForProcess(argv = process.argv.slice(2), env = process.env) {
  const inferredSuiteId = inferOrderedEvidenceSuiteId(argv);
  const inheritedSuiteId = env.LA_E2E_CLI_EVIDENCE_SUITE_ID;
  const inheritedEvidenceDir = env.LA_E2E_CLI_EVIDENCE_DIR;
  if (inheritedSuiteId && inferredSuiteId && inheritedSuiteId !== inferredSuiteId) {
    throw new Error(`Ordered evidence suite ${inheritedSuiteId} does not match selected suite ${inferredSuiteId}`);
  }
  const suiteId = inheritedSuiteId || inferredSuiteId;
  if (!suiteId || !Object.hasOwn(SUITE_REGISTRY, suiteId)) {
    return undefined;
  }
  const evidenceDir = inheritedEvidenceDir || path.resolve(__dirname, '..', '.vscode-test', 'evidence', suiteId);
  env.LA_E2E_CLI_EVIDENCE_SUITE_ID = suiteId;
  env.LA_E2E_CLI_EVIDENCE_DIR = evidenceDir;
  env.LA_E2E_CLI_EVIDENCE_INVOCATION ||= `${suiteId}-${randomUUID()}`;
  const manifestPath = getEvidenceManifestPath(env);
  initializeSuiteEvidenceManifest({
    suiteId,
    invocation: env.LA_E2E_CLI_EVIDENCE_INVOCATION,
    platform: process.platform,
    evidenceDir,
    expectedPhaseIds: SUITE_REGISTRY[suiteId].expectedPhases,
  });
  return manifestPath;
}

function invalidateSelectedDirectFamilyStableReceipts(
  argv = process.argv.slice(2),
  env = process.env,
  resultsDir = path.resolve(__dirname, '..', '.vscode-test', 'results')
) {
  if (!requiresDirectFamilyWrapper(env)) {
    return [];
  }
  return getSelectedDirectFamilySuiteIds(argv).map((suiteId) => invalidateDirectFamilyStableReceipts(SUITE_REGISTRY[suiteId], resultsDir));
}

function getSelectedDirectFamilySuiteIds(argv) {
  const selected = new Set();
  for (const [flag, suiteId] of orderedEvidenceFlagEntries) {
    if (argv.includes(flag) && directFamilySuiteIds.has(suiteId)) {
      selected.add(suiteId);
    }
  }
  const labelIndex = argv.indexOf('--label');
  const label = labelIndex >= 0 ? argv[labelIndex + 1] : undefined;
  if (label && directFamilySuiteIds.has(label)) {
    selected.add(label);
  }
  return [...selected];
}

function invalidateDirectFamilyStableReceipts(suite, resultsDir) {
  fs.mkdirSync(resultsDir, { recursive: true });
  const terminalResultPath = path.join(resultsDir, `${suite.id}.terminal-result.json`);
  const cleanupLedgerPath = path.join(resultsDir, `${suite.id}.cleanup-ledger.json`);
  writeSuiteTerminalResult(
    { LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: terminalResultPath },
    {
      suiteId: suite.id,
      label: suite.id,
      complete: false,
      lifecycleFinalized: false,
      cleanupVerified: false,
      exitCode: null,
      phaseResults: [],
      expectedPhaseIds: suite.expectedPhases,
    }
  );
  writeSuiteCleanupLedger(
    { LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: cleanupLedgerPath },
    {
      suiteId: suite.id,
      verified: false,
      processTreeVerified: false,
      phases: [],
    }
  );
  return { terminalResultPath, cleanupLedgerPath };
}

function inferOrderedEvidenceSuiteId(argv) {
  for (const [flag, suiteId] of orderedEvidenceFlagEntries) {
    if (argv.includes(flag)) {
      return suiteId;
    }
  }
  const labelIndex = argv.indexOf('--label');
  const label = labelIndex >= 0 ? argv[labelIndex + 1] : undefined;
  return label && Object.hasOwn(SUITE_REGISTRY, label) ? label : undefined;
}

function exitWithError(error) {
  console.error(formatErrorForDiagnostics(error));
  process.exit(1);
}

function requiresDirectFamilyWrapper(env = process.env) {
  return env.LA_E2E_CLI_SUITE_WRAPPER_CHILD !== '1';
}

function resolveBatchRuntimeEnvironment(env = process.env, dependencies = stagedDotnet) {
  const runtimeRoot =
    env.LA_E2E_RUNTIME_DEPS_ROOT || env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT || dependencies.resolveRuntimeDependenciesRoot(env).root;
  return {
    ...env,
    LA_E2E_RUNTIME_DEPS_ROOT: runtimeRoot,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeRoot,
  };
}

async function runSuitesBatch(suitesValue, visibleDelayMs) {
  const suites = normalizeSuiteSelection(suitesValue, { platform: process.platform });
  const batchRoot = createBatchRoot({ batchRoot: process.env.LA_E2E_CLI_BATCH_ROOT });
  const resultsDir = path.resolve(process.env.LA_E2E_CLI_BATCH_RESULTS_DIR || path.join(batchRoot, 'results'));
  const seedDir = resolvePreparedExtensionsSeed();
  const baseEnv = resolveBatchRuntimeEnvironment(process.env);
  fs.mkdirSync(resultsDir, { recursive: true });

  console.log(`[batch] Starting ${suites.length} suite(s) on ${process.platform}: ${suites.map((suite) => suite.id).join(', ')}`);
  console.log(`[batch] Batch root: ${batchRoot}`);
  console.log(`[batch] Prepared extensions seed: ${seedDir}`);

  const aggregate = await runBatchSuites({
    suites,
    batchRoot,
    baseEnv,
    seedDir,
    diagnosticOnly: isEnabledEnv(process.env.LA_E2E_CLI_BATCH_DIAGNOSTIC_ONLY),
    trustedFullExecution: isEnabledEnv(process.env.LA_E2E_CLI_BATCH_TRUSTED_FULL_EXECUTION),
    admissionContext: readJsonIfExists(process.env.LA_E2E_CLI_ADMISSION_CONTEXT_PATH),
    runSuite: ({ suite, context, env, timeoutMs }) => runSuiteWrapperProcess({ suite, context, env, visibleDelayMs, timeoutMs }),
  });
  fs.writeFileSync(path.join(resultsDir, 'e2e-cli-batch-result.json'), `${JSON.stringify(aggregate, null, 2)}\n`);
  writeBatchJUnitResults(resultsDir, aggregate);
  console.log(`[batch] Wrote aggregate result: ${path.join(resultsDir, 'e2e-cli-batch-result.json')}`);

  if (aggregate.aggregateOutcome !== 'success') {
    console.error(
      `[batch] Failed. failedSuites=${aggregate.failedSuites.join(',') || '<none>'} blockedSuites=${
        aggregate.blockedSuites.join(',') || '<none>'
      } complete=${aggregate.complete} fullRollup=${aggregate.fullRollup}`
    );
    return 1;
  }

  function isEnabledEnv(value) {
    return value === '1' || String(value).toLowerCase() === 'true';
  }

  console.log('[batch] All expected suites completed successfully.');
  return 0;
}

function writeBatchJUnitResults(resultsDir, aggregate) {
  const suiteResults = Array.isArray(aggregate.suites) ? aggregate.suites : [];
  for (const suite of suiteResults) {
    fs.writeFileSync(path.join(resultsDir, `${sanitizeEnvSegment(suite.id)}.junit.xml`), buildBatchSuiteJUnitXml(suite));
  }
  fs.writeFileSync(path.join(resultsDir, 'e2e-cli-batch-result.junit.xml'), buildBatchAggregateJUnitXml(aggregate));
}

function buildBatchSuiteJUnitXml(suite) {
  const failed = suite.finalOutcome !== 'success';
  const failure = failed
    ? [
        `    <failure message="${escapeXml(suite.reason ?? suite.finalOutcome ?? 'suite failed')}">`,
        escapeXml(JSON.stringify(suite, null, 2)),
        '    </failure>',
      ]
    : [];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${escapeXml(suite.id)}" tests="1" failures="${failed ? 1 : 0}" skipped="${suite.finalOutcome === 'blocked' ? 1 : 0}">`,
    `  <testcase classname="@vscode/test-cli.batch" name="${escapeXml(suite.id)}">`,
    ...failure,
    '  </testcase>',
    '</testsuite>',
    '',
  ].join('\n');
}

function buildBatchAggregateJUnitXml(aggregate) {
  const suites = Array.isArray(aggregate.suites) ? aggregate.suites : [];
  const failures =
    suites.filter((suite) => suite.finalOutcome !== 'success').length + (aggregate.fullRollup ? 0 : aggregate.diagnosticOnly ? 0 : 0);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="@vscode/test-cli batch" tests="${suites.length}" failures="${failures}">`,
    ...suites.map((suite) => buildBatchSuiteJUnitXml(suite).split('\n').slice(1, -2).join('\n')),
    '</testsuites>',
    '',
  ].join('\n');
}

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function applyInheritedOrderedEvidenceContext(context, suite, env) {
  const evidenceDir = env.LA_E2E_CLI_EVIDENCE_DIR;
  const evidenceInvocation = env.LA_E2E_CLI_EVIDENCE_INVOCATION;
  const evidenceSuiteId = env.LA_E2E_CLI_EVIDENCE_SUITE_ID;
  if (!evidenceDir && !evidenceInvocation && !evidenceSuiteId) {
    return context;
  }
  if (!evidenceDir || !evidenceInvocation || evidenceSuiteId !== suite.id) {
    throw new Error(`Direct ${suite.id} execution inherited an incomplete or mismatched ordered evidence context`);
  }
  return {
    ...context,
    evidenceDir: path.resolve(evidenceDir),
    evidenceInvocation,
  };
}

/** Shared direct-family entry point. Native work stays in the existing suite
 * wrapper; this caller never invents a successful process-cleanup observation. */
async function runDirectFamily(suiteId, visibleDelayMs, options = {}) {
  const suite = SUITE_REGISTRY[suiteId];
  if (!suite) {
    throw new Error('Direct family wrapper requires a registered suite');
  }
  const resultsDir = path.resolve(options.resultsDir || path.join(__dirname, '..', '.vscode-test', 'results'));
  invalidateDirectFamilyStableReceipts(suite, resultsDir);
  const batchRoot = createBatchRoot({ batchRoot: options.batchRoot || process.env.LA_E2E_CLI_BATCH_ROOT });
  const runtimeRoot =
    process.env.LA_E2E_RUNTIME_DEPS_ROOT ||
    process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT ||
    stagedDotnet.resolveRuntimeDependenciesRoot(process.env).root;
  const createdContext = createSuiteContext({
    batchRoot,
    suite,
    index: 0,
    total: 1,
    runtimeRoot,
    runtimeEnvironment: process.env,
  });
  const executionUserDataParent = getDirectFamilyUserDataParent(process.env, createdContext.userDataParent);
  const context = applyInheritedOrderedEvidenceContext(
    {
      ...createdContext,
      directFamily: true,
      transientCleanupVerified: false,
      terminalResultPath: path.join(resultsDir, `${suiteId}.terminal-result.json`),
      cleanupLedgerPath: path.join(resultsDir, `${suiteId}.cleanup-ledger.json`),
    },
    suite,
    process.env
  );
  const regenerationDiagnosticsDestination = getDirectRegenerationDiagnosticsDestination(suite, context, resultsDir, process.env);
  // Fresh unique phase journal and label-specific receipts, even when callers
  // inherited an old JSONL or a previously successful terminal artifact.
  fs.writeFileSync(context.phaseResultsPath, '');
  writeSuiteTerminalResult(
    { LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: context.terminalResultPath },
    {
      suiteId,
      label: suiteId,
      complete: false,
      lifecycleFinalized: false,
      cleanupVerified: false,
      exitCode: null,
      phaseResults: [],
      expectedPhaseIds: context.expectedPhaseIds,
    }
  );
  writeSuiteCleanupLedger(
    { LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: context.cleanupLedgerPath },
    {
      suiteId,
      verified: false,
      processTreeVerified: false,
      phases: [],
    }
  );
  const seedDir = resolvePreparedExtensionsSeed(options.seedDir);
  const execute = async () => {
    try {
      prepareSuiteExtensionsDirectory({ seedDir, targetDir: context.extensionsDir });
      // Same approved WIF/token scope as the canonical MSN/batch lane. No
      // ambient Azure CLI fallback, new grants, or resource creation.
      const credentials = await getSuiteScopedCredentialEnv(process.env, suite, options.timeoutMs || 45 * 60 * 1000);
      const env = {
        ...buildSuiteEnvironment(process.env, context, credentials, {
          diagnosticOnly: suite.id === 'workspaceArtifactRegeneration' && process.env.LA_E2E_CLI_DIAGNOSTIC_ONLY === 'true',
        }),
        LA_E2E_CLI_USER_DATA_PARENT: executionUserDataParent,
        LA_E2E_CLI_PREPARED_EXTENSIONS_DIR: seedDir,
      };
      return await runSuiteWrapperProcess({
        suite,
        context,
        env,
        visibleDelayMs,
        timeoutMs: options.timeoutMs || 45 * 60 * 1000,
        ...(options.scriptPath ? { scriptPath: options.scriptPath } : {}),
        ...(options.lifecycleVerificationRun ? { lifecycleVerificationRun: options.lifecycleVerificationRun } : {}),
      });
    } catch (error) {
      console.error(
        `[${suite.id}] Failed to prepare isolated direct-family execution: ${error instanceof Error ? error.message : String(error)}`
      );
      return {
        exitCode: null,
        signal: null,
        error,
        processCleanup: {
          verified: false,
          error: 'Suite wrapper process observation was not completed',
        },
      };
    }
  };
  const result = await execute();
  let error = result.error;
  if (isProcessCleanupAccepted(result.processCleanup) && result.exitCode === 0 && !result.signal && !error) {
    try {
      await cleanupSuiteTransientRoots(context);
      if (suite.id === 'workspaceArtifactRegeneration') {
        assert.equal(context.regenerationStageEvidenceVerified, true, 'Outer regeneration staging was not verified');
        publishRegenerationDiagnostics(context, {
          ...process.env,
          LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: regenerationDiagnosticsDestination,
        });
      }
      context.transientCleanupVerified = true;
    } catch (cleanupError) {
      error = cleanupError;
    }
  }
  context.directFinalizationComplete = true;
  writeSuiteFinalEvidence({ ...result, context, suite, error });
  const terminal = readJsonIfExists(context.terminalResultPath);
  if (suite.id === 'workspaceArtifactRegeneration' && terminal?.complete === false) {
    try {
      retainFailedRegenerationDiagnostics(context, regenerationDiagnosticsDestination);
    } catch (publicationError) {
      // Publication is secondary: never replace the original body/closure error
      // or call the success finalizer (which deletes the workspace) on failure.
      console.error(
        `[workspace-regeneration] Failed to retain rejected-family diagnostics: ${formatErrorForDiagnostics(publicationError)}`
      );
    }
  }
  return terminal?.complete === true && context.transientCleanupVerified && !error ? 0 : 1;
}

function retainFailedRegenerationDiagnostics(context, destination) {
  const source = path.join(context.reportsRoot, 'workspace-regeneration');
  if (!fs.existsSync(source)) {
    return;
  }
  assert.equal(
    readJsonIfExists(context.terminalResultPath)?.complete,
    false,
    'Failure retention requires the actual rejected outer terminal'
  );
  publishRegenerationDiagnosticAggregate(source, {
    ...process.env,
    LA_E2E_CLI_EVIDENCE_INVOCATION: context.evidenceInvocation,
  });
  assert.equal(fs.existsSync(destination), false, `Refusing to overwrite workspace regeneration failure diagnostics: ${destination}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  // Keep the original partial evidence byte-for-byte, including missing family
  // receipts. Do not manufacture finalized cleanup/closure proof to make it
  // publishable through the strict success path.
  fs.cpSync(source, destination, { recursive: true, errorOnExist: true, force: false });
  for (const [sourcePath, name] of [
    [context.terminalResultPath, 'outer-terminal-result.json'],
    [context.cleanupLedgerPath, 'outer-cleanup-ledger.json'],
    [context.phaseResultsPath, 'outer-phase-results.jsonl'],
  ]) {
    fs.copyFileSync(sourcePath, path.join(destination, name), fs.constants.COPYFILE_EXCL);
  }
  // The pipeline publishes only the sanitized aggregate, not raw phase files.
  // Retain original failure receipts before aggregation can itself fail.
  if (!fs.existsSync(path.join(destination, 'prompt-observations.jsonl'))) {
    publishRegenerationPromptObservations(destination);
  }
  console.error(`[workspace-regeneration] Retained diagnostic-only rejected-family evidence: ${destination}`);
}

function getDirectFamilyUserDataParent(
  env,
  fallback,
  { platform = process.platform, lstat = fs.lstatSync, maxWindowsParentLength = 96 } = {}
) {
  if (!env.LA_E2E_CLI_USER_DATA_PARENT) {
    return fallback;
  }

  const candidate =
    platform === 'linux'
      ? path.posix.resolve(env.LA_E2E_CLI_USER_DATA_PARENT.replaceAll('\\', '/'))
      : path.win32.resolve(env.LA_E2E_CLI_USER_DATA_PARENT.replaceAll('/', '\\'));
  if (platform === 'linux') {
    if (path.posix.dirname(candidate) !== '/tmp' || !/^la[a-z0-9_-]*\.[a-z0-9]+$/i.test(path.posix.basename(candidate))) {
      throw new Error(`Direct Linux family received an unsafe short profile parent: ${candidate}`);
    }
  } else if (platform === 'win32') {
    if (!path.win32.isAbsolute(candidate) || path.win32.parse(candidate).root === candidate) {
      throw new Error(`Direct Windows family received an unsafe short profile parent: ${candidate}`);
    }
    if (candidate.length > maxWindowsParentLength) {
      throw new Error(
        `Direct Windows short profile parent is too long for nested VS Code logs (${candidate.length} > ${maxWindowsParentLength}): ${candidate}`
      );
    }
  } else {
    return fallback;
  }

  const stat = lstat(candidate);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Direct family short profile parent must be an externally owned directory: ${candidate}`);
  }
  return candidate;
}

function resolvePreparedExtensionsSeed(explicitSeedDir) {
  return path.resolve(
    explicitSeedDir ||
      process.env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR ||
      process.env.LA_E2E_CLI_EXTENSIONS_DIR ||
      path.join(__dirname, '..', '.vscode-test', 'extensions')
  );
}

function getDirectRegenerationDiagnosticsDestination(suite, context, resultsDir, env = process.env) {
  if (suite.id !== 'workspaceArtifactRegeneration') {
    return undefined;
  }
  const invocation = context.invocation || context.evidenceInvocation;
  assert.ok(invocation, 'Direct regeneration diagnostics require an invocation identity');
  return path.resolve(env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR || path.join(resultsDir, `${suite.id}.diagnostics-${invocation}`));
}

function publishRegenerationDiagnostics(context, env) {
  const destination = env.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR;
  if (!destination) {
    throw new Error('Workspace regeneration diagnostics publication requires LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR');
  }
  const source = path.join(context.reportsRoot, 'workspace-regeneration');
  if (!fs.existsSync(source)) {
    throw new Error(`Workspace regeneration diagnostics were not produced at the wrapper-owned path: ${source}`);
  }
  publishRegenerationDiagnosticAggregate(source, {
    ...env,
    LA_E2E_CLI_EVIDENCE_INVOCATION: context.evidenceInvocation ?? env.LA_E2E_CLI_EVIDENCE_INVOCATION,
  });
  assertRequiredRegenerationDiagnosticsFiles(source);
  const resolvedSource = path.resolve(source);
  const resolvedDestination = path.resolve(destination);
  if (resolvedSource === resolvedDestination) {
    return resolvedDestination;
  }
  if (fs.existsSync(resolvedDestination)) {
    throw new Error(`Refusing to overwrite an existing workspace regeneration diagnostics destination: ${resolvedDestination}`);
  }
  fs.mkdirSync(path.dirname(resolvedDestination), { recursive: true });
  fs.cpSync(resolvedSource, resolvedDestination, { recursive: true, errorOnExist: true, force: false });
  if (!fs.existsSync(resolvedDestination)) {
    throw new Error(`Workspace regeneration diagnostics publication did not create the destination: ${resolvedDestination}`);
  }
  return resolvedDestination;
}

function publishRegenerationDiagnosticAggregate(root, env) {
  if (env.LA_E2E_CLI_DIAGNOSTIC_ONLY !== 'true') {
    return;
  }
  try {
    publishProductDiagnostics(root, regenerationDiagnosticPhases, true, regenerationDiagnosticIdentity(env));
  } catch {
    // Secondary diagnostics must never replace the native outcome or lifecycle evidence.
    console.error('[workspace-regeneration-diagnostics] aggregate-publication-unavailable');
  }
}

const requiredRegenerationDiagnosticsFiles = [
  'invocation.json',
  'final-result.json',
  'terminal-result.json',
  'cleanup-ledger.json',
  'phase-results.jsonl',
  'code.log',
  'prompt-observations.jsonl',
];

function assertRequiredRegenerationDiagnosticsFiles(root) {
  for (const name of requiredRegenerationDiagnosticsFiles) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) {
      throw new Error(`Workspace regeneration diagnostics are missing required staged evidence: ${file}`);
    }
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Workspace regeneration staged evidence must be an original regular file: ${file}`);
    }
  }
}

async function finalizeOuterRegenerationStageEvidence(
  context,
  { publishStageEvidence = publishRegenerationStageEvidence, assertStageEvidence = assertRegenerationStageEvidence } = {}
) {
  const root = path.join(context.reportsRoot, 'workspace-regeneration');
  const regenerationContext = readJsonIfExists(path.join(root, 'invocation.json'));
  const result = readJsonIfExists(path.join(root, 'final-result.json'));
  if (!regenerationContext || !result) {
    throw new Error(`Workspace regeneration diagnostics are incomplete before outer staging: ${root}`);
  }
  const workspaceParent = resolveOwnedWorkspacePath(context.workspaceRoot, regenerationContext.workspaceParent);
  if (fs.existsSync(workspaceParent)) {
    const cleanup = await cleanupDeferredWorkspaceParent(workspaceParent);
    assert.equal(cleanup.verified, true, `Workspace regeneration outer cleanup failed: ${cleanup.reason}`);
  }
  const cleanup = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    workspaceParent,
    verified: !fs.existsSync(workspaceParent),
    action: fs.existsSync(workspaceParent) ? 'preserved' : 'removed',
    reason: fs.existsSync(workspaceParent) ? 'Outer containment cleanup did not remove the owned workspace' : '',
  };
  if (!cleanup.verified) {
    throw new Error(`Workspace regeneration outer cleanup was not verified: ${workspaceParent}`);
  }
  const phases = readJsonLinesIfExists(context.phaseResultsPath);
  const terminal = publishStageEvidence(regenerationContext, result, phases, cleanup);
  assertStageEvidence(root, regenerationContext.identity);
  assertRequiredRegenerationDiagnosticsFiles(root);
  return { cleanup, root, terminal };
}

function resolveOwnedWorkspacePath(root, candidate) {
  const workspaceRoot = fs.realpathSync.native(root);
  const requested = path.resolve(candidate);
  // Resolve aliases (including Windows 8.3 names) on both sides. Inspect the
  // original spelling first: realpath alone would hide a junction/symlink.
  let current = path.parse(requested).root;
  for (const part of requested.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      assert.equal(fs.lstatSync(current).isSymbolicLink(), false, 'Regeneration workspace must not traverse a symlink');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }
  let existing = requested;
  const missing = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    assert.notEqual(parent, existing, 'Regeneration workspace has no existing ancestor');
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  const workspaceParent = path.join(fs.realpathSync.native(existing), ...missing);
  const relative = path.relative(workspaceRoot, workspaceParent);
  assert.ok(
    relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    'Regeneration workspace escaped its owned root'
  );
  return workspaceParent;
}

function sanitizeInheritedGitCommandConfigEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => {
      if (key === 'GIT_CONFIG_COUNT' || key === 'GIT_CONFIG_PARAMETERS') {
        return false;
      }

      return !/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key);
    })
  );
}

// Direct ADO selectors need the SAME outer process/phase finalization as batch
// execution, but at the stable direct-consumer report paths. This does not
// fabricate a process cleanup result or promote a family's exit code to proof.
async function runDirectRegisteredSuite(
  suite,
  { env = process.env, reportRoot = path.resolve(__dirname, '..', '.vscode-test', 'results'), runWrapper = runSuiteWrapperProcess } = {}
) {
  if (!suite || SUITE_REGISTRY[suite.id] !== suite) {
    throw new Error('Direct supplementary execution requires an exact registered suite');
  }
  fs.mkdirSync(reportRoot, { recursive: true });
  const invocation = require('crypto').randomUUID();
  const context = {
    id: suite.id,
    invocation,
    reportsRoot: path.resolve(reportRoot),
    startedAt: new Date().toISOString(),
    expectedPhaseIds: [...suite.expectedPhases],
    phaseResultsPath: path.join(reportRoot, `${suite.id}.phases-${invocation}.jsonl`),
    cleanupLedgerPath: path.join(reportRoot, `${suite.id}.cleanup-ledger.json`),
    terminalResultPath: path.join(reportRoot, `${suite.id}.terminal-result.json`),
  };
  const provenancePath = path.join(reportRoot, `${suite.id}.terminal-invocation.json`);
  const provenance = {
    schemaVersion: 1,
    suiteId: suite.id,
    invocation,
    startedAt: context.startedAt,
    identity: { source: env.BUILD_SOURCEVERSION || 'local', run: env.BUILD_BUILDID || 'local', job: env.SYSTEM_JOBID || 'local' },
    expectedPhaseIds: context.expectedPhaseIds,
    phaseResultsPath: context.phaseResultsPath,
    cleanupLedgerPath: context.cleanupLedgerPath,
    terminalResultPath: context.terminalResultPath,
  };
  // Invalidate an earlier success BEFORE child launch or native preflight.
  writeSuiteTerminalResult(
    { LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: context.terminalResultPath },
    {
      suiteId: suite.id,
      invocation,
      complete: false,
      lifecycleFinalized: false,
      exitCode: null,
      signal: null,
      cleanupVerified: false,
      originalProcessClosureVerified: false,
      processClosureProof: 'original-identities-unverified',
      diagnosticsError: 'direct-invocation-not-finalized',
      phaseCompleteness: false,
      expectedPhaseIds: context.expectedPhaseIds,
      observedPhaseIds: [],
      missingPhaseIds: context.expectedPhaseIds,
      unexpectedPhaseIds: [],
      duplicatePhaseIds: [],
      blockedPhaseIds: [],
      phaseResults: [],
    }
  );
  writeSuiteCleanupLedger(
    { LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: context.cleanupLedgerPath },
    {
      schemaVersion: 1,
      suiteId: suite.id,
      verified: false,
      invocation,
      reason: 'direct-invocation-not-finalized',
    }
  );
  fs.writeFileSync(provenancePath, JSON.stringify(provenance, null, 2));
  if (env.LA_E2E_CLI_WORKSPACE_ROOT) {
    fs.mkdirSync(path.resolve(env.LA_E2E_CLI_WORKSPACE_ROOT), { recursive: true });
  }
  const result = await runWrapper({
    suite,
    context,
    timeoutMs: 45 * 60 * 1000,
    env: { ...env, LA_E2E_CLI_DIRECT_WRAPPED_SUITE: suite.id },
  });
  // The general wrapper writes the terminal only after its child closes and
  // verifyNoOwnedDescendants actually observes cleanup. Reopen phase proof
  // separately covers original Code closure, diagnostics and fixture absence.
  const terminal = readJsonIfExists(context.terminalResultPath);
  const cleanup = readJsonIfExists(context.cleanupLedgerPath);
  const exact = (value) => JSON.stringify(value) === JSON.stringify(context.expectedPhaseIds);
  const phases = terminal?.phaseResults;
  const accepted =
    result.exitCode === 0 &&
    !result.signal &&
    !result.error &&
    terminal?.suiteId === suite.id &&
    terminal.complete === true &&
    terminal.lifecycleFinalized === true &&
    terminal.exitCode === 0 &&
    isTerminalProcessClosureAccepted(terminal) &&
    terminal.signal === null &&
    terminal.cleanupVerified === true &&
    terminal.diagnosticsError === '' &&
    terminal.phaseCompleteness === true &&
    exact(terminal.expectedPhaseIds) &&
    exact(terminal.observedPhaseIds) &&
    ['missingPhaseIds', 'unexpectedPhaseIds', 'duplicatePhaseIds', 'blockedPhaseIds'].every(
      (key) => Array.isArray(terminal[key]) && terminal[key].length === 0
    ) &&
    Array.isArray(phases) &&
    exact(phases.map((phase) => phase.phaseId)) &&
    phases.every(
      (phase) =>
        phase.complete === true &&
        phase.exitCode === 0 &&
        phase.signal === null &&
        phase.cleanupVerified === true &&
        phase.diagnosticsError === ''
    ) &&
    cleanup?.schemaVersion === 1 &&
    cleanup.verified === true &&
    isProcessCleanupAccepted(cleanup.processCleanup);
  provenance.finalizedAt = new Date().toISOString();
  provenance.accepted = accepted;
  fs.writeFileSync(provenancePath, JSON.stringify(provenance, null, 2));
  return accepted ? 0 : 1;
}

function runSuiteWrapperProcess({ suite, context, env, visibleDelayMs, timeoutMs, scriptPath = __filename, lifecycleVerificationRun }) {
  const childArgs = [scriptPath, ...suite.args, ...(visibleDelayMs ? ['--visible-delay-ms', String(visibleDelayMs)] : [])];
  console.log(`[batch] Running suite ${suite.id}: ${process.execPath} ${childArgs.map((arg) => JSON.stringify(arg)).join(' ')}`);
  const childEnv = sanitizeInheritedGitCommandConfigEnv({
    ...env,
    LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1',
    LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: context.terminalResultPath,
    LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: context.cleanupLedgerPath,
    LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: context.phaseResultsPath,
  });
  let launch;
  try {
    launch = spawnContainedSuiteProcess({
      childArgs,
      cwd: path.resolve(__dirname, '..'),
      env: childEnv,
      reportsRoot: context.reportsRoot,
    });
  } catch (error) {
    const diagnosticError = formatErrorForDiagnostics(error);
    console.error(diagnosticError);
    const processCleanup = {
      schemaVersion: 1,
      verified: false,
      retainedOriginalIdentitiesVerified: false,
      containmentEstablished: false,
      error: diagnosticError,
      checkedAt: new Date().toISOString(),
    };
    writeSuiteFinalEvidence({ context, suite, exitCode: null, signal: null, output: '', error, processCleanup });
    return Promise.resolve({ exitCode: null, signal: null, error, output: '', processCleanup });
  }
  const { child, containmentReceiptPath } = launch;

  let output = '';
  let timedOut = false;
  let settled = false;
  let forceKillTimeout;
  let parentSignal;
  const requestContainmentTermination = () => {
    terminateContainmentHost(child, 'SIGTERM');
    clearTimeout(forceKillTimeout);
    const forceKillDelayMs = process.platform === 'linux' ? 12_000 : 5000;
    forceKillTimeout = setTimeout(() => {
      if (!settled) {
        terminateContainmentHost(child, 'SIGKILL');
      }
    }, forceKillDelayMs).unref();
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    requestContainmentTermination();
  }, timeoutMs).unref();

  const forwardSignal = (signal) => {
    if (settled) {
      return;
    }
    parentSignal = signal;
    appendOutput(`\n[batch] Parent received ${signal}; terminating suite process tree.\n`);
    requestContainmentTermination();
  };
  process.once('SIGINT', forwardSignal);
  process.once('SIGTERM', forwardSignal);

  const appendOutput = (text) => {
    output += text;
    if (output.length > 2 * 1024 * 1024) {
      output = output.slice(-2 * 1024 * 1024);
    }
  };
  const stdoutPrefixer = createLinePrefixer(`[${suite.id}] `, (text) => process.stdout.write(text));
  const stderrPrefixer = createLinePrefixer(`[${suite.id}] `, (text) => process.stderr.write(text));

  child.stdout.on('data', (data) => {
    const text = data.toString();
    appendOutput(text);
    stdoutPrefixer.push(text);
  });
  child.stderr.on('data', (data) => {
    const text = data.toString();
    appendOutput(text);
    stderrPrefixer.push(text);
  });

  return new Promise((resolve) => {
    child.on('error', (error) => {
      stdoutPrefixer.flush();
      stderrPrefixer.flush();
      clearTimeout(timeout);
      clearTimeout(forceKillTimeout);
      settled = true;
      process.off('SIGINT', forwardSignal);
      process.off('SIGTERM', forwardSignal);
      fs.rmSync(containmentReceiptPath, { force: true });
      const processCleanup = { verified: false, error: error.message };
      writeSuiteFinalEvidence({
        context,
        suite,
        exitCode: null,
        signal: null,
        output,
        error,
        processCleanup,
      });
      resolve({ exitCode: null, signal: null, error, output, processCleanup });
    });
    child.on('close', async (exitCode, signal) => {
      if (settled) {
        return;
      }
      clearTimeout(timeout);
      clearTimeout(forceKillTimeout);
      settled = true;
      stdoutPrefixer.flush();
      stderrPrefixer.flush();
      process.off('SIGINT', forwardSignal);
      process.off('SIGTERM', forwardSignal);
      const processCleanup = readContainmentReceipt(containmentReceiptPath, exitCode, signal, undefined, launch.lifecycleLaunch.env);
      finalizeContainedStagedDotnetVerification(processCleanup, launch.lifecycleLaunch.env);
      bindContainedStagedDotnetVerification(processCleanup, launch.lifecycleLaunch);
      launch.lifecycleLaunch.closed = true;
      const evidence = produceContainedLifecycleEvidence(processCleanup, launch.lifecycleLaunch);
      if (evidence) {
        processCleanup.lifecycleAcceptance = evaluateLifecycleAcceptance(processCleanup, evidence);
        launch.lifecycleLaunch.requiresStartup = processCleanup.lifecycleAcceptance.product === 'pending-startup';
      }
      await verifySubsequentLifecycleStartup(processCleanup, {
        env: childEnv,
        ...(lifecycleVerificationRun ? { run: lifecycleVerificationRun } : {}),
      });
      reportOwnedProcessClosure(processCleanup);
      fs.rmSync(containmentReceiptPath, { force: true });
      const reportedExitCode = isProcessCleanupAccepted(processCleanup) ? processCleanup.rootExitCode : exitCode;
      const reportedSignal = isProcessCleanupAccepted(processCleanup) ? processCleanup.rootSignal : signal;
      let error = timedOut
        ? new Error(`suite timed out after ${timeoutMs}ms`)
        : !isProcessCleanupAccepted(processCleanup) && processCleanup.error
          ? new Error(processCleanup.error)
          : undefined;
      if (
        suite.id === 'workspaceArtifactRegeneration' &&
        isProcessCleanupAccepted(processCleanup) &&
        reportedExitCode === 0 &&
        !reportedSignal &&
        !error
      ) {
        try {
          await finalizeOuterRegenerationStageEvidence(context);
          context.regenerationStageEvidenceVerified = true;
        } catch (stagingError) {
          error = stagingError;
          console.error(`[workspace-regeneration] Outer family staging failed: ${formatErrorForDiagnostics(stagingError)}`);
        }
      }
      writeSuiteFinalEvidence({
        context,
        suite,
        exitCode: reportedExitCode,
        signal: reportedSignal,
        output,
        error,
        processCleanup,
      });
      if (parentSignal) {
        process.exit(1);
      } else {
        resolve({ exitCode: reportedExitCode, signal: reportedSignal, output, error, processCleanup });
      }
    });
  });
}

function createLinePrefixer(prefix, write) {
  let pending = '';
  return Object.freeze({
    push(value) {
      pending += String(value ?? '');
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline + 1);
        pending = pending.slice(newline + 1);
        write(`${prefix}${line}`);
      }
    },
    flush() {
      if (pending) {
        write(`${prefix}${pending}`);
        pending = '';
      }
    },
  });
}

function getContainmentHost() {
  if (!['linux', 'win32'].includes(process.platform)) {
    throw new Error(`Unsupported suite containment platform: ${process.platform}`);
  }
  const extension = process.platform === 'win32' ? 'cs' : 'c';
  const sourcePath = path.join(__dirname, `e2e-cli-containment-host.${extension}`);
  const source = fs.readFileSync(sourcePath);
  const sourceHash = createHash('sha256').update(source).digest('hex');
  const buildRoot = path.join(__dirname, '..', '.vscode-test', 'containment-hosts', sourceHash);
  const hostPath = path.join(buildRoot, process.platform === 'win32' ? 'e2e-cli-containment-host.exe' : 'e2e-cli-containment-host');
  if (fs.existsSync(hostPath)) {
    return hostPath;
  }
  fs.mkdirSync(buildRoot, { recursive: true });
  if (process.platform === 'win32') {
    const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Add-Type -Path ${quote(sourcePath)} -OutputAssembly ${quote(hostPath)} -OutputType ConsoleApplication`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }
    );
  } else {
    execFileSync(process.env.CC || 'cc', ['-O2', '-Wall', '-Wextra', sourcePath, '-o', hostPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    fs.chmodSync(hostPath, 0o755);
  }
  if (!fs.existsSync(hostPath)) {
    throw new Error(`Suite containment host was not created: ${hostPath}`);
  }
  return hostPath;
}

function spawnContainedSuiteProcess({
  childArgs,
  cwd,
  env,
  reportsRoot,
  executable = process.execPath,
  lifecycleLaunchArgs = [],
  lifecycleVerificationOnly = false,
}) {
  const isolatedEnv = { ...env, ...compilerIsolationEnvironment };
  require('./vscode-lifecycle-producer').assertLaunchProfile(isolatedEnv, childArgs);
  const hostPath = getContainmentHost();
  const containmentReceiptPath = path.join(reportsRoot, `.containment-${process.pid}-${randomUUID()}.json`);
  fs.mkdirSync(path.dirname(containmentReceiptPath), { recursive: true });
  const lifecycleLaunch = prepareLifecycleLaunch(reportsRoot, isolatedEnv, {
    launchArgs: lifecycleLaunchArgs,
    verificationOnly: lifecycleVerificationOnly,
  });
  const child = spawn(hostPath, [containmentReceiptPath, executable, ...childArgs], {
    env: lifecycleLaunch.environment,
    cwd,
  });
  const trace = createDiagnosticProducer({
    producer: 'native-containment-launch',
    binding: { ...diagnosticBinding(isolatedEnv), nativeInvocation: lifecycleLaunch.invocation },
    sink: (line) => console.log(`[e2e-operation] ${line.trim()}`),
  });
  const span = trace.start('native-invocation', { argvCount: childArgs.length, pid: child.pid });
  child.once('spawn', () => trace.emit('native-launch', 'end', { state: { pid: child.pid } }));
  child.once('error', (error) => span.fail(error));
  child.once('exit', (exitCode, signal) => span.end({ exitCode, signal }));
  child.once('close', (exitCode, signal) => {
    relayObserverDiagnostics(lifecycleLaunch.directory, trace);
    try {
      if (fs.statSync(containmentReceiptPath).size > 1048576) return;
      const receipt = JSON.parse(fs.readFileSync(containmentReceiptPath, 'utf8'));
      trace.emit('native-original-closure-receipt', 'end', {
        state: {
          observed: receipt.retainedOriginalIdentitiesVerified === true,
          released: receipt.containmentEmpty === true,
          exitCode,
          signal,
        },
      });
      trace.emit('native-owner-recovery-receipt', 'end', {
        state: { observed: receipt.forcedTerminationAttempted === true, released: receipt.forcedTerminationSucceeded === true },
      });
      trace.summary('unknown', exitCode === 0 && signal === null ? 'unknown' : 'failed');
    } catch (error) {
      trace.emit('native-closure-diagnostic-unavailable', 'failure', { error });
    }
  });
  return { child, containmentReceiptPath, lifecycleLaunch, diagnosticTrace: trace };
}

function spawnContainedProcess(executable, args, options, { produce = produceLifecycleEvidence } = {}) {
  const evidenceRoot = path.join(getLifecycleArtifactDir('process-closure'), 'launches');
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const { child, containmentReceiptPath, lifecycleLaunch } = spawnContainedSuiteProcess({
    executable,
    childArgs: args,
    env: options.env,
    cwd: options.cwd,
    reportsRoot: evidenceRoot,
    lifecycleLaunchArgs: options.bindLifecycleLaunchArgs === true ? args : [],
    lifecycleVerificationOnly: options.lifecycleVerificationOnly === true,
  });
  return {
    child,
    diagnosticDirectory: lifecycleLaunch.directory,
    diagnosticInvocation: lifecycleLaunch.invocation,
    verifyStartup(closure) {
      return verifySubsequentLifecycleStartup(closure, { env: lifecycleLaunch.env });
    },
    readClosure(code, signal) {
      const closure = readContainmentReceipt(containmentReceiptPath, code, signal, undefined, lifecycleLaunch.env);
      finalizeContainedStagedDotnetVerification(closure, lifecycleLaunch.env);
      bindContainedStagedDotnetVerification(closure, lifecycleLaunch);
      lifecycleLaunch.closed = true;
      const evidence = produceContainedLifecycleEvidence(closure, lifecycleLaunch, produce);
      if (evidence) {
        closure.lifecycleAcceptance = evaluateLifecycleAcceptance(closure, evidence);
        lifecycleLaunch.requiresStartup =
          lifecycleLaunch.verificationOnly !== true && closure.lifecycleAcceptance.product === 'pending-startup';
      }
      reportOwnedProcessClosure(closure);
      fs.writeFileSync(path.join(evidenceRoot, `${randomUUID()}.json`), `${JSON.stringify(closure, null, 2)}\n`);
      fs.rmSync(containmentReceiptPath, { force: true });
      return closure;
    },
  };
}

function notifyLifecycleEvidenceRoute(options, launch) {
  if (typeof options.onLifecycleEvidenceRoute !== 'function') {
    return undefined;
  }
  try {
    options.onLifecycleEvidenceRoute(
      Object.freeze({
        directory: launch.diagnosticDirectory,
        invocation: launch.diagnosticInvocation,
      })
    );
    return undefined;
  } catch (error) {
    return error;
  }
}

function finalizeContainedStagedDotnetVerification(closure, env, dependencies = stagedDotnet) {
  if (env.LA_E2E_REQUIRE_STAGED_DOTNET !== '1') {
    return closure;
  }

  try {
    const admission = dependencies.verifyStagedDotnetSdk(env.LA_E2E_RUNTIME_DEPS_ROOT || env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, {
      full: true,
      force: true,
    });
    closure.stagedDotnetFinalVerification = {
      verified: true,
      admissionPath: admission.admissionPath,
      stagedRoot: admission.stagedRoot,
      binaryPath: admission.binaryPath,
      version: admission.defaultVersion,
      requiredSdkVersions: admission.requiredSdkVersions,
      inventorySha256: admission.inventorySha256,
      receiptSha256: admission.receiptSha256,
      finalVerificationDurationMs: admission.finalVerificationDurationMs,
      owner: 'native-containment-producer',
    };
  } catch (error) {
    const message = `Staged .NET SDK final verification failed after contained host closure: ${
      error instanceof Error ? error.message : String(error)
    }`;
    closure.stagedDotnetFinalVerification = {
      verified: false,
      owner: 'native-containment-producer',
      error: message,
    };
    closure.verified = false;
    closure.infrastructureCleanupVerified = false;
    closure.error = [closure.error, message].filter(Boolean).join('; ');
  }
  return closure;
}

function bindContainedStagedDotnetVerification(closure, lifecycleLaunch) {
  if (lifecycleLaunch.env.LA_E2E_REQUIRE_STAGED_DOTNET !== '1' || closure.stagedDotnetFinalVerification?.verified !== true) {
    return closure;
  }

  try {
    const nativeAdmission = closure.nativeStagedDotnetAdmission;
    assert.equal(
      nativeAdmission?.inventorySha256,
      closure.stagedDotnetFinalVerification.inventorySha256,
      'Native containment staged .NET inventory digest differs from final scan'
    );
    assert.equal(
      nativeAdmission?.receiptSha256,
      closure.stagedDotnetFinalVerification.receiptSha256,
      'Native containment staged .NET receipt digest differs from final scan'
    );
  } catch (error) {
    const message = `Staged .NET SDK final verification is not bound to native containment launch admission: ${
      error instanceof Error ? error.message : String(error)
    }`;
    closure.stagedDotnetFinalVerification = {
      ...closure.stagedDotnetFinalVerification,
      verified: false,
      error: message,
    };
    delete closure.lifecycleEvidence;
    delete closure.lifecycleAcceptance;
    closure.verified = false;
    closure.infrastructureCleanupVerified = false;
    closure.error = [closure.error, message].filter(Boolean).join('; ');
  }
  return closure;
}

function produceContainedLifecycleEvidence(closure, lifecycleLaunch, produce = produceLifecycleEvidence) {
  if (closure.lifecycleEvidenceProductionAttempted === true) {
    if (
      closure.lifecycleEvidence === undefined &&
      !(typeof closure.lifecycleProducerError === 'string' && closure.lifecycleProducerError.trim())
    ) {
      closure.lifecycleProducerError = 'Lifecycle evidence production completed without evidence';
    }
    return closure.lifecycleEvidence;
  }
  closure.lifecycleEvidenceProductionAttempted = true;
  const evidence = produce(closure, lifecycleLaunch);
  if (evidence) {
    closure.lifecycleEvidence = evidence;
    closure.lifecycleAcceptance = evaluateLifecycleAcceptance(closure, evidence);
    lifecycleLaunch.requiresStartup = closure.lifecycleAcceptance.product === 'pending-startup';
  } else if (!(typeof closure.lifecycleProducerError === 'string' && closure.lifecycleProducerError.trim())) {
    closure.lifecycleProducerError = 'Lifecycle evidence production completed without evidence';
  }
  return evidence;
}

function reportOwnedProcessClosure(closure) {
  if (!closure.verified) {
    console.error(
      `[owned-process-closure] ${JSON.stringify({
        mechanism: closure.mechanism,
        rootExitCode: closure.rootExitCode,
        verified: false,
        infrastructureCleanupVerified: closure.infrastructureCleanupVerified,
        lifecycleAcceptance: closure.lifecycleAcceptance,
        forcedTerminationAttempted: closure.forcedTerminationAttempted,
        forcedTerminationSucceeded: closure.forcedTerminationSucceeded,
        postTerminationActiveProcessCount: closure.postTerminationActiveProcessCount,
        activeContainedProcesses: closure.activeContainedProcesses,
        activeContainedProcessesTruncated: closure.activeContainedProcessesTruncated,
        lifecycleProducerError: closure.lifecycleProducerError,
        error: closure.error,
      })}`
    );
  }
}

function readContainmentReceipt(receiptPath, hostExitCode, hostSignal, lifecycleEvidence, metadataScope) {
  const expectedMechanism = process.platform === 'win32' ? 'windows-job-object' : process.platform === 'linux' ? 'linux-subreaper' : '';
  try {
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    const escapedDescendants = Array.isArray(receipt.escapedDescendants) ? receipt.escapedDescendants : [];
    const processDiagnostics = sanitizeContainedProcessDiagnostics(receipt.activeContainedProcesses, metadataScope);
    const processParents = sanitizeContainedProcessParents(receipt.activeContainedProcessParents, metadataScope);
    if (receipt.ownershipComplete === false) processDiagnostics.valid = false;
    const requiresStagedDotnet = metadataScope?.LA_E2E_REQUIRE_STAGED_DOTNET === '1';
    const nativeStagedDotnetAdmission =
      receipt.stagedDotnetAdmission &&
      typeof receipt.stagedDotnetAdmission === 'object' &&
      /^[a-f0-9]{64}$/.test(receipt.stagedDotnetAdmission.inventorySha256) &&
      /^[a-f0-9]{64}$/.test(receipt.stagedDotnetAdmission.receiptSha256)
        ? {
            inventorySha256: receipt.stagedDotnetAdmission.inventorySha256,
            receiptSha256: receipt.stagedDotnetAdmission.receiptSha256,
          }
        : undefined;
    const nativeStagedDotnetBound =
      !requiresStagedDotnet ||
      Boolean(
        nativeStagedDotnetAdmission &&
          nativeStagedDotnetAdmission.inventorySha256 === metadataScope.LA_E2E_STAGED_DOTNET_INVENTORY_SHA256 &&
          nativeStagedDotnetAdmission.receiptSha256 === metadataScope.LA_E2E_STAGED_DOTNET_RECEIPT_SHA256
      );
    const rootSignalNumber = receipt.rootSignal === null ? null : signalNumber(receipt.rootSignal);
    const expectedHostExitCode =
      receipt.forcedTerminationAttempted === true
        ? 125
        : rootSignalNumber === null
          ? receipt.rootExitCode
          : rootSignalNumber
            ? 128 + rootSignalNumber
            : undefined;
    const hostOutcomeMatches = Number.isInteger(expectedHostExitCode) && hostSignal === null && hostExitCode === expectedHostExitCode;
    const receiptShapeValid =
      receipt.schemaVersion === 1 &&
      receipt.mechanism === expectedMechanism &&
      receipt.containmentEstablished === true &&
      receipt.ownershipComplete === true &&
      Number.isSafeInteger(receipt.rootPid) &&
      receipt.rootPid > 0 &&
      Number.isInteger(receipt.rootExitCode) &&
      Array.isArray(receipt.escapedDescendants) &&
      Array.isArray(receipt.activeContainedProcesses) &&
      (receipt.activeContainedProcessCount === 0 ||
        (Array.isArray(receipt.activeContainedProcessParents) &&
          processParents.valid &&
          processParents.relations.length === processDiagnostics.processes.length)) &&
      nativeStagedDotnetBound &&
      (receipt.rootSignal === null || Number.isInteger(rootSignalNumber));
    const containmentEmpty =
      receipt.containmentEmpty === true &&
      receipt.retainedOriginalIdentitiesVerified === true &&
      receipt.forcedTerminationAttempted !== true &&
      escapedDescendants.length === 0 &&
      receipt.activeContainedProcessCount === 0 &&
      processDiagnostics.valid &&
      processDiagnostics.processes.length === 0 &&
      receipt.activeContainedProcessesTruncated !== true;
    const verified = receiptShapeValid && containmentEmpty && hostOutcomeMatches;
    const verificationError = !receiptShapeValid
      ? 'Suite ownership containment receipt was malformed'
      : !containmentEmpty
        ? 'Suite ownership containment was not empty after the wrapper root closed'
        : `Suite containment receipt did not match host outcome: host=${hostExitCode ?? hostSignal}, receipt=${expectedHostExitCode}`;
    const closure = {
      schemaVersion: receipt.schemaVersion,
      mechanism: receipt.mechanism,
      containmentEstablished: receipt.containmentEstablished,
      ...(receipt.ownershipComplete !== undefined ? { ownershipComplete: receipt.ownershipComplete } : {}),
      rootPid: receipt.rootPid,
      rootExitCode: receipt.rootExitCode,
      rootSignal: receipt.rootSignal,
      containmentEmpty: receipt.containmentEmpty,
      escapedDescendants,
      activeContainedProcessCount: receipt.activeContainedProcessCount,
      activeContainedProcesses: processDiagnostics.processes,
      activeContainedProcessesDiagnosticsValid: processDiagnostics.valid,
      activeContainedProcessesTruncated: receipt.activeContainedProcessesTruncated === true,
      activeContainedProcessParents: processParents.relations,
      activeContainedProcessParentsDiagnosticsValid: processParents.valid,
      nativeStagedDotnetAdmission,
      nativeContainmentReceipt: receiptPath,
      metadataCapturedAtUtc:
        typeof receipt.metadataCapturedAtUtc === 'string' && receipt.metadataCapturedAtUtc.length <= 64
          ? receipt.metadataCapturedAtUtc
          : undefined,
      forcedTerminationAttempted: receipt.forcedTerminationAttempted === true,
      forcedTerminationSucceeded: receipt.forcedTerminationSucceeded === true,
      forcedTerminationError: Number.isInteger(receipt.forcedTerminationError) ? receipt.forcedTerminationError : undefined,
      postTerminationActiveProcessCount: Number.isInteger(receipt.postTerminationActiveProcessCount)
        ? receipt.postTerminationActiveProcessCount
        : undefined,
      verified,
      retainedOriginalIdentitiesVerified: verified,
      // Ordinary original closure and recovery are deliberately different facts.
      // A host's sticky pre-recovery failure MUST NOT be rewritten to "clean".
      receiptValidated: receiptShapeValid,
      hostOutcomeMatches,
      infrastructureCleanupVerified:
        receiptShapeValid &&
        hostOutcomeMatches &&
        (escapedDescendants.length === 0 || expectedMechanism === 'linux-subreaper') &&
        (containmentEmpty ||
          (receipt.forcedTerminationAttempted === true &&
            receipt.forcedTerminationSucceeded === true &&
            receipt.postTerminationActiveProcessCount === 0)),
      checkedAt: new Date().toISOString(),
      nativeHostExitCode: hostExitCode,
      nativeHostSignal: hostSignal,
      ...(verified ? {} : { error: verificationError }),
    };
    if (lifecycleEvidence !== undefined) {
      closure.lifecycleEvidence = lifecycleEvidence;
    }
    closure.lifecycleAcceptance = evaluateLifecycleAcceptance(closure, lifecycleEvidence);
    return closure;
  } catch (error) {
    return {
      schemaVersion: 1,
      verified: false,
      retainedOriginalIdentitiesVerified: false,
      containmentEstablished: false,
      infrastructureCleanupVerified: false,
      lifecycleAcceptance: {
        schemaVersion: 1,
        product: 'blocked',
        infrastructure: 'failed',
        recovered: false,
        accepted: false,
        reason: 'containment-receipt-unavailable',
      },
      error: `Suite ownership containment receipt unavailable: ${error instanceof Error ? error.message : String(error)}`,
      checkedAt: new Date().toISOString(),
    };
  }
}

function sanitizeContainedProcessParents(value, metadataScope = {}, nativePlatform = process.platform) {
  if (value === undefined) {
    return { relations: [], valid: true };
  }
  if (!Array.isArray(value) || value.length > 32) {
    return { relations: [], valid: false };
  }
  const relations = [];
  let valid = true;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || !Number.isSafeInteger(entry.pid) || entry.pid <= 0 || typeof entry.ambiguous !== 'boolean') {
      valid = false;
      continue;
    }
    if (entry.parent === null) {
      relations.push({ pid: entry.pid, parent: null, ambiguous: entry.ambiguous });
      continue;
    }
    const sanitized = sanitizeContainedProcessDiagnostics([entry.parent], metadataScope, nativePlatform);
    const windowsHistoricalValid =
      nativePlatform !== 'win32' ||
      (/^[0-9]{1,24}$/.test(entry.parent.historicalExitTimeTicks) &&
        entry.parent.exitProof?.source === 'GetProcessTimes' &&
        entry.parent.exitProof.exitTimeTicks === entry.parent.historicalExitTimeTicks &&
        BigInt(entry.parent.historicalExitTimeTicks) > BigInt(entry.parent.startTimeTicks));
    const linuxHistoricalValid = nativePlatform !== 'linux' || entry.parent.exitProof?.source === 'pidfd-readable';
    if (
      !sanitized.valid ||
      sanitized.processes.length !== 1 ||
      entry.parent.historicalRecord !== true ||
      !windowsHistoricalValid ||
      !linuxHistoricalValid
    ) {
      valid = false;
      continue;
    }
    relations.push({
      pid: entry.pid,
      ambiguous: entry.ambiguous,
      parent: {
        ...sanitized.processes[0],
        historicalRecord: true,
        ...(nativePlatform === 'win32' ? { historicalExitTimeTicks: entry.parent.historicalExitTimeTicks } : {}),
        exitProof: { ...entry.parent.exitProof },
      },
    });
  }
  return { relations, valid };
}

function sanitizeContainedProcessDiagnostics(value, metadataScope = {}, nativePlatform = process.platform) {
  const safeOwnershipPath = (file) => {
    const pathApi = nativePlatform === 'linux' ? path.posix : path;
    if (typeof file !== 'string' || file.length > 32768 || !pathApi.isAbsolute(file)) return false;
    if (
      nativePlatform === 'linux' &&
      (file.includes('\\') ||
        /%[0-9a-f]{2}/i.test(file) ||
        /\/{2,}/.test(file) ||
        file.split('/').some((segment) => segment === '.' || segment === '..') ||
        path.posix.normalize(file) !== file)
    ) {
      return false;
    }
    const roots = [
      metadataScope.LA_E2E_CLI_EXTENSIONS_DIR,
      metadataScope.LA_E2E_RUNTIME_DEPS_ROOT,
      nativePlatform === 'win32' ? metadataScope.SystemRoot || process.env.SystemRoot : undefined,
      nativePlatform === 'win32' ? metadataScope.ProgramFiles || process.env.ProgramFiles : undefined,
    ].filter((root) => typeof root === 'string' && pathApi.isAbsolute(root));
    return roots.some((root) => {
      const relative = pathApi.relative(pathApi.normalize(root), file);
      return relative && relative !== '..' && !relative.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(relative);
    });
  };
  if (value === undefined) {
    return { processes: [], valid: true };
  }
  if (!Array.isArray(value) || value.length > 32) {
    return { processes: [], valid: false };
  }
  const allowedStatuses = new Set([
    'captured',
    'identity-only',
    'exited-before-inspection',
    'exited',
    'membership-query-failed',
    'not-in-job',
    'not-in-containment',
    'inspection-failed',
    'identity-changed',
    'identity-provisional',
  ]);
  const safeMarkerPattern = /^(?:--type|--utility-sub-type)=[A-Za-z0-9._-]{1,128}$/;
  const safeModulePattern = /^[^\\/:*?"<>|]{1,128}\.(?:c?js|mjs|dll|exe|ps1)$/i;
  const processes = [];
  let valid = true;
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !Number.isSafeInteger(entry.pid) ||
      entry.pid <= 0 ||
      typeof entry.metadataStatus !== 'string' ||
      !allowedStatuses.has(entry.metadataStatus)
    ) {
      valid = false;
      continue;
    }
    const process = { pid: entry.pid, metadataStatus: entry.metadataStatus };
    if (entry.metadataStatus === 'exited') {
      if (
        nativePlatform !== 'win32' ||
        !require('./vscode-lifecycle-identity').validOriginalIdentity(entry, nativePlatform) ||
        entry.exitProof?.source !== 'GetProcessTimes' ||
        !/^[0-9]{1,24}$/.test(entry.exitProof.exitTimeTicks) ||
        BigInt(entry.exitProof.exitTimeTicks) <= BigInt(entry.startTimeTicks)
      ) {
        valid = false;
        continue;
      }
      process.exitProof = { ...entry.exitProof };
    }
    if (Number.isSafeInteger(entry.parentPid) && entry.parentPid > 0) {
      process.parentPid = entry.parentPid;
    }
    if (typeof entry.imageName === 'string' && entry.imageName.length <= 128 && path.basename(entry.imageName) === entry.imageName) {
      process.imageName = entry.imageName;
    }
    if (typeof entry.createdAtUtc === 'string' && entry.createdAtUtc.length <= 64 && Number.isFinite(Date.parse(entry.createdAtUtc))) {
      process.createdAtUtc = entry.createdAtUtc;
    }
    if (typeof entry.startTimeTicks === 'string' && /^[0-9]{1,24}$/.test(entry.startTimeTicks)) {
      process.startTimeTicks = entry.startTimeTicks;
    }
    if (entry.identity !== undefined) {
      const { validOriginalIdentity } = require('./vscode-lifecycle-identity');
      if (!validOriginalIdentity(entry, nativePlatform)) {
        valid = false;
        continue;
      }
      process.identity =
        nativePlatform === 'linux'
          ? {
              platform: 'linux',
              kind: 'linux-proc-start',
              startTimeTicks: entry.identity.startTimeTicks,
              bootId: entry.identity.bootId,
              clockTicksPerSecond: entry.identity.clockTicksPerSecond,
            }
          : { platform: 'win32', kind: 'windows-filetime', startTimeTicks: entry.identity.startTimeTicks };
    } else if (nativePlatform === 'linux' && entry.metadataStatus === 'captured') {
      valid = false;
      continue;
    }
    if (safeOwnershipPath(entry.executablePath)) {
      process.executablePath = entry.executablePath;
    }
    if (Number.isSafeInteger(entry.sessionId) && entry.sessionId >= 0) {
      process.sessionId = entry.sessionId;
    }
    if (Number.isInteger(entry.win32Error) && entry.win32Error >= 0) {
      process.win32Error = entry.win32Error;
    }
    if (entry.metadataStatus === 'captured') {
      const summary = entry.commandSummary;
      const sanitizedArgv0Path = safeOwnershipPath(summary?.argv0Path) ? summary.argv0Path : '';
      const powerShellShape = summary?.powerShellShape;
      if (
        !summary ||
        typeof summary !== 'object' ||
        !Number.isInteger(summary.argumentCount) ||
        summary.argumentCount < 0 ||
        !Array.isArray(summary.safeMarkers) ||
        summary.safeMarkers.length > 16 ||
        !summary.safeMarkers.every(
          (marker) =>
            marker === '--ms-enable-electron-run-as-node' ||
            marker === '--stateless-variables-lifecycle' ||
            marker === '--extensionDevelopmentPath' ||
            (typeof marker === 'string' && safeMarkerPattern.test(marker))
        ) ||
        !Array.isArray(summary.scriptOrModuleBasenames) ||
        summary.scriptOrModuleBasenames.length > 16 ||
        !summary.scriptOrModuleBasenames.every((basename) => typeof basename === 'string' && safeModulePattern.test(basename)) ||
        (summary.installerScript !== undefined &&
          !['logicapps-dotnet-sdk', 'dotnet-install', 'none', 'ambiguous'].includes(summary.installerScript)) ||
        (summary.scriptPaths !== undefined &&
          (!Array.isArray(summary.scriptPaths) ||
            summary.scriptPaths.length > 4 ||
            !summary.scriptPaths.every((file) => safeOwnershipPath(file)))) ||
        (powerShellShape !== undefined &&
          (!powerShellShape ||
            typeof powerShellShape !== 'object' ||
            !['file', 'command', 'encoded-command', 'encoded-arguments', 'conflicting', 'none'].includes(powerShellShape.mode) ||
            typeof powerShellShape.noProfile !== 'boolean' ||
            typeof powerShellShape.nonInteractive !== 'boolean' ||
            typeof powerShellShape.noExit !== 'boolean' ||
            typeof powerShellShape.forbiddenMode !== 'boolean' ||
            !['bypass', 'other', 'missing', 'duplicate'].includes(powerShellShape.executionPolicyState) ||
            !['logicapps-dotnet-sdk', 'dotnet-install', 'none', 'ambiguous'].includes(powerShellShape.installerScript))) ||
        typeof summary.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(summary.sha256) ||
        typeof summary.argv0Path !== 'string' ||
        (nativePlatform !== 'linux' && summary.argv0Path !== '' && !safeOwnershipPath(summary.argv0Path)) ||
        (nativePlatform === 'linux' && summary.hashEncoding !== 'linux-proc-cmdline-nul-bytes')
      ) {
        valid = false;
        continue;
      }
      process.commandSummary = {
        argumentCount: summary.argumentCount,
        safeMarkers: [...summary.safeMarkers],
        scriptOrModuleBasenames: [...summary.scriptOrModuleBasenames],
        ...(summary.installerScript ? { installerScript: summary.installerScript } : {}),
        ...(Array.isArray(summary.scriptPaths) ? { scriptPaths: [...summary.scriptPaths] } : {}),
        ...(powerShellShape
          ? {
              powerShellShape: {
                mode: powerShellShape.mode,
                noProfile: powerShellShape.noProfile,
                nonInteractive: powerShellShape.nonInteractive,
                noExit: powerShellShape.noExit,
                executionPolicyState: powerShellShape.executionPolicyState,
                forbiddenMode: powerShellShape.forbiddenMode,
                installerScript: powerShellShape.installerScript,
              },
            }
          : {}),
        argv0Path: sanitizedArgv0Path,
        sha256: summary.sha256,
        ...(nativePlatform === 'linux' && summary.hashEncoding === 'linux-proc-cmdline-nul-bytes'
          ? { hashEncoding: summary.hashEncoding }
          : {}),
        ...(Array.isArray(summary.payloadPaths) && summary.payloadPaths.length <= 16
          ? { payloadPaths: summary.payloadPaths.filter(safeOwnershipPath) }
          : {}),
      };
    }
    processes.push(process);
  }
  return { processes, valid };
}

function signalNumber(signal) {
  const signals = {
    SIGHUP: 1,
    SIGABRT: 6,
    SIGINT: 2,
    SIGKILL: 9,
    SIGSEGV: 11,
    SIGTERM: 15,
    SIGTRAP: 5,
  };
  return signals[signal];
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return undefined;
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function writeSuiteFinalEvidence({ context, suite, exitCode, signal, error, processCleanup, phaseResults: suppliedPhases }) {
  const originalProcessClosureVerified = processCleanup.retainedOriginalIdentitiesVerified === true;
  const processClosureProof = originalProcessClosureVerified ? 'retained-original-identities' : 'original-identities-unverified';
  const readJournal = () => {
    if (suppliedPhases) {
      return { phases: suppliedPhases, error: '' };
    }
    try {
      return { phases: readJsonLinesIfExists(context.phaseResultsPath), error: '' };
    } catch (journalError) {
      if (!context.directFamily) {
        throw journalError;
      }
      return { phases: [], error: 'Invalid direct family phase journal' };
    }
  };
  const journal = readJournal();
  const phaseResults = journal.phases;
  const observedPhaseIds = phaseResults.map((phase) => phase.phaseId).filter(Boolean);
  const expectedPhaseIds = context.expectedPhaseIds ?? [];
  const missingPhaseIds = expectedPhaseIds.filter((phaseId) => !observedPhaseIds.includes(phaseId));
  const unexpectedPhaseIds = observedPhaseIds.filter((phaseId) => !expectedPhaseIds.includes(phaseId));
  const duplicatePhaseIds = getDuplicateValues(observedPhaseIds);
  const blockedPhaseIds = exitCode === 0 ? [] : missingPhaseIds;
  const phaseDiagnosticsErrors = phaseResults
    .map((phase) => phase.diagnosticsError)
    .filter((diagnosticsError) => typeof diagnosticsError === 'string' && diagnosticsError.trim());
  const phaseCleanupVerified = phaseResults.every(
    (phase) => phase.cleanupVerified === true && (!phase.processCleanup || isProcessCleanupAccepted(phase.processCleanup))
  );
  const phaseOrderVerified = observedPhaseIds.every((phaseId, index) => phaseId === expectedPhaseIds[index]);
  const phaseCompleteness =
    phaseOrderVerified &&
    unexpectedPhaseIds.length === 0 &&
    duplicatePhaseIds.length === 0 &&
    (missingPhaseIds.length === 0 || blockedPhaseIds.length > 0) &&
    phaseResults.length > 0;
  const lifecycleSucceeded =
    ![
      'msnWeatherLifecycle',
      'httpTimeoutLifecycle',
      'statelessVariablesLifecycle',
      'runAfterPersistenceLifecycle',
      'workspaceArtifactRegeneration',
      'workspaceMultiRoot',
    ].includes(suite.id) ||
    (exitCode === 0 &&
      (signal === null || signal === undefined) &&
      missingPhaseIds.length === 0 &&
      phaseResults.length === expectedPhaseIds.length &&
      phaseOrderVerified &&
      phaseResults.every(
        (phase) => phase.complete === true && phase.exitCode === 0 && (phase.signal === null || phase.signal === undefined)
      ));
  const statelessSucceeded =
    suite.id !== 'statelessVariablesLifecycle' || (exitCode === 0 && !signal && getDirectSuiteComplete(suite.id, phaseResults));
  const directSucceeded =
    !context.directFamily ||
    (exitCode === 0 &&
      !signal &&
      context.transientCleanupVerified === true &&
      observedPhaseIds.length === expectedPhaseIds.length &&
      observedPhaseIds.every((phaseId, index) => phaseId === expectedPhaseIds[index]) &&
      phaseResults.every((phase) => phase.complete === true && phase.exitCode === 0 && !phase.signal));
  const regenerationStagingVerified = suite.id !== 'workspaceArtifactRegeneration' || context.regenerationStageEvidenceVerified === true;
  const terminalComplete =
    phaseCompleteness &&
    phaseCleanupVerified &&
    isProcessCleanupAccepted(processCleanup) &&
    !error &&
    !journal.error &&
    phaseDiagnosticsErrors.length === 0 &&
    lifecycleSucceeded &&
    statelessSucceeded &&
    directSucceeded &&
    regenerationStagingVerified &&
    (!context.invocation || (context.provenanceVerified === true && context.ownedRootCleanup?.verified === true));
  const finalizedPhaseResults = terminalComplete ? phaseResults : phaseResults.map(clearOgfScenarios);
  const ogfScenarios = terminalComplete ? collectOgfScenarios(finalizedPhaseResults) : [];
  const cleanupLedger = {
    originalProcessClosureVerified,
    processClosureProof,
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    suiteId: suite.id,
    expectedPhaseIds,
    observedPhaseIds,
    missingPhaseIds,
    unexpectedPhaseIds,
    duplicatePhaseIds,
    blockedPhaseIds,
    phaseCleanupVerified,
    processTreeVerified: processCleanup.verified === true,
    processAcceptanceVerified: isProcessCleanupAccepted(processCleanup),
    infrastructureCleanupVerified: processCleanup.infrastructureCleanupVerified === true,
    lifecycleAcceptance: evaluateLifecycleAcceptance(processCleanup, processCleanup.lifecycleEvidence),
    processCleanup,
    verified:
      phaseCompleteness &&
      phaseCleanupVerified &&
      isProcessCleanupAccepted(processCleanup) &&
      regenerationStagingVerified &&
      (!context.invocation || (context.provenanceVerified === true && context.ownedRootCleanup?.verified === true)) &&
      (!context.directFamily || directSucceeded),
    ...(context.directFamily ? { transientCleanupVerified: context.transientCleanupVerified === true } : {}),
    phases: finalizedPhaseResults,
    ...(context.invocation ? { invocation: context.invocation, ownedRootCleanup: context.ownedRootCleanup } : {}),
  };
  const terminalResult = {
    lifecycleAcceptance: evaluateLifecycleAcceptance(processCleanup, processCleanup.lifecycleEvidence),
    infrastructureCleanupVerified: processCleanup.infrastructureCleanupVerified === true,
    processCleanup,
    originalProcessClosureVerified,
    processClosureProof,
    suiteId: suite.id,
    ...(context.directFamily ? { label: suite.id, phaseJournalPath: context.phaseResultsPath } : {}),
    exitCode: context.directFamily && !terminalComplete ? 1 : exitCode,
    signal,
    cleanupVerified: cleanupLedger.verified,
    ...(suite.id === 'msnWeatherLifecycle'
      ? {
          lifecycleBodySucceeded:
            expectedPhaseIds.length === phaseResults.length &&
            expectedPhaseIds.every((phaseId, index) => phaseResults[index].phaseId === phaseId) &&
            phaseResults.every((phase) =>
              phase.phaseId === 'msnWeatherLifecycle:run'
                ? phase.bodyAssertionsPassed === true
                : phase.complete === true && phase.exitCode === 0 && !phase.signal
            ),
          filesystemCleanupVerified: phaseCleanupVerified && (!context.directFamily || context.transientCleanupVerified === true),
        }
      : {}),
    diagnosticsError: [error ? formatErrorForDiagnostics(error) : '', journal.error, ...phaseDiagnosticsErrors].filter(Boolean).join('\n'),
    expectedPhaseIds,
    observedPhaseIds,
    missingPhaseIds,
    unexpectedPhaseIds,
    duplicatePhaseIds,
    blockedPhaseIds,
    phaseCompleteness,
    complete: terminalComplete,
    ...(context.invocation
      ? { label: suite.id, invocation: context.invocation, provenanceVerified: context.provenanceVerified === true }
      : {}),
    ...([
      'msnWeatherLifecycle',
      'httpTimeoutLifecycle',
      'statelessVariablesLifecycle',
      'runAfterPersistenceLifecycle',
      'workspaceArtifactRegeneration',
      'workspaceMultiRoot',
    ].includes(suite.id) || context.directFamily
      ? {
          lifecycleFinalized: !context.directFamily || context.directFinalizationComplete === true,
          phaseResults: finalizedPhaseResults.map(projectTerminalPhase),
        }
      : {}),
    ...(ogfScenarios.length > 0 ? { ogfScenarios } : {}),
  };
  writeSuiteCleanupLedger({ LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: context.cleanupLedgerPath }, cleanupLedger);
  writeSuiteTerminalResult({ LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: context.terminalResultPath }, terminalResult);
  return terminalResult;
}

function getDuplicateValues(values) {
  const seen = new Set();
  const duplicates = new Set();
  for (const value of values) {
    if (seen.has(value)) {
      duplicates.add(value);
    }
    seen.add(value);
  }
  return [...duplicates];
}

function readJsonLinesIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return [];
  }
  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function terminateContainmentHost(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return false;
  }
  try {
    return child.kill(signal);
  } catch {
    return false;
  }
}

async function runCreateWorkspaceFull(visibleDelayMs) {
  for (const label of ['createWorkspaceBehavior', 'createWorkspaceCoreMatrix', 'createWorkspacePreviewMatrix', 'createWorkspaceCodeful']) {
    const labelArgs = ['--label', label];
    if (getCreateWorkspaceMatrixCaseLabels(labelArgs)) {
      await runCreateWorkspaceMatrixCases(labelArgs, visibleDelayMs);
    } else {
      await runVscodeTest(labelArgs, { visibleDelayMs });
    }
  }
}

async function runCreateWorkspaceMatrixCases(args, visibleDelayMs) {
  const caseLabels = getCreateWorkspaceMatrixCaseLabels(args);
  const startedAt = Date.now();

  for (const [index, caseLabel] of caseLabels.entries()) {
    await runVscodeTest(args, {
      visibleDelayMs,
      extraEnv: {
        LA_E2E_CLI_CREATE_WORKSPACE_CASE: caseLabel,
        ...(getLabelArg(args) === 'createWorkspaceCoreMatrix' && caseLabel === 'standard-stateful'
          ? { LA_E2E_CLI_REQUIRE_WORKSPACE_CANCEL: '1' }
          : {}),
        LA_E2E_CLI_USER_DATA_SUFFIX: `cw-${index + 1}-${Date.now().toString(36)}`,
      },
    });
  }

  console.log(`\n  ${caseLabels.length} passing (${formatDuration(Date.now() - startedAt)})`);
  return 0;
}

async function runAzureAuthWarmup(visibleDelayMs) {
  ensureMsnWeatherProfile();
  return await runVscodeTest(['--label', 'azureAuthWarmup'], {
    visibleDelayMs: visibleDelayMs ?? '10000',
    extraEnv: {
      LA_E2E_CLI_INCLUDE_AZURE_AUTH_WARMUP: '1',
      LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
    },
  });
}

async function runWorkspaceLifecycle(visibleDelayMs) {
  const lifecycleDir = getLifecycleArtifactDir('workspace-lifecycle');
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const manifest = [];
  const workspaceParent = createOwnedWorkspaceParent('workspace-lifecycle');

  for (const label of ['standard', 'custom-code', 'rules-engine']) {
    const manifestPath = path.join(lifecycleDir, `manifest-${label}-${Date.now()}.json`);
    await runVscodeTest(['--label', 'workspaceLifecycle'], {
      visibleDelayMs,
      extraEnv: {
        LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
        LA_E2E_CLI_INCLUDE_WORKSPACE_LIFECYCLE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `workspace-lifecycle-create-${sanitizeEnvSegment(label)}-${Date.now()}`,
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'create',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL: label,
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
      },
    });
    manifest.push(...JSON.parse(fs.readFileSync(manifestPath, 'utf-8')));
  }

  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw new Error('Workspace lifecycle setup did not write workspace entries');
  }

  for (const entry of manifest) {
    await runVscodeTest(['--label', 'workspaceLifecycle'], {
      visibleDelayMs,
      extraEnv: {
        LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
        LA_E2E_CLI_INCLUDE_WORKSPACE_LIFECYCLE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `workspace-lifecycle-${sanitizeEnvSegment(entry.label)}-${Date.now()}`,
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'run',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
        LA_E2E_CLI_STARTUP_RESOURCE: entry.appDir,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
      },
    });
  }

  await cleanupOwnedWorkspaceParent(workspaceParent, 'workspace lifecycle');
}

async function runWorkspaceArtifactRegeneration({ run = runVscodeTest, waitForRuntime = waitForFuncCoreToolsAtDependencyRoot } = {}) {
  beginDirectRegenerationEvidence();
  const runtimeDependenciesRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
  assert.ok(runtimeDependenciesRoot, 'Workspace artifact regeneration requires the direct family runtime dependency root');
  fs.mkdirSync(runtimeDependenciesRoot, { recursive: true });
  const runtimeCold = managedRuntimeDependenciesAreCold(runtimeDependenciesRoot);
  const { windowsColdRuntimeDependencyBootstrapTimeoutMs } = require('../out/test/e2e/runtimeDependencyBootstrapTimeout');
  const preparationRoot = getLifecycleArtifactDir('workspace-artifact-regeneration');
  fs.mkdirSync(preparationRoot, { recursive: true });
  const preparationId = randomUUID();
  const bootstrapExit = await run(['--label', 'runtimeDependencyBootstrap'], {
    extraEnv: {
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeDependenciesRoot,
      LA_E2E_CLI_ORDERED_EVIDENCE_ENABLED: '0',
      LA_E2E_CLI_INCLUDE_RUNTIME_DEPENDENCY_BOOTSTRAP: '1',
      LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT: runtimeCold ? '1' : '0',
      LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: runtimeCold ? '1' : '0',
      LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION: '0',
      LA_E2E_CLI_REQUIRE_WORKSPACE_CANCEL: '0',
      LA_E2E_CLI_CREATE_WORKSPACE_CASE: '',
      LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
      LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
      LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
      LA_E2E_CLI_AUTO_START_DESIGN_TIME: '0',
      LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: '',
      LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: path.join(
        preparationRoot,
        `runtime-dependency-bootstrap-${preparationId}.terminal-result.json`
      ),
      LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: path.join(preparationRoot, `runtime-dependency-bootstrap-${preparationId}.cleanup-ledger.json`),
      LA_E2E_CLI_PROFILE_PHASE: 'workspace-artifact-regeneration-bootstrap',
      LA_E2E_CLI_USER_DATA_SUFFIX: `workspace-artifact-regeneration-bootstrap-${preparationId}`,
      ...(process.platform === 'win32' && runtimeCold
        ? {
            LA_E2E_CLI_RUNTIME_DEPENDENCY_BOOTSTRAP_TIMEOUT_MS: String(windowsColdRuntimeDependencyBootstrapTimeoutMs),
          }
        : {}),
    },
  });
  assert.equal(bootstrapExit, 0, 'Workspace artifact regeneration runtime dependency bootstrap failed');
  await waitForRuntime(runtimeDependenciesRoot, {
    context: 'Workspace artifact regeneration dependency bootstrap',
    timeoutMs: 30_000,
  });
  return run(['--label', 'createWorkspaceCoreMatrix'], {
    retainWorkspaceForSupplement: process.env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1',
    extraEnv: {
      LA_E2E_CLI_ORDERED_EVIDENCE_ENABLED: '0',
      LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION: '1',
      LA_E2E_CLI_REQUIRE_WORKSPACE_CANCEL: '0',
      LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful',
      LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
      LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
      LA_E2E_CLI_AUTO_START_DESIGN_TIME: '0',
      LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
      LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '0',
    },
  });
}

async function runHttpTimeoutLifecycle({
  run = runVscodeTest,
  createParent = createOwnedWorkspaceParent,
  cleanup = cleanupOwnedWorkspaceParent,
  createRuntimeRoot = createIsolatedRuntimeDependenciesRoot,
  cleanupRuntime = cleanupRuntimeDependenciesRoot,
  credentialEnvironment = getSuiteScopedCredentialEnv,
  observeProcessOwner = observeCurrentProcessIdentity,
} = {}) {
  const suiteId = 'httpTimeoutLifecycle';
  const phaseResultsPath = process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  if (!phaseResultsPath || (fs.existsSync(phaseResultsPath) && fs.readFileSync(phaseResultsPath, 'utf8').trim())) {
    throw new Error(`${suiteId} requires a fresh isolated wrapper phase journal`);
  }
  const processInvocation = randomUUID();
  const processOwner = await observeProcessOwner();
  const artifactDir = getLifecycleArtifactDir('http-timeout-lifecycle');
  fs.mkdirSync(artifactDir, { recursive: true });
  const vscodeLogRoot = process.env.LA_E2E_CLI_VSCODE_LOG_DIR ?? path.resolve(__dirname, '..', '.vscode-test', 'vscode-logs', 'cli');
  const processEvidenceDir = path.join(vscodeLogRoot, suiteId, 'owned-processes');
  fs.mkdirSync(processEvidenceDir, { recursive: true });
  const workspaceParent = createParent(suiteId);
  const manifestPath = path.join(artifactDir, `manifest-${Date.now()}.json`);
  const runtimeDependenciesRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT ?? createRuntimeRoot(suiteId);
  const failures = [];
  try {
    const azureCredentialEnv = await credentialEnvironment(process.env, SUITE_REGISTRY[suiteId], 45 * 60 * 1000);
    const commonEnv = {
      ...azureCredentialEnv,
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeDependenciesRoot,
      LA_E2E_RUNTIME_DEPS_ROOT: runtimeDependenciesRoot,
      LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: phaseResultsPath,
      LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
      LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MANIFEST: manifestPath,
      LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_INVOCATION: processInvocation,
      LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_EVIDENCE_BASE: path.join(processEvidenceDir, `owned-processes-${processInvocation}`),
      LA_E2E_CLI_HTTP_TIMEOUT_PROCESS_OWNER_JSON: JSON.stringify(processOwner),
      LA_E2E_CLI_INCLUDE_HTTP_TIMEOUT_REQUEST_LIFECYCLE: '1',
      LA_E2E_CLI_DISABLE_UNOWNED_PORT_KILL: '1',
      LA_E2E_CLI_STARTUP_RESOURCE: '',
    };
    const bootstrapExit = await run(['--label', 'runtimeDependencyBootstrap'], {
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_INCLUDE_RUNTIME_DEPENDENCY_BOOTSTRAP: '1',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-bootstrap-${Date.now()}`,
      },
    });
    if (bootstrapExit !== 0) {
      throw new Error(`${suiteId} runtime dependency bootstrap host failed`);
    }
    const createExit = await run(['--label', 'httpTimeoutLifecycle'], {
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE: 'create',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-create-${Date.now()}`,
      },
    });
    if (createExit !== 0) {
      throw new Error(`${suiteId} fixture host failed`);
    }
    const { selectHttpTimeoutRequestWorkspace } = require('../out/test/e2e/httpTimeoutRequestOracle');
    const entry = selectHttpTimeoutRequestWorkspace(JSON.parse(fs.readFileSync(manifestPath, 'utf8')), 'http-timeout-lifecycle');
    for (const requiredPath of [entry.workspaceFilePath, entry.workflowJsonPath]) {
      if (!fs.existsSync(requiredPath)) {
        throw new Error(`${suiteId} generated fixture is missing: ${requiredPath}`);
      }
    }
    const runExit = await run(['--label', 'httpTimeoutLifecycle'], {
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE: 'run',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-run-${Date.now()}`,
        LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
      },
    });
    if (runExit !== 0) {
      throw new Error(`${suiteId} observation host failed`);
    }
  } catch (error) {
    failures.push(error);
  }
  try {
    await cleanup(workspaceParent, suiteId, true);
  } catch (error) {
    failures.push(error);
  }
  if (!process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT && process.env.LA_E2E_CLI_PRESERVE_WORKSPACES !== '1') {
    try {
      await cleanupRuntime(runtimeDependenciesRoot);
    } catch (error) {
      failures.push(error);
    }
  }
  if (
    failures.length > 0 ||
    !getOwnedRootCleanupVerified([
      workspaceParent,
      ...(!process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT ? [runtimeDependenciesRoot] : []),
    ]) ||
    !getDirectSuiteComplete(suiteId, readJsonLinesIfExists(phaseResultsPath))
  ) {
    throw new AggregateError(failures, `${suiteId} lifecycle evidence is inadmissible`);
  }
  return 0;
}

async function observeCurrentProcessIdentity(provider = require('./e2e-cli-process-observation').createProcessObservationProvider()) {
  const records = await provider.snapshot(10_000);
  const matches = records.filter((record) => record?.pid === process.pid);
  if (matches.length !== 1) {
    throw new Error('HTTP timeout lifecycle could not establish the exact suite-wrapper process identity');
  }
  const [owner] = matches;
  if (
    !Number.isSafeInteger(owner.parentPid) ||
    owner.parentPid < 0 ||
    typeof owner.creationIdentity !== 'string' ||
    !owner.creationIdentity ||
    typeof owner.executable !== 'string' ||
    !path.isAbsolute(owner.executable)
  ) {
    throw new Error('HTTP timeout lifecycle observed an invalid suite-wrapper process identity');
  }
  return owner;
}

async function runRunAfterPersistenceLifecycle({
  run = runVscodeTest,
  createParent = createOwnedWorkspaceParent,
  cleanup = cleanupOwnedWorkspaceParent,
  createRuntimeRoot = createIsolatedRuntimeDependenciesRoot,
  cleanupRuntime = cleanupRuntimeDependenciesRoot,
} = {}) {
  const suiteId = 'runAfterPersistenceLifecycle';
  const phaseResultsPath = process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  if (!phaseResultsPath || (fs.existsSync(phaseResultsPath) && fs.readFileSync(phaseResultsPath, 'utf8').trim())) {
    throw new Error(`${suiteId} requires a fresh isolated wrapper phase journal`);
  }
  const lifecycleDir = getLifecycleArtifactDir('run-after-persistence-lifecycle');
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const workspaceParent = createParent(suiteId);
  const manifestPath = path.join(lifecycleDir, `manifest-${Date.now()}.json`);
  const handoffPath = path.join(lifecycleDir, `handoff-${Date.now()}.json`);
  const runtimeDependenciesRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT ?? createRuntimeRoot(suiteId);
  const failures = [];
  try {
    const commonEnv = {
      ...getSuiteScopedAzureEnv(process.env),
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeDependenciesRoot,
      LA_E2E_RUNTIME_DEPS_ROOT: runtimeDependenciesRoot,
      LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: phaseResultsPath,
      LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
      LA_E2E_CLI_RUN_AFTER_PERSISTENCE_HANDOFF: handoffPath,
      LA_E2E_CLI_INCLUDE_RUN_AFTER_PERSISTENCE_LIFECYCLE: '1',
      LA_E2E_CLI_DISABLE_UNOWNED_PORT_KILL: '1',
      LA_E2E_CLI_AUTO_START_DESIGN_TIME: '0',
      LA_E2E_CLI_STARTUP_RESOURCE: '',
    };
    const bootstrapExit = await run(['--label', 'runtimeDependencyBootstrap'], {
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_INCLUDE_RUNTIME_DEPENDENCY_BOOTSTRAP: '1',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-bootstrap-${Date.now()}`,
      },
    });
    if (bootstrapExit !== 0) {
      throw new Error(`${suiteId} runtime dependency bootstrap host failed`);
    }
    const controlledFuncDirectory = path.dirname(getFuncCoreToolsBinaryPath(runtimeDependenciesRoot));
    const createExit = await run(['--label', suiteId], {
      controlledFuncDirectory,
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE: 'create',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-create-${Date.now()}`,
      },
    });
    if (createExit !== 0) {
      throw new Error(`${suiteId} wizard fixture host failed`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!Array.isArray(manifest) || manifest.length !== 1) {
      throw new Error(`${suiteId} requires exactly one wizard-generated workspace manifest entry`);
    }
    const entry = manifest[0];
    if (
      entry?.appType !== 'standard' ||
      path.resolve(entry.workspaceDir) !== path.resolve(workspaceParent, entry.wsName) ||
      !entry.workspaceFilePath ||
      !entry.workflowJsonPath
    ) {
      throw new Error(`${suiteId} received an invalid or foreign wizard workspace manifest entry`);
    }
    for (const requiredPath of [entry.workspaceFilePath, entry.workflowJsonPath]) {
      if (!fs.existsSync(requiredPath)) {
        throw new Error(`${suiteId} generated fixture is missing: ${requiredPath}`);
      }
    }
    const workspaceCase = JSON.stringify(entry);
    const authorExit = await run(['--label', suiteId], {
      controlledFuncDirectory,
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE: 'author',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: workspaceCase,
        LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-author-${Date.now()}`,
        LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
      },
    });
    if (authorExit !== 0) {
      throw new Error(`${suiteId} author host failed`);
    }
    if (!fs.existsSync(handoffPath)) {
      throw new Error(`${suiteId} author host did not publish the semantic hash handoff`);
    }
    const reopenExit = await run(['--label', suiteId], {
      controlledFuncDirectory,
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE: 'reopen',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: workspaceCase,
        LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `${suiteId}-reopen-${Date.now()}`,
        LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
      },
    });
    if (reopenExit !== 0) {
      throw new Error(`${suiteId} fresh reopen host failed`);
    }
  } catch (error) {
    failures.push(error);
  }
  try {
    await cleanup(workspaceParent, suiteId, true);
  } catch (error) {
    failures.push(error);
  }
  if (!process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT && process.env.LA_E2E_CLI_PRESERVE_WORKSPACES !== '1') {
    try {
      await cleanupRuntime(runtimeDependenciesRoot);
    } catch (error) {
      failures.push(error);
    }
  }
  if (
    failures.length > 0 ||
    !getOwnedRootCleanupVerified([
      workspaceParent,
      ...(!process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT ? [runtimeDependenciesRoot] : []),
    ]) ||
    !getDirectSuiteComplete(suiteId, readJsonLinesIfExists(phaseResultsPath))
  ) {
    throw new AggregateError(failures, `${suiteId} lifecycle evidence is inadmissible`);
  }
  return 0;
}

// Additive family selector, intentionally outside the canonical baseline/OGF
// rollup. Native coverage is earned only by its actual isolated consumer run.
async function runStatelessVariablesLifecycle(visibleDelayMs, operations = { runVscodeTest, waitForFuncCoreToolsAtDependencyRoot }) {
  const phaseResultsPath = process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  if (!phaseResultsPath || (fs.existsSync(phaseResultsPath) && fs.readFileSync(phaseResultsPath, 'utf8').trim())) {
    throw new Error('Stateless lifecycle requires a fresh isolated wrapper phase journal');
  }
  const dependencyRoot = createIsolatedRuntimeDependenciesRoot('statelessVariablesLifecycle');
  const dependencyRootIsSessionOwned = process.env.LA_E2E_RUNTIME_ROOT_LIFETIME === 'session';
  const lifecycleDir = getLifecycleArtifactDir('stateless-variables-lifecycle');
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const workspaceParent = createOwnedWorkspaceParent('stateless-variables-lifecycle');
  const manifestPath = path.join(lifecycleDir, `manifest-stateless-${Date.now()}.json`);
  const phaseEnv = {
    LA_E2E_CLI_CREATE_WORKSPACE_CASE: '',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL: '',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: '',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: '',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: '',
    LA_E2E_CLI_WORKSPACE_PARENT: '',
    LA_E2E_CLI_STATELESS_VARIABLES_MODE: '',
    LA_E2E_CLI_STARTUP_RESOURCE: '',
    LA_E2E_CLI_PROFILE_PHASE: '',
  };
  const sharedEnv = {
    ...phaseEnv,
    LA_E2E_CLI_INCLUDE_STATELESS_VARIABLES: '1',
    LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: dependencyRoot,
    LA_E2E_RUNTIME_DEPS_ROOT: dependencyRoot,
    LA_E2E_CLI_DISABLE_UNOWNED_PORT_KILL: '1',
    LA_E2E_CLI_DEFER_WORKSPACE_CLEANUP: '1',
  };
  const failures = [];
  let lifecycleSucceeded = false;
  try {
    // Reuse the existing native dependency bootstrap; this is a real reported
    // phase, not preparation inferred from a warm user cache or unit controls.
    await operations.runVscodeTest(['--label', 'runtimeDependencyBootstrap'], {
      visibleDelayMs,
      extraEnv: {
        ...phaseEnv,
        LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: dependencyRoot,
        LA_E2E_CLI_INCLUDE_RUNTIME_DEPENDENCY_BOOTSTRAP: '1',
        LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT: managedRuntimeDependenciesAreCold(dependencyRoot) ? '1' : '0',
        LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: managedRuntimeDependenciesAreCold(dependencyRoot) ? '1' : '0',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
        LA_E2E_CLI_PROFILE_PHASE: 'stateless-variables-bootstrap',
        LA_E2E_CLI_USER_DATA_SUFFIX: `stateless-variables-bootstrap-${Date.now()}`,
      },
    });
    await operations.waitForFuncCoreToolsAtDependencyRoot(dependencyRoot, {
      context: 'Stateless variables dependency bootstrap',
      timeoutMs: 30_000,
    });
    const controlledFuncDirectory = path.dirname(getFuncCoreToolsBinaryPath(dependencyRoot));
    await operations.runVscodeTest(['--label', 'statelessVariablesLifecycle'], {
      visibleDelayMs,
      controlledFuncDirectory,
      extraEnv: {
        ...sharedEnv,
        LA_E2E_CLI_USER_DATA_SUFFIX: `stateless-variables-create-${Date.now()}`,
        LA_E2E_CLI_STATELESS_VARIABLES_MODE: 'create',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'create',
      },
    });
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (
      !Array.isArray(manifest) ||
      manifest.length !== 1 ||
      manifest[0].label !== 'stateless-variables' ||
      manifest[0].appType !== 'standard'
    ) {
      throw new Error('Stateless wizard must write exactly one Standard stateless family entry');
    }
    const entry = manifest[0];
    await operations.runVscodeTest(['--label', 'statelessVariablesLifecycle'], {
      visibleDelayMs,
      controlledFuncDirectory,
      extraEnv: {
        ...sharedEnv,
        LA_E2E_CLI_USER_DATA_SUFFIX: `stateless-variables-prepare-${Date.now()}`,
        LA_E2E_CLI_PROFILE_PHASE: 'stateless-variables-prepare',
        LA_E2E_CLI_STATELESS_VARIABLES_MODE: 'prepare',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'stateless-variables-prepare',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
        LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
        LA_E2E_CLI_AUTO_START_DESIGN_TIME: '0',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
      },
    });
    await operations.runVscodeTest(['--label', 'statelessVariablesLifecycle'], {
      visibleDelayMs,
      controlledFuncDirectory,
      extraEnv: {
        ...sharedEnv,
        LA_E2E_CLI_USER_DATA_SUFFIX: `stateless-variables-run-${Date.now()}`,
        LA_E2E_CLI_PROFILE_PHASE: 'stateless-variables-activation',
        LA_E2E_CLI_EXPECT_AZURE_LOGIC_APPS_CHANNEL: '1',
        LA_E2E_CLI_VSCODE_LOG_ARTIFACT_LABEL: 'statelessVariablesLifecycle',
        LA_E2E_CLI_STATELESS_VARIABLES_MODE: 'run',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'stateless-variables-run',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
        LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
        // This family proves the product's real activation-time startup path.
        // The test exposes the product Output channel before its bounded
        // consistency, fixture-binding and Designer assertions continue.
        LA_E2E_CLI_AUTO_START_DESIGN_TIME: '1',
        // The real consumer requires registerFuncHostTaskEvents(). Command-only
        // activation returns before those task-process listeners are registered,
        // so pickFuncProcess can never observe the generated host task.
        LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
      },
    });
    lifecycleSucceeded = true;
  } catch (error) {
    failures.push(error);
  }
  if (lifecycleSucceeded) {
    const cleanupRoots = [workspaceParent, ...(dependencyRootIsSessionOwned ? [dependencyRoot] : [])];
    for (const root of cleanupRoots) {
      try {
        await cleanupOwnedWorkspaceParent(root, 'stateless variables lifecycle', true);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  // Final admission is after actual owned-root cleanup, not after the last child
  // returned zero. Missing/unordered phases and retained roots cannot exit zero.
  const complete =
    lifecycleSucceeded &&
    failures.length === 0 &&
    getOwnedRootCleanupVerified([workspaceParent, ...(dependencyRootIsSessionOwned ? [dependencyRoot] : [])]) &&
    (dependencyRootIsSessionOwned || fs.existsSync(dependencyRoot)) &&
    getDirectSuiteComplete('statelessVariablesLifecycle', readJsonLinesIfExists(phaseResultsPath));
  if (!complete) {
    throw new AggregateError(failures, 'Stateless four-phase lifecycle evidence is inadmissible');
  }
}

async function runNugetConversionLifecycle(visibleDelayMs) {
  const lifecycleDir = getLifecycleArtifactDir('nuget-conversion-lifecycle');
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const workspaceParent = createOwnedWorkspaceParent('nuget-conversion-lifecycle');
  const manifestPath = path.join(lifecycleDir, `manifest-standard-${Date.now()}.json`);
  await runVscodeTest(['--label', 'nugetConversionLifecycle'], {
    visibleDelayMs,
    extraEnv: {
      LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
      LA_E2E_CLI_INCLUDE_NUGET_CONVERSION_LIFECYCLE: '1',
      LA_E2E_CLI_USER_DATA_SUFFIX: `nuget-conversion-create-${Date.now()}`,
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'create',
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL: 'standard',
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
    },
  });

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  const entry = manifest.find((candidate) => candidate.label === 'standard') ?? manifest[0];
  if (!entry) {
    throw new Error('NuGet conversion lifecycle setup did not write a Standard workspace entry');
  }

  await runVscodeTest(['--label', 'nugetConversionLifecycle'], {
    visibleDelayMs,
    extraEnv: {
      LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
      LA_E2E_CLI_INCLUDE_NUGET_CONVERSION_LIFECYCLE: '1',
      LA_E2E_CLI_USER_DATA_SUFFIX: `nuget-conversion-run-${Date.now()}`,
      LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
      LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'nuget-run',
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
      LA_E2E_CLI_STARTUP_RESOURCE: entry.appDir,
      LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
    },
  });

  await cleanupOwnedWorkspaceParent(workspaceParent, 'NuGet conversion lifecycle');
}

async function runCodefulDebugTasks(visibleDelayMs) {
  ensureCSharpDevKitServerShim();
  const lifecycleDir = getLifecycleArtifactDir('codeful-debug-tasks');
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const manifest = [];
  const workspaceParent = createOwnedWorkspaceParent('codeful-debug-tasks');

  for (const label of ['codeful-modern', 'codeful-legacy']) {
    const manifestPath = path.join(lifecycleDir, `manifest-${label}-${Date.now()}.json`);
    await runVscodeTest(['--label', 'codefulDebugTasks'], {
      visibleDelayMs,
      extraEnv: {
        LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
        LA_E2E_CLI_INCLUDE_CODEFUL_DEBUG_TASKS: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `codeful-debug-create-${sanitizeEnvSegment(label)}-${Date.now()}`,
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'codeful-create',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL: label,
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
      },
    });
    manifest.push(...JSON.parse(fs.readFileSync(manifestPath, 'utf-8')));
  }

  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw new Error('Codeful debug task setup did not write workspace entries');
  }

  for (const entry of manifest) {
    await runVscodeTest(['--label', 'codefulDebugTasks'], {
      visibleDelayMs,
      extraEnv: getCodefulDebugTasksRunExtraEnv({ workspaceParent, entry }),
    });
  }

  await cleanupOwnedWorkspaceParent(workspaceParent, 'codeful debug task lifecycle');
}

function getCodefulDebugTasksRunExtraEnv({ workspaceParent, entry, now = Date.now() }) {
  return {
    LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
    LA_E2E_CLI_INCLUDE_CODEFUL_DEBUG_TASKS: '1',
    LA_E2E_CLI_USER_DATA_SUFFIX: `codeful-debug-run-${sanitizeEnvSegment(entry.label)}-${now}`,
    LA_E2E_CLI_AUTO_START_DESIGN_TIME: '1',
    LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
    LA_E2E_CLI_CODEFUL_EVIDENCE_NOT_BEFORE: String(now - 1000),
    LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
    LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'codeful-run',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
    LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
    LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
  };
}

async function runMsnWeatherLifecycle(
  visibleDelayMs,
  {
    ensureProfile = ensureMsnWeatherProfile,
    azureEnvironment = getMsnWeatherAzureEnv,
    runPhase = runVscodeTest,
    probe = waitForFuncCoreToolsAtDependencyRoot,
    observe = require('./msn-cleanup-diagnostics').observeMsnCleanupDiagnostics,
    closeOwnedProcesses = require('./msn-cleanup-diagnostics').closeOwnedMsnProcesses,
    cleanupWorkspace = cleanupOwnedWorkspaceParent,
    cleanupRuntime = cleanupRuntimeDependenciesRoot,
  } = {}
) {
  const evidenceEnv = { ...process.env };
  if (evidenceEnv.LA_E2E_CLI_SUITE_WRAPPER_CHILD !== '1') {
    delete evidenceEnv.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  }
  const directEvidence = beginDirectMsnEvidence(evidenceEnv);
  ensureProfile();
  const azureEnv = azureEnvironment();
  const lifecycleDir = getLifecycleArtifactDir('msn-weather-lifecycle');
  const lifecycleRunId = Date.now();
  const outerContainmentOwnsRoots =
    process.env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1' && Boolean(process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT);
  const runtimeDependenciesRoot =
    process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT || createIsolatedRuntimeDependenciesRoot('msnWeatherLifecycle');
  const workspaceParent = createOwnedWorkspaceParent('msn-weather-lifecycle');
  let lifecycleSucceeded = false;
  let preparationSucceeded = false;
  let lifecycleError;
  let processCleanup = {
    verified: false,
    originalProcessClosureVerified: false,
    processClosureProof: 'original-identities-unverified',
  };
  const commonEnv = {
    ...directEvidence,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeDependenciesRoot,
    LA_E2E_RUNTIME_DEPS_ROOT: runtimeDependenciesRoot,
    LA_E2E_CLI_EXPECT_AZURE_LOGIC_APPS_CHANNEL: '1',
    LA_E2E_CLI_VSCODE_LOG_ARTIFACT_LABEL: 'msnWeatherLifecycle',
    LA_E2E_CLI_MSN_LIFECYCLE_INVOCATION: require('crypto').randomUUID(),
    LA_E2E_CLI_DISABLE_UNOWNED_PORT_KILL: '1',
    LA_E2E_CLI_MSN_DIAGNOSTICS_DIR: path.join(lifecycleDir, `msn-cleanup-observations-${lifecycleRunId}`),
  };
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const manifestPath = path.join(lifecycleDir, `manifest-standard-${lifecycleRunId}.json`);

  try {
    await runPhase(['--label', 'runtimeDependencyBootstrap'], {
      visibleDelayMs,
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_INCLUDE_RUNTIME_DEPENDENCY_BOOTSTRAP: '1',
        LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT: managedRuntimeDependenciesAreCold(runtimeDependenciesRoot) ? '1' : '0',
        LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: managedRuntimeDependenciesAreCold(runtimeDependenciesRoot) ? '1' : '0',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
        LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-bootstrap',
        LA_E2E_CLI_USER_DATA_SUFFIX: `msn-weather-bootstrap-${lifecycleRunId}`,
      },
    });
    const funcCoreToolsProbe = await probe(runtimeDependenciesRoot, {
      context: 'MSN Weather dependency bootstrap',
      timeoutMs: 30_000,
    });
    writeRuntimeDependencyProbe(lifecycleDir, lifecycleRunId, runtimeDependenciesRoot, funcCoreToolsProbe);

    await runPhase(['--label', 'msnWeatherLifecycle'], {
      visibleDelayMs,
      extraEnv: {
        ...commonEnv,
        LA_E2E_CLI_INCLUDE_MSN_WEATHER_LIFECYCLE: '1',
        LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
        LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-create',
        LA_E2E_CLI_USER_DATA_SUFFIX: `msn-weather-create-${lifecycleRunId}`,
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'create',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL: 'standard',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
      },
    });

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    const entry = manifest.find((candidate) => candidate.label === 'standard') ?? manifest[0];
    if (!entry) {
      throw new Error('MSN Weather lifecycle setup did not write a Standard workspace entry');
    }

    preparationSucceeded = true;
    await runPhase(['--label', 'msnWeatherLifecycle'], {
      visibleDelayMs,
      extraEnv: getMsnWeatherLifecycleRunExtraEnv({ commonEnv, workspaceParent, lifecycleRunId, entry, azureEnv }),
    });

    lifecycleSucceeded = true;
  } catch (error) {
    lifecycleError = error;
  }
  await finalizeMsnLifecycleCleanup({
    lifecycleError,
    cleanupSteps: [
      async () => {
        if (!lifecycleSucceeded && preparationSucceeded) {
          lifecycleSucceeded = require('./msn-cleanup-diagnostics').readMsnBodyAssertions({
            outputDir: commonEnv.LA_E2E_CLI_MSN_DIAGNOSTICS_DIR,
            invocation: commonEnv.LA_E2E_CLI_MSN_LIFECYCLE_INVOCATION,
          });
        }
      },
      async () => {
        await observe({
          dependencyRoot: runtimeDependenciesRoot,
          outputDir: commonEnv.LA_E2E_CLI_MSN_DIAGNOSTICS_DIR,
          stage: 'after-cli-close',
        });
      },
      async () => {
        processCleanup = await closeOwnedProcesses({
          dependencyRoot: runtimeDependenciesRoot,
          outputDir: commonEnv.LA_E2E_CLI_MSN_DIAGNOSTICS_DIR,
        });
      },
      async () => {
        if (processCleanup.verified && !outerContainmentOwnsRoots) {
          await cleanupWorkspace(workspaceParent, 'successful MSN Weather lifecycle', true);
        }
      },
      async () => {
        if (processCleanup.verified && !outerContainmentOwnsRoots && process.env.LA_E2E_RUNTIME_ROOT_LIFETIME === 'session') {
          await cleanupRuntime(runtimeDependenciesRoot);
        }
      },
    ],
    observeCleanup: () =>
      outerContainmentOwnsRoots
        ? [workspaceParent, runtimeDependenciesRoot].every((ownedRoot) => fs.existsSync(ownedRoot))
        : getOwnedRootCleanupVerified([workspaceParent, runtimeDependenciesRoot]),
    finalizeEvidence: (outcome) =>
      finalizeDirectMsnEvidence(evidenceEnv, {
        ...outcome,
        lifecycleSucceeded,
        phaseResultsPath: commonEnv.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH,
        ownedRoots: [workspaceParent, runtimeDependenciesRoot],
        processCleanup,
      }),
  });
}

async function finalizeMsnLifecycleCleanup({ lifecycleError, cleanupSteps, observeCleanup, finalizeEvidence }) {
  const errors = lifecycleError ? [lifecycleError] : [];
  for (const step of cleanupSteps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  let cleanupVerified = false;
  try {
    cleanupVerified = observeCleanup() === true;
  } catch (error) {
    errors.push(error);
  }
  let terminal;
  try {
    terminal = finalizeEvidence({
      cleanupVerified,
      lifecycleError: errors.length > 0,
      errors,
    });
  } catch (error) {
    errors.push(error);
  }
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `MSN lifecycle failed; original execution, cleanup and evidence errors were retained:\n${describeMsnFailures(errors).join('\n')}`
    );
  }
  if (!cleanupVerified || terminal?.complete === false) {
    throw new Error('MSN lifecycle evidence failed: incomplete-or-unclean-lifecycle');
  }
  return { cleanupVerified, terminal };
}

function describeMsnFailures(errors, depth = 0) {
  return errors
    .slice(0, 20)
    .flatMap((error) => [
      redactGeneratedWorkspacePlainText(error instanceof Error ? error.message : String(error)),
      ...(error instanceof AggregateError && depth < 4 ? describeMsnFailures(error.errors, depth + 1) : []),
    ]);
}

async function runVariablesPickerLifecycle(visibleDelayMs) {
  const lifecycleDir = getLifecycleArtifactDir('variables-picker-lifecycle');
  const lifecycleRunId = Date.now();
  const workspaceParent = createOwnedWorkspaceParent('variables-picker-lifecycle');
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const manifestPath = path.join(lifecycleDir, `manifest-standard-${lifecycleRunId}.json`);

  try {
    await runVscodeTest(['--label', 'workspaceLifecycle'], {
      visibleDelayMs,
      extraEnv: {
        LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
        LA_E2E_CLI_INCLUDE_WORKSPACE_LIFECYCLE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `variables-picker-create-${lifecycleRunId}`,
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'create',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL: 'standard',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST: manifestPath,
      },
    });

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    const entry = manifest.find((candidate) => candidate.label === 'standard') ?? manifest[0];
    if (!entry) {
      throw new Error('Variables picker lifecycle setup did not write a Standard workspace entry');
    }

    await runVscodeTest(['--label', 'workspaceLifecycle'], {
      visibleDelayMs,
      extraEnv: {
        LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
        LA_E2E_CLI_INCLUDE_WORKSPACE_LIFECYCLE: '1',
        LA_E2E_CLI_USER_DATA_SUFFIX: `variables-picker-run-${lifecycleRunId}`,
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'variables-picker-run',
        LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
        LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
      },
    });
  } finally {
    await cleanupOwnedWorkspaceParent(workspaceParent, 'Variables picker lifecycle');
  }
}

function getMsnWeatherLifecycleRunExtraEnv({ commonEnv, workspaceParent, lifecycleRunId, entry, azureEnv }) {
  return {
    ...commonEnv,
    LA_E2E_CLI_INCLUDE_MSN_WEATHER_LIFECYCLE: '1',
    LA_E2E_CLI_WORKSPACE_PARENT: workspaceParent,
    // Real F5 needs the product's task-process listeners and owning task map.
    LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
    // Normal activation must retain the isolated installed binaries, not ambient defaults.
    LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
    LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
    LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '1',
    LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-run',
    LA_E2E_CLI_USER_DATA_SUFFIX: `msn-weather-run-${lifecycleRunId}`,
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'msn-weather-run',
    LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE: JSON.stringify(entry),
    LA_E2E_CLI_STARTUP_RESOURCE: entry.workspaceFilePath,
    LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
    ...azureEnv,
  };
}

function ensureMsnWeatherProfile() {
  const hasHeadlessAzureAuth = hasHeadlessMsnWeatherAzureAuth(process.env);
  if (hasHeadlessAzureAuth && !process.env.LA_E2E_CLI_USER_DATA_DIR?.trim()) {
    console.log('[workspace-lifecycle][msn-weather] Using per-phase VS Code profiles with headless Azure auth from environment.');
    return;
  }

  if (isBatchMode()) {
    throw new Error(
      'MSN Weather --suites batch mode requires headless Azure auth (WIF/service connection/access token); refusing to reuse a persistent local VS Code profile.'
    );
  }

  const userDataDir = process.env.LA_E2E_CLI_USER_DATA_DIR ?? getDefaultAzureAuthUserDataDir();
  process.env.LA_E2E_CLI_USER_DATA_DIR = userDataDir;
  if (!userDataDir) {
    throw new Error(
      [
        'MSN Weather lifecycle requires LA_E2E_CLI_USER_DATA_DIR to point at the signed-in local Azure test profile.',
        'Open and sign in first with: pnpm --dir apps\\vs-code-designer run test:e2e-cli:open:azure',
        'Then rerun the MSN Weather lifecycle from the same shell.',
      ].join('\n')
    );
  }

  if (!fs.existsSync(userDataDir)) {
    if (hasHeadlessAzureAuth) {
      fs.mkdirSync(userDataDir, { recursive: true });
      console.log(`[workspace-lifecycle][msn-weather] Created VS Code test profile for headless Azure auth: ${path.resolve(userDataDir)}`);
      return;
    }
    throw new Error(`MSN Weather lifecycle profile path does not exist: ${userDataDir}`);
  }

  console.log(`[workspace-lifecycle][msn-weather] Reusing VS Code profile: ${path.resolve(userDataDir)}`);
}

function getDefaultAzureAuthUserDataDir() {
  return path.resolve(__dirname, '..', '.vscode-test', 'local-azure-auth', 'user-data');
}

function getMsnWeatherAzureEnv() {
  return {
    ...getMsnWeatherAzureTargetEnv(),
    ...getMsnWeatherAzureAuthEnv(),
  };
}

function getMsnWeatherAzureTargetEnv() {
  const explicitSubscriptionId = firstEnvironmentValue(['LA_E2E_CLI_AZURE_SUBSCRIPTION_ID', 'WORKFLOWS_SUBSCRIPTION_ID']);
  const explicitTenantId = firstEnvironmentValue(['LA_E2E_CLI_AZURE_TENANT_ID', 'WORKFLOWS_TENANT_ID']);
  const explicitResourceGroupName = firstEnvironmentValue(['LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME', 'WORKFLOWS_RESOURCE_GROUP_NAME']);
  const explicitLocation = firstEnvironmentValue(['LA_E2E_CLI_AZURE_LOCATION_NAME', 'WORKFLOWS_LOCATION_NAME']);
  const explicitManagementBaseUrl = firstEnvironmentValue(['LA_E2E_CLI_AZURE_MANAGEMENT_BASE_URL', 'WORKFLOWS_MANAGEMENT_BASE_URI']);
  const hasExplicitTargetValue = Boolean(
    explicitSubscriptionId || explicitTenantId || explicitResourceGroupName || explicitLocation || explicitManagementBaseUrl
  );
  if (!hasExplicitTargetValue && canUseInteractiveMsnWeatherAzureTargetEnv(process.env)) {
    console.log(
      '[workspace-lifecycle][msn-weather] Explicit local interactive Azure settings mode enabled; wrapper will not preseed Azure connector target env.'
    );
    return {};
  }
  const account = explicitSubscriptionId && explicitTenantId ? undefined : isBatchMode() ? undefined : tryGetAzureCliAccount();
  const resourceGroupName = explicitResourceGroupName ?? (isBatchMode() ? undefined : tryGetAzureCliDefaultResourceGroup());
  const location = explicitLocation ?? 'westus';
  const tenantId = explicitTenantId ?? account?.tenantId;

  if (!(explicitSubscriptionId ?? account?.id) || !tenantId || !resourceGroupName || !location) {
    throw new Error(
      [
        'MSN Weather lifecycle needs Azure connector target settings before opening the designer.',
        'Set LA_E2E_CLI_AZURE_TENANT_ID and LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME, or configure Azure CLI account/default group with:',
        "  az configure --defaults group='<resource-group-name>'",
        'The wrapper can auto-detect the Azure CLI subscription/tenant and defaults LA_E2E_CLI_AZURE_LOCATION_NAME to westus.',
      ].join('\n')
    );
  }

  const env = {
    LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: explicitSubscriptionId ?? account.id,
    LA_E2E_CLI_AZURE_TENANT_ID: tenantId,
    LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: resourceGroupName,
    LA_E2E_CLI_AZURE_LOCATION_NAME: location,
  };

  if (explicitManagementBaseUrl) {
    env.LA_E2E_CLI_AZURE_MANAGEMENT_BASE_URL = explicitManagementBaseUrl;
  }

  console.log(
    `[workspace-lifecycle][msn-weather] Using Azure connector target from ${explicitSubscriptionId ? 'environment' : 'Azure CLI account'} and ${
      explicitResourceGroupName ? 'environment' : 'Azure CLI defaults'
    }; location=${location}.`
  );
  return env;
}

function canUseInteractiveMsnWeatherAzureTargetEnv(env) {
  if (env.LA_E2E_CLI_BATCH_MODE === '1') {
    return false;
  }
  const allow = env.LA_E2E_CLI_MSN_WEATHER_ALLOW_INTERACTIVE_AZURE_SETTINGS?.trim();
  if (!/^(1|true)$/i.test(allow ?? '')) {
    return false;
  }

  return !/^(1|true)$/i.test(env.CI ?? '') && !/^(1|true)$/i.test(env.TF_BUILD ?? '') && !/^(1|true)$/i.test(env.GITHUB_ACTIONS ?? '');
}

function hasHeadlessMsnWeatherAzureAuth(env) {
  return (
    !!env.LA_E2E_CLI_AZURE_ACCESS_TOKEN?.trim() ||
    !/^(false|0)?$/i.test(env.AzCode_UseAzureFederatedCredentials ?? '') ||
    !!env.FC_SERVICE_CONNECTION_ID?.trim() ||
    !!env.AzCode_ServiceConnectionID?.trim()
  );
}

function isBatchMode() {
  return process.env.LA_E2E_CLI_BATCH_MODE === '1';
}

function getMsnWeatherAzureAuthEnv() {
  if (process.env.LA_E2E_CLI_AZURE_ACCESS_TOKEN?.trim()) {
    console.log('[workspace-lifecycle][msn-weather] Reusing LA_E2E_CLI_AZURE_ACCESS_TOKEN from the current shell.');
    return {};
  }

  if (isBatchMode() || process.env.LA_E2E_CLI_DISABLE_AZURE_CLI_TOKEN_FALLBACK === '1') {
    return {};
  }

  try {
    const { command, args } = getAzureCliAccessTokenCommand();
    const output = execFileSync(command, args, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const token = JSON.parse(output).accessToken;
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new Error('Azure CLI did not return an accessToken.');
    }

    console.log(
      '[workspace-lifecycle][msn-weather] Supplying an Azure CLI token for fixture/API requests; Designer authentication requires a Microsoft or WIF session.'
    );
    return {
      LA_E2E_CLI_AZURE_ACCESS_TOKEN: token,
    };
  } catch (error) {
    console.warn(
      [
        '[workspace-lifecycle][msn-weather] Azure CLI token minting is unavailable; Designer authentication still requires a Microsoft or WIF session.',
        `Reason: ${error instanceof Error ? error.message : String(error)}`,
      ].join('\n')
    );
    return {};
  }
}

function firstEnvironmentValue(names) {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) {
      return value;
    }
  }

  return undefined;
}

function tryGetAzureCliAccount() {
  try {
    const output = execAzureCliJson(['account', 'show', '--output', 'json']);
    const account = JSON.parse(output);
    if (typeof account.id === 'string' && account.id.trim()) {
      return {
        id: account.id.trim(),
        tenantId: typeof account.tenantId === 'string' && account.tenantId.trim() ? account.tenantId.trim() : undefined,
      };
    }
  } catch (error) {
    console.warn(
      `[workspace-lifecycle][msn-weather] Unable to read Azure CLI account: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return undefined;
}

function tryGetAzureCliDefaultResourceGroup() {
  try {
    const output = execAzureCliJson(['configure', '--list-defaults', '--output', 'json']);
    const defaults = JSON.parse(output);
    if (!Array.isArray(defaults)) {
      return undefined;
    }

    const group = defaults.find((entry) => entry?.name === 'group')?.value;
    return typeof group === 'string' && group.trim() ? group.trim() : undefined;
  } catch (error) {
    console.warn(
      `[workspace-lifecycle][msn-weather] Unable to read Azure CLI default resource group: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return undefined;
  }
}

function execAzureCliJson(args) {
  const { command, args: commandArgs } = getAzureCliCommand(args);
  return execFileSync(command, commandArgs, {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function getAzureCliAccessTokenCommand() {
  const azArgs = ['account', 'get-access-token', '--resource', 'https://management.core.windows.net/', '--output', 'json'];
  return getAzureCliCommand(azArgs);
}

function getAzureCliCommand(azArgs) {
  if (process.platform === 'win32') {
    return {
      command: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', ['az', ...azArgs].join(' ')],
    };
  }

  return {
    command: 'az',
    args: azArgs,
  };
}

function ensureCSharpDevKitServerShim() {
  if (process.platform !== 'win32') {
    return;
  }

  const extensionsDir = path.resolve(process.env.LA_E2E_CLI_EXTENSIONS_DIR || path.join(__dirname, '..', '.vscode-test', 'extensions'));
  if (!fs.existsSync(extensionsDir)) {
    return;
  }

  for (const entry of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('ms-dotnettools.csdevkit-')) {
      continue;
    }

    const serverDir = path.join(
      extensionsDir,
      entry.name,
      'components',
      'vs-green-server',
      'platforms',
      'win32-x64',
      'node_modules',
      '@microsoft',
      'visualstudio-server.win32-x64'
    );
    const serverExe = path.join(serverDir, 'Microsoft.VisualStudio.Code.Server.exe');
    const serverShim = path.join(serverDir, 'Microsoft.VisualStudio.Code.Server');
    if (fs.existsSync(serverExe) && !fs.existsSync(serverShim)) {
      fs.copyFileSync(serverExe, serverShim);
    }
  }
}

async function runDefaultBaseline(visibleDelayMs) {
  for (const label of ['unitTests', 'createWorkspace']) {
    await runVscodeTest(['--label', label], { visibleDelayMs });
  }

  return 0;
}

function sanitizeEnvSegment(value) {
  return String(value).replace(/[^a-z0-9_-]+/gi, '-');
}

function getLifecycleArtifactDir(name) {
  return path.resolve(process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT || path.join(__dirname, '..', '.vscode-test'), name);
}

function createIsolatedRuntimeDependenciesRoot(label) {
  const root = stagedDotnet.resolveRuntimeDependenciesRoot(process.env).root;
  assertSafeRuntimeDependenciesRoot(root);
  for (const dependency of ['FuncCoreTools', 'NodeJs']) {
    fs.rmSync(path.join(root, dependency), { recursive: true, force: true });
  }
  console.log(`[runtime-deps] Reusing direct job-owned runtime root for ${label}: ${root}`);
  return root;
}

function managedRuntimeDependenciesAreCold(root) {
  return ['FuncCoreTools', 'NodeJs'].every((dependency) => !fs.existsSync(path.join(root, dependency)));
}

function assertSafeRuntimeDependenciesRoot(root) {
  stagedDotnet.assertSafeRuntimeRoot(root, process.env);
}

function getFuncCoreToolsBinaryPath(runtimeDependenciesRoot) {
  return path.join(runtimeDependenciesRoot, 'FuncCoreTools', process.platform === 'win32' ? 'func.exe' : 'func');
}

function getRequiredFuncCoreToolsBinaryPaths(runtimeDependenciesRoot) {
  const executableName = process.platform === 'win32' ? 'func.exe' : 'func';
  const funcToolsRoot = path.join(runtimeDependenciesRoot, 'FuncCoreTools');
  return [
    { name: 'configured launcher', path: path.join(funcToolsRoot, executableName) },
    { name: 'in-proc8 worker host', path: path.join(funcToolsRoot, 'in-proc8', executableName) },
  ];
}

function getFuncCoreToolsCandidatePaths(runtimeDependenciesRoot) {
  const executableName = process.platform === 'win32' ? 'func.exe' : 'func';
  const funcToolsRoot = path.join(runtimeDependenciesRoot, 'FuncCoreTools');
  const candidates = [
    path.join(funcToolsRoot, executableName),
    path.join(funcToolsRoot, 'in-proc8', executableName),
    path.join(funcToolsRoot, 'in-proc6', executableName),
  ];
  const pending = [funcToolsRoot];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || !fs.existsSync(current)) {
      continue;
    }

    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.name === executableName) {
        candidates.push(entryPath);
      }
    }
  }

  return [...new Set(candidates)];
}

async function waitForFuncCoreToolsAtDependencyRoot(runtimeDependenciesRoot, options = {}) {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 120_000;
  const context = options.context ?? 'runtime dependency bootstrap';
  let lastError;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const version = verifyFuncCoreToolsAtDependencyRoot(runtimeDependenciesRoot, context);
      console.log(
        `[runtime-deps] Func Core Tools ready after ${Date.now() - startedAt}ms for ${context}: ${getFuncCoreToolsBinaryPath(
          runtimeDependenciesRoot
        )} -> ${version}`
      );
      return version;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  throw lastError ?? new Error(`[runtime-deps] Timed out waiting for Func Core Tools after ${timeoutMs}ms for ${context}`);
}

function verifyFuncCoreToolsAtDependencyRoot(runtimeDependenciesRoot, context = 'runtime dependency bootstrap') {
  const requiredBinaries = getRequiredFuncCoreToolsBinaryPaths(runtimeDependenciesRoot);
  const missingRequiredBinaries = requiredBinaries.filter((candidate) => !fs.existsSync(candidate.path));
  if (missingRequiredBinaries.length > 0) {
    throw new Error(
      [
        `[runtime-deps] Missing required Func Core Tools executable(s) after ${context}:`,
        ...missingRequiredBinaries.map((candidate) => `- ${candidate.name}: ${candidate.path}`),
        'This check runs before opening the designer so CI fails fast instead of waiting for the local designer tab timeout.',
        collectRuntimeDependencyDiagnostics(runtimeDependenciesRoot),
      ].join('\n')
    );
  }

  const versions = [];
  for (const candidate of requiredBinaries) {
    if (process.platform !== 'win32') {
      fs.chmodSync(candidate.path, 0o755);
    }

    try {
      const version = execFileSync(candidate.path, ['--version'], {
        encoding: 'utf-8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (!/^\d+\.\d+\.\d+/.test(version)) {
        throw new Error(`Unexpected version output: ${version}`);
      }
      versions.push(`${candidate.name} ${candidate.path}=${version}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        [
          `[runtime-deps] Func Core Tools version probe failed after ${context}: ${candidate.name} ${candidate.path}`,
          message,
          collectRuntimeDependencyDiagnostics(runtimeDependenciesRoot),
        ].join('\n')
      );
    }
  }

  return versions.join(', ');
}

function collectRuntimeDependencyDiagnostics(runtimeDependenciesRoot) {
  const funcDir = path.join(runtimeDependenciesRoot, 'FuncCoreTools');
  const rootEntries = safeReadDirectory(runtimeDependenciesRoot);
  const funcEntries = safeReadDirectory(funcDir);
  const candidates = getFuncCoreToolsCandidatePaths(runtimeDependenciesRoot).map(
    (candidate) => `${fs.existsSync(candidate) ? 'exists' : 'missing'} ${candidate}`
  );
  return [
    `[runtime-deps] dependencyRoot=${runtimeDependenciesRoot}`,
    `[runtime-deps] dependencyRoot entries=${JSON.stringify(rootEntries)}`,
    `[runtime-deps] FuncCoreTools entries=${JSON.stringify(funcEntries)}`,
    `[runtime-deps] Func Core Tools candidates=${JSON.stringify(candidates)}`,
  ].join('\n');
}

function writeRuntimeDependencyProbe(lifecycleDir, lifecycleRunId, runtimeDependenciesRoot, probeResult) {
  fs.mkdirSync(lifecycleDir, { recursive: true });
  const lines = [
    '# Runtime dependency probe',
    '',
    `Run ID: ${lifecycleRunId}`,
    `Dependency root: ${runtimeDependenciesRoot}`,
    '',
    '## Required Func Core Tools probes',
    '',
    probeResult,
    '',
    '## Runtime dependency inventory',
    '',
    collectRuntimeDependencyDiagnostics(runtimeDependenciesRoot),
    '',
  ];
  fs.writeFileSync(path.join(lifecycleDir, `runtime-dependency-probe-${lifecycleRunId}.md`), `${lines.join('\n')}\n`);
}

async function cleanupRuntimeDependenciesRoot(runtimeDependenciesRoot) {
  try {
    assertSafeRuntimeDependenciesRoot(runtimeDependenciesRoot);
    await removePathWithRetry(runtimeDependenciesRoot, {
      onRetry: ({ attempts, code, elapsedMs }) =>
        console.warn(
          `[runtime-deps] Retrying isolated dependency cleanup attempt=${attempts} code=${code} elapsedMs=${elapsedMs}: ${runtimeDependenciesRoot}`
        ),
    });
    console.log(`[runtime-deps] Removed isolated dependency root after successful MSN Weather lifecycle: ${runtimeDependenciesRoot}`);
  } catch (error) {
    console.warn(`[runtime-deps] Unable to remove isolated dependency root ${runtimeDependenciesRoot}: ${String(error)}`);
    throw error;
  }
}

function safeReadDirectory(directory) {
  try {
    return fs.existsSync(directory) ? fs.readdirSync(directory).slice(0, 50) : ['<missing>'];
  } catch (error) {
    return [`<error: ${error instanceof Error ? error.message : String(error)}>`];
  }
}

function collectRegenerationProfileLogs(root, childEnv, collector = collectVscodeProfileLogs) {
  const errors = [];
  let profileFiles;
  try {
    profileFiles = fs.readdirSync(root).filter((name) => name.endsWith('-profile.json'));
  } catch (error) {
    return [error];
  }
  for (const file of profileFiles) {
    try {
      const profile = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
      collector('workspaceRegeneration', {
        ...childEnv,
        LA_E2E_CLI_USER_DATA_DIR: profile.profile,
        LA_E2E_CLI_PROFILE_PHASE: profile.phase,
        LA_E2E_CLI_VSCODE_LOG_DIR: path.join(root, 'vscode-logs'),
      });
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

function applyControlledFuncEnvironment(env, controlledFuncDirectory) {
  if (!controlledFuncDirectory) {
    return env;
  }
  const { controlledFuncEnvironment } = require('../out/test/e2e/workspaceMultiRootLaunch');
  return controlledFuncEnvironment(controlledFuncDirectory, env, process.platform);
}

function finalizeVscodeTestChildEnvironment(childEnv, stagedEnvironment, runtimeDependenciesRoot, controlledFuncDirectory) {
  for (const key of Object.keys(childEnv)) {
    if (key.toLowerCase() === 'path') delete childEnv[key];
  }
  Object.assign(childEnv, stagedEnvironment, {
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeDependenciesRoot,
    LA_E2E_RUNTIME_DEPS_ROOT: runtimeDependenciesRoot,
  });
  return applyControlledFuncEnvironment(childEnv, controlledFuncDirectory);
}

function canonicalPathKey(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function assertPathWithinOwnedParent(candidate, parent, description) {
  const relative = path.relative(parent, candidate);
  assert.ok(
    relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    `${description} escapes the owned workspace parent`
  );
}

function resolveDesignTimeStartupBinding(evidence) {
  const startupResource = evidence?.startupResource;
  assert.ok(typeof startupResource === 'string' && startupResource.trim(), 'Design-time startup resource is unavailable');
  assert.ok(path.isAbsolute(startupResource), 'Design-time startup resource must be absolute');
  assert.ok(fs.existsSync(startupResource), 'Design-time startup resource is missing');

  const ownedParent = evidence?.ownedWorkspaceParent;
  assert.ok(typeof ownedParent === 'string' && ownedParent.trim(), 'Design-time owned workspace parent is unavailable');
  assert.ok(path.isAbsolute(ownedParent), 'Design-time owned workspace parent must be absolute');
  assert.ok(fs.existsSync(ownedParent), 'Design-time owned workspace parent is missing');
  assert.ok(fs.statSync(ownedParent).isDirectory(), 'Design-time owned workspace parent is not a directory');

  const startupResourceReal = fs.realpathSync.native(startupResource);
  const ownedParentReal = fs.realpathSync.native(ownedParent);
  assertPathWithinOwnedParent(startupResourceReal, ownedParentReal, 'Design-time startup resource');

  const requiredWorkspace = evidence?.requiredWorkspace;
  assert.ok(typeof requiredWorkspace === 'string' && requiredWorkspace.trim(), 'Design-time required workspace is unavailable');
  assert.ok(path.isAbsolute(requiredWorkspace), 'Design-time required workspace must be absolute');
  assert.ok(fs.existsSync(requiredWorkspace), 'Design-time required workspace is missing');
  const requiredWorkspaceReal = fs.realpathSync.native(requiredWorkspace);
  assert.ok(fs.statSync(requiredWorkspaceReal).isDirectory(), 'Design-time required workspace is not a directory');
  assertPathWithinOwnedParent(requiredWorkspaceReal, ownedParentReal, 'Design-time required workspace');
  assert.ok(fs.existsSync(path.join(requiredWorkspaceReal, 'host.json')), 'Design-time required workspace is not a Logic App project');

  const originalResources = evidence?.resources?.workspaceResources;
  assert.ok(Array.isArray(originalResources) && originalResources.length > 0, 'Original design-time workspace resources are unavailable');
  const matchingOriginalResources = originalResources.flatMap((resource) => {
    try {
      if (typeof resource !== 'string' || !path.isAbsolute(resource) || !fs.existsSync(resource)) return [];
      const real = fs.realpathSync.native(resource);
      return fs.statSync(real).isDirectory() && canonicalPathKey(real) === canonicalPathKey(requiredWorkspaceReal) ? [real] : [];
    } catch {
      return [];
    }
  });
  assert.equal(
    matchingOriginalResources.length,
    1,
    `Design-time required workspace must appear exactly once in original workspace resources; found ${matchingOriginalResources.length}`
  );

  const startupStat = fs.statSync(startupResourceReal);
  if (startupStat.isDirectory()) {
    assert.equal(
      canonicalPathKey(startupResourceReal),
      canonicalPathKey(requiredWorkspaceReal),
      'Design-time folder startup resource differs from the exact required workspace'
    );
    return { startupResource: startupResourceReal, startupWorkspace: requiredWorkspaceReal };
  }
  assert.ok(startupStat.isFile(), 'Design-time startup resource is neither a workspace file nor a folder');
  assert.equal(path.extname(startupResourceReal).toLowerCase(), '.code-workspace', 'Design-time startup file must be a .code-workspace');

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(startupResourceReal, 'utf8'));
  } catch (error) {
    throw new Error(`Design-time startup workspace file is unreadable: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  assert.ok(Array.isArray(parsed?.folders) && parsed.folders.length > 0, 'Design-time startup workspace has no folders');

  const requiredFolderMatches = parsed.folders.flatMap((folder) => {
    try {
      if (!folder || typeof folder !== 'object' || typeof folder.path !== 'string' || !folder.path.trim()) return [];
      const candidate = path.resolve(path.dirname(startupResourceReal), folder.path);
      if (!fs.existsSync(candidate)) return [];
      const real = fs.realpathSync.native(candidate);
      return fs.statSync(real).isDirectory() && canonicalPathKey(real) === canonicalPathKey(requiredWorkspaceReal) ? [real] : [];
    } catch {
      return [];
    }
  });
  assert.equal(
    requiredFolderMatches.length,
    1,
    `Design-time required workspace must appear exactly once in the startup workspace folders; found ${requiredFolderMatches.length}`
  );
  return { startupResource: startupResourceReal, startupWorkspace: requiredWorkspaceReal };
}

function boundedErrorDetails(error, depth = 0) {
  if (depth > 2) return undefined;
  const message = error instanceof Error ? error.message : String(error);
  const details = {
    name: error instanceof Error && error.name ? error.name.slice(0, 80) : 'Error',
    message: message.slice(0, 1024),
  };
  if (error instanceof AggregateError) {
    details.errors = [...error.errors].slice(0, 8).map((nested) => boundedErrorDetails(nested, depth + 1));
  } else if (error instanceof Error && error.cause !== undefined) {
    details.cause = boundedErrorDetails(error.cause, depth + 1);
  }
  return details;
}

function lifecycleCleanupError(processCleanup) {
  const message =
    processCleanup?.error ||
    processCleanup?.lifecycleProducerError ||
    processCleanup?.lifecycleEvidence?.startupResolutionError ||
    processCleanup?.lifecycleAcceptance?.reason;
  return new Error(message ? `Required lifecycle/process cleanup failed: ${message}` : 'Required lifecycle/process cleanup failed');
}

function mergeRequiredFailures(diagnosticsErrors, processCleanupError) {
  return [...diagnosticsErrors, processCleanupError].filter(Boolean);
}

function isLifecycleVerificationClosureAccepted(processCleanup) {
  return (
    processCleanup?.receiptValidated === true &&
    processCleanup.hostOutcomeMatches === true &&
    processCleanup.infrastructureCleanupVerified === true &&
    processCleanup.containmentEmpty === true &&
    Array.isArray(processCleanup.escapedDescendants) &&
    processCleanup.escapedDescendants.length === 0 &&
    processCleanup.rootExitCode === 0 &&
    processCleanup.rootSignal === null &&
    processCleanup.forcedTerminationAttempted !== true
  );
}

async function verifySubsequentLifecycleStartup(
  processCleanup,
  {
    env = process.env,
    controlledFuncDirectory,
    run = runVscodeTest,
    evaluate = evaluateLifecycleAcceptance,
    isAccepted = isProcessCleanupAccepted,
  } = {}
) {
  if (!processCleanup.lifecycleEvidence || evaluate(processCleanup, processCleanup.lifecycleEvidence).product !== 'pending-startup')
    return processCleanup;
  try {
    const domain = processCleanup.lifecycleEvidence.requiredStartupDomain;
    const binding = domain === 'design-time' ? resolveDesignTimeStartupBinding(processCleanup.lifecycleEvidence) : undefined;
    const verificationCode = await run(['--label', 'lifecycleStartupProof'], {
      lifecycleVerificationOnly: true,
      controlledFuncDirectory,
      extraEnv: {
        ...env,
        LA_E2E_CLI_USER_DATA_SUFFIX: `lifecycle-startup-${randomUUID().slice(0, 8)}`,
        LA_E2E_LIFECYCLE_DIR: '',
        LA_E2E_LIFECYCLE_INVOCATION: '',
        LA_E2E_LIFECYCLE_PARENT_DIR: '',
        LA_E2E_LIFECYCLE_PARENT_INVOCATION: '',
        LA_E2E_CLI_STARTUP_RESOURCE: binding?.startupResource || '',
        LA_E2E_CLI_AUTO_START_DESIGN_TIME: domain === 'design-time' ? '1' : '0',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '0',
        LA_E2E_LIFECYCLE_STARTUP_DOMAIN: domain,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: binding?.startupWorkspace || '',
        LA_E2E_CLI_CREATE_WORKSPACE_CASE: '',
        LA_E2E_CLI_CANCEL_CONTEXT: '',
        LA_E2E_CLI_CANCEL_HANDOFF_PATH: '',
        LA_E2E_CLI_REQUIRE_WORKSPACE_CANCEL: '',
        LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION: '',
        LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: '',
        LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: '',
        LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: '',
        LA_E2E_CLI_ORDERED_EVIDENCE_ENABLED: '0',
      },
    });
    assert.equal(verificationCode, 0, 'Actual subsequent native startup verification failed');
    processCleanup.lifecycleEvidence = resolveSubsequentStartup(processCleanup.lifecycleEvidence);
    processCleanup.lifecycleAcceptance = evaluate(processCleanup, processCleanup.lifecycleEvidence);
    if (!isAccepted(processCleanup)) {
      throw new Error(
        processCleanup.lifecycleEvidence.startupResolutionError || 'Actual next startup did not satisfy the original lifecycle evidence'
      );
    }
  } catch (error) {
    processCleanup.lifecycleEvidence.startupResolutionError = error instanceof Error ? error.message : String(error);
    processCleanup.lifecycleEvidence.startupResolutionErrorDetails = boundedErrorDetails(error);
    processCleanup.lifecycleAcceptance = evaluate(processCleanup, processCleanup.lifecycleEvidence);
  }
  return processCleanup;
}

function resolveVscodeTestExtensionsDir(env = process.env, exists = fs.existsSync) {
  if (env.LA_E2E_CLI_EXTENSIONS_DIR) {
    return path.resolve(env.LA_E2E_CLI_EXTENSIONS_DIR);
  }
  const defaultDir = path.resolve(__dirname, '..', '.vscode-test', 'extensions');
  return exists(defaultDir) ? defaultDir : undefined;
}

function resolveActiveVscodeExtensionsDir(env = process.env, exists = fs.existsSync) {
  const preparedDir = resolveVscodeTestExtensionsDir(env, exists);
  if (preparedDir) {
    return preparedDir;
  }
  return path.resolve(__dirname, '..', '.vscode-test', 'extensions');
}

async function runVscodeTest(
  args,
  options = {},
  {
    commandForArgs = getVscodeTestCommand,
    stagedDotnetApi = stagedDotnet,
    spawnContained = spawnContainedProcess,
    captureWorkspaceDiagnostics = captureGeneratedWorkspaceDiagnosticsForRun,
    collectProfileDiagnostics = collectVscodeProfileDiagnosticsForRun,
  } = {}
) {
  const label = getLabelArg(args);
  if (options.lifecycleVerificationOnly === true) {
    assert.equal(label, 'lifecycleStartupProof', 'Lifecycle verification-only execution is reserved for the internal startup verifier');
  }
  const userDataSuffix =
    options.extraEnv?.LA_E2E_CLI_USER_DATA_SUFFIX ?? process.env.LA_E2E_CLI_USER_DATA_SUFFIX ?? `run-${Date.now()}-${process.pid}`;
  const effectiveEnv = { ...process.env, ...(options.extraEnv ?? {}) };
  const extensionsDir = resolveVscodeTestExtensionsDir(effectiveEnv);
  const activeExtensionsDir = resolveActiveVscodeExtensionsDir(effectiveEnv);
  const deferredWorkspaceParent = options.workspaceParent ?? getDeferredCreateWorkspaceParent(label);
  const outputFilter = createOutputFilter();
  const { command, commandArgs } = commandForArgs(args);
  let childEnv = stripRegenerationProbeEnvironment(
    sanitizeInheritedGitCommandConfigEnv({
      ...process.env,
      LA_E2E_CLI_LABEL: label ?? '',
      LA_E2E_CLI_USER_DATA_SUFFIX: userDataSuffix,
      ...(extensionsDir ? { LA_E2E_CLI_EXTENSIONS_DIR: extensionsDir } : {}),
      LA_E2E_CLI_ACTIVE_EXTENSIONS_DIR: activeExtensionsDir,
      ...(options.visibleDelayMs ? { LA_E2E_CLI_VISIBLE_DELAY_MS: options.visibleDelayMs } : {}),
      ...(deferredWorkspaceParent
        ? {
            LA_E2E_CLI_CREATE_WORKSPACE_PARENT: deferredWorkspaceParent,
            LA_E2E_CLI_DEFER_WORKSPACE_CLEANUP: '1',
          }
        : {}),
      ...(options.extraEnv ?? {}),
    })
  );
  const runtimeDependenciesRoot = stagedDotnetApi.resolveRuntimeDependenciesRoot(childEnv).root;
  childEnv = stagedDotnetApi.normalizeProvisionedEnvironment(runtimeDependenciesRoot, childEnv);
  const dotnetAdmission = stagedDotnetApi.ensureStagedDotnetSdk(runtimeDependenciesRoot, childEnv);
  process.env.LA_E2E_RUNTIME_DEPS_ROOT = runtimeDependenciesRoot;
  process.env.LA_E2E_DOTNET_STAGE_OWNER = dotnetAdmission.ownerToken;
  const stagedEnvironment = stagedDotnetApi.stagedDotnetEnvironment(dotnetAdmission, childEnv);
  childEnv = finalizeVscodeTestChildEnvironment(childEnv, stagedEnvironment, runtimeDependenciesRoot, options.controlledFuncDirectory);
  const cancelRequired =
    cancelCheck.required(childEnv) &&
    label === 'createWorkspaceCoreMatrix' &&
    childEnv.LA_E2E_CLI_CREATE_WORKSPACE_CASE === 'standard-stateful';
  const regenerationRequired = childEnv.LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION === '1';
  if (
    regenerationRequired &&
    (cancelRequired || label !== 'createWorkspaceCoreMatrix' || childEnv.LA_E2E_CLI_CREATE_WORKSPACE_CASE !== 'standard-stateful')
  ) {
    throw new Error('Regeneration requires its isolated Standard Stateful wizard; it cannot share the Cancel supplement or other labels.');
  }

  const regenerationContext = regenerationRequired
    ? cancelCheck.prepareCancelContext(
        {
          ...childEnv,
          LA_E2E_CLI_CANCEL_DIAGNOSTICS_DIR:
            childEnv.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR ||
            path.join(__dirname, '..', '.vscode-test', `workspace-regeneration-${userDataSuffix}`),
        },
        deferredWorkspaceParent
      )
    : undefined;
  const cancelContext = cancelRequired
    ? cancelCheck.prepareCancelContext(
        {
          ...childEnv,
          LA_E2E_CLI_CANCEL_DIAGNOSTICS_DIR:
            childEnv.LA_E2E_CLI_CANCEL_DIAGNOSTICS_DIR ||
            path.join(childEnv.LA_E2E_CLI_EVIDENCE_DIR || path.join(__dirname, '..', '.vscode-test'), `workspace-cancel-${userDataSuffix}`),
        },
        deferredWorkspaceParent
      )
    : undefined;
  if (regenerationContext) {
    if (childEnv.LA_E2E_CLI_DIAGNOSTIC_ONLY === 'true') {
      regenerationContext.identity = regenerationDiagnosticIdentity(childEnv);
    }
    beginDirectRegenerationEvidence(regenerationContext);
    const runtime = require('../out/test/e2e/workspaceArtifactRegenerationRuntime');
    regenerationContext.runtimeAdmission = {
      root: runtime.initializeRegenerationRuntimeRoot(childEnv.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT),
      sourceSettingsPath: path.join(getVscodeUserDataDir(childEnv), 'User', 'settings.json'),
    };
    // Persist the admission before starting the original wizard host. The host
    // must capture actual VS Code global configuration, not environment guesses.
    fs.writeFileSync(path.join(regenerationContext.root, 'invocation.json'), `${JSON.stringify(regenerationContext)}\n`);
  }
  // The existing validated wizard handoff is shared, not the Cancel observation
  // or its private mapping. No extra fixture generation or Code download occurs.
  const wizardHandoffContext = cancelContext || regenerationContext;
  if (wizardHandoffContext) {
    childEnv.LA_E2E_CLI_CANCEL_HANDOFF_PATH = wizardHandoffContext.handoffPath;
    childEnv.LA_E2E_CLI_CANCEL_CONTEXT = JSON.stringify(wizardHandoffContext);
  }
  if (regenerationContext && !childEnv.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH) {
    writeSuiteTerminalResult(childEnv, {
      label: 'workspaceArtifactRegeneration',
      complete: false,
      cleanupVerified: false,
      originalProcessClosureVerified: false,
      processClosureProof: 'original-identities-unverified',
      exitCode: null,
      signal: null,
      lifecycleFinalized: false,
      phaseResults: [],
    });
  }
  const wizardEnv = Object.fromEntries(Object.entries(childEnv).filter(([key]) => key.toUpperCase() !== 'LA_E2E_CLI_DIAGNOSTIC_ONLY'));
  const launch = spawnContained(command, commandArgs, {
    env: wizardEnv,
    lifecycleVerificationOnly: options.lifecycleVerificationOnly === true,
  });
  const { child } = launch;
  const lifecycleEvidenceRouteError = notifyLifecycleEvidenceRoute(options, launch);
  const profileLogEnv = {
    ...childEnv,
    LA_E2E_CLI_PROFILE_ROLE: options.lifecycleVerificationOnly === true ? 'verifier' : 'primary',
    LA_E2E_CLI_PROFILE_LIFECYCLE_INVOCATION: launch.diagnosticInvocation,
  };

  let output = '';

  child.stdout.on('data', (data) => {
    const text = data.toString();
    output += text;
    process.stdout.write(outputFilter.filter(text));
  });

  child.stderr.on('data', (data) => {
    const text = data.toString();
    output += text;
    process.stderr.write(outputFilter.filter(text));
  });

  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', async (hostCode, hostSignal) => {
      let processCleanup;
      try {
        processCleanup = launch.readClosure(hostCode, hostSignal);
      } catch (error) {
        markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
        reject(error);
        return;
      }
      if (
        processCleanup.lifecycleAcceptance?.product === 'pending-startup' &&
        options.lifecycleVerificationOnly !== true &&
        options.deferLifecycleStartup !== true
      ) {
        await verifySubsequentLifecycleStartup(processCleanup, { env: childEnv, controlledFuncDirectory: options.controlledFuncDirectory });
      }
      const lifecycleVerificationClosureAccepted =
        options.lifecycleVerificationOnly === true && isLifecycleVerificationClosureAccepted(processCleanup);
      const processCleanupCanContinue = canContinueAfterProcessCleanup(processCleanup) || lifecycleVerificationClosureAccepted;
      // Pending startup permits the real next phase to execute, never terminal
      // acceptance. Keep native host outcomes on the closure, including 125.
      const code = processCleanupCanContinue ? processCleanup.rootExitCode : hostCode;
      const signal = processCleanupCanContinue ? processCleanup.rootSignal : hostSignal;
      const remainingOutput = outputFilter.flush();
      if (remainingOutput) {
        process.stdout.write(remainingOutput);
      }
      let diagnosticsError;
      const diagnosticsErrors = [];
      if (lifecycleEvidenceRouteError) {
        diagnosticsErrors.push(lifecycleEvidenceRouteError);
      }
      let processCleanupError;
      if (!processCleanupCanContinue) {
        processCleanupError = lifecycleCleanupError(processCleanup);
        markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
      }
      const requiredFailures = () => mergeRequiredFailures(diagnosticsErrors, processCleanupError);
      let cleanupLedger;
      let cancelResult;
      let cancelError;
      let regenerationResult;
      let regenerationApi;
      let regenerationError;
      let regenerationWizardVerified = false;
      let regenerationEvidenceVerified = false;
      let msnBodyAssertionsPassed;
      if (regenerationContext) {
        const previousScreenshotDir = process.env.LA_E2E_CLI_SCREENSHOT_DIR;
        const previousDebugPort = process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT;
        try {
          if (code !== 0 || signal) {
            throw new Error('Original wizard host failed; regeneration cannot be credited');
          }
          process.env.LA_E2E_CLI_SCREENSHOT_DIR = path.join(regenerationContext.root, 'screenshots');
          process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT = childEnv.LA_E2E_CLI_REMOTE_DEBUGGING_PORT || '9514';
          regenerationApi = require('../out/test/e2e/workspaceArtifactRegeneration.test');
          const originalHandoff = JSON.parse(fs.readFileSync(regenerationContext.handoffPath, 'utf8'));
          const handoff = {
            ...cancelCheck.adaptCancelHandoff(originalHandoff, regenerationContext),
            runtimeSettings: originalHandoff.runtimeSettings,
          };
          require('../out/test/e2e/workspaceArtifactRegenerationRuntime').verifyRegenerationRuntimeSettings(
            handoff.runtimeSettings,
            regenerationContext
          );
          regenerationWizardVerified = true;
          regenerationResult = await regenerationApi.runWorkspaceArtifactRegeneration(regenerationContext, handoff, {
            ...childEnv,
            LA_E2E_CLI_REMOTE_DEBUGGING_PORT: process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT,
          });
          if (!regenerationResult.observationPassed) {
            throw new Error(`Required regeneration observation failed: ${regenerationResult.errors.join('; ')}`);
          }
        } catch (error) {
          regenerationError = error;
          markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
          fs.writeFileSync(
            regenerationContext.resultPath,
            `${JSON.stringify(regenerationResult || { scenario: 'workspace-artifact-regeneration', complete: false, errors: [String(error)] }, null, 2)}\n`
          );
          console.error(`[workspace-regeneration] ${String(error)}`);
        } finally {
          diagnosticsErrors.push(...collectRegenerationProfileLogs(regenerationContext.root, childEnv));
          publishRegenerationDiagnosticAggregate(regenerationContext.root, childEnv);
          if (previousScreenshotDir === undefined) {
            delete process.env.LA_E2E_CLI_SCREENSHOT_DIR;
          } else {
            process.env.LA_E2E_CLI_SCREENSHOT_DIR = previousScreenshotDir;
          }
          if (previousDebugPort === undefined) {
            delete process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT;
          } else {
            process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT = previousDebugPort;
          }
        }
      }
      if (cancelContext) {
        try {
          if (code !== 0 || signal) {
            throw new Error('Original wizard host failed; supplementary Cancel cannot be credited');
          }
          cancelResult = await cancelCheck.runCancelSupplement(cancelContext, childEnv, collectVscodeProfileLogs, spawnContainedProcess);
        } catch (error) {
          cancelError = error;
          cancelResult = {
            schemaVersion: 1,
            scenario: 'workspace-prompt-cancel',
            invocation: cancelContext.invocation,
            identity: cancelContext.identity,
            invocationCount: 0,
            observationPassed: false,
            originalCodeClose: null,
            errors: [String(error)],
            complete: false,
          };
          console.error(`[workspace-cancel] ${String(error)}`);
        }
      }
      try {
        const workspaceDiagnostics = captureWorkspaceDiagnostics({
          env: childEnv,
          label,
          outcome: code === 0 ? 'success' : 'failure',
          ownedRoots: [deferredWorkspaceParent].filter(Boolean),
          lifecycleInvocation: launch.diagnosticInvocation,
        });
        assertRunDiagnosticResult(workspaceDiagnostics, 'generated-workspace', launch.diagnosticInvocation);
      } catch (error) {
        diagnosticsError = error;
        diagnosticsErrors.push(error);
        markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
        console.error(
          `[generated-workspace-diagnostics] Failed to capture generated workspace diagnostics; preserving owned workspace data: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      try {
        const profileDiagnostics = collectProfileDiagnostics({
          label,
          env: profileLogEnv,
          lifecycleInvocation: launch.diagnosticInvocation,
        });
        assertRunDiagnosticResult(profileDiagnostics, 'profile-logs', launch.diagnosticInvocation);
      } catch (error) {
        diagnosticsError = error;
        diagnosticsErrors.push(error);
        markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
        console.error(
          `[vscode-test-cli] Failed to capture required VS Code profile diagnostics: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      const matchedPattern = forbiddenOutputPatterns.find(({ pattern }) => pattern.test(output));
      if (regenerationContext && regenerationResult && regenerationApi) {
        try {
          regenerationApi.assertWorkspaceArtifactRegenerationEvidence(regenerationContext, regenerationResult, [
            ...requiredFailures(),
            ...(regenerationError ? [regenerationError] : []),
            ...(matchedPattern ? [matchedPattern.name] : []),
          ]);
          regenerationEvidenceVerified = true;
        } catch (error) {
          regenerationError = error;
          markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
          console.error(`[workspace-regeneration] Required pre-cleanup evidence validation failed: ${String(error)}`);
        }
      }
      if (label === 'msnWeatherLifecycle' && childEnv.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE === 'msn-weather-run') {
        try {
          msnBodyAssertionsPassed = require('./msn-cleanup-diagnostics').readMsnBodyAssertions({
            outputDir: childEnv.LA_E2E_CLI_MSN_DIAGNOSTICS_DIR,
            invocation: childEnv.LA_E2E_CLI_MSN_LIFECYCLE_INVOCATION,
          });
        } catch (error) {
          diagnosticsError = error;
          diagnosticsErrors.push(error);
          markOwnedWorkspaceParentsWithDiagnosticFailure(childEnv, [deferredWorkspaceParent].filter(Boolean));
        }
      }
      const retainWorkspaceForOuterContainment = shouldRetainDeferredWorkspaceForOuterContainment(options, childEnv, regenerationContext);
      cleanupLedger = retainWorkspaceForOuterContainment
        ? {
            verified: fs.existsSync(deferredWorkspaceParent),
            action: childEnv.LA_E2E_CLI_MULTI_ROOT_HANDOFF ? 'retained-for-multi-root' : 'retained-for-outer-containment',
            reason: childEnv.LA_E2E_CLI_MULTI_ROOT_HANDOFF
              ? 'Final cleanup belongs to the supplementary family after its original regular window closes.'
              : 'Final cleanup belongs to the outer native containment owner after retained process closure is verified.',
          }
        : await cleanupDeferredWorkspaceAfterCancel(deferredWorkspaceParent, childEnv, cancelResult || regenerationResult);
      const phaseId =
        options.multiRootCreatePhase && childEnv.LA_E2E_CLI_MULTI_ROOT_HANDOFF
          ? 'workspaceMultiRoot:create'
          : getSuitePhaseId(label, childEnv);
      const diagnosticsErrorMessage = diagnosticsError
        ? diagnosticsError instanceof Error
          ? diagnosticsError.message
          : String(diagnosticsError)
        : '';
      const requiredFailureList = requiredFailures();
      const requiredFailureMessage = requiredFailureList
        .map((error) => (error instanceof Error ? error.message : String(error)))
        .join('; ');
      if (cancelContext) {
        try {
          cancelResult.originalWizardClose = { code, signal };
          cancelCheck.finalizeCancelResult(cancelContext, cancelResult, cleanupLedger, requiredFailures());
          cancelCheck.assertCancelResult(cancelResult, cancelContext.root, cancelContext.identity);
        } catch (error) {
          cancelError = error;
          console.error(`[workspace-cancel] Required supplementary acceptance failed: ${String(error)}`);
        }
      }
      if (regenerationContext && regenerationResult && regenerationApi) {
        try {
          assert.equal(regenerationEvidenceVerified, true, 'Pre-cleanup regeneration evidence was not verified');
          regenerationApi.finalizeWorkspaceArtifactRegeneration(regenerationContext, regenerationResult, cleanupLedger, [
            ...requiredFailures(),
            ...(regenerationError ? [regenerationError] : []),
            ...(matchedPattern ? [matchedPattern.name] : []),
          ]);
        } catch (error) {
          regenerationError = error;
          console.error(`[workspace-regeneration] Required final acceptance failed: ${String(error)}`);
        }
      }
      const phasePassed =
        code === 0 &&
        cleanupLedger.verified === true &&
        requiredFailureList.length === 0 &&
        !matchedPattern &&
        !cancelError &&
        !regenerationError;
      if (regenerationContext) {
        const errors = [
          ...requiredFailures().map(String),
          ...(regenerationError ? [String(regenerationError)] : []),
          ...(matchedPattern ? [matchedPattern.name] : []),
          ...(regenerationResult?.errors || []),
        ];
        const regenerationPhases = regenerationApi
          ? regenerationApi.buildRegenerationPhaseResults({
              wizard: {
                code,
                signal,
                verified: regenerationWizardVerified,
                mochaPassingCount: getMochaPassingCount(output),
              },
              hosts: regenerationResult?.hosts || [],
              complete: regenerationResult?.complete === true && phasePassed,
              cleanupVerified: cleanupLedger.verified,
              errors,
            })
          : [
              {
                label: 'workspaceArtifactRegeneration',
                phaseId: 'workspaceArtifactRegeneration:create',
                exitCode: code,
                signal,
                complete: false,
                diagnosticsError: errors.join('; '),
                cleanupVerified: cleanupLedger.verified,
                mochaPassingCount: getMochaPassingCount(output),
                ogfScenarios: [],
              },
            ];
        for (const phase of regenerationPhases) {
          writeSuitePhaseResult(childEnv, { ...phase, cleanupLedger });
        }
        if (shouldFinalizeRegenerationStageEvidence(childEnv)) {
          try {
            const terminal = publishRegenerationStageEvidence(regenerationContext, regenerationResult, regenerationPhases, cleanupLedger);
            assertRegenerationStageEvidence(regenerationContext.root, regenerationContext.identity);
            writeDirectRegenerationEvidence(regenerationContext, terminal, cleanupLedger);
          } catch (error) {
            regenerationError = error;
            console.error(`[workspace-regeneration] Strict family staging evidence failed: ${String(error)}`);
            if (regenerationResult) {
              regenerationResult.complete = false;
              regenerationResult.errors.push(String(error));
              try {
                const terminal = publishRegenerationStageEvidence(
                  regenerationContext,
                  regenerationResult,
                  regenerationPhases,
                  cleanupLedger
                );
                writeDirectRegenerationEvidence(regenerationContext, terminal, cleanupLedger);
              } catch (publishError) {
                console.error(`[workspace-regeneration] Failed to retain unsuccessful staging result: ${String(publishError)}`);
              }
            }
          }
        }
      } else if (options.lifecycleVerificationOnly !== true) {
        writeSuitePhaseResult(childEnv, {
          phaseId,
          label,
          exitCode: code,
          signal,
          cleanupVerified: cleanupLedger.verified,
          diagnosticsError: requiredFailureMessage || diagnosticsErrorMessage,
          lifecycleError: processCleanupError?.message || '',
          complete: phasePassed,
          cleanupLedger,
          processCleanup,
          mochaPassingCount: getMochaPassingCount(output),
          ogfScenarios: buildOgfScenariosForPhase(phaseId, childEnv, { passed: phasePassed }),
          ...(msnBodyAssertionsPassed !== undefined ? { bodyAssertionsPassed: msnBodyAssertionsPassed } : {}),
        });
      }

      if (requiredFailureList.length > 0) {
        reject(
          new AggregateError(requiredFailureList, 'Required original workspace/profile diagnostics, lifecycle routing or cleanup failed')
        );
        return;
      }
      if (cancelError) {
        reject(cancelError);
        return;
      }
      if (regenerationError) {
        reject(regenerationError);
        return;
      }
      if (matchedPattern) {
        reject(new Error(`\n[activation-smoke] Failed because VS Code output contained: ${matchedPattern.name}`));
        return;
      }
      if (code === null || typeof code !== 'number') {
        reject(new Error(`Process exited without a numeric exit code${signal ? ` (signal: ${signal})` : ''}`));
        return;
      }
      if (code !== 0) {
        reject(new Error(`Exit code: ${code}`));
        return;
      }

      resolve(0);
    });
  });
}

function getVscodeTestCommand(args) {
  if (process.platform === 'win32') {
    return { command: process.env.ComSpec ?? 'cmd.exe', commandArgs: ['/d', '/s', '/c', 'vscode-test', ...args] };
  }

  return { command: 'vscode-test', commandArgs: args };
}

function shouldRetainDeferredWorkspaceForOuterContainment(options, env, regenerationContext) {
  return (
    options.retainWorkspaceForSupplement === true &&
    (Boolean(env.LA_E2E_CLI_MULTI_ROOT_HANDOFF) || (Boolean(regenerationContext) && env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1'))
  );
}

function shouldFinalizeRegenerationStageEvidence(env) {
  return !(env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1' && Boolean(env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH));
}

function assertRunDiagnosticResult(result, kind, lifecycleInvocation) {
  try {
    const artifactPath = result?.artifactPath;
    assert.ok(typeof artifactPath === 'string' && path.isAbsolute(artifactPath));
    const stat = fs.lstatSync(artifactPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024);
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
    assert.equal(artifact.schemaVersion, 1);
    assert.equal(artifact.kind, kind);
    assert.equal(artifact.verified, true);
    assert.equal(artifact.lifecycleInvocation, sanitizeDiagnosticLifecycleInvocation(lifecycleInvocation));
  } catch {
    throw new Error(`Required ${kind} diagnostics were not verified for the current lifecycle invocation`);
  }
  return result;
}

function sanitizeDiagnosticLifecycleInvocation(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error('Diagnostic lifecycle invocation is invalid');
  }
  return value.toLowerCase();
}

function writeRunDiagnosticArtifact(artifactPath, kind, lifecycleInvocation) {
  const artifact = {
    schemaVersion: 1,
    kind,
    verified: true,
    lifecycleInvocation: sanitizeDiagnosticLifecycleInvocation(lifecycleInvocation),
  };
  fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
  fs.writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, { flag: 'wx' });
  return { artifactPath };
}

function captureGeneratedWorkspaceDiagnosticsForRun(context) {
  const result = captureGeneratedWorkspaceDiagnostics(context);
  if (result?.artifactPath) {
    return result;
  }
  return writeRunDiagnosticArtifact(
    path.join(
      getGeneratedWorkspaceSnapshotRoot(),
      'run-receipts',
      `${sanitizeDiagnosticLifecycleInvocation(context.lifecycleInvocation)}.json`
    ),
    'generated-workspace',
    context.lifecycleInvocation
  );
}

function captureGeneratedWorkspaceDiagnostics({ env, label, outcome, ownedRoots = [], lifecycleInvocation }) {
  if (!shouldCaptureGeneratedWorkspaceDiagnostics(env, label, ownedRoots)) {
    return;
  }

  const sanitizedLifecycleInvocation = lifecycleInvocation ? sanitizeDiagnosticLifecycleInvocation(lifecycleInvocation) : undefined;
  const scenario = sanitizeEnvSegment(env.LA_E2E_CLI_VSCODE_LOG_ARTIFACT_LABEL || label || 'default');
  const phase = sanitizeEnvSegment(env.LA_E2E_CLI_PROFILE_PHASE || env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE || label || 'run');
  const destinationRoot = getGeneratedWorkspaceSnapshotRoot();
  const snapshotName = `${scenario}__${phase}__${outcome}__${Date.now()}`;
  const snapshotRoot = path.join(destinationRoot, snapshotName);
  const workspaceRoot = path.join(snapshotRoot, 'workspaces');
  const manifestPaths = [env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST].filter((candidate) => candidate?.trim());
  const trustedRoots = [...ownedRoots, env.LA_E2E_CLI_WORKSPACE_PARENT, env.LA_E2E_CLI_CREATE_WORKSPACE_PARENT].filter((candidate) =>
    candidate?.trim()
  );
  const trustedRootRecords = collectTrustedSnapshotRootRecords(trustedRoots);
  const sources = collectGeneratedWorkspaceSnapshotSources({
    manifestPaths,
    ownedRoots: [env.LA_E2E_CLI_WORKSPACE_PARENT, env.LA_E2E_CLI_CREATE_WORKSPACE_PARENT, ...ownedRoots].filter((candidate) =>
      candidate?.trim()
    ),
    lifecycleCaseJson: env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CASE,
  });
  const snapshots = [];
  const skipped = [];

  fs.rmSync(snapshotRoot, { recursive: true, force: true });
  fs.mkdirSync(workspaceRoot, { recursive: true });

  for (const source of sources) {
    const resolvedSource = path.resolve(source.path);
    const trustedRoot = findTrustedSnapshotRoot(resolvedSource, trustedRootRecords);
    if (!trustedRoot) {
      skipped.push({
        source: source.path,
        reason: 'source is outside wrapper-created owned roots',
      });
      continue;
    }

    if (!fs.existsSync(resolvedSource)) {
      skipped.push({ source: source.path, reason: 'source path does not exist' });
      continue;
    }

    const destinationName = uniqueSnapshotName(workspaceRoot, source.label || path.basename(resolvedSource) || 'workspace');
    const destination = path.join(workspaceRoot, destinationName);
    const copyResult = copyGeneratedWorkspaceSnapshot(resolvedSource, destination, trustedRoot);
    snapshots.push({
      label: source.label || destinationName,
      kind: source.kind,
      sourcePath: resolvedSource,
      trustedRoot: trustedRoot.root,
      relativeSnapshotPath: path.relative(snapshotRoot, destination),
      copiedFiles: copyResult.copiedFiles,
      skippedFiles: copyResult.skippedFiles,
      redactedFiles: copyResult.redactedFiles,
      bytes: copyResult.bytes,
      msnWeatherLocalSettingsEvidence: collectMsnWeatherLocalSettingsEvidence(destination, snapshotRoot),
    });
  }

  if (snapshots.length === 0) {
    const reason = getNoGeneratedWorkspaceSnapshotReason({ env, label, trustedRootRecords, sources, skipped });
    fs.writeFileSync(path.join(snapshotRoot, 'no-workspace-created.txt'), `${reason}\n`);
    skipped.push({ source: '<none>', reason });
  }

  const rejectedSources = skipped.filter((entry) => entry.reason === 'source is outside wrapper-created owned roots');
  const isRunPhase = phase.toLowerCase().includes('run') || (env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE || '').toLowerCase().includes('run');
  const hasOnlyRejectedDiscoveredRunSources = isRunPhase && snapshots.length === 0 && sources.length > 0 && rejectedSources.length > 0;

  const metadata = {
    capturedAt: new Date().toISOString(),
    label: label || '',
    phase,
    scenario,
    outcome,
    platform: process.platform,
    arch: process.arch,
    ...(sanitizedLifecycleInvocation ? { lifecycleInvocation: sanitizedLifecycleInvocation } : {}),
    sourceWorkspacePaths: sources.map((source) => source.path),
    trustedRoots: trustedRootRecords.map((root) => root.root),
    manifestPaths,
    snapshots,
    skipped,
    notes: [
      'Snapshot reflects files on disk at VS Code host exit; unsaved designer canvas state may be missing if failure happened before save.',
      'Secrets are recursively redacted from allowlisted JSON/text project files; unhandled or credential-bearing formats are omitted.',
      'Excluded bulky/generated folders include .git, node_modules, bin, obj, .vscode-test, VS Code user storage, extensions, and files over 1 MiB.',
    ],
  };
  writeGeneratedWorkspaceSnapshotIndex(snapshotRoot, metadata);
  appendGeneratedWorkspaceRootIndex(destinationRoot, snapshotName, metadata);
  const diagnosticReceipt = sanitizedLifecycleInvocation
    ? writeRunDiagnosticArtifact(path.join(snapshotRoot, 'diagnostic-receipt.json'), 'generated-workspace', sanitizedLifecycleInvocation)
    : undefined;
  console.log(`[generated-workspace-diagnostics] Captured ${snapshots.length} workspace snapshot(s): ${snapshotRoot}`);
  if (hasOnlyRejectedDiscoveredRunSources) {
    markOwnedWorkspaceParentsWithDiagnosticFailure(env, ownedRoots);
    throw new Error(
      [
        'Generated workspace diagnostics rejected discovered workspace source(s) outside wrapper-created owned roots.',
        'The run phase must carry LA_E2E_CLI_WORKSPACE_PARENT/LA_E2E_CLI_CREATE_WORKSPACE_PARENT from the create phase; manifest or case paths alone are not trusted.',
        `Rejected sources: ${rejectedSources.map((entry) => entry.source).join(', ')}`,
      ].join(' ')
    );
  }
  return diagnosticReceipt;
}

function getNoGeneratedWorkspaceSnapshotReason({ env, label, trustedRootRecords, sources = [], skipped = [] }) {
  if (label === 'createWorkspaceBehavior') {
    return [
      'createWorkspaceBehavior intentionally validates Create Workspace wizard content, field validation, review/back, and app-type cleanup without clicking Create.',
      'No generated Logic App project/workspace is expected for this label.',
    ].join(' ');
  }

  const rejectedSources = skipped.filter((entry) => entry.reason === 'source is outside wrapper-created owned roots');
  if (sources.length > 0 && rejectedSources.length > 0) {
    return [
      'generated workspace source(s) were discovered but rejected because no matching wrapper-created owned root was registered for this phase.',
      'This usually means the run phase did not carry LA_E2E_CLI_WORKSPACE_PARENT/LA_E2E_CLI_CREATE_WORKSPACE_PARENT from the create phase; manifest or case paths alone are not trusted.',
      `Rejected sources: ${rejectedSources.map((entry) => entry.source).join(', ')}`,
    ].join(' ');
  }

  if (trustedRootRecords.length === 0 && env.LA_E2E_CLI_PRESERVE_WORKSPACES === '1') {
    return 'workspace cleanup is preserved and no harness-owned snapshot root was registered for this phase';
  }

  if (trustedRootRecords.length === 0) {
    return 'no workspace created before this phase (for example, bootstrap failed before create)';
  }

  return 'no snapshot-eligible generated workspace files were found under registered roots';
}

function shouldCaptureGeneratedWorkspaceDiagnostics() {
  return true;
}

function getGeneratedWorkspaceSnapshotRoot() {
  return path.resolve(
    process.env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR ||
      path.join(__dirname, '..', '.vscode-test', generatedWorkspaceSnapshotDirectoryName)
  );
}

function collectGeneratedWorkspaceSnapshotSources({ manifestPaths = [], ownedRoots = [], lifecycleCaseJson }) {
  const sources = [];

  for (const source of getWorkspaceSourcesFromLifecycleCase(lifecycleCaseJson)) {
    sources.push(source);
  }

  for (const manifestPath of manifestPaths) {
    for (const source of getWorkspaceSourcesFromManifestPath(manifestPath)) {
      sources.push(source);
    }
  }

  for (const ownedRoot of ownedRoots) {
    sources.push(...getWorkspaceSourcesFromOwnedRoot(ownedRoot));
  }

  const seen = new Set();
  return sources.filter((source) => {
    const key = normalizeSnapshotPathKey(source.path);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function getWorkspaceSourcesFromLifecycleCase(lifecycleCaseJson) {
  if (!lifecycleCaseJson?.trim()) {
    return [];
  }

  try {
    const entry = JSON.parse(lifecycleCaseJson);
    return getWorkspaceSourcesFromManifestEntries([entry], 'lifecycle-case');
  } catch (error) {
    console.warn(`[generated-workspace-diagnostics] Unable to parse lifecycle case JSON: ${String(error)}`);
    return [];
  }
}

function getWorkspaceSourcesFromManifestPath(manifestPath) {
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    return [];
  }

  try {
    const entries = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    return getWorkspaceSourcesFromManifestEntries(Array.isArray(entries) ? entries : [entries], `manifest:${manifestPath}`);
  } catch (error) {
    console.warn(`[generated-workspace-diagnostics] Unable to parse workspace manifest ${manifestPath}: ${String(error)}`);
    return [];
  }
}

function getWorkspaceSourcesFromManifestEntries(entries, kind) {
  return entries
    .map((entry, index) => {
      const workspacePath = entry?.workspaceDir || entry?.wsDir || entry?.parentDir;
      if (typeof workspacePath !== 'string' || !workspacePath.trim()) {
        return undefined;
      }

      return {
        kind,
        label: sanitizeEnvSegment(entry.label || entry.wsName || `workspace-${index + 1}`),
        path: workspacePath,
      };
    })
    .filter(Boolean);
}

function getWorkspaceSourcesFromOwnedRoot(ownedRoot) {
  if (!ownedRoot || !fs.existsSync(ownedRoot)) {
    return [];
  }

  if (looksLikeGeneratedWorkspaceRoot(ownedRoot)) {
    return [
      {
        kind: 'owned-root',
        label: sanitizeEnvSegment(path.basename(ownedRoot)),
        path: ownedRoot,
      },
    ];
  }

  const entries = fs.readdirSync(ownedRoot, { withFileTypes: true });
  if (entries.length === 0) {
    return [];
  }

  return entries
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => ({
      kind: 'owned-root-child',
      label: sanitizeEnvSegment(entry.name),
      path: path.join(ownedRoot, entry.name),
    }));
}

function looksLikeGeneratedWorkspaceRoot(directory) {
  if (!fs.existsSync(directory) || !fs.lstatSync(directory).isDirectory()) {
    return false;
  }

  const entries = fs.readdirSync(directory);
  return entries.some((entry) => entry.endsWith('.code-workspace')) || fs.existsSync(path.join(directory, 'host.json'));
}

function collectTrustedSnapshotRootRecords(roots) {
  const seen = new Set();
  const records = [];
  for (const root of roots) {
    if (!root?.trim()) {
      continue;
    }

    const resolvedRoot = path.resolve(root);
    const key = normalizeSnapshotPathKey(resolvedRoot);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    if (!fs.existsSync(resolvedRoot)) {
      continue;
    }

    const stat = fs.lstatSync(resolvedRoot);
    if (stat.isSymbolicLink()) {
      throw new Error(`Generated workspace trusted root is a symlink/reparse point and cannot be snapshotted safely: ${resolvedRoot}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Generated workspace trusted root is not a directory: ${resolvedRoot}`);
    }

    records.push({
      root: resolvedRoot,
      realRoot: fs.realpathSync(resolvedRoot),
    });
  }
  return records;
}

function findTrustedSnapshotRoot(sourcePath, trustedRootRecords) {
  const resolvedSource = path.resolve(sourcePath);
  for (const record of trustedRootRecords) {
    if (!isPathInsideSnapshotRoot(resolvedSource, record.root)) {
      continue;
    }

    if (!fs.existsSync(resolvedSource)) {
      return record;
    }

    const stat = fs.lstatSync(resolvedSource);
    if (stat.isSymbolicLink()) {
      throw new Error(`Generated workspace snapshot source is a symlink/reparse point and cannot be trusted: ${resolvedSource}`);
    }

    const realSource = fs.realpathSync(resolvedSource);
    if (!isPathInsideSnapshotRoot(realSource, record.realRoot)) {
      throw new Error(`Generated workspace snapshot source escapes trusted root: ${resolvedSource}`);
    }
    return record;
  }
  return undefined;
}

function isPathInsideSnapshotRoot(candidatePath, rootPath) {
  const resolvedCandidate = path.resolve(candidatePath);
  const resolvedRoot = path.resolve(rootPath);
  if (normalizeSnapshotPathKey(resolvedCandidate) === normalizeSnapshotPathKey(resolvedRoot)) {
    return true;
  }
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  return Boolean(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

function normalizeSnapshotPathKey(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function copyGeneratedWorkspaceSnapshot(source, destination, trustedRootRecord = createStandaloneTrustedSnapshotRootRecord(source)) {
  const sourceStat = fs.lstatSync(source);
  if (sourceStat.isSymbolicLink()) {
    throw new Error(`Generated workspace snapshot source is a symlink/reparse point and cannot be copied safely: ${source}`);
  }

  const resolvedSource = path.resolve(source);
  const realSource = fs.realpathSync(resolvedSource);
  if (
    !isPathInsideSnapshotRoot(resolvedSource, trustedRootRecord.root) ||
    !isPathInsideSnapshotRoot(realSource, trustedRootRecord.realRoot)
  ) {
    throw new Error(`Generated workspace snapshot source is outside the trusted owned root: ${source}`);
  }

  const result = {
    bytes: 0,
    copiedFiles: 0,
    redactedFiles: 0,
    skippedFiles: [],
  };
  fs.mkdirSync(destination, { recursive: true });
  copyGeneratedWorkspaceEntry(resolvedSource, resolvedSource, destination, result, trustedRootRecord.realRoot);
  if (result.skippedFiles.length > 0) {
    fs.writeFileSync(
      path.join(destination, 'SNAPSHOT_SKIPPED_FILES.md'),
      `${result.skippedFiles.map((entry) => `- ${entry}`).join('\n')}\n`
    );
  }
  return result;
}

function createStandaloneTrustedSnapshotRootRecord(source) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    throw new Error(`Generated workspace snapshot source is a symlink/reparse point and cannot be trusted: ${source}`);
  }
  const resolvedSource = path.resolve(source);
  return {
    root: resolvedSource,
    realRoot: fs.realpathSync(resolvedSource),
  };
}

function copyGeneratedWorkspaceEntry(root, current, destination, result, trustedRealRoot) {
  const relative = path.relative(root, current);
  const displayRelative = relative || '.';
  const stat = fs.lstatSync(current);
  if (stat.isSymbolicLink()) {
    result.skippedFiles.push(`${displayRelative} (symlink/reparse point skipped)`);
    return;
  }

  const realCurrent = fs.realpathSync(current);
  if (!isPathInsideSnapshotRoot(realCurrent, trustedRealRoot)) {
    result.skippedFiles.push(`${displayRelative} (escaped snapshot root)`);
    return;
  }

  if (relative && shouldExcludeGeneratedWorkspaceSnapshotPath(relative, stat)) {
    result.skippedFiles.push(`${displayRelative} (excluded generated/bulky path)`);
    return;
  }

  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      copyGeneratedWorkspaceEntry(root, path.join(current, entry.name), path.join(destination, entry.name), result, trustedRealRoot);
    }
    return;
  }

  if (!stat.isFile()) {
    result.skippedFiles.push(`${displayRelative} (non-file entry skipped)`);
    return;
  }

  if (stat.size > generatedWorkspaceSnapshotMaxFileBytes) {
    result.skippedFiles.push(`${displayRelative} (${stat.size} bytes exceeds ${generatedWorkspaceSnapshotMaxFileBytes})`);
    return;
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (shouldOmitUnsafeGeneratedWorkspaceSnapshotFile(current)) {
    result.skippedFiles.push(`${displayRelative} (unsafe or unhandled file type omitted)`);
  } else if (shouldTreatAsTextSnapshotFile(current)) {
    const original = fs.readFileSync(current, 'utf-8');
    let redacted;
    try {
      redacted = redactGeneratedWorkspaceText(original, current);
    } catch (error) {
      if (error instanceof SnapshotFileOmittedError) {
        result.skippedFiles.push(`${displayRelative} (${error.message})`);
        return;
      }
      throw error;
    }
    fs.writeFileSync(destination, redacted);
    result.bytes += Buffer.byteLength(redacted);
    result.redactedFiles += redacted === original ? 0 : 1;
  } else {
    result.skippedFiles.push(`${displayRelative} (non-allowlisted binary file omitted)`);
    return;
  }
  result.copiedFiles += 1;
}

function shouldExcludeGeneratedWorkspaceSnapshotPath(relativePath, stat) {
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => generatedWorkspaceSnapshotExcludedNames.has(part))) {
    return true;
  }

  return stat.size > generatedWorkspaceSnapshotMaxFileBytes;
}

function shouldTreatAsTextSnapshotFile(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return (
    generatedWorkspaceSnapshotSafeTextExtensions.has(extension) &&
    !generatedWorkspaceSnapshotDangerousFileNames.has(path.basename(filePath).toLowerCase())
  );
}

function shouldOmitUnsafeGeneratedWorkspaceSnapshotFile(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const fileName = path.basename(filePath).toLowerCase();
  return generatedWorkspaceSnapshotDangerousExtensions.has(extension) || generatedWorkspaceSnapshotDangerousFileNames.has(fileName);
}

function redactGeneratedWorkspaceText(content, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.json' || extension === '.code-workspace') {
    try {
      return `${JSON.stringify(redactGeneratedWorkspaceJsonValue(JSON.parse(content)), null, 2)}\n`;
    } catch {
      throw new SnapshotFileOmittedError('unparseable JSON/JSONC omitted because it cannot be safely redacted');
    }
  }

  return redactGeneratedWorkspacePlainText(content);
}

function redactGeneratedWorkspaceJsonValue(value, key = '') {
  if (key && generatedWorkspaceSnapshotSecretKeyPattern.test(key)) {
    return '<redacted>';
  }

  if (Array.isArray(value)) {
    return value.map((entry) => redactGeneratedWorkspaceJsonValue(entry, ''));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [entryKey, redactGeneratedWorkspaceJsonValue(entryValue, entryKey)])
    );
  }

  if (typeof value === 'string') {
    return redactGeneratedWorkspacePlainText(value);
  }

  return value;
}

function redactGeneratedWorkspacePlainText(content) {
  let redacted = content.replace(/(Authorization\s*[:=]\s*Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<redacted>');
  redacted = redacted.replace(
    /((?:access[_-]?token|account[_-]?key|api[_-]?key|authorization|authentication|azurewebjobsstorage|client[_-]?secret|connection[_-]?key|connection[_-]?runtime[_-]?url|connection[_-]?string|credential|password|sas|secret|sig|signature|token)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1<redacted>'
  );
  redacted = redacted.replace(
    /((?:access[_-]?token|account[_-]?key|api[_-]?key|authorization|authentication|azurewebjobsstorage|client[_-]?secret|connection[_-]?key|connection[_-]?runtime[_-]?url|connection[_-]?string|credential|password|sas|secret|sig|signature|token)["']?\s*:\s*)("[^"]*"|'[^']*'|[^\s,}\]]+)/gi,
    '$1<redacted>'
  );
  redacted = redacted.replace(
    /<\s*(authentication|credentials|password|secret|token|authorization|connectionstring|connection-string|apikey|api-key|key)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    (_match, tagName) => `<${tagName}><redacted></${tagName}>`
  );
  redacted = redacted.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<redacted>');
  redacted = redacted.replace(/https?:\/\/[^\s"')]+/gi, (url) => redactGeneratedWorkspaceUrl(url));
  return redacted;
}

class SnapshotFileOmittedError extends Error {}

function redactGeneratedWorkspaceUrl(value) {
  try {
    const url = new URL(value);
    let changed = false;
    for (const key of Array.from(url.searchParams.keys())) {
      if (generatedWorkspaceSnapshotSecretQueryPattern.test(key)) {
        url.searchParams.set(key, '<redacted>');
        changed = true;
      }
    }
    return changed ? url.toString() : value;
  } catch {
    return value;
  }
}

function uniqueSnapshotName(parent, label) {
  const base = sanitizeEnvSegment(label || 'workspace') || 'workspace';
  let candidate = base;
  let index = 1;
  while (fs.existsSync(path.join(parent, candidate))) {
    index += 1;
    candidate = `${base}-${index}`;
  }
  return candidate;
}

function collectMsnWeatherLocalSettingsEvidence(snapshotWorkspaceRoot, snapshotRoot) {
  return walkFiles(snapshotWorkspaceRoot)
    .filter((filePath) => path.basename(filePath).startsWith('msn-weather-local-settings-') && path.extname(filePath) === '.json')
    .map((filePath) => {
      try {
        const evidence = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const statuses = Object.entries(evidence.keys ?? {}).map(([key, value]) => `${key}=${value?.status ?? 'unknown'}`);
        return {
          relativePath: path.relative(snapshotRoot, filePath),
          stage: evidence.stage ?? path.basename(filePath, '.json'),
          requiredKeys: Array.isArray(evidence.requiredKeys) ? evidence.requiredKeys : [],
          summary: statuses.length > 0 ? statuses.join(', ') : 'no key statuses recorded',
        };
      } catch (error) {
        return {
          relativePath: path.relative(snapshotRoot, filePath),
          stage: path.basename(filePath, '.json'),
          requiredKeys: [],
          summary: `unable to parse evidence: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    });
}

function writeGeneratedWorkspaceSnapshotIndex(snapshotRoot, metadata) {
  fs.writeFileSync(path.join(snapshotRoot, 'index.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  const lines = [
    '# Generated workspace snapshot',
    '',
    `Scenario: ${metadata.scenario}`,
    `Phase: ${metadata.phase}`,
    `Outcome: ${metadata.outcome}`,
    `Platform: ${metadata.platform}`,
    ...(metadata.lifecycleInvocation ? [`Lifecycle invocation: ${metadata.lifecycleInvocation}`] : []),
    '',
    '## Snapshot notes',
    '',
    ...metadata.notes.map((note) => `- ${note}`),
    '',
    '## Sources',
    '',
    ...(metadata.snapshots.length > 0
      ? metadata.snapshots.map(
          (snapshot) =>
            `- ${snapshot.label}: ${snapshot.sourcePath} -> ${snapshot.relativeSnapshotPath} (${snapshot.copiedFiles} files, ${snapshot.bytes} bytes, ${snapshot.redactedFiles} redacted)`
        )
      : ['- no workspace created']),
    '',
    '## Skipped',
    '',
    ...(metadata.skipped.length > 0 ? metadata.skipped.map((entry) => `- ${entry.source}: ${entry.reason}`) : ['- none']),
    '',
    '## MSN Weather local.settings evidence',
    '',
    ...metadata.snapshots.flatMap((snapshot) =>
      snapshot.msnWeatherLocalSettingsEvidence.length > 0
        ? snapshot.msnWeatherLocalSettingsEvidence.map(
            (entry) => `- ${snapshot.label} ${entry.stage}: ${entry.summary} (${entry.relativePath})`
          )
        : [`- ${snapshot.label}: none`]
    ),
    '',
  ];
  fs.writeFileSync(path.join(snapshotRoot, 'index.md'), `${lines.join('\n')}\n`);
}

function appendGeneratedWorkspaceRootIndex(destinationRoot, snapshotName, metadata) {
  fs.mkdirSync(destinationRoot, { recursive: true });
  const indexPath = path.join(destinationRoot, 'index.md');
  if (!fs.existsSync(indexPath)) {
    fs.writeFileSync(
      indexPath,
      [
        '# Generated workspace diagnostics',
        '',
        'Snapshots are redacted on-disk generated workspace copies captured before test cleanup.',
        '',
        '| Captured | Scenario | Phase | Outcome | Platform | Snapshot | Sources |',
        '|---|---|---|---|---|---|---|',
      ].join('\n') + '\n'
    );
  }

  fs.appendFileSync(
    indexPath,
    `| ${metadata.capturedAt} | ${metadata.scenario} | ${metadata.phase} | ${metadata.outcome} | ${metadata.platform} | ${snapshotName}/index.md | ${metadata.snapshots.length} |\n`
  );
  fs.appendFileSync(path.join(destinationRoot, 'index.jsonl'), `${JSON.stringify({ snapshotName, ...metadata })}\n`);
}

function collectVscodeProfileLogs(label, env) {
  const userDataDir = getVscodeUserDataDir(env);
  const sourceLogsDir = path.join(userDataDir, 'logs');
  const logRoot =
    env.LA_E2E_CLI_VSCODE_LOG_DIR ??
    process.env.LA_E2E_CLI_VSCODE_LOG_DIR ??
    path.resolve(__dirname, '..', '.vscode-test', 'vscode-logs', 'cli');
  const artifactLabel = env.LA_E2E_CLI_VSCODE_LOG_ARTIFACT_LABEL?.trim() || label || 'default';
  const profileName = sanitizeEnvSegment(
    [env.LA_E2E_CLI_PROFILE_PHASE, env.LA_E2E_CLI_USER_DATA_SUFFIX].filter((part) => part?.trim()).join('__') || 'default'
  );
  const destination = path.join(logRoot, sanitizeEnvSegment(artifactLabel), profileName);

  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });

  if (!fs.existsSync(sourceLogsDir)) {
    fs.writeFileSync(path.join(destination, 'batch-diagnostic-failure.txt'), `VS Code profile logs were not found at ${sourceLogsDir}\n`);
    throw new Error(`Required VS Code profile logs were not found at ${sourceLogsDir}`);
  }

  const logsCopy = copySanitizedVscodeProfileLogs(sourceLogsDir, path.join(destination, 'logs'));
  const channelLogs = copyAzureLogicAppsChannelLogs(sourceLogsDir, destination);
  const expectAzureLogicAppsChannel = env.LA_E2E_CLI_EXPECT_AZURE_LOGIC_APPS_CHANNEL === '1';
  if (expectAzureLogicAppsChannel && channelLogs.length === 0) {
    fs.writeFileSync(
      path.join(destination, 'batch-diagnostic-failure.txt'),
      `Expected Azure Logic Apps (Standard) output-channel logs were not found under ${sourceLogsDir}\n`
    );
    throw new Error(`Expected Azure Logic Apps (Standard) output-channel logs were not found under ${sourceLogsDir}`);
  }

  writeVscodeProfileLogIndex(destination, {
    label: label ?? 'default',
    phase: env.LA_E2E_CLI_PROFILE_PHASE ?? '',
    role: env.LA_E2E_CLI_PROFILE_ROLE ?? 'primary',
    familyInvocation: env.LA_E2E_CLI_PROFILE_FAMILY_INVOCATION ?? '',
    lifecycleInvocation: env.LA_E2E_CLI_PROFILE_LIFECYCLE_INVOCATION ?? '',
    identity: {
      source: env.BUILD_SOURCEVERSION ?? '',
      run: env.BUILD_BUILDID ?? '',
      job: env.SYSTEM_JOBID ?? '',
      platform: process.platform,
    },
    userDataSuffix: env.LA_E2E_CLI_USER_DATA_SUFFIX ?? '',
    sourceLogsDir,
    userDataDir,
    channelLogs,
    logsCopy,
    expectAzureLogicAppsChannel,
  });
  console.log(`[vscode-test-cli] Captured VS Code profile logs: ${sourceLogsDir} -> ${destination}`);
  return destination;
}

function collectVscodeProfileDiagnosticsForRun({ label, env, lifecycleInvocation }) {
  const destination = collectVscodeProfileLogs(label, env);
  return writeRunDiagnosticArtifact(path.join(destination, 'diagnostic-receipt.json'), 'profile-logs', lifecycleInvocation);
}

function copyAzureLogicAppsChannelLogs(sourceLogsDir, destination) {
  const channelLogs = findAzureLogicAppsChannelLogs(sourceLogsDir);
  const channelDestination = path.join(destination, 'azure-logic-apps-channel');
  fs.mkdirSync(channelDestination, { recursive: true });

  for (const [index, source] of channelLogs.entries()) {
    const relativeSource = path.relative(sourceLogsDir, source);
    const destinationName = `${String(index + 1).padStart(2, '0')}-${sanitizeEnvSegment(relativeSource)}.log`;
    copySanitizedTextFile(source, path.join(channelDestination, destinationName), {
      root: sourceLogsDir,
      allowAzureLogicAppsChannelName: true,
    });
  }

  if (channelLogs.length === 0) {
    fs.writeFileSync(
      path.join(channelDestination, 'missing-azure-logic-apps-channel.txt'),
      `No Azure Logic Apps (Standard) output-channel logs were found under ${sourceLogsDir}\n`
    );
  }

  return channelLogs.map((source) => path.relative(sourceLogsDir, source));
}

function copySanitizedVscodeProfileLogs(sourceLogsDir, destination) {
  const result = { copiedFiles: 0, skippedFiles: [] };
  fs.mkdirSync(destination, { recursive: true });

  for (const source of walkFiles(sourceLogsDir)) {
    const relativeSource = path.relative(sourceLogsDir, source);
    try {
      if (!isSafeVscodeProfileLogFile(source, sourceLogsDir)) {
        result.skippedFiles.push({ source: relativeSource, reason: 'not in VS Code profile log allowlist' });
        continue;
      }
      copySanitizedTextFile(source, path.join(destination, sanitizeRelativeLogPath(relativeSource)), { root: sourceLogsDir });
      result.copiedFiles += 1;
    } catch (error) {
      result.skippedFiles.push({ source: relativeSource, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  fs.writeFileSync(path.join(destination, 'copy-summary.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

function isSafeVscodeProfileLogFile(filePath, root) {
  const relativePath = path.relative(root, filePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    return false;
  }
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.split('/').some((segment) => segment === '..' || !segment || segment.startsWith('.'))) {
    return false;
  }
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > vscodeProfileLogMaxFileBytes) {
    return false;
  }
  const fileName = path.basename(filePath).toLowerCase();
  const extension = path.extname(fileName).toLowerCase();
  return vscodeProfileLogSafeExtensions.has(extension) || vscodeProfileLogSafeFileNames.has(fileName);
}

function copySanitizedTextFile(source, destination, options = {}) {
  if (!isSafeVscodeProfileLogFile(source, options.root ?? path.dirname(source))) {
    throw new Error('unsafe VS Code profile log file');
  }
  const original = fs.readFileSync(source, 'utf-8');
  const redacted = redactGeneratedWorkspacePlainText(original);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, redacted);
}

function sanitizeRelativeLogPath(relativePath) {
  return relativePath
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((segment) => sanitizeEnvSegment(segment))
    .join(path.sep);
}

function findAzureLogicAppsChannelLogs(sourceLogsDir) {
  if (!fs.existsSync(sourceLogsDir)) {
    return [];
  }

  return walkFiles(sourceLogsDir)
    .filter((file) => /^\d+-Azure Logic Apps \(Standard\)\.log$/i.test(path.basename(file)))
    .sort();
}

function writeVscodeProfileLogIndex(destination, details) {
  const lines = [
    '# VS Code profile log index',
    '',
    `Label: ${details.label}`,
    `Phase: ${details.phase || '<not set>'}`,
    `Role: ${details.role || '<not set>'}`,
    `Family invocation: ${details.familyInvocation || '<not set>'}`,
    `Lifecycle invocation: ${details.lifecycleInvocation || '<not set>'}`,
    `Source SHA: ${details.identity?.source || '<not set>'}`,
    `Run: ${details.identity?.run || '<not set>'}`,
    `Job: ${details.identity?.job || '<not set>'}`,
    `Platform: ${details.identity?.platform || '<not set>'}`,
    `User data suffix: ${details.userDataSuffix || '<not set>'}`,
    `User data dir: ${details.userDataDir}`,
    `Original logs dir: ${details.sourceLogsDir}`,
    `Copied log files: ${details.logsCopy?.copiedFiles ?? '<not recorded>'}`,
    '',
    '## Azure Logic Apps (Standard) channel logs',
    '',
  ];

  if (details.channelLogs.length > 0) {
    for (const channelLog of details.channelLogs) {
      lines.push(`- ${channelLog}`);
    }
  } else {
    lines.push('- <missing>');
    if (details.expectAzureLogicAppsChannel) {
      console.warn(
        `[vscode-test-cli] Expected Azure Logic Apps (Standard) output-channel logs were missing for ${details.label}/${details.phase}`
      );
    }
  }

  fs.writeFileSync(path.join(destination, 'profile-log-index.md'), `${lines.join('\n')}\n`);
}

function walkFiles(root) {
  const files = [];
  const pending = [root];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || !fs.existsSync(current)) {
      continue;
    }

    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.isFile()) {
        files.push(entryPath);
      }
    }
  }

  return files;
}

function getVscodeUserDataDir(env) {
  return require('./vscode-lifecycle-producer').resolveTestUserDataDir(path.resolve(__dirname, '..'), env);
}

function createOutputFilter() {
  let pendingLine = '';
  let hasLoggedSuppression = false;

  return {
    filter(text) {
      if (process.env.LA_E2E_CLI_SHOW_VSCODE_NOISE === '1') {
        return text;
      }

      pendingLine += text.replace(/\r\n/g, '\n');
      const lines = pendingLine.split('\n');
      pendingLine = lines.pop() ?? '';

      return lines
        .map((line) => {
          if (!shouldSuppressKnownVscodeNoise(line)) {
            return `${line}\n`;
          }

          if (hasLoggedSuppression) {
            return '';
          }

          hasLoggedSuppression = true;
          return '[vscode-test] Suppressed known VS Code host noise. Set LA_E2E_CLI_SHOW_VSCODE_NOISE=1 to show raw host output.\n';
        })
        .join('');
    },
    flush() {
      if (!pendingLine) {
        return '';
      }

      const line = pendingLine;
      pendingLine = '';
      return shouldSuppressKnownVscodeNoise(line) ? '' : line;
    },
  };
}

function shouldSuppressKnownVscodeNoise(line) {
  return knownVscodeNoisePatterns.some((pattern) => pattern.test(line));
}

module.exports = {
  spawnContainedSuiteProcess,
  redactDiagnosticText: redactGeneratedWorkspacePlainText,
  runDirectFamily,
  _test: {
    sanitizeContainedProcessDiagnostics,
    sanitizeContainedProcessParents,
    resolveVscodeTestExtensionsDir,
    resolveActiveVscodeExtensionsDir,
    resolveOwnedWorkspacePath,
    spawnContainedProcess,
    finalizeVscodeTestChildEnvironment,
    notifyLifecycleEvidenceRoute,
    runVscodeTest,
    verifySubsequentLifecycleStartup,
    resolveDesignTimeStartupBinding,
    isLifecycleVerificationClosureAccepted,
    boundedErrorDetails,
    mergeRequiredFailures,
    getDirectRegenerationEvidencePaths,
    getDirectFamilyUserDataParent,
    getDirectRegenerationDiagnosticsDestination,
    resolveBatchRuntimeEnvironment,
    finalizeContainedStagedDotnetVerification,
    bindContainedStagedDotnetVerification,
    produceContainedLifecycleEvidence,
    beginDirectRegenerationEvidence,
    writeDirectRegenerationEvidence,
    publishRegenerationStageEvidence,
    publishRegenerationPromptObservations,
    retainFailedRegenerationDiagnostics,
    assertRegenerationStageEvidence,
    shouldFinalizeRegenerationStageEvidence,
    assertSafeRuntimeDependenciesRoot,
    canUseInteractiveMsnWeatherAzureTargetEnv,
    captureGeneratedWorkspaceDiagnostics,
    collectVscodeProfileLogs,
    collectRegenerationProfileLogs,
    collectRuntimeDependencyDiagnostics,
    applyControlledFuncEnvironment,
    collectGeneratedWorkspaceSnapshotSources,
    cleanupOwnedWorkspaceParent,
    cleanupDeferredWorkspaceAfterCancel,
    copyGeneratedWorkspaceSnapshot,
    copySanitizedVscodeProfileLogs,
    copyAzureLogicAppsChannelLogs,
    createOwnedWorkspaceParent,
    createIsolatedRuntimeDependenciesRoot,
    managedRuntimeDependenciesAreCold,
    findAzureLogicAppsChannelLogs,
    getCodefulDebugTasksRunExtraEnv,
    getMsnWeatherAzureTargetEnv,
    getMsnWeatherAzureAuthEnv,
    hasHeadlessMsnWeatherAzureAuth,
    getMsnWeatherLifecycleRunExtraEnv,
    hasOwnedWorkspaceParentDiagnosticFailure,
    getNoGeneratedWorkspaceSnapshotReason,
    getGeneratedWorkspaceSnapshotRoot,
    getVscodeUserDataDir,
    getFuncCoreToolsCandidatePaths,
    getFuncCoreToolsBinaryPath,
    getMochaPassingCount,
    applyInheritedOrderedEvidenceContext,
    initializeOrderedEvidenceForProcess,
    invalidateSelectedDirectFamilyStableReceipts,
    runHttpTimeoutLifecycle,
    runRunAfterPersistenceLifecycle,
    beginDirectMsnEvidence,
    finalizeDirectMsnEvidence,
    finalizeMsnLifecycleCleanup,
    runMsnWeatherLifecycle,
    getDirectSuiteComplete,
    getDirectExpectedPhaseIds,
    runStatelessVariablesLifecycle,
    getSuitePhaseId,
    getOwnedRootCleanupVerified,
    getSuiteTerminalResultPath,
    getWorkspaceSourcesFromManifestPath,
    buildOgfScenariosForPhase,
    clearOgfScenarios,
    collectOgfScenarios,
    safeReadDirectory,
    sanitizeInheritedGitCommandConfigEnv,
    sanitizeEnvSegment,
    redactGeneratedWorkspaceJsonValue,
    redactGeneratedWorkspacePlainText,
    runSuiteWrapperProcess,
    runDirectRegisteredSuite,
    publishRegenerationDiagnostics,
    finalizeOuterRegenerationStageEvidence,
    shouldRetainDeferredWorkspaceForOuterContainment,
    createLinePrefixer,
    readContainmentReceipt,
    requiresDirectFamilyWrapper,
    verifyFuncCoreToolsAtDependencyRoot,
    walkFiles,
    writeSuitePhaseResult,
    writeSuiteFinalEvidence,
    writeSuiteTerminalResult,
    writeVscodeProfileLogIndex,
  },
};

const knownVscodeNoisePatterns = [
  /^\[AgentHost\] (No token resolved|Clearing authentication)/,
  /^\[AgentHost:renderer\] /,
  /^\[ChatModelSelection\] event=no-model-at-toolbar-build /,
  /^Settings Sync: Account status changed from /,
  /^Unable to create workbench contribution 'chat\.contextContributions'\. \{\}/,
  /^Uncaught TypeError: Failed to fetch dynamically imported module: .*textMateTokenizationWorker\.workerMain\.js#TextMateWorker$/,
  /^\[main .* \[AgentHost:stderr\] \(node:\d+\) \[(DEP0040|DEP0005|DEP0169|DEP0190)\] DeprecationWarning: /,
  /^Unknown channel: agentHostClientProxy$/,
  /^\(node:\d+\) \[(DEP0040|DEP0005|DEP0169|DEP0190)\] DeprecationWarning: /,
  /^rejected promise not handled within 1 second: SolutionOpenError: Run into errors while opening the solution: /,
  /^stack trace: SolutionOpenError: Run into errors while opening the solution: /,
  /^\s+at .*\.vscode-test\\extensions\\ms-dotnettools\.csdevkit-/,
  /^An unknown error occurred\. Please consult the log for more details\.$/,
];

function parseArgs(rawArgs) {
  const args = [];
  let createWorkspaceFull = false;
  let visibleDelayMs;
  let workspaceLifecycle = false;
  let statelessVariablesLifecycle = false;
  let nugetConversionLifecycle = false;
  let codefulDebugTasks = false;
  let msnWeatherLifecycle = false;
  let variablesPickerLifecycle = false;
  let azureAuthWarmup = false;
  let suites;

  for (let index = 0; index < rawArgs.length; index++) {
    const arg = rawArgs[index];
    if (arg === '--visible-delay-ms') {
      visibleDelayMs = rawArgs[index + 1];
      index++;
      continue;
    }
    if (arg === '--suites') {
      suites = rawArgs[index + 1] ?? '';
      index++;
      continue;
    }
    if (arg === '--create-workspace-full') {
      createWorkspaceFull = true;
      continue;
    }
    if (arg === '--workspace-lifecycle') {
      workspaceLifecycle = true;
      continue;
    }
    if (arg === '--stateless-variables-lifecycle') {
      statelessVariablesLifecycle = true;
      continue;
    }
    if (arg === '--nuget-conversion-lifecycle') {
      nugetConversionLifecycle = true;
      continue;
    }
    if (arg === '--codeful-debug-tasks') {
      codefulDebugTasks = true;
      continue;
    }
    if (arg === '--msn-weather-lifecycle') {
      msnWeatherLifecycle = true;
      continue;
    }
    if (arg === '--variables-picker-lifecycle') {
      variablesPickerLifecycle = true;
      continue;
    }
    if (arg === '--azure-auth-warmup') {
      azureAuthWarmup = true;
      continue;
    }

    args.push(arg);
  }

  return {
    args,
    azureAuthWarmup,
    codefulDebugTasks,
    createWorkspaceFull,
    msnWeatherLifecycle,
    nugetConversionLifecycle,
    suites,
    statelessVariablesLifecycle,
    variablesPickerLifecycle,
    visibleDelayMs,
    workspaceLifecycle,
  };
}

function getLabelArg(args) {
  const labelIndex = args.indexOf('--label');
  if (labelIndex < 0) {
    return undefined;
  }

  return args[labelIndex + 1];
}

function getCreateWorkspaceMatrixCaseLabels(args) {
  if (process.env.LA_E2E_CLI_CREATE_WORKSPACE_CASE) {
    return undefined;
  }

  const label = getLabelArg(args);
  if (label === 'createWorkspaceCoreMatrix') {
    return [
      'standard-stateful',
      'standard-stateless',
      'custom-code-stateful',
      'custom-code-stateless',
      'rules-engine-stateful',
      'rules-engine-stateless',
    ];
  }
  if (label === 'createWorkspacePreviewMatrix') {
    return [
      'standard-autonomous-agent',
      'standard-conversational-agent',
      'custom-code-autonomous-agent',
      'custom-code-conversational-agent',
      'rules-engine-autonomous-agent',
      'rules-engine-conversational-agent',
    ];
  }
  if (label === 'createWorkspaceCodeful') {
    return ['codeful-modern-control', 'codeful-legacy-control'];
  }

  return undefined;
}

function getDeferredCreateWorkspaceParent(label) {
  if (!label?.startsWith('createWorkspace') || label === 'createWorkspaceFixturesManifest') {
    return undefined;
  }

  if (process.env.LA_E2E_CLI_PRESERVE_WORKSPACES === '1') {
    return undefined;
  }

  const parentRoot = getOwnedWorkspaceRootParent();
  fs.mkdirSync(parentRoot, { recursive: true });
  return fs.mkdtempSync(path.join(parentRoot, 'la-e2e-cli-create-workspace-'));
}

function createOwnedWorkspaceParent(label) {
  const parentRoot = getOwnedWorkspaceRootParent();
  fs.mkdirSync(parentRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(parentRoot, `la-e2e-cli-${sanitizeEnvSegment(label)}-`));
  console.log(`[generated-workspace-diagnostics] Registered owned workspace parent: ${root}`);
  return root;
}

function getOwnedWorkspaceRootParent() {
  return path.resolve(process.env.LA_E2E_CLI_WORKSPACE_ROOT || os.tmpdir());
}

async function cleanupOwnedWorkspaceParent(workspaceParent, context, strict = false) {
  if (!workspaceParent || process.env.LA_E2E_CLI_PRESERVE_WORKSPACES === '1') {
    return;
  }
  if (workspaceParentsWithDiagnosticFailures.has(path.resolve(workspaceParent))) {
    console.warn(
      `[generated-workspace-diagnostics] Preserving owned workspace parent after ${context} because diagnostics capture failed: ${workspaceParent}`
    );
    return;
  }

  try {
    await removePathWithRetry(workspaceParent, {
      onRetry: ({ attempts, code, elapsedMs }) =>
        console.warn(
          `[generated-workspace-diagnostics] Retrying owned workspace cleanup attempt=${attempts} code=${code} elapsedMs=${elapsedMs}: ${workspaceParent}`
        ),
    });
    console.log(`[generated-workspace-diagnostics] Removed owned workspace parent after ${context}: ${workspaceParent}`);
  } catch (error) {
    console.warn(`[generated-workspace-diagnostics] Unable to remove owned workspace parent ${workspaceParent}: ${String(error)}`);
    if (strict) {
      throw error;
    }
  }
}

async function cleanupDeferredWorkspaceAfterCancel(workspaceParent, env, cancelResult) {
  if (
    cancelResult &&
    (cancelResult.originalCodeClose?.code !== 0 ||
      cancelResult.originalCodeClose?.signal !== null ||
      (cancelResult.scenario === 'workspace-prompt-cancel' && !canContinueAfterProcessCleanup(cancelResult.processCleanup)))
  ) {
    const error = 'Original regular Code closure was not confirmed; preserving the app through the existing diagnostic retention path.';
    cancelResult.errors.push(error);
    markOwnedWorkspaceParentsWithDiagnosticFailure(env, [workspaceParent].filter(Boolean));
    console.error(`[workspace-cancel] ${error}`);
  }
  return cleanupDeferredWorkspaceParent(workspaceParent);
}

async function cleanupDeferredWorkspaceParent(workspaceParent) {
  const ledger = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    workspaceParent: workspaceParent || '',
    verified: true,
    action: 'none',
    reason: '',
  };
  if (!workspaceParent) {
    return ledger;
  }
  if (workspaceParentsWithDiagnosticFailures.has(path.resolve(workspaceParent))) {
    console.warn(
      `[generated-workspace-diagnostics] Preserving deferred workspace parent because diagnostics capture failed: ${workspaceParent}`
    );
    return { ...ledger, verified: false, action: 'preserved', reason: 'diagnostics capture failed' };
  }

  try {
    await removePathWithRetry(workspaceParent, {
      onRetry: ({ attempts, code, elapsedMs }) =>
        console.warn(
          `[create-workspace-smoke] Retrying temp workspace cleanup attempt=${attempts} code=${code} elapsedMs=${elapsedMs}: ${workspaceParent}`
        ),
    });
    ledger.action = 'removed';
    ledger.verified = !fs.existsSync(workspaceParent);
  } catch (error) {
    console.warn(`[create-workspace-smoke] Unable to remove temp workspace parent after VS Code exit ${workspaceParent}: ${String(error)}`);
    return { ...ledger, verified: false, action: 'failed-remove', reason: String(error) };
  }
  if (!ledger.verified) {
    ledger.reason = 'workspace parent still exists after removal';
  }
  return ledger;
}

function markOwnedWorkspaceParentsWithDiagnosticFailure(env, ownedRoots = []) {
  for (const root of [env.LA_E2E_CLI_WORKSPACE_PARENT, env.LA_E2E_CLI_CREATE_WORKSPACE_PARENT, ...ownedRoots].filter((candidate) =>
    candidate?.trim()
  )) {
    workspaceParentsWithDiagnosticFailures.add(path.resolve(root));
  }
}

function hasOwnedWorkspaceParentDiagnosticFailure(workspaceParent) {
  return workspaceParentsWithDiagnosticFailures.has(path.resolve(workspaceParent));
}

function writeSuiteCleanupLedger(env, ledger) {
  const filePath = env.LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH;
  if (!filePath) {
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(ledger, null, 2)}\n`);
}

function writeSuiteTerminalResult(env, result) {
  const filePath = getSuiteTerminalResultPath(env, result.label || result.suiteId);
  if (!filePath) {
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        ...result,
      },
      null,
      2
    )}\n`
  );
}

function writeSuitePhaseResult(env, result) {
  const phaseResultsPath = env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH;
  if (phaseResultsPath) {
    fs.mkdirSync(path.dirname(phaseResultsPath), { recursive: true });
    fs.appendFileSync(phaseResultsPath, `${JSON.stringify({ schemaVersion: 1, ...result })}\n`);
    return;
  }
  const priorTerminalResult = readJsonIfExists(getSuiteTerminalResultPath(env, result.label));
  const phaseResults = [...(Array.isArray(priorTerminalResult?.phaseResults) ? priorTerminalResult.phaseResults : []), result];
  const terminalComplete = getDirectSuiteComplete(result.label, phaseResults);
  const finalizedPhaseResults = terminalComplete ? phaseResults : phaseResults.map(clearOgfScenarios);
  const retainedOgfScenarios = terminalComplete ? collectDirectOgfScenarios(result.label, finalizedPhaseResults, env) : [];
  writeSuiteCleanupLedger(
    env,
    result.label === 'msnWeatherLifecycle'
      ? {
          ...result.cleanupLedger,
          verified: false,
          lifecycleFinalized: false,
          phaseCleanupVerified: result.cleanupLedger?.verified === true,
        }
      : result.cleanupLedger
  );
  writeSuiteTerminalResult(env, {
    label: result.label,
    phaseId: result.phaseId,
    exitCode: result.exitCode,
    signal: result.signal,
    cleanupVerified: result.label === 'msnWeatherLifecycle' ? false : result.cleanupVerified,
    diagnosticsError: result.diagnosticsError,
    complete: result.label === 'msnWeatherLifecycle' ? false : terminalComplete,
    ...(result.label === 'msnWeatherLifecycle'
      ? { lifecycleFinalized: false, originalProcessClosureVerified: false, processClosureProof: 'original-identities-unverified' }
      : {}),
    ...(result.label === 'workspaceArtifactRegeneration' ? { lifecycleFinalized: terminalComplete } : {}),
    mochaPassingCount:
      result.label === 'workspaceArtifactRegeneration'
        ? phaseResults.reduce((count, phase) => count + (phase.mochaPassingCount || 0), 0)
        : result.mochaPassingCount,
    phaseResults: finalizedPhaseResults.map((phase) => ({
      phaseId: phase.phaseId,
      exitCode: phase.exitCode,
      signal: phase.signal,
      cleanupVerified: phase.cleanupVerified,
      diagnosticsError: phase.diagnosticsError,
      complete: phase.complete,
      ...(phase.processCleanup ? { processCleanup: phase.processCleanup } : {}),
      ...(result.label === 'workspaceArtifactRegeneration' ? { mochaPassingCount: phase.mochaPassingCount || 0 } : {}),
      ...(Array.isArray(phase.ogfScenarios) && phase.ogfScenarios.length > 0 ? { ogfScenarios: phase.ogfScenarios } : {}),
    })),
    ...(retainedOgfScenarios.length > 0 ? { ogfScenarios: retainedOgfScenarios } : {}),
  });
}

function projectTerminalPhase(phase) {
  return {
    phaseId: phase.phaseId,
    exitCode: phase.exitCode,
    signal: phase.signal,
    cleanupVerified: phase.cleanupVerified,
    diagnosticsError: phase.diagnosticsError,
    complete: phase.complete,
    ...(phase.processCleanup ? { processCleanup: phase.processCleanup } : {}),
    ...(typeof phase.bodyAssertionsPassed === 'boolean' ? { bodyAssertionsPassed: phase.bodyAssertionsPassed } : {}),
    ...(Array.isArray(phase.ogfScenarios) && phase.ogfScenarios.length > 0 ? { ogfScenarios: phase.ogfScenarios } : {}),
  };
}

function beginDirectMsnEvidence(env) {
  if (env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1' && env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH) {
    return { LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH };
  }
  const phaseResultsPath = path.join(
    path.dirname(getSuiteTerminalResultPath(env, 'msnWeatherLifecycle')),
    `msnWeatherLifecycle.phases-${require('crypto').randomUUID()}.jsonl`
  );
  writeSuiteTerminalResult(env, {
    label: 'msnWeatherLifecycle',
    phaseResultsPath,
    exitCode: null,
    signal: null,
    cleanupVerified: false,
    diagnosticsError: '',
    complete: false,
    lifecycleFinalized: false,
    originalProcessClosureVerified: false,
    processClosureProof: 'original-identities-unverified',
    phaseResults: [],
  });
  writeSuiteCleanupLedger(
    { ...env, LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: env.LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH || getDirectMsnCleanupLedgerPath(env) },
    {
      schemaVersion: 1,
      verified: false,
      originalProcessClosureVerified: false,
      filesystemCleanupVerified: false,
      reason: 'lifecycle-not-finalized',
      phaseResultsPath,
    }
  );
  writeSuiteTerminalResult(
    { ...env, LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: undefined },
    {
      label: 'runtimeDependencyBootstrap',
      complete: false,
      cleanupVerified: false,
      exitCode: null,
      signal: null,
      diagnosticsError: '',
      phaseResults: [],
    }
  );
  return { LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: phaseResultsPath };
}

function getDirectMsnCleanupLedgerPath(env) {
  return path.join(path.dirname(getSuiteTerminalResultPath(env, 'msnWeatherLifecycle')), 'msnWeatherLifecycle.cleanup-ledger.json');
}

function getOwnedRootCleanupVerified(ownedRoots) {
  if (!Array.isArray(ownedRoots) || ownedRoots.length === 0) {
    return false;
  }
  return ownedRoots.every((root) => {
    if (!root) {
      return false;
    }
    try {
      fs.lstatSync(root);
      return false;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return true;
      }
      throw new Error('Owned lifecycle cleanup failed: root-absence-observation-failed');
    }
  });
}

function finalizeDirectMsnEvidence(
  env,
  { cleanupVerified, lifecycleSucceeded, lifecycleError, phaseResultsPath, ownedRoots = [], errors = [], processCleanup }
) {
  if (env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1' && env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH) {
    return undefined;
  }
  const terminal = readJsonIfExists(getSuiteTerminalResultPath(env, 'msnWeatherLifecycle'));
  const phaseResults = readJsonLinesIfExists(phaseResultsPath);
  const expectedPhaseIds = SUITE_REGISTRY.msnWeatherLifecycle.expectedPhases;
  const phaseCompleteness =
    phaseResults.length === expectedPhaseIds.length &&
    phaseResults.every(
      (phase, index) =>
        phase.phaseId === expectedPhaseIds[index] &&
        phase.complete === true &&
        phase.exitCode === 0 &&
        !phase.signal &&
        phase.cleanupVerified === true &&
        !phase.diagnosticsError &&
        (phase.phaseId !== 'msnWeatherLifecycle:run' || phase.bodyAssertionsPassed === true)
    );
  const originalProcessClosureVerified = processCleanup?.verified === true && processCleanup.originalProcessClosureVerified === true;
  const complete =
    lifecycleSucceeded === true && phaseCompleteness && cleanupVerified === true && originalProcessClosureVerified && errors.length === 0;
  const cleanupLedger = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    verified: complete,
    filesystemCleanupVerified: cleanupVerified === true,
    originalProcessClosureVerified,
    processClosureProof: processCleanup?.processClosureProof ?? 'original-identities-unverified',
    ownedRoots,
    phaseResultsPath,
    failureReasons: describeMsnFailures(errors),
    reason: complete ? '' : originalProcessClosureVerified ? 'lifecycle-incomplete' : 'original-process-closure-unverified',
  };
  writeSuiteCleanupLedger(
    { ...env, LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: env.LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH || getDirectMsnCleanupLedgerPath(env) },
    cleanupLedger
  );
  const finalized = {
    ...terminal,
    label: 'msnWeatherLifecycle',
    complete,
    lifecycleFinalized: true,
    cleanupVerified: complete,
    filesystemCleanupVerified: cleanupVerified === true,
    originalProcessClosureVerified,
    processClosureProof: processCleanup?.processClosureProof ?? 'original-identities-unverified',
    lifecycleBodySucceeded: lifecycleSucceeded === true,
    phaseCompleteness,
    expectedPhaseIds,
    observedPhaseIds: phaseResults.map((phase) => phase.phaseId),
    phaseResultsPath,
    failureReasons: describeMsnFailures(errors),
    exitCode: complete ? 0 : typeof terminal?.exitCode === 'number' && terminal.exitCode !== 0 ? terminal.exitCode : 1,
    signal: terminal?.signal ?? null,
    diagnosticsError: [
      terminal?.diagnosticsError,
      lifecycleError ? (lifecycleSucceeded ? 'lifecycle-finalization-failed' : 'lifecycle-execution-failed') : '',
      !cleanupVerified ? 'lifecycle-cleanup-failed' : '',
      !phaseCompleteness ? 'incomplete-lifecycle-phases' : '',
      !originalProcessClosureVerified ? 'original-process-closure-unverified' : '',
    ]
      .filter(Boolean)
      .join('; '),
    phaseResults,
  };
  writeSuiteTerminalResult(env, finalized);
  return finalized;
}

function getDirectSuiteComplete(label, phaseResults) {
  const observedPhaseIds = phaseResults.map((phase) => phase.phaseId).filter(Boolean);
  const expectedPhaseIds = getDirectExpectedPhaseIds(label);
  const missingPhaseIds = expectedPhaseIds.filter((phaseId) => !observedPhaseIds.includes(phaseId));
  const unexpectedPhaseIds = observedPhaseIds.filter((phaseId) => !expectedPhaseIds.includes(phaseId));
  return (
    phaseResults.length > 0 &&
    phaseResults.length === expectedPhaseIds.length &&
    (label !== 'workspaceArtifactRegeneration' || expectedPhaseIds.every((phaseId, index) => observedPhaseIds[index] === phaseId)) &&
    missingPhaseIds.length === 0 &&
    unexpectedPhaseIds.length === 0 &&
    getDuplicateValues(observedPhaseIds).length === 0 &&
    (!['httpTimeoutLifecycle', 'statelessVariablesLifecycle', 'runAfterPersistenceLifecycle'].includes(label) ||
      expectedPhaseIds.every((phaseId, index) => observedPhaseIds[index] === phaseId)) &&
    phaseResults.every(
      (phase) =>
        phase.complete === true &&
        phase.exitCode === 0 &&
        (phase.signal === null || phase.signal === undefined) &&
        phase.cleanupVerified === true &&
        !phase.diagnosticsError
    )
  );
}

function getDirectRegenerationEvidencePaths() {
  const resultsRoot = path.resolve(__dirname, '..', '.vscode-test', 'results');
  return {
    terminalResultPath: path.join(resultsRoot, 'workspaceArtifactRegeneration.terminal-result.json'),
    cleanupLedgerPath: path.join(resultsRoot, 'workspaceArtifactRegeneration.cleanup-ledger.json'),
  };
}

function beginDirectRegenerationEvidence(context, paths = getDirectRegenerationEvidencePaths()) {
  const expectedPhaseIds = [...SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases];
  writeSuiteTerminalResult(
    { LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: paths.terminalResultPath },
    {
      suiteId: 'workspaceArtifactRegeneration',
      label: 'workspaceArtifactRegeneration',
      invocation: context?.invocation ?? null,
      identity: context?.identity ?? {
        source: process.env.BUILD_SOURCEVERSION || 'local',
        run: process.env.BUILD_BUILDID || 'local',
        job: process.env.SYSTEM_JOBID || 'local',
        platform: process.platform,
      },
      complete: false,
      lifecycleFinalized: false,
      exitCode: null,
      signal: null,
      cleanupVerified: false,
      diagnosticsError: 'lifecycle-not-finalized',
      originalProcessClosureVerified: false,
      processClosureProof: 'original-identities-unverified',
      phaseCompleteness: false,
      expectedPhaseIds,
      observedPhaseIds: [],
      missingPhaseIds: expectedPhaseIds,
      unexpectedPhaseIds: [],
      duplicatePhaseIds: [],
      blockedPhaseIds: [],
      phaseResults: [],
      mochaPassingCount: 0,
    }
  );
  writeSuiteCleanupLedger(
    { LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: paths.cleanupLedgerPath },
    {
      suiteId: 'workspaceArtifactRegeneration',
      invocation: context?.invocation ?? null,
      identity: context?.identity,
      verified: false,
      action: 'pending',
      workspaceParent: context?.workspaceParent ?? '',
      reason: 'lifecycle-not-finalized',
    }
  );
}

function writeDirectRegenerationEvidence(context, terminal, cleanup, paths = getDirectRegenerationEvidencePaths()) {
  assert.equal(terminal.suiteId, 'workspaceArtifactRegeneration');
  assert.equal(terminal.invocation, context.invocation);
  assert.deepEqual(terminal.identity, context.identity);
  if (terminal.complete) {
    assert.equal(terminal.lifecycleFinalized, true);
    assert.equal(terminal.phaseCompleteness, true);
    assert.equal(terminal.exitCode, 0);
    assert.equal(terminal.signal, null);
    assert.equal(terminal.cleanupVerified, true);
    assert.equal(terminal.diagnosticsError, '');
    assert.equal(getDirectSuiteComplete(terminal.suiteId, terminal.phaseResults), true);
    assert.deepEqual(terminal.expectedPhaseIds, [...SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases]);
    assert.deepEqual(terminal.observedPhaseIds, terminal.expectedPhaseIds);
    for (const name of ['missingPhaseIds', 'unexpectedPhaseIds', 'duplicatePhaseIds', 'blockedPhaseIds']) {
      assert.deepEqual(terminal[name], []);
    }
    assert.equal(cleanup.verified, true);
    assert.equal(cleanup.action, 'removed');
    assert.equal(cleanup.workspaceParent, context.workspaceParent);
  }
  // Only actual owned-root cleanup and native phase proofs are recorded here.
  // The outer wrapper's independent process-tree receipt is not fabricated.
  writeSuiteCleanupLedger(
    { LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: paths.cleanupLedgerPath },
    {
      ...cleanup,
      suiteId: terminal.suiteId,
      retainedOriginalIdentitiesVerified: false,
      invocation: context.invocation,
      identity: context.identity,
      expectedPhaseIds: terminal.expectedPhaseIds,
      observedPhaseIds: terminal.observedPhaseIds,
      missingPhaseIds: terminal.missingPhaseIds,
      unexpectedPhaseIds: terminal.unexpectedPhaseIds,
      duplicatePhaseIds: terminal.duplicatePhaseIds,
      blockedPhaseIds: terminal.blockedPhaseIds,
      phaseCleanupVerified: terminal.phaseResults.every((phase) => phase.cleanupVerified === true),
      phases: terminal.phaseResults,
    }
  );
  writeSuiteTerminalResult(
    { LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: paths.terminalResultPath },
    {
      ...terminal,
      // This custom finalizer has no retained-original-identities observer yet.
      // Do not accept caller/model claims, exit 0 or removed-directory inference.
      originalProcessClosureVerified: false,
      processClosureProof: 'original-identities-unverified',
    }
  );
}

function publishRegenerationStageEvidence(context, result, phases, cleanup) {
  const expectedPhaseIds = SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases;
  const safePhases = phases.map((phase) => ({
    schemaVersion: 1,
    label: 'workspaceArtifactRegeneration',
    ...projectTerminalPhase(phase),
    mochaPassingCount: phase.mochaPassingCount || 0,
    diagnosticsError: redactGeneratedWorkspacePlainText(String(phase.diagnosticsError || '')),
  }));
  const observedPhaseIds = safePhases.map((phase) => phase.phaseId);
  const missingPhaseIds = expectedPhaseIds.filter((phaseId) => !observedPhaseIds.includes(phaseId));
  const unexpectedPhaseIds = observedPhaseIds.filter((phaseId) => !expectedPhaseIds.includes(phaseId));
  const duplicatePhaseIds = getDuplicateValues(observedPhaseIds);
  const phaseCompleteness =
    safePhases.length === expectedPhaseIds.length &&
    expectedPhaseIds.every((phaseId, index) => observedPhaseIds[index] === phaseId) &&
    missingPhaseIds.length === 0 &&
    unexpectedPhaseIds.length === 0 &&
    duplicatePhaseIds.length === 0;
  const cleanupVerified =
    cleanup.verified === true &&
    cleanup.action === 'removed' &&
    cleanup.workspaceParent === context.workspaceParent &&
    safePhases.every((phase) => phase.cleanupVerified === true);
  const diagnostics = [
    ...(result?.errors || []),
    ...safePhases.map((phase) => phase.diagnosticsError).filter(Boolean),
    ...(!cleanupVerified ? [cleanup.reason || 'owned-cleanup-not-verified'] : []),
    ...(!phaseCompleteness ? ['incomplete-or-invalid-lifecycle-phases'] : []),
  ].map((error) => redactGeneratedWorkspacePlainText(String(error)));
  const complete =
    result?.complete === true &&
    getDirectSuiteComplete('workspaceArtifactRegeneration', safePhases) &&
    cleanupVerified &&
    phaseCompleteness &&
    diagnostics.length === 0;
  const binding = {
    schemaVersion: 1,
    suiteId: 'workspaceArtifactRegeneration',
    invocation: context.invocation,
    identity: context.identity,
    finalizedUtc: new Date().toISOString(),
    originalProcessClosureVerified: false,
    processClosureProof: 'original-identities-unverified',
  };
  const terminal = {
    ...binding,
    label: 'workspaceArtifactRegeneration',
    lifecycleFinalized: true,
    complete,
    exitCode: complete ? 0 : 1,
    signal: null,
    expectedPhaseIds: [...expectedPhaseIds],
    observedPhaseIds,
    missingPhaseIds,
    unexpectedPhaseIds,
    duplicatePhaseIds,
    blockedPhaseIds: complete ? [] : missingPhaseIds,
    phaseCompleteness,
    diagnosticsError: diagnostics.join('; '),
    phaseResults: safePhases,
    cleanupVerified,
    mochaPassingCount: safePhases.reduce((sum, phase) => sum + phase.mochaPassingCount, 0),
  };
  fs.writeFileSync(path.join(context.root, 'phase-results.jsonl'), `${safePhases.map((phase) => JSON.stringify(phase)).join('\n')}\n`);
  writeSuiteTerminalResult({ LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: path.join(context.root, 'terminal-result.json') }, terminal);
  writeSuiteCleanupLedger(
    { LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: path.join(context.root, 'cleanup-ledger.json') },
    {
      ...cleanup,
      ...binding,
      retainedOriginalIdentitiesVerified: false,
      verified: cleanupVerified,
      expectedPhaseIds: [...expectedPhaseIds],
      observedPhaseIds,
      phaseCleanupVerified: safePhases.every((phase) => phase.cleanupVerified === true),
      phases: safePhases,
    }
  );
  const primary = result || { ...binding, errors: ['Regular-workbench phases did not start'], hosts: [], observations: [] };
  fs.writeFileSync(
    context.resultPath,
    `${JSON.stringify(
      {
        ...primary,
        ...binding,
        complete,
        lifecycleFinalized: true,
        expectedPhaseIds: [...expectedPhaseIds],
        phaseResults: safePhases,
        cleanup: { verified: cleanup.verified === true, action: cleanup.action, workspaceParent: cleanup.workspaceParent },
        errors: (primary.errors || []).map((error) => redactGeneratedWorkspacePlainText(String(error))),
        hosts: (primary.hosts || []).map((host) => ({
          ...host,
          errors: (host.errors || []).map((error) => redactGeneratedWorkspacePlainText(String(error))),
        })),
      },
      null,
      2
    )}\n`
  );
  publishRegenerationPromptObservations(context.root);
  const codeLogs = ['Sanitized regular Code stdout/stderr; raw per-phase logs are not part of the safe archive.'];
  for (const host of primary.hosts || []) {
    assert.ok(
      expectedPhaseIds.includes(`workspaceArtifactRegeneration:${host.phase}`),
      'Only registered native phase logs may be published'
    );
    const file = path.join(context.root, `${host.phase}-code.log`);
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'Code log must be an original regular file');
      codeLogs.push(
        `\n## ${host.phase}\n${redactGeneratedWorkspacePlainText(fs.readFileSync(file, 'utf8').slice(0, vscodeProfileLogMaxFileBytes))}`
      );
    }
  }
  fs.writeFileSync(path.join(context.root, 'code.log'), `${codeLogs.join('\n')}\n`);
  return terminal;
}

function publishRegenerationPromptObservations(root) {
  const promptObservations = [];
  for (const phaseId of SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases.slice(1)) {
    const phase = phaseId.slice('workspaceArtifactRegeneration:'.length);
    const file = path.join(root, `${phase}-prompt-observations.jsonl`);
    if (!fs.existsSync(file)) {
      continue;
    }
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'Prompt observations must be an original regular file');
    assert.ok(stat.size <= vscodeProfileLogMaxFileBytes, 'Prompt observations exceed the safe archive size limit');
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)) {
      let observation;
      try {
        observation = JSON.parse(line);
      } catch {
        throw new Error('Prompt observations contain invalid JSON; raw contents are not publishable');
      }
      promptObservations.push(
        JSON.stringify({
          phase,
          observation: redactGeneratedWorkspaceJsonValue(observation),
        })
      );
    }
  }
  fs.writeFileSync(
    path.join(root, 'prompt-observations.jsonl'),
    `${promptObservations.join('\n')}${promptObservations.length ? '\n' : ''}`
  );
}

function assertRegenerationStageEvidence(root, expectedIdentity) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const invocation = read('invocation.json');
  const handoff = read('wizard-handoff.json');
  const primary = read('final-result.json');
  const terminal = read('terminal-result.json');
  const cleanup = read('cleanup-ledger.json');
  const phases = readJsonLinesIfExists(path.join(root, 'phase-results.jsonl'));
  assert.deepEqual(invocation.identity, expectedIdentity, 'Wrong current job/source/platform evidence');
  for (const artifact of [handoff, primary, terminal, cleanup]) {
    assert.equal(artifact.schemaVersion, 1);
    assert.equal(artifact.invocation, invocation.invocation, 'Stale or wrong family invocation');
    assert.deepEqual(artifact.identity, expectedIdentity);
  }
  const expectedPhases = SUITE_REGISTRY.workspaceArtifactRegeneration.expectedPhases;
  assert.deepEqual(
    phases.map((phase) => phase.phaseId),
    [...expectedPhases],
    'All fourteen phases must be present in exact order'
  );
  assert.equal(getDirectSuiteComplete('workspaceArtifactRegeneration', phases), true, 'One passing wizard is not complete family evidence');
  assert.deepEqual(terminal.expectedPhaseIds, [...expectedPhases]);
  assert.deepEqual(terminal.observedPhaseIds, [...expectedPhases]);
  assert.deepEqual(terminal.phaseResults, phases);
  assert.deepEqual(primary.phaseResults, phases);
  assert.equal(terminal.lifecycleFinalized, true);
  assert.equal(primary.lifecycleFinalized, true);
  assert.equal(terminal.complete, true);
  assert.equal(primary.complete, true);
  assert.equal(terminal.exitCode, 0);
  assert.equal(terminal.signal, null);
  assert.equal(terminal.cleanupVerified, true);
  assert.equal(terminal.diagnosticsError, '');
  assert.equal(terminal.phaseCompleteness, true);
  assert.equal(terminal.suiteId, 'workspaceArtifactRegeneration');
  for (const name of ['missingPhaseIds', 'unexpectedPhaseIds', 'duplicatePhaseIds', 'blockedPhaseIds']) {
    assert.deepEqual(terminal[name], []);
  }
  assert.equal(cleanup.verified, true);
  assert.equal(cleanup.action, 'removed', 'Preserved/failed owned cleanup must not pass staging');
  assert.equal(cleanup.workspaceParent, invocation.workspaceParent);
  assert.equal(primary.cleanup?.verified, true);
  assert.equal(primary.cleanup?.action, 'removed');
  assert.equal(primary.cleanup?.workspaceParent, invocation.workspaceParent);
  assert.deepEqual(primary.errors, []);
  assert.deepEqual(primary.code, { version: handoff.launch.version, sha256: handoff.launch.sha256 });
  assert.match(handoff.launch.sha256, /^[a-f0-9]{64}$/);
  const runtime = handoff.runtimeSettings;
  assert.ok(runtime, 'Actual creating-host runtime configuration evidence is required');
  assert.equal(runtime.schemaVersion, 1);
  assert.equal(runtime.invocation, invocation.invocation);
  assert.deepEqual(runtime.identity, expectedIdentity);
  assert.equal(runtime.root, invocation.runtimeAdmission?.root, 'Wrong admitted runtime root in archived handoff');
  assert.ok(
    Date.parse(runtime.capturedUtc) >= Date.parse(invocation.startedUtc) &&
      Date.parse(runtime.capturedUtc) <= Date.parse(terminal.finalizedUtc),
    'Stale runtime capture'
  );
  const {
    regenerationRuntimeSettingsHash,
    regenerationRuntimeSettingKeys,
  } = require('../out/test/e2e/workspaceArtifactRegenerationRuntime');
  assert.deepEqual(Object.keys(runtime.settings).sort(), [...regenerationRuntimeSettingKeys].sort());
  assert.equal(runtime.allowlistedSettingsSha256, regenerationRuntimeSettingsHash(runtime.settings));
  assert.equal(runtime.settings['azureLogicAppsStandard.autoRuntimeDependenciesValidationAndInstallation'], true);
  assert.equal(runtime.settings['azureLogicAppsStandard.e2eStrictDependencyValidation'], true);
  assert.ok(Array.isArray(runtime.binaries) && runtime.binaries.length >= 3);
  assert.ok(runtime.binaries.every((binary) => typeof binary.path === 'string' && /^[a-f0-9]{64}$/.test(binary.sha256)));
  // This archived check intentionally does not read the original profiles or
  // dependency cache; live path/byte checks already gate native completion.
  assert.equal(primary.hosts.length, 13);
  assert.deepEqual(
    primary.hosts.map((host) => `workspaceArtifactRegeneration:${host.phase}`),
    expectedPhases.slice(1)
  );
  for (const host of primary.hosts) {
    assert.equal(host.observationPassed, true);
    assert.deepEqual(host.close, { code: 0, signal: null });
    assert.deepEqual(host.errors, []);
  }
  const names = ['vscode-single', 'vscode-multiple', 'vscode-repeat', 'root-single', 'root-multiple', 'root-repeat'];
  assert.deepEqual(
    primary.observations.map((observation) => observation.name),
    names
  );
  for (const observation of primary.observations) {
    const prompted = observation.interaction === 'prompted';
    assert.ok(prompted || observation.interaction === 'silent');
    assert.equal(observation.realYesMouseInput, prompted);
    assert.equal(observation.realOverwriteYesMouseInput, prompted);
    assert.equal(observation.initializationYesCount, prompted ? 1 : 0);
    assert.equal(observation.overwriteYesCount, prompted ? 1 : 0);
    assert.equal(observation.freshReopen, true);
  }
  const promptedNames = names.slice(0, 3);
  const silentNames = names.slice(3);
  const checkpoints = [
    'workspace-regeneration-baseline',
    ...promptedNames.flatMap((name) =>
      ['before-yes', 'before-overwrite-yes', 'after-yes', 'reopened'].map((suffix) => `workspace-regeneration-${name}-${suffix}`)
    ),
    ...silentNames.flatMap((name) => ['after-repair', 'reopened'].map((suffix) => `workspace-regeneration-${name}-${suffix}`)),
  ];
  for (const checkpoint of checkpoints) {
    const bytes = fs.readFileSync(path.join(root, 'screenshots', `${checkpoint}.png`));
    assert.ok(
      bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'Required real PNG missing/invalid'
    );
    const sidecar = read(path.join('screenshots', `${checkpoint}.json`));
    assert.equal(sidecar.checkpoint, checkpoint);
    assert.equal(sidecar.classification, 'evidence');
    assert.equal(sidecar.verdict, 'accepted');
    assert.equal(sidecar.target?.owner, 'workbench');
    assert.ok(sidecar.target?.opaqueTargetId && sidecar.target?.opaqueFrameId);
    assert.ok(Number.isInteger(sidecar.target?.generation));
    assert.ok(sidecar.timing?.samples > 1 && sidecar.timing?.captureAttempts > 0);
    const accepted = sidecar.events?.findLast((event) => event.name === 'accepted');
    assert.ok(accepted && accepted.attempt === sidecar.timing.captureAttempts && accepted.generation === sidecar.target.generation);
  }
  assert.ok(fs.statSync(path.join(root, 'code.log')).size > 0);
  const indices = walkFiles(path.join(root, 'vscode-logs')).filter((file) => path.basename(file) === 'profile-log-index.md');
  for (const phaseId of expectedPhases.slice(1)) {
    const phaseName = phaseId.slice('workspaceArtifactRegeneration:'.length);
    assert.ok(
      indices.some((file) => fs.readFileSync(file, 'utf8').includes(`Phase: ${phaseName}\n`)),
      `Sanitized profile-log index is required for ${phaseName}`
    );
  }
  return terminal;
}

function getDirectExpectedPhaseIds(label) {
  const caseLabels = getCreateWorkspaceMatrixCaseLabels(['--label', label]);
  if (caseLabels) {
    return caseLabels.map((caseLabel) => `${label}:${caseLabel}`);
  }
  if (!label) {
    return [];
  }
  if (label === 'httpTimeoutLifecycle') {
    return [...SUITE_REGISTRY[label].expectedPhases];
  }
  if (label === 'msnWeatherLifecycle') {
    return SUITE_REGISTRY[label].expectedPhases.filter((phaseId) => phaseId.startsWith(`${label}:`));
  }
  if (label === 'workspaceArtifactRegeneration' || label === 'statelessVariablesLifecycle' || label === 'runAfterPersistenceLifecycle') {
    return [...SUITE_REGISTRY[label].expectedPhases];
  }
  if (label === 'runtimeDependencyBootstrap') {
    return ['runtimeDependencyBootstrap:bootstrap'];
  }
  return [label];
}

function collectDirectOgfScenarios(label, phaseResults, env) {
  const existingScenarios = collectOgfScenarios(phaseResults);
  const reconstructedScenarios = phaseResults.flatMap((phase) => {
    const phaseId = phase.phaseId || '';
    const executedVariant = getDirectPhaseVariant(label, phaseId);
    return buildOgfScenariosForPhase(
      phaseId,
      {
        ...env,
        LA_E2E_CLI_CREATE_WORKSPACE_CASE: executedVariant || env.LA_E2E_CLI_CREATE_WORKSPACE_CASE || '',
      },
      { passed: phase.complete === true && phase.exitCode === 0 && phase.cleanupVerified === true && !phase.diagnosticsError }
    );
  });
  return mergeOgfScenarios(existingScenarios, reconstructedScenarios);
}

function getDirectPhaseVariant(label, phaseId) {
  const prefix = `${label}:`;
  return typeof phaseId === 'string' && phaseId.startsWith(prefix) ? phaseId.slice(prefix.length) : '';
}

function getSuiteTerminalResultPath(env, label) {
  if (env.LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH) {
    return env.LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH;
  }
  if (!label) {
    return undefined;
  }
  return path.join(process.cwd(), '.vscode-test', 'results', `${sanitizeEnvSegment(label)}.terminal-result.json`);
}

function getMochaPassingCount(output) {
  const pattern = /^[ \t]*(\d+) passing\b/gm;
  let count = 0;
  let match;
  const ansiEscapeSequencePattern = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');
  const normalizedOutput = String(output ?? '').replace(ansiEscapeSequencePattern, '');
  while ((match = pattern.exec(normalizedOutput)) !== null) {
    count = Number(match[1]) || 0;
  }
  return count;
}

function buildOgfScenariosForPhase(phaseId, env, options = {}) {
  if (options.passed !== true) {
    return [];
  }
  return getOgfScenariosForPhase(phaseId, {
    passed: true,
    executedVariant: env.LA_E2E_CLI_CREATE_WORKSPACE_CASE || '',
    platform: process.platform,
    arch: process.arch,
    vscodeVersion: env.LA_E2E_CLI_VSCODE_VERSION || '',
    sourceVersion: env.BUILD_SOURCEVERSION || env.GITHUB_SHA || '',
    buildId: env.BUILD_BUILDID || env.GITHUB_RUN_ID || '',
    definitionId: env.SYSTEM_DEFINITIONID || '',
    repository: env.BUILD_REPOSITORY_NAME || env.GITHUB_REPOSITORY || '',
  });
}

function mergeOgfScenarios(...scenarioGroups) {
  const byKey = new Map();
  for (const scenario of scenarioGroups.flat().filter(Boolean)) {
    const key = `${scenario.scenarioId || ''}|${scenario.executedPhase || ''}|${scenario.executedVariant || ''}`;
    byKey.set(key, scenario);
  }
  return [...byKey.values()];
}

function collectOgfScenarios(phaseResults) {
  return mergeOgfScenarios(...phaseResults.map((phase) => phase.ogfScenarios || []));
}

function clearOgfScenarios(phase) {
  if (!phase || !Object.prototype.hasOwnProperty.call(phase, 'ogfScenarios')) {
    return phase;
  }
  const rest = { ...phase };
  delete rest.ogfScenarios;
  return rest;
}

function getSuitePhaseId(label, env) {
  if (label === 'httpTimeoutLifecycle' && env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE) {
    const phase = env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE === 'run' ? 'reopen' : env.LA_E2E_CLI_HTTP_TIMEOUT_REQUEST_MODE;
    return `httpTimeoutLifecycle:${phase}`;
  }
  const createWorkspaceCase = env.LA_E2E_CLI_CREATE_WORKSPACE_CASE;
  if (label && createWorkspaceCase) {
    return `${label}:${createWorkspaceCase}`;
  }
  if (label === 'runtimeDependencyBootstrap') {
    return 'runtimeDependencyBootstrap:bootstrap';
  }
  if (label === 'statelessVariablesLifecycle' && env.LA_E2E_CLI_STATELESS_VARIABLES_MODE === 'create') {
    return 'statelessVariablesLifecycle:create';
  }
  if (label === 'statelessVariablesLifecycle' && env.LA_E2E_CLI_STATELESS_VARIABLES_MODE === 'prepare') {
    return 'statelessVariablesLifecycle:prepare';
  }
  if (label === 'statelessVariablesLifecycle' && env.LA_E2E_CLI_STATELESS_VARIABLES_MODE === 'run') {
    return 'statelessVariablesLifecycle:reopen';
  }
  if (label === 'runAfterPersistenceLifecycle' && env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE) {
    return `runAfterPersistenceLifecycle:${env.LA_E2E_CLI_RUN_AFTER_PERSISTENCE_MODE}`;
  }
  const createWorkspaceLabel = env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_CREATE_LABEL;
  const lifecycleMode = env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE;
  if (label === 'msnWeatherLifecycle' && lifecycleMode === 'create') {
    return 'msnWeatherLifecycle:create';
  }
  if (label === 'msnWeatherLifecycle' && lifecycleMode === 'msn-weather-run') {
    return 'msnWeatherLifecycle:run';
  }
  if (lifecycleMode === 'create' && createWorkspaceLabel) {
    return `${label}:create:${createWorkspaceLabel}`;
  }
  if (lifecycleMode && label) {
    return `${label}:${lifecycleMode}`;
  }
  return label || env.LA_E2E_CLI_BATCH_SUITE_ID || 'unknown';
}

function formatDuration(durationMs) {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds === 0 ? `${minutes}m` : `${minutes}m ${remainingSeconds}s`;
}

// Setup can call back into the contained launcher through the dependency
// preparer. Publish exports before the canonical executable entrypoint starts.
if (require.main === module) {
  main();
}
