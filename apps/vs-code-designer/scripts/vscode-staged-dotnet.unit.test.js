/* global __dirname, process, require, Buffer */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');
const staged = require('./vscode-staged-dotnet');

function provisionFixture(root, versions = staged.requiredSdkVersions) {
  const runtimeRoot = path.join(root, 'runtime');
  const dotnetRoot = path.join(runtimeRoot, 'DotNetSDK');
  fs.mkdirSync(dotnetRoot, { recursive: true });
  const binary = path.join(dotnetRoot, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  fs.writeFileSync(binary, 'dotnet-host');
  if (process.platform !== 'win32') fs.chmodSync(binary, 0o755);
  for (const version of versions) {
    const sdk = path.join(dotnetRoot, 'sdk', version);
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(path.join(sdk, 'dotnet.dll'), `sdk-${version}`);
  }
  for (const [directory, file] of [
    ['host/fxr/10.0.16', process.platform === 'win32' ? 'hostfxr.dll' : 'libhostfxr.so'],
    ['shared/Microsoft.NETCore.App/10.0.16', 'System.Private.CoreLib.dll'],
    ['packs/Microsoft.NETCore.App.Ref/10.0.16/ref/net10.0', 'System.Runtime.dll'],
    ['library-packs', 'Microsoft.Azure.Functions.Worker.Extensions.dll'],
    ['templates/10.0.5', 'template.nupkg'],
    ['sdk-manifests/10.0.100/test', 'WorkloadManifest.json'],
    ['metadata/workloads', 'installed.json'],
  ]) {
    fs.mkdirSync(path.join(dotnetRoot, directory), { recursive: true });
    fs.writeFileSync(path.join(dotnetRoot, directory, file), `${directory}/${file}`);
  }
  const provisionOwner = `provision-${path.basename(root)}`;
  fs.writeFileSync(
    path.join(runtimeRoot, staged.provisionFileName),
    JSON.stringify({
      schemaVersion: 1,
      runtimeRoot,
      requiredSdkVersions: [...staged.requiredSdkVersions],
      ownerToken: provisionOwner,
    })
  );
  return { runtimeRoot, dotnetRoot, binary, provisionOwner };
}

function fakeExec(_file, args) {
  if (args[0] === '--list-sdks') {
    return staged.requiredSdkVersions.map((version) => `${version} [owned]`).join('\n');
  }
  return '10.0.405\n';
}

function admissionEnv(fixture, overrides = {}) {
  return {
    LA_E2E_RUNTIME_DEPS_ROOT: fixture.runtimeRoot,
    LA_E2E_DOTNET_INSTALL_ROOT: fixture.dotnetRoot,
    LA_E2E_DOTNET_PROVISION_OWNER: fixture.provisionOwner,
    LA_E2E_DOTNET_STAGE_OWNER: 'run-owner',
    DOTNET_INSTALL_DIR: fixture.dotnetRoot,
    DOTNET_ROOT: fixture.dotnetRoot,
    PATH: fixture.dotnetRoot,
    ...overrides,
  };
}

test.beforeEach(() => staged._test.resetForTests());

test('outside-root classification handles same-drive and cross-drive Windows paths', () => {
  assert.equal(staged.isOutsideRoot('C:\\owned', 'C:\\owned', path.win32), false);
  assert.equal(staged.isOutsideRoot('C:\\owned', 'C:\\owned\\child', path.win32), false);
  assert.equal(staged.isOutsideRoot('C:\\owned', 'C:\\source', path.win32), true);
  assert.equal(staged.isOutsideRoot('C:\\owned', 'D:\\source', path.win32), true);
  assert.throws(
    () => staged.assertSafeRuntimeRoot(path.join(os.homedir(), '.azurelogicapps', 'dependencies')),
    /Refusing to use the user's Logic Apps dependency cache/
  );
  assert.throws(
    () => staged.assertSafeRuntimeRoot(path.join(os.homedir(), '.azurelogicapps', 'dependencies', 'nested')),
    /Refusing to use the user's Logic Apps dependency cache/
  );
});

test('user-cache descendants are rejected before creating a local runtime overlay', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'user-cache-rejection-'));
  try {
    assert.throws(
      () =>
        staged.ensureLocalProvisionedRuntime(
          { LA_E2E_LOCAL_RUNTIME_CACHE_ROOT: path.join(os.homedir(), '.azurelogicapps', 'dependencies', 'nested') },
          { tmpdir: () => tempRoot }
        ),
      /Refusing to use the user's Logic Apps dependency cache/
    );
    assert.deepEqual(
      fs.readdirSync(tempRoot).filter((entry) => entry.startsWith('logicapps-e2e-runtime-')),
      []
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('user-cache aliases are rejected through physical path containment', (context) => {
  const userCacheRoot = path.join(os.homedir(), '.azurelogicapps', 'dependencies');
  if (!fs.existsSync(userCacheRoot)) {
    context.skip('User Logic Apps dependency cache does not exist on this host');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'user-cache-alias-'));
  const alias = path.join(root, 'dependencies-alias');
  try {
    fs.symlinkSync(userCacheRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => staged.assertSafeRuntimeRoot(path.join(alias, 'nested')), /Refusing to use the user's Logic Apps dependency cache/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('local root uses a stable version-keyed cache, provisions once, and never falls back to the user cache', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logicapps-e2e-local-cache-test-'));
  const keys = [
    'LA_E2E_RUNTIME_DEPS_ROOT',
    'LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT',
    'LA_E2E_DOTNET_INSTALL_ROOT',
    'LA_E2E_DOTNET_SOURCE_ROOT',
    'LA_E2E_DOTNET_PROVISION_OWNER',
    'LA_E2E_DOTNET_STAGE_OWNER',
    'DOTNET_INSTALL_DIR',
    'DOTNET_ROOT',
  ];
  const prior = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  let provisions = 0;
  const dependencies = {
    localCacheRoot: root,
    execFileSync: fakeExec,
    provisionDotnet: (dotnetRoot, versions) => {
      provisions++;
      fs.writeFileSync(path.join(dotnetRoot, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), 'dotnet-host');
      for (const version of versions) {
        const sdk = path.join(dotnetRoot, 'sdk', version);
        fs.mkdirSync(sdk, { recursive: true });
        fs.writeFileSync(path.join(sdk, 'dotnet.dll'), version);
      }
    },
  };
  try {
    const first = staged.resolveRuntimeDependenciesRoot({}, dependencies);
    const firstAdmission = staged.stageDotnetSdk(first.root, process.env, { execFileSync: fakeExec });
    staged._test.resetForTests();
    for (const key of keys) delete process.env[key];
    const second = staged.resolveRuntimeDependenciesRoot({}, dependencies);
    const secondAdmission = staged.stageDotnetSdk(second.root, process.env, { execFileSync: fakeExec });
    assert.notEqual(first.root, second.root);
    assert.equal(first.localCache, true);
    assert.equal(provisions, 1);
    assert.notEqual(firstAdmission.ownerToken, secondAdmission.ownerToken);
    assert.equal(
      process.env.LA_E2E_DOTNET_PROVISION_OWNER,
      JSON.parse(fs.readFileSync(path.join(first.root, staged.provisionFileName))).ownerToken
    );
    assert.ok(first.root.startsWith(os.tmpdir()));
    assert.ok(!first.root.includes(path.join(os.homedir(), '.azurelogicapps')));
    assert.ok(fs.existsSync(path.join(root, staged.cacheCompletionFileName)));
    fs.rmSync(path.join(root, 'DotNetSDK', 'sdk', '8.0.428'), { recursive: true, force: true });
    staged._test.resetForTests();
    for (const key of keys) delete process.env[key];
    const third = staged.resolveRuntimeDependenciesRoot({}, dependencies);
    assert.equal(provisions, 2, 'Interrupted/corrupt local SDK cache must self-heal under the provisioning lock');
    for (const overlay of [first.root, second.root, third.root]) fs.rmSync(overlay, { recursive: true, force: true });
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing, incomplete, and wrong required SDK sets fail before Code can launch with actionable provisioning guidance', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-invalid-'));
  try {
    const missingRoot = path.join(root, 'missing');
    fs.mkdirSync(missingRoot);
    assert.throws(
      () => staged.stageDotnetSdk(missingRoot, { PATH: '', DOTNET_ROOT: '' }),
      /Install 6\.0\.428, 8\.0\.428, 10\.0\.405 side-by-side/
    );
    const incomplete = provisionFixture(path.join(root, 'incomplete'), ['8.0.428', '10.0.405']);
    assert.throws(
      () => staged.stageDotnetSdk(incomplete.runtimeRoot, admissionEnv(incomplete), { execFileSync: fakeExec }),
      /6\.0\.428 is missing/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('warm managed dependency caches are retained only at the exact pinned Functions and Node versions', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-dependency-cache-'));
  try {
    const func = path.join(root, 'FuncCoreTools', process.platform === 'win32' ? 'func.exe' : 'func');
    const node = path.join(root, 'NodeJs', process.platform === 'win32' ? 'node.exe' : 'node');
    fs.mkdirSync(path.dirname(func), { recursive: true });
    fs.mkdirSync(path.dirname(node), { recursive: true });
    fs.writeFileSync(func, 'func');
    fs.writeFileSync(node, 'node');
    staged.prepareManagedDependencyCache(root, {
      execFileSync: (file) => (path.basename(file).toLowerCase().startsWith('func') ? '4.0.7000\n' : 'v24.22.1\n'),
    });

    assert.equal(fs.existsSync(path.join(root, 'FuncCoreTools')), false);
    assert.equal(fs.existsSync(path.join(root, 'NodeJs')), false);

    fs.mkdirSync(path.dirname(func), { recursive: true });
    fs.mkdirSync(path.dirname(node), { recursive: true });
    fs.writeFileSync(func, 'func');
    fs.writeFileSync(node, 'node');
    staged.prepareManagedDependencyCache(root, {
      execFileSync: (file) => (path.basename(file).toLowerCase().startsWith('func') ? '4.0.7030\n' : 'v24.22.2\n'),
    });

    assert.equal(fs.existsSync(path.join(root, 'FuncCoreTools')), true);
    assert.equal(fs.existsSync(path.join(root, 'NodeJs')), true);
    assert.throws(
      () =>
        staged.prepareManagedDependencyCache(root, {
          execFileSync: () => {
            throw new Error('probe timeout');
          },
        }),
      /leaving it unchanged/
    );
    assert.equal(fs.existsSync(path.join(root, 'FuncCoreTools')), true);
    assert.equal(fs.existsSync(path.join(root, 'NodeJs')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('provisioning lock serializes processes and preserves an abandoned lock for explicit cleanup', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-provision-lock-'));
  const helper = path.join(__dirname, 'vscode-staged-dotnet.js');
  const completion = path.join(root, 'completed');
  const count = path.join(root, 'count');
  const script = [
    `const fs=require('fs'),h=require(${JSON.stringify(helper)});`,
    `h.withProvisionLock(${JSON.stringify(root)},()=>{`,
    `if(!fs.existsSync(${JSON.stringify(completion)})){`,
    `fs.appendFileSync(${JSON.stringify(count)},'1');`,
    `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,150);`,
    `fs.writeFileSync(${JSON.stringify(completion)},'done');`,
    `}});`,
  ].join('');
  const run = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script]);
      child.once('error', reject);
      child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`lock child exited ${code}`))));
    });
  try {
    await Promise.all([run(), run()]);
    assert.equal(fs.readFileSync(count, 'utf8'), '1');
    fs.rmSync(completion, { force: true });
    fs.mkdirSync(`${root}.provision.lock`);
    fs.writeFileSync(path.join(`${root}.provision.lock`, 'owner.json'), JSON.stringify({ pid: 2147483647, createdAt: 0 }));
    assert.throws(
      () => staged.withProvisionLock(root, () => {}, { lockTimeoutMs: 0, now: () => 10_000 }),
      /remove this lock directory before retrying/
    );
    assert.equal(fs.existsSync(`${root}.provision.lock`), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(`${root}.provision.lock`, { recursive: true, force: true });
  }
});

