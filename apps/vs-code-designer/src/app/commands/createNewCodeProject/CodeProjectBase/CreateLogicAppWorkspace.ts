import {
  artifactsDirectory,
  devContainerFolderName,
  builtinOperationSdksFolderName,
  funcIgnoreFileName,
  gitignoreFileName,
  hostFileName,
  jarFolderName,
  libDirectory,
  localSettingsFileName,
  rulesDirectory,
  schemasDirectory,
  testsDirectoryName,
  vscodeCommand,
  vscodeFolderName,
  workflowFileName,
  CodefulSdkVersion,
} from '../../../../constants';
import { localize } from '../../../../localize';
import { ext } from '../../../../extensionVariables';
import { createArtifactsFolder } from '../../../utils/codeless/artifacts';
import { addLocalFuncTelemetry } from '../../../utils/funcCoreTools/funcVersion';
import { getAssetPath, getRuleSetTemplatePath, getWorkspaceTemplatePath } from '../../../utils/assets';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import * as fse from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { gitInit, isGitInstalled, isInsideRepo } from '../../../utils/git';
import { writeFormattedJson } from '../../../utils/fs';
import { generateHostJson, generateLocalSettingsJson } from '../../../projectConsistency/fileGenerators';
import { getCodelessWorkflowTemplate } from '../../../utils/codeless/templates';
import { CreateFunctionAppFiles } from './CreateFunctionAppFiles';
import type { IFunctionWizardContext, ITargetDirectory, IWebviewProjectContext, StandardApp } from '@microsoft/vscode-extension-logic-apps';
import {
  FuncVersion,
  OpenBehavior,
  ProjectType,
  TargetFramework,
  WorkflowType,
  isCsharpIdentifier,
  isCsharpNamespace,
} from '@microsoft/vscode-extension-logic-apps';
import { createDevContainerContents, createLogicAppVsCodeContents } from './CreateLogicAppVSCodeContents';
import { logicAppPackageProcessing, unzipLogicAppPackageIntoWorkspace } from '../../../utils/cloudToLocalUtils';
import { addCustomCodeDotNetVersionSetting, getLocalSettingsProjectConfig } from '../../../utils/appSettings/localSettings';
import { ensureLocalSettingsFile } from '../../../projectConsistency/projectFilesConsistency';
import { createDataMapProject, dataMapperV3ViewType, forgetDataMapToOpen, rememberDataMapToOpen } from '../../../utils/mapper';

export async function createRulesFiles(context: IFunctionWizardContext): Promise<void> {
  if (context.projectType === ProjectType.rulesEngine) {
    // SampleRuleSet.xml
    const sampleRuleSetPath = getRuleSetTemplatePath('SampleRuleSet');
    const sampleRuleSetXMLPath = path.join(context.projectPath, artifactsDirectory, rulesDirectory, 'SampleRuleSet.xml');
    const sampleRuleSetXMLContent = await fse.readFile(sampleRuleSetPath, 'utf-8');
    const sampleRuleSetXMLFileContent = sampleRuleSetXMLContent.replace(/<%= methodName %>/g, String(context.functionAppName));
    await fse.writeFile(sampleRuleSetXMLPath, sampleRuleSetXMLFileContent);

    // SchemaUser.xsd
    const schemaUserPath = getRuleSetTemplatePath('SchemaUser');
    const schemaUserXSDPath = path.join(context.projectPath, artifactsDirectory, schemasDirectory, 'SchemaUser.xsd');
    const schemaUserXSDContent = await fse.readFile(schemaUserPath, 'utf-8');
    await fse.writeFile(schemaUserXSDPath, schemaUserXSDContent);
  }
}

export async function createLibFolder(context: IFunctionWizardContext): Promise<void> {
  fse.mkdirSync(path.join(context.projectPath, libDirectory, builtinOperationSdksFolderName, jarFolderName), { recursive: true });
  fse.mkdirSync(path.join(context.projectPath, libDirectory, builtinOperationSdksFolderName, 'net472'), { recursive: true });
}

export async function createLogicAppAndWorkflow(
  webviewProjectContext: IWebviewProjectContext,
  logicAppFolderPath: string,
  context: IActionContext
) {
  const { logicAppType, workflowType, functionName, workflowName, logicAppName } = webviewProjectContext;

  context.telemetry.properties.logicAppType = logicAppType || 'logicApp';
  context.telemetry.properties.workflowType = workflowType || 'unknown';

  await fse.ensureDir(logicAppFolderPath);
  if (logicAppType === ProjectType.codeful) {
    await createCodefulWorkflowFile(logicAppFolderPath, logicAppName, workflowName, workflowType);
  } else {
    const codelessWorkflowType = workflowType ?? WorkflowType.stateful;
    const codelessDefinition: StandardApp = getCodelessWorkflowTemplate(logicAppType, codelessWorkflowType, functionName);
    const logicAppWorkflowFolderPath = path.join(logicAppFolderPath, workflowName);
    await fse.ensureDir(logicAppWorkflowFolderPath);

    const workflowJsonFullPath: string = path.join(logicAppWorkflowFolderPath, workflowFileName);
    await writeFormattedJson(workflowJsonFullPath, codelessDefinition);
  }
}

