/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { WorkerRuntime } from '@microsoft/vscode-extension-logic-apps';
import {
  ProjectDirectoryPathKey,
  appKindSetting,
  designTimeDirectoryName,
  designerStartApi,
  functionsInprocNet8Enabled,
  functionsInprocNet8EnabledTrue,
  hostFileContent,
  hostFileName,
  localSettingsFileName,
  logicAppKind,
  workerRuntimeKey,
} from '../../../constants';
import { ext } from '../../../extensionVariables';
import { localize } from '../../../localize';
import { addOrUpdateLocalAppSettings } from '../../utils/appSettings/localSettings';
import { useNodeDesignTimeWorker } from '../../utils/vsCodeConfig/settings';
import {
  createJsonFile,
  getOrCreateDesignTimeDirectory,
  isDesignTimeUp,
  startDesignTimeProcess,
  waitForDesignTimeStartUp,
} from '../../utils/codeless/startDesignTimeApi';
import { getDesignTimeProcessController } from '../../utils/codeless/designTimeProcessController';
import { getFunctionsCommand } from '../../utils/funcCoreTools/funcVersion';
import { backendRuntimeBaseUrl } from './extensionConfig';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { ProgressLocation, type Uri, window } from 'vscode';
import { generateDesignTimeLocalSettingsJson } from '../../projectConsistency/fileGenerators';
import { detectProjectType } from '../../utils/project';

// NOTE: LA Standard ext does this in workflowFolder/workflow-designtime
// For now at least, DM is just going to do everything in workflowFolder

export async function startBackendRuntime(context: IActionContext, projectPath: string): Promise<void> {
  const designTimeDirectory: Uri | undefined = await getOrCreateDesignTimeDirectory(designTimeDirectoryName, projectPath);
  const controller = getDesignTimeProcessController(projectPath);

  await window.withProgress({ location: ProgressLocation.Notification }, async (progress) => {
    progress.report({ message: 'Starting backend runtime, this may take a few seconds...' });

    try {
      await controller.start(async (signal) => {
        const designTimeInst = controller.instance;
        const port = await controller.ensurePort(signal);
        // Note: Must append operationGroups as it's a valid endpoint to ping.
        const url = `${backendRuntimeBaseUrl}${port}${designerStartApi}`;
        const { getExperimentalBundleRuntime } = await import('../../utils/bundleFeed');
        const experimentalBundle = await getExperimentalBundleRuntime(context, projectPath);
        controller.throwIfStopped(signal);

        if (await isDesignTimeUp(url, signal)) {
          if (designTimeInst.experimentalBundleSource !== experimentalBundle?.env.FUNCTIONS_EXTENSIONBUNDLE_SOURCE_URI) {
            throw new Error(
              "The running backend host does not match the experimental bundle selection. Stop this project's host and reopen it."
            );
          }
          ext.outputChannel.appendLine(localize('RuntimeAlreadyRunning', 'Backend runtime is already running'));
          return;
        }
        await controller.prepareProcessReplacement(signal);

        const logicAppType = await detectProjectType(projectPath);
        const useNodeWorker = useNodeDesignTimeWorker(projectPath);
        const settingsFileContent = generateDesignTimeLocalSettingsJson(projectPath, logicAppType, useNodeWorker);
        if (!designTimeDirectory) {
          throw new Error("Workflow folder doesn't exist");
        }

        await createJsonFile(designTimeDirectory, hostFileName, hostFileContent);
        await createJsonFile(designTimeDirectory, localSettingsFileName, settingsFileContent);
        const runtimeSettings: Record<string, string> = {
          [appKindSetting]: logicAppKind,
          [ProjectDirectoryPathKey]: projectPath,
          [workerRuntimeKey]: useNodeWorker ? WorkerRuntime.Node : WorkerRuntime.Dotnet,
        };
        if (!useNodeWorker) {
          runtimeSettings[functionsInprocNet8Enabled] = functionsInprocNet8EnabledTrue;
        }
        await addOrUpdateLocalAppSettings(context, designTimeDirectory.fsPath, runtimeSettings, true);
        controller.throwIfStopped(signal);
        const cwd: string = designTimeDirectory.fsPath;
        const portArgs = `--port ${port}`;
        startDesignTimeProcess(ext.outputChannel, cwd, getFunctionsCommand(), ['host', 'start', portArgs], experimentalBundle?.env);
        designTimeInst.experimentalBundleSource = experimentalBundle?.env.FUNCTIONS_EXTENSIONBUNDLE_SOURCE_URI;
        await waitForDesignTimeStartUp(context, projectPath, url, true, signal);
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('does not match the experimental bundle selection')) {
        throw error;
      }
      const errMsg = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error';
      ext.outputChannel.appendLine(localize('RuntimeFailedToStart', 'Backend runtime failed to start. Error: "{0}".', errMsg));
      throw error;
    }
  });
}
