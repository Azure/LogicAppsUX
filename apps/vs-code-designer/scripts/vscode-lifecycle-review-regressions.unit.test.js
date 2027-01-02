/* global __dirname, process, require, console, setInterval, clearInterval, setTimeout, clearTimeout */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { once } = require('node:events');
const { createDiagnosticProducer, diagnosticBinding } = require('./e2e-cli-diagnostics');
const {
  currentLogScope,
  loggedResources,
  currentRuntimeProof,
  classifyWrapperRecords,
  observeCurrentRuntime,
  observeProcesses,
  observeProcessTree,
  assertParentChildLifetime,
  selectParentRecordForChild,
  wrapperProcessReleased,
  waitForWrapperRelease,
  retainLineageObservation,
  _test: {
    backgroundProcessTreeIncompleteRetryTimeoutMs,
    nativeStartupIdentityWindowPolls,
    nativeOwnedTreeObservationIntervalMs,
    forcedProcessTreeIncompleteRetryMarginMs,
    forcedProcessTreeIncompleteRetryTimeoutMs,
  },
} = require('./vscode-lifecycle-observer');
const {
  resolveTestUserDataDir,
  prepareLifecycleLaunch,
  assertLaunchProfile,
  bindLifecycleProfile,
  resolveSubsequentStartup,
} = require('./vscode-lifecycle-producer');
const { originalProcessReleased } = require('./vscode-lifecycle-identity');
const { evaluateLifecycleAcceptance } = require('./vscode-lifecycle-acceptance');
const {
  spawnContainedSuiteProcess,
  _test: { spawnContainedProcess, sanitizeContainedProcessDiagnostics, sanitizeContainedProcessParents, readContainmentReceipt },
} = require('./run-e2e-cli');

test('CLI config and log collector share short isolated defaults without rewriting explicit profiles', () => {
  const project = path.resolve(__dirname, '..');
  const temporaryDirectory = path.join(os.tmpdir(), 'la-profile-controls');
  const first = resolveTestUserDataDir(project, {}, { temporaryDirectory, pid: 123 });
  const second = resolveTestUserDataDir(project, {}, { temporaryDirectory, pid: 124 });
  assert.equal(path.dirname(first), temporaryDirectory);
  assert.notEqual(first, second);
  assert.notEqual(first, resolveTestUserDataDir(path.join(project, 'other-checkout'), {}, { temporaryDirectory, pid: 123 }));
  const env = { LA_E2E_CLI_USER_DATA_SUFFIX: 'current-owner' };
  const profile = resolveTestUserDataDir(project, env);
  assert.equal(require('./run-e2e-cli')._test.getVscodeUserDataDir(env), profile);
  assert.ok(
    fs
      .readFileSync(path.join(project, '.vscode-test.mjs'), 'utf8')
      .includes('lifecycleProducer.resolveTestUserDataDir(__dirname, process.env)')
  );
  const logger = path.join(
    profile,
    'logs',
    '20261031T214118',
    'window1',
    'exthost',
    'output_logging_20261031T214121',
    '99-Azure Logic Apps (Standard).log'
  );
  if (process.platform === 'win32') assert.ok(logger.length < 260, `Native logger path is too long: ${logger.length}`);
  const explicit = path.join(project, 'explicit-owner-profile');
  assert.equal(resolveTestUserDataDir(project, { ...env, LA_E2E_CLI_USER_DATA_DIR: explicit }), explicit);
  assert.equal(
    resolveTestUserDataDir(project, { ...env, LA_E2E_CLI_USER_DATA_PARENT: explicit }),
    path.join(explicit, 'user-data-current-owner')
  );
});

