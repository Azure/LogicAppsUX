import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChildProcess } from 'child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stateless-direct-chain-unit-'));
const runnerPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'run-e2e-cli.js');
const lifecycleObserverPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'vscode-lifecycle-observer.js');
const lifecycleProducerPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'vscode-lifecycle-producer.js');
const stagedDotnetPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'vscode-staged-dotnet.js');
type ProcessClosure = Record<string, unknown> & {
  rootExitCode?: number;
  rootSignal?: string | null;
};
const runner = require(runnerPath) as {
  runDirectFamily(
    suiteId: string,
    visibleDelayMs: string | undefined,
    options: {
      scriptPath: string;
      resultsDir: string;
      batchRoot: string;
      seedDir?: string;
      timeoutMs: number;
      lifecycleVerificationRun?: (
        args: string[],
        options: { lifecycleVerificationOnly?: boolean; extraEnv?: NodeJS.ProcessEnv }
      ) => Promise<number>;
    }
  ): Promise<number>;
  _test: {
    spawnContainedProcess(
      executable: string,
      args: string[],
      options: { cwd: string; env: NodeJS.ProcessEnv; lifecycleVerificationOnly: true }
    ): {
      child: ChildProcess;
      diagnosticDirectory: string;
      diagnosticInvocation: string;
      readClosure(code: number | null, signal: NodeJS.Signals | null): ProcessClosure;
    };
    isLifecycleVerificationClosureAccepted(closure: ProcessClosure): boolean;
  };
};
const dependencyProducer = require(path.resolve(__dirname, '..', '..', '..', 'scripts', 'prepare-e2e-extension-dependencies.js')) as {
  CONTENT_MANIFEST_NAME: string;
  DOTNET_RUNTIME_EXTENSION: string;
  createContentManifest(
    extensionsDir: string,
    sourceContract: { requiredDependencies: string[] },
    options: { vscodeVersion: string; platform: NodeJS.Platform; arch: string }
  ): {
    extensions: Array<{ relativeLocation: string; version: string }>;
  };
  getTargetPlatform(platform?: NodeJS.Platform, arch?: string): string;
  readSourceContract(): { requiredDependencies: string[] };
  rebuildExtensionsJson(
    extensionsDir: string,
    installed: Array<{
      relativeLocation: string;
      version: string;
      packageJson: Record<string, unknown>;
    }>
  ): void;
};
const testCsDevKitVersion = '3.99.0';
const suiteId = 'statelessVariablesLifecycle';
const expected = ['runtimeDependencyBootstrap:bootstrap', `${suiteId}:create`, `${suiteId}:prepare`, `${suiteId}:reopen`];
const unitAzureEnv = {
  LA_E2E_CLI_AZURE_SUBSCRIPTION_ID: '00000000-0000-4000-8000-000000000001',
  LA_E2E_CLI_AZURE_TENANT_ID: '00000000-0000-4000-8000-000000000002',
  LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME: 'approved-existing-unit-rg',
  LA_E2E_CLI_AZURE_LOCATION_NAME: 'westus2',
  LA_E2E_CLI_AZURE_ACCESS_TOKEN: 'UNIT_ONLY_TOKEN_NOT_A_REAL_CREDENTIAL',
  LA_E2E_CLI_AZURE_ACCESS_TOKEN_EXPIRES_ON: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
  LA_E2E_CLI_AZURE_ACCESS_TOKEN_MINTED_AT: new Date().toISOString(),
};
const priorAzureEnv = Object.fromEntries(Object.keys(unitAzureEnv).map((key) => [key, process.env[key]]));
const originalEnv = {
  mode: process.env.UNIT_STATELESS_DIRECT_MODE,
  trace: process.env.UNIT_STATELESS_DIRECT_TRACE,
  journal: process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH,
  keep: process.env.LA_E2E_CLI_PRESERVE_WORKSPACES,
  preparedExtensions: process.env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR,
  extensions: process.env.LA_E2E_CLI_EXTENSIONS_DIR,
  runtimeRoot: process.env.LA_E2E_RUNTIME_DEPS_ROOT,
  cliRuntimeRoot: process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT,
  provisionOwner: process.env.LA_E2E_DOTNET_PROVISION_OWNER,
  runtimeLifetime: process.env.LA_E2E_RUNTIME_ROOT_LIFETIME,
};

