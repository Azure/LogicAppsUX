import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform } from '@microsoft/vscode-extension-logic-apps';

vi.mock('fs', () => ({
  existsSync: vi.fn(),
  chmodSync: vi.fn(),
  readdirSync: vi.fn(),
  statSync: vi.fn(),
}));

vi.mock('semver', () => ({
  clean: vi.fn(),
  maxSatisfying: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  AzExtFsExtra: { pathExists: vi.fn(), readFile: vi.fn() },
}));

vi.mock('../../../../extensionVariables', () => ({
  ext: {
    dotNetCliPath: 'dotnet',
    outputChannel: { appendLog: vi.fn() },
  },
}));

vi.mock('../../vsCodeConfig/settings', () => ({
  getGlobalSetting: vi.fn(),
  updateGlobalSetting: vi.fn(),
  updateWorkspaceSetting: vi.fn(),
  removeSharedSetting: vi.fn(),
}));

vi.mock('../../workspace', () => ({
  findFiles: vi.fn().mockResolvedValue([]),
  getWorkspaceLogicAppRoots: vi.fn(),
}));

vi.mock('../../funcCoreTools/cpUtils', () => ({
  executeCommand: vi.fn(),
}));

vi.mock('../../telemetry', () => ({
  runWithDurationTelemetry: (_ctx: unknown, _name: string, fn: () => unknown) => fn(),
}));

vi.mock('../../../../localize', () => ({
  localize: (_key: string, msg: string) => msg,
}));

vi.mock('../../../../constants', async () => {
  const actual = await vi.importActual<typeof import('../../../../constants')>('../../../../constants');
  return {
    ...actual,
    autoRuntimeDependenciesPathSettingKey: 'autoRuntimeDependenciesPath',
    dotNetBinaryPathSettingKey: 'dotNetBinaryPath',
    dotnetDependencyName: 'DotNetSDK',
  };
});

import * as fs from 'fs';
import * as path from 'path';
import * as semver from 'semver';
import { setDotNetCommand, getDotNetCommand, getLocalDotNetVersionFromBinaries } from '../dotnet';
import { getGlobalSetting, updateGlobalSetting, removeSharedSetting } from '../../vsCodeConfig/settings';
import { getWorkspaceLogicAppRoots } from '../../workspace';

const BIN_ROOT = '/usr/local/azurelogicapps/dependencies';
const DOTNET_DIR = path.join(BIN_ROOT, 'DotNetSDK');

