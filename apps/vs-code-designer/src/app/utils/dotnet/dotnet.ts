/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { isNullOrUndefined } from '@microsoft/logic-apps-shared';
import {
  DotnetVersion,
  autoRuntimeDependenciesPathSettingKey,
  dotNetBinaryPathSettingKey,
  dotnetDependencyName,
  isolatedSdkName,
} from '../../../constants';
import { ext } from '../../../extensionVariables';
import { localize } from '../../../localize';
import { executeCommand } from '../funcCoreTools/cpUtils';
import { getGlobalSetting, updateGlobalSetting, removeSharedSetting } from '../vsCodeConfig/settings';
import { findFiles, getWorkspaceLogicAppRoots } from '../workspace';
import { AzExtFsExtra } from '@microsoft/vscode-azext-utils';
import { type IWorkerRuntime, TargetFramework } from '@microsoft/vscode-extension-logic-apps';
import { FuncVersion, Platform, ProjectLanguage } from '@microsoft/vscode-extension-logic-apps';
import * as fs from 'fs';
import * as path from 'path';
import * as semver from 'semver';

export class ProjectFile {
  public name: string;
  public fullPath: string;
  private cachedContents: string | undefined;

  constructor(name: string, projectPath: string) {
    this.name = name;
    this.fullPath = path.join(projectPath, name);
  }

  public async getContents(): Promise<string> {
    if (this.cachedContents === undefined) {
      this.cachedContents = await AzExtFsExtra.readFile(this.fullPath);
    }
    return this.cachedContents;
  }
}

/**
 * Gets .NET files from workspace.
 * @param {ProjectLanguage} projectLanguage - Language from project.
 * @param {string} projectPath - Workspace path.
 * @returns {Promise<ProjectFile[]>} Array of files.
 */
export async function getProjFiles(projectLanguage: ProjectLanguage, projectPath: string): Promise<ProjectFile[]> {
  const pattern = projectLanguage === ProjectLanguage.FSharp ? '*.fsproj' : '*.csproj';
  const uris = await findFiles(projectPath, pattern);
  return uris
    .map((uri) => path.basename(uri.fsPath))
    .filter((f) => f.toLowerCase() !== 'extensions.csproj')
    .map((f) => new ProjectFile(f, projectPath));
}

/**
 * Checks if the project file has isolated azure functions sdk.
 * @param {ProjectFile} projFile - File.
 * @returns {Promise<string>} Returns true if it has isolated sdk, otherwise returns false.
 */
