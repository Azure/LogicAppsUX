/* global clearInterval, module, process, require, setInterval, setTimeout */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { validOriginalIdentity, sameOriginalIdentity, originalProcessReleased } = require('./vscode-lifecycle-identity');
const { createDiagnosticProducer, diagnosticBinding } = require('./e2e-cli-diagnostics');
const stagedDotnet = require('./vscode-staged-dotnet');

const extensionId = 'ms-azuretools.vscode-azurelogicapps';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runtimeStartupTimeoutMs = 120_000;
const lineageObservationCapacity = 64;
const backgroundProcessTreeIncompleteRetryTimeoutMs = 500;
const nativeStartupIdentityWindowPolls = 20;
const nativeOwnedTreeObservationIntervalMs = 100;
const forcedProcessTreeIncompleteRetryMarginMs = 500;
const forcedProcessTreeIncompleteRetryTimeoutMs =
  nativeStartupIdentityWindowPolls * nativeOwnedTreeObservationIntervalMs + forcedProcessTreeIncompleteRetryMarginMs;
const compilerIsolationEnvironment = Object.freeze({
  UseSharedCompilation: 'false',
  DOTNET_CLI_USE_MSBUILD_SERVER: '0',
  MSBUILDDISABLENODEREUSE: '1',
});

function compilerIsolationProof(env) {
  const values = Object.fromEntries(Object.keys(compilerIsolationEnvironment).map((key) => [key, env[key] ?? '']));
  return {
    source: 'contained-extension-host-environment',
    values,
    verified: Object.entries(compilerIsolationEnvironment).every(([key, value]) => env[key] === value),
  };
}

function retainLineageObservation(observations, observation, signature, previousSignature, force = false) {
  if (!force && signature === previousSignature) {
    fs.rmSync(observation.receipt, { force: true });
    return previousSignature;
  }
  while (observations.length >= lineageObservationCapacity) {
    const dropped = observations.shift();
    fs.rmSync(dropped?.receipt, { force: true });
  }
  observations.push(observation);
  return signature;
}

// Supplemental MSN correlation only. Read the two existing complete population
// receipts; never scan again, admit candidates into ownedProcesses, or terminate.
function readMsnRuntimeCandidates(env, observerPid = process.pid) {
  const directory = env.LA_E2E_CLI_MSN_DIAGNOSTICS_DIR;
  assert.ok(path.isAbsolute(directory || ''), 'MSN diagnostic directory unavailable');
  const root = fs.realpathSync(env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT);
  assert.equal(fs.realpathSync(directory), path.resolve(directory), 'MSN diagnostic directory traverses a link');
  const candidates = new Map();
  for (const stage of ['before-task-teardown', 'after-task-teardown']) {
    const file = path.join(directory, `${stage}.json`);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 262144, 'MSN population receipt unavailable or oversized');
    const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(
      receipt.schemaVersion === 1 &&
        receipt.stage === stage &&
        receipt.processObservationAvailable === true &&
        receipt.observerPid === observerPid &&
        receipt.observerIdentities?.length === 1 &&
        receipt.observerIdentities[0].pid === observerPid &&
        receipt.dependencyRoot === root &&
        Number.isFinite(Date.parse(receipt.observedAt)) &&
        Array.isArray(receipt.dependencyCandidateAncestry) &&
        receipt.dependencyCandidateAncestry.length <= 12,
      'MSN population receipt differs from the current host/root'
    );
    for (const record of receipt.dependencyCandidateAncestry) {
      assert.ok(
        Number.isSafeInteger(record.pid) &&
          record.pid > 0 &&
          Number.isSafeInteger(record.parentPid) &&
          record.parentPid > 0 &&
          typeof record.creationIdentity === 'string' &&
          record.creationIdentity.length <= 128 &&
          path.isAbsolute(record.executable || ''),
        'MSN candidate identity unavailable'
      );
      const relative = path.relative(root, record.executable);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'MSN candidate outside current dependency root');
      const key = `${record.pid}:${record.creationIdentity}`;
      const existing = candidates.get(key);
      candidates.set(key, {
        pid: record.pid,
        parentPid: record.parentPid,
        birth: record.creationIdentity,
        executable: record.executable,
        selected: stage === 'before-task-teardown' ? 1 : existing ? 3 : 2,
      });
    }
  }
  assert.ok(candidates.size <= 12, 'MSN candidate union exceeds diagnostic bound');
  return [...candidates.values()];
}

async function observeMsnRuntimeCandidates({ env, trace, observe, candidates, stage, capturedPids = [] }) {
  if (env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE !== 'msn-weather-run') return undefined;
  const emit = (operation, status, details) => {
    try {
      trace.emit(operation, status, details);
    } catch {
      // Even a broken secondary sink must not mask original product failure.
    }
  };
  try {
    candidates ??= readMsnRuntimeCandidates(env);
    const ids = [...new Set(candidates.flatMap(({ pid, parentPid }) => [pid, parentPid]))];
    // The existing Request host/status endpoint is 7071: scoped listener query
    // only, never HTTP success or port-release acceptance.
    const native = await observe(ids, [7071]);
    emit('scoped-process-capture', 'sample', {
      state: { optionIndex: stage, count: candidates.length, expectedCount: capturedPids.length, durationMs: 10000 },
    });
    for (const candidate of candidates) {
      const record = native.processes.find(({ pid }) => pid === candidate.pid);
      assert.ok(record, 'Native MSN candidate response incomplete');
      emit('scoped-process-capture', 'sample', {
        state: {
          optionIndex: stage,
          pid: candidate.pid,
          parentPid: candidate.parentPid,
          selected: candidate.selected,
          text: candidate.birth,
          birth: JSON.stringify(record.identity),
          executable: candidate.executable,
          matches: capturedPids.includes(candidate.pid),
          observed: record.metadataStatus,
          // Exact native birth is independently hashed, not rounded into a
          // claimed match with the population provider's different clock form.
          lastState: {
            pid: record.pid,
            parentPid: record.parentPid,
            observed: record.metadataStatus,
          },
        },
      });
    }
    for (const record of native.processes.filter((record) => !candidates.some(({ pid }) => pid === record.pid))) {
      emit('scoped-process-capture', 'sample', {
        state: {
          optionIndex: stage,
          pid: record.pid,
          parentPid: record.parentPid,
          birth: JSON.stringify(record.identity),
          observed: record.metadataStatus,
          matches: capturedPids.includes(record.pid),
        },
      });
    }
    emit('scoped-socket-bind-release', 'sample', {
      state: { optionIndex: stage, selected: 7071, count: native.listeners?.length ?? 0, complete: Array.isArray(native.listeners) },
    });
    for (const listener of native.listeners || []) {
      emit('scoped-socket-bind-release', 'sample', {
        state: { optionIndex: stage, selected: listener.port, pid: listener.pid, matches: listener.matchedRoot, observed: true },
      });
    }
    return candidates;
  } catch (error) {
    emit('scoped-process-capture', 'sample-unavailable', {
      state: { optionIndex: stage, text: 'msn-current-population-or-native-correlation-unavailable' },
      error,
    });
    return undefined;
  }
}

