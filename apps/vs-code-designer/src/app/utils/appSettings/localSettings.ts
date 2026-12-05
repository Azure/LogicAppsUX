/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import {
  azureWebJobsStorageKey,
  localSettingsFileName,
  logicAppsProjectMetadataFileName,
  appKindSetting,
  azureWebJobsSecretStorageTypeKey,
  azureStorageTypeSetting,
  connectionsFileName,
  customCodeDotNetVersionSettingKey,
  parametersFileName,
  vscodeFolderName,
  workflowFileName,
} from '../../../constants';
import { localize } from '../../../localize';
import { decryptLocalSettings } from '../../commands/appSettings/decryptLocalSettings';
import { encryptLocalSettings } from '../../commands/appSettings/encryptLocalSettings';
import { writeFormattedJson } from '../fs';
import { parseJson } from '../parseJson';
import {
  generateDesignTimeLocalSettingsJson,
  generateLocalSettingsJson,
  type LocalSettingsProjectConfig,
} from '../../projectConsistency/fileGenerators';
import { DialogResponses, parseError } from '@microsoft/vscode-azext-utils';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { MismatchBehavior, ProjectType, TargetFramework, type ILocalSettingsJson } from '@microsoft/vscode-extension-logic-apps';
import * as fse from 'fs-extra';
import * as path from 'path';
import { Uri } from 'vscode';
import { useNodeDesignTimeWorker } from '../vsCodeConfig/settings';
import { detectProjectPackageType, detectProjectType } from '../project';
import { detectCustomCodeTargetFramework } from '../customCodeUtils';
import { hasJdbcDriverJars } from '../java/jdbcConnector';

const appSettingReferenceRegex = /appsetting\(\s*['"]([^'"]+)['"]\s*\)/g;
const packageImportReadmeMarker = '## Azure Logic Apps workspace - Create from package';

/**
 * Updates local.settings.json file.
 * @param {IActionContext} context - Command context.
 * @param {string} projectPath - Project path with local.settings.json file.
 * @param {boolean} settingsToAdd - Settings data to updata.
 * @param {boolean} isDesignTime - A flag indicating whether it is design time or not.
 */
export async function addOrUpdateLocalAppSettings(
  context: IActionContext,
  projectPath: string,
  settingsToAdd: Record<string, string>,
  isDesignTime = false
): Promise<void> {
  await mutateLocalAppSettings(
    context,
    projectPath,
    (settings) => {
      settings.Values = {
        ...settings.Values,
        ...settingsToAdd,
      };
      return true;
    },
    { createIfMissing: true, isDesignTime }
  );
}

export async function removeLocalAppSettings(context: IActionContext, projectPath: string, settingsToRemove: string[]): Promise<void> {
  await mutateLocalAppSettings(context, projectPath, (settings) => {
    let changed = false;
    for (const key of settingsToRemove) {
      if (settings.Values?.[key] !== undefined) {
        delete settings.Values[key];
        changed = true;
      }
    }
    return changed;
  });
}

/**
 * Adds/updates the `LOGIC_APPS_CUSTOMCODE_DOTNETVERSION` app setting when custom code is added to an
 * existing Logic App. New-project settings are generated completely by `generateLocalSettingsJson`.
 * Reuses {@link addOrUpdateLocalAppSettings} so unrelated existing settings and encrypted-settings behavior
 * are preserved.
 * @param {IActionContext} context - Command context.
 * @param {string} projectPath - The authoritative Logic App project path (i.e. `context.projectPath`).
 * @param {ProjectType} [projectType] - The project type of the logic app.
 * @param {TargetFramework} [targetFramework] - The target framework of the associated custom code functions project.
 */
export async function addCustomCodeDotNetVersionSetting(
  context: IActionContext,
  projectPath: string,
  projectType?: ProjectType,
  targetFramework?: TargetFramework
): Promise<void> {
  if (projectType !== ProjectType.customCode || (targetFramework !== TargetFramework.Net8 && targetFramework !== TargetFramework.Net10)) {
    return;
  }

  await addOrUpdateLocalAppSettings(context, projectPath, {
    [customCodeDotNetVersionSettingKey]: targetFramework,
  });
}

/**
 * Gets local.settings.json file.
 * @param {IActionContext} context - Command context.
 * @param {string} projectPath - The logic app project path.
 * @param {boolean} isDesignTime - A flag indicating whether it is design time or not.
 * @returns {Promise<ILocalSettingsJson>} local.setting.json file.
 */
