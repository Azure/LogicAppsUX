import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { assertNoDialogAttempts, installDialogGuard } from './dialogGuard';
import { resolveRuntimeDependencyBootstrapTimeout } from './runtimeDependencyBootstrapTimeout';
import { bootstrapRequest, snapshotBootstrapBinary, writeBootstrapAttestation } from './workspaceMultiRootBootstrap';

const stagedDotnet = require('../../../scripts/vscode-staged-dotnet') as {
  verifyStagedDotnetSdk(
    root: string,
    options?: { full?: boolean; force?: boolean }
  ): {
    runtimeRoot: string;
    binaryPath: string;
    stagedRoot: string;
    defaultVersion: string;
    requiredSdkVersions: string[];
    inventory: Record<string, unknown>[];
  };
  stagedDotnetSettings(admission: unknown): Record<string, unknown>;
};

const logicAppsExtensionId = 'ms-azuretools.vscode-azurelogicapps';
const validateDependenciesCommand = 'azureLogicAppsStandard.validateAndInstallBinaries';
const outputChannel = vscode.window.createOutputChannel('Logic Apps @vscode/test-cli Runtime Dependencies');

installDialogGuard();

suite('Runtime Dependency Bootstrap', function () {
  this.timeout(resolveRuntimeDependencyBootstrapTimeout());

  suiteTeardown(() => {
    outputChannel.dispose();
  });

  test('validates managed Func Core Tools in the configured dependency root', async () => {
    const runtimeDependenciesRoot = process.env.LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT;
    assert.ok(runtimeDependenciesRoot, 'LA_E2E_CLI_RUNTIME_DEPENDENCIES_ROOT must be set for dependency bootstrap');

    const resolvedRoot = path.resolve(runtimeDependenciesRoot);
    const dotnetStageRoot = path.resolve(
      process.env.LA_E2E_RUNTIME_DEPS_ROOT || assert.fail('LA_E2E_RUNTIME_DEPS_ROOT must identify the isolated product dependency root')
    );
    assert.strictEqual(dotnetStageRoot, resolvedRoot, 'Product and admitted .NET roots must share one job-owned dependency root');
    const familyBootstrap = bootstrapRequest(process.env);
    if (familyBootstrap) {
      assert.strictEqual(
        fs.realpathSync(resolvedRoot),
        familyBootstrap.context.runtimeRoot,
        'Native bootstrap must use this current job-owned dependency root'
      );
    }
    log(`Runtime dependency root: ${resolvedRoot}`);
    assert.ok(
      !isUserAzureLogicAppsCache(resolvedRoot),
      `Dependency bootstrap must use an isolated test root, not the user cache: ${resolvedRoot}`
    );

    if (process.env.LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT === '1') {
      assert.strictEqual(
        process.env.LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED,
        '1',
        'The wrapper must confirm the isolated dependency root was empty before VS Code launched'
      );
      log('Wrapper confirmed dependency root started empty before direct SDK provisioning');
    }
    const dotnetAdmission = stagedDotnet.verifyStagedDotnetSdk(dotnetStageRoot, { full: false });
    assert.ok(fs.existsSync(path.join(resolvedRoot, 'DotNetSDK')), 'Product-visible dependency root must contain the admitted SDK');
    if (process.env.LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT === '1') {
      assert.ok(!fs.existsSync(path.join(resolvedRoot, 'FuncCoreTools')), 'Func Core Tools must start cold for bootstrap integration');
      assert.ok(!fs.existsSync(path.join(resolvedRoot, 'NodeJs')), 'Node.js must start cold for bootstrap integration');
    }
    const expectedDotnetSettings = stagedDotnet.stagedDotnetSettings(dotnetAdmission);
    const acquisitionConfiguration = vscode.workspace.getConfiguration('dotnetAcquisitionExtension');
    assert.strictEqual(
      acquisitionConfiguration.get('sharedExistingDotnetPath'),
      expectedDotnetSettings['dotnetAcquisitionExtension.sharedExistingDotnetPath']
    );
    assert.deepStrictEqual(
      acquisitionConfiguration.get('existingDotnetPath'),
      expectedDotnetSettings['dotnetAcquisitionExtension.existingDotnetPath']
    );
    assert.strictEqual(vscode.workspace.getConfiguration('azureLogicAppsStandard').get('dotnetBinaryPath'), dotnetAdmission.binaryPath);
    assert.strictEqual(process.env.DOTNET_ROOT, dotnetAdmission.stagedRoot);
    assert.strictEqual(process.env.LA_E2E_STAGED_DOTNET_BINARY, dotnetAdmission.binaryPath);
    log(
      `Staged .NET SDK verified before product bootstrap: versions=${dotnetAdmission.requiredSdkVersions.join(',')} default=${dotnetAdmission.defaultVersion} inventory=${dotnetAdmission.inventory.length}`
    );

    const extension = vscode.extensions.getExtension(logicAppsExtensionId);
    assert.ok(extension, `Expected ${logicAppsExtensionId} to be loaded from the extension development path`);

    await extension.activate();
    assert.strictEqual(extension.isActive, true, `${logicAppsExtensionId} should activate before dependency validation`);

    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes(validateDependenciesCommand), `Missing command ${validateDependenciesCommand}`);

    log(`Executing ${validateDependenciesCommand}`);
    await vscode.commands.executeCommand(validateDependenciesCommand);
    stagedDotnet.verifyStagedDotnetSdk(dotnetStageRoot, { full: true, force: true });
    assert.strictEqual(vscode.workspace.getConfiguration('azureLogicAppsStandard').get('dotnetBinaryPath'), dotnetAdmission.binaryPath);
    assert.strictEqual(
      vscode.workspace.getConfiguration('azureLogicAppsStandard').get('autoRuntimeDependenciesPath'),
      resolvedRoot,
      'Product validation changed the admitted dependency root'
    );

    const config = vscode.workspace.getConfiguration('azureLogicAppsStandard');
    const configuredFuncPath = config.get<string>('funcCoreToolsBinaryPath');
    assert.ok(configuredFuncPath, 'azureLogicAppsStandard.funcCoreToolsBinaryPath must be configured');

    const expectedFuncPath = path.join(resolvedRoot, 'FuncCoreTools', process.platform === 'win32' ? 'func.exe' : 'func');
    assert.strictEqual(
      normalize(configuredFuncPath),
      normalize(expectedFuncPath),
      `Configured func path should point at the isolated dependency root. Actual: ${configuredFuncPath}`
    );

    const before = familyBootstrap ? snapshotBootstrapBinary(familyBootstrap.context, configuredFuncPath) : undefined;
    const versions = probeFuncVersions(resolvedRoot, configuredFuncPath);
    log(`Func Core Tools version probe succeeded: ${versions.join(', ')}`);
    await assertNoDialogAttempts('runtime dependency bootstrap');
    if (familyBootstrap && before) {
      writeBootstrapAttestation(familyBootstrap, before, versions, vscode.version);
    }
  });
});

