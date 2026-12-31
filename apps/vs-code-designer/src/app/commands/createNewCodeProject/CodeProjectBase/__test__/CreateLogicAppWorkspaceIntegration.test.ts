/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import * as path from 'path';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { OpenBehavior, ProjectType, TargetFramework, WorkflowType } from '@microsoft/vscode-extension-logic-apps';
import type { IWebviewProjectContext } from '@microsoft/vscode-extension-logic-apps';
import { CodefulSdkVersion, devContainerFolderName, devContainerFileName } from '../../../../../constants';
import { binariesExistSync } from '../../../../utils/binaries';
import { detectCustomCodeTargetFramework, tryGetLogicAppCustomCodeFunctionsProjects } from '../../../../utils/customCodeUtils';
import * as dataMapperV3 from '../../../../utils/mapper';
import { BtmSerializer } from '../../../../../../../../libs/data-mapper-v3/src/schema/btmSerializer';

vi.mock('../../../../utils/mapper', () => ({
  dataMapperV3ViewType: 'azureLogicAppsStandard.dataMapperV3',
  createDataMapProject: vi.fn(),
  rememberDataMapToOpen: vi.fn(),
  forgetDataMapToOpen: vi.fn(),
}));

vi.mock('fs-extra', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs-extra') & { default: typeof import('fs-extra') }>();
  return { ...actual.default, ...actual };
});

// Mock binariesExistSync to avoid VS Code workspace API calls in test
vi.mock('../../../../utils/binaries', () => ({
  binariesExistSync: vi.fn().mockReturnValue(true),
  binariesExist: vi.fn().mockReturnValue(true),
}));

import * as fse from 'fs-extra';
import * as CreateLogicAppWorkspaceModule from '../CreateLogicAppWorkspace';

const { createWorkspaceFiles, createLibFolder, createLogicAppAndWorkflow, createLogicAppWorkspace } = CreateLogicAppWorkspaceModule;

