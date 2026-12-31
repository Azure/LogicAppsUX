/* global module, process, require */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const admissionFileName = '.e2e-staged-dotnet.json';
const acquisitionOwners = [
  'ms-dotnettools.csharp',
  'ms-dotnettools.csdevkit',
  'ms-azuretools.vscode-azurefunctions',
  'ms-azuretools.vscode-azurelogicapps',
];

function hashFile(file) {
  const stat = fs.statSync(file);
  assert.ok(stat.isFile(), `Staged .NET inventory entry is not a regular file: ${file}`);
  return {
    size: stat.size,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  };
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

function versionDirectories(directory) {
  assert.ok(fs.existsSync(directory) && fs.statSync(directory).isDirectory(), `Staged .NET directory is missing: ${directory}`);
  return fs
    .readdirSync(directory)
    .filter((name) => /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(name) && fs.statSync(path.join(directory, name)).isDirectory())
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
}

function inspectDotnetRoot(root) {
  assert.ok(root && path.isAbsolute(root), 'A prepared .NET SDK source root is required');
  const physicalRoot = fs.realpathSync(root);
  assert.ok(fs.statSync(physicalRoot).isDirectory(), 'Prepared .NET SDK source root is not a directory');
  const executableName = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
  const physicalBinary = fs.realpathSync(path.join(physicalRoot, executableName));
  const version = execFileSync(physicalBinary, ['--version'], {
    encoding: 'utf8',
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  assert.match(version, /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, 'Prepared .NET SDK reported an invalid version');
  const sdkMarker = path.join(physicalRoot, 'sdk', version, 'dotnet.dll');
  const fxrVersion = versionDirectories(path.join(physicalRoot, 'host', 'fxr')).at(-1);
  assert.ok(fxrVersion, 'Prepared .NET SDK host/fxr inventory is empty');
  const hostFxr = path.join(
    physicalRoot,
    'host',
    'fxr',
    fxrVersion,
    process.platform === 'win32' ? 'hostfxr.dll' : process.platform === 'darwin' ? 'libhostfxr.dylib' : 'libhostfxr.so'
  );
  const runtimeVersion = versionDirectories(path.join(physicalRoot, 'shared', 'Microsoft.NETCore.App')).at(-1);
  assert.ok(runtimeVersion, 'Prepared .NET runtime inventory is empty');
  const coreLibrary = path.join(physicalRoot, 'shared', 'Microsoft.NETCore.App', runtimeVersion, 'System.Private.CoreLib.dll');
  const inventory = [physicalBinary, sdkMarker, hostFxr, coreLibrary].map((file) => ({
    relativePath: path.relative(physicalRoot, fs.realpathSync(file)).replace(/\\/g, '/'),
    ...hashFile(file),
  }));
  return { physicalRoot, physicalBinary, version, inventory };
}

function resolveDotnetSource(target, env = process.env) {
  if (fs.existsSync(target)) return target;
  assert.ok(!fs.lstatSync(path.dirname(target)).isSymbolicLink(), 'E2E runtime dependency root must not be a symbolic link');
  const explicit = env.LA_E2E_DOTNET_SOURCE_ROOT || env.DOTNET_ROOT;
  if (explicit) return path.resolve(explicit);
  const executable = findExecutable('dotnet', env);
  assert.ok(executable, 'No prepared/system .NET SDK is available for E2E staging');
  return path.dirname(fs.realpathSync(executable));
}

function stageDotnetSdk(runtimeRoot, env = process.env) {
  assert.ok(runtimeRoot && path.isAbsolute(runtimeRoot), 'E2E runtime dependency root must be absolute before staging .NET');
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const normalize = (value) => (process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));
  assert.equal(normalize(fs.realpathSync(runtimeRoot)), normalize(runtimeRoot), 'E2E runtime dependency root must be a real directory');
  const target = path.join(runtimeRoot, 'DotNetSDK');
  if (!fs.existsSync(target) && fs.readdirSync(runtimeRoot).includes('DotNetSDK')) {
    throw new Error('Staged .NET SDK target is a broken link');
  }
  const admissionPath = path.join(runtimeRoot, admissionFileName);
  const priorAdmission = fs.existsSync(admissionPath) ? JSON.parse(fs.readFileSync(admissionPath, 'utf8')) : undefined;
  const source = priorAdmission?.sourceRoot || resolveDotnetSource(target, env);
  const sourceProof = inspectDotnetRoot(source);
  const expectedMajor = String(env.LA_E2E_DOTNET_SDK_MAJOR || '10');
  assert.equal(sourceProof.version.split('.')[0], expectedMajor, `Prepared .NET SDK major version must be ${expectedMajor}`);
  let linkKind = priorAdmission?.linkKind || 'existing';
  if (!fs.existsSync(target)) {
    fs.symlinkSync(sourceProof.physicalRoot, target, process.platform === 'win32' ? 'junction' : 'dir');
    linkKind = process.platform === 'win32' ? 'junction' : 'symlink';
  }
  const stagedProof = inspectDotnetRoot(target);
  assert.equal(stagedProof.version, sourceProof.version, 'Staged .NET SDK version differs from its prepared source');
  assert.deepEqual(stagedProof.inventory, sourceProof.inventory, 'Staged .NET SDK inventory differs from its prepared source');
  const binaryPath = path.join(target, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  const admission = {
    schemaVersion: 1,
    version: stagedProof.version,
    expectedMajor,
    architecture: process.arch,
    sourceRoot: sourceProof.physicalRoot,
    stagedRoot: target,
    physicalRoot: stagedProof.physicalRoot,
    binaryPath,
    physicalBinary: stagedProof.physicalBinary,
    linkKind,
    inventory: stagedProof.inventory,
  };
  fs.writeFileSync(admissionPath, JSON.stringify(admission, null, 2));
  return Object.freeze({ ...admission, admissionPath });
}

function verifyStagedDotnetSdk(runtimeRoot, env = process.env) {
  const admissionPath = path.join(runtimeRoot, admissionFileName);
  assert.ok(fs.existsSync(admissionPath), 'Staged .NET SDK admission receipt is missing');
  const expected = JSON.parse(fs.readFileSync(admissionPath, 'utf8'));
  const current = stageDotnetSdk(runtimeRoot, env);
  const currentReceipt = { ...current };
  delete currentReceipt.admissionPath;
  assert.deepEqual(currentReceipt, expected, 'Staged .NET SDK admission changed after preflight');
  return current;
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

function stagedDotnetEnvironment(admission, env = process.env) {
  return {
    DOTNET_ROOT: admission.stagedRoot,
    DOTNET_MULTILEVEL_LOOKUP: '0',
    LA_E2E_STAGED_DOTNET_ADMISSION: admission.admissionPath,
    LA_E2E_STAGED_DOTNET_ROOT: admission.stagedRoot,
    LA_E2E_STAGED_DOTNET_BINARY: admission.binaryPath,
    LA_E2E_STAGED_DOTNET_VERSION: admission.version,
    LA_E2E_REQUIRE_STAGED_DOTNET: '1',
    PATH: `${admission.stagedRoot}${path.delimiter}${env.PATH || ''}`,
  };
}

module.exports = {
  acquisitionOwners,
  admissionFileName,
  inspectDotnetRoot,
  stageDotnetSdk,
  verifyStagedDotnetSdk,
  stagedDotnetSettings,
  stagedDotnetEnvironment,
};