function probeFuncVersions(runtimeDependenciesRoot: string, configuredFuncPath: string): string[] {
  const requiredBinaries = getRequiredFuncCoreToolsBinaryPaths(runtimeDependenciesRoot);
  const missingRequiredBinaries = requiredBinaries.filter((candidate) => !fs.existsSync(candidate.path));
  assert.deepStrictEqual(
    missingRequiredBinaries,
    [],
    `Missing required Func Core Tools executable(s): ${JSON.stringify(missingRequiredBinaries)}\n${collectRuntimeDependencyDiagnostics(
      runtimeDependenciesRoot
    )}`
  );
  assert.strictEqual(
    normalize(configuredFuncPath),
    normalize(requiredBinaries[0].path),
    `Configured func path should point at the isolated dependency root launcher. Actual: ${configuredFuncPath}`
  );

  const versions: string[] = [];
  for (const candidate of requiredBinaries) {
    if (process.platform !== 'win32') {
      fs.chmodSync(candidate.path, 0o755);
    }

    const output = execFileSync(candidate.path, ['--version'], {
      encoding: 'utf-8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

    assert.match(output, /^\d+\.\d+\.\d+/, `Unexpected func --version output from ${candidate.name} ${candidate.path}: ${output}`);
    versions.push(`${candidate.name} ${candidate.path}=${output}`);
  }

  return versions;
}

function getRequiredFuncCoreToolsBinaryPaths(runtimeDependenciesRoot: string): { name: string; path: string }[] {
  const executableName = process.platform === 'win32' ? 'func.exe' : 'func';
  const funcToolsRoot = path.join(runtimeDependenciesRoot, 'FuncCoreTools');
  return [
    { name: 'configured launcher', path: path.join(funcToolsRoot, executableName) },
    { name: 'in-proc8 worker host', path: path.join(funcToolsRoot, 'in-proc8', executableName) },
  ];
}

function getFuncCoreToolsCandidatePaths(runtimeDependenciesRoot: string): string[] {
  const executableName = process.platform === 'win32' ? 'func.exe' : 'func';
  const funcToolsRoot = path.join(runtimeDependenciesRoot, 'FuncCoreTools');
  const candidates = [
    path.join(funcToolsRoot, executableName),
    path.join(funcToolsRoot, 'in-proc8', executableName),
    path.join(funcToolsRoot, 'in-proc6', executableName),
  ];
  const pending = [funcToolsRoot];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || !fs.existsSync(current)) {
      continue;
    }

    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.name === executableName) {
        candidates.push(entryPath);
      }
    }
  }

  return [...new Set(candidates)];
}

function collectRuntimeDependencyDiagnostics(runtimeDependenciesRoot: string): string {
  const candidates = getFuncCoreToolsCandidatePaths(runtimeDependenciesRoot)
    .map((candidate) => `${fs.existsSync(candidate) ? 'exists' : 'missing'} ${candidate}`)
    .join('\n');
  return `Func Core Tools candidates:\n${candidates}`;
}

function isUserAzureLogicAppsCache(directory: string): boolean {
  const home = process.env.USERPROFILE ?? process.env.HOME;
  if (!home) {
    return false;
  }

  return normalize(directory) === normalize(path.join(home, '.azurelogicapps', 'dependencies'));
}

function normalize(value: string): string {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function log(message: string): void {
  const line = `[runtime-deps-bootstrap] ${message}`;
  console.log(line);
  outputChannel.appendLine(line);
}
