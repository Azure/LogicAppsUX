/* global __dirname, process, require, setTimeout */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  _test: {
    resolveOwnedWorkspacePath,
    runVscodeTest,
    readContainmentReceipt,
    cleanupDeferredWorkspaceAfterCancel,
    spawnContainedProcess,
    captureGeneratedWorkspaceDiagnostics,
  },
} = require('./run-e2e-cli');

const controlsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'la-e2e-launch-cleanup-controls-'));

function stagedDotnetControl(runtimeRoot) {
  return {
    resolveRuntimeDependenciesRoot: () => ({ root: runtimeRoot }),
    normalizeProvisionedEnvironment: (_root, env) => env,
    ensureStagedDotnetSdk: () => ({ ownerToken: 'unit-launch-cleanup-owner' }),
    stagedDotnetEnvironment: () => ({ PATH: process.env.PATH }),
  };
}

function cleanLifecycleEvidence(closure, launch) {
  // These controls replace Code with Node but still exercise the real native
  // containment/finalization path. Supply the minimum accepted lifecycle
  // fixture only for natural closure; recovery must retain the real failure.
  if (closure.forcedTerminationAttempted === true) {
    return undefined;
  }
  const observedAt = Date.now() - 1000;
  const startupObservedAt = observedAt + 1;
  const startTimeTicks = '1';
  const nativeIdentity =
    process.platform === 'linux'
      ? {
          platform: 'linux',
          kind: 'linux-proc-start',
          startTimeTicks,
          bootId: '11111111-1111-4111-8111-111111111111',
          clockTicksPerSecond: 100,
        }
      : undefined;
  return {
    schemaVersion: 1,
    invocation: launch.invocation,
    rootPid: closure.rootPid,
    shutdown: {
      source: 'logicapps-owned-shutdown',
      invocation: launch.invocation,
      receipt: 'unit-clean-shutdown',
      observedAt,
      verified: true,
      ownedProcesses: [],
    },
    resources: {
      source: 'logicapps-resource-probe',
      invocation: launch.invocation,
      receipt: 'unit-clean-resources',
      observedAt,
      verified: true,
      checked: ['runtime', 'design-time', 'ports', 'locks'],
    },
    survivorOwners: [],
    survivorLineages: [],
    startup: {
      source: 'logicapps-subsequent-startup',
      invocation: launch.invocation,
      actualInvocation: '22222222-2222-4222-8222-222222222222',
      receipt: 'unit-clean-startup',
      observedAt: startupObservedAt,
      verified: true,
      launchId: 'unit-clean-startup:1',
      extensionHostPid: closure.rootPid,
      nativeIdentity: {
        observedAtUtc: new Date(observedAt).toISOString(),
        processes: [
          {
            pid: closure.rootPid,
            metadataStatus: 'captured',
            startTimeTicks,
            ...(nativeIdentity ? { identity: nativeIdentity } : {}),
            commandSummary: {
              sha256: 'a'.repeat(64),
              ...(process.platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
            },
          },
        ],
      },
    },
  };
}

function spawnContainedWithCleanLifecycle(executable, args, options) {
  return spawnContainedProcess(executable, args, options, { produce: cleanLifecycleEvidence });
}

function diagnosticControls(root, { workspaceInvocationMode = 'match' } = {}) {
  let observedWorkspaceInvocation;
  let profileInvocation;
  const receipt = (kind, lifecycleInvocation, invocationMode = 'match') => {
    const artifact = {
      schemaVersion: 1,
      kind,
      verified: true,
      ...(invocationMode === 'match' ? { lifecycleInvocation } : {}),
      ...(invocationMode === 'wrong' ? { lifecycleInvocation: '33333333-3333-4333-8333-333333333333' } : {}),
    };
    const artifactPath = path.join(root, `${kind}.json`);
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`);
    return { artifactPath };
  };
  return {
    dependencies: {
      captureWorkspaceDiagnostics: ({ lifecycleInvocation }) => {
        assert.match(lifecycleInvocation, /^[0-9a-f-]{36}$/);
        observedWorkspaceInvocation = lifecycleInvocation;
        return receipt('generated-workspace', lifecycleInvocation, workspaceInvocationMode);
      },
      collectProfileDiagnostics: ({ env, lifecycleInvocation }) => {
        assert.equal(env.LA_E2E_CLI_PROFILE_LIFECYCLE_INVOCATION, lifecycleInvocation);
        profileInvocation = lifecycleInvocation;
        return receipt('profile-logs', lifecycleInvocation);
      },
    },
    assertInvocationBound() {
      assert.ok(observedWorkspaceInvocation, 'Generated workspace diagnostics were not requested');
      assert.equal(
        profileInvocation,
        observedWorkspaceInvocation,
        'Workspace and profile diagnostics must bind to the same native invocation'
      );
    },
  };
}

test('owned paths reject links and sibling escapes, including already-removed workspaces', () => {
  const root = fs.mkdtempSync(path.join(controlsRoot, 'paths-'));
  try {
    const workspaceRoot = path.join(root, 'owned');
    const parent = path.join(workspaceRoot, 'original');
    fs.mkdirSync(parent, { recursive: true });
    assert.equal(resolveOwnedWorkspacePath(workspaceRoot, parent), fs.realpathSync.native(parent));
    fs.rmdirSync(parent);
    assert.equal(resolveOwnedWorkspacePath(workspaceRoot, parent), path.join(fs.realpathSync.native(workspaceRoot), 'original'));
    assert.throws(() => resolveOwnedWorkspacePath(workspaceRoot, workspaceRoot), /escaped/);
    assert.throws(() => resolveOwnedWorkspacePath(workspaceRoot, `${workspaceRoot}-foreign`), /escaped/);
    const link = path.join(workspaceRoot, 'link');
    fs.symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => resolveOwnedWorkspacePath(workspaceRoot, path.join(link, 'foreign')), /symlink/);
    const dangling = path.join(workspaceRoot, 'dangling');
    fs.symlinkSync(path.join(root, 'absent-target'), dangling, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => resolveOwnedWorkspacePath(workspaceRoot, dangling), /symlink/);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('Windows aliases resolve both sides without weakening physical containment', { skip: process.platform !== 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(controlsRoot, 'long-workspace-alias-'));
  const realpath = fs.realpathSync.native;
  try {
    const workspaceRoot = path.join(root, 'owned');
    const parent = path.join(workspaceRoot, 'original');
    fs.mkdirSync(parent, { recursive: true });
    const physicalRoot = realpath(root);
    assert.equal(resolveOwnedWorkspacePath(path.join(root.toUpperCase(), 'owned'), parent), realpath(parent));
    // Exercise actual 8.3 names when enabled on this checkout's volume.
    const short = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `for %I in ("${physicalRoot}") do @echo %~sI`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    }).trim();
    assert.equal(resolveOwnedWorkspacePath(path.join(short, 'owned'), parent), realpath(parent));
    assert.equal(resolveOwnedWorkspacePath(workspaceRoot, path.join(short, 'owned', 'original')), realpath(parent));
    // Deterministically reproduce the asymmetric physical spelling even when
    // 8.3 naming is disabled. No ownership observer/receipt is substituted.
    fs.realpathSync.native = (candidate) => realpath(candidate).toUpperCase();
    assert.equal(resolveOwnedWorkspacePath(workspaceRoot, parent).toLowerCase(), realpath(parent).toLowerCase());
  } finally {
    fs.realpathSync.native = realpath;
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('direct ordinary hosts cannot inherit or inject regeneration probes', { timeout: 30_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-e2e-direct-probe-'));
  const previousEnv = { ...process.env };
  try {
    const workspace = path.join(root, 'workspace');
    const profile = path.join(root, 'profile');
    const trace = path.join(root, 'prior-trace.jsonl');
    const observed = path.join(root, 'observed.json');
    const fixture = path.join(root, 'inspect-env.js');
    const runtimeRoot = path.join(root, 'runtime');
    fs.mkdirSync(workspace);
    fs.mkdirSync(runtimeRoot);
    fs.mkdirSync(path.join(profile, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'logs', 'original.log'), 'unit fixture original logs\n');
    fs.writeFileSync(trace, 'previous invocation\n');
    fs.writeFileSync(
      fixture,
      [
        "const fs=require('node:fs');",
        'const keys=Object.keys(process.env).filter(k=>/^LA_E2E_CLI_(?:DIAGNOSTIC_ONLY|REGENERATION_(?:PROBE|TRACE_(?:FILE|PHASE|INVOCATION)))$/i.test(k));',
        "if(process.env.LA_E2E_CLI_REGENERATION_PROBE==='1') fs.appendFileSync(process.env.LA_E2E_CLI_REGENERATION_TRACE_FILE,'unexpected\\n');",
        'fs.writeFileSync(process.argv[2],JSON.stringify(keys));',
      ].join('\n')
    );
    Object.assign(process.env, {
      LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT: root,
      LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: path.join(root, 'generated'),
      LA_E2E_CLI_DIAGNOSTIC_ONLY: 'false',
      LA_E2E_CLI_REGENERATION_PROBE: '1',
      LA_E2E_CLI_REGENERATION_TRACE_FILE: trace,
      LA_E2E_CLI_REGENERATION_TRACE_PHASE: 'vscode-single',
      LA_E2E_CLI_REGENERATION_TRACE_INVOCATION: '11111111-1111-4111-8111-111111111111',
    });
    const diagnostics = diagnosticControls(path.join(root, 'diagnostic-controls'));
    const code = await runVscodeTest(
      ['--label', 'unitTests'],
      {
        workspaceParent: workspace,
        extraEnv: {
          LA_E2E_CLI_USER_DATA_DIR: profile,
          LA_E2E_CLI_VSCODE_LOG_DIR: path.join(root, 'profile-artifacts'),
          la_e2e_cli_regeneration_probe: '1',
          la_e2e_cli_regeneration_trace_file: trace,
        },
      },
      {
        commandForArgs: () => ({ command: process.execPath, commandArgs: [fixture, observed] }),
        stagedDotnetApi: stagedDotnetControl(runtimeRoot),
        spawnContained: spawnContainedWithCleanLifecycle,
        ...diagnostics.dependencies,
      }
    );
    diagnostics.assertInvocationBound();
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(observed, 'utf8')), []);
    assert.equal(fs.readFileSync(trace, 'utf8'), 'previous invocation\n');
  } finally {
    process.env = previousEnv;
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test(
  'actual phase finalization waits for original descendants before deleting; forced recovery cannot pass',
  { timeout: 30_000 },
  async () => {
    const cleanupFailurePrefix = 'Required lifecycle/process cleanup failed: ';
    const unifiedFailureMessage = 'Required original workspace/profile diagnostics, lifecycle routing or cleanup failed';
    const root = fs.mkdtempSync(path.join(controlsRoot, 'phase-finalization-'));
    const previousEnv = { ...process.env };
    try {
      process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT = root;
      process.env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR = path.join(root, 'generated');
      const fixture = path.join(root, 'original-lifetime.js');
      fs.writeFileSync(
        fixture,
        [
          "const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');",
          'const root=process.argv[2],workspace=process.argv[3],mode=process.argv[4];',
          "if(process.argv[5]==='descendant'){",
          "fs.writeFileSync(path.join(root,mode+'.pid'),String(process.pid));",
          "setTimeout(()=>{},mode==='natural'?800:60000);",
          '}else{',
          "const child=spawn(process.execPath,[__filename,root,workspace,mode,'descendant'],{detached:true,stdio:'ignore',cwd:workspace});",
          'child.unref();',
          'const timer=setInterval(()=>{',
          "if(fs.existsSync(path.join(root,mode+'.pid'))){clearInterval(timer);process.exit(0);}",
          '},20);',
          '}',
        ].join('\n')
      );

      for (const mode of ['natural', 'lingering']) {
        const workspace = path.join(root, mode);
        const profile = path.join(root, `${mode}-profile`);
        fs.mkdirSync(workspace);
        fs.mkdirSync(path.join(profile, 'logs'), { recursive: true });
        fs.writeFileSync(path.join(profile, 'logs', 'original.log'), 'unit fixture original logs\n');
        const phases = path.join(root, `${mode}-phases.jsonl`);
        const runtimeRoot = path.join(root, `${mode}-runtime`);
        fs.mkdirSync(runtimeRoot);
        // Only replace the VS Code executable with a bounded Node command fixture.
        // Native ownership, diagnostics, deletion, and phase finalization are real.
        const remove = fs.rmSync;
        let removalAttempts = 0;
        let rejectionMessage;
        const diagnostics = diagnosticControls(path.join(root, `${mode}-diagnostic-controls`));
        fs.rmSync = (candidate, options) => {
          if (path.resolve(candidate) === workspace) {
            removalAttempts += 1;
            const pid = Number(fs.readFileSync(path.join(root, `${mode}.pid`), 'utf8'));
            assert.throws(() => process.kill(pid, 0), 'No removal attempt is permitted while an original descendant is alive');
            const receipts = fs.readdirSync(path.join(root, 'process-closure', 'launches')).filter((file) => file.endsWith('.json'));
            assert.equal(receipts.length, 1, 'The actual native closure receipt must precede the first removal attempt');
          }
          return remove(candidate, options);
        };
        try {
          const execution = runVscodeTest(
            ['--label', 'unitTests'],
            {
              workspaceParent: workspace,
              extraEnv: {
                LA_E2E_CLI_USER_DATA_DIR: profile,
                LA_E2E_CLI_VSCODE_LOG_DIR: path.join(root, 'profile-artifacts'),
                LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: phases,
              },
            },
            {
              commandForArgs: () => ({ command: process.execPath, commandArgs: [fixture, root, workspace, mode] }),
              stagedDotnetApi: stagedDotnetControl(runtimeRoot),
              spawnContained: spawnContainedWithCleanLifecycle,
              ...diagnostics.dependencies,
            }
          );
          if (mode === 'natural') {
            assert.equal(await execution, 0);
          } else {
            await assert.rejects(execution, (error) => {
              assert.equal(error instanceof AggregateError, true);
              assert.equal(error.message, unifiedFailureMessage);
              const cleanupError = error.errors.find(
                (nested) => nested instanceof Error && nested.message.startsWith(cleanupFailurePrefix)
              );
              assert.ok(cleanupError, 'Unified failure must retain the lifecycle cleanup error as a nested cause');
              rejectionMessage = cleanupError.message;
              return true;
            });
          }
          diagnostics.assertInvocationBound();
        } finally {
          fs.rmSync = remove;
        }
        assert.equal(removalAttempts, mode === 'natural' ? 1 : 0);
        const pid = Number(fs.readFileSync(path.join(root, `${mode}.pid`), 'utf8'));
        assert.throws(() => process.kill(pid, 0), 'Original descendants must really exit before cleanup');
        assert.equal(fs.existsSync(workspace), mode !== 'natural', 'Failed ordinary closure retains its workspace diagnostics');
        const phase = JSON.parse(fs.readFileSync(phases, 'utf8').trim());
        assert.equal(phase.complete, mode === 'natural');
        assert.equal(phase.cleanupVerified, mode === 'natural');
        assert.equal(phase.processCleanup.rootExitCode, 0, 'Both original launcher roots exit zero');
        assert.equal(phase.processCleanup.verified, mode === 'natural');
        if (mode === 'lingering') {
          assert.notEqual(phase.exitCode, 0, 'Failed containment must retain a nonzero phase result');
          assert.equal(phase.lifecycleError, rejectionMessage);
          assert.equal(phase.diagnosticsError, rejectionMessage);
          assert.equal(rejectionMessage, `${cleanupFailurePrefix}${phase.processCleanup.error}`);
          assert.equal(phase.processCleanup.forcedTerminationAttempted, true);
          assert.equal(phase.processCleanup.postTerminationActiveProcessCount, 0);
          assert.equal(phase.processCleanup.lifecycleAcceptance.product, 'unverified');
          assert.equal(phase.processCleanup.lifecycleAcceptance.accepted, false);
          assert.equal(phase.processCleanup.lifecycleEvidence, undefined);
          assert.match(phase.processCleanup.lifecycleProducerError, /without evidence/);
          if (phase.processCleanup.receiptValidated) {
            assert.equal(phase.processCleanup.infrastructureCleanupVerified, true);
            assert.equal(phase.processCleanup.lifecycleAcceptance.infrastructure, 'recovered');
            assert.ok(phase.processCleanup.activeContainedProcesses.some((entry) => entry.pid === pid));
          } else {
            assert.equal(phase.processCleanup.infrastructureCleanupVerified, false);
            assert.equal(phase.processCleanup.lifecycleAcceptance.infrastructure, 'failed');
            assert.match(phase.processCleanup.error, /receipt was malformed/);
          }
        }
      }
      assert.equal(
        fs.readdirSync(path.join(root, 'process-closure', 'launches')).filter((file) => file.endsWith('.json')).length,
        2,
        'Sanitized closure diagnostics persist'
      );
      const receipt = path.join(root, 'contradictory-recovery.json');
      fs.writeFileSync(
        receipt,
        JSON.stringify({
          schemaVersion: 1,
          mechanism: process.platform === 'win32' ? 'windows-job-object' : 'linux-subreaper',
          containmentEstablished: true,
          rootPid: 123,
          rootExitCode: 0,
          rootSignal: null,
          containmentEmpty: true,
          retainedOriginalIdentitiesVerified: true,
          forcedTerminationAttempted: true,
          forcedTerminationSucceeded: true,
          postTerminationActiveProcessCount: 0,
          escapedDescendants: [],
        })
      );
      assert.equal(readContainmentReceipt(receipt, 0, null).verified, false, 'Contradictory green-shaped recovery receipts fail closed');
    } finally {
      process.env = previousEnv;
      fs.rmSync(root, { force: true, recursive: true });
    }
  }
);

test('generated workspace diagnostics persist a sanitized lifecycle invocation receipt', () => {
  const root = fs.mkdtempSync(path.join(controlsRoot, 'workspace-diagnostic-artifact-'));
  const previousArtifactRoot = process.env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR;
  try {
    const artifactRoot = path.join(root, 'generated');
    const workspace = path.join(root, 'workspace');
    const lifecycleInvocation = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'host.json'), '{}\n');
    process.env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR = artifactRoot;
    const result = captureGeneratedWorkspaceDiagnostics({
      env: { LA_E2E_CLI_CREATE_WORKSPACE_PARENT: workspace },
      label: 'unitTests',
      outcome: 'success',
      ownedRoots: [workspace],
      lifecycleInvocation,
    });
    const receipt = JSON.parse(fs.readFileSync(result.artifactPath, 'utf8'));
    const index = JSON.parse(fs.readFileSync(path.join(path.dirname(result.artifactPath), 'index.json'), 'utf8'));
    assert.deepEqual(receipt, {
      schemaVersion: 1,
      kind: 'generated-workspace',
      verified: true,
      lifecycleInvocation: lifecycleInvocation.toLowerCase(),
    });
    assert.equal(index.lifecycleInvocation, lifecycleInvocation.toLowerCase());
    assert.equal(JSON.stringify(receipt).includes(root), false, 'Diagnostic receipt must not retain raw workspace paths');
  } finally {
    if (previousArtifactRoot === undefined) {
      delete process.env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR;
    } else {
      process.env.LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR = previousArtifactRoot;
    }
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('missing or wrong diagnostic artifact invocation rejects and preserves the owned workspace', { timeout: 30_000 }, async () => {
  const root = fs.mkdtempSync(path.join(controlsRoot, 'diagnostic-failure-'));
  const previousEnv = { ...process.env };
  try {
    Object.assign(process.env, {
      LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT: root,
      LA_E2E_CLI_GENERATED_WORKSPACE_ARTIFACT_DIR: path.join(root, 'generated'),
    });
    for (const workspaceInvocationMode of ['missing', 'wrong']) {
      const workspace = path.join(root, `${workspaceInvocationMode}-workspace`);
      const runtimeRoot = path.join(root, `${workspaceInvocationMode}-runtime`);
      const phases = path.join(root, `${workspaceInvocationMode}-phases.jsonl`);
      fs.mkdirSync(workspace);
      fs.mkdirSync(runtimeRoot);
      const diagnostics = diagnosticControls(path.join(root, `${workspaceInvocationMode}-diagnostic-controls`), {
        workspaceInvocationMode,
      });
      await assert.rejects(
        runVscodeTest(
          ['--label', 'unitTests'],
          {
            workspaceParent: workspace,
            extraEnv: {
              LA_E2E_CLI_USER_DATA_DIR: path.join(root, `${workspaceInvocationMode}-profile`),
              LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: phases,
            },
          },
          {
            commandForArgs: () => ({ command: process.execPath, commandArgs: ['-e', 'process.exit(0)'] }),
            stagedDotnetApi: stagedDotnetControl(runtimeRoot),
            spawnContained: spawnContainedWithCleanLifecycle,
            ...diagnostics.dependencies,
          }
        ),
        (error) => {
          assert.equal(error instanceof AggregateError, true);
          assert.ok(
            error.errors.some(
              (nested) =>
                nested instanceof Error &&
                nested.message === 'Required generated-workspace diagnostics were not verified for the current lifecycle invocation'
            ),
            `${workspaceInvocationMode} artifact failure must retain the diagnostic validation cause`
          );
          return true;
        }
      );
      diagnostics.assertInvocationBound();
      assert.equal(fs.existsSync(workspace), true, `${workspaceInvocationMode} invocation must preserve the owned workspace`);
      const phase = JSON.parse(fs.readFileSync(phases, 'utf8').trim());
      assert.equal(phase.complete, false);
      assert.equal(phase.cleanupVerified, false);
      assert.equal(
        phase.diagnosticsError,
        'Required generated-workspace diagnostics were not verified for the current lifecycle invocation'
      );
    }
  } finally {
    process.env = previousEnv;
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('regular Cancel launcher exit alone cannot authorize workspace deletion', async () => {
  const root = fs.mkdtempSync(path.join(controlsRoot, 'regular-code-'));
  try {
    const result = {
      scenario: 'workspace-prompt-cancel',
      originalCodeClose: { code: 0, signal: null },
      processCleanup: { verified: false, forcedTerminationSucceeded: true, postTerminationActiveProcessCount: 0 },
      errors: [],
    };
    const cleanup = await cleanupDeferredWorkspaceAfterCancel(root, {}, result);
    assert.equal(cleanup.verified, false);
    assert.equal(fs.existsSync(root), true);
    assert.match(result.errors[0], /closure was not confirmed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('SIGTRAP containment receipts retain abnormal exit truth without becoming malformed', () => {
  const root = fs.mkdtempSync(path.join(controlsRoot, 'sigtrap-contract-'));
  try {
    const receipt = path.join(root, 'receipt.json');
    fs.writeFileSync(
      receipt,
      JSON.stringify({
        schemaVersion: 1,
        mechanism: process.platform === 'win32' ? 'windows-job-object' : 'linux-subreaper',
        containmentEstablished: true,
        ownershipComplete: true,
        rootPid: 123,
        rootExitCode: 1,
        rootSignal: 'SIGTRAP',
        containmentEmpty: true,
        retainedOriginalIdentitiesVerified: true,
        escapedDescendants: [],
        activeContainedProcesses: [],
        activeContainedProcessCount: 0,
        forcedTerminationAttempted: false,
        forcedTerminationSucceeded: false,
        postTerminationActiveProcessCount: 0,
      })
    );
    const closure = readContainmentReceipt(receipt, 133, null);
    assert.equal(closure.rootSignal, 'SIGTRAP');
    assert.equal(closure.receiptValidated, true);
    assert.equal(closure.hostOutcomeMatches, true);
    assert.equal(closure.verified, true);
    assert.equal(closure.lifecycleAcceptance.accepted, false);
    assert.equal(closure.lifecycleAcceptance.reason, 'product-shutdown-resource-and-startup-proof-unavailable');
    assert.match(fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8'), /case SIGTRAP:\s+return "SIGTRAP";/);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test(
  'Linux SIGTRAP closure produces a valid native receipt without weakening lifecycle acceptance',
  {
    skip: process.platform !== 'linux',
    timeout: 30_000,
  },
  async () => {
    const root = fs.mkdtempSync(path.join(controlsRoot, 'sigtrap-receipt-'));
    const previousArtifacts = process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT;
    let launch;
    try {
      process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT = root;
      const fixture = path.join(root, 'sigtrap.js');
      fs.writeFileSync(fixture, "process.kill(process.pid, 'SIGTRAP');\n");
      launch = spawnContainedProcess(process.execPath, [fixture], { env: process.env });
      launch.child.stdout.resume();
      launch.child.stderr.resume();
      const { code, signal, closure } = await new Promise((resolve, reject) => {
        launch.child.once('error', reject);
        launch.child.once('close', (code, signal) => resolve({ code, signal, closure: launch.readClosure(code, signal) }));
      });
      assert.equal(code, 133);
      assert.equal(signal, null);
      assert.equal(closure.rootSignal, 'SIGTRAP');
      assert.equal(closure.receiptValidated, true);
      assert.equal(closure.hostOutcomeMatches, true);
      assert.equal(closure.verified, true);
      assert.equal(closure.retainedOriginalIdentitiesVerified, true);
      assert.equal(closure.lifecycleAcceptance.accepted, false);
      assert.equal(closure.lifecycleAcceptance.reason, 'product-shutdown-resource-and-startup-proof-unavailable');
    } finally {
      if (launch?.child.exitCode === null && launch.child.signalCode === null) {
        launch.child.kill('SIGTERM');
      }
      if (previousArtifacts === undefined) {
        delete process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT;
      } else {
        process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT = previousArtifacts;
      }
      fs.rmSync(root, { force: true, recursive: true });
    }
  }
);

for (const timing of ['during-root', 'during-grace']) {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    test(
      `Linux ${signal} ${timing}: zero root exit plus recovered live child cannot become natural closure`,
      {
        skip: process.platform !== 'linux',
        timeout: 30_000,
      },
      async () => {
        const root = fs.mkdtempSync(path.join(controlsRoot, 'signalled-recovery-'));
        const previousArtifacts = process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT;
        let launch;
        let completion;
        const waitFor = async (predicate) => {
          const deadline = Date.now() + 10_000;
          while (!predicate()) {
            assert.ok(Date.now() < deadline, 'Original test root/child did not reach the required signal boundary');
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        };
        try {
          process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT = root;
          const fixture = path.join(root, 'signalled-original-lifetime.js');
          fs.writeFileSync(
            fixture,
            [
              "const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');",
              'const root=process.argv[2],timing=process.argv[3];',
              "if(process.argv[4]==='descendant'){",
              "fs.writeFileSync(path.join(root,'child.pid'),String(process.pid));",
              'setTimeout(()=>{},60000);',
              '}else{',
              "process.on('SIGTERM',()=>process.exit(0));",
              "process.on('SIGINT',()=>process.exit(0));",
              "const child=spawn(process.execPath,[__filename,root,timing,'descendant'],{detached:true,stdio:'ignore'});",
              'child.unref();',
              'const timer=setInterval(()=>{',
              "if(fs.existsSync(path.join(root,'child.pid'))){",
              "if(!fs.existsSync(path.join(root,'root.pid')))fs.writeFileSync(path.join(root,'root.pid'),String(process.pid));",
              "if(timing==='during-grace'){clearInterval(timer);process.exit(0);}",
              '}',
              '},20);',
              '}',
            ].join('\n')
          );
          launch = spawnContainedProcess(process.execPath, [fixture, root, timing], { env: process.env });
          launch.child.stdout.resume();
          launch.child.stderr.resume();
          completion = new Promise((resolve, reject) => {
            launch.child.once('error', reject);
            launch.child.once('close', (code, hostSignal) =>
              resolve({
                code,
                signal: hostSignal,
                closure: launch.readClosure(code, hostSignal),
              })
            );
          });
          completion.catch(() => {});
          await waitFor(() =>
            ['root.pid', 'child.pid'].every(
              (name) => fs.existsSync(path.join(root, name)) && /^[1-9]\d*$/.test(fs.readFileSync(path.join(root, name), 'utf8'))
            )
          );
          const rootPid = Number(fs.readFileSync(path.join(root, 'root.pid'), 'utf8'));
          const childPid = Number(fs.readFileSync(path.join(root, 'child.pid'), 'utf8'));
          if (timing === 'during-grace') {
            await waitFor(() => !fs.existsSync(path.join('/proc', String(rootPid))));
          } else {
            process.kill(rootPid, 0);
          }
          process.kill(childPid, 0);
          assert.equal(launch.child.kill(signal), true, 'Signal only this control-owned containment host');
          const { code, signal: hostSignal, closure } = await completion;
          assert.equal(code, 125);
          assert.equal(hostSignal, null);
          assert.equal(closure.rootExitCode, 0);
          assert.equal(closure.rootSignal, null);
          assert.equal(closure.forcedTerminationAttempted, true);
          assert.equal(closure.forcedTerminationSucceeded, true);
          assert.equal(closure.postTerminationActiveProcessCount, 0);
          assert.ok(closure.activeContainedProcessCount > 0);
          assert.deepEqual(closure.escapedDescendants, [], 'Successful recovery has no post-recovery escapes');
          assert.ok(
            closure.activeContainedProcesses.some((entry) => entry.pid === childPid),
            'Pre-recovery identities must survive successful force in the original capture'
          );
          const retainedChild = closure.activeContainedProcesses.find((entry) => entry.pid === childPid);
          assert.ok(['captured', 'identity-provisional'].includes(retainedChild.metadataStatus));
          if (retainedChild.metadataStatus === 'captured') {
            assert.match(retainedChild.startTimeTicks, /^[1-9]\d*$/);
          } else {
            assert.deepEqual(retainedChild, { pid: childPid, metadataStatus: 'identity-provisional' });
          }
          assert.equal(closure.verified, false);
          assert.equal(closure.retainedOriginalIdentitiesVerified, false);
          assert.throws(() => process.kill(childPid, 0));
        } finally {
          if (launch?.child.exitCode === null && launch.child.signalCode === null) {
            launch.child.kill('SIGTERM');
          }
          if (completion) {
            await completion.catch(() => {});
          }
          if (previousArtifacts === undefined) {
            delete process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT;
          } else {
            process.env.LA_E2E_CLI_LIFECYCLE_ARTIFACT_ROOT = previousArtifacts;
          }
          fs.rmSync(root, { force: true, recursive: true });
        }
      }
    );
  }
}
