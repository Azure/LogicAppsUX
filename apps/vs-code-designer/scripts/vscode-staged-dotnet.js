/* global module, process, require */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const admissionFileName = '.e2e-staged-dotnet.json';
const ownerTokenVariable = 'LA_E2E_DOTNET_STAGE_OWNER';
const requiredSdkVersions = Object.freeze(['6.0.428', '8.0.428', '10.0.405']);
const copiedRootEntries = Object.freeze(['host', 'sdk', 'shared', 'packs', 'templates', 'sdk-manifests', 'metadata']);
const acquisitionOwners = Object.freeze([
  'ms-dotnettools.csharp',
  'ms-dotnettools.csdevkit',
  'ms-azuretools.vscode-azurefunctions',
  'ms-azuretools.vscode-azurelogicapps',
]);

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function findExecutable(command, env = process.env) {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const directory of String(env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension}`);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return undefined;
}

function resolveDotnetSource(env = process.env) {
  const explicit = env.LA_E2E_DOTNET_SOURCE_ROOT?.trim();
  if (explicit) return path.resolve(explicit);
  if (env.DOTNET_ROOT?.trim()) return path.resolve(env.DOTNET_ROOT);
  const executable = findExecutable('dotnet', env);
  assert.ok(executable, 'No CI-provisioned .NET SDK source is available for E2E staging');
  return path.dirname(fs.realpathSync(executable));
}

function assertRequiredSdks(root, versions = requiredSdkVersions) {
  const observed = fs
    .readdirSync(path.join(root, 'sdk'))
    .filter((name) => fs.statSync(path.join(root, 'sdk', name)).isDirectory())
    .sort();
  for (const version of versions) {
    assert.ok(observed.includes(version), `CI-provisioned .NET SDK ${version} is missing; observed=${JSON.stringify(observed)}`);
  }
}

function inventoryTree(root) {
  const records = [];
  const visit = (directory) => {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      assert.ok(!stat.isSymbolicLink(), `Staged .NET SDK must not contain links: ${file}`);
      const relativePath = path.relative(root, file).replace(/\\/g, '/');
      if (stat.isDirectory()) {
        records.push({ relativePath, type: 'directory' });
        visit(file);
      } else {
        assert.ok(stat.isFile(), `Unsupported staged .NET entry type: ${file}`);
        records.push({ relativePath, type: 'file', size: stat.size, sha256: hashFile(file) });
      }
    }
  };
  visit(root);
  return records;
}

function writeAtomicJson(file, value) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: 'wx' });
  fs.renameSync(temporary, file);
}

function isOutsideRoot(root, candidate, pathImplementation = path) {
  const relative = pathImplementation.relative(root, candidate);
  return pathImplementation.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${pathImplementation.sep}`);
}

function copyPreparedSdk(sourceRoot, targetRoot, versions) {
  fs.mkdirSync(targetRoot, { recursive: false });
  const executableName = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
  for (const name of [executableName, 'LICENSE.txt', 'ThirdPartyNotices.txt']) {
    const source = path.join(sourceRoot, name);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(targetRoot, name));
  }
  for (const name of copiedRootEntries) {
    const source = path.join(sourceRoot, name);
    if (!fs.existsSync(source)) continue;
    if (name === 'sdk') {
      fs.mkdirSync(path.join(targetRoot, name));
      for (const version of versions) {
        fs.cpSync(path.join(source, version), path.join(targetRoot, name, version), { recursive: true, dereference: true });
      }
    } else {
      fs.cpSync(source, path.join(targetRoot, name), { recursive: true, dereference: true });
    }
  }
}

function stageDotnetSdk(runtimeRoot, env = process.env, dependencies = {}) {
  assert.ok(runtimeRoot && path.isAbsolute(runtimeRoot), 'E2E runtime dependency root must be absolute');
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const normalize = (value) => (process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));
  assert.equal(normalize(fs.realpathSync(runtimeRoot)), normalize(runtimeRoot), 'E2E runtime dependency root must be a real directory');
  const receiptPath = path.join(runtimeRoot, admissionFileName);
  assert.ok(!fs.existsSync(receiptPath), 'Staged .NET SDK admission already exists; verification must not rebaseline it');
  const sourceRoot = fs.realpathSync(resolveDotnetSource(env));
  assert.ok(isOutsideRoot(fs.realpathSync(runtimeRoot), sourceRoot), 'Explicit SDK source must be outside the mutable staged root');
  assertRequiredSdks(sourceRoot);
  const targetRoot = path.join(runtimeRoot, 'DotNetSDK');
  fs.rmSync(targetRoot, { recursive: true, force: true });
  copyPreparedSdk(sourceRoot, targetRoot, requiredSdkVersions);
  assertRequiredSdks(targetRoot);
  const binaryPath = path.join(targetRoot, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  const defaultVersion = (dependencies.execFileSync || execFileSync)(binaryPath, ['--version'], {
    encoding: 'utf8',
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, DOTNET_ROOT: targetRoot, DOTNET_MULTILEVEL_LOOKUP: '0' },
  }).trim();
  assert.ok(requiredSdkVersions.includes(defaultVersion), `Staged dotnet selected an unadmitted SDK: ${defaultVersion}`);
  const receipt = {
    schemaVersion: 2,
    ownerToken: env[ownerTokenVariable] || crypto.randomUUID(),
    requiredSdkVersions: [...requiredSdkVersions],
    defaultVersion,
    sourceRoot,
    stagedRoot: targetRoot,
    binaryPath,
    inventory: inventoryTree(targetRoot),
  };
  writeAtomicJson(receiptPath, receipt);
  return Object.freeze({ ...receipt, admissionPath: receiptPath });
}

