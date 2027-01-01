import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { FuncVersion, ProjectLanguage, ProjectPackageType, ProjectType } from '@microsoft/vscode-extension-logic-apps';
import * as fse from 'fs-extra';
import * as path from 'path';
import { type Uri, type WorkspaceFolder, workspace } from 'vscode';
import { getWorkspaceLogicAppRoots } from '../../utils/workspace';
import {
  enableProjectConsistencyChecksSetting,
  extensionsFileName,
  funcVersionSetting,
  launchFileName,
  projectLanguageSetting,
  settingsFileName,
  tasksFileName,
  vscodeFolderName,
} from '../../../constants';
import { generateExtensionsJson, generateLaunchJson, generateSettingsJson, generateTasksJson } from '../fileGenerators';
import { binariesExistSync } from '../../utils/binaries';
import { detectCustomCodeTargetFramework } from '../../utils/customCodeUtils';
import { writeFormattedJson } from '../../utils/fs';
import { detectProjectPackageType, detectProjectType } from '../../utils/project';
import { tryGetLogicAppProjectRoot } from '../../utils/verifyIsProject';
import { initProjectForVSCode } from '../../commands/initProjectForVSCode/initProjectForVSCode';
import { ensureVSCodeFiles } from '../vscodeConsistency';
import { getWorkspaceSetting, updateGlobalSetting, isProjectConsistencyCheckEnabled } from '../../utils/vsCodeConfig/settings';

vi.mock('../../utils/verifyIsProject', () => ({
  tryGetLogicAppProjectRoot: vi.fn(),
}));

vi.mock('../../utils/workspace', () => ({
  getWorkspaceLogicAppRoots: vi.fn(),
}));

vi.mock('../../utils/vsCodeConfig/settings', () => ({
  getWorkspaceSetting: vi.fn(),
  updateGlobalSetting: vi.fn(),
  isProjectConsistencyCheckEnabled: vi.fn().mockReturnValue(true),
}));

vi.mock('../../commands/initProjectForVSCode/initProjectForVSCode', () => ({
  initProjectForVSCode: vi.fn(),
}));

vi.mock('../../utils/project', () => ({
  detectProjectType: vi.fn(),
  detectProjectPackageType: vi.fn(),
}));

vi.mock('../../utils/customCodeUtils', () => ({
  detectCustomCodeTargetFramework: vi.fn(),
}));

vi.mock('../../utils/dotnet/dotnet', () => ({
  tryGetTargetFramework: vi.fn().mockResolvedValue(undefined),
  getDotnetRuntimeFromFunc: vi.fn().mockReturnValue('coreclr'),
  getDotnetRuntimeFromFramework: vi.fn().mockReturnValue('coreclr'),
}));

vi.mock('../../utils/binaries', () => ({
  binariesExistSync: vi.fn(),
}));

vi.mock('../../utils/fs', () => ({
  writeFormattedJson: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  default: {},
  existsSync: vi.fn(),
  ensureDir: vi.fn(),
  readJson: vi.fn(),
}));

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: [],
  },
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  // DialogResponses values must be distinct non-undefined objects so `===` checks in source work correctly.
  DialogResponses: {
    yes: { title: 'Yes' },
    no: { title: 'No' },
    dontWarnAgain: { title: "Don't warn again" },
  },
  // Stubs needed by transitive imports (e.g. initProjectForVSCode chain)
  AzureWizard: vi.fn(),
  AzureWizardExecuteStep: class {},
  AzureWizardPromptStep: class {},
  UserCancelledError: class extends Error {},
  nonNullProp: vi.fn((_obj: unknown, key: string) => key),
  nonNullOrEmptyValue: vi.fn((val: unknown) => val),
  openUrl: vi.fn(),
  parseError: vi.fn((e: unknown) => ({ message: String(e) })),
  callWithTelemetryAndErrorHandling: vi.fn(async (_callbackId: string, callback: (context: any) => Promise<unknown>) => {
    const context = {
      telemetry: { properties: {}, measurements: {} },
      errorHandling: { suppressDisplay: true, rethrow: true, issueProperties: {} },
      ui: {} as any,
      valuesToMask: [],
    };
    return await callback(context);
  }),
}));

// Re-import the mocked module values for use in test assertions
const { DialogResponses } = await import('@microsoft/vscode-azext-utils');

