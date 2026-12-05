/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import {
  connectionsFileName,
  parametersFileName,
  funcIgnoreFileName,
  funcVersionSetting,
  hostFileName,
  localSettingsFileName,
  workflowFileName,
  CodefulSdk,
  CodefulSdkVersion,
  artifactsDirectory,
  customCodeDotNetVersionSettingKey,
  libDirectory,
} from '../../../constants';
import { localize } from '../../../localize';
import { initProjectForVSCode } from '../../commands/initProjectForVSCode/initProjectForVSCode';
import { DotnetTemplateProvider } from '../../templates/dotnet/DotnetTemplateProvider';
import { useBinariesDependencies } from '../../utils/binaries';
import {
  getDotnetBuildFile,
  addNugetPackagesToBuildFile,
  suppressJavaScriptBuildWarnings,
  updateFunctionsSDKVersion,
  addFolderToBuildPath,
  writeBuildFileToDisk,
  addFileToBuildPath,
  addLibToPublishPath,
  allowLocalSettingsToPublishDirectory,
  addNugetPackagesToBuildFileByName,
} from '../../utils/codeless/updateBuildFile';
import { getLocalDotNetVersionFromBinaries, getProjFiles, getTemplateKeyFromProjFile } from '../../utils/dotnet/dotnet';
import { getFramework, executeDotnetTemplateCommand } from '../../utils/dotnet/executeDotnetTemplateCommand';
import { wrapArgInQuotes } from '../../utils/funcCoreTools/cpUtils';
import { tryGetMajorVersion, tryParseFuncVersion } from '../../utils/funcCoreTools/funcVersion';
import { getWorkspaceSetting } from '../../utils/vsCodeConfig/settings';
import {
  getContainingWorkspaceFolder,
  getWorkspaceFolder,
  getWorkspaceLogicAppRoots,
  tryGetWorkspaceFolderLogicApps,
} from '../../utils/workspace';
import { InitDotnetProjectStep } from '../initProjectForVSCode/initDotnetProjectStep';
import { stopFuncTaskForWorkspace } from '../../utils/funcCoreTools/funcHostTask';
import { DialogResponses, nonNullOrEmptyValue } from '@microsoft/vscode-azext-utils';
import {
  callWithTelemetryAndErrorHandling,
  type IActionContext,
  type IAzureQuickPickItem,
  UserCancelledError,
} from '@microsoft/vscode-azext-utils';
import type { IProjectWizardContext, ITemplates } from '@microsoft/vscode-extension-logic-apps';
import { FuncVersion, ProjectLanguage, ProjectPackageType, ProjectType } from '@microsoft/vscode-extension-logic-apps';
import * as fse from 'fs-extra';
import * as path from 'path';
import * as vscode from 'vscode';
import { validateDotNetIsInstalled } from '../dotnet/validateDotNetInstalled';
import { tryGetLogicAppProjectRoot } from '../../utils/verifyIsProject';
import { ext } from '../../../extensionVariables';
import { detectProjectPackageType, detectProjectType } from '../../utils/project';
import { removeLocalAppSettings } from '../../utils/appSettings/localSettings';

export async function switchToDotnetProjectCommand(context: IActionContext, node?: vscode.Uri) {
  const projectPaths = await getProjectPathsForNugetConversion(context, node);
  if (projectPaths.length === 0) {
    vscode.window.showInformationMessage(
      localize('noLogicAppProjectsFound', 'No Logic App projects were found in the selected workspace.'),
      'OK'
    );
    return;
  }

  const projects = await Promise.all(
    projectPaths.map(async (projectPath) => ({
      path: projectPath,
      projectType: await detectProjectType(projectPath),
      packageType: await detectProjectPackageType(projectPath),
    }))
  );
  const eligibleProjects = projects.filter(
    ({ projectType, packageType }) => projectType !== ProjectType.codeful && packageType !== ProjectPackageType.Nuget
  );

  if (eligibleProjects.length === 0) {
    const message =
      projects.length === 1 && projects[0].projectType === ProjectType.codeful
        ? localize('convertCodefulToNugetUnavailable', 'Converting to a NuGet-based project is not available for codeful projects.')
        : projects.length === 1 && projects[0].packageType === ProjectPackageType.Nuget
          ? localize('projectAlreadyDotnet', 'The Logic App project is already a NuGet-based project.')
          : localize(
              'noProjectsAvailableForNugetConversion',
              'No Logic App projects are available to convert. Only non-codeful projects that are not already NuGet-based can be converted.'
            );
    vscode.window.showInformationMessage(message, 'OK');
    return;
  }

  let targetPath = eligibleProjects[0].path;
  if (eligibleProjects.length > 1) {
    const projectPicks: IAzureQuickPickItem<string>[] = eligibleProjects.map(({ path: projectPath }) => ({
      label: path.basename(projectPath),
      description: projectPath,
      data: projectPath,
    }));
    const selectedProject = await context.ui.showQuickPick(projectPicks, {
      placeHolder: localize('selectProjectToConvertToNuget', 'Select a Logic App project to convert to NuGet-based'),
    });
    if (!selectedProject?.data) {
      throw new UserCancelledError();
    }
    targetPath = selectedProject.data;
  }

  await switchToDotnetProject(context, vscode.Uri.file(targetPath));
}

