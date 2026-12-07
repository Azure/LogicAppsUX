import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { UserCancelledError } from '@microsoft/vscode-azext-utils';
import {
  getDebugConfig,
  getDebugConfigs,
  getLaunchVersion,
  isDebugConfigEqual,
  launchProjectDebugger,
  updateDebugConfigs,
  updateLaunchVersion,
} from '../launch';

const mocks = vi.hoisted(() => ({
  getContainingWorkspaceFolder: vi.fn(),
  startLogicAppDebugging: vi.fn(),
}));

vi.mock('vscode', () => ({
  debug: {
    startDebugging: vi.fn(),
  },
  workspace: {
    getConfiguration: vi.fn(),
  },
}));

vi.mock('../../workspace', () => ({
  getContainingWorkspaceFolder: mocks.getContainingWorkspaceFolder,
}));

vi.mock('../../debug', () => ({
  startLogicAppDebugging: mocks.startLogicAppDebugging,
}));

const projectPath = 'D:\\workspace\\logic-app';
const workspaceFolder = { uri: { fsPath: projectPath } } as vscode.WorkspaceFolder;
const debugConfig = {
  name: 'Attach to Logic Apps',
  request: 'attach',
  type: 'coreclr',
} as vscode.DebugConfiguration;

describe('utils/vsCodeConfig/launch', () => {
  const get = vi.fn();
  const update = vi.fn().mockResolvedValue(undefined);
  const context = {
    ui: {
      showQuickPick: vi.fn(),
    },
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    get.mockReturnValue([debugConfig]);
    update.mockResolvedValue(undefined);
    vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get, update } as any);
    vi.mocked(vscode.debug.startDebugging).mockResolvedValue(true);
    mocks.getContainingWorkspaceFolder.mockReturnValue(workspaceFolder);
    mocks.startLogicAppDebugging.mockResolvedValue(true);
  });

  it('propagates debug configuration picker cancellation', async () => {
    const cancellation = new UserCancelledError('selectDebugConfig');
    get.mockReturnValue([debugConfig, { ...debugConfig, name: 'Second configuration' }]);
    context.ui.showQuickPick.mockRejectedValue(cancellation);

    await expect(getDebugConfig(context, workspaceFolder)).rejects.toBe(cancellation);
  });

  it('fails when the project has no debug configuration', async () => {
    get.mockReturnValue([]);

    await expect(launchProjectDebugger(context, projectPath)).rejects.toThrow(
      `Unable to start debugging because no debug configuration is available for project "${projectPath}".`
    );
    expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
  });

  it('fails when VS Code cannot start debugging', async () => {
    vi.mocked(vscode.debug.startDebugging).mockResolvedValue(false);

    await expect(launchProjectDebugger(context, projectPath)).rejects.toThrow(`Failed to start debugging for project "${projectPath}".`);
  });

  it('starts debugging with the configured workspace and debug configuration', async () => {
    await expect(launchProjectDebugger(context, projectPath)).resolves.toBeUndefined();

    expect(vscode.debug.startDebugging).toHaveBeenCalledWith(workspaceFolder, debugConfig);
  });

  it('starts delegated logic app debugging directly', async () => {
    const logicAppDebugConfig = {
      name: 'Run logic app',
      request: 'launch',
      type: 'logicapp',
    } as vscode.DebugConfiguration;
    get.mockReturnValue([logicAppDebugConfig]);

    await expect(launchProjectDebugger(context, projectPath)).resolves.toBeUndefined();

    expect(mocks.startLogicAppDebugging).toHaveBeenCalledWith(workspaceFolder, logicAppDebugConfig);
    expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
  });

  it('propagates delegated logic app debugging failures', async () => {
    const logicAppDebugConfig = {
      name: 'Run logic app',
      request: 'launch',
      type: 'logicapp',
    } as vscode.DebugConfiguration;
    get.mockReturnValue([logicAppDebugConfig]);
    mocks.startLogicAppDebugging.mockRejectedValue(new Error('delegated debug failed'));

    await expect(launchProjectDebugger(context, projectPath)).rejects.toThrow('delegated debug failed');

    expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
  });

  it('reads and updates launch configuration values', async () => {
    get.mockImplementation((key: string) => {
      if (key === 'configurations') {
        return [debugConfig];
      }
      if (key === 'version') {
        return '0.2.0';
      }
      return undefined;
    });

    expect(getDebugConfigs(workspaceFolder)).toEqual([debugConfig]);
    expect(getLaunchVersion(workspaceFolder)).toBe('0.2.0');

    updateDebugConfigs(workspaceFolder, [debugConfig]);
    updateLaunchVersion(workspaceFolder, '0.3.0');

    expect(update).toHaveBeenCalledWith('configurations', [debugConfig]);
    expect(update).toHaveBeenCalledWith('version', '0.3.0');
  });

  it('compares equivalent node debug configurations', () => {
    expect(isDebugConfigEqual(debugConfig, { ...debugConfig })).toBe(true);
    expect(isDebugConfigEqual({ ...debugConfig, type: 'node' }, { ...debugConfig, type: 'node2' })).toBe(true);
    expect(isDebugConfigEqual(debugConfig, { ...debugConfig, request: 'launch' })).toBe(false);
  });
});
