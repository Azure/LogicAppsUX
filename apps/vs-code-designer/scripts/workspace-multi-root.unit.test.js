/* global __dirname, process, require */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Buffer } = require('node:buffer');
const { test } = require('node:test');
const { formatErrorForDiagnostics } = require('./e2e-cli-diagnostics');
const {
  assertAssets,
  assertEvidence,
  finalizeResult,
  runWorkspaceMultiRoot,
  validateHandoff,
  suiteId,
  expectedPhases,
  exactPhasesComplete,
  assertFreshPhaseJournal,
  assertNoCallerFuncAdmission,
  retainedIdentityExitFacts,
  caseExecutionMode,
  createMultiRootDiagnosticRoot,
  isContainedReopenTerminalAccepted,
  preserveDesignTimeDiagnostics,
  lifecycleEvidenceRoute,
  launchContainedReopen,
  settleContainedReopenClosure,
  validateContainedReopenClosure,
} = require('./workspace-multi-root');
const { canContinueAfterProcessCleanup, isProcessCleanupAccepted } = require('./vscode-lifecycle-acceptance');
const { resolveSubsequentStartup } = require('./vscode-lifecycle-producer');
const { SUITE_REGISTRY, normalizeSuiteSelection } = require('./e2e-cli-batch');
const {
  _test: { writeSuiteFinalEvidence, runDirectRegisteredSuite, spawnContainedProcess, produceContainedLifecycleEvidence },
} = require('./run-e2e-cli');

const phaseFixtures = () =>
  expectedPhases.map((phaseId) => ({
    phaseId,
    complete: true,
    exitCode: 0,
    signal: null,
    cleanupVerified: true,
    diagnosticsError: '',
  }));

const pendingStartupCleanup = () => {
  const invocation = 'pending-startup-control';
  return {
    mechanism: 'windows-job-object',
    rootPid: 101,
    rootExitCode: 0,
    rootSignal: null,
    receiptValidated: true,
    hostOutcomeMatches: true,
    infrastructureCleanupVerified: true,
    forcedTerminationAttempted: false,
    verified: true,
    lifecycleEvidenceProductionAttempted: true,
    activeContainedProcessCount: 0,
    activeContainedProcesses: [],
    activeContainedProcessesDiagnosticsValid: true,
    activeContainedProcessesTruncated: false,
    lifecycleAcceptance: { reason: 'independent-recovery-awaiting-actual-next-phase' },
    lifecycleEvidence: {
      schemaVersion: 1,
      invocation,
      rootPid: 101,
      shutdown: {
        source: 'logicapps-owned-shutdown',
        invocation,
        observedAt: 10,
        receipt: 'shutdown-receipt',
        verified: true,
        ownedProcesses: [],
      },
      resources: {
        source: 'logicapps-resource-probe',
        invocation,
        observedAt: 20,
        receipt: 'resource-receipt',
        verified: true,
        checked: ['runtime', 'design-time', 'ports', 'locks'],
      },
      survivorOwners: [],
      survivorLineages: [],
    },
  };
};