test('native containment receipt preserves containment-global staged SDK launch admission', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-extension-host-admission-'));
  try {
    const inventorySha256 = 'a'.repeat(64);
    const receiptSha256 = 'b'.repeat(64);
    const launch = spawnContainedSuiteProcess({
      executable: process.execPath,
      childArgs: ['-e', 'setTimeout(() => {}, 500)'],
      env: {
        ...process.env,
        LA_E2E_STAGED_DOTNET_INVENTORY_SHA256: inventorySha256,
        LA_E2E_STAGED_DOTNET_RECEIPT_SHA256: receiptSha256,
      },
      cwd: root,
      reportsRoot: root,
    });
    const { code, signal } = await new Promise((resolve) =>
      launch.child.once('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }))
    );
    assert.equal(code, 0);
    assert.equal(signal, null);
    const receipt = JSON.parse(fs.readFileSync(launch.containmentReceiptPath, 'utf8'));
    assert.equal(receipt.containmentEmpty, true);
    assert.equal(receipt.activeContainedProcessesTruncated, false);
    assert.equal(receipt.activeContainedProcessCount, 0);
    assert.equal(Object.hasOwn(receipt, 'admittedExtensionHosts'), false);
    assert.deepEqual(receipt.stagedDotnetAdmission, { inventorySha256, receiptSha256 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function nativeRecord(pid, startTimeTicks = '123456789') {
  return {
    pid,
    ...(pid === 802 ? { parentPid: 801 } : {}),
    ...(pid === 801 ? { parentPid: process.pid } : {}),
    startTimeTicks,
    identity:
      process.platform === 'linux'
        ? {
            platform: 'linux',
            kind: 'linux-proc-start',
            startTimeTicks,
            bootId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            clockTicksPerSecond: 100,
          }
        : { platform: 'win32', kind: 'windows-filetime', startTimeTicks },
    metadataStatus: 'captured',
    executablePath: path.join(os.tmpdir(), process.platform === 'win32' ? 'func.exe' : 'func'),
    commandSummary: { sha256: 'a'.repeat(64), ...(process.platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}) },
  };
}

test('one-shot task PID capture retries provisional identity until captured and fails if it never stabilizes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisional-pid-observer-'));
  const pid = 801;
  const responders = [];
  const responder = (recordForAttempt) => {
    let attempts = 0;
    const timer = setInterval(() => {
      for (const entry of fs.readdirSync(root).filter((file) => file.endsWith('.request'))) {
        const request = path.join(root, entry);
        const response = `${request}.response`;
        if (fs.existsSync(response)) continue;
        attempts++;
        const record = recordForAttempt(attempts);
        fs.writeFileSync(
          `${response}.tmp`,
          JSON.stringify({
            observedAtUtc: new Date().toISOString(),
            ownershipComplete: true,
            processes: Array.isArray(record) ? record : [record],
          })
        );
        fs.renameSync(`${response}.tmp`, response);
        fs.rmSync(request, { force: true });
      }
    }, 5);
    const control = { attempts: () => attempts, stop: () => clearInterval(timer) };
    responders.push(control);
    return control;
  };
  try {
    const stabilizing = responder((attempt) => (attempt === 1 ? { pid, metadataStatus: 'identity-provisional' } : nativeRecord(pid)));
    const captured = await observeProcesses(root, [pid], [], { stabilizationTimeoutMs: 500 });
    stabilizing.stop();
    assert.equal(stabilizing.attempts(), 2);
    assert.equal(captured.processes[0].metadataStatus, 'captured');
    assert.equal(fs.readdirSync(root).filter((file) => file.endsWith('.response')).length, 1);
    fs.rmSync(captured.receipt, { force: true });

    const mixedTerminal = responder(() => [
      { pid, metadataStatus: 'identity-provisional' },
      { pid: 802, metadataStatus: 'identity-changed' },
    ]);
    const mixed = await observeProcesses(root, [pid, 802], [], { stabilizationTimeoutMs: 500 });
    mixedTerminal.stop();
    assert.equal(mixedTerminal.attempts(), 1);
    assert.deepEqual(
      mixed.processes.map(({ metadataStatus }) => metadataStatus),
      ['identity-provisional', 'identity-changed']
    );
    assert.equal(fs.existsSync(mixed.receipt), true, 'Mixed terminal response receipt must be preserved');
    fs.rmSync(mixed.receipt, { force: true });

    const neverStable = responder(() => ({ pid, metadataStatus: 'identity-provisional' }));
    await assert.rejects(
      observeProcesses(root, [pid], [], { stabilizationTimeoutMs: 120 }),
      /did not stabilize before the dedicated deadline/
    );
    neverStable.stop();
    assert.ok(neverStable.attempts() >= 2);
  } finally {
    for (const control of responders) control.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('provisional PID timeout leaves in-flight files for native completion and owner cleanup', { timeout: 5000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisional-pid-timeout-'));
  const pid = 801;
  const handled = new Set();
  let attempts = 0;
  let delayedError;
  let delayedResponse;
  let finishDelayed;
  const delayedCompleted = new Promise((resolve) => {
    finishDelayed = resolve;
  });
  const timer = setInterval(() => {
    for (const entry of fs.readdirSync(root).filter((file) => file.endsWith('.request') && !handled.has(file))) {
      handled.add(entry);
      attempts++;
      const request = path.join(root, entry);
      const response = `${request}.response`;
      if (attempts === 1) {
        fs.writeFileSync(
          `${response}.tmp`,
          JSON.stringify({
            observedAtUtc: new Date().toISOString(),
            ownershipComplete: true,
            processes: [{ pid, metadataStatus: 'identity-provisional' }],
          })
        );
        fs.renameSync(`${response}.tmp`, response);
        fs.rmSync(request, { force: true });
        continue;
      }
      const held = fs.openSync(request, 'r');
      setTimeout(() => {
        try {
          fs.closeSync(held);
          fs.writeFileSync(
            `${response}.tmp`,
            JSON.stringify({
              observedAtUtc: new Date().toISOString(),
              ownershipComplete: true,
              processes: [nativeRecord(pid)],
            })
          );
          fs.renameSync(`${response}.tmp`, response);
          fs.rmSync(request, { force: true });
          delayedResponse = response;
        } catch (error) {
          delayedError = error;
        } finally {
          finishDelayed();
        }
      }, 180);
    }
  }, 5);
  try {
    await assert.rejects(
      observeProcesses(root, [pid], [], { stabilizationTimeoutMs: 80 }),
      /did not stabilize before the dedicated deadline/
    );
    await delayedCompleted;
    assert.equal(delayedError, undefined, 'Native delayed completion must not be masked by timeout cleanup');
    assert.equal(fs.existsSync(delayedResponse), true, 'Late UUID-scoped response remains for owner cleanup');
  } finally {
    clearInterval(timer);
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(root), false, 'Owner-directory cleanup removes late request/response files');
});

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'la-review-controls-')));
  const profile = path.join(root, 'profile');
  const workspace = path.join(root, 'current-project');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'host.json'), '{}');
  const host = path.join(profile, 'logs', 'current-session', 'window1', 'exthost');
  fs.mkdirSync(path.join(host, 'recorder'), { recursive: true });
  fs.writeFileSync(path.join(host, 'exthost.log'), `[info] Extension host with pid ${process.pid} started.`);
  const log = path.join(host, 'output_logging_current', '1-Azure Logic Apps (Standard).log');
  fs.mkdirSync(path.dirname(log));
  fs.writeFileSync(log, '');
  const launch = prepareLifecycleLaunch(root, {
    LA_E2E_CLI_USER_DATA_DIR: profile,
    LA_E2E_CLI_STARTUP_RESOURCE: workspace,
    LA_E2E_CLI_WORKSPACE_PARENT: root,
    LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: workspace,
    UseSharedCompilation: 'false',
    DOTNET_CLI_USE_MSBUILD_SERVER: '0',
    MSBUILDDISABLENODEREUSE: '1',
  });
  fs.writeFileSync(path.join(launch.directory, 'binding.json'), JSON.stringify({ invocation: launch.invocation, rootPid: 10 }));
  const context = { logUri: { scheme: 'file', fsPath: path.join(host, 'recorder') }, subscriptions: [] };
  return { root, profile, workspace, host, log, launch, context, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function productLog(project, port, pid) {
  return [
    `Launching design-time host for project "${project}" from "${path.join(project, 'workflow-designtime')}" on port ${port}.`,
    `Running command: "func host start --port ${port}" with pid: "${pid}"...`,
  ].join('\n');
}

function exceptionFixture(evidence) {
  const installationRoot = path.join(os.tmpdir(), 'synthetic-csharp-review-control');
  const executable = path.join(
    installationRoot,
    '.roslyn',
    `Microsoft.CodeAnalysis.LanguageServer${process.platform === 'win32' ? '.exe' : ''}`
  );
  const survivor = { ...nativeRecord(900), parentPid: 901, executablePath: executable };
  const host = { ...nativeRecord(901, '123456790'), parentPid: 10, executablePath: path.join(os.tmpdir(), 'extension-host.exe') };
  const proof = (source, observedAt) => ({
    source,
    observedAt,
    invocation: evidence.invocation,
    receipt: `synthetic-${source}`,
    verified: true,
  });
  return {
    mechanism: process.platform === 'linux' ? 'linux-subreaper' : 'windows-job-object',
    rootPid: 10,
    rootExitCode: 0,
    rootSignal: null,
    receiptValidated: true,
    hostOutcomeMatches: true,
    infrastructureCleanupVerified: true,
    forcedTerminationAttempted: true,
    forcedTerminationSucceeded: true,
    postTerminationActiveProcessCount: 0,
    escapedDescendants: [],
    metadataCapturedAtUtc: new Date(3).toISOString(),
    activeContainedProcesses: [survivor],
    activeContainedProcessCount: 1,
    activeContainedProcessesDiagnosticsValid: true,
    activeContainedProcessesTruncated: false,
    lifecycleEvidence: {
      schemaVersion: 1,
      rootPid: 10,
      beforeRecoveryAt: 3,
      ...evidence,
      shutdown: { ...proof('logicapps-owned-shutdown', 1), ownedProcesses: [] },
      resources: { ...evidence.resources, ...proof('logicapps-resource-probe', 2), checked: ['runtime', 'design-time', 'ports', 'locks'] },
      survivorOwners: [
        {
          ...survivor,
          source: 'validated-installed-payload',
          invocation: evidence.invocation,
          receipt: 'synthetic-installed-payload',
          extensionId: 'ms-dotnettools.csharp',
          installationRoot,
          executable,
          commandSha256: survivor.commandSummary.sha256,
          installationSHA256: 'b'.repeat(64),
          payloadSHA256: 'c'.repeat(64),
          processClass: 'csharp-roslyn-language-server',
          productRole: 'independent-dependency',
        },
      ],
      survivorLineages: [
        {
          ...survivor,
          extensionHostPid: 901,
          receipt: 'synthetic-survivor-lineage',
          nativeOwnerInvocation: evidence.invocation,
          source: 'pre-deactivation-native-tree',
          processes: [
            {
              ...survivor,
              commandSha256: survivor.commandSummary.sha256,
              role: 'retained-survivor',
            },
            {
              ...host,
              commandSha256: host.commandSummary.sha256,
              role: 'extension-host',
            },
          ],
        },
      ],
    },
  };
}

function scopedNativeReply(directory, responder) {
  // Synthetic protocol owner, never labelled a native product/runtime proof.
  const timer = setInterval(() => {
    for (const entry of fs.readdirSync(directory).filter((file) => file.endsWith('.request'))) {
      const request = path.join(directory, entry);
      const lines = fs.readFileSync(request, 'utf8').split('\n').filter(Boolean);
      const ids = lines.filter((line) => !line.startsWith('port:') && !line.startsWith('tree:')).map(Number);
      const ports = lines.filter((line) => line.startsWith('port:')).map((line) => Number(line.slice(5)));
      const trees = lines.filter((line) => line.startsWith('tree:')).map((line) => Number(line.slice(5)));
      const reply = {
        observedAtUtc: new Date().toISOString(),
        ownershipComplete: true,
        processes: [...new Set([...ids, ...trees])].map((pid) => nativeRecord(pid)),
        ...(ports.length ? { requestedPorts: ports, listeners: [] } : {}),
        ...(trees.length ? { requestedTrees: trees, treeOwnershipComplete: true } : {}),
        ...responder(ids, ports, trees),
      };
      fs.writeFileSync(`${request}.response`, JSON.stringify(reply));
      fs.unlinkSync(request);
    }
  }, 5);
  return () => clearInterval(timer);
}

async function server200() {
  let requests = 0;
  const server = http.createServer((_request, response) => {
    requests++;
    response.writeHead(200);
    response.end('not automatically a current Logic Apps runtime');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: server.address().port, requests: () => requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('current host scope never scans a historical/foreign workspace HTTP 200 endpoint', async () => {
  const f = fixture();
  const foreign = await server200();
  try {
    const historical = path.join(f.profile, 'logs', 'old-session', 'window1', 'exthost', 'output_logging_old');
    fs.mkdirSync(historical, { recursive: true });
    fs.writeFileSync(
      path.join(historical, '1-Azure Logic Apps (Standard).log'),
      productLog(path.join(f.root, 'old-project'), foreign.port, 800)
    );
    const scope = currentLogScope(f.context, f.launch.environment);
    assert.equal(scope.directory, f.host);
    assert.deepEqual(loggedResources(scope.directory, [f.workspace]).launches, []);
    assert.equal(foreign.requests(), 0, 'Historical port must not even be probed');
    const other = { ...f.launch.environment, LA_E2E_CLI_USER_DATA_DIR: path.join(f.root, 'other-profile') };
    fs.mkdirSync(path.join(other.LA_E2E_CLI_USER_DATA_DIR, 'logs'), { recursive: true });
    assert.throws(() => currentLogScope(f.context, other), /differ from the actual profile/);
    fs.writeFileSync(path.join(f.host, 'exthost.log'), '[info] Extension host with pid 999 started.');
    assert.throws(() => currentLogScope(f.context, f.launch.environment), /PID differs/);
    assert.throws(() => currentLogScope(undefined, f.launch.environment), /log URI unavailable/);
  } finally {
    await foreign.close();
    f.cleanup();
  }
});

test('current logs correlate project, exact port and launcher; outside/current-workspace mismatches have no fallback', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.log, productLog(f.workspace, 12345, 801));
    const resources = loggedResources(f.host, [f.workspace]);
    assert.equal(resources.launches[0].launcherPid, 801);
    const native = {
      processes: [nativeRecord(801), nativeRecord(process.pid)],
      listeners: [{ port: 12345, pid: 802, matchedRoot: 801, ancestry: [nativeRecord(802), nativeRecord(801)] }],
    };
    assert.equal(currentRuntimeProof(resources, resources.launches[0], native).pid, 802);
    for (const changed of [
      { listeners: undefined },
      { listeners: [] },
      { listeners: [{ ...native.listeners[0], matchedRoot: null, ancestry: [] }] },
      { listeners: [{ ...native.listeners[0], matchedRoot: 900 }] },
      { listeners: [{ ...native.listeners[0], ancestry: [{ ...nativeRecord(802), metadataStatus: 'not-in-job' }, nativeRecord(801)] }] },
      { listeners: [{ ...native.listeners[0], ancestry: [nativeRecord(802), nativeRecord(801, '999')] }] },
      { listeners: [...native.listeners, ...native.listeners] },
      { processes: [nativeRecord(801)] },
      { processes: [{ ...nativeRecord(801), parentPid: 900 }, nativeRecord(process.pid)] },
      { processes: [nativeRecord(801), nativeRecord(process.pid, '999999999')] },
      { listeners: [{ ...native.listeners[0], ancestry: [{ ...nativeRecord(802), parentPid: 900 }, nativeRecord(801)] }] },
      {
        listeners: [
          {
            ...native.listeners[0],
            ancestry: [{ ...nativeRecord(802), executablePath: path.join(f.root, 'node.exe') }, nativeRecord(801)],
          },
        ],
      },
    ]) {
      assert.throws(() => currentRuntimeProof(resources, resources.launches[0], { ...native, ...changed }));
    }
    fs.writeFileSync(f.log, productLog(path.join(f.root, 'foreign-project'), 12345, 801));
    assert.throws(() => loggedResources(f.host, [f.workspace]), /outside the current workspace/);
    fs.writeFileSync(f.log, 'Running command: "func host start --port 12345" with pid: "801"...');
    assert.throws(() => loggedResources(f.host, [f.workspace]), /lacks its project/);
  } finally {
    f.cleanup();
  }
});

test('foreign HTTP 200 is rejected; synthetic current positive requires native identity before AND after response', async () => {
  const f = fixture();
  const endpoint = await server200();
  let reply = () => ({});
  const stop = scopedNativeReply(f.launch.directory, (ids, ports) => reply(ids, ports));
  try {
    fs.writeFileSync(f.log, productLog(f.workspace, endpoint.port, 801));
    const resources = loggedResources(f.host, [f.workspace]);
    const launch = resources.launches[0];
    // Foreign server is real; the refusal is the synthetic native protocol.
    await assert.rejects(observeCurrentRuntime(f.launch.directory, resources, launch), /listener unavailable/);
    assert.equal(endpoint.requests(), 0);
    reply = (_ids, ports) => ({
      listeners: ports.map((port) => ({ port, pid: 802, matchedRoot: 801, ancestry: [nativeRecord(802), nativeRecord(801)] })),
    });
    const runtime = await observeCurrentRuntime(f.launch.directory, resources, launch);
    assert.equal(runtime.health.statusCode, 200);
    assert.equal(runtime.runtimePid, 802);
    assert.notEqual(runtime.before.receipt, runtime.after.receipt);
    const observerFile = path.join(f.launch.directory, 'synthetic-current.observer.jsonl');
    const identity = await observeProcesses(f.launch.directory, [process.pid]);
    const producerBindingReceipt = path.join(f.launch.directory, 'producer-binding.json');
    const startup = {
      schemaVersion: 1,
      ...JSON.parse(fs.readFileSync(path.join(f.launch.directory, 'binding.json'))),
      kind: 'startup',
      source: 'logicapps-subsequent-startup',
      domain: 'design-time',
      verified: true,
      receipt: observerFile,
      launchId: `${f.launch.invocation}:${process.pid}:${runtime.launch.port}`,
      extensionHostPid: process.pid,
      nativeIdentity: identity,
      logScope: currentLogScope(f.context, f.launch.environment),
      producerBinding: JSON.parse(fs.readFileSync(producerBindingReceipt)),
      producerBindingReceipt,
      runtime,
      health: runtime.health,
      observedAt: Date.now(),
    };
    fs.writeFileSync(observerFile, `${JSON.stringify(startup)}\n`);
    const link = path.join(f.root, 'synthetic-next.json');
    fs.writeFileSync(link, JSON.stringify({ directory: f.launch.directory, invocation: f.launch.invocation }));
    const evidence = {
      invocation: 'previous-invocation',
      nextStartupLink: link,
      startupResource: f.workspace,
      requiredWorkspace: f.workspace,
      ownedWorkspaceParent: f.root,
      requiredStartupDomain: 'design-time',
      resources: { workspaceResources: [f.workspace] },
    };
    const resolved = resolveSubsequentStartup(evidence);
    assert.ok(resolved.startup, 'Producer must admit a complete current synthetic proof');
    for (const domain of ['extension-host', 'design-time']) {
      const current = { ...startup, domain };
      fs.writeFileSync(observerFile, `${JSON.stringify(current)}\n`);
      const linkedEvidence = { ...evidence, requiredStartupDomain: domain };
      const admitted = resolveSubsequentStartup(linkedEvidence);
      assert.equal(admitted.startupResolutionError, undefined);
      for (const candidate of [linkedEvidence, admitted]) {
        const closure = exceptionFixture(candidate);
        assert.equal(evaluateLifecycleAcceptance(closure, closure.lifecycleEvidence).accepted, true, `${domain} current positive`);
      }
      const mutations = [
        { nativeIdentity: { ...identity, ownershipComplete: false } },
        { nativeIdentity: { ...identity, processes: [] } },
        { nativeIdentity: { ...identity, processes: [{ ...identity.processes[0], metadataStatus: 'inspection-failed' }] } },
        { nativeIdentity: { ...identity, processes: [{ ...identity.processes[0], commandSummary: { sha256: '' } }] } },
        { actualInvocation: evidence.invocation },
        {
          logScope: { ...startup.logScope, directory: path.join(f.root, 'foreign-profile', 'logs', 'session', 'window1', 'exthost') },
        },
        { logScope: { ...startup.logScope, directory: path.join(f.profile, 'logs', 'old-session', 'window1', 'exthost') } },
        { logScope: { ...startup.logScope, directory: path.join(f.profile, 'logs', 'current-session', 'window1') } },
        { logScope: { ...startup.logScope, hostLog: path.join(f.root, 'foreign-exthost.log') } },
        { logScope: { ...startup.logScope, extensionHostPid: 999 } },
        ...(domain === 'design-time'
          ? [{ runtime: { ...runtime, launch: { ...runtime.launch, receipt: path.join(f.root, 'foreign-product.log') } } }]
          : []),
      ];
      for (const mutation of mutations) {
        for (const embedded of [false, true]) {
          fs.writeFileSync(observerFile, `${JSON.stringify({ ...current, ...mutation })}\n`);
          const candidate = embedded ? { ...admitted, startup: { ...admitted.startup, ...mutation } } : linkedEvidence;
          assert.ok(resolveSubsequentStartup(candidate).startupResolutionError, `${domain} ${embedded ? 'embedded' : 'linked'} negative`);
          const closure = exceptionFixture(candidate);
          const verdict = evaluateLifecycleAcceptance(closure, closure.lifecycleEvidence);
          assert.equal(verdict.accepted, false);
          assert.equal(verdict.reason, 'subsequent-startup-verification-failed');
        }
      }
    }
    fs.writeFileSync(observerFile, `${JSON.stringify(startup)}\n`);
    // Embedded admission must remain structural: no historical/native files need reopening.
    fs.renameSync(f.launch.directory, `${f.launch.directory}.offline`);
    fs.renameSync(path.join(f.profile, 'logs'), path.join(f.profile, 'logs.offline'));
    try {
      const closure = exceptionFixture(resolved);
      assert.equal(evaluateLifecycleAcceptance(closure, closure.lifecycleEvidence).accepted, true);
    } finally {
      fs.renameSync(`${f.launch.directory}.offline`, f.launch.directory);
      fs.renameSync(path.join(f.profile, 'logs.offline'), path.join(f.profile, 'logs'));
    }
    assert.equal(resolveSubsequentStartup(resolved).startupResolutionError, undefined, 'Complete embedded startup remains durable');
    assert.ok(
      resolveSubsequentStartup({ ...resolved, startup: { ...resolved.startup, runtime: undefined } }).startupResolutionError,
      'An embedded historical HTTP-only success must not bypass current runtime proof'
    );
    for (const mutation of [
      { runtime: undefined },
      { producerBinding: { ...startup.producerBinding, requiredWorkspace: path.join(f.root, 'old-workspace') } },
      { logScope: { ...startup.logScope, directory: path.join(f.profile, 'logs', 'old-session') } },
      { runtime: { ...runtime, after: { ...runtime.after, listeners: [] } } },
    ]) {
      fs.writeFileSync(observerFile, `${JSON.stringify({ ...startup, ...mutation })}\n`);
      assert.ok(resolveSubsequentStartup(evidence).startupResolutionError, 'HTTP 200 must not bypass current native/product bindings');
    }
    let calls = 0;
    reply = (_ids, ports) => ({
      listeners: ports.map((port) => ({
        port,
        pid: 802,
        matchedRoot: 801,
        ancestry: [nativeRecord(802, ++calls === 1 ? '123' : '999'), nativeRecord(801)],
      })),
    });
    await assert.rejects(observeCurrentRuntime(f.launch.directory, resources, launch), /changed around/);
  } finally {
    stop();
    await endpoint.close();
    f.cleanup();
  }
});

test('shared profile launch controls bind actual argv, native invocation and observer profile; stale/missing/duplicate profiles fail', () => {
  const f = fixture();
  try {
    for (const args of [[`--user-data-dir=${f.profile}`], ['--user-data-dir', f.profile]]) {
      const bound = bindLifecycleProfile(f.launch.environment, args);
      const receipt = JSON.parse(fs.readFileSync(bound.LA_E2E_LIFECYCLE_PRODUCER_BINDING));
      assert.equal(receipt.profile, f.profile);
      assert.equal(receipt.invocation, f.launch.invocation);
    }
    assert.throws(() => assertLaunchProfile({}, [`--user-data-dir=${f.profile}`]), /profile is missing/);
    assert.throws(() => assertLaunchProfile(f.launch.environment, [`--user-data-dir=${path.join(f.root, 'foreign')}`]), /profiles differ/);
    assert.throws(
      () => assertLaunchProfile(f.launch.environment, [`--user-data-dir=${f.profile}`, '--user-data-dir', f.profile]),
      /ambiguous/
    );
    assert.throws(() =>
      bindLifecycleProfile({ ...f.launch.environment, LA_E2E_LIFECYCLE_INVOCATION: 'foreign' }, [`--user-data-dir=${f.profile}`])
    );
    assert.throws(() => spawnContainedProcess(process.execPath, [`--user-data-dir=${f.profile}`], { env: {} }), /profile is missing/);
  } finally {
    f.cleanup();
  }
});

test('retained-handle exit proof requires matching creation and kernel exit; live inaccessible/outside metadata never proves release', () => {
  const original = { pid: 123, startTimeTicks: '100', identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: '100' } };
  const exited = { ...original, metadataStatus: 'exited', exitProof: { source: 'GetProcessTimes', exitTimeTicks: '200' } };
  assert.equal(originalProcessReleased(original, exited), true);
  for (const mutation of [
    { metadataStatus: 'inspection-failed' },
    { metadataStatus: 'not-in-job' },
    { metadataStatus: 'membership-query-failed' },
    { startTimeTicks: '999' },
    { exitProof: undefined },
    { exitProof: { source: 'unknown', exitTimeTicks: '200' } },
    { exitProof: { source: 'GetProcessTimes', exitTimeTicks: '0' } },
  ]) {
    assert.equal(originalProcessReleased(original, { ...exited, ...mutation }), false);
    if (mutation.metadataStatus === undefined) {
      assert.equal(sanitizeContainedProcessDiagnostics([{ ...exited, ...mutation }], {}, 'win32').valid, false);
    }
  }
  assert.equal(sanitizeContainedProcessDiagnostics([exited], {}, 'win32').valid, true);
});

function recorderHarness(f, install) {
  const intervals = new Map();
  let timerId = 0;
  const scheduleInterval = (callback, ms) => {
    const id = ++timerId;
    intervals.set(id, { callback, ms });
    return id;
  };
  const clearScheduledInterval = (id) => intervals.delete(id);
  const disposable = () => ({ dispose() {} });
  const api = { tasks: new Proxy({}, { get: () => disposable }), commands: { registerCommand: disposable } };
  const module = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../src/test/ui/codefulTaskRecorderExtension/main.js'), 'utf8'),
    {
      module,
      require: (id) =>
        id === 'vscode'
          ? api
          : id === './vscode-lifecycle-observer'
            ? { installLifecycleObserver: install }
            : id === './lifecycleShutdownTrigger'
              ? {
                  watchLifecycleShutdownTrigger: ({ triggerPath, shutdown }) => {
                    let stopped = false;
                    const interval = scheduleInterval(() => {
                      if (stopped || !fs.existsSync(triggerPath)) return;
                      stopped = true;
                      clearScheduledInterval(interval);
                      Promise.resolve()
                        .then(shutdown)
                        .catch(() => {});
                    }, 100);
                    return {
                      dispose() {
                        stopped = true;
                        clearScheduledInterval(interval);
                      },
                    };
                  },
                }
              : require(id),
      process: {
        env: {
          ...f.launch.environment,
          LA_E2E_TRIGGER_DIR: path.join(f.root, 'triggers'),
          LA_E2E_TASK_EVENTS_JSONL: path.join(f.root, 'events.jsonl'),
        },
      },
      console: { log() {}, error() {} },
      setInterval: scheduleInterval,
      clearInterval: clearScheduledInterval,
      setTimeout,
      clearTimeout,
    },
    { filename: 'actual-codeful-recorder-main.js' }
  );
  const activation = module.exports.activate(f.context);
  const trigger = () => {
    fs.writeFileSync(path.join(f.launch.directory, 'shutdown.trigger'), '');
    const timer = [...intervals.values()].find((entry) => entry.ms === 100);
    assert.ok(timer);
    timer.callback();
  };
  return { activation, exports: module.exports, trigger, intervals };
}