function readRealJson(file) {
  assert.ok(fs.lstatSync(file).isFile() && !fs.lstatSync(file).isSymbolicLink(), 'Lifecycle receipt must be a real file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function observeProcesses(directory, pids, ports = [], options = {}) {
  const ids = [...new Set(pids)];
  const expectedIds = [...ids].sort((a, b) => a - b);
  const pause = options.delay ?? delay;
  const stabilizationTimeoutMs = options.stabilizationTimeoutMs ?? 2500;
  assert.ok(ids.length <= 64 && ids.every((pid) => Number.isSafeInteger(pid) && pid > 0), 'Invalid scoped PID request');
  assert.ok(ports.length <= 64 && ports.every((port) => Number.isSafeInteger(port) && port > 0 && port <= 65535));
  let stabilizationDeadline;
  for (;;) {
    const request = path.join(directory, `${crypto.randomUUID()}.request`);
    // Publish a complete request atomically; the retained owner polls concurrently.
    fs.writeFileSync(`${request}.tmp`, [...ids, ...ports.map((port) => `port:${port}`)].join('\n'), { flag: 'wx' });
    fs.renameSync(`${request}.tmp`, request);
    const response = `${request}.response`;
    const responseDeadline = stabilizationDeadline ?? Date.now() + 10_000;
    while (!fs.existsSync(response)) {
      if (Date.now() >= responseDeadline) {
        assert.fail(
          stabilizationDeadline
            ? 'Native PID identity did not stabilize before the dedicated deadline'
            : 'Retained native owner did not answer the scoped PID request'
        );
      }
      await pause(50);
    }
    const native = readRealJson(response);
    if (stabilizationDeadline && Date.now() >= stabilizationDeadline) {
      assert.fail('Native PID identity did not stabilize before the dedicated deadline');
    }
    assert.ok(Number.isFinite(Date.parse(native.observedAtUtc)), 'Native observation timestamp unavailable');
    assert.ok(Array.isArray(native.processes) && native.processes.length === ids.length, 'Native observer returned incomplete PID data');
    assert.deepEqual(
      native.processes.map((record) => record.pid).sort((a, b) => a - b),
      expectedIds,
      'Native observer returned different PIDs'
    );
    assert.ok(
      process.platform === 'linux' ? native.ownershipComplete === true : native.ownershipComplete !== false,
      'Native retained ancestry observation is incomplete'
    );
    if (ports.length) {
      assert.deepEqual(native.requestedPorts, ports, 'Native current listener proof unavailable');
      assert.ok(Array.isArray(native.listeners), 'Native current listener proof unavailable');
    }
    const hasProvisional = native.processes.some((record) => record.metadataStatus === 'identity-provisional');
    const retryable = native.processes.every((record) => ['captured', 'identity-provisional'].includes(record.metadataStatus));
    if (!hasProvisional || !retryable) {
      return { receipt: response, ...native };
    }
    fs.rmSync(response, { force: true });
    stabilizationDeadline ??= Date.now() + stabilizationTimeoutMs;
    assert.ok(Date.now() < stabilizationDeadline, 'Native PID identity did not stabilize before the dedicated deadline');
    await pause(50);
  }
}

function assertParentChildLifetime(parent, child) {
  assert.ok(BigInt(parent.startTimeTicks) <= BigInt(child.startTimeTicks), 'Native process-tree parent postdates child identity');
  if (parent.historicalRecord === true) {
    assert.ok(
      /^[0-9]{1,24}$/.test(parent.historicalExitTimeTicks) &&
        parent.exitProof?.source === 'GetProcessTimes' &&
        parent.exitProof.exitTimeTicks === parent.historicalExitTimeTicks &&
        BigInt(child.startTimeTicks) < BigInt(parent.historicalExitTimeTicks),
      'Native historical parent lifetime does not overlap child creation'
    );
  }
}

function selectParentRecordForChild(records, parentPid, child, platform = process.platform) {
  const candidates = records.filter((candidate) => {
    if (candidate.pid !== parentPid || !validOriginalIdentity(candidate, platform)) return false;
    if (BigInt(candidate.startTimeTicks) > BigInt(child.startTimeTicks)) return false;
    if (candidate.historicalRecord === true) {
      return (
        /^[0-9]{1,24}$/.test(candidate.historicalExitTimeTicks) &&
        candidate.exitProof?.source === 'GetProcessTimes' &&
        candidate.exitProof.exitTimeTicks === candidate.historicalExitTimeTicks &&
        BigInt(child.startTimeTicks) < BigInt(candidate.historicalExitTimeTicks)
      );
    }
    return true;
  });
  assert.ok(candidates.length <= 1, 'Native historical parent identity is ambiguous for child creation');
  return candidates[0];
}

async function observeProcessTree(directory, rootPid, platform = process.platform, options = {}) {
  assert.ok(Number.isSafeInteger(rootPid) && rootPid > 0, 'Invalid scoped process-tree root');
  const pause = options.delay ?? delay;
  const incompleteTreeStabilizationTimeoutMs =
    options.incompleteTreeStabilizationTimeoutMs ?? backgroundProcessTreeIncompleteRetryTimeoutMs;
  assert.ok(
    Number.isFinite(incompleteTreeStabilizationTimeoutMs) && incompleteTreeStabilizationTimeoutMs >= 0,
    'Invalid process-tree stabilization timeout'
  );
  const incompleteTreeDeadline = Date.now() + incompleteTreeStabilizationTimeoutMs;
  for (;;) {
    const request = path.join(directory, `${crypto.randomUUID()}.request`);
    fs.writeFileSync(`${request}.tmp`, `tree:${rootPid}`, { flag: 'wx' });
    fs.renameSync(`${request}.tmp`, request);
    const response = `${request}.response`;
    const responseDeadline = Date.now() + 10_000;
    while (!fs.existsSync(response)) {
      assert.ok(Date.now() < responseDeadline, 'Retained native owner did not answer the scoped process-tree request');
      await pause(50);
    }
    const native = readRealJson(response);
    assert.deepEqual(native.requestedTrees, [rootPid], 'Native process-tree root differs');
    if (platform === 'linux') {
      assert.equal(native.ownershipComplete, true, 'Native process-tree inventory is globally incomplete');
    }
    if (native.treeOwnershipComplete === false) {
      if (Date.now() >= incompleteTreeDeadline) {
        assert.equal(native.treeOwnershipComplete, true, 'Native process-tree ancestry is incomplete');
      }
      fs.rmSync(response, { force: true });
      await pause(25);
      continue;
    }
    assert.equal(native.treeOwnershipComplete, true, 'Native process-tree ancestry is incomplete');
    assert.notEqual(native.treeCompleteness, 'unknown', 'Native process-tree completeness remains best-effort/unknown');
    assert.ok(Number.isFinite(Date.parse(native.observedAtUtc)), 'Native process-tree timestamp unavailable');
    assert.ok(Array.isArray(native.processes), 'Native process-tree records unavailable');
    const rootCandidates = native.processes.filter((record) => record.pid === rootPid && record.historicalRecord !== true);
    assert.equal(rootCandidates.length, 1, 'Native process-tree root identity is ambiguous');
    const root = rootCandidates[0];
    assert.ok(
      root?.metadataStatus === 'captured' && validOriginalIdentity(root, platform),
      'Native process-tree root identity unavailable'
    );
    for (const record of native.processes) {
      assert.ok(
        ['captured', 'exited'].includes(record.metadataStatus) &&
          validOriginalIdentity(record, platform) &&
          typeof record.executablePath === 'string' &&
          path.isAbsolute(record.executablePath) &&
          /^[a-f0-9]{64}$/.test(record.commandSummary?.sha256),
        'Native process-tree identity incomplete'
      );
      if (record.pid === rootPid) continue;
      const visited = new Set();
      let current = record;
      while (current.pid !== rootPid) {
        assert.ok(!visited.has(current.pid), 'Native process-tree ancestry cycle');
        visited.add(current.pid);
        const parent = selectParentRecordForChild(native.processes, current.parentPid, current, platform);
        assert.ok(parent, 'Native process-tree intermediate parent unavailable');
        assertParentChildLifetime(parent, current);
        current = parent;
      }
    }
    return { receipt: response, ...native };
  }
}

async function observeRetainedParentIdentity(env, binding, dependencies = {}) {
  if (!env.LA_E2E_LIFECYCLE_PARENT_DIR) {
    return undefined;
  }
  const observe = dependencies.observeProcesses || observeProcesses;
  const readJson = dependencies.readRealJson || readRealJson;
  const pause = dependencies.delay || delay;
  const parentBinding = readJson(path.join(env.LA_E2E_LIFECYCLE_PARENT_DIR, 'binding.json'));
  assert.equal(parentBinding.invocation, env.LA_E2E_LIFECYCLE_PARENT_INVOCATION);
  let firstError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const native = await observe(env.LA_E2E_LIFECYCLE_PARENT_DIR, [process.pid, binding.rootPid]);
      assert.ok(
        native.processes.every((record) => record.metadataStatus === 'captured' && validOriginalIdentity(record, process.platform)),
        'Nested host lacks retained outer native ownership'
      );
      return { ...native, binding: parentBinding };
    } catch (error) {
      firstError ??= error;
      if (attempt === 0) {
        await pause(100);
      }
    }
  }
  throw firstError;
}