// A bounded Node-only command fixture, not another E2E entry point. It executes
// the ACTUAL family orchestrator, phase writer and strict owned-root cleanup.
// Only VS Code phase execution/Core Tools probing are replaced with unit data.
const fixture = `
const assert = require('assert'), fs = require('fs'), path = require('path');
const api = require(${JSON.stringify(runnerPath)})._test;
const { installLifecycleObserver } = require(${JSON.stringify(lifecycleObserverPath)});
const { bindLifecycleProfile, resolveTestUserDataDir } = require(${JSON.stringify(lifecycleProducerPath)});
const stagedDotnet = require(${JSON.stringify(stagedDotnetPath)});
const mode = process.env.UNIT_STATELESS_DIRECT_MODE;
const tracePath = process.env.UNIT_STATELESS_DIRECT_TRACE;
const phases = [];
let invocations = 0;
const trace = {
  unitOnly: true,
  roots: [],
  runtimeRoot: process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT,
  pendingReceiptObservations: 0,
};
const record = (phase) => api.writeSuitePhaseResult(process.env, phase);
const expected = ${JSON.stringify(expected)};
async function writePrimaryLifecycleEvidence() {
  const directory = process.env.LA_E2E_LIFECYCLE_DIR;
  assert.ok(directory, 'Lifecycle fixture owner directory unavailable');
  const binding = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8'));
  assert.equal(binding.invocation, process.env.LA_E2E_LIFECYCLE_INVOCATION);
  assert.equal(binding.rootPid, process.pid);
  const profile = resolveTestUserDataDir(process.cwd(), process.env, {
    temporaryDirectory: process.env.TEMP,
    pid: process.pid,
  });
  const observerEnv = bindLifecycleProfile({ ...process.env, LA_E2E_CLI_USER_DATA_DIR: profile }, []);
  const host = path.join(profile, 'logs', 'stateless-unit', 'window1', 'exthost');
  const recorderLogDirectory = path.join(host, 'recorder');
  const outputLogDirectory = path.join(host, 'output_logging_current');
  fs.mkdirSync(recorderLogDirectory, { recursive: true });
  fs.mkdirSync(outputLogDirectory, { recursive: true });
  fs.writeFileSync(path.join(host, 'exthost.log'), \`[info] Extension host with pid \${process.pid} started.\`);
  // The scenario intentionally launches no runtime/design-time host. The real
  // recorder still requires the product output channel to prove that the
  // observed resource population is explicitly empty rather than unavailable.
  fs.writeFileSync(path.join(outputLogDirectory, '1-Azure Logic Apps (Standard).log'), '');

  const productRoot = path.join(directory, 'stateless-unit-product');
  const productMain = path.join(productRoot, 'product-main.js');
  const deactivated = path.join(directory, 'stateless-unit-product-deactivated');
  fs.mkdirSync(productRoot, { recursive: true });
  fs.writeFileSync(
    productMain,
    [
      "const fs = require('node:fs');",
      \`const marker = \${JSON.stringify(deactivated)};\`,
      'exports.deactivate = async () => {',
      '  const startedAt = Date.now();',
      '  await new Promise((resolve) => setTimeout(resolve, 75));',
      '  const completedAt = Date.now();',
      '  fs.writeFileSync(marker, JSON.stringify({ startedAt, completedAt }));',
      '};',
    ].join('\\n')
  );
  require(productMain);

  let stagedSettings = {};
  if (observerEnv.LA_E2E_REQUIRE_STAGED_DOTNET === '1') {
    const admission = stagedDotnet.verifyStagedDotnetSdk(
      observerEnv.LA_E2E_RUNTIME_DEPS_ROOT || observerEnv.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT,
      { full: false }
    );
    stagedSettings = stagedDotnet.stagedDotnetSettings(admission);
  }
  const vscode = {
    tasks: {
      onDidStartTaskProcess: () => ({ dispose() {} }),
      taskExecutions: [],
    },
    debug: {
      activeDebugSession: undefined,
    },
    extensions: {
      getExtension: () => ({
        activate: async () => undefined,
        extensionPath: productRoot,
        packageJSON: { main: 'product-main.js' },
      }),
    },
    workspace: {
      workspaceFolders: [],
      getConfiguration: (section) => ({
        get: (key) => stagedSettings[\`\${section}.\${key}\`],
      }),
    },
    version: 'stateless-unit-recorder',
  };
  const context = {
    logUri: { scheme: 'file', fsPath: recorderLogDirectory },
    subscriptions: [],
  };
  const observer = await installLifecycleObserver(vscode, observerEnv, context);
  assert.ok(observer, 'Production lifecycle recorder was not installed');
  try {
    await observer.shutdown();
  } finally {
    observer.dispose();
  }
  assert.ok(fs.existsSync(deactivated), 'Actual product deactivation export did not run');
  const deactivation = JSON.parse(fs.readFileSync(deactivated, 'utf8'));
  assert.ok(
    deactivation.completedAt - deactivation.startedAt >= 50,
    'Product deactivation must complete only after its asynchronous work is awaited'
  );
  const records = fs.readFileSync(observer.receipt, 'utf8').trim().split(/\\r?\\n/).map(JSON.parse);
  const shutdowns = records.filter((record) => record.kind === 'shutdown');
  assert.equal(shutdowns.length, 1, 'Production recorder must publish one actual shutdown/resource receipt');
  const shutdown = shutdowns[0];
  assert.ok(
    shutdown.shutdown.observedAt >= deactivation.completedAt,
    'Shutdown evidence must not be published before asynchronous product deactivation completes'
  );
  assert.ok(
    Date.parse(shutdown.resources.processHandleRelease.observedAtUtc) >= deactivation.completedAt,
    'Native release observation must begin only after asynchronous product deactivation completes'
  );
  assert.ok(
    shutdown.resources.observedAt >= deactivation.completedAt,
    'Final resource evidence must not be published before asynchronous product deactivation completes'
  );
  assert.deepEqual(shutdown.shutdown.ownedProcesses, [], 'No runtime or design-time process should be invented');
  assert.deepEqual(shutdown.resources.processHandleRelease.processes, [], 'Native observer must prove the empty process set');
  assert.deepEqual(shutdown.resources.ports, [], 'Native product log observation must prove the empty port set');
  assert.deepEqual(shutdown.resources.portProbes, [], 'No release probe may be fabricated for an absent port');
  assert.deepEqual(shutdown.resources.checked, ['runtime', 'design-time', 'ports', 'locks']);
  trace.lifecycleResourceProof = {
    shutdownReceipt: shutdown.shutdown.processCaptureReceipt,
    releaseReceipt: shutdown.resources.receipt,
    observedProcessCount: shutdown.resources.processHandleRelease.processes.length,
    observedPortCount: shutdown.resources.ports.length,
    deactivationStartedAt: deactivation.startedAt,
    deactivationCompletedAt: deactivation.completedAt,
    shutdownObservedAt: shutdown.shutdown.observedAt,
    releaseObservedAt: Date.parse(shutdown.resources.processHandleRelease.observedAtUtc),
  };
}
if (mode === 'stale') {
  for (const phaseId of expected) record({phaseId, label:'unit-stale', complete:true, exitCode:0, cleanupVerified:true, signal:null, diagnosticsError:''});
}
if (mode === 'retained-root') process.env.LA_E2E_CLI_PRESERVE_WORKSPACES = '1';
const operations = {
  waitForFuncCoreToolsAtDependencyRoot: async (dependencyRoot) => {
    assert.ok(fs.existsSync(dependencyRoot));
    assert.equal(invocations, 1);
  },
  runVscodeTest: async (args, options) => {
    const env = {...process.env, ...options.extraEnv};
    const label = args[1];
    const phaseId = api.getSuitePhaseId(label, env);
    const index = invocations++;
    assert.equal(env.LA_E2E_CLI_AZURE_SUBSCRIPTION_ID, ${JSON.stringify(unitAzureEnv.LA_E2E_CLI_AZURE_SUBSCRIPTION_ID)});
    assert.equal(env.LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME, ${JSON.stringify(unitAzureEnv.LA_E2E_CLI_AZURE_RESOURCE_GROUP_NAME)});
    assert.ok(env.LA_E2E_CLI_AZURE_ACCESS_TOKEN, 'Approved scoped token must reach the phase executor');
    if (env.LA_E2E_CLI_STATELESS_VARIABLES_MODE === 'prepare') {
      assert.equal(env.LA_E2E_CLI_AUTO_START_DESIGN_TIME, '0', 'Preparation must not compete with activation-time startup');
    }
    if (env.LA_E2E_CLI_STATELESS_VARIABLES_MODE === 'run') {
      assert.equal(env.LA_E2E_CLI_MINIMAL_ACTIVATION, '0', 'Real debug startup must register Functions task-process listeners');
      assert.equal(env.LA_E2E_CLI_AUTO_START_DESIGN_TIME, '1', 'Fresh activation host must exercise product auto-start');
      assert.equal(env.LA_E2E_CLI_EXPECT_AZURE_LOGIC_APPS_CHANNEL, '1', 'Activation diagnostics require the product output channel');
      assert.equal(
        options.controlledFuncDirectory,
        path.join(env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, 'FuncCoreTools'),
        'Activation host must apply controlled Func resolution after assembling its final environment'
      );
    }
    const scratch = fs.mkdtempSync(path.join(process.env.TEMP, 'unit-phase-'));
    fs.writeFileSync(path.join(scratch, 'owned.txt'), 'unit-owned');
    fs.rmSync(scratch, {recursive:true});
    const cleaned = !fs.existsSync(scratch);
    const phase = {phaseId, label, exitCode:0, signal:null, complete:cleaned,
      cleanupVerified:cleaned, cleanupLedger:{verified:cleaned}, diagnosticsError:'',
      mochaPassingCount:0, unitFixture:true};
    if (mode === 'model-hint') {
      // Deliberately untrusted callee data: never a process-observer proof.
      phase.processCleanup = {retainedOriginalIdentitiesVerified:true};
      phase.originalProcessClosureVerified = true;
      phase.processClosureProof = 'retained-original-identities';
    }
    if (index === 1 && mode.startsWith('incomplete')) phase.complete = false;
    phases.push(phase);
    if (!mode.startsWith('reordered') && !(mode === 'missing-zero-exit' && index === 1)) record(phase);
    if (mode === 'duplicate' && index === 1) record(phase);
    if (env.LA_E2E_CLI_WORKSPACE_PARENT) {
      const workspaceParent = env.LA_E2E_CLI_WORKSPACE_PARENT;
      if (!trace.roots.includes(workspaceParent)) trace.roots.push(workspaceParent);
      const entry = {label:'stateless-variables', appType:'standard',
        workspaceFilePath:path.join(workspaceParent, 'unit.code-workspace')};
      fs.writeFileSync(entry.workspaceFilePath, '{"folders":[]}');
      if (env.LA_E2E_CLI_STATELESS_VARIABLES_MODE === 'create') {
        fs.writeFileSync(env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MANIFEST, JSON.stringify([entry]));
      }
    }
    const pending = JSON.parse(fs.readFileSync(env.LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH, 'utf8'));
    assert.equal(pending.complete, false, 'Leaf phase writer must not finalize the direct family');
    trace.pendingReceiptObservations++;
    if (mode.startsWith('reordered') && index === 3) {
      for (const item of [phases[1], phases[0], phases[2], phases[3]]) record(item);
    }
  }
};
api.runStatelessVariablesLifecycle(undefined, operations).then(async () => {
  assert.equal(invocations, 4);
  for (const owned of trace.roots) assert.equal(fs.existsSync(owned), false, 'Actual family cleanup must remove both roots');
  if (mode !== 'missing-lifecycle-evidence') {
    await writePrimaryLifecycleEvidence();
    trace.lifecycleEvidenceWritten = true;
  }
  trace.actorFinishedAt = new Date().toISOString();
  if (mode === 'missing-file') fs.unlinkSync(process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH);
  if (mode === 'malformed') fs.appendFileSync(process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH, '\\n{');
  if (mode === 'missing-artifacts') {
    fs.unlinkSync(process.env.LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH);
    fs.unlinkSync(process.env.LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH);
  }
}).catch((error) => {
  trace.orchestratorError = [error.stack || error.message, ...(error.errors || []).map((item) => item.stack || item.message || String(item))].join('\\n');
  // Deliberately reproduce the reviewed bug: force zero after incomplete phase
  // data and actual owned cleanup. The real parent wrapper must reject it.
  if (!mode.endsWith('zero-exit')) process.exitCode = 1;
}).finally(() => {
  trace.invocations = invocations;
  fs.writeFileSync(tracePath, JSON.stringify(trace));
});
`;

