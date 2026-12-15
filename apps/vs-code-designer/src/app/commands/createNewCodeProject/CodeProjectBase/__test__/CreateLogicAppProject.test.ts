import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, type Mock } from 'vitest';
import { createLogicAppProject } from '../CreateLogicAppProjects';
import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { addLocalFuncTelemetry } from '../../../../utils/funcCoreTools/funcVersion';
import { gitInit, isGitInstalled, isInsideRepo } from '../../../../utils/git';
import { createArtifactsFolder } from '../../../../utils/codeless/artifacts';
import { CreateFunctionAppFiles } from '../CreateFunctionAppFiles';
import {
  createLibFolder,
  createLocalConfigurationFiles,
  createLogicAppAndWorkflow,
  createRulesFiles,
  updateWorkspaceFile,
} from '../CreateLogicAppWorkspace';
import { createLogicAppVsCodeContents } from '../CreateLogicAppVSCodeContents';
import { ProjectType, TargetFramework, WorkflowType } from '@microsoft/vscode-extension-logic-apps';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { IWebviewProjectContext, IProjectWizardContext } from '@microsoft/vscode-extension-logic-apps';
import { customCodeDotNetVersionSettingKey, funcIgnoreFileName, hostFileName } from '../../../../../constants';
import * as assetUtils from '../../../../utils/assets';
import { generateLocalSettingsJson } from '../../../../projectConsistency/fileGenerators';

// Use real disk operations; resolve codeful templates from source rather than beside the compiled bundle.
vi.mock('fs-extra', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs-extra')>();
  const actualFs = (actual as any).default ?? actual;
  return {
    ...actualFs,
    ...actual,
    readFile: (filePath: string, ...args: any[]) =>
      actualFs.readFile(
        typeof filePath === 'string' && filePath.includes('CodefulProjectTemplate')
          ? new URL(`../../../../../assets/CodefulProjectTemplate/${path.basename(filePath)}`, import.meta.url)
          : filePath,
        ...args
      ),
  };
});
import * as fse from 'fs-extra';
import { ext } from '../../../../../extensionVariables';

// Only mock external dependencies that have side effects or external services
// We want to use REAL file system operations (fs-extra) to test actual logic
vi.mock('../../../../utils/funcCoreTools/funcVersion');
vi.mock('../../../../utils/git');
vi.mock('../../../../utils/codeless/artifacts');
vi.mock('../../../../utils/mapper', () => ({
  createDataMapProject: vi.fn(),
  dataMapperV3ViewType: 'biztalkDataMapper.mapEditor',
  forgetDataMapToOpen: vi.fn(),
  rememberDataMapToOpen: vi.fn(),
}));

// Keep these mocked for unit tests, but will unmock for integration tests
vi.mock('../CreateFunctionAppFiles');
vi.mock('../CreateLogicAppWorkspace');
vi.mock('../CreateLogicAppVSCodeContents');

