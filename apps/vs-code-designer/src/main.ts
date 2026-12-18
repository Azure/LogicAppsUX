import './nodeUtilCompatibility';
import { LogicAppResolver } from './LogicAppResolver';
import { registerCommands } from './app/commands/registerCommands';
import { getResourceGroupsApi } from './app/resourcesExtension/getExtensionApi';
import type { AzureAccountTreeItemWithProjects } from './app/tree/AzureAccountTreeItemWithProjects';
import { downloadExtensionBundle } from './app/utils/bundleFeed';
import { stopAllDesignTimeApis, startDesignTimeApi } from './app/utils/codeless/startDesignTimeApi';
import { UriHandler } from './app/utils/codeless/urihandler';
import { getExtensionVersion, initializeCustomExtensionContext, updateLogicAppsContext } from './app/utils/extension';
import { invalidateAzureDetailsCacheForSettingsFile } from './app/commands/azureConnectors/azureConnectorDetails';
import { registerFuncHostTaskEvents } from './app/utils/funcCoreTools/funcHostTask';
import { shouldRequireStrictDependencyValidation } from './app/utils/strictDependencyValidation';
import { ensureVSCodeFiles } from './app/projectConsistency/vscodeConsistency';
import {
  autoStartDesignTimeSetting,
  DependencyDefaultPath,
  dotNetBinaryPathSettingKey,
  extensionCommand,
  extensionEvent,
  funcCoreToolsBinaryPathSettingKey,
  localSettingsFileName,
  logicAppFilter,
  nodeJsBinaryPathSettingKey,
  parameterizeConnectionsInProjectLoadSetting,
} from './constants';
import { ext } from './extensionVariables';
import { registerAppServiceExtensionVariables } from '@microsoft/vscode-azext-azureappservice';
import {
  callWithTelemetryAndErrorHandling,
  createAzExtOutputChannel,
  DialogResponses,
  registerEvent,
  registerUIExtensionVariables,
} from '@microsoft/vscode-azext-utils';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import * as vscode from 'vscode';
import { ensureWorkspace } from './app/commands/ensureWorkspace';
import TelemetryReporter from '@vscode/extension-telemetry';
import { createAzureSubscriptionProvider } from './app/utils/services/VSCodeAzureSubscriptionProvider';
import { logExtensionSettings, logSubscriptions } from './app/utils/telemetry';
import { registerAzureUtilsExtensionVariables } from '@microsoft/vscode-azext-azureutils';
import { getAzExtResourceType, getAzureResourcesExtensionApi } from '@microsoft/vscode-azureresources-api';
import { startLogicAppsLanguageClient } from './app/languageServer/languageClient';
import { runPostExtractStepsFromCache } from './app/utils/cloudToLocalUtils';
import { hasCodefulWorkflowSetting } from './app/utils/codeful';
import { logicAppDebugConfigProvider, setDebugActivationReady } from './app/utils/debug';
import { enableLocalManagedIdentityAuth } from './app/utils/managedIdentity';
import { localize } from './localize';
import { isDevContainerWorkspace } from './app/utils/devContainerUtils';
import { parameterizeAllConnections } from './app/commands/parameterizeConnections';
import {
  getWorkspaceSetting,
  isManagedIdentityAuthEnabled,
  isProjectConsistencyCheckEnabled,
  shouldParameterizeConnections,
  updateGlobalSetting,
} from './app/utils/vsCodeConfig/settings';
import {
  isAutoStartDesignTimeNotificationSuppressed,
  isManagedIdentityAuthNotificationSuppressed,
  isParameterizeConnectionsNotificationSuppressed,
  suppressAutoStartDesignTimeNotification,
  suppressManagedIdentityAuthNotification,
  suppressParameterizeConnectionsNotification,
} from './app/state/notifications';
import { useBinariesDependencies } from './app/utils/binaries';
import { validateAndInstallBinaries } from './app/commands/binaries/validateAndInstallBinaries';
import { ensureProjectFiles } from './app/projectConsistency/projectFilesConsistency';
import { runProjectConsistencyCheck } from './app/commands/runProjectConsistencyCheck';
import { getWorkspaceLogicAppRoots } from './app/utils/workspace';
import { ensureWorkflowManagementBaseUrl } from './app/utils/azureEnvironment/workflowManagementBaseUrl';
import { registerDataMapperV3 } from './app/utils/mapper';
import { migrateLegacyDataMapperProjects } from './app/utils/legacyDataMapperMigration';