test(
  'real MultiRoot containment binds the actual positional workspace before launching the child',
  { skip: !['linux', 'win32'].includes(process.platform), timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-contained-binding-'));
    try {
      const profile = path.join(root, 'profile');
      const appDir = path.join(root, 'app');
      const workspaceFile = path.join(root, 'workspace.code-workspace');
      fs.mkdirSync(profile);
      fs.mkdirSync(appDir);
      fs.writeFileSync(path.join(appDir, 'host.json'), '{}\n');
      fs.writeFileSync(workspaceFile, `${JSON.stringify({ folders: [{ path: './app' }] })}\n`);
      const args = [
        '-e',
        "const fs=require('node:fs');const path=require('node:path');process.stdout.write(fs.readFileSync(path.join(process.env.LA_E2E_LIFECYCLE_DIR,'producer-binding.json'),'utf8'));",
        '--',
        `--user-data-dir=${profile}`,
        workspaceFile,
      ];
      const contained = launchContainedReopen(spawnContainedProcess, process.execPath, args, {
        ...process.env,
        LA_E2E_CLI_USER_DATA_DIR: profile,
        LA_E2E_CLI_STARTUP_RESOURCE: workspaceFile,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: appDir,
      });
      let output = '';
      contained.launch.child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      const { code, signal } = await new Promise((resolve) =>
        contained.launch.child.once('close', (childCode, childSignal) => resolve({ code: childCode, signal: childSignal }))
      );
      const binding = JSON.parse(output);
      assert.equal(binding.invocation, contained.route.invocation);
      assert.equal(binding.profile, fs.realpathSync.native(profile));
      assert.equal(binding.startupResource, fs.realpathSync.native(workspaceFile));
      assert.equal(binding.requiredWorkspace, fs.realpathSync.native(appDir));
      const closure = contained.launch.readClosure(code, signal);
      assert.equal(closure.receiptValidated, true);
      assert.equal(closure.hostOutcomeMatches, true);
      assert.equal(closure.containmentEmpty, true);
      assert.equal(closure.lifecycleEvidenceProductionAttempted, true);
      assert.equal(closure.lifecycleEvidence, undefined);
      assert.match(closure.lifecycleProducerError, /completed without evidence|lifecycle records|startup/i);
      assert.equal(isContainedReopenTerminalAccepted(closure), false, 'A clean native receipt cannot replace required lifecycle evidence');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test('regular MultiRoot Code launch uses its exact contained owner route and workspace binding', () => {
  const directory = path.resolve('unit-contained-reopen');
  const invocation = '11111111-2222-4333-8444-555555555555';
  const executable = path.resolve('unit-code');
  const args = ['--user-data-dir=/unit-profile', path.resolve('unit.code-workspace')];
  const env = {
    LA_E2E_LIFECYCLE_DIR: path.resolve('unit-outer-owner'),
    LA_E2E_LIFECYCLE_INVOCATION: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    LA_E2E_CLI_STARTUP_RESOURCE: path.resolve('unit.code-workspace'),
    LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: path.resolve('unit-app'),
  };
  let observed;
  const child = {};
  const readClosure = () => ({ verified: true });
  const verifyStartup = async () => {};
  const result = launchContainedReopen(
    (actualExecutable, actualArgs, options) => {
      observed = { actualExecutable, actualArgs, options };
      return {
        child,
        readClosure,
        verifyStartup,
        diagnosticDirectory: directory,
        diagnosticInvocation: invocation,
      };
    },
    executable,
    args,
    env
  );
  assert.deepEqual(observed, {
    actualExecutable: executable,
    actualArgs: args,
    options: { bindLifecycleLaunchArgs: true, cwd: path.resolve(__dirname, '..'), env },
  });
  assert.equal(result.launch.child, child);
  assert.equal(result.launch.readClosure, readClosure);
  assert.equal(result.launch.verifyStartup, verifyStartup);
  assert.deepEqual(result.route, { directory, invocation, sourcePhase: 'reopen' });
  assert.notEqual(result.route.directory, env.LA_E2E_LIFECYCLE_DIR);
  assert.notEqual(result.route.invocation, env.LA_E2E_LIFECYCLE_INVOCATION);
});

test('regular MultiRoot reopen rejects a launcher that returns the outer owner directory or invocation', () => {
  const outerDirectory = path.resolve('unit-outer-owner');
  const outerInvocation = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const env = {
    LA_E2E_LIFECYCLE_DIR: outerDirectory,
    LA_E2E_LIFECYCLE_INVOCATION: outerInvocation,
  };
  const launch = (diagnosticDirectory, diagnosticInvocation) => () => ({
    child: {},
    readClosure() {},
    verifyStartup() {},
    diagnosticDirectory,
    diagnosticInvocation,
  });
  assert.throws(
    () => launchContainedReopen(launch(outerDirectory, '11111111-2222-4333-8444-555555555555'), path.resolve('unit-code'), [], env),
    /reused the outer lifecycle owner/
  );
  assert.throws(
    () => launchContainedReopen(launch(path.resolve('unit-inner-owner'), outerInvocation), path.resolve('unit-code'), [], env),
    /reused the outer lifecycle invocation/
  );
});

test('regular MultiRoot contained closure requires terminal acceptance and preserves fail-closed non-membership', async () => {
  const ordinaryClean = { forcedTerminationAttempted: false, retainedOriginalIdentitiesVerified: true, verified: true };
  assert.equal(isProcessCleanupAccepted(ordinaryClean), true, 'Ordinary clean closures remain supported when evidence was not required');
  assert.equal(
    isContainedReopenTerminalAccepted(ordinaryClean),
    false,
    'MultiRoot reopen specifically requires produced lifecycle evidence'
  );
  assert.throws(() => validateContainedReopenClosure(ordinaryClean), /native owner did not verify the contained reopen/);

  const attemptedWithoutEvidence = {
    ...ordinaryClean,
    lifecycleEvidenceProductionAttempted: true,
  };
  assert.equal(isProcessCleanupAccepted(attemptedWithoutEvidence), false);
  assert.equal(isContainedReopenTerminalAccepted(attemptedWithoutEvidence), false);
  assert.throws(() => validateContainedReopenClosure(attemptedWithoutEvidence), /native owner did not verify the contained reopen/);
  assert.equal(
    produceContainedLifecycleEvidence(attemptedWithoutEvidence, {}, () => undefined),
    undefined
  );
  assert.match(attemptedWithoutEvidence.lifecycleProducerError, /completed without evidence/);

  const deletedEvidence = {
    ...ordinaryClean,
    lifecycleEvidenceProductionAttempted: true,
    lifecycleEvidence: { schemaVersion: 1 },
  };
  delete deletedEvidence.lifecycleEvidence;
  assert.equal(
    produceContainedLifecycleEvidence(deletedEvidence, {}, () => assert.fail('Deleted evidence must not be reproduced')),
    undefined
  );
  assert.match(deletedEvidence.lifecycleProducerError, /completed without evidence/);

  const pending = pendingStartupCleanup();
  assert.equal(canContinueAfterProcessCleanup(pending), true, 'Control must prove the old policy would continue');
  assert.equal(isProcessCleanupAccepted(pending), false, 'Pending startup is not terminal acceptance');
  assert.equal(isContainedReopenTerminalAccepted(pending), false);
  assert.throws(() => validateContainedReopenClosure(pending), /independent-recovery-awaiting-actual-next-phase/);
  const resolvedPending = pendingStartupCleanup();
  let successfulVerificationAttempts = 0;
  assert.equal(
    await settleContainedReopenClosure(
      {
        async verifyStartup(closure) {
          successfulVerificationAttempts++;
          const invocation = closure.lifecycleEvidence.invocation;
          closure.lifecycleEvidence.startup = {
            source: 'logicapps-subsequent-startup',
            invocation,
            observedAt: 30,
            receipt: 'startup-receipt',
            verified: true,
            launchId: 'contained-startup-control',
            actualInvocation: 'separate-contained-startup-control',
            extensionHostPid: 201,
            nativeIdentity: {
              observedAtUtc: new Date(29).toISOString(),
              processes: [
                {
                  pid: 201,
                  startTimeTicks: '335',
                  identity: {
                    platform: 'win32',
                    kind: 'windows-filetime',
                    startTimeTicks: '335',
                  },
                  metadataStatus: 'captured',
                  commandSummary: { sha256: 'd'.repeat(64) },
                },
              ],
            },
          };
          closure.lifecycleEvidence = resolveSubsequentStartup(closure.lifecycleEvidence);
        },
      },
      resolvedPending
    ),
    resolvedPending
  );
  assert.equal(successfulVerificationAttempts, 1);
  assert.equal(isContainedReopenTerminalAccepted(resolvedPending), true, 'Verified subsequent startup must produce terminal acceptance');

  let verificationAttempts = 0;
  await assert.rejects(
    settleContainedReopenClosure(
      {
        async verifyStartup() {
          verificationAttempts++;
        },
      },
      pending
    ),
    /independent-recovery-awaiting-actual-next-phase/
  );
  assert.equal(verificationAttempts, 1, 'Pending startup gets one real verifier opportunity but cannot pass unresolved');

  const outside = {
    forcedTerminationAttempted: false,
    lifecycleEvidenceProductionAttempted: true,
    lifecycleProducerError: 'Product logger/task PID was not admitted by the retained native owner: not-in-containment',
    verified: true,
  };
  assert.equal(canContinueAfterProcessCleanup(outside), false);
  assert.equal(isProcessCleanupAccepted(outside), false);
  assert.equal(isContainedReopenTerminalAccepted(outside), false);
  assert.throws(() => validateContainedReopenClosure(outside), /not admitted by the retained native owner: not-in-containment/);
  for (const cleanupVerified of [isContainedReopenTerminalAccepted(pending), isContainedReopenTerminalAccepted(outside)]) {
    assert.equal(
      finalizeResult(
        {
          ...passing(),
          cleanupVerified,
        },
        { acceptanceAuthorized: true }
      ).complete,
      false,
      'Unresolved or foreign containment cannot complete the final MultiRoot phase'
    );
  }
});

test('owning design-time receipt retention preserves bounded original bytes and cannot replace a primary verdict', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-receipt-unit-'));
  const destination = path.join(root, 'staged');
  fs.mkdirSync(destination);
  const invocation = '11111111-2222-4333-8444-555555555555';
  const route = lifecycleEvidenceRoute({ directory: root, invocation }, 'create');
  const context = {
    suiteId,
    invocation: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    identity: { source: 'a'.repeat(40), run: '42', job: '44444444-4444-4444-8444-444444444444', platform: 'linux' },
  };
  const source = path.join(root, `${invocation}.design-time.jsonl`);
  const output = path.join(destination, 'design-time-observations.jsonl');
  try {
    assert.equal(preserveDesignTimeDiagnostics(destination, route, context), false, 'Missing producer is secondary');
    const original = Buffer.from('{"kind":"diagnostic-operation","operation":"design-time-spawn","state":{"pid":43}}\n');
    fs.writeFileSync(source, original);
    assert.equal(preserveDesignTimeDiagnostics(destination, route, context), true);
    assert.deepEqual(fs.readFileSync(output), original);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination, 'design-time-route.json'), 'utf8')), {
      schemaVersion: 1,
      suiteId,
      invocation: context.invocation,
      identity: context.identity,
      sourcePhase: 'create',
      lifecycleInvocation: invocation,
    });
    assert.equal(preserveDesignTimeDiagnostics(destination, route, context), false, 'Never overwrite a different retained write');
    assert.deepEqual(fs.readFileSync(output), original);
    fs.rmSync(output);
    fs.rmSync(path.join(destination, 'design-time-route.json'));
    fs.writeFileSync(source, Buffer.alloc(98305));
    assert.equal(preserveDesignTimeDiagnostics(destination, route, context), false, 'Oversized input cannot enter the artifact');
    assert.equal(fs.existsSync(output), false);
    assert.equal(preserveDesignTimeDiagnostics(destination, { ...route, invocation: '../foreign' }, context), false);
    assert.equal(preserveDesignTimeDiagnostics(destination, { ...route, directory: 'relative' }, context), false);
    assert.equal(preserveDesignTimeDiagnostics(destination, route, { ...context, suiteId: 'foreign' }), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lifecycle evidence routes reject missing, relative and unknown phase identities', () => {
  const directory = path.resolve('unit-lifecycle-route');
  const invocation = '11111111-2222-4333-8444-555555555555';
  assert.deepEqual(lifecycleEvidenceRoute({ directory, invocation }, 'reopen'), { directory, invocation, sourcePhase: 'reopen' });
  assert.throws(() => lifecycleEvidenceRoute({ directory: 'relative', invocation }, 'reopen'), /absolute/);
  assert.throws(() => lifecycleEvidenceRoute({ directory, invocation: 'foreign' }, 'reopen'), /invocation/);
  assert.throws(() => lifecycleEvidenceRoute({ directory, invocation }, 'bootstrap'), /Unknown/);
});