describe('vscodeConsistency', () => {
  const projectPath = path.join('/workspace', 'logicapp');
  let context: IActionContext;
  let showWarningMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    showWarningMessage = vi.fn();

    context = {
      telemetry: { properties: {}, suppressIfSuccessful: false },
      errorHandling: { suppressDisplay: false },
      ui: { showWarningMessage },
    } as unknown as IActionContext;

    (workspace as any).workspaceFolders = [createWorkspaceFolder(projectPath, 'logicapp')];
    vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue([projectPath]);
    vi.mocked(tryGetLogicAppProjectRoot).mockResolvedValue(projectPath);
    vi.mocked(detectProjectType).mockResolvedValue(ProjectType.logicApp);
    vi.mocked(detectProjectPackageType).mockResolvedValue(ProjectPackageType.Bundle);
    vi.mocked(detectCustomCodeTargetFramework).mockResolvedValue(undefined);
    vi.mocked(binariesExistSync).mockReturnValue(true);
    vi.mocked(isProjectConsistencyCheckEnabled).mockReturnValue(true);
    vi.mocked(fse.existsSync).mockReturnValue(true);
    vi.mocked(fse.ensureDir).mockResolvedValue(undefined);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => {
      switch (key) {
        case enableProjectConsistencyChecksSetting:
          return true;
        case enableProjectConsistencyChecksSetting:
          return true;
        case funcVersionSetting:
          return FuncVersion.v4;
        case projectLanguageSetting:
          return ProjectLanguage.JavaScript;
        default:
          return undefined;
      }
    });
  });

  it('prompts to initialize when a required .vscode file is missing', async () => {
    vi.mocked(fse.existsSync).mockImplementation((filePath) => !String(filePath).endsWith(settingsFileName));
    showWarningMessage.mockResolvedValue(DialogResponses.yes);

    await ensureVSCodeFiles(context);

    expect(context.ui.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('logicapp'),
      {},
      DialogResponses.yes,
      DialogResponses.dontWarnAgain
    );
    expect(initProjectForVSCode).toHaveBeenCalledWith(expect.any(Object), projectPath);
  });

  it('suppresses the initialization prompt when the warning setting is disabled', async () => {
    vi.mocked(fse.existsSync).mockImplementation((filePath) => !String(filePath).endsWith(tasksFileName));
    vi.mocked(isProjectConsistencyCheckEnabled).mockReturnValue(false);

    await ensureVSCodeFiles(context);

    expect(context.ui.showWarningMessage).not.toHaveBeenCalled();
    expect(initProjectForVSCode).not.toHaveBeenCalled();
  });

  it('offers dont-warn-again when initialization is declined permanently', async () => {
    vi.mocked(fse.existsSync).mockImplementation((filePath) => !String(filePath).endsWith(tasksFileName));
    showWarningMessage.mockImplementation(async (_message, _options, _yes, dontWarnAgain) => dontWarnAgain);

    await ensureVSCodeFiles(context);

    expect(showWarningMessage).toHaveBeenCalledWith(expect.any(String), {}, DialogResponses.yes, DialogResponses.dontWarnAgain);
  });

  it('does not prompt for freshness when files already match expected content', async () => {
    const folder = createWorkspaceFolder(projectPath, 'logicapp');
    const expectedConfig = {
      projectType: ProjectType.logicApp,
      projectPackageType: ProjectPackageType.Bundle,
      hasFuncBinaries: true,
      funcVersion: FuncVersion.v4,
      language: ProjectLanguage.JavaScript,
      logicAppName: folder.name,
    };

    vi.mocked(fse.readJson).mockImplementation(async (filePath) => {
      const fileName = String(filePath);
      if (fileName.endsWith(tasksFileName)) {
        return generateTasksJson(expectedConfig);
      }

      if (fileName.endsWith(launchFileName)) {
        return generateLaunchJson(expectedConfig);
      }

      if (fileName.endsWith(settingsFileName)) {
        return { ...generateSettingsJson(expectedConfig), 'custom.setting': true };
      }

      if (fileName.endsWith(extensionsFileName)) {
        return {
          recommendations: [...generateExtensionsJson().recommendations, 'custom.extension'],
          unwantedRecommendations: ['custom.unwanted-extension'],
        };
      }

      return {};
    });

    await ensureVSCodeFiles(context);

    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(writeFormattedJson).not.toHaveBeenCalled();
    expect(binariesExistSync).toHaveBeenCalledOnce();
  });

  it.each([
    [tasksFileName, { version: 'stale', tasks: [] }],
    [launchFileName, { version: 'stale', configurations: [] }],
    [settingsFileName, {}],
    [extensionsFileName, { recommendations: [] }],
  ])('rewrites only stale %s when drift is detected and the user confirms', async (staleFileName, staleContent) => {
    const folder = createWorkspaceFolder(projectPath, 'logicapp');
    const expectedConfig = {
      projectType: ProjectType.logicApp,
      projectPackageType: ProjectPackageType.Bundle,
      hasFuncBinaries: true,
      funcVersion: FuncVersion.v4,
      language: ProjectLanguage.JavaScript,
      logicAppName: folder.name,
    };
    vi.mocked(fse.readJson).mockImplementation(async (filePath) => {
      const fileName = String(filePath);
      if (fileName.endsWith(staleFileName)) {
        return staleContent;
      }

      if (fileName.endsWith(tasksFileName)) {
        return generateTasksJson(expectedConfig);
      }

      if (fileName.endsWith(launchFileName)) {
        return generateLaunchJson(expectedConfig);
      }

      if (fileName.endsWith(settingsFileName)) {
        return { ...generateSettingsJson(expectedConfig), 'custom.setting': true };
      }

      return { recommendations: [...generateExtensionsJson().recommendations, 'custom.extension'] };
    });
    showWarningMessage.mockResolvedValue(DialogResponses.yes);

    await ensureVSCodeFiles(context);

    expect(showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('logicapp'),
      {},
      DialogResponses.yes,
      DialogResponses.dontWarnAgain
    );
    expect(fse.ensureDir).toHaveBeenCalledWith(path.join(projectPath, vscodeFolderName));
    const expectedContent = {
      [tasksFileName]: generateTasksJson(expectedConfig),
      [launchFileName]: generateLaunchJson(expectedConfig),
      [settingsFileName]: generateSettingsJson(expectedConfig),
      [extensionsFileName]: generateExtensionsJson(),
    }[staleFileName];
    expect(writeFormattedJson).toHaveBeenCalledExactlyOnceWith(path.join(projectPath, vscodeFolderName, staleFileName), expectedContent);
  });

  it('rewrites only a malformed owned .vscode file', async () => {
    const folder = createWorkspaceFolder(projectPath, 'logicapp');
    const expectedConfig = {
      projectType: ProjectType.logicApp,
      projectPackageType: ProjectPackageType.Bundle,
      hasFuncBinaries: true,
      funcVersion: FuncVersion.v4,
      language: ProjectLanguage.JavaScript,
      logicAppName: folder.name,
    };
    vi.mocked(fse.readJson).mockImplementation(async (filePath) => {
      const fileName = String(filePath);
      if (fileName.endsWith(tasksFileName)) {
        return generateTasksJson(expectedConfig);
      }

      if (fileName.endsWith(launchFileName)) {
        throw new SyntaxError('malformed launch.json');
      }

      if (fileName.endsWith(settingsFileName)) {
        return { ...generateSettingsJson(expectedConfig), 'custom.setting': true };
      }

      return { recommendations: [...generateExtensionsJson().recommendations, 'custom.extension'] };
    });
    showWarningMessage.mockResolvedValue(DialogResponses.yes);

    await ensureVSCodeFiles(context);

    expect(writeFormattedJson).toHaveBeenCalledExactlyOnceWith(
      path.join(projectPath, vscodeFolderName, launchFileName),
      generateLaunchJson(expectedConfig)
    );
  });

  it('accepts persisted cold tasks after Func Core Tools are installed', async () => {
    const folder = createWorkspaceFolder(projectPath, 'logicapp');
    const currentConfig = {
      projectType: ProjectType.logicApp,
      projectPackageType: ProjectPackageType.Bundle,
      hasFuncBinaries: true,
      funcVersion: FuncVersion.v4,
      language: ProjectLanguage.JavaScript,
      logicAppName: folder.name,
    };
    vi.mocked(fse.readJson).mockImplementation(async (filePath) => {
      const fileName = String(filePath);
      if (fileName.endsWith(tasksFileName)) {
        return persistJson(generateTasksJson({ ...currentConfig, hasFuncBinaries: false }));
      }
      if (fileName.endsWith(launchFileName)) {
        return generateLaunchJson(currentConfig);
      }
      if (fileName.endsWith(settingsFileName)) {
        return generateSettingsJson(currentConfig);
      }
      return generateExtensionsJson();
    });

    await ensureVSCodeFiles(context);

    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(writeFormattedJson).not.toHaveBeenCalled();
  });

  it('accepts persisted warm tasks while Func Core Tools are not installed', async () => {
    const folder = createWorkspaceFolder(projectPath, 'logicapp');
    const currentConfig = {
      projectType: ProjectType.logicApp,
      projectPackageType: ProjectPackageType.Bundle,
      hasFuncBinaries: false,
      funcVersion: FuncVersion.v4,
      language: ProjectLanguage.JavaScript,
      logicAppName: folder.name,
    };
    vi.mocked(binariesExistSync).mockReturnValue(false);
    vi.mocked(fse.readJson).mockImplementation(async (filePath) => {
      const fileName = String(filePath);
      if (fileName.endsWith(tasksFileName)) {
        return persistJson(generateTasksJson({ ...currentConfig, hasFuncBinaries: true }));
      }
      if (fileName.endsWith(launchFileName)) {
        return generateLaunchJson(currentConfig);
      }
      if (fileName.endsWith(settingsFileName)) {
        return generateSettingsJson(currentConfig);
      }
      return generateExtensionsJson();
    });

    await ensureVSCodeFiles(context);

    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(writeFormattedJson).not.toHaveBeenCalled();
  });

  it('disables future freshness prompts when the user selects dont ask again', async () => {
    vi.mocked(fse.readJson).mockResolvedValue({ version: 'stale', tasks: [] });
    showWarningMessage.mockResolvedValue(DialogResponses.dontWarnAgain);

    await ensureVSCodeFiles(context);

    expect(updateGlobalSetting).toHaveBeenCalledWith(enableProjectConsistencyChecksSetting, false);
  });
});

function createWorkspaceFolder(fsPath: string, name: string): WorkspaceFolder {
  return {
    uri: { fsPath } as Uri,
    name,
    index: 0,
  };
}

function persistJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