const telemetryString = 'setInGitHubBuild';
interface RuntimeInitializationState {
  cancelled: boolean;
  onboardingStarted: boolean;
  isDevContainer?: boolean;
  languageClientStarted: boolean;
  scheduledDesignTimeProjects: Set<string>;
  designTimePrompt?: Promise<boolean> | null;
  resolveDebugActivation: () => void;
  rejectDebugActivation: (reason?: unknown) => void;
}

let runtimeInitialization: RuntimeInitializationState | undefined;

export async function activate(context: vscode.ExtensionContext) {
  await updateLogicAppsContext();

  ext.context = context;
  ext.extensionVersion = getExtensionVersion();
  ext.telemetryReporter = new TelemetryReporter(telemetryString);
  context.subscriptions.push(ext.telemetryReporter);

  ext.outputChannel = createAzExtOutputChannel('Azure Logic Apps (Standard)', ext.prefix);
  ext.subscriptionProvider = await createAzureSubscriptionProvider();
  registerDataMapperV3(context);
  registerAzureDetailsCacheInvalidation(context);

  registerUIExtensionVariables(ext);
  registerAzureUtilsExtensionVariables(ext);
  registerAppServiceExtensionVariables(ext);

  const initialization = createRuntimeInitializationState();
  runtimeInitialization = initialization;
  vscode.debug.registerDebugConfigurationProvider('logicapp', logicAppDebugConfigProvider);

  context.subscriptions.push({ dispose: () => cancelRuntimeInitialization(initialization) });
  await callWithTelemetryAndErrorHandling(extensionCommand.activate, async (activateContext: IActionContext) => {
    activateContext.telemetry.properties.isActivationEvent = 'true';
    activateContext.errorHandling.rethrow = true;

    // Workspace setup and consistency checks
    runPostExtractStepsFromCache();
    callWithTelemetryAndErrorHandling('activate.logSubscriptions', async (actionContext: IActionContext) => {
      actionContext.telemetry.properties.isActivationEvent = 'true';
      await logSubscriptions(actionContext);
    });

    activateContext.telemetry.properties.lastStep = 'registerCommands';
    registerCommands();

    if (vscode.workspace.workspaceFolders && (await getWorkspaceLogicAppRoots()).length > 0) {
      if (await migrateLegacyDataMapperProjects()) {
        return;
      }
      await prepareWorkspaceProjects(activateContext);
    }

    activateContext.telemetry.properties.lastStep = 'registerFuncHostTaskEvents';
    registerFuncHostTaskEvents();

    registerWorkspaceProjectWatchers(context, activateContext, initialization);
    await initializeRuntimeForWorkspace(initialization, activateContext);

    await registerAzureResources(context);

    vscode.window.registerUriHandler(new UriHandler());

    logExtensionSettings(activateContext);
  }).catch((error) => {
    cancelRuntimeInitialization(initialization);
    throw error;
  });
}

function registerAzureDetailsCacheInvalidation(context: vscode.ExtensionContext): void {
  const watcher = vscode.workspace.createFileSystemWatcher(`**/${localSettingsFileName}`);
  const invalidate = (uri: vscode.Uri) => invalidateAzureDetailsCacheForSettingsFile(uri.fsPath);
  context.subscriptions.push(watcher, watcher.onDidCreate(invalidate), watcher.onDidChange(invalidate), watcher.onDidDelete(invalidate));
}

