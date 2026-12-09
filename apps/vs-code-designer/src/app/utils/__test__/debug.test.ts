import { logicAppDebugConfigProvider, setDebugActivationReady, usesPublishFolderProperty } from '../debug';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { ProjectType, TargetFramework } from '@microsoft/vscode-extension-logic-apps';
import { ext } from '../../../extensionVariables';
import * as vscode from 'vscode';

const debugActivationTimeoutMs = 30_000;

describe('debug', () => {
  afterEach(() => {
    vi.useRealTimers();
    setDebugActivationReady(Promise.resolve());
    vi.restoreAllMocks();
  });

  describe('logicAppDebugConfigProvider', () => {
    const workspaceFolder = { name: 'workspace', uri: { fsPath: 'D:\\workspace' } } as vscode.WorkspaceFolder;
    const debugConfig = { name: 'Run logic app', type: 'logicapp', request: 'launch' };

    it('waits for debug activation before executing the debug command', async () => {
      let resolveActivation!: () => void;
      setDebugActivationReady(
        new Promise<void>((resolve) => {
          resolveActivation = resolve;
        })
      );
      (ext as any).outputChannel = { appendLog: vi.fn() };
      const executeCommand = vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(true);

      const resolvePromise = logicAppDebugConfigProvider.resolveDebugConfiguration?.(workspaceFolder, { ...debugConfig }, undefined as any);
      await Promise.resolve();

      expect(executeCommand).not.toHaveBeenCalled();

      resolveActivation();
      await resolvePromise;

      expect(executeCommand).toHaveBeenCalledOnce();
    });

    it('does not execute the debug command when activation fails', async () => {
      const activationError = new Error('activation failed');
      const activationReady = Promise.reject(activationError);
      activationReady.catch(() => undefined);
      setDebugActivationReady(activationReady);
      (ext as any).outputChannel = { appendLog: vi.fn() };
      const executeCommand = vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(undefined);

      await expect(
        logicAppDebugConfigProvider.resolveDebugConfiguration?.(workspaceFolder, { ...debugConfig }, undefined as any)
      ).rejects.toThrow('activation failed');

      expect(executeCommand).not.toHaveBeenCalled();
    });

    it('fails when delegated logic app debugging does not start', async () => {
      setDebugActivationReady(Promise.resolve());
      (ext as any).outputChannel = { appendLog: vi.fn() };
      const executeCommand = vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(false);

      await expect(
        logicAppDebugConfigProvider.resolveDebugConfiguration?.(workspaceFolder, { ...debugConfig }, undefined as any)
      ).rejects.toThrow('Failed to start logic app debug configuration "Run logic app".');

      expect(executeCommand).toHaveBeenCalledOnce();
    });

    it('fails when debug activation does not finish before the configured timeout', async () => {
      vi.useFakeTimers();
      setDebugActivationReady(new Promise<void>(() => {}));
      (ext as any).outputChannel = { appendLog: vi.fn() };
      const executeCommand = vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(undefined);

      const resolvePromise = logicAppDebugConfigProvider.resolveDebugConfiguration?.(workspaceFolder, { ...debugConfig }, undefined as any);
      const rejection = expect(resolvePromise).rejects.toThrow(
        `Logic Apps debug prerequisites did not finish within ${debugActivationTimeoutMs / 1000} seconds.`
      );

      await vi.advanceTimersByTimeAsync(debugActivationTimeoutMs);
      await rejection;

      expect(executeCommand).not.toHaveBeenCalled();
    });
  });

  describe('usesPublishFolderProperty', () => {
    it('should return true for custom code with .NET 8', () => {
      expect(usesPublishFolderProperty(ProjectType.customCode, TargetFramework.Net8)).toBe(true);
    });

    it('should return true for custom code with .NET 10', () => {
      expect(usesPublishFolderProperty(ProjectType.customCode, TargetFramework.Net10)).toBe(true);
    });

    it('should return false for custom code with .NET Framework', () => {
      expect(usesPublishFolderProperty(ProjectType.customCode, TargetFramework.NetFx)).toBe(false);
    });

    it('should return false for rules engine projects', () => {
      expect(usesPublishFolderProperty(ProjectType.rulesEngine, TargetFramework.Net8)).toBe(false);
    });

    it('should return false for standard logic app projects', () => {
      expect(usesPublishFolderProperty(ProjectType.logicApp, TargetFramework.Net8)).toBe(false);
    });
  });
});