test('native family cannot run on a shared host; rejection precedes any native operation', async () => {
  await assert.rejects(runWorkspaceMultiRoot({}, {}), /isolated native consumer/);
});
test('diagnostics root creation creates an absent configured parent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-diagnostics-unit-'));
  try {
    const parent = path.join(root, 'nested', 'diagnostics');
    const diagnosticRoot = createMultiRootDiagnosticRoot(parent);
    assert.equal(path.dirname(diagnosticRoot), parent);
    assert.equal(fs.statSync(diagnosticRoot).isDirectory(), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('diagnostic error formatting preserves actionable stack frames', () => {
  const error = new Error('synthetic multi-root failure');
  error.stack = 'Error: synthetic multi-root failure\n    at unitMultiRootCaller (workspace-multi-root.unit.test.js:1:1)';
  assert.match(formatErrorForDiagnostics(error), /unitMultiRootCaller/);
});
test('isolated flag alone cannot authorize the unresolved retained native cleanup gate', async () => {
  await assert.rejects(runWorkspaceMultiRoot({}, { LA_E2E_CLI_MULTI_ROOT_ISOLATED: '1' }), /native finalization blocked/);
});
test('explicit isolated diagnostic execution never authorizes native-clean acceptance', () => {
  assert.deepEqual(
    caseExecutionMode({
      LA_E2E_CLI_MULTI_ROOT_ISOLATED: '1',
      LA_E2E_CLI_MULTI_ROOT_DIAGNOSTIC_ONLY: '1',
    }),
    { diagnosticOnly: true, acceptanceAuthorized: false }
  );
  assert.throws(() => caseExecutionMode({ LA_E2E_CLI_MULTI_ROOT_DIAGNOSTIC_ONLY: '1' }), /isolated native worker/);
  assert.throws(() => caseExecutionMode({ LA_E2E_CLI_MULTI_ROOT_ISOLATED: '1' }), /native finalization blocked/);
  assert.deepEqual(caseExecutionMode({ LA_E2E_CLI_MULTI_ROOT_ISOLATED: '1', LA_E2E_CLI_SUITE_WRAPPER_CHILD: '1' }), {
    diagnosticOnly: false,
    acceptanceAuthorized: true,
  });
  const callerModel = { ...passing(), originalProcessClosureVerified: true, processClosureProof: 'retained-original-identities' };
  const final = finalizeResult(callerModel);
  assert.equal(final.originalProcessClosureVerified, false);
  assert.equal(final.processClosureProof, 'original-identities-unverified');
  assert.equal(final.complete, false);
});

test('review repro: exited root and live retained former child reparented to PID1 cannot prove cleanup', () => {
  const exe = path.resolve('unit-owned-func');
  const retained = [
    { pid: 10, parentPid: 2, creationIdentity: 'root-birth', executable: path.resolve('unit-owned-Code') },
    { pid: 20, parentPid: 10, creationIdentity: 'child-birth', executable: exe },
  ];
  const after = [{ ...retained[1], parentPid: 1 }];
  const verdict = retainedIdentityExitFacts(retained, after);
  assert.equal(verdict.cleanupVerified, false);
  assert.equal(verdict.reason, 'retained-native-identity-still-alive');
});

test('exited intermediate parent, reused PID, missing birth and inaccessible native identity are not verified', () => {
  const retained = [
    { pid: 10, parentPid: 2, creationIdentity: 'root', executable: path.resolve('unit-Code') },
    { pid: 20, parentPid: 10, creationIdentity: 'middle', executable: path.resolve('unit-shell') },
    { pid: 30, parentPid: 20, creationIdentity: 'child', executable: path.resolve('unit-Azurite-node') },
  ];
  for (const after of [
    [{ ...retained[2], parentPid: 1 }],
    [{ ...retained[2], parentPid: 1, creationIdentity: 'reused' }],
    [{ ...retained[2], creationIdentity: '' }],
    [{ ...retained[2], executable: '' }],
    undefined,
  ]) {
    assert.equal(retainedIdentityExitFacts(retained, after).cleanupVerified, false);
  }
  assert.equal(retainedIdentityExitFacts([{ ...retained[2], creationIdentity: '' }], []).cleanupVerified, false);
  const absent = retainedIdentityExitFacts(retained, []);
  assert.equal(absent.retainedSetAbsent, true);
  assert.equal(absent.cleanupVerified, false, 'Known-set absence cannot establish unobserved case ownership coverage');
});
test('caller-supplied Func path/hash cannot act as native bootstrap admission', () => {
  assertNoCallerFuncAdmission({});
  for (const env of [
    { LA_E2E_CLI_MULTI_ROOT_FUNC_SHA256: 'a'.repeat(64) },
    { LA_E2E_CLI_MULTI_ROOT_FUNC_PATH: path.resolve('unit-free-form-func') },
  ]) {
    assert.throws(() => assertNoCallerFuncAdmission(env), /not admission/);
  }
});
test('missing Data Mapper HTML/JS is a meaningful block, not command discovery pass', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-assets-unit-'));
  try {
    assert.throws(() => assertAssets(root));
    fs.mkdirSync(path.join(root, 'dist/vs-code-react/assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist/main.js'), 'fixture');
    fs.writeFileSync(path.join(root, 'dist/vs-code-react/index.html'), '<html>fixture</html>');
    assert.throws(() => assertAssets(root), /assets/);
    fs.writeFileSync(path.join(root, 'dist/vs-code-react/assets/fixture.js'), 'fixture');
    assertAssets(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
const passing = () => ({
  observationPassed: true,
  evidenceVerified: true,
  originalCodeClose: { code: 0, signal: null },
  diagnosticsVerified: true,
  cleanupVerified: true,
  errors: [],
  phaseResults: phaseFixtures(),
});
test('final result stays blocked even with observation/phase/ordinary-close booleans until live retained ownership coverage exists', () => {
  assert.equal(finalizeResult(passing()).complete, false);
  assert.equal(finalizeResult(passing()).retainedCaseCleanupVerified, false);
  const contained = finalizeResult(passing(), { acceptanceAuthorized: true });
  assert.equal(contained.complete, true);
  assert.equal(contained.retainedCaseCleanupVerified, true);
  assert.equal(contained.originalProcessClosureVerified, false);
  assert.equal(contained.processClosureProof, 'outer-containment-pending');
  for (const field of ['observationPassed', 'evidenceVerified', 'diagnosticsVerified', 'cleanupVerified']) {
    assert.equal(finalizeResult({ ...passing(), [field]: false }).complete, false);
  }
  for (const originalCodeClose of [null, { code: 1, signal: null }, { code: 0, signal: 'SIGTERM' }]) {
    assert.equal(finalizeResult({ ...passing(), originalCodeClose }).complete, false);
  }
});
test('finalization retains both original and teardown errors and cannot promote a GUI observation pass', () => {
  const errors = ['original collection failed', 'ordinary close failed'];
  const result = finalizeResult({ ...passing(), errors });
  assert.equal(result.complete, false);
  assert.deepEqual(result.errors, errors);
});
test('missing observations, wrong Mapper, absent reload and partial population cannot credit evidence', () => {
  const workspace = { wsFilePath: path.resolve('unit.code-workspace'), appDir: path.resolve('a') };
  assert.throws(() => assertEvidence(undefined, '', ''));
  assert.throws(() => assertEvidence({ mapperOpened: false }, '', ''));
  assert.throws(
    () =>
      assertEvidence(
        {
          mapperOpened: true,
          initialWindow: {
            targetId: 'unit-target',
            boot: 'same',
            state: { ready: true, title: 'unit - Visual Studio Code', roots: ['a'], timeOrigin: 1 },
          },
          roots: ['a', 'b'],
          originalBoot: 'same',
          reloadedBoot: 'same',
        },
        '',
        '',
        workspace
      ),
    /reload/
  );
  assert.throws(() =>
    assertEvidence(
      {
        mapperOpened: true,
        roots: ['a', 'b'],
        originalBoot: 'before',
        reloadedBoot: 'after',
        population: { complete: false },
      },
      '',
      ''
    )
  );
});
test('registration is additive and leaves baseline CLI labels untouched', () => {
  const root = path.resolve(__dirname, '..');
  const runner = fs.readFileSync(path.join(__dirname, 'run-e2e-cli.js'), 'utf8');
  assert.ok(runner.includes("process.argv.includes('--workspace-multi-root')"));
  const config = fs.readFileSync(path.join(root, '.vscode-test.mjs'), 'utf8');
  assert.ok(config.includes("'LA_E2E_CLI_MULTI_ROOT_HANDOFF'"));
  assert.ok(
    !config.includes("label: 'workspaceMultiRoot'"),
    'Supplementary native evidence must not alter canonical Mocha label/count baselines'
  );
  assert.ok(runner.includes('shouldRetainDeferredWorkspaceForOuterContainment('));
  assert.ok(runner.includes('Boolean(env.LA_E2E_CLI_MULTI_ROOT_HANDOFF)'));
  const family = fs.readFileSync(path.join(__dirname, 'workspace-multi-root.js'), 'utf8');
  assert.ok(family.includes('retainWorkspaceForSupplement: true'));
  assert.ok(family.includes('onLifecycleEvidenceRoute: (route) =>'));
  assert.ok(family.includes('const profileEvidenceDirectory = collectVscodeProfileLogs('));
  assert.ok(!family.includes("LA_E2E_CLI_VSCODE_LOG_DIR: path.join(diagnosticRoot, 'vscode-logs')"));
  assert.ok(
    family.includes("'--remote-debugging-port=0'") &&
      family.includes("require('../out/test/e2e/cdpClient')") &&
      family.indexOf('const child = spawn(') < family.indexOf('const cdpPort = await waitForDevToolsActivePort(') &&
      family.includes('process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT = String(cdpPort)') &&
      !family.includes('async function waitForDevToolsActivePort(') &&
      !family.includes("env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT || '9527'"),
    'The regular-window observer must use the shared profile-scoped CDP discovery rather than race, duplicate it or attach to a stale window'
  );
  const nativeUi = fs.readFileSync(path.join(root, 'src/test/e2e/workspaceMultiRoot.test.ts'), 'utf8');
  const sharedWorkbench = fs.readFileSync(path.join(root, 'src/test/e2e/workbenchCdpActions.ts'), 'utf8');
  assert.ok(
    nativeUi.includes('connectToOwnedRegularWorkbench({') &&
      nativeUi.includes('reloadOwnedRegularWorkbench(') &&
      nativeUi.includes('ensureRegularWorkbenchExplorer(') &&
      nativeUi.includes("event.kind === 'activation'") &&
      nativeUi.includes('normalizePhysicalPath(event.roots[0]) === normalizePhysicalPath(workspace.appDir)') &&
      nativeUi.indexOf("event.kind === 'activation'") < nativeUi.indexOf('await ensureRegularWorkbenchExplorer(workbench, ownership') &&
      sharedWorkbench.includes('titleSegments.some((segment) => expectedSegments.has(segment))') &&
      sharedWorkbench.includes('`${workspaceTitle} (workspace)`') &&
      sharedWorkbench.includes('waitForRegularWorkbenchShell(') &&
      sharedWorkbench.includes("assert.equal(cdp.targetId, targetId, 'Reload continuation must retain the original window target')"),
    'Multi-root must delegate exact workspace/window ownership and same-target reload to the shared regular-workbench lifecycle'
  );
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(packageJson.scripts['test:e2e-cli:unit'].includes('workspaceMultiRoot.unit.js'));
});

test('shared family suite ID and selector agree with exactly bootstrap/create/reopen phases on both consumer OSes', () => {
  assert.equal(suiteId, 'workspaceMultiRoot');
  assert.deepEqual(expectedPhases, ['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen']);
  for (const platform of ['win32', 'linux']) {
    const [registered] = normalizeSuiteSelection(suiteId, { platform });
    assert.equal(registered.id, suiteId);
    assert.deepEqual(registered.args, ['--workspace-multi-root']);
    assert.deepEqual(registered.expectedPhases, expectedPhases);
  }
  assert.deepEqual(SUITE_REGISTRY.workspaceMultiRoot.expectedPhases, expectedPhases);
});

test('phase reporting fails closed for missing, duplicate, unexpected, out-of-order or unsuccessful lifecycle phases', () => {
  const good = phaseFixtures();
  assert.equal(exactPhasesComplete(good), true);
  for (const phases of [
    undefined,
    [],
    [null],
    good.slice(1),
    [...good, good[0]],
    [...good].reverse(),
    good.map((phase, index) => (index === 0 ? { ...phase, phaseId: 'workspaceMultiRoot:bootstrap' } : phase)),
    good.map((phase, index) => (index === 2 ? { ...phase, complete: false } : phase)),
    good.map((phase, index) => (index === 1 ? { ...phase, exitCode: 1 } : phase)),
    good.map((phase, index) => (index === 2 ? { ...phase, signal: 'SIGTERM' } : phase)),
    good.map((phase, index) => (index === 2 ? { ...phase, cleanupVerified: false } : phase)),
    good.map((phase, index) => (index === 0 ? { ...phase, diagnosticsError: 'fixture original error' } : phase)),
  ]) {
    assert.equal(exactPhasesComplete(phases), false);
    assert.equal(finalizeResult({ ...passing(), phaseResults: phases }).complete, false);
  }
});

test('wrapper-created empty phase journal is fresh while prior phase content is rejected', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-multi-root-phase-control-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const phaseFile = path.join(root, 'phases.jsonl');
  assert.doesNotThrow(() => assertFreshPhaseJournal(phaseFile));
  fs.writeFileSync(phaseFile, '');
  assert.doesNotThrow(() => assertFreshPhaseJournal(phaseFile));
  fs.writeFileSync(phaseFile, ' \t\n');
  assert.throws(() => assertFreshPhaseJournal(phaseFile), /must be fresh/);
  fs.writeFileSync(phaseFile, `${JSON.stringify({ phaseId: expectedPhases[0] })}\n`);
  assert.throws(() => assertFreshPhaseJournal(phaseFile), /must be fresh/);
});

test('full-suite aliases include the supported family without inventing an OGF mapping', () => {
  for (const alias of ['linux', 'windows']) {
    assert.ok(normalizeSuiteSelection(alias, { platform: alias === 'windows' ? 'win32' : 'linux' }).some((suite) => suite.id === suiteId));
  }
  const family = fs.readFileSync(path.join(__dirname, 'workspace-multi-root.js'), 'utf8');
  assert.ok(family.includes("runVscodeTest(['--label', 'runtimeDependencyBootstrap']"));
  assert.ok(family.includes("phaseId: 'workspaceMultiRoot:reopen'"));
  assert.ok(!family.includes('ogfScenarios'));
});

test('batch terminal reports the exact family lifecycle and cannot credit blocked/failed native phases', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-terminal-unit-'));
  try {
    const context = {
      expectedPhaseIds: expectedPhases,
      phaseResultsPath: path.join(root, 'phases.jsonl'),
      cleanupLedgerPath: path.join(root, 'cleanup.json'),
      terminalResultPath: path.join(root, 'terminal.json'),
    };
    const finalize = (phases, exitCode) => {
      fs.writeFileSync(context.phaseResultsPath, phases.map((phase) => JSON.stringify(phase)).join('\n'));
      writeSuiteFinalEvidence({
        context,
        suite: SUITE_REGISTRY.workspaceMultiRoot,
        exitCode,
        signal: null,
        processCleanup: { verified: true, retainedOriginalIdentitiesVerified: true },
      });
      return JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
    };
    const good = finalize(phaseFixtures(), 0);
    assert.equal(good.suiteId, suiteId);
    assert.equal(good.complete, true);
    assert.equal(good.cleanupVerified, true);
    assert.equal(good.originalProcessClosureVerified, true);
    assert.equal(good.processClosureProof, 'retained-original-identities');
    assert.equal(good.diagnosticsError, '');
    assert.equal(good.lifecycleFinalized, true);
    assert.deepEqual(
      good.phaseResults.map((phase) => phase.phaseId),
      expectedPhases
    );
    for (const phases of [
      phaseFixtures().slice(0, 1),
      phaseFixtures().map((phase, index) => (index === 2 ? { ...phase, complete: false, exitCode: 1 } : phase)),
      [...phaseFixtures(), phaseFixtures()[0]],
    ]) {
      assert.equal(finalize(phases, 1).complete, false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('direct supplementary route invalidates stale terminal and uses exact registry phases/general finalization at ADO paths', async () => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-direct-terminal-unit-'));
  try {
    const terminalPath = path.join(reportRoot, 'workspaceMultiRoot.terminal-result.json');
    const workspaceRoot = path.join(reportRoot, 'missing', 'workspaces');
    fs.writeFileSync(terminalPath, JSON.stringify({ complete: true, stale: true }));
    const code = await runDirectRegisteredSuite(SUITE_REGISTRY.workspaceMultiRoot, {
      reportRoot,
      env: {
        BUILD_SOURCEVERSION: 'unit-source',
        BUILD_BUILDID: 'unit-run',
        SYSTEM_JOBID: 'unit-job',
        LA_E2E_CLI_WORKSPACE_ROOT: workspaceRoot,
      },
      runWrapper: async ({ suite, context, env }) => {
        assert.equal(fs.statSync(workspaceRoot).isDirectory(), true);
        assert.equal(
          JSON.parse(fs.readFileSync(terminalPath, 'utf8')).complete,
          false,
          'Old success must be invalidated before wrapper launch'
        );
        assert.equal(env.LA_E2E_CLI_DIRECT_WRAPPED_SUITE, 'workspaceMultiRoot');
        assert.equal(typeof context.invocation, 'string');
        assert.ok(context.invocation.length > 0);
        assert.equal(context.reportsRoot, path.resolve(reportRoot));
        assert.equal(context.terminalResultPath, terminalPath);
        assert.deepEqual(context.expectedPhaseIds, expectedPhases);
        assert.equal(fs.existsSync(context.phaseResultsPath), false);
        fs.writeFileSync(
          context.phaseResultsPath,
          phaseFixtures()
            .map((phase) => JSON.stringify(phase))
            .join('\n')
        );
        // Explicit unit-owned observation fixture. Production uses actual
        // wrapper child-close and verifyNoOwnedDescendants observation.
        writeSuiteFinalEvidence({
          context,
          suite,
          exitCode: 0,
          signal: null,
          processCleanup: { verified: true, retainedOriginalIdentitiesVerified: true, checkedAt: 'unit-observation' },
        });
        return { exitCode: 0, signal: null };
      },
    });
    assert.equal(code, 1, 'The legacy direct supplementary route still lacks owned-root provenance finalization');
    const terminal = JSON.parse(fs.readFileSync(terminalPath, 'utf8'));
    assert.equal(terminal.suiteId, 'workspaceMultiRoot');
    assert.equal(terminal.lifecycleFinalized, true);
    assert.equal(terminal.complete, false);
    assert.equal(terminal.cleanupVerified, false);
    assert.equal(terminal.originalProcessClosureVerified, true);
    assert.equal(terminal.processClosureProof, 'retained-original-identities');
    const cleanup = JSON.parse(fs.readFileSync(path.join(reportRoot, 'workspaceMultiRoot.cleanup-ledger.json'), 'utf8'));
    assert.equal(cleanup.verified, false);
    assert.equal(cleanup.processTreeVerified, true);
    assert.equal(cleanup.processCleanup.verified, true);
    assert.deepEqual(terminal.expectedPhaseIds, terminal.observedPhaseIds);
    const provenance = JSON.parse(fs.readFileSync(path.join(reportRoot, 'workspaceMultiRoot.terminal-invocation.json'), 'utf8'));
    assert.equal(provenance.accepted, false);
    assert.deepEqual(provenance.identity, { source: 'unit-source', run: 'unit-run', job: 'unit-job' });
    assert.ok(provenance.invocation && provenance.phaseResultsPath.includes(provenance.invocation));
    assert.equal(terminal.invocation, provenance.invocation);
    assert.equal(cleanup.invocation, provenance.invocation);
  } finally {
    fs.rmSync(reportRoot, { recursive: true, force: true });
  }
});

test('direct supplementary route invalidates stale evidence before workspace-root setup', async () => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-direct-setup-failure-unit-'));
  try {
    const terminalPath = path.join(reportRoot, 'workspaceMultiRoot.terminal-result.json');
    const cleanupPath = path.join(reportRoot, 'workspaceMultiRoot.cleanup-ledger.json');
    const blockingFile = path.join(reportRoot, 'workspace-root-blocker');
    fs.writeFileSync(terminalPath, JSON.stringify({ complete: true, stale: true }));
    fs.writeFileSync(cleanupPath, JSON.stringify({ verified: true, stale: true }));
    fs.writeFileSync(blockingFile, 'not-a-directory');
    let wrapperCalled = false;
    await assert.rejects(
      runDirectRegisteredSuite(SUITE_REGISTRY.workspaceMultiRoot, {
        reportRoot,
        env: { LA_E2E_CLI_WORKSPACE_ROOT: path.join(blockingFile, 'child') },
        runWrapper: async () => {
          wrapperCalled = true;
          return { exitCode: 0, signal: null };
        },
      }),
      /ENOENT|ENOTDIR|EEXIST/
    );
    assert.equal(wrapperCalled, false);
    const terminal = JSON.parse(fs.readFileSync(terminalPath, 'utf8'));
    const cleanup = JSON.parse(fs.readFileSync(cleanupPath, 'utf8'));
    const provenance = JSON.parse(fs.readFileSync(path.join(reportRoot, 'workspaceMultiRoot.terminal-invocation.json'), 'utf8'));
    assert.equal(terminal.complete, false);
    assert.equal(cleanup.verified, false);
    assert.equal(terminal.invocation, provenance.invocation);
    assert.equal(cleanup.invocation, provenance.invocation);
  } finally {
    fs.rmSync(reportRoot, { recursive: true, force: true });
  }
});

test('direct exit zero with missing phases/finalization or unobserved cleanup stays failed', async () => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-direct-negative-unit-'));
  try {
    for (const mode of ['missing-terminal-finalization', 'missing-phase', 'unobserved-cleanup', 'wrong-order']) {
      const code = await runDirectRegisteredSuite(SUITE_REGISTRY.workspaceMultiRoot, {
        reportRoot,
        env: {},
        runWrapper: async ({ context, suite }) => {
          if (mode !== 'missing-terminal-finalization') {
            const phases =
              mode === 'missing-phase' ? phaseFixtures().slice(0, 2) : mode === 'wrong-order' ? phaseFixtures().reverse() : phaseFixtures();
            fs.writeFileSync(context.phaseResultsPath, phases.map((phase) => JSON.stringify(phase)).join('\n'));
            writeSuiteFinalEvidence({
              context,
              suite,
              exitCode: 0,
              signal: null,
              processCleanup: { verified: mode !== 'unobserved-cleanup' },
            });
          }
          return { exitCode: 0, signal: null };
        },
      });
      assert.equal(code, 1, mode);
      const provenance = JSON.parse(fs.readFileSync(path.join(reportRoot, 'workspaceMultiRoot.terminal-invocation.json'), 'utf8'));
      assert.equal(provenance.accepted, false);
    }
  } finally {
    fs.rmSync(reportRoot, { recursive: true, force: true });
  }
});

test('wizard handoff rejects stale/wrong job, escaped root, changed Code, changed extensions and missing same app', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-root-handoff-unit-'));
  try {
    const appDir = path.join(root, 'workspace/app');
    fs.mkdirSync(appDir, { recursive: true });
    const wsFilePath = path.join(root, 'workspace/workspace.code-workspace');
    fs.writeFileSync(wsFilePath, JSON.stringify({ folders: [{ path: 'app' }] }));
    const code = path.join(root, 'Code.exe');
    fs.writeFileSync(code, 'unit-owned-nonexecutable-Code-fixture');
    const extensions = path.join(root, 'extensions');
    fs.mkdirSync(extensions);
    const context = {
      invocation: 'unit-invocation',
      identity: { source: 'unit-source', job: 'unit-job' },
      workspaceParent: fs.realpathSync(root),
      extensionsDir: extensions,
      startedUtc: new Date(Date.now() - 1000).toISOString(),
      requestedVersion: 'stable',
    };
    const value = {
      invocation: context.invocation,
      identity: context.identity,
      entry: { appType: 'standard', wfType: 'Stateful', parentDir: root, appDir, wsFilePath, createdAt: new Date().toISOString() },
      launch: {
        executable: fs.realpathSync(code),
        sha256: createHash('sha256').update(fs.readFileSync(code)).digest('hex'),
        version: 'unit-version',
        extensionsDir: extensions,
      },
    };
    assert.deepEqual(validateHandoff(value, context).entry, value.entry);
    assert.throws(() => validateHandoff({ ...value, invocation: 'stale' }, context), /Stale/);
    assert.throws(() => validateHandoff({ ...value, identity: { source: 'wrong', job: 'unit-job' } }, context), /Wrong job/);
    assert.throws(() => validateHandoff({ ...value, entry: { ...value.entry, appDir: os.tmpdir() } }, context), /escaped/);
    assert.throws(
      () => validateHandoff({ ...value, entry: { ...value.entry, createdAt: '2000-01-01T00:00:00Z' } }, context),
      /Stale wizard/
    );
    assert.throws(() => validateHandoff({ ...value, launch: { ...value.launch, sha256: 'a'.repeat(64) } }, context), /Code binary/);
    assert.throws(() => validateHandoff({ ...value, launch: { ...value.launch, extensionsDir: root } }, context), /extensions/);
    assert.throws(() => validateHandoff(value, { ...context, requestedVersion: 'other-version' }), /admitted version/);
    fs.writeFileSync(wsFilePath, JSON.stringify({ folders: [] }));
    assert.throws(() => validateHandoff(value, context), /same app/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