async function prepareWorkspaceProjects(activateContext: IActionContext): Promise<void> {
  activateContext.telemetry.properties.lastStep = 'ensureWorkspace';
  await callWithTelemetryAndErrorHandling('activate.ensureWorkspace', async (actionContext: IActionContext) => {
    actionContext.telemetry.properties.isActivationEvent = 'true';
    actionContext.errorHandling.rethrow = true;
    actionContext.errorHandling.suppressDisplay = true;
    await ensureWorkspace(actionContext);
  });

  if (isProjectConsistencyCheckEnabled()) {
    await ensureWorkspaceProjectConsistency(activateContext);
  }

  // Not awaited so activation isn't delayed; failures are shown as notifications by the telemetry wrapper.
  // Repairs run before parameterization, which reads and saves a full settings snapshot: it then sees the repaired
  // value, and an unanswered parameterization prompt can't delay the repair.
  activateContext.telemetry.properties.lastStep = 'ensureWorkflowManagementBaseUrl';
  const projectPaths = await getWorkspaceLogicAppRoots();
  const repairs = projectPaths.map((projectPath) =>
    callWithTelemetryAndErrorHandling('activate.ensureWorkflowManagementBaseUrl', async (actionContext: IActionContext) => {
      actionContext.telemetry.properties.isActivationEvent = 'true';
      await ensureWorkflowManagementBaseUrl(actionContext, projectPath);
    })
  );

  activateContext.telemetry.properties.lastStep = 'parameterizeConnections';
  callWithTelemetryAndErrorHandling('activate.parameterizeAllConnections', async (actionContext: IActionContext) => {
    actionContext.telemetry.properties.isActivationEvent = 'true';
    await Promise.all(repairs);
    if (shouldParameterizeConnections() || (await promptShouldParameterizeConnections(actionContext))) {
      actionContext.telemetry.properties.actionTaken = 'true';
      await parameterizeAllConnections(actionContext);
    }
  });
}

async function ensureWorkspaceProjectConsistency(activateContext: IActionContext): Promise<void> {
  const projectPaths = await getWorkspaceLogicAppRoots();

  activateContext.telemetry.properties.lastStep = 'ensureProjectFiles';
  await Promise.all(
    projectPaths.map(async (projectPath) => {
      await callWithTelemetryAndErrorHandling('activate.ensureProjectFiles', async (actionContext: IActionContext) => {
        actionContext.telemetry.properties.isActivationEvent = 'true';
        await ensureProjectFiles(actionContext, projectPath);
      });
    })
  );

  activateContext.telemetry.properties.lastStep = 'ensureVSCodeFiles';
  callWithTelemetryAndErrorHandling('activate.ensureVSCodeFiles', async (actionContext: IActionContext) => {
    actionContext.telemetry.properties.isActivationEvent = 'true';
    await ensureVSCodeFiles(actionContext, projectPaths);
  });
}

function registerWorkspaceProjectWatchers(
  context: vscode.ExtensionContext,
  activateContext: IActionContext,
  initialization: RuntimeInitializationState
): void {
  initializeCustomExtensionContext(context, async () => {
    await refreshWorkspaceProjects(initialization).catch((error) => {
      ext.outputChannel?.appendLog(localize('workspaceProjectRefreshFailed', 'Workspace project refresh failed: {0}', String(error)));
    });
  });
  activateContext.telemetry.properties.lastStep = 'registerWorkspaceFolderChangeEvent';
  registerEvent(
    extensionEvent.onDidChangeWorkspaceFolders,
    vscode.workspace.onDidChangeWorkspaceFolders,
    async (actionContext: IActionContext) => {
      await refreshWorkspaceProjects(initialization);
      await runProjectConsistencyCheck(actionContext);
    }
  );
}

async function registerAzureResources(context: vscode.ExtensionContext): Promise<void> {
  ext.rgApi = await getResourceGroupsApi();
  // @ts-expect-error _rootTreeItem does not exist on type AzExtTreeDataProvider
  ext.azureAccountTreeItem = ext.rgApi.appResourceTree._rootTreeItem as AzureAccountTreeItemWithProjects;

  context.subscriptions.push(ext.outputChannel);
  context.subscriptions.push(ext.azureAccountTreeItem);

  ext.rgApi.registerApplicationResourceResolver(getAzExtResourceType(logicAppFilter)!, new LogicAppResolver());
  ext.rgApiV2 = await getAzureResourcesExtensionApi(context, '2.0.0');
}

function createRuntimeInitializationState(): RuntimeInitializationState {
  let resolveDebugActivation!: () => void;
  let rejectDebugActivation!: (reason?: unknown) => void;
  const debugActivationReady = new Promise<void>((resolve, reject) => {
    resolveDebugActivation = resolve;
    rejectDebugActivation = reject;
  });
  debugActivationReady.catch(() => undefined);
  setDebugActivationReady(debugActivationReady);
  return {
    cancelled: false,
    onboardingStarted: false,
    languageClientStarted: false,
    scheduledDesignTimeProjects: new Set(),
    resolveDebugActivation,
    rejectDebugActivation,
  };
}

