/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import {
  appKindSetting,
  azureWebJobsFeatureFlagsKey,
  azureWebJobsSecretStorageTypeKey,
  azureWebJobsStorageKey,
  azureStorageTypeSetting,
  customCodeDotNetVersionSettingKey,
  functionsInprocNet8Enabled,
  functionsInprocNet8EnabledTrue,
  localEmulatorConnectionString,
  multiLanguageWorkerSetting,
  ProjectDirectoryPathKey,
  logicAppKind,
  workflowAuthenticationMethodKey,
  workflowAuthenticationMethodMIValue,
  workflowCodefulEnabledKey,
  workerRuntimeKey,
} from '../../../constants';
import { isManagedIdentityAuthEnabled } from '../../utils/vsCodeConfig/settings';
import {
  ProjectPackageType,
  ProjectType,
  TargetFramework,
  WorkerRuntime,
  type ILocalSettingsJson,
} from '@microsoft/vscode-extension-logic-apps';

export interface LocalSettingsProjectConfig {
  projectType?: ProjectType;
  projectPackageType?: ProjectPackageType;
  customCodeTargetFramework?: TargetFramework;
  hasJdbcDriverJars?: boolean;
  isPackageImport?: boolean;
  referencedAppSettings?: string[];
}

/**
 * Generates the canonical local.settings.json content for a Logic App project.
 *
 * @param projectPath - The project path (used for ProjectDirectoryPath).
 * @param config - The detected or creation-time project shape and content signals.
 */
export function generateLocalSettingsJson(projectPath?: string, config: LocalSettingsProjectConfig = {}): ILocalSettingsJson {
  const { projectType, projectPackageType = ProjectPackageType.Bundle } = config;
  const values: Record<string, string> = {};

  values[azureWebJobsStorageKey] = localEmulatorConnectionString;
  values[functionsInprocNet8Enabled] = functionsInprocNet8EnabledTrue;
  values[workerRuntimeKey] = WorkerRuntime.Dotnet;
  values[appKindSetting] = logicAppKind;
  if (projectPath) {
    values[ProjectDirectoryPathKey] = projectPath;
  }

  if (isManagedIdentityAuthEnabled()) {
    values[workflowAuthenticationMethodKey] = workflowAuthenticationMethodMIValue;
  }

  if ((projectType !== undefined && projectType !== ProjectType.logicApp) || config.hasJdbcDriverJars) {
    values[azureWebJobsFeatureFlagsKey] = multiLanguageWorkerSetting;
  }

  if (projectType === ProjectType.codeful) {
    values[workflowCodefulEnabledKey] = 'true';
  }
  const customCodeDotNetVersion = getCustomCodeDotNetVersion(config, projectPackageType);
  if (customCodeDotNetVersion) {
    values[customCodeDotNetVersionSettingKey] = customCodeDotNetVersion;
  }
  for (const settingName of config.referencedAppSettings ?? []) {
    values[settingName] ??= '';
  }

  return {
    IsEncrypted: false,
    Values: values,
  };
}

function getCustomCodeDotNetVersion(
  config: LocalSettingsProjectConfig,
  projectPackageType: ProjectPackageType
): TargetFramework | undefined {
  if (
    (config.isPackageImport && config.projectType === ProjectType.logicApp) ||
    (projectPackageType === ProjectPackageType.Nuget && config.projectType !== ProjectType.codeful)
  ) {
    return undefined;
  }
  if (config.projectType === ProjectType.logicApp || config.projectType === ProjectType.codeful) {
    return TargetFramework.Net10;
  }
  if (
    config.projectType === ProjectType.customCode &&
    (config.customCodeTargetFramework === TargetFramework.Net8 || config.customCodeTargetFramework === TargetFramework.Net10)
  ) {
    return config.customCodeTargetFramework;
  }
  return undefined;
}

/**
 * Generates the canonical design-time local.settings.json content for a Logic App project.
 *
 * @param isDesignTime - Whether to generate design-time settings (workflow-designtime folder).
 * @param projectPath - The project path (used for ProjectDirectoryPath).
 * @param logicAppType - The project type (affects feature flags and codeful settings).
 * @param useNodeWorker - Whether to use Node runtime for design-time (default: false/dotnet).
 */
export function generateDesignTimeLocalSettingsJson(
  projectPath?: string,
  logicAppType?: ProjectType,
  useNodeWorker = false
): ILocalSettingsJson {
  const values: Record<string, string> = {};

  values[appKindSetting] = logicAppKind;
  if (projectPath) {
    values[ProjectDirectoryPathKey] = projectPath;
  }

  if (isManagedIdentityAuthEnabled()) {
    values[workflowAuthenticationMethodKey] = workflowAuthenticationMethodMIValue;
  }

  if (useNodeWorker || logicAppType === ProjectType.codeful) {
    values[workerRuntimeKey] = WorkerRuntime.Node;
  } else {
    values[workerRuntimeKey] = WorkerRuntime.Dotnet;
    values[functionsInprocNet8Enabled] = functionsInprocNet8EnabledTrue;
  }

  values[azureWebJobsSecretStorageTypeKey] = azureStorageTypeSetting;

  if (logicAppType === ProjectType.codeful) {
    values[workflowCodefulEnabledKey] = 'true';
  }

  return {
    IsEncrypted: false,
    Values: values,
  };
}