const legacyAddWorkflowCallRegex = /^[ \t]*[A-Za-z_]\w*\.AddWorkflow\(\);\r?\n?/gm;

/**
 * Removes old static workflow registration calls from Program.cs.
 */
export const repairCodefulProgramFile = async (programFilePath: string): Promise<void> => {
  const programContent = await fse.readFile(programFilePath, 'utf-8');
  const updatedContent = programContent.replace(legacyAddWorkflowCallRegex, '');

  if (updatedContent === programContent) {
    return;
  }

  await fse.writeFile(programFilePath, updatedContent);
};

const getCodefulWorkflowTemplateFileName = (workflowType: WorkflowType | undefined): string => {
  switch (workflowType) {
    case WorkflowType.statefulCodeful:
      return 'StatefulCodefulWorkflow';
    case WorkflowType.statelessCodeful:
      return 'StatelessCodefulWorkflow';
    case WorkflowType.agenticCodeful:
      return 'AgenticCodefulWorkflow';
    case WorkflowType.agentCodeful:
      return 'AgentCodefulWorkflow';
    default:
      throw new Error(`Unsupported codeful workflow type: ${workflowType}`);
  }
};

export const createCodefulWorkflowFile = async (
  logicAppFolderPath: string,
  logicAppName: string,
  workflowName: string,
  workflowType: WorkflowType | undefined
) => {
  const workflowTemplateFileName = getCodefulWorkflowTemplateFileName(workflowType);

  // Create the workflow-specific .cs file
  const capitalizedWorkflowName = (workflowName.charAt(0).toUpperCase() + workflowName.slice(1)).replace(/-/g, '_');
  const templateCSPath = getAssetPath('CodefulProjectTemplate', workflowTemplateFileName);
  const templateCSContent = (await fse.readFile(templateCSPath, 'utf-8'))
    .replace(/<%= logicAppNamespace %>/g, `${logicAppName}`)
    .replace(/<%= flowNameClass %>/g, `${capitalizedWorkflowName}`)
    .replace(/<%= flowName %>/g, `"${workflowName}"`);

  // Generate workflow file with workflow name, not Program.cs
  const csFilePath = path.join(logicAppFolderPath, `${workflowName}.cs`);
  await fse.writeFile(csFilePath, templateCSContent);

  // Create or update Program.cs with the shared entry point
  const programFilePath = path.join(logicAppFolderPath, 'Program.cs');
  if (await fse.pathExists(programFilePath)) {
    await repairCodefulProgramFile(programFilePath);
  } else {
    // Create new Program.cs
    const templateProgramPath = getAssetPath('CodefulProjectTemplate', 'ProgramFile');
    const templateProgramContent = await fse.readFile(templateProgramPath, 'utf-8');
    const programContent = templateProgramContent.replace(/<%= logicAppNamespace %>/g, `${logicAppName}`);
    await fse.writeFile(programFilePath, programContent);

    // Create the .csproj file (only for first workflow)
    const templateProjPath = getAssetPath('CodefulProjectTemplate', 'CodefulProj');
    const templateProjContent = (await fse.readFile(templateProjPath, 'utf-8')).replace(
      /<%= codefulSdkPackageVersion %>/g,
      CodefulSdkVersion.WorkflowsSDK
    );
    const csprojFilePath = path.join(logicAppFolderPath, `${logicAppName}.csproj`);
    await fse.writeFile(csprojFilePath, templateProjContent);
  }
};

export async function createLocalConfigurationFiles(
  webviewProjectContext: IWebviewProjectContext,
  logicAppFolderPath: string
): Promise<void> {
  const { logicAppType, targetFramework } = webviewProjectContext;
  const funcignore: string[] = [
    '__blobstorage__',
    '__queuestorage__',
    '__azurite_db*__.json',
    '.git*',
    vscodeFolderName,
    localSettingsFileName,
    '.debug',
    'workflow-designtime',
  ];
  const detectedConfig = await getLocalSettingsProjectConfig(logicAppFolderPath);
  const localSettingsJson = generateLocalSettingsJson(logicAppFolderPath, {
    ...detectedConfig,
    customCodeTargetFramework: targetFramework ?? detectedConfig.customCodeTargetFramework,
    projectType: logicAppType,
  });

  if (logicAppType !== ProjectType.logicApp) {
    funcignore.push('global.json');
  }

  if (logicAppType === ProjectType.codeful) {
    funcignore.push('.nuget', 'obj', 'bin');
  }

  const hostJsonPath: string = path.join(logicAppFolderPath, hostFileName);
  await writeFormattedJson(hostJsonPath, generateHostJson());

  const localSettingsJsonPath: string = path.join(logicAppFolderPath, localSettingsFileName);
  await writeFormattedJson(localSettingsJsonPath, localSettingsJson);

  const gitignorePath = path.join(logicAppFolderPath, gitignoreFileName);
  const gitIgnoreFile = 'GitIgnoreFile';
  const templatePath = getWorkspaceTemplatePath(gitIgnoreFile);
  await fse.copyFile(templatePath, gitignorePath);

  const funcIgnorePath: string = path.join(logicAppFolderPath, funcIgnoreFileName);
  await fse.writeFile(funcIgnorePath, funcignore.sort().join(os.EOL));
}