function cancelRuntimeInitialization(initialization: RuntimeInitializationState | undefined): void {
  if (!initialization) {
    return;
  }
  initialization.cancelled = true;
  initialization.rejectDebugActivation(
    new Error(localize('debugPrerequisitesInitializationFailed', 'Logic Apps debug prerequisites failed to initialize.'))
  );
}

async function refreshWorkspaceProjects(initialization: RuntimeInitializationState): Promise<void> {
  await updateLogicAppsContext();
  await initializeRuntimeForWorkspace(initialization);
}

async function initializeRuntimeForWorkspace(initialization: RuntimeInitializationState, inlineContext?: IActionContext): Promise<void> {
  if (initialization.cancelled) {
    return;
  }
  if (initialization.isDevContainer !== undefined) {
    await startWorkspaceProjectServices(initialization, initialization.isDevContainer);
    return;
  }
  if (initialization.onboardingStarted || !(await getWorkspaceLogicAppRoots()).length) {
    return;
  }
  // Discovery yields; another workspace event may have started initialization.
  if (initialization.onboardingStarted || initialization.cancelled) {
    return;
  }
  initialization.onboardingStarted = true;
  if (inlineContext && shouldRequireStrictDependencyValidation()) {
    await initializeRuntime(inlineContext, initialization);
  } else {
    callWithTelemetryAndErrorHandling('activate.initializeRuntime', async (runtimeContext: IActionContext) => {
      runtimeContext.telemetry.properties.isActivationEvent = 'true';
      runtimeContext.errorHandling.rethrow = true;
      runtimeContext.errorHandling.suppressDisplay = true;
      await initializeRuntime(runtimeContext, initialization);
    }).catch((error) => {
      initialization.rejectDebugActivation(error);
      ext.outputChannel?.appendLog(localize('runtimeInitializationFailed', 'Background runtime initialization failed: {0}', String(error)));
    });
  }
}

async function initializeRuntime(runtimeContext: IActionContext, initialization: RuntimeInitializationState): Promise<void> {
  callWithTelemetryAndErrorHandling('activate.enableLocalManagedIdentityAuth', async (actionContext: IActionContext) => {
    actionContext.telemetry.properties.isActivationEvent = 'true';
    if ((await promptShouldEnableLocalManagedIdentityAuth()) && !initialization.cancelled) {
      actionContext.telemetry.properties.actionTaken = 'true';
      await enableLocalManagedIdentityAuth(actionContext);
    }
  });

  runtimeContext.telemetry.properties.lastStep = 'ensureExtensionBundle';
  await ensureExtensionBundle();
  if (initialization.cancelled) {
    return;
  }

  runtimeContext.telemetry.properties.lastStep = 'isDevContainerWorkspace';
  const isDevContainer = await isDevContainerWorkspace();
  if (initialization.cancelled) {
    return;
  }
  runtimeContext.telemetry.properties.isDevContainer = String(isDevContainer);

  runtimeContext.telemetry.properties.lastStep = 'ensureBinaries';
  await ensureBinaries(runtimeContext, isDevContainer);
  if (initialization.cancelled) {
    return;
  }
  initialization.isDevContainer = isDevContainer;
  initialization.resolveDebugActivation();

  await startWorkspaceProjectServices(initialization, isDevContainer, runtimeContext);
}

async function startWorkspaceProjectServices(
  initialization: RuntimeInitializationState,
  isDevContainer: boolean,
  runtimeContext?: IActionContext
): Promise<void> {
  // Discover again after onboarding so changes that occurred while it was running are included.
  const projectPaths = [...new Set(await getWorkspaceLogicAppRoots())];
  if (initialization.cancelled || projectPaths.length === 0) {
    return;
  }

  if (runtimeContext) {
    runtimeContext.telemetry.properties.lastStep = 'startDesignTime';
  }
  callWithTelemetryAndErrorHandling('activate.startDesignTime', async (actionContext: IActionContext) => {
    actionContext.telemetry.properties.isActivationEvent = 'true';
    await startWorkspaceDesignTimeApis(actionContext, initialization, isDevContainer, projectPaths);
  });

  if (initialization.languageClientStarted) {
    return;
  }
  if (runtimeContext) {
    runtimeContext.telemetry.properties.lastStep = 'startLogicAppsLanguageClient';
  }
  const codefulProjects = await Promise.all(projectPaths.map(hasCodefulWorkflowSetting));
  if (codefulProjects.some(Boolean) && !initialization.cancelled && !initialization.languageClientStarted) {
    initialization.languageClientStarted = true;
    startLogicAppsLanguageClient();
  }
}

