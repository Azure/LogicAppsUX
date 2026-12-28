import path from 'path';
import * as fse from 'fs-extra';
import * as vscode from 'vscode';
import { CodefulSdk, localSettingsFileName, workflowCodefulEnabledKey } from '../../constants';

/**
 * Checks whether any workspace folder contains a codeful Logic Apps project.
 */
export async function codefulProjectsExist(): Promise<boolean> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    return false;
  }

  for (const folder of workspaceFolders) {
    if (await hasCodefulWorkflowSetting(folder.uri.fsPath)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks if the codeful agent is enabled for a given folder by examining the local settings file.
 * @param folderPath - The path to the folder containing the local settings file
 * @returns A promise that resolves to true if the codeful agent is enabled, false otherwise
 */
export const hasCodefulWorkflowSetting = async (folderPath: string): Promise<boolean> => {
  const localSettingsFilePath = path.join(folderPath, localSettingsFileName);
  if (!(await fse.pathExists(localSettingsFilePath))) {
    return false;
  }

  try {
    const localSettingsData = await fse.readFile(localSettingsFilePath, 'utf-8');
    const localSettings = JSON.parse(localSettingsData);
    return localSettings.Values?.[workflowCodefulEnabledKey] === 'true';
  } catch {
    return false;
  }
};

/**
 * Checks if the folder contains a project with a reference to the codeful SDK.
 * @param {string} folderPath - The folder path.
 * @returns {Promise<boolean>} Returns true if the folder contains a reference to the codeful SDK, otherwise false.
 */
export const hasCodefulSdkReference = async (folderPath: string): Promise<boolean> => {
  try {
    if (!fse.statSync(folderPath).isDirectory()) {
      return false;
    }
  } catch {
    return false;
  }
  const files = await fse.readdir(folderPath);
  const csprojFile = files.find((file) => file.endsWith('.csproj'));
  if (!csprojFile) {
    return false;
  }

  const csprojContent = await fse.readFile(path.join(folderPath, csprojFile), 'utf-8');
  return containsCodefulSdkReference(csprojContent);
};

export const containsCodefulSdkReference = (csprojContent: string): boolean =>
  csprojContent.toLowerCase().includes(CodefulSdk.WorkflowsSDK.toLowerCase());

function stripXmlComments(xml: string): string {
  // This skips XML comments in local project files before regex parsing; it is not HTML output sanitization.
  let result = '';
  let currentIndex = 0;

  while (currentIndex < xml.length) {
    const commentStart = xml.indexOf('<!--', currentIndex);
    if (commentStart === -1) {
      return result + xml.slice(currentIndex);
    }

    result += xml.slice(currentIndex, commentStart);
    const commentEnd = xml.indexOf('-->', commentStart + '<!--'.length);
    if (commentEnd === -1) {
      return result + xml.slice(commentStart);
    }

    currentIndex = commentEnd + '-->'.length;
  }

  return result;
}

/**
 * Information about the AfterTargets hooks on the codeful project's
 * `CopyToCodefulFolder` and `ReplaceLanguageNetCore` MSBuild targets.
 *
 * Modern codeful project templates run both targets `AfterTargets="Build;Publish"`,
 * which means a plain Debug `Build` is sufficient to populate `lib/codeful` and
 * to perform the `worker.config.json` `dotnet-isolated` -> `dotnet` rewrite.
 * Legacy templates (`AfterTargets="Publish"` only) require an explicit `publish`
 * task before the local debug host can run.
 */
export interface CodefulCsprojBuildHookInfo {
  /** Raw `AfterTargets` attribute value for `CopyToCodefulFolder`, or `null` when the target is absent. */
  copyAfterTargets: string | null;
  /** Raw `AfterTargets` attribute value for `ReplaceLanguageNetCore`, or `null` when the target is absent. */
  replaceLangAfterTargets: string | null;
  /**
   * True iff BOTH targets have `Build` as a semicolon-separated token in their
   * `AfterTargets`. When true, a Debug `Build` alone is expected to produce
   * a runnable `lib/codeful` and the explicit `publish` task can be skipped
   * for local debug.
   */
  runsOnBuild: boolean;
}

const findTargetAfterTargets = (csprojContent: string, targetName: string): string | null => {
  const stripped = stripXmlComments(csprojContent);
  const targetTagRegex = /<Target\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = targetTagRegex.exec(stripped)) !== null) {
    const attrs = match[1];
    const nameMatch = attrs.match(/\bName=["']([^"']+)["']/);
    if (nameMatch?.[1] !== targetName) {
      continue;
    }
    const afterTargetsMatch = attrs.match(/\bAfterTargets=["']([^"']+)["']/);
    return afterTargetsMatch?.[1] ?? '';
  }
  return null;
};

const afterTargetsIncludesBuild = (afterTargets: string | null): boolean => {
  if (!afterTargets) {
    return false;
  }
  return afterTargets
    .split(';')
    .map((token) => token.trim())
    .includes('Build');
};

/**
 * Parses the codeful project's `.csproj` contents to determine whether the
 * `CopyToCodefulFolder` and `ReplaceLanguageNetCore` MSBuild targets run as
 * part of `Build` (in addition to `Publish`).
 *
 * Used by the debug F5 pipeline to decide whether the explicit Release
 * `publish` task can be skipped — a plain Debug `Build` populates the same
 * `lib/codeful` output for modern templates.
 *
 * @param csprojContent - Raw contents of the `.csproj` file.
 * @returns Hook info; `runsOnBuild` is true only when both targets hook `Build`.
 */
export const parseCsprojCopyToCodefulInfo = (csprojContent: string): CodefulCsprojBuildHookInfo => {
  const copyAfterTargets = findTargetAfterTargets(csprojContent, 'CopyToCodefulFolder');
  const replaceLangAfterTargets = findTargetAfterTargets(csprojContent, 'ReplaceLanguageNetCore');
  const runsOnBuild = afterTargetsIncludesBuild(copyAfterTargets) && afterTargetsIncludesBuild(replaceLangAfterTargets);
  return { copyAfterTargets, replaceLangAfterTargets, runsOnBuild };
};

/**
 * Reads the codeful project's `.csproj` from `folderPath` and parses its
 * build-hook info. Returns `null` when no `.csproj` file is present.
 */
export const inspectCodefulCsprojBuildHooks = async (folderPath: string): Promise<CodefulCsprojBuildHookInfo | null> => {
  try {
    if (!fse.statSync(folderPath).isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }
  const files = await fse.readdir(folderPath);
  const csprojFile = files.find((file) => file.endsWith('.csproj'));
  if (!csprojFile) {
    return null;
  }
  const content = await fse.readFile(path.join(folderPath, csprojFile), 'utf-8');
  return parseCsprojCopyToCodefulInfo(content);
};