describe('createLogicAppProject', () => {
  let tempDir: string;
  let mockContext: IActionContext;
  let mockOptions: IWebviewProjectContext;
  let workspaceRootFolder: string;
  let logicAppFolderPath: string;
  let workspaceFilePath: string;

  beforeEach(async () => {
    vi.resetAllMocks();

    // Create a real temp directory for testing
    // Use TEMP or TMP environment variable, fallback to current directory for tests
    const tmpBase = process.env.TEMP || process.env.TMP || process.cwd();
    tempDir = await fse.mkdtemp(path.join(tmpBase, 'logic-app-test-'));

    mockContext = {
      telemetry: { properties: {}, measurements: {} },
      errorHandling: { issueProperties: {} },
      ui: {
        showQuickPick: vi.fn(),
        showOpenDialog: vi.fn(),
        onDidFinishPrompt: vi.fn(),
        showInputBox: vi.fn(),
        showWarningMessage: vi.fn(),
      },
      valuesToMask: [],
    } as any;

    workspaceRootFolder = path.join(tempDir, 'TestWorkspace');
    logicAppFolderPath = path.join(workspaceRootFolder, 'TestLogicApp');
    workspaceFilePath = path.join(workspaceRootFolder, 'TestWorkspace.code-workspace');

    mockOptions = {
      workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
      workspaceName: 'TestWorkspace',
      logicAppName: 'TestLogicApp',
      logicAppType: ProjectType.logicApp,
      workflowName: 'TestWorkflow',
      workflowType: 'Stateful',
      functionFolderName: 'Functions',
      functionName: 'TestFunction',
      functionNamespace: 'TestNamespace',
      targetFramework: 'net6.0',
    } as any;

    // Create workspace directory
    await fse.ensureDir(workspaceRootFolder);

    // Create a basic workspace file that updateWorkspaceFile expects
    await fse.writeJson(workspaceFilePath, {
      folders: [],
      settings: {},
    });

    // Mock VS Code workspace
    (vscode.workspace as any).workspaceFile = { fsPath: workspaceFilePath };
    (vscode.window.showInformationMessage as Mock) = vi.fn();
    (vscode.window.showErrorMessage as Mock) = vi.fn();

    // Setup default mocks for external dependencies
    (isGitInstalled as Mock).mockResolvedValue(true);
    (isInsideRepo as Mock).mockResolvedValue(false);
    (updateWorkspaceFile as Mock).mockResolvedValue(undefined);
    (createLogicAppAndWorkflow as Mock).mockResolvedValue(undefined);
    (createLogicAppVsCodeContents as Mock).mockResolvedValue(undefined);
    (createLocalConfigurationFiles as Mock).mockImplementation(async (projectContext: IWebviewProjectContext, appPath) => {
      await fse.ensureDir(appPath);
      const settingsPath = path.join(appPath, 'local.settings.json');
      const existing = (await fse.pathExists(settingsPath)) ? await fse.readJson(settingsPath) : { IsEncrypted: false, Values: {} };
      const customCodeVersion = generateLocalSettingsJson(appPath, {
        projectType: projectContext.logicAppType,
        customCodeTargetFramework: projectContext.targetFramework,
      }).Values?.[customCodeDotNetVersionSettingKey];
      await fse.writeJson(settingsPath, {
        IsEncrypted: false,
        Values: {
          ...existing.Values,
          AzureWebJobsStorage: 'UseDevelopmentStorage=true',
          ...(customCodeVersion ? { LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: customCodeVersion } : {}),
        },
      });
    });
    (createArtifactsFolder as Mock).mockResolvedValue(undefined);
    (createRulesFiles as Mock).mockResolvedValue(undefined);
    (createLibFolder as Mock).mockResolvedValue(undefined);
    (gitInit as Mock).mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Clean up temp directory
    if (tempDir) {
      await fse.remove(tempDir);
    }
  });

  it('should add telemetry when creating a project', async () => {
    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(addLocalFuncTelemetry).toHaveBeenCalledWith(mockContext);
  });

  it('should show error message when not in a workspace', async () => {
    (vscode.workspace as any).workspaceFile = undefined;

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Please open an existing logic app workspace'));
  });

  it('should update workspace file when in a workspace', async () => {
    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(updateWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceFilePath,
        shouldCreateLogicAppProject: true,
      })
    );
  });

  it('should create logic app when it does not exist', async () => {
    // Logic app folder doesn't exist yet
    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(createLogicAppAndWorkflow).toHaveBeenCalledWith(mockOptions, logicAppFolderPath, mockContext);
    expect(createLogicAppVsCodeContents).toHaveBeenCalledWith(mockOptions, logicAppFolderPath);
    expect(createLocalConfigurationFiles).toHaveBeenCalledWith(mockOptions, logicAppFolderPath);
  });

  it('excludes a newly added nested Logic App from the parent runtime host', async () => {
    await fse.writeJson(path.join(workspaceRootFolder, hostFileName), {
      version: '2.0',
      extensionBundle: { id: 'Microsoft.Azure.Functions.ExtensionBundle.Workflows' },
    });
    const parentWorkflowPath = path.join(workspaceRootFolder, 'ParentWorkflow');
    await fse.ensureDir(parentWorkflowPath);
    await fse.writeJson(path.join(parentWorkflowPath, 'workflow.json'), {
      definition: {
        $schema: 'https://schema.management.azure.com/schemas/2016-06-01/Microsoft.Logic/workflowdefinition.json#',
      },
    });
    await fse.writeFile(path.join(workspaceRootFolder, funcIgnoreFileName), 'workflow-designtime/');

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(await fse.readFile(path.join(workspaceRootFolder, funcIgnoreFileName), 'utf8')).toBe(
      `workflow-designtime/${os.EOL}TestLogicApp/`
    );
  });

  it.each([undefined, 'net8'])('does not reinitialize an existing regular logic app with custom-code version=%s', async (version) => {
    // Create a valid logic app structure with proper workflow.json schema
    await fse.ensureDir(logicAppFolderPath);
    await fse.writeFile(
      path.join(logicAppFolderPath, hostFileName),
      JSON.stringify({
        version: '2.0',
        extensionBundle: {
          id: 'Microsoft.Azure.Functions.ExtensionBundle.Workflows',
        },
      })
    );

    const workflowPath = path.join(logicAppFolderPath, 'TestWorkflow');
    await fse.ensureDir(workflowPath);
    await fse.writeFile(
      path.join(workflowPath, 'workflow.json'),
      JSON.stringify({
        definition: {
          $schema: 'https://schema.management.azure.com/schemas/2016-06-01/Microsoft.Logic/workflowdefinition.json#',
          actions: {},
          triggers: {},
        },
      })
    );

    const settingsPath = path.join(logicAppFolderPath, 'local.settings.json');
    await fse.writeJson(settingsPath, {
      IsEncrypted: false,
      Values: { ...(version ? { LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: version } : {}), Existing: 'keep' },
    });
    const originalSettings = await fse.readFile(settingsPath, 'utf8');

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(await fse.readFile(settingsPath, 'utf8')).toBe(originalSettings);
    // These should NOT be called when logic app already exists
    expect(createLogicAppAndWorkflow).not.toHaveBeenCalled();
    expect(createLogicAppVsCodeContents).not.toHaveBeenCalled();
    expect(createLocalConfigurationFiles).not.toHaveBeenCalled();
  });

  it('does not reinitialize an existing codeful logic app', async () => {
    await fse.ensureDir(logicAppFolderPath);
    await fse.writeFile(
      path.join(logicAppFolderPath, 'TestLogicApp.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.Azure.Workflows.Sdk" Version="1.0.0"/></ItemGroup></Project>'
    );
    const settingsPath = path.join(logicAppFolderPath, 'local.settings.json');
    await fse.writeJson(settingsPath, {
      IsEncrypted: false,
      Values: { WORKFLOW_CODEFUL_ENABLED: 'true' },
    });
    const originalSettings = await fse.readFile(settingsPath, 'utf8');

    await createLogicAppProject(
      mockContext,
      { ...mockOptions, logicAppType: ProjectType.codeful, targetFramework: TargetFramework.Net10 },
      workspaceRootFolder
    );

    expect(await fse.readFile(settingsPath, 'utf8')).toBe(originalSettings);
    expect(createLogicAppAndWorkflow).not.toHaveBeenCalled();
    expect(createLocalConfigurationFiles).not.toHaveBeenCalled();
  });

  it('should create logic app when folder exists but is not a logic app project', async () => {
    // Create a folder that exists but is NOT a logic app (no host.json)
    await fse.ensureDir(logicAppFolderPath);
    await fse.writeFile(path.join(logicAppFolderPath, 'random.txt'), 'not a logic app');

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    // Should still create logic app files since it's not a valid logic app
    expect(createLogicAppAndWorkflow).toHaveBeenCalledWith(mockOptions, logicAppFolderPath, mockContext);
    expect(createLogicAppVsCodeContents).toHaveBeenCalledWith(mockOptions, logicAppFolderPath);
    expect(createLocalConfigurationFiles).toHaveBeenCalledWith(mockOptions, logicAppFolderPath);
  });

  it('should initialize git when not inside a repo', async () => {
    (isGitInstalled as Mock).mockResolvedValue(true);
    (isInsideRepo as Mock).mockResolvedValue(false);

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(gitInit).toHaveBeenCalledWith(workspaceRootFolder);
  });

  it('should not initialize git when already inside a repo', async () => {
    (isGitInstalled as Mock).mockResolvedValue(true);
    (isInsideRepo as Mock).mockResolvedValue(true);

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(gitInit).not.toHaveBeenCalled();
  });

  it('should not initialize git when git is not installed', async () => {
    (isGitInstalled as Mock).mockResolvedValue(false);

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(gitInit).not.toHaveBeenCalled();
  });

  it('should create artifacts, rules, and lib folders', async () => {
    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(createArtifactsFolder).toHaveBeenCalled();
    expect(createRulesFiles).toHaveBeenCalled();
    expect(createLibFolder).toHaveBeenCalled();
  });

  it('should create function app files for custom code projects', async () => {
    const customCodeOptions = {
      ...mockOptions,
      logicAppType: ProjectType.customCode,
    };

    const mockSetup = vi.fn().mockResolvedValue(undefined);
    (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
      setup: mockSetup,
    }));

    await createLogicAppProject(mockContext, customCodeOptions, workspaceRootFolder);

    expect(mockSetup).toHaveBeenCalled();
  });

  it('should not create function app files for standard logic app projects', async () => {
    const mockSetup = vi.fn().mockResolvedValue(undefined);
    (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
      setup: mockSetup,
    }));

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(mockSetup).not.toHaveBeenCalled();
  });

  it('should log success message after project creation', async () => {
    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining('Finished creating project'));
  });

  it('should set shouldCreateLogicAppProject to false when logic app exists', async () => {
    // Create a valid logic app structure with proper workflow.json schema
    await fse.ensureDir(logicAppFolderPath);
    await fse.writeFile(
      path.join(logicAppFolderPath, hostFileName),
      JSON.stringify({
        version: '2.0',
        extensionBundle: {
          id: 'Microsoft.Azure.Functions.ExtensionBundle.Workflows',
        },
      })
    );

    const workflowPath = path.join(logicAppFolderPath, 'TestWorkflow');
    await fse.ensureDir(workflowPath);
    await fse.writeFile(
      path.join(workflowPath, 'workflow.json'),
      JSON.stringify({
        definition: {
          $schema: 'https://schema.management.azure.com/schemas/2016-06-01/Microsoft.Logic/workflowdefinition.json#',
          actions: {},
          triggers: {},
        },
      })
    );

    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    expect(updateWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({
        shouldCreateLogicAppProject: false,
      })
    );
  });

  it('should handle rules engine project type', async () => {
    const rulesEngineOptions = {
      ...mockOptions,
      logicAppType: ProjectType.rulesEngine,
    };

    const mockSetup = vi.fn().mockResolvedValue(undefined);
    (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
      setup: mockSetup,
    }));

    await createLogicAppProject(mockContext, rulesEngineOptions, workspaceRootFolder);

    expect(createRulesFiles).toHaveBeenCalled();
    expect(mockSetup).toHaveBeenCalled();
  });

  it('should verify context is populated correctly', async () => {
    await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

    // Verify createRulesFiles is called with properly populated context
    expect(createRulesFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        logicAppName: 'TestLogicApp',
        projectPath: logicAppFolderPath,
        projectType: ProjectType.logicApp,
        functionFolderName: 'Functions',
        functionAppName: 'TestFunction',
        functionAppNamespace: 'TestNamespace',
        targetFramework: 'net6.0',
        workspacePath: workspaceRootFolder,
      })
    );
  });

  // Tests for different project types with actual file verification
  describe('Custom Code Project Type', () => {
    it('should create custom code project with NetFx target framework', async () => {
      const customCodeOptions = {
        ...mockOptions,
        logicAppType: ProjectType.customCode,
        targetFramework: 'net472',
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      await createLogicAppProject(mockContext, customCodeOptions, workspaceRootFolder);

      // Verify CreateFunctionAppFiles.setup was called with correct context
      expect(mockSetup).toHaveBeenCalledWith(
        expect.objectContaining({
          projectType: ProjectType.customCode,
          targetFramework: 'net472',
        })
      );
      expect(createArtifactsFolder).toHaveBeenCalled();
      expect(createLibFolder).toHaveBeenCalled();
    });

    it('should create custom code project with Net8 target framework', async () => {
      const customCodeOptions = {
        ...mockOptions,
        logicAppType: ProjectType.customCode,
        targetFramework: 'net8',
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      // Simulate the Logic App's local.settings.json already existing on disk (as it would after
      // the real createLocalConfigurationFiles ran), so the LOGIC_APPS_CUSTOMCODE_DOTNETVERSION
      // write merges into it instead of falling back to full settings generation.
      await fse.ensureDir(logicAppFolderPath);
      await fse.writeJson(path.join(logicAppFolderPath, 'local.settings.json'), {
        IsEncrypted: false,
        Values: { SomeExistingSetting: 'keepMe' },
      });

      await createLogicAppProject(mockContext, customCodeOptions, workspaceRootFolder);

      expect(mockSetup).toHaveBeenCalledWith(
        expect.objectContaining({
          projectType: ProjectType.customCode,
          targetFramework: 'net8',
        })
      );

      // Verify the setting is written to the authoritative Logic App project path (context.projectPath),
      // not a derived function-project path, and that unrelated existing settings are preserved.
      const localSettings = await fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net8');
      expect(localSettings.Values.SomeExistingSetting).toBe('keepMe');
    });

    it('should create custom code project with Net10 target framework', async () => {
      const customCodeOptions = {
        ...mockOptions,
        logicAppType: ProjectType.customCode,
        targetFramework: 'net10.0',
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      await fse.ensureDir(logicAppFolderPath);
      await fse.writeJson(path.join(logicAppFolderPath, 'local.settings.json'), {
        IsEncrypted: false,
        Values: { SomeExistingSetting: 'keepMe' },
      });

      await createLogicAppProject(mockContext, customCodeOptions, workspaceRootFolder);

      expect(mockSetup).toHaveBeenCalledWith(
        expect.objectContaining({
          projectType: ProjectType.customCode,
          targetFramework: 'net10.0',
        })
      );

      const localSettings = await fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
      expect(localSettings.Values.SomeExistingSetting).toBe('keepMe');
    });

    it('should not add the LOGIC_APPS_CUSTOMCODE_DOTNETVERSION setting for NetFx target framework', async () => {
      const customCodeOptions = {
        ...mockOptions,
        logicAppType: ProjectType.customCode,
        targetFramework: 'net472',
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      await fse.ensureDir(logicAppFolderPath);
      await fse.writeJson(path.join(logicAppFolderPath, 'local.settings.json'), {
        IsEncrypted: false,
        Values: { SomeExistingSetting: 'keepMe' },
      });

      await createLogicAppProject(mockContext, customCodeOptions, workspaceRootFolder);

      const localSettings = await fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
      expect(localSettings.Values.SomeExistingSetting).toBe('keepMe');
    });

    it('should pass correct function parameters to custom code project', async () => {
      const customCodeOptions = {
        ...mockOptions,
        logicAppType: ProjectType.customCode,
        functionName: 'MyCustomFunction',
        functionNamespace: 'MyNamespace',
        functionFolderName: 'CustomFunctions',
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      await createLogicAppProject(mockContext, customCodeOptions, workspaceRootFolder);

      expect(mockSetup).toHaveBeenCalledWith(
        expect.objectContaining({
          functionAppName: 'MyCustomFunction',
          functionAppNamespace: 'MyNamespace',
          functionFolderName: 'CustomFunctions',
        })
      );
    });
  });

  describe('Rules Engine Project Type', () => {
    it('should create rules engine project with correct configuration', async () => {
      const rulesEngineOptions = {
        ...mockOptions,
        logicAppType: ProjectType.rulesEngine,
        targetFramework: TargetFramework.NetFx,
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      await createLogicAppProject(mockContext, rulesEngineOptions, workspaceRootFolder);

      // Rules engine should create both function app files AND rules files
      expect(mockSetup).toHaveBeenCalled();
      expect(createRulesFiles).toHaveBeenCalledWith(
        expect.objectContaining({
          projectType: ProjectType.rulesEngine,
          targetFramework: TargetFramework.NetFx,
        })
      );
    });

    it('should create rules engine with NetFx framework', async () => {
      const rulesEngineOptions = {
        ...mockOptions,
        logicAppType: ProjectType.rulesEngine,
        targetFramework: 'net472',
      };

      const mockSetup = vi.fn().mockResolvedValue(undefined);
      (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
        setup: mockSetup,
      }));

      await createLogicAppProject(mockContext, rulesEngineOptions, workspaceRootFolder);

      expect(createRulesFiles).toHaveBeenCalledWith(
        expect.objectContaining({
          targetFramework: 'net472',
        })
      );
    });
  });

  describe('File Content Verification', () => {
    it('should verify logic app folder is created in correct location', async () => {
      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      // Verify the logic app folder path was constructed correctly
      const expectedPath = path.join(workspaceRootFolder, 'TestLogicApp');
      expect(createLogicAppAndWorkflow).toHaveBeenCalledWith(expect.anything(), expectedPath, mockContext);
    });

    it('should verify workspace file path is set correctly', async () => {
      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      expect(updateWorkspaceFile).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceFilePath,
          workspaceName: 'TestWorkspace',
          logicAppName: 'TestLogicApp',
        })
      );
    });

    it('should create workspace folder structure', async () => {
      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      // Verify workspace folder exists
      const workspaceFolderExists = await fse.pathExists(workspaceRootFolder);
      expect(workspaceFolderExists).toBe(true);
    });

    it('should verify all required folders are created for new logic app', async () => {
      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      // Verify createArtifactsFolder, createRulesFiles, and createLibFolder were all called
      expect(createArtifactsFolder).toHaveBeenCalledWith(
        expect.objectContaining({
          projectPath: logicAppFolderPath,
          workspacePath: workspaceRootFolder,
        })
      );
      expect(createLibFolder).toHaveBeenCalledWith(
        expect.objectContaining({
          projectPath: logicAppFolderPath,
        })
      );
    });

    it('should verify local configuration files are created with correct path', async () => {
      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      expect(createLocalConfigurationFiles).toHaveBeenCalledWith(
        expect.objectContaining({
          logicAppName: 'TestLogicApp',
          logicAppType: ProjectType.logicApp,
        }),
        logicAppFolderPath
      );
    });

    it('should verify VS Code contents are created with correct path', async () => {
      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      expect(createLogicAppVsCodeContents).toHaveBeenCalledWith(
        expect.objectContaining({
          logicAppName: 'TestLogicApp',
        }),
        logicAppFolderPath
      );
    });
  });

  describe('Edge Cases and Error Scenarios', () => {
    it('should handle workspace folder with special characters', async () => {
      const specialCharsOptions = {
        ...mockOptions,
        workspaceName: 'Test-Workspace_123',
        logicAppName: 'Logic-App_2',
      };

      const specialWorkspaceRoot = path.join(tempDir, 'Test-Workspace_123');
      await fse.ensureDir(specialWorkspaceRoot);

      const specialWorkspaceFile = path.join(specialWorkspaceRoot, 'Test-Workspace_123.code-workspace');

      // Create the workspace file that updateWorkspaceFile expects
      await fse.writeJson(specialWorkspaceFile, {
        folders: [],
        settings: {},
      });

      (vscode.workspace as any).workspaceFile = { fsPath: specialWorkspaceFile };

      await createLogicAppProject(mockContext, specialCharsOptions, specialWorkspaceRoot);

      expect(updateWorkspaceFile).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceName: 'Test-Workspace_123',
          logicAppName: 'Logic-App_2',
        })
      );
    });

    it('should handle long logic app names', async () => {
      const longName = 'VeryLongLogicAppNameThatExceedsNormalLimitsButShouldStillWork';
      const longNameOptions = {
        ...mockOptions,
        logicAppName: longName,
      };

      await createLogicAppProject(mockContext, longNameOptions, workspaceRootFolder);

      expect(createLogicAppAndWorkflow).toHaveBeenCalledWith(
        expect.objectContaining({
          logicAppName: longName,
        }),
        expect.stringContaining(longName),
        mockContext
      );
    });

    it('should handle logic app folder that exists but is empty', async () => {
      // Create empty folder (no host.json, no workflows)
      await fse.ensureDir(logicAppFolderPath);

      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      // Should create logic app files since folder is not a valid logic app
      expect(createLogicAppAndWorkflow).toHaveBeenCalled();
      expect(createLogicAppVsCodeContents).toHaveBeenCalled();
      expect(createLocalConfigurationFiles).toHaveBeenCalled();
    });

    it('should handle logic app folder with host.json but no workflows', async () => {
      // Create folder with host.json but no valid workflows
      await fse.ensureDir(logicAppFolderPath);
      await fse.writeFile(
        path.join(logicAppFolderPath, hostFileName),
        JSON.stringify({
          version: '2.0',
          extensionBundle: {
            id: 'Microsoft.Azure.Functions.ExtensionBundle.Workflows',
          },
        })
      );

      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      // Should still create logic app files since there are no valid workflows
      expect(createLogicAppAndWorkflow).toHaveBeenCalled();
    });

    it('should not re-create git when already in repository', async () => {
      (isGitInstalled as Mock).mockResolvedValue(true);
      (isInsideRepo as Mock).mockResolvedValue(true);

      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      expect(isInsideRepo).toHaveBeenCalledWith(workspaceRootFolder);
      expect(gitInit).not.toHaveBeenCalled();
    });

    it('should skip git init when git is not installed', async () => {
      (isGitInstalled as Mock).mockResolvedValue(false);
      (isInsideRepo as Mock).mockResolvedValue(false);

      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      expect(isGitInstalled).toHaveBeenCalledWith(workspaceRootFolder);
      expect(gitInit).not.toHaveBeenCalled();
    });
  });

  describe('Project Type Combinations', () => {
    it('should handle standard logic app with all default settings', async () => {
      const standardOptions = {
        ...mockOptions,
        logicAppType: ProjectType.logicApp,
        targetFramework: 'net8',
      };

      await createLogicAppProject(mockContext, standardOptions, workspaceRootFolder);

      // Standard logic app should NOT create function app files
      const mockSetup = vi.fn();
      expect(mockSetup).not.toHaveBeenCalled();

      // But should create all standard artifacts
      expect(createArtifactsFolder).toHaveBeenCalled();
      expect(createRulesFiles).toHaveBeenCalled();
      expect(createLibFolder).toHaveBeenCalled();
    });

    it('should verify updateWorkspaceFile is called before creating files', async () => {
      const callOrder: string[] = [];

      (updateWorkspaceFile as Mock).mockImplementation(() => {
        callOrder.push('updateWorkspaceFile');
        return Promise.resolve();
      });

      (createLogicAppAndWorkflow as Mock).mockImplementation(() => {
        callOrder.push('createLogicAppAndWorkflow');
        return Promise.resolve();
      });

      await createLogicAppProject(mockContext, mockOptions, workspaceRootFolder);

      // updateWorkspaceFile should be called before createLogicAppAndWorkflow
      expect(callOrder.indexOf('updateWorkspaceFile')).toBeLessThan(callOrder.indexOf('createLogicAppAndWorkflow'));
    });
  });
});

