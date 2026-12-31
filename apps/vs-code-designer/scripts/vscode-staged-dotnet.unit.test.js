/* global __dirname, process, require */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const staged = require('./vscode-staged-dotnet');

function sourceFixture(root, versions = staged.requiredSdkVersions) {
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), 'dotnet-host');
  for (const version of versions) {
    const sdk = path.join(source, 'sdk', version);
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(path.join(sdk, 'dotnet.dll'), `sdk-${version}`);
  }
  for (const [directory, file] of [
    ['host/fxr/10.0.16', process.platform === 'win32' ? 'hostfxr.dll' : 'libhostfxr.so'],
    ['shared/Microsoft.NETCore.App/10.0.16', 'System.Private.CoreLib.dll'],
    ['packs/Microsoft.NETCore.App.Ref/10.0.16/ref/net10.0', 'System.Runtime.dll'],
    ['templates/10.0.5', 'template.nupkg'],
    ['sdk-manifests/10.0.100/test', 'WorkloadManifest.json'],
    ['metadata/workloads', 'installed.json'],
  ]) {
    fs.mkdirSync(path.join(source, directory), { recursive: true });
    fs.writeFileSync(path.join(source, directory, file), `${directory}/${file}`);
  }
  return source;
}

const fakeExec = () => '10.0.405\n';

test('outside-root classification handles same-drive and cross-drive Windows paths', () => {
  assert.equal(staged.isOutsideRoot('C:\\owned', 'C:\\owned', path.win32), false);
  assert.equal(staged.isOutsideRoot('C:\\owned', 'C:\\owned\\child', path.win32), false);
  assert.equal(staged.isOutsideRoot('C:\\owned', 'C:\\source', path.win32), true);
  assert.equal(staged.isOutsideRoot('C:\\owned', 'D:\\source', path.win32), true);
});