function observerHarness(f, deactivate, appendFileSync, controls = {}) {
  const intervals = new Map();
  let timerId = 0;
  let taskStarted;
  const module = { exports: {} };
  const main = path.join(f.root, 'product-main.js');
  const loaded = { loaded: true, exports: { deactivate } };
  const debugEvents = new Map();
  const api = {
    tasks: {
      onDidStartTaskProcess: (callback) => {
        taskStarted = callback;
        return {
          dispose() {
            taskStarted = undefined;
          },
        };
      },
      taskExecutions: [],
    },
    debug: {
      onDidStartDebugSession: (callback) => {
        debugEvents.set('start', callback);
        return { dispose: () => debugEvents.delete('start') };
      },
      onDidTerminateDebugSession: (callback) => {
        debugEvents.set('terminate', callback);
        return { dispose: () => debugEvents.delete('terminate') };
      },
    },
    extensions: { getExtension: () => ({ activate: async () => {}, extensionPath: f.root, packageJSON: { main: 'product-main.js' } }) },
    workspace: { workspaceFolders: [{ uri: { fsPath: f.workspace } }] },
    version: 'synthetic-vscode-api',
  };
  // Local VM dependency only; never patch the process-global fs module.
  const loadedRequire = (id) => (id === 'node:fs' ? { ...fs, ...controls.fs, ...(appendFileSync ? { appendFileSync } : {}) } : require(id));
  loadedRequire.resolve = () => main;
  loadedRequire.cache = { [main]: loaded };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, 'vscode-lifecycle-observer.js'), 'utf8'),
    {
      module,
      require: loadedRequire,
      process: { env: f.launch.environment, pid: process.pid, platform: process.platform },
      setInterval: (callback) => {
        const id = ++timerId;
        intervals.set(id, callback);
        return id;
      },
      clearInterval: (id) => intervals.delete(id),
      setTimeout: controls.setTimeout ?? setTimeout,
      ...(controls.Date ? { Date: controls.Date } : {}),
    },
    { filename: 'actual-lifecycle-observer.js' }
  );
  return {
    install: () => module.exports.installLifecycleObserver(api, f.launch.environment, f.context),
    intervals,
    debugEvents,
    startTask: (pid, name = 'func: host start') =>
      taskStarted?.({ processId: pid, execution: { task: { name, scope: { uri: { fsPath: f.workspace } } } } }),
  };
}

function shutdownBudgetControl(f, { msn, releaseAt, telemetryFailure = false, primary }) {
  let now = 0;
  let productCalls = 0;
  let supplementalReads = 0;
  let telemetryFailures = 0;
  const releases = [];
  const order = [];
  const dependencyRoot = path.join(f.root, 'dependencies');
  const diagnostics = path.join(f.root, 'msn-diagnostics');
  fs.mkdirSync(dependencyRoot);
  fs.mkdirSync(diagnostics);
  if (msn) {
    Object.assign(f.launch.environment, {
      LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE: 'msn-weather-run',
      LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: dependencyRoot,
      LA_E2E_CLI_MSN_DIAGNOSTICS_DIR: diagnostics,
    });
    for (const stage of ['before-task-teardown', 'after-task-teardown']) {
      fs.writeFileSync(
        path.join(diagnostics, `${stage}.json`),
        JSON.stringify({
          schemaVersion: 1,
          stage,
          processObservationAvailable: true,
          observerPid: process.pid,
          observerIdentities: [{ pid: process.pid }],
          dependencyRoot,
          observedAt: new Date(0).toISOString(),
          dependencyCandidateAncestry: [
            { pid: 901, parentPid: 902, creationIdentity: 'synthetic-msn-birth', executable: path.join(dependencyRoot, 'func') },
          ],
        })
      );
    }
  }
  const harness = observerHarness(
    f,
    async () => {
      productCalls++;
      order.push({ event: 'product', at: now });
      if (primary) throw primary;
    },
    (file, line, ...args) => {
      const record = JSON.parse(line);
      if (record.kind === 'error' || record.kind === 'shutdown') order.push({ event: record.kind, at: now });
      if (telemetryFailure && record.operation && (supplementalReads === 2 || (primary && productCalls))) {
        telemetryFailures++;
        throw new Error('secondary diagnostic sink unavailable');
      }
      return fs.appendFileSync(file, line, ...args);
    },
    {
      // Only this VM's clock/timers/fs are replaced. Execute the complete
      // original observer and identity checks, not an extracted/rewritten loop.
      Date: class extends Date {
        static now() {
          return now;
        }
      },
      setTimeout: (callback, ms) => {
        assert.equal(ms, 50, 'Only the existing polling interval may advance the virtual clock');
        now += ms;
        callback();
      },
      fs: {
        renameSync: (from, to) => {
          fs.renameSync(from, to);
          if (!to.endsWith('.request')) return;
          const lines = fs.readFileSync(to, 'utf8').split('\n').filter(Boolean);
          const pids = lines.filter((line) => !line.startsWith('port:') && !line.startsWith('tree:')).map(Number);
          const ports = lines.filter((line) => line.startsWith('port:')).map((line) => Number(line.slice(5)));
          const trees = lines.filter((line) => line.startsWith('tree:')).map((line) => Number(line.slice(5)));
          if (ports.length) {
            assert.deepEqual(ports, [7071]);
            assert.deepEqual(pids, [901, 902], 'Supplemental population must not change the authoritative owned set');
            supplementalReads++;
            order.push({ event: `stage-${supplementalReads}`, at: now });
            if (supplementalReads === 2) now += 4_000;
          } else if (productCalls && pids.includes(801)) {
            assert.deepEqual(pids, [801]);
            releases.push(now);
          }
          fs.writeFileSync(
            `${to}.response`,
            JSON.stringify({
              observedAtUtc: new Date(now).toISOString(),
              ownershipComplete: true,
              processes: [...new Set([...pids, ...trees])].map((pid) => ({
                ...nativeRecord(pid),
                ...(pid === 801 && productCalls && now >= releaseAt
                  ? { metadataStatus: 'exited', exitProof: { source: 'GetProcessTimes', exitTimeTicks: '123456790' } }
                  : {}),
              })),
              ...(ports.length ? { requestedPorts: ports, listeners: [] } : {}),
              ...(trees.length ? { requestedTrees: trees, treeOwnershipComplete: true } : {}),
            })
          );
          fs.unlinkSync(to);
        },
      },
    }
  );
  return {
    harness,
    releases,
    order,
    snapshot: () => ({ now, productCalls, supplementalReads, telemetryFailures }),
  };
}

test('stage-2 MSN probe cannot extend the original release budget or rescue a late original identity', async () => {
  for (const msn of [false, true]) {
    const f = fixture();
    const control = shutdownBudgetControl(f, { msn, releaseAt: 12_000 });
    let observer;
    try {
      observer = await control.harness.install();
      control.harness.startTask(801);
      // Observation-only failure keeps ordinary closure non-gating; its error
      // receipt, not a new rejected promise, is the authoritative failed verdict.
      await observer.shutdown();
      await observer.shutdown();
      assert.equal(control.releases[0], 0);
      assert.equal(control.releases.at(-1), 10_000);
      assert.equal(control.releases.length, 201);
      assert.deepEqual(control.snapshot(), {
        now: msn ? 14_000 : 10_000,
        productCalls: 1,
        supplementalReads: msn ? 2 : 0,
        telemetryFailures: 0,
      });
      const rows = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      assert.ok(rows.some((row) => row.operation === 'scoped-original-process-release' && row.status === 'failure'));
      assert.ok(rows.some((row) => row.kind === 'error' && row.reason === 'deactivation-or-original-resource-release-failed'));
      assert.ok(!rows.some((row) => row.kind === 'shutdown'), 'A process exiting at 12s must not be rescued by the 4s stage-2 read');
      if (msn) {
        assert.deepEqual(control.order, [
          { event: 'stage-1', at: 0 },
          { event: 'product', at: 0 },
          { event: 'error', at: 10_000 },
          { event: 'stage-2', at: 10_000 },
        ]);
      }
    } finally {
      observer?.dispose();
      f.cleanup();
    }
  }
});

test('stage-2 telemetry failure preserves the fixed success or original identity-release failure', async () => {
  for (const releaseAt of [5_000, 12_000]) {
    const f = fixture();
    const control = shutdownBudgetControl(f, { msn: true, releaseAt, telemetryFailure: true });
    let observer;
    try {
      observer = await control.harness.install();
      control.harness.startTask(801);
      await observer.shutdown();
      const verdictAt = Math.min(releaseAt, 10_000);
      assert.equal(control.releases.at(-1), verdictAt);
      assert.equal(control.snapshot().now, verdictAt + 4_000);
      assert.equal(control.snapshot().productCalls, 1);
      assert.equal(control.snapshot().supplementalReads, 2);
      assert.ok(control.snapshot().telemetryFailures > 0, 'Secondary sink failure must actually execute');
      assert.deepEqual(control.order.slice(-2), [
        { event: releaseAt === 5_000 ? 'shutdown' : 'error', at: verdictAt },
        { event: 'stage-2', at: verdictAt },
      ]);
      const rows = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(rows.filter((row) => row.kind === 'shutdown').length, releaseAt === 5_000 ? 1 : 0);
      assert.equal(rows.filter((row) => row.kind === 'error').length, releaseAt === 5_000 ? 0 : 1);
      if (releaseAt === 5_000) {
        assert.deepEqual(
          rows.find((row) => row.kind === 'shutdown').shutdown.ownedProcesses.map(({ pid }) => pid),
          [801]
        );
      }
    } finally {
      observer?.dispose();
      f.cleanup();
    }
  }
});

test('MSN telemetry failure cannot replace the original product rejection or start stage-2 observation', async () => {
  const f = fixture();
  const primary = new assert.AssertionError({ message: 'original product shutdown assertion' });
  const control = shutdownBudgetControl(f, { msn: true, releaseAt: 12_000, telemetryFailure: true, primary });
  let observer;
  try {
    observer = await control.harness.install();
    control.harness.startTask(801);
    await assert.rejects(observer.shutdown(), (error) => error === primary);
    await assert.rejects(observer.shutdown(), (error) => error === primary);
    assert.equal(control.snapshot().now, 0);
    assert.equal(control.snapshot().productCalls, 1);
    assert.equal(control.snapshot().supplementalReads, 1);
    assert.ok(control.snapshot().telemetryFailures > 0);
    assert.deepEqual(control.releases, []);
    const rows = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(rows.some((row) => row.kind === 'error' && row.productDeactivationFailed === true));
    assert.ok(!rows.some((row) => row.kind === 'shutdown'));
  } finally {
    observer?.dispose();
    f.cleanup();
  }
});

test('MSN actual observer records hashed exact debug identity and preserves product failure when populations are missing', async () => {
  const f = fixture();
  f.launch.environment.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE = 'msn-weather-run';
  f.launch.environment.LA_E2E_CLI_MSN_LIFECYCLE_INVOCATION = 'synthetic-msn-invocation';
  const stop = scopedNativeReply(f.launch.directory, () => ({}));
  const primary = new Error('original MSN deactivation failure');
  const harness = observerHarness(f, async () => {
    throw primary;
  });
  let observer;
  try {
    observer = await harness.install();
    const session = {
      id: 'exact-msn-session-control',
      type: 'coreclr',
      workspaceFolder: { uri: { fsPath: f.workspace } },
      configuration: { __logicAppsMsnInvocation: 'synthetic-msn-invocation', secret: 'must-not-copy-configuration' },
    };
    harness.debugEvents.get('start')(session);
    harness.debugEvents.get('terminate')(session);
    await assert.rejects(observer.shutdown(), (error) => error === primary);
    const rows = fs
      .readFileSync(observer.receipt, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const events = rows.filter((row) => row.operation === 'msn-debug-stop');
    assert.deepEqual(
      events.map((row) => row.status),
      ['observer-installed', 'session-started', 'session-terminated']
    );
    assert.equal(events[1].state.selected.sha256, events[2].state.selected.sha256);
    assert.equal(events[1].state.matches, true);
    assert.equal(events[1].state.owned, true);
    assert.ok(!JSON.stringify(rows).includes(session.id));
    assert.ok(!JSON.stringify(rows).includes('must-not-copy-configuration'));
    assert.ok(
      rows.some((row) => row.status === 'sample-unavailable'),
      'Missing population is explicit, never a successful empty sample'
    );
    assert.ok(rows.some((row) => row.operation === 'original-product-deactivate' && row.status === 'failure'));
    assert.ok(!rows.some((row) => row.kind === 'shutdown'));
  } finally {
    observer?.dispose();
    assert.equal(harness.debugEvents.size, 0);
    stop();
    f.cleanup();
  }
});

function cliRecorderHarness(f, install, controls = {}) {
  const exports = {};
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, 'fixtures/lifecycle-recorder/extension.js'), 'utf8'),
    {
      exports,
      require: (id) =>
        id === 'vscode'
          ? {}
          : id === '../../vscode-lifecycle-observer'
            ? { installLifecycleObserver: install }
            : id === '../../../src/test/ui/codefulTaskRecorderExtension/lifecycleShutdownTrigger'
              ? (controls.lifecycleShutdownTrigger ??
                require(path.join(__dirname, '../src/test/ui/codefulTaskRecorderExtension/lifecycleShutdownTrigger')))
              : require(id),
      process: { env: f.launch.environment },
      console: { error() {} },
    },
    { filename: 'actual-cli-lifecycle-recorder.js' }
  );
  return exports;
}

test('original product assertion survives both observer telemetry and legacy error append failure', async () => {
  const f = fixture();
  const stop = scopedNativeReply(f.launch.directory, () => ({}));
  const primary = new assert.AssertionError({ message: 'actual product primary assertion' });
  let failLogs = false;
  const harness = observerHarness(
    f,
    async () => {
      throw primary;
    },
    (...args) => {
      if (failLogs) throw new Error('secondary append unavailable');
      return fs.appendFileSync(...args);
    }
  );
  let observer;
  try {
    observer = await harness.install();
    failLogs = true;
    await assert.rejects(observer.shutdown(), (error) => error === primary);
  } finally {
    observer?.dispose();
    await stop();
    f.cleanup();
  }
});

test('CLI recorder real reload hook awaits pending observer installation and original shutdown under its original profile', async () => {
  const f = fixture();
  const stop = scopedNativeReply(f.launch.directory, () => ({}));
  let installFinished;
  let releaseProduct;
  let productStarted;
  const started = new Promise((resolve) => {
    productStarted = resolve;
  });
  let calls = 0;
  let observer;
  let disposals = 0;
  const harness = observerHarness(f, () => {
    calls++;
    productStarted();
    return new Promise((resolve) => {
      releaseProduct = resolve;
    });
  });
  const recorder = cliRecorderHarness(f, (api, env, context) => {
    assert.equal(env.LA_E2E_CLI_USER_DATA_DIR, f.profile);
    assert.equal(context, f.context);
    return new Promise((resolve) => {
      installFinished = async () => {
        observer = await harness.install();
        resolve({
          receipt: observer.receipt,
          shutdown: observer.shutdown,
          dispose: () => {
            disposals++;
            observer.dispose();
          },
        });
      };
    });
  });
  try {
    const activated = recorder.activate(f.context);
    assert.equal(activated.then, undefined, 'VS Code must register deactivate before the asynchronous observation completes');
    assert.equal(typeof activated.getReceipt, 'function');
    let receiptResolved = false;
    const receipt = activated.getReceipt().then((value) => {
      receiptResolved = true;
      return value;
    });
    const reload = recorder.deactivate();
    const teardown = activated.shutdown();
    assert.equal(reload, teardown, 'Reload and last teardown share the same awaited hook');
    assert.equal(calls, 0);
    assert.equal(receiptResolved, false, 'Receipt access must await the original observer installation');
    await installFinished();
    assert.equal(await receipt, observer.receipt);
    await started;
    assert.equal(calls, 1);
    assert.equal(disposals, 0);
    let records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(records.filter((record) => record.kind === 'startup').length, 1);
    assert.equal(records.filter((record) => record.kind === 'shutdown').length, 0, 'Pending product export is not shutdown proof');
    releaseProduct();
    await Promise.all([reload, teardown]);
    await recorder.deactivate();
    assert.equal(calls, 1);
    assert.equal(disposals, 1);
    records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    const startup = records.find((record) => record.kind === 'startup');
    const shutdown = records.find((record) => record.kind === 'shutdown');
    assert.equal(records.filter((record) => record.kind === 'shutdown').length, 1);
    assert.equal(shutdown.extensionHostPid, startup.extensionHostPid);
    assert.deepEqual(shutdown.nativeIdentity, startup.nativeIdentity);
    assert.ok(shutdown.shutdown.observedAt >= startup.observedAt);
  } finally {
    observer?.dispose();
    stop();
    f.cleanup();
  }
});

