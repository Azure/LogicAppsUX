import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type AdmZip from 'adm-zip';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as cp from 'child_process';
import { Readable } from 'stream';
import { createHash } from 'crypto';
import axios from 'axios';
import { EventEmitter } from 'events';
import * as vscode from 'vscode';
import {
  downloadAndExtractDependency,
  downloadFileWithTransportVerification,
  binariesExist,
  binariesExistSync,
  getLatestDotNetVersion,
  getLatestFunctionCoreToolsVersion,
  getLatestNodeJsVersion,
  getNodeJsBinariesReleaseUrl,
  getFunctionCoreToolsBinariesReleaseUrl,
  getDotNetBinariesReleaseUrl,
  getCpuArchitecture,
  getDependencyTimeout,
  getNodeJsSha256,
  getFuncCoreToolsSha256,
  computeFileSha256,
  useBinariesDependencies,
  removeWithLockWait,
  mkdirWithLockWait,
  ensureRuntimeDependenciesDir,
  setFuncCoreToolsExecutablePermissions,
} from '../binaries';
import { DownloadIntegrityError } from '../integrity';
import { ext } from '../../../extensionVariables';
import {
  DependencyVersion,
  autoRuntimeDependenciesPathSettingKey,
  autoRuntimeDependenciesValidationAndInstallationSetting,
  defaultDependencyPathValue,
  dotnetDependencyName,
  funcCoreToolsBinaryPathSettingKey,
  funcDependencyName,
  nodeJsBinaryPathSettingKey,
  dotNetBinaryPathSettingKey,
  nodeJsDependencyName,
  extensionBundleId,
} from '../../../constants';
import { startAllDesignTimeApis, stopAllDesignTimeApis } from '../codeless/startDesignTimeApi';
import { executeCommand } from '../funcCoreTools/cpUtils';
import { getNpmCommand } from '../nodeJs/nodeJsVersion';
import {
  getGlobalSetting,
  getWorkspaceSetting,
  updateGlobalSetting,
  shouldValidateAndInstallRuntimeDependencies,
} from '../vsCodeConfig/settings';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { isNodeJsInstalled } from '../../commands/nodeJs/validateNodeJsInstalled';
import { Platform } from '@microsoft/vscode-extension-logic-apps';

vi.mock('../funcCoreTools/cpUtils');
vi.mock('../nodeJs/nodeJsVersion');
vi.mock('../../commands/binaries/validateAndInstallBinaries');
vi.mock('../vsCodeConfig/settings');
vi.mock('../vsCodeConfig/tasks');
vi.mock('../../commands/nodeJs/validateNodeJsInstalled');
vi.mock('../devContainerUtils');
vi.mock('../codeless/startDesignTimeApi', () => ({
  startAllDesignTimeApis: vi.fn(),
  stopAllDesignTimeApis: vi.fn(),
}));

