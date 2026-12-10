import * as fse from 'fs-extra';
import * as path from 'path';
import { parseString, parseStringPromise } from 'xml2js';
import { isNullOrUndefined, isString } from '@microsoft/logic-apps-shared';
import { type WorkspaceFolder, workspace } from 'vscode';
import { isLogicAppProject } from './verifyIsProject';
import { hasCodefulSdkReference } from './codeful';
import { ext } from '../../extensionVariables';
import { getWorkspaceLogicAppRoots } from './workspace';
import { TargetFramework } from '@microsoft/vscode-extension-logic-apps';
import { customDirectory, libDirectory } from '../../constants';
import { isPathEqual } from './fs';

export interface CustomCodeFunctionsProjectMetadata {
  projectPath: string;
  functionAppName: string;
  logicAppName: string;
  targetFramework: TargetFramework;
  namespace: string;
}

export async function customCodeArtifactsExist(projectPath: string): Promise<boolean> {
  if (isNullOrUndefined(projectPath)) {
    return false;
  }

  const customCodeArtifactsPath = path.join(projectPath, libDirectory, customDirectory);
  if (!(await fse.pathExists(customCodeArtifactsPath))) {
    return false;
  }

  const entries = await fse.readdir(customCodeArtifactsPath);
  for (const entry of entries) {
    const entryPath = path.join(customCodeArtifactsPath, entry);
    if ((await fse.stat(entryPath)).isDirectory()) {
      const files = await fse.readdir(entryPath);
      if (files.some((f) => f.endsWith('.dll'))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Gets the paths of codeless Logic App workspace roots that do NOT already have an associated custom-code functions project.
 */
export async function getEligibleLogicAppFoldersForCustomCode(): Promise<string[]> {
  const projectPaths = await getWorkspaceLogicAppRoots();

  const eligiblePathTasks = projectPaths.map(async (projectPath) => {
    if (await hasCodefulSdkReference(projectPath)) {
      return undefined;
    }
    const existingCustomCode = await tryGetLogicAppCustomCodeFunctionsProjects(projectPath);
    if (existingCustomCode && existingCustomCode.length > 0) {
      return undefined;
    }
    return projectPath;
  });
  const eligibleProjectPaths = (await Promise.all(eligiblePathTasks)).filter((p?: string) => p !== undefined);

  return eligibleProjectPaths;
}

/**
 * Checks if the folder is a custom code functions project.
 * @param {string} folderPath - The folder path.
 * @returns {Promise<boolean>} Returns true if the folder is a custom code functions project, otherwise false.
 */
export async function isCustomCodeFunctionsProject(folderPath: string): Promise<boolean> {
  if (!fse.statSync(folderPath).isDirectory()) {
    return false;
  }
  const files = await fse.readdir(folderPath);
  const csprojFile = files.find((file) => file.endsWith('.csproj'));
  if (!csprojFile) {
    return false;
  }

  const csprojContent = await fse.readFile(path.join(folderPath, csprojFile), 'utf-8');
  return !isNullOrUndefined(getCustomCodeTargetFramework(csprojContent));
}

/**
 * Detects the target framework of a custom code functions project for the given logic app project.
 * @param {string} projectPath - The path to the logic app project.
 * @returns {Promise<TargetFramework | undefined>} Returns the target framework if found, otherwise undefined.
 */
export async function detectCustomCodeTargetFramework(projectPath: string): Promise<TargetFramework | undefined> {
  const customCodeProjects = await tryGetLogicAppCustomCodeFunctionsProjects(projectPath);
  for (const customCodeProject of customCodeProjects ?? []) {
    const files = await fse.readdir(customCodeProject);
    const csprojFile = files.find((file) => file.endsWith('.csproj'));
    if (!csprojFile) {
      continue;
    }

    const csprojContent = await fse.readFile(path.join(customCodeProject, csprojFile), 'utf-8');
    const targetFramework = getCustomCodeTargetFramework(csprojContent);
    if (targetFramework) {
      return targetFramework;
    }
  }

  return undefined;
}

/**
 * Gets the metadata of a custom code functions project.
 * @param {string} folderPath - The folder path of the custom code functions project.
 * @returns {Promise<CustomCodeFunctionsProjectMetadata | undefined>} Returns the metadata of the custom code functions project if found, otherwise undefined.
 */
export async function getCustomCodeFunctionsProjectMetadata(folderPath: string): Promise<CustomCodeFunctionsProjectMetadata | undefined> {
  if (isNullOrUndefined(folderPath) || !(await fse.pathExists(folderPath)) || !fse.statSync(folderPath).isDirectory()) {
    return undefined;
  }

  const files = await fse.readdir(folderPath);
  const csFile = files.find((file) => file.endsWith('.cs'));
  if (!csFile) {
    return undefined;
  }

  const csFileContent = await fse.readFile(path.join(folderPath, csFile), 'utf-8');
  const namespaceRegex = /namespace\s+([a-zA-Z0-9_.]+)/;
  const matches = csFileContent.match(namespaceRegex);
  if (!matches || matches.length < 2) {
    ext.outputChannel.appendLog(`Could not find a valid namespace in the file ${csFile}.`);
    return undefined;
  }
  const namespace = matches[1];

  const csprojFile = files.find((file) => file.endsWith('.csproj'));
  if (!csprojFile) {
    return undefined;
  }

  const csprojContentStr = await fse.readFile(path.join(folderPath, csprojFile), 'utf-8');
  return new Promise((resolve) => {
    parseString(csprojContentStr, (err, result) => {
      if (err) {
        ext.outputChannel.appendLog(`Error parsing csproj file: ${err}`);
        resolve(undefined);
        return;
      }

      const targetFramework = getCustomCodeTargetFramework(csprojContentStr);
      const functionAppName = path.basename(path.normalize(folderPath));
      if (targetFramework && usesLogicAppFolderToPublish(targetFramework)) {
        resolve({
          projectPath: folderPath,
          functionAppName,
          logicAppName: path.win32.basename(path.win32.normalize(result.Project.PropertyGroup[0].LogicAppFolderToPublish[0])),
          targetFramework,
          namespace,
        });
        return;
      }

      if (targetFramework === TargetFramework.NetFx) {
        resolve({
          projectPath: folderPath,
          functionAppName,
          logicAppName: path.win32.basename(path.win32.normalize(result.Project.PropertyGroup[0].LogicAppFolder[0])),
          targetFramework,
          namespace,
        });
        return;
      }

      ext.outputChannel.appendLog(
        `The csproj file in ${folderPath} does not match the expected format for a .NET 8, .NET 10, or .NET Framework custom code functions project.`
      );
      resolve(undefined);
    });
  });
}

function getCustomCodeTargetFramework(csprojContent: string): TargetFramework | undefined {
  if (isCustomCodeNet10Csproj(csprojContent)) {
    return TargetFramework.Net10;
  }

  if (isCustomCodeNet8Csproj(csprojContent)) {
    return TargetFramework.Net8;
  }

  if (isCustomCodeNetFxCsproj(csprojContent)) {
    return TargetFramework.NetFx;
  }

  return undefined;
}

function usesLogicAppFolderToPublish(targetFramework: TargetFramework): boolean {
  return targetFramework !== TargetFramework.NetFx;
}

function isCustomCodeNetCoreCsproj(csprojContent: string, targetFramework: TargetFramework): boolean {
  return (
    csprojContent.includes(`<TargetFramework>${targetFramework}</TargetFramework>`) &&
    csprojContent.includes('Microsoft.Azure.Workflows.Webjobs.Sdk') &&
    csprojContent.includes('<LogicAppFolderToPublish>')
  );
}

function isCustomCodeNet10Csproj(csprojContent: string): boolean {
  return isCustomCodeNetCoreCsproj(csprojContent, TargetFramework.Net10);
}

function isCustomCodeNet8Csproj(csprojContent: string): boolean {
  return isCustomCodeNetCoreCsproj(csprojContent, TargetFramework.Net8);
}

function isCustomCodeNetFxCsproj(csprojContent: string): boolean {
  return (
    csprojContent.includes('<TargetFramework>net472</TargetFramework>') &&
    csprojContent.includes('Microsoft.Azure.Workflows.WebJobs.Sdk') &&
    csprojContent.includes('<LogicAppFolder>')
  );
}

/**
 * Checks if the workspace root folder contains a custom code functions project.
 * @param {WorkspaceFolder | string | undefined} workspaceFolder - The workspace folder or its path.
 * @returns {Promise<boolean | undefined>} Returns true if a custom code functions project is found, otherwise false.
 */
export async function isCustomCodeFunctionsProjectInRoot(
  workspaceFolder: WorkspaceFolder | string | undefined
): Promise<boolean | undefined> {
  if (isNullOrUndefined(workspaceFolder)) {
    return undefined;
  }
  const folderPath = isString(workspaceFolder) ? workspaceFolder : workspaceFolder.uri.fsPath;
  if (!(await fse.pathExists(folderPath))) {
    return undefined;
  }

  const subpaths: string[] = await fse.readdir(folderPath);
  const customCodeProjectPaths: string[] = [];
  await Promise.all(
    subpaths.map(async (s) => {
      const currPath = path.join(folderPath, s);
      if (await isCustomCodeFunctionsProject(currPath)) {
        customCodeProjectPaths.push(currPath);
      }
    })
  );

  return customCodeProjectPaths.length > 0;
}

/**
 * Checks workspace root folder for custom code functions project.
 * TODO - this assumes that all custom code functions projects are in the workspace root folder.
 * @param {IActionContext} context - The action context.
 * @param {WorkspaceFolder | string | undefined} workspaceFolder - The workspace folder.
 * @returns {Promise<string | undefined>} Returns the path to the custom code functions project if found, otherwise returns undefined.
 */
export async function tryGetCustomCodeFunctionsProjects(
  workspaceFolder: WorkspaceFolder | string | undefined
): Promise<string[] | undefined> {
  if (isNullOrUndefined(workspaceFolder)) {
    return undefined;
  }
  const workspaceFolderPath: string | undefined = isString(workspaceFolder) ? workspaceFolder : workspaceFolder.uri.fsPath;
  if (!(await fse.pathExists(workspaceFolderPath))) {
    return undefined;
  }

  const subpaths: string[] = await fse.readdir(workspaceFolderPath);
  const customCodeProjectPaths: string[] = [];
  await Promise.all(
    subpaths.map(async (s) => {
      const currPath = path.join(workspaceFolderPath, s);
      if (await isCustomCodeFunctionsProject(currPath)) {
        customCodeProjectPaths.push(currPath);
      }
    })
  );

  return customCodeProjectPaths;
}

/**
 * Searches for custom code functions projects corresponding to the target logic app.
 * @param {string} targetFolder - The folder of the logic app project to search for custom code functions projects.
 * @returns {Promise<string[] | undefined>} - The path to the custom code functions projects if found, otherwise returns undefined.
 */
export async function tryGetLogicAppCustomCodeFunctionsProjects(targetFolder: string): Promise<string[] | undefined> {
  if (isNullOrUndefined(targetFolder)) {
    return undefined;
  }

  if (!(await isLogicAppProject(targetFolder))) {
    return undefined;
  }

  const parentFolder = path.dirname(targetFolder);
  const candidates = (await fse.readdir(parentFolder)).map((name) => path.join(parentFolder, name));
  for (const { uri } of workspace.workspaceFolders ?? []) {
    if (
      uri.scheme === 'file' &&
      !candidates.some((candidate) => isPathEqual(candidate, uri.fsPath)) &&
      (await fse.pathExists(uri.fsPath))
    ) {
      candidates.push(uri.fsPath);
    }
  }
  const matches = await Promise.all(
    candidates
      .filter((candidate) => !isPathEqual(candidate, targetFolder))
      .map(async (candidate) => ((await isCustomCodeFunctionsProjectForLogicApp(candidate, targetFolder)) ? candidate : undefined))
  );
  return matches.filter((candidate) => candidate !== undefined);
}

async function isCustomCodeFunctionsProjectForLogicApp(folderPath: string, targetFolder: string): Promise<boolean> {
  if (!fse.statSync(folderPath).isDirectory()) {
    return false;
  }

  const csprojFile = (await fse.readdir(folderPath)).find((file) => file.endsWith('.csproj'));
  if (!csprojFile) {
    return false;
  }
  const csprojContent = await fse.readFile(path.join(folderPath, csprojFile), 'utf-8');
  const targetFramework = getCustomCodeTargetFramework(csprojContent);
  if (!targetFramework) {
    return false;
  }
  const usesPublishProperty = usesLogicAppFolderToPublish(targetFramework);
  const propertyName = usesPublishProperty ? 'LogicAppFolderToPublish' : 'LogicAppFolder';
  try {
    const parsed = await parseStringPromise(csprojContent);
    const value = parsed.Project?.PropertyGroup?.find((group) => group[propertyName])?.[propertyName][0];
    if (typeof value !== 'string' || !value.trim()) {
      return false;
    }
    const publishPath = value
      .trim()
      .replace(/^\$\(MSBuildProjectDirectory\)[\\/]/i, '')
      .replace(/[\\/]/g, path.sep);
    if (publishPath.includes('$(')) {
      return false;
    }
    const baseFolder = usesPublishProperty ? folderPath : path.dirname(folderPath);
    return isPathEqual(path.resolve(baseFolder, publishPath), targetFolder);
  } catch (error) {
    ext.outputChannel?.appendLog(`Error parsing csproj file in ${folderPath}: ${String(error)}`);
    return false;
  }
}