test('generic lifecycle teardown proves the current host without deadlocking a blocked sibling host', async () => {
  const f = fixture();
  const {
    finalizeLifecycleBoundary,
    readLifecycleBoundaryRecords,
    summarizeLifecycleShutdownCoverage,
  } = require('../out/test/e2e/lifecycleShutdown');
  const createRecorder = (pid, startTimeTicks, controls) => {
    const receipt = path.join(f.launch.directory, `${pid}.observer.jsonl`);
    const nativeIdentity = {
      processes: [
        {
          pid,
          startTimeTicks,
          identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks },
        },
      ],
    };
    fs.writeFileSync(
      receipt,
      `${JSON.stringify({
        kind: 'startup',
        extensionHostPid: pid,
        nativeIdentity,
      })}\n`
    );
    let shutdowns = 0;
    const recorder = cliRecorderHarness(
      f,
      async () => ({
        receipt,
        shutdown: async () => {
          shutdowns++;
          fs.appendFileSync(
            receipt,
            `${JSON.stringify({
              kind: 'shutdown',
              extensionHostPid: pid,
              nativeIdentity,
            })}\n`
          );
        },
        dispose() {},
      }),
      controls
    );
    return {
      api: recorder.activate(f.context),
      get shutdowns() {
        return shutdowns;
      },
    };
  };
  const current = createRecorder(101, 'current-filetime');
  const sibling = createRecorder(202, 'sibling-filetime', {
    // Replays the ADO condition: the secondary extension host is unresponsive
    // while Mocha teardown runs, so it cannot poll the shared trigger yet.
    lifecycleShutdownTrigger: {
      watchLifecycleShutdownTrigger: () => ({ dispose() {} }),
    },
  });
  try {
    assert.deepEqual(await finalizeLifecycleBoundary(f.launch.directory, current.api), {
      targetHostKeys: ['101:current-filetime'],
      terminalHostKeys: ['101:current-filetime'],
    });
    assert.equal(current.shutdowns, 1, 'Generic teardown must directly shut down the current recorder host');
    assert.equal(sibling.shutdowns, 0, 'Mocha teardown must not deadlock waiting for an unresponsive sibling host');
    assert.ok(fs.existsSync(path.join(f.launch.directory, 'shutdown.trigger')), 'The broadcast must remain for sibling teardown');
    await sibling.api.shutdown();
    assert.equal(sibling.shutdowns, 1, 'VS Code host termination must invoke the sibling recorder shutdown');
    assert.deepEqual(summarizeLifecycleShutdownCoverage(readLifecycleBoundaryRecords(f.launch.directory)), {
      startedHostKeys: ['101:current-filetime', '202:sibling-filetime'],
      terminalHostKeys: ['101:current-filetime', '202:sibling-filetime'],
      pendingHostKeys: [],
    });
  } finally {
    await Promise.allSettled([current.api.shutdown(), sibling.api.shutdown()]);
    f.cleanup();
  }
});

test('CLI recorder installation and original product failures reject real teardown without retrying or manufacturing proof', async () => {
  for (const failure of ['installation', 'product']) {
    const f = fixture();
    let calls = 0;
    let disposals = 0;
    const recorder = cliRecorderHarness(f, async () => {
      if (failure === 'installation') throw new Error('observer unavailable');
      return {
        shutdown: async () => {
          calls++;
          throw new Error('original product failed');
        },
        dispose: () => {
          disposals++;
        },
      };
    });
    try {
      recorder.activate(f.context);
      const shutdown = recorder.deactivate();
      assert.equal(shutdown, recorder.deactivate());
      await assert.rejects(shutdown, failure === 'installation' ? /observer unavailable/ : /original product failed/);
      await assert.rejects(recorder.deactivate());
      assert.equal(calls, failure === 'installation' ? 0 : 1);
      assert.equal(disposals, failure === 'installation' ? 0 : 1);
    } finally {
      f.cleanup();
    }
  }
});

test('actual observer with admitted current host never verifies historical/foreign HTTP 200 startup', async () => {
  const f = fixture();
  const endpoint = await server200();
  const stop = scopedNativeReply(f.launch.directory, () => ({}));
  try {
    const historical = path.join(f.profile, 'logs', 'old-session', 'window1', 'exthost', 'output_logging_old');
    fs.mkdirSync(historical, { recursive: true });
    fs.writeFileSync(
      path.join(historical, '1-Azure Logic Apps (Standard).log'),
      productLog(path.join(f.root, 'old-project'), endpoint.port, 800)
    );
    const harness = observerHarness(f, async () => {});
    const observer = await harness.install();
    const poll = [...harness.intervals.values()][0];
    await poll();
    let records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(records.some((record) => record.kind === 'startup' && record.domain === 'extension-host' && record.verified));
    assert.ok(records.some((record) => record.kind === 'startup-error' && /log binding unavailable/.test(record.reason)));
    assert.ok(!records.some((record) => record.domain === 'design-time' && record.verified));
    fs.writeFileSync(f.log, productLog(f.workspace, endpoint.port, 801));
    await poll();
    records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(!records.some((record) => record.domain === 'design-time' && record.verified));
    assert.equal(endpoint.requests(), 0, 'Current native extension-host PID is not current runtime listener proof');
    observer.dispose();
  } finally {
    stop();
    await endpoint.close();
    f.cleanup();
  }
});

test('actual observer treats transient runtime startup failures as samples and ends one gate after success', async () => {
  const f = fixture();
  const endpoint = await server200();
  let runtimeReady = false;
  const stop = scopedNativeReply(f.launch.directory, (_ids, ports) =>
    runtimeReady
      ? {
          listeners: ports.map((port) => ({
            port,
            pid: 802,
            matchedRoot: 801,
            ancestry: [nativeRecord(802), nativeRecord(801)],
          })),
        }
      : {}
  );
  try {
    fs.writeFileSync(f.log, productLog(f.workspace, endpoint.port, 801));
    const harness = observerHarness(f, async () => {});
    const observer = await harness.install();
    const poll = [...harness.intervals.values()][0];
    await poll();
    runtimeReady = true;
    await poll();
    const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    const startupOperations = records.filter((record) => record.operation === 'subsequent-runtime-startup');
    assert.deepEqual(
      startupOperations.map((record) => record.status),
      ['start', 'sample', 'end']
    );
    assert.equal(startupOperations[0].operationId, startupOperations[1].parentOperation);
    assert.equal(startupOperations[0].operationId, startupOperations[2].operationId);
    assert.equal(
      startupOperations.some((record) => record.status === 'failure'),
      false
    );
    assert.ok(records.some((record) => record.kind === 'startup' && record.domain === 'design-time' && record.verified));
    observer.dispose();
  } finally {
    stop();
    await endpoint.close();
    f.cleanup();
  }
});

test('missing real product logger never becomes empty-resource proof, even after actual deactivation', async () => {
  const f = fixture();
  const stop = scopedNativeReply(f.launch.directory, () => ({}));
  let deactivations = 0;
  try {
    fs.unlinkSync(f.log);
    const harness = observerHarness(f, async () => {
      deactivations++;
    });
    const observer = await harness.install();
    await [...harness.intervals.values()][0]();
    await observer.shutdown();
    await observer.shutdown();
    const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(deactivations, 1);
    assert.ok(
      records.some((record) => record.kind === 'error' && /Original native Logic Apps logger receipt unavailable/.test(record.reason))
    );
    assert.equal(records.filter((record) => record.kind === 'shutdown').length, 0);
    observer.dispose();
  } finally {
    stop();
    f.cleanup();
  }
});

test('actual observer never verifies startup after native host identity admission fails', async () => {
  const f = fixture();
  let deactivations = 0;
  const stop = scopedNativeReply(f.launch.directory, (ids) => ({
    processes: ids.map((pid) => ({ pid, metadataStatus: 'inspection-failed' })),
  }));
  try {
    const harness = observerHarness(f, async () => {
      deactivations++;
    });
    const observer = await harness.install();
    await [...harness.intervals.values()][0]();
    const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(records.some((record) => record.kind === 'error' && /native-startup-observation-failed/.test(record.reason)));
    assert.ok(!records.some((record) => record.kind === 'startup' && record.verified));
    await observer.shutdown();
    assert.equal(deactivations, 1, 'Observation unavailability must not skip actual product deactivation');
    observer.dispose();
  } finally {
    stop();
    f.cleanup();
  }
});