async function startWorkspaceDesignTimeApis(
  actionContext: IActionContext,
  initialization: RuntimeInitializationState,
  isDevContainer: boolean,
  projectPaths: string[]
): Promise<void> {
  if (initialization.cancelled) {
    return;
  }
  const pendingProjects = projectPaths.filter((projectPath) => !initialization.scheduledDesignTimeProjects.has(projectPath));
  if (pendingProjects.length === 0) {
    return;
  }
  if (isDevContainer) {
    actionContext.telemetry.properties.designTimeStartupMode = 'devContainerAutoStart';
    actionContext.telemetry.properties.designTimeStartupState = 'scheduled';
  } else if (!getWorkspaceSetting<boolean>(autoStartDesignTimeSetting)) {
    // Share the startup prompt across refreshes, but honor later changes to the setting.
    if (initialization.designTimePrompt === undefined) {
      initialization.designTimePrompt = promptShouldAutoStartDesignTime(pendingProjects).finally(() => {
        initialization.designTimePrompt = null;
      });
    }
    if (!(await initialization.designTimePrompt) || initialization.cancelled) {
      return;
    }
  }

  await Promise.all(
    pendingProjects.map(async (projectPath) => {
      if (initialization.scheduledDesignTimeProjects.has(projectPath)) {
        return;
      }
      initialization.scheduledDesignTimeProjects.add(projectPath);
      await callWithTelemetryAndErrorHandling('activate.startDesignTimeApi', async (innerActionContext: IActionContext) => {
        innerActionContext.telemetry.properties.isActivationEvent = 'true';
        if (!initialization.cancelled) {
          await startDesignTimeApi(innerActionContext, projectPath);
        }
      });
    })
  );
}

async function promptShouldParameterizeConnections(context: IActionContext): Promise<boolean> {
  if (isParameterizeConnectionsNotificationSuppressed()) {
    return false;
  }

  const message = localize('allowParameterizeConnections', 'Allow parameterization for connections when your project loads?');
  const result = await vscode.window.showInformationMessage(
    message,
    DialogResponses.yes,
    DialogResponses.no,
    DialogResponses.dontWarnAgain
  );
  if (result === DialogResponses.yes) {
    await updateGlobalSetting(parameterizeConnectionsInProjectLoadSetting, true);
    context.telemetry.properties.parameterizeConnectionsInProjectLoadSetting = 'true';
    return true;
  }

  if (result === DialogResponses.dontWarnAgain) {
    await suppressParameterizeConnectionsNotification();
    context.telemetry.properties.parameterizeConnectionsInProjectLoadSetting = 'suppressed';
  }

  return false;
}

/**
 * Shows a non-blocking information message on startup prompting the user to enable local managed identity
 * authentication for local workflows. The notification is suppressed if:
 * - The user has already enabled the setting.
 * - The user previously selected "Don't show again".
 */
async function promptShouldEnableLocalManagedIdentityAuth(): Promise<boolean> {
  if (isManagedIdentityAuthNotificationSuppressed() || isManagedIdentityAuthEnabled()) {
    return false;
  }

  const enableButton = localize('enable', 'Enable');
  const closeButton = localize('close', 'Close');
  const dontShowAgain = localize('dontShowAgain', "Don't show again");
  const message = localize('managedIdentityAuthAvailable', 'Managed identity authentication for local workflows is now supported.');

  const selection = await vscode.window.showInformationMessage(message, enableButton, closeButton, dontShowAgain);

  if (selection === enableButton) {
    return true;
  }
  if (selection === dontShowAgain) {
    await suppressManagedIdentityAuthNotification();
    return false;
  }

  return false;
}

