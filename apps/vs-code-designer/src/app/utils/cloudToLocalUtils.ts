import type {
  ParametersData,
  ConnectionsData,
  IFunctionWizardContext,
  AzureConnectorDetails,
  ILocalSettingsJson,
} from '@microsoft/vscode-extension-logic-apps';
import { getAzureConnectorDetailsForLocalProject } from '../commands/azureConnectors/azureConnectorDetails';
import { getConnectionsAndSettingsToUpdate, getConnectionsJson, saveConnectionReferences } from './codeless/connection';
import { extend, isEmptyString } from '@microsoft/logic-apps-shared';
import { ext } from '../../extensionVariables';
import { localize } from '../../localize';
import { setPostExtractCache, getPostExtractCache, clearPostExtractCache } from '../state/cloudToLocal';
import { getParametersJson } from './codeless/parameter';
import { areAllConnectionsParameterized, parameterizeConnection } from './codeless/parameterizer';
import * as path from 'path';
import * as fse from 'fs-extra';
import { isCSharpProject } from './detectProjectLanguage';
import {
  azureWebJobsStorageKey,
  connectionsFileName,
  funcIgnoreFileName,
  hostFileName,
  localSettingsFileName,
  parametersFileName,
  vscodeFolderName,
} from '../../constants';
import { addNewFileInCSharpProject } from './codeless/updateBuildFile';
import { writeFormattedJson } from './fs';
import { Uri, window, workspace } from 'vscode';
import { unzipLogicAppArtifacts } from './taskUtils';
import { shouldParameterizeConnections } from './vsCodeConfig/settings';
import { getLocalSettingsJson } from './appSettings/localSettings';
import { callWithTelemetryAndErrorHandling, type IActionContext } from '@microsoft/vscode-azext-utils';
import { getContainingWorkspaceFolder } from './workspace';
import { getExtensionAssetPath } from './extensionAssets';
import AdmZip from 'adm-zip';
import { containsCodefulSdkReference } from './codeful';

export async function extractConnectionDetails(connections: any): Promise<any> {
  const SUBSCRIPTION_INDEX = 2;
  const MANAGED_API_LOCATION_INDEX = 6;
  const MANAGED_CONNECTION_RESOURCE_GROUP_INDEX = 4;

  const details = [];
  const managedApiConnections = connections['managedApiConnections'];
  if (managedApiConnections) {
    for (const connKey in managedApiConnections) {
      if (Object.prototype.hasOwnProperty.call(managedApiConnections, connKey)) {
        const api = managedApiConnections[connKey]['api'];
        const connection = managedApiConnections[connKey]['connection'];
        if (api?.id && connection?.id) {
          const idPath = api['id'];
          const connectionIdPath = connection['id'];
          const apiIdParts = idPath.split('/');
          const connectionIdParts = connectionIdPath.split('/');
          if (apiIdParts) {
            const detail = {
              WORKFLOWS_SUBSCRIPTION_ID: apiIdParts[SUBSCRIPTION_INDEX],
              WORKFLOWS_LOCATION_NAME: apiIdParts[MANAGED_API_LOCATION_INDEX],
              WORKFLOWS_RESOURCE_GROUP_NAME: connectionIdParts[MANAGED_CONNECTION_RESOURCE_GROUP_INDEX],
            };
            details.push(detail);
          }
        }
      }
    }
    return details;
  }
}

export async function extractConnectionSettings(context: IFunctionWizardContext): Promise<Record<string, any>> {
  const logicAppPath = path.join(context.workspacePath, context.logicAppName || 'LogicApp');
  const localSettingsPath = path.join(logicAppPath, localSettingsFileName);

  if (logicAppPath) {
    try {
      const connectionsJson = await getConnectionsJson(logicAppPath);
      const localSettings = JSON.parse(fse.readFileSync(localSettingsPath, 'utf8'));
      if (isEmptyString(connectionsJson)) {
        return;
      }
      const connectionsData = JSON.parse(connectionsJson);

      const connectionsValues = await extractConnectionDetails(connectionsData);
      const connectionDetail = connectionsValues[0];

      context.telemetry.properties.addedConnectionDetails = `Extracted the following settings: ${connectionDetail}`;
      const newValues = {
        ...connectionDetail,
        ...localSettings.Values,
      };
      const settings = {
        ...localSettings,
        Values: newValues,
      };

      return settings;
    } catch (error) {
      context.telemetry.properties.result = 'Failed';
      context.telemetry.properties.errorMessage = error.message;
      console.error('Error encountered while extracting connection details:', error);
    }
  }
}

