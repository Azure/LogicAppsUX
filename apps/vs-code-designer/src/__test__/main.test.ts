import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { validateAndInstallBinaries } from '../app/commands/binaries/validateAndInstallBinaries';
import { parameterizeAllConnections } from '../app/commands/parameterizeConnections';
import { registerCommands } from '../app/commands/registerCommands';
import { runProjectConsistencyCheck } from '../app/commands/runProjectConsistencyCheck';
import { ensureProjectFiles } from '../app/projectConsistency/projectFilesConsistency';
import { ensureVSCodeFiles } from '../app/projectConsistency/vscodeConsistency';
import * as binaries from '../app/utils/binaries';
import { registerDataMapperV3 } from '../app/utils/mapper';
import { isDevContainerWorkspace } from '../app/utils/devContainerUtils';
import { initializeCustomExtensionContext, updateLogicAppsContext } from '../app/utils/extension';
import { enableLocalManagedIdentityAuth } from '../app/utils/managedIdentity';
import { shouldRequireStrictDependencyValidation } from '../app/utils/strictDependencyValidation';
import {
  getWorkspaceSetting,
  isManagedIdentityAuthEnabled,
  isProjectConsistencyCheckEnabled,
  shouldParameterizeConnections,
  shouldValidateAndInstallRuntimeDependencies,
  updateGlobalSetting,
} from '../app/utils/vsCodeConfig/settings';
import { autoStartDesignTimeSetting, extensionCommand } from '../constants';
import { ext } from '../extensionVariables';
import { activate, deactivate } from '../main';
import { registerEvent } from '@microsoft/vscode-azext-utils';

const mocks = vi.hoisted(() => ({
  callWithTelemetryAndErrorHandling: vi.fn(),
  hasCodefulSdkReference: vi.fn(),
  createAzureSubscriptionProvider: vi.fn(),
  createAzExtOutputChannel: vi.fn(),
  downloadExtensionBundle: vi.fn(),
  getAzureResourcesExtensionApi: vi.fn(),
  getResourceGroupsApi: vi.fn(),
  getWorkspaceLogicAppRoots: vi.fn(),
  isAutoStartDesignTimeNotificationSuppressed: vi.fn(),
  isManagedIdentityAuthNotificationSuppressed: vi.fn(),
  ensureProjectFiles: vi.fn(),
  ensureVSCodeFiles: vi.fn(),
  registerFuncHostTaskEvents: vi.fn(),
  setDebugActivationReady: vi.fn(),
  startDesignTimeApi: vi.fn(),
  createLogicAppsLanguageClientRegistry: vi.fn(),
  reconcileLogicAppsLanguageClients: vi.fn(),
  disposeLogicAppsLanguageClients: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-azureappservice', () => ({
  registerAppServiceExtensionVariables: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-azureutils', () => ({
  registerAzureUtilsExtensionVariables: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  callWithTelemetryAndErrorHandling: mocks.callWithTelemetryAndErrorHandling,
  createAzExtOutputChannel: mocks.createAzExtOutputChannel,
  DialogResponses: {
    yes: 'Yes',
    no: 'No',
    dontWarnAgain: "Don't warn again",
  },
  registerEvent: vi.fn(),
  registerUIExtensionVariables: vi.fn(),
}));

vi.mock('@microsoft/vscode-azureresources-api', () => ({
  getAzExtResourceType: vi.fn(() => 'logicApp'),
  getAzureResourcesExtensionApi: mocks.getAzureResourcesExtensionApi,
}));

vi.mock('@vscode/extension-telemetry', () => ({
  default: class {
    public dispose = vi.fn();
  },
}));

vi.mock('../app/utils/devContainerUtils', () => ({
  isDevContainerWorkspace: vi.fn(),
}));

vi.mock('../app/utils/mapper', () => ({
  registerDataMapperV3: vi.fn(),
}));

vi.mock('../app/utils/legacyDataMapperMigration', () => ({
  migrateLegacyDataMapperProjects: vi.fn().mockResolvedValue(false),
}));

vi.mock('../app/utils/vsCodeConfig/settings', () => ({
  getGlobalSetting: vi.fn(),
  getWorkspaceSetting: vi.fn(),
  isManagedIdentityAuthEnabled: vi.fn(() => true),
  shouldParameterizeConnections: vi.fn(() => false),
  isProjectConsistencyCheckEnabled: vi.fn(() => true),
  updateGlobalSetting: vi.fn(),
  shouldValidateAndInstallRuntimeDependencies: vi.fn(),
}));