async function ensureExtensionBundle(): Promise<void> {
  if (shouldRequireStrictDependencyValidation()) {
    await callWithTelemetryAndErrorHandling('activate.downloadExtensionBundle', async (actionContext: IActionContext) => {
      actionContext.telemetry.properties.isActivationEvent = 'true';
      actionContext.errorHandling.rethrow = true;
      actionContext.errorHandling.suppressDisplay = true;
      await downloadExtensionBundle(actionContext);
    });
  } else {
    callWithTelemetryAndErrorHandling('activate.downloadExtensionBundle', async (actionContext: IActionContext) => {
      actionContext.telemetry.properties.isActivationEvent = 'true';
      await downloadExtensionBundle(actionContext).catch((error) => {
        ext.outputChannel?.appendLog(
          localize(
            'bundleDownloadFailed',
            `Background extension-bundle download failed: ${error instanceof Error ? error.message : String(error)}`
          )
        );
      });
    });
  }
}

async function ensureBinaries(activateContext: IActionContext, isDevContainer: boolean): Promise<void> {
  if (isDevContainer) {
    activateContext.telemetry.properties.skippedDependencyOnboarding = 'true';
    activateContext.telemetry.properties.skippedDependencyOnboardingReason = 'devContainer';
    ext.outputChannel?.appendLog(
      localize(
        'devContainerDetected',
        'Devcontainer workspace detected. Skipping dependency onboarding and auto-starting design time APIs.'
      )
    );
  } else {
    const useBinaries = await useBinariesDependencies();

    if (useBinaries) {
      await callWithTelemetryAndErrorHandling('activate.validateAndInstallBinaries', async (actionContext: IActionContext) => {
        actionContext.telemetry.properties.isActivationEvent = 'true';
        if (shouldRequireStrictDependencyValidation()) {
          actionContext.errorHandling.rethrow = true;
          actionContext.errorHandling.suppressDisplay = true;
        }

        await validateAndInstallBinaries(actionContext);
      });

      activateContext.telemetry.properties.autoRuntimeDependenciesValidationAndInstallationSetting = 'true';
    } else {
      await updateGlobalSetting(dotNetBinaryPathSettingKey, DependencyDefaultPath.dotnet);
      await updateGlobalSetting(nodeJsBinaryPathSettingKey, DependencyDefaultPath.node);
      await updateGlobalSetting(funcCoreToolsBinaryPathSettingKey, DependencyDefaultPath.funcCoreTools);
      activateContext.telemetry.properties.autoRuntimeDependenciesValidationAndInstallationSetting = 'false';
    }
  }
}

/**
 * Prompts the user to automatically start the design-time process at launch. If auto start is enabled, start the design-time API for all Logic Apps in the workspace.
 * @param {string[]} projectPaths - The Logic App project paths in the workspace.
 * @returns {Promise<boolean>} A promise that resolves to a value indicating whether the design-time API should be automatically started.
 */
async function promptShouldAutoStartDesignTime(projectPaths: string[]): Promise<boolean> {
  ext.outputChannel.appendLog(
    localize(
      'detectedLogicAppFolders',
      'Detected {0} logic app project folder(s) for artifact regeneration: {1}.',
      projectPaths.length,
      projectPaths.join(', ') || '(none)'
    )
  );

  if (isAutoStartDesignTimeNotificationSuppressed()) {
    return false;
  }

  const message = localize(
    'startDesignTimeApi',
    'Always start the background design-time process at launch? The workflow designer will open faster.'
  );
  const confirm: vscode.MessageItem = { title: localize('yesRecommended', 'Yes (Recommended)') };
  const dontWarnAgain: vscode.MessageItem = { title: localize('dontWarnAgain', "Don't warn again") };
  const result = await vscode.window.showWarningMessage(message, confirm, dontWarnAgain);
  if (result === confirm) {
    await updateGlobalSetting(autoStartDesignTimeSetting, true);
    return true;
  }
  if (result === dontWarnAgain) {
    await suppressAutoStartDesignTimeNotification();
  }

  return false;
}

export async function deactivate(): Promise<void> {
  cancelRuntimeInitialization(runtimeInitialization);
  runtimeInitialization = undefined;
  await stopAllDesignTimeApis();
  try {
    await ext.languageClient?.stop();
  } finally {
    ext.languageClient = undefined;
    ext.telemetryReporter.dispose();
  }
}