export async function createWorkspaceFiles(webviewProjectContext: IWebviewProjectContext): Promise<void> {
  const { workspaceProjectPath, workspaceName, logicAppName, functionFolderName, logicAppType } = webviewProjectContext;

  // Validate that workspaceProjectPath exists and has required properties
  if (!workspaceProjectPath || !workspaceProjectPath.fsPath) {
    const errorMessage = `[CreateWorkspaceFiles] Invalid workspaceProjectPath: ${JSON.stringify(
      {
        hasWorkspaceProjectPath: !!workspaceProjectPath,
        workspaceProjectPathType: typeof workspaceProjectPath,
        workspaceProjectPathValue: workspaceProjectPath,
        contextKeys: Object.keys(webviewProjectContext || {}),
      },
      null,
      2
    )}`;
    ext.outputChannel.appendLog(errorMessage);
    throw new Error(`workspaceProjectPath is required and must have an fsPath property. Received: ${JSON.stringify(workspaceProjectPath)}`);
  }

  if (webviewProjectContext.selectedProjects !== undefined) {
    const options = await validateSelectedProjects(webviewProjectContext);
    const workspaceFolder = path.join(options.workspaceProjectPath.fsPath, options.workspaceName);
    await fse.mkdir(workspaceFolder);
    try {
      await writeSelectedProjectsWorkspaceFile(options, workspaceFolder);
    } catch (error) {
      await fse.remove(workspaceFolder);
      throw error;
    }
    return;
  }

  //Create the workspace folder
  const workspaceFolder = path.join(workspaceProjectPath.fsPath, workspaceName);
  await fse.ensureDir(workspaceFolder);

  // Create the workspace .code-workspace file
  const workspaceFilePath = path.join(workspaceFolder, `${workspaceName}.code-workspace`);
  const workspaceFolders = [];
  workspaceFolders.push({ name: logicAppName, path: `./${logicAppName}` });

  // push functions folder
  if (logicAppType !== ProjectType.logicApp && logicAppType !== ProjectType.codeful) {
    workspaceFolders.push({ name: functionFolderName, path: `./${functionFolderName}` });
  }

  // Add .devcontainer folder for devcontainer projects
  if (webviewProjectContext.isDevContainerProject) {
    workspaceFolders.push({ name: devContainerFolderName, path: devContainerFolderName });
  }

  const workspaceData = {
    folders: workspaceFolders,
  };
  await fse.writeJson(workspaceFilePath, workspaceData, { spaces: 2 });
}

const validateProjectSegment: (value: unknown, field: string) => asserts value is string = (value, field) => {
  if (
    typeof value !== 'string' ||
    value.length > 240 ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_. -]*$/.test(value) ||
    /[. ]$/.test(value) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)
  ) {
    throw new Error(`${field} must be a valid single folder or project name.`);
  }
};

type SelectedProjectOptions = IWebviewProjectContext & {
  selectedProjects: NonNullable<IWebviewProjectContext['selectedProjects']>;
  logicAppFolderName: string;
  functionFolderName: string;
  customCodeType: NonNullable<IWebviewProjectContext['customCodeType']>;
  openBehavior: OpenBehavior;
};