const lifecycleVerifierFixture = `
const assert = require('assert'), fs = require('fs'), path = require('path');
const { observeProcesses } = require(${JSON.stringify(lifecycleObserverPath)});
async function main() {
  const directory = process.env.LA_E2E_LIFECYCLE_DIR;
  assert.ok(directory, 'Lifecycle verifier owner directory unavailable');
  const binding = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8'));
  assert.equal(binding.invocation, process.env.LA_E2E_LIFECYCLE_INVOCATION);
  assert.equal(binding.rootPid, process.pid);
  const nativeIdentity = await observeProcesses(directory, [process.pid]);
  const startup = {
    schemaVersion: 1,
    ...binding,
    kind: 'startup',
    source: 'logicapps-subsequent-startup',
    verified: true,
    receipt: 'stateless-unit-contained-verifier-startup',
    launchId: binding.invocation,
    domain: process.env.LA_E2E_LIFECYCLE_STARTUP_DOMAIN,
    extensionHostPid: process.pid,
    observedAt: Date.now(),
    nativeIdentity,
  };
  fs.writeFileSync(path.join(directory, 'stateless-unit-verifier.observer.jsonl'), \`\${JSON.stringify(startup)}\\n\`);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
`;

interface Receipt {
  suiteId: string;
  generatedAt: string;
  complete: boolean;
  exitCode: number;
  signal: string | null;
  cleanupVerified: boolean;
  diagnosticsError: string;
  phaseCompleteness: boolean;
  originalProcessClosureVerified: boolean;
  processClosureProof: 'retained-original-identities' | 'original-identities-unverified';
  lifecycleFinalized: boolean;
  phaseJournalPath: string;
  expectedPhaseIds: string[];
  observedPhaseIds: string[];
  missingPhaseIds: string[];
  unexpectedPhaseIds: string[];
  duplicatePhaseIds: string[];
  blockedPhaseIds: string[];
  phaseResults: Array<{
    phaseId: string;
    complete: boolean;
    exitCode: number;
    signal: string | null;
    cleanupVerified: boolean;
    diagnosticsError: string;
  }>;
}
interface Ledger {
  verified: boolean;
  processTreeVerified: boolean;
  transientCleanupVerified: boolean;
  processCleanup: {
    verified: boolean;
    checkedAt: string;
    retainedOriginalIdentitiesVerified: boolean;
    mechanism?: 'windows-job-object' | 'linux-subreaper';
    containmentEstablished?: boolean;
    containmentEmpty?: boolean;
    rootPid?: number;
    rootExitCode?: number;
    rootSignal?: string | null;
    escapedDescendants?: number[];
    activeContainedProcessCount?: number;
    lifecycleEvidenceProductionAttempted?: boolean;
    lifecycleProducerError?: string;
    lifecycleEvidence?: {
      invocation: string;
      rootPid: number;
      startup?: {
        source: string;
        actualInvocation: string;
        extensionHostPid: number;
        nativeIdentity?: {
          processes?: Array<{ pid: number; metadataStatus?: string }>;
        };
      };
    };
    lifecycleAcceptance?: {
      accepted?: boolean;
      product?: string;
    };
  };
}
interface Trace {
  roots: string[];
  runtimeRoot: string;
  invocations: number;
  pendingReceiptObservations: number;
  actorFinishedAt?: string;
  lifecycleEvidenceWritten?: boolean;
  lifecycleResourceProof?: {
    shutdownReceipt: string;
    releaseReceipt: string;
    observedProcessCount: number;
    observedPortCount: number;
    deactivationStartedAt: number;
    deactivationCompletedAt: number;
    shutdownObservedAt: number;
    releaseObservedAt: number;
  };
  orchestratorError?: string;
}