describe('binaries', () => {
  describe('downloadAndExtractDependency', () => {
    let context: IActionContext;

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    beforeEach(() => {
      context = {
        telemetry: {
          properties: {},
          measurements: {},
        },
      } as IActionContext;
    });

    it('should throw error when the compression file extension is not supported', async () => {
      const downloadUrl = 'https://example.com/dependency.zip222';
      const targetFolder = 'targetFolder';
      const dependencyName = 'dependency';
      const folderName = 'folderName';
      const dotNetVersion = '6.0';

      await expect(
        downloadAndExtractDependency(context, downloadUrl, targetFolder, dependencyName, folderName, dotNetVersion)
      ).rejects.toThrowError();
    });

    it.each([
      [Platform.windows, undefined, '10.0'],
      [Platform.linux, undefined, '10.0'],
      [Platform.windows, '10', '10.0'],
      [Platform.linux, '10', '10.0'],
      [Platform.windows, '8', '8.0'],
      [Platform.linux, '8', '8.0'],
    ])('downloads and installs the requested SDK channel on %s (major %s)', async (platform, majorVersion, channel) => {
      vi.stubGlobal('process', { ...process, platform });
      const writer = new EventEmitter();
      const data = new EventEmitter() as EventEmitter & { pipe: (destination: EventEmitter) => EventEmitter };
      data.pipe = (destination) => {
        setImmediate(() => {
          data.emit('data', Buffer.from('installer'));
          destination.emit('finish');
        });
        return destination;
      };
      vi.mocked(fs.createWriteStream).mockReturnValueOnce(writer as fs.WriteStream);
      vi.mocked(axios.get).mockResolvedValueOnce({ headers: {}, data });
      const scriptUrl = getDotNetBinariesReleaseUrl();
      const targetRoot = path.join('dependencies', dotnetDependencyName);
      const scriptPath = expect.stringMatching(
        new RegExp(`${dotnetDependencyName}-[a-f0-9-]+[\\\\/]${dotnetDependencyName}\\${path.extname(scriptUrl)}$`)
      );

      await downloadAndExtractDependency(context, scriptUrl, 'dependencies', dotnetDependencyName, undefined, majorVersion);

      expect(axios.get).toHaveBeenCalledWith(scriptUrl, expect.objectContaining({ responseType: 'stream' }));
      const scriptCommand = platform === Platform.windows ? ['powershell -ExecutionPolicy Bypass -File', scriptPath] : [scriptPath];
      expect(executeCommand).toHaveBeenCalledWith(
        ext.outputChannel,
        undefined,
        ...scriptCommand,
        '-InstallDir',
        targetRoot,
        '-Channel',
        channel
      );
    });

    describe('download failure reporting', () => {
      const downloadUrl = 'https://example.com/dependency.zip';

      function mockNonRetryableDownloadFailure() {
        // A 4xx is treated as non-retryable, so the download fails on the first attempt.
        (axios.get as Mock).mockRejectedValue(
          Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } })
        );
      }

      it('logs and records telemetry without owning user notification UI', async () => {
        const showErrorMessage = vi.fn();
        vscode.window.showErrorMessage = showErrorMessage;
        mockNonRetryableDownloadFailure();

        await expect(downloadAndExtractDependency(context, downloadUrl, 'targetFolder', 'dependency')).rejects.toThrowError();

        expect(showErrorMessage).not.toHaveBeenCalled();
        expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining('Error downloading the dependency file'));
        expect(context.telemetry.properties.error).toContain('Error downloading the dependency file');
      });
    });
  });

  describe('downloadFileWithTransportVerification', () => {
    let context: IActionContext;
    const url = 'https://cdn.example.com/Microsoft.Azure.Functions.ExtensionBundle.Workflows.1.2.3_any-any.zip';
    const destPath = '/tmp/dep.zip';
    const dependencyName = 'TestDep';

    beforeEach(() => {
      context = {
        telemetry: { properties: {}, measurements: {} },
      } as IActionContext;
      (fs.existsSync as Mock).mockReturnValue(false);
    });

    // Build a fake axios stream response. `chunks` are streamed in order;
    // `headers` lets each test choose what the CDN reports.
    function mockAxiosStream(chunks: string[], headers: Record<string, string>) {
      const data = new EventEmitter() as EventEmitter & { pipe: (w: any) => any };
      data.pipe = (writer: any) => {
        // Schedule emission on the next microtask so test code can wire listeners.
        setImmediate(() => {
          for (const chunk of chunks) {
            data.emit('data', Buffer.from(chunk));
          }
          writer.emit('finish');
        });
        return writer;
      };
      (axios.get as Mock).mockResolvedValueOnce({ headers, data });
    }

    function mockWriter() {
      const writer = new EventEmitter() as EventEmitter & { write: Mock; end: Mock };
      writer.write = vi.fn();
      writer.end = vi.fn();
      (fs.createWriteStream as Mock).mockReturnValueOnce(writer);
      return writer;
    }

    it('verifies size and md5 from response headers on success', async () => {
      mockWriter();
      // MD5 of "hello world" in base64 = XrY7u+Ae7tCTyyK7j1rNww==
      mockAxiosStream(['hello world'], {
        'content-length': '11',
        'content-md5': 'XrY7u+Ae7tCTyyK7j1rNww==',
      });

      const result = await downloadFileWithTransportVerification(context, url, destPath, dependencyName);

      expect(result.actualSize).toBe(11);
      expect(result.expectedSize).toBe(11);
      expect(result.expectedMd5).toBe('XrY7u+Ae7tCTyyK7j1rNww==');
      expect(result.actualMd5).toBe('XrY7u+Ae7tCTyyK7j1rNww==');
      expect(context.telemetry.properties[`${dependencyName}DownloadAttempts`]).toBe('1');
      expect(context.telemetry.properties[`${dependencyName}Md5Match`]).toBe('true');
    });

    it('succeeds and reports skipped checks when headers are missing', async () => {
      mockWriter();
      mockAxiosStream(['abc'], {});

      const result = await downloadFileWithTransportVerification(context, url, destPath, dependencyName);

      expect(result.expectedSize).toBeUndefined();
      expect(result.expectedMd5).toBeUndefined();
      expect(result.actualSize).toBe(3);
      expect(context.telemetry.properties[`${dependencyName}Md5Match`]).toBe('skipped');
      expect(context.telemetry.properties[`${dependencyName}ExpectedSize`]).toBe('unknown');
    });

    it('retries on size mismatch and ultimately fails with DownloadIntegrityError', async () => {
      mockWriter();
      mockAxiosStream(['short'], { 'content-length': '999', 'content-md5': 'XrY7u+Ae7tCTyyK7j1rNww==' });
      mockWriter();
      mockAxiosStream(['short'], { 'content-length': '999', 'content-md5': 'XrY7u+Ae7tCTyyK7j1rNww==' });
      mockWriter();
      mockAxiosStream(['short'], { 'content-length': '999', 'content-md5': 'XrY7u+Ae7tCTyyK7j1rNww==' });

      await expect(downloadFileWithTransportVerification(context, url, destPath, dependencyName, 3)).rejects.toBeInstanceOf(
        DownloadIntegrityError
      );
      expect(axios.get).toHaveBeenCalledTimes(3);
      expect(context.telemetry.properties[`${dependencyName}DownloadAttempts`]).toBe('3');
    });

    it('retries on md5 mismatch then succeeds on a later attempt', async () => {
      // First attempt: corrupt body (md5 of 'corrupt' is not the expected one).
      mockWriter();
      mockAxiosStream(['corrupt'], { 'content-length': '11', 'content-md5': 'XrY7u+Ae7tCTyyK7j1rNww==' });
      // Second attempt: matching body.
      mockWriter();
      mockAxiosStream(['hello world'], { 'content-length': '11', 'content-md5': 'XrY7u+Ae7tCTyyK7j1rNww==' });

      const result = await downloadFileWithTransportVerification(context, url, destPath, dependencyName, 3);

      expect(result.actualSize).toBe(11);
      expect(axios.get).toHaveBeenCalledTimes(2);
      expect(context.telemetry.properties[`${dependencyName}DownloadAttempts`]).toBe('2');
    }, 10000);

    it('does not retry on 4xx HTTP errors', async () => {
      const err = Object.assign(new Error('Not Found'), { response: { status: 404 } });
      (axios.get as Mock).mockRejectedValueOnce(err);

      await expect(downloadFileWithTransportVerification(context, url, destPath, dependencyName, 3)).rejects.toBe(err);
      expect(axios.get).toHaveBeenCalledTimes(1);
    });

    it('retries on 5xx HTTP errors', async () => {
      const err5xx = Object.assign(new Error('Server Error'), { response: { status: 503 } });
      (axios.get as Mock).mockRejectedValueOnce(err5xx);
      mockWriter();
      mockAxiosStream(['ok'], { 'content-length': '2' });

      const result = await downloadFileWithTransportVerification(context, url, destPath, dependencyName, 3);
      expect(result.actualSize).toBe(2);
      expect(axios.get).toHaveBeenCalledTimes(2);
    }, 10000);

    it('requests identity encoding so Content-Length matches the bytes piped to disk', async () => {
      mockWriter();
      mockAxiosStream(['hello world'], { 'content-length': '11' });

      await downloadFileWithTransportVerification(context, url, destPath, dependencyName);

      expect(axios.get).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          responseType: 'stream',
          headers: expect.objectContaining({ 'Accept-Encoding': 'identity' }),
          decompress: false,
        })
      );
    });

    it('tolerates Content-Encoding by skipping the size check (regression: dotnet-install.ps1 gzip)', async () => {
      mockWriter();
      // Server ignored our identity hint and gzipped anyway. Content-Length describes
      // the compressed bytes (24942) but we record the decoded bytes piped to disk
      // (76680). Previously this threw DownloadIntegrityError; now it succeeds.
      const decoded = 'a'.repeat(76680);
      mockAxiosStream([decoded], {
        'content-encoding': 'gzip',
        'content-length': '24942',
      });

      const result = await downloadFileWithTransportVerification(context, url, destPath, dependencyName);

      expect(result.actualSize).toBe(76680);
      expect(context.telemetry.properties[`${dependencyName}DownloadAttempts`]).toBe('1');
    });

    it('still enforces size mismatches when no Content-Encoding is present', async () => {
      mockWriter();
      mockAxiosStream(['short'], { 'content-length': '999' });
      mockWriter();
      mockAxiosStream(['short'], { 'content-length': '999' });
      mockWriter();
      mockAxiosStream(['short'], { 'content-length': '999' });

      await expect(downloadFileWithTransportVerification(context, url, destPath, dependencyName, 3)).rejects.toBeInstanceOf(
        DownloadIntegrityError
      );
      expect(axios.get).toHaveBeenCalledTimes(3);
    }, 10000);
  });

  describe('setFuncCoreToolsExecutablePermissions', () => {
    it('sets permissions for optional gozip and in-proc6 files when Linux packages include them', () => {
      const targetFolder = path.join('binariesLocation', funcDependencyName);
      const optionalGozip = path.join(targetFolder, 'gozip');
      const optionalInProc6 = path.join(targetFolder, 'in-proc6', 'func');

      (fs.existsSync as Mock).mockReturnValue(true);

      setFuncCoreToolsExecutablePermissions(targetFolder, Platform.linux);

      expect(fs.chmodSync).toHaveBeenCalledWith(optionalGozip, 0o755);
      expect(fs.chmodSync).toHaveBeenCalledWith(optionalInProc6, 0o755);
    });

    it('does not require optional gozip or in-proc6 files on Linux packages', () => {
      const targetFolder = path.join('binariesLocation', funcDependencyName);
      const requiredLauncher = path.join(targetFolder, 'func');
      const optionalGozip = path.join(targetFolder, 'gozip');
      const requiredInProc8 = path.join(targetFolder, 'in-proc8', 'func');
      const optionalInProc6 = path.join(targetFolder, 'in-proc6', 'func');

      (fs.existsSync as Mock).mockImplementation((filePath: string) =>
        filePath === optionalGozip || filePath === optionalInProc6 ? false : true
      );

      expect(() => setFuncCoreToolsExecutablePermissions(targetFolder, Platform.linux)).not.toThrow();
      expect(fs.chmodSync).toHaveBeenCalledWith(requiredLauncher, 0o755);
      expect(fs.chmodSync).toHaveBeenCalledWith(requiredInProc8, 0o755);
      expect(fs.chmodSync).not.toHaveBeenCalledWith(optionalGozip, 0o755);
      expect(fs.chmodSync).not.toHaveBeenCalledWith(optionalInProc6, 0o755);
    });

    it('still requires the launcher func binary on Linux packages', () => {
      const targetFolder = path.join('binariesLocation', funcDependencyName);
      const requiredLauncher = path.join(targetFolder, 'func');

      (fs.chmodSync as Mock).mockImplementation((filePath: string) => {
        if (filePath === requiredLauncher) {
          throw new Error('missing launcher');
        }
      });

      expect(() => setFuncCoreToolsExecutablePermissions(targetFolder, Platform.linux)).toThrow('missing launcher');
    });

    it('still requires the in-proc8 func binary on Linux packages', () => {
      const targetFolder = path.join('binariesLocation', funcDependencyName);
      const requiredInProc8 = path.join(targetFolder, 'in-proc8', 'func');

      (fs.chmodSync as Mock).mockImplementation((filePath: string) => {
        if (filePath === requiredInProc8) {
          throw new Error('missing in-proc8');
        }
      });

      expect(() => setFuncCoreToolsExecutablePermissions(targetFolder, Platform.linux)).toThrow('missing in-proc8');
    });

    it('skips permission repair on Windows packages', () => {
      setFuncCoreToolsExecutablePermissions(path.join('binariesLocation', funcDependencyName), Platform.windows);

      expect(fs.chmodSync).not.toHaveBeenCalled();
    });
  });

  describe('binariesExist', () => {
    beforeEach(() => {
      (getGlobalSetting as Mock).mockReturnValue('binariesLocation');
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(true);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should return true if binaries exist', async () => {
      (fs.existsSync as Mock).mockReturnValue(true);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
      (getGlobalSetting as Mock).mockReturnValue('binariesLocation');

      const result = await binariesExist('dependencyName');

      expect(result).toBe(true);
    });

    it('should return false if binaries do not exist', async () => {
      (fs.existsSync as Mock).mockReturnValue(false);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
      (getGlobalSetting as Mock).mockReturnValue('binariesLocation');

      const result = await binariesExist('dependencyName');

      expect(result).toBe(false);
    });

    it('should return false if Func Core Tools folder exists but configured binary is missing', async () => {
      const funcCoreToolsFolder = path.join('binariesLocation', funcDependencyName);
      const funcBinary = path.join(funcCoreToolsFolder, 'func');
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcCoreToolsFolder);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
        settingName === funcCoreToolsBinaryPathSettingKey ? funcBinary : 'binariesLocation'
      );

      const result = await binariesExist(funcDependencyName);

      expect(result).toBe(false);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(`FuncCoreTools binary is missing: ${funcBinary}`);
    });

    it('should repair a stale Windows NodeJs binary path when node.exe exists', async () => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(Platform.windows);
      const nodeJsFolder = path.join('binariesLocation', nodeJsDependencyName);
      const staleNodeBinary = path.join(nodeJsFolder, 'node');
      const nodeExeBinary = path.join(nodeJsFolder, 'node.exe');
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === nodeJsFolder || filePath === nodeExeBinary);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
        settingName === nodeJsBinaryPathSettingKey ? staleNodeBinary : 'binariesLocation'
      );

      const result = await binariesExist(nodeJsDependencyName);

      expect(result).toBe(true);
      expect(updateGlobalSetting).toHaveBeenCalledWith(nodeJsBinaryPathSettingKey, nodeExeBinary);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(`${nodeJsDependencyName} binary path updated: ${nodeExeBinary}`);
      expect(ext.outputChannel.appendLog).not.toHaveBeenCalledWith(`NodeJs binary is missing: ${staleNodeBinary}`);
    });

    it('should return false for a stale Windows NodeJs binary path when node.exe is also missing', async () => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(Platform.windows);
      const nodeJsFolder = path.join('binariesLocation', nodeJsDependencyName);
      const staleNodeBinary = path.join(nodeJsFolder, 'node');
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === nodeJsFolder);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
        settingName === nodeJsBinaryPathSettingKey ? staleNodeBinary : 'binariesLocation'
      );

      const result = await binariesExist(nodeJsDependencyName);

      expect(result).toBe(false);
      expect(updateGlobalSetting).not.toHaveBeenCalledWith(nodeJsBinaryPathSettingKey, expect.any(String));
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(`NodeJs binary is missing: ${staleNodeBinary}`);
    });

    it('should return false if useBinariesDependencies returns false', async () => {
      (fs.existsSync as Mock).mockReturnValue(false);
      (getGlobalSetting as Mock).mockReturnValue(false);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);

      const result = await binariesExist('dependencyName');

      expect(result).toBe(false);
    });

    it('should return false for devContainer workspace regardless of binary existence', async () => {
      (fs.existsSync as Mock).mockReturnValue(true);
      (getGlobalSetting as Mock).mockReturnValue('binariesLocation');
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(true);

      const result = await binariesExist('dependencyName');

      expect(result).toBe(false);
      expect(fs.existsSync).not.toHaveBeenCalled();
    });

    describe('Windows .exe fallback', () => {
      const originalPlatform = process.platform;

      afterEach(() => {
        Object.defineProperty(process, 'platform', { value: originalPlatform });
        vi.unstubAllGlobals();
      });

      it('should return true and update setting when .exe variant exists on Windows for NodeJs', async () => {
        vi.stubGlobal('process', { ...process, platform: 'win32' });
        const nodeFolder = path.join('binariesLocation', nodeJsDependencyName);
        const nodeBinaryNoExe = path.join(nodeFolder, 'node');
        const nodeBinaryExe = path.join(nodeFolder, 'node.exe');

        (fs.existsSync as Mock).mockImplementation((filePath: string) => {
          if (filePath === nodeFolder) {
            return true;
          }
          if (filePath === nodeBinaryExe) {
            return true;
          }
          return false;
        });
        const devContainerModule = await import('../devContainerUtils');
        vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
        (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
          settingName === nodeJsBinaryPathSettingKey ? nodeBinaryNoExe : 'binariesLocation'
        );

        const result = await binariesExist(nodeJsDependencyName);

        expect(result).toBe(true);
        expect(updateGlobalSetting).toHaveBeenCalledWith(nodeJsBinaryPathSettingKey, nodeBinaryExe);
      });

      it('should return true and update setting when .exe variant exists on Windows for FuncCoreTools', async () => {
        vi.stubGlobal('process', { ...process, platform: 'win32' });
        const funcFolder = path.join('binariesLocation', funcDependencyName);
        const funcBinaryNoExe = path.join(funcFolder, 'func');
        const funcBinaryExe = path.join(funcFolder, 'func.exe');

        (fs.existsSync as Mock).mockImplementation((filePath: string) => {
          if (filePath === funcFolder) {
            return true;
          }
          if (filePath === funcBinaryExe) {
            return true;
          }
          return false;
        });
        const devContainerModule = await import('../devContainerUtils');
        vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
        (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
          settingName === funcCoreToolsBinaryPathSettingKey ? funcBinaryNoExe : 'binariesLocation'
        );

        const result = await binariesExist(funcDependencyName);

        expect(result).toBe(true);
        expect(updateGlobalSetting).toHaveBeenCalledWith(funcCoreToolsBinaryPathSettingKey, funcBinaryExe);
      });

      it('should return true and update setting when .exe variant exists on Windows for DotNetSDK', async () => {
        vi.stubGlobal('process', { ...process, platform: 'win32' });
        const dotnetFolder = path.join('binariesLocation', dotnetDependencyName);
        const dotnetBinaryNoExe = path.join(dotnetFolder, 'dotnet');
        const dotnetBinaryExe = path.join(dotnetFolder, 'dotnet.exe');

        (fs.existsSync as Mock).mockImplementation((filePath: string) => {
          if (filePath === dotnetFolder) {
            return true;
          }
          if (filePath === dotnetBinaryExe) {
            return true;
          }
          return false;
        });
        const devContainerModule = await import('../devContainerUtils');
        vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
        (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
          settingName === dotNetBinaryPathSettingKey ? dotnetBinaryNoExe : 'binariesLocation'
        );

        const result = await binariesExist(dotnetDependencyName);

        expect(result).toBe(true);
        expect(updateGlobalSetting).toHaveBeenCalledWith(dotNetBinaryPathSettingKey, dotnetBinaryExe);
      });

      it('should still return false on Windows when neither base nor .exe variant exists', async () => {
        vi.stubGlobal('process', { ...process, platform: 'win32' });
        const funcFolder = path.join('binariesLocation', funcDependencyName);
        const funcBinaryNoExe = path.join(funcFolder, 'func');

        (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcFolder);
        const devContainerModule = await import('../devContainerUtils');
        vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
        (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
          settingName === funcCoreToolsBinaryPathSettingKey ? funcBinaryNoExe : 'binariesLocation'
        );

        const result = await binariesExist(funcDependencyName);

        expect(result).toBe(false);
        expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(`FuncCoreTools binary is missing: ${funcBinaryNoExe}`);
      });

      it('should not try .exe fallback when path already ends with .exe', async () => {
        vi.stubGlobal('process', { ...process, platform: 'win32' });
        const funcFolder = path.join('binariesLocation', funcDependencyName);
        const funcBinaryExe = path.join(funcFolder, 'func.exe');

        (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcFolder);
        const devContainerModule = await import('../devContainerUtils');
        vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
        (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
          settingName === funcCoreToolsBinaryPathSettingKey ? funcBinaryExe : 'binariesLocation'
        );

        const result = await binariesExist(funcDependencyName);

        expect(result).toBe(false);
        expect(updateGlobalSetting).not.toHaveBeenCalled();
      });

      it('should not try .exe fallback on non-Windows platforms', async () => {
        vi.stubGlobal('process', { ...process, platform: 'linux' });
        const nodeFolder = path.join('binariesLocation', nodeJsDependencyName);
        const nodeBinaryNoExe = path.join(nodeFolder, 'node');

        (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === nodeFolder);
        const devContainerModule = await import('../devContainerUtils');
        vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);
        (getGlobalSetting as Mock).mockImplementation((settingName?: string) =>
          settingName === nodeJsBinaryPathSettingKey ? nodeBinaryNoExe : 'binariesLocation'
        );

        const result = await binariesExist(nodeJsDependencyName);

        expect(result).toBe(false);
        expect(updateGlobalSetting).not.toHaveBeenCalled();
      });
    });
  });

  describe('binariesExistSync', () => {
    it('should return false when automatic runtime dependencies are disabled and no dependency path is configured', async () => {
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspaceSync).mockReturnValue(false);
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) => {
        if (settingName === autoRuntimeDependenciesValidationAndInstallationSetting) {
          return false;
        }
        if (settingName === autoRuntimeDependenciesPathSettingKey) {
          return undefined;
        }
        return 'binariesLocation';
      });

      const result = binariesExistSync(funcDependencyName);

      expect(result).toBe(false);
      expect(fs.existsSync).not.toHaveBeenCalled();
    });

    it('should return false for devContainer workspace regardless of automatic runtime dependency setting', async () => {
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspaceSync).mockReturnValue(true);
      (getGlobalSetting as Mock).mockReturnValue(true);

      const result = binariesExistSync(funcDependencyName);

      expect(result).toBe(false);
      expect(fs.existsSync).not.toHaveBeenCalled();
    });

    it('should return true when the configured binary exists', async () => {
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspaceSync).mockReturnValue(false);
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(true);
      const funcFolder = path.join('binariesLocation', funcDependencyName);
      const funcBinary = path.join(funcFolder, 'func.exe');
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) => {
        if (settingName === funcCoreToolsBinaryPathSettingKey) {
          return funcBinary;
        }
        return 'binariesLocation';
      });
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcFolder || filePath === funcBinary);

      const result = binariesExistSync(funcDependencyName);

      expect(result).toBe(true);
    });

    it('should use configured binaries when validation is disabled but a dependency path is configured', async () => {
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspaceSync).mockReturnValue(false);
      const funcFolder = path.join('binariesLocation', funcDependencyName);
      const funcBinary = path.join(funcFolder, 'func.exe');
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) => {
        if (settingName === autoRuntimeDependenciesValidationAndInstallationSetting) {
          return false;
        }
        if (settingName === autoRuntimeDependenciesPathSettingKey) {
          return 'binariesLocation';
        }
        if (settingName === funcCoreToolsBinaryPathSettingKey) {
          return funcBinary;
        }
        return undefined;
      });
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcFolder || filePath === funcBinary);

      const result = binariesExistSync(funcDependencyName);

      expect(result).toBe(true);
    });

    it('should use the dependency folder when the configured binary path is a command name', async () => {
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspaceSync).mockReturnValue(false);
      const funcFolder = path.join('binariesLocation', funcDependencyName);
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) => {
        if (settingName === autoRuntimeDependenciesValidationAndInstallationSetting) {
          return false;
        }
        if (settingName === autoRuntimeDependenciesPathSettingKey) {
          return 'binariesLocation';
        }
        if (settingName === funcCoreToolsBinaryPathSettingKey) {
          return 'func';
        }
        return undefined;
      });
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcFolder);

      const result = binariesExistSync(funcDependencyName);

      expect(result).toBe(true);
    });

    it('should return false when the dependency folder exists but the configured binary is missing', async () => {
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspaceSync).mockReturnValue(false);
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(true);
      const funcFolder = path.join('binariesLocation', funcDependencyName);
      const funcBinary = path.join(funcFolder, 'func.exe');
      (getGlobalSetting as Mock).mockImplementation((settingName?: string) => {
        if (settingName === autoRuntimeDependenciesValidationAndInstallationSetting) {
          return true;
        }
        if (settingName === funcCoreToolsBinaryPathSettingKey) {
          return funcBinary;
        }
        return 'binariesLocation';
      });
      (fs.existsSync as Mock).mockImplementation((filePath: string) => filePath === funcFolder);

      const result = binariesExistSync(funcDependencyName);

      expect(result).toBe(false);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(`FuncCoreTools binary is missing: ${funcBinary}`);
    });
  });

  describe('getLatestDotNetVersion', () => {
    let context: IActionContext;
    let majorVersion: string;

    beforeEach(() => {
      context = {
        telemetry: {
          properties: {},
        },
      } as IActionContext;
      majorVersion = '10';
    });

    it('should return the latest .NET version', async () => {
      const response = [{ tag_name: 'v8.0.318' }, { tag_name: 'v10.0.402' }, { tag_name: 'v10.0.403' }];

      (axios.get as Mock).mockResolvedValue({ data: response, status: 200 });

      const result = await getLatestDotNetVersion(context, majorVersion);

      expect(result).toBe('10.0.403');
    });

    it('should return fallback .NET version without showing an error when GitHub latest-version lookup fails', async () => {
      const showErrorMessage = vi.fn();
      (axios.get as Mock).mockRejectedValue(new Error('Request failed with status code 403'));

      vscode.window.showErrorMessage = showErrorMessage;

      const result = await getLatestDotNetVersion(context, majorVersion);
      expect(result).toBe(DependencyVersion.dotnet10);
      expect(showErrorMessage).not.toHaveBeenCalled();
      expect(context.telemetry.properties.latestVersionSource).toBe('fallback');
      expect(context.telemetry.properties.errorNewestDotNetVersion).toContain('Request failed with status code 403');
    });

    it('should return fallback dotnet version when no major version is sent', async () => {
      const result = await getLatestDotNetVersion(context);

      expect(result).toBe(DependencyVersion.dotnet10);
      expect(result).toBe('10.0.403');
    });

    it('returns the .NET 10 fallback when the feed has no matching release', async () => {
      (axios.get as Mock).mockResolvedValue({ data: [{ tag_name: 'v8.0.318' }], status: 200 });

      expect(await getLatestDotNetVersion(context, majorVersion)).toBe(DependencyVersion.dotnet10);
    });
  });

  describe('getLatestFunctionCoreToolsVersion', () => {
    let context: IActionContext;
    let majorVersion: string;

    beforeEach(() => {
      context = {
        telemetry: {
          properties: {},
        },
      } as IActionContext;
      majorVersion = '3';
    });

    it('uses the exact E2E Functions patch without npm or GitHub resolution', async () => {
      vi.stubEnv('VSCODE_RUNNING_TESTS', '1');
      vi.stubEnv('LA_E2E_REQUIRE_STAGED_DOTNET', '1');
      try {
        const result = await getLatestFunctionCoreToolsVersion(context, DependencyVersion.funcCoreTools);
        expect(result).toBe(DependencyVersion.funcCoreTools);
        expect(context.telemetry.properties.latestVersionSource).toBe('e2e-pinned');
        expect(executeCommand).not.toHaveBeenCalled();
        expect(axios.get).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('should return the latest Function Core Tools version from npm', async () => {
      const npmVersion = '3.0.0';
      (isNodeJsInstalled as Mock).mockResolvedValue(true);
      (getNpmCommand as Mock).mockReturnValue('npm');
      (executeCommand as Mock).mockResolvedValue(npmVersion);
      (axios.get as Mock).mockResolvedValue({ data: { tag_name: `v${npmVersion}` }, status: 200 });

      const result = await getLatestFunctionCoreToolsVersion(context, majorVersion);

      expect(result).toBe(npmVersion);
      expect(context.telemetry.properties.latestVersionSource).toBe('node');
    });

    it('should fall back to GitHub latest when npm returns an unpublished Function Core Tools release', async () => {
      const npmVersion = '4.13.0';
      const githubVersion = '4.12.1';
      majorVersion = '4';
      (isNodeJsInstalled as Mock).mockResolvedValue(true);
      (getNpmCommand as Mock).mockReturnValue('npm');
      (executeCommand as Mock).mockResolvedValue(npmVersion);
      (axios.get as Mock)
        .mockRejectedValueOnce(new Error('Request failed with status code 404'))
        .mockResolvedValueOnce({ data: { tag_name: `v${githubVersion}` }, status: 200 });

      const result = await getLatestFunctionCoreToolsVersion(context, majorVersion);

      expect(result).toBe(githubVersion);
      expect(context.telemetry.properties.invalidLatestFunctionCoreToolsVersion).toBe(npmVersion);
      expect(context.telemetry.properties.latestVersionSource).toBe('github');
    });

    it('should return the latest Function Core Tools version from GitHub', async () => {
      const githubVersion = '3.0.0';
      (isNodeJsInstalled as Mock).mockResolvedValue(false);
      (axios.get as Mock).mockResolvedValue({ data: { tag_name: `v${githubVersion}` }, status: 200 });

      const result = await getLatestFunctionCoreToolsVersion(context, majorVersion);

      expect(result).toBe(githubVersion);
      expect(context.telemetry.properties.latestVersionSource).toBe('github');
    });

    it('should return the fallback Function Core Tools version without showing an error when GitHub lookup fails', async () => {
      const showErrorMessage = vi.fn();
      (isNodeJsInstalled as Mock).mockResolvedValue(false);
      (axios.get as Mock).mockRejectedValue(new Error('Request failed with status code 403'));

      vscode.window.showErrorMessage = showErrorMessage;

      const result = await getLatestFunctionCoreToolsVersion(context, majorVersion);

      expect(result).toBe(DependencyVersion.funcCoreTools);
      expect(showErrorMessage).not.toHaveBeenCalled();
      expect(context.telemetry.properties.latestVersionSource).toBe('fallback');
      expect(context.telemetry.properties.errorLatestFunctionCoretoolsVersion).toContain('Request failed with status code 403');
    });

    it('should return the fallback Function Core Tools version when no major version is sent', async () => {
      (isNodeJsInstalled as Mock).mockResolvedValue(false);
      const result = await getLatestFunctionCoreToolsVersion(context);

      expect(result).toBe(DependencyVersion.funcCoreTools);
      expect(context.telemetry.properties.latestVersionSource).toBe('fallback');
    });
  });

  describe('getLatestNodeJsVersion', () => {
    let context: IActionContext;
    let majorVersion: string;

    beforeEach(() => {
      context = {
        telemetry: {
          properties: {},
        },
      } as IActionContext;
      majorVersion = '14';
    });

    it('uses the exact E2E Node.js patch without GitHub resolution', async () => {
      vi.stubEnv('VSCODE_RUNNING_TESTS', '1');
      vi.stubEnv('LA_E2E_REQUIRE_STAGED_DOTNET', '1');
      try {
        const result = await getLatestNodeJsVersion(context, DependencyVersion.nodeJs);
        expect(result).toBe(DependencyVersion.nodeJs);
        expect(context.telemetry.properties.latestVersionSource).toBe('e2e-pinned');
        expect(axios.get).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('should return the latest Node.js version', async () => {
      const response = [{ tag_name: 'v14.1.0' }, { tag_name: 'v14.0.0' }];
      (axios.get as any).mockResolvedValue({ data: response, status: 200 });
      const result = await getLatestNodeJsVersion(context, majorVersion);

      expect(result).toBe('14.1.0');
      expect(context.telemetry.properties.latestVersionSource).toBe('github');
      expect(context.telemetry.properties.latestNodeJSVersion).toBe('14.1.0');
    });

    it('should return the latest Node.js version when requested version includes minor and patch', async () => {
      const response = [{ tag_name: 'v20.0.0' }, { tag_name: 'v18.20.8' }, { tag_name: 'v18.0.0' }];
      (axios.get as any).mockResolvedValue({ data: response, status: 200 });

      const result = await getLatestNodeJsVersion(context, '18.0.0');

      expect(result).toBe('18.20.8');
    });

    it('should return fallback Node.js version without showing an error when latest-version lookups fail', async () => {
      const showErrorMessage = vi.fn();
      (axios.get as Mock).mockRejectedValue(new Error('Request failed with status code 403'));

      vscode.window.showErrorMessage = showErrorMessage;

      const result = await getLatestNodeJsVersion(context, majorVersion);
      expect(result).toBe(DependencyVersion.nodeJs);
      expect(showErrorMessage).not.toHaveBeenCalled();
      expect(context.telemetry.properties.latestNodeJSVersion).toBe('fallback');
      expect(context.telemetry.properties.latestVersionSource).toBe('fallback');
      expect(context.telemetry.properties.errorLatestNodeJsVersion).toContain('Request failed with status code 403');
    });

    it('should return fallback nodejs version when requested version is not found in the list', async () => {
      const response = [{ tag_name: 'v20.0.0' }, { tag_name: 'v18.0.0' }, { tag_name: 'v16.0.0' }];
      (axios.get as any).mockResolvedValue({ data: response, status: 200 });

      const result = await getLatestNodeJsVersion(context, '99');

      expect(result).toBe(DependencyVersion.nodeJs);
      expect(context.telemetry.properties.latestNodeJSVersion).toBe('fallback-no-match');
      expect(context.telemetry.properties.latestVersionSource).toBe('fallback');
      expect(context.telemetry.properties.errorLatestNodeJsVersion).toBe('No matching Node JS version found.');
    });

    it('should return fallback nodejs version when no major version is sent', async () => {
      const result = await getLatestNodeJsVersion(context);
      expect(result).toBe(DependencyVersion.nodeJs);
      expect(context.telemetry.properties.latestVersionSource).toBe('fallback');
    });
  });

  describe('getNodeJsBinariesReleaseUrl', () => {
    const version = '14.0.0';
    const arch = 'x64';

    it('should return the correct Node.js binaries release URL for windows', () => {
      const osPlatform = 'win';

      const result = getNodeJsBinariesReleaseUrl(version, osPlatform, arch);
      console.log(result);

      expect(result).toStrictEqual('https://nodejs.org/dist/v14.0.0/node-v14.0.0-win-x64.zip');
    });
    it('should return the correct Node.js binaries release URL for non windows', () => {
      const osPlatform = 'darwin';
      const result = getNodeJsBinariesReleaseUrl(version, osPlatform, arch);

      expect(result).toStrictEqual('https://nodejs.org/dist/v14.0.0/node-v14.0.0-darwin-x64.tar.gz');
    });
  });

  describe('getFunctionCoreToolsBinariesReleaseUrl', () => {
    it('should return the correct Function Core Tools binaries release URL', () => {
      const version = '3.0.0';
      const osPlatform = 'win-x64';
      const arch = 'x64';
      const result = getFunctionCoreToolsBinariesReleaseUrl(version, osPlatform, arch);

      expect(result).toStrictEqual(
        `https://github.com/Azure/azure-functions-core-tools/releases/download/${version}/Azure.Functions.Cli.${osPlatform}-${arch}.${version}.zip`
      );
    });
  });

  describe('getDotNetBinariesReleaseUrl', () => {
    const originalPlatform = process.platform;

    afterEach(() => {
      vi.restoreAllMocks();
      Object.defineProperty(process, 'platform', {
        value: originalPlatform,
      });
    });

    it('should return the correct .NET binaries release URL for windows', () => {
      vi.stubGlobal('process', {
        ...process,
        platform: Platform.windows,
      });
      const result = getDotNetBinariesReleaseUrl();

      expect(result).toBe('https://dot.net/v1/dotnet-install.ps1');
    });

    it('should return the correct .NET binaries release URL for non windows', () => {
      vi.stubGlobal('process', {
        ...process,
        platform: Platform.mac,
      });
      const result = getDotNetBinariesReleaseUrl();

      expect(result).toBe('https://dot.net/v1/dotnet-install.sh');
    });
  });

  describe('getCpuArchitecture', () => {
    const originalArch = process.arch;

    afterEach(() => {
      vi.restoreAllMocks();
      Object.defineProperty(process, 'arch', {
        value: originalArch,
      });
    });

    it('should return the correct CPU architecture', () => {
      vi.stubGlobal('process', {
        ...process,
        arch: 'x64',
      });
      const result = getCpuArchitecture();

      expect(result).toBe('x64');
    });

    it('should throw an error for unsupported CPU architecture', () => {
      (process as any).arch = vi.stubGlobal('process', {
        ...process,
        arch: 'unsupported',
      });
      expect(() => getCpuArchitecture()).toThrowError('Unsupported CPU architecture: unsupported');
    });
  });

  describe('getDependencyTimeout', () => {
    it('should return the dependency timeout value', () => {
      (getWorkspaceSetting as Mock).mockReturnValue(60);

      const result = getDependencyTimeout();

      expect(result).toBe(60);
    });

    it('should throw an error for invalid timeout value', () => {
      (getWorkspaceSetting as Mock).mockReturnValue('invalid');

      expect(() => getDependencyTimeout()).toThrowError('The setting "invalid" must be a number, but instead found "invalid".');
    });
  });

  describe('removeWithLockWait', () => {
    beforeEach(() => {
      (fs as any).rmSync = vi.fn();
      vi.mocked(fs.existsSync).mockReset();
      vi.mocked(ext.outputChannel.appendLog).mockReset();
    });

    afterEach(() => {
      delete (fs as any).rmSync;
    });

    it('returns immediately when the path does not exist', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);
      await removeWithLockWait('C:/nope', 'TestDep', 1000);
      expect((fs as any).rmSync).not.toHaveBeenCalled();
    });

    it('calls rmSync once when the directory is removable on the first attempt', async () => {
      // exists -> true (so we try rmSync), then false (rmSync flushed).
      vi.mocked(fs.existsSync).mockReturnValueOnce(true).mockReturnValueOnce(false);
      (fs as any).rmSync.mockImplementation(() => undefined);
      await removeWithLockWait('C:/dep', 'TestDep', 1000);
      expect((fs as any).rmSync).toHaveBeenCalledTimes(1);
    });

    it('retries when rmSync throws EPERM and eventually succeeds', async () => {
      let calls = 0;
      vi.mocked(fs.existsSync).mockImplementation(() => calls < 3); // true for first 3 checks, then false
      (fs as any).rmSync.mockImplementation(() => {
        calls += 1;
        if (calls < 3) {
          const err = new Error('EPERM') as Error & { code: string };
          err.code = 'EPERM';
          throw err;
        }
      });
      await removeWithLockWait('C:/dep', 'TestDep', 5000);
      expect((fs as any).rmSync).toHaveBeenCalledTimes(3);
    });

    it('throws after the budget elapses when rmSync keeps failing with EPERM', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      (fs as any).rmSync.mockImplementation(() => {
        const err = new Error('EPERM') as Error & { code: string };
        err.code = 'EPERM';
        throw err;
      });
      await expect(removeWithLockWait('C:/dep', 'TestDep', 600)).rejects.toThrow(/EPERM/);
    });

    it('throws immediately on a non-transient error (e.g. EINVAL)', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      (fs as any).rmSync.mockImplementation(() => {
        const err = new Error('EINVAL') as Error & { code: string };
        err.code = 'EINVAL';
        throw err;
      });
      await expect(removeWithLockWait('C:/dep', 'TestDep', 5000)).rejects.toThrow(/EINVAL/);
      expect((fs as any).rmSync).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting when rmSync silently leaves the directory in place (Windows pending-deletion)', async () => {
      let existsCalls = 0;
      // Stays true until the 5th existsSync call; rmSync always "succeeds" (returns undefined).
      vi.mocked(fs.existsSync).mockImplementation(() => {
        existsCalls += 1;
        return existsCalls < 5;
      });
      (fs as any).rmSync.mockImplementation(() => undefined);
      await removeWithLockWait('C:/dep', 'TestDep', 5000);
      // rmSync attempted multiple times because each attempt found existsSync still true post-rm.
      expect((fs as any).rmSync.mock.calls.length).toBeGreaterThan(1);
    });
  });

  describe('mkdirWithLockWait', () => {
    beforeEach(() => {
      vi.mocked(fs.mkdirSync).mockReset();
      vi.mocked(ext.outputChannel.appendLog).mockReset();
    });

    it('calls mkdirSync once on success', async () => {
      vi.mocked(fs.mkdirSync).mockImplementation(() => undefined);
      await mkdirWithLockWait('C:/dep', 'TestDep', 1000);
      expect(fs.mkdirSync).toHaveBeenCalledWith('C:/dep', { recursive: true });
      expect(fs.mkdirSync).toHaveBeenCalledTimes(1);
    });

    it('retries on EPERM and ultimately resolves', async () => {
      let calls = 0;
      vi.mocked(fs.mkdirSync).mockImplementation(() => {
        calls += 1;
        if (calls < 3) {
          const err = new Error('EPERM') as Error & { code: string };
          err.code = 'EPERM';
          throw err;
        }
        return undefined;
      });
      await mkdirWithLockWait('C:/dep', 'TestDep', 5000);
      expect(calls).toBe(3);
    });

    it('throws after budget elapses when mkdirSync keeps failing', async () => {
      vi.mocked(fs.mkdirSync).mockImplementation(() => {
        const err = new Error('EPERM') as Error & { code: string };
        err.code = 'EPERM';
        throw err;
      });
      await expect(mkdirWithLockWait('C:/dep', 'TestDep', 600)).rejects.toThrow(/EPERM/);
    });

    it('throws immediately on a non-transient error', async () => {
      vi.mocked(fs.mkdirSync).mockImplementation(() => {
        const err = new Error('ENOSPC') as Error & { code: string };
        err.code = 'ENOSPC';
        throw err;
      });
      await expect(mkdirWithLockWait('C:/dep', 'TestDep', 5000)).rejects.toThrow(/ENOSPC/);
      expect(fs.mkdirSync).toHaveBeenCalledTimes(1);
    });

    describe('orphan prompt deadline', () => {
      const originalPlatform = process.platform;
      const lockError = Object.assign(new Error('EPERM: install folder locked'), { code: 'EPERM' });
      let respond: (choice: string | undefined) => void;
      let rejectPrompt: (error: Error) => void;

      beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        Object.defineProperty(process, 'platform', { value: Platform.windows });
        vi.spyOn(process, 'kill').mockImplementation(() => true);
        vi.mocked(cp.exec).mockImplementation((_command: any, callback: any) => {
          callback(null, '"func.exe","39140","Console","1","12,345 K"\n"func.exe","45292","Console","1","12,345 K"');
          return {} as cp.ChildProcess;
        });
        vi.mocked(vscode.window.showWarningMessage).mockImplementation(
          () =>
            new Promise<any>((resolve, reject) => {
              respond = resolve;
              rejectPrompt = reject;
            })
        );
        vi.mocked(fs.mkdirSync).mockImplementation(() => {
          throw lockError;
        });
        (fs as any).rmSync = vi.fn(() => {
          throw lockError;
        });
        vi.mocked(fs.existsSync).mockReturnValue(true);
      });

      afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        delete (fs as any).rmSync;
        ext.designTimeInstances.clear();
        Object.defineProperty(process, 'platform', { value: originalPlatform });
      });

      it.each(['mkdir', 'remove'])(
        'rejects %s with the original lock error at budget despite an unanswered prompt',
        async (operationName) => {
          let failure: unknown;
          const run = operationName === 'mkdir' ? mkdirWithLockWait : removeWithLockWait;
          const operation = run('C:/dep', 'TestDep', 6125).catch((error) => {
            failure = error;
          });
          await vi.advanceTimersByTimeAsync(5000);
          expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(1124);
          expect(failure).toBeUndefined();
          await vi.advanceTimersByTimeAsync(1);
          expect(failure).toBe(lockError);
          await operation;
          expect(process.kill).not.toHaveBeenCalled();
          expect(vi.getTimerCount()).toBe(0);
        }
      );

      it('ignores consent received after the lock deadline', async () => {
        const operation = mkdirWithLockWait('C:/dep', 'TestDep', 6000).catch((error) => error);
        await vi.advanceTimersByTimeAsync(6000);
        expect(await operation).toBe(lockError);
        respond('Terminate 2 process(es)');
        await vi.runAllTimersAsync();
        expect(process.kill).not.toHaveBeenCalled();
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('handles a prompt rejection after expiry without reviving the attempt', async () => {
        const operation = mkdirWithLockWait('C:/dep', 'TestDep', 6000).catch((error) => error);
        await vi.advanceTimersByTimeAsync(6000);
        expect(await operation).toBe(lockError);
        rejectPrompt(new Error('Warning dismissed after expiry'));
        await vi.runAllTimersAsync();
        expect(process.kill).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      });

      it('keeps retrying after prompt rejection without offering another prompt', async () => {
        const operation = mkdirWithLockWait('C:/dep', 'TestDep', 6000).catch((error) => error);
        await vi.advanceTimersByTimeAsync(5000);
        const attempts = vi.mocked(fs.mkdirSync).mock.calls.length;
        rejectPrompt(new Error('Warning failed'));
        await vi.advanceTimersByTimeAsync(1000);
        expect(await operation).toBe(lockError);
        expect(vi.mocked(fs.mkdirSync).mock.calls.length).toBeGreaterThan(attempts);
        expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining('Warning failed'));
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(process.kill).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      });

      it('never terminates processes when consent is declined', async () => {
        const operation = mkdirWithLockWait('C:/dep', 'TestDep', 6000).catch((error) => error);
        await vi.advanceTimersByTimeAsync(5000);
        respond(undefined);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await operation).toBe(lockError);
        expect(process.kill).not.toHaveBeenCalled();
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('terminates only confirmed untracked processes and retries successfully before expiry', async () => {
        ext.designTimeInstances.set('tracked', { process: { pid: 45292 } } as any);
        vi.mocked(process.kill).mockImplementation(() => {
          vi.mocked(fs.mkdirSync).mockImplementation(() => undefined);
          return true;
        });
        const operation = mkdirWithLockWait('C:/dep', 'TestDep', 8000);
        await vi.advanceTimersByTimeAsync(5000);
        expect(process.kill).not.toHaveBeenCalled();
        respond('Terminate 1 process(es)');
        await vi.advanceTimersByTimeAsync(1750);
        await operation;
        expect(process.kill).toHaveBeenCalledExactlyOnceWith(39140);
        expect(vi.mocked(fs.mkdirSync).mock.calls.length).toBeGreaterThan(1);
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      });

      it('does not terminate a process that became tracked while consent was pending', async () => {
        const operation = mkdirWithLockWait('C:/dep', 'TestDep', 6000).catch((error) => error);
        await vi.advanceTimersByTimeAsync(5000);
        ext.designTimeInstances.set('newly-tracked', { process: { pid: 39140 }, childFuncPid: 45292 } as any);
        respond('Terminate 2 process(es)');
        await vi.advanceTimersByTimeAsync(1000);
        expect(await operation).toBe(lockError);
        expect(process.kill).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });

  describe('useBinariesDependencies', () => {
    it('should return true if binaries dependencies are used', async () => {
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(true);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);

      const result = await useBinariesDependencies();

      expect(result).toBe(true);
    });

    it('should return false if binaries dependencies are not used', async () => {
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(false);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);

      const result = await useBinariesDependencies();

      expect(result).toBe(false);
    });

    it('should return false for devContainer workspace regardless of setting', async () => {
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(true);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(true);

      const result = await useBinariesDependencies();

      expect(result).toBe(false);
    });

    it('should respect setting when not in devContainer workspace', async () => {
      (shouldValidateAndInstallRuntimeDependencies as Mock).mockReturnValue(true);
      const devContainerModule = await import('../devContainerUtils');
      vi.mocked(devContainerModule.isDevContainerWorkspace).mockResolvedValue(false);

      const result = await useBinariesDependencies();

      expect(result).toBe(true);
    });
  });

  describe('verifyExtractedZip', () => {
    const realFs = require('node:fs');
    const os = require('os');
    const pathMod = require('path');
    const AdmZip = require('adm-zip');
    let workDir: string;
    let zipPath: string;
    let extractDir: string;

    beforeEach(() => {
      // The global test-setup mocks fs.existsSync and fs.statSync to return undefined,
      // which would make verifyExtractedZip see every file as missing. Re-route the
      // sync filesystem calls to the real Node fs implementation for these tests.
      (fs.existsSync as Mock).mockImplementation((p: string) => realFs.existsSync(p));
      (fs.statSync as unknown as Mock) = vi.fn();
      (fs.statSync as Mock).mockImplementation((p: string) => realFs.statSync(p));

      workDir = realFs.mkdtempSync(pathMod.join(os.tmpdir(), 'verifyextract-'));
      zipPath = pathMod.join(workDir, 'test.zip');
      extractDir = pathMod.join(workDir, 'extracted');
      realFs.mkdirSync(extractDir);

      const zip = new AdmZip();
      zip.addFile('a.txt', Buffer.from('hello'));
      zip.addFile('sub/b.txt', Buffer.from('world!'));
      zip.addFile('sub/c.bin', Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]));
      zip.writeZip(zipPath);
    });

    afterEach(() => {
      try {
        realFs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    });

    it('passes when every zip entry exists on disk with the expected size', async () => {
      const { verifyExtractedZip } = await import('../binaries');
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(extractDir, true, true);

      expect(() => verifyExtractedZip(zip, extractDir)).not.toThrow();
    });

    it('throws BundleExtractionError(missing) when an extracted file is deleted', async () => {
      const { verifyExtractedZip, BundleExtractionError } = await import('../binaries');
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(extractDir, true, true);
      realFs.rmSync(pathMod.join(extractDir, 'sub', 'b.txt'));

      let caught: unknown;
      try {
        verifyExtractedZip(zip, extractDir);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(BundleExtractionError);
      expect((caught as InstanceType<typeof BundleExtractionError>).kind).toBe('missing');
      expect((caught as InstanceType<typeof BundleExtractionError>).entryName).toContain('b.txt');
    });

    it('throws BundleExtractionError(sizeMismatch) when an extracted file is truncated', async () => {
      const { verifyExtractedZip, BundleExtractionError } = await import('../binaries');
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(extractDir, true, true);
      const target = pathMod.join(extractDir, 'sub', 'c.bin');
      realFs.writeFileSync(target, Buffer.from([0x00])); // truncate from 5 bytes to 1

      let caught: unknown;
      try {
        verifyExtractedZip(zip, extractDir);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(BundleExtractionError);
      expect((caught as InstanceType<typeof BundleExtractionError>).kind).toBe('sizeMismatch');
      expect((caught as InstanceType<typeof BundleExtractionError>).expectedSize).toBe(5);
      expect((caught as InstanceType<typeof BundleExtractionError>).actualSize).toBe(1);
    });

    it('throws BundleExtractionError(missing) when extractDir is empty but the zip lists files', async () => {
      const { verifyExtractedZip, BundleExtractionError } = await import('../binaries');
      const zip = new AdmZip(zipPath);
      // skip extractAllTo: simulate "extraction failed completely"

      let caught: unknown;
      try {
        verifyExtractedZip(zip, extractDir);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(BundleExtractionError);
      expect((caught as InstanceType<typeof BundleExtractionError>).kind).toBe('missing');
    });

    it('is a no-op for a zip that contains no file entries', async () => {
      const { verifyExtractedZip } = await import('../binaries');
      const emptyZipPath = pathMod.join(workDir, 'empty.zip');
      const emptyZip = new AdmZip();
      emptyZip.writeZip(emptyZipPath);
      const zip = new AdmZip(emptyZipPath);

      expect(() => verifyExtractedZip(zip, extractDir)).not.toThrow();
    });
  });

  describe('getNodeJsSha256', () => {
    let context: IActionContext;

    beforeEach(() => {
      context = { telemetry: { properties: {} } } as IActionContext;
    });

    it('returns the checksum for the matching artifact file name', async () => {
      const artifactFileName = 'node-v20.19.4-win-x64.zip';
      const downloadUrl = `https://nodejs.org/dist/v20.19.4/${artifactFileName}`;
      const expectedHash = '1bf83e5958157d13673507349238236aec4f6efc95cf426cbe126a999a3e4c0b';
      (axios.get as Mock).mockResolvedValue({
        data: `deadbeef${'0'.repeat(56)}  node-v20.19.4-linux-x64.tar.gz\n${expectedHash}  ${artifactFileName}\n`,
      });

      const result = await getNodeJsSha256(context, downloadUrl);

      expect(result).toBe(expectedHash);
      expect(context.telemetry.properties.nodeJsChecksumResolved).toBe('true');
      expect(axios.get).toHaveBeenCalledWith('https://nodejs.org/dist/v20.19.4/SHASUMS256.txt', expect.any(Object));
    });

    it('returns undefined when the artifact is not listed', async () => {
      (axios.get as Mock).mockResolvedValue({ data: `${'a'.repeat(64)}  node-v20.19.4-linux-x64.tar.gz\n` });

      const result = await getNodeJsSha256(context, 'https://nodejs.org/dist/v20.19.4/node-v20.19.4-win-x64.zip');

      expect(result).toBeUndefined();
      expect(context.telemetry.properties.nodeJsChecksumResolved).toBe('false');
    });

    it('returns undefined when the checksum source is unreachable', async () => {
      (axios.get as Mock).mockRejectedValue(new Error('network down'));

      const result = await getNodeJsSha256(context, 'https://nodejs.org/dist/v20.19.4/node-v20.19.4-win-x64.zip');

      expect(result).toBeUndefined();
      expect(context.telemetry.properties.nodeJsChecksumResolved).toBe('false');
      expect(context.telemetry.properties.nodeJsChecksumError).toContain('network down');
    });
  });

  describe('getFuncCoreToolsSha256', () => {
    let context: IActionContext;

    beforeEach(() => {
      context = { telemetry: { properties: {} } } as IActionContext;
    });

    it('returns the checksum from the .sha2 sidecar', async () => {
      const downloadUrl =
        'https://github.com/Azure/azure-functions-core-tools/releases/download/4.12.1/Azure.Functions.Cli.win-x64.4.12.1.zip';
      const expectedHash = 'dcad8149f8a7ab6020d47476d23e61e56550a3a2aef3c5ca1c37743e2fad446b';
      (axios.get as Mock).mockResolvedValue({ data: `${expectedHash}\n` });

      const result = await getFuncCoreToolsSha256(context, downloadUrl);

      expect(result).toBe(expectedHash);
      expect(context.telemetry.properties.funcChecksumResolved).toBe('true');
      expect(axios.get).toHaveBeenCalledWith(`${downloadUrl}.sha2`, expect.any(Object));
    });

    it('returns undefined when the sidecar has no checksum', async () => {
      (axios.get as Mock).mockResolvedValue({ data: 'not-a-hash' });

      const result = await getFuncCoreToolsSha256(context, 'https://example.com/func.zip');

      expect(result).toBeUndefined();
      expect(context.telemetry.properties.funcChecksumResolved).toBe('false');
    });

    it('returns undefined when the sidecar request fails', async () => {
      (axios.get as Mock).mockRejectedValue(new Error('404 not found'));

      const result = await getFuncCoreToolsSha256(context, 'https://example.com/func.zip');

      expect(result).toBeUndefined();
      expect(context.telemetry.properties.funcChecksumResolved).toBe('false');
      expect(context.telemetry.properties.funcChecksumError).toContain('404');
    });
  });

  describe('computeFileSha256', () => {
    it('computes the streamed SHA256 hex digest of a file', async () => {
      const readable = new EventEmitter();
      (fs.createReadStream as Mock).mockReturnValue(readable);

      const promise = computeFileSha256('/tmp/file.zip');
      readable.emit('data', Buffer.from('hello world'));
      readable.emit('end');

      // SHA256 of "hello world"
      await expect(promise).resolves.toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
    });
  });

  describe('offline staged bundle installation', () => {
    // Bypass the global fs mock only for this suite, as in verifyExtractedZip.
    // Production fs calls still go through mocks so individual failures can be
    // injected, but successful operations use genuine files, streams and ZIPs.
    const realFs: typeof fs = require('node:fs');
    const realOs: typeof os = require('node:os');
    const RealAdmZip: typeof AdmZip = require('adm-zip');
    // The global setup supplies a mutable mock object, not native fs bindings.
    const mockedFilesystem = vi.mocked(fs);
    const filesystemMethods = [
      'existsSync',
      'mkdirSync',
      'chmodSync',
      'createWriteStream',
      'createReadStream',
      'readdirSync',
      'readFileSync',
      'writeFileSync',
      'renameSync',
      'rmSync',
      'statSync',
    ] as const;
    const url = 'https://offline.invalid/bundle.zip';
    const oldBytes = Buffer.from([0x00, 0xff, 0x10, 0x42]);
    const newBytes = Buffer.from('new workflow extension assembly');
    let root: string;
    let cache: string;
    let target: string;
    let archive: Buffer;
    let context: IActionContext;
    let descriptors: Map<string, PropertyDescriptor | undefined>;

    function assertIsolatedPath(value: unknown) {
      if (typeof value !== 'string' || (value !== root && !value.startsWith(`${root}${path.sep}`))) {
        throw new Error(`Offline test attempted filesystem access outside its sandbox: ${String(value)}`);
      }
    }

    function snapshot(directory: string): Record<string, Buffer> {
      const files: Record<string, Buffer> = {};
      function walk(current: string) {
        for (const entry of realFs.readdirSync(current, { withFileTypes: true })) {
          const absolute = path.join(current, entry.name);
          if (entry.isDirectory()) {
            walk(absolute);
          } else {
            files[path.relative(directory, absolute)] = realFs.readFileSync(absolute);
          }
        }
      }
      walk(directory);
      return files;
    }

    function expectPreviousInstall(directory = target) {
      expect(snapshot(directory)).toEqual({
        'extension.dll': oldBytes,
        [path.join('stale', 'obsolete.dll')]: Buffer.from('stale extension'),
      });
    }

    function stageDirectories() {
      return realFs.readdirSync(cache).filter((entry) => entry.startsWith('.bundle-install-'));
    }

    function serveArchive(body = archive, headers: Record<string, string> = {}) {
      vi.mocked(axios.get).mockImplementation(async (requestUrl) => {
        expect(requestUrl).toBe(url);
        // A fresh real stream is required on each integrity retry.
        return {
          data: Readable.from([body]),
          headers: {
            'content-length': String(body.length),
            'content-md5': createHash('md5').update(body).digest('base64'),
            ...headers,
          },
        };
      });
    }

    function install(validate?: (directory: string) => Promise<void>) {
      return downloadAndExtractDependency(context, url, cache, extensionBundleId, extensionBundleId, undefined, validate);
    }

    function failPublish(rollbackError?: Error) {
      const publishError = Object.assign(new Error('synthetic publish failure'), { code: 'EIO' });
      vi.mocked(fs.renameSync).mockImplementation((from, to) => {
        assertIsolatedPath(from);
        assertIsolatedPath(to);
        if (path.basename(String(from)) === 'content' && to === target) {
          throw publishError;
        }
        if (rollbackError && path.basename(String(from)) === 'previous' && to === target) {
          throw rollbackError;
        }
        realFs.renameSync(from, to);
      });
      return publishError;
    }

    beforeEach(() => {
      root = realFs.mkdtempSync(path.join(realOs.tmpdir(), 'offline-bundle-install-'));
      cache = path.join(root, 'cache');
      target = path.join(cache, extensionBundleId);
      realFs.mkdirSync(path.join(target, 'stale'), { recursive: true });
      realFs.writeFileSync(path.join(target, 'extension.dll'), oldBytes);
      realFs.writeFileSync(path.join(target, 'stale', 'obsolete.dll'), 'stale extension');
      const zip = new RealAdmZip();
      zip.addFile('extension.dll', newBytes);
      zip.addFile('bin/new.dll', Buffer.from('new nested assembly'));
      archive = zip.toBuffer();
      context = { telemetry: { properties: {}, measurements: {} } } as IActionContext;

      descriptors = new Map();
      for (const method of filesystemMethods) {
        descriptors.set(method, Object.getOwnPropertyDescriptor(mockedFilesystem, method));
        Object.defineProperty(mockedFilesystem, method, {
          configurable: true,
          writable: true,
          value: vi.fn((...args: unknown[]) => {
            assertIsolatedPath(args[0]);
            if (method === 'renameSync') {
              assertIsolatedPath(args[1]);
            }
            return Reflect.apply(realFs[method], realFs, args);
          }),
        });
      }
      vi.spyOn(os, 'tmpdir').mockReturnValue(path.join(root, 'downloads'));
      vi.mocked(axios.get).mockReset();
      vi.mocked(axios.head).mockReset();
      vi.mocked(stopAllDesignTimeApis).mockReset();
      vi.mocked(startAllDesignTimeApis).mockReset();
      vi.mocked(ext.outputChannel.appendLog).mockClear();
      vi.mocked(executeCommand).mockClear();
      vi.mocked(cp.spawn).mockClear();
      vi.mocked(cp.exec).mockClear();
      vi.mocked(getGlobalSetting).mockClear();
      vi.mocked(updateGlobalSetting).mockClear();
      // Even accidental process liveness probes must not reach a real PID.
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('offline: no process exists'), { code: 'ESRCH' });
      });
      serveArchive();
    });

    afterEach(() => {
      try {
        expect(startAllDesignTimeApis).not.toHaveBeenCalled();
        expect(executeCommand).not.toHaveBeenCalled();
        expect(cp.spawn).not.toHaveBeenCalled();
        expect(cp.exec).not.toHaveBeenCalled();
        expect(process.kill).not.toHaveBeenCalled();
        expect(axios.head).not.toHaveBeenCalled();
        expect(getGlobalSetting).not.toHaveBeenCalled();
        expect(updateGlobalSetting).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
        for (const [method, descriptor] of descriptors) {
          if (descriptor) {
            Object.defineProperty(mockedFilesystem, method, descriptor);
          } else {
            Reflect.deleteProperty(mockedFilesystem, method);
          }
        }
        realFs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('preserves installed bytes and never stops design-time on HTTP 404', async () => {
      const notFound = Object.assign(new Error('synthetic 404'), { response: { status: 404 } });
      vi.mocked(axios.get).mockRejectedValue(notFound);

      await expect(install()).rejects.toBe(notFound);

      expectPreviousInstall();
      expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
      expect(fs.renameSync).not.toHaveBeenCalled();
      expect(stageDirectories()).toEqual([]);
      expect(axios.get).toHaveBeenCalledTimes(1);
    });

    it('does not precreate an absent install directory when downloading fails', async () => {
      realFs.rmSync(target, { recursive: true, force: true });
      vi.mocked(axios.get).mockRejectedValue(Object.assign(new Error('synthetic 404'), { response: { status: 404 } }));

      await expect(install()).rejects.toThrow('synthetic 404');

      expect(realFs.existsSync(target)).toBe(false);
      expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
      expect(fs.mkdirSync).not.toHaveBeenCalledWith(target, expect.anything());
      expect(fs.rmSync).not.toHaveBeenCalledWith(target, expect.anything());
      expect(stageDirectories()).toEqual([]);
    });

    it.each([
      ['size', { 'content-length': '999999' }],
      ['md5', { 'content-md5': Buffer.alloc(16).toString('base64') }],
    ] as const)(
      'preserves installed bytes and never stops design-time after transport %s failure',
      async (reason, headers) => {
        serveArchive(archive, headers);

        await expect(install()).rejects.toMatchObject({ name: 'DownloadIntegrityError', reason });

        expectPreviousInstall();
        expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
        expect(fs.renameSync).not.toHaveBeenCalled();
        expect(stageDirectories()).toEqual([]);
        expect(axios.get).toHaveBeenCalledTimes(3);
      },
      15_000
    );

    it('preserves installed bytes and never stops design-time on publisher SHA256 mismatch', async () => {
      // Bundles use transport MD5; exercise the shared helper's publisher-SHA
      // branch with Node's dependency identity and the same existing directory.
      vi.mocked(axios.get).mockImplementation(async (requestUrl) => {
        if (requestUrl === url) {
          return { data: Readable.from([archive]), headers: { 'content-length': String(archive.length) } };
        }
        expect(requestUrl).toBe('https://offline.invalid/SHASUMS256.txt');
        return { data: `${'0'.repeat(64)}  bundle.zip\n` };
      });

      await expect(downloadAndExtractDependency(context, url, cache, nodeJsDependencyName, extensionBundleId)).rejects.toThrow(
        'Checksum verification failed'
      );

      expectPreviousInstall();
      expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
      expect(fs.renameSync).not.toHaveBeenCalled();
      expect(stageDirectories()).toEqual([]);
      expect(context.telemetry.properties.actualSha256).toBe(createHash('sha256').update(archive).digest('hex'));
    });

    it('preserves installed bytes and never stops design-time when ZIP extraction fails', async () => {
      serveArchive(Buffer.from('not a valid ZIP archive'));

      await expect(install()).rejects.toThrow();

      expectPreviousInstall();
      expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
      expect(fs.renameSync).not.toHaveBeenCalled();
      expect(stageDirectories()).toEqual([]);
    });

    it('validates real staged content before stopping design-time or replacing installed bytes', async () => {
      const validationError = new Error('required bundle content missing');
      const validate = vi.fn(async (directory: string) => {
        expect(path.dirname(path.dirname(directory))).toBe(cache);
        expect(path.basename(path.dirname(directory))).toMatch(/^\.bundle-install-/);
        expect(path.basename(directory)).toBe('content');
        expect(snapshot(directory)).toEqual({
          'extension.dll': newBytes,
          [path.join('bin', 'new.dll')]: Buffer.from('new nested assembly'),
        });
        expectPreviousInstall();
        expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
        throw validationError;
      });

      await expect(install(validate)).rejects.toBe(validationError);

      expect(validate).toHaveBeenCalledTimes(1);
      expectPreviousInstall();
      expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
      expect(fs.renameSync).not.toHaveBeenCalled();
      expect(stageDirectories()).toEqual([]);
    });

    it('replaces the complete install, removes stale files and stops only after extraction and validation', async () => {
      let validatedDirectory: string | undefined;
      const validate = vi.fn(async (directory: string) => {
        expectPreviousInstall();
        expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
        expect(realFs.readFileSync(path.join(directory, 'extension.dll'))).toEqual(newBytes);
        validatedDirectory = directory;
      });
      vi.mocked(stopAllDesignTimeApis).mockImplementation(() => {
        expect(validate).toHaveBeenCalledTimes(1);
        expectPreviousInstall();
        expect(realFs.readFileSync(path.join(validatedDirectory!, 'bin', 'new.dll'))).toEqual(Buffer.from('new nested assembly'));
        expect(fs.renameSync).not.toHaveBeenCalled();
      });

      const result = await install(validate);

      expect(result?.actualSize).toBe(archive.length);
      expect(snapshot(target)).toEqual({
        'extension.dll': newBytes,
        [path.join('bin', 'new.dll')]: Buffer.from('new nested assembly'),
      });
      expect(stopAllDesignTimeApis).toHaveBeenCalledTimes(1);
      expect(stageDirectories()).toEqual([]);
      expect(fs.renameSync).toHaveBeenNthCalledWith(1, target, path.join(path.dirname(validatedDirectory!), 'previous'));
      expect(fs.renameSync).toHaveBeenNthCalledWith(2, validatedDirectory, target);
    });

    it('restores the original bytes and removes staging when publishing fails', async () => {
      const publishError = failPublish();

      await expect(install()).rejects.toBe(publishError);

      expectPreviousInstall();
      expect(stopAllDesignTimeApis).toHaveBeenCalledTimes(1);
      expect(fs.renameSync).toHaveBeenCalledTimes(3);
      expect(stageDirectories()).toEqual([]);
    });

    it('preserves a recoverable previous install and logs its path when rollback also fails', async () => {
      const rollbackError = new Error('synthetic rollback failure');
      const publishError = failPublish(rollbackError);

      await expect(install()).rejects.toBe(publishError);

      expect(realFs.existsSync(target)).toBe(false);
      expect(stageDirectories()).toHaveLength(1);
      const backup = path.join(cache, stageDirectories()[0], 'previous');
      expectPreviousInstall(backup);
      expect(realFs.readFileSync(path.join(cache, stageDirectories()[0], 'content', 'extension.dll'))).toEqual(newBytes);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(
        expect.stringContaining(`Previous install preserved at ${backup}: ${String(rollbackError)}`)
      );
      expect(stopAllDesignTimeApis).toHaveBeenCalledTimes(1);
      expect(fs.rmSync).not.toHaveBeenCalledWith(path.dirname(backup), expect.anything());
    });

    it('logs staging cleanup failure without masking the original publish error or undoing rollback', async () => {
      const publishError = failPublish();
      const cleanupError = new Error('synthetic staging cleanup failure');
      vi.mocked(fs.rmSync).mockImplementation((directory, options) => {
        assertIsolatedPath(directory);
        if (path.basename(String(directory)).startsWith('.bundle-install-')) {
          throw cleanupError;
        }
        realFs.rmSync(directory, options);
      });

      await expect(install()).rejects.toBe(publishError);

      expectPreviousInstall();
      expect(stageDirectories()).toHaveLength(1);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(
        `Failed to clean extension bundle staging directory ${path.join(cache, stageDirectories()[0])}: ${String(cleanupError)}`
      );
    });

    it('logs download-temp cleanup failure without masking the original publish error', async () => {
      const publishError = failPublish();
      const cleanupError = new Error('synthetic download-temp cleanup failure');
      vi.mocked(fs.rmSync).mockImplementation((directory, options) => {
        assertIsolatedPath(directory);
        if (String(directory).startsWith(`${path.join(root, 'downloads')}${path.sep}`)) {
          throw cleanupError;
        }
        realFs.rmSync(directory, options);
      });

      await expect(install()).rejects.toBe(publishError);

      expectPreviousInstall();
      expect(stageDirectories()).toEqual([]);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining(cleanupError.message));
    });

    it('uses a distinct download directory for each failed install without touching the old cache', async () => {
      vi.mocked(axios.get).mockRejectedValue(Object.assign(new Error('synthetic 404'), { response: { status: 404 } }));
      await expect(install()).rejects.toThrow('synthetic 404');
      await expect(install()).rejects.toThrow('synthetic 404');

      const downloadDirectories = vi.mocked(fs.mkdirSync).mock.calls.map(([directory]) => String(directory));
      expect(downloadDirectories).toHaveLength(2);
      expect(new Set(downloadDirectories).size).toBe(2);
      for (const directory of downloadDirectories) {
        expect(directory).toContain(path.join(root, 'downloads'));
        expect(path.basename(directory)).toMatch(new RegExp(`^${extensionBundleId}-[0-9a-f-]{36}$`));
        expect(realFs.existsSync(directory)).toBe(false);
      }
      expectPreviousInstall();
      expect(stopAllDesignTimeApis).not.toHaveBeenCalled();
    });
  });

  describe('ensureRuntimeDependenciesDir', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(updateGlobalSetting).mockResolvedValue(undefined);
      vi.mocked(fs.mkdirSync).mockReturnValue(undefined);
    });

    it('defaults the dependency path setting and creates the default directory when unset', async () => {
      vi.mocked(getGlobalSetting).mockReturnValue(undefined);

      const result = await ensureRuntimeDependenciesDir();

      expect(result).toBe(defaultDependencyPathValue);
      expect(updateGlobalSetting).toHaveBeenCalledWith(autoRuntimeDependenciesPathSettingKey, defaultDependencyPathValue);
      expect(fs.mkdirSync).toHaveBeenCalledWith(defaultDependencyPathValue, { recursive: true });
    });

    it('preserves and creates a configured dependency path', async () => {
      const configuredPath = 'D:\\custom-dependencies';
      vi.mocked(getGlobalSetting).mockReturnValue(configuredPath);

      const result = await ensureRuntimeDependenciesDir();

      expect(result).toBe(configuredPath);
      expect(updateGlobalSetting).not.toHaveBeenCalled();
      expect(fs.mkdirSync).toHaveBeenCalledWith(configuredPath, { recursive: true });
    });
  });
});