export async function getLocalSettingsJson(
  context: IActionContext,
  projectPath: string,
  isDesignTime = false
): Promise<ILocalSettingsJson> {
  return (await readLocalSettings(context, projectPath, isDesignTime, true)).settings;
}

export async function getLocalSettingsProjectConfig(projectPath: string): Promise<LocalSettingsProjectConfig> {
  const [projectType, projectPackageType, hasJdbcDriverJarsValue, isPackageImport, referencedAppSettings] = await Promise.all([
    detectProjectType(projectPath),
    detectProjectPackageType(projectPath),
    hasJdbcDriverJars(projectPath),
    isPackageImportedProject(projectPath),
    getReferencedAppSettings(projectPath),
  ]);
  return {
    projectType,
    projectPackageType,
    customCodeTargetFramework: projectType === ProjectType.customCode ? await detectCustomCodeTargetFramework(projectPath) : undefined,
    hasJdbcDriverJars: hasJdbcDriverJarsValue,
    isPackageImport,
    referencedAppSettings,
  };
}

export async function getReferencedAppSettings(projectPath: string): Promise<string[]> {
  const keys = new Set<string>();
  const addReferences = (content: string): void => {
    for (const key of extractAppSettingReferences(content)) {
      keys.add(key);
    }
  };

  addReferences(await readFileTextSafe(path.join(projectPath, connectionsFileName)));
  addReferences(await readFileTextSafe(path.join(projectPath, parametersFileName)));

  try {
    const subPaths: string[] = await fse.readdir(projectPath);
    for (const subPath of subPaths) {
      const workflowFilePath = path.join(projectPath, subPath, workflowFileName);
      if (await fse.pathExists(workflowFilePath)) {
        addReferences(await readFileTextSafe(workflowFilePath));
      }
    }
  } catch {
    // If the project cannot be enumerated, use any connections/parameters references found above.
  }

  return Array.from(keys);
}

export function extractAppSettingReferences(content: string): string[] {
  if (!content) {
    return [];
  }

  const keys = new Set<string>();
  appSettingReferenceRegex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = appSettingReferenceRegex.exec(content)) !== null) {
    if (match[1]) {
      keys.add(match[1]);
    }
  }
  return Array.from(keys);
}

interface LocalSettingsReadResult {
  fileExisted: boolean;
  localSettingsPath: string;
  localSettingsUri: Uri;
  settings: ILocalSettingsJson;
  wasEncrypted: boolean;
}

async function readLocalSettings(
  context: IActionContext,
  projectPath: string,
  isDesignTime: boolean,
  restoreEncryptionAfterRead: boolean
): Promise<LocalSettingsReadResult> {
  const localSettingsPath = path.join(projectPath, localSettingsFileName);
  const localSettingsUri = Uri.file(localSettingsPath);
  const fileExisted = fse.existsSync(localSettingsPath);
  let wasEncrypted = false;
  if (fileExisted) {
    const data: string = (await fse.readFile(localSettingsPath)).toString();

    if (/[^\s]/.test(data)) {
      try {
        const localSettings = parseJson(data) as ILocalSettingsJson;
        localSettings.Values = localSettings.Values || {};
        wasEncrypted = Boolean(localSettings.IsEncrypted);
        const resolvedSettings = wasEncrypted
          ? await readDecryptedLocalSettings(localSettingsUri, localSettingsPath, restoreEncryptionAfterRead)
          : localSettings;
        resolvedSettings.Values ??= {};

        if (isDesignTime) {
          resolvedSettings.Values[azureWebJobsSecretStorageTypeKey] = azureStorageTypeSetting;
          delete resolvedSettings.Values[azureWebJobsStorageKey];
        }
        return { fileExisted, localSettingsPath, localSettingsUri, settings: resolvedSettings, wasEncrypted };
      } catch (error) {
        const message: string = localize('failedToParse', 'Failed to parse "{0}": {1}.', localSettingsFileName, parseError(error).message);
        throw new Error(message);
      }
    }
  }

  const config = await getLocalSettingsProjectConfig(projectPath);
  const useNodeWorker = useNodeDesignTimeWorker(projectPath);
  const settings = isDesignTime
    ? generateDesignTimeLocalSettingsJson(projectPath, config.projectType, useNodeWorker)
    : generateLocalSettingsJson(projectPath, config);
  return { fileExisted, localSettingsPath, localSettingsUri, settings, wasEncrypted };
}