const validateSelectedProjects = async (
  options: IWebviewProjectContext,
  currentWorkspaceRoot?: string
): Promise<SelectedProjectOptions> => {
  const selected = options.selectedProjects;
  if (
    !selected ||
    typeof selected.logicApp !== 'boolean' ||
    typeof selected.customCode !== 'boolean' ||
    typeof selected.dataMap !== 'boolean' ||
    !(selected.logicApp || selected.customCode || selected.dataMap)
  ) {
    throw new Error('Select at least one project, with boolean logicApp, customCode, and dataMap selections.');
  }

  if (!currentWorkspaceRoot) {
    validateProjectSegment(options.workspaceName, 'workspaceName');
  }
  if (typeof options.workspaceProjectPath?.fsPath !== 'string' || !path.isAbsolute(options.workspaceProjectPath.fsPath)) {
    throw new Error('workspaceProjectPath must be an absolute local directory path.');
  }
  const normalized: SelectedProjectOptions = {
    ...options,
    selectedProjects: selected,
    logicAppFolderName: selected.logicApp ? (options.logicAppFolderName ?? options.logicAppName) : 'logic-app',
    functionFolderName: selected.customCode ? (options.functionFolderName ?? 'custom-code') : 'custom-code',
    dataMapFolderName: selected.dataMap ? (options.dataMapFolderName ?? 'data-map') : 'data-map',
    customCodeType: selected.customCode ? (options.customCodeType ?? ProjectType.customCode) : ProjectType.customCode,
    openBehavior: options.openBehavior ?? OpenBehavior.openInNewWindow,
  };
  const supportedOpenBehaviors: string[] = [OpenBehavior.openInNewWindow, OpenBehavior.openInCurrentWindow, OpenBehavior.dontOpen];
  if (!supportedOpenBehaviors.includes(normalized.openBehavior)) {
    throw new Error('Unsupported workspace openBehavior.');
  }
  if (options.isDevContainerProject) {
    throw new Error('Dev containers are not supported by the selected-project workspace wizard.');
  }
  const folders: string[] = [];
  if (selected.logicApp) {
    validateProjectSegment(options.logicAppName, 'logicAppName');
    validateProjectSegment(normalized.logicAppFolderName, 'logicAppFolderName');
    folders.push(normalized.logicAppFolderName);
    if (options.logicAppType !== ProjectType.logicApp && options.logicAppType !== ProjectType.codeful) {
      throw new Error('logicAppType must be logicApp or codeful.');
    }
    const workflowType: string | undefined = options.workflowType;
    const stateful = workflowType === WorkflowType.stateful || workflowType === 'Stateful';
    const stateless = workflowType === WorkflowType.stateless || workflowType === 'Stateless';
    if (options.logicAppType === ProjectType.codeful) {
      if (selected.customCode || selected.dataMap) {
        throw new Error('Codeful Logic Apps cannot be combined with Custom Code, Rules Engine, or Data Map projects.');
      }
      normalized.workflowType = stateful ? WorkflowType.statefulCodeful : stateless ? WorkflowType.statelessCodeful : options.workflowType;
      getCodefulWorkflowTemplateFileName(normalized.workflowType);
      if (!isCsharpNamespace(options.logicAppName)) {
        throw new Error('Codeful logicAppName must be a valid C# namespace.');
      }
      if (!isCsharpIdentifier(options.workflowName) || options.workflowName.toLowerCase() === 'program') {
        throw new Error('Codeful workflowName must be a C# identifier other than Program.');
      }
    } else {
      if (!stateful && !stateless && workflowType !== WorkflowType.agentic && workflowType !== WorkflowType.agent) {
        throw new Error('Select a Stateful, Stateless, Autonomous agents, or Conversational agents workflow.');
      }
      normalized.workflowType = stateful ? WorkflowType.stateful : stateless ? WorkflowType.stateless : options.workflowType;
    }
    validateProjectSegment(options.workflowName, 'workflowName');
    if (['artifacts', 'lib', 'bin', 'obj', 'workflow-designtime'].includes(options.workflowName.toLowerCase())) {
      throw new Error('workflowName collides with a reserved project folder.');
    }
  }
  if (selected.customCode) {
    validateProjectSegment(normalized.functionFolderName, 'functionFolderName');
    folders.push(normalized.functionFolderName);
    if (normalized.customCodeType !== ProjectType.customCode && normalized.customCodeType !== ProjectType.rulesEngine) {
      throw new Error('Select customCode or rulesEngine.');
    }
    if (options.targetFramework === undefined || !Object.values(TargetFramework).includes(options.targetFramework)) {
      throw new Error('Unsupported targetFramework.');
    }
    if (normalized.customCodeType === ProjectType.rulesEngine && options.targetFramework !== TargetFramework.NetFx) {
      throw new Error('Rules Engine supports only net472.');
    }
    validateProjectSegment(options.functionName, 'functionName');
    if (!isCsharpIdentifier(options.functionName) || options.functionName.toLowerCase() === 'program') {
      throw new Error('functionName must be a C# identifier other than Program.');
    }
    if (normalized.customCodeType === ProjectType.customCode && options.functionName === 'Run') {
      throw new Error('functionName must not be Run because it collides with the generated Run method.');
    }
    if (typeof options.functionNamespace !== 'string' || !isCsharpNamespace(options.functionNamespace)) {
      throw new Error('functionNamespace must be a valid C# namespace.');
    }
    if (normalized.customCodeType === ProjectType.rulesEngine && options.functionName.toLowerCase() === 'contosopurchase') {
      throw new Error('functionName collides with the Rules Engine sample class.');
    }
  }
  if (selected.dataMap) {
    validateProjectSegment(options.dataMapName, 'dataMapName');
    if (typeof normalized.dataMapFolderName !== 'string' || normalized.dataMapFolderName.length > 240) {
      throw new Error('dataMapFolderName must be a valid relative project path.');
    }
    for (const segment of normalized.dataMapFolderName.split('/')) {
      validateProjectSegment(segment, 'dataMapFolderName');
    }
    folders.push(normalized.dataMapFolderName);
  }
  const uniqueFolders = new Set(folders.map((folder) => folder.toLowerCase()));
  const workspaceFile = `${options.workspaceName}.code-workspace`.toLowerCase();
  const overlappingFolders = [...uniqueFolders].some(
    (folder) =>
      (!currentWorkspaceRoot && folder.split('/')[0] === workspaceFile) ||
      [...uniqueFolders].some((otherFolder) => folder !== otherFolder && folder.startsWith(`${otherFolder}/`))
  );
  if (uniqueFolders.size !== folders.length || overlappingFolders) {
    throw new Error('Selected project folders must be distinct and cannot collide with the workspace file.');
  }
  if (!(await fse.stat(options.workspaceProjectPath.fsPath)).isDirectory()) {
    throw new Error('workspaceProjectPath must be an existing directory.');
  }
  if (!currentWorkspaceRoot && (await fse.pathExists(path.join(options.workspaceProjectPath.fsPath, options.workspaceName)))) {
    throw new Error('The workspace destination already exists. Choose a new workspace name.');
  }
  return normalized;
};