export async function getParametersArtifactData(projectRoot: string): Promise<string> {
  const connectionFilePath: string = path.join(projectRoot, parametersFileName);
  if (await fse.existsSync(connectionFilePath)) {
    const data: string = (await fse.readFileSync(connectionFilePath, 'utf-8')).toString();
    if (/[^\s]/.test(data)) {
      return data;
    }
  }

  return '';
}

export async function changeAuthTypeToRaw(context: IFunctionWizardContext): Promise<any> {
  const logicAppPath = path.join(context.workspacePath, context.logicAppName || 'LogicApp');
  const connectionsPath = path.join(logicAppPath, connectionsFileName);
  const parametersPath = path.join(logicAppPath, parametersFileName);
  let connectionsData: ConnectionsData = {};
  let parametersJson: ParametersData = {};

  if (logicAppPath) {
    try {
      const connectionsJson = await getConnectionsJson(logicAppPath);
      if (isEmptyString(connectionsJson)) {
        return;
      }
      connectionsData = JSON.parse(connectionsJson);
      parametersJson = await getParametersJson(logicAppPath);
      if (shouldParameterizeConnections()) {
        for (const referenceKey of Object.keys(connectionsData.managedApiConnections)) {
          parametersJson[`${referenceKey}-Authentication`].value = {
            type: 'Raw',
            scheme: 'Key',
            parameter: `@appsetting('${referenceKey}-connectionKey')`,
          };
          context.telemetry.properties.convertParamToRaw = `Converted ${referenceKey}-Authentication parameter to Raw`;
        }
      } else {
        for (const referenceKey of Object.keys(connectionsData.managedApiConnections)) {
          const authentication: string | any = connectionsData.managedApiConnections[referenceKey].authentication;
          if (typeof authentication === 'string') {
            if (authentication.includes('@parameters(') || authentication.includes('@{parameters(')) {
              parametersJson[`${referenceKey}-Authentication`].value = {
                type: 'Raw',
                scheme: 'Key',
                parameter: `@appsetting('${referenceKey}-connectionKey')`,
              };
              context.telemetry.properties.convertParamToRaw = `Converted ${referenceKey}-Authentication parameter to Raw`;
            }
          } else {
            connectionsData.managedApiConnections[referenceKey].authentication = {
              type: 'Raw',
              scheme: 'Key',
              parameter: `@appsetting('${referenceKey}-connectionKey')`,
            };
            context.telemetry.properties.convertAuthInConnectionToRaw = `Converted ${referenceKey} connection authentication to Raw`;
          }
        }
      }
    } catch (error) {
      context.telemetry.properties.result = 'Failed';
      context.telemetry.properties.errorMessage = error.message;
      console.error(error);
    }
    await writeFormattedJson(connectionsPath, connectionsData);
    if (Object.keys(parametersJson).length) {
      await writeFormattedJson(parametersPath, parametersJson);
    }
  }
}

export async function updateConnectionKeys(context: IFunctionWizardContext): Promise<void> {
  let azureDetails: AzureConnectorDetails;
  const logicAppPath = path.join(context.workspacePath, context.logicAppName || 'LogicApp');

  if (logicAppPath) {
    azureDetails = await getAzureConnectorDetailsForLocalProject(context, logicAppPath);
    try {
      const connectionsJson = await getConnectionsJson(logicAppPath);
      if (isEmptyString(connectionsJson)) {
        ext.outputChannel.appendLog(localize('noConnectionKeysFound', 'No connection keys found for validation'));
        return;
      }
      const parametersData = getParametersJson(logicAppPath);
      const connectionsData: ConnectionsData = JSON.parse(connectionsJson);

      if (connectionsData.managedApiConnections && Object.keys(connectionsData.managedApiConnections).length) {
        const connectionsAndSettingsToUpdate = await getConnectionsAndSettingsToUpdate(
          context,
          logicAppPath,
          connectionsData.managedApiConnections,
          azureDetails.tenantId,
          azureDetails.workflowManagementBaseUrl,
          parametersData
        );

        await saveConnectionReferences(context, logicAppPath, connectionsAndSettingsToUpdate);
      }
    } catch (error) {
      const errorMessage = localize(
        'errorVerifyingConnectionKeys',
        'Error encountered while verifying existing managed API connections: {0}',
        error.message ?? error
      );
      ext.outputChannel.appendLog(errorMessage);
      context.telemetry.properties.result = 'Failed';
      context.telemetry.properties.errorMessage = errorMessage;
      throw new Error(errorMessage);
    }
  }
}

