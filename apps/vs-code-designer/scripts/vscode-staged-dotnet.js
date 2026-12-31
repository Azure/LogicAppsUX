/* global module, process, require, console */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const admissionFileName = '.e2e-staged-dotnet.json';
const provisionFileName = '.e2e-dotnet-provision.json';
const ownerTokenVariable = 'LA_E2E_DOTNET_STAGE_OWNER';
const runtimeRootVariable = 'LA_E2E_RUNTIME_DEPS_ROOT';
const requiredSdkVersions = Object.freeze(['6.0.428', '8.0.428', '10.0.405']);
const requiredFuncCoreToolsVersion = '4.0.7030';
const requiredNodeJsVersion = '24.22.2';
const acquisitionOwners = Object.freeze([
  'ms-dotnettools.csharp',
  'ms-dotnettools.csdevkit',
  'ms-azuretools.vscode-azurefunctions',
  'ms-azuretools.vscode-azurelogicapps',
]);
const admissionCache = new Map();
const fullVerificationCache = new Map();
const ownedRuntimeRoots = new Set();
let localRuntimeRoot;
let localRunOwnerToken;
let cleanupHooksRegistered = false;
let sessionCleanupHooksRegistered = false;

function normalizedPath(value, pathImplementation = path) {
  const resolved = pathImplementation.resolve(value);
  return process.platform === 'win32' && pathImplementation === path ? resolved.toLowerCase() : resolved;
}

function samePath(left, right, pathImplementation = path) {
  return normalizedPath(left, pathImplementation) === normalizedPath(right, pathImplementation);
}