interface LifecycleVerifierRun {
  directory: string;
  invocation: string;
  rootPid: number;
}

function createLifecycleVerificationRun(scriptPath: string, runs: LifecycleVerifierRun[]) {
  return async (args: string[], options: { lifecycleVerificationOnly?: boolean; extraEnv?: NodeJS.ProcessEnv }): Promise<number> => {
    assert.deepStrictEqual(args, ['--label', 'lifecycleStartupProof']);
    assert.strictEqual(options.lifecycleVerificationOnly, true);
    const launch = runner._test.spawnContainedProcess(process.execPath, [scriptPath], {
      cwd: path.resolve(__dirname, '..', '..', '..'),
      env: { ...process.env, ...options.extraEnv },
      lifecycleVerificationOnly: true,
    });
    const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      launch.child.once('error', reject);
      launch.child.once('close', (childCode, childSignal) => resolve({ code: childCode, signal: childSignal }));
    });
    const closure = launch.readClosure(code, signal);
    assert.strictEqual(runner._test.isLifecycleVerificationClosureAccepted(closure), true);
    assert.strictEqual(closure.rootExitCode, 0);
    assert.strictEqual(closure.rootSignal, null);
    runs.push({
      directory: launch.diagnosticDirectory,
      invocation: launch.diagnosticInvocation,
      rootPid: closure.rootPid as number,
    });
    return closure.rootExitCode as number;
  };
}