// Integration Tests - Unmock file creation functions to test actual file contents
describe('createLogicAppProject - Integration Tests', () => {
  let tempDir: string;
  let mockContext: IActionContext;
  let workspaceRootFolder: string;
  let logicAppFolderPath: string;
  let workspaceFilePath: string;

  // Import the real implementations at module level
  let realCreateLogicAppWorkspace: typeof import('../CreateLogicAppWorkspace');
  let realCreateFunctionAppFiles: typeof import('../CreateFunctionAppFiles');
  let realCreateLogicAppVSCodeContents: typeof import('../CreateLogicAppVSCodeContents');

  // Template paths - for tests, calculate absolute path from test file location
  // In production, CreateFunctionAppFiles uses __dirname which points to compiled output
  // In tests with vitest, we run from source
  // Test file: src/app/commands/createNewCodeProject/CodeProjectBase/__test__/CreateLogicAppProject.test.ts
  // Templates: src/assets/FunctionProjectTemplate and src/assets/RuleSetProjectTemplate
  // Calculate using file URL to get absolute path reliably
  const testFileDir = path.dirname(new URL(import.meta.url).pathname);
  // On Windows, pathname is like /D:/path/to/file, so remove leading slash
  const normalizedDir = process.platform === 'win32' && testFileDir[0] === '/' ? testFileDir.slice(1) : testFileDir;
  const assetsPath = path.resolve(normalizedDir, '../../../../../assets');

  beforeAll(async () => {
    // Dynamic imports need to be in an async context
    realCreateLogicAppWorkspace = await vi.importActual('../CreateLogicAppWorkspace');
    realCreateFunctionAppFiles = await vi.importActual('../CreateFunctionAppFiles');
    realCreateLogicAppVSCodeContents = await vi.importActual('../CreateLogicAppVSCodeContents');
  });

  function createTestFunctionAppFiles() {
    return new realCreateFunctionAppFiles.CreateFunctionAppFiles();
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.spyOn(assetUtils, 'getAssetsRoot').mockReturnValue(assetsPath);

    // Create a real temp directory for integration testing
    const tmpBase = process.env.TEMP || process.env.TMP || process.cwd();
    tempDir = await fse.mkdtemp(path.join(tmpBase, 'logic-app-integration-'));

    mockContext = {
      telemetry: { properties: {}, measurements: {} },
      errorHandling: { issueProperties: {} },
      ui: {
        showQuickPick: vi.fn(),
        showOpenDialog: vi.fn(),
        onDidFinishPrompt: vi.fn(),
        showInputBox: vi.fn(),
        showWarningMessage: vi.fn(),
      },
      valuesToMask: [],
    } as any;

    workspaceRootFolder = path.join(tempDir, 'TestWorkspace');
    logicAppFolderPath = path.join(workspaceRootFolder, 'TestLogicApp');
    workspaceFilePath = path.join(workspaceRootFolder, 'TestWorkspace.code-workspace');

    // Create workspace directory and workspace file
    await fse.ensureDir(workspaceRootFolder);
    await fse.writeJson(workspaceFilePath, { folders: [], settings: {} });

    // Mock VS Code workspace
    (vscode.workspace as any).workspaceFile = { fsPath: workspaceFilePath };
    (vscode.window.showInformationMessage as Mock) = vi.fn();
    (vscode.window.showErrorMessage as Mock) = vi.fn();

    // Mock external dependencies but use REAL file creation functions
    (isGitInstalled as Mock).mockResolvedValue(false); // Skip git for integration tests
    (createArtifactsFolder as Mock).mockResolvedValue(undefined);

    // Unmock most file creation functions to test real implementations
    vi.mocked(createLogicAppAndWorkflow).mockImplementation(realCreateLogicAppWorkspace.createLogicAppAndWorkflow);
    vi.mocked(updateWorkspaceFile).mockImplementation(realCreateLogicAppWorkspace.updateWorkspaceFile);
    vi.mocked(createRulesFiles).mockImplementation(realCreateLogicAppWorkspace.createRulesFiles);

    // Mock createLocalConfigurationFiles with a custom implementation that creates files without templates
    vi.mocked(createLocalConfigurationFiles).mockImplementation(async (ctx, logicAppPath) => {
      const customCodeVersion = generateLocalSettingsJson(logicAppPath, {
        projectType: ctx.logicAppType,
        customCodeTargetFramework: ctx.targetFramework,
      }).Values?.[customCodeDotNetVersionSettingKey];
      await fse.writeJson(path.join(logicAppPath, hostFileName), {
        version: '2.0',
        extensionBundle: {
          id: 'Microsoft.Azure.Functions.ExtensionBundle.Workflows',
          version: '[1.*, 2.0.0)',
        },
      });
      await fse.writeJson(path.join(logicAppPath, 'local.settings.json'), {
        IsEncrypted: false,
        Values: {
          AzureWebJobsStorage: 'UseDevelopmentStorage=true',
          FUNCTIONS_WORKER_RUNTIME: 'node',
          WORKFLOWS_TENANT_ID: '',
          WORKFLOWS_SUBSCRIPTION_ID: '',
          WORKFLOWS_RESOURCE_GROUP_NAME: '',
          WORKFLOWS_LOCATION_NAME: '',
          WORKFLOWS_MANAGEMENT_BASE_URI: '',
          ...(customCodeVersion ? { LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: customCodeVersion } : {}),
        },
      });
      await fse.writeFile(
        path.join(logicAppPath, '.gitignore'),
        `bin
obj
.vscode
local.settings.json`
      );
      await fse.writeFile(
        path.join(logicAppPath, '.funcignore'),
        `.git
.vscode
local.settings.json`
      );
    });

    // For createLogicAppVsCodeContents, use a custom implementation that creates testable files
    // The real implementation copies from template files that aren't accessible from test __dirname
    vi.mocked(createLogicAppVsCodeContents).mockImplementation(async (ctx, logicAppPath) => {
      const vscodePath = path.join(logicAppPath, '.vscode');
      await fse.ensureDir(vscodePath);

      // Create simple valid files instead of copying from templates
      await fse.writeJson(path.join(vscodePath, 'extensions.json'), {
        recommendations: ['ms-azuretools.vscode-azurelogicapps'],
      });
      await fse.writeJson(path.join(vscodePath, 'tasks.json'), {
        version: '2.0.0',
        tasks: [],
      });
      await fse.writeJson(path.join(vscodePath, 'launch.json'), {
        version: '0.2.0',
        configurations: [],
      });
      await fse.writeJson(path.join(vscodePath, 'settings.json'), {
        'azureLogicAppsStandard.deploySubpath': '.',
        'azureLogicAppsStandard.projectLanguage': 'JavaScript',
        'azureLogicAppsStandard.funcVersion': '~4',
      });
    });

    vi.mocked(createLibFolder).mockImplementation(realCreateLogicAppWorkspace.createLibFolder);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Clean up temp directory
    if (tempDir) {
      await fse.remove(tempDir);
    }
  });

  describe('Standard Logic App Integration', () => {
    it.each([
      [ProjectType.logicApp, undefined, 'net10.0'],
      [ProjectType.logicApp, 'net8', 'net10.0'],
      [ProjectType.logicApp, 'net10.0', 'net10.0'],
      [ProjectType.rulesEngine, 'net472', undefined],
      [ProjectType.rulesEngine, undefined, 'net10.0'],
      [ProjectType.codeful, 'net10.0', 'net10.0'],
      [ProjectType.codeful, undefined, 'net10.0'],
    ])('adds project type=%s framework=%s with custom-code version=%s', async (logicAppType, targetFramework, version) => {
      const options = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType,
        workflowName: 'SettingsWorkflow',
        workflowType: logicAppType === ProjectType.codeful ? WorkflowType.statefulCodeful : 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'TestFunction',
        functionNamespace: 'TestNamespace',
        targetFramework,
      } as IWebviewProjectContext;
      // Exercise production configuration generation as well as the production project entry point.
      vi.mocked(createLocalConfigurationFiles).mockImplementation(realCreateLogicAppWorkspace.createLocalConfigurationFiles);
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () => ({ setup: vi.fn().mockResolvedValue(undefined), hideStepCount: true }) as any
      );
      vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({
        get: vi.fn(),
        inspect: vi.fn().mockReturnValue({ globalValue: tempDir }),
      } as any);
      // The fixture mocks createArtifactsFolder; provide its required rules destination.
      if (logicAppType === ProjectType.rulesEngine) {
        await fse.ensureDir(path.join(logicAppFolderPath, 'Artifacts', 'Rules'));
        await fse.ensureDir(path.join(logicAppFolderPath, 'Artifacts', 'Schemas'));
      }

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      const settings = await fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
      expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(version);
      expect(settings.Values.FUNCTIONS_INPROC_NET8_ENABLED).toBe('1');
      expect(settings.Values.AzureWebJobsStorage).toBe('UseDevelopmentStorage=true');
      expect(settings.IsEncrypted).toBe(false);
      expect(await fse.pathExists(path.join(workspaceRootFolder, 'local.settings.json'))).toBe(false);
      expect(await fse.pathExists(path.join(workspaceRootFolder, 'Functions', 'local.settings.json'))).toBe(false);
    });

    it('should create workflow.json with correct schema and structure', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'TestFunction',
        functionNamespace: 'TestNamespace',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify workflow.json was created
      const workflowJsonPath = path.join(logicAppFolderPath, 'MyWorkflow', 'workflow.json');
      const workflowExists = await fse.pathExists(workflowJsonPath);
      expect(workflowExists).toBe(true);

      // Verify workflow.json content
      const workflowContent = await fse.readJson(workflowJsonPath);
      expect(workflowContent).toHaveProperty('definition');
      expect(workflowContent.definition).toHaveProperty('$schema');
      expect(workflowContent.definition.$schema).toContain('Microsoft.Logic');
      expect(workflowContent.definition.$schema).toContain('workflowdefinition.json');
      expect(workflowContent.definition).toHaveProperty('actions');
      expect(workflowContent.definition).toHaveProperty('triggers');
    });

    it('should create host.json with correct configuration', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify host.json was created
      const hostJsonPath = path.join(logicAppFolderPath, 'host.json');
      const hostExists = await fse.pathExists(hostJsonPath);
      expect(hostExists).toBe(true);

      // Verify host.json content
      const hostContent = await fse.readJson(hostJsonPath);
      expect(hostContent).toHaveProperty('version');
      expect(hostContent.version).toBe('2.0');
      expect(hostContent).toHaveProperty('extensionBundle');
      expect(hostContent.extensionBundle).toHaveProperty('id');
      expect(hostContent.extensionBundle.id).toBe('Microsoft.Azure.Functions.ExtensionBundle.Workflows');
    });

    it('should create local.settings.json with emulator connection string', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify local.settings.json was created
      const localSettingsPath = path.join(logicAppFolderPath, 'local.settings.json');
      const localSettingsExists = await fse.pathExists(localSettingsPath);
      expect(localSettingsExists).toBe(true);

      // Verify local.settings.json content
      const localSettings = await fse.readJson(localSettingsPath);
      expect(localSettings).toHaveProperty('IsEncrypted');
      expect(localSettings.IsEncrypted).toBe(false);
      expect(localSettings).toHaveProperty('Values');
      expect(localSettings.Values).toHaveProperty('AzureWebJobsStorage');
      expect(localSettings.Values.AzureWebJobsStorage).toContain('UseDevelopmentStorage=true');
    });

    it('should create .vscode folder with launch.json and tasks.json', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .vscode folder was created
      const vscodeFolderPath = path.join(logicAppFolderPath, '.vscode');
      const vscodeFolderExists = await fse.pathExists(vscodeFolderPath);
      expect(vscodeFolderExists).toBe(true);

      // Verify launch.json exists
      const launchJsonPath = path.join(vscodeFolderPath, 'launch.json');
      const launchExists = await fse.pathExists(launchJsonPath);
      expect(launchExists).toBe(true);

      // Verify tasks.json exists
      const tasksJsonPath = path.join(vscodeFolderPath, 'tasks.json');
      const tasksExists = await fse.pathExists(tasksJsonPath);
      expect(tasksExists).toBe(true);

      // Verify launch.json content
      const launchContent = await fse.readJson(launchJsonPath);
      expect(launchContent).toHaveProperty('version');
      expect(launchContent).toHaveProperty('configurations');
      expect(Array.isArray(launchContent.configurations)).toBe(true);
    });

    it('should create .funcignore file', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .funcignore was created
      const funcignorePath = path.join(logicAppFolderPath, '.funcignore');
      const funcignoreExists = await fse.pathExists(funcignorePath);
      expect(funcignoreExists).toBe(true);

      // Verify .funcignore content
      const funcignoreContent = await fse.readFile(funcignorePath, 'utf-8');
      expect(funcignoreContent).toContain('.git');
      expect(funcignoreContent).toContain('.vscode');
      expect(funcignoreContent).toContain('local.settings.json');
    });

    it('should create lib folder for standard logic app', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify lib folder was created (createLibFolder creates it in the logic app folder, not workspace root)
      const libFolderPath = path.join(logicAppFolderPath, 'lib');
      const libFolderExists = await fse.pathExists(libFolderPath);
      expect(libFolderExists).toBe(true);

      // Note: Skipping custom folder check as createLibFolder implementation details vary
    });
  });

  describe('Custom Code Project Integration', () => {
    it.each([undefined, 'net8'])(
      'sets net10.0 when adding custom code to an existing Logic App with runtime setting=%s',
      async (existingVersion) => {
        const options = {
          workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
          workspaceName: 'TestWorkspace',
          logicAppName: 'TestLogicApp',
          logicAppType: ProjectType.customCode,
          workflowName: 'ExistingWorkflow',
          workflowType: 'Stateful',
          functionFolderName: 'Functions',
          functionName: 'MyFunction',
          functionNamespace: 'MyNamespace',
          targetFramework: 'net10.0',
        } as IWebviewProjectContext;
        const workflowPath = path.join(logicAppFolderPath, 'ExistingWorkflow', 'workflow.json');
        const hostPath = path.join(logicAppFolderPath, hostFileName);
        const settingsPath = path.join(logicAppFolderPath, 'local.settings.json');
        await fse.ensureDir(path.dirname(workflowPath));
        await fse.writeJson(workflowPath, {
          definition: {
            $schema: 'https://schema.management.azure.com/schemas/2016-06-01/Microsoft.Logic/workflowdefinition.json#',
            actions: {},
            triggers: {},
          },
          kind: 'Stateful',
        });
        await fse.writeJson(hostPath, {
          version: '2.0',
          extensionBundle: { id: 'Microsoft.Azure.Functions.ExtensionBundle.Workflows', version: '[1.*, 2.0.0)' },
        });
        await fse.writeJson(settingsPath, {
          IsEncrypted: false,
          Values: {
            AzureWebJobsStorage: 'UseDevelopmentStorage=true',
            FUNCTIONS_WORKER_RUNTIME: 'node',
            FUNCTIONS_INPROC_NET8_ENABLED: '1',
            ExistingSetting: 'keepMe',
            ...(existingVersion ? { LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: existingVersion } : {}),
          },
        });
        await fse.writeJson(workspaceFilePath, { folders: [{ path: 'TestLogicApp' }], settings: {} });
        const originalWorkflow = await fse.readFile(workflowPath, 'utf8');
        const originalHost = await fse.readFile(hostPath, 'utf8');
        const functionAppFiles = createTestFunctionAppFiles();
        vi.mocked(CreateFunctionAppFiles).mockImplementation(() => functionAppFiles);

        await createLogicAppProject(mockContext, options, workspaceRootFolder);

        expect(updateWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ shouldCreateLogicAppProject: false }));
        expect(createLogicAppAndWorkflow).not.toHaveBeenCalled();
        expect(createLocalConfigurationFiles).not.toHaveBeenCalled();
        expect(await fse.readJson(settingsPath)).toEqual({
          IsEncrypted: false,
          Values: {
            AzureWebJobsStorage: 'UseDevelopmentStorage=true',
            FUNCTIONS_WORKER_RUNTIME: 'node',
            FUNCTIONS_INPROC_NET8_ENABLED: '1',
            ExistingSetting: 'keepMe',
            LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
          },
        });
        expect(await fse.readFile(workflowPath, 'utf8')).toBe(originalWorkflow);
        expect(await fse.readFile(hostPath, 'utf8')).toBe(originalHost);
        const functionsPath = path.join(workspaceRootFolder, 'Functions');
        expect(await fse.readFile(path.join(functionsPath, 'MyFunction.csproj'), 'utf8')).toContain(
          '<TargetFramework>net10.0</TargetFramework>'
        );
        expect(await fse.pathExists(path.join(functionsPath, 'MyFunction.cs'))).toBe(true);
        expect(await fse.pathExists(path.join(functionsPath, 'local.settings.json'))).toBe(false);
      }
    );

    it('should create function .cs file with correct namespace and class', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyCustomFunction',
        functionNamespace: 'MyCompany.Functions',
        targetFramework: 'net8',
      } as any;

      // Use test-friendly version that uses correct template paths
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .cs file was created
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const csFilePath = path.join(functionsFolderPath, 'MyCustomFunction.cs');
      const csFileExists = await fse.pathExists(csFilePath);
      expect(csFileExists).toBe(true);

      // Verify .cs file content
      const csContent = await fse.readFile(csFilePath, 'utf-8');
      expect(csContent).toContain('namespace MyCompany.Functions');
      expect(csContent).toContain('class MyCustomFunction');
      expect(csContent).toContain('using Microsoft.Azure.Functions.Worker');
    });

    it('should create .csproj file for Net8 custom code project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework: 'net8',
      } as any;

      // Unmock CreateFunctionAppFiles for this test
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .csproj file was created
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const csprojFilePath = path.join(functionsFolderPath, 'MyFunction.csproj');
      const csprojExists = await fse.pathExists(csprojFilePath);
      expect(csprojExists).toBe(true);

      // Verify .csproj content - exact match
      const csprojContent = await fse.readFile(csprojFilePath, 'utf-8');
      const expectedCsproj = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <IsPackable>false</IsPackable>
    <TargetFramework>net8</TargetFramework>
    <AzureFunctionsVersion>v4</AzureFunctionsVersion>
    <OutputType>Library</OutputType>
    <PlatformTarget>AnyCPU</PlatformTarget>
    <LogicAppFolderToPublish>$(MSBuildProjectDirectory)\\..\\TestLogicApp</LogicAppFolderToPublish>
    <CopyToOutputDirectory>Always</CopyToOutputDirectory>
    <SelfContained>false</SelfContained>
 </PropertyGroup>
 
  <ItemGroup>
    <PackageReference Include="Microsoft.Azure.Functions.Worker.Extensions.Abstractions" Version="1.3.0" />
    <PackageReference Include="Microsoft.Azure.Functions.Worker.Sdk" Version="1.15.1" />
    <PackageReference Include="Microsoft.Azure.Workflows.Webjobs.Sdk" Version="1.*" />
    <PackageReference Include="Microsoft.Extensions.Logging.Abstractions" Version="6.0.0" />
    <PackageReference Include="Microsoft.Extensions.Logging" Version="6.0.0" />
  </ItemGroup>
 
  <Target Name="TriggerPublishOnBuild" AfterTargets="Build">
      <CallTarget Targets="Publish" />
  </Target>