function verifyStagedDotnetSdk(runtimeRoot) {
  const admissionPath = path.join(runtimeRoot, admissionFileName);
  assert.ok(fs.existsSync(admissionPath), 'Staged .NET SDK admission receipt is missing');
  const receiptBytes = fs.readFileSync(admissionPath);
  const expected = JSON.parse(receiptBytes.toString('utf8'));
  assert.deepEqual(expected.requiredSdkVersions, [...requiredSdkVersions], 'Staged .NET SDK required-version contract differs');
  assert.equal(expected.stagedRoot, path.join(runtimeRoot, 'DotNetSDK'));
  assertRequiredSdks(expected.stagedRoot, expected.requiredSdkVersions);
  assert.deepEqual(inventoryTree(expected.stagedRoot), expected.inventory, 'Staged .NET SDK tree changed after immutable admission');
  assert.deepEqual(fs.readFileSync(admissionPath), receiptBytes, 'Staged .NET SDK receipt changed during verification');
  return Object.freeze({ ...expected, admissionPath });
}

function ensureStagedDotnetSdk(runtimeRoot, env = process.env, dependencies = {}) {
  const receiptPath = path.join(runtimeRoot, admissionFileName);
  if (fs.existsSync(receiptPath)) {
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    if (receipt.ownerToken && env[ownerTokenVariable] === receipt.ownerToken) {
      return verifyStagedDotnetSdk(runtimeRoot);
    }
    assert.ok(
      env.LA_E2E_DOTNET_SOURCE_ROOT?.trim(),
      'Staged .NET SDK admission belongs to another job or session; an explicit SDK source is required to replace it'
    );
    fs.rmSync(path.join(runtimeRoot, 'DotNetSDK'), { recursive: true, force: true });
    fs.rmSync(receiptPath, { force: true });
  }
  return stageDotnetSdk(runtimeRoot, env, dependencies);
}

function stagedDotnetSettings(admission) {
  return {
    'azureLogicAppsStandard.dotnetBinaryPath': admission.binaryPath,
    'dotnetAcquisitionExtension.sharedExistingDotnetPath': admission.binaryPath,
    'dotnetAcquisitionExtension.existingDotnetPath': acquisitionOwners.map((extensionId) => ({
      extensionId,
      path: admission.binaryPath,
    })),
  };
}

function prependPathOnce(currentPath, directory) {
  const normalize = (value) => (process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));
  return [
    directory,
    ...String(currentPath || '')
      .split(path.delimiter)
      .filter(Boolean),
  ]
    .filter((entry, index, entries) => entries.findIndex((candidate) => normalize(candidate) === normalize(entry)) === index)
    .join(path.delimiter);
}

function stagedDotnetEnvironment(admission, env = process.env) {
  return {
    VSCODE_RUNNING_TESTS: '1',
    DOTNET_ROOT: admission.stagedRoot,
    DOTNET_MULTILEVEL_LOOKUP: '0',
    LA_E2E_STAGED_DOTNET_ADMISSION: admission.admissionPath,
    LA_E2E_DOTNET_SOURCE_ROOT: admission.sourceRoot,
    LA_E2E_STAGED_DOTNET_ROOT: admission.stagedRoot,
    LA_E2E_STAGED_DOTNET_BINARY: admission.binaryPath,
    LA_E2E_STAGED_DOTNET_VERSION: admission.defaultVersion,
    LA_E2E_STAGED_DOTNET_VERSIONS: admission.requiredSdkVersions.join(','),
    [ownerTokenVariable]: admission.ownerToken,
    LA_E2E_REQUIRE_STAGED_DOTNET: '1',
    LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK: '1',
    LA_E2E_RUNTIME_DEPENDENCY_VERSIONS: JSON.stringify({
      dotnet: '6,8,10',
      dotnetVersions: '6,8,10',
      funcCoreTools: '4',
      nodejs: '24',
    }),
    PATH: prependPathOnce(env.PATH, admission.stagedRoot),
  };
}

module.exports = {
  acquisitionOwners,
  admissionFileName,
  requiredSdkVersions,
  inventoryTree,
  isOutsideRoot,
  prependPathOnce,
  ensureStagedDotnetSdk,
  stageDotnetSdk,
  verifyStagedDotnetSdk,
  stagedDotnetSettings,
  stagedDotnetEnvironment,
};