async function getProjectPathsForNugetConversion(context: IActionContext, node?: vscode.Uri): Promise<string[]> {
  if (node?.fsPath) {
    return tryGetWorkspaceFolderLogicApps(node.fsPath);
  }

  if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
    const workspaceFolder = await getWorkspaceFolder(context);
    return tryGetWorkspaceFolderLogicApps(workspaceFolder);
  }

  return getWorkspaceLogicAppRoots();
}

export async function switchToDotnetProject(context: IActionContext, node?: vscode.Uri, localDotNetMajorVersion = '10', isCodeful = false) {
  if (node === undefined || Object.keys(node).length === 0) {
    const workspaceFolder = await getWorkspaceFolder(context);
    const projectPath = await tryGetLogicAppProjectRoot(context, workspaceFolder);
    if (!projectPath) {
      throw new Error(localize('logicAppProjectNotFound', 'Logic App project could not be found.'));
    }
    node = vscode.Uri.file(projectPath);
  }

  const isDotNetInstalled = await validateDotNetIsInstalled(context, node.fsPath);
  if (!isDotNetInstalled) {
    return;
  }

  let version: FuncVersion | undefined = tryParseFuncVersion(getWorkspaceSetting(funcVersionSetting, node.fsPath));
  if (isCodeful) {
    version = FuncVersion.v4;
  }

  const projectFiles = await getProjFiles(ProjectLanguage.CSharp, node.fsPath);
  if (projectFiles.length > 0) {
    ext.outputChannel.appendLog(localize('projectAlreadyDotnet', 'The Logic App project is already a NuGet-based project.'));
    return;
  }

  if (!version) {
    const message: string = localize('initFolder', 'Initialize project for use with VS Code?');
    await context.ui.showWarningMessage(message, { modal: true }, DialogResponses.yes);
    await callWithTelemetryAndErrorHandling('switchToDotnetProject.initProjectForVSCode', async (actionContext: IActionContext) => {
      actionContext.errorHandling.rethrow = true;
      actionContext.errorHandling.suppressDisplay = true;
      await initProjectForVSCode(actionContext, node.fsPath);
    });

    version = nonNullOrEmptyValue(
      tryParseFuncVersion(getWorkspaceSetting(funcVersionSetting, node.fsPath)),
      funcVersionSetting
    ) as FuncVersion;
  }

  const dotnetTemplateProvider = new DotnetTemplateProvider(version, node.fsPath);

  // We need to get the templates first to ensure that the we can create the dotnet project
  // 1. try to get cached templates
  let templates: ITemplates | undefined = await dotnetTemplateProvider.getCachedTemplates();

  // 2. try to download the latest templates
  if (!templates) {
    const templateVersion: string = await dotnetTemplateProvider.getLatestTemplateVersion(context);
    try {
      templates = await dotnetTemplateProvider.getLatestTemplates(context, templateVersion);
    } catch (error) {
      ext.showError(error);
    }
  }

  // 3. try to get the backup templates
  if (!templates) {
    templates = await dotnetTemplateProvider.getBackupTemplates(context);
  }

  if (!templates) {
    throw new Error(localize('dotnetTemplateError', `Can't find dotnet templates.`));
  }
  const logicAppFolderName = path.basename(node.fsPath);
  const warning: string = localize(
    'confirmMoveToDotnet',
    `This action moves your logic app project, ${logicAppFolderName}, to a NuGet-based project. Confirm that you want to move to a NuGet-based project?`
  );

  const moveButton: vscode.MessageItem = { title: localize('move', 'Move to a NuGet-based project') };
  await context.ui.showWarningMessage(warning, { modal: true }, moveButton, DialogResponses.cancel);

  const projectName: string = path.basename(node.fsPath);
  const templateLanguage = 'CSharp';
  const majorVersion: string = tryGetMajorVersion(version);
  const identity = `Microsoft.AzureFunctions.ProjectTemplate.${templateLanguage}.${Number.parseInt(majorVersion) < 4 ? majorVersion : 3}.x`;
  const functionsVersion: string = `v${majorVersion}`;
  const projectPath: string = node.fsPath;
  const projTemplateKey = await getTemplateKeyFromProjFile(projectPath, version, ProjectLanguage.CSharp);
  const dotnetVersion = await getFramework(context, projectPath, isCodeful);
  const useBinaries = await useBinariesDependencies();
  const dotnetLocalVersion = useBinaries ? await getLocalDotNetVersionFromBinaries(localDotNetMajorVersion) : '';
  const workspaceFolder: vscode.WorkspaceFolder | undefined = getContainingWorkspaceFolder(node.fsPath);

  if (workspaceFolder) {
    await stopFuncTaskForWorkspace(workspaceFolder);
  }

  await deleteBundleProjectFiles(node);
  await renameBundleProjectFiles(node);

  await executeDotnetTemplateCommand(
    context,
    version,
    projTemplateKey,
    node.fsPath,
    'create',
    '--identity',
    identity,
    '--arg:name',
    wrapArgInQuotes(projectName),
    '--arg:AzureFunctionsVersion',
    functionsVersion
  );

  await finalizeConvertedProjectFiles(node);
  if (!isCodeful) {
    await removeLocalAppSettings(context, node.fsPath, [customCodeDotNetVersionSettingKey]);
  }
  await updateBuildFile(context, node, dotnetVersion, isCodeful);
  if (useBinaries && dotnetLocalVersion) {
    await createGlobalJsonFile(dotnetLocalVersion, node.fsPath);
  } else if (useBinaries) {
    ext.outputChannel.appendLog(
      localize(
        'dotnetVersionNotFound',
        'Could not determine local .NET SDK version for major version {0}. Skipping global.json creation.',
        localDotNetMajorVersion
      )
    );
  }

  const wizardOptions = {
    projectPath,
    workspaceFolder,
    workspacePath: (workspaceFolder && workspaceFolder.uri.fsPath) || node.fsPath,
    language: ProjectLanguage.CSharp,
    projectPackageType: ProjectPackageType.Nuget,
    version,
  };
  const wizardContext: IProjectWizardContext = Object.assign(context, wizardOptions);

  const dotnetInitVSCodeStep = new InitDotnetProjectStep();
  await dotnetInitVSCodeStep.execute(wizardContext);

  ext.outputChannel.appendLog(localize('moveToDotnetCompleted', 'Successfully converted to NuGet-based Logic App project.'));
}

