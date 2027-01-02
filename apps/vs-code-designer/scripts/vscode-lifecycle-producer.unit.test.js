/* global __dirname, clearTimeout, process, require, setTimeout, structuredClone */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const {
  CONTENT_MANIFEST_NAME,
  createContentManifest,
  getTargetPlatform,
  readSourceContract,
  verify,
} = require('./prepare-e2e-extension-dependencies');
const TEST_CS_DEV_KIT_VERSION = '3.99.0';
const {
  installedPayloadOwners,
  bindLifecycleProfile,
  prepareLifecycleLaunch,
  retainedSurvivorLineages,
  resolveSubsequentStartup,
  resolveActualLaunchResource,
  retainedBoundaryRecords,
  produceLifecycleEvidence,
  validateStagedDotnetFinalVerification,
  assertTaskLifecycle,
} = require('./vscode-lifecycle-producer');
const {
  observeProcesses,
  observeProcessTree,
  probeReleasedPort,
  _test: { forcedProcessTreeIncompleteRetryTimeoutMs },
} = require('./vscode-lifecycle-observer');
const { validOriginalIdentity, sameOriginalIdentity, originalProcessReleased } = require('./vscode-lifecycle-identity');
const {
  _test: { spawnContainedProcess, sanitizeContainedProcessDiagnostics },
} = require('./run-e2e-cli');
const { prepareSuiteExtensionsDirectory } = require('./e2e-cli-batch');