test('missing, incomplete, and wrong required SDK sets fail before Code can launch', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-invalid-'));
  try {
    const runtime = path.join(root, 'runtime');
    assert.throws(
      () => staged.stageDotnetSdk(runtime, { PATH: '', DOTNET_ROOT: '', LA_E2E_DOTNET_SOURCE_ROOT: '' }),
      /No CI-provisioned \.NET SDK/
    );
    const source = sourceFixture(root, ['8.0.428', '10.0.405']);
    assert.throws(
      () => staged.stageDotnetSdk(runtime, { LA_E2E_DOTNET_SOURCE_ROOT: source }, { execFileSync: fakeExec }),
      /6\.0\.428 is missing/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('explicit source wins stale target and produces an isolated full-tree immutable admission', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-valid-'));
  try {
    const source = sourceFixture(root);
    const sourceMode = fs.statSync(path.join(source, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')).mode;
    const runtime = path.join(root, 'runtime');
    fs.mkdirSync(path.join(runtime, 'DotNetSDK'), { recursive: true });
    fs.writeFileSync(path.join(runtime, 'DotNetSDK', 'stale.txt'), 'stale-cache');
    const admission = staged.stageDotnetSdk(
      runtime,
      { LA_E2E_DOTNET_SOURCE_ROOT: source, PATH: `x${path.delimiter}${source}${path.delimiter}x` },
      { execFileSync: fakeExec }
    );
    assert.deepStrictEqual(admission.requiredSdkVersions, ['6.0.428', '8.0.428', '10.0.405']);
    assert.ok(!fs.existsSync(path.join(admission.stagedRoot, 'stale.txt')));
    assert.notStrictEqual(fs.statSync(admission.stagedRoot).ino, fs.statSync(source).ino);
    if (process.platform !== 'win32') {
      assert.notStrictEqual(
        fs.statSync(path.join(admission.stagedRoot, 'sdk', '8.0.428', 'dotnet.dll')).ino,
        fs.statSync(path.join(source, 'sdk', '8.0.428', 'dotnet.dll')).ino,
        'Staged SDK files must be copied, not hardlinked'
      );
    }
    assert.ok(admission.inventory.length > 10);
    assert.ok(admission.inventory.some((entry) => entry.relativePath === 'sdk/6.0.428/dotnet.dll'));
    assert.ok(admission.inventory.some((entry) => entry.relativePath.startsWith('packs/')));
    assert.ok(admission.inventory.some((entry) => entry.relativePath.startsWith('templates/')));
    assert.deepStrictEqual(staged.verifyStagedDotnetSdk(runtime), admission);
    assert.strictEqual(fs.statSync(path.join(source, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet')).mode, sourceMode);
    const environment = staged.stagedDotnetEnvironment(admission, {
      PATH: `${admission.stagedRoot}${path.delimiter}other${path.delimiter}${admission.stagedRoot}`,
    });
    assert.strictEqual(environment.PATH.split(path.delimiter).filter((entry) => entry === admission.stagedRoot).length, 1);
    assert.strictEqual(environment.LA_E2E_REQUIRE_STAGED_DOTNET, '1');
    assert.strictEqual(environment.VSCODE_RUNNING_TESTS, '1');
    assert.strictEqual(environment.LA_E2E_DOTNET_SOURCE_ROOT, fs.realpathSync(source));
    assert.strictEqual(environment.LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK, '1');
    assert.deepStrictEqual(JSON.parse(environment.LA_E2E_RUNTIME_DEPENDENCY_VERSIONS), {
      dotnet: '6,8,10',
      dotnetVersions: '6,8,10',
      funcCoreTools: '4',
      nodejs: '24',
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verification is read-only and added, removed, or mutated files permanently fail without receipt rebasing', () => {
  for (const mutation of ['add', 'remove', 'mutate']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `staged-dotnet-${mutation}-`));
    try {
      const source = sourceFixture(root);
      const runtime = path.join(root, 'runtime');
      const admission = staged.stageDotnetSdk(runtime, { LA_E2E_DOTNET_SOURCE_ROOT: source }, { execFileSync: fakeExec });
      const receipt = fs.readFileSync(admission.admissionPath);
      const target = path.join(admission.stagedRoot, 'sdk', '8.0.428', 'dotnet.dll');
      if (mutation === 'add') fs.writeFileSync(path.join(admission.stagedRoot, 'added.bin'), 'added');
      if (mutation === 'remove') fs.rmSync(target);
      if (mutation === 'mutate') fs.appendFileSync(target, 'changed');
      assert.throws(() => staged.verifyStagedDotnetSdk(runtime), /tree changed|missing/);
      assert.deepStrictEqual(fs.readFileSync(admission.admissionPath), receipt);
      assert.throws(
        () => staged.ensureStagedDotnetSdk(runtime, { LA_E2E_DOTNET_STAGE_OWNER: admission.ownerToken }),
        /tree changed|missing/
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('explicit source replaces a stale admission from another job while implicit reuse fails closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-owner-'));
  try {
    const source = sourceFixture(root);
    const runtime = path.join(root, 'runtime');
    const first = staged.stageDotnetSdk(
      runtime,
      { LA_E2E_DOTNET_SOURCE_ROOT: source, LA_E2E_DOTNET_STAGE_OWNER: 'old-job' },
      { execFileSync: fakeExec }
    );
    assert.throws(() => staged.ensureStagedDotnetSdk(runtime), /another job or session/);
    const second = staged.ensureStagedDotnetSdk(
      runtime,
      { LA_E2E_DOTNET_SOURCE_ROOT: source, LA_E2E_DOTNET_STAGE_OWNER: 'new-job' },
      { execFileSync: fakeExec }
    );
    assert.equal(first.ownerToken, 'old-job');
    assert.equal(second.ownerToken, 'new-job');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ADO and GitHub launch paths require one staged SDK preflight without TF_BUILD-only gating', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const config = fs.readFileSync(path.join(projectRoot, '.vscode-test.mjs'), 'utf8');
  const cli = fs.readFileSync(path.join(projectRoot, 'scripts', 'run-e2e-cli.js'), 'utf8');
  const extester = fs.readFileSync(path.join(projectRoot, 'src', 'test', 'ui', 'run-e2e.ts'), 'utf8');
  const observer = fs.readFileSync(path.join(projectRoot, 'scripts', 'vscode-lifecycle-observer.js'), 'utf8');
  const adoSetup = fs.readFileSync(
    path.resolve(projectRoot, '..', '..', '.azure-pipelines', 'templates', 'vscode-e2e-cli-setup.yml'),
    'utf8'
  );
  const github = fs.readFileSync(path.resolve(projectRoot, '..', '..', '.github', 'workflows', 'vscode-e2e.yml'), 'utf8');
  assert.match(config, /ensureStagedDotnetSdk\(dotnetStageRoot/);
  assert.match(config, /process\.once\('exit'.*rmSync/s);
  assert.match(cli, /ensureStagedDotnetSdk\(path\.resolve\(dotnetStageRoot\)/);
  assert.match(cli, /ownedDotnetStageRoots/);
  assert.match(extester, /stagedDotnet\.ensureStagedDotnetSdk\(dotnetStageRoot/);
  assert.match(extester, /process\.once\('exit'.*rmSync/s);
  assert.match(observer, /LA_E2E_REQUIRE_STAGED_DOTNET === '1'/);
  for (const version of staged.requiredSdkVersions) {
    assert.match(adoSetup, new RegExp(version.replaceAll('.', '\\.')));
    assert.match(github, new RegExp(version.replaceAll('.', '\\.')));
  }
  const setupDotnetCount = github.match(/uses: actions\/setup-dotnet@/g)?.length || 0;
  const exactSetCount = github.match(/dotnet-version:\s*\|\r?\n\s+6\.0\.428\r?\n\s+8\.0\.428\r?\n\s+10\.0\.405/g)?.length || 0;
  assert.ok(setupDotnetCount > 0);
  assert.equal(exactSetCount, setupDotnetCount, 'Every GitHub setup-dotnet invocation must provision the exact admitted SDK set');
  assert.equal(adoSetup.match(/task: UseDotNet@2/g)?.length, 3);
  assert.doesNotMatch(github, /dotnet-version:\s*['"]?(?:6|8|10)\.0\.x/);
  assert.doesNotMatch(github, /path:\s*~\/\.azurelogicapps\/dependencies\s*$/m);
  assert.doesNotMatch(github, /\.azurelogicapps\/dependencies\/DotNetSDK/);
  assert.doesNotMatch(github, /la-runtime-deps-\$\{\{ runner\.os \}\}-\s*$/m);
  for (const source of [config, cli, extester, observer]) {
    assert.doesNotMatch(source, /TF_BUILD.*STAGED_DOTNET|STAGED_DOTNET.*TF_BUILD/);
  }
});