async function readDecryptedLocalSettings(
  localSettingsUri: Uri,
  localSettingsPath: string,
  restoreEncryptionAfterRead: boolean
): Promise<ILocalSettingsJson> {
  await decryptLocalSettings(localSettingsUri);
  try {
    return (await fse.readJson(localSettingsPath)) as ILocalSettingsJson;
  } catch (error) {
    if (!restoreEncryptionAfterRead) {
      await encryptLocalSettings(localSettingsUri);
    }
    throw error;
  } finally {
    if (restoreEncryptionAfterRead) {
      await encryptLocalSettings(localSettingsUri);
    }
  }
}

async function mutateLocalAppSettings(
  context: IActionContext,
  projectPath: string,
  mutation: (settings: ILocalSettingsJson) => boolean,
  options: { createIfMissing?: boolean; isDesignTime?: boolean } = {}
): Promise<void> {
  if (!options.createIfMissing && !fse.existsSync(path.join(projectPath, localSettingsFileName))) {
    return;
  }
  const result = await readLocalSettings(context, projectPath, options.isDesignTime ?? false, false);
  try {
    result.settings.Values ??= {};
    const changed = mutation(result.settings);
    if ((!result.fileExisted && !options.createIfMissing) || (!changed && result.fileExisted)) {
      return;
    }
    await writeFormattedJson(result.localSettingsPath, result.settings);
  } finally {
    if (result.wasEncrypted) {
      await encryptLocalSettings(result.localSettingsUri);
    }
  }
}

async function readFileTextSafe(filePath: string): Promise<string> {
  try {
    if (await fse.pathExists(filePath)) {
      return (await fse.readFile(filePath)).toString();
    }
  } catch {
    // Missing or unreadable project files do not contribute referenced settings.
  }
  return '';
}

async function isPackageImportedProject(projectPath: string): Promise<boolean> {
  try {
    const metadata = await fse.readJson(path.join(projectPath, vscodeFolderName, logicAppsProjectMetadataFileName));
    if (metadata?.source === 'package') {
      return true;
    }
  } catch {
    // Older imported projects predate machine-owned provenance metadata.
  }
  const readmeContent = await readFileTextSafe(path.join(projectPath, 'README.md'));
  return readmeContent.includes(packageImportReadmeMarker);
}

/**
 * Set local.settings.json values.
 * @param {IActionContext} context - The action context.
 * @param {string} projectPath - The logic app project path.
 * @param {string} key - The key to be updated.
 * @param {string} value - The value to be updated.
 * @param {MismatchBehavior} behavior - The behaviour of the update.
 */
export async function setLocalAppSetting(
  context: IActionContext,
  projectPath: string,
  key: string,
  value: string,
  behavior: MismatchBehavior = MismatchBehavior.Prompt
): Promise<void> {
  const localSettingsPath: string = path.join(projectPath, localSettingsFileName);
  const settings: ILocalSettingsJson = await getLocalSettingsJson(context, projectPath);

  settings.Values = settings.Values || {};
  if (settings.Values[key] === value) {
    return;
  }
  if (settings.Values[key]) {
    if (behavior === MismatchBehavior.Prompt) {
      const message: string = localize('SettingAlreadyExists', "Local app setting '{0}' already exists. Overwrite?", key);
      if (
        (await context.ui.showWarningMessage(message, { modal: true }, DialogResponses.yes, DialogResponses.cancel)) !== DialogResponses.yes
      ) {
        return;
      }
    } else if (behavior === MismatchBehavior.DontChange) {
      return;
    }
  }

  settings.Values[key] = value;
  await writeFormattedJson(localSettingsPath, settings);
}

/**
 * Gets azure web storage or emulator configuration.
 * @param {IActionContext} context - Command context.
 * @param {string} projectPath - Project path.
 * @returns {Promise<string | undefined>} Azure web storage or emulator configuration.
 */
export async function getAzureWebJobsStorage(context: IActionContext, projectPath: string): Promise<string | undefined> {
  if (process.env[azureWebJobsStorageKey]) {
    return process.env[azureWebJobsStorageKey];
  }

  const settings: ILocalSettingsJson = await getLocalSettingsJson(context, projectPath);
  return settings.Values && settings.Values[azureWebJobsStorageKey];
}

export async function removeAppKindFromLocalSettings(projectPath: string, context: IActionContext): Promise<void> {
  const localSettingsPath: string = path.join(projectPath, localSettingsFileName);
  const settings: ILocalSettingsJson = await getLocalSettingsJson(context, projectPath);

  if (settings.Values && settings.Values[appKindSetting]) {
    delete settings.Values[appKindSetting];
    await writeFormattedJson(localSettingsPath, settings);
  }
}