export async function parameterizeConnectionsDuringImport(
  context: IFunctionWizardContext,
  localSettingsValues: Record<string, string>
): Promise<void> {
  const logicAppPath = path.join(context.workspacePath, context.logicAppName || 'LogicApp');
  const parametersFilePath = path.join(logicAppPath, parametersFileName);
  const parametersFileExists = fse.existsSync(parametersFilePath);

  if (logicAppPath) {
    try {
      const connectionsJson = await getConnectionsJson(logicAppPath);
      if (isEmptyString(connectionsJson)) {
        return;
      }
      const connectionsData = JSON.parse(connectionsJson);
      const parametersJson = await getParametersJson(logicAppPath);

      if (areAllConnectionsParameterized(connectionsData)) {
        ext.outputChannel.appendLog(localize('connectionsAlreadyParameterized', 'Connections are already parameterized.'));
        return;
      }

      Object.keys(connectionsData).forEach((connectionType) => {
        if (connectionType !== 'serviceProviderConnections') {
          const connectionTypeJson = connectionsData[connectionType];
          Object.keys(connectionTypeJson).forEach((connectionKey) => {
            connectionTypeJson[connectionKey] = parameterizeConnection(
              connectionTypeJson[connectionKey],
              connectionKey,
              parametersJson,
              localSettingsValues
            );

            context.telemetry.properties.parameterizedConnections = `Parameterized ${connectionKey} connection.`;
          });
        }
      });

      if (parametersJson && Object.keys(parametersJson).length) {
        await writeFormattedJson(parametersFilePath, parametersJson);
        if (!parametersFileExists && (await isCSharpProject(logicAppPath))) {
          await addNewFileInCSharpProject(context, parametersFileName, logicAppPath);
        }
      } else if (parametersFileExists) {
        await writeFormattedJson(parametersFilePath, parametersJson);
      }

      await saveConnectionReferences(context, logicAppPath, { connections: connectionsData, settings: localSettingsValues });
    } catch (error) {
      const errorMessage = localize(
        'errorParameterizeConnections',
        'Error encountered while parameterizing existing connections: {0}',
        error.message ?? error
      );
      ext.outputChannel.appendLog(errorMessage);
      context.telemetry.properties.result = 'Failed';
      context.telemetry.properties.errorMessage = errorMessage;
      throw new Error(errorMessage);
    }
  }
}

export async function cleanLocalSettings(context: IFunctionWizardContext): Promise<void> {
  const logicAppPath = path.join(context.workspacePath, context.logicAppName || 'LogicApp');
  const localSettingsPath = path.join(logicAppPath, localSettingsFileName);
  const localSettings = JSON.parse(fse.readFileSync(localSettingsPath, 'utf8'));

  if (localSettings.Values) {
    Object.keys(localSettings.Values).forEach((key) => {
      if (key.startsWith('WEBSITE_') || key === 'ScmType' || key.startsWith('FUNCTIONS_RUNTIME')) {
        delete localSettings.Values[key];
        context.telemetry.properties.removedSetting = `Removing ${key} from local settings`;
      } else if (key === azureWebJobsStorageKey) {
        localSettings.Values[azureWebJobsStorageKey] = 'UseDevelopmentStorage=true';
        context.telemetry.properties.removedSetting = 'Changed AzureWebJobsStorage to UseDevelopmentStorage=true';
      }
    });

    await writeFormattedJson(localSettingsPath, localSettings);
  }
}

export function mergeAppSettings(targetSettings: Record<string, any>, sourceSettings: Record<string, any>): Record<string, any> {
  const newValues = Object.assign({}, targetSettings.Values, sourceSettings.Values);
  return { IsEncrypted: targetSettings.IsEncrypted, Values: newValues };
}

export async function unzipLogicAppPackageIntoWorkspace(context: IFunctionWizardContext): Promise<void> {
  try {
    const data: Buffer | Buffer[] = fse.readFileSync(context.packagePath);
    await unzipLogicAppArtifacts(data, context.projectPath);

    const projectFiles = fse.readdirSync(context.projectPath);
    const filesToExclude = [];
    const excludedFiles = [vscodeFolderName, 'obj', 'bin', localSettingsFileName, hostFileName, funcIgnoreFileName];
    const excludedExt = ['.csproj'];

    projectFiles.forEach((fileName) => {
      if (excludedExt.includes(path.extname(fileName))) {
        filesToExclude.push(path.join(context.projectPath, fileName));
      }
    });

    excludedFiles.forEach((excludedFile) => {
      if (fse.existsSync(path.join(context.projectPath, excludedFile))) {
        filesToExclude.push(path.join(context.projectPath, excludedFile));
      }
    });

    filesToExclude.forEach((filePath) => {
      fse.removeSync(filePath);
      context.telemetry.properties.excludedFile = `Excluded ${filePath} from package`;
    });

    // Create README.md file
    const readMePath = getExtensionAssetPath('readmes', 'importReadMe.md');
    const readMeContent = fse.readFileSync(readMePath, 'utf8');
    fse.writeFileSync(path.join(context.projectPath, 'README.md'), readMeContent);
  } catch (error) {
    context.telemetry.properties.result = 'Failed';
    context.telemetry.properties.errorMessage = error.message;
    console.error(`Failed to extract contents of package to ${context.projectPath}`, error);
  }
}