function createPreparedExtensionsSeed(seedDir: string): void {
  const sourceContract = dependencyProducer.readSourceContract();
  const targetPlatform = dependencyProducer.getTargetPlatform();
  fs.mkdirSync(seedDir, { recursive: true });
  for (const extensionId of sourceContract.requiredDependencies) {
    const [publisher, name] = extensionId.split('.');
    const version = extensionId === 'ms-dotnettools.csdevkit' ? testCsDevKitVersion : '1.0.0';
    const extensionDir = path.join(seedDir, `${extensionId}-${version}`);
    fs.mkdirSync(extensionDir, { recursive: true });
    const extensionDependencies =
      extensionId === 'ms-dotnettools.csharp'
        ? [dependencyProducer.DOTNET_RUNTIME_EXTENSION]
        : extensionId === 'ms-dotnettools.csdevkit'
          ? ['ms-dotnettools.csharp']
          : [];
    fs.writeFileSync(
      path.join(extensionDir, 'package.json'),
      JSON.stringify({
        publisher,
        name,
        version,
        extensionDependencies,
        __metadata: {
          targetPlatform: extensionId === 'ms-dotnettools.csdevkit' ? targetPlatform : 'universal',
        },
      })
    );
    fs.writeFileSync(path.join(extensionDir, 'payload.txt'), extensionId);
    if (extensionId === 'ms-dotnettools.csdevkit') {
      const payloadDir =
        process.platform === 'win32'
          ? path.join(extensionDir, 'dist', 'native', targetPlatform)
          : path.join(extensionDir, 'components', 'server', 'ubuntu', process.arch === 'arm64' ? 'arm64' : 'x64');
      fs.mkdirSync(payloadDir, { recursive: true });
      fs.writeFileSync(path.join(payloadDir, process.platform === 'win32' ? 'NodeAddon.node' : 'payload'), 'native');
      if (process.platform !== 'win32') {
        fs.writeFileSync(path.join(extensionDir, 'components', 'server', 'CSDevKit'), 'server');
      }
    }
  }
  const manifest = dependencyProducer.createContentManifest(seedDir, sourceContract, {
    vscodeVersion: 'stable',
    platform: process.platform,
    arch: process.arch,
  });
  fs.writeFileSync(path.join(seedDir, dependencyProducer.CONTENT_MANIFEST_NAME), JSON.stringify(manifest));
  dependencyProducer.rebuildExtensionsJson(
    seedDir,
    manifest.extensions.map((entry) => ({
      ...entry,
      packageJson: JSON.parse(fs.readFileSync(path.join(seedDir, entry.relativeLocation, 'package.json'), 'utf8')),
    }))
  );
}