vi.mock('../LogicAppResolver', () => ({
  LogicAppResolver: class {},
}));

vi.mock('../app/commands/binaries/validateAndInstallBinaries', () => ({
  validateAndInstallBinaries: vi.fn(),
}));

vi.mock('../app/commands/ensureWorkspace', () => ({
  ensureWorkspace: vi.fn(),
}));

vi.mock('../app/commands/parameterizeConnections', () => ({
  parameterizeAllConnections: vi.fn(),
}));

vi.mock('../app/commands/registerCommands', () => ({
  registerCommands: vi.fn(),
}));

vi.mock('../app/commands/runProjectConsistencyCheck', () => ({
  runProjectConsistencyCheck: vi.fn(),
}));

vi.mock('../app/languageServer/languageClientRegistry', () => ({
  LogicAppsLanguageClientRegistry: class LogicAppsLanguageClientRegistry {
    public dispose = mocks.disposeLogicAppsLanguageClients;
    public reconcile = mocks.reconcileLogicAppsLanguageClients;

    constructor() {
      mocks.createLogicAppsLanguageClientRegistry();
    }
  },
}));

vi.mock('../app/projectConsistency/projectFilesConsistency', () => ({
  ensureProjectFiles: mocks.ensureProjectFiles,
}));

vi.mock('../app/projectConsistency/vscodeConsistency', () => ({
  ensureVSCodeFiles: mocks.ensureVSCodeFiles,
}));

vi.mock('../app/resourcesExtension/getExtensionApi', () => ({
  getResourceGroupsApi: mocks.getResourceGroupsApi,
}));

vi.mock('../app/state/notifications', () => ({
  isAutoStartDesignTimeNotificationSuppressed: mocks.isAutoStartDesignTimeNotificationSuppressed,
  isManagedIdentityAuthNotificationSuppressed: mocks.isManagedIdentityAuthNotificationSuppressed,
  isParameterizeConnectionsNotificationSuppressed: vi.fn(() => true),
  suppressAutoStartDesignTimeNotification: vi.fn(),
  suppressManagedIdentityAuthNotification: vi.fn(),
  suppressParameterizeConnectionsNotification: vi.fn(),
}));

vi.mock('../app/utils/bundleFeed', () => ({
  downloadExtensionBundle: mocks.downloadExtensionBundle,
}));

vi.mock('../app/utils/cloudToLocalUtils', () => ({
  runPostExtractStepsFromCache: vi.fn(),
}));

vi.mock('../app/utils/codeless/startDesignTimeApi', () => ({
  startDesignTimeApi: mocks.startDesignTimeApi,
  stopAllDesignTimeApis: vi.fn(),
}));

vi.mock('../app/utils/codeless/urihandler', () => ({
  UriHandler: class {},
}));

vi.mock('../app/utils/codeful', () => ({
  hasCodefulSdkReference: mocks.hasCodefulSdkReference,
}));

vi.mock('../app/utils/debug', () => ({
  logicAppDebugConfigProvider: {},
  setDebugActivationReady: mocks.setDebugActivationReady,
}));

vi.mock('../app/utils/extension', () => ({
  getExtensionVersion: vi.fn(() => '1.0.0'),
  initializeCustomExtensionContext: vi.fn(),
  updateLogicAppsContext: vi.fn(),
}));

vi.mock('../app/utils/funcCoreTools/funcHostTask', () => ({
  registerFuncHostTaskEvents: mocks.registerFuncHostTaskEvents,
}));

vi.mock('../app/utils/managedIdentity', () => ({
  enableLocalManagedIdentityAuth: vi.fn(),
}));

vi.mock('../app/utils/services/VSCodeAzureSubscriptionProvider', () => ({
  createAzureSubscriptionProvider: mocks.createAzureSubscriptionProvider,
}));

vi.mock('../app/utils/strictDependencyValidation', () => ({
  shouldRequireStrictDependencyValidation: vi.fn(() => false),
}));

vi.mock('../app/utils/telemetry', () => ({
  logExtensionSettings: vi.fn(),
  logSubscriptions: vi.fn(),
}));

vi.mock('../app/utils/verifyIsProject', () => ({
  tryGetLogicAppProjectRoot: vi.fn(),
}));