const writeSelectedProjectsWorkspaceFile = async (options: SelectedProjectOptions, workspaceFolder: string): Promise<void> => {
  const folders = [];
  if (options.selectedProjects.logicApp) {
    folders.push({ name: options.logicAppName, path: `./${options.logicAppFolderName}` });
  }
  if (options.selectedProjects.customCode) {
    folders.push({ name: options.functionFolderName, path: `./${options.functionFolderName}` });
  }
  if (options.selectedProjects.dataMap) {
    folders.push({ name: path.posix.basename(options.dataMapFolderName), path: `./${options.dataMapFolderName}` });
  }
  await fse.writeJson(path.join(workspaceFolder, `${options.workspaceName}.code-workspace`), { folders }, { spaces: 2 });
};

const normalizeWorkspacePath = (fsPath: string): string => {
  const resolved = path.resolve(fsPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

export async function addProjectsToWorkspace(
  context: IActionContext,
  options: IWebviewProjectContext,
  workspaceRoot: string,
  workspaceFile?: vscode.Uri,
  existingLogicAppPath?: string
): Promise<void> {
  const assertCurrentWorkspace = () => {
    const activeFile = vscode.workspace.workspaceFile;
    const root = normalizeWorkspacePath(workspaceRoot);
    const isWorkspaceFileDirectory = activeFile?.scheme === 'file' && normalizeWorkspacePath(path.dirname(activeFile.fsPath)) === root;
    const isWorkspaceFolder = vscode.workspace.workspaceFolders?.some(
      ({ uri }) => uri.scheme === 'file' && normalizeWorkspacePath(uri.fsPath) === root
    );
    if (activeFile?.toString() !== workspaceFile?.toString() || (!isWorkspaceFileDirectory && !isWorkspaceFolder)) {
      throw new Error('The current workspace changed. Reopen Add new project.');
    }
  };
  assertCurrentWorkspace();
  if (options.selectedProjects?.customCode && !options.selectedProjects.logicApp && !existingLogicAppPath) {
    throw new Error('Select an existing Logic App for the custom code project.');
  }
  await createSelectedProjectsWorkspace(
    context,
    {
      ...options,
      workspaceProjectPath: vscode.Uri.file(workspaceRoot),
      workspaceName: path.basename(workspaceRoot),
      openBehavior: OpenBehavior.dontOpen,
    },
    { root: workspaceRoot, assertCurrentWorkspace, existingLogicAppPath }
  );
}

const snapshotLocalSettings = async (projectPath: string): Promise<() => Promise<void>> => {
  const settingsPath = path.join(projectPath, localSettingsFileName);
  try {
    const original = await fse.readFile(settingsPath);
    return () => fse.writeFile(settingsPath, original);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return () => fse.remove(settingsPath);
    }
    throw error;
  }
};

const createSelectedProjectsWorkspace = async (
  context: IActionContext,
  options: IWebviewProjectContext,
  currentWorkspace?: { root: string; assertCurrentWorkspace: () => void; existingLogicAppPath?: string }
): Promise<void> => {
  const normalized = await validateSelectedProjects(options, currentWorkspace?.root);
  const workspaceFolder = currentWorkspace?.root ?? path.join(normalized.workspaceProjectPath.fsPath, normalized.workspaceName);
  const projectFolders = [
    ...(normalized.selectedProjects.logicApp ? [{ name: normalized.logicAppName, folderName: normalized.logicAppFolderName }] : []),
    ...(normalized.selectedProjects.customCode ? [{ name: normalized.functionFolderName, folderName: normalized.functionFolderName }] : []),
    ...(normalized.selectedProjects.dataMap
      ? [{ name: path.posix.basename(normalized.dataMapFolderName), folderName: normalized.dataMapFolderName }]
      : []),
  ];
  const createdDirectories: string[] = [];
  let restoreLocalSettings: (() => Promise<void>) | undefined;
  let dataMapUri: vscode.Uri | undefined;
  try {
    if (currentWorkspace) {
      const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
      const workspaceRoot = path.resolve(workspaceFolder).toLowerCase();
      for (const project of projectFolders) {
        const destination = path.join(workspaceFolder, project.folderName).toLowerCase();
        if (
          workspaceFolders.some(({ name, uri }) => {
            const existing = path.resolve(uri.fsPath).toLowerCase();
            return (
              name.toLowerCase() === project.name.toLowerCase() ||
              (uri.scheme === 'file' &&
                (destination === existing ||
                  existing.startsWith(`${destination}${path.sep}`) ||
                  (existing !== workspaceRoot && destination.startsWith(`${existing}${path.sep}`))))
            );
          })
        ) {
          throw new Error(`Project folder ${project.folderName} conflicts with an existing workspace folder.`);
        }
        let parent = workspaceFolder;
        const segments = project.folderName.split('/');
        for (const [index, segment] of segments.entries()) {
          const directory = path.join(parent, segment);
          const match = (await fse.readdir(parent)).find((entry) => entry.toLowerCase() === segment.toLowerCase());
          if (match !== undefined) {
            if (index === segments.length - 1 || match !== segment || !(await fse.lstat(directory)).isDirectory()) {
              throw new Error(`Project folder ${project.folderName} conflicts with an existing file or directory.`);
            }
          } else {
            await fse.mkdir(directory);
            if (!createdDirectories.some((created) => directory.startsWith(`${created}${path.sep}`))) {
              createdDirectories.push(directory);
            }
          }
          parent = directory;
        }
      }
    } else {
      await fse.mkdir(workspaceFolder);
      createdDirectories.push(workspaceFolder);
      await writeSelectedProjectsWorkspaceFile(normalized, workspaceFolder);
    }
    const logicAppFolderPath = path.join(workspaceFolder, normalized.logicAppFolderName);
    const existingLogicAppPath = normalized.selectedProjects.logicApp ? undefined : currentWorkspace?.existingLogicAppPath;
    const logicAppHostPath = normalized.selectedProjects.logicApp ? logicAppFolderPath : existingLogicAppPath;
    const functionContext: IFunctionWizardContext = {
      ...context,
      version: FuncVersion.v4,
      workspaceFolder: undefined,
      projectTemplateKey: undefined,
      workspacePath: workspaceFolder,
      projectPath: logicAppHostPath ?? path.join(workspaceFolder, normalized.functionFolderName),
      logicAppHostPath,
      logicAppName: normalized.selectedProjects.logicApp ? normalized.logicAppFolderName : normalized.functionFolderName,
      projectType: normalized.customCodeType,
      functionFolderName: normalized.functionFolderName,
      functionAppName: normalized.functionName,
      functionAppNamespace: normalized.functionNamespace,
      targetFramework: normalized.targetFramework,
    };

    if (normalized.selectedProjects.logicApp) {
      const useCustomCodeWorkflowTemplate =
        normalized.logicAppType === ProjectType.logicApp &&
        normalized.selectedProjects.customCode &&
        (normalized.workflowType === WorkflowType.stateful || normalized.workflowType === WorkflowType.stateless);
      await createLogicAppAndWorkflow(
        useCustomCodeWorkflowTemplate ? { ...normalized, logicAppType: normalized.customCodeType } : normalized,
        logicAppFolderPath,
        context
      );
      const hostOptions = {
        ...normalized,
        targetFramework: normalized.logicAppType === ProjectType.codeful ? TargetFramework.Net10 : normalized.targetFramework,
        logicAppType:
          normalized.logicAppType === ProjectType.logicApp && normalized.selectedProjects.customCode
            ? normalized.customCodeType
            : normalized.logicAppType,
      };
      await createLogicAppVsCodeContents(hostOptions, logicAppFolderPath);
      await createLocalConfigurationFiles(hostOptions, logicAppFolderPath);
      await createArtifactsFolder(functionContext);
      await createLibFolder(functionContext);
      if (normalized.selectedProjects.customCode) {
        await createRulesFiles(functionContext);
      }
    }

    if (normalized.selectedProjects.customCode) {
      await new CreateFunctionAppFiles().setup(functionContext);
      if (
        currentWorkspace &&
        existingLogicAppPath &&
        normalized.customCodeType === ProjectType.customCode &&
        (normalized.targetFramework === TargetFramework.Net8 || normalized.targetFramework === TargetFramework.Net10)
      ) {
        currentWorkspace.assertCurrentWorkspace();
        restoreLocalSettings = await snapshotLocalSettings(existingLogicAppPath);
        await addCustomCodeDotNetVersionSetting(context, existingLogicAppPath, normalized.customCodeType, normalized.targetFramework);
      }
    }

    if (normalized.selectedProjects.dataMap) {
      const dataMapFolder = path.join(workspaceFolder, normalized.dataMapFolderName);
      dataMapUri = await createDataMapProject(vscode.Uri.file(dataMapFolder), normalized.dataMapName);
    }

    if (currentWorkspace) {
      currentWorkspace.assertCurrentWorkspace();
      // VS Code promotes an open folder to a multi-root workspace and migrates its window settings.
      // It writes paths relative to the workspace file for an existing multi-root workspace.
      if (
        !vscode.workspace.updateWorkspaceFolders(
          vscode.workspace.workspaceFolders?.length ?? 0,
          0,
          ...projectFolders.map(({ name, folderName }) => ({ name, uri: vscode.Uri.file(path.join(workspaceFolder, folderName)) }))
        )
      ) {
        throw new Error('Could not add the new project folders to the current workspace.');
      }
    } else if ((await isGitInstalled(workspaceFolder)) && !(await isInsideRepo(workspaceFolder))) {
      await gitInit(workspaceFolder);
    }
  } catch (error) {
    const rollback = await Promise.allSettled([
      ...(restoreLocalSettings ? [restoreLocalSettings()] : []),
      ...createdDirectories.map((directory) => fse.remove(directory)),
    ]);
    const rollbackErrors = rollback.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors], 'Project generation failed and could not be fully rolled back.');
    }
    throw error;
  }
  ext.outputChannel.appendLog(localize('finishedCreating', 'Finished creating project.'));
  if (currentWorkspace && dataMapUri) {
    try {
      await vscode.commands.executeCommand('vscode.openWith', dataMapUri, dataMapperV3ViewType);
    } catch (error) {
      vscode.window.showWarningMessage(`Projects were added, but the new Data Map could not be opened: ${String(error)}`);
    }
  }
  if (normalized.openBehavior !== OpenBehavior.dontOpen) {
    const workspaceFile = vscode.Uri.file(path.join(workspaceFolder, `${normalized.workspaceName}.code-workspace`));
    if (dataMapUri) {
      await rememberDataMapToOpen(workspaceFile, dataMapUri);
    }
    try {
      await vscode.commands.executeCommand(
        vscodeCommand.openFolder,
        workspaceFile,
        normalized.openBehavior === OpenBehavior.openInNewWindow
      );
    } catch (error) {
      if (dataMapUri) {
        await forgetDataMapToOpen(workspaceFile, dataMapUri).catch(() => undefined);
      }
      throw error;
    }
  }
};

