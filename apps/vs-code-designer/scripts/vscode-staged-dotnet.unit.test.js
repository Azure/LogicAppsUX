/* global __dirname, process, require */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const staged = require('./vscode-staged-dotnet');

function systemDotnetRoot() {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const directory of String(process.env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `dotnet${extension}`);
      if (fs.existsSync(candidate)) return path.dirname(fs.realpathSync(candidate));
    }
  }
  throw new Error('System dotnet is unavailable for staged SDK controls');
}

test('missing or invalid staged SDK fails before Code can launch', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-invalid-'));
  try {
    assert.throws(
      () => staged.stageDotnetSdk(root, { PATH: '', DOTNET_ROOT: '', LA_E2E_DOTNET_SOURCE_ROOT: '' }),
      /No prepared\/system \.NET SDK/
    );
    fs.mkdirSync(path.join(root, 'DotNetSDK'));
    fs.writeFileSync(path.join(root, 'DotNetSDK', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), 'invalid');
    assert.throws(() => staged.stageDotnetSdk(root, process.env), /Command failed|spawnSync|invalid|SDK source root/i);
    fs.rmSync(path.join(root, 'DotNetSDK'), { recursive: true, force: true });
    assert.throws(
      () =>
        staged.stageDotnetSdk(root, {
          ...process.env,
          LA_E2E_DOTNET_SOURCE_ROOT: systemDotnetRoot(),
          LA_E2E_DOTNET_SDK_MAJOR: '999',
        }),
      /major version must be 999/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('valid prepared SDK is staged with immutable version/hash inventory and acquisition settings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-dotnet-valid-'));
  try {
    const admission = staged.stageDotnetSdk(root, {
      ...process.env,
      LA_E2E_DOTNET_SOURCE_ROOT: systemDotnetRoot(),
    });
    assert.ok(fs.existsSync(admission.binaryPath));
    assert.ok(admission.inventory.length >= 4);
    assert.ok(admission.inventory.every((entry) => /^[a-f0-9]{64}$/.test(entry.sha256) && entry.size > 0));
    assert.deepStrictEqual(staged.verifyStagedDotnetSdk(root, process.env), admission);
    const settings = staged.stagedDotnetSettings(admission);
    assert.strictEqual(settings['azureLogicAppsStandard.dotnetBinaryPath'], admission.binaryPath);
    assert.strictEqual(settings['dotnetAcquisitionExtension.sharedExistingDotnetPath'], admission.binaryPath);
    assert.ok(settings['dotnetAcquisitionExtension.existingDotnetPath'].every((entry) => entry.path === admission.binaryPath));
    const environment = staged.stagedDotnetEnvironment(admission, process.env);
    assert.strictEqual(environment.LA_E2E_REQUIRE_STAGED_DOTNET, '1');
    assert.strictEqual(environment.DOTNET_ROOT, admission.stagedRoot);
    assert.strictEqual(environment.LA_E2E_STAGED_DOTNET_VERSION, admission.version);
    fs.rmSync(root, { recursive: true, force: true });
    assert.ok(fs.existsSync(admission.physicalBinary), 'Removing the staged runtime root must not delete its prepared SDK source');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ADO and GitHub launch paths require the same staged SDK preflight without TF_BUILD-only gating', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const config = fs.readFileSync(path.join(projectRoot, '.vscode-test.mjs'), 'utf8');
  const cli = fs.readFileSync(path.join(projectRoot, 'scripts', 'run-e2e-cli.js'), 'utf8');
  const extester = fs.readFileSync(path.join(projectRoot, 'src', 'test', 'ui', 'run-e2e.ts'), 'utf8');
  const observer = fs.readFileSync(path.join(projectRoot, 'scripts', 'vscode-lifecycle-observer.js'), 'utf8');
  const ado = fs.readFileSync(path.resolve(projectRoot, '..', '..', '.config', 'templates', 'vscode-e2e-cli-run-suite.yml'), 'utf8');
  const github = fs.readFileSync(path.resolve(projectRoot, '..', '..', '.github', 'workflows', 'vscode-e2e.yml'), 'utf8');
  assert.match(config, /stageDotnetSdk\(dependencyRoot/);
  assert.match(cli, /stageDotnetSdk\(path\.resolve\(runtimeDependenciesRoot\)/);
  assert.match(extester, /stagedDotnet\.stageDotnetSdk\(depsRoot/);
  assert.match(observer, /LA_E2E_REQUIRE_STAGED_DOTNET === '1'/);
  assert.match(ado, /LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT:/);
  assert.match(ado, /run-e2e-cli\.js/);
  assert.match(github, /src\/test\/ui\/run-e2e\.js|out\/test\/run-e2e\.js/);
  assert.match(github, /scripts\/run-e2e-cli\.js/);
  for (const source of [config, cli, extester, observer]) {
    assert.doesNotMatch(source, /TF_BUILD.*STAGED_DOTNET|STAGED_DOTNET.*TF_BUILD/);
  }
});