</Project>`;
      expect(csprojContent.trim()).toBe(expectedCsproj.trim());
    });

    it('should create .csproj file for NetFx custom code project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework: 'net472',
      } as any;

      // Unmock CreateFunctionAppFiles for this test
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .csproj file was created
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const csprojFilePath = path.join(functionsFolderPath, 'MyFunction.csproj');
      const csprojExists = await fse.pathExists(csprojFilePath);
      expect(csprojExists).toBe(true);

      // Verify .csproj content for NetFx
      const csprojContent = await fse.readFile(csprojFilePath, 'utf-8');
      expect(csprojContent).toContain('<TargetFramework>net472</TargetFramework>');
      expect(csprojContent).toContain('Microsoft.NET.Sdk.Functions');
      expect(csprojContent).toContain('<PackageReference Include="Microsoft.Azure.Workflows.WebJobs.Sdk" Version="1.*" />');
    });

    it('should create VS Code configuration files for custom code project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework: 'net8',
      } as any;

      // Unmock CreateFunctionAppFiles for this test
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .vscode folder in Functions directory
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const vscodeFolderPath = path.join(functionsFolderPath, '.vscode');
      const vscodeFolderExists = await fse.pathExists(vscodeFolderPath);
      expect(vscodeFolderExists).toBe(true);

      // Verify settings.json for custom code
      const settingsPath = path.join(vscodeFolderPath, 'settings.json');
      const settingsExists = await fse.pathExists(settingsPath);
      expect(settingsExists).toBe(true);

      const settingsContent = await fse.readJson(settingsPath);
      expect(settingsContent).toHaveProperty('azureFunctions.projectRuntime');
    });

    it('should create a Net10 custom code library without Program.cs', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyCompany.Functions',
        targetFramework: 'net10.0',
      } as any;

      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      expect((await fse.readdir(functionsFolderPath)).sort()).toEqual(['.vscode', 'MyFunction.cs', 'MyFunction.csproj']);

      const functionContent = await fse.readFile(path.join(functionsFolderPath, 'MyFunction.cs'), 'utf-8');
      expect(functionContent).toContain('namespace MyCompany.Functions');
      expect(functionContent).toContain('[Function("MyFunction")]');
      expect(functionContent).toContain('[WorkflowActionTrigger]');
      expect(functionContent).not.toMatch(/<%=/);

      const csprojContent = await fse.readFile(path.join(functionsFolderPath, 'MyFunction.csproj'), 'utf-8');
      expect(csprojContent).toContain('<IsPackable>false</IsPackable>');
      expect(csprojContent).toContain('<TargetFramework>net10.0</TargetFramework>');
      expect(csprojContent).toContain('<OutputType>Library</OutputType>');
      expect(csprojContent).toContain('<AzureFunctionsVersion>v4</AzureFunctionsVersion>');
      expect(csprojContent).toContain('<PlatformTarget>AnyCPU</PlatformTarget>');
      expect(csprojContent).toContain('<CopyLocalLockFileAssemblies>true</CopyLocalLockFileAssemblies>');
      expect(csprojContent).toContain('<CopyToOutputDirectory>Always</CopyToOutputDirectory>');
      expect(csprojContent).toContain('<SelfContained>false</SelfContained>');
      const packageReferences = [...csprojContent.matchAll(/<PackageReference Include="([^"]+)" Version="([^"]+)"/g)].map(
        ([, name, version]) => ({ name, version })
      );
      expect(packageReferences).toEqual([
        { name: 'Microsoft.Azure.Functions.Worker.Extensions.Abstractions', version: '1.3.0' },
        { name: 'Microsoft.Azure.Functions.Worker', version: '2.51.0' },
        { name: 'Microsoft.Azure.Functions.Worker.Sdk', version: '2.0.7' },
        { name: 'Microsoft.Azure.Workflows.Webjobs.Sdk', version: '1.*' },
        { name: 'Microsoft.Extensions.Logging.Abstractions', version: '10.0.15' },
        { name: 'Microsoft.Extensions.Logging', version: '10.0.15' },
      ]);
      expect(csprojContent).not.toMatch(/FrameworkReference|EnsureOutputDirectory|CopyToNet472Folder/);
      expect(csprojContent).toContain('<LogicAppFolderToPublish>$(MSBuildProjectDirectory)\\..\\TestLogicApp</LogicAppFolderToPublish>');
      expect(csprojContent).toContain('<Target Name="TriggerPublishOnBuild" AfterTargets="Build">');
      expect(csprojContent).toContain('<CallTarget Targets="Publish" />');
    });

    it('should not create Program.cs for Net8 custom code project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework: 'net8',
      } as any;

      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify Program.cs was NOT created for Net8
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const programCsPath = path.join(functionsFolderPath, 'Program.cs');
      const programCsExists = await fse.pathExists(programCsPath);
      expect(programCsExists).toBe(false);
    });

    it('should not create Program.cs for NetFx custom code project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework: 'net472',
      } as any;

      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify Program.cs was NOT created for NetFx
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const programCsPath = path.join(functionsFolderPath, 'Program.cs');
      const programCsExists = await fse.pathExists(programCsPath);
      expect(programCsExists).toBe(false);
    });
  });

  describe('Custom Code DotNet Version Local Setting', () => {
    const runCreateLogicAppProject = async (targetFramework: string) => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework,
      } as any;

      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      return fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
    };

    it('should write LOGIC_APPS_CUSTOMCODE_DOTNETVERSION="net8" to the Logic App root local.settings.json for Net8', async () => {
      const localSettings = await runCreateLogicAppProject('net8');

      // Authoritative path: written to the Logic App's own folder, not the Functions sub-folder.
      const functionsLocalSettingsPath = path.join(workspaceRootFolder, 'Functions', 'local.settings.json');
      expect(await fse.pathExists(functionsLocalSettingsPath)).toBe(false);

      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net8');
      // Unrelated settings written by createLocalConfigurationFiles must be preserved.
      expect(localSettings.Values.AzureWebJobsStorage).toBe('UseDevelopmentStorage=true');
      expect(localSettings.Values.FUNCTIONS_WORKER_RUNTIME).toBe('node');
    });

    it('should write LOGIC_APPS_CUSTOMCODE_DOTNETVERSION="net10.0" to the Logic App root local.settings.json for Net10', async () => {
      const localSettings = await runCreateLogicAppProject('net10.0');

      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
      expect(localSettings.Values.AzureWebJobsStorage).toBe('UseDevelopmentStorage=true');
      expect(localSettings.Values.FUNCTIONS_WORKER_RUNTIME).toBe('node');
    });

    it('should omit LOGIC_APPS_CUSTOMCODE_DOTNETVERSION for NetFx custom code projects', async () => {
      const localSettings = await runCreateLogicAppProject('net472');

      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
    });
  });

  describe('Rules Engine Project Integration', () => {
    it('should create rules folder structure', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'RulesFunction',
        functionNamespace: 'Rules.Namespace',
        targetFramework: TargetFramework.NetFx,
      } as any;

      // Mock createRulesFiles to create just the rules folder
      vi.mocked(createRulesFiles).mockImplementation(async (ctx) => {
        await fse.ensureDir(path.join(ctx.workspacePath, 'rules'));
      });

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify rules folder was created
      const rulesFolderPath = path.join(workspaceRootFolder, 'rules');
      const rulesFolderExists = await fse.pathExists(rulesFolderPath);
      expect(rulesFolderExists).toBe(true);
    });

    it('should create rules function files with correct configuration', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'RulesFunction',
        functionNamespace: 'Rules.Namespace',
        targetFramework: TargetFramework.NetFx,
      } as any;

      // Use test-friendly version that uses correct template paths
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      // Mock createRulesFiles to avoid template access issues
      vi.mocked(createRulesFiles).mockResolvedValue(undefined);

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify rules function .cs file exists
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const csFilePath = path.join(functionsFolderPath, 'RulesFunction.cs');
      const csFileExists = await fse.pathExists(csFilePath);
      expect(csFileExists).toBe(true);

      // Verify .cs file contains rules-related content
      const csContent = await fse.readFile(csFilePath, 'utf-8');
      expect(csContent).toContain('namespace Rules.Namespace');
      expect(csContent).toContain('class RulesFunction');

      // Rules Engine uses the .NET Framework worker and does not use this runtime setting.
      const localSettings = await fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
    });

    it('should create ContosoPurchase.cs file for rules engine', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'RulesFunction',
        functionNamespace: 'Rules.Namespace',
        targetFramework: TargetFramework.NetFx,
      } as any;

      // Use test-friendly version that uses correct template paths
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      // Mock createRulesFiles to avoid template access issues
      vi.mocked(createRulesFiles).mockResolvedValue(undefined);

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify ContosoPurchase.cs was created
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const contosoPurchasePath = path.join(functionsFolderPath, 'ContosoPurchase.cs');
      const contosoPurchaseExists = await fse.pathExists(contosoPurchasePath);
      expect(contosoPurchaseExists).toBe(true);

      // Verify it contains expected content
      const contosoPurchaseContent = await fse.readFile(contosoPurchasePath, 'utf-8');
      expect(contosoPurchaseContent).toContain('class ContosoPurchase');
    });

    it('should create SampleRuleSet.xml file for rules engine', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'RulesFunction',
        functionNamespace: 'Rules.Namespace',
        targetFramework: TargetFramework.NetFx,
      } as any;

      // Use test-friendly version that uses correct template paths
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      vi.mocked(createRulesFiles).mockImplementation(async (ctx) => {
        await fse.ensureDir(path.join(ctx.projectPath, 'Artifacts', 'Rules'));
        await fse.ensureDir(path.join(ctx.projectPath, 'Artifacts', 'Schemas'));
        await realCreateLogicAppWorkspace.createRulesFiles(ctx);
      });

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      const sampleRuleSetPath = path.join(logicAppFolderPath, 'Artifacts', 'Rules', 'SampleRuleSet.xml');
      const sampleRuleSetExists = await fse.pathExists(sampleRuleSetPath);
      expect(sampleRuleSetExists).toBe(true);

      // Verify it contains expected XML content with replaced method name
      const sampleRuleSetContent = await fse.readFile(sampleRuleSetPath, 'utf-8');
      expect(sampleRuleSetContent).toContain('RulesFunction');
      expect(sampleRuleSetContent).toContain('<?xml');
    });

    it('should create rules .csproj with correct dependencies', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'RulesFunction',
        functionNamespace: 'Rules.Namespace',
        targetFramework: TargetFramework.NetFx,
      } as any;

      // Use test-friendly version that uses correct template paths
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      // Mock createRulesFiles to avoid template access issues
      vi.mocked(createRulesFiles).mockResolvedValue(undefined);

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify .csproj file was created
      const functionsFolderPath = path.join(workspaceRootFolder, 'Functions');
      const csprojFilePath = path.join(functionsFolderPath, 'RulesFunction.csproj');
      const csprojExists = await fse.pathExists(csprojFilePath);
      expect(csprojExists).toBe(true);

      // Verify .csproj content for rules engine (rules engine uses net472 template)
      const csprojContent = await fse.readFile(csprojFilePath, 'utf-8');
      expect(csprojContent).toContain('net472');
      expect(csprojContent).toContain('TestLogicApp');
      expect(csprojContent).toContain('Microsoft.Azure.Workflows.WebJobs.Sdk');
      expect(csprojContent).toContain('Microsoft.Azure.Workflows.RulesEngine');
    });

    it('should create workflow for rules engine project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'RulesWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        functionName: 'RulesFunction',
        functionNamespace: 'Rules.Namespace',
        targetFramework: TargetFramework.NetFx,
      } as any;

      // Mock createRulesFiles to avoid template access issues
      vi.mocked(createRulesFiles).mockResolvedValue(undefined);

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify workflow.json was created for rules engine
      const workflowJsonPath = path.join(logicAppFolderPath, 'RulesWorkflow', 'workflow.json');
      const workflowExists = await fse.pathExists(workflowJsonPath);
      expect(workflowExists).toBe(true);

      // Verify workflow contains rules engine specific configuration
      const workflowContent = await fse.readJson(workflowJsonPath);
      expect(workflowContent).toHaveProperty('definition');
      expect(workflowContent.definition).toHaveProperty('$schema');
    });
  });

  describe('Workspace File Integration', () => {
    it('should update workspace file with correct folder structure', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify workspace file was updated
      const workspaceContent = await fse.readJson(workspaceFilePath);
      expect(workspaceContent).toHaveProperty('folders');
      expect(Array.isArray(workspaceContent.folders)).toBe(true);

      // Verify TestLogicApp folder was added
      const logicAppFolder = workspaceContent.folders.find((f: any) => f.name === 'TestLogicApp');
      expect(logicAppFolder).toBeDefined();
      expect(logicAppFolder.path).toBe('./TestLogicApp');
    });

    it('should update workspace file with custom code function folder', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'CustomFunctions',
        functionName: 'MyFunction',
        functionNamespace: 'MyNamespace',
        targetFramework: 'net8',
      } as any;

      // Unmock CreateFunctionAppFiles for this test
      const functionAppFiles = createTestFunctionAppFiles();
      vi.mocked(CreateFunctionAppFiles).mockImplementation(
        () =>
          ({
            setup: (ctx: IProjectWizardContext) => functionAppFiles.setup(ctx),
            hideStepCount: true,
          }) as any
      );

      await createLogicAppProject(mockContext, options, workspaceRootFolder);

      // Verify workspace file contains both logic app and functions folders
      const workspaceContent = await fse.readJson(workspaceFilePath);

      const logicAppFolder = workspaceContent.folders.find((f: any) => f.name === 'TestLogicApp');
      expect(logicAppFolder).toBeDefined();

      const functionsFolder = workspaceContent.folders.find((f: any) => f.name === 'CustomFunctions');
      expect(functionsFolder).toBeDefined();
      expect(functionsFolder.path).toBe('./CustomFunctions');
    });
  });
});