export async function logicAppPackageProcessing(context: IFunctionWizardContext): Promise<void> {
  const localSettingsPath = path.join(context.projectPath, localSettingsFileName);

  let appSettings: ILocalSettingsJson = {};
  let zipSettings: ILocalSettingsJson = {};
  let connectionsData: ConnectionsData = {};

  try {
    const connectionsString = await getConnectionsJson(context.projectPath);

    // merge the app settings from local.settings.json and the settings from the zip file
    appSettings = await getLocalSettingsJson(context, context.projectPath, false);
    const zipEntries = await getPackageEntries(context.packagePath);
    const zipSettingsBuffer = zipEntries.find((entry) => entry.entryName === localSettingsFileName);
    if (zipSettingsBuffer) {
      context.telemetry.properties.localSettingsInZip = 'Local settings found in the zip file';
      zipSettings = JSON.parse(zipSettingsBuffer.getData().toString('utf8'));
      await writeFormattedJson(localSettingsPath, mergeAppSettings(appSettings, zipSettings));
    }

    if (isEmptyString(connectionsString)) {
      context.telemetry.properties.noConnectionsInZip = 'No connections found in the zip file';
      return;
    }

    connectionsData = JSON.parse(connectionsString);
    if (Object.keys(connectionsData).length && connectionsData.managedApiConnections) {
      /** Extract details from connections and add to local.settings.json
       * independent of the parameterizeConnectionsInProject setting */
      appSettings = await getLocalSettingsJson(context, context.projectPath, false);
      await writeFormattedJson(localSettingsPath, extend(appSettings, await extractConnectionSettings(context)));

      if (shouldParameterizeConnections()) {
        await parameterizeConnectionsDuringImport(context as IFunctionWizardContext, appSettings.Values);
      }

      await changeAuthTypeToRaw(context);
      await updateConnectionKeys(context);
      await cleanLocalSettings(context);
    }

    // OpenFolder will restart the extension host so we will cache README to open on next activation
    const readMePath = path.join(context.projectPath, 'README.md');
    setPostExtractCache(context.projectPath, readMePath);
    // Delete cached information if the extension host was not restarted after 5 seconds
    setTimeout(() => {
      clearPostExtractCache();
    }, 5 * 1000);
    runPostExtractSteps({ projectPath: context.projectPath, textDocumentPath: readMePath });
  } catch (error) {
    context.telemetry.properties.result = 'Failed';
    context.telemetry.properties.errorMessage = error.message;
  }
}

export async function packageContainsCodefulProject(zipFilePath: string): Promise<boolean> {
  return packageEntriesContainCodefulProject(await getPackageEntries(zipFilePath));
}

export function packageEntriesContainCodefulProject(
  zipEntries: Array<{ entryName: string; isDirectory: boolean; getData: () => Buffer }>
): boolean {
  return zipEntries.some((entry) => {
    if (entry.isDirectory || !entry.entryName.toLowerCase().endsWith('.csproj')) {
      return false;
    }

    return containsCodefulSdkReference(entry.getData().toString('utf8'));
  });
}

export async function getPackageEntries(zipFilePath: string) {
  const zip = new AdmZip(zipFilePath);
  return zip.getEntries();
}

export function runPostExtractStepsFromCache(): void {
  const cachedDocument = getPostExtractCache();
  if (cachedDocument) {
    try {
      runPostExtractSteps(cachedDocument);
    } finally {
      clearPostExtractCache();
    }
  }
}

function runPostExtractSteps(cache: { projectPath: string; textDocumentPath: string }): void {
  callWithTelemetryAndErrorHandling('postExtractPackage', async (context: IActionContext) => {
    context.telemetry.suppressIfSuccessful = true;

    if (getContainingWorkspaceFolder(cache.projectPath) && (await fse.pathExists(cache.textDocumentPath))) {
      window.showTextDocument(await workspace.openTextDocument(Uri.file(cache.textDocumentPath)));
    }
    ext.outputChannel.appendLog(localize('finishedImporting', 'Successfully imported project.'));
  });
}