export async function getIsIsolated(projFile: ProjectFile): Promise<boolean> {
  try {
    return (await projFile.getContents()).toLowerCase().includes(isolatedSdkName.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Gets template key.
 * @param {string} targetFramework - Target framework for template.
 * @param {boolean} isIsolated - Project path.
 * @returns {string} Template key.
 */
function getProjectTemplateKey(targetFramework: string, isIsolated: boolean): string {
  // Remove any OS-specific stuff from target framework if present https://docs.microsoft.com/dotnet/standard/frameworks#net-5-os-specific-tfms
  let result = targetFramework.split('-')[0];
  if (isIsolated) {
    result += '-isolated';
  }
  return result;
}

/**
 * Gets property in project file.
 * @param {ProjectFile} projFile - File.
 * @param {string} property - Property key name.
 * @returns {Promise<string | undefined>} Property value.
 */
async function tryGetPropertyInProjFile(projFile: ProjectFile, property: string): Promise<string | undefined> {
  const regExp = new RegExp(`<${property}>(.*)<\\/${property}>`);
  const matches: RegExpMatchArray | null = (await projFile.getContents()).match(regExp);
  if (!matches) {
    return undefined;
  }
  return matches[1];
}

/**
 * Attempts to read the target framework from the first .csproj/.fsproj in the folder.
 * @param {string} projectPath - The logic app project path.
 * @returns {Promise<TargetFramework | undefined>} The target framework or undefined if not found.
 */
export async function tryGetTargetFramework(projectPath: string): Promise<TargetFramework | undefined> {
  const files = fs.readdirSync(projectPath);
  const projFileName = files.find((f) => (f.endsWith('.csproj') || f.endsWith('.fsproj')) && f.toLowerCase() !== 'extensions.csproj');
  if (projFileName) {
    return await getTargetFramework(new ProjectFile(projFileName, projectPath));
  }
  return undefined;
}

/**
 * Gets target framework property in project file.
 * @param {ProjectFile} projFile - The .csproj or .fsproj file.
 * @returns {Promise<TargetFramework>} The target framework.
 */
export async function getTargetFramework(projFile: ProjectFile): Promise<TargetFramework> {
  const targetFramework = await tryGetPropertyInProjFile(projFile, 'TargetFramework');
  if (!targetFramework) {
    throw new Error(localize('targetFrameworkNotFound', 'Failed to parse TargetFramework in project file "{1}".', projFile.name));
  }
  return targetFramework as TargetFramework;
}

/**
 * Gets the .NET runtime from target framework.
 * @param {TargetFramework} targetFramework - The target framework.
 * @returns {'coreclr' | 'clr'} The .NET runtime.
 */
export function getDotnetRuntimeFromFramework(targetFramework: TargetFramework): 'coreclr' | 'clr' {
  return targetFramework === TargetFramework.NetFx ? 'clr' : 'coreclr';
}

/**
 * Gets the .NET runtime from Func version.
 * @param {FuncVersion} funcVersion - The Func version.
 * @returns {'coreclr' | 'clr'} The .NET runtime.
 */
export function getDotnetRuntimeFromFunc(funcVersion: FuncVersion): 'coreclr' | 'clr' {
  return funcVersion === FuncVersion.v1 ? 'clr' : 'coreclr';
}

/**
 * Gets template key from project file or from framework version.
 * @param {string | undefined} projectPath - Project path.
 * @param {FuncVersion} version - Functions core tools version.
 * @param {ProjectLanguage} language - Project language.
 * @returns {Promise<string>} Template key.
 */
export async function getTemplateKeyFromProjFile(
  projectPath: string | undefined,
  version: FuncVersion,
  language: ProjectLanguage
): Promise<string> {
  let isIsolated = false;
  let targetFramework: string;

  switch (version) {
    case FuncVersion.v4: {
      targetFramework = DotnetVersion.net10;
      break;
    }
    case FuncVersion.v3: {
      targetFramework = DotnetVersion.net3;
      break;
    }
    case FuncVersion.v2: {
      targetFramework = DotnetVersion.net2;
      break;
    }
    case FuncVersion.v1: {
      targetFramework = DotnetVersion.net48;
      break;
    }
  }

  if (projectPath && (await AzExtFsExtra.pathExists(projectPath))) {
    const projFiles = await getProjFiles(language, projectPath);
    if (projFiles.length === 1) {
      targetFramework = await getTargetFramework(projFiles[0]);
      isIsolated = await getIsIsolated(projFiles[0]);
    }
  }

  return getProjectTemplateKey(targetFramework, isIsolated);
}

/**
 * Gets Dotnet debug path.
 * @param {string} targetFramework - Target framework for template.
 * @returns {string} Dotnet debug path.
 */
export function getDotnetDebugSubpath(targetFramework: string): string {
  return path.posix.join('bin', 'Debug', targetFramework);
}

/**
 * Gets azure functions version property in project file.
 * @param {ProjectFile} projFile - File.
 * @returns {Promise<string | undefined>} Property value.
 */
export async function tryGetFuncVersion(projFile: ProjectFile): Promise<string | undefined> {
  return await tryGetPropertyInProjFile(projFile, 'AzureFunctionsVersion');
}

export function getTemplateKeyFromFeedEntry(runtimeInfo: IWorkerRuntime): string {
  const isIsolated = runtimeInfo.sdk.name.toLowerCase() === isolatedSdkName.toLowerCase();
  return getProjectTemplateKey(runtimeInfo.targetFramework, isIsolated);
}

export async function getLocalDotNetVersionFromBinaries(majorVersion?: string): Promise<string | null> {
  const binariesLocation = getGlobalSetting<string>(autoRuntimeDependenciesPathSettingKey);
  const sdkVersionFolder = binariesLocation ? path.join(binariesLocation, dotnetDependencyName, 'sdk') : undefined;

  if (isNullOrUndefined(majorVersion)) {
    try {
      const output: string = await executeCommand(ext.outputChannel, undefined, getDotNetCommand(), '--version');
      const version: string | null = semver.clean(output);
      if (version) {
        return version;
      }
    } catch {
      return null;
    }
  }

  const files = sdkVersionFolder && fs.existsSync(sdkVersionFolder) ? fs.readdirSync(sdkVersionFolder, { withFileTypes: true }) : null;
  if (Array.isArray(files)) {
    const sdkFolders = files.filter((file) => file.isDirectory()).map((file) => file.name);
    const version = semver.maxSatisfying(sdkFolders, `~${majorVersion}`);
    if (version !== null) {
      ext.outputChannel.appendLog(`Local binary .NET SDK version ${version}`);
      return version;
    }
  }

  return null;
}

/**
 * Get the nodejs binaries executable or use the system nodejs executable.
 */
export function getDotNetCommand(): string {
  return getGlobalSetting<string>(dotNetBinaryPathSettingKey) ?? ext.dotNetCliPath;
}

export async function setDotNetCommand(): Promise<void> {
  const binariesLocation = getGlobalSetting<string>(autoRuntimeDependenciesPathSettingKey);
  if (process.env.VSCODE_RUNNING_TESTS === '1' && process.env.LA_E2E_REQUIRE_STAGED_DOTNET === '1') {
    const runtimeRoot = process.env.LA_E2E_RUNTIME_DEPS_ROOT;
    const admittedBinary = process.env.LA_E2E_STAGED_DOTNET_BINARY;
    const normalize = (value: string) => {
      const resolved = path.resolve(value);
      return process.platform === Platform.windows ? resolved.toLowerCase() : resolved;
    };
    if (
      !runtimeRoot ||
      !admittedBinary ||
      !binariesLocation ||
      normalize(binariesLocation) !== normalize(runtimeRoot) ||
      normalize(admittedBinary) !==
        normalize(path.join(runtimeRoot, dotnetDependencyName, process.platform === Platform.windows ? 'dotnet.exe' : 'dotnet'))
    ) {
      throw new Error('E2E staged dotnet settings differ from the admitted product-visible runtime root');
    }
    await updateGlobalSetting<string>(dotNetBinaryPathSettingKey, admittedBinary);
    return;
  }
  let command = ext.dotNetCliPath;
  if (!binariesLocation) {
    await updateGlobalSetting<string>(dotNetBinaryPathSettingKey, command);
    return;
  }
  const dotNetBinariesPath = path.join(binariesLocation, dotnetDependencyName);
  const binariesExist = fs.existsSync(dotNetBinariesPath);
  if (binariesExist) {
    // Explicit executable for tasks.json
    command =
      process.platform === Platform.windows
        ? path.join(dotNetBinariesPath, `${ext.dotNetCliPath}.exe`)
        : path.join(dotNetBinariesPath, `${ext.dotNetCliPath}`);
    const newPath = `${dotNetBinariesPath}${path.delimiter}\${env:PATH}`;
    fs.chmodSync(dotNetBinariesPath, 0o777);

    try {
      const projectPaths = await getWorkspaceLogicAppRoots();
      if (projectPaths.length > 0) {
        const pathEnv = {
          PATH: newPath,
        };

        // These point at machine-local binary paths, so they belong in the user's global
        // settings rather than the shared .code-workspace file (which is committed to the repo).
        // Required for dotnet cli in VSCode Terminal
        switch (process.platform) {
          case Platform.windows: {
            await updateGlobalSetting('integrated.env.windows', pathEnv, 'terminal');
            await removeSharedSetting('integrated.env.windows', 'terminal');
            break;
          }

          case Platform.linux: {
            await updateGlobalSetting('integrated.env.linux', pathEnv, 'terminal');
            await removeSharedSetting('integrated.env.linux', 'terminal');
            break;
          }

          case Platform.mac: {
            await updateGlobalSetting('integrated.env.osx', pathEnv, 'terminal');
            await removeSharedSetting('integrated.env.osx', 'terminal');
            break;
          }
        }
        // Required for CoreClr
        await updateGlobalSetting('dotNetCliPaths', [dotNetBinariesPath], 'omnisharp');
        await removeSharedSetting('dotNetCliPaths', 'omnisharp');
      }
    } catch (error) {
      console.log(error);
    }
  }

  await updateGlobalSetting<string>(dotNetBinaryPathSettingKey, command);
}