describe('createLogicAppWorkspace - Integration Tests', () => {
  let tempDir: string;
  let mockContext: IActionContext;

  // Helper functions to compute paths based on workspace/logic app names
  const getWorkspaceRootFolder = (workspaceName: string) => path.join(tempDir, workspaceName);
  const getLogicAppFolderPath = (workspaceName: string, logicAppName: string) => path.join(tempDir, workspaceName, logicAppName);
  const getWorkspaceFilePath = (workspaceName: string) => path.join(tempDir, workspaceName, `${workspaceName}.code-workspace`);

  beforeEach(async () => {
    // Create real temp directory
    tempDir = await fse.mkdtemp(path.join(process.cwd(), 'workspace-integration-'));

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
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (tempDir) {
      await fse.remove(tempDir);
    }
  });

  describe('Workspace Structure Integration', () => {
    it('should create workspace file with correct structure for standard logic app', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'TestWorkspace',
        logicAppName: 'TestLogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'TestWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createWorkspaceFiles(options);

      // Verify workspace file exists
      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspaceFilePath);
      expect(workspaceExists).toBe(true);

      // Verify workspace file content
      const workspaceContent = await fse.readJson(workspaceFilePath);
      expect(workspaceContent).toHaveProperty('folders');
      expect(workspaceContent.folders).toHaveLength(1);
      expect(workspaceContent.folders[0]).toEqual({
        name: 'TestLogicApp',
        path: './TestLogicApp',
      });
    });

    it('should create workspace file with function folder for custom code', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'CustomCodeWorkspace',
        logicAppName: 'CustomCodeApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'CustomWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'CustomFunctions',
        targetFramework: 'net8',
      } as any;

      await createWorkspaceFiles(options);

      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspaceFilePath);
      expect(workspaceExists).toBe(true);

      const workspaceContent = await fse.readJson(workspaceFilePath);
      expect(workspaceContent.folders).toHaveLength(2);
      expect(workspaceContent.folders[0]).toEqual({
        name: 'CustomCodeApp',
        path: './CustomCodeApp',
      });
      expect(workspaceContent.folders[1]).toEqual({
        name: 'CustomFunctions',
        path: './CustomFunctions',
      });
    });

    it('should create workspace file with function folder for rules engine', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'RulesEngineWorkspace',
        logicAppName: 'RulesEngineApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'RulesWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'RulesFunctions',
        targetFramework: TargetFramework.NetFx,
      } as any;

      await createWorkspaceFiles(options);

      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspaceFilePath);
      expect(workspaceExists).toBe(true);

      const workspaceContent = await fse.readJson(workspaceFilePath);
      expect(workspaceContent.folders).toHaveLength(2);
      expect(workspaceContent.folders[0].name).toBe('RulesEngineApp');
      expect(workspaceContent.folders[1].name).toBe('RulesFunctions');
    });

    it('should create workspace directory structure', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'DirectoryStructureWorkspace',
        logicAppName: 'DirectoryStructureApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'DirectoryWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createWorkspaceFiles(options);

      // Verify workspace root exists
      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspaceRootFolder);
      expect(workspaceExists).toBe(true);

      // Verify it's a directory
      const stats = await fse.stat(workspaceRootFolder);
      expect(stats.isDirectory()).toBe(true);
    });
  });

  describe('Selected Projects Integration', () => {
    beforeEach(() => {
      (vscode as any).extensions = {
        getExtension: vi.fn().mockReturnValue(undefined),
      };
      vi.mocked(dataMapperV3.createDataMapProject).mockReset();
      vi.mocked(dataMapperV3.createDataMapProject).mockImplementation(async (root, mapName) => {
        await fse.ensureDir(path.join(root.fsPath, 'Schemas'));
        await fse.ensureDir(path.join(root.fsPath, '__generated'));
        const mapUri = vscode.Uri.file(path.join(root.fsPath, `${mapName}.btm`));
        const serializer = new BtmSerializer();
        await fse.writeFile(mapUri.fsPath, serializer.serialize(serializer.createNew('', '', mapName)), 'utf8');
        return mapUri;
      });
      vi.mocked(dataMapperV3.rememberDataMapToOpen).mockReset().mockResolvedValue(undefined);
      vi.mocked(dataMapperV3.forgetDataMapToOpen).mockReset().mockResolvedValue(undefined);
      vi.spyOn(vscode.commands, 'executeCommand').mockResolvedValue(undefined);
    });

    const readMap = async (mapPath: string) => new BtmSerializer().deserialize(await fse.readFile(mapPath, 'utf8'));

    const makeOptions = (selectedProjects: IWebviewProjectContext['selectedProjects']): IWebviewProjectContext => ({
      workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
      workspaceName: 'SelectedWorkspace',
      logicAppName: 'Orders',
      logicAppType: ProjectType.logicApp,
      workflowName: 'ReceiveOrder',
      workflowType: WorkflowType.stateless,
      functionName: 'CalculateOrder',
      functionNamespace: 'Contoso.Orders',
      targetFramework: TargetFramework.Net8,
      dataMapName: 'OrderMappings',
      selectedProjects,
      openBehavior: OpenBehavior.dontOpen,
      shouldCreateLogicAppProject: false,
      isDevContainerProject: false,
      workspaceFilePath: '',
    });

    it('adds generated roots through VS Code without replacing the original open folder or its configuration', async () => {
      const uri = { ...vscode.Uri.file(tempDir), scheme: 'file' };
      const workspaceFolders = [{ uri, name: 'Original', index: 0 }];
      Object.assign(vscode.workspace, { workspaceFolders });
      const updateFolders = vi.mocked(vscode.workspace.updateWorkspaceFolders).mockReturnValue(true);
      const settingsPath = path.join(tempDir, '.vscode', 'settings.json');
      await fse.outputFile(settingsPath, '{ "editor.tabSize": 2 }');
      try {
        await CreateLogicAppWorkspaceModule.addProjectsToWorkspace(
          mockContext,
          makeOptions({ logicApp: true, customCode: true, dataMap: false }),
          tempDir
        );
        expect(updateFolders).toHaveBeenCalledWith(
          1,
          0,
          { name: 'Orders', uri: expect.objectContaining({ fsPath: path.join(tempDir, 'Orders') }) },
          { name: 'custom-code', uri: expect.objectContaining({ fsPath: path.join(tempDir, 'custom-code') }) }
        );
        expect(await fse.readFile(settingsPath, 'utf8')).toBe('{ "editor.tabSize": 2 }');
        expect(await fse.pathExists(path.join(tempDir, 'Orders', '.vscode', 'tasks.json'))).toBe(true);
      } finally {
        Object.assign(vscode.workspace, { workspaceFolders: [] });
      }
    });

    it('adds a project under the selected workspace root outside the workspace file directory', async () => {
      const workspaceFile = { ...vscode.Uri.file(path.join(tempDir, 'config', 'Test.code-workspace')), scheme: 'file' };
      const firstRoot = path.join(tempDir, 'first');
      const clickedRoot = path.join(tempDir, 'selected');
      await fse.ensureDir(clickedRoot);
      const workspaceFolders = [firstRoot, clickedRoot].map((root, index) => ({
        uri: { ...vscode.Uri.file(root), scheme: 'file' },
        name: path.basename(root),
        index,
      }));
      Object.assign(vscode.workspace, { workspaceFile, workspaceFolders });
      const updateFolders = vi.mocked(vscode.workspace.updateWorkspaceFolders).mockReturnValue(true);
      const options = makeOptions({ logicApp: true, customCode: false, dataMap: false });
      try {
        await CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, clickedRoot, workspaceFile);
        expect(updateFolders).toHaveBeenCalledExactlyOnceWith(2, 0, {
          name: 'Orders',
          uri: expect.objectContaining({ fsPath: path.join(clickedRoot, 'Orders') }),
        });
        expect(await fse.pathExists(path.join(clickedRoot, 'Orders', 'host.json'))).toBe(true);
        expect(await fse.pathExists(path.join(path.dirname(workspaceFile.fsPath), 'Orders'))).toBe(false);

        Object.assign(vscode.workspace, { workspaceFolders: workspaceFolders.slice(0, 1) });
        await expect(
          CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, clickedRoot, workspaceFile)
        ).rejects.toThrow('The current workspace changed');

        const differentFile = { ...vscode.Uri.file(path.join(path.dirname(workspaceFile.fsPath), 'Other.code-workspace')), scheme: 'file' };
        Object.assign(vscode.workspace, { workspaceFile: differentFile, workspaceFolders });
        await expect(
          CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, clickedRoot, workspaceFile)
        ).rejects.toThrow('The current workspace changed');
      } finally {
        Object.assign(vscode.workspace, { workspaceFile: undefined, workspaceFolders: [] });
      }
    });

    it.each([true, false])('rolls back a rejected workspace update with existing settings=%s', async (settingsExist) => {
      vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({
        get: vi.fn(),
        has: vi.fn(),
        inspect: vi.fn(),
        update: vi.fn(),
      });
      const workspaceFile = { ...vscode.Uri.file(path.join(tempDir, 'Test.code-workspace')), scheme: 'file' };
      const hostPath = path.join(tempDir, 'Host');
      const settingsPath = path.join(hostPath, 'local.settings.json');
      const codePath = path.join(tempDir, 'custom-code');
      const originalSettings = '{\r\n  "IsEncrypted": false, "Values": { "KeepMe": "1" }\r\n}\r\n';
      await fse.ensureDir(hostPath);
      if (settingsExist) {
        await fse.writeFile(settingsPath, originalSettings);
      }
      const workspaceFolders = [{ uri: { ...vscode.Uri.file(hostPath), scheme: 'file' }, name: 'Host', index: 0 }];
      Object.assign(vscode.workspace, { workspaceFile, workspaceFolders });
      const updateFolders = vi.mocked(vscode.workspace.updateWorkspaceFolders).mockImplementationOnce(() => {
        expect(fse.readJsonSync(settingsPath).Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(TargetFramework.Net8);
        expect(fse.existsSync(path.join(codePath, 'CalculateOrder.csproj'))).toBe(true);
        return false;
      });
      const options = { ...makeOptions({ logicApp: false, customCode: true, dataMap: false }), logicAppType: ProjectType.codeful };
      try {
        await expect(
          CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, tempDir, workspaceFile, hostPath)
        ).rejects.toThrow('Could not add the new project folders');
        expect(await fse.pathExists(codePath)).toBe(false);
        if (settingsExist) {
          expect(await fse.readFile(settingsPath, 'utf8')).toBe(originalSettings);
        } else {
          expect(await fse.pathExists(settingsPath)).toBe(false);
        }

        updateFolders.mockReturnValueOnce(true);
        await CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, tempDir, workspaceFile, hostPath);
        expect((await fse.readJson(settingsPath)).Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(TargetFramework.Net8);
      } finally {
        Object.assign(vscode.workspace, { workspaceFile: undefined, workspaceFolders: [] });
      }
    });

    it('rolls back an earlier project reservation when the other folder conflicts', async () => {
      const conflictingPath = path.join(tempDir, 'CUSTOM-CODE', 'keep.txt');
      await fse.outputFile(conflictingPath, 'unchanged');
      const workspaceFolders = [{ uri: { ...vscode.Uri.file(tempDir), scheme: 'file' }, name: 'Existing', index: 0 }];
      Object.assign(vscode.workspace, { workspaceFolders });
      try {
        await expect(
          CreateLogicAppWorkspaceModule.addProjectsToWorkspace(
            mockContext,
            makeOptions({ logicApp: true, customCode: true, dataMap: false }),
            tempDir
          )
        ).rejects.toThrow('conflicts with an existing file or directory');
        expect(await fse.pathExists(path.join(tempDir, 'Orders'))).toBe(false);
        expect(await fse.readFile(conflictingPath, 'utf8')).toBe('unchanged');
        expect(vscode.workspace.updateWorkspaceFolders).not.toHaveBeenCalled();
      } finally {
        Object.assign(vscode.workspace, { workspaceFolders: [] });
      }
    });

    it.each([TargetFramework.Net8, TargetFramework.NetFx])(
      'links a %s project in a separate workspace root to its exact host',
      async (targetFramework) => {
        const hostOptions = { ...makeOptions({ logicApp: true, customCode: false, dataMap: false }), workspaceName: 'HostProject' };
        const hostPath = getLogicAppFolderPath('Host & Project', hostOptions.logicAppName);
        const otherHostOptions = { ...hostOptions, workspaceName: 'OtherHost' };
        const otherHostPath = getLogicAppFolderPath(otherHostOptions.workspaceName, otherHostOptions.logicAppName);
        await createLogicAppWorkspace(mockContext, hostOptions, false);
        await fse.rename(getWorkspaceRootFolder(hostOptions.workspaceName), path.dirname(hostPath));
        await createLogicAppWorkspace(mockContext, otherHostOptions, false);
        const root = path.join(tempDir, 'workspace-file-root');
        await fse.ensureDir(root);
        const workspaceFile = { ...vscode.Uri.file(path.join(root, 'Test.code-workspace')), scheme: 'file' };
        const functionFolderName = 'functions';
        const codePath = path.join(root, functionFolderName);
        const workspaceFolder = (fsPath: string, index: number) => ({
          uri: { ...vscode.Uri.file(fsPath), scheme: 'file' },
          name: path.basename(fsPath),
          index,
        });
        const workspaceFolders = [workspaceFolder(hostPath, 0), workspaceFolder(otherHostPath, 1)];
        Object.assign(vscode.workspace, { workspaceFile, workspaceFolders });
        const updateFolders = vi.mocked(vscode.workspace.updateWorkspaceFolders).mockReturnValue(true);
        try {
          const options = { ...makeOptions({ logicApp: false, customCode: true, dataMap: false }), functionFolderName, targetFramework };
          await CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, root, workspaceFile, hostPath);
          expect(updateFolders).toHaveBeenCalledWith(2, 0, {
            name: functionFolderName,
            uri: expect.objectContaining({ fsPath: codePath }),
          });
          expect(await tryGetLogicAppCustomCodeFunctionsProjects(hostPath)).toEqual([]);
          workspaceFolders.push(workspaceFolder(codePath, 2));
          expect(await tryGetLogicAppCustomCodeFunctionsProjects(hostPath)).toEqual([codePath]);
          expect(await tryGetLogicAppCustomCodeFunctionsProjects(otherHostPath)).toEqual([]);
          expect(await detectCustomCodeTargetFramework(hostPath)).toBe(targetFramework);
          if (targetFramework === TargetFramework.Net8) {
            const settings = await fse.readJson(path.join(hostPath, 'local.settings.json'));
            expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(TargetFramework.Net8);
            expect(await fse.pathExists(path.join(codePath, 'local.settings.json'))).toBe(false);
          }
        } finally {
          Object.assign(vscode.workspace, { workspaceFile: undefined, workspaceFolders: [] });
        }
      }
    );

    it('creates a nested Data Map project with a named map', async () => {
      const options = {
        ...makeOptions({ logicApp: true, customCode: false, dataMap: true }),
        dataMapFolderName: 'DataMaps/Orders',
        dataMapName: 'OrderMapping',
      };
      await createLogicAppWorkspace(mockContext, options, false);
      const root = getWorkspaceRootFolder(options.workspaceName);
      const manifest = await fse.readJson(getWorkspaceFilePath(options.workspaceName));
      expect(manifest.folders).toContainEqual({ name: 'Orders', path: './DataMaps/Orders' });
      const projectFolder = path.join(root, 'DataMaps', 'Orders');
      expect((await fse.readdir(projectFolder)).sort()).toEqual(['OrderMapping.btm', 'Schemas', '__generated']);
      expect(await readMap(path.join(projectFolder, 'OrderMapping.btm'))).toMatchObject({
        name: 'OrderMapping',
        pages: [{ name: 'Page 1', links: [], functoids: [] }],
      });
      expect(dataMapperV3.createDataMapProject).toHaveBeenCalledWith(expect.objectContaining({ fsPath: projectFolder }), 'OrderMapping');
    });

    it.each([true, false])('adds a nested Data Map to an existing workspace and handles update success=%s', async (updated) => {
      const uri = { ...vscode.Uri.file(tempDir), scheme: 'file' };
      const options = {
        ...makeOptions({ logicApp: false, customCode: false, dataMap: true }),
        dataMapFolderName: 'DataMaps/Orders',
      };
      Object.assign(vscode.workspace, { workspaceFolders: [{ uri, name: 'Original', index: 0 }] });
      const updateFolders = vi.mocked(vscode.workspace.updateWorkspaceFolders).mockReturnValueOnce(updated);
      const projectFolder = path.join(tempDir, 'DataMaps', 'Orders');
      try {
        const creation = CreateLogicAppWorkspaceModule.addProjectsToWorkspace(mockContext, options, tempDir);
        if (updated) {
          await creation;
          await expect(readMap(path.join(projectFolder, 'OrderMappings.btm'))).resolves.toMatchObject({ name: 'OrderMappings' });
          expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
            'vscode.openWith',
            expect.objectContaining({ fsPath: path.join(projectFolder, 'OrderMappings.btm') }),
            dataMapperV3.dataMapperV3ViewType
          );
        } else {
          await expect(creation).rejects.toThrow('Could not add the new project folders');
          expect(await fse.pathExists(path.join(tempDir, 'DataMaps'))).toBe(false);
        }
        expect(updateFolders).toHaveBeenCalledExactlyOnceWith(1, 0, {
          name: 'Orders',
          uri: expect.objectContaining({ fsPath: projectFolder }),
        });
      } finally {
        Object.assign(vscode.workspace, { workspaceFolders: [] });
      }
    });

    it.each([
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [true, true, false],
      [true, false, true],
      [false, true, true],
      [true, true, true],
    ])('creates real independent projects: logicApp=%s customCode=%s dataMap=%s', async (logicApp, customCode, dataMap) => {
      const options = makeOptions({ logicApp, customCode, dataMap });
      await createLogicAppWorkspace(mockContext, options, false);
      const root = getWorkspaceRootFolder(options.workspaceName);
      const manifest = await fse.readJson(getWorkspaceFilePath(options.workspaceName));
      expect(manifest.folders).toEqual([
        ...(logicApp ? [{ name: 'Orders', path: './Orders' }] : []),
        ...(customCode ? [{ name: 'custom-code', path: './custom-code' }] : []),
        ...(dataMap ? [{ name: 'data-map', path: './data-map' }] : []),
      ]);
      expect(await fse.pathExists(path.join(root, 'Orders'))).toBe(logicApp);
      expect(await fse.pathExists(path.join(root, 'logic-app'))).toBe(false);
      expect(await fse.pathExists(path.join(root, 'custom-code'))).toBe(customCode);
      expect(await fse.pathExists(path.join(root, 'data-map'))).toBe(dataMap);
      if (logicApp) {
        const workflow = await fse.readJson(path.join(root, 'Orders', 'ReceiveOrder', 'workflow.json'));
        expect(workflow.kind).toBe('Stateless');
        if (customCode) {
          expect(workflow.definition.actions.Call_a_local_function_in_this_logic_app).toMatchObject({
            type: 'InvokeFunction',
            inputs: { functionName: options.functionName },
          });
          expect(workflow.definition.triggers.When_a_HTTP_request_is_received).toMatchObject({ type: 'Request', kind: 'Http' });
        } else {
          expect(workflow.definition.actions).toEqual({});
          expect(workflow.definition.triggers).toEqual({});
        }
        const settings = await fse.readJson(path.join(root, 'Orders', 'local.settings.json'));
        expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(customCode ? TargetFramework.Net8 : TargetFramework.Net10);
        expect(settings.Values.APP_KIND).toBe('workflowapp');
        expect(await fse.pathExists(path.join(root, 'Orders', '.vscode', 'tasks.json'))).toBe(true);
      }
      if (customCode) {
        const csproj = await fse.readFile(path.join(root, 'custom-code', 'CalculateOrder.csproj'), 'utf8');
        expect(csproj).toContain(
          `<LogicAppFolderToPublish>$(MSBuildProjectDirectory)\\..\\${logicApp ? 'Orders' : 'custom-code'}</LogicAppFolderToPublish>`
        );
        const code = await fse.readFile(path.join(root, 'custom-code', 'CalculateOrder.cs'), 'utf8');
        expect(code).toContain('Contoso.Orders');
        expect(code).toContain('CalculateOrder');
        expect(code).not.toContain('<%=');
      }
      if (dataMap) {
        expect((await fse.readdir(path.join(root, 'data-map'))).sort()).toEqual(['OrderMappings.btm', 'Schemas', '__generated']);
        expect(await fse.readdir(path.join(root, 'data-map', 'Schemas'))).toEqual([]);
        expect(await fse.readdir(path.join(root, 'data-map', '__generated'))).toEqual([]);
        expect(await readMap(path.join(root, 'data-map', 'OrderMappings.btm'))).toMatchObject({
          name: 'OrderMappings',
          pages: [{ name: 'Page 1', links: [], functoids: [] }],
        });
      }
      expect(vscode.extensions.getExtension).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
      expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
      expect(options.logicAppFolderName).toBeUndefined();
      expect(options.functionFolderName).toBeUndefined();
    });

    it('creates a starter workflow that calls the generated Rules Engine function', async () => {
      const options = {
        ...makeOptions({ logicApp: true, customCode: true, dataMap: false }),
        customCodeType: ProjectType.rulesEngine,
        targetFramework: TargetFramework.NetFx,
      };
      await createLogicAppWorkspace(mockContext, options, false);
      const workflow = await fse.readJson(
        path.join(getWorkspaceRootFolder(options.workspaceName), 'Orders', 'ReceiveOrder', 'workflow.json')
      );
      expect(workflow.definition.actions.Call_a_local_rules_function_in_this_logic_app).toMatchObject({
        type: 'InvokeFunction',
        inputs: { functionName: options.functionName },
      });
      expect(workflow.definition.triggers.When_a_HTTP_request_is_received).toMatchObject({ type: 'Request', kind: 'Http' });
    });

    it.each([
      [WorkflowType.agentic, false],
      [WorkflowType.agentic, true],
      [WorkflowType.agent, false],
      [WorkflowType.agent, true],
    ] as const)('creates selected-project %s workflows with customCode=%s', async (workflowType, customCode) => {
      const options = { ...makeOptions({ logicApp: true, customCode, dataMap: false }), workflowType };
      await createLogicAppWorkspace(mockContext, options, false);
      const workflow = await fse.readJson(
        path.join(getWorkspaceRootFolder(options.workspaceName), 'Orders', 'ReceiveOrder', 'workflow.json')
      );
      expect(workflow.kind).toBe(workflowType === WorkflowType.agent ? 'Agent' : 'Stateful');
      expect(workflow.definition.actions.Default_Agent.type).toBe('Agent');
      expect(workflow.definition.triggers).not.toHaveProperty('When_a_HTTP_request_is_received');
      if (workflowType === WorkflowType.agent) {
        expect(workflow.definition.triggers.When_a_new_chat_session_starts).toMatchObject({ type: 'Request', kind: 'Agent' });
        expect(workflow.definition.actions.Default_Agent.runAfter.When_a_new_chat_session_starts).toEqual(['Succeeded']);
      } else {
        expect(workflow.definition.triggers).toEqual({});
      }
    });

    it.each([TargetFramework.NetFx, TargetFramework.Net8, TargetFramework.Net10])(
      'preserves custom-code runtime configuration for %s with separate folder names',
      async (targetFramework) => {
        const options = {
          ...makeOptions({ logicApp: true, customCode: true, dataMap: true }),
          logicAppFolderName: 'app-src',
          functionFolderName: 'functions-src',
          dataMapFolderName: 'maps-src',
          targetFramework,
        };
        await createLogicAppWorkspace(mockContext, options, false);
        const root = getWorkspaceRootFolder(options.workspaceName);
        const settings = await fse.readJson(path.join(root, 'app-src', 'local.settings.json'));
        expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(
          targetFramework === TargetFramework.NetFx ? undefined : targetFramework
        );
        const csproj = await fse.readFile(path.join(root, 'functions-src', 'CalculateOrder.csproj'), 'utf8');
        expect(csproj).toContain(
          targetFramework === TargetFramework.NetFx ? '<LogicAppFolder>app-src</LogicAppFolder>' : '\\..\\app-src</LogicAppFolderToPublish>'
        );
        expect(csproj).not.toContain('\\..\\Orders');
        expect(await fse.pathExists(path.join(root, 'maps-src', 'Schemas'))).toBe(true);
      }
    );

    it.each([false, true])('creates Rules Engine independently: logicApp=%s', async (logicApp) => {
      const options = {
        ...makeOptions({ logicApp, customCode: true, dataMap: false }),
        customCodeType: ProjectType.rulesEngine,
        targetFramework: TargetFramework.NetFx,
      };
      await createLogicAppWorkspace(mockContext, options, false);
      const root = getWorkspaceRootFolder(options.workspaceName);
      const csproj = await fse.readFile(path.join(root, 'custom-code', 'CalculateOrder.csproj'), 'utf8');
      expect(csproj).toContain('Microsoft.Azure.Workflows.RulesEngine');
      expect(csproj).toContain(`<LogicAppFolder>${logicApp ? 'Orders' : 'custom-code'}</LogicAppFolder>`);
      expect(await fse.pathExists(path.join(root, 'custom-code', 'ContosoPurchase.cs'))).toBe(true);
      expect(await fse.pathExists(path.join(root, 'Orders', 'Artifacts', 'Rules', 'SampleRuleSet.xml'))).toBe(logicApp);
      expect(await fse.pathExists(path.join(root, 'Orders'))).toBe(logicApp);
    });

    it('does not overwrite an existing workspace or its files', async () => {
      const options = makeOptions({ logicApp: true, customCode: true, dataMap: true });
      const root = getWorkspaceRootFolder(options.workspaceName);
      await fse.ensureDir(root);
      await fse.writeFile(path.join(root, 'keep.txt'), 'unchanged');
      await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toThrow('already exists');
      expect(await fse.readdir(root)).toEqual(['keep.txt']);
      expect(await fse.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('unchanged');
    });

    it('removes a partially generated workspace and permits the same payload to retry', async () => {
      const options = makeOptions({ logicApp: true, customCode: true, dataMap: true });
      const root = getWorkspaceRootFolder(options.workspaceName);
      const sibling = path.join(tempDir, 'existing-sibling');
      await fse.outputFile(path.join(sibling, 'keep.txt'), 'unchanged');
      const ensureDir = fse.ensureDir;
      const failure = new Error('injected schema directory failure');
      const ensureDirSpy = vi.spyOn(fse, 'ensureDir').mockImplementation(async (directory) => {
        if (directory === path.join(root, 'data-map', 'Schemas')) {
          expect(await fse.pathExists(getWorkspaceFilePath(options.workspaceName))).toBe(true);
          expect(await fse.pathExists(path.join(root, 'custom-code', 'CalculateOrder.csproj'))).toBe(true);
          throw failure;
        }
        return ensureDir(directory);
      });
      await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toBe(failure);
      expect(await fse.pathExists(root)).toBe(false);
      expect(await fse.readFile(path.join(sibling, 'keep.txt'), 'utf8')).toBe('unchanged');
      ensureDirSpy.mockRestore();

      await createLogicAppWorkspace(mockContext, options, false);
      expect((await fse.readJson(getWorkspaceFilePath(options.workspaceName))).folders).toHaveLength(3);
      expect(await fse.pathExists(path.join(root, 'data-map', '__generated'))).toBe(true);
    });

    it('cleans up a failed manifest write and permits retry', async () => {
      const options = makeOptions({ logicApp: false, customCode: false, dataMap: true });
      const root = getWorkspaceRootFolder(options.workspaceName);
      const failure = new Error('injected partial manifest write');
      const writeJsonSpy = vi.spyOn(fse, 'writeJson').mockImplementationOnce(async (file) => {
        await fse.writeFile(file, '{');
        throw failure;
      });
      await expect(createWorkspaceFiles(options)).rejects.toBe(failure);
      expect(await fse.pathExists(root)).toBe(false);
      writeJsonSpy.mockRestore();
      await createLogicAppWorkspace(mockContext, options, false);
      expect((await fse.readJson(getWorkspaceFilePath(options.workspaceName))).folders).toHaveLength(1);
    });

    it('does not remove or overwrite a destination created after preflight', async () => {
      const options = makeOptions({ logicApp: false, customCode: false, dataMap: true });
      const root = getWorkspaceRootFolder(options.workspaceName);
      const mkdir = fse.mkdir;
      vi.spyOn(fse, 'mkdir').mockImplementationOnce(async (directory) => {
        await mkdir(directory);
        await fse.writeFile(path.join(root, 'keep.txt'), 'created by another attempt');
        return mkdir(directory);
      });
      await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await fse.readdir(root)).toEqual(['keep.txt']);
      expect(await fse.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('created by another attempt');
    });

    it.each([new Error('injected openFolder failure'), Object.assign(new Error('Canceled'), { name: 'CanceledError' })])(
      'clears the matching handoff and preserves a generated workspace when opening rejects: %s',
      async (failure) => {
        const options = {
          ...makeOptions({ logicApp: false, customCode: false, dataMap: true }),
          openBehavior: OpenBehavior.openInNewWindow,
        };
        const executeCommand = vi.mocked(vscode.commands.executeCommand).getMockImplementation();
        vi.mocked(vscode.commands.executeCommand).mockImplementation(async (command, ...args) => {
          if (command === 'vscode.openFolder') {
            throw failure;
          }
          return executeCommand(command, ...args);
        });
        await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toBe(failure);
        expect((await fse.readJson(getWorkspaceFilePath(options.workspaceName))).folders).toEqual([
          { name: 'data-map', path: './data-map' },
        ]);
        expect(await fse.pathExists(path.join(getWorkspaceRootFolder(options.workspaceName), 'data-map', '__generated'))).toBe(true);
        expect(await readMap(path.join(getWorkspaceRootFolder(options.workspaceName), 'data-map', 'OrderMappings.btm'))).toMatchObject({
          name: 'OrderMappings',
          pages: [{ name: 'Page 1', links: [], functoids: [] }],
        });
        expect(dataMapperV3.rememberDataMapToOpen).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ fsPath: getWorkspaceFilePath(options.workspaceName) }),
          expect.objectContaining({ fsPath: path.join(getWorkspaceRootFolder(options.workspaceName), 'data-map', 'OrderMappings.btm') })
        );
        expect(dataMapperV3.forgetDataMapToOpen).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ fsPath: getWorkspaceFilePath(options.workspaceName) }),
          expect.objectContaining({ fsPath: path.join(getWorkspaceRootFolder(options.workspaceName), 'data-map', 'OrderMappings.btm') })
        );
      }
    );

    it('preserves a Logic App workspace and leaves other pending maps alone when openFolder rejects', async () => {
      const options = {
        ...makeOptions({ logicApp: true, customCode: false, dataMap: false }),
        openBehavior: OpenBehavior.openInNewWindow,
      };
      const failure = new Error('Workspace opening rejected');
      vi.mocked(vscode.commands.executeCommand).mockRejectedValueOnce(failure);

      await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toBe(failure);

      expect((await fse.readJson(getWorkspaceFilePath(options.workspaceName))).folders).toEqual([{ name: 'Orders', path: './Orders' }]);
      expect(
        await fse.pathExists(path.join(getWorkspaceRootFolder(options.workspaceName), 'Orders', 'ReceiveOrder', 'workflow.json'))
      ).toBe(true);
      expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
    });

    it.each([
      [undefined, true],
      [OpenBehavior.openInNewWindow, true],
      [OpenBehavior.openInCurrentWindow, false],
    ])('hands off a real nested map before opening its workspace: openBehavior=%s', async (openBehavior, forceNewWindow) => {
      const options = {
        ...makeOptions({ logicApp: false, customCode: false, dataMap: true }),
        dataMapFolderName: 'DataMaps/Orders',
        dataMapName: 'OrderMapping',
        openBehavior,
      };
      const mapPath = path.join(getWorkspaceRootFolder(options.workspaceName), 'DataMaps', 'Orders', 'OrderMapping.btm');
      vi.mocked(vscode.commands.executeCommand).mockImplementationOnce(async (command) => {
        expect(command).toBe('vscode.openFolder');
        expect(await readMap(mapPath)).toMatchObject({ name: 'OrderMapping', pages: [{ name: 'Page 1', links: [], functoids: [] }] });
        expect(dataMapperV3.rememberDataMapToOpen).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ fsPath: getWorkspaceFilePath(options.workspaceName) }),
          expect.objectContaining({ fsPath: mapPath })
        );
      });

      await createLogicAppWorkspace(mockContext, options, false);

      expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
        'vscode.openFolder',
        expect.objectContaining({ fsPath: getWorkspaceFilePath(options.workspaceName) }),
        forceNewWindow
      );
      expect(vscode.extensions.getExtension).not.toHaveBeenCalled();
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
    });

    it.each([[undefined], [{ packageJSON: { contributes: { commands: [] } } }]])(
      'creates a native map without looking up or activating the separate mapper: %j',
      async (mapper) => {
        const activate = vi.fn().mockRejectedValue(new Error('Separate mapper must not activate'));
        vi.mocked(vscode.extensions.getExtension).mockReturnValue(mapper ? ({ ...mapper, activate } as any) : undefined);
        const options = makeOptions({ logicApp: false, customCode: false, dataMap: true });
        await createLogicAppWorkspace(mockContext, options, false);
        expect(await readMap(path.join(getWorkspaceRootFolder(options.workspaceName), 'data-map', 'OrderMappings.btm'))).toMatchObject({
          name: 'OrderMappings',
          pages: [{ name: 'Page 1', links: [], functoids: [] }],
        });
        expect(vscode.extensions.getExtension).not.toHaveBeenCalled();
        expect(activate).not.toHaveBeenCalled();
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
        expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
      }
    );

    it('does not require the mapper extension for a Logic App-only workspace', async () => {
      vi.mocked(vscode.extensions.getExtension).mockReturnValue(undefined);
      const options = makeOptions({ logicApp: true, customCode: false, dataMap: false });
      await createLogicAppWorkspace(mockContext, options, false);
      expect(vscode.extensions.getExtension).not.toHaveBeenCalled();
      expect(await fse.pathExists(getWorkspaceFilePath(options.workspaceName))).toBe(true);
    });

    it('rolls back a partially created v3 mapper project when direct generation fails', async () => {
      const options = makeOptions({ logicApp: false, customCode: false, dataMap: true });
      const failure = new Error('injected v3 mapper failure');
      vi.mocked(dataMapperV3.createDataMapProject).mockImplementationOnce(async (root) => {
        await fse.ensureDir(path.join(root.fsPath, 'Schemas'));
        throw failure;
      });
      await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toBe(failure);
      expect(await fse.readdir(tempDir)).toEqual([]);
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
      expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
    });

    it('ignores stale unselected project inputs', async () => {
      const options = {
        ...makeOptions({ logicApp: false, customCode: false, dataMap: true }),
        logicAppFolderName: '../outside',
        logicAppType: 'old-type',
        functionFolderName: '..',
        targetFramework: 'unsupported',
      };
      await createLogicAppWorkspace(mockContext, options, false);
      expect((await fse.readJson(getWorkspaceFilePath(options.workspaceName))).folders).toEqual([{ name: 'data-map', path: './data-map' }]);
    });

    it.each([
      [WorkflowType.statefulCodeful, ['CreateStatefulWorkflow("ReceiveOrder", workflow)', 'WorkflowActions.BuiltIn.Response(']],
      [WorkflowType.statelessCodeful, ['CreateStatelessWorkflow("ReceiveOrder", workflow)']],
      [WorkflowType.agenticCodeful, ['CreateHttpTrigger()', 'WorkflowActions.BuiltIn.Agent(']],
      [WorkflowType.agentCodeful, ['CreateAgentWorkflow("ReceiveOrder", workflow)', 'CreateConversationalAgentTrigger()']],
    ])('scaffolds the %s template in its own Codeful project', async (workflowType, markers) => {
      vi.mocked(binariesExistSync).mockReturnValue(true);
      const options = {
        ...makeOptions({ logicApp: true, customCode: false, dataMap: false }),
        logicAppType: ProjectType.codeful,
        workflowType,
        logicAppFolderName: 'codeful-src',
        targetFramework: TargetFramework.NetFx,
      };
      await createLogicAppWorkspace(mockContext, options, false);
      const appRoot = path.join(getWorkspaceRootFolder(options.workspaceName), 'codeful-src');
      const tasks = await fse.readJson(path.join(appRoot, '.vscode', 'tasks.json'));
      expect(tasks.tasks.find((task: { label: string }) => task.label === 'func: host start')).toMatchObject({
        dependsOn: 'build',
        options: { cwd: `\${workspaceFolder}/bin/Debug/${TargetFramework.Net10}` },
      });
      expect(JSON.stringify(tasks)).not.toContain('net472');
      expect(options.targetFramework).toBe(TargetFramework.NetFx);
      expect(await fse.pathExists(path.join(getWorkspaceRootFolder(options.workspaceName), 'data-map'))).toBe(false);
      const workflow = await fse.readFile(path.join(appRoot, 'ReceiveOrder.cs'), 'utf8');
      expect(workflow).toContain('namespace Orders');
      expect(workflow).toContain('public class ReceiveOrder : IWorkflowProvider');
      for (const marker of markers) {
        expect(workflow).toContain(marker);
      }
      const csproj = await fse.readFile(path.join(appRoot, 'Orders.csproj'), 'utf8');
      expect(csproj).toContain('<TargetFramework>net10.0</TargetFramework>');
      expect(csproj).toContain(`<PackageReference Include="Microsoft.Azure.Workflows.Sdk" Version="${CodefulSdkVersion.WorkflowsSDK}"/>`);
      expect(csproj).not.toContain('<%= codefulSdkPackageVersion %>');
      const settings = await fse.readJson(path.join(appRoot, 'local.settings.json'));
      expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(TargetFramework.Net10);
      expect(await fse.pathExists(path.join(appRoot, 'Program.cs'))).toBe(true);
      expect(await fse.pathExists(path.join(appRoot, 'nuget.config'))).toBe(false);
      expect(await fse.pathExists(path.join(appRoot, 'ReceiveOrder', 'workflow.json'))).toBe(false);
    });

    it.each([
      { logicApp: true, customCode: true, dataMap: false },
      { logicApp: true, customCode: false, dataMap: true },
      { logicApp: true, customCode: true, dataMap: true },
    ])('rejects Codeful with incompatible project selections before creating files: %j', async (selectedProjects) => {
      const options = {
        ...makeOptions(selectedProjects),
        logicAppType: ProjectType.codeful,
        workflowType: WorkflowType.statefulCodeful,
      };
      await expect(createLogicAppWorkspace(mockContext, options, false)).rejects.toThrow(
        'Codeful Logic Apps cannot be combined with Custom Code, Rules Engine, or Data Map projects.'
      );
      expect(await fse.readdir(tempDir)).toEqual([]);
      expect(dataMapperV3.createDataMapProject).not.toHaveBeenCalled();
    });
  });

  describe('Logic App and Workflow Integration', () => {
    it('should create logic app folder and workflow with correct structure', async () => {
      const workspaceName = 'WorkflowTestWorkspace';
      const logicAppName = 'WorkflowTestApp';
      const workflowName = 'WorkflowTest';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: 'Stateful',
      };

      // Create parent directory
      await fse.ensureDir(workspaceRootFolder);

      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      // Verify logic app folder exists
      const logicAppExists = await fse.pathExists(logicAppFolderPath);
      expect(logicAppExists).toBe(true);

      // Verify workflow folder exists
      const workflowFolderPath = path.join(logicAppFolderPath, workflowName);
      const workflowFolderExists = await fse.pathExists(workflowFolderPath);
      expect(workflowFolderExists).toBe(true);

      // Verify workflow.json exists
      const workflowJsonPath = path.join(workflowFolderPath, 'workflow.json');
      const workflowJsonExists = await fse.pathExists(workflowJsonPath);
      expect(workflowJsonExists).toBe(true);

      // Verify workflow.json content
      const workflowContent = await fse.readJson(workflowJsonPath);
      expect(workflowContent).toHaveProperty('definition');
      expect(workflowContent.definition).toHaveProperty('$schema');
      expect(workflowContent.definition.$schema).toContain('Microsoft.Logic');
      expect(workflowContent.definition).toHaveProperty('actions');
      expect(workflowContent.definition).toHaveProperty('triggers');
      expect(workflowContent.definition.actions).toEqual({});
      expect(workflowContent.definition.triggers).toEqual({});
    });

    it('should create stateful workflow with correct type', async () => {
      const workspaceName = 'StatefulWorkspace';
      const logicAppName = 'StatefulApp';
      const workflowName = 'StatefulWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: 'Stateful',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      expect(workflowContent.kind).toBe('Stateful');
    });

    it('should create stateless workflow with correct type', async () => {
      const workspaceName = 'StatelessWorkspace';
      const logicAppName = 'StatelessApp';
      const workflowName = 'StatelessWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.stateless,
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      expect(workflowContent.kind).toBe('Stateless');
    });

    it('should create workflow with all required definition properties', async () => {
      const workspaceName = 'CompleteWorkspace';
      const logicAppName = 'CompleteApp';
      const workflowName = 'CompleteWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: 'Stateful',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Verify all required definition properties
      expect(workflowContent.definition).toHaveProperty('$schema');
      expect(workflowContent.definition).toHaveProperty('contentVersion');
      expect(workflowContent.definition).toHaveProperty('triggers');
      expect(workflowContent.definition).toHaveProperty('actions');
      expect(workflowContent.definition).toHaveProperty('outputs');
    });
  });

  describe('Lib Folder Integration', () => {
    it('should create lib folder structure in logic app directory', async () => {
      const workspaceName = 'LibFolderWorkspace';
      const logicAppName = 'LibFolderApp';
      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);

      const mockContext: any = {
        projectPath: logicAppFolderPath,
      };

      await fse.ensureDir(logicAppFolderPath);
      await createLibFolder(mockContext);

      // Verify lib folder exists
      const libFolderPath = path.join(logicAppFolderPath, 'lib');
      const libExists = await fse.pathExists(libFolderPath);
      expect(libExists).toBe(true);

      // Verify builtinOperationSdks folder exists
      const builtinOpsPath = path.join(libFolderPath, 'builtinOperationSdks');
      const builtinOpsExists = await fse.pathExists(builtinOpsPath);
      expect(builtinOpsExists).toBe(true);

      // Verify JAR folder exists
      const jarPath = path.join(builtinOpsPath, 'JAR');
      const jarExists = await fse.pathExists(jarPath);
      expect(jarExists).toBe(true);

      // Verify net472 folder exists
      const net472Path = path.join(builtinOpsPath, 'net472');
      const net472Exists = await fse.pathExists(net472Path);
      expect(net472Exists).toBe(true);
    });

    it('should create nested directory structure recursively', async () => {
      const workspaceName = 'NestedLibWorkspace';
      const logicAppName = 'NestedLibApp';
      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);

      const mockContext: any = {
        projectPath: logicAppFolderPath,
      };

      await fse.ensureDir(logicAppFolderPath);
      await createLibFolder(mockContext);

      // Verify all levels of directory structure
      const libPath = path.join(logicAppFolderPath, 'lib');
      const builtinPath = path.join(libPath, 'builtinOperationSdks');
      const jarPath = path.join(builtinPath, 'JAR');
      const netPath = path.join(builtinPath, 'net472');

      const allExist = await Promise.all([
        fse.pathExists(libPath),
        fse.pathExists(builtinPath),
        fse.pathExists(jarPath),
        fse.pathExists(netPath),
      ]);

      expect(allExist.every((exists) => exists)).toBe(true);
    });

    it('should verify directory structure is correct', async () => {
      const workspaceName = 'VerifyLibWorkspace';
      const logicAppName = 'VerifyLibApp';
      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);

      const mockContext: any = {
        projectPath: logicAppFolderPath,
      };

      await fse.ensureDir(logicAppFolderPath);
      await createLibFolder(mockContext);

      // Read directory contents to verify structure
      const libContents = await fse.readdir(path.join(logicAppFolderPath, 'lib'));
      expect(libContents).toContain('builtinOperationSdks');

      const builtinContents = await fse.readdir(path.join(logicAppFolderPath, 'lib', 'builtinOperationSdks'));
      expect(builtinContents).toContain('JAR');
      expect(builtinContents).toContain('net472');
      expect(builtinContents).toHaveLength(2);
    });
  });

  describe('Full Workspace Creation Integration', () => {
    it.each([
      [ProjectType.logicApp, undefined, 'Stateful', 'net10.0'],
      [ProjectType.logicApp, 'net8', 'Stateless', 'net10.0'],
      [ProjectType.logicApp, 'net10.0', 'Stateful', 'net10.0'],
      [ProjectType.rulesEngine, 'net472', 'Stateful', undefined],
      [ProjectType.rulesEngine, undefined, 'Stateful', 'net10.0'],
      [ProjectType.codeful, 'net10.0', WorkflowType.statefulCodeful, 'net10.0'],
      [ProjectType.codeful, undefined, WorkflowType.statefulCodeful, 'net10.0'],
    ])('scaffolds type=%s framework=%s workflow=%s with version=%s', async (logicAppType, targetFramework, workflowType, version) => {
      const options = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'SettingsWorkspace',
        logicAppName: 'SettingsApp',
        logicAppType,
        workflowName: 'SettingsWorkflow',
        workflowType,
        functionFolderName: 'Functions',
        functionName: 'TestFunction',
        functionNamespace: 'TestNamespace',
        targetFramework,
      } as IWebviewProjectContext;

      await createLogicAppWorkspace(mockContext, options, false);

      const appPath = getLogicAppFolderPath(options.workspaceName, options.logicAppName);
      const settings = await fse.readJson(path.join(appPath, 'local.settings.json'));
      expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe(version);
      expect(settings.Values.FUNCTIONS_INPROC_NET8_ENABLED).toBe('1');
      expect(settings.Values.AzureWebJobsStorage).toBe('UseDevelopmentStorage=true');
      expect(settings.IsEncrypted).toBe(false);

      if (logicAppType === ProjectType.codeful) {
        const csproj = await fse.readFile(path.join(appPath, `${options.logicAppName}.csproj`), 'utf8');
        expect(options.targetFramework).toBe(TargetFramework.Net10);
        expect(csproj).toContain('<TargetFramework>net10.0</TargetFramework>');
        expect(csproj).toContain('<PackageReference Include="Microsoft.Azure.Functions.Worker" Version="2.51.0" />');
        expect(csproj).toContain('<PackageReference Include="Microsoft.Azure.Functions.Worker.Sdk" Version="2.0.7" />');
        expect(csproj).not.toContain('Microsoft.Azure.Functions.Worker.Core');
        expect(csproj).toContain(`<PackageReference Include="Microsoft.Azure.Workflows.Sdk" Version="${CodefulSdkVersion.WorkflowsSDK}"/>`);
        expect(csproj).toContain('<PackageReference Include="Microsoft.Azure.Workflows.Sdk" Version="1.0.0-preview.4"/>');
        expect(csproj).not.toContain('<%= codefulSdkPackageVersion %>');
      }
    });

    it('defaults a new regular workspace without a framework selection to .NET 10 custom code', async () => {
      const options = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'RegularDefaultWorkspace',
        logicAppName: 'RegularDefaultApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'DefaultWorkflow',
        workflowType: 'Stateful',
      } as IWebviewProjectContext;

      await createLogicAppWorkspace(mockContext, options, false);

      const appPath = getLogicAppFolderPath(options.workspaceName, options.logicAppName);
      const settings = await fse.readJson(path.join(appPath, 'local.settings.json'));
      expect(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
      expect(settings.IsEncrypted).toBe(false);
      expect(settings.Values.FUNCTIONS_WORKER_RUNTIME).toBe('dotnet');
      expect(settings.Values.FUNCTIONS_INPROC_NET8_ENABLED).toBe('1');
      expect(await fse.pathExists(path.join(appPath, options.workflowName, 'workflow.json'))).toBe(true);
    });

    it('should create complete workspace for standard logic app', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'FullCompleteWorkspace',
        logicAppName: 'FullCompleteApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'FullCompleteWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify workspace file
      const workspacePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspacePath);
      expect(workspaceExists).toBe(true);

      const workspaceContent = await fse.readJson(workspacePath);
      expect(workspaceContent.folders).toHaveLength(1);
      expect(workspaceContent.folders[0].name).toBe(options.logicAppName);

      // Verify logic app folder
      const logicAppPath = getLogicAppFolderPath(options.workspaceName, options.logicAppName);
      const logicAppExists = await fse.pathExists(logicAppPath);
      expect(logicAppExists).toBe(true);

      // Verify workflow
      const workflowPath = path.join(logicAppPath, options.workflowName, 'workflow.json');
      const workflowExists = await fse.pathExists(workflowPath);
      expect(workflowExists).toBe(true);

      // Verify lib folder
      const libPath = path.join(logicAppPath, 'lib', 'builtinOperationSdks');
      const libExists = await fse.pathExists(libPath);
      expect(libExists).toBe(true);
    });

    it('should create workspace with custom code project structure', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'FullCustomCodeWorkspace',
        logicAppName: 'FullCustomCodeApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'FullCustomWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'MyFunctions',
        targetFramework: 'net8',
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify workspace file has both folders
      const workspacePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceContent = await fse.readJson(workspacePath);
      expect(workspaceContent.folders).toHaveLength(2);
      expect(workspaceContent.folders[0].name).toBe(options.logicAppName);
      expect(workspaceContent.folders[1].name).toBe('MyFunctions');
    });

    it('should verify all directories are created for complete workspace', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'AllDirsWorkspace',
        logicAppName: 'AllDirsApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'AllDirsWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const logicAppPath = getLogicAppFolderPath(options.workspaceName, options.logicAppName);

      // List of all expected directories
      const expectedDirs = [
        workspaceRootFolder,
        logicAppPath,
        path.join(logicAppPath, options.workflowName),
        path.join(logicAppPath, 'lib'),
        path.join(logicAppPath, 'lib', 'builtinOperationSdks'),
        path.join(logicAppPath, 'lib', 'builtinOperationSdks', 'JAR'),
        path.join(logicAppPath, 'lib', 'builtinOperationSdks', 'net472'),
      ];

      for (const dir of expectedDirs) {
        const exists = await fse.pathExists(dir);
        expect(exists).toBe(true);
      }
    });
  });

  describe('Custom Code DotNet Version Local Setting', () => {
    const runWorkspaceCreation = async (workspaceName: string, logicAppName: string, targetFramework: string) => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName,
        logicAppName,
        logicAppType: ProjectType.customCode,
        workflowName: 'MyWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'Functions',
        targetFramework,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      return fse.readJson(path.join(logicAppFolderPath, 'local.settings.json'));
    };

    it('writes LOGIC_APPS_CUSTOMCODE_DOTNETVERSION="net8" to the Logic App root local.settings.json when creating a Net8 custom code workspace', async () => {
      const localSettings = await runWorkspaceCreation('Net8WorkspaceSetting', 'Net8WorkspaceApp', 'net8');

      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net8');
    });

    it('writes LOGIC_APPS_CUSTOMCODE_DOTNETVERSION="net10.0" to the Logic App root local.settings.json when creating a Net10 custom code workspace', async () => {
      const localSettings = await runWorkspaceCreation('Net10WorkspaceSetting', 'Net10WorkspaceApp', 'net10.0');

      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
    });

    it('omits LOGIC_APPS_CUSTOMCODE_DOTNETVERSION for a NetFx custom code workspace', async () => {
      const localSettings = await runWorkspaceCreation('NetFxWorkspaceSetting', 'NetFxWorkspaceApp', 'net472');

      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
    });

    it('writes the setting to the Logic App folder (authoritative path), not the workspace root or function folder', async () => {
      const workspaceName = 'AuthoritativePathWorkspace';
      const logicAppName = 'AuthoritativePathApp';
      await runWorkspaceCreation(workspaceName, logicAppName, 'net8');

      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);
      expect(await fse.pathExists(path.join(workspaceRootFolder, 'local.settings.json'))).toBe(false);
      expect(await fse.pathExists(path.join(workspaceRootFolder, 'Functions', 'local.settings.json'))).toBe(false);
    });
  });

  describe('Edge Cases and Validation', () => {
    it('should handle workspace names with special characters', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'Test-Workspace_123',
        logicAppName: 'Test-LogicApp_456',
        logicAppType: ProjectType.logicApp,
        workflowName: 'Test-Workflow_789',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createWorkspaceFiles(options);

      const workspacePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspacePath);
      expect(workspaceExists).toBe(true);

      const workspaceContent = await fse.readJson(workspacePath);
      expect(workspaceContent.folders[0].name).toBe('Test-LogicApp_456');
    });

    it('should create workspace with long names', async () => {
      const longName = 'VeryLongWorkspaceNameThatExceedsNormalLimitsButShouldStillWork';
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: longName,
        logicAppName: longName + 'LogicApp',
        logicAppType: ProjectType.logicApp,
        workflowName: longName + 'Workflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createWorkspaceFiles(options);

      const workspacePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceExists = await fse.pathExists(workspacePath);
      expect(workspaceExists).toBe(true);
    });

    it('should verify workspace file is valid JSON', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'ValidJsonWorkspace',
        logicAppName: 'ValidJsonApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'ValidJsonWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
      } as any;

      await createWorkspaceFiles(options);

      const workspacePath = getWorkspaceFilePath(options.workspaceName);

      // Should not throw when reading JSON
      const workspaceContent = await fse.readJson(workspacePath);
      expect(workspaceContent).toBeDefined();
      expect(typeof workspaceContent).toBe('object');
    });

    it('should verify workflow.json is valid JSON with required fields', async () => {
      const workspaceName = 'ValidationWorkspace';
      const logicAppName = 'ValidationApp';
      const workflowName = 'ValidationWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: 'Stateful',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowPath);

      // Validate JSON structure
      expect(workflowContent).toBeDefined();
      expect(workflowContent).toHaveProperty('definition');
      expect(workflowContent).toHaveProperty('kind');

      // Validate definition has all required fields
      const definition = workflowContent.definition;
      expect(definition).toHaveProperty('$schema');
      expect(definition).toHaveProperty('contentVersion');
      // expect(definition).toHaveProperty('parameters');
      expect(definition).toHaveProperty('triggers');
      expect(definition).toHaveProperty('actions');
      expect(definition).toHaveProperty('outputs');

      // Validate types
      expect(typeof definition.$schema).toBe('string');
      expect(typeof definition.contentVersion).toBe('string');
      // expect(typeof definition.parameters).toBe('object');
      expect(typeof definition.triggers).toBe('object');
      expect(typeof definition.actions).toBe('object');
      expect(typeof definition.outputs).toBe('object');
    });
  });

  describe('Agent and Agentic Workflow Integration', () => {
    it('should create agentic workflow with correct kind and structure', async () => {
      const workspaceName = 'AgenticWorkspace';
      const logicAppName = 'AgenticApp';
      const workflowName = 'AgenticWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.agentic,
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Agentic workflows should have Stateful kind
      expect(workflowContent.kind).toBe('Stateful');

      // Verify agentic workflow has Default_Agent action
      expect(workflowContent.definition.actions).toHaveProperty('Default_Agent');
      const agentAction = workflowContent.definition.actions.Default_Agent;
      expect(agentAction.type).toBe('Agent');
      expect(agentAction.inputs).toHaveProperty('parameters');
      expect(agentAction.inputs.parameters).toHaveProperty('deploymentId');
      expect(agentAction.inputs.parameters).toHaveProperty('messages');
      expect(agentAction.inputs.parameters).toHaveProperty('agentModelType');
      expect(agentAction.inputs.parameters.agentModelType).toBe('AzureOpenAI');

      // Verify model configurations
      expect(agentAction.inputs).toHaveProperty('modelConfigurations');
      expect(agentAction.inputs.modelConfigurations).toHaveProperty('model1');

      // Agentic workflows should have empty triggers and Default_Agent with empty runAfter
      expect(workflowContent.definition.triggers).toEqual({});
      expect(agentAction.runAfter).toEqual({});
    });

    it('should create agent workflow with correct kind and structure', async () => {
      const workspaceName = 'AgentWorkspace';
      const logicAppName = 'AgentApp';
      const workflowName = 'AgentWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.agent,
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Agent workflows should have Agent kind
      expect(workflowContent.kind).toBe('Agent');

      // Verify agent workflow has chat session trigger
      expect(workflowContent.definition.triggers).toHaveProperty('When_a_new_chat_session_starts');
      const chatTrigger = workflowContent.definition.triggers.When_a_new_chat_session_starts;
      expect(chatTrigger.type).toBe('Request');
      expect(chatTrigger.kind).toBe('Agent');

      // Verify Default_Agent action exists and has runAfter pointing to trigger
      expect(workflowContent.definition.actions).toHaveProperty('Default_Agent');
      const agentAction = workflowContent.definition.actions.Default_Agent;
      expect(agentAction.type).toBe('Agent');
      expect(agentAction.runAfter).toHaveProperty('When_a_new_chat_session_starts');
      expect(agentAction.runAfter.When_a_new_chat_session_starts).toEqual(['Succeeded']);
    });

    it('should verify agentic workflow has agent model settings', async () => {
      const workspaceName = 'AgenticSettingsWorkspace';
      const logicAppName = 'AgenticSettingsApp';
      const workflowName = 'AgenticWithSettings';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.agentic,
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, workflowName, 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      const agentAction = workflowContent.definition.actions.Default_Agent;
      expect(agentAction.inputs.parameters).toHaveProperty('agentModelSettings');
      expect(agentAction.inputs.parameters.agentModelSettings).toHaveProperty('agentHistoryReductionSettings');
      expect(agentAction.inputs.parameters.agentModelSettings.agentHistoryReductionSettings).toEqual({
        agentHistoryReductionType: 'maximumTokenCountReduction',
        maximumTokenCount: 128000,
      });
    });

    it('should verify agent workflow has tools property', async () => {
      const workspaceName = 'TestWorkspace';
      const logicAppName = 'TestLogicApp';
      const workflowName = 'AgentWithTools';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.agent,
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, 'AgentWithTools', 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      const agentAction = workflowContent.definition.actions.Default_Agent;
      expect(agentAction).toHaveProperty('tools');
      expect(agentAction).toHaveProperty('limit');
      expect(typeof agentAction.tools).toBe('object');
      expect(typeof agentAction.limit).toBe('object');
    });
  });

  describe('Workflow Content Varies by Project Type', () => {
    it('should create standard logic app workflow with empty actions and triggers', async () => {
      const workspaceName = 'TestWorkspace';
      const logicAppName = 'TestLogicApp';
      const workflowName = 'StandardWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.stateful,
        logicAppType: ProjectType.logicApp,
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, 'StandardWorkflow', 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Standard logic app should have empty actions and triggers
      expect(workflowContent.definition.actions).toEqual({});
      expect(workflowContent.definition.triggers).toEqual({});
      expect(workflowContent.kind).toBe('Stateful');
    });

    it('should create custom code workflow with InvokeFunction action', async () => {
      const workspaceName = 'CustomCodeWorkspace';
      const logicAppName = 'CustomCodeApp';
      const workflowName = 'CustomCodeWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.stateful,
        logicAppType: ProjectType.customCode,
        functionName: 'MyCustomFunction',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, 'CustomCodeWorkflow', 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Custom code should have InvokeFunction action
      expect(workflowContent.definition.actions).toHaveProperty('Call_a_local_function_in_this_logic_app');
      const invokeAction = workflowContent.definition.actions.Call_a_local_function_in_this_logic_app;
      expect(invokeAction.type).toBe('InvokeFunction');
      expect(invokeAction.inputs).toHaveProperty('functionName');
      expect(invokeAction.inputs.functionName).toBe('MyCustomFunction');
      expect(invokeAction.inputs).toHaveProperty('parameters');
      expect(invokeAction.inputs.parameters).toHaveProperty('zipCode');
      expect(invokeAction.inputs.parameters).toHaveProperty('temperatureScale');

      // Should have Response action
      expect(workflowContent.definition.actions).toHaveProperty('Response');
      const responseAction = workflowContent.definition.actions.Response;
      expect(responseAction.type).toBe('Response');
      expect(responseAction.kind).toBe('http');
      expect(responseAction.runAfter).toHaveProperty('Call_a_local_function_in_this_logic_app');

      // Should have HTTP request trigger
      expect(workflowContent.definition.triggers).toHaveProperty('When_a_HTTP_request_is_received');
      const httpTrigger = workflowContent.definition.triggers.When_a_HTTP_request_is_received;
      expect(httpTrigger.type).toBe('Request');
      expect(httpTrigger.kind).toBe('Http');
    });

    it('should create rules engine workflow with rules function invocation', async () => {
      const workspaceName = 'RulesWorkspace';
      const logicAppName = 'RulesApp';
      const workflowName = 'RulesWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.stateful,
        logicAppType: ProjectType.rulesEngine,
        functionName: 'MyRulesFunction',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, 'RulesWorkflow', 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Rules engine should have specific InvokeFunction action
      expect(workflowContent.definition.actions).toHaveProperty('Call_a_local_rules_function_in_this_logic_app');
      const rulesAction = workflowContent.definition.actions.Call_a_local_rules_function_in_this_logic_app;
      expect(rulesAction.type).toBe('InvokeFunction');
      expect(rulesAction.inputs).toHaveProperty('functionName');
      expect(rulesAction.inputs.functionName).toBe('MyRulesFunction');

      // Verify rules-specific parameters
      expect(rulesAction.inputs.parameters).toHaveProperty('ruleSetName');
      expect(rulesAction.inputs.parameters).toHaveProperty('documentType');
      expect(rulesAction.inputs.parameters).toHaveProperty('inputXml');
      expect(rulesAction.inputs.parameters).toHaveProperty('purchaseAmount');
      expect(rulesAction.inputs.parameters).toHaveProperty('zipCode');
      expect(rulesAction.inputs.parameters.ruleSetName).toBe('SampleRuleSet');

      // Should have Response action
      expect(workflowContent.definition.actions).toHaveProperty('Response');
      const responseAction = workflowContent.definition.actions.Response;
      expect(responseAction.runAfter).toHaveProperty('Call_a_local_rules_function_in_this_logic_app');

      // Should have HTTP request trigger
      expect(workflowContent.definition.triggers).toHaveProperty('When_a_HTTP_request_is_received');
    });

    it('should verify custom code workflow parameters are correctly set', async () => {
      const workspaceName = 'CustomCodeWorkspace';
      const logicAppName = 'CustomApp';
      const workflowName = 'CustomWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.stateless,
        logicAppType: ProjectType.customCode,
        functionName: 'WeatherFunction',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, 'CustomWorkflow', 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      // Verify workflow is stateless
      expect(workflowContent.kind).toBe('Stateless');

      // Verify function parameters match expected template
      const invokeAction = workflowContent.definition.actions.Call_a_local_function_in_this_logic_app;
      expect(invokeAction.inputs.parameters.zipCode).toBe(85396);
      expect(invokeAction.inputs.parameters.temperatureScale).toBe('Celsius');
    });

    it('should verify rules engine workflow has XML input parameter', async () => {
      const workspaceName = 'RulesEngineWorkspace';
      const logicAppName = 'RulesApp';
      const workflowName = 'XmlRulesWorkflow';

      const logicAppFolderPath = getLogicAppFolderPath(workspaceName, logicAppName);
      const workspaceRootFolder = getWorkspaceRootFolder(workspaceName);

      const mockContextIntegration: any = {
        logicAppName: logicAppName,
        projectPath: logicAppFolderPath,
        workflowName: workflowName,
        workflowType: WorkflowType.stateful,
        logicAppType: ProjectType.rulesEngine,
        functionName: 'RulesProcessor',
      };

      await fse.ensureDir(workspaceRootFolder);
      await createLogicAppAndWorkflow(mockContextIntegration, logicAppFolderPath, mockContext);

      const workflowJsonPath = path.join(logicAppFolderPath, 'XmlRulesWorkflow', 'workflow.json');
      const workflowContent = await fse.readJson(workflowJsonPath);

      const rulesAction = workflowContent.definition.actions.Call_a_local_rules_function_in_this_logic_app;
      const xmlInput = rulesAction.inputs.parameters.inputXml;

      // Verify XML content exists and contains expected schema
      expect(typeof xmlInput).toBe('string');
      expect(xmlInput).toContain('ns0:Root');
      expect(xmlInput).toContain('SchemaUser');
      expect(xmlInput).toContain('UserDetails');
      expect(xmlInput).toContain('Age');
      expect(xmlInput).toContain('Status');
    });
  });

  describe('DevContainer Workspace Creation', () => {
    it('should create .devcontainer folder at workspace root when isDevContainerProject is true', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'DevContainerWorkspace',
        logicAppName: 'DevContainerApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'TestWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
        isDevContainerProject: true,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify .devcontainer folder exists at workspace root (same level as .code-workspace file)
      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const devContainerPath = path.join(workspaceRootFolder, devContainerFolderName);
      const devContainerExists = await fse.pathExists(devContainerPath);
      expect(devContainerExists).toBe(true);

      // Verify devcontainer.json exists inside .devcontainer folder
      const devContainerJsonPath = path.join(devContainerPath, devContainerFileName);
      const devContainerJsonExists = await fse.pathExists(devContainerJsonPath);
      expect(devContainerJsonExists).toBe(true);

      // Verify devcontainer.json has required properties
      const devContainerContent = await fse.readJson(devContainerJsonPath);
      expect(devContainerContent).toHaveProperty('name');
      expect(devContainerContent).toHaveProperty('image');
      expect(devContainerContent).toHaveProperty('customizations');
    });

    it('should add .devcontainer folder to workspace file when isDevContainerProject is true', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'DevContainerWorkspaceFile',
        logicAppName: 'DevContainerAppFile',
        logicAppType: ProjectType.logicApp,
        workflowName: 'TestWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
        isDevContainerProject: true,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify workspace file includes .devcontainer folder
      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceContent = await fse.readJson(workspaceFilePath);

      expect(workspaceContent.folders).toHaveLength(2);

      // Find the .devcontainer folder entry
      const devContainerFolder = workspaceContent.folders.find((folder: any) => folder.path === devContainerFolderName);
      expect(devContainerFolder).toBeDefined();
      expect(devContainerFolder.name).toBe(devContainerFolderName);
      expect(devContainerFolder.path).toBe(devContainerFolderName);
    });

    it('should not create .devcontainer folder when isDevContainerProject is false', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'NonDevContainerWorkspace',
        logicAppName: 'NonDevContainerApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'TestWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
        isDevContainerProject: false,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify .devcontainer folder does NOT exist
      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const devContainerPath = path.join(workspaceRootFolder, devContainerFolderName);
      const devContainerExists = await fse.pathExists(devContainerPath);
      expect(devContainerExists).toBe(false);

      // Verify workspace file does NOT include .devcontainer folder
      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceContent = await fse.readJson(workspaceFilePath);

      expect(workspaceContent.folders).toHaveLength(1);
      expect(workspaceContent.folders[0].name).toBe('NonDevContainerApp');
    });

    it('should not create .devcontainer folder when isDevContainerProject is undefined', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'UndefinedDevContainerWorkspace',
        logicAppName: 'UndefinedDevContainerApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'TestWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
        // isDevContainerProject not set (undefined)
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify .devcontainer folder does NOT exist
      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const devContainerPath = path.join(workspaceRootFolder, devContainerFolderName);
      const devContainerExists = await fse.pathExists(devContainerPath);
      expect(devContainerExists).toBe(false);
    });

    it('should create .devcontainer at workspace root, not inside logic app folder', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'DevContainerLocationWorkspace',
        logicAppName: 'DevContainerLocationApp',
        logicAppType: ProjectType.logicApp,
        workflowName: 'TestWorkflow',
        workflowType: 'Stateful',
        targetFramework: 'net8',
        isDevContainerProject: true,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const logicAppFolderPath = getLogicAppFolderPath(options.workspaceName, options.logicAppName);

      // Verify .devcontainer is at workspace root
      const devContainerAtRoot = path.join(workspaceRootFolder, devContainerFolderName);
      const devContainerAtRootExists = await fse.pathExists(devContainerAtRoot);
      expect(devContainerAtRootExists).toBe(true);

      // Verify .devcontainer is NOT inside logic app folder
      const devContainerInLogicApp = path.join(logicAppFolderPath, devContainerFolderName);
      const devContainerInLogicAppExists = await fse.pathExists(devContainerInLogicApp);
      expect(devContainerInLogicAppExists).toBe(false);

      // Verify .code-workspace file is at workspace root (same level as .devcontainer)
      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceFileExists = await fse.pathExists(workspaceFilePath);
      expect(workspaceFileExists).toBe(true);

      // Verify logic app folder is at workspace root (same level as .devcontainer)
      const logicAppExists = await fse.pathExists(logicAppFolderPath);
      expect(logicAppExists).toBe(true);

      // All three should be siblings at the workspace root
      const workspaceRootContents = await fse.readdir(workspaceRootFolder);
      expect(workspaceRootContents).toContain(devContainerFolderName);
      expect(workspaceRootContents).toContain(options.logicAppName);
      expect(workspaceRootContents).toContain(`${options.workspaceName}.code-workspace`);
    });

    it('should create devcontainer with custom code project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'CustomCodeDevContainer',
        logicAppName: 'CustomCodeDevApp',
        logicAppType: ProjectType.customCode,
        workflowName: 'CustomWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'CustomFunctions',
        targetFramework: 'net8',
        isDevContainerProject: true,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify .devcontainer exists
      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const devContainerPath = path.join(workspaceRootFolder, devContainerFolderName);
      const devContainerExists = await fse.pathExists(devContainerPath);
      expect(devContainerExists).toBe(true);

      // Verify workspace file includes both logic app, function folder, and .devcontainer
      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceContent = await fse.readJson(workspaceFilePath);

      expect(workspaceContent.folders).toHaveLength(3);
      expect(workspaceContent.folders.some((f: any) => f.name === 'CustomCodeDevApp')).toBe(true);
      expect(workspaceContent.folders.some((f: any) => f.name === 'CustomFunctions')).toBe(true);
      expect(workspaceContent.folders.some((f: any) => f.name === devContainerFolderName)).toBe(true);
    });

    it('should create devcontainer with rules engine project', async () => {
      const options: IWebviewProjectContext = {
        workspaceProjectPath: { fsPath: tempDir } as vscode.Uri,
        workspaceName: 'RulesDevContainer',
        logicAppName: 'RulesDevApp',
        logicAppType: ProjectType.rulesEngine,
        workflowName: 'RulesWorkflow',
        workflowType: 'Stateful',
        functionFolderName: 'RulesFunctions',
        targetFramework: TargetFramework.NetFx,
        isDevContainerProject: true,
      } as any;

      await createLogicAppWorkspace(mockContext, options, false);

      // Verify .devcontainer exists
      const workspaceRootFolder = getWorkspaceRootFolder(options.workspaceName);
      const devContainerPath = path.join(workspaceRootFolder, devContainerFolderName);
      const devContainerExists = await fse.pathExists(devContainerPath);
      expect(devContainerExists).toBe(true);

      // Verify workspace file structure
      const workspaceFilePath = getWorkspaceFilePath(options.workspaceName);
      const workspaceContent = await fse.readJson(workspaceFilePath);

      expect(workspaceContent.folders).toHaveLength(3);
      expect(workspaceContent.folders.some((f: any) => f.name === 'RulesDevApp')).toBe(true);
      expect(workspaceContent.folders.some((f: any) => f.name === 'RulesFunctions')).toBe(true);
      expect(workspaceContent.folders.some((f: any) => f.name === devContainerFolderName)).toBe(true);
    });
  });
});