async function createGlobalJsonFile(sdkVersion: string, projectRoot: string) {
  const globalJsonPath = path.join(projectRoot, 'global.json');
  const globalJsonContent = {
    sdk: {
      version: sdkVersion,
    },
  };

  const contentString = JSON.stringify(globalJsonContent, null, 4);
  fse.writeFileSync(globalJsonPath, contentString, 'utf8');
}

async function updateBuildFile(context: IActionContext, target: vscode.Uri, dotnetVersion: string, isCodeful: boolean) {
  const projectArtifacts = await getArtifactNamesFromProject(target);
  let xmlBuildFile: any = await getDotnetBuildFile(context, target.fsPath);
  xmlBuildFile = JSON.parse(xmlBuildFile);
  if (isCodeful) {
    xmlBuildFile = addNugetPackagesToBuildFileByName(xmlBuildFile, CodefulSdk.DurableTask, CodefulSdkVersion.DurableTask);
    xmlBuildFile = addNugetPackagesToBuildFileByName(xmlBuildFile, CodefulSdk.WorkflowsWebJobs, CodefulSdkVersion.WorkflowsWebJobs);
    xmlBuildFile = addNugetPackagesToBuildFileByName(xmlBuildFile, CodefulSdk.WorkflowsSDK, CodefulSdkVersion.WorkflowsSDK);
    xmlBuildFile['Project']['PropertyGroup']['TargetFramework'] = dotnetVersion;
  } else {
    xmlBuildFile = addNugetPackagesToBuildFile(xmlBuildFile); // adds Microsoft.Azure.Workflows.WebJobs.Extension
  }
  xmlBuildFile = suppressJavaScriptBuildWarnings(xmlBuildFile);
  xmlBuildFile = allowLocalSettingsToPublishDirectory(context, xmlBuildFile);
  xmlBuildFile = updateFunctionsSDKVersion(xmlBuildFile, dotnetVersion);

  for (const workflowName of projectArtifacts['workflows']) {
    xmlBuildFile = addFolderToBuildPath(xmlBuildFile, workflowName);
  }

  for (const artifactFolder of projectArtifacts['artifacts']) {
    xmlBuildFile = addFolderToBuildPath(xmlBuildFile, artifactFolder);
  }

  for (const connectionFile of projectArtifacts['connections']) {
    xmlBuildFile = addFileToBuildPath(xmlBuildFile, connectionFile);
  }

  for (const parametersFile of projectArtifacts['parameters']) {
    xmlBuildFile = addFileToBuildPath(xmlBuildFile, parametersFile);
  }

  if (projectArtifacts[libDirectory]) {
    xmlBuildFile = addLibToPublishPath(xmlBuildFile);
  }

  xmlBuildFile['Project']['PropertyGroup']['TargetFramework'] = dotnetVersion;

  await writeBuildFileToDisk(context, xmlBuildFile, target.fsPath);
}

