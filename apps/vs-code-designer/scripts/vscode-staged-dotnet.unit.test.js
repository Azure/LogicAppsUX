/* global __dirname, process, require */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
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
  return { runtimeRoot, dotnetRoot, binary };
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
});

test('local root is unique, test-owned, memoized, and never falls back to the user cache', () => {
  const created = [];
  const first = staged.resolveRuntimeDependenciesRoot(
    {},
    {
      tmpdir: () => os.tmpdir(),
      mkdtempSync: (prefix) => {
        const root = fs.mkdtempSync(prefix);
        created.push(root);
        return root;
      },
      skipHooks: true,
    }
  );
  const second = staged.resolveRuntimeDependenciesRoot({}, { skipHooks: true });
  assert.equal(first.root, second.root);
  assert.equal(first.owned, true);
  assert.equal(created.length, 1);
  assert.ok(first.root.startsWith(os.tmpdir()));
  assert.ok(!first.root.includes(path.join(os.homedir(), '.azurelogicapps')));
  fs.rmSync(first.root, { recursive: true, force: true });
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
    assert.equal(environment.PATH.split(path.delimiter).filter((entry) => entry === admission.stagedRoot).length, 1);
    assert.equal(environment.LA_E2E_RUNTIME_DEPS_ROOT, fixture.runtimeRoot);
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
});

test('.vscode-test config import behavior cleans its locally owned runtime root on exit', () => {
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
      fs.readdirSync(temporary).filter((entry) => entry.startsWith('logicapps-e2e-runtime-')),
      []
    );
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('ADO and every GitHub launch job directly provision the exact SDK set into the product-visible root', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const projectRoot = path.resolve(__dirname, '..');
  const config = fs.readFileSync(path.join(projectRoot, '.vscode-test.mjs'), 'utf8');
  const cli = fs.readFileSync(path.join(projectRoot, 'scripts', 'run-e2e-cli.js'), 'utf8');
  const extester = fs.readFileSync(path.join(projectRoot, 'src', 'test', 'ui', 'run-e2e.ts'), 'utf8');
  const observer = fs.readFileSync(path.join(projectRoot, 'scripts', 'vscode-lifecycle-observer.js'), 'utf8');
  const adoSetup = fs.readFileSync(path.join(repoRoot, '.azure-pipelines', 'templates', 'vscode-e2e-cli-setup.yml'), 'utf8');
  const adoRunSuite = fs.readFileSync(path.join(repoRoot, '.config', 'templates', 'vscode-e2e-cli-run-suite.yml'), 'utf8');
  const adoPipeline = fs.readFileSync(path.join(repoRoot, '.config', 'vscode-e2e-cli.1es.yml'), 'utf8');
  const github = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'vscode-e2e.yml'), 'utf8');
  const action = fs.readFileSync(path.join(repoRoot, '.github', 'actions', 'setup-vscode-e2e-runtime', 'action.yml'), 'utf8');

  assert.match(config, /resolveRuntimeDependenciesRoot/);
  assert.match(cli, /resolveRuntimeDependenciesRoot/);
  assert.match(extester, /resolveRuntimeDependenciesRoot/);
  assert.match(observer, /LA_E2E_REQUIRE_STAGED_DOTNET === '1'/);
  for (const version of staged.requiredSdkVersions) {
    assert.match(adoSetup, new RegExp(version.replaceAll('.', '\\.')));
    assert.match(action, new RegExp(version.replaceAll('.', '\\.')));
  }
  assert.equal(adoSetup.match(/task: UseDotNet@2/g)?.length, 3);
  assert.match(adoSetup, /installationPath: \$\(Agent\.TempDirectory\)\/logicapps-e2e-runtime\/\$\(System\.JobId\)\/DotNetSDK/);
  assert.match(adoRunSuite, /vscode-e2e-cli-setup\.yml@self[\s\S]*includeDotNet: true/);
  assert.match(adoPipeline, /vscode-e2e-cli-setup\.yml@self[\s\S]*includeDotNet: true/);
  assert.doesNotMatch(adoRunSuite, /Agent\.TempDirectory[\\/]runtime-dependencies/);
  assert.match(action, /dotnet-install\.ps1/);
  assert.match(action, /runner\.temp/);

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
  assert.doesNotMatch(github, /\.azurelogicapps\/dependencies/);
  assert.doesNotMatch(github, /\.azurelogicapps\/dependencies\/DotNetSDK/);
  assert.doesNotMatch(github, /path:\s*~\/\.azurelogicapps\/dependencies\s*$/m);
  for (const source of [config, cli, extester, observer]) {
    assert.doesNotMatch(source, /TF_BUILD.*STAGED_DOTNET|STAGED_DOTNET.*TF_BUILD/);
  }
});