test('provisioning lock retries when the observed lock disappears before inspection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-provision-lock-release-'));
  const lockPath = `${root}.provision.lock`;
  fs.mkdirSync(lockPath);
  fs.writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
  let firstInspection = true;
  let entered = false;
  try {
    staged.withProvisionLock(
      root,
      () => {
        entered = true;
      },
      {
        statSync: (candidate) => {
          if (candidate === lockPath && firstInspection) {
            firstInspection = false;
            const error = new Error('released');
            error.code = 'ENOENT';
            throw error;
          }
          return fs.statSync(candidate);
        },
        sleepSync: () => fs.rmSync(lockPath, { recursive: true, force: true }),
      }
    );
    assert.equal(entered, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(lockPath, { recursive: true, force: true });
  }
});

test('provisioning lock never deletes a replacement owner while waiting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-provision-lock-replacement-'));
  const lockPath = `${root}.provision.lock`;
  const metadataPath = path.join(lockPath, 'owner.json');
  fs.mkdirSync(lockPath);
  fs.writeFileSync(metadataPath, JSON.stringify({ pid: 2147483647, createdAt: 0 }));
  try {
    assert.throws(
      () =>
        staged.withProvisionLock(root, () => {}, {
          lockTimeoutMs: 0,
          now: () => 10_000,
          sleepSync: () => {},
        }),
      /Timed out waiting for local SDK provisioning lock/
    );
    assert.equal(fs.existsSync(lockPath), true);
    assert.equal(JSON.parse(fs.readFileSync(metadataPath, 'utf8')).pid, 2147483647);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(lockPath, { recursive: true, force: true });
  }
});