async function deleteBundleProjectFiles(target: vscode.Uri): Promise<void> {
  const filesTobeDeleted: string[] = [funcIgnoreFileName];
  for (const fileName of filesTobeDeleted) {
    if (await fse.pathExists(path.join(target.fsPath, fileName))) {
      await deleteFile(path.join(target.fsPath, fileName));
    }
  }
}

async function deleteFile(file: string): Promise<void> {
  await fse.unlink(file);
}

async function renameBundleProjectFiles(target: vscode.Uri): Promise<void> {
  const filesToBeRenamed: string[] = [hostFileName, localSettingsFileName];
  for (const fileName of filesToBeRenamed) {
    if (await fse.pathExists(path.join(target.fsPath, fileName))) {
      await renameFile(path.join(target.fsPath, fileName), path.join(target.fsPath, `${fileName}-copy`));
    }
  }
}

async function renameFile(fileName: string, newFileName: string): Promise<void> {
  await fse.rename(fileName, newFileName);
}

async function finalizeConvertedProjectFiles(target: vscode.Uri): Promise<void> {
  const hostFilePath = path.join(target.fsPath, hostFileName);
  const hostFileBackupPath = path.join(target.fsPath, `${hostFileName}-copy`);
  const localSettingsFilePath = path.join(target.fsPath, localSettingsFileName);
  const localSettingsBackupPath = path.join(target.fsPath, `${localSettingsFileName}-copy`);
  const hostFileMissing = !(await fse.pathExists(hostFilePath));

  if (hostFileMissing) {
    if (await fse.pathExists(hostFileBackupPath)) {
      await renameFile(hostFileBackupPath, hostFilePath);
    }
  } else if (await fse.pathExists(hostFileBackupPath)) {
    await deleteFile(hostFileBackupPath);
  }

  if (await fse.pathExists(localSettingsBackupPath)) {
    if (await fse.pathExists(localSettingsFilePath)) {
      await deleteFile(localSettingsFilePath);
    }
    await renameFile(localSettingsBackupPath, localSettingsFilePath);
  }

  if (hostFileMissing) {
    throw new Error(localize('nugetHostFileNotGenerated', 'NuGet project template did not generate host.json.'));
  }
}

async function getArtifactNamesFromProject(target: vscode.Uri): Promise<Record<string, string[]>> {
  const artifactDict: Record<string, string[]> = {
    workflows: [],
    connections: [],
    parameters: [],
    artifacts: [],
    lib: [],
  };
  const files = await fse.readdir(target.fsPath);
  for (const file of files) {
    if (file === connectionsFileName) {
      artifactDict['connections'].push(connectionsFileName);
      continue;
    }

    if (file === parametersFileName) {
      artifactDict['parameters'].push(parametersFileName);
    }

    if (file === artifactsDirectory) {
      artifactDict['artifacts'].push(file);
      continue;
    }

    if (file === libDirectory) {
      artifactDict[libDirectory].push(file);
      continue;
    }

    const filePath: string = path.join(target.fsPath, file);
    if (await (await fse.stat(filePath)).isDirectory()) {
      const workflowFiles: string[] = await fse.readdir(filePath);
      if (workflowFiles.length === 1 && workflowFiles[0] === workflowFileName) {
        artifactDict['workflows'].push(file);
      }
    }
  }
  return artifactDict;
}