describe('dotnet command resolution', () => {
  const originalPlatform = process.platform;

  const setPlatform = (platform: NodeJS.Platform) => {
    vi.stubGlobal('process', { ...process, platform });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue([]);
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('setDotNetCommand', () => {
    it('preserves the admitted E2E dotnet setting without chmod or workspace rewrites', async () => {
      const admittedBinary = path.join(DOTNET_DIR, process.platform === Platform.windows ? 'dotnet.exe' : 'dotnet');
      vi.stubEnv('VSCODE_RUNNING_TESTS', '1');
      vi.stubEnv('LA_E2E_REQUIRE_STAGED_DOTNET', '1');
      vi.stubEnv('LA_E2E_RUNTIME_DEPS_ROOT', BIN_ROOT);
      vi.stubEnv('LA_E2E_STAGED_DOTNET_BINARY', admittedBinary);
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledExactlyOnceWith('dotNetBinaryPath', admittedBinary);
      expect(fs.chmodSync).not.toHaveBeenCalled();
      expect(getWorkspaceLogicAppRoots).not.toHaveBeenCalled();
    });

    it('writes ext.dotNetCliPath and short-circuits when no binaries location is configured', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(undefined);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetBinaryPath', 'dotnet');
      expect(getWorkspaceLogicAppRoots).not.toHaveBeenCalled();
      expect(fs.existsSync).not.toHaveBeenCalled();
    });

    it('writes ext.dotNetCliPath when the dotnet binaries directory does not exist', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(false);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetBinaryPath', 'dotnet');
      expect(fs.chmodSync).not.toHaveBeenCalled();
      expect(getWorkspaceLogicAppRoots).not.toHaveBeenCalled();
    });

    it('writes <dotNetBinariesPath>/dotnet.exe on Windows and updates terminal.integrated.env.windows for each workspace', async () => {
      setPlatform(Platform.windows as NodeJS.Platform);
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue(['C:/projects/logic-app']);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetBinaryPath', path.join(DOTNET_DIR, 'dotnet.exe'));
      expect(fs.chmodSync).toHaveBeenCalledWith(DOTNET_DIR, 0o777);
      expect(updateGlobalSetting).toHaveBeenCalledWith(
        'integrated.env.windows',
        expect.objectContaining({ PATH: expect.stringContaining(DOTNET_DIR) }),
        'terminal'
      );
      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetCliPaths', [DOTNET_DIR], 'omnisharp');
      expect(removeSharedSetting).toHaveBeenCalledWith('integrated.env.windows', 'terminal');
      expect(removeSharedSetting).toHaveBeenCalledWith('dotNetCliPaths', 'omnisharp');
    });

    it('writes <dotNetBinariesPath>/dotnet on Linux and updates terminal.integrated.env.linux', async () => {
      setPlatform(Platform.linux as NodeJS.Platform);
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue(['/home/me/logic-app']);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetBinaryPath', path.join(DOTNET_DIR, 'dotnet'));
      expect(updateGlobalSetting).toHaveBeenCalledWith(
        'integrated.env.linux',
        expect.objectContaining({ PATH: expect.stringContaining(DOTNET_DIR) }),
        'terminal'
      );
      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetCliPaths', [DOTNET_DIR], 'omnisharp');
      expect(removeSharedSetting).toHaveBeenCalledWith('integrated.env.linux', 'terminal');
      expect(removeSharedSetting).toHaveBeenCalledWith('dotNetCliPaths', 'omnisharp');
    });

    it('writes <dotNetBinariesPath>/dotnet on macOS and updates terminal.integrated.env.osx', async () => {
      setPlatform(Platform.mac as NodeJS.Platform);
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue(['/Users/me/logic-app']);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetBinaryPath', path.join(DOTNET_DIR, 'dotnet'));
      expect(updateGlobalSetting).toHaveBeenCalledWith(
        'integrated.env.osx',
        expect.objectContaining({ PATH: expect.stringContaining(DOTNET_DIR) }),
        'terminal'
      );
      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetCliPaths', [DOTNET_DIR], 'omnisharp');
      expect(removeSharedSetting).toHaveBeenCalledWith('integrated.env.osx', 'terminal');
      expect(removeSharedSetting).toHaveBeenCalledWith('dotNetCliPaths', 'omnisharp');
    });

    it('still writes the global setting when getWorkspaceLogicAppRoots throws', async () => {
      setPlatform(Platform.linux as NodeJS.Platform);
      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const error = new Error('boom');
      vi.mocked(getWorkspaceLogicAppRoots).mockRejectedValue(error);

      await setDotNetCommand();

      expect(updateGlobalSetting).toHaveBeenCalledWith('dotNetBinaryPath', path.join(DOTNET_DIR, 'dotnet'));
      expect(consoleLogSpy).toHaveBeenCalledWith(error);
    });
  });

  describe('getDotNetCommand', () => {
    it('returns the configured binary path when set', () => {
      vi.mocked(getGlobalSetting).mockReturnValue('/custom/path/to/dotnet');
      expect(getDotNetCommand()).toBe('/custom/path/to/dotnet');
    });

    it('falls back to ext.dotNetCliPath when the setting is undefined', () => {
      vi.mocked(getGlobalSetting).mockReturnValue(undefined);
      expect(getDotNetCommand()).toBe('dotnet');
    });
  });

  describe('getLocalDotNetVersionFromBinaries', () => {
    it('returns null when no binaries location is configured and no major version is provided', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(undefined);

      const result = await getLocalDotNetVersionFromBinaries();

      expect(result).toBeNull();
    });

    it('returns null when a major version is provided but the sdk folder does not exist', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(false);

      const result = await getLocalDotNetVersionFromBinaries('8');

      expect(result).toBeNull();
    });

    it('returns the matching version when a major version is provided and a matching folder exists', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readdirSync).mockReturnValue([
        { name: '8.0.100', isDirectory: () => true },
        { name: 'host', isDirectory: () => false },
      ] as never);
      vi.mocked(semver.maxSatisfying).mockReturnValue('8.0.100' as never);

      const result = await getLocalDotNetVersionFromBinaries('8');

      expect(result).toBe('8.0.100');
      expect(fs.readdirSync).toHaveBeenCalledWith(path.join(BIN_ROOT, 'DotNetSDK', 'sdk'), { withFileTypes: true });
    });

    it('returns null when a major version is provided but no folder satisfies the range', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(BIN_ROOT);
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readdirSync).mockReturnValue([{ name: '6.0.100', isDirectory: () => true }] as never);
      vi.mocked(semver.maxSatisfying).mockReturnValue(null as never);

      const result = await getLocalDotNetVersionFromBinaries('8');

      expect(result).toBeNull();
    });
  });
});