function isOutsideRoot(root, candidate, pathImplementation = path) {
  const relative = pathImplementation.relative(root, candidate);
  return pathImplementation.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${pathImplementation.sep}`);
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

function resolveRuntimeDependenciesRoot(env = process.env, dependencies = {}) {
  const explicit = env[runtimeRootVariable]?.trim() || env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT?.trim();
  if (explicit) return Object.freeze({ root: path.resolve(explicit), owned: false });
  if (!localRuntimeRoot) {
    localRuntimeRoot = ensureLocalProvisionedRuntime(env, dependencies);
  }
  return Object.freeze({ root: localRuntimeRoot, owned: false, localCache: true });
}

function provisionLocalDotnet(dotnetRoot, dependencies = {}) {
  if (dependencies.provisionDotnet) return dependencies.provisionDotnet(dotnetRoot, requiredSdkVersions);
  const temporary = path.join(os.tmpdir(), `dotnet-install-${crypto.randomUUID()}${process.platform === 'win32' ? '.ps1' : '.sh'}`);
  try {
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `Invoke-WebRequest -Uri 'https://dot.net/v1/dotnet-install.ps1' -OutFile '${temporary.replaceAll("'", "''")}'`,
        ],
        { stdio: 'inherit' }
      );
      for (const version of requiredSdkVersions) {
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            temporary,
            '-Version',
            version,
            '-InstallDir',
            dotnetRoot,
            '-NoPath',
          ],
          { stdio: 'inherit' }
        );
      }
    } else {
      execFileSync('curl', ['-fsSL', 'https://dot.net/v1/dotnet-install.sh', '-o', temporary], { stdio: 'inherit' });
      fs.chmodSync(temporary, 0o700);
      for (const version of requiredSdkVersions) {
        execFileSync('bash', [temporary, '--version', version, '--install-dir', dotnetRoot, '--no-path'], { stdio: 'inherit' });
      }
    }
  } catch (error) {
    throw new Error(
      `Unable to provision the pinned local E2E SDK cache at ${dotnetRoot}. Ensure the host is online or pre-provision LA_E2E_RUNTIME_DEPS_ROOT with ${requiredSdkVersions.join(
        ', '
      )}. ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function ensureLocalProvisionedRuntime(env = process.env, dependencies = {}) {
  const cacheKey = `${process.platform}-${process.arch}-${requiredSdkVersions.join('_')}`;
  const runtimeRoot = path.resolve(
    env.LA_E2E_LOCAL_RUNTIME_CACHE_ROOT ||
      dependencies.localCacheRoot ||
      path.join((dependencies.tmpdir || os.tmpdir)(), 'logicapps-e2e-local-cache', cacheKey)
  );
  const dotnetRoot = path.join(runtimeRoot, 'DotNetSDK');
  fs.mkdirSync(dotnetRoot, { recursive: true });
  try {
    assertRequiredSdks(dotnetRoot);
  } catch {
    fs.rmSync(dotnetRoot, { recursive: true, force: true });
    fs.mkdirSync(dotnetRoot, { recursive: true });
    provisionLocalDotnet(dotnetRoot, dependencies);
    assertRequiredSdks(dotnetRoot);
  }
  const provisionPath = path.join(runtimeRoot, provisionFileName);
  let provisionReceipt;
  if (fs.existsSync(provisionPath)) {
    provisionReceipt = JSON.parse(fs.readFileSync(provisionPath, 'utf8'));
  } else {
    provisionReceipt = {
      schemaVersion: 1,
      runtimeRoot,
      requiredSdkVersions: [...requiredSdkVersions],
      ownerToken: crypto.randomUUID(),
    };
    writeAtomicJson(provisionPath, provisionReceipt);
  }
  localRunOwnerToken ||= crypto.randomUUID();
  Object.assign(process.env, {
    [runtimeRootVariable]: runtimeRoot,
    LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT: runtimeRoot,
    LA_E2E_DOTNET_INSTALL_ROOT: dotnetRoot,
    LA_E2E_DOTNET_SOURCE_ROOT: dotnetRoot,
    LA_E2E_DOTNET_PROVISION_OWNER: provisionReceipt.ownerToken,
    [ownerTokenVariable]: localRunOwnerToken,
    LA_E2E_RUNTIME_ROOT_LIFETIME: 'cache',
    DOTNET_INSTALL_DIR: dotnetRoot,
    DOTNET_ROOT: dotnetRoot,
  });
  const admissionPath = path.join(runtimeRoot, admissionFileName);
  if (fs.existsSync(admissionPath)) {
    const prior = JSON.parse(fs.readFileSync(admissionPath, 'utf8'));
    if (prior.ownerToken !== localRunOwnerToken) fs.rmSync(admissionPath, { force: true });
  }
  registerSessionArtifactCleanup(runtimeRoot);
  return runtimeRoot;
}

function registerSessionArtifactCleanup(runtimeRoot) {
  if (sessionCleanupHooksRegistered) return;
  sessionCleanupHooksRegistered = true;
  process.once('exit', () => {
    for (const relative of [admissionFileName, '.dotnet-cli-home', '.nuget']) {
      fs.rmSync(path.join(runtimeRoot, relative), { recursive: true, force: true });
    }
  });
}

function cleanupRuntimeRoot(root, dependencies = {}) {
  const rmSync = dependencies.rmSync || fs.rmSync;
  const existsSync = dependencies.existsSync || fs.existsSync;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
      if (!existsSync(root)) return true;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) console.error(`[vscode-e2e] Failed to clean owned runtime root: ${lastError.message || String(lastError)}`);
  return false;
}

function registerOwnedRuntimeRoot(root, dependencies = {}) {
  ownedRuntimeRoots.add(path.resolve(root));
  if (cleanupHooksRegistered || dependencies.skipHooks) return;
  cleanupHooksRegistered = true;
  const cleanupAll = () => {
    for (const ownedRoot of ownedRuntimeRoots) cleanupRuntimeRoot(ownedRoot);
  };
  process.once('exit', cleanupAll);
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ]) {
    process.once(signal, () => {
      cleanupAll();
      process.exitCode = code;
      process.exit();
    });
  }
}

function dotnetBinary(root) {
  return path.join(root, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
}

function resolveProvisionedDotnetRoot(runtimeRoot, env = process.env) {
  const expectedRoot = path.join(runtimeRoot, 'DotNetSDK');
  const customBinary = env.CUSTOMCODE_DOTNET_BINARY_PATH?.trim();
  const candidates = [
    ['LA_E2E_DOTNET_SOURCE_ROOT', env.LA_E2E_DOTNET_SOURCE_ROOT?.trim()],
    ['CUSTOMCODE_DOTNET_BINARY_PATH', customBinary ? path.dirname(path.resolve(customBinary)) : undefined],
    ['LA_E2E_DOTNET_INSTALL_ROOT', env.LA_E2E_DOTNET_INSTALL_ROOT?.trim()],
    ['DOTNET_INSTALL_DIR', env.DOTNET_INSTALL_DIR?.trim()],
    ['DOTNET_ROOT', env.DOTNET_ROOT?.trim()],
    ['PATH', findExecutable('dotnet', env) ? path.dirname(fs.realpathSync(findExecutable('dotnet', env))) : undefined],
    ['job-root', fs.existsSync(expectedRoot) ? expectedRoot : undefined],
  ].filter(([, value]) => value);
  assert.ok(
    candidates.length > 0,
    `No directly provisioned E2E SDK exists at ${expectedRoot}. Install ${requiredSdkVersions.join(
      ', '
    )} side-by-side into that directory or set ${runtimeRootVariable} to a prepared test-owned root.`
  );
  const [source, selected] = candidates[0];
  assert.ok(fs.existsSync(selected), `${source} points to a missing .NET root: ${selected}`);
  const physicalSelected = fs.realpathSync(selected);
  const physicalExpected = fs.existsSync(expectedRoot) ? fs.realpathSync(expectedRoot) : path.resolve(expectedRoot);
  assert.ok(
    samePath(physicalSelected, physicalExpected),
    `${source} must resolve to the admitted job-owned root ${expectedRoot}; copying or linking from system/toolcache roots is forbidden`
  );
  if (customBinary) {
    assert.ok(
      samePath(fs.realpathSync(customBinary), fs.realpathSync(dotnetBinary(physicalExpected))),
      'CUSTOMCODE_DOTNET_BINARY_PATH must be the admitted staged dotnet executable'
    );
  }

  return physicalExpected;
}

function readProvisioningReceipt(runtimeRoot, env = process.env) {
  const file = path.join(runtimeRoot, provisionFileName);
  assert.ok(fs.existsSync(file), `SDK provisioning receipt is missing: ${file}`);
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(receipt.schemaVersion, 1, 'SDK provisioning receipt schema differs');
  assert.ok(samePath(receipt.runtimeRoot, runtimeRoot), 'SDK provisioning receipt root differs');
  assert.deepEqual(receipt.requiredSdkVersions, [...requiredSdkVersions], 'SDK provisioning receipt versions differ');
  assert.ok(
    receipt.ownerToken && env.LA_E2E_DOTNET_PROVISION_OWNER === receipt.ownerToken,
    'SDK provisioning owner token differs from this job/session'
  );
  return receipt;
}

function assertRequiredSdks(root, versions = requiredSdkVersions) {
  const sdkRoot = path.join(root, 'sdk');
  assert.ok(fs.existsSync(sdkRoot), `Directly provisioned .NET SDK directory is missing: ${sdkRoot}`);
  const observed = fs
    .readdirSync(sdkRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const version of versions) {
    assert.ok(
      observed.includes(version),
      `Directly provisioned E2E SDK ${version} is missing from ${root}; observed=${JSON.stringify(
        observed
      )}. Provision all required SDKs into the test-owned DotNetSDK directory before launching VS Code.`
    );
  }
}

function findManagedExecutable(root, names, depth = 0) {
  if (!fs.existsSync(root) || depth > 4) return undefined;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const candidate = path.join(root, entry.name);
    if (entry.isFile() && names.includes(entry.name.toLowerCase())) return candidate;
    if (entry.isDirectory()) {
      const nested = findManagedExecutable(candidate, names, depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

function prepareManagedDependencyCache(runtimeRoot, dependencies = {}) {
  const run = dependencies.execFileSync || execFileSync;
  const checks = [
    {
      directory: path.join(runtimeRoot, 'FuncCoreTools'),
      executableNames: process.platform === 'win32' ? ['func.exe'] : ['func'],
      expected: requiredFuncCoreToolsVersion,
      normalize: (value) => value.trim().split(/\r?\n/)[0],
    },
    {
      directory: path.join(runtimeRoot, 'NodeJs'),
      executableNames: process.platform === 'win32' ? ['node.exe'] : ['node'],
      expected: requiredNodeJsVersion,
      normalize: (value) => value.trim().replace(/^v/, ''),
    },
  ];
  for (const check of checks) {
    if (!fs.existsSync(check.directory)) continue;
    const executable = findManagedExecutable(check.directory, check.executableNames);
    let actual;
    try {
      actual = executable ? check.normalize(run(executable, ['--version'], { encoding: 'utf8', timeout: 15_000 })) : undefined;
    } catch {
      actual = undefined;
    }
    if (actual !== check.expected) {
      fs.rmSync(check.directory, { recursive: true, force: true });
    }
  }
}

function normalizedMode(stat) {
  if (process.platform === 'win32') return stat.mode & 0o222 ? 'writable' : 'read-only';
  return stat.mode & 0o777;
}

function inventoryTree(root, dependencies = {}) {
  const hash = dependencies.hashFile || ((file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  const records = [];
  const visit = (directory) => {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      assert.ok(!stat.isSymbolicLink(), `Admitted .NET SDK must not contain links: ${file}`);
      const physical = fs.realpathSync(file);
      assert.ok(!isOutsideRoot(root, physical), `Admitted .NET entry resolves outside its root: ${file}`);
      const relativePath = path.relative(root, file).replace(/\\/g, '/');
      const common = {
        relativePath,
        mode: normalizedMode(stat),
        ...(process.platform === 'win32' ? { fileIdentity: `${stat.dev}:${stat.ino}` } : {}),
      };
      if (stat.isDirectory()) {
        records.push({ ...common, type: 'directory' });
        visit(file);
      } else {
        assert.ok(stat.isFile(), `Unsupported admitted .NET entry type: ${file}`);
        records.push({
          ...common,
          type: 'file',
          size: stat.size,
          executable: process.platform === 'win32' ? /\.(?:exe|cmd|bat)$/i.test(name) : Boolean(stat.mode & 0o111),
          sha256: hash(file),
        });
      }
    }
  };
  visit(root);
  return records;
}

function keyMetadata(root) {
  return [dotnetBinary(root), ...requiredSdkVersions.map((version) => path.join(root, 'sdk', version, 'dotnet.dll'))].map((file) => {
    assert.ok(fs.existsSync(file), `Staged .NET SDK key metadata changed: missing ${file}`);
    const stat = fs.statSync(file);
    return {
      relativePath: path.relative(root, file).replace(/\\/g, '/'),
      size: stat.size,
      mode: normalizedMode(stat),
      mtimeMs: Math.trunc(stat.mtimeMs),
    };
  });
}

function writeAtomicJson(file, value) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: 'wx' });
  fs.renameSync(temporary, file);
}

function readAdmission(runtimeRoot) {
  const admissionPath = path.join(runtimeRoot, admissionFileName);
  assert.ok(fs.existsSync(admissionPath), 'Staged .NET SDK admission receipt is missing');
  const receiptBytes = fs.readFileSync(admissionPath);
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  return { admissionPath, receiptBytes, receipt };
}

function verifyStagedDotnetSdk(runtimeRoot, options = {}) {
  const canonicalRuntimeRoot = path.resolve(runtimeRoot);
  const { admissionPath, receiptBytes, receipt } = readAdmission(canonicalRuntimeRoot);
  assert.equal(receipt.schemaVersion, 3, 'Staged .NET SDK admission schema differs');
  assert.equal(receipt.runtimeRoot, canonicalRuntimeRoot);
  assert.equal(receipt.stagedRoot, path.join(canonicalRuntimeRoot, 'DotNetSDK'));
  assert.deepEqual(receipt.requiredSdkVersions, [...requiredSdkVersions], 'Staged .NET SDK required-version contract differs');
  assertRequiredSdks(receipt.stagedRoot, receipt.requiredSdkVersions);
  assert.deepEqual(keyMetadata(receipt.stagedRoot), receipt.keyMetadata, 'Staged .NET SDK key metadata changed after admission');
  assert.deepEqual(fs.readFileSync(admissionPath), receiptBytes, 'Staged .NET SDK receipt changed during verification');
  if (options.full) {
    const cached = fullVerificationCache.get(canonicalRuntimeRoot);
    if (!options.force && cached?.receiptSha256 === receipt.receiptSha256) return cached.admission;
    const started = Date.now();
    assert.deepEqual(
      inventoryTree(receipt.stagedRoot, options),
      receipt.inventory,
      'Staged .NET SDK tree changed after immutable admission'
    );
    const admission = Object.freeze({ ...receipt, admissionPath, finalVerificationDurationMs: Date.now() - started });
    fullVerificationCache.set(canonicalRuntimeRoot, { receiptSha256: receipt.receiptSha256, admission });
    return admission;
  }
  return Object.freeze({ ...receipt, admissionPath });
}

function stageDotnetSdk(runtimeRoot, env = process.env, dependencies = {}) {
  const canonicalRuntimeRoot = path.resolve(runtimeRoot);
  fs.mkdirSync(canonicalRuntimeRoot, { recursive: true });
  assert.ok(samePath(fs.realpathSync(canonicalRuntimeRoot), canonicalRuntimeRoot), 'E2E runtime dependency root must be a real directory');
  const admissionPath = path.join(canonicalRuntimeRoot, admissionFileName);
  assert.ok(!fs.existsSync(admissionPath), 'Staged .NET SDK admission already exists; verification must not rebaseline it');
  const provisionedRoot = resolveProvisionedDotnetRoot(canonicalRuntimeRoot, env);
  const provisioning = readProvisioningReceipt(canonicalRuntimeRoot, env);
  assert.ok(env[ownerTokenVariable], 'SDK admission requires the exported job/session owner token');
  prepareManagedDependencyCache(canonicalRuntimeRoot, dependencies);
  assertRequiredSdks(provisionedRoot);
  const binaryPath = dotnetBinary(provisionedRoot);
  assert.ok(fs.statSync(binaryPath).isFile(), `Admitted dotnet executable is missing: ${binaryPath}`);
  const commandEnv = { ...env, DOTNET_ROOT: provisionedRoot, DOTNET_MULTILEVEL_LOOKUP: '0' };
  const run = dependencies.execFileSync || execFileSync;
  const installedVersions = run(binaryPath, ['--list-sdks'], {
    encoding: 'utf8',
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: commandEnv,
  })
    .split(/\r?\n/)
    .map((line) => /^([^\s]+)\s/.exec(line)?.[1])
    .filter(Boolean);
  assert.deepEqual(
    requiredSdkVersions.filter((version) => installedVersions.includes(version)),
    [...requiredSdkVersions],
    `dotnet --list-sdks did not prove the required SDK set: ${JSON.stringify(installedVersions)}`
  );
  const defaultVersion = run(binaryPath, ['--version'], {
    encoding: 'utf8',
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: commandEnv,
  }).trim();
  assert.equal(defaultVersion, requiredSdkVersions.at(-1), `Admitted dotnet selected an unexpected default SDK: ${defaultVersion}`);
  const inventoryStarted = Date.now();
  const inventory = inventoryTree(provisionedRoot, dependencies);
  const receipt = {
    schemaVersion: 3,
    ownerToken: env[ownerTokenVariable],
    provisionOwnerToken: provisioning.ownerToken,
    rootLifetime: env.LA_E2E_RUNTIME_ROOT_LIFETIME || 'job',
    runtimeRoot: canonicalRuntimeRoot,
    requiredSdkVersions: [...requiredSdkVersions],
    defaultVersion,
    sourceRoot: provisionedRoot,
    stagedRoot: provisionedRoot,
    binaryPath,
    keyMetadata: keyMetadata(provisionedRoot),
    inventory,
    inventoryDurationMs: Date.now() - inventoryStarted,
    inventorySha256: crypto.createHash('sha256').update(JSON.stringify(inventory)).digest('hex'),
  };
  receipt.receiptSha256 = crypto.createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
  writeAtomicJson(admissionPath, receipt);
  const admission = Object.freeze({ ...receipt, admissionPath });
  admissionCache.set(canonicalRuntimeRoot, admission);
  return admission;
}

function ensureStagedDotnetSdk(runtimeRoot, env = process.env, dependencies = {}) {
  const canonicalRuntimeRoot = path.resolve(runtimeRoot);
  const cached = admissionCache.get(canonicalRuntimeRoot);
  if (cached) return cached;
  const admissionPath = path.join(canonicalRuntimeRoot, admissionFileName);
  if (fs.existsSync(admissionPath)) {
    const admission = verifyStagedDotnetSdk(canonicalRuntimeRoot, { full: false });
    assert.ok(
      admission.ownerToken && env[ownerTokenVariable] === admission.ownerToken,
      'Staged .NET SDK admission belongs to another job or session; stale cache or receipt reuse is forbidden'
    );
    admissionCache.set(canonicalRuntimeRoot, admission);
    return admission;
  }
  return stageDotnetSdk(canonicalRuntimeRoot, env, dependencies);
}

function stagedDotnetSettings(admission) {
  return {
    'azureLogicAppsStandard.autoRuntimeDependenciesPath': admission.runtimeRoot,
    'azureLogicAppsStandard.dotnetBinaryPath': admission.binaryPath,
    'dotnetAcquisitionExtension.sharedExistingDotnetPath': admission.binaryPath,
    'dotnetAcquisitionExtension.existingDotnetPath': acquisitionOwners.map((extensionId) => ({
      extensionId,
      path: admission.binaryPath,
    })),
  };
}

function prependPathOnce(currentPath, directory) {
  return [
    directory,
    ...String(currentPath || '')
      .split(path.delimiter)
      .filter(Boolean),
  ]
    .filter((entry, index, entries) => entries.findIndex((candidate) => samePath(candidate, entry)) === index)
    .join(path.delimiter);
}

function stagedDotnetEnvironment(admission, env = process.env) {
  const cliHome = path.join(admission.runtimeRoot, '.dotnet-cli-home');
  const nugetRoot = path.join(admission.runtimeRoot, '.nuget');
  for (const directory of [
    cliHome,
    path.join(nugetRoot, 'packages'),
    path.join(nugetRoot, 'http-cache'),
    path.join(nugetRoot, 'plugins'),
  ]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  return {
    VSCODE_RUNNING_TESTS: '1',
    DOTNET_ROOT: admission.stagedRoot,
    DOTNET_INSTALL_DIR: admission.stagedRoot,
    DOTNET_MULTILEVEL_LOOKUP: '0',
    DOTNET_CLI_HOME: cliHome,
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
    DOTNET_NOLOGO: '1',
    DOTNET_CLI_USE_MSBUILD_SERVER: '0',
    MSBUILDDISABLENODEREUSE: '1',
    UseSharedCompilation: 'false',
    NUGET_PACKAGES: path.join(nugetRoot, 'packages'),
    NUGET_HTTP_CACHE_PATH: path.join(nugetRoot, 'http-cache'),
    NUGET_PLUGINS_CACHE_PATH: path.join(nugetRoot, 'plugins'),
    LA_E2E_STAGED_DOTNET_ADMISSION: admission.admissionPath,
    LA_E2E_DOTNET_SOURCE_ROOT: admission.stagedRoot,
    LA_E2E_DOTNET_INSTALL_ROOT: admission.stagedRoot,
    LA_E2E_DOTNET_PROVISION_OWNER: admission.provisionOwnerToken,
    LA_E2E_RUNTIME_ROOT_LIFETIME: admission.rootLifetime,
    LA_E2E_STAGED_DOTNET_ROOT: admission.stagedRoot,
    LA_E2E_STAGED_DOTNET_BINARY: admission.binaryPath,
    LA_E2E_STAGED_DOTNET_VERSION: admission.defaultVersion,
    LA_E2E_STAGED_DOTNET_VERSIONS: admission.requiredSdkVersions.join(','),
    [runtimeRootVariable]: admission.runtimeRoot,
    [ownerTokenVariable]: admission.ownerToken,
    LA_E2E_REQUIRE_STAGED_DOTNET: '1',
    LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK: '1',
    LA_E2E_RUNTIME_DEPENDENCY_VERSIONS: JSON.stringify({
      dotnet: '6,8,10',
      dotnetVersions: '6,8,10',
      funcCoreTools: requiredFuncCoreToolsVersion,
      nodejs: requiredNodeJsVersion,
    }),
    PATH: prependPathOnce(env.PATH, admission.stagedRoot),
  };
}

function resetForTests() {
  admissionCache.clear();
  fullVerificationCache.clear();
  localRuntimeRoot = undefined;
  localRunOwnerToken = undefined;
}

module.exports = {
  acquisitionOwners,
  admissionFileName,
  provisionFileName,
  prepareManagedDependencyCache,
  requiredSdkVersions,
  requiredFuncCoreToolsVersion,
  requiredNodeJsVersion,
  cleanupRuntimeRoot,
  ensureStagedDotnetSdk,
  findExecutable,
  inventoryTree,
  isOutsideRoot,
  prependPathOnce,
  registerOwnedRuntimeRoot,
  ensureLocalProvisionedRuntime,
  readProvisioningReceipt,
  resolveProvisionedDotnetRoot,
  resolveRuntimeDependenciesRoot,
  stageDotnetSdk,
  stagedDotnetEnvironment,
  stagedDotnetSettings,
  verifyStagedDotnetSdk,
  _test: { resetForTests },
};