const normalize = (file) => (process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file));

function isPotentialIndependentRoslyn(record, env) {
  const installed = env.LA_E2E_CLI_EXTENSIONS_DIR;
  if (!installed || !path.isAbsolute(installed) || typeof record.executablePath !== 'string' || !path.isAbsolute(record.executablePath)) {
    return false;
  }
  const relative = path.relative(installed, record.executablePath).replace(/\\/g, '/');
  return /^ms-dotnettools\.csharp-[^/]+\/\.roslyn\/Microsoft\.CodeAnalysis\.LanguageServer(?:\.exe)?$/i.test(relative);
}

function exactOwnedRelativePath(file, root, pattern) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !root || !path.isAbsolute(root)) return false;
  const relative = path.relative(root, file).replace(/\\/g, '/');
  return !!relative && !relative.startsWith('../') && !path.isAbsolute(relative) && pattern.test(relative);
}

function exactCommandIdentity(record) {
  return (
    typeof record.executablePath === 'string' &&
    path.isAbsolute(record.executablePath) &&
    /^[a-f0-9]{64}$/.test(record.commandSummary?.sha256 || '') &&
    typeof record.commandSummary?.argv0Path === 'string' &&
    normalize(record.commandSummary.argv0Path) === normalize(record.executablePath)
  );
}

function trustedCommandIdentity(record) {
  return (
    typeof record.executablePath === 'string' &&
    path.isAbsolute(record.executablePath) &&
    /^[a-f0-9]{64}$/.test(record.commandSummary?.sha256 || '')
  );
}

function classifyWrapperRecords(records, env) {
  const extensionRoot = env.LA_E2E_CLI_EXTENSIONS_DIR;
  const systemRoot = env.SystemRoot || process.env.SystemRoot;
  const runtimeRoot = env.LA_E2E_RUNTIME_DEPS_ROOT;
  const programFiles = env.ProgramFiles || process.env.ProgramFiles;
  const probes = new Set(
    records
      .filter(
        (record) =>
          trustedCommandIdentity(record) &&
          exactOwnedRelativePath(record.executablePath, systemRoot, /^System32\/WindowsPowerShell\/v1\.0\/powershell\.exe$/i) &&
          record.commandSummary?.payloadPaths?.some((file) =>
            exactOwnedRelativePath(
              file,
              extensionRoot,
              /^ms-azuretools\.vscode-azurelogicapps-[^/]+\/assets\/scripts\/get-child-processes\.ps1$/i
            )
          )
      )
      .map((record) => record.pid)
  );
  const compilers = new Set(
    records
      .filter(
        (record) =>
          exactCommandIdentity(record) &&
          record.commandSummary?.argumentCount === 2 &&
          (exactOwnedRelativePath(record.executablePath, runtimeRoot, /^DotNetSDK\/sdk\/[^/]+\/Roslyn\/bincore\/VBCSCompiler\.exe$/i) ||
            exactOwnedRelativePath(record.executablePath, programFiles, /^dotnet\/sdk\/[^/]+\/Roslyn\/bincore\/VBCSCompiler\.exe$/i))
      )
      .map((record) => record.pid)
  );
  const installers = new Set(
    records
      .filter(
        (record) =>
          trustedCommandIdentity(record) &&
          (record.commandSummary?.installerScript === 'logicapps-dotnet-sdk' ||
            record.commandSummary?.installerScript === 'dotnet-install' ||
            record.commandSummary?.installerScript === 'ambiguous' ||
            record.commandSummary?.powerShellShape?.installerScript === 'logicapps-dotnet-sdk' ||
            record.commandSummary?.powerShellShape?.installerScript === 'dotnet-install' ||
            record.commandSummary?.powerShellShape?.installerScript === 'ambiguous' ||
            record.commandSummary?.scriptOrModuleBasenames?.some((basename) =>
              ['dotnetsdk.ps1', 'dotnetsdk.sh', 'dotnet-install.ps1', 'dotnet-install.sh'].includes(basename.toLowerCase())
            ))
      )
      .map((record) => record.pid)
  );
  const probeParents = new Set(records.filter((record) => probes.has(record.pid)).map((record) => record.parentPid));
  const installerParents = new Set(records.filter((record) => installers.has(record.pid)).map((record) => record.parentPid));
  return records.map((record) => {
    const role = probes.has(record.pid)
      ? 'logicapps-child-process-probe'
      : installers.has(record.pid)
        ? 'dependency-bootstrap-installer'
        : compilers.has(record.pid)
          ? 'dotnet-shared-compiler'
          : trustedCommandIdentity(record) &&
              compilers.has(record.parentPid) &&
              exactOwnedRelativePath(record.executablePath, systemRoot, /^System32\/conhost\.exe$/i)
            ? 'console-host-for-dotnet-shared-compiler'
            : trustedCommandIdentity(record) &&
                installerParents.has(record.parentPid) &&
                exactOwnedRelativePath(record.executablePath, systemRoot, /^System32\/conhost\.exe$/i)
              ? 'console-host-for-dependency-bootstrap-installer'
              : trustedCommandIdentity(record) &&
                  probeParents.has(record.parentPid) &&
                  exactOwnedRelativePath(record.executablePath, systemRoot, /^System32\/conhost\.exe$/i)
                ? 'console-host-for-logicapps-child-process-probe'
                : 'unrelated-extension-host-descendant';
    return { record, role };
  });
}

