/* global Buffer, __dirname, console, module, process, require, setTimeout, clearTimeout */
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { formatErrorForDiagnostics } = require('./e2e-cli-diagnostics');
const { canContinueAfterProcessCleanup, isTerminalProcessClosureAccepted } = require('./vscode-lifecycle-acceptance');

const extensionRoot = path.resolve(__dirname, '..');
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const suiteId = 'workspaceMultiRoot';
const expectedPhases = Object.freeze(['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen']);

function createMultiRootDiagnosticRoot(parent) {
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, 'multi-root-'));
}

function writeSanitizedInvocation(root, context) {
  fs.writeFileSync(
    path.join(root, 'invocation-sanitized.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        suiteId,
        invocation: context.invocation,
        identity: context.identity,
        startedUtc: context.startedUtc,
        requestedVersion: context.requestedVersion,
      },
      null,
      2
    )}\n`,
    { flag: 'wx' }
  );
}

function recordPhaseStart(file, context, phaseId) {
  assert.ok(expectedPhases.includes(phaseId), `Unknown multi-root phase start: ${phaseId}`);
  fs.appendFileSync(
    file,
    `${JSON.stringify({
      schemaVersion: 1,
      suiteId,
      invocation: context.invocation,
      identity: context.identity,
      phaseId,
      startedUtc: new Date().toISOString(),
    })}\n`
  );
}

function lifecycleEvidenceRoute(value, sourcePhase) {
  assert.ok(value && path.isAbsolute(value.directory), 'Lifecycle evidence directory must be absolute');
  assert.match(value.invocation || '', /^[a-f0-9-]{36}$/, 'Lifecycle evidence invocation is invalid');
  assert.ok(['create', 'reopen'].includes(sourcePhase), 'Unknown lifecycle evidence source phase');
  return { directory: path.resolve(value.directory), invocation: value.invocation, sourcePhase };
}

function launchContainedReopen(spawnContainedProcess, executable, args, env) {
  assert.equal(typeof spawnContainedProcess, 'function', 'Multi-root reopen requires the native containment launcher');
  const launch = spawnContainedProcess(executable, args, { bindLifecycleLaunchArgs: true, cwd: extensionRoot, env });
  assert.ok(
    launch?.child && typeof launch.readClosure === 'function' && typeof launch.verifyStartup === 'function',
    'Multi-root reopen containment launch is incomplete'
  );
  const route = lifecycleEvidenceRoute(
    {
      directory: launch.diagnosticDirectory,
      invocation: launch.diagnosticInvocation,
    },
    'reopen'
  );
  if (env.LA_E2E_LIFECYCLE_DIR) {
    assert.notEqual(route.directory, path.resolve(env.LA_E2E_LIFECYCLE_DIR), 'Multi-root reopen reused the outer lifecycle owner');
    assert.notEqual(route.invocation, env.LA_E2E_LIFECYCLE_INVOCATION, 'Multi-root reopen reused the outer lifecycle invocation');
  }
  return {
    launch,
    route,
  };
}

function isContainedReopenTerminalAccepted(processCleanup) {
  if (processCleanup?.lifecycleEvidenceProductionAttempted !== true || processCleanup.lifecycleEvidence === undefined) {
    return false;
  }
  return isTerminalProcessClosureAccepted({
    originalProcessClosureVerified: processCleanup?.retainedOriginalIdentitiesVerified === true,
    processClosureProof: 'retained-original-identities',
    processCleanup,
  });
}

function validateContainedReopenClosure(processCleanup) {
  const reason =
    processCleanup?.error ||
    processCleanup?.lifecycleProducerError ||
    processCleanup?.lifecycleEvidence?.startupResolutionError ||
    processCleanup?.lifecycleAcceptance?.reason ||
    'native owner did not verify the contained reopen';
  assert.ok(isContainedReopenTerminalAccepted(processCleanup), `Multi-root reopen lifecycle/process cleanup failed: ${reason}`);
  return processCleanup;
}

async function settleContainedReopenClosure(launch, processCleanup) {
  if (!isContainedReopenTerminalAccepted(processCleanup) && canContinueAfterProcessCleanup(processCleanup)) {
    await launch.verifyStartup(processCleanup);
  }
  return validateContainedReopenClosure(processCleanup);
}

const nativeCleanupBlocker =
  'workspaceMultiRoot native finalization blocked: missing live retained Code/Func/task/Azurite identities; post-exit ancestry is not exit proof';
function caseExecutionMode(env) {
  assert.equal(env.LA_E2E_CLI_MULTI_ROOT_ISOLATED, '1', 'Diagnostic execution still requires an isolated native worker');
  if (env.LA_E2E_CLI_MULTI_ROOT_DIAGNOSTIC_ONLY === '1') {
    return { diagnosticOnly: true, acceptanceAuthorized: false };
  }
  if (env.LA_E2E_CLI_SUITE_WRAPPER_CHILD === '1') {
    return { diagnosticOnly: false, acceptanceAuthorized: true };
  }
  throw new Error(nativeCleanupBlocker);
}

// Diagnostic comparator for the review reproduction ONLY. It cannot authorize
// cleanup: this family has not captured the required live case ownership set.
// No provider/broker/termination contract or caller-supplied proof is introduced.
function retainedIdentityExitFacts(retained, observation) {
  const unknown = (reason) => ({ cleanupVerified: false, retainedSetAbsent: false, reason });
  if (!Array.isArray(retained) || retained.length === 0 || !Array.isArray(observation)) {
    return unknown('missing-live-retained-identity-observation');
  }
  const valid = (record) =>
    record &&
    Number.isSafeInteger(record.pid) &&
    record.pid > 0 &&
    typeof record.creationIdentity === 'string' &&
    record.creationIdentity &&
    typeof record.executable === 'string' &&
    path.isAbsolute(record.executable);
  if (!retained.every(valid) || new Set(retained.map((record) => record.pid)).size !== retained.length) {
    return unknown('missing-or-ambiguous-retained-native-identity');
  }
  for (const record of retained) {
    const matches = observation.filter((current) => current?.pid === record.pid);
    if (matches.length > 1 || (matches[0] && !valid(matches[0]))) {
      return unknown('inaccessible-or-ambiguous-current-native-identity');
    }
    const current = matches[0];
    if (current) {
      if (current.creationIdentity !== record.creationIdentity || current.executable !== record.executable) {
        return unknown('pid-reuse-or-native-identity-changed');
      }
      // Parentage is deliberately NOT used here: PID1 reparenting cannot erase
      // a same native identity that is still alive.
      return unknown('retained-native-identity-still-alive');
    }
  }
  return { cleanupVerified: false, retainedSetAbsent: true, reason: 'case-ownership-coverage-not-established' };
}

function assertNoCallerFuncAdmission(env) {
  assert.ok(
    !env.LA_E2E_CLI_MULTI_ROOT_FUNC_PATH && !env.LA_E2E_CLI_MULTI_ROOT_FUNC_SHA256,
    'Caller-supplied Func path/hash is not admission; identity comes only from successful native bootstrap'
  );
}

function assertAssets(root) {
  const html = path.join(root, 'dist/vs-code-react/index.html');
  assert.ok(fs.statSync(html).isFile() && fs.statSync(html).size > 0, 'Required Data Mapper webview HTML is missing/empty');
  const assets = path.join(root, 'dist/vs-code-react/assets');
  assert.ok(
    fs.readdirSync(assets).some((name) => name.endsWith('.js') && fs.statSync(path.join(assets, name)).size > 0),
    'Required Data Mapper executable webview assets are missing/empty'
  );
  assert.ok(fs.statSync(path.join(root, 'dist/main.js')).size > 0, 'Admitted Logic Apps extension is missing');
}

function validateHandoff(value, context) {
  assert.equal(value.invocation, context.invocation, 'Stale family wizard handoff');
  assert.deepEqual(value.identity, context.identity, 'Wrong job/source family handoff');
  const { entry, launch } = value;
  assert.equal(entry.appType, 'standard');
  assert.equal(entry.wfType, 'Stateful');
  assert.equal(fs.realpathSync(entry.parentDir), context.workspaceParent, 'Wrong wizard-created root');
  assert.ok(
    Date.parse(entry.createdAt) >= Date.parse(context.startedUtc) && Date.parse(entry.createdAt) <= Date.now(),
    'Stale wizard fixture'
  );
  for (const file of [entry.wsFilePath, entry.appDir]) {
    assert.ok(path.isAbsolute(file));
    const real = fs.realpathSync(file);
    const relative = path.relative(context.workspaceParent, real);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Wizard fixture escaped its family root');
    let current = context.workspaceParent;
    for (const part of relative.split(path.sep)) {
      current = path.join(current, part);
      assert.ok(!fs.lstatSync(current).isSymbolicLink(), 'Wizard handoff cannot traverse symlinks');
    }
  }
  assert.equal(fs.realpathSync(launch.executable), launch.executable);
  assert.equal(hash(launch.executable), launch.sha256, 'Resolved official Code binary changed');
  assert.ok(typeof launch.version === 'string' && launch.version, 'Creating Code version is required');
  if (context.requestedVersion && context.requestedVersion !== 'stable') {
    assert.equal(launch.version, context.requestedVersion, 'Creating Code differs from the admitted version');
  }
  assert.equal(fs.realpathSync(launch.extensionsDir), fs.realpathSync(context.extensionsDir), 'Prepared extensions changed');
  const folders = JSON.parse(fs.readFileSync(entry.wsFilePath, 'utf8')).folders;
  assert.ok(
    folders.some((folder) => path.resolve(path.dirname(entry.wsFilePath), folder.path) === entry.appDir),
    'Original workspace lacks its same app'
  );
  return { entry, launch };
}

function finalizeResult(result, mode = { acceptanceAuthorized: false }) {
  result.retainedCaseCleanupVerified = mode.acceptanceAuthorized === true && result.cleanupVerified === true;
  result.originalProcessClosureVerified = false;
  result.processClosureProof = mode.acceptanceAuthorized ? 'outer-containment-pending' : 'original-identities-unverified';
  result.cleanupBlocker = nativeCleanupBlocker;
  result.complete =
    (mode.acceptanceAuthorized ? result.retainedCaseCleanupVerified === true : false) &&
    result.observationPassed === true &&
    result.evidenceVerified === true &&
    result.originalCodeClose?.code === 0 &&
    result.originalCodeClose?.signal === null &&
    result.diagnosticsVerified === true &&
    result.cleanupVerified === true &&
    result.errors.length === 0 &&
    exactPhasesComplete(result.phaseResults);
  return result;
}

function exactPhasesComplete(phases) {
  return (
    Array.isArray(phases) &&
    phases.every((phase) => phase && typeof phase === 'object') &&
    JSON.stringify(phases.map((phase) => phase.phaseId)) === JSON.stringify(expectedPhases) &&
    phases.every(
      (phase) =>
        phase.complete === true &&
        phase.exitCode === 0 &&
        (phase.signal === null || phase.signal === undefined) &&
        phase.cleanupVerified === true &&
        !phase.diagnosticsError
    )
  );
}

function readFamilyPhases(file) {
  return fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
}

function assertEvidence(observation, funcExecutable, funcSha256, workspace, worker) {
  assert.ok(observation && observation.mapperOpened === true, 'Actual Mapper observation is required');
  assert.ok(
    observation.initialWindow?.targetId &&
      observation.initialWindow?.state?.ready === true &&
      observation.initialWindow.state.title.toLowerCase().includes(path.basename(workspace.wsFilePath, '.code-workspace').toLowerCase()) &&
      observation.initialWindow.state.roots.includes(path.basename(workspace.appDir)) &&
      observation.initialWindow.boot === observation.originalBoot,
    'Initial CDP evidence must belong to the exact complete visible original workspace/window and extension-host session'
  );
  assert.ok(
    Array.isArray(observation.roots) && observation.roots.length >= 2 && new Set(observation.roots).size === observation.roots.length
  );
  assert.ok(
    observation.originalBoot && observation.reloadedBoot && observation.originalBoot !== observation.reloadedBoot,
    'Real fresh-host reload evidence is required'
  );
  assert.equal(observation.population?.complete, true);
  assert.equal(observation.runtimeResolution?.command, 'func', 'Actual post-reload ensureBinaries command was not observed');
  assert.equal(observation.runtimeResolution?.managedValidation, false);
  assert.equal(observation.runtimeResolution?.executable, funcExecutable, 'Post-reload activation resolved the wrong Func');
  assert.equal(observation.runtimeResolution?.sha256, funcSha256, 'Post-reload activation resolved different Func bytes');
  assert.ok(
    observation.population.stability?.samples >= 3 && observation.population.stability?.durationMs >= 1500,
    'Native population stability evidence is required'
  );
  assert.ok(
    observation.reload?.targetId &&
      observation.reload.targetId === observation.initialWindow.targetId &&
      observation.reload.before.timeOrigin === observation.initialWindow.state.timeOrigin &&
      observation.reload.before.timeOrigin !== observation.reload.after.timeOrigin &&
      observation.reload.afterGeneration > observation.reload.beforeGeneration,
    'Same-target real document/context reload evidence is required'
  );
  assert.equal(
    observation.population.processes.length,
    observation.roots.length * 2,
    'Complete native population requires one launcher and worker per Logic App root'
  );
  assert.ok(worker?.executable && worker.sha256, 'Bootstrap worker identity required');
  assert.equal(observation.population.ownership?.length, observation.roots.length, 'Native physical-root ownership is required');
  for (const record of observation.population.processes) {
    const role =
      record.executable === funcExecutable ? { sha256: funcSha256 } : record.executable === worker.executable ? worker : undefined;
    assert.ok(role, 'Unknown Func role cannot be omitted');
    assert.equal(record.sha256, role.sha256);
  }
  assert.ok(
    Array.isArray(observation.screenshots) && observation.screenshots.length === observation.roots.length + 3,
    'Required phase screenshots are missing'
  );
  assert.equal(new Set(observation.screenshots).size, observation.screenshots.length, 'Reused screenshots cannot credit distinct phases');
  for (const file of observation.screenshots) {
    const bytes = fs.readFileSync(file);
    assert.ok(
      bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'Real screenshot PNG required'
    );
    const sidecar = JSON.parse(fs.readFileSync(file.replace(/\.png$/, '.json'), 'utf8'));
    assert.equal(sidecar.classification, 'evidence');
    assert.equal(sidecar.verdict, 'accepted');
    assert.equal(sidecar.target?.owner, 'workbench');
    assert.equal(sidecar.checkpoint, path.basename(file, '.png'));
    assert.ok(sidecar.target?.opaqueTargetId && Number.isInteger(sidecar.target?.generation));
  }
}

function assertFreshPhaseJournal(phaseFile) {
  assert.ok(!fs.existsSync(phaseFile) || fs.statSync(phaseFile).size === 0, 'Multi-root phases must be fresh for this invocation');
}

async function runWorkspaceMultiRoot(
  { runVscodeTest, collectVscodeProfileLogs, writeSuitePhaseResult, createWorkspaceParent, spawnContainedProcess },
  env = process.env
) {
  assert.equal(
    env.LA_E2E_CLI_MULTI_ROOT_ISOLATED,
    '1',
    'Full func population requires an isolated native consumer, not a shared workstation'
  );
  const { waitForDevToolsActivePort } = require('../out/test/e2e/cdpClient');
  // Fail before launching another native phase. Existing artifacts are kept;
  // a valid guard and exit-zero ancestry scan cannot certify this unknown gate.
  const mode = caseExecutionMode(env);
  assert.ok(['win32', 'linux'].includes(process.platform));
  assertAssets(extensionRoot);
  assert.ok(
    env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT && env.LA_E2E_CLI_EXTENSIONS_DIR,
    'Prepared same-job native dependencies/extensions are required'
  );
  assertNoCallerFuncAdmission(env);
  assert.equal(typeof writeSuitePhaseResult, 'function', 'Official suite phase reporter is required');
  assert.equal(typeof createWorkspaceParent, 'function', 'Owned workspace parent factory is required');
  const ui = require('../out/test/e2e/workspaceMultiRoot.test');
  const { readBootstrapAttestation } = require('../out/test/e2e/workspaceMultiRootBootstrap');
  const { multiRootRegularLaunch } = require('../out/test/e2e/workspaceMultiRootLaunch');
  const { closeWorkspacePromptCancelWindow } = require('../out/test/e2e/workspacePromptCancel');
  const recorder = path.join(__dirname, 'fixtures/workspace-multi-root-recorder');
  for (const file of ['package.json', 'extension.js']) {
    assert.ok(fs.statSync(path.join(recorder, file)).size > 0, 'Current-source multi-root debug observer fixture is required');
  }
  const root = createWorkspaceParent('multi-root');
  const diagnosticsParent = env.LA_E2E_CLI_MULTI_ROOT_DIAGNOSTICS_PARENT || path.join(extensionRoot, '.vscode-test');
  const diagnosticRoot = createMultiRootDiagnosticRoot(diagnosticsParent);
  const context = {
    diagnosticOnly: mode.diagnosticOnly,
    suiteId,
    invocation: randomUUID(),
    identity: {
      source: env.BUILD_SOURCEVERSION || 'local',
      run: env.BUILD_BUILDID || 'local',
      job: env.SYSTEM_JOBID || 'local',
      platform: process.platform,
    },
    startedUtc: new Date().toISOString(),
    requestedVersion: env.LA_E2E_CLI_VSCODE_VERSION || 'stable',
    runtimeRoot: fs.realpathSync(env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT),
    workspaceParent: fs.realpathSync(root),
    extensionsDir: env.LA_E2E_CLI_EXTENSIONS_DIR,
  };
  fs.writeFileSync(path.join(diagnosticRoot, 'invocation.json'), JSON.stringify(context), { flag: 'wx' });
  writeSanitizedInvocation(diagnosticRoot, context);
  const handoffPath = path.join(diagnosticRoot, 'wizard-handoff.json');
  const eventsFile = path.join(diagnosticRoot, 'debug-events.jsonl');
  const bootstrapAttestationPath = path.join(diagnosticRoot, 'func-bootstrap.json');
  const phaseStartsPath = path.join(diagnosticRoot, 'phase-starts.jsonl');
  const phaseFile = env.LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH || path.join(diagnosticRoot, 'phases.jsonl');
  assertFreshPhaseJournal(phaseFile);
  const phaseEnv = { ...env, LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: phaseFile };
  const result = {
    diagnosticOnly: mode.diagnosticOnly,
    schemaVersion: 1,
    suiteId,
    expectedPhaseIds: expectedPhases,
    scenario: 'workspace-multi-root',
    invocation: context.invocation,
    identity: context.identity,
    observationPassed: false,
    evidenceVerified: false,
    complete: false,
    originalCodeClose: null,
    diagnosticsVerified: false,
    cleanupVerified: false,
    errors: [],
  };
  let completion;
  let child;
  let profile;
  let reopenStarted = false;
  let reopenContainedLaunch;
  let reopenProcessCleanup;
  let createLifecycleRoute;
  let reopenLifecycleRoute;
  const previousPort = process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT;
  const previousScreenshots = process.env.LA_E2E_CLI_SCREENSHOT_DIR;
  try {
    // Real official dependency validation, not a fabricated preflight-success phase.
    // A prepared direct root may be nonempty; only a genuinely empty batch root
    // is reported as starting empty.
    const runtimeEmpty = fs.readdirSync(env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT).length === 0;
    recordPhaseStart(phaseStartsPath, context, 'runtimeDependencyBootstrap:bootstrap');
    const bootstrapCode = await runVscodeTest(['--label', 'runtimeDependencyBootstrap'], {
      extraEnv: {
        ...phaseEnv,
        LA_E2E_CLI_ORDERED_EVIDENCE_ENABLED: '0',
        LA_E2E_CLI_INCLUDE_RUNTIME_DEPENDENCY_BOOTSTRAP: '1',
        LA_E2E_CLI_MULTI_ROOT_BOOTSTRAP_CONTEXT: JSON.stringify(context),
        LA_E2E_CLI_MULTI_ROOT_BOOTSTRAP_ATTESTATION: bootstrapAttestationPath,
        LA_E2E_CLI_CREATE_WORKSPACE_CASE: '',
        LA_E2E_CLI_MINIMAL_ACTIVATION: '1',
        LA_E2E_CLI_VALIDATE_DEPENDENCIES: '1',
        LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1',
        LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT: runtimeEmpty ? '1' : '0',
        LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: runtimeEmpty ? '1' : '0',
        LA_E2E_CLI_PROFILE_PHASE: 'workspace-multi-root-bootstrap',
        LA_E2E_CLI_PROFILE_FAMILY_INVOCATION: context.invocation,
        LA_E2E_CLI_USER_DATA_SUFFIX: `multi-root-bootstrap-${context.invocation}`,
      },
    });
    assert.equal(bootstrapCode, 0, 'Official multi-root runtime bootstrap failed');
    const bootstrapPhases = readFamilyPhases(phaseFile);
    assert.equal(bootstrapPhases.length, 1, 'Bootstrap admission requires exactly its actual first phase');
    const bootstrap = readBootstrapAttestation(bootstrapAttestationPath, context, bootstrapPhases[0]);
    if (context.requestedVersion !== 'stable') {
      assert.equal(bootstrap.vscodeVersion, context.requestedVersion, 'Bootstrap Code differs from the admitted native version');
    }
    const { executable: funcExecutable, sha256: funcSha256 } = bootstrap.binary;
    result.funcAdmission = { source: 'successful-native-bootstrap', attestationPath: bootstrapAttestationPath, binary: bootstrap.binary };
    recordPhaseStart(phaseStartsPath, context, 'workspaceMultiRoot:create');
    const code = await runVscodeTest(['--label', 'createWorkspaceCoreMatrix'], {
      workspaceParent: root,
      retainWorkspaceForSupplement: true,
      multiRootCreatePhase: true,
      onLifecycleEvidenceRoute: (route) => {
        createLifecycleRoute = lifecycleEvidenceRoute(route, 'create');
      },
      extraEnv: {
        ...phaseEnv,
        LA_E2E_CLI_ORDERED_EVIDENCE_ENABLED: '0',
        LA_E2E_CLI_CREATE_WORKSPACE_CASE: 'standard-stateful',
        LA_E2E_CLI_PRESERVE_WORKSPACES: '1',
        LA_E2E_CLI_MULTI_ROOT_CONTEXT: JSON.stringify(context),
        LA_E2E_CLI_MULTI_ROOT_HANDOFF: handoffPath,
        LA_E2E_CLI_PROFILE_PHASE: 'workspace-multi-root-create',
        LA_E2E_CLI_PROFILE_FAMILY_INVOCATION: context.invocation,
        LA_E2E_CLI_USER_DATA_SUFFIX: `multi-root-create-${context.invocation}`,
      },
    });
    assert.equal(code, 0, 'Official wizard setup failed');
    const { entry, launch } = validateHandoff(JSON.parse(fs.readFileSync(handoffPath, 'utf8')), context);
    profile = fs.mkdtempSync(path.join(env.LA_E2E_CLI_USER_DATA_PARENT || os.tmpdir(), 'um-'));
    if (process.platform === 'linux') {
      assert.ok(Buffer.byteLength(path.join(profile, 'main.sock')) < 100, 'Native profile socket path exceeds byte budget');
    }
    recordPhaseStart(phaseStartsPath, context, 'workspaceMultiRoot:reopen');
    fs.mkdirSync(path.join(profile, 'User'));
    const regularLaunch = multiRootRegularLaunch(bootstrap, env, profile);
    fs.writeFileSync(path.join(profile, 'User/settings.json'), JSON.stringify(regularLaunch.settings));
    process.env.LA_E2E_CLI_SCREENSHOT_DIR = path.join(diagnosticRoot, 'screenshots');
    const args = [
      ...(process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : []),
      `--user-data-dir=${profile}`,
      `--extensions-dir=${launch.extensionsDir}`,
      `--extensionDevelopmentPath=${path.join(extensionRoot, 'dist')}`,
      `--extensionDevelopmentPath=${path.join(__dirname, 'fixtures/workspace-multi-root-recorder')}`,
      '--disable-workspace-trust',
      '--disable-updates',
      '--disable-restore-windows',
      '--disable-gpu',
      '--skip-welcome',
      '--skip-release-notes',
      '--locale=en-US',
      '--new-window',
      '--window-size=1920,1080',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      entry.wsFilePath,
    ];
    fs.writeFileSync(path.join(diagnosticRoot, 'code.log'), '', { flag: 'wx' });
    const containedReopen = launchContainedReopen(spawnContainedProcess, launch.executable, args, {
      ...regularLaunch.env,
      LA_E2E_CLI_STARTUP_RESOURCE: entry.wsFilePath,
      LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: entry.appDir,
      LA_E2E_CLI_MULTI_ROOT_EVENTS: eventsFile,
      LA_E2E_CLI_MINIMAL_ACTIVATION: '0',
      LA_E2E_CLI_SKIP_ACTIVATION_WORKSPACE_ENSURE: '0',
    });
    reopenContainedLaunch = containedReopen.launch;
    reopenLifecycleRoute = containedReopen.route;
    child = reopenContainedLaunch.child;
    reopenStarted = true;
    completion = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', async (code, signal) => {
        try {
          reopenProcessCleanup = reopenContainedLaunch.readClosure(code, signal);
          await settleContainedReopenClosure(reopenContainedLaunch, reopenProcessCleanup);
          result.originalCodeClose = {
            code: reopenProcessCleanup.rootExitCode,
            signal: reopenProcessCleanup.rootSignal,
          };
        } catch (error) {
          result.errors.push(formatErrorForDiagnostics(error));
          result.originalCodeClose = { code, signal };
        }
        resolve(result.originalCodeClose);
      });
    });
    completion.catch((error) => result.errors.push(formatErrorForDiagnostics(error)));
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (data) => {
        try {
          fs.appendFileSync(path.join(diagnosticRoot, 'code.log'), data);
        } catch (error) {
          result.errors.push(formatErrorForDiagnostics(error));
        }
      });
    }
    const cdpPort = await waitForDevToolsActivePort(profile, Date.now() + 60000);
    process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT = String(cdpPort);
    result.observation = await Promise.race([
      ui.runWorkspaceMultiRootUi({
        workspace: entry,
        eventsFile,
        bootstrap,
        funcExecutable,
        funcSha256,
        deadline: Date.now() + 1200000,
        designTimeFile: path.join(reopenLifecycleRoute.directory, `${reopenLifecycleRoute.invocation}.design-time.jsonl`),
        nativeInvocation: reopenLifecycleRoute.invocation,
      }),
      completion.then(() => {
        throw new Error('Original Code closed before multi-root observation completed');
      }),
    ]);
    assertEvidence(result.observation, funcExecutable, funcSha256, entry, bootstrap.binary.worker);
    result.evidenceVerified = true;
    result.observationPassed = true;
  } catch (error) {
    result.errors.push(formatErrorForDiagnostics(error));
  } finally {
    if (completion && !result.originalCodeClose) {
      try {
        await closeWorkspacePromptCancelWindow(!result.observationPassed);
        let timer;
        try {
          await Promise.race([
            completion,
            new Promise((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('Original Code did not close normally; no forced process cleanup')), 10000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        result.errors.push(formatErrorForDiagnostics(error));
        child.unref();
        child.stdout.destroy();
        child.stderr.destroy();
      }
    }
    if (profile) {
      try {
        const profileEvidenceDirectory = collectVscodeProfileLogs('workspaceMultiRoot', {
          ...env,
          LA_E2E_CLI_USER_DATA_DIR: profile,
          LA_E2E_CLI_PROFILE_PHASE: 'workspace-multi-root',
          LA_E2E_CLI_PROFILE_ROLE: 'primary',
          LA_E2E_CLI_PROFILE_FAMILY_INVOCATION: context.invocation,
          LA_E2E_CLI_PROFILE_LIFECYCLE_INVOCATION: reopenLifecycleRoute?.invocation || '',
        });
        result.diagnosticsVerified = fs.existsSync(path.join(profileEvidenceDirectory, 'profile-log-index.md'));
      } catch (error) {
        result.errors.push(formatErrorForDiagnostics(error));
      }
    }
    // Preserve this explicitly redacted producer's original bytes before the
    // outer ownership root is removed. Never copy raw profile logs or commands.
    const diagnosticRoute = reopenStarted ? reopenLifecycleRoute : createLifecycleRoute;
    console.log(
      `[workspaceMultiRoot] design-time-receipts-preserved=${preserveDesignTimeDiagnostics(diagnosticRoot, diagnosticRoute, context)}`
    );
    // The isolated outer containment owner verifies retained identities and
    // removes the suite-owned roots after this worker exits.
    result.fixturePreservedForDiagnostic = fs.existsSync(root);
    result.cleanupVerified =
      mode.acceptanceAuthorized === true &&
      result.fixturePreservedForDiagnostic &&
      result.originalCodeClose?.code === 0 &&
      result.originalCodeClose?.signal === null &&
      reopenProcessCleanup !== undefined &&
      isContainedReopenTerminalAccepted(reopenProcessCleanup) &&
      result.diagnosticsVerified === true;
    if (previousPort === undefined) {
      delete process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT;
    } else {
      process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT = previousPort;
    }
    if (previousScreenshots === undefined) {
      delete process.env.LA_E2E_CLI_SCREENSHOT_DIR;
    } else {
      process.env.LA_E2E_CLI_SCREENSHOT_DIR = previousScreenshots;
    }
    try {
      if (reopenStarted) {
        // Reopen encompasses the actual fresh regular window, Explorer additions,
        // same-window Reload Window, count/debug/Mapper assertions and final teardown.
        const phasePassed =
          result.observationPassed &&
          result.evidenceVerified &&
          result.originalCodeClose?.code === 0 &&
          result.originalCodeClose?.signal === null &&
          result.diagnosticsVerified &&
          result.cleanupVerified &&
          result.errors.length === 0;
        writeSuitePhaseResult(phaseEnv, {
          diagnosticOnly: mode.diagnosticOnly,
          guiObservationPassed:
            result.observationPassed &&
            result.evidenceVerified &&
            result.originalCodeClose?.code === 0 &&
            result.originalCodeClose?.signal === null &&
            result.diagnosticsVerified,
          originalProcessClosureVerified: false,
          processClosureProof: mode.acceptanceAuthorized ? 'outer-containment-pending' : 'original-identities-unverified',
          suiteId,
          label: suiteId,
          phaseId: 'workspaceMultiRoot:reopen',
          complete: phasePassed,
          exitCode: phasePassed ? 0 : 1,
          signal: result.originalCodeClose?.signal ?? null,
          cleanupVerified: result.cleanupVerified,
          diagnosticsError: result.errors.join('; ') || (phasePassed ? '' : 'multi-root-reopen-not-finalized'),
        });
      }
      result.phaseResults = readFamilyPhases(phaseFile);
    } catch (error) {
      result.errors.push(formatErrorForDiagnostics(error));
      result.phaseResults = [];
    }
    result.observedPhaseIds = result.phaseResults.map((phase) => phase.phaseId);
    finalizeResult(result, mode);
    result.lifecycleFinalized = true;
    result.exitCode = result.complete ? 0 : 1;
    result.signal = result.originalCodeClose?.signal ?? null;
    fs.writeFileSync(path.join(diagnosticRoot, 'final-result.json'), JSON.stringify(result, null, 2));
  }
  console.log(`[${suiteId}] complete=${result.complete}; native diagnostics=${diagnosticRoot}`);
  return result.complete ? 0 : 1;
}

function preserveDesignTimeDiagnostics(diagnosticRoot, route, context) {
  try {
    if (
      !route ||
      !path.isAbsolute(route.directory) ||
      !/^[a-f0-9-]{36}$/.test(route.invocation || '') ||
      !['create', 'reopen'].includes(route.sourcePhase) ||
      !context ||
      context.suiteId !== suiteId
    ) {
      return false;
    }
    const source = path.join(route.directory, `${route.invocation}.design-time.jsonl`);
    const stat = fs.lstatSync(source);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 98304) {
      return false;
    }
    fs.copyFileSync(source, path.join(diagnosticRoot, 'design-time-observations.jsonl'), fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(
      path.join(diagnosticRoot, 'design-time-route.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          suiteId,
          invocation: context.invocation,
          identity: context.identity,
          sourcePhase: route.sourcePhase,
          lifecycleInvocation: route.invocation,
        },
        null,
        2
      )}\n`,
      { flag: 'wx' }
    );
    return true;
  } catch {
    return false; // Secondary retention cannot replace any native/body verdict.
  }
}

module.exports = {
  preserveDesignTimeDiagnostics,
  isContainedReopenTerminalAccepted,
  lifecycleEvidenceRoute,
  launchContainedReopen,
  settleContainedReopenClosure,
  validateContainedReopenClosure,
  caseExecutionMode,
  nativeCleanupBlocker,
  retainedIdentityExitFacts,
  assertNoCallerFuncAdmission,
  suiteId,
  expectedPhases,
  exactPhasesComplete,
  assertFreshPhaseJournal,
  createMultiRootDiagnosticRoot,
  assertAssets,
  validateHandoff,
  assertEvidence,
  finalizeResult,
  runWorkspaceMultiRoot,
};