/**
 * Updates a .code-workspace file to group project directories in VS Code
 * @param context - Project wizard context
 */
export async function updateWorkspaceFile(context: IWebviewProjectContext) {
  const { workspaceFilePath, logicAppName = 'LogicApp', shouldCreateLogicAppProject, logicAppType, functionFolderName } = context;
  const workspaceContent = await fse.readJson(workspaceFilePath);
  const workspaceFolders = [];

  if (shouldCreateLogicAppProject) {
    workspaceFolders.push({ name: logicAppName, path: `./${logicAppName}` });
  }

  if (logicAppType === ProjectType.customCode || logicAppType === ProjectType.rulesEngine) {
    workspaceFolders.push({ name: functionFolderName, path: `./${functionFolderName}` });
  }

  workspaceContent.folders = [...workspaceContent.folders, ...workspaceFolders];

  // Move the tests folder to the end of the workspace folders
  const testsIndex = workspaceContent.folders.findIndex((folder) => folder.name === testsDirectoryName);
  if (testsIndex !== -1 && testsIndex !== workspaceContent.folders.length - 1) {
    const [testsFolder] = workspaceContent.folders.splice(testsIndex, 1);
    workspaceContent.folders.push(testsFolder);
  }

  await fse.writeJson(context.workspaceFilePath, workspaceContent, { spaces: 2 });
}