test('actual observer serializes concurrent and repeated shutdown into one original product call, including observation failure', async () => {
  for (const captureFailure of [false, true]) {
    const f = fixture();
    const stop = scopedNativeReply(f.launch.directory, () => ({}));
    let calls = 0;
    let release;
    let shutdownStarted;
    const started = new Promise((resolve) => {
      shutdownStarted = resolve;
    });
    const harness = observerHarness(f, () => {
      calls++;
      shutdownStarted();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    try {
      const observer = await harness.install();
      if (captureFailure) fs.writeFileSync(path.join(f.host, 'exthost.log'), 'current host metadata unavailable');
      const first = observer.shutdown();
      const second = observer.shutdown();
      await started;
      assert.equal(calls, 1);
      release();
      await Promise.all([first, second]);
      await observer.shutdown();
      assert.equal(calls, 1);
      const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(records.filter((record) => record.kind === 'shutdown').length, captureFailure ? 0 : 1);
      if (captureFailure) assert.ok(records.some((record) => record.kind === 'error'));
      observer.dispose();
    } finally {
      stop();
      f.cleanup();
    }
  }
});

test(
  'actual observer retains exact setup-wrapper lineage and awaits natural exit before shutdown proof',
  { skip: process.platform !== 'win32' },
  async () => {
    const f = fixture();
    const extensionRoot = path.join(f.root, 'extensions');
    const probeScript = path.join(
      extensionRoot,
      'ms-azuretools.vscode-azurelogicapps-1.0.0',
      'assets',
      'scripts',
      'get-child-processes.ps1'
    );
    fs.mkdirSync(path.dirname(probeScript), { recursive: true });
    fs.writeFileSync(probeScript, '# synthetic path identity only');
    const systemRoot = process.env.SystemRoot || path.join(f.root, 'Windows');
    Object.assign(f.launch.environment, {
      LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot,
      LA_E2E_RUNTIME_DEPS_ROOT: path.join(f.root, 'runtime-dependencies'),
      SystemRoot: systemRoot,
    });
    const wrapper = {
      ...nativeRecord(810, '123456790'),
      parentPid: process.pid,
      executablePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      commandSummary: {
        sha256: '8'.repeat(64),
        argumentCount: 9,
        safeMarkers: [],
        scriptOrModuleBasenames: ['get-child-processes.ps1'],
        argv0Path: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        payloadPaths: [probeScript],
      },
    };
    const consoleHost = {
      ...nativeRecord(811, '123456791'),
      parentPid: process.pid,
      executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
      commandSummary: {
        sha256: '9'.repeat(64),
        argumentCount: 2,
        safeMarkers: [],
        scriptOrModuleBasenames: ['conhost.exe'],
        argv0Path: path.join(systemRoot, 'System32', 'conhost.exe'),
        payloadPaths: [],
      },
    };
    const originals = new Map([wrapper, consoleHost].map((record) => [record.pid, record]));
    let releaseReads = 0;
    const stop = scopedNativeReply(f.launch.directory, (ids, _ports, trees) => {
      if (trees.length) {
        return {
          processes: [nativeRecord(process.pid), wrapper, consoleHost],
        };
      }
      if (ids.some((pid) => originals.has(pid))) {
        releaseReads++;
        return {
          processes: ids.map((pid) => {
            const original = originals.get(pid);
            return {
              ...original,
              metadataStatus: 'exited',
              exitProof: { source: 'GetProcessTimes', exitTimeTicks: String(BigInt(original.startTimeTicks) + 1n) },
            };
          }),
        };
      }
      return {};
    });
    let observer;
    try {
      const harness = observerHarness(f, async () => {});
      observer = await harness.install();
      await observer.shutdown();
      const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      const shutdown = records.find((record) => record.kind === 'shutdown');
      assert.ok(shutdown, JSON.stringify(records));
      assert.equal(releaseReads, 1);
      assert.deepEqual(
        shutdown.resources.wrapperRecords.map(({ pid, parentPid, executablePath, commandSha256, role }) => ({
          pid,
          parentPid,
          executablePath,
          commandSha256,
          role,
        })),
        [
          {
            pid: wrapper.pid,
            parentPid: process.pid,
            executablePath: wrapper.executablePath,
            commandSha256: wrapper.commandSummary.sha256,
            role: 'logicapps-child-process-probe',
          },
          {
            pid: consoleHost.pid,
            parentPid: process.pid,
            executablePath: consoleHost.executablePath,
            commandSha256: consoleHost.commandSummary.sha256,
            role: 'console-host-for-logicapps-child-process-probe',
          },
        ]
      );
      assert.ok(shutdown.resources.wrapperRelease.processes.every((record) => record.metadataStatus === 'exited'));
    } finally {
      observer?.dispose();
      stop();
      f.cleanup();
    }
  }
);

test(
  'actual observer fails immediately when VBCSCompiler reaches final pre-deactivation lineage',
  { skip: process.platform !== 'win32' },
  async () => {
    const f = fixture();
    const runtimeRoot = path.join(f.root, 'runtime-dependencies');
    const systemRoot = process.env.SystemRoot || path.join(f.root, 'Windows');
    Object.assign(f.launch.environment, { LA_E2E_RUNTIME_DEPS_ROOT: runtimeRoot, SystemRoot: systemRoot });
    const executablePath = path.join(runtimeRoot, 'DotNetSDK', 'sdk', '10.0.100', 'Roslyn', 'bincore', 'VBCSCompiler.exe');
    const compiler = {
      ...nativeRecord(812, '123456790'),
      parentPid: process.pid,
      executablePath,
      commandSummary: {
        sha256: '7'.repeat(64),
        argumentCount: 2,
        safeMarkers: [],
        scriptOrModuleBasenames: ['VBCSCompiler.exe'],
        argv0Path: executablePath,
        payloadPaths: [],
      },
    };
    const compilerConsole = {
      ...nativeRecord(813, '123456791'),
      parentPid: compiler.pid,
      executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
      commandSummary: {
        sha256: '6'.repeat(64),
        argumentCount: 2,
        safeMarkers: [],
        scriptOrModuleBasenames: ['conhost.exe'],
        argv0Path: path.join(systemRoot, 'System32', 'conhost.exe'),
        payloadPaths: [],
      },
    };
    let compilerReleaseReads = 0;
    const stop = scopedNativeReply(f.launch.directory, (ids, _ports, trees) => {
      if (trees.length) return { processes: [nativeRecord(process.pid), compiler, compilerConsole] };
      if (ids.includes(compiler.pid) || ids.includes(compilerConsole.pid)) compilerReleaseReads++;
      return {};
    });
    let observer;
    let productCalls = 0;
    try {
      const harness = observerHarness(f, async () => {
        productCalls++;
      });
      observer = await harness.install();
      await observer.shutdown();
      const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(productCalls, 1);
      assert.equal(compilerReleaseReads, 0);
      assert.equal(
        records.some((record) => record.kind === 'shutdown'),
        false
      );
      assert.match(records.find((record) => record.kind === 'error')?.reason || '', /Compiler isolation failed: VBCSCompiler\/conhost/);
    } finally {
      observer?.dispose();
      stop();
      f.cleanup();
    }
  }
);

test(
  'actual observer fails before deactivation acceptance when an installer candidate appears',
  { skip: process.platform !== 'win32' },
  async () => {
    const f = fixture();
    const systemRoot = process.env.SystemRoot;
    Object.assign(f.launch.environment, { SystemRoot: systemRoot });
    const parent = {
      ...nativeRecord(820, '123456790'),
      parentPid: process.pid,
      executablePath: path.join(systemRoot, 'System32', 'cmd.exe'),
    };
    const installer = {
      ...nativeRecord(821, '123456791'),
      parentPid: parent.pid,
      executablePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      commandSummary: {
        sha256: '5'.repeat(64),
        argumentCount: 8,
        safeMarkers: [],
        scriptOrModuleBasenames: [],
        payloadPaths: [],
        argv0Path: '',
        powerShellShape: {
          mode: 'command',
          noProfile: true,
          nonInteractive: true,
          noExit: false,
          executionPolicyState: 'bypass',
          forbiddenMode: false,
          installerScript: 'dotnet-install',
        },
      },
    };
    const consoleHost = {
      ...nativeRecord(822, '123456792'),
      parentPid: parent.pid,
      executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
      commandSummary: {
        sha256: '4'.repeat(64),
        argumentCount: 2,
        safeMarkers: [],
        scriptOrModuleBasenames: ['conhost.exe'],
        payloadPaths: [],
        argv0Path: '',
      },
    };
    let wrapperReleaseReads = 0;
    const stop = scopedNativeReply(f.launch.directory, (ids, _ports, trees) => {
      if (trees.length) return { processes: [nativeRecord(process.pid), parent, installer, consoleHost] };
      if (ids.includes(installer.pid) || ids.includes(consoleHost.pid)) wrapperReleaseReads++;
      return {};
    });
    let observer;
    try {
      observer = await observerHarness(f, async () => {}).install();
      await observer.shutdown();
      const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(wrapperReleaseReads, 0, 'Installer candidates must never enter natural wrapper-release acceptance');
      assert.equal(
        records.some((record) => record.kind === 'shutdown'),
        false
      );
      assert.match(
        records.find((record) => record.kind === 'error')?.reason || '',
        /Dependency bootstrap\/isolation failed: a \.NET installer wrapper launched/
      );
    } finally {
      observer?.dispose();
      stop();
      f.cleanup();
    }
  }
);

test('scoped tree observer retries an incomplete native snapshot and accepts only the complete replacement', async () => {
  const f = fixture();
  let treeRequests = 0;
  const stop = scopedNativeReply(f.launch.directory, (_ids, _ports, trees) => {
    if (trees.length) {
      treeRequests++;
      if (treeRequests === 1) {
        return {
          treeOwnershipComplete: false,
          treeCompleteness: 'unknown',
          treeOrphans: [{ pid: 999, parentPid: 998, state: 'unknown', reason: 'historical-parent-query-unavailable' }],
        };
      }
    }
    return {};
  });
  try {
    const observation = await observeProcessTree(f.launch.directory, process.pid);
    assert.equal(treeRequests, 2);
    assert.equal(observation.treeOwnershipComplete, true);
    fs.rmSync(observation.receipt, { force: true });
  } finally {
    stop();
    f.cleanup();
  }
});

test('forced tree stabilization budget covers the native startup window while background polling remains bounded', () => {
  const observerSource = fs.readFileSync(path.join(__dirname, 'vscode-lifecycle-observer.js'), 'utf8');
  const nativeSource = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  const nativeWindow = Number(nativeSource.match(/#define STARTUP_IDENTITY_WINDOW_POLLS (\d+)/)?.[1]);
  const nativeObservationLoop = nativeSource.slice(
    nativeSource.indexOf('static int wait_for_root'),
    nativeSource.indexOf('static int wait_for_natural_descendant_exit')
  );
  assert.equal(nativeWindow, nativeStartupIdentityWindowPolls);
  assert.ok(nativeObservationLoop.includes('observe_owned_tree();'));
  assert.ok(nativeObservationLoop.includes('sleep_milliseconds(100);'));
  assert.equal(nativeOwnedTreeObservationIntervalMs, 100);
  assert.equal(backgroundProcessTreeIncompleteRetryTimeoutMs, 500);
  assert.equal(forcedProcessTreeIncompleteRetryMarginMs, 500);
  assert.equal(
    forcedProcessTreeIncompleteRetryTimeoutMs,
    nativeStartupIdentityWindowPolls * nativeOwnedTreeObservationIntervalMs + forcedProcessTreeIncompleteRetryMarginMs
  );
  assert.equal(forcedProcessTreeIncompleteRetryTimeoutMs, 2500);
  assert.ok(
    observerSource.includes('force ? { incompleteTreeStabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs } : undefined')
  );
});

test('requested-root relation model ignores proven siblings but rejects incomplete and ambiguous requested ancestry', () => {
  const nativeSource = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  assert.ok(nativeSource.includes('static int relation_to_requested_root('));
  assert.ok(nativeSource.includes('if (current < 0 || ambiguous) return -1;'));
  assert.ok(nativeSource.includes('if (relation == 0) continue;'));
  assert.match(nativeSource, /if \(!candidate->captured\) \{\s+if \(candidate->state != 'Z' && !exited\(candidate\)\) tree_complete = 0;/);
  assert.match(nativeSource, /if \(relation < 0\) \{\s+tree_complete = 0;/);

  const ownerPid = 1;
  const relationToRequestedRoot = (records, startIndex, rootIndex) => {
    const visited = new Set();
    let current = startIndex;
    while (current >= 0 && visited.size < 256) {
      if (visited.has(current)) return -1;
      visited.add(current);
      if (current === rootIndex) return 1;
      const node = records[current];
      if (node.parentPid === ownerPid) return 0;
      const parents = records
        .map((candidate, index) => ({ candidate, index }))
        .filter(({ candidate }) => candidate.pid === node.parentPid && candidate.started <= node.started);
      if (parents.length !== 1) return -1;
      current = parents[0].index;
    }
    return -1;
  };
  const candidateStatus = (records, startIndex, rootIndex) => {
    const relation = relationToRequestedRoot(records, startIndex, rootIndex);
    if (relation === 0) return 'outside';
    if (relation < 0 || !records[startIndex].captured) return 'incomplete';
    return 'inside';
  };

  const lateSibling = [
    { pid: 10, parentPid: ownerPid, started: 100, captured: true },
    { pid: 20, parentPid: ownerPid, started: 110, captured: false },
    { pid: 21, parentPid: 20, started: 120, captured: false },
  ];
  assert.equal(candidateStatus(lateSibling, 2, 0), 'outside');

  const incompleteRequested = [
    { pid: 10, parentPid: ownerPid, started: 100, captured: true },
    { pid: 11, parentPid: 10, started: 120, captured: false },
  ];
  assert.equal(candidateStatus(incompleteRequested, 1, 0), 'incomplete');

  const ambiguousHistoricalParent = [
    { pid: 10, parentPid: ownerPid, started: 100, captured: true },
    { pid: 11, parentPid: 10, started: 110, captured: true },
    { pid: 11, parentPid: ownerPid, started: 115, captured: true },
    { pid: 12, parentPid: 11, started: 120, captured: true },
  ];
  assert.equal(candidateStatus(ambiguousHistoricalParent, 3, 0), 'incomplete');
});

test('extended tree stabilization admits only the complete late sibling or descendant replacement', async () => {
  const f = fixture();
  const responders = [];
  const run = async (finalProcesses) => {
    let attempts = 0;
    const stop = scopedNativeReply(f.launch.directory, (_ids, _ports, trees) => {
      if (!trees.length) return {};
      attempts++;
      return attempts < 4 ? { treeOwnershipComplete: false } : { processes: finalProcesses };
    });
    responders.push(stop);
    try {
      const observation = await observeProcessTree(f.launch.directory, process.pid, process.platform, {
        incompleteTreeStabilizationTimeoutMs: 500,
      });
      assert.equal(attempts, 4);
      fs.rmSync(observation.receipt, { force: true });
      return observation;
    } finally {
      stop();
    }
  };
  try {
    const sibling = nativeRecord(802);
    const siblingObservation = await run([nativeRecord(process.pid)]);
    assert.deepEqual(
      siblingObservation.processes.map(({ pid }) => pid),
      [process.pid],
      'A stabilized sibling outside the requested tree must not enter its lineage'
    );
    assert.equal(
      siblingObservation.processes.some(({ pid }) => pid === sibling.pid),
      false
    );

    const descendant = { ...nativeRecord(802), parentPid: process.pid };
    const descendantObservation = await run([nativeRecord(process.pid), descendant]);
    assert.ok(descendantObservation.processes.some(({ pid }) => pid === descendant.pid));
  } finally {
    for (const stop of responders) stop();
    f.cleanup();
  }
});

test('process-tree observation retries only incomplete ancestry and preserves permanent or structural failures', async () => {
  const f = fixture();
  const stops = [];
  try {
    let incompleteRequests = 0;
    stops.push(
      scopedNativeReply(f.launch.directory, (_ids, _ports, trees) => {
        if (trees.length) incompleteRequests++;
        return trees.length ? { treeOwnershipComplete: false } : {};
      })
    );
    await assert.rejects(
      observeProcessTree(f.launch.directory, process.pid, process.platform, {
        incompleteTreeStabilizationTimeoutMs: 250,
      }),
      /Native process-tree ancestry is incomplete/
    );
    assert.ok(incompleteRequests > 1, 'Permanent incomplete ancestry must consume only its bounded retry budget');
    stops.pop()();

    for (const { records, error } of [
      {
        records: [nativeRecord(process.pid), { ...nativeRecord(802), parentPid: 802 }],
        error: /Native process-tree ancestry cycle/,
      },
      {
        records: [
          nativeRecord(process.pid, '1'),
          { ...nativeRecord(801, '100'), parentPid: process.pid },
          { ...nativeRecord(801, '101'), parentPid: process.pid },
          { ...nativeRecord(802, '150'), parentPid: 801 },
        ],
        error: /Native historical parent identity is ambiguous/,
      },
    ]) {
      let requests = 0;
      const stop = scopedNativeReply(f.launch.directory, (_ids, _ports, trees) => {
        if (trees.length) requests++;
        return trees.length ? { processes: records } : {};
      });
      stops.push(stop);
      await assert.rejects(
        observeProcessTree(f.launch.directory, process.pid, process.platform, {
          incompleteTreeStabilizationTimeoutMs: 500,
        }),
        error
      );
      assert.equal(requests, 1, 'Structural ancestry failures must not be retried');
      stops.pop()();
    }
  } finally {
    for (const stop of stops) stop();
    f.cleanup();
  }
});

test('Linux scoped tree refuses globally incomplete native inventory even when the requested subtree claims completeness', async () => {
  const f = fixture();
  let requests = 0;
  const linuxRecord = {
    pid: process.pid,
    parentPid: 1,
    startTimeTicks: '123456789',
    identity: {
      platform: 'linux',
      kind: 'linux-proc-start',
      startTimeTicks: '123456789',
      bootId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      clockTicksPerSecond: 100,
    },
    metadataStatus: 'captured',
    executablePath: '/usr/bin/node',
    commandSummary: {
      sha256: 'a'.repeat(64),
      hashEncoding: 'linux-proc-cmdline-nul-bytes',
      argv0Path: '',
    },
  };
  const stop = scopedNativeReply(f.launch.directory, (_ids, _ports, trees) => {
    if (trees.length) requests++;
    return trees.length
      ? {
          ownershipComplete: false,
          treeOwnershipComplete: true,
          processes: [linuxRecord],
        }
      : {};
  });
  try {
    await assert.rejects(observeProcessTree(f.launch.directory, process.pid, 'linux'), /globally incomplete/);
    assert.equal(requests, 1, 'Global ownership failure must not be retried');
  } finally {
    stop();
    f.cleanup();
  }
});

test('Linux containment source fails tree completeness on global overflow, traversal, and query failures', () => {
  const source = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  assert.ok(source.includes('int tree_complete = !invalid && !ownership_failed;'));
  assert.ok(source.includes('if (original_count == 16384) { ownership_failed = 1; return; }'));
  assert.ok(source.includes('if (depth > 256) { ownership_failed = 1; return; }'));
  assert.ok(source.includes('getenv("LA_E2E_STAGED_DOTNET_INVENTORY_SHA256")'));
  assert.ok(source.includes('valid_sha256(inventory_sha256) && valid_sha256(receipt_sha256)'));
  assert.ok(source.includes('\\"stagedDotnetAdmission\\"'));
  assert.ok(source.includes('\\"activeContainedProcessParents\\"'));
  assert.ok(source.includes('\\"historicalRecord\\":true,\\"exitProof\\":{\\"source\\":\\"pidfd-readable\\"}'));
  assert.ok(source.includes('indexed_parent_before((pid_t)child.parent, child.started, heads, next)'));
  assert.ok(source.includes('candidate->started >= originals[parent_index].started'));
  assert.ok(!source.includes('admittedExtensionHosts'));
  assert.ok(!source.includes('extension_host_script'));
  assert.ok(source.includes('if (count < 0) { ownership_failed = 1; return; }'));
  assert.ok(source.includes('if (tree_count == TREE_RESPONSE_CAPACITY) { tree_complete = 0; break; }'));
});

test('Linux final survivor parent sanitizer requires exact pidfd-pinned historical identity', () => {
  const root = '/tmp/logicapps-extensions';
  const parent = {
    pid: 703,
    parentPid: 700,
    startTimeTicks: '703',
    identity: {
      platform: 'linux',
      kind: 'linux-proc-start',
      startTimeTicks: '703',
      bootId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      clockTicksPerSecond: 100,
    },
    metadataStatus: 'captured',
    executablePath: `${root}/extensionHost`,
    commandSummary: {
      argumentCount: 1,
      safeMarkers: [],
      scriptOrModuleBasenames: [],
      installerScript: 'none',
      argv0Path: `${root}/extensionHost`,
      sha256: 'a'.repeat(64),
      hashEncoding: 'linux-proc-cmdline-nul-bytes',
      payloadPaths: [`${root}/extensionHost`],
    },
    historicalRecord: true,
    exitProof: { source: 'pidfd-readable' },
  };
  const relation = { pid: 705, parent, ambiguous: false };
  const valid = sanitizeContainedProcessParents([relation], { LA_E2E_CLI_EXTENSIONS_DIR: root }, 'linux');
  assert.equal(valid.valid, true);
  assert.equal(valid.relations[0].parent.exitProof.source, 'pidfd-readable');
  for (const changed of [
    { ...relation, parent: { ...parent, historicalRecord: false } },
    { ...relation, parent: { ...parent, exitProof: { source: 'GetProcessTimes' } } },
    {
      ...relation,
      parent: {
        ...parent,
        identity: { ...parent.identity, startTimeTicks: '999' },
      },
    },
  ]) {
    assert.equal(sanitizeContainedProcessParents([changed], { LA_E2E_CLI_EXTENSIONS_DIR: root }, 'linux').valid, false);
  }
});

test('Linux process refresh preserves the prior captured identity when the parent exits during inspection', () => {
  const source = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  const capture = source.slice(source.indexOf('static void capture_process'), source.indexOf('static process_diagnostic *retained'));
  assert.ok(capture.includes('process_diagnostic candidate = *record;'));
  assert.ok(capture.includes('candidate.captured = 0;'));
  assert.ok(capture.includes('if (exited(record) || !admitted_ancestry(record->pid)) return;'));
  assert.ok(capture.includes('candidate.captured = 1;'));
  assert.ok(capture.includes('*record = candidate;'));
  assert.ok(capture.indexOf('if (exited(record) || !admitted_ancestry(record->pid)) return;') < capture.indexOf('int identity_matches ='));
  assert.ok(capture.indexOf('*record = candidate;') > capture.indexOf('strcmp(executable_after, candidate.executable) == 0'));
});

test('Linux startup window handles delayed fork-exec identities and locks stable identities', () => {
  const source = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  const capture = source.slice(source.indexOf('static void capture_process'), source.indexOf('static process_diagnostic *retained'));
  assert.ok(source.includes('int provisional;'));
  assert.ok(source.includes('int startup_transition_used;'));
  assert.ok(source.includes('int startup_window_remaining;'));
  assert.ok(source.includes('#define STARTUP_IDENTITY_WINDOW_POLLS 20'));
  assert.ok(capture.includes('else if (!record->provisional)'));
  assert.ok(capture.includes('identity_matches && record->startup_window_remaining == 0'));
  assert.ok(capture.includes('executable_matches && record->startup_window_remaining > 0'));
  assert.ok(capture.includes('!executable_matches && !record->startup_transition_used && record->startup_window_remaining > 0'));
  assert.ok(capture.includes('if (record->identity_changed) return;'));
  assert.ok(!source.includes('launched_root_pid'));
  assert.ok(!source.includes('self_executable'));
  assert.ok(source.includes('\\"metadataStatus\\":\\"identity-provisional\\"'));
  assert.ok(source.includes('\\"metadataStatus\\":\\"identity-changed\\"'));

  const observe = (state, sample) => {
    if (!state || state.pid !== sample.pid || state.started !== sample.started) {
      state = { pid: sample.pid, started: sample.started, captured: false, provisional: false, transitionUsed: false, window: 0 };
    }
    if (state.identityChanged) return state;
    if (state.provisional && state.window > 0) state.window--;
    const sameExecutable = state.executable === sample.executable;
    const sameCommand = state.command === sample.command;
    const same = sameExecutable && sameCommand;
    if (state.captured) return same ? state : { ...state, captured: false, identityChanged: true };
    if (!state.provisional) return { ...state, ...sample, provisional: true, transitionUsed: false, window: 20 };
    if (same && state.window === 0) return { ...state, captured: true, provisional: false };
    if (same) return { ...state, ...sample, provisional: true };
    if (sameExecutable && state.window > 0) return { ...state, ...sample, provisional: true };
    if (!sameExecutable && !state.transitionUsed && state.window > 0) {
      return { ...state, ...sample, provisional: true, transitionUsed: true };
    }
    return { ...state, provisional: false, identityChanged: true };
  };
  const sample = (executable, command, pid = 201, started = '12345') => ({ pid, started, executable, command });

  let stable = observe(undefined, sample('/bin/stable', 'a'));
  assert.equal(stable.provisional, true);
  stable = observe(stable, sample('/bin/stable', 'a'));
  assert.equal(stable.captured, false, 'A pre-transition identity cannot authorize lineage while the startup window remains');
  while (!stable.captured) stable = observe(stable, sample('/bin/stable', 'a'));
  assert.equal(stable.window, 0, 'A stable no-exec process locks only when the startup window closes');

  let delayedExec = observe(undefined, sample('/native/host', 'host', 202, '22345'));
  delayedExec = observe(delayedExec, sample('/native/host', 'host', 202, '22345'));
  assert.equal(delayedExec.captured, false, 'Repeated pre-exec host observations remain provisional');
  delayedExec = observe(delayedExec, sample('/bin/child', 'child', 202, '22345'));
  assert.equal(delayedExec.provisional, true);
  delayedExec = observe(delayedExec, sample('/bin/child', 'child', 202, '22345'));
  assert.equal(delayedExec.captured, false, 'The replacement image remains provisional until the bounded window closes');
  while (!delayedExec.captured) delayedExec = observe(delayedExec, sample('/bin/child', 'child', 202, '22345'));
  assert.equal(delayedExec.captured, true, 'The stable replacement image locks only after the bounded startup window closes');

  let previewExtensionHost = observe(undefined, sample('/bin/code', 'extension-host'));
  previewExtensionHost = observe(previewExtensionHost, sample('/bin/code', 'extension-host: loading'));
  previewExtensionHost = observe(previewExtensionHost, sample('/bin/code', 'extension-host: agent preview'));
  assert.equal(
    previewExtensionHost.identityChanged,
    undefined,
    'Bounded same-image extension-host title changes must remain provisional rather than becoming an identity change'
  );
  assert.equal(previewExtensionHost.transitionUsed, false, 'Command-only startup changes must not consume the one executable transition');
  while (!previewExtensionHost.captured) {
    previewExtensionHost = observe(previewExtensionHost, sample('/bin/code', 'extension-host: agent preview'));
  }
  assert.equal(previewExtensionHost.captured, true, 'The final exact extension-host command must stabilize before admission');

  let repeatedExec = observe(undefined, sample('/native/host', 'host'));
  repeatedExec = observe(repeatedExec, sample('/bin/first', 'first'));
  repeatedExec = observe(repeatedExec, sample('/bin/second', 'second'));
  assert.equal(repeatedExec.identityChanged, true, 'A second pre-capture exec is rejected');

  const exitBeforeStable = observe(undefined, sample('/bin/short', 'short'));
  assert.equal(exitBeforeStable.captured, false, 'Exit before a second stable observation remains unavailable');

  const reused = observe(exitBeforeStable, sample('/bin/reused', 'reused', 201, '99999'));
  assert.equal(reused.provisional, true);
  assert.equal(reused.started, '99999');
  assert.equal(reused.transitionUsed, false, 'PID reuse starts a new provisional identity');

  const postWindowChange = observe(stable, sample('/bin/changed', 'changed'));
  assert.equal(postWindowChange.identityChanged, true, 'A post-window transition is rejected');
  const postWindowCommandChange = observe(stable, sample('/bin/stable', 'retitled'));
  assert.equal(postWindowCommandChange.identityChanged, true, 'A post-window command-only transition is also rejected');
});

test('provisional and identity-changed survivors remain explicit but cannot become captured identities', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-changed-receipt-'));
  try {
    for (const metadataStatus of ['identity-provisional', 'identity-changed']) {
      const receiptPath = path.join(root, `${metadataStatus}.json`);
      fs.writeFileSync(
        receiptPath,
        JSON.stringify({
          schemaVersion: 1,
          mechanism: process.platform === 'win32' ? 'windows-job-object' : 'linux-subreaper',
          containmentEstablished: true,
          ownershipComplete: true,
          rootPid: 101,
          rootExitCode: 0,
          rootSignal: null,
          containmentEmpty: false,
          retainedOriginalIdentitiesVerified: false,
          escapedDescendants: [],
          activeContainedProcessCount: 1,
          activeContainedProcesses: [{ pid: 102, metadataStatus }],
          activeContainedProcessParents: [{ pid: 102, parent: null, ambiguous: true }],
          activeContainedProcessesTruncated: false,
          metadataCapturedAtUtc: new Date().toISOString(),
          forcedTerminationAttempted: true,
          forcedTerminationSucceeded: true,
          forcedTerminationError: 0,
          postTerminationActiveProcessCount: 0,
        })
      );
      const closure = readContainmentReceipt(receiptPath, 125, null, undefined, {});
      assert.equal(closure.receiptValidated, true);
      assert.equal(closure.activeContainedProcessesDiagnosticsValid, true);
      assert.deepEqual(closure.activeContainedProcesses, [{ pid: 102, metadataStatus }]);
      assert.equal(closure.verified, false);
      assert.equal(closure.infrastructureCleanupVerified, true);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lineage observation ring drops oldest samples while always retaining the forced final capture', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lineage-ring-control-'));
  try {
    const observations = [];
    let signature = '';
    for (let index = 0; index < 70; index++) {
      const receipt = path.join(root, `${index}.response`);
      fs.writeFileSync(receipt, '{}');
      signature = retainLineageObservation(observations, { receipt, index }, `signature-${index}`, signature);
    }
    const finalReceipt = path.join(root, 'final.response');
    fs.writeFileSync(finalReceipt, '{}');
    retainLineageObservation(observations, { receipt: finalReceipt, final: true }, signature, signature, true);
    assert.equal(observations.length, 64);
    assert.equal(observations.at(-1).receipt, finalReceipt);
    assert.equal(fs.existsSync(finalReceipt), true);
    assert.equal(fs.existsSync(path.join(root, '0.response')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Windows codeful and Azurite jobs run the canonical focused and native lifecycle controls', () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/vscode-e2e.yml'), 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  const job = (id, nextId) => workflow.slice(workflow.indexOf(`  ${id}:`), workflow.indexOf(`  ${nextId}:`));
  for (const section of [
    job('vscode-e2e-codeful-windows', 'vscode-e2e-azurite-windows'),
    job('vscode-e2e-azurite-windows', 'vscode-e2e-summary'),
  ]) {
    assert.equal((section.match(/Run focused VS Code lifecycle controls/g) ?? []).length, 1);
    assert.equal((section.match(/Run Windows protocol, wrapper, and sanitizer controls/g) ?? []).length, 1);
    assert.ok(section.includes('pnpm run test:e2e-lifecycle-focused'));
    assert.ok(section.includes('pnpm run test:e2e-lifecycle-windows'));
  }
  assert.ok(packageJson.scripts['test:e2e-lifecycle-windows'].includes('real Windows tree'));
  assert.ok(packageJson.scripts['test:e2e-lifecycle-windows'].includes('real cp.exec'));
  assert.equal(
    job('vscode-e2e-codeful-ubuntu', 'vscode-e2e-azurite').includes('Run Windows protocol, wrapper, and sanitizer controls'),
    false
  );
});

test('Windows native ancestry distinguishes requested, unrelated, and every unknown historical outcome', () => {
  const source = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.cs'), 'utf8');
  const historical = source.slice(
    source.indexOf('private static HistoricalChainResult HistoricalChainReachesRoot'),
    source.indexOf('private static TreeSnapshot DescendantProcessIds')
  );
  assert.ok(historical.includes('HistoricalChainResult.ReachesRequestedRoot'));
  assert.ok(historical.includes('HistoricalChainResult.ProvenUnrelated'));
  for (const reason of [
    'requested-root-identity-unavailable',
    'requested-root-history-ambiguous',
    'requested-root-exit-overlap-unavailable',
    'historical-parent-overlap-ambiguous',
    'historical-parent-query-or-exit-overlap-unavailable',
    'historical-parent-membership-or-identity-query-failed',
    'historical-parent-pid-reuse-ambiguous',
    'historical-parent-exit-does-not-overlap-child-creation',
    'historical-parent-description-unavailable',
    'historical-chain-cycle-or-depth-exceeded',
  ]) {
    assert.ok(historical.includes(`"${reason}"`), `Missing ${reason}`);
  }
  assert.ok((historical.match(/HistoricalChainResult\.Unknown/g) ?? []).length >= 7);
  const descendants = source.slice(
    source.indexOf('private static TreeSnapshot DescendantProcessIds'),
    source.indexOf('// Test-only read-only observer')
  );
  assert.ok(descendants.includes('starts[parent] > starts[current]'));
  assert.ok(
    descendants.includes('HistoricalChainReachesRoot(job, parent, starts[current], roots, starts, out reason, out historicalChain)')
  );
  assert.ok(source.includes('treeCompleteness'));
});

test('historical Windows parent lifetime requires exact creation/exit overlap boundaries', () => {
  const historical = {
    ...nativeRecord(950, '100'),
    historicalRecord: true,
    historicalExitTimeTicks: '200',
    exitProof: { source: 'GetProcessTimes', exitTimeTicks: '200' },
  };
  assert.doesNotThrow(() => assertParentChildLifetime(historical, nativeRecord(951, '150')));
  for (const childStart of ['99', '200', '201']) {
    assert.throws(() => assertParentChildLifetime(historical, nativeRecord(951, childStart)));
  }
  assert.throws(() =>
    assertParentChildLifetime({ ...historical, historicalExitTimeTicks: undefined, exitProof: undefined }, nativeRecord(951, '150'))
  );
  const oldReusedParent = {
    ...historical,
    historicalExitTimeTicks: '120',
    exitProof: { source: 'GetProcessTimes', exitTimeTicks: '120' },
  };
  assert.throws(() => assertParentChildLifetime(oldReusedParent, nativeRecord(951, '150')));
  const currentParent = { ...nativeRecord(950, '100'), historicalRecord: false };
  assert.doesNotThrow(() => assertParentChildLifetime(currentParent, nativeRecord(951, '150')));
  assert.throws(() => assertParentChildLifetime({ ...currentParent, startTimeTicks: '151' }, nativeRecord(951, '150')));
});

test('historical parent selection chooses one exact PID lifetime and rejects gaps or overlaps', () => {
  const history = (startTimeTicks, exitTimeTicks) => ({
    ...nativeRecord(960, startTimeTicks),
    historicalRecord: true,
    historicalExitTimeTicks: exitTimeTicks,
    exitProof: { source: 'GetProcessTimes', exitTimeTicks },
  });
  const old = history('100', '130');
  const exact = history('140', '200');
  const child = nativeRecord(961, '150');
  assert.equal(selectParentRecordForChild([old, exact], 960, child), exact);
  assert.equal(selectParentRecordForChild([old], 960, child), undefined);
  assert.throws(() => selectParentRecordForChild([exact, history('145', '210')], 960, child), /ambiguous/);
  assert.equal(selectParentRecordForChild([history('100', '150')], 960, child), undefined, 'Parent exit boundary is exclusive');
  assert.equal(selectParentRecordForChild([history('151', '220')], 960, child), undefined, 'Parent creation cannot postdate child');
  assert.equal(
    selectParentRecordForChild([{ ...history('100', '220'), historicalExitTimeTicks: undefined, exitProof: undefined }], 960, child),
    undefined,
    'Missed authoritative exit proof cannot select a historical parent'
  );
});

test('poll lineage rejection remains diagnostic and a later forced pre-deactivation capture succeeds', async () => {
  const f = fixture();
  let allowComplete = false;
  const stop = scopedNativeReply(f.launch.directory, (_ids, _ports, trees) =>
    trees.length && !allowComplete ? { treeOwnershipComplete: false } : {}
  );
  let observer;
  try {
    const harness = observerHarness(f, async () => {});
    observer = await harness.install();
    for (const interval of harness.intervals.values()) interval();
    await new Promise((resolve) => setTimeout(resolve, 650));
    allowComplete = true;
    await observer.shutdown();
    const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(records.some((record) => record.operation === 'scoped-descendant-lineage-capture' && record.status === 'sample-unavailable'));
    assert.ok(records.some((record) => record.kind === 'shutdown'));
  } finally {
    observer?.dispose();
    stop();
    f.cleanup();
  }
});

test('shutdown closes task admission before draining every already-admitted task capture', async () => {
  const f = fixture();
  const admittedPid = 880;
  const latePid = 881;
  const stop = scopedNativeReply(f.launch.directory, (ids) =>
    ids.includes(admittedPid) ? { processes: [{ pid: admittedPid, metadataStatus: 'exited-before-inspection' }] } : {}
  );
  let observer;
  try {
    const harness = observerHarness(f, async () => {});
    observer = await harness.install();
    harness.startTask(admittedPid, 'diagnostic build');
    const finishing = observer.shutdown();
    harness.startTask(latePid, 'late diagnostic build');
    await finishing;
    const shutdown = fs
      .readFileSync(observer.receipt, 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .find((record) => record.kind === 'shutdown');
    assert.deepEqual(
      shutdown.resources.taskLineageRecords.map(({ pid, task, nativeIdentity }) => ({
        pid,
        task,
        status: nativeIdentity.processes[0].metadataStatus,
      })),
      [{ pid: admittedPid, task: 'diagnostic build', status: 'exited-before-inspection' }]
    );
  } finally {
    observer?.dispose();
    stop();
    f.cleanup();
  }
});

test('observer excludes a reused Func task PID from final owned identities while retaining both task observations', async () => {
  const f = fixture();
  const taskPid = 882;
  let taskReads = 0;
  const stop = scopedNativeReply(f.launch.directory, (ids, _ports, trees) => {
    if (trees.length) return {};
    if (ids.includes(taskPid)) {
      taskReads++;
      return { processes: [nativeRecord(taskPid, taskReads === 1 ? '123456790' : '123456799')] };
    }
    return {};
  });
  let observer;
  try {
    const harness = observerHarness(f, async () => {});
    observer = await harness.install();
    harness.startTask(taskPid);
    await observer.shutdown();
    const shutdown = fs
      .readFileSync(observer.receipt, 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .find((record) => record.kind === 'shutdown');
    assert.equal(shutdown.resources.taskLineageRecords[0].nativeIdentity.processes[0].startTimeTicks, '123456790');
    assert.equal(
      shutdown.shutdown.ownedProcesses.some((record) => record.pid === taskPid),
      false
    );
  } finally {
    observer?.dispose();
    stop();
    f.cleanup();
  }
});

test('observer releases stale Func task admission refusals but fails closed on protected inspection failure', async () => {
  for (const [finalStatus, expectShutdown] of [
    ['not-in-job', true],
    ['not-in-containment', true],
    ['inspection-failed', false],
  ]) {
    const f = fixture();
    const taskPid = 883;
    let taskReads = 0;
    const stop = scopedNativeReply(f.launch.directory, (ids, _ports, trees) => {
      if (trees.length) return {};
      if (ids.includes(taskPid)) {
        taskReads++;
        return {
          processes: taskReads === 1 ? [nativeRecord(taskPid, '123456790')] : [{ pid: taskPid, metadataStatus: finalStatus }],
        };
      }
      return {};
    });
    let observer;
    try {
      const harness = observerHarness(f, async () => {});
      observer = await harness.install();
      harness.startTask(taskPid);
      await observer.shutdown();
      const records = fs.readFileSync(observer.receipt, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(
        records.some((record) => record.kind === 'shutdown'),
        expectShutdown,
        finalStatus
      );
      if (!expectShutdown) {
        assert.match(records.find((record) => record.kind === 'error')?.reason || '', /not admitted by the retained native owner/);
      }
    } finally {
      observer?.dispose();
      stop();
      f.cleanup();
    }
  }
});

test('installer candidate is an explicit bootstrap failure and never a releasable wrapper', { skip: process.platform !== 'win32' }, () => {
  const systemRoot = process.env.SystemRoot;
  const parentPid = 901;
  const installer = {
    ...nativeRecord(902, '902'),
    parentPid,
    executablePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    commandSummary: {
      sha256: 'a'.repeat(64),
      argumentCount: 8,
      safeMarkers: [],
      scriptOrModuleBasenames: [],
      scriptPaths: [],
      payloadPaths: [],
      argv0Path: '',
      powerShellShape: {
        mode: 'command',
        noProfile: true,
        nonInteractive: true,
        noExit: false,
        executionPolicyState: 'bypass',
        forbiddenMode: true,
        installerScript: 'dotnet-install',
      },
    },
  };
  const consoleHost = {
    ...nativeRecord(903, '903'),
    parentPid,
    executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
    commandSummary: {
      sha256: 'b'.repeat(64),
      argumentCount: 2,
      safeMarkers: [],
      scriptOrModuleBasenames: ['conhost.exe'],
      payloadPaths: [],
      argv0Path: '',
    },
  };
  const unknownPowerShell = {
    ...installer,
    pid: 904,
    parentPid: 905,
    commandSummary: {
      ...installer.commandSummary,
      powerShellShape: { ...installer.commandSummary.powerShellShape, installerScript: 'none' },
    },
  };
  assert.deepEqual(
    classifyWrapperRecords([installer, consoleHost, unknownPowerShell], { SystemRoot: systemRoot }).map(({ record, role }) => ({
      pid: record.pid,
      role,
    })),
    [
      { pid: 902, role: 'dependency-bootstrap-installer' },
      { pid: 903, role: 'console-host-for-dependency-bootstrap-installer' },
      { pid: 904, role: 'unrelated-extension-host-descendant' },
    ]
  );
  const observerSource = fs.readFileSync(path.join(__dirname, 'vscode-lifecycle-observer.js'), 'utf8');
  assert.match(
    observerSource,
    /Dependency bootstrap\/isolation failed: a \.NET installer wrapper launched despite the admitted staged SDK/
  );
  assert.doesNotMatch(
    observerSource.slice(observerSource.indexOf('const classifiedWrappers'), observerSource.indexOf('const wrapperOriginals')),
    /dependency-bootstrap-installer/
  );
});

test('cross-platform shell installer candidates fail classification without retaining command text', () => {
  for (const installerScript of ['logicapps-dotnet-sdk', 'dotnet-install', 'ambiguous']) {
    const record = {
      ...nativeRecord(950, '950'),
      executablePath: path.resolve(process.platform === 'win32' ? 'C:\\Windows\\System32\\wsl.exe' : '/bin/sh'),
      commandSummary: {
        sha256: 'c'.repeat(64),
        argumentCount: 3,
        safeMarkers: [],
        scriptOrModuleBasenames: [],
        payloadPaths: [],
        argv0Path: '',
        installerScript,
      },
    };
    assert.equal(classifyWrapperRecords([record], {}).at(0)?.role, 'dependency-bootstrap-installer');
    assert.ok(!JSON.stringify(record.commandSummary).includes('TOP-SECRET-CREDENTIAL'));
  }
  const linuxHostSource = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  assert.match(linuxHostSource, /DotNetSDK\.sh/);
  assert.match(linuxHostSource, /dotnet-install\.sh/);
  assert.match(linuxHostSource, /\\"installerScript\\"/);
  const sanitized = sanitizeContainedProcessDiagnostics(
    [
      {
        pid: 951,
        parentPid: 1,
        startTimeTicks: '951',
        identity: {
          platform: 'linux',
          kind: 'linux-proc-start',
          startTimeTicks: '951',
          bootId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          clockTicksPerSecond: 100,
        },
        metadataStatus: 'captured',
        executablePath: '/owned/bin/sh',
        commandSummary: {
          sha256: 'd'.repeat(64),
          hashEncoding: 'linux-proc-cmdline-nul-bytes',
          argumentCount: 3,
          safeMarkers: [],
          scriptOrModuleBasenames: [],
          installerScript: 'dotnet-install',
          argv0Path: '/owned/bin/sh',
          payloadPaths: ['/owned/bin/sh'],
        },
      },
    ],
    { LA_E2E_RUNTIME_DEPS_ROOT: '/owned' },
    'linux'
  );
  assert.equal(sanitized.valid, true);
  assert.equal(sanitized.processes[0].commandSummary.installerScript, 'dotnet-install');
});

test('product output installer markers fail even when no installer process survives', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-installer-log-marker-'));
  try {
    fs.writeFileSync(
      path.join(root, '1-Azure Logic Apps (Standard).log'),
      'Dependency bootstrap attempted C:\\\\temp\\\\DotNetSDK.ps1 before process capture.'
    );
    assert.throws(() => loggedResources(root), /product output recorded a \.NET installer marker/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  'wrapper release polls live identity to exit and fails closed when the same protected identity never exits',
  { skip: process.platform !== 'win32' },
  async () => {
    const original = {
      ...nativeRecord(920, '123456790'),
      metadataStatus: 'captured',
    };
    let reads = 0;
    const released = await waitForWrapperRelease({
      directory: 'synthetic',
      originals: [original],
      observe: async () => {
        reads++;
        return {
          processes:
            reads === 1
              ? [{ ...original }]
              : [
                  {
                    ...original,
                    metadataStatus: 'exited',
                    exitProof: { source: 'GetProcessTimes', exitTimeTicks: '123456791' },
                  },
                ],
        };
      },
      pause: async () => {},
    });
    assert.equal(reads, 2);
    assert.equal(released.processes[0].metadataStatus, 'exited');

    let now = 0;
    let liveReads = 0;
    await assert.rejects(
      waitForWrapperRelease({
        directory: 'synthetic',
        originals: [original],
        observe: async () => {
          liveReads++;
          return { processes: [{ ...original }] };
        },
        now: () => now,
        pause: async (ms) => {
          now += ms;
        },
        timeoutMs: 100,
      }),
      /Owned setup\/wrapper process identities did not exit/
    );
    assert.ok(liveReads >= 3, 'Same captured PID/creation identity must be polled continuously until the focused deadline');

    now = 0;
    await assert.rejects(
      waitForWrapperRelease({
        directory: 'synthetic',
        originals: [original],
        observe: async () => ({ processes: [{ ...original, metadataStatus: 'inspection-failed' }] }),
        now: () => now,
        pause: async (ms) => {
          now += ms;
        },
        timeoutMs: 100,
      }),
      /Owned setup\/wrapper process identities did not exit/
    );
  }
);

test(
  'real cp.exec PowerShell probe is classified by installed script, executable, and command hash and releases naturally',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-exec-probe-control-'));
    const extensionRoot = path.join(root, 'extensions');
    const script = path.join(extensionRoot, 'ms-azuretools.vscode-azurelogicapps-1.0.0', 'assets', 'scripts', 'get-child-processes.ps1');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, 'Start-Sleep -Milliseconds 1200');
    const command = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}"`;
    const childScript = [
      "const {exec}=require('node:child_process');",
      `setTimeout(()=>exec(${JSON.stringify(command)}),300);`,
      'console.log(JSON.stringify({pid:process.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR}));',
      'process.stdin.once("data",()=>process.exit(0));',
      'process.stdin.resume();',
    ].join('');
    const environment = {
      ...process.env,
      LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot,
      SystemRoot: process.env.SystemRoot,
    };
    const launch = spawnContainedProcess(process.execPath, ['-e', childScript], { env: environment });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('cp.exec probe control did not start')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const classificationDeadline = Date.now() + 2_000;
      let probe;
      do {
        const tree = await observeProcessTree(line.directory, line.pid);
        probe = classifyWrapperRecords(tree.processes, environment).find(({ role }) => role === 'logicapps-child-process-probe');
        if (!probe) await new Promise((resolve) => setTimeout(resolve, 50));
      } while (!probe && Date.now() < classificationDeadline);
      assert.ok(probe, 'Real cp.exec PowerShell probe was not classified');
      assert.match(probe.record.commandSummary.sha256, /^[a-f0-9]{64}$/);
      assert.ok(probe.record.commandSummary.payloadPaths.includes(script));
      const released = await waitForWrapperRelease({ directory: line.directory, originals: [probe.record] });
      assert.ok(wrapperProcessReleased(probe.record, released.processes[0]));
    } finally {
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'native PowerShell execution-policy proof never serializes an arbitrary secret value',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'powershell-policy-privacy-'));
    const fakePowerShell = path.join(root, 'powershell.exe');
    fs.copyFileSync(process.execPath, fakePowerShell);
    const secret = 'TOP-SECRET-CREDENTIAL';
    const childScript =
      'console.log(JSON.stringify({pid:process.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR}));process.stdin.once("data",()=>process.exit(0));process.stdin.resume();';
    const launch = spawnContainedProcess(fakePowerShell, ['-e', childScript, '--', '-ExecutionPolicy', secret], {
      env: { ...process.env },
    });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('PowerShell execution-policy privacy control did not start')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const observation = await observeProcesses(line.directory, [line.pid]);
      const record = observation.processes[0];
      assert.equal(record.commandSummary.powerShellShape.executionPolicyState, 'other');
      assert.equal(record.commandSummary.powerShellShape.forbiddenMode, true);
      assert.equal(
        classifyWrapperRecords([record], { ...process.env, SystemRoot: process.env.SystemRoot })[0].role,
        'unrelated-extension-host-descendant'
      );
      const rawReceipt = fs.readFileSync(observation.receipt, 'utf8');
      assert.ok(!rawReceipt.includes(secret));
      const sanitized = sanitizeContainedProcessDiagnostics(
        [record],
        { SystemRoot: process.env.SystemRoot, LA_E2E_CLI_EXTENSIONS_DIR: root },
        'win32'
      );
      assert.equal(sanitized.valid, true, JSON.stringify(record.commandSummary));
      assert.ok(!JSON.stringify(sanitized).includes(secret));
      assert.ok(!JSON.stringify({ observation, sanitized, evidence: record.commandSummary }).includes(secret));
    } finally {
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test('actual recorder exported deactivate awaits pending observer on reload and disposes exactly once', async () => {
  const f = fixture();
  let installed;
  let release;
  let shutdowns = 0;
  let disposals = 0;
  let shutdownStarted;
  const started = new Promise((resolve) => {
    shutdownStarted = resolve;
  });
  const harness = recorderHarness(
    f,
    () =>
      new Promise((resolve) => {
        installed = resolve;
      })
  );
  try {
    const first = harness.exports.deactivate();
    const second = harness.exports.deactivate();
    assert.equal(first, second);
    installed({
      shutdown: () => {
        shutdowns++;
        shutdownStarted();
        return new Promise((resolve) => {
          release = resolve;
        });
      },
      dispose: () => {
        disposals++;
      },
    });
    await started;
    assert.equal(shutdowns, 1);
    assert.equal(disposals, 0);
    release();
    await first;
    await harness.exports.deactivate();
    assert.equal(shutdowns, 1);
    assert.equal(disposals, 1);
    assert.ok(![...harness.intervals.values()].some((entry) => entry.ms === 100));
  } finally {
    f.cleanup();
  }
});

test('actual recorder file-trigger/exported-deactivate race has one actual shutdown and propagates product failure', async () => {
  for (const failed of [false, true]) {
    const f = fixture();
    let release;
    let shutdowns = 0;
    let disposals = 0;
    let shutdownStarted;
    const started = new Promise((resolve) => {
      shutdownStarted = resolve;
    });
    const shutdown = new Promise((resolve, reject) => {
      release = () => (failed ? reject(new Error('actual-product-failure')) : resolve());
    });
    const harness = recorderHarness(f, async () => ({
      shutdown: () => {
        shutdowns++;
        shutdownStarted();
        return shutdown;
      },
      dispose: () => {
        disposals++;
      },
    }));
    try {
      assert.equal(typeof harness.activation.getReceipt, 'function');
      harness.trigger();
      const deactivation = harness.exports.deactivate();
      await started;
      assert.equal(shutdowns, 1);
      assert.equal(disposals, 0);
      release();
      if (failed) await assert.rejects(deactivation, /actual-product-failure/);
      else await deactivation;
      assert.equal(disposals, 1);
      if (failed) await assert.rejects(harness.exports.deactivate(), /actual-product-failure/);
      else await harness.exports.deactivate();
      assert.equal(shutdowns, 1);
    } finally {
      f.cleanup();
    }
  }
});

function readLines(stream) {
  let text = '';
  const lines = [];
  const waiting = [];
  stream.on('data', (chunk) => {
    text += chunk;
    while (text.includes('\n')) {
      const index = text.indexOf('\n');
      const line = text.slice(0, index).trim();
      text = text.slice(index + 1);
      if (!line) continue;
      if (waiting.length) waiting.shift()(line);
      else lines.push(line);
    }
  });
  return async () => {
    if (lines.length) return JSON.parse(lines.shift());
    let timer;
    try {
      return JSON.parse(
        await Promise.race([
          new Promise((resolve) => waiting.push(resolve)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Native control output unavailable')), 15_000);
          }),
        ])
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

const previousRetainedHandleNodeScript = "process.stdin.once('data',()=>process.exit(0));process.stdin.resume();";
// The invocation's marker, not the lifetime of an input pipe, owns this child.
// The referenced timer survives stdin EOF and is closed only on explicit release.
const retainedHandleNodeScript = [
  "const fs=require('node:fs');const path=require('node:path');",
  "const release=path.join(process.env.LA_E2E_LIFECYCLE_DIR,'release-owned-node');",
  'const timer=setInterval(()=>{if(fs.existsSync(release)){clearInterval(timer);process.exit(0);}},20);',
  "process.stdin.once('end',()=>console.log(JSON.stringify({inputEnded:true})));process.stdin.resume();",
].join('');

test('retained-handle exact scripts distinguish natural EOF exit from explicit owned-marker release', { timeout: 15_000 }, async () => {
  const { spawn } = require('node:child_process');
  for (const [script, markerControlled] of [
    [previousRetainedHandleNodeScript, false],
    [retainedHandleNodeScript, true],
  ]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'la-retained-eof-'));
    const release = path.join(directory, 'release-owned-node');
    const child = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, LA_E2E_LIFECYCLE_DIR: directory },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
    let stderrBytes = 0;
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
    });
    const next = readLines(child.stdout);
    child.stdin.end();
    try {
      if (markerControlled) {
        assert.deepEqual(await next(), { inputEnded: true });
        assert.equal(child.exitCode, null, 'EOF must not release the marker-controlled child');
        assert.equal(fs.existsSync(release), false);
        fs.writeFileSync(release, '');
      }
      assert.deepEqual(await closed, { code: 0, signal: null });
      assert.equal(stderrBytes, 0);
      assert.equal(fs.existsSync(release), markerControlled, 'The previous script exits naturally before explicit release');
    } finally {
      fs.writeFileSync(release, '');
      await closed;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

function retainedHandlePowerShellScript(nodeArguments = `-e "${retainedHandleNodeScript}"`) {
  return [
    '$diagnostic = Join-Path $env:LA_E2E_LIFECYCLE_DIR "retained-handle.diagnostic.jsonl";',
    '$receiptSequence = 0; $receiptDropped = 0;',
    'function Receipt($operation,$state) { try { $script:receiptSequence++; @{operation=$operation;state=$state;sequence=$script:receiptSequence;dropped=$script:receiptDropped;wallTime=[DateTime]::UtcNow.ToString("o");monotonicMs=([Diagnostics.Stopwatch]::GetTimestamp()*1000.0/[Diagnostics.Stopwatch]::Frequency)} | ConvertTo-Json -Compress | Add-Content -LiteralPath $diagnostic } catch { $script:receiptDropped++ } };',
    '$info = New-Object System.Diagnostics.ProcessStartInfo;',
    `$info.FileName = '${process.execPath.replace(/'/g, "''")}';`,
    `$info.Arguments = '${nodeArguments.replace(/'/g, "''")}';`,
    '$info.UseShellExecute = $false; $info.RedirectStandardInput = $true; $info.RedirectStandardError = $true; $info.RedirectStandardOutput = $true;',
    '$node = New-Object System.Diagnostics.Process; $node.StartInfo = $info;',
    'Receipt "node-start" @{argvCount=2};',
    'try { [void]$node.Start() } catch { Receipt "node-start-error" @{errorClass="NativeStartError";hresult=$_.Exception.HResult}; throw };',
    'Receipt "node-started" @{pid=$node.Id;exited=$node.HasExited};',
    '$exitRecorded = $false;',
    'function RecordNodeExit { if (-not $script:exitRecorded -and $node.HasExited) { $script:exitRecorded=$true; try {',
    '$buffer = New-Object char[] 4096; $count=$node.StandardError.Read($buffer,0,4096); $text=[string]::new($buffer,0,$count);',
    '$bytes=[Text.Encoding]::UTF8.GetBytes($text); $sha=[Security.Cryptography.SHA256]::Create();',
    '$digest=([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace("-","").ToLowerInvariant(); $sha.Dispose();',
    '$class="UnknownError"; foreach ($known in @("SyntaxError","TypeError","RangeError","Error")) { if ($text -match ("\\b"+$known+"\\b")) { $class=$known; break } };',
    '$code=$null; if ($text -cmatch "\\b(ERR_[A-Z0-9_]{1,40}|E[A-Z0-9_]{1,40})\\b") { $code=$Matches[1] };',
    'Receipt "node-exit" @{pid=$node.Id;exitCode=$node.ExitCode;errorClass=$class;errorCode=$code;sha256=$digest;bytes=$bytes.Length;capped=($count -eq 4096)};',
    '} catch { Receipt "node-exit-diagnostic-unavailable" @{pid=$node.Id} } } };',
    '$held = $node.Handle;',
    '$node.StandardInput.Close();',
    `$inputEnded = $node.StandardOutput.ReadLine() -ceq '{"inputEnded":true}';`,
    'Receipt "node-input-ended" @{pid=$node.Id;observed=$inputEnded;exited=$node.HasExited};',
    '@{pid=$node.Id;directory=$env:LA_E2E_LIFECYCLE_DIR;held=$held.ToInt64();inputEnded=$inputEnded} | ConvertTo-Json -Compress;',
    '$releaseNode = Join-Path $env:LA_E2E_LIFECYCLE_DIR "release-owned-node";',
    'Receipt "release-node-wait" @{pid=$node.Id};',
    'while (-not (Test-Path -LiteralPath $releaseNode)) { RecordNodeExit; Start-Sleep -Milliseconds 20; }',
    'Receipt "release-node-marker-observed" @{pid=$node.Id;exited=$node.HasExited};',
    '$node.WaitForExit();',
    'RecordNodeExit;',
    '@{pid=$node.Id;exited=$node.HasExited;held=$node.Handle.ToInt64()} | ConvertTo-Json -Compress;',
    '$releaseOwner = Join-Path $env:LA_E2E_LIFECYCLE_DIR "release-handle-owner";',
    'while (-not (Test-Path -LiteralPath $releaseOwner)) { Start-Sleep -Milliseconds 20; }',
    'Receipt "release-handle-marker-observed" @{pid=$node.Id};',
    '$node.Dispose();',
    'Receipt "retained-handle-disposed" @{released=$true};',
  ].join(' ');
}

test(
  'Windows Job proves owned Node exit with retained .NET handle, not missing command metadata; outside parent is refused',
  {
    skip: process.platform !== 'win32',
    timeout: 35_000,
  },
  async () => {
    const nodeScript = retainedHandleNodeScript;
    const script = retainedHandlePowerShellScript();
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const launch = spawnContainedProcess(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env } });
    const trace = createDiagnosticProducer({
      producer: 'retained-handle-fixture',
      binding: {
        ...diagnosticBinding(),
        suite: 'unitTests',
        phase: 'retained-handle-control',
        nativeInvocation: launch.diagnosticInvocation,
      },
      sink: (line) => console.log(`[e2e-operation] ${line.trim()}`),
    });
    const fixtureSpan = trace.start('retained-handle-control', {
      argvCount: 4,
      lastState: { sha256: require('node:crypto').createHash('sha256').update(nodeScript).digest('hex') },
    });
    const next = readLines(launch.child.stdout);
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    launch.child.stdin.end();
    let directory = launch.diagnosticDirectory;
    let bodyPassed = false;
    try {
      const ready = await next();
      directory = ready.directory;
      assert.ok(ready.held);
      assert.equal(ready.inputEnded, true, 'Native child must acknowledge explicit stdin EOF before observation');
      const before = await observeProcesses(ready.directory, [ready.pid, process.pid]);
      const original = before.processes.find((record) => record.pid === ready.pid);
      assert.equal(original.metadataStatus, 'captured');
      assert.equal(before.processes.find((record) => record.pid === process.pid).metadataStatus, 'not-in-job');
      assert.equal(fs.existsSync(path.join(directory, 'release-owned-node')), false);
      fs.writeFileSync(path.join(directory, 'release-owned-node'), '');
      trace.emit('release-owned-node-marker-written', 'end');
      const exited = await next();
      assert.equal(exited.exited, true);
      assert.equal(exited.held, ready.held);
      const after = await observeProcesses(ready.directory, [ready.pid]);
      assert.equal(after.processes[0].metadataStatus, 'exited');
      assert.equal(after.processes[0].exitProof.source, 'GetProcessTimes');
      assert.equal(originalProcessReleased(original, after.processes[0]), true);
      assert.equal(fs.existsSync(path.join(directory, 'release-handle-owner')), false);
      bodyPassed = true;
      fixtureSpan.end();
    } catch (error) {
      fixtureSpan.fail(error);
      throw error;
    } finally {
      if (directory) {
        fs.writeFileSync(path.join(directory, 'release-owned-node'), '');
        fs.writeFileSync(path.join(directory, 'release-handle-owner'), '');
        trace.emit('release-handle-owner-marker-written', 'end');
      }
      const { code, signal } = await closed;
      // No raw stderr or command enters artifacts. Native records retain their
      // original clock/sequence and are not ordered by ingestion time.
      try {
        const file = path.join(directory, 'retained-handle.diagnostic.jsonl');
        if (fs.statSync(file).size <= 16384) {
          for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(0, 12)) {
            const native = JSON.parse(line);
            const operations = [
              'node-start',
              'node-start-error',
              'node-started',
              'node-input-ended',
              'node-exit',
              'node-exit-diagnostic-unavailable',
              'release-node-wait',
              'release-node-marker-observed',
              'release-handle-marker-observed',
              'retained-handle-disposed',
            ];
            trace.emit(operations.includes(native.operation) ? native.operation : 'unknown-native-fixture-operation', 'end', {
              state: {
                ...native.state,
                nativeSequence: native.sequence,
                nativeWallTimeMs: Date.parse(native.wallTime),
                nativeMonotonicMs: native.monotonicMs,
                dropped: native.dropped,
              },
              ...(native.state?.errorClass ? { error: { name: native.state.errorClass, code: native.state.errorCode } } : {}),
            });
          }
        }
      } catch (error) {
        trace.emit('retained-handle-receipt-unavailable', 'failure', { error });
      }
      trace.summary(bodyPassed ? 'passed' : 'failed', code === 0 && signal === null ? 'passed' : 'failed');
      assert.equal(launch.readClosure(code, signal).verified, true);
    }
  }
);

test(
  'Windows Job final receipt proves active child historical parent lifetime overlap',
  {
    skip: process.platform !== 'win32',
    timeout: 20_000,
  },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'windows-active-parent-overlap-'));
    try {
      const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script = [
        '$info = New-Object System.Diagnostics.ProcessStartInfo;',
        `$info.FileName = '${powershell.replace(/'/g, "''")}';`,
        `$info.Arguments = '-NoProfile -NonInteractive -Command "Start-Sleep -Seconds 30"';`,
        '$info.UseShellExecute = $false;',
        '$child = New-Object System.Diagnostics.Process; $child.StartInfo = $info; [void]$child.Start();',
        '@{pid=$child.Id} | ConvertTo-Json -Compress;',
        'Start-Sleep -Seconds 1;',
      ].join(' ');
      const launch = spawnContainedSuiteProcess({
        executable: powershell,
        childArgs: ['-NoProfile', '-NonInteractive', '-Command', script],
        env: { ...process.env },
        cwd: root,
        reportsRoot: root,
      });
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timeout = setTimeout(() => reject(new Error('Active child PID was not reported')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          const newline = output.indexOf('\n');
          if (newline < 0) return;
          clearTimeout(timeout);
          resolve(output.slice(0, newline));
        });
      });
      const { pid } = JSON.parse(line);
      const { code, signal } = await new Promise((resolve) =>
        launch.child.once('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }))
      );
      assert.equal(code, 125);
      assert.equal(signal, null);
      const receipt = JSON.parse(fs.readFileSync(launch.containmentReceiptPath, 'utf8'));
      assert.equal(receipt.activeContainedProcessCount, 1);
      assert.equal(receipt.activeContainedProcesses[0].pid, pid);
      assert.equal(receipt.activeContainedProcessParents.length, 1);
      const relation = receipt.activeContainedProcessParents[0];
      assert.equal(relation.pid, pid);
      assert.equal(relation.ambiguous, false);
      assert.equal(relation.parent.pid, receipt.rootPid);
      assert.equal(relation.parent.historicalRecord, true);
      assert.equal(relation.parent.exitProof.source, 'GetProcessTimes');
      assert.ok(BigInt(relation.parent.startTimeTicks) <= BigInt(receipt.activeContainedProcesses[0].startTimeTicks));
      assert.ok(BigInt(receipt.activeContainedProcesses[0].startTimeTicks) < BigInt(relation.parent.historicalExitTimeTicks));
      const closure = readContainmentReceipt(launch.containmentReceiptPath, 125, null, undefined, {
        ...process.env,
      });
      assert.equal(closure.receiptValidated, true);
      assert.equal(closure.activeContainedProcessParentsDiagnosticsValid, true);
      assert.equal(closure.activeContainedProcessParents[0].parent.historicalExitTimeTicks, relation.parent.historicalExitTimeTicks);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'retained-handle native error control captures early Node failure before any release marker without raw stderr',
  {
    skip: process.platform !== 'win32',
    timeout: 35000,
  },
  async () => {
    const script = retainedHandlePowerShellScript(`-e "throw new TypeError('private-customer-token-control')"`);
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const launch = spawnContainedProcess(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env } });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    const directory = launch.diagnosticDirectory;
    const diagnosticFile = path.join(directory, 'retained-handle.diagnostic.jsonl');
    launch.child.stdin.end();
    try {
      // Consume only the fixture's readiness signal; never retain stderr.
      await readLines(launch.child.stdout)();
      let receipts;
      const deadline = Date.now() + 10000;
      for (;;) {
        if (fs.existsSync(diagnosticFile) && fs.statSync(diagnosticFile).size <= 16384) {
          try {
            receipts = fs.readFileSync(diagnosticFile, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
          } catch {
            /* A partial diagnostic append is an observation, not a retry of the fixture. */
          }
        }
        if (receipts?.some((record) => record.operation === 'node-exit')) break;
        assert.ok(Date.now() < deadline, 'Native early-exit diagnostic was not observed');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const exited = receipts.find((record) => record.operation === 'node-exit');
      assert.equal(exited.state.exitCode, 1);
      assert.equal(exited.state.errorClass, 'TypeError');
      assert.match(exited.state.sha256, /^[a-f0-9]{64}$/);
      assert.ok(exited.state.bytes > 0 && exited.state.bytes <= 16384);
      assert.equal(fs.existsSync(path.join(directory, 'release-owned-node')), false);
      assert.equal(
        receipts.some((record) => record.operation === 'release-node-marker-observed'),
        false
      );
      assert.ok(!JSON.stringify(receipts).includes('private-customer-token-control'));
      assert.ok(receipts.every((record, index) => index === 0 || record.sequence > receipts[index - 1].sequence));
      assert.equal(exited.state.errorCode, null, 'Case-insensitive matching must not mistake a dynamic word for a known Node code');
    } finally {
      fs.writeFileSync(path.join(directory, 'release-owned-node'), '');
      fs.writeFileSync(path.join(directory, 'release-handle-owner'), '');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
    }
  }
);

test(
  'native scoped listener receipt correlates exact owned Node listener and refuses foreign HTTP 200 without outside metadata',
  {
    skip: !['win32', 'linux'].includes(process.platform),
    timeout: 30_000,
  },
  async () => {
    const foreign = await server200();
    const script = [
      "const http=require('node:http');",
      "const server=http.createServer((q,r)=>r.end('owned control, not product Func'));",
      "server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({pid:process.pid,port:server.address().port,directory:process.env.LA_E2E_LIFECYCLE_DIR})));",
      "process.stdin.once('data',()=>server.close(()=>process.exit(0)));process.stdin.resume();",
    ].join('');
    const launch = spawnContainedProcess(process.execPath, ['-e', script], { env: { ...process.env } });
    const next = readLines(launch.child.stdout);
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const ready = await next();
      const native = await observeProcesses(ready.directory, [ready.pid], [ready.port, foreign.port]);
      const owned = native.listeners.find((record) => record.port === ready.port);
      assert.equal(owned.pid, ready.pid);
      assert.equal(owned.matchedRoot, ready.pid);
      assert.equal(owned.ancestry[0].metadataStatus, 'captured');
      const outside = native.listeners.find((record) => record.port === foreign.port);
      assert.ok(outside);
      assert.equal(outside.matchedRoot, null);
      assert.deepEqual(outside.ancestry, []);
      assert.equal(foreign.requests(), 0);
    } finally {
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      await foreign.close();
    }
  }
);