async function main(): Promise<void> {
  Object.assign(process.env, unitAzureEnv); // Synthetic unit credential avoids all Azure token-provider/network calls.
  const runtimeRoot = path.join(root, 'job-owned-runtime');
  const ownerToken = 'stateless-direct-unit-owner';
  const funcBinary = path.join(runtimeRoot, 'FuncCoreTools', process.platform === 'win32' ? 'func.exe' : 'func');
  fs.mkdirSync(path.join(runtimeRoot, 'DotNetSDK'), { recursive: true });
  fs.mkdirSync(path.dirname(funcBinary), { recursive: true });
  fs.writeFileSync(funcBinary, 'unit-func');
  fs.writeFileSync(
    path.join(runtimeRoot, '.e2e-dotnet-provision.json'),
    JSON.stringify({
      schemaVersion: 1,
      runtimeRoot,
      requiredSdkVersions: ['6.0.428', '8.0.428', '10.0.405'],
      ownerToken,
    })
  );
  Object.assign(process.env, {
    LA_E2E_RUNTIME_DEPS_ROOT: runtimeRoot,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeRoot,
    LA_E2E_DOTNET_PROVISION_OWNER: ownerToken,
    LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
  });
  const scriptPath = path.join(root, 'node-only-phase-fixture.js');
  fs.writeFileSync(scriptPath, fixture);
  const lifecycleVerifierScriptPath = path.join(root, 'node-only-lifecycle-verifier-fixture.js');
  fs.writeFileSync(lifecycleVerifierScriptPath, lifecycleVerifierFixture);
  const lifecycleVerifierRuns: LifecycleVerifierRun[] = [];
  const lifecycleVerificationRun = createLifecycleVerificationRun(lifecycleVerifierScriptPath, lifecycleVerifierRuns);
  const seedDir = path.join(root, 'extensions-seed');
  createPreparedExtensionsSeed(seedDir);
  const modes = [
    'success',
    'missing-artifacts',
    'missing-lifecycle-evidence',
    'model-hint',
    'missing-zero-exit',
    'missing-file',
    'stale',
    'reordered',
    'reordered-zero-exit',
    'duplicate',
    'incomplete',
    'incomplete-zero-exit',
    'retained-root',
    'malformed',
  ];
  for (const mode of modes) {
    const caseRoot = path.join(root, mode);
    const resultsDir = path.join(caseRoot, 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    const terminalPath = path.join(resultsDir, `${suiteId}.terminal-result.json`);
    const ledgerPath = path.join(resultsDir, `${suiteId}.cleanup-ledger.json`);
    fs.writeFileSync(
      terminalPath,
      '{"complete":true,"oldSuccessfulReceipt":true,"originalProcessClosureVerified":true,"processClosureProof":"retained-original-identities"}'
    );
    fs.writeFileSync(ledgerPath, '{"verified":true,"oldSuccessfulReceipt":true}');
    const staleJournal = path.join(caseRoot, 'caller-stale.jsonl');
    fs.writeFileSync(staleJournal, '{"phaseId":"wrong-old-family"}');
    process.env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH = staleJournal;
    process.env.UNIT_STATELESS_DIRECT_MODE = mode;
    process.env.UNIT_STATELESS_DIRECT_TRACE = path.join(caseRoot, 'actual-orchestrator-trace.json');
    delete process.env.LA_E2E_CLI_PRESERVE_WORKSPACES;
    const code = await runner.runDirectFamily(suiteId, undefined, {
      scriptPath,
      seedDir,
      resultsDir,
      batchRoot: path.join(caseRoot, 'batch'),
      timeoutMs: 30_000,
      lifecycleVerificationRun,
    });
    const terminal = JSON.parse(fs.readFileSync(terminalPath, 'utf8')) as Receipt;
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Ledger;
    const trace = JSON.parse(fs.readFileSync(process.env.UNIT_STATELESS_DIRECT_TRACE, 'utf8')) as Trace;
    assert.ok(fs.existsSync(trace.runtimeRoot), 'Job-owned runtime root must survive stateless family cleanup');
    const diagnosticSucceeded = mode === 'success' || mode === 'missing-artifacts';
    assert.strictEqual(
      code,
      diagnosticSucceeded ? 0 : 1,
      `${mode}: actual wrapper exit must follow phase/finalizer diagnostic outcome; orchestratorError=${trace.orchestratorError ?? 'none'}`
    );
    assert.strictEqual(terminal.complete, diagnosticSucceeded, mode);
    assert.strictEqual(terminal.exitCode, diagnosticSucceeded ? 0 : 1, mode);
    assert.strictEqual(terminal.lifecycleFinalized, true, mode);
    assert.strictEqual(ledger.verified, diagnosticSucceeded, 'No inadmissible ordered-phase chain may have a verified ledger');
    assert.strictEqual(terminal.suiteId, suiteId);
    assert.deepStrictEqual(terminal.expectedPhaseIds, expected);
    assert.ok(!fs.readFileSync(terminalPath, 'utf8').includes('oldSuccessfulReceipt'));
    assert.ok(!fs.readFileSync(ledgerPath, 'utf8').includes('oldSuccessfulReceipt'));
    if (mode === 'model-hint') {
      assert.strictEqual(terminal.complete, false, 'Verified outer closure cannot waive an unproven leaf process receipt');
      assert.strictEqual(terminal.cleanupVerified, false);
      assert.ok(
        terminal.phaseResults.every((phase) => Object.prototype.hasOwnProperty.call(phase, 'processCleanup')),
        'Terminal projection must retain the rejected leaf claims for audit rather than hiding them'
      );
    }
    if (mode === 'missing-lifecycle-evidence') {
      assert.strictEqual(trace.orchestratorError, undefined, 'Missing evidence control must keep the stateless scenario successful');
      assert.strictEqual(trace.lifecycleEvidenceWritten, undefined);
      assert.strictEqual(trace.lifecycleResourceProof, undefined);
      assert.strictEqual(ledger.processCleanup.lifecycleEvidenceProductionAttempted, true);
      assert.strictEqual(ledger.processCleanup.lifecycleEvidence, undefined);
      assert.match(ledger.processCleanup.lifecycleProducerError ?? '', /authenticated extension-host lifecycle records|without evidence/);
      assert.strictEqual(ledger.processCleanup.lifecycleAcceptance?.accepted, false);
    }
    assert.strictEqual(fs.readFileSync(staleJournal, 'utf8'), '{"phaseId":"wrong-old-family"}');
    if (ledger.processCleanup.retainedOriginalIdentitiesVerified) {
      assert.strictEqual(
        ledger.processCleanup.verified,
        true,
        'Kernel ownership containment must be verified empty before cleanup succeeds'
      );
      assert.ok(
        /^(windows-job-object|linux-subreaper)$/.test(ledger.processCleanup.mechanism ?? '') &&
          ledger.processCleanup.containmentEstablished === true &&
          ledger.processCleanup.containmentEmpty === true &&
          Number.isInteger(ledger.processCleanup.rootPid) &&
          Number.isInteger(ledger.processCleanup.rootExitCode) &&
          ledger.processCleanup.rootSignal === null &&
          ledger.processCleanup.escapedDescendants?.length === 0 &&
          (!Number.isInteger(ledger.processCleanup.activeContainedProcessCount) ||
            ledger.processCleanup.activeContainedProcessCount === 0) &&
          ledger.processCleanup.checkedAt,
        'No fabricated ownership-containment proof'
      );
      assert.strictEqual(
        terminal.originalProcessClosureVerified,
        true,
        'The terminal must project only the verified empty ownership container'
      );
      assert.strictEqual(terminal.processClosureProof, 'retained-original-identities');
    } else {
      assert.strictEqual(diagnosticSucceeded, false, 'A successful lifecycle must retain and verify its original wrapper identity');
      assert.strictEqual(ledger.processCleanup.verified, false, 'Uncaptured or unverifiable identities must fail process cleanup');
      assert.strictEqual(terminal.originalProcessClosureVerified, false);
      assert.strictEqual(terminal.processClosureProof, 'original-identities-unverified');
    }
    if (diagnosticSucceeded) {
      // Assert the user-supplied supplementary terminal contract on the real
      // shared-writer artifact, not a separately constructed receipt/checker.
      assert.strictEqual(terminal.signal, null);
      assert.strictEqual(terminal.cleanupVerified, true);
      assert.strictEqual(terminal.diagnosticsError, '');
      assert.strictEqual(terminal.phaseCompleteness, true);
      assert.deepStrictEqual(terminal.missingPhaseIds, []);
      assert.deepStrictEqual(terminal.unexpectedPhaseIds, []);
      assert.deepStrictEqual(terminal.duplicatePhaseIds, []);
      assert.deepStrictEqual(terminal.blockedPhaseIds, []);
      assert.strictEqual(terminal.phaseResults.length, expected.length);
      terminal.phaseResults.forEach((phase, index) =>
        assert.deepStrictEqual(phase, {
          phaseId: expected[index],
          complete: true,
          exitCode: 0,
          signal: null,
          cleanupVerified: true,
          diagnosticsError: '',
        })
      );
      assert.notStrictEqual(terminal.phaseJournalPath, staleJournal);
      assert.ok(fs.existsSync(terminal.phaseJournalPath), 'Fresh scoped phase journal must be retained as provenance');
      assert.ok(trace.actorFinishedAt);
      assert.strictEqual(trace.lifecycleEvidenceWritten, true);
      assert.deepStrictEqual(
        {
          observedProcessCount: trace.lifecycleResourceProof?.observedProcessCount,
          observedPortCount: trace.lifecycleResourceProof?.observedPortCount,
        },
        { observedProcessCount: 0, observedPortCount: 0 },
        'Successful no-runtime scenario must retain explicit observer-backed empty resource proof'
      );
      assert.ok(trace.lifecycleResourceProof?.shutdownReceipt);
      assert.ok(trace.lifecycleResourceProof?.releaseReceipt);
      assert.notStrictEqual(
        trace.lifecycleResourceProof.shutdownReceipt,
        trace.lifecycleResourceProof.releaseReceipt,
        'Pre-deactivation and post-deactivation native observations must be separate receipts'
      );
      assert.ok(fs.existsSync(trace.lifecycleResourceProof.shutdownReceipt));
      assert.ok(fs.existsSync(trace.lifecycleResourceProof.releaseReceipt));
      assert.ok(
        trace.lifecycleResourceProof.deactivationCompletedAt - trace.lifecycleResourceProof.deactivationStartedAt >= 50,
        'Fixture must exercise an actually awaited asynchronous deactivation'
      );
      assert.ok(
        trace.lifecycleResourceProof.shutdownObservedAt >= trace.lifecycleResourceProof.deactivationCompletedAt,
        'Accepted shutdown evidence must follow asynchronous deactivation completion'
      );
      assert.ok(
        trace.lifecycleResourceProof.releaseObservedAt >= trace.lifecycleResourceProof.deactivationCompletedAt,
        'Accepted release evidence must follow asynchronous deactivation completion'
      );
      assert.strictEqual(ledger.processCleanup.lifecycleAcceptance?.accepted, true);
      const lifecycleEvidence = ledger.processCleanup.lifecycleEvidence;
      assert.ok(lifecycleEvidence?.startup, 'Successful wrapper must retain accepted lifecycle startup evidence');
      const verifier = lifecycleVerifierRuns.find((run) => run.invocation === lifecycleEvidence.startup?.actualInvocation);
      assert.ok(verifier, 'Accepted startup evidence must bind to the separately contained verifier');
      assert.notStrictEqual(lifecycleEvidence.startup.actualInvocation, lifecycleEvidence.invocation);
      assert.notStrictEqual(lifecycleEvidence.startup.extensionHostPid, lifecycleEvidence.rootPid);
      assert.strictEqual(lifecycleEvidence.startup.extensionHostPid, verifier.rootPid);
      assert.strictEqual(
        lifecycleEvidence.startup.nativeIdentity?.processes?.some(
          (processRecord) => processRecord.pid === verifier.rootPid && processRecord.metadataStatus === 'captured'
        ),
        true,
        'Accepted startup evidence must contain the verifier process identity captured by native containment'
      );
      assert.ok(
        Date.parse(ledger.processCleanup.checkedAt) >= Date.parse(trace.actorFinishedAt),
        'Observed normal child closure/process cleanup must follow actual orchestrator cleanup'
      );
      assert.ok(
        Date.parse(terminal.generatedAt) >= Date.parse(ledger.processCleanup.checkedAt),
        'Final label-specific terminal must follow the real process-cleanup observation'
      );
      assert.strictEqual(ledger.verified, true);
      assert.strictEqual(ledger.transientCleanupVerified, true);
      assert.deepStrictEqual(terminal.observedPhaseIds, expected);
      assert.strictEqual(trace.invocations, 4);
      assert.strictEqual(trace.pendingReceiptObservations, 4);
      trace.roots.forEach((owned) => assert.ok(!fs.existsSync(owned)));
    }
    if (mode === 'missing-zero-exit') {
      assert.ok(trace.orchestratorError, 'The actual orchestrator must reject incomplete phases before the forced-zero fault');
      assert.strictEqual(trace.invocations, 4);
      trace.roots.forEach((owned) => assert.ok(!fs.existsSync(owned)), 'Reviewed zero-after-cleanup failure must be reproduced');
    }
    if (mode === 'retained-root') {
      assert.ok(
        trace.roots.some((owned) => fs.existsSync(owned)),
        'Actual retained root must make admission fail'
      );
      assert.strictEqual(ledger.verified, false);
    }
  }
  const pipelineCaseRoot = path.join(root, 'pipeline-seed');
  process.env.UNIT_STATELESS_DIRECT_MODE = 'success';
  process.env.UNIT_STATELESS_DIRECT_TRACE = path.join(pipelineCaseRoot, 'actual-orchestrator-trace.json');
  process.env.LA_E2E_CLI_EXTENSIONS_DIR = seedDir;
  delete process.env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR;
  const pipelineCode = await runner.runDirectFamily(suiteId, undefined, {
    scriptPath,
    resultsDir: path.join(pipelineCaseRoot, 'results'),
    batchRoot: path.join(pipelineCaseRoot, 'batch'),
    timeoutMs: 30_000,
    lifecycleVerificationRun,
  });
  assert.strictEqual(pipelineCode, 0, 'The actual ADO extension-directory contract must admit the prepared seed without a private alias');
  const pipelineTrace = JSON.parse(fs.readFileSync(process.env.UNIT_STATELESS_DIRECT_TRACE, 'utf8')) as Trace;
  assert.strictEqual(pipelineTrace.invocations, 4);
  assert.ok(fs.existsSync(seedDir), 'Admitting the prepared seed must not remove its original shared preparation directory');

  const missingCaseRoot = path.join(root, 'missing-seed');
  process.env.LA_E2E_CLI_EXTENSIONS_DIR = path.join(root, 'absent-extensions');
  process.env.UNIT_STATELESS_DIRECT_TRACE = path.join(missingCaseRoot, 'must-not-launch.json');
  const messages: string[] = [];
  const originalConsoleError = console.error;
  let missingCode: number;
  try {
    console.error = (...args: unknown[]) => messages.push(args.map(String).join(' '));
    missingCode = await runner.runDirectFamily(suiteId, undefined, {
      scriptPath,
      resultsDir: path.join(missingCaseRoot, 'results'),
      batchRoot: path.join(missingCaseRoot, 'batch'),
      timeoutMs: 30_000,
    });
  } finally {
    console.error = originalConsoleError;
  }
  assert.strictEqual(missingCode, 1);
  assert.ok(
    messages.some((message) => message.includes('Missing prepared extensions seed')),
    'Preparation failure must reach CLI logs'
  );
  assert.ok(!fs.existsSync(process.env.UNIT_STATELESS_DIRECT_TRACE), 'Missing admitted seed must fail before any phase launches');
  const missingTerminal = JSON.parse(
    fs.readFileSync(path.join(missingCaseRoot, 'results', `${suiteId}.terminal-result.json`), 'utf8')
  ) as Receipt;
  assert.strictEqual(missingTerminal.complete, false);
  assert.ok(missingTerminal.diagnosticsError.includes('Missing prepared extensions seed'));
  console.log(
    `[statelessVariablesDirect.unit] ${modes.length + 2} actual Node-only chains passed; kernel ownership-containment controls verified, no native credit`
  );
}

main()
  .finally(() => {
    for (const [key, value] of Object.entries({
      UNIT_STATELESS_DIRECT_MODE: originalEnv.mode,
      UNIT_STATELESS_DIRECT_TRACE: originalEnv.trace,
      LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: originalEnv.journal,
      LA_E2E_CLI_PRESERVE_WORKSPACES: originalEnv.keep,
      LA_E2E_CLI_PREPARED_EXTENSIONS_DIR: originalEnv.preparedExtensions,
      LA_E2E_CLI_EXTENSIONS_DIR: originalEnv.extensions,
      LA_E2E_RUNTIME_DEPS_ROOT: originalEnv.runtimeRoot,
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: originalEnv.cliRuntimeRoot,
      LA_E2E_DOTNET_PROVISION_OWNER: originalEnv.provisionOwner,
      LA_E2E_RUNTIME_ROOT_LIFETIME: originalEnv.runtimeLifetime,
      ...priorAzureEnv,
    })) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
