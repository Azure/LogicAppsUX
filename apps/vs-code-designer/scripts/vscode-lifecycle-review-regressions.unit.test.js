/* global __dirname, process, require, console, setInterval, clearInterval, setTimeout, clearTimeout, structuredClone */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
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
  assertExactDotNetSetupPair,
  observeCurrentRuntime,
  observeProcesses,
  observeProcessTree,
  assertParentChildLifetime,
  selectParentRecordForChild,
  wrapperProcessReleased,
  waitForWrapperRelease,
  compilerIsolationProof,
  retainLineageObservation,
} = require('./vscode-lifecycle-observer');
const {
  resolveTestUserDataDir,
  prepareLifecycleLaunch,
  assertLaunchProfile,
  bindLifecycleProfile,
  resolveSubsequentStartup,
  assertDotNetSetupWrapperOwnership,
} = require('./vscode-lifecycle-producer');
const { originalProcessReleased } = require('./vscode-lifecycle-identity');
const { resolveValidatedDotNetSetupScript } = require('./vscode-lifecycle-installed-script');
const { evaluateLifecycleAcceptance } = require('./vscode-lifecycle-acceptance');
const {
  _test: { spawnContainedProcess, sanitizeContainedProcessDiagnostics },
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

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'la-review-controls-')));
  const profile = path.join(root, 'profile');
  const workspace = path.join(root, 'current-project');
  fs.mkdirSync(workspace);
  const host = path.join(profile, 'logs', 'current-session', 'window1', 'exthost');
  fs.mkdirSync(path.join(host, 'recorder'), { recursive: true });
  fs.writeFileSync(path.join(host, 'exthost.log'), `[info] Extension host with pid ${process.pid} started.`);
  const log = path.join(host, 'output_logging_current', '1-Azure Logic Apps (Standard).log');
  fs.mkdirSync(path.dirname(log));
  fs.writeFileSync(log, '');
  const launch = prepareLifecycleLaunch(root, {
    LA_E2E_CLI_USER_DATA_DIR: profile,
    LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: workspace,
    UseSharedCompilation: 'false',
    DOTNET_CLI_USE_MSBUILD_SERVER: '0',
    MSBUILDDISABLENODEREUSE: '1',
  });
  fs.writeFileSync(path.join(launch.directory, 'binding.json'), JSON.stringify({ invocation: launch.invocation, rootPid: 10 }));
  const context = { logUri: { scheme: 'file', fsPath: path.join(host, 'recorder') }, subscriptions: [] };
  return { root, profile, workspace, host, log, launch, context, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function powershellSingleQuoted(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function dotnetSetupInventory(root) {
  const seed = path.join(root, 'prepared-extensions');
  const installed = path.join(root, 'extensions');
  const relativeLocation = 'ms-dotnettools.vscode-dotnet-runtime-3.2.0';
  const relativePath = 'dist/install scripts/dotnet-install.ps1';
  const bytes = Buffer.from('param([string]$InstallDir)\nStart-Sleep -Milliseconds 900\n');
  for (const base of [seed, installed]) {
    const script = path.join(base, relativeLocation, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, bytes);
  }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(
    path.join(seed, 'prepared-extensions-content-manifest.json'),
    JSON.stringify({
      schemaVersion: 2,
      extensions: [
        {
          id: 'ms-dotnettools.vscode-dotnet-runtime',
          version: '3.2.0',
          relativeLocation,
          files: [{ path: relativePath, size: bytes.length, sha256 }],
        },
      ],
    })
  );
  const runtimeRoot = path.join(root, 'runtime-dependencies');
  fs.mkdirSync(path.join(runtimeRoot, 'DotNetSDK'), { recursive: true });
  const env = {
    LA_E2E_CLI_PREPARED_EXTENSIONS_DIR: seed,
    LA_E2E_CLI_EXTENSIONS_DIR: installed,
    LA_E2E_RUNTIME_DEPS_ROOT: runtimeRoot,
  };
  return {
    env,
    runtimeRoot,
    script: path.join(installed, relativeLocation, ...relativePath.split('/')),
    ownership: resolveValidatedDotNetSetupScript(env),
  };
}

function findPreparedDotNetSetupEnvironment(runtimeRoot) {
  const projectRoot = path.resolve(__dirname, '..');
  const candidates = [
    {
      seed: process.env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR,
      installed: process.env.LA_E2E_CLI_EXTENSIONS_DIR || process.env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR,
    },
    {
      seed: path.join(projectRoot, '.vscode-test', 'prepared-extensions-local'),
      installed: path.join(projectRoot, '.vscode-test', 'prepared-extensions-local'),
    },
  ];
  for (const candidate of candidates) {
    if (!candidate.seed || !candidate.installed || !fs.existsSync(path.join(candidate.seed, 'prepared-extensions-content-manifest.json'))) {
      continue;
    }
    const env = {
      ...process.env,
      LA_E2E_CLI_PREPARED_EXTENSIONS_DIR: candidate.seed,
      LA_E2E_CLI_EXTENSIONS_DIR: candidate.installed,
      LA_E2E_RUNTIME_DEPS_ROOT: runtimeRoot,
    };
    try {
      return { env, ownership: resolveValidatedDotNetSetupScript(env) };
    } catch {
      // Continue only to another explicit prepared-extension candidate.
    }
  }
  return undefined;
}

function validDotNetPowerShellShape(inventory) {
  return {
    mode: 'command',
    noProfile: true,
    nonInteractive: true,
    noLogo: true,
    noExit: false,
    executionPolicyState: 'bypass',
    fileCount: 0,
    installDirCount: 0,
    filePath: '',
    installDirPath: '',
    ordered: true,
    forbiddenMode: false,
    unexpectedArgumentCount: 0,
    dotnetInstallCommand: {
      tls12Preamble: true,
      callOperatorCount: 2,
      scriptPath: inventory.script,
      installDirPath: path.join(inventory.runtimeRoot, 'DotNetSDK'),
      versionState: 'valid',
      verboseCount: 1,
      runtimeState: 'missing',
      architectureState: process.arch === 'arm64' ? 'arm64' : 'x64',
      ordered: true,
      unexpectedTokenCount: 0,
    },
  };
}

function summarizeDotNetSetupCandidates(classified, inventory, target) {
  const expectedExecutable = path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return classified
    .filter(({ record }) => path.basename(record.executablePath || '').toLowerCase() === 'powershell.exe')
    .map(({ record, role }) => ({
      role,
      parentPid: record.parentPid,
      metadataStatus: record.metadataStatus,
      executableMatches:
        typeof record.executablePath === 'string' &&
        path.resolve(record.executablePath).toLowerCase() === path.resolve(expectedExecutable).toLowerCase(),
      argumentCount: record.commandSummary?.argumentCount,
      scriptBasenames: record.commandSummary?.scriptOrModuleBasenames,
      scriptPathCount: record.commandSummary?.scriptPaths?.length,
      scriptPathMatches:
        record.commandSummary?.scriptPaths?.length === 1 &&
        path.resolve(record.commandSummary.scriptPaths[0]).toLowerCase() === path.resolve(inventory.script).toLowerCase(),
      payloadPathCount: record.commandSummary?.payloadPaths?.length,
      payloadScriptMatches:
        record.commandSummary?.payloadPaths?.some(
          (file) => path.resolve(file).toLowerCase() === path.resolve(inventory.script).toLowerCase()
        ) === true,
      payloadTargetMatches:
        record.commandSummary?.payloadPaths?.some((file) => path.resolve(file).toLowerCase() === path.resolve(target).toLowerCase()) ===
        true,
      powerShellShape: record.commandSummary?.powerShellShape
        ? {
            mode: record.commandSummary.powerShellShape.mode,
            noProfile: record.commandSummary.powerShellShape.noProfile,
            nonInteractive: record.commandSummary.powerShellShape.nonInteractive,
            noLogo: record.commandSummary.powerShellShape.noLogo,
            noExit: record.commandSummary.powerShellShape.noExit,
            executionPolicyState: record.commandSummary.powerShellShape.executionPolicyState,
            fileCount: record.commandSummary.powerShellShape.fileCount,
            installDirCount: record.commandSummary.powerShellShape.installDirCount,
            ordered: record.commandSummary.powerShellShape.ordered,
            forbiddenMode: record.commandSummary.powerShellShape.forbiddenMode,
            unexpectedArgumentCount: record.commandSummary.powerShellShape.unexpectedArgumentCount,
            filePathMatches:
              path.resolve(record.commandSummary.powerShellShape.filePath || '').toLowerCase() ===
              path.resolve(inventory.script).toLowerCase(),
            installDirPathMatches:
              path.resolve(record.commandSummary.powerShellShape.installDirPath || '').toLowerCase() === path.resolve(target).toLowerCase(),
            dotnetInstallCommand: record.commandSummary.powerShellShape.dotnetInstallCommand
              ? {
                  tls12Preamble: record.commandSummary.powerShellShape.dotnetInstallCommand.tls12Preamble,
                  callOperatorCount: record.commandSummary.powerShellShape.dotnetInstallCommand.callOperatorCount,
                  versionState: record.commandSummary.powerShellShape.dotnetInstallCommand.versionState,
                  verboseCount: record.commandSummary.powerShellShape.dotnetInstallCommand.verboseCount,
                  runtimeState: record.commandSummary.powerShellShape.dotnetInstallCommand.runtimeState,
                  architectureState: record.commandSummary.powerShellShape.dotnetInstallCommand.architectureState,
                  ordered: record.commandSummary.powerShellShape.dotnetInstallCommand.ordered,
                  unexpectedTokenCount: record.commandSummary.powerShellShape.dotnetInstallCommand.unexpectedTokenCount,
                  scriptPathMatches:
                    path.resolve(record.commandSummary.powerShellShape.dotnetInstallCommand.scriptPath || '').toLowerCase() ===
                    path.resolve(inventory.script).toLowerCase(),
                  installDirPathMatches:
                    path.resolve(record.commandSummary.powerShellShape.dotnetInstallCommand.installDirPath || '').toLowerCase() ===
                    path.resolve(target).toLowerCase(),
                }
              : null,
          }
        : undefined,
    }));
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
  module.exports.activate(f.context);
  const trigger = () => {
    fs.writeFileSync(path.join(f.launch.directory, 'shutdown.trigger'), '');
    const timer = [...intervals.values()].find((entry) => entry.ms === 100);
    assert.ok(timer);
    timer.callback();
  };
  return { exports: module.exports, trigger, intervals };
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

function cliRecorderHarness(f, install) {
  const exports = {};
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, 'fixtures/lifecycle-recorder/extension.js'), 'utf8'),
    {
      exports,
      require: (id) =>
        id === 'vscode' ? {} : id === '../../vscode-lifecycle-observer' ? { installLifecycleObserver: install } : require(id),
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
    const reload = recorder.deactivate();
    const teardown = activated.shutdown();
    assert.equal(reload, teardown, 'Reload and last teardown share the same awaited hook');
    assert.equal(calls, 0);
    await installFinished();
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
  'actual observer retains exact runtime 3.2.0 setup lineage and naturally closes without scenario retry',
  { skip: process.platform !== 'win32' },
  async () => {
    const f = fixture();
    const inventory = dotnetSetupInventory(f.root);
    const systemRoot = process.env.SystemRoot || path.join(f.root, 'Windows');
    Object.assign(f.launch.environment, inventory.env, { SystemRoot: systemRoot });
    const intermediate = {
      ...nativeRecord(850, '123456790'),
      parentPid: process.pid,
      executablePath: path.join(systemRoot, 'System32', 'cmd.exe'),
      commandSummary: {
        sha256: '1'.repeat(64),
        argumentCount: 2,
        safeMarkers: [],
        scriptOrModuleBasenames: ['cmd.exe'],
        argv0Path: '',
        payloadPaths: [],
      },
    };
    const setup = {
      ...nativeRecord(851, '123456793'),
      parentPid: intermediate.pid,
      executablePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      commandSummary: {
        sha256: '2'.repeat(64),
        argumentCount: 8,
        safeMarkers: [],
        scriptOrModuleBasenames: ['dotnet-install.ps1'],
        scriptPaths: [inventory.script],
        powerShellShape: validDotNetPowerShellShape(inventory),
        argv0Path: '',
        payloadPaths: [inventory.script, path.join(inventory.runtimeRoot, 'DotNetSDK')],
      },
    };
    const consoleHost = {
      ...nativeRecord(852, '123456792'),
      parentPid: intermediate.pid,
      executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
      commandSummary: {
        sha256: '3'.repeat(64),
        argumentCount: 2,
        safeMarkers: [],
        scriptOrModuleBasenames: ['conhost.exe'],
        argv0Path: '',
        payloadPaths: [],
      },
    };
    const originals = new Map([setup, consoleHost].map((record) => [record.pid, record]));
    let releaseReads = 0;
    const stop = scopedNativeReply(f.launch.directory, (ids, _ports, trees) => {
      if (trees.length) return { processes: [nativeRecord(process.pid), intermediate, setup, consoleHost] };
      if (ids.some((pid) => originals.has(pid))) {
        releaseReads++;
        return {
          processes: ids.map((pid) => {
            const original = originals.get(pid);
            return releaseReads === 1
              ? original
              : {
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
      observer = await observerHarness(f, async () => {}).install();
      await observer.shutdown();
      const shutdown = fs
        .readFileSync(observer.receipt, 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse)
        .find((record) => record.kind === 'shutdown');
      assert.ok(shutdown);
      assert.equal(releaseReads, 2);
      assert.deepEqual(
        shutdown.resources.wrapperRecords.map(({ pid, parentPid, role, installedScriptPath, installedScriptExtensionVersion }) => ({
          pid,
          parentPid,
          role,
          installedScriptPath,
          installedScriptExtensionVersion,
        })),
        [
          {
            pid: setup.pid,
            parentPid: intermediate.pid,
            role: 'dotnet-sdk-setup',
            installedScriptPath: inventory.script,
            installedScriptExtensionVersion: '3.2.0',
          },
          {
            pid: consoleHost.pid,
            parentPid: intermediate.pid,
            role: 'console-host-for-dotnet-sdk-setup',
            installedScriptPath: undefined,
            installedScriptExtensionVersion: undefined,
          },
        ]
      );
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

test('Linux scoped tree refuses globally incomplete native inventory even when the requested subtree claims completeness', async () => {
  const f = fixture();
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
  const stop = scopedNativeReply(f.launch.directory, (_ids, _ports, trees) =>
    trees.length
      ? {
          ownershipComplete: false,
          treeOwnershipComplete: true,
          processes: [linuxRecord],
        }
      : {}
  );
  try {
    await assert.rejects(observeProcessTree(f.launch.directory, process.pid, 'linux'), /globally incomplete/);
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
  assert.ok(source.includes('if (count < 0) { ownership_failed = 1; return; }'));
  assert.ok(source.includes('if (tree_count == TREE_RESPONSE_CAPACITY) { tree_complete = 0; break; }'));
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

test('wrapper admission rejects wrong scripts and unrelated PowerShell/conhost while release accepts exit, reuse, and owner departure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wrapper-admission-control-'));
  try {
    const inventory = dotnetSetupInventory(root);
    const extensionRoot = path.join(root, 'extensions');
    const systemRoot = path.join(root, 'Windows');
    const exactScript = path.join(
      extensionRoot,
      'ms-azuretools.vscode-azurelogicapps-1.0.0',
      'assets',
      'scripts',
      'get-child-processes.ps1'
    );
    const powershell = {
      ...nativeRecord(910, '910'),
      parentPid: 900,
      executablePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      commandSummary: {
        sha256: 'a'.repeat(64),
        argumentCount: 9,
        argv0Path: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        payloadPaths: [exactScript],
      },
    };
    const consoleHost = {
      ...nativeRecord(911, '911'),
      parentPid: 900,
      executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
      commandSummary: {
        sha256: 'b'.repeat(64),
        argumentCount: 2,
        argv0Path: `\\??\\${path.join(systemRoot, 'System32', 'conhost.exe')}`,
        payloadPaths: [],
      },
    };
    const wrongScript = {
      ...powershell,
      pid: 912,
      commandSummary: { ...powershell.commandSummary, payloadPaths: [path.join(extensionRoot, 'other.ps1')] },
    };
    const wrongHash = {
      ...powershell,
      pid: 914,
      commandSummary: { ...powershell.commandSummary, sha256: 'not-a-command-hash' },
    };
    const bareArgv0 = {
      ...powershell,
      pid: 915,
      commandSummary: { ...powershell.commandSummary, argv0Path: 'powershell.exe' },
    };
    const unrelatedConsole = { ...consoleHost, pid: 913, parentPid: 999 };
    const dotnetSetup = {
      ...powershell,
      pid: 916,
      parentPid: 901,
      commandSummary: {
        sha256: 'e'.repeat(64),
        argumentCount: 8,
        scriptOrModuleBasenames: ['dotnet-install.ps1'],
        scriptPaths: [inventory.script],
        powerShellShape: validDotNetPowerShellShape(inventory),
        argv0Path: '',
        payloadPaths: [inventory.script, path.join(inventory.runtimeRoot, 'DotNetSDK')],
      },
    };
    const dotnetConsole = {
      ...consoleHost,
      pid: 917,
      parentPid: 901,
      commandSummary: { ...consoleHost.commandSummary, sha256: 'f'.repeat(64) },
    };
    const wrongDotnetScript = {
      ...dotnetSetup,
      pid: 918,
      commandSummary: { ...dotnetSetup.commandSummary, scriptOrModuleBasenames: ['OtherSDK.ps1'] },
    };
    const wrongDotnetHash = {
      ...dotnetSetup,
      pid: 919,
      commandSummary: { ...dotnetSetup.commandSummary, sha256: '' },
    };
    const wrongDotnetPath = {
      ...dotnetSetup,
      pid: 922,
      commandSummary: { ...dotnetSetup.commandSummary, payloadPaths: [path.join(inventory.runtimeRoot, 'OtherSDK')] },
    };
    const foreignDotnetScript = {
      ...dotnetSetup,
      pid: 924,
      commandSummary: {
        ...dotnetSetup.commandSummary,
        scriptPaths: [path.join(root, 'attacker', 'dotnet-install.ps1')],
        payloadPaths: [path.join(root, 'attacker', 'dotnet-install.ps1'), path.join(inventory.runtimeRoot, 'DotNetSDK')],
      },
    };
    const duplicateDotnetScript = {
      ...dotnetSetup,
      pid: 925,
      commandSummary: {
        ...dotnetSetup.commandSummary,
        scriptPaths: [inventory.script, inventory.script],
      },
    };
    const traversalDotnetScript = {
      ...dotnetSetup,
      pid: 926,
      commandSummary: {
        ...dotnetSetup.commandSummary,
        scriptPaths: [`${path.dirname(inventory.script)}${path.sep}..${path.sep}install scripts${path.sep}dotnet-install.ps1`],
      },
    };
    const encodedDotnetScript = {
      ...dotnetSetup,
      pid: 927,
      commandSummary: {
        ...dotnetSetup.commandSummary,
        scriptPaths: [`${inventory.script}%2e`],
      },
    };
    const wrongCaseDotnetScript = {
      ...dotnetSetup,
      pid: 928,
      commandSummary: {
        ...dotnetSetup.commandSummary,
        scriptPaths: [inventory.script.toUpperCase()],
      },
    };
    const wrongDotnetParent = { ...dotnetConsole, pid: 923, parentPid: 999 };
    assert.deepEqual(
      classifyWrapperRecords(
        [
          powershell,
          consoleHost,
          wrongScript,
          unrelatedConsole,
          wrongHash,
          bareArgv0,
          dotnetSetup,
          dotnetConsole,
          wrongDotnetScript,
          wrongDotnetHash,
          wrongDotnetPath,
          wrongDotnetParent,
          foreignDotnetScript,
          duplicateDotnetScript,
          traversalDotnetScript,
          encodedDotnetScript,
          wrongCaseDotnetScript,
        ],
        {
          ...inventory.env,
          LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot,
          SystemRoot: systemRoot,
        }
      ).map(({ record, role }) => ({ pid: record.pid, role })),
      [
        { pid: 910, role: 'logicapps-child-process-probe' },
        { pid: 911, role: 'console-host-for-logicapps-child-process-probe' },
        { pid: 912, role: 'unrelated-extension-host-descendant' },
        { pid: 913, role: 'unrelated-extension-host-descendant' },
        { pid: 914, role: 'unrelated-extension-host-descendant' },
        { pid: 915, role: 'logicapps-child-process-probe' },
        { pid: 916, role: 'dotnet-sdk-setup' },
        { pid: 917, role: 'console-host-for-dotnet-sdk-setup' },
        { pid: 918, role: 'unrelated-extension-host-descendant' },
        { pid: 919, role: 'unrelated-extension-host-descendant' },
        { pid: 922, role: 'unrelated-extension-host-descendant' },
        { pid: 923, role: 'unrelated-extension-host-descendant' },
        { pid: 924, role: 'unrelated-extension-host-descendant' },
        { pid: 925, role: 'unrelated-extension-host-descendant' },
        { pid: 926, role: 'unrelated-extension-host-descendant' },
        { pid: 927, role: 'unrelated-extension-host-descendant' },
        { pid: 928, role: 'unrelated-extension-host-descendant' },
      ]
    );
    for (const [name, shape] of [
      [
        'command-comment-spoof',
        {
          ...validDotNetPowerShellShape(inventory),
          ordered: false,
          forbiddenMode: true,
          dotnetInstallCommand: {
            ...validDotNetPowerShellShape(inventory).dotnetInstallCommand,
            ordered: false,
            unexpectedTokenCount: 1,
          },
        },
      ],
      [
        'encoded-command',
        {
          ...validDotNetPowerShellShape(inventory),
          mode: 'encoded-command',
          ordered: false,
          forbiddenMode: true,
          unexpectedArgumentCount: 8,
          dotnetInstallCommand: null,
        },
      ],
      ['no-exit', { ...validDotNetPowerShellShape(inventory), noExit: true, forbiddenMode: true }],
      [
        'duplicate-call-operator',
        {
          ...validDotNetPowerShellShape(inventory),
          dotnetInstallCommand: { ...validDotNetPowerShellShape(inventory).dotnetInstallCommand, callOperatorCount: 3 },
        },
      ],
      [
        'missing-install-dir',
        {
          ...validDotNetPowerShellShape(inventory),
          dotnetInstallCommand: { ...validDotNetPowerShellShape(inventory).dotnetInstallCommand, installDirPath: '' },
        },
      ],
      [
        'trailing-token',
        {
          ...validDotNetPowerShellShape(inventory),
          dotnetInstallCommand: { ...validDotNetPowerShellShape(inventory).dotnetInstallCommand, unexpectedTokenCount: 1 },
        },
      ],
    ]) {
      const spoof = {
        ...dotnetSetup,
        pid: 940,
        commandSummary: {
          ...dotnetSetup.commandSummary,
          powerShellShape: shape,
          scriptPaths: [inventory.script],
          payloadPaths: [inventory.script, path.join(inventory.runtimeRoot, 'DotNetSDK')],
        },
      };
      assert.equal(
        classifyWrapperRecords([spoof], { ...inventory.env, SystemRoot: systemRoot })[0].role,
        'unrelated-extension-host-descendant',
        name
      );
    }
    assert.equal(wrapperProcessReleased(powershell, { pid: 910, metadataStatus: 'not-in-job' }), true);
    assert.equal(wrapperProcessReleased(powershell, { pid: 910, metadataStatus: 'not-in-containment' }), true);
    const reuseCases = [
      {
        original: {
          pid: 920,
          startTimeTicks: '920',
          identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: '920' },
          metadataStatus: 'captured',
          executablePath: path.win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          commandSummary: {
            sha256: 'c'.repeat(64),
            argv0Path: path.win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          },
        },
        reusedIdentity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: '999' },
      },
      {
        original: {
          pid: 921,
          startTimeTicks: '921',
          identity: {
            platform: 'linux',
            kind: 'linux-proc-start',
            startTimeTicks: '921',
            bootId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            clockTicksPerSecond: 100,
          },
          metadataStatus: 'captured',
          executablePath: '/usr/bin/pwsh',
          commandSummary: {
            sha256: 'd'.repeat(64),
            hashEncoding: 'linux-proc-cmdline-nul-bytes',
            argv0Path: '/usr/bin/pwsh',
          },
        },
        reusedIdentity: {
          platform: 'linux',
          kind: 'linux-proc-start',
          startTimeTicks: '999',
          bootId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          clockTicksPerSecond: 100,
        },
      },
    ];
    for (const { original, reusedIdentity } of reuseCases) {
      assert.equal(
        wrapperProcessReleased(original, {
          ...original,
          startTimeTicks: '999',
          identity: reusedIdentity,
          metadataStatus: 'captured',
        }),
        true,
        original.identity.platform
      );
      assert.equal(wrapperProcessReleased(original, { ...original }), false, original.identity.platform);
      assert.equal(
        wrapperProcessReleased(original, { ...original, metadataStatus: 'inspection-failed' }),
        false,
        original.identity.platform
      );
    }
    assert.deepEqual(
      compilerIsolationProof({
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      }),
      {
        source: 'contained-extension-host-environment',
        values: {
          UseSharedCompilation: 'false',
          DOTNET_CLI_USE_MSBUILD_SERVER: '0',
          MSBUILDDISABLENODEREUSE: '1',
        },
        verified: true,
      }
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validated DotNetSDK setup inventory rejects wrong installed path and hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-setup-inventory-'));
  try {
    const inventory = dotnetSetupInventory(root);
    assert.equal(resolveValidatedDotNetSetupScript(inventory.env).installedPath, inventory.script);
    fs.appendFileSync(inventory.script, '# tampered');
    assert.throws(() => resolveValidatedDotNetSetupScript(inventory.env), /hash differs|size differs/);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root);
    const unsafe = dotnetSetupInventory(root);
    const manifestPath = path.join(unsafe.env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR, 'prepared-extensions-content-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.extensions[0].files[0].path = '../dotnet-install.ps1';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => resolveValidatedDotNetSetupScript(unsafe.env), /path is unsafe|payload is ambiguous/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validated DotNetSDK setup inventory rejects installed script symlink/junction escape', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-setup-link-escape-'));
  try {
    const inventory = dotnetSetupInventory(root);
    const scriptsDirectory = path.dirname(inventory.script);
    const foreignDirectory = path.join(root, 'foreign-scripts');
    fs.mkdirSync(foreignDirectory);
    fs.copyFileSync(inventory.script, path.join(foreignDirectory, 'dotnet-install.ps1'));
    fs.rmSync(scriptsDirectory, { recursive: true, force: true });
    try {
      fs.symlinkSync(foreignDirectory, scriptsDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) {
        context.skip('This Windows account cannot create a directory junction for the setup-script escape control');
        return;
      }
      throw error;
    }
    assert.throws(() => resolveValidatedDotNetSetupScript(inventory.env), /must not traverse a link|path is foreign/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('DotNetSDK setup ownership requires exact inventory, payload, pairing, and parent lineage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-setup-ownership-'));
  try {
    const inventory = dotnetSetupInventory(root);
    const systemRoot = process.env.SystemRoot || path.join(root, 'Windows');
    inventory.env.SystemRoot = systemRoot;
    const extensionHost = { ...nativeRecord(930, '930'), parentPid: 10 };
    const intermediate = {
      ...nativeRecord(931, '931'),
      parentPid: extensionHost.pid,
      executablePath: path.join(systemRoot, 'System32', 'cmd.exe'),
    };
    const setup = {
      ...nativeRecord(932, '940'),
      parentPid: intermediate.pid,
      role: 'dotnet-sdk-setup',
      installedScriptExtensionId: inventory.ownership.extensionId,
      installedScriptPath: inventory.ownership.installedPath,
      installedScriptSHA256: inventory.ownership.sha256,
      installedScriptRelativePath: inventory.ownership.relativePath,
      installedScriptExtensionVersion: inventory.ownership.extensionVersion,
      commandArgumentCount: 8,
      commandScriptBasenames: ['dotnet-install.ps1'],
      commandScriptPaths: [inventory.script],
      powerShellShape: validDotNetPowerShellShape(inventory),
      commandPayloadPaths: [inventory.script, path.join(inventory.runtimeRoot, 'DotNetSDK')],
    };
    const consoleHost = {
      ...nativeRecord(933, '939'),
      parentPid: intermediate.pid,
      role: 'console-host-for-dotnet-sdk-setup',
    };
    const lineage = { processes: [setup, consoleHost, intermediate, extensionHost] };
    assert.doesNotThrow(() => assertDotNetSetupWrapperOwnership([setup, consoleHost], lineage, extensionHost.pid, inventory.env));
    for (const mutate of [
      (copy) => {
        copy[0].installedScriptPath = path.join(root, 'foreign', 'dotnet-install.ps1');
      },
      (copy) => {
        copy[0].installedScriptExtensionVersion = '3.2.1';
      },
      (copy) => {
        copy[0].installedScriptSHA256 = '0'.repeat(64);
      },
      (copy) => {
        copy[0].commandPayloadPaths = [path.join(inventory.runtimeRoot, 'OtherSDK')];
      },
      (copy) => {
        copy[0].commandScriptPaths = [path.join(root, 'attacker', 'dotnet-install.ps1')];
      },
      (copy) => {
        copy[0].commandScriptPaths = [inventory.script, inventory.script];
      },
      (copy) => {
        copy[1].parentPid = 999;
      },
    ]) {
      const wrappers = structuredClone([setup, consoleHost]);
      mutate(wrappers);
      assert.throws(() => assertDotNetSetupWrapperOwnership(wrappers, lineage, extensionHost.pid, inventory.env));
    }
    assert.throws(() =>
      assertDotNetSetupWrapperOwnership([setup, consoleHost], { processes: [setup, consoleHost] }, extensionHost.pid, inventory.env)
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('artifact-shaped runtime 3.2.0 command requires one exact setup and conhost pair', { skip: process.platform !== 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-setup-artifact-replay-'));
  try {
    const inventory = dotnetSetupInventory(root);
    const systemRoot = process.env.SystemRoot;
    const target = path.join(inventory.runtimeRoot, 'DotNetSDK');
    const owner = {
      ...nativeRecord(949, '949'),
      parentPid: process.pid,
      executablePath: process.execPath,
    };
    const intermediate = {
      ...nativeRecord(950, '950'),
      parentPid: owner.pid,
      executablePath: path.join(systemRoot, 'System32', 'cmd.exe'),
    };
    const setup = {
      ...nativeRecord(951, '951'),
      parentPid: intermediate.pid,
      executablePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      commandSummary: {
        sha256: 'a'.repeat(64),
        argumentCount: 8,
        safeMarkers: [],
        scriptOrModuleBasenames: ['powershell.exe', 'dotnet-install.ps1'],
        scriptPaths: [inventory.script],
        payloadPaths: [inventory.script, target],
        powerShellShape: validDotNetPowerShellShape(inventory),
        argv0Path: '',
      },
    };
    const consoleHost = {
      ...nativeRecord(952, '952'),
      parentPid: intermediate.pid,
      executablePath: path.join(systemRoot, 'System32', 'conhost.exe'),
    };
    const environment = { ...inventory.env, SystemRoot: systemRoot };
    const exactRecords = classifyWrapperRecords([owner, intermediate, setup, consoleHost], environment);
    assert.equal(exactRecords.find(({ record }) => record.pid === setup.pid).role, 'dotnet-sdk-setup');
    assert.equal(exactRecords.find(({ record }) => record.pid === consoleHost.pid).role, 'console-host-for-dotnet-sdk-setup');
    assert.doesNotThrow(() => assertExactDotNetSetupPair(exactRecords, [owner, intermediate, setup, consoleHost], environment));
    const sanitized = sanitizeContainedProcessDiagnostics([setup], environment, 'win32');
    assert.equal(sanitized.valid, true);
    assert.deepEqual(sanitized.processes[0].commandSummary.powerShellShape.dotnetInstallCommand, {
      ...validDotNetPowerShellShape(inventory).dotnetInstallCommand,
    });

    const safeDiagnostic = JSON.stringify(summarizeDotNetSetupCandidates(exactRecords, inventory, target));
    assert.equal(safeDiagnostic.includes(root), false, 'DotNet setup mismatch diagnostics must not serialize temporary paths');
    assert.equal(safeDiagnostic.includes(inventory.script), false, 'DotNet setup mismatch diagnostics must not serialize the script path');
    assert.equal(safeDiagnostic.includes(target), false, 'DotNet setup mismatch diagnostics must not serialize the install target');

    for (const records of [
      [owner, intermediate, setup],
      [owner, intermediate, setup, consoleHost, { ...consoleHost, pid: 953, startTimeTicks: '953' }],
      [owner, intermediate, setup, { ...consoleHost, parentPid: owner.pid }],
    ]) {
      const classified = classifyWrapperRecords(records, environment);
      assert.throws(() => assertExactDotNetSetupPair(classified, records, environment));
    }

    for (const mutate of [
      (copy) => {
        copy.commandSummary.powerShellShape.dotnetInstallCommand.tls12Preamble = false;
      },
      (copy) => {
        copy.commandSummary.powerShellShape.dotnetInstallCommand.scriptPath = path.join(root, 'attacker', 'dotnet-install.ps1');
      },
      (copy) => {
        copy.commandSummary.powerShellShape.dotnetInstallCommand.unexpectedTokenCount = 1;
      },
      (copy) => {
        copy.commandSummary.powerShellShape.dotnetInstallCommand.runtimeState = 'dotnet';
      },
    ]) {
      const spoof = structuredClone(setup);
      mutate(spoof);
      assert.equal(
        classifyWrapperRecords([owner, intermediate, spoof, consoleHost], environment).find(({ record }) => record.pid === spoof.pid).role,
        'unrelated-extension-host-descendant'
      );
    }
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
  'real cp.exec runtime 3.2.0 command binds its prepared script and exact wrapper pair',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async (context) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-exec-dotnet-setup-'));
    const runtimeRoot = path.join(root, 'runtime-dependencies');
    const prepared = findPreparedDotNetSetupEnvironment(runtimeRoot);
    if (!prepared) {
      fs.rmSync(root, { recursive: true, force: true });
      if (process.env.TF_BUILD) {
        assert.fail('ADO Windows lifecycle controls require the verified prepared .NET runtime extension');
      }
      context.skip('Verified prepared .NET runtime extension is unavailable for the real invocation control');
      return;
    }
    const inventory = {
      env: prepared.env,
      runtimeRoot,
      script: prepared.ownership.installedPath,
      ownership: prepared.ownership,
    };
    const systemRoot = process.env.SystemRoot;
    const target = path.join(runtimeRoot, 'DotNetSDK');
    const stopFile = path.join(root, 'stop-invocations');
    fs.mkdirSync(path.join(target, 'sdk', '10.0.403'), { recursive: true });
    const commandBody =
      `& { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol ` +
      `-bor [Net.SecurityProtocolType]::Tls12; & ${powershellSingleQuoted(inventory.script)} ` +
      `-InstallDir ${powershellSingleQuoted(target)} -Version 10.0.403 -Verbose -Architecture ${
        process.arch === 'arm64' ? 'arm64' : 'x64'
      } }`;
    const command = `powershell.exe -NoProfile -NonInteractive -NoLogo -ExecutionPolicy bypass -Command "${commandBody}"`;
    const childScript = [
      "const fs=require('node:fs');const {exec}=require('node:child_process');",
      `const command=${JSON.stringify(command)};const stop=${JSON.stringify(stopFile)};`,
      'const run=()=>exec(command,()=>{if(!fs.existsSync(stop))setTimeout(run,25);});',
      'setTimeout(run,100);',
      'console.log(JSON.stringify({pid:process.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR}));',
      'process.stdin.once("data",()=>process.exit(0));',
      'process.stdin.resume();',
    ].join('');
    const environment = { ...prepared.env, SystemRoot: systemRoot };
    const launch = spawnContainedProcess(process.execPath, ['-e', childScript], { env: environment });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('cp.exec DotNetSDK setup control did not start')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const classificationDeadline = Date.now() + 5_000;
      let classified = [];
      let bestClassified = [];
      do {
        const tree = await observeProcessTree(line.directory, line.pid);
        classified = classifyWrapperRecords(tree.processes, environment);
        if (classified.some(({ role }) => role === 'dotnet-sdk-setup')) {
          bestClassified = classified;
        }
        if (
          !classified.some(({ role }) => role === 'dotnet-sdk-setup') ||
          !classified.some(({ role }) => role === 'console-host-for-dotnet-sdk-setup')
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      } while (
        (!classified.some(({ role }) => role === 'dotnet-sdk-setup') ||
          !classified.some(({ role }) => role === 'console-host-for-dotnet-sdk-setup')) &&
        Date.now() < classificationDeadline
      );
      if (!classified.some(({ role }) => role === 'dotnet-sdk-setup') && bestClassified.length > 0) {
        classified = bestClassified;
      }
      const setup = classified.find(({ role }) => role === 'dotnet-sdk-setup');
      assert.ok(
        setup,
        `Real cp.exec .NET setup was not classified. Safe candidates=${JSON.stringify(
          summarizeDotNetSetupCandidates(classified, inventory, target)
        )}`
      );
      if (!classified.some(({ role }) => role === 'console-host-for-dotnet-sdk-setup') && !process.env.TF_BUILD) {
        fs.writeFileSync(stopFile, 'stop');
        await waitForWrapperRelease({ directory: line.directory, originals: [setup.record] });
        context.skip('This local launch attached PowerShell to an existing console; ADO must observe the exact paired conhost');
        return;
      }
      assertExactDotNetSetupPair(
        classified,
        classified.map(({ record }) => record),
        environment
      );
      assert.equal(setup.ownership.dotnetSetupScript.extensionVersion, '3.2.0');
      assert.equal(setup.ownership.dotnetSetupScript.installedPath, inventory.script);
      assert.deepEqual(
        setup.record.commandSummary.scriptOrModuleBasenames.filter((basename) => /\.ps1$/i.test(basename)),
        ['dotnet-install.ps1']
      );
      assert.deepEqual(setup.record.commandSummary.scriptPaths, [inventory.script]);
      assert.deepEqual(
        setup.record.commandSummary.payloadPaths.map((file) => path.resolve(file)),
        [path.resolve(inventory.script), path.resolve(target)]
      );
      const setupWrappers = classified
        .filter(({ role }) => ['dotnet-sdk-setup', 'console-host-for-dotnet-sdk-setup'].includes(role))
        .map(({ record }) => record);
      const intermediate = classified.find(({ record }) => record.pid === setup.record.parentPid)?.record;
      assert.ok(intermediate, 'Real cp.exec DotNetSDK setup intermediate parent was not retained');
      assert.equal(path.basename(intermediate.executablePath || '').toLowerCase(), 'cmd.exe');
      assert.equal(intermediate.parentPid, line.pid, 'Real cp.exec DotNetSDK setup intermediate parent did not belong to the test owner');
      fs.writeFileSync(stopFile, 'stop');
      const released = await waitForWrapperRelease({ directory: line.directory, originals: setupWrappers });
      assert.ok(
        released.processes.every((record) =>
          wrapperProcessReleased(
            setupWrappers.find((original) => original.pid === record.pid),
            record
          )
        )
      );
    } finally {
      if (!fs.existsSync(stopFile)) fs.writeFileSync(stopFile, 'stop');
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'real PowerShell current-command spoof cannot claim verified runtime setup paths or leak raw command content',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-exec-dotnet-spoof-'));
    const inventory = dotnetSetupInventory(root);
    const target = path.join(inventory.runtimeRoot, 'DotNetSDK');
    const secret = 'TOP-SECRET-CREDENTIAL';
    const commandText =
      `& { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol ` +
      `-bor [Net.SecurityProtocolType]::Tls12; & ${powershellSingleQuoted(inventory.script)} ` +
      `-InstallDir ${powershellSingleQuoted(target)} -Version 10.0.403 -Verbose -Architecture ${
        process.arch === 'arm64' ? 'arm64' : 'x64'
      }; Start-Sleep -Milliseconds 700 } # ${secret}`;
    const command = `powershell.exe -NoProfile -NonInteractive -NoLogo -ExecutionPolicy Bypass -Command "${commandText}"`;
    const childScript = [
      "const {exec}=require('node:child_process');",
      `setTimeout(()=>exec(${JSON.stringify(command)}),200);`,
      'console.log(JSON.stringify({pid:process.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR}));',
      'process.stdin.once("data",()=>process.exit(0));',
      'process.stdin.resume();',
    ].join('');
    const environment = { ...process.env, ...inventory.env, SystemRoot: process.env.SystemRoot };
    const launch = spawnContainedProcess(process.execPath, ['-e', childScript], { env: environment });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('PowerShell command spoof control did not start')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const deadline = Date.now() + 2_000;
      let powershell;
      do {
        const tree = await observeProcessTree(line.directory, line.pid);
        powershell = tree.processes.find(
          (record) =>
            path.basename(record.executablePath || '').toLowerCase() === 'powershell.exe' &&
            record.commandSummary?.powerShellShape?.mode === 'command'
        );
        if (!powershell) await new Promise((resolve) => setTimeout(resolve, 50));
      } while (!powershell && Date.now() < deadline);
      assert.ok(powershell, 'Real PowerShell command spoof was not observed');
      assert.equal(powershell.commandSummary.powerShellShape.forbiddenMode, true);
      assert.equal(powershell.commandSummary.powerShellShape.dotnetInstallCommand.ordered, false);
      assert.equal(powershell.commandSummary.powerShellShape.dotnetInstallCommand.scriptPath, '');
      assert.notEqual(classifyWrapperRecords([powershell], environment)[0].role, 'dotnet-sdk-setup');
      const privacyObservation = await observeProcesses(line.directory, [powershell.pid]);
      const rawReceipt = fs.readFileSync(privacyObservation.receipt, 'utf8');
      assert.equal(rawReceipt.includes(secret), false);
      assert.equal(rawReceipt.includes(inventory.script), false);
      assert.equal(rawReceipt.includes(target), false);
      await waitForWrapperRelease({ directory: line.directory, originals: [powershell] });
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
      const sanitized = sanitizeContainedProcessDiagnostics([record], { SystemRoot: process.env.SystemRoot }, 'win32');
      assert.equal(sanitized.valid, true);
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