function wrapperProcessReleased(original, current) {
  return (
    current?.pid === original?.pid &&
    (current.metadataStatus === 'not-in-job' ||
      current.metadataStatus === 'not-in-containment' ||
      originalProcessReleased(original, current))
  );
}

async function waitForWrapperRelease({
  directory,
  originals,
  observe = observeProcesses,
  now = Date.now,
  pause = delay,
  timeoutMs = 10_000,
}) {
  const deadline = now() + timeoutMs;
  let release = { processes: [], observedAtUtc: new Date().toISOString() };
  for (;;) {
    release = await observe(
      directory,
      originals.map((record) => record.pid)
    );
    if (
      release.processes.every((record) =>
        wrapperProcessReleased(
          originals.find((candidate) => candidate.pid === record.pid),
          record
        )
      )
    ) {
      return release;
    }
    assert.ok(now() < deadline, 'Owned setup/wrapper process identities did not exit after deactivation');
    await pause(50);
  }
}

function currentLogScope(context, env, hostPid = process.pid) {
  assert.ok(context?.logUri?.scheme === 'file', 'Current extension-host log URI unavailable');
  assert.ok(env.LA_E2E_CLI_USER_DATA_DIR && path.isAbsolute(env.LA_E2E_CLI_USER_DATA_DIR), 'Actual user-data profile binding unavailable');
  const profileLogs = fs.realpathSync(path.join(env.LA_E2E_CLI_USER_DATA_DIR, 'logs'));
  let host = path.resolve(context.logUri.fsPath);
  while (path.basename(host) !== 'exthost' && path.dirname(host) !== host) host = path.dirname(host);
  const relative = path.relative(normalize(profileLogs), normalize(host));
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Current host logs differ from the actual profile');
  assert.equal(normalize(fs.realpathSync(host)), normalize(host), 'Current host log scope traverses a link');
  const hostLog = path.join(host, 'exthost.log');
  const text = fs.readFileSync(hostLog, 'utf8');
  assert.ok(text.includes(`Extension host with pid ${hostPid} started`), 'Current host logger PID differs');
  return { directory: host, hostLog, profile: fs.realpathSync(env.LA_E2E_CLI_USER_DATA_DIR), extensionHostPid: hostPid };
}

function channelFiles(root, result = []) {
  assert.ok(!fs.lstatSync(root).isSymbolicLink(), 'Lifecycle log scope must not contain links');
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    assert.ok(!entry.isSymbolicLink(), 'Lifecycle log scope must not contain links');
    if (entry.isDirectory()) channelFiles(file, result);
    else if (/^\d+-Azure Logic Apps \(Standard\)\.log$/i.test(entry.name)) result.push(file);
  }
  return result;
}

function loggedResources(logRoot, workspaces, extensionHostPid = process.pid) {
  const files = channelFiles(logRoot);
  assert.ok(files.length > 0, 'Original native Logic Apps logger receipt unavailable');
  const ports = new Set();
  const pids = new Set();
  const launches = new Map();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      text,
      /(?:DotNetSDK|dotnet-install)\.(?:ps1|sh)/i,
      'Dependency bootstrap/isolation failed: product output recorded a .NET installer marker'
    );
    const projects = new Map();
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const launch = /Launching design-time host for project "([^"\r\n]+)" from "([^"\r\n]+)" on port (\d+)\./.exec(line);
      if (launch) {
        const [, project, runtimeDirectory, portText] = launch;
        const port = Number(portText);
        assert.equal(normalize(path.dirname(runtimeDirectory)), normalize(project), 'Product runtime directory differs from project');
        assert.equal(path.basename(runtimeDirectory), 'workflow-designtime', 'Product design-time directory unavailable');
        projects.set(port, { project, runtimeDirectory, port, receipt: file });
        continue;
      }
      const command = /Running command: "([^\r\n]+)" with pid: "(\d+)"\.\.\./.exec(line);
      if (!command) continue;
      pids.add(Number(command[2]));
      const port = /(?:^|\s)--port\s+(\d+)(?:\s|$)/.exec(command[1]);
      if (!port) continue;
      const project = projects.get(Number(port[1]));
      assert.ok(project, 'Current command PID lacks its project/port launch record');
      if (workspaces)
        assert.ok(
          workspaces.some((workspace) => normalize(workspace) === normalize(project.project)),
          'Product launch is outside the current workspace'
        );
      launches.set(normalize(project.project), { ...project, launcherPid: Number(command[2]), extensionHostPid });
    }
    for (const match of text.matchAll(/Running command: "[^\r\n]+" with pid: "(\d+)"\.\.\./g)) pids.add(Number(match[1]));
  }
  assert.ok(
    [...ports].every((port) => port > 0 && port <= 65535),
    'Invalid port in original product logger'
  );
  for (const launch of launches.values()) ports.add(launch.port);
  return { ports: [...ports], pids: [...pids], receipts: files, launches: [...launches.values()] };
}

function currentRuntimeProof(resources, launch, native) {
  assert.ok(
    resources.launches.some((record) => JSON.stringify(record) === JSON.stringify(launch)),
    'Current product launch binding differs'
  );
  const listeners = native.listeners?.filter((record) => record.port === launch.port);
  assert.equal(listeners?.length, 1, 'Exact current runtime listener unavailable or ambiguous');
  const listener = listeners[0];
  assert.equal(listener.matchedRoot, launch.launcherPid, 'Responding runtime is not descended from the current product launcher');
  const ancestry = listener.ancestry;
  assert.ok(Array.isArray(ancestry) && ancestry.length > 0, 'Runtime native ancestry unavailable');
  assert.equal(ancestry[0].pid, listener.pid);
  assert.equal(ancestry.at(-1).pid, launch.launcherPid);
  for (const record of ancestry) {
    assert.ok(
      record.metadataStatus === 'captured' && validOriginalIdentity(record) && /^[a-f0-9]{64}$/.test(record.commandSummary?.sha256),
      'Runtime ancestry was not admitted by the current native owner'
    );
    if (process.platform === 'linux') {
      assert.equal(record.commandSummary.hashEncoding, 'linux-proc-cmdline-nul-bytes', 'Runtime full raw command hash unavailable');
    }
  }
  for (let index = 0; index + 1 < ancestry.length; index++) {
    assert.equal(ancestry[index].parentPid, ancestry[index + 1].pid, 'Current runtime native parent chain differs');
  }
  const launcher = native.processes.find((record) => record.pid === launch.launcherPid);
  const host = native.processes.find((record) => record.pid === launch.extensionHostPid);
  assert.ok(
    host?.metadataStatus === 'captured' && validOriginalIdentity(host) && /^[a-f0-9]{64}$/.test(host.commandSummary?.sha256),
    'Current runtime extension-host native identity unavailable'
  );
  assert.ok(sameOriginalIdentity(launcher, ancestry.at(-1)), 'Current launcher identity differs from listener ancestry');
  assert.equal(launcher.commandSummary.sha256, ancestry.at(-1).commandSummary.sha256);
  assert.equal(launcher.parentPid, host.pid, 'Product launcher does not belong to the current extension host');
  assert.ok(BigInt(launcher.startTimeTicks) >= BigInt(host.startTimeTicks), 'Product launcher predates the current extension host');
  assert.ok(
    /^(?:func|dotnet)(?:\.exe)?$/i.test(path.basename(ancestry[0].executablePath || '')) &&
      ancestry.some((record) => /^func(?:\.exe)?$/i.test(path.basename(record.executablePath || ''))),
    'Current listener is not backed by the product Func runtime'
  );
  return listener;
}