test('failed local provisioning removes its per-run overlay', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-provision-failure-cleanup-'));
  const cacheRoot = path.join(root, 'cache');
  const lockPath = `${cacheRoot}.provision.lock`;
  fs.mkdirSync(lockPath, { recursive: true });
  fs.writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
  try {
    assert.throws(
      () =>
        staged.ensureLocalProvisionedRuntime(
          { LA_E2E_LOCAL_RUNTIME_CACHE_ROOT: cacheRoot },
          {
            localCacheRoot: cacheRoot,
            lockTimeoutMs: 0,
            now: () => 1,
            sleepSync: () => {},
            tmpdir: () => root,
          }
        ),
      /Timed out waiting for local SDK provisioning lock/
    );
    assert.deepEqual(
      fs.readdirSync(root).filter((entry) => entry.startsWith('logicapps-e2e-runtime-')),
      []
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('explicit source, custom-code, DOTNET_ROOT, and PATH precedence must all resolve to the direct job-owned install', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-precedence-'));
  try {
    const fixture = provisionFixture(root);
    const foreign = provisionFixture(path.join(root, 'foreign'));
    for (const env of [
      admissionEnv(fixture, { LA_E2E_DOTNET_SOURCE_ROOT: fixture.dotnetRoot }),
      admissionEnv(fixture, { LA_E2E_DOTNET_SOURCE_ROOT: '', CUSTOMCODE_DOTNET_BINARY_PATH: fixture.binary }),
      admissionEnv(fixture, {
        LA_E2E_DOTNET_SOURCE_ROOT: '',
        CUSTOMCODE_DOTNET_BINARY_PATH: '',
        LA_E2E_DOTNET_INSTALL_ROOT: '',
        DOTNET_INSTALL_DIR: '',
      }),
      admissionEnv(fixture, {
        LA_E2E_DOTNET_SOURCE_ROOT: '',
        CUSTOMCODE_DOTNET_BINARY_PATH: '',
        LA_E2E_DOTNET_INSTALL_ROOT: '',
        DOTNET_INSTALL_DIR: '',
        DOTNET_ROOT: '',
      }),
    ]) {
      assert.equal(staged.resolveProvisionedDotnetRoot(fixture.runtimeRoot, env), fs.realpathSync(fixture.dotnetRoot));
    }
    assert.throws(
      () =>
        staged.resolveProvisionedDotnetRoot(fixture.runtimeRoot, admissionEnv(fixture, { LA_E2E_DOTNET_SOURCE_ROOT: foreign.dotnetRoot })),
      /must resolve to the admitted job-owned root/
    );
    assert.throws(
      () =>
        staged.resolveProvisionedDotnetRoot(fixture.runtimeRoot, admissionEnv(fixture, { CUSTOMCODE_DOTNET_BINARY_PATH: foreign.binary })),
      /must be the admitted staged dotnet executable|must resolve to the admitted job-owned root/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('consumer job normalization overrides every producer-job SDK path before config admission', () => {
  const producerRoot = path.resolve('producer-job', 'runtime');
  const consumerRoot = path.resolve('consumer-job', 'runtime');
  const normalized = staged.normalizeProvisionedEnvironment(consumerRoot, {
    LA_E2E_RUNTIME_DEPS_ROOT: producerRoot,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: producerRoot,
    LA_E2E_DOTNET_SOURCE_ROOT: path.join(producerRoot, 'DotNetSDK'),
    LA_E2E_DOTNET_INSTALL_ROOT: path.join(producerRoot, 'DotNetSDK'),
    DOTNET_INSTALL_DIR: path.join(producerRoot, 'DotNetSDK'),
    DOTNET_ROOT: path.join(producerRoot, 'DotNetSDK'),
    LA_E2E_DOTNET_STAGE_OWNER: 'consumer-owner',
  });

  const expectedDotnet = path.join(consumerRoot, 'DotNetSDK');
  assert.equal(normalized.LA_E2E_RUNTIME_DEPS_ROOT, consumerRoot);
  assert.equal(normalized.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, consumerRoot);
  for (const key of ['LA_E2E_DOTNET_SOURCE_ROOT', 'LA_E2E_DOTNET_INSTALL_ROOT', 'DOTNET_INSTALL_DIR', 'DOTNET_ROOT']) {
    assert.equal(normalized[key], expectedDotnet);
  }
  assert.equal(normalized.LA_E2E_DOTNET_STAGE_OWNER, 'consumer-owner');
});

test(
  'Windows SDK normalization preserves workspace vscode-test resolution for process spawn',
  { skip: process.platform !== 'win32' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-test-path-control-'));
    try {
      const fixture = provisionFixture(root);
      const workspaceBin = path.join(root, 'workspace', 'node_modules', '.bin');
      fs.mkdirSync(workspaceBin, { recursive: true });
      fs.writeFileSync(path.join(workspaceBin, 'vscode-test.cmd'), '@echo off\r\necho resolved\r\n');
      const admission = staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), { execFileSync: fakeExec });
      const environment = {
        ...process.env,
        ...staged.stagedDotnetEnvironment(admission, { ...process.env, Path: `${workspaceBin}${path.delimiter}${process.env.Path || ''}` }),
      };
      for (const key of Object.keys(environment)) {
        if (key.toLowerCase() === 'path' && key !== 'Path') delete environment[key];
      }
      const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'vscode-test'], { env: environment, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /resolved/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
);

test('direct provisioning writes one immutable full-tree admission with modes and no second copy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-valid-'));
  try {
    const fixture = provisionFixture(root);
    let hashes = 0;
    const admission = staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), {
      execFileSync: fakeExec,
      hashFile: (file) => {
        hashes++;
        return require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      },
    });
    assert.equal(admission.stagedRoot, fs.realpathSync(fixture.dotnetRoot));
    assert.equal(admission.sourceRoot, admission.stagedRoot);
    assert.deepEqual(admission.requiredSdkVersions, ['6.0.428', '8.0.428', '10.0.405']);
    assert.ok(admission.inventory.some((entry) => entry.relativePath.startsWith('library-packs/')));
    assert.ok(admission.inventory.every((entry) => Object.hasOwn(entry, 'mode')));
    if (process.platform === 'win32') {
      assert.ok(admission.inventory.every((entry) => Object.hasOwn(entry, 'fileIdentity')));
    } else {
      assert.equal(admission.inventory.find((entry) => entry.relativePath === 'dotnet')?.executable, true);
    }
    assert.equal(hashes, admission.inventory.filter((entry) => entry.type === 'file').length);
    const receipt = fs.readFileSync(admission.admissionPath);
    assert.equal(path.dirname(admission.admissionPath), fixture.runtimeRoot);
    assert.ok(!admission.admissionPath.startsWith(`${fixture.dotnetRoot}${path.sep}`));
    const cheap = staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: false });
    assert.equal(cheap.inventorySha256, admission.inventorySha256);
    assert.deepEqual(fs.readFileSync(admission.admissionPath), receipt);
    const environment = staged.stagedDotnetEnvironment(admission, {
      PATH: `${admission.stagedRoot}${path.delimiter}other${path.delimiter}${admission.stagedRoot}`,
    });
    const environmentPath = environment.Path || environment.PATH;
    assert.equal(environmentPath.split(path.delimiter).filter((entry) => entry === admission.stagedRoot).length, 1);
    if (process.platform === 'win32') {
      const windowsEnvironment = staged.stagedDotnetEnvironment(admission, { Path: `workspace-bin${path.delimiter}tool-bin` });
      assert.equal(windowsEnvironment.PATH, undefined);
      assert.ok(windowsEnvironment.Path.includes('workspace-bin'));
      assert.ok(windowsEnvironment.Path.includes('tool-bin'));
      const mergedEnvironment = staged.stagedDotnetEnvironment(admission, {
        Path: 'inherited-bin',
        PATH: `workspace-bin${path.delimiter}inherited-bin`,
      });
      assert.equal(mergedEnvironment.PATH, undefined);
      assert.ok(mergedEnvironment.Path.includes('workspace-bin'));
    }
    assert.equal(environment.LA_E2E_RUNTIME_DEPS_ROOT, fixture.runtimeRoot);
    assert.equal(environment.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, fixture.runtimeRoot);
    assert.equal(environment.DOTNET_CLI_HOME, path.join(fixture.runtimeRoot, '.dotnet-cli-home'));
    assert.equal(environment.DOTNET_SKIP_FIRST_TIME_EXPERIENCE, '1');
    assert.equal(environment.DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE, '1');
    assert.equal(environment.NUGET_PACKAGES, path.join(fixture.runtimeRoot, '.nuget', 'packages'));
    assert.equal(environment.MSBUILDDISABLENODEREUSE, '1');
    assert.equal(environment.DOTNET_CLI_USE_MSBUILD_SERVER, '0');
    assert.equal(environment.UseSharedCompilation, 'false');
    assert.deepEqual(JSON.parse(environment.LA_E2E_RUNTIME_DEPENDENCY_VERSIONS), {
      dotnet: '6,8,10',
      dotnetVersions: '6,8,10',
      funcCoreTools: '4.0.7030',
      nodejs: '24.22.2',
    });
    assert.equal(staged.stagedDotnetSettings(admission)['azureLogicAppsStandard.autoRuntimeDependenciesPath'], fixture.runtimeRoot);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('final full verification detects add, remove, content mutation, and mode mutation without receipt rebasing', () => {
  for (const mutation of ['add', 'remove', 'mutate', ...(process.platform === 'win32' ? [] : ['mode'])]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `staged-dotnet-${mutation}-`));
    try {
      const fixture = provisionFixture(root);
      const admission = staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), { execFileSync: fakeExec });
      const receipt = fs.readFileSync(admission.admissionPath);
      const target = path.join(admission.stagedRoot, 'sdk', '8.0.428', 'dotnet.dll');
      if (mutation === 'add') fs.writeFileSync(path.join(admission.stagedRoot, 'added.bin'), 'added');
      if (mutation === 'remove') fs.rmSync(target);
      if (mutation === 'mutate') fs.appendFileSync(target, 'changed');
      if (mutation === 'mode') fs.chmodSync(target, 0o755);
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.throws(
          () => staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: true, force: true }),
          /tree changed|metadata changed/
        );
        assert.deepEqual(fs.readFileSync(admission.admissionPath), receipt);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('admission fails closed on symlinks or junctions inside the SDK tree', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-link-'));
  try {
    const fixture = provisionFixture(root);
    const target = path.join(fixture.dotnetRoot, 'linked-target');
    const link = path.join(fixture.dotnetRoot, 'linked-entry');
    fs.mkdirSync(target);
    try {
      fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      t.skip(`Link creation unavailable: ${error.message}`);
      return;
    }
    assert.throws(
      () => staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), { execFileSync: fakeExec }),
      /must not contain links/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('repeated ensure calls memoize admission and never rehash at launch call sites', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-memo-'));
  try {
    const fixture = provisionFixture(root);
    let hashes = 0;
    const dependencies = {
      execFileSync: fakeExec,
      hashFile: (file) => {
        hashes++;
        return require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      },
    };
    const admission = staged.ensureStagedDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), dependencies);
    const admittedHashes = hashes;
    for (let index = 0; index < 45; index++) {
      assert.equal(staged.ensureStagedDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), dependencies), admission);
    }
    assert.equal(hashes, admittedHashes);
    staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: true, hashFile: dependencies.hashFile });
    const finalHashes = hashes;
    staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: true, hashFile: dependencies.hashFile });
    assert.equal(hashes, finalHashes, 'Repeated final-proof reads must reuse the process memoized full inventory');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('stale admission from another session fails and is never replaced by source/cache precedence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-owner-'));
  try {
    const fixture = provisionFixture(root);
    staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture, { LA_E2E_DOTNET_STAGE_OWNER: 'old-job' }), {
      execFileSync: fakeExec,
    });

    staged._test.resetForTests();
    assert.throws(
      () =>
        staged.ensureStagedDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture, { LA_E2E_DOTNET_STAGE_OWNER: 'new-job' }), {
          execFileSync: fakeExec,
        }),
      /stale cache or receipt reuse is forbidden/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('multiple intended processes can share one job admission with the exported owner token', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-shared-owner-'));
  try {
    const fixture = provisionFixture(root);
    const env = admissionEnv(fixture, { LA_E2E_DOTNET_STAGE_OWNER: 'shared-job-owner' });
    const first = staged.stageDotnetSdk(fixture.runtimeRoot, env, { execFileSync: fakeExec });
    staged._test.resetForTests();
    const second = staged.ensureStagedDotnetSdk(fixture.runtimeRoot, env, { execFileSync: fakeExec });
    assert.equal(second.ownerToken, first.ownerToken);
    assert.equal(second.inventorySha256, first.inventorySha256);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('receipt tampering and rebase attempts fail without rewriting the existing receipt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-receipt-tamper-'));
  try {
    const fixture = provisionFixture(root);
    const admission = staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), { execFileSync: fakeExec });
    const tampered = JSON.parse(fs.readFileSync(admission.admissionPath, 'utf8'));
    tampered.schemaVersion = 999;
    const tamperedBytes = Buffer.from(JSON.stringify(tampered));
    fs.writeFileSync(admission.admissionPath, tamperedBytes);
    staged._test.resetForTests();
    assert.throws(() => staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: false }), /schema differs/);
    assert.throws(
      () => staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), { execFileSync: fakeExec }),
      /admission already exists/
    );
    assert.deepEqual(fs.readFileSync(admission.admissionPath), tamperedBytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded admission digests are recomputed before staged SDK verification returns', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-embedded-digests-'));
  try {
    const fixture = provisionFixture(root);
    const admission = staged.stageDotnetSdk(fixture.runtimeRoot, admissionEnv(fixture), { execFileSync: fakeExec });
    const originalBytes = fs.readFileSync(admission.admissionPath);
    const original = JSON.parse(originalBytes);

    fs.writeFileSync(admission.admissionPath, JSON.stringify({ ...original, inventorySha256: '0'.repeat(64) }));
    staged._test.resetForTests();
    assert.throws(() => staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: false }), /inventory digest differs/);

    fs.writeFileSync(admission.admissionPath, JSON.stringify({ ...original, receiptSha256: '1'.repeat(64) }));
    staged._test.resetForTests();
    assert.throws(() => staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: false }), /receipt digest differs/);

    const forgedInventory = JSON.parse(JSON.stringify(original));
    forgedInventory.inventory[0] = { ...forgedInventory.inventory[0], mode: 'forged-mode' };
    forgedInventory.inventorySha256 = createHash('sha256').update(JSON.stringify(forgedInventory.inventory)).digest('hex');
    fs.writeFileSync(admission.admissionPath, JSON.stringify(forgedInventory));
    staged._test.resetForTests();
    assert.throws(() => staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: false }), /receipt digest differs/);

    fs.writeFileSync(admission.admissionPath, originalBytes);
    staged._test.resetForTests();
    assert.equal(staged.verifyStagedDotnetSdk(fixture.runtimeRoot, { full: true }).inventorySha256, original.inventorySha256);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cleanup retries failures and process signal cleanup removes owned roots without a zero exit', () => {
  let attempts = 0;
  assert.equal(
    staged.cleanupRuntimeRoot('owned', {
      rmSync: () => {
        attempts++;
        if (attempts < 3) throw new Error('locked');
      },
      existsSync: () => attempts < 3,
    }),
    true
  );
  assert.equal(attempts, 3);

  const childRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-cleanup-child-'));
  const helper = path.join(__dirname, 'vscode-staged-dotnet.js');
  const normalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-cleanup-normal-'));
  const normal = spawnSync(
    process.execPath,
    ['-e', `require(${JSON.stringify(helper)}).registerOwnedRuntimeRoot(${JSON.stringify(normalRoot)});`],
    { encoding: 'utf8' }
  );
  assert.equal(normal.status, 0);
  assert.equal(fs.existsSync(normalRoot), false);
  const script = [
    `const h=require(${JSON.stringify(helper)});`,
    `h.registerOwnedRuntimeRoot(${JSON.stringify(childRoot)});`,
    `process.emit('SIGTERM');`,
    `setTimeout(()=>{},1000);`,
  ].join('');
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(childRoot), false);
  const interruptRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-cleanup-interrupt-'));
  const interruptScript = [
    `const h=require(${JSON.stringify(helper)});`,
    `h.registerOwnedRuntimeRoot(${JSON.stringify(interruptRoot)});`,
    `process.emit('SIGINT');`,
    `setTimeout(()=>{},1000);`,
  ].join('');
  const interrupt = spawnSync(process.execPath, ['-e', interruptScript], { encoding: 'utf8' });
  assert.notEqual(interrupt.status, 0);
  assert.equal(fs.existsSync(interruptRoot), false);
});

