/* global module, process, require */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  CONTENT_MANIFEST_NAME,
  DOTNET_RUNTIME_EXTENSION,
  DOTNET_RUNTIME_EXTENSION_VERSION,
  DOTNET_RUNTIME_INSTALL_SCRIPT,
} = require('./prepare-e2e-extension-dependencies');

const extensionId = DOTNET_RUNTIME_EXTENSION;
const extensionVersion = DOTNET_RUNTIME_EXTENSION_VERSION;
const scriptBasename = path.posix.basename(DOTNET_RUNTIME_INSTALL_SCRIPT);

function physicalPath(file, platform = process.platform) {
  assert.ok(path.isAbsolute(file), 'Installed setup-script path must be absolute');
  let current = path.resolve(file);
  while (true) {
    assert.ok(!fs.lstatSync(current).isSymbolicLink(), 'Installed setup-script path must not traverse a link');
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const normalize = (value) => (platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));
  assert.equal(normalize(fs.realpathSync(file)), normalize(file), 'Installed setup-script path is foreign');
  return fs.lstatSync(file, { bigint: true });
}

function hashFile(file) {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    return {
      hash: crypto.createHash('sha256').update(fs.readFileSync(descriptor)).digest('hex'),
      stat: fs.fstatSync(descriptor, { bigint: true }),
    };
  } finally {
    fs.closeSync(descriptor);
  }
}

function resolveValidatedDotNetSetupScript(env, platform = process.platform) {
  const seed = env.LA_E2E_CLI_PREPARED_EXTENSIONS_DIR || env.LA_E2E_CLI_EXTENSIONS_DIR;
  const installed = env.LA_E2E_CLI_EXTENSIONS_DIR;
  assert.ok(seed && installed && path.isAbsolute(seed) && path.isAbsolute(installed), 'Validated extension roots unavailable');
  assert.ok(physicalPath(seed, platform).isDirectory(), 'Prepared extension seed is unavailable');
  assert.ok(physicalPath(installed, platform).isDirectory(), 'Installed extension root is unavailable');
  const manifestPath = path.join(seed, CONTENT_MANIFEST_NAME);
  const manifestStat = physicalPath(manifestPath, platform);
  assert.ok(manifestStat.isFile() && manifestStat.size <= 64n * 1024n * 1024n, 'Prepared extension manifest unavailable');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schemaVersion, 2, 'Prepared extension manifest schema differs');
  const extensions = manifest.extensions.filter((entry) => entry.id === extensionId);
  assert.equal(extensions.length, 1, 'Validated .NET runtime extension is unavailable');
  const extension = extensions[0];
  assert.equal(extension.version, extensionVersion, 'Validated .NET runtime extension version differs');
  const payloads = extension.files.filter((file) => file.path === DOTNET_RUNTIME_INSTALL_SCRIPT);
  assert.equal(payloads.length, 1, 'Validated dotnet-install.ps1 payload is ambiguous');
  const payload = payloads[0];
  assert.ok(
    payload.path && !payload.path.startsWith('/') && !payload.path.split('/').some((segment) => segment === '..' || segment === '.'),
    'Validated dotnet-install.ps1 payload path is unsafe'
  );
  const seedFile = path.join(seed, extension.relativeLocation, ...payload.path.split('/'));
  const installedFile = path.join(installed, extension.relativeLocation, ...payload.path.split('/'));
  for (const file of [seedFile, installedFile]) {
    const pathStat = physicalPath(file, platform);
    assert.ok(pathStat.isFile() && pathStat.size === BigInt(payload.size), 'dotnet-install.ps1 installed size differs');
    const opened = hashFile(file);
    assert.equal(opened.hash, payload.sha256, 'dotnet-install.ps1 installed hash differs');
    assert.equal(opened.stat.size, BigInt(payload.size), 'dotnet-install.ps1 changed while hashing');
  }
  return Object.freeze({
    extensionId,
    extensionVersion,
    scriptBasename,
    relativeLocation: extension.relativeLocation,
    relativePath: payload.path,
    installedPath: installedFile,
    sha256: payload.sha256,
    size: payload.size,
  });
}

module.exports = { resolveValidatedDotNetSetupScript };