export async function createLogicAppWorkspace(
  context: IActionContext,
  options: IWebviewProjectContext & { packagePath?: ITargetDirectory },
  fromPackage: boolean
): Promise<void> {
  addLocalFuncTelemetry(context);

  const webviewProjectContext: IWebviewProjectContext = options;

  // Add telemetry properties for debugging
  context.telemetry.properties.fromPackage = String(fromPackage);
  context.telemetry.properties.hasWorkspaceProjectPath = String(!!webviewProjectContext.workspaceProjectPath);
  context.telemetry.properties.workspaceProjectPathType = typeof webviewProjectContext.workspaceProjectPath;
  context.telemetry.properties.receivedOptionsKeys = Object.keys(options || {}).join(',');

  // Validate that workspaceProjectPath exists and has required properties
  if (typeof webviewProjectContext.workspaceProjectPath?.fsPath !== 'string' || !webviewProjectContext.workspaceProjectPath.fsPath) {
    // Log the received options for debugging
    const debugInfo = {
      hasWorkspaceProjectPath: !!webviewProjectContext.workspaceProjectPath,
      workspaceProjectPathType: typeof webviewProjectContext.workspaceProjectPath,
      workspaceProjectPathValue: webviewProjectContext.workspaceProjectPath,
      optionsKeys: Object.keys(options || {}),
      fromPackage,
    };
    const errorMessage = `[CreateLogicAppWorkspace] Invalid workspaceProjectPath received: ${JSON.stringify(debugInfo, null, 2)}`;
    ext.outputChannel.appendLog(errorMessage);

    throw new Error(
      `workspaceProjectPath is required and must have an fsPath property. Received: ${JSON.stringify(webviewProjectContext.workspaceProjectPath)}. Full context keys: ${Object.keys(options || {}).join(', ')}`
    );
  }

  if (webviewProjectContext.selectedProjects !== undefined && !fromPackage) {
    await createSelectedProjectsWorkspace(context, webviewProjectContext);
    return;
  }

  const packagePath = options.packagePath?.fsPath;
  if (fromPackage && (typeof packagePath !== 'string' || !packagePath)) {
    throw new Error('packagePath is required and must have an fsPath property when creating workspace from package');
  }

  if (webviewProjectContext.logicAppType === ProjectType.codeful) {
    webviewProjectContext.targetFramework = TargetFramework.Net10;
  }

  await createWorkspaceFiles(fromPackage ? { ...webviewProjectContext, selectedProjects: undefined } : webviewProjectContext);

  // Create the workspace folder
  const workspaceFolder = path.join(webviewProjectContext.workspaceProjectPath.fsPath, webviewProjectContext.workspaceName);
  // Path to the logic app folder
  const logicAppFolderPath = path.join(workspaceFolder, webviewProjectContext.logicAppName);
  const workspaceFilePath = path.join(workspaceFolder, `${webviewProjectContext.workspaceName}.code-workspace`);

  const projectContext: IFunctionWizardContext = {
    ...context,
    version: FuncVersion.v4,
    workspaceFolder: undefined,
    projectTemplateKey: undefined,
    logicAppName: webviewProjectContext.logicAppName,
    projectPath: logicAppFolderPath,
    projectType: webviewProjectContext.logicAppType,
    functionFolderName: webviewProjectContext.functionFolderName,
    functionAppName: webviewProjectContext.functionName,
    functionAppNamespace: webviewProjectContext.functionNamespace,
    targetFramework: webviewProjectContext.targetFramework,
    workspacePath: workspaceFolder,
    packagePath,
  };

  if (fromPackage) {
    await unzipLogicAppPackageIntoWorkspace(projectContext);
  } else {
    await createLogicAppAndWorkflow(webviewProjectContext, logicAppFolderPath, context);
  }

  // .vscode folder
  await createLogicAppVsCodeContents(webviewProjectContext, logicAppFolderPath);

  await createDevContainerContents(webviewProjectContext, workspaceFolder);

  await createLocalConfigurationFiles(webviewProjectContext, logicAppFolderPath);

  if ((await isGitInstalled(workspaceFolder)) && !(await isInsideRepo(workspaceFolder))) {
    await gitInit(workspaceFolder);
  }

  await createArtifactsFolder(projectContext);
  await createRulesFiles(projectContext);
  await createLibFolder(projectContext);

  if (fromPackage) {
    await logicAppPackageProcessing(projectContext);
    await ensureLocalSettingsFile(context, logicAppFolderPath, webviewProjectContext.logicAppType);
    ext.outputChannel.appendLog(localize('finishedExtractingPackage', 'Finished extracting package into a logic app workspace.'));
  } else {
    if (webviewProjectContext.logicAppType === ProjectType.customCode || webviewProjectContext.logicAppType === ProjectType.rulesEngine) {
      const createFunctionAppFilesStep = new CreateFunctionAppFiles();
      await createFunctionAppFilesStep.setup(projectContext);
    }

    ext.outputChannel.appendLog(localize('finishedCreating', 'Finished creating project.'));
  }

  await vscode.commands.executeCommand(vscodeCommand.openFolder, vscode.Uri.file(workspaceFilePath), true /* forceNewWindow */);
}