test('.vscode-test config inspection never provisions or leaks a local runtime cache', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-config-runtime-cleanup-'));
  try {
    const configUrl = pathToFileURL(path.join(projectRoot, '.vscode-test.mjs')).href;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(configUrl)});`], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        TEMP: temporary,
        TMP: temporary,
        TMPDIR: temporary,
        LA_E2E_CONFIG_INSPECTION_ONLY: '1',
        LA_E2E_RUNTIME_DEPS_ROOT: '',
        LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      fs.readdirSync(temporary).filter((entry) => entry.startsWith('logicapps-e2e-')),
      []
    );
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('batch containment preserves external job roots and removes session-owned runtime roots', async () => {
  const { cleanupSuiteTransientRoots, createBatchRoot, createSuiteContext, SUITE_REGISTRY, verifySuiteRootContainment } =
    require('./e2e-cli-batch');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-runtime-ownership-'));
  const jobRoot = path.join(parent, 'job-runtime');
  const ownerToken = 'focused-batch-owner';
  fs.mkdirSync(path.join(jobRoot, 'DotNetSDK'), { recursive: true });
  fs.writeFileSync(
    path.join(jobRoot, staged.provisionFileName),
    JSON.stringify({ schemaVersion: 1, runtimeRoot: jobRoot, requiredSdkVersions: [...staged.requiredSdkVersions], ownerToken })
  );
  try {
    const batchRoot = createBatchRoot({ batchRoot: parent });
    assert.throws(
      () => createSuiteContext({ batchRoot, suite: SUITE_REGISTRY.unitTests, index: 0, total: 1 }),
      /requires an explicit authoritative runtime root/
    );
    const context = createSuiteContext({
      batchRoot,
      suite: SUITE_REGISTRY.unitTests,
      index: 0,
      total: 1,
      runtimeRoot: jobRoot,
      runtimeEnvironment: {
        LA_E2E_RUNTIME_DEPS_ROOT: jobRoot,
        LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: jobRoot,
        LA_E2E_DOTNET_PROVISION_OWNER: ownerToken,
        LA_E2E_RUNTIME_ROOT_LIFETIME: 'job',
      },
    });
    verifySuiteRootContainment(context);
    await cleanupSuiteTransientRoots(context);
    assert.equal(fs.existsSync(jobRoot), true);

    const sessionRoot = path.join(context.suiteRoot, 'session-runtime');
    fs.mkdirSync(sessionRoot, { recursive: true });
    await cleanupSuiteTransientRoots({
      ...context,
      runtimeRoot: sessionRoot,
      runtimeRootExternal: false,
      runtimeRootLifetime: 'session',
      tempRoot: path.join(context.suiteRoot, 'gone-temp'),
      userDataParent: path.join(context.suiteRoot, 'gone-profile'),
      workspaceRoot: path.join(context.suiteRoot, 'gone-workspace'),
      extensionsDir: path.join(context.suiteRoot, 'gone-extensions'),
      lifecycleRoot: path.join(context.suiteRoot, 'gone-lifecycle'),
    });
    assert.equal(fs.existsSync(sessionRoot), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('batch execution rejects a missing authoritative runtime root without provisioning', async () => {
  const batch = require('./e2e-cli-batch');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-runtime-root-required-'));
  const priorRuntimeRoot = process.env.LA_E2E_RUNTIME_DEPS_ROOT;
  const priorCliRuntimeRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
  delete process.env.LA_E2E_RUNTIME_DEPS_ROOT;
  delete process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
  try {
    await assert.rejects(
      () =>
        batch.runBatchSuites({
          suites: [],
          batchRoot: root,
          seedDir: path.join(root, 'missing-seed'),
          baseEnv: {},
          runSuite: async () => {
            throw new Error('must not run');
          },
        }),
      /requires an explicit authoritative runtime root/
    );
    assert.deepEqual(
      fs.readdirSync(root).filter((entry) => entry.startsWith('logicapps-e2e-runtime-')),
      []
    );
  } finally {
    if (priorRuntimeRoot === undefined) delete process.env.LA_E2E_RUNTIME_DEPS_ROOT;
    else process.env.LA_E2E_RUNTIME_DEPS_ROOT = priorRuntimeRoot;
    if (priorCliRuntimeRoot === undefined) delete process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
    else process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT = priorCliRuntimeRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('top-level batch runtime resolution provisions once and forwards both authoritative root variables', () => {
  const {
    _test: { resolveBatchRuntimeEnvironment },
  } = require('./run-e2e-cli');
  const root = path.join(os.tmpdir(), 'top-level-batch-runtime');
  let resolutions = 0;
  const resolved = resolveBatchRuntimeEnvironment(
    { PATH: 'unit-path' },
    {
      resolveRuntimeDependenciesRoot: () => {
        resolutions++;
        return { root };
      },
    }
  );
  assert.equal(resolutions, 1);
  assert.equal(resolved.LA_E2E_RUNTIME_DEPS_ROOT, root);
  assert.equal(resolved.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, root);
  const explicit = resolveBatchRuntimeEnvironment(
    { LA_E2E_RUNTIME_DEPS_ROOT: root },
    {
      resolveRuntimeDependenciesRoot: () => {
        throw new Error('explicit root must not provision');
      },
    }
  );
  assert.equal(explicit.LA_E2E_RUNTIME_DEPS_ROOT, root);
  assert.equal(explicit.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT, root);
});

test('contained host closure owns the final full-tree SDK verification outside the lifecycle hook', () => {
  const {
    _test: { bindContainedStagedDotnetVerification, finalizeContainedStagedDotnetVerification, produceContainedLifecycleEvidence },
  } = require('./run-e2e-cli');
  const root = path.join(os.tmpdir(), 'contained-final-sdk-verification');
  const admission = {
    admissionPath: path.join(root, '.e2e-staged-dotnet.json'),
    stagedRoot: path.join(root, 'DotNetSDK'),
    binaryPath: path.join(root, 'DotNetSDK', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'),
    defaultVersion: '10.0.405',
    requiredSdkVersions: ['6.0.428', '8.0.428', '10.0.405'],
    inventorySha256: 'a'.repeat(64),
    receiptSha256: 'b'.repeat(64),
    finalVerificationDurationMs: 31_000,
  };
  const calls = [];
  const closure = { verified: true, infrastructureCleanupVerified: true };
  finalizeContainedStagedDotnetVerification(
    closure,
    { LA_E2E_REQUIRE_STAGED_DOTNET: '1', LA_E2E_RUNTIME_DEPS_ROOT: root },
    {
      verifyStagedDotnetSdk: (actualRoot, options) => {
        calls.push({ actualRoot, options });
        return admission;
      },
    }
  );
  assert.deepEqual(calls, [{ actualRoot: root, options: { full: true, force: true } }]);
  assert.deepEqual(closure.stagedDotnetFinalVerification, {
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
  });
  const lifecycleLaunch = {
    env: {
      LA_E2E_REQUIRE_STAGED_DOTNET: '1',
      LA_E2E_STAGED_DOTNET_INVENTORY_SHA256: admission.inventorySha256,
      LA_E2E_STAGED_DOTNET_RECEIPT_SHA256: admission.receiptSha256,
    },
  };
  closure.nativeStagedDotnetAdmission = {
    inventorySha256: admission.inventorySha256,
    receiptSha256: admission.receiptSha256,
  };
  closure.admittedExtensionHostsDiagnosticsValid = true;
  closure.admittedExtensionHostsTruncated = false;
  closure.admittedExtensionHosts = [{ pid: 101, metadataStatus: 'captured' }];
  bindContainedStagedDotnetVerification(closure, lifecycleLaunch);
  assert.equal(closure.verified, true);
  assert.equal(closure.lifecycleEvidence, undefined, 'Natural closure binding must not depend on extension-authored lifecycle files');

  const replaced = {
    verified: true,
    infrastructureCleanupVerified: true,
    stagedDotnetFinalVerification: { ...closure.stagedDotnetFinalVerification },
    nativeStagedDotnetAdmission: { ...closure.nativeStagedDotnetAdmission, inventorySha256: 'c'.repeat(64) },
    admittedExtensionHostsDiagnosticsValid: true,
    admittedExtensionHostsTruncated: false,
    admittedExtensionHosts: [...closure.admittedExtensionHosts],
  };
  bindContainedStagedDotnetVerification(replaced, lifecycleLaunch);
  assert.equal(replaced.verified, false);
  assert.equal(replaced.infrastructureCleanupVerified, false);
  assert.equal(replaced.stagedDotnetFinalVerification.verified, false);
  assert.match(replaced.error, /inventory digest differs/);

  const failedContainment = { verified: false };
  let productionCalls = 0;
  const produce = () => {
    productionCalls++;
    failedContainment.lifecycleProducerError = 'synthetic evidence failure';
    return undefined;
  };
  produceContainedLifecycleEvidence(failedContainment, lifecycleLaunch, produce);
  produceContainedLifecycleEvidence(failedContainment, lifecycleLaunch, produce);
  assert.equal(productionCalls, 1, 'Natural binding and failed containment fallback must share one producer call');

  const failed = { verified: true, infrastructureCleanupVerified: true };
  finalizeContainedStagedDotnetVerification(
    failed,
    { LA_E2E_REQUIRE_STAGED_DOTNET: '1', LA_E2E_RUNTIME_DEPS_ROOT: root },
    {
      verifyStagedDotnetSdk: () => {
        throw new Error('synthetic immutable inventory mismatch');
      },
    }
  );
  assert.equal(failed.verified, false);
  assert.equal(failed.infrastructureCleanupVerified, false);
  assert.equal(failed.stagedDotnetFinalVerification.verified, false);
  assert.match(failed.error, /synthetic immutable inventory mismatch/);
});

test('natural staged SDK closure is bound only to the native containment receipt', () => {
  const {
    _test: { readContainmentReceipt },
  } = require('./run-e2e-cli');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-staged-admission-'));
  try {
    const extensionsRoot = path.join(root, 'extensions');
    const executablePath = path.join(extensionsRoot, process.platform === 'win32' ? 'Code.exe' : 'code');
    fs.mkdirSync(path.dirname(executablePath), { recursive: true });
    fs.writeFileSync(executablePath, 'native extension host fixture');
    const inventorySha256 = 'a'.repeat(64);
    const receiptSha256 = 'b'.repeat(64);
    const startTimeTicks = '123456789';
    const admittedHost = {
      pid: 101,
      parentPid: 100,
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
      executablePath,
      commandSummary: {
        argumentCount: 2,
        safeMarkers: process.platform === 'win32' ? ['--type=extensionHost'] : [],
        scriptOrModuleBasenames: ['extensionHostProcess.js'],
        installerScript: 'none',
        argv0Path: executablePath,
        sha256: 'c'.repeat(64),
        ...(process.platform === 'linux' ? { hashEncoding: 'linux-proc-cmdline-nul-bytes' } : {}),
      },
    };
    const receipt = {
      schemaVersion: 1,
      mechanism: process.platform === 'win32' ? 'windows-job-object' : 'linux-subreaper',
      containmentEstablished: true,
      ownershipComplete: true,
      rootPid: 100,
      rootExitCode: 0,
      rootSignal: null,
      containmentEmpty: true,
      retainedOriginalIdentitiesVerified: true,
      escapedDescendants: [],
      activeContainedProcessCount: 0,
      activeContainedProcesses: [],
      activeContainedProcessesTruncated: false,
      admittedExtensionHosts: [admittedHost],
      admittedExtensionHostsTruncated: false,
      stagedDotnetAdmission: { inventorySha256, receiptSha256 },
      metadataCapturedAtUtc: new Date().toISOString(),
      forcedTerminationAttempted: false,
      forcedTerminationSucceeded: false,
      postTerminationActiveProcessCount: 0,
    };
    const receiptPath = path.join(root, 'containment.json');
    const env = {
      ...process.env,
      LA_E2E_REQUIRE_STAGED_DOTNET: '1',
      LA_E2E_CLI_EXTENSIONS_DIR: extensionsRoot,
      LA_E2E_STAGED_DOTNET_INVENTORY_SHA256: inventorySha256,
      LA_E2E_STAGED_DOTNET_RECEIPT_SHA256: receiptSha256,
    };
    const read = (value) => {
      fs.writeFileSync(receiptPath, JSON.stringify(value));
      return readContainmentReceipt(receiptPath, 0, null, undefined, env);
    };

    assert.equal(read(receipt).verified, true);
    fs.writeFileSync(path.join(root, 'forged.observer.jsonl'), JSON.stringify({ stagedDotnetAdmission: receipt.stagedDotnetAdmission }));
    assert.equal(
      read({ ...receipt, admittedExtensionHosts: [] }).verified,
      false,
      'Extension-authored files cannot replace native admission'
    );
    assert.equal(
      read({ ...receipt, stagedDotnetAdmission: { ...receipt.stagedDotnetAdmission, inventorySha256: 'd'.repeat(64) } }).verified,
      false
    );
    assert.equal(read({ ...receipt, stagedDotnetAdmission: undefined }).verified, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ADO and every GitHub launch job directly provision the exact SDK set into the product-visible root', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const projectRoot = path.resolve(__dirname, '..');
  const config = fs.readFileSync(path.join(projectRoot, '.vscode-test.mjs'), 'utf8');
  const cli = fs.readFileSync(path.join(projectRoot, 'scripts', 'run-e2e-cli.js'), 'utf8');
  const extester = fs.readFileSync(path.join(projectRoot, 'src', 'test', 'ui', 'run-e2e.ts'), 'utf8');
  const observer = fs.readFileSync(path.join(projectRoot, 'scripts', 'vscode-lifecycle-observer.js'), 'utf8');
  const stagedHelper = fs.readFileSync(path.join(projectRoot, 'scripts', 'vscode-staged-dotnet.js'), 'utf8');
  const productConstants = fs.readFileSync(path.join(projectRoot, 'src', 'constants.ts'), 'utf8');
  const adoSetup = fs.readFileSync(path.join(repoRoot, '.azure-pipelines', 'templates', 'vscode-e2e-cli-setup.yml'), 'utf8');
  const adoArtifact = fs.readFileSync(path.join(repoRoot, '.azure-pipelines', 'templates', 'vscode-e2e-cli-build-artifacts.yml'), 'utf8');
  const adoRunSuite = fs.readFileSync(path.join(repoRoot, '.config', 'templates', 'vscode-e2e-cli-run-suite.yml'), 'utf8');
  const adoPipeline = fs.readFileSync(path.join(repoRoot, '.config', 'vscode-e2e-cli.1es.yml'), 'utf8');
  const github = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'vscode-e2e.yml'), 'utf8');
  const action = fs.readFileSync(path.join(repoRoot, '.github', 'actions', 'setup-vscode-e2e-runtime', 'action.yml'), 'utf8');

  assert.match(config, /resolveRuntimeDependenciesRoot/);
  assert.ok(
    config.indexOf('normalizeProvisionedEnvironment(dependencyRoot') < config.indexOf('ensureStagedDotnetSdk(dependencyRoot'),
    '.vscode-test config must normalize consumer-job paths before SDK admission'
  );
  assert.match(cli, /resolveRuntimeDependenciesRoot/);
  assert.match(extester, /resolveRuntimeDependenciesRoot/);
  assert.match(observer, /LA_E2E_REQUIRE_STAGED_DOTNET === '1'/);
  assert.doesNotMatch(
    observer,
    /verifyStagedDotnetSdk\([^)]*\{ full: true, force: true \}/,
    'Extension-host teardown must not synchronously hash the full SDK tree'
  );
  assert.match(cli, /finalizeContainedStagedDotnetVerification\(processCleanup, launch\.lifecycleLaunch\.env\)/);
  assert.match(cli, /finalizeContainedStagedDotnetVerification\(closure, lifecycleLaunch\.env\)/);
  assert.match(cli, /bindContainedStagedDotnetVerification\(processCleanup, launch\.lifecycleLaunch\)/);
  assert.match(cli, /bindContainedStagedDotnetVerification\(closure, lifecycleLaunch\)/);
  for (const family of [
    'runHttpTimeoutLifecycle',
    'runRunAfterPersistenceLifecycle',
    'runStatelessVariablesLifecycle',
    'runMsnWeatherLifecycle',
    'runWorkspaceArtifactRegeneration',
  ]) {
    assert.match(cli, new RegExp(`(?:async )?function ${family}`), `${family} must remain registered`);
  }
  assert.match(cli, /runDirectFamily\('workspaceMultiRoot'\)/);
  assert.ok((cli.match(/LA_E2E_RUNTIME_DEPS_ROOT: runtimeDependenciesRoot/g) || []).length >= 3);
  assert.match(cli, /LA_E2E_RUNTIME_ROOT_LIFETIME === 'session'/);
  for (const version of staged.requiredSdkVersions) {
    assert.match(adoSetup, new RegExp(version.replaceAll('.', '\\.')));
    assert.match(action, new RegExp(version.replaceAll('.', '\\.')));
  }
  assert.equal(adoSetup.match(/task: UseDotNet@2/g)?.length, 3);
  assert.match(adoSetup, /installationPath: \$\(Agent\.TempDirectory\)\/logicapps-e2e-runtime\/\$\(System\.JobId\)\/DotNetSDK/);
  assert.match(adoRunSuite, /vscode-e2e-cli-setup\.yml@self[\s\S]*includeDotNet: true/);
  assert.match(adoPipeline, /vscode-e2e-cli-setup\.yml@self[\s\S]*includeDotNet: true/);
  assert.doesNotMatch(adoRunSuite, /Agent\.TempDirectory[\\/]runtime-dependencies/);
  assert.doesNotMatch(adoArtifact, /\.e2e-(?:staged-dotnet|dotnet-provision)|LA_E2E_DOTNET_(?:SOURCE|INSTALL)_ROOT/);
  assert.match(action, /actions\/setup-dotnet@26b0ec14cb23fa6904739307f278c14f94c95bf1/);
  assert.doesNotMatch(action, /dotnet-install\.(?:ps1|sh)|LASTEXITCODE/);
  assert.doesNotMatch(stagedHelper, /https:\/\/dot\.net\/v1\/dotnet-install/);
  assert.match(action, /DOTNET_INSTALL_DIR: \$\{\{ runner\.temp \}\}\/logicapps-e2e-runtime\/DotNetSDK/);
  assert.match(action, /runner\.temp/);
  assert.match(action, /\$IsWindows/);
  assert.match(action, /LA_E2E_DOTNET_PROVISION_OWNER=\$ownerToken/);
  assert.match(action, /LA_E2E_DOTNET_STAGE_OWNER=\$ownerToken/);
  assert.equal(
    path.posix.join('/runner/temp', 'logicapps-e2e-runtime', 'DotNetSDK', 'dotnet'),
    '/runner/temp/logicapps-e2e-runtime/DotNetSDK/dotnet'
  );
  assert.equal(
    path.win32.join('D:\\runner\\temp', 'logicapps-e2e-runtime', 'DotNetSDK', 'dotnet.exe'),
    'D:\\runner\\temp\\logicapps-e2e-runtime\\DotNetSDK\\dotnet.exe'
  );
  assert.match(productConstants, new RegExp(`funcCoreTools:\\s*'${staged.requiredFuncCoreToolsVersion.replaceAll('.', '\\.')}'`));
  assert.match(productConstants, new RegExp(`nodeJs:\\s*'${staged.requiredNodeJsVersion.replaceAll('.', '\\.')}'`));

  const jobMatches = [...github.matchAll(/^ {2}([A-Za-z0-9_-]+):\r?$/gm)];
  const launchJobs = [];
  for (let index = 0; index < jobMatches.length; index++) {
    const name = jobMatches[index][1];
    const block = github.slice(jobMatches[index].index, jobMatches[index + 1]?.index ?? github.length);
    if (/(?:node|pnpm exec node)\s+[^\r\n]*(?:run-e2e(?:-cli)?\.js)/.test(block)) {
      launchJobs.push(name);
      assert.match(block, /uses: \.\/\.github\/actions\/setup-vscode-e2e-runtime/, `${name} lacks direct SDK provisioning`);
      assert.ok(
        block.indexOf('actions/checkout@') < block.indexOf('setup-vscode-e2e-runtime'),
        `${name} must check out the local setup action before invoking it`
      );
    }
  }
  assert.ok(launchJobs.length >= 10, `Expected all VS Code launch jobs, observed ${JSON.stringify(launchJobs)}`);
  assert.doesNotMatch(github, /uses: actions\/setup-dotnet@/);
  assert.match(github, /la-runtime-deps-\$\{\{ runner\.os \}\}-func-4\.0\.7030-node-24\.22\.2-v4/);
  assert.match(action, /vscode-e2e-dotnet-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-6\.0\.428-8\.0\.428-10\.0\.405-v1/);
  assert.doesNotMatch(github, /\.azurelogicapps\/dependencies/);
  assert.doesNotMatch(github, /\.azurelogicapps\/dependencies\/DotNetSDK/);
  assert.doesNotMatch(github, /path:\s*~\/\.azurelogicapps\/dependencies\s*$/m);
  for (const source of [config, cli, extester, observer]) {
    assert.doesNotMatch(source, /TF_BUILD.*STAGED_DOTNET|STAGED_DOTNET.*TF_BUILD/);
  }
});