function healthResponse(port) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      { hostname: '127.0.0.1', port, path: '/runtime/webhooks/workflow/api/management/operationGroups', timeout: 1000 },
      (response) => {
        response.resume();
        response.once('end', () => resolve({ port, statusCode: response.statusCode, observedAt: Date.now() }));
      }
    );
    request.on('timeout', () => request.destroy(new Error('Current runtime health response timed out')));
    request.on('error', reject);
  });
}

async function observeCurrentRuntime(directory, resources, launch) {
  const before = await observeProcesses(directory, [launch.launcherPid, launch.extensionHostPid], [launch.port]);
  const listener = currentRuntimeProof(resources, launch, before);
  const health = await healthResponse(launch.port);
  assert.equal(health.statusCode, 200, 'Current owned runtime did not respond successfully');
  const after = await observeProcesses(directory, [launch.launcherPid, launch.extensionHostPid], [launch.port]);
  const current = currentRuntimeProof(resources, launch, after);
  assert.deepEqual(current, listener, 'Runtime listener identity changed around the health response');
  return { launch, health, before, after, runtimePid: listener.pid };
}

function probeReleasedPort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close((error) => (error ? reject(error) : resolve())));
  });
}

// Runs in the actual extension host. Only supported VS Code task/debug APIs and
// the already-loaded test fixture lifecycle export are used; no private RPC.
async function installLifecycleObserver(vscode, env = process.env, context) {
  const directory = env.LA_E2E_LIFECYCLE_DIR;
  if (!directory) return undefined; // Non-native unit compilation does not invoke the exception.
  const binding = readRealJson(path.join(directory, 'binding.json'));
  assert.equal(binding.invocation, env.LA_E2E_LIFECYCLE_INVOCATION);
  const producerBindingReceipt = env.LA_E2E_LIFECYCLE_PRODUCER_BINDING || path.join(directory, 'producer-binding.json');
  const bindingRelative = path.relative(directory, producerBindingReceipt);
  assert.ok(
    bindingRelative && !bindingRelative.startsWith('..') && !path.isAbsolute(bindingRelative),
    'Producer binding escaped native owner'
  );
  const producerBinding = readRealJson(producerBindingReceipt);
  assert.equal(producerBinding.invocation, binding.invocation);
  assert.equal(normalize(producerBinding.profile), normalize(env.LA_E2E_CLI_USER_DATA_DIR || ''));
  let stagedDotnetAdmission;
  if (env.LA_E2E_REQUIRE_STAGED_DOTNET === '1') {
    const runtimeRoot = env.LA_E2E_RUNTIME_DEPS_ROOT || env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
    stagedDotnetAdmission = stagedDotnet.verifyStagedDotnetSdk(runtimeRoot, { full: false });
    const stagedSettings = stagedDotnet.stagedDotnetSettings(stagedDotnetAdmission);
    assert.equal(env.LA_E2E_STAGED_DOTNET_ADMISSION, stagedDotnetAdmission.admissionPath);
    assert.equal(env.LA_E2E_STAGED_DOTNET_ROOT, stagedDotnetAdmission.stagedRoot);
    assert.equal(env.LA_E2E_STAGED_DOTNET_BINARY, stagedDotnetAdmission.binaryPath);
    assert.equal(env.LA_E2E_STAGED_DOTNET_VERSION, stagedDotnetAdmission.defaultVersion);
    assert.equal(env.LA_E2E_STAGED_DOTNET_VERSIONS, stagedDotnetAdmission.requiredSdkVersions.join(','));
    assert.equal(
      vscode.workspace.getConfiguration('dotnetAcquisitionExtension').get('sharedExistingDotnetPath'),
      stagedSettings['dotnetAcquisitionExtension.sharedExistingDotnetPath']
    );
    assert.deepEqual(
      vscode.workspace.getConfiguration('dotnetAcquisitionExtension').get('existingDotnetPath'),
      stagedSettings['dotnetAcquisitionExtension.existingDotnetPath']
    );
    assert.equal(
      vscode.workspace.getConfiguration('azureLogicAppsStandard').get('dotnetBinaryPath'),
      stagedSettings['azureLogicAppsStandard.dotnetBinaryPath']
    );
  }
  const stat = fs.lstatSync(directory);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'Lifecycle owner directory must be real');
  const output = path.join(directory, `${crypto.randomUUID()}.observer.jsonl`);
  const append = (record) => {
    assert.equal(fs.realpathSync(directory), directory, 'Lifecycle directory identity changed');
    fs.appendFileSync(output, `${JSON.stringify({ schemaVersion: 1, ...binding, ...record })}\n`);
  };
  // Supplemental records are not kind=error/startup/shutdown acceptance proof.
  const trace = createDiagnosticProducer({
    binding: { ...diagnosticBinding(env), nativeInvocation: binding.invocation },
    producer: 'native-product-observer',
    sink: (line) =>
      fs.appendFileSync(output, `${JSON.stringify({ ...JSON.parse(line), invocation: binding.invocation, rootPid: binding.rootPid })}\n`),
  });
  const taskPids = new Set();
  const taskRecords = [];
  const taskLineageRecords = [];
  const taskCapturePromises = [];
  let taskAdmissionOpen = true;
  const taskSubscription = vscode.tasks.onDidStartTaskProcess((event) => {
    if (!taskAdmissionOpen) return;
    const task = event.execution.task;
    const taskLineage = {
      pid: event.processId,
      task: task.name,
      workspace: task.scope?.uri?.fsPath || '',
      observedAt: Date.now(),
    };
    taskLineageRecords.push(taskLineage);
    taskCapturePromises.push(
      observeProcesses(directory, [event.processId])
        .then((nativeIdentity) => {
          taskLineage.nativeIdentity = nativeIdentity;
        })
        .catch((error) => {
          taskLineage.captureError = error instanceof Error ? error.message : String(error);
        })
    );
    if (task.name === 'func: host start' && task.scope?.uri) {
      taskPids.add(event.processId);
      taskRecords.push({ pid: event.processId, workspace: task.scope.uri.fsPath, observedAt: Date.now() });
      if (env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE === 'msn-weather-run') {
        trace.emit('msn-task-stop', 'sample', {
          state: { optionIndex: 0, pid: event.processId, workspace: task.scope.uri.fsPath, text: 'task-process-start-not-stop' },
        });
      }
    }
  });
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension, 'Lifecycle recorder requires the real Logic Apps extension');
  await trace.run('product-activate', () => extension.activate());
  let startupIdentity;
  let parentIdentity;
  try {
    assert.ok(['win32', 'linux'].includes(process.platform), 'Unsupported native lifecycle platform');
    startupIdentity = await observeProcesses(directory, [process.pid]);
    if (startupIdentity)
      assert.ok(
        startupIdentity.processes.length === 1 &&
          startupIdentity.processes[0].metadataStatus === 'captured' &&
          validOriginalIdentity(startupIdentity.processes[0], process.platform),
        'Actual extension host identity was not admitted by the original native owner'
      );
    parentIdentity = await observeRetainedParentIdentity(env, binding);
  } catch (error) {
    startupIdentity = undefined;
    parentIdentity = undefined;
    append({
      kind: 'error',
      extensionHostPid: process.pid,
      nativeIdentity: startupIdentity,
      observedAt: Date.now(),
      reason: `native-startup-observation-failed: ${error.message}`,
    });
  }
  append({
    kind: 'startup',
    source: 'logicapps-subsequent-startup',
    invocation: binding.invocation,
    receipt: output,
    observedAt: Date.now(),
    launchId: `${binding.invocation}:${process.pid}`,
    extensionHostPid: process.pid,
    domain: 'extension-host',
    nativeIdentity: startupIdentity,
    parentIdentity,
    vscodeVersion: vscode.version,
    verified: Boolean(startupIdentity),
  });
  let matches;
  // VS Code's loader canonicalizes Windows casing; use the existing owned-host
  // fixture's unambiguous normalized cache selection, not require(main) again.
  try {
    const main = require.resolve(path.resolve(extension.extensionPath, extension.packageJSON.main));
    matches = Object.entries(require.cache).filter(([key]) => normalize(key) === normalize(main));
    assert.equal(matches.length, 1, 'Original loaded lifecycle entry selection must be unambiguous');
    const [, entry] = matches[0];
    assert.ok(
      entry?.loaded && entry.exports && typeof entry.exports.deactivate === 'function',
      'Original loaded deactivation export unavailable'
    );
  } catch (error) {
    append({
      kind: 'error',
      extensionHostPid: process.pid,
      nativeIdentity: startupIdentity,
      observedAt: Date.now(),
      reason: `original-deactivation-observation-unavailable: ${error.message}`,
    });
    return {
      receipt: output,
      shutdown: async () =>
        append({
          kind: 'error',
          extensionHostPid: process.pid,
          nativeIdentity: startupIdentity,
          observedAt: Date.now(),
          reason: 'original-deactivation-export-unavailable',
        }),
      dispose: () => taskSubscription.dispose(),
    };
  }
  const [cacheKey, entry] = matches[0];
  const original = entry.exports.deactivate;
  const exports = entry.exports;
  let finishing;
  let productFailure = false;
  const observedPorts = new Set();
  let polling = false;
  let stopped = false;
  let logScope;
  let lastStartupError;
  let startupAttempts = 0;
  let startupComplete = false;
  let startupExhausted = false;
  let startupDeadline;
  let startupSpan;
  let supplementalShutdownObservation;
  const descendantLineageObservations = [];
  let lineageCapturePromise;
  let lastLineageSignature = '';
  const reportLineageCaptureError = (error) => {
    try {
      trace.emit('scoped-descendant-lineage-capture', 'sample-unavailable', { error });
    } catch {
      // Supplemental diagnostics cannot turn a recoverable poll miss into final-capture failure.
    }
  };
  const captureDescendantLineage = (force = false) => {
    if (!['win32', 'linux'].includes(process.platform)) return Promise.resolve();
    if (lineageCapturePromise) return lineageCapturePromise;
    lineageCapturePromise = (async () => {
      const observation = await observeProcessTree(
        directory,
        process.pid,
        process.platform,
        force ? { incompleteTreeStabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs } : undefined
      );
      const signature = observation.processes
        .map((record) => `${record.pid}:${record.startTimeTicks}:${record.parentPid}:${record.commandSummary?.sha256}`)
        .sort()
        .join('|');
      lastLineageSignature = retainLineageObservation(descendantLineageObservations, observation, signature, lastLineageSignature, force);
    })().finally(() => {
      lineageCapturePromise = undefined;
    });
    return lineageCapturePromise;
  };
  let lineagePoll;
  const workspaces = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const debugSubscriptions = [];
  if (env.LA_E2E_CLI_WORKSPACE_LIFECYCLE_MODE === 'msn-weather-run') {
    const debugState = (session) => ({
      selected: session.id,
      workspace: session.workspaceFolder?.uri.fsPath,
      owned: workspaces.some((workspace) => normalize(workspace) === normalize(session.workspaceFolder?.uri.fsPath || '')),
      matches: session.configuration.__logicAppsMsnInvocation === env.LA_E2E_CLI_MSN_LIFECYCLE_INVOCATION,
      text: session.type,
    });
    // No configuration, arguments or customer names enter these hashed states.
    for (const [subscribe, status] of [
      [vscode.debug.onDidStartDebugSession, 'session-started'],
      [vscode.debug.onDidTerminateDebugSession, 'session-terminated'],
    ]) {
      debugSubscriptions.push(subscribe((session) => trace.emit('msn-debug-stop', status, { state: debugState(session) })));
    }
    trace.emit('msn-debug-stop', 'observer-installed', {
      state: { active: Boolean(vscode.debug.activeDebugSession), selected: vscode.debug.activeDebugSession?.id },
    });
  }
  const startupPoll = setInterval(async () => {
    if (polling || stopped || startupComplete || startupExhausted) return;
    if (startupSpan && Date.now() >= startupDeadline) {
      startupExhausted = true;
      startupSpan.fail(new Error('Current owned runtime startup deadline exhausted'), {
        attempts: startupAttempts,
        timeout: runtimeStartupTimeoutMs,
      });
      return;
    }
    polling = true;
    let resources;
    try {
      assert.ok(startupIdentity, 'Current native extension-host identity unavailable');
      logScope = currentLogScope(context, env);
      if (producerBinding.requiredWorkspace) {
        assert.ok(
          workspaces.some((workspace) => normalize(workspace) === normalize(producerBinding.requiredWorkspace)),
          'Required startup workspace is not open'
        );
      }
      resources = loggedResources(logScope.directory, workspaces);
      if (producerBinding.requiredWorkspace) {
        assert.ok(resources.launches.length > 0, 'Current required workspace product launch/PID log binding unavailable');
      }
      for (const launch of resources.launches.filter((candidate) => !observedPorts.has(candidate.port))) {
        if (producerBinding.requiredWorkspace) assert.equal(normalize(launch.project), normalize(producerBinding.requiredWorkspace));
        if (producerBinding.requiredWorkspace && !startupSpan) {
          startupDeadline = Date.now() + runtimeStartupTimeoutMs;
          startupSpan = trace.start('subsequent-runtime-startup', { timeout: runtimeStartupTimeoutMs });
        }
        startupAttempts++;
        const runtime = await observeCurrentRuntime(directory, resources, launch);
        if (!stopped) {
          observedPorts.add(launch.port);
          startupComplete = true;
          startupSpan?.end({ attempts: startupAttempts });
          append({
            kind: 'startup',
            source: 'logicapps-subsequent-startup',
            receipt: output,
            observedAt: Date.now(),
            launchId: `${binding.invocation}:${process.pid}:${launch.port}`,
            extensionHostPid: process.pid,
            domain: 'design-time',
            verified: true,
            health: runtime.health,
            runtime,
            logScope,
            producerBinding,
            producerBindingReceipt,
            nativeIdentity: startupIdentity,
            parentIdentity,
            vscodeVersion: vscode.version,
          });
          break;
        }
      }
    } catch (error) {
      if (startupSpan) {
        trace.emit('subsequent-runtime-startup', 'sample', {
          parentOperation: startupSpan.id,
          state: { attempt: startupAttempts, timeout: runtimeStartupTimeoutMs },
          error,
        });
      }
      if (!stopped && lastStartupError !== error.message) {
        lastStartupError = error.message;
        append({ kind: 'startup-error', observedAt: Date.now(), reason: error.message });
      }
      if (!stopped && startupSpan && Date.now() >= startupDeadline) {
        startupExhausted = true;
        startupSpan.fail(error, { attempts: startupAttempts, timeout: runtimeStartupTimeoutMs });
      }
    } finally {
      polling = false;
    }
  }, 500);
  if (['win32', 'linux'].includes(process.platform)) {
    lineagePoll = setInterval(() => {
      captureDescendantLineage().catch(reportLineageCaptureError);
    }, 500);
  }
  const shutdown = async () => {
    stopped = true;
    clearInterval(startupPoll);
    clearInterval(lineagePoll);
    taskAdmissionOpen = false;
    taskSubscription.dispose();
    assert.equal(require.cache[cacheKey], entry, 'Original lifecycle entry changed');
    assert.equal(entry.exports, exports, 'Original lifecycle exports changed');
    assert.equal(exports.deactivate, original, 'Original lifecycle export changed');
    let resources;
    let before;
    let owned = [];
    let captureError;
    let descendantLineageBefore;
    try {
      logScope = currentLogScope(context, env);
      resources = loggedResources(logScope.directory, workspaces);
      await Promise.all(taskCapturePromises);
      await lineageCapturePromise?.catch(reportLineageCaptureError);
      await captureDescendantLineage(true);
      before = await trace.run('scoped-process-capture', () => observeProcesses(directory, [...resources.pids, ...taskPids]));
      if (['win32', 'linux'].includes(process.platform)) {
        descendantLineageBefore = descendantLineageObservations.at(-1);
        assert.ok(descendantLineageBefore, 'Final pre-deactivation descendant lineage unavailable');
        const finalClassifications = classifyWrapperRecords(
          descendantLineageBefore.processes.filter((record) => record.metadataStatus === 'captured'),
          env
        );
        assert.ok(
          !finalClassifications.some(({ role }) => ['dotnet-shared-compiler', 'console-host-for-dotnet-shared-compiler'].includes(role)),
          'Compiler isolation failed: VBCSCompiler/conhost remained in the final pre-deactivation lineage'
        );
        const installerAttempts = descendantLineageObservations.flatMap((observation) =>
          classifyWrapperRecords(
            observation.processes.filter((record) => record.metadataStatus === 'captured'),
            env
          ).filter(({ role }) => ['dependency-bootstrap-installer', 'console-host-for-dependency-bootstrap-installer'].includes(role))
        );
        assert.equal(
          installerAttempts.length,
          0,
          'Dependency bootstrap/isolation failed: a .NET installer wrapper launched despite the admitted staged SDK'
        );
      }
      const loggedPids = new Set(resources.pids);
      const capturedFuncTaskStarts = taskLineageRecords
        .filter((task) => task.task === 'func: host start')
        .flatMap((task) => task.nativeIdentity?.processes ?? [])
        .filter((record) => record.metadataStatus === 'captured' && validOriginalIdentity(record, process.platform));
      owned = before.processes.filter(
        (record) =>
          record.metadataStatus === 'captured' &&
          (loggedPids.has(record.pid) ||
            capturedFuncTaskStarts.some((original) => sameOriginalIdentity(original, record, process.platform)))
      );
      assert.ok(
        before.processes.every(
          (record) =>
            record.metadataStatus === 'exited-before-inspection' ||
            (record.metadataStatus === 'exited' && originalProcessReleased(record, record)) ||
            (!loggedPids.has(record.pid) &&
              taskPids.has(record.pid) &&
              ['not-in-job', 'not-in-containment'].includes(record.metadataStatus)) ||
            (record.metadataStatus === 'captured' &&
              validOriginalIdentity(record, process.platform) &&
              /^[a-f0-9]{64}$/.test(record.commandSummary?.sha256))
        ),
        'Product logger/task PID was not admitted by the retained native owner'
      );
    } catch (error) {
      captureError = error;
    }
    // Read-only MSN correlation, independent of the product capture/release
    // acceptance set. Never promote a population candidate into `owned`.
    const msnCandidates = await observeMsnRuntimeCandidates({
      env,
      trace,
      observe: (pids, ports) => observeProcesses(directory, pids, ports),
      stage: 1, // post-stop / immediately before original product deactivation
      capturedPids: owned.map(({ pid }) => pid),
    });
    // Explicitly invoke and await the original exported deactivation, exactly as
    // the existing owned-host test fixture does. Never replace it with a flag.
    try {
      await trace.run('original-product-deactivate', () => original.call(exports));
    } catch (error) {
      productFailure = true;
      throw error;
    }
    const shutdownAt = Date.now();
    supplementalShutdownObservation = () =>
      observeMsnRuntimeCandidates({
        env,
        trace,
        observe: (pids, ports) => observeProcesses(directory, pids, ports),
        candidates: msnCandidates,
        stage: 2, // collected only after the authoritative release verdict
        capturedPids: owned.map(({ pid }) => pid),
      });
    if (captureError) {
      append({
        kind: 'error',
        extensionHostPid: process.pid,
        nativeIdentity: startupIdentity,
        observedAt: shutdownAt,
        reason: captureError.message,
      });
      return;
    }
    let after;
    const releaseSpan = trace.start('scoped-original-process-release', { count: owned.length });
    const deadline = Date.now() + 10_000;
    try {
      for (;;) {
        after = await observeProcesses(
          directory,
          owned.map((record) => record.pid)
        );
        if (
          after.processes.every((record) =>
            originalProcessReleased(
              owned.find((candidate) => candidate.pid === record.pid),
              record
            )
          )
        )
          break;
        assert.ok(Date.now() < deadline, 'Original Logic Apps process identities did not exit after awaited deactivation');
        await delay(50);
      }
      releaseSpan.end({ count: after.processes.length, released: true });
    } catch (error) {
      releaseSpan.fail(error, { count: after?.processes.length, released: false });
      throw error;
    }
    assert.ok(
      !vscode.tasks.taskExecutions.some((execution) => execution.task.name === 'func: host start'),
      'Logic Apps runtime task remains active after deactivation'
    );
    assert.ok(vscode.debug.activeDebugSession?.type !== 'logicapp', 'Logic Apps debug session remains active after deactivation');
    const portProbes = [];
    for (const port of resources.ports) {
      await trace.run('scoped-socket-bind-release', () => probeReleasedPort(port));
      portProbes.push({ port, observedAt: Date.now(), operation: 'exclusive-loopback-bind-and-release' });
    }
    const descendantCandidates = [];
    for (const record of descendantLineageBefore.processes) {
      if (
        record.metadataStatus !== 'captured' ||
        record.pid === process.pid ||
        owned.some((candidate) => sameOriginalIdentity(candidate, record, process.platform)) ||
        isPotentialIndependentRoslyn(record, env) ||
        descendantCandidates.some((candidate) => sameOriginalIdentity(candidate, record, process.platform))
      ) {
        continue;
      }
      descendantCandidates.push(record);
    }
    const classifiedWrappers = classifyWrapperRecords(descendantCandidates, env).filter(({ role }) =>
      ['logicapps-child-process-probe', 'console-host-for-logicapps-child-process-probe'].includes(role)
    );
    const wrapperOriginals = classifiedWrappers.map(({ record }) => record);
    assert.ok(wrapperOriginals.length <= 64, 'Owned setup/wrapper identity capacity exceeded');
    let wrapperRelease = { processes: [], observedAtUtc: new Date().toISOString() };
    if (wrapperOriginals.length > 0) {
      const wrapperSpan = trace.start('scoped-wrapper-process-release', { count: wrapperOriginals.length });
      try {
        wrapperRelease = await waitForWrapperRelease({ directory, originals: wrapperOriginals });
        wrapperSpan.end({ count: wrapperRelease.processes.length, released: true });
      } catch (error) {
        wrapperSpan.fail(error, { count: wrapperRelease.processes.length, released: false });
        throw error;
      }
    }
    append({
      kind: 'shutdown',
      extensionHostPid: process.pid,
      nativeIdentity: startupIdentity,
      shutdown: {
        source: 'logicapps-owned-shutdown',
        invocation: binding.invocation,
        receipt: output,
        observedAt: shutdownAt,
        verified: true,
        ownedProcesses: owned.map(({ pid, startTimeTicks, identity, commandSummary }) => ({
          pid,
          startTimeTicks,
          ...(identity ? { identity } : {}),
          commandSha256: commandSummary.sha256,
        })),
        processCaptureReceipt: before.receipt,
      },
      resources: {
        source: 'logicapps-resource-probe',
        invocation: binding.invocation,
        receipt: after.receipt,
        observedAt: Date.now(),
        verified: true,
        checked: ['runtime', 'design-time', 'ports', 'locks'],
        // Process-owned kernel handles are released by observed original process
        // exit. This is NOT a claim that workspace deletion/force-cleared files
        // proved resource release. Unknown surviving processes still block.
        processHandleRelease: after,
        ports: resources.ports,
        portProbes,
        productLogReceipts: resources.receipts,
        taskRecords,
        taskLineageRecords,
        compilerIsolation: compilerIsolationProof(env),
        ...(stagedDotnetAdmission
          ? {
              stagedDotnet: {
                verified: true,
                version: stagedDotnetAdmission.defaultVersion,
                requiredSdkVersions: stagedDotnetAdmission.requiredSdkVersions,
                stagedRoot: stagedDotnetAdmission.stagedRoot,
                binaryPath: stagedDotnetAdmission.binaryPath,
                admissionPath: stagedDotnetAdmission.admissionPath,
                inventory: stagedDotnetAdmission.inventory,
                inventoryDurationMs: stagedDotnetAdmission.inventoryDurationMs,
                inventorySha256: stagedDotnetAdmission.inventorySha256,
                receiptSha256: stagedDotnetAdmission.receiptSha256,
                finalVerificationOwner: 'native-containment-producer',
              },
            }
          : {}),
        descendantLineageBefore,
        descendantLineageObservations,
        wrapperRecords: classifiedWrappers.map(({ record, role }) => ({
          pid: record.pid,
          parentPid: record.parentPid,
          startTimeTicks: record.startTimeTicks,
          ...(record.identity ? { identity: record.identity } : {}),
          executablePath: record.executablePath,
          commandSha256: record.commandSummary.sha256,
          commandArgumentCount: record.commandSummary.argumentCount,
          commandScriptBasenames: record.commandSummary.scriptOrModuleBasenames,
          commandScriptPaths: record.commandSummary.scriptPaths,
          powerShellShape: record.commandSummary.powerShellShape,
          argv0Path: record.commandSummary.argv0Path,
          commandPayloadPaths: record.commandSummary.payloadPaths,
          role,
        })),
        wrapperRelease,
        workspaceResources: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      },
    });
    trace.summary('unknown', 'passed');
  };
  const observedDeactivate = async () => {
    // One actual product call per host, even after an observation failure.
    if (finishing) return finishing;
    finishing = shutdown()
      .catch((error) => {
        trace.summary('unknown', 'failed');
        try {
          append({
            kind: 'error',
            extensionHostPid: process.pid,
            nativeIdentity: startupIdentity,
            observedAt: Date.now(),
            reason: 'deactivation-or-original-resource-release-failed',
            productDeactivationFailed: productFailure,
          });
        } catch {
          /* Do not replace the original product error with a logging failure. */
        }
        // Preserve actual product export failures. Observation-only failures remain
        // explicit evidence failures, but must not add a gate to ordinary closure.
        if (productFailure) throw error;
      })
      .finally(async () => {
        // Supplemental native reads must not extend or precede the authoritative
        // release window. Its original success/failure has already been fixed.
        try {
          await supplementalShutdownObservation?.();
        } catch {
          /* Diagnostic collection cannot replace the original verdict. */
        }
      });
    return finishing;
  };
  return {
    receipt: output,
    shutdown: observedDeactivate,
    dispose: () => {
      stopped = true;
      clearInterval(startupPoll);
      clearInterval(lineagePoll);
      taskSubscription.dispose();
      for (const subscription of debugSubscriptions) subscription.dispose();
    },
  };
}

module.exports = {
  installLifecycleObserver,
  loggedResources,
  currentLogScope,
  observeRetainedParentIdentity,
  currentRuntimeProof,
  observeCurrentRuntime,
  observeProcesses,
  assertParentChildLifetime,
  selectParentRecordForChild,
  observeProcessTree,
  probeReleasedPort,
  readMsnRuntimeCandidates,
  observeMsnRuntimeCandidates,
  classifyWrapperRecords,
  wrapperProcessReleased,
  waitForWrapperRelease,
  compilerIsolationProof,
  retainLineageObservation,
  _test: {
    backgroundProcessTreeIncompleteRetryTimeoutMs,
    nativeStartupIdentityWindowPolls,
    nativeOwnedTreeObservationIntervalMs,
    forcedProcessTreeIncompleteRetryMarginMs,
    forcedProcessTreeIncompleteRetryTimeoutMs,
  },
};