vi.mock('../app/utils/workspace', () => ({
  getWorkspaceLogicAppRoots: mocks.getWorkspaceLogicAppRoots,
}));

vi.mock('../localize', () => ({
  localize: (_key: string, defaultValue: string) => defaultValue,
}));

const createActionContext = () =>
  ({
    telemetry: { properties: {}, measurements: {} },
    errorHandling: { issueProperties: {} },
    ui: {},
    valuesToMask: [],
  }) as any;

const createExtensionContext = () =>
  ({
    subscriptions: [],
    globalState: {
      get: vi.fn(),
      update: vi.fn(),
    },
  }) as unknown as vscode.ExtensionContext;

const flushPromises = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

describe('useBinariesDependencies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return false in devContainer workspace', async () => {
    vi.mocked(isDevContainerWorkspace).mockResolvedValue(true);
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);

    const result = await binaries.useBinariesDependencies();

    expect(result).toBe(false);
  });

  it('should respect autoRuntimeDependenciesValidationAndInstallation setting when not in devContainer', async () => {
    vi.mocked(isDevContainerWorkspace).mockResolvedValue(false);
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);

    const result = await binaries.useBinariesDependencies();

    expect(result).toBe(true);
  });
});

describe('activate design-time startup', () => {
  let backgroundOperations: Promise<unknown>[];

  beforeEach(() => {
    vi.clearAllMocks();
    backgroundOperations = [];

    (vscode as any).debug = {
      registerDebugConfigurationProvider: vi.fn(),
    };
    (vscode.workspace as any).workspaceFolders = [];
    (vscode.workspace as any).onDidChangeWorkspaceFolders = vi.fn();
    (vscode.window as any).registerUriHandler = vi.fn();

    mocks.callWithTelemetryAndErrorHandling.mockImplementation(
      (eventName: string, callback: (context: ReturnType<typeof createActionContext>) => Promise<unknown>) => {
        const operation = Promise.resolve(callback(createActionContext()));
        if (eventName === extensionCommand.activate) {
          return operation;
        }

        const guardedOperation = operation.catch(() => undefined);
        backgroundOperations.push(guardedOperation);
        return guardedOperation;
      }
    );

    mocks.createAzExtOutputChannel.mockReturnValue({
      appendLog: vi.fn(),
      dispose: vi.fn(),
    });
    mocks.createAzureSubscriptionProvider.mockResolvedValue({});
    mocks.downloadExtensionBundle.mockResolvedValue(undefined);
    mocks.getAzureResourcesExtensionApi.mockResolvedValue({});
    mocks.getResourceGroupsApi.mockResolvedValue({
      appResourceTree: {
        _rootTreeItem: { dispose: vi.fn() },
      },
      registerApplicationResourceResolver: vi.fn(),
    });
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([]);
    mocks.isAutoStartDesignTimeNotificationSuppressed.mockReturnValue(false);
    mocks.isManagedIdentityAuthNotificationSuppressed.mockReturnValue(true);
    mocks.hasCodefulSdkReference.mockResolvedValue(false);
    mocks.reconcileLogicAppsLanguageClients.mockResolvedValue(undefined);
    mocks.disposeLogicAppsLanguageClients.mockResolvedValue(undefined);
    vi.mocked(shouldRequireStrictDependencyValidation).mockReturnValue(false);
    mocks.startDesignTimeApi.mockResolvedValue(undefined);
    vi.mocked(isDevContainerWorkspace).mockResolvedValue(false);
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(false);
    vi.mocked(isManagedIdentityAuthEnabled).mockReturnValue(true);
    vi.mocked(shouldParameterizeConnections).mockReturnValue(false);
    vi.mocked(isProjectConsistencyCheckEnabled).mockReturnValue(true);
    vi.mocked(getWorkspaceSetting).mockReturnValue(false);
    vi.mocked(updateGlobalSetting).mockResolvedValue(undefined);

    ext.designTimeInstances.clear();
  });

  it.each([
    ['blank', [], [], false],
    ['mapper-only', ['D:\\workspace\\DataMaps'], [], false],
    ['mapper-only devcontainer', ['D:\\workspace\\DataMaps'], [], true],
    ['workflow', ['D:\\workspace\\Orders'], ['D:\\workspace\\Orders'], false],
    ['mixed', ['D:\\workspace\\Orders', 'D:\\workspace\\DataMaps'], ['D:\\workspace\\Orders'], false],
  ] as const)('registers the embedded mapper and normal designer in a %s workspace', async (_kind, folders, roots, devContainer) => {
    Object.assign(vscode.workspace, {
      workspaceFolders: folders.map((folder, index) => ({ uri: vscode.Uri.file(folder), name: folder, index })),
    });
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([...roots]);
    vi.mocked(isDevContainerWorkspace).mockResolvedValue(devContainer);
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);
    vi.mocked(shouldParameterizeConnections).mockReturnValue(true);
    vi.mocked(isManagedIdentityAuthEnabled).mockReturnValue(false);
    mocks.isManagedIdentityAuthNotificationSuppressed.mockReturnValue(false);
    vi.mocked(getWorkspaceSetting).mockReturnValue(true);
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Enable');
    const context = createExtensionContext();

    await activate(context);
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.createLogicAppsLanguageClientRegistry).toHaveBeenCalledOnce();
    expect(ext.languageClientRegistry).toEqual(
      expect.objectContaining({
        dispose: mocks.disposeLogicAppsLanguageClients,
        reconcile: mocks.reconcileLogicAppsLanguageClients,
      })
    );
    expect(registerDataMapperV3).toHaveBeenCalledExactlyOnceWith(context);
    expect(registerCommands).toHaveBeenCalledOnce();
    expect(vscode.debug.registerDebugConfigurationProvider).toHaveBeenCalledWith('logicapp', expect.anything());
    expect(mocks.getResourceGroupsApi).toHaveBeenCalledOnce();
    expect(vscode.window.registerUriHandler).toHaveBeenCalledOnce();
    if (roots.length === 0) {
      expect(mocks.downloadExtensionBundle).not.toHaveBeenCalled();
      expect(validateAndInstallBinaries).not.toHaveBeenCalled();
      expect(shouldValidateAndInstallRuntimeDependencies).not.toHaveBeenCalled();
      expect(updateGlobalSetting).not.toHaveBeenCalled();
      expect(enableLocalManagedIdentityAuth).not.toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();
      expect(parameterizeAllConnections).not.toHaveBeenCalled();
      expect(ensureProjectFiles).not.toHaveBeenCalled();
      expect(ensureVSCodeFiles).not.toHaveBeenCalled();
      expect(runProjectConsistencyCheck).not.toHaveBeenCalled();
      const events = mocks.callWithTelemetryAndErrorHandling.mock.calls.map(([event]) => event);
      expect(events).not.toContain('activate.enableLocalManagedIdentityAuth');
      expect(events).not.toContain('activate.startDesignTime');
      expect(events).not.toContain('activate.parameterizeAllConnections');
      expect(events).not.toContain('activate.ensureVSCodeFiles');
    } else {
      expect(mocks.downloadExtensionBundle).toHaveBeenCalledOnce();
      expect(validateAndInstallBinaries).toHaveBeenCalledOnce();
      expect(enableLocalManagedIdentityAuth).toHaveBeenCalledOnce();
      expect(parameterizeAllConnections).toHaveBeenCalledOnce();
      expect(ensureProjectFiles).toHaveBeenCalledExactlyOnceWith(expect.anything(), roots[0]);
      expect(ensureVSCodeFiles).toHaveBeenCalledExactlyOnceWith(expect.anything(), [...roots]);
      expect(mocks.startDesignTimeApi).toHaveBeenCalledExactlyOnceWith(expect.anything(), roots[0]);
    }
  });

  it('awaits asynchronous subscription provider creation and assigns the resolved provider', async () => {
    const provider = { isSignedIn: vi.fn() };
    let resolveProvider!: (value: typeof provider) => void;
    mocks.createAzureSubscriptionProvider.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProvider = resolve;
      })
    );
    let activationCompleted = false;

    const activation = activate(createExtensionContext()).then(() => {
      activationCompleted = true;
    });
    await flushPromises();

    expect(activationCompleted).toBe(false);
    resolveProvider(provider);
    await activation;

    expect(ext.subscriptionProvider).toBe(provider);
    expect(mocks.createAzureSubscriptionProvider).toHaveBeenCalledTimes(1);
  });

  it('propagates subscription provider creation failures', async () => {
    const failure = new Error('provider creation failed');
    mocks.createAzureSubscriptionProvider.mockRejectedValueOnce(failure);

    await expect(activate(createExtensionContext())).rejects.toBe(failure);
  });

  it('does not block activation while the auto-start prompt is unanswered', async () => {
    let resolvePrompt!: (value: vscode.MessageItem | undefined) => void;
    const promptPromise = new Promise<vscode.MessageItem | undefined>((resolve) => {
      resolvePrompt = resolve;
    });
    vi.mocked(vscode.window.showWarningMessage).mockReturnValue(promptPromise);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);

    await activate(createExtensionContext());
    await flushPromises();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Always start the background design-time process at launch? The workflow designer will open faster.',
      { title: 'Yes (Recommended)' },
      { title: "Don't warn again" }
    );
    expect(mocks.getResourceGroupsApi).toHaveBeenCalled();
    expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();

    resolvePrompt(undefined);
    await flushPromises();
    await Promise.all(backgroundOperations);
  });

  it('keeps commands available and picks up new projects while runtime dependencies are still installing', async () => {
    let finishValidation!: () => void;
    vi.mocked(validateAndInstallBinaries).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishValidation = resolve;
      })
    );
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    mocks.hasCodefulSdkReference.mockImplementation(async (projectPath) => projectPath.endsWith('codeful-app'));
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);
    let activated = false;
    const activation = activate(createExtensionContext()).then(() => {
      activated = true;
    });

    try {
      await flushPromises();
      expect(validateAndInstallBinaries).toHaveBeenCalledOnce();
      expect(activated).toBe(true);
      expect(registerDataMapperV3).toHaveBeenCalledOnce();
      expect(registerCommands).toHaveBeenCalledOnce();
      expect(mocks.getResourceGroupsApi).toHaveBeenCalledOnce();
      expect(vscode.window.registerUriHandler).toHaveBeenCalledOnce();
      expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();
      expect(mocks.reconcileLogicAppsLanguageClients).not.toHaveBeenCalled();

      mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one', 'D:\\workspace\\codeful-app']);
      await vi.mocked(initializeCustomExtensionContext).mock.calls[0][1]!();
      expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();
      expect(mocks.reconcileLogicAppsLanguageClients).not.toHaveBeenCalled();
    } finally {
      finishValidation();
      await activation;
      await flushPromises();
      await Promise.all(backgroundOperations);
    }
    expect(validateAndInstallBinaries).toHaveBeenCalledOnce();
    expect(mocks.startDesignTimeApi).toHaveBeenCalledTimes(2);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.anything(), 'D:\\workspace\\codeful-app');
    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenCalledExactlyOnceWith(['D:\\workspace\\codeful-app']);
  });

  it('does not start deferred runtimes after deactivation', async () => {
    let finishValidation!: () => void;
    vi.mocked(validateAndInstallBinaries).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishValidation = resolve;
      })
    );
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    mocks.hasCodefulSdkReference.mockResolvedValue(true);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);

    await activate(createExtensionContext());
    await flushPromises();
    expect(validateAndInstallBinaries).toHaveBeenCalledOnce();
    await deactivate();
    finishValidation();
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();
    expect(mocks.reconcileLogicAppsLanguageClients).not.toHaveBeenCalled();
    expect(mocks.disposeLogicAppsLanguageClients).toHaveBeenCalledOnce();
  });

  it('awaits language client registry disposal before disposing telemetry', async () => {
    let finishDisposal!: () => void;
    mocks.disposeLogicAppsLanguageClients.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishDisposal = resolve;
      })
    );
    await activate(createExtensionContext());
    await flushPromises();
    let deactivationCompleted = false;

    const deactivation = deactivate().then(() => {
      deactivationCompleted = true;
    });
    await flushPromises();

    expect(deactivationCompleted).toBe(false);
    expect(ext.telemetryReporter.dispose).not.toHaveBeenCalled();

    finishDisposal();
    await deactivation;

    expect(ext.telemetryReporter.dispose).toHaveBeenCalledOnce();
  });

  it('does not reconcile language clients after deactivation during codeful discovery', async () => {
    let finishCodefulDiscovery!: (value: boolean) => void;
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    mocks.hasCodefulSdkReference.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finishCodefulDiscovery = resolve;
      })
    );
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);

    await activate(createExtensionContext());
    await flushPromises();
    expect(mocks.hasCodefulSdkReference).toHaveBeenCalledOnce();

    const deactivation = deactivate();
    finishCodefulDiscovery(true);
    await deactivation;
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.reconcileLogicAppsLanguageClients).not.toHaveBeenCalled();
    expect(mocks.disposeLogicAppsLanguageClients).toHaveBeenCalledOnce();
  });

  it('keeps cancellation scoped to its activation when an older context is disposed', async () => {
    const previousContext = createExtensionContext();
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([]);
    await activate(previousContext);

    let finishValidation!: () => void;
    vi.mocked(validateAndInstallBinaries).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishValidation = resolve;
      })
    );
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    mocks.hasCodefulSdkReference.mockResolvedValue(true);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);
    await activate(createExtensionContext());
    await flushPromises();

    for (const subscription of previousContext.subscriptions) {
      subscription.dispose();
    }
    finishValidation();
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.startDesignTimeApi).toHaveBeenCalledOnce();
    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenCalledExactlyOnceWith(['D:\\workspace\\app-one']);
  });

  it('still awaits extension-bundle installation in strict validation mode', async () => {
    let finishDownload!: () => void;
    mocks.downloadExtensionBundle.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishDownload = resolve;
      })
    );
    vi.mocked(shouldRequireStrictDependencyValidation).mockReturnValue(true);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    let activated = false;
    const activation = activate(createExtensionContext()).then(() => {
      activated = true;
    });

    try {
      await flushPromises();
      expect(mocks.downloadExtensionBundle).toHaveBeenCalledOnce();
      expect(activated).toBe(false);
      expect(mocks.getResourceGroupsApi).not.toHaveBeenCalled();
    } finally {
      finishDownload();
      await activation;
      await flushPromises();
      await Promise.all(backgroundOperations);
    }
    expect(activated).toBe(true);
  });

  it.each(['project marker', 'workspace folders'])('starts onboarding once after a %s change adds the first Logic App', async (event) => {
    const context = createExtensionContext();
    await activate(context);
    expect(mocks.downloadExtensionBundle).not.toHaveBeenCalled();

    const onProjectMarkerChange = vi.mocked(initializeCustomExtensionContext).mock.calls[0][1];
    const onFoldersChanged = vi.mocked(registerEvent).mock.calls[0][2];
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\new-app']);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);

    const notifyFirst = event === 'project marker' ? () => onProjectMarkerChange!() : () => onFoldersChanged(createActionContext());
    await Promise.all([notifyFirst(), notifyFirst()]);
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.downloadExtensionBundle).toHaveBeenCalledOnce();
    expect(mocks.startDesignTimeApi).toHaveBeenCalledExactlyOnceWith(expect.any(Object), 'D:\\workspace\\new-app');
  });

  it.each([false, true])('starts only newly added projects on overlapping refreshes (dev container: %s)', async (devContainer) => {
    const existingProject = 'D:\\workspace\\existing-app';
    const newProject = 'D:\\workspace\\codeful-app';
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([existingProject]);
    mocks.hasCodefulSdkReference.mockImplementation(async (projectPath) => projectPath === newProject);
    vi.mocked(isDevContainerWorkspace).mockResolvedValue(devContainer);
    vi.mocked(shouldValidateAndInstallRuntimeDependencies).mockReturnValue(true);
    vi.mocked(getWorkspaceSetting).mockReturnValue(!devContainer);

    await activate(createExtensionContext());
    await flushPromises();
    await Promise.all(backgroundOperations);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledExactlyOnceWith(expect.anything(), existingProject);
    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenCalledExactlyOnceWith([]);

    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([existingProject, newProject]);
    const onProjectMarkerChange = vi.mocked(initializeCustomExtensionContext).mock.calls[0][1]!;
    const onFoldersChanged = vi.mocked(registerEvent).mock.calls[0][2];
    await Promise.all([onProjectMarkerChange(), onFoldersChanged(createActionContext())]);
    await onProjectMarkerChange();
    await Promise.all(backgroundOperations);

    expect(mocks.downloadExtensionBundle).toHaveBeenCalledOnce();
    expect(validateAndInstallBinaries).toHaveBeenCalledTimes(devContainer ? 0 : 1);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledTimes(2);
    expect(mocks.startDesignTimeApi).toHaveBeenLastCalledWith(expect.anything(), newProject);
    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenLastCalledWith([newProject]);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(updateLogicAppsContext).toHaveBeenCalledTimes(4);
    expect(runProjectConsistencyCheck).toHaveBeenCalledOnce();
  });

  it('uses one workspace snapshot for design-time and language-client refresh', async () => {
    const existingProject = 'D:\\workspace\\existing-app';
    const newProject = 'D:\\workspace\\codeful-app';
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([existingProject]);
    mocks.hasCodefulSdkReference.mockResolvedValue(true);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);

    await activate(createExtensionContext());
    await flushPromises();
    await Promise.all(backgroundOperations);

    const onProjectMarkerChange = vi.mocked(initializeCustomExtensionContext).mock.calls[0][1]!;
    mocks.getWorkspaceLogicAppRoots.mockClear();
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([existingProject, newProject]);
    mocks.hasCodefulSdkReference.mockClear();
    mocks.reconcileLogicAppsLanguageClients.mockClear();
    mocks.startDesignTimeApi.mockClear();

    await onProjectMarkerChange();
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.getWorkspaceLogicAppRoots).toHaveBeenCalledOnce();
    expect(mocks.hasCodefulSdkReference.mock.calls.map(([projectPath]) => projectPath)).toEqual([existingProject, newProject]);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledExactlyOnceWith(expect.anything(), newProject);
    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenCalledExactlyOnceWith([existingProject, newProject]);
  });

  it('reconciles every codeful root and removes clients when workspace roots disappear', async () => {
    const firstCodefulProject = 'D:\\workspace\\codeful-one';
    const codelessProject = 'D:\\workspace\\codeless';
    const secondCodefulProject = 'D:\\workspace\\codeful-two';
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([firstCodefulProject, codelessProject, secondCodefulProject]);
    mocks.hasCodefulSdkReference.mockImplementation(async (projectPath) => projectPath !== codelessProject);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);

    await activate(createExtensionContext());
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenCalledWith([firstCodefulProject, secondCodefulProject]);

    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([]);
    const onFoldersChanged = vi.mocked(registerEvent).mock.calls[0][2];
    await onFoldersChanged(createActionContext());

    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenLastCalledWith([]);
  });

  it('shares one pending auto-start prompt with projects discovered by later refreshes', async () => {
    const initialProject = 'D:\\workspace\\initial-app';
    const addedProject = 'D:\\workspace\\added-app';
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([initialProject]);
    let acceptPrompt!: () => void;
    vi.mocked(vscode.window.showWarningMessage).mockImplementation((_message, ...items) => {
      const confirm = items.find((item): item is vscode.MessageItem => 'title' in item);
      return new Promise((resolve) => {
        acceptPrompt = () => resolve(confirm);
      });
    });

    await activate(createExtensionContext());
    await flushPromises();

    const onProjectMarkerChange = vi.mocked(initializeCustomExtensionContext).mock.calls[0][1]!;
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([initialProject, addedProject]);
    await onProjectMarkerChange();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();
    expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();

    acceptPrompt();
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(updateGlobalSetting).toHaveBeenCalledWith(autoStartDesignTimeSetting, true);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledTimes(2);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.anything(), initialProject);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.anything(), addedProject);
  });

  it('does not start a project removed by a newer refresh while the shared auto-start prompt is pending', async () => {
    const removedProject = 'D:\\workspace\\removed-app';
    const currentProject = 'D:\\workspace\\current-app';
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([removedProject]);
    let acceptPrompt!: () => void;
    vi.mocked(vscode.window.showWarningMessage).mockImplementation((_message, ...items) => {
      const confirm = items.find((item): item is vscode.MessageItem => 'title' in item);
      return new Promise((resolve) => {
        acceptPrompt = () => resolve(confirm);
      });
    });

    await activate(createExtensionContext());
    await flushPromises();

    const onProjectMarkerChange = vi.mocked(initializeCustomExtensionContext).mock.calls[0][1]!;
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([currentProject]);
    await onProjectMarkerChange();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce();
    expect(mocks.startDesignTimeApi).not.toHaveBeenCalled();

    acceptPrompt();
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(updateGlobalSetting).toHaveBeenCalledWith(autoStartDesignTimeSetting, true);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledExactlyOnceWith(expect.anything(), currentProject);
    expect(mocks.startDesignTimeApi).not.toHaveBeenCalledWith(expect.anything(), removedProject);
  });

  it('resolves debug activation readiness after Func task tracking is registered', async () => {
    let debugActivationReady: Promise<void> | undefined;
    mocks.setDebugActivationReady.mockImplementation((promise: Promise<void>) => {
      debugActivationReady = promise;
    });

    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    await activate(createExtensionContext());

    expect(mocks.registerFuncHostTaskEvents).toHaveBeenCalledOnce();
    expect(debugActivationReady).toBeDefined();
    await expect(debugActivationReady!).resolves.toBeUndefined();
  });

  it('rejects debug activation readiness when prerequisites fail', async () => {
    let debugActivationReady: Promise<void> | undefined;
    mocks.setDebugActivationReady.mockImplementation((promise: Promise<void>) => {
      debugActivationReady = promise;
    });
    vi.mocked(shouldRequireStrictDependencyValidation).mockReturnValue(true);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    vi.mocked(updateGlobalSetting).mockRejectedValueOnce(new Error('dependency setup failed'));

    await expect(activate(createExtensionContext())).rejects.toThrow('dependency setup failed');
    expect(debugActivationReady).toBeDefined();
    await expect(debugActivationReady!).rejects.toThrow('Logic Apps debug prerequisites failed to initialize.');
  });

  it('disposes language clients when activation fails after reconciliation', async () => {
    const projectPath = 'D:\\workspace\\codeful-app';
    const activationError = new Error('resource registration failed');
    vi.mocked(shouldRequireStrictDependencyValidation).mockReturnValue(true);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue([projectPath]);
    mocks.hasCodefulSdkReference.mockResolvedValue(true);
    mocks.getResourceGroupsApi.mockRejectedValueOnce(activationError);

    await expect(activate(createExtensionContext())).rejects.toBe(activationError);

    expect(mocks.reconcileLogicAppsLanguageClients).toHaveBeenCalledWith([projectPath]);
    expect(mocks.disposeLogicAppsLanguageClients).toHaveBeenCalledOnce();
  });

  it('skips startup project consistency checks when the setting is disabled', async () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: 'D:\\workspace' }, name: 'workspace', index: 0 }];
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one']);
    vi.mocked(isProjectConsistencyCheckEnabled).mockReturnValue(false);
    mocks.isAutoStartDesignTimeNotificationSuppressed.mockReturnValue(true);

    await activate(createExtensionContext());
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(ensureProjectFiles).not.toHaveBeenCalled();
    expect(ensureVSCodeFiles).not.toHaveBeenCalled();
  });

  it('starts all workspace projects before waiting for any startup to finish', async () => {
    let resolveFirstStartup!: () => void;
    let resolveSecondStartup!: () => void;
    const firstStartup = new Promise<void>((resolve) => {
      resolveFirstStartup = resolve;
    });
    const secondStartup = new Promise<void>((resolve) => {
      resolveSecondStartup = resolve;
    });
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one', 'D:\\workspace\\app-two']);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);
    mocks.startDesignTimeApi.mockImplementation((_context, projectPath: string) => {
      return projectPath.endsWith('app-one') ? firstStartup : secondStartup;
    });

    await activate(createExtensionContext());
    await flushPromises();

    expect(mocks.startDesignTimeApi).toHaveBeenCalledTimes(2);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.any(Object), 'D:\\workspace\\app-one');
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.any(Object), 'D:\\workspace\\app-two');

    resolveFirstStartup();
    resolveSecondStartup();
    await Promise.all(backgroundOperations);
  });

  it('attempts every project and keeps activation successful when one startup fails', async () => {
    mocks.getWorkspaceLogicAppRoots.mockResolvedValue(['D:\\workspace\\app-one', 'D:\\workspace\\app-two']);
    vi.mocked(getWorkspaceSetting).mockImplementation((key: string) => key === autoStartDesignTimeSetting);
    mocks.startDesignTimeApi.mockImplementation((_context, projectPath: string) => {
      return projectPath.endsWith('app-one') ? Promise.reject(new Error('startup failed')) : Promise.resolve();
    });

    await expect(activate(createExtensionContext())).resolves.toBeUndefined();
    await flushPromises();
    await Promise.all(backgroundOperations);

    expect(mocks.startDesignTimeApi).toHaveBeenCalledTimes(2);
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.any(Object), 'D:\\workspace\\app-one');
    expect(mocks.startDesignTimeApi).toHaveBeenCalledWith(expect.any(Object), 'D:\\workspace\\app-two');
  });
});