const bootId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
async function awaitNativeLifecycleOwnerReady(launch) {
  const bindingPath = path.join(launch.diagnosticDirectory, 'binding.json');
  const deadline = Date.now() + 2_500;
  while (!fs.existsSync(bindingPath)) {
    assert.ok(Date.now() < deadline, 'Linux retained lifecycle binding did not become ready');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const binding = JSON.parse(fs.readFileSync(bindingPath, 'utf8'));
  assert.equal(binding.invocation, launch.diagnosticInvocation);
  assert.ok(Number.isSafeInteger(binding.rootPid) && binding.rootPid > 0, 'Linux retained process-tree owner binding is invalid');
  const readiness = await observeProcesses(launch.diagnosticDirectory, [binding.rootPid], [], {
    stabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs,
  });
  assert.ok(
    readiness.processes.some((record) => record.pid === binding.rootPid && record.metadataStatus === 'captured'),
    'Linux retained process-tree owner did not become ready'
  );
  fs.rmSync(readiness.receipt, { force: true });
}

const identityFields = (startTimeTicks, platform = process.platform) => ({
  startTimeTicks,
  identity:
    platform === 'linux'
      ? { platform, kind: 'linux-proc-start', startTimeTicks, bootId, clockTicksPerSecond: 100 }
      : { platform, kind: 'windows-filetime', startTimeTicks },
});

test('Func task history accepts stopped/retried/reused hosts and requires ownership only for the same live identity', () => {
  const platform = process.platform;
  const captured = (pid, startTimeTicks) => ({
    pid,
    ...identityFields(startTimeTicks, platform),
    metadataStatus: 'captured',
    executablePath: path.join(os.tmpdir(), process.platform === 'win32' ? 'func.exe' : 'func'),
    commandSummary: {
      sha256: 'a'.repeat(64),
      ...(platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
    },
  });
  const task = { pid: 700, task: 'func: host start' };
  for (const metadataStatus of ['exited', 'exited-before-inspection', 'not-in-job', 'not-in-containment']) {
    assert.doesNotThrow(() => assertTaskLifecycle(task, { pid: 700, metadataStatus }, { processes: [] }, [], platform));
  }
  const startup = captured(700, '700');
  for (const metadataStatus of ['exited', 'exited-before-inspection', 'not-in-job', 'not-in-containment']) {
    assert.doesNotThrow(() => assertTaskLifecycle(task, startup, { processes: [{ pid: 700, metadataStatus }] }, [], platform));
  }
  const restarted = captured(700, '701');
  assert.doesNotThrow(() => assertTaskLifecycle(task, startup, { processes: [restarted] }, [], platform));
  assert.doesNotThrow(() => assertTaskLifecycle(task, startup, { processes: [startup] }, [startup], platform));
  assert.throws(
    () => assertTaskLifecycle(task, startup, { processes: [startup] }, [], platform),
    /Live Func task startup identity differs from final owned-process identity/
  );
  assert.throws(
    () => assertTaskLifecycle(task, startup, { processes: [{ pid: 700, metadataStatus: 'inspection-failed' }] }, [], platform),
    /Task startup PID\/creation identity unavailable or reused/
  );
});
const roslynName = (platform) => `Microsoft.CodeAnalysis.LanguageServer${platform === 'win32' ? '.exe' : ''}`;

function payloadFixture(platform = process.platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-policy-producer-'));
  const seed = path.join(root, 'seed');
  fs.mkdirSync(seed);
  for (const id of new Set([...readSourceContract().requiredDependencies, 'ms-dotnettools.vscode-dotnet-runtime'])) {
    const version = id === 'ms-dotnettools.csdevkit' ? TEST_CS_DEV_KIT_VERSION : '1.0.0';
    const location = path.join(seed, `${id}-${version}`);
    fs.mkdirSync(location);
    const [publisher, name] = id.split('.');
    fs.writeFileSync(
      path.join(location, 'package.json'),
      JSON.stringify({
        publisher,
        name,
        version,
        extensionDependencies: id === 'ms-dotnettools.csharp' ? ['ms-dotnettools.vscode-dotnet-runtime'] : [],
        __metadata: { targetPlatform: getTargetPlatform(platform, process.arch) },
      })
    );
    if (id === 'ms-dotnettools.csdevkit') {
      const native =
        platform === 'win32'
          ? path.join(location, 'dist', 'native', getTargetPlatform(platform, process.arch), 'NodeAddon.node')
          : path.join(location, 'components', 'server', 'ubuntu', process.arch === 'arm64' ? 'arm64' : 'x64', 'payload');
      fs.mkdirSync(path.dirname(native), { recursive: true });
      fs.writeFileSync(native, 'synthetic native dependency bytes');
      if (platform !== 'win32') {
        fs.writeFileSync(path.join(location, 'components', 'server', 'CSDevKit'), 'synthetic server bytes');
      }
    }
    if (id === 'ms-dotnettools.csharp') {
      const executable = path.join(location, '.roslyn', roslynName(platform));
      fs.mkdirSync(path.dirname(executable));
      fs.writeFileSync(executable, 'synthetic Roslyn bytes; not an executable/native acceptance claim');
    }
  }
  const options = { vscodeVersion: 'stable', platform, arch: process.arch };
  const manifest = createContentManifest(seed, readSourceContract(), options);
  fs.writeFileSync(path.join(seed, CONTENT_MANIFEST_NAME), JSON.stringify(manifest));
  const installed = path.join(root, 'installed');
  fs.cpSync(seed, installed, { recursive: true });
  const executable = path.join(installed, 'ms-dotnettools.csharp-1.0.0', '.roslyn', roslynName(platform));
  const launch = {
    invocation: 'synthetic-payload-control',
    env: {
      LA_E2E_CLI_PREPARED_EXTENSIONS_DIR: seed,
      LA_E2E_CLI_EXTENSIONS_DIR: installed,
    },
  };
  const closure = {
    activeContainedProcesses: [
      {
        pid: 101,
        ...identityFields('1234', platform),
        executablePath: executable,
        metadataStatus: 'captured',
        commandSummary: {
          sha256: 'a'.repeat(64),
          argv0Path: executable,
          payloadPaths: [executable],
          ...(platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
        },
      },
    ],
  };
  return { root, seed, installed, executable, launch, closure };
}

test('added Roslyn composition cache does not change exact validated executable ownership; the immutable seed still uses full verify', () => {
  const fixture = payloadFixture();
  try {
    const owner = installedPayloadOwners(fixture.closure, fixture.launch)[0];
    assert.equal(owner.source, 'validated-installed-payload');
    assert.equal(owner.processClass, 'csharp-roslyn-language-server');
    assert.match(owner.installationSHA256, /^[a-f0-9]{64}$/);
    assert.match(owner.payloadSHA256, /^[a-f0-9]{64}$/);
    const cache = path.join(path.dirname(fixture.executable), 'cache', 'c#-languageserver.fresh.mef-composition');
    fs.mkdirSync(path.dirname(cache));
    fs.writeFileSync(cache, 'synthetic generated cache; not a native provenance claim');
    assert.deepEqual(installedPayloadOwners(fixture.closure, fixture.launch)[0], owner);
    assert.throws(
      () => verify({ extensionsDir: fixture.installed, vscodeVersion: 'stable', platform: process.platform, arch: process.arch }),
      /does not match/,
      'Installed executable ownership must not weaken full immutable seed verification'
    );
    for (const id of ['ms-azuretools.vscode-azurelogicapps', 'la-e2e.lifecycle-recorder']) {
      const overlay = path.join(fixture.installed, `${id}-1.0.0`);
      fs.mkdirSync(overlay);
      const [publisher, name] = id.split('.');
      fs.writeFileSync(path.join(overlay, 'package.json'), JSON.stringify({ publisher, name, version: '1.0.0' }));
    }
    assert.deepEqual(installedPayloadOwners(fixture.closure, fixture.launch)[0], owner);
    fs.appendFileSync(fixture.executable, 'foreign executable bytes');
    assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch), /executable hash differs/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('unknown/Func identity, command mismatch, changed seed and symlink cannot become independent ownership', () => {
  const fixture = payloadFixture();
  try {
    const processRecord = fixture.closure.activeContainedProcesses[0];
    for (const change of [
      { executablePath: path.join(fixture.installed, 'func.exe') },
      { executablePath: path.join(fixture.seed, 'ms-dotnettools.csharp-1.0.0', '.roslyn', roslynName(process.platform)) },
      { executablePath: path.join(fixture.root, '.roslyn', roslynName(process.platform)) },
      { startTimeTicks: '' },
      {
        commandSummary: {
          sha256: 'a'.repeat(64),
          argv0Path: path.join(fixture.installed, 'other.exe'),
          payloadPaths: [fixture.executable],
        },
      },
      { metadataStatus: 'inspection-failed' },
    ]) {
      assert.throws(() => installedPayloadOwners({ activeContainedProcesses: [{ ...processRecord, ...change }] }, fixture.launch));
    }
    fs.symlinkSync(fixture.seed, path.join(fixture.root, 'linked-seed'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () =>
        installedPayloadOwners(fixture.closure, {
          ...fixture.launch,
          env: { ...fixture.launch.env, LA_E2E_CLI_PREPARED_EXTENSIONS_DIR: path.join(fixture.root, 'linked-seed') },
        }),
      /real directory/
    );
    fs.appendFileSync(path.join(fixture.seed, 'ms-dotnettools.csharp-1.0.0', 'package.json'), ' ');
    assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch), /manifest/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('retained survivor lineage requires every intermediate parent and installed executable path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retained-lineage-control-'));
  const platform = process.platform;
  const executable = path.join(
    os.tmpdir(),
    platform === 'win32' ? 'Microsoft.CodeAnalysis.LanguageServer.exe' : 'Microsoft.CodeAnalysis.LanguageServer'
  );
  const record = (pid, parentPid, startTimeTicks, executablePath = path.join(os.tmpdir(), `process-${pid}`)) => ({
    pid,
    parentPid,
    ...identityFields(startTimeTicks, platform),
    metadataStatus: 'captured',
    executablePath,
    commandSummary: {
      sha256: String(pid).padStart(64, 'a').slice(-64),
      ...(platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
    },
  });
  const survivor = record(301, 302, '301', executable);
  const intermediate = record(302, 303, '302');
  const host = record(303, 900, '303');
  const lineageObservation = {
    receipt: path.join(root, 'lineage.response'),
    processes: [survivor, intermediate, host],
  };
  fs.writeFileSync(
    lineageObservation.receipt,
    JSON.stringify({
      processes: lineageObservation.processes,
    })
  );
  const shutdowns = [
    {
      nativeOwnerInvocation: 'lineage-control',
      nativeOwnerDirectory: root,
      extensionHostPid: 303,
      nativeIdentity: { processes: [host] },
      resources: {
        descendantLineageBefore: lineageObservation,
      },
    },
  ];
  try {
    assert.deepEqual(
      retainedSurvivorLineages([survivor], shutdowns, platform)[0].processes.map(({ pid, role }) => ({ pid, role })),
      [
        { pid: 301, role: 'retained-survivor' },
        { pid: 302, role: 'intermediate-parent' },
        { pid: 303, role: 'extension-host' },
      ]
    );
    const latestIntermediate = record(304, 303, '304');
    const latestSurvivor = { ...survivor, parentPid: 304 };
    const latestObservation = {
      receipt: path.join(root, 'lineage-latest.response'),
      processes: [latestSurvivor, latestIntermediate, host],
    };
    fs.writeFileSync(latestObservation.receipt, JSON.stringify({ processes: latestObservation.processes }));
    const reusedObservation = {
      receipt: path.join(root, 'lineage-reused.response'),
      processes: [{ ...latestSurvivor, ...identityFields('999', platform), startTimeTicks: '999' }, latestIntermediate, host],
    };
    fs.writeFileSync(reusedObservation.receipt, JSON.stringify({ processes: reusedObservation.processes }));
    const changing = JSON.parse(JSON.stringify(shutdowns));
    changing[0].resources.descendantLineageObservations = [lineageObservation, latestObservation, reusedObservation];
    assert.deepEqual(
      retainedSurvivorLineages([survivor], changing, platform)[0].processes.map(({ pid }) => pid),
      [301, 304, 303],
      'The selected latest matching observation must supply the traversed survivor and reject a reused PID'
    );
    for (const mutate of [
      (copy) => {
        delete copy[0].resources.descendantLineageBefore.processes[1].executablePath;
      },
      (copy) => {
        copy[0].resources.descendantLineageBefore.processes[1].parentPid = 999;
      },
      (copy) => {
        copy[0].resources.descendantLineageBefore.processes[0].commandSummary.sha256 = '';
      },
    ]) {
      const copy = JSON.parse(JSON.stringify(shutdowns));
      mutate(copy);
      fs.writeFileSync(
        lineageObservation.receipt,
        JSON.stringify({
          processes: copy[0].resources.descendantLineageBefore.processes,
        })
      );
      assert.throws(
        () => retainedSurvivorLineages([copy[0].resources.descendantLineageBefore.processes[0]], copy, platform),
        /lineage|identity|parent/
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('final native receipt binds late direct-child Roslyn lineage on Windows and Linux', () => {
  for (const platform of ['win32', 'linux']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `late-roslyn-${platform}-`));
    try {
      const record = (pid, parentPid, startTimeTicks, executablePath) => ({
        pid,
        parentPid,
        ...identityFields(startTimeTicks, platform),
        metadataStatus: 'captured',
        executablePath,
        commandSummary: {
          sha256: String(pid).padStart(64, 'a').slice(-64),
          ...(platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
        },
      });
      const host = record(703, 700, '703', path.join(root, platform === 'win32' ? 'extensionHost.exe' : 'extensionHost'));
      const survivor = record(
        705,
        703,
        '705',
        path.join(root, platform === 'win32' ? 'Microsoft.CodeAnalysis.LanguageServer.exe' : 'Microsoft.CodeAnalysis.LanguageServer')
      );
      const nativeContainmentReceipt = path.join(root, 'containment.json');
      const receipt = {
        ownershipComplete: true,
        containmentEmpty: false,
        activeContainedProcessesTruncated: false,
        activeContainedProcesses: [survivor],
      };
      const historicalHost = {
        ...host,
        historicalRecord: true,
        ...(platform === 'win32' ? { historicalExitTimeTicks: '706' } : {}),
        exitProof: platform === 'win32' ? { source: 'GetProcessTimes', exitTimeTicks: '706' } : { source: 'pidfd-readable' },
      };
      fs.writeFileSync(nativeContainmentReceipt, JSON.stringify(receipt));
      const shutdowns = [
        {
          nativeOwnerInvocation: 'late-roslyn-control',
          nativeOwnerDirectory: root,
          extensionHostPid: 703,
          nativeIdentity: { processes: [host] },
          resources: {},
        },
      ];
      const closure = {
        nativeContainmentReceipt,
        activeContainedProcessParentsDiagnosticsValid: true,
        activeContainedProcessParents: [{ pid: survivor.pid, parent: historicalHost, ambiguous: false }],
      };
      const lineage = retainedSurvivorLineages([survivor], shutdowns, platform, closure)[0];
      assert.equal(lineage.source, 'final-native-direct-child');
      assert.deepEqual(
        lineage.processes.map(({ pid }) => pid),
        [705, 703]
      );

      for (const mutate of [
        (copy) => {
          copy.survivor.parentPid = 999;
        },
        (copy) => {
          copy.host.startTimeTicks = '706';
          copy.host.identity.startTimeTicks = '706';
        },
        (copy) => {
          copy.receipt.activeContainedProcesses[0].startTimeTicks = '999';
          copy.receipt.activeContainedProcesses[0].identity.startTimeTicks = '999';
        },
      ]) {
        const copy = {
          survivor: structuredClone(survivor),
          host: structuredClone(host),
          historicalHost: structuredClone(historicalHost),
          receipt: structuredClone(receipt),
        };
        mutate(copy);
        fs.writeFileSync(nativeContainmentReceipt, JSON.stringify(copy.receipt));
        assert.throws(
          () =>
            retainedSurvivorLineages([copy.survivor], [{ ...shutdowns[0], nativeIdentity: { processes: [copy.host] } }], platform, {
              nativeContainmentReceipt,
              activeContainedProcessParentsDiagnosticsValid: true,
              activeContainedProcessParents: [{ pid: copy.survivor.pid, parent: copy.historicalHost, ambiguous: false }],
            }),
          /lineage|survivor|parent/
        );
      }
      if (platform === 'win32') {
        for (const historicalExitTimeTicks of ['705', '702']) {
          const noOverlapParent = {
            ...historicalHost,
            historicalExitTimeTicks,
            exitProof: { source: 'GetProcessTimes', exitTimeTicks: historicalExitTimeTicks },
          };
          assert.throws(
            () =>
              retainedSurvivorLineages([survivor], shutdowns, platform, {
                nativeContainmentReceipt,
                activeContainedProcessParentsDiagnosticsValid: true,
                activeContainedProcessParents: [{ pid: survivor.pid, parent: noOverlapParent, ambiguous: false }],
              }),
            /parent|survivor/
          );
        }
      }
      assert.throws(
        () =>
          retainedSurvivorLineages([survivor], shutdowns, platform, {
            nativeContainmentReceipt,
            activeContainedProcessParentsDiagnosticsValid: true,
            activeContainedProcessParents: [{ pid: survivor.pid, parent: historicalHost, ambiguous: true }],
          }),
        /parent|survivor/
      );
      const reusedParent = {
        ...historicalHost,
        startTimeTicks: '700',
        identity: { ...historicalHost.identity, startTimeTicks: '700' },
      };
      assert.throws(
        () =>
          retainedSurvivorLineages([survivor], shutdowns, platform, {
            nativeContainmentReceipt,
            activeContainedProcessParentsDiagnosticsValid: true,
            activeContainedProcessParents: [{ pid: survivor.pid, parent: reusedParent, ambiguous: false }],
          }),
        /parent|survivor/
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('normal dependency consumer preserves original seed while installed runtime additions retain only exact Roslyn ownership', () => {
  for (const platform of ['win32', 'linux']) {
    const fixture = payloadFixture(platform);
    try {
      const originalManifest = fs.readFileSync(path.join(fixture.seed, CONTENT_MANIFEST_NAME));
      verify({ extensionsDir: fixture.seed, vscodeVersion: 'stable', platform, arch: process.arch });
      prepareSuiteExtensionsDirectory({
        seedDir: fixture.seed,
        targetDir: fixture.installed,
        vscodeVersion: 'stable',
        platform,
      });
      for (const file of [
        `ms-dotnettools.csdevkit-${TEST_CS_DEV_KIT_VERSION}/cache/discovery.json`,
        'ms-dotnettools.csharp-1.0.0/.roslyn/cache/composition.cache',
        'ms-dotnettools.csharp-1.0.0/.debugger/install.complete',
      ]) {
        const installedFile = path.join(fixture.installed, file);
        fs.mkdirSync(path.dirname(installedFile), { recursive: true });
        fs.writeFileSync(installedFile, 'synthetic runtime addition');
      }
      assert.deepEqual(fs.readFileSync(path.join(fixture.seed, CONTENT_MANIFEST_NAME)), originalManifest);
      verify({ extensionsDir: fixture.seed, vscodeVersion: 'stable', platform, arch: process.arch, rebuildRegistry: false });
      assert.equal(installedPayloadOwners(fixture.closure, fixture.launch, platform)[0].executable, fixture.executable);
      const before = fs.readFileSync(fixture.executable);
      for (const targetDir of [fixture.seed, path.join(fixture.seed, 'nested'), fixture.root]) {
        assert.throws(() => prepareSuiteExtensionsDirectory({ seedDir: fixture.seed, targetDir, platform }), /must be disjoint/);
        assert.deepEqual(fs.readFileSync(fixture.executable), before, 'Rejected bindings must not delete or rewrite installations');
        assert.deepEqual(fs.readFileSync(path.join(fixture.seed, CONTENT_MANIFEST_NAME)), originalManifest);
      }
      fs.appendFileSync(fixture.executable, 'modified executable');
      assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch, platform), /executable hash differs/);
      fs.writeFileSync(path.join(fixture.seed, 'unexpected-runtime-cache'), 'seed mutated');
      assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch, platform), /unexpected top-level entry/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test('installed root and executable-parent junctions/links cannot become independent ownership', () => {
  for (const target of ['installed', 'csharp', 'roslyn']) {
    const fixture = payloadFixture();
    try {
      const linked =
        target === 'installed'
          ? fixture.installed
          : target === 'csharp'
            ? path.dirname(path.dirname(fixture.executable))
            : path.dirname(fixture.executable);
      const displaced = path.join(fixture.root, 'displaced');
      fs.renameSync(linked, displaced);
      fs.symlinkSync(displaced, linked, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch), /link/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test('a symlink executable cannot qualify even with identical bytes', (t) => {
  const fixture = payloadFixture();
  try {
    const displaced = path.join(fixture.root, roslynName(process.platform));
    fs.renameSync(fixture.executable, displaced);
    try {
      fs.symlinkSync(displaced, fixture.executable, 'file');
    } catch (error) {
      if (process.platform === 'win32' && error.code === 'EPERM') {
        t.skip('This Windows account cannot create file symlinks; directory junction controls remain active');
        return;
      }
      throw error;
    }
    assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch), /link/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('replacement and in-place mutation races during executable hashing fail closed', () => {
  for (const replacement of [false, true]) {
    const fixture = payloadFixture();
    const readFileSync = fs.readFileSync;
    let raced = false;
    try {
      fs.readFileSync = (file, ...args) => {
        const bytes = readFileSync(file, ...args);
        if (typeof file === 'number' && !raced) {
          raced = true;
          if (replacement) {
            fs.renameSync(fixture.executable, `${fixture.executable}.original`);
            fs.writeFileSync(fixture.executable, bytes);
          } else {
            fs.appendFileSync(fixture.executable, 'race mutation');
          }
        }
        return bytes;
      };
      assert.throws(() => installedPayloadOwners(fixture.closure, fixture.launch), /changed during hashing/);
      assert.equal(raced, true);
    } finally {
      fs.readFileSync = readFileSync;
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test('actual CLI workspace resource is retained for MultiRoot-style launches and cannot disagree with explicit evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-policy-cli-resource-'));
  try {
    const profile = path.join(root, 'profile');
    const workspaceParent = path.join(root, 'workspaces');
    const workspaceDir = path.join(workspaceParent, 'workspace');
    const appDir = path.join(workspaceDir, 'app');
    const workspaceFile = path.join(workspaceDir, 'workspace.code-workspace');
    fs.mkdirSync(profile);
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'host.json'), '{}\n');
    fs.writeFileSync(workspaceFile, `${JSON.stringify({ folders: [{ path: './app' }] })}\n`);
    const launch = prepareLifecycleLaunch(root, {
      LA_E2E_CLI_USER_DATA_DIR: profile,
      LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: appDir,
      UseSharedCompilation: 'false',
      DOTNET_CLI_USE_MSBUILD_SERVER: '0',
      MSBUILDDISABLENODEREUSE: '1',
    });
    fs.writeFileSync(path.join(launch.directory, 'binding.json'), JSON.stringify({ invocation: launch.invocation, rootPid: 100 }));
    const args = [`--user-data-dir=${profile}`, '--disable-updates', workspaceFile];
    assert.equal(resolveActualLaunchResource(launch.environment, args), fs.realpathSync.native(workspaceFile));
    const preparedFromActualArgs = prepareLifecycleLaunch(
      root,
      {
        LA_E2E_CLI_USER_DATA_DIR: profile,
        LA_E2E_CLI_STARTUP_RESOURCE: workspaceFile,
        LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: appDir,
      },
      { launchArgs: args }
    );
    assert.equal(preparedFromActualArgs.startupResource, fs.realpathSync.native(workspaceFile));
    assert.equal(preparedFromActualArgs.requiredWorkspace, fs.realpathSync.native(appDir));
    assert.throws(
      () =>
        prepareLifecycleLaunch(
          root,
          {
            LA_E2E_CLI_USER_DATA_DIR: profile,
            LA_E2E_CLI_STARTUP_RESOURCE: appDir,
            LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: appDir,
          },
          { launchArgs: args }
        ),
      /Configured lifecycle startup resource differs from the actual CLI launch resource/
    );
    const bound = bindLifecycleProfile(launch.environment, args);
    const receipt = JSON.parse(fs.readFileSync(bound.LA_E2E_LIFECYCLE_PRODUCER_BINDING, 'utf8'));
    assert.equal(receipt.startupResource, fs.realpathSync.native(workspaceFile));
    assert.equal(receipt.requiredWorkspace, appDir);
    assert.equal(bound.LA_E2E_CLI_STARTUP_RESOURCE, undefined);
    assert.throws(
      () => bindLifecycleProfile({ ...launch.environment, LA_E2E_CLI_STARTUP_RESOURCE: appDir }, args),
      /differs from the actual CLI launch resource/
    );

    const aliasSegment = path.join(workspaceDir, 'alias-segment');
    fs.mkdirSync(aliasSegment);
    const aliasWorkspace = path.join(aliasSegment, '..', path.basename(workspaceFile));
    const aliasLaunch = prepareLifecycleLaunch(root, {
      LA_E2E_CLI_USER_DATA_DIR: profile,
      LA_E2E_CLI_STARTUP_RESOURCE: aliasWorkspace,
      LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: appDir,
      UseSharedCompilation: 'false',
      DOTNET_CLI_USE_MSBUILD_SERVER: '0',
      MSBUILDDISABLENODEREUSE: '1',
    });
    const aliasBinding = JSON.parse(fs.readFileSync(path.join(aliasLaunch.directory, 'producer-binding.json'), 'utf8'));
    assert.equal(
      aliasLaunch.environment.LA_E2E_CLI_STARTUP_RESOURCE,
      aliasWorkspace,
      'Child environment must preserve raw resource spelling'
    );
    assert.equal(
      aliasBinding.startupResource,
      fs.realpathSync.native(workspaceFile),
      'Evidence binding must retain canonical resource identity'
    );
    fs.writeFileSync(
      path.join(aliasLaunch.directory, 'binding.json'),
      JSON.stringify({ invocation: aliasLaunch.invocation, rootPid: 101 })
    );
    const aliasBound = bindLifecycleProfile(aliasLaunch.environment, [`--user-data-dir=${profile}`, aliasWorkspace]);
    const aliasReceipt = JSON.parse(fs.readFileSync(aliasBound.LA_E2E_LIFECYCLE_PRODUCER_BINDING, 'utf8'));
    assert.equal(aliasBound.LA_E2E_CLI_STARTUP_RESOURCE, aliasWorkspace, 'Profile binding must preserve raw launch spelling');
    assert.equal(aliasReceipt.startupResource, fs.realpathSync.native(workspaceFile), 'Profile receipt must retain canonical identity');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('startup resource identity is captured before cleanup and missing resources fail before capture', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-policy-startup-capture-'));
  try {
    const workspaceParent = path.join(root, 'workspaces');
    const workspaceDir = path.join(workspaceParent, 'workspace');
    const appDir = path.join(workspaceDir, 'app');
    const workspaceFile = path.join(workspaceDir, 'workspace.code-workspace');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'host.json'), '{}\n');
    fs.writeFileSync(workspaceFile, `${JSON.stringify({ folders: [{ path: './app' }] })}\n`);

    const launch = prepareLifecycleLaunch(root, {
      LA_E2E_CLI_STARTUP_RESOURCE: workspaceFile,
      LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: appDir,
    });
    const capturedStartupResource = fs.realpathSync.native(workspaceFile);
    const capturedRequiredWorkspace = fs.realpathSync.native(appDir);
    assert.equal(launch.startupResource, capturedStartupResource);
    assert.equal(launch.requiredWorkspace, capturedRequiredWorkspace);

    fs.rmSync(workspaceParent, { recursive: true, force: true });
    assert.equal(launch.startupResource, capturedStartupResource, 'Cleanup must not erase the captured canonical startup identity');
    assert.equal(launch.requiredWorkspace, capturedRequiredWorkspace, 'Cleanup must not erase the captured canonical workspace identity');

    assert.throws(
      () =>
        prepareLifecycleLaunch(root, {
          LA_E2E_CLI_STARTUP_RESOURCE: path.join(root, 'missing.code-workspace'),
          LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: path.join(root, 'missing-app'),
        }),
      /Configured lifecycle startup resource is missing or not absolute/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing or deleted lifecycle observer records remain explicit producer failures', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-policy-missing-lifecycle-records-'));
  try {
    const launch = prepareLifecycleLaunch(root, {});
    fs.writeFileSync(path.join(launch.directory, 'binding.json'), JSON.stringify({ invocation: launch.invocation, rootPid: 101 }));
    const closure = () => ({ rootPid: 101 });

    const missing = closure();
    assert.equal(produceLifecycleEvidence(missing, launch), undefined);
    assert.match(missing.lifecycleProducerError, /no authenticated extension-host lifecycle records/i);

    const deletedRecord = path.join(launch.directory, 'deleted.observer.jsonl');
    fs.writeFileSync(deletedRecord, '{"schemaVersion":1}\n');
    fs.rmSync(deletedRecord);
    const deleted = closure();
    assert.equal(produceLifecycleEvidence(deleted, launch), undefined);
    assert.match(deleted.lifecycleProducerError, /no authenticated extension-host lifecycle records/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('next startup is a separate owner-bound observation, never a fabricated success flag', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-policy-startup-'));
  try {
    const original = prepareLifecycleLaunch(root, {});
    original.closed = true;
    original.requiresStartup = true;
    const next = prepareLifecycleLaunch(root, {});
    fs.writeFileSync(path.join(next.directory, 'binding.json'), JSON.stringify({ invocation: next.invocation, rootPid: 200 }));
    const evidence = {
      invocation: original.invocation,
      nextStartupLink: original.nextStartupLink,
      requiredStartupDomain: 'extension-host',
    };
    assert.equal(resolveSubsequentStartup(evidence).startup, undefined);
    const record = {
      schemaVersion: 1,
      invocation: next.invocation,
      rootPid: 200,
      kind: 'startup',
      source: 'logicapps-subsequent-startup',
      domain: 'extension-host',
      verified: true,
      extensionHostPid: 201,
      observedAt: 100,
    };
    const file = path.join(next.directory, 'control.observer.jsonl');
    fs.writeFileSync(file, `${JSON.stringify(record)}\n`);
    assert.match(resolveSubsequentStartup(evidence).startupResolutionError, /native extension-host identity/);
    const native = {
      ownershipComplete: true,
      observedAtUtc: new Date(90).toISOString(),
      processes: [
        {
          pid: 201,
          ...identityFields('777'),
          metadataStatus: 'captured',
          commandSummary: {
            sha256: 'a'.repeat(64),
            ...(process.platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
          },
        },
      ],
    };
    const receipt = path.join(next.directory, 'control.response');
    fs.writeFileSync(receipt, JSON.stringify(native));
    record.nativeIdentity = { ...native, receipt };
    fs.writeFileSync(file, `${JSON.stringify(record)}\n`);
    const resolved = resolveSubsequentStartup(evidence);
    assert.equal(resolved.startup.actualInvocation, next.invocation);
    assert.notEqual(resolved.startup.actualInvocation, evidence.invocation);
    if (process.platform === 'linux') {
      delete native.ownershipComplete;
      record.nativeIdentity = { ...native, receipt };
      fs.writeFileSync(receipt, JSON.stringify(native));
      fs.writeFileSync(file, `${JSON.stringify(record)}\n`);
      assert.match(resolveSubsequentStartup(evidence).startupResolutionError, /ancestry capture incomplete/);
      native.ownershipComplete = true;
      record.nativeIdentity = { ...native, receipt };
      fs.writeFileSync(file, `${JSON.stringify(record)}\n`);
    }
    native.processes[0].metadataStatus = 'not-in-job';
    fs.writeFileSync(receipt, JSON.stringify(native));
    assert.match(resolveSubsequentStartup(evidence).startupResolutionError, /differs/);

    const verifier = prepareLifecycleLaunch(root, {}, { verificationOnly: true });
    verifier.closed = true;
    verifier.requiresStartup = true;
    prepareLifecycleLaunch(root, {});
    assert.equal(fs.existsSync(verifier.nextStartupLink), false, 'Verification-only launch must never link a later phase');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('nested boundary correlation requires the original host and root in both native Jobs, without rebinding child receipts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-policy-nested-control-'));
  try {
    const outer = prepareLifecycleLaunch(root, {});
    const binding = { invocation: outer.invocation, rootPid: 501 };
    fs.writeFileSync(path.join(outer.directory, 'binding.json'), JSON.stringify(binding));
    const inner = prepareLifecycleLaunch(root, { LA_E2E_LIFECYCLE_DIR: outer.directory, LA_E2E_LIFECYCLE_INVOCATION: outer.invocation });
    const childBinding = { invocation: inner.invocation, rootPid: 502 };
    fs.writeFileSync(path.join(inner.directory, 'binding.json'), JSON.stringify(childBinding));
    const original = { pid: 503, ...identityFields('123'), metadataStatus: 'captured', commandSummary: { sha256: 'a'.repeat(64) } };
    const native = { processes: [original, { ...original, pid: 502 }] };
    const receipt = path.join(outer.directory, 'synthetic-membership.response');
    fs.writeFileSync(receipt, JSON.stringify(native));
    const record = {
      schemaVersion: 1,
      ...childBinding,
      kind: 'startup',
      extensionHostPid: 503,
      nativeIdentity: { processes: [original] },
      parentIdentity: { ...native, binding, receipt },
    };
    fs.writeFileSync(path.join(inner.directory, 'synthetic.observer.jsonl'), `${JSON.stringify(record)}\n`);
    const records = retainedBoundaryRecords(outer.directory, binding);
    assert.equal(records[0].invocation, inner.invocation);
    assert.equal(records[0].nativeOwnerDirectory, inner.directory);
    native.processes[0].startTimeTicks = 'reused-pid';
    fs.writeFileSync(receipt, JSON.stringify(native));
    assert.throws(() => retainedBoundaryRecords(outer.directory, binding), /differs/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('product producer correlates capture/release before recovery and does not accept an unobserved or reused host', () => {
  const fixture = payloadFixture();
  try {
    const directory = path.join(fixture.root, 'native-owner');
    fs.mkdirSync(directory);
    fixture.launch.directory = directory;
    fixture.launch.nextStartupLink = path.join(directory, 'next-startup.json');
    const binding = { invocation: fixture.launch.invocation, rootPid: 900 };
    fs.writeFileSync(path.join(directory, 'binding.json'), JSON.stringify(binding));
    const original = {
      pid: 901,
      ...identityFields('333'),
      metadataStatus: 'captured',
      executablePath: path.join(fixture.root, 'func.exe'),
      commandSha256: 'e'.repeat(64),
      commandSummary: { sha256: 'e'.repeat(64) },
    };
    const before = path.join(directory, 'before.response');
    const after = path.join(directory, 'after.response');
    fs.writeFileSync(before, JSON.stringify({ observedAtUtc: new Date(10).toISOString(), processes: [original] }));
    fs.writeFileSync(
      after,
      JSON.stringify({ observedAtUtc: new Date(25).toISOString(), processes: [{ pid: 901, metadataStatus: 'exited-before-inspection' }] })
    );
    const hostRecord = {
      pid: 902,
      parentPid: 900,
      ...identityFields('444'),
      metadataStatus: 'captured',
      executablePath: path.join(fixture.root, 'extension-host.exe'),
      commandSummary: { sha256: 'f'.repeat(64) },
    };
    const hostIdentityReceipt = path.join(directory, 'host-identity.response');
    const host = {
      observedAtUtc: new Date(9).toISOString(),
      ownershipComplete: true,
      processes: [hostRecord],
    };
    fs.writeFileSync(hostIdentityReceipt, JSON.stringify(host));
    const lineagePath = path.join(directory, 'lineage.response');
    const lineageNative = {
      observedAtUtc: new Date(15).toISOString(),
      requestedTrees: [902],
      treeOwnershipComplete: true,
      processes: [
        {
          ...fixture.closure.activeContainedProcesses[0],
          parentPid: 902,
        },
        hostRecord,
      ],
    };
    fs.writeFileSync(lineagePath, JSON.stringify(lineageNative));
    const taskPath = path.join(directory, 'diagnostic-task.response');
    const taskNative = {
      observedAtUtc: new Date(12).toISOString(),
      ownershipComplete: true,
      processes: [{ pid: 904, metadataStatus: 'exited-before-inspection' }],
    };
    fs.writeFileSync(taskPath, JSON.stringify(taskNative));
    const startup = {
      schemaVersion: 1,
      ...binding,
      kind: 'startup',
      source: 'logicapps-subsequent-startup',
      verified: true,
      extensionHostPid: 902,
      nativeIdentity: { receipt: hostIdentityReceipt, ...host },
    };
    const shutdown = {
      schemaVersion: 1,
      ...binding,
      kind: 'shutdown',
      extensionHostPid: 902,
      nativeIdentity: host,
      shutdown: {
        source: 'logicapps-owned-shutdown',
        invocation: binding.invocation,
        verified: true,
        observedAt: 20,
        receipt: 'synthetic-shutdown',
        ownedProcesses: [original],
        processCaptureReceipt: before,
      },
      resources: {
        source: 'logicapps-resource-probe',
        invocation: binding.invocation,
        verified: true,
        observedAt: 30,
        receipt: after,
        ports: [1234],
        portProbes: [{ port: 1234, observedAt: 26 }],
        checked: ['runtime', 'design-time', 'ports', 'locks'],
        compilerIsolation: {
          source: 'contained-extension-host-environment',
          values: {
            UseSharedCompilation: 'false',
            DOTNET_CLI_USE_MSBUILD_SERVER: '0',
            MSBUILDDISABLENODEREUSE: '1',
          },
          verified: true,
        },
        descendantLineageBefore: { receipt: lineagePath, ...lineageNative },
        taskLineageRecords: [
          {
            pid: 904,
            task: 'diagnostic build',
            workspace: fixture.root,
            observedAt: 12,
            nativeIdentity: { receipt: taskPath, ...taskNative },
          },
        ],
        wrapperRecords: [],
        wrapperRelease: { processes: [], observedAtUtc: new Date(29).toISOString() },
      },
    };
    const stagedInventory = Array.from({ length: 101 }, (_, index) => ({
      relativePath: `sdk/file-${index}`,
      type: 'file',
      size: index + 1,
      sha256: String(index).padStart(64, '0'),
    }));
    Object.assign(fixture.launch.env, {
      LA_E2E_REQUIRE_STAGED_DOTNET: '1',
      LA_E2E_STAGED_DOTNET_ADMISSION: path.join(fixture.root, '.e2e-staged-dotnet.json'),
      LA_E2E_STAGED_DOTNET_ROOT: path.join(fixture.root, 'DotNetSDK'),
      LA_E2E_STAGED_DOTNET_BINARY: path.join(fixture.root, 'DotNetSDK', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'),
      LA_E2E_STAGED_DOTNET_VERSION: '10.0.405',
      LA_E2E_STAGED_DOTNET_VERSIONS: '6.0.428,8.0.428,10.0.405',
    });
    shutdown.resources.stagedDotnet = {
      verified: true,
      version: fixture.launch.env.LA_E2E_STAGED_DOTNET_VERSION,
      requiredSdkVersions: fixture.launch.env.LA_E2E_STAGED_DOTNET_VERSIONS.split(','),
      stagedRoot: fixture.launch.env.LA_E2E_STAGED_DOTNET_ROOT,
      binaryPath: fixture.launch.env.LA_E2E_STAGED_DOTNET_BINARY,
      admissionPath: fixture.launch.env.LA_E2E_STAGED_DOTNET_ADMISSION,
      inventory: stagedInventory,
      inventoryDurationMs: 100,
      inventorySha256: 'a'.repeat(64),
      receiptSha256: 'b'.repeat(64),
      finalVerificationOwner: 'native-containment-producer',
    };
    const file = path.join(directory, 'synthetic.observer.jsonl');
    const write = () => fs.writeFileSync(file, `${JSON.stringify(startup)}\n${JSON.stringify(shutdown)}\n`);
    write();
    const closure = {
      ...fixture.closure,
      rootPid: 900,
      metadataCapturedAtUtc: new Date(50).toISOString(),
      stagedDotnetFinalVerification: {
        verified: true,
        admissionPath: fixture.launch.env.LA_E2E_STAGED_DOTNET_ADMISSION,
        stagedRoot: fixture.launch.env.LA_E2E_STAGED_DOTNET_ROOT,
        binaryPath: fixture.launch.env.LA_E2E_STAGED_DOTNET_BINARY,
        version: fixture.launch.env.LA_E2E_STAGED_DOTNET_VERSION,
        requiredSdkVersions: fixture.launch.env.LA_E2E_STAGED_DOTNET_VERSIONS.split(','),
        inventorySha256: shutdown.resources.stagedDotnet.inventorySha256,
        receiptSha256: shutdown.resources.stagedDotnet.receiptSha256,
        finalVerificationDurationMs: 31_000,
        owner: 'native-containment-producer',
      },
    };
    const workspaceParent = path.join(fixture.root, 'owned-workspaces');
    const workspaceDir = path.join(workspaceParent, 'workspace');
    const appDir = path.join(workspaceDir, 'app');
    const workspaceFile = path.join(workspaceDir, 'owned.code-workspace');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'host.json'), '{}\n');
    fs.writeFileSync(workspaceFile, '{"folders":[{"path":"./app"}]}\n');
    fixture.launch.env.LA_E2E_CLI_STARTUP_RESOURCE = workspaceFile;
    fixture.launch.env.LA_E2E_CLI_WORKSPACE_PARENT = workspaceParent;
    fixture.launch.env.LA_E2E_LIFECYCLE_STARTUP_WORKSPACE = appDir;
    fixture.launch.startupResource = fs.realpathSync.native(workspaceFile);
    fixture.launch.requiredWorkspace = fs.realpathSync.native(appDir);
    startup.domain = 'design-time';
    startup.producerBinding = {
      invocation: binding.invocation,
      profile: '',
      requiredWorkspace: fixture.launch.requiredWorkspace,
      startupResource: fixture.launch.startupResource,
    };
    startup.producerBindingReceipt = path.join(directory, 'producer-binding.json');
    fs.writeFileSync(startup.producerBindingReceipt, JSON.stringify(startup.producerBinding));
    write();
    fs.rmSync(workspaceParent, { recursive: true, force: true });
    const evidence = produceLifecycleEvidence(closure, fixture.launch);
    assert.equal(evidence.requiredStartupDomain, 'design-time');
    assert.equal(evidence.startupResource, fixture.launch.startupResource);
    assert.equal(evidence.requiredWorkspace, fixture.launch.requiredWorkspace);
    assert.equal(evidence.ownedWorkspaceParent, workspaceParent);

    const validProducerBinding = startup.producerBinding;
    const validProducerBindingReceipt = startup.producerBindingReceipt;
    const assertProducerBindingRejected = (record, pattern) => {
      fs.writeFileSync(file, `${JSON.stringify(record)}\n${JSON.stringify(shutdown)}\n`);
      const rejected = { ...closure };
      assert.equal(produceLifecycleEvidence(rejected, fixture.launch), undefined);
      assert.match(rejected.lifecycleProducerError, pattern);
    };
    const missingProducerBindingReceipt = { ...startup };
    delete missingProducerBindingReceipt.producerBindingReceipt;
    assertProducerBindingRejected(missingProducerBindingReceipt, /lacks scoped producer binding receipt/);
    assertProducerBindingRejected(
      {
        ...startup,
        producerBindingReceipt: path.join(directory, '..', 'escaped-producer-binding.json'),
      },
      /producer binding receipt escaped its owner/
    );
    fs.writeFileSync(
      validProducerBindingReceipt,
      JSON.stringify({
        ...validProducerBinding,
        profile: path.join(fixture.root, 'tampered-profile'),
      })
    );
    assertProducerBindingRejected(startup, /inline producer binding differs from native receipt/);
    const wrongInvocationBinding = {
      ...validProducerBinding,
      invocation: 'foreign-producer-binding-invocation',
    };
    fs.writeFileSync(validProducerBindingReceipt, JSON.stringify(wrongInvocationBinding));
    assertProducerBindingRejected(
      {
        ...startup,
        producerBinding: wrongInvocationBinding,
      },
      /producer binding invocation differs/
    );
    fs.writeFileSync(validProducerBindingReceipt, JSON.stringify(validProducerBinding));
    startup.producerBinding = validProducerBinding;
    startup.producerBindingReceipt = validProducerBindingReceipt;
    write();

    const missingRequiredWorkspaceBinding = {
      ...startup.producerBinding,
      requiredWorkspace: '',
    };
    fs.writeFileSync(startup.producerBindingReceipt, JSON.stringify(missingRequiredWorkspaceBinding));
    fs.writeFileSync(
      file,
      `${JSON.stringify({
        ...startup,
        producerBinding: missingRequiredWorkspaceBinding,
      })}\n${JSON.stringify(shutdown)}\n`
    );
    const missingRequiredWorkspaceClosure = { ...closure };
    assert.equal(
      produceLifecycleEvidence(missingRequiredWorkspaceClosure, {
        ...fixture.launch,
        requiredWorkspace: '',
        env: {
          ...fixture.launch.env,
          LA_E2E_LIFECYCLE_STARTUP_WORKSPACE: '',
        },
      }),
      undefined,
      'A captured startup resource without its correlated Logic App workspace must not produce evidence'
    );
    assert.match(missingRequiredWorkspaceClosure.lifecycleProducerError, /did not record its exact required workspace/);
    fs.writeFileSync(startup.producerBindingReceipt, JSON.stringify(startup.producerBinding));
    write();

    validateStagedDotnetFinalVerification(closure, fixture.launch);
    fs.writeFileSync(file, `${JSON.stringify(shutdown)}\n`);
    const shutdownOnlyClosure = { ...closure };
    assert.equal(produceLifecycleEvidence(shutdownOnlyClosure, fixture.launch), undefined);
    assert.match(shutdownOnlyClosure.lifecycleProducerError, /no authenticated extension-host startup/);

    fs.writeFileSync(
      file,
      `${JSON.stringify({
        ...startup,
        nativeIdentity: {
          ...startup.nativeIdentity,
          processes: startup.nativeIdentity.processes.map((record) => ({ ...record, startTimeTicks: 'mismatched-host-identity' })),
        },
      })}\n${JSON.stringify(shutdown)}\n`
    );
    const mismatchedHostClosure = { ...closure };
    assert.equal(produceLifecycleEvidence(mismatchedHostClosure, fixture.launch), undefined);
    assert.match(mismatchedHostClosure.lifecycleProducerError, /inline identity differs from native receipt/i);
    write();

    const mismatchedSdkClosure = {
      ...closure,
      stagedDotnetFinalVerification: { ...closure.stagedDotnetFinalVerification, inventorySha256: 'c'.repeat(64) },
    };
    assert.equal(produceLifecycleEvidence(mismatchedSdkClosure, fixture.launch), undefined);
    assert.match(mismatchedSdkClosure.lifecycleProducerError, /inventorySha256/);
    for (const key of [
      'LA_E2E_REQUIRE_STAGED_DOTNET',
      'LA_E2E_STAGED_DOTNET_ADMISSION',
      'LA_E2E_STAGED_DOTNET_ROOT',
      'LA_E2E_STAGED_DOTNET_BINARY',
      'LA_E2E_STAGED_DOTNET_VERSION',
      'LA_E2E_STAGED_DOTNET_VERSIONS',
    ]) {
      delete fixture.launch.env[key];
    }
    delete shutdown.resources.stagedDotnet;
    shutdown.resources.taskLineageRecords[0].task = 'func: host start';
    write();
    const stoppedTaskClosure = { ...fixture.closure, rootPid: 900, metadataCapturedAtUtc: new Date(50).toISOString() };
    assert.ok(produceLifecycleEvidence(stoppedTaskClosure, fixture.launch));
    shutdown.resources.taskLineageRecords[0].task = 'diagnostic build';
    write();
    const capturedTask = {
      pid: 901,
      ...identityFields('666'),
      metadataStatus: 'captured',
      executablePath: path.join(fixture.root, 'task.exe'),
      commandSummary: { sha256: '6'.repeat(64) },
    };
    taskNative.processes = [capturedTask];
    fs.writeFileSync(taskPath, JSON.stringify(taskNative));
    shutdown.resources.taskLineageRecords[0].nativeIdentity = { receipt: taskPath, ...taskNative };
    shutdown.resources.taskLineageRecords[0].pid = 901;
    shutdown.resources.taskLineageRecords[0].task = 'func: host start';
    write();
    const reusedTaskClosure = { ...fixture.closure, rootPid: 900, metadataCapturedAtUtc: new Date(50).toISOString() };
    assert.ok(produceLifecycleEvidence(reusedTaskClosure, fixture.launch), reusedTaskClosure.lifecycleProducerError);
    taskNative.processes = [{ pid: 904, metadataStatus: 'exited-before-inspection' }];
    fs.writeFileSync(taskPath, JSON.stringify(taskNative));
    shutdown.resources.taskLineageRecords[0].nativeIdentity = { receipt: taskPath, ...taskNative };
    shutdown.resources.taskLineageRecords[0].pid = 904;
    shutdown.resources.taskLineageRecords[0].task = 'diagnostic build';
    write();
    const compilerPath = path.join(fixture.root, 'runtime', 'DotNetSDK', 'sdk', '10.0.100', 'Roslyn', 'bincore', 'VBCSCompiler.exe');
    const compiler = {
      pid: 905,
      parentPid: 902,
      ...identityFields('555'),
      metadataStatus: 'captured',
      executablePath: compilerPath,
      commandSummary: { sha256: '7'.repeat(64), argv0Path: compilerPath },
    };
    const compilerConsolePath = path.join(fixture.root, 'Windows', 'System32', 'conhost.exe');
    const compilerConsole = {
      pid: 906,
      parentPid: 905,
      ...identityFields('556'),
      metadataStatus: 'captured',
      executablePath: compilerConsolePath,
      commandSummary: { sha256: '6'.repeat(64), argv0Path: compilerConsolePath },
    };
    lineageNative.processes.push(compiler, compilerConsole);
    shutdown.resources.wrapperRecords = [
      {
        ...compiler,
        commandSha256: compiler.commandSummary.sha256,
        argv0Path: compiler.commandSummary.argv0Path,
        role: 'dotnet-shared-compiler',
      },
      {
        ...compilerConsole,
        commandSha256: compilerConsole.commandSummary.sha256,
        argv0Path: compilerConsole.commandSummary.argv0Path,
        role: 'console-host-for-dotnet-shared-compiler',
      },
    ];
    fs.writeFileSync(lineagePath, JSON.stringify(lineageNative));
    write();
    const compilerClosure = { ...fixture.closure, rootPid: 900, metadataCapturedAtUtc: new Date(50).toISOString() };
    assert.equal(produceLifecycleEvidence(compilerClosure, fixture.launch), undefined);
    assert.match(compilerClosure.lifecycleProducerError, /Compiler isolation failed: VBCSCompiler\/conhost/);
    shutdown.resources.wrapperRecords[1].parentPid = 999;
    write();
    const unpairedCompilerClosure = { ...fixture.closure, rootPid: 900, metadataCapturedAtUtc: new Date(50).toISOString() };
    assert.equal(produceLifecycleEvidence(unpairedCompilerClosure, fixture.launch), undefined);
    assert.match(unpairedCompilerClosure.lifecycleProducerError, /Compiler console host lacks one exact VBCS parent identity/);
    lineageNative.processes.splice(-2);
    shutdown.resources.wrapperRecords = [];
    fs.writeFileSync(lineagePath, JSON.stringify(lineageNative));
    write();
    fs.appendFileSync(
      file,
      `${JSON.stringify({
        ...startup,
        extensionHostPid: 903,
        nativeIdentity: { processes: [{ pid: 903, ...identityFields('555') }] },
      })}\n`
    );
    assert.equal(produceLifecycleEvidence(closure, fixture.launch), undefined);
    assert.match(
      closure.lifecycleProducerError,
      /lacks scoped native identity receipt/,
      'A successful final host cannot hide an unauthenticated reload host'
    );
    startup.nativeIdentity = {
      ...startup.nativeIdentity,
      processes: startup.nativeIdentity.processes.map((record) => ({ ...record, startTimeTicks: 'reused-host' })),
    };
    write();
    assert.equal(produceLifecycleEvidence(closure, fixture.launch), undefined);
    assert.match(closure.lifecycleProducerError, /inline identity differs from native receipt/);
    startup.nativeIdentity = { receipt: hostIdentityReceipt, ...host };
    shutdown.resources.portProbes = [];
    write();
    assert.equal(produceLifecycleEvidence(closure, fixture.launch), undefined);
    assert.match(closure.lifecycleProducerError, /port lacks a real/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test(
  'real Windows Job observer captures only a retained owned PID and rejects the known outside parent',
  {
    skip: process.platform !== 'win32',
    timeout: 30_000,
  },
  async () => {
    const launch = spawnContainedProcess(
      process.execPath,
      [
        '-e',
        'console.log(JSON.stringify({pid:process.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR})); process.stdin.once("data",()=>process.exit(0)); process.stdin.resume();',
      ],
      { env: { ...process.env } }
    );
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Native observer control did not start')), 15_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const observation = await observeProcesses(line.directory, [line.pid, process.pid]);
      const owned = observation.processes.find((record) => record.pid === line.pid);
      assert.equal(owned.metadataStatus, 'captured');
      assert.ok(owned.startTimeTicks);
      assert.match(owned.commandSummary.sha256, /^[a-f0-9]{64}$/);
      assert.equal(observation.processes.find((record) => record.pid === process.pid).metadataStatus, 'not-in-job');
      const tree = await observeProcessTree(line.directory, line.pid);
      assert.deepEqual(tree.requestedTrees, [line.pid]);
      assert.equal(tree.treeOwnershipComplete, true);
      assert.equal(tree.processes.length, 1);
      assert.equal(tree.processes[0].pid, line.pid);
    } finally {
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
    }
  }
);

test('contained run-e2e-cli launch overrides hostile compiler-server environment values at runtime', async () => {
  const launch = spawnContainedProcess(
    process.execPath,
    [
      '-e',
      'console.log(JSON.stringify({UseSharedCompilation:process.env.UseSharedCompilation,DOTNET_CLI_USE_MSBUILD_SERVER:process.env.DOTNET_CLI_USE_MSBUILD_SERVER,MSBUILDDISABLENODEREUSE:process.env.MSBUILDDISABLENODEREUSE}));',
    ],
    {
      env: {
        ...process.env,
        UseSharedCompilation: 'true',
        DOTNET_CLI_USE_MSBUILD_SERVER: '1',
        MSBUILDDISABLENODEREUSE: '0',
      },
    }
  );
  let output = '';
  launch.child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  const { code, signal } = await new Promise((resolve) =>
    launch.child.once('close', (childCode, childSignal) => resolve({ code: childCode, signal: childSignal }))
  );
  assert.deepEqual(JSON.parse(output.trim()), {
    UseSharedCompilation: 'false',
    DOTNET_CLI_USE_MSBUILD_SERVER: '0',
    MSBUILDDISABLENODEREUSE: '1',
  });
  assert.equal(launch.readClosure(code, signal).verified, true);
});

test(
  'real Windows tree retains exact historical identity when an intermediate in the requested-root chain exits',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async () => {
    const intermediateScript = [
      "const {spawn}=require('node:child_process');",
      "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});",
      'child.unref();',
      'console.log(child.pid);',
      'setTimeout(()=>process.exit(0),250);',
    ].join('');
    const rootScript = [
      "const {spawn}=require('node:child_process');",
      `const middle=spawn(process.execPath,['-e',${JSON.stringify(intermediateScript)}],{stdio:['ignore','pipe','ignore']});`,
      'let childPid=0;',
      'middle.stdout.once("data",data=>{childPid=Number(String(data).trim());middle.once("exit",()=>console.log(JSON.stringify({pid:process.pid,intermediatePid:middle.pid,childPid,directory:process.env.LA_E2E_LIFECYCLE_DIR})));});',
      'process.stdin.once("data",()=>{try{process.kill(childPid);}catch{}setTimeout(()=>process.exit(0),100);});',
      'process.stdin.resume();',
    ].join('');
    const launch = spawnContainedProcess(process.execPath, ['-e', rootScript], { env: { ...process.env } });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Windows intermediate-exit control did not start')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const childObservation = await observeProcesses(line.directory, [line.childPid]);
      assert.equal(childObservation.processes[0].metadataStatus, 'captured');
      const tree = await observeProcessTree(line.directory, line.pid);
      assert.equal(tree.treeOwnershipComplete, true);
      assert.ok(tree.processes.some((record) => record.pid === line.childPid && record.metadataStatus === 'captured'));
      assert.ok(tree.processes.some((record) => record.pid === line.intermediatePid && record.metadataStatus === 'captured'));
    } finally {
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
    }
  }
);

test(
  'real Windows tree reports cp.exec-style orphan outside requested subtree without poisoning completeness',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async () => {
    const intermediateScript = [
      "const {spawn}=require('node:child_process');",
      "const orphan=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});",
      'orphan.unref();',
      'console.log(orphan.pid);',
      'setTimeout(()=>process.exit(0),250);',
    ].join('');
    const rootScript = [
      "const {spawn}=require('node:child_process');",
      "const requested=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});",
      'requested.unref();',
      `const middle=spawn(process.execPath,['-e',${JSON.stringify(intermediateScript)}],{stdio:['ignore','pipe','ignore']});`,
      'let orphanPid=0;',
      'middle.stdout.once("data",data=>{orphanPid=Number(String(data).trim());middle.once("exit",()=>console.log(JSON.stringify({pid:process.pid,requestedPid:requested.pid,orphanPid,directory:process.env.LA_E2E_LIFECYCLE_DIR})));});',
      'process.stdin.once("data",()=>{for(const pid of [requested.pid,orphanPid]){try{process.kill(pid);}catch{}}setTimeout(()=>process.exit(0),100);});',
      'process.stdin.resume();',
    ].join('');
    const launch = spawnContainedProcess(process.execPath, ['-e', rootScript], { env: { ...process.env } });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Windows unrelated-orphan control did not start')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const tree = await observeProcessTree(line.directory, line.requestedPid);
      assert.equal(tree.treeOwnershipComplete, true);
      assert.ok(tree.processes.some((record) => record.pid === line.requestedPid));
      assert.equal(
        tree.processes.some((record) => record.pid === line.orphanPid),
        false
      );
      assert.equal(tree.treeCompleteness, 'complete');
      assert.ok(tree.treeOrphans.some((orphan) => orphan.pid === line.orphanPid && orphan.state === 'unrelated'));
    } finally {
      launch.child.stdin.end('close');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
    }
  }
);

test('real exclusive loopback resource probe releases its acquired socket', async () => {
  await probeReleasedPort(0);
  await probeReleasedPort(0);
});

test('Linux exact verified Roslyn inventory binds the extensionless executable, never a Windows or shared Func payload', () => {
  const fixture = payloadFixture('linux');
  try {
    const owner = installedPayloadOwners(fixture.closure, fixture.launch, 'linux')[0];
    assert.equal(owner.identity.platform, 'linux');
    assert.equal(owner.identity.bootId, bootId);
    assert.equal(path.basename(owner.executable), 'Microsoft.CodeAnalysis.LanguageServer');
    for (const change of [
      { identity: undefined },
      { identity: { ...owner.identity, bootId: '' } },
      { identity: { ...owner.identity, platform: 'win32' } },
      { executablePath: `${fixture.executable}.exe` },
      { executablePath: path.join(path.dirname(fixture.executable), 'func') },
      { commandSummary: { sha256: 'a'.repeat(64), argv0Path: '', payloadPaths: [fixture.executable] } },
      {
        commandSummary: {
          sha256: 'a'.repeat(64),
          hashEncoding: 'linux-proc-cmdline-nul-bytes',
          argv0Path: fixture.executable.replace('LanguageServer', 'LANGUAGESERVER'),
          payloadPaths: [fixture.executable.replace('LanguageServer', 'LANGUAGESERVER')],
        },
      },
    ]) {
      assert.throws(() =>
        installedPayloadOwners(
          { activeContainedProcesses: [{ ...fixture.closure.activeContainedProcesses[0], ...change }] },
          fixture.launch,
          'linux'
        )
      );
    }
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('shared runner Linux protocol retains native discriminants and refuses incomplete or cross-platform capture', () => {
  const executable = `/fixtures/ms-dotnettools.csharp-1.0.0/.roslyn/${roslynName('linux')}`;
  const scope = { LA_E2E_CLI_EXTENSIONS_DIR: '/fixtures' };
  const record = {
    pid: 123,
    ...identityFields('456', 'linux'),
    metadataStatus: 'captured',
    executablePath: executable,
    commandSummary: {
      sha256: 'a'.repeat(64),
      hashEncoding: 'linux-proc-cmdline-nul-bytes',
      argumentCount: 2,
      safeMarkers: [],
      scriptOrModuleBasenames: [],
      argv0Path: executable,
      payloadPaths: [executable],
    },
  };
  const sanitized = sanitizeContainedProcessDiagnostics([record], scope, 'linux');
  assert.equal(sanitized.valid, true);
  assert.deepEqual(sanitized.processes[0].identity, record.identity);
  assert.equal(sanitized.processes[0].executablePath, executable);
  for (const change of [
    { identity: undefined },
    { identity: { ...record.identity, bootId: '' } },
    { identity: { ...record.identity, clockTicksPerSecond: 0 } },
    { identity: { ...record.identity, kind: 'windows-filetime' } },
    { commandSummary: { ...record.commandSummary, hashEncoding: undefined } },
    { commandSummary: { ...record.commandSummary, sha256: '' } },
  ]) {
    assert.equal(sanitizeContainedProcessDiagnostics([{ ...record, ...change }], scope, 'linux').valid, false);
  }
  const windowsPayload = sanitizeContainedProcessDiagnostics([{ ...record, executablePath: `${executable}.exe` }], scope, 'linux');
  assert.equal(windowsPayload.processes[0].executablePath, `${executable}.exe`);
  assert.equal(
    sanitizeContainedProcessDiagnostics([{ pid: process.pid, metadataStatus: 'not-in-containment' }], scope, 'linux').valid,
    true,
    'Outside ownership is an explicit refusal, never a captured identity'
  );
});

test('Linux sanitizer blanks out-of-root argv0 while retaining the diagnostic record and removing raw command material', () => {
  const extensionRoot = '/approved/extensions';
  const record = {
    pid: 777,
    ...identityFields('777', 'linux'),
    metadataStatus: 'captured',
    executablePath: '/private/customer/runtime',
    commandLine: '/private/customer/runtime --secret value',
    commandSummary: {
      sha256: '7'.repeat(64),
      hashEncoding: 'linux-proc-cmdline-nul-bytes',
      argv0Path: '/private/customer/runtime',
      argumentCount: 3,
      safeMarkers: [],
      scriptOrModuleBasenames: [],
      payloadPaths: ['/private/customer/runtime', '/private/customer/secret'],
    },
  };
  const sanitized = sanitizeContainedProcessDiagnostics([record], { LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot }, 'linux');
  assert.equal(sanitized.valid, true);
  assert.equal(sanitized.processes.length, 1);
  assert.equal(sanitized.processes[0].commandSummary.argv0Path, '');
  assert.deepEqual(sanitized.processes[0].commandSummary.payloadPaths, []);
  assert.equal('executablePath' in sanitized.processes[0], false);
  assert.equal('commandLine' in sanitized.processes[0], false);
  const approved = {
    ...record,
    executablePath: `${extensionRoot}/tool`,
    commandSummary: {
      ...record.commandSummary,
      argv0Path: `${extensionRoot}/tool`,
      payloadPaths: [`${extensionRoot}/tool`],
    },
  };
  assert.equal(
    sanitizeContainedProcessDiagnostics([approved], { LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot }, 'linux').processes[0].commandSummary
      .argv0Path,
    `${extensionRoot}/tool`
  );
  for (const unsafeArgv0 of [
    `${extensionRoot}/../../private-token`,
    `${extensionRoot}//tool`,
    `${extensionRoot}/%2e%2e/private-token`,
    `${extensionRoot}\\..\\private-token`,
    '/approved/extensions-sibling/private-token',
  ]) {
    const unsafe = {
      ...approved,
      commandSummary: { ...approved.commandSummary, argv0Path: unsafeArgv0, payloadPaths: [unsafeArgv0] },
    };
    const result = sanitizeContainedProcessDiagnostics([unsafe], { LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot }, 'linux');
    assert.equal(result.valid, true);
    assert.equal(result.processes[0].commandSummary.argv0Path, '');
    assert.deepEqual(result.processes[0].commandSummary.payloadPaths, []);
  }
  const nativeSource = fs.readFileSync(path.join(__dirname, 'e2e-cli-containment-host.c'), 'utf8');
  assert.ok(nativeSource.includes('realpath(file, resolved_file)'));
  assert.ok(nativeSource.includes('strstr(file, "/../")'));
  assert.ok(nativeSource.includes('strstr(file, "%2e")'));
});

test(
  'Windows sanitizer retains approved ownership paths and removes arbitrary absolute command material',
  { skip: process.platform !== 'win32' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lineage-sanitizer-'));
    try {
      const extensions = path.join(root, 'extensions');
      const runtime = path.join(root, 'runtime');
      const systemRoot = path.join(root, 'Windows');
      const programFiles = path.join(root, 'Program Files');
      for (const directory of [extensions, runtime, systemRoot, programFiles]) fs.mkdirSync(directory);
      const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script = path.join(extensions, 'ms-azuretools.vscode-azurelogicapps-1.0.0', 'assets', 'scripts', 'get-child-processes.ps1');
      const runtimePayload = path.join(runtime, 'DotNetSDK', 'dotnet.exe');
      const arbitrary = path.join(root, 'private', 'secret.txt');
      const record = {
        pid: 501,
        ...identityFields('501', 'win32'),
        metadataStatus: 'captured',
        executablePath: executable,
        commandLine: `${executable} -File ${script} ${arbitrary}`,
        commandSummary: {
          sha256: '5'.repeat(64),
          argv0Path: executable,
          argumentCount: 4,
          safeMarkers: [],
          scriptOrModuleBasenames: ['get-child-processes.ps1'],
          payloadPaths: [executable, script, runtimePayload, arbitrary],
        },
      };
      const sanitized = sanitizeContainedProcessDiagnostics(
        [record],
        {
          LA_E2E_CLI_EXTENSIONS_DIR: extensions,
          LA_E2E_RUNTIME_DEPS_ROOT: runtime,
          SystemRoot: systemRoot,
          ProgramFiles: programFiles,
        },
        'win32'
      );
      assert.equal(sanitized.valid, true);
      assert.equal(sanitized.processes[0].executablePath, executable);
      assert.equal(sanitized.processes[0].commandSummary.argv0Path, executable);
      assert.deepEqual(sanitized.processes[0].commandSummary.payloadPaths, [executable, script, runtimePayload]);
      assert.equal('commandLine' in sanitized.processes[0], false);
      const unsafe = JSON.parse(JSON.stringify(record));
      unsafe.commandSummary.scriptOrModuleBasenames = ['..\\secret.ps1'];
      assert.equal(
        sanitizeContainedProcessDiagnostics([unsafe], { LA_E2E_CLI_EXTENSIONS_DIR: extensions, SystemRoot: systemRoot }, 'win32').valid,
        false
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test('Linux original release requires actual exit or a complete different boot/start identity, not inaccessible metadata', () => {
  const original = { pid: 123, ...identityFields('456', 'linux') };
  assert.equal(validOriginalIdentity(original, 'linux'), true);
  assert.equal(sameOriginalIdentity(original, { ...original }), true);
  for (const metadataStatus of ['inspection-failed', 'not-in-containment', 'membership-query-failed']) {
    assert.equal(originalProcessReleased(original, { pid: 123, metadataStatus, startTimeTicks: '999' }), false);
  }
  assert.equal(originalProcessReleased(original, { pid: 123, metadataStatus: 'exited-before-inspection' }), true);
  assert.equal(originalProcessReleased(original, { ...original, metadataStatus: 'captured' }), false);
  assert.equal(originalProcessReleased(original, { pid: 123, ...identityFields('999', 'linux'), metadataStatus: 'captured' }), true);
  assert.equal(originalProcessReleased(original, { pid: 123, startTimeTicks: '999', metadataStatus: 'captured' }), false);
});

test(
  'Linux native raw receipts blank traversal, encoded, repeated-separator, and sibling-prefix argv0 values',
  { skip: process.platform !== 'linux', timeout: 60_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-argv0-privacy-'));
    const extensionRoot = path.join(root, 'approved', 'extensions');
    fs.mkdirSync(extensionRoot, { recursive: true });
    try {
      for (const unsafeArgv0 of [
        `${extensionRoot}/../../private-token`,
        `${extensionRoot}//tool`,
        `${extensionRoot}/%2e%2e/private-token`,
        `${extensionRoot}\\..\\private-token`,
        `${extensionRoot}-sibling/private-token`,
      ]) {
        const nodeScript =
          'console.log(JSON.stringify({pid:process.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR}));process.stdin.once("data",()=>process.exit(0));process.stdin.resume();';
        const launch = spawnContainedProcess(
          '/bin/bash',
          ['-c', `exec -a ${JSON.stringify(unsafeArgv0)} ${JSON.stringify(process.execPath)} -e ${JSON.stringify(nodeScript)}`],
          { env: { ...process.env, LA_E2E_CLI_EXTENSIONS_DIR: extensionRoot } }
        );
        const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
        const line = await new Promise((resolve, reject) => {
          let output = '';
          const timer = setTimeout(() => reject(new Error('Linux argv0 privacy control did not start')), 10_000);
          launch.child.stdout.on('data', (chunk) => {
            output += chunk;
            if (output.includes('\n')) {
              clearTimeout(timer);
              resolve(JSON.parse(output.split('\n')[0]));
            }
          });
        });
        const observation = await observeProcesses(line.directory, [line.pid]);
        assert.equal(observation.processes[0].commandSummary.argv0Path, '');
        launch.child.stdin.end('close');
        const { code, signal } = await closed;
        assert.equal(launch.readClosure(code, signal).verified, true);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'Linux native tree ignores an uncaptured zombie without poisoning the requested live root',
  { skip: process.platform !== 'linux', timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-tree-zombie-'));
    const source = path.join(root, 'zombie.c');
    const executable = path.join(root, 'zombie');
    fs.writeFileSync(
      source,
      [
        '#include <stdio.h>',
        '#include <stdlib.h>',
        '#include <unistd.h>',
        'int main(void) {',
        '  pid_t child = fork();',
        '  if (child < 0) return 2;',
        '  if (child == 0) _exit(0);',
        '  printf("{\\"pid\\":%d,\\"childPid\\":%d,\\"directory\\":\\"%s\\"}\\n", getpid(), child, getenv("LA_E2E_LIFECYCLE_DIR"));',
        '  fflush(stdout);',
        '  getchar();',
        '  return 0;',
        '}',
      ].join('\n')
    );
    execFileSync(process.env.CC || 'cc', ['-O2', '-Wall', '-Wextra', source, '-o', executable]);
    const launch = spawnContainedProcess(executable, [], { env: { ...process.env } });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Linux zombie control startup unavailable')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const tree = await observeProcessTree(line.directory, line.pid, process.platform, {
        incompleteTreeStabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs,
      });
      assert.equal(tree.treeOwnershipComplete, true);
      assert.ok(tree.processes.some((record) => record.pid === line.pid && record.metadataStatus === 'captured'));
      assert.ok(
        !tree.processes.some((record) => record.pid === line.childPid && record.metadataStatus === 'inspection-failed'),
        'Uncaptured zombie history must not poison or enter the live requested tree'
      );
    } finally {
      launch.child.stdin.end('\n');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'Linux native tree ignores a provisional late sibling outside the requested root',
  { skip: process.platform !== 'linux', timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-tree-late-sibling-'));
    const source = path.join(root, 'late-sibling.c');
    const executable = path.join(root, 'late-sibling');
    fs.writeFileSync(
      source,
      [
        '#include <signal.h>',
        '#include <stdio.h>',
        '#include <stdlib.h>',
        '#include <sys/types.h>',
        '#include <sys/wait.h>',
        '#include <unistd.h>',
        'static void hold(void) { for (;;) pause(); }',
        'int main(void) {',
        '  int control[2], status[2];',
        '  if (pipe(control) != 0 || pipe(status) != 0) return 2;',
        '  pid_t requested = fork();',
        '  if (requested < 0) return 3;',
        '  if (requested == 0) hold();',
        '  pid_t sibling = fork();',
        '  if (sibling < 0) return 4;',
        '  if (sibling == 0) {',
        '    close(control[1]); close(status[0]);',
        '    char command;',
        '    if (read(control[0], &command, 1) != 1) _exit(5);',
        '    pid_t late = fork();',
        '    if (late < 0) _exit(6);',
        '    if (late == 0) hold();',
        '    usleep(300000);',
        '    if (write(status[1], &late, sizeof(late)) != sizeof(late)) _exit(7);',
        '    hold();',
        '  }',
        '  close(control[0]); close(status[1]);',
        '  printf("{\\"requestedPid\\":%d,\\"siblingPid\\":%d,\\"directory\\":\\"%s\\"}\\n", requested, sibling, getenv("LA_E2E_LIFECYCLE_DIR"));',
        '  fflush(stdout);',
        '  if (getchar() == EOF || write(control[1], "s", 1) != 1) return 8;',
        '  pid_t late;',
        '  if (read(status[0], &late, sizeof(late)) != sizeof(late)) return 9;',
        '  printf("{\\"latePid\\":%d}\\n", late);',
        '  fflush(stdout);',
        '  getchar();',
        '  kill(requested, SIGTERM); kill(sibling, SIGTERM); kill(late, SIGTERM);',
        '  waitpid(requested, NULL, 0); waitpid(sibling, NULL, 0); waitpid(late, NULL, 0);',
        '  return 0;',
        '}',
      ].join('\n')
    );
    execFileSync(process.env.CC || 'cc', ['-O2', '-Wall', '-Wextra', source, '-o', executable]);
    const launch = spawnContainedProcess(executable, [], { env: { ...process.env } });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    const readLine = (failure) =>
      new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error(failure)), 10_000);
        const onData = (chunk) => {
          output += chunk;
          if (!output.includes('\n')) return;
          clearTimeout(timer);
          launch.child.stdout.off('data', onData);
          resolve(JSON.parse(output.split('\n')[0]));
        };
        launch.child.stdout.on('data', onData);
      });
    try {
      const line = await readLine('Linux late-sibling control did not start');
      await awaitNativeLifecycleOwnerReady(launch);
      const baseline = await observeProcessTree(line.directory, line.requestedPid, process.platform, {
        incompleteTreeStabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs,
      });
      fs.rmSync(baseline.receipt, { force: true });
      launch.child.stdin.write('s');
      const late = await readLine('Linux late-sibling descendant did not start');
      const tree = await observeProcessTree(line.directory, line.requestedPid, process.platform, {
        incompleteTreeStabilizationTimeoutMs: 500,
      });
      assert.equal(tree.treeOwnershipComplete, true);
      assert.deepEqual(
        tree.processes.map((record) => record.pid),
        [line.requestedPid],
        'A provisional sibling lineage outside the requested root must not enter or poison its tree'
      );
      assert.ok(!tree.processes.some((record) => [line.siblingPid, late.latePid].includes(record.pid)));
    } finally {
      launch.child.stdin.end('\n');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'Linux native tree rejects a provisional late descendant inside the requested root',
  { skip: process.platform !== 'linux', timeout: 30_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-tree-late-descendant-'));
    const source = path.join(root, 'late-descendant.c');
    const executable = path.join(root, 'late-descendant');
    fs.writeFileSync(
      source,
      [
        '#include <signal.h>',
        '#include <stdio.h>',
        '#include <stdlib.h>',
        '#include <sys/types.h>',
        '#include <sys/wait.h>',
        '#include <unistd.h>',
        'static void hold(void) { for (;;) pause(); }',
        'int main(void) {',
        '  int control[2], status[2];',
        '  if (pipe(control) != 0 || pipe(status) != 0) return 2;',
        '  pid_t requested = fork();',
        '  if (requested < 0) return 3;',
        '  if (requested == 0) {',
        '    close(control[1]); close(status[0]);',
        '    char command;',
        '    if (read(control[0], &command, 1) != 1) _exit(4);',
        '    pid_t late = fork();',
        '    if (late < 0) _exit(5);',
        '    if (late == 0) hold();',
        '    usleep(300000);',
        '    if (write(status[1], &late, sizeof(late)) != sizeof(late)) _exit(6);',
        '    hold();',
        '  }',
        '  close(control[0]); close(status[1]);',
        '  printf("{\\"requestedPid\\":%d,\\"directory\\":\\"%s\\"}\\n", requested, getenv("LA_E2E_LIFECYCLE_DIR"));',
        '  fflush(stdout);',
        '  if (getchar() == EOF || write(control[1], "s", 1) != 1) return 7;',
        '  pid_t late;',
        '  if (read(status[0], &late, sizeof(late)) != sizeof(late)) return 8;',
        '  printf("{\\"latePid\\":%d}\\n", late);',
        '  fflush(stdout);',
        '  getchar();',
        '  kill(requested, SIGTERM); kill(late, SIGTERM);',
        '  waitpid(requested, NULL, 0); waitpid(late, NULL, 0);',
        '  return 0;',
        '}',
      ].join('\n')
    );
    execFileSync(process.env.CC || 'cc', ['-O2', '-Wall', '-Wextra', source, '-o', executable]);
    const launch = spawnContainedProcess(executable, [], { env: { ...process.env } });
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    const readLine = (failure) =>
      new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error(failure)), 10_000);
        const onData = (chunk) => {
          output += chunk;
          if (!output.includes('\n')) return;
          clearTimeout(timer);
          launch.child.stdout.off('data', onData);
          resolve(JSON.parse(output.split('\n')[0]));
        };
        launch.child.stdout.on('data', onData);
      });
    try {
      const line = await readLine('Linux late-descendant control did not start');
      await awaitNativeLifecycleOwnerReady(launch);
      const baseline = await observeProcessTree(line.directory, line.requestedPid, process.platform, {
        incompleteTreeStabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs,
      });
      fs.rmSync(baseline.receipt, { force: true });
      launch.child.stdin.write('s');
      await readLine('Linux requested-root descendant did not start');
      await assert.rejects(
        observeProcessTree(line.directory, line.requestedPid, process.platform, {
          incompleteTreeStabilizationTimeoutMs: 500,
        }),
        /Native process-tree ancestry is incomplete/
      );
    } finally {
      launch.child.stdin.end('\n');
      const { code, signal } = await closed;
      assert.equal(launch.readClosure(code, signal).verified, true);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'Linux native containment keeps same-image extension-host title rewrites provisional and rejects later executable changes',
  { skip: process.platform !== 'linux', timeout: 90_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-extension-host-identity-'));
    const source = path.join(root, 'identity-control.c');
    const executables = ['control-a', 'control-b', 'control-c'].map((name) => path.join(root, name));
    fs.writeFileSync(
      source,
      [
        '#include <errno.h>',
        '#include <limits.h>',
        '#include <stdio.h>',
        '#include <stdlib.h>',
        '#include <string.h>',
        '#include <unistd.h>',
        '',
        'static int request_identity(const char *step, char *response, size_t capacity) {',
        '  const char *directory = getenv("LA_E2E_LIFECYCLE_DIR");',
        '  char request[PATH_MAX], temporary[PATH_MAX];',
        '  if (!directory ||',
        '      snprintf(request, sizeof(request), "%s/%d-%s.request", directory, getpid(), step) >= (int)sizeof(request) ||',
        '      snprintf(temporary, sizeof(temporary), "%s.tmp", request) >= (int)sizeof(temporary) ||',
        '      snprintf(response, capacity, "%s.response", request) >= (int)capacity) return 2;',
        '  FILE *stream = fopen(temporary, "wx");',
        '  if (!stream) return 3;',
        '  fprintf(stream, "%d\\n", getpid());',
        '  if (fflush(stream) != 0 || fsync(fileno(stream)) != 0 || fclose(stream) != 0 || rename(temporary, request) != 0) return 4;',
        '  for (int attempt = 0; attempt < 500 && access(response, F_OK) != 0; attempt++) usleep(10000);',
        '  return access(response, F_OK) == 0 ? 0 : 5;',
        '}',
        '',
        'static void rewrite_title(char *slot, size_t capacity, const char *title) {',
        '  memset(slot, 0, capacity);',
        '  strncpy(slot, title, capacity - 1);',
        '}',
        '',
        'static int report_identity(const char *step) {',
        '  char response[PATH_MAX];',
        '  int result = request_identity(step, response, sizeof(response));',
        '  if (result != 0) return result;',
        '  printf("{\\"pid\\":%d,\\"step\\":\\"%s\\",\\"response\\":\\"%s\\"}\\n", getpid(), step, response);',
        '  return 0;',
        '}',
        '',
        'int main(int argc, char **argv) {',
        '  setvbuf(stdout, NULL, _IONBF, 0);',
        '  if (getenv("LA_E2E_IDENTITY_TITLE_MODE")) {',
        '    size_t capacity = strlen(argv[0]) + 1;',
        '    rewrite_title(argv[0], capacity, "extension-host-loading");',
        '    if (report_identity("title-loading") != 0) return 10;',
        '    rewrite_title(argv[0], capacity, "extension-host-agent-preview");',
        '    if (report_identity("title-agent-preview") != 0) return 11;',
        '    rewrite_title(argv[0], capacity, "extension-host-stable");',
        '    if (report_identity("title-stable") != 0) return 12;',
        '  } else {',
        "    const char *base = strrchr(argv[0], '/');",
        '    if (report_identity(base ? base + 1 : argv[0]) != 0) return 13;',
        '  }',
        '  for (;;) {',
        '    char command;',
        "    if (read(STDIN_FILENO, &command, 1) != 1 || command == 'q') return 0;",
        "    if (command == 'e') {",
        '      if (argc < 2) return 14;',
        '      if (argc > 2) execl(argv[1], argv[1], argv[2], (char *)NULL);',
        '      else execl(argv[1], argv[1], (char *)NULL);',
        '      return errno ? errno : 15;',
        '    }',
        '  }',
        '}',
      ].join('\n')
    );
    for (const executable of executables) {
      execFileSync(process.env.CC || 'cc', ['-O2', '-Wall', '-Wextra', source, '-o', executable]);
    }

    const readReceipt = (line) => {
      const receipt = JSON.parse(fs.readFileSync(line.response, 'utf8'));
      assert.equal(receipt.ownershipComplete, true);
      assert.equal(receipt.processes.length, 1);
      assert.equal(receipt.processes[0].pid, line.pid);
      return receipt.processes[0];
    };
    const createLineReader = (child) => {
      let buffer = '';
      const lines = [];
      const waiters = [];
      child.stdout.on('data', (chunk) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf('\n');
          if (newline < 0) return;
          const line = JSON.parse(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          const waiter = waiters.shift();
          if (waiter) waiter.resolve(line);
          else lines.push(line);
        }
      });
      return (failure) => {
        if (lines.length > 0) return Promise.resolve(lines.shift());
        return new Promise((resolve, reject) => {
          const waiter = { resolve, reject };
          waiters.push(waiter);
          const timer = setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            reject(new Error(failure));
          }, 10_000);
          waiter.resolve = (value) => {
            clearTimeout(timer);
            resolve(value);
          };
        });
      };
    };
    const closeLaunch = async (launch, closed, expectVerified) => {
      launch.child.stdin.end('q');
      const { code, signal } = await closed;
      assert.equal(code, 0);
      assert.equal(signal, null);
      const closure = launch.readClosure(code, signal);
      assert.equal(closure.containmentEmpty, true);
      if (expectVerified !== undefined) assert.equal(closure.verified, expectVerified);
    };

    try {
      const titleLaunch = spawnContainedProcess(executables[0], [], {
        env: { ...process.env, LA_E2E_IDENTITY_TITLE_MODE: '1' },
      });
      const titleClosed = new Promise((resolve) => titleLaunch.child.once('close', (code, signal) => resolve({ code, signal })));
      const readTitleLine = createLineReader(titleLaunch.child);
      let titlePid;
      for (const step of ['loading', 'agent preview', 'stable']) {
        const line = await readTitleLine(`Linux same-image ${step} identity observation did not complete`);
        titlePid ??= line.pid;
        assert.equal(line.pid, titlePid);
        const record = readReceipt(line);
        assert.equal(
          record.metadataStatus,
          'identity-provisional',
          `Same-executable ${step} command/title rewrite must remain provisional`
        );
      }
      const captured = await observeProcesses(titleLaunch.diagnosticDirectory, [titlePid], [], {
        stabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs,
      });
      assert.equal(captured.processes[0].metadataStatus, 'captured');
      assert.equal(captured.processes[0].executablePath, executables[0]);
      await closeLaunch(titleLaunch, titleClosed, true);

      const secondExecLaunch = spawnContainedProcess(executables[0], [executables[1], executables[2]], { env: { ...process.env } });
      const secondExecClosed = new Promise((resolve) => secondExecLaunch.child.once('close', (code, signal) => resolve({ code, signal })));
      const readSecondExecLine = createLineReader(secondExecLaunch.child);
      await readSecondExecLine('Linux first executable identity did not complete');
      secondExecLaunch.child.stdin.write('e');
      await readSecondExecLine('Linux replacement executable identity did not complete');
      secondExecLaunch.child.stdin.write('e');
      const secondExecRecord = readReceipt(await readSecondExecLine('Linux second executable transition identity did not complete'));
      assert.equal(secondExecRecord.metadataStatus, 'identity-changed');
      await closeLaunch(secondExecLaunch, secondExecClosed);

      const postWindowLaunch = spawnContainedProcess(executables[0], [executables[1]], { env: { ...process.env } });
      const postWindowClosed = new Promise((resolve) => postWindowLaunch.child.once('close', (code, signal) => resolve({ code, signal })));
      const readPostWindowLine = createLineReader(postWindowLaunch.child);
      const postWindowBaseline = await readPostWindowLine('Linux post-window baseline identity did not complete');
      const postWindowCaptured = await observeProcesses(postWindowLaunch.diagnosticDirectory, [postWindowBaseline.pid], [], {
        stabilizationTimeoutMs: forcedProcessTreeIncompleteRetryTimeoutMs,
      });
      assert.equal(postWindowCaptured.processes[0].metadataStatus, 'captured');
      postWindowLaunch.child.stdin.write('e');
      const postWindowRecord = readReceipt(await readPostWindowLine('Linux post-window executable transition did not complete'));
      assert.equal(postWindowRecord.metadataStatus, 'identity-changed');
      await closeLaunch(postWindowLaunch, postWindowClosed);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test(
  'Linux native owner retains original descendant identity across parent exit and rejects an outside PID without command data',
  { skip: process.platform !== 'linux', timeout: 30_000 },
  async () => {
    const launch = spawnContainedProcess(
      process.execPath,
      [
        '-e',
        [
          "const {spawn}=require('node:child_process');",
          "const child=spawn(process.execPath,['-e','console.log(\"ready\");setInterval(()=>{},1000)'],{detached:true,stdio:['ignore','pipe','ignore']});",
          'child.unref();',
          'child.stdout.once("data",()=>console.log(JSON.stringify({pid:process.pid,childPid:child.pid,directory:process.env.LA_E2E_LIFECYCLE_DIR})));',
          'process.stdin.once("data",()=>process.exit(0));process.stdin.resume();',
        ].join(''),
      ],
      { env: { ...process.env } }
    );
    const closed = new Promise((resolve) => launch.child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const line = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Linux native control startup unavailable')), 10_000);
        launch.child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('\n')) {
            clearTimeout(timer);
            resolve(JSON.parse(output.split('\n')[0]));
          }
        });
      });
      const before = await observeProcesses(line.directory, [line.childPid]);
      const original = before.processes[0];
      assert.equal(original.metadataStatus, 'captured');
      assert.equal(validOriginalIdentity(original, 'linux'), true);
      assert.match(original.commandSummary.sha256, /^[a-f0-9]{64}$/);
      assert.equal(
        original.commandSummary.sha256,
        crypto
          .createHash('sha256')
          .update(fs.readFileSync(`/proc/${line.childPid}/cmdline`))
          .digest('hex'),
        'Kernel SHA-256 must cover every raw cmdline byte, including NUL delimiters'
      );
      const outside = await observeProcesses(line.directory, [process.pid]);
      assert.deepEqual(outside.processes[0], { pid: process.pid, metadataStatus: 'not-in-containment' });
      const liveTree = await observeProcessTree(line.directory, line.pid);
      assert.equal(liveTree.treeOwnershipComplete, true);
      assert.ok(liveTree.processes.some((record) => sameOriginalIdentity(original, record, 'linux')));
      launch.child.stdin.end('exit-parent');
      const deadline = Date.now() + 10_000;
      while (fs.existsSync(`/proc/${line.pid}`)) {
        assert.ok(Date.now() < deadline, 'Control parent did not exit');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const adopted = await observeProcesses(line.directory, [line.childPid]);
      assert.equal(sameOriginalIdentity(original, adopted.processes[0], 'linux'), true);
      const { code, signal } = await closed;
      const closure = launch.readClosure(code, signal);
      assert.equal(code, 125);
      assert.equal(closure.forcedTerminationSucceeded, true);
      assert.deepEqual(closure.escapedDescendants, []);
      const captured = closure.activeContainedProcesses.find((record) => record.pid === line.childPid);
      assert.equal(sameOriginalIdentity(original, captured, 'linux'), true);
      assert.equal(captured.commandSummary.sha256, original.commandSummary.sha256);
      assert.equal(closure.verified, false);
      assert.ok(Number.isFinite(Date.parse(closure.metadataCapturedAtUtc)));
    } finally {
      if (launch.child.exitCode === null && launch.child.signalCode === null) launch.child.kill('SIGTERM');
      await closed;
    }
  }
);

test('scoped observer refuses missing timestamps, omitted PIDs and incomplete ancestry from protocol replies', async () => {
  for (const response of [
    { processes: [], observedAtUtc: new Date().toISOString(), ownershipComplete: true },
    { processes: [{ pid: 123, metadataStatus: 'inspection-failed' }], ownershipComplete: true },
    { processes: [{ pid: 123, metadataStatus: 'inspection-failed' }], observedAtUtc: new Date().toISOString(), ownershipComplete: false },
    { processes: [{ pid: 999, metadataStatus: 'captured' }], observedAtUtc: new Date().toISOString(), ownershipComplete: true },
  ]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'la-native-protocol-negative-'));
    try {
      const observed = observeProcesses(directory, [123]);
      // observeProcesses publishes the entire request before its first await.
      const request = fs.readdirSync(directory).find((entry) => entry.endsWith('.request'));
      assert.ok(request);
      assert.equal(fs.readFileSync(path.join(directory, request), 'utf8'), '123');
      fs.writeFileSync(path.join(directory, `${request}.response`), JSON.stringify(response));
      await assert.rejects(observed);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});
