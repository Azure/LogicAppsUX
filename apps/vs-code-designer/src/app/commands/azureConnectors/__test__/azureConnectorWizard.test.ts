import { Environment } from '@azure/ms-rest-azure-env';
import { getConfiguredAzureEnv } from '@microsoft/vscode-azext-azureauth';
import { AzureWizardPromptStep } from '@microsoft/vscode-azext-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultMsiAudience,
  workflowLocationKey,
  workflowManagementBaseURIKey,
  workflowResourceGroupNameKey,
  workflowsDynamicConnectionDefaultAuthAudienceKey,
  workflowSubscriptionIdKey,
  workflowTenantIdKey,
} from '../../../../constants';
import { ext } from '../../../../extensionVariables';
import { addOrUpdateLocalAppSettings, getLocalSettingsJson } from '../../../utils/appSettings/localSettings';
import { resolveWorkflowManagementBaseUrl } from '../../../utils/azureEnvironment/workflowManagementBaseUrl';
import { createAzureWizard, type IAzureConnectorsContext } from '../azureConnectorWizard';

const { promptForResourceGroup } = vi.hoisted(() => ({ promptForResourceGroup: vi.fn() }));

vi.mock('@microsoft/vscode-azext-azureauth', () => ({
  getConfiguredAzureEnv: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-azureutils', () => ({
  ResourceGroupListStep: class ResourceGroupListStep {
    public prompt = promptForResourceGroup;

    public shouldPrompt(): boolean {
      return true;
    }
  },
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  AzureWizard: class AzureWizard<T> {
    constructor(
      public context: T,
      public options: any
    ) {}
  },
  AzureWizardExecuteStep: class AzureWizardExecuteStep<T> {},
  AzureWizardPromptStep: class AzureWizardPromptStep<T> {},
  parseError: (error: any) => ({
    isUserCancelledError: error?.isUserCancelledError === true,
  }),
}));

vi.mock('../../../../extensionVariables', () => ({
  ext: {
    azureAccountTreeItem: {
      getSubscriptionPromptStep: vi.fn(),
    },
    context: {
      globalState: {
        get: vi.fn().mockReturnValue(undefined),
        update: vi.fn().mockResolvedValue(undefined),
      },
    },
    languageClient: {
      sendNotification: vi.fn(),
    },
  },
}));

vi.mock('../../../../localize', () => ({
  localize: (_key: string, message: string, ...args: unknown[]) =>
    message.replace(/{(\d+)}/g, (_match, index) => String(args[Number(index)] ?? '')),
}));

vi.mock('../../../utils/appSettings/localSettings', () => ({
  addOrUpdateLocalAppSettings: vi.fn(),
  getLocalSettingsJson: vi.fn(),
}));

const customCloud = {
  ...Environment.AzureCloud,
  name: 'ContosoCloud',
  resourceManagerEndpointUrl: 'https://management.contoso-cloud.example/',
  isCustomCloud: true,
};

describe('createAzureWizard', () => {
  const projectPath = 'D:\\workspace\\LogicApp';
  let context: IAzureConnectorsContext;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getConfiguredAzureEnv).mockReturnValue(Environment.AzureCloud);
    context = {
      telemetry: { properties: {} },
      ui: {
        showQuickPick: vi.fn(),
      },
    } as any;
  });

  it('does not convert cancelled connector selection into an explicit skip', async () => {
    const cancellation = { isUserCancelledError: true };
    vi.mocked(context.ui.showQuickPick).mockRejectedValue(cancellation);
    const wizard = createAzureWizard(context, projectPath) as any;

    await expect(wizard.options.promptSteps[0].prompt(context)).rejects.toBe(cancellation);

    expect(context.enabled).toBeUndefined();
  });

  it('surfaces non-cancel connector selection failures', async () => {
    const failure = new Error('pick failed');
    vi.mocked(context.ui.showQuickPick).mockRejectedValue(failure);
    const wizard = createAzureWizard(context, projectPath) as any;

    await expect(wizard.options.promptSteps[0].prompt(context)).rejects.toThrow(failure);
  });

  it('provides Azure subscription and resource group prompt steps only when connectors are enabled', async () => {
    const subscriptionStep = { prompt: vi.fn() } as any;
    vi.mocked(ext.azureAccountTreeItem.getSubscriptionPromptStep).mockResolvedValue(subscriptionStep);
    const wizard = createAzureWizard(context, projectPath) as any;
    const azureConnectorStep = wizard.options.promptSteps[0];

    await expect(azureConnectorStep.getSubWizard({ ...context, enabled: false })).resolves.toBeUndefined();

    const subWizard = await azureConnectorStep.getSubWizard({ ...context, enabled: true });
    expect(subWizard.promptSteps).toHaveLength(2);
    expect(subWizard.promptSteps[0]).toBe(subscriptionStep);
  });

  it('only prompts for connector selection when no prior selection exists', () => {
    const wizard = createAzureWizard(context, projectPath) as any;
    const azureConnectorStep = wizard.options.promptSteps[0];

    expect(azureConnectorStep.shouldPrompt(context)).toBe(true);
    expect(azureConnectorStep.shouldPrompt({ ...context, enabled: false })).toBe(false);
  });

  it('persists skip state to globalState when Azure connectors are skipped', async () => {
    context.enabled = false;
    const wizard = createAzureWizard(context, projectPath) as any;

    await wizard.options.executeSteps[0].execute(context);

    expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
    expect(ext.context.globalState.update).toHaveBeenCalledWith(`azureConnectors.skipped.${projectPath}`, true);
  });

  it('persists Azure connector settings and notifies the language client when enabled', async () => {
    Object.assign(context, {
      enabled: true,
      tenantId: 'tenant-id',
      subscriptionId: 'subscription-id',
      resourceGroup: { name: 'rg', location: 'westus' },
      environment: { resourceManagerEndpointUrl: 'https://management.azure.com/' },
    });
    const wizard = createAzureWizard(context, projectPath) as any;

    await wizard.options.executeSteps[0].execute(context);

    expect(addOrUpdateLocalAppSettings).toHaveBeenCalledWith(context, projectPath, {
      [workflowTenantIdKey]: 'tenant-id',
      [workflowSubscriptionIdKey]: 'subscription-id',
      [workflowResourceGroupNameKey]: 'rg',
      [workflowLocationKey]: 'westus',
      [workflowManagementBaseURIKey]: 'https://management.azure.com/',
      [workflowsDynamicConnectionDefaultAuthAudienceKey]: defaultMsiAudience,
    });
    expect(ext.languageClient.sendNotification).toHaveBeenCalledWith('custom/updateApiConfig', {
      subscriptionId: 'subscription-id',
      resourceGroup: 'rg',
    });
  });

  it('writes sovereign cloud ARM endpoints in the canonical trailing-slash form', async () => {
    Object.assign(context, {
      enabled: true,
      tenantId: 'tenant-id',
      subscriptionId: 'subscription-id',
      resourceGroup: { name: 'rg', location: 'chinaeast2' },
      environment: { resourceManagerEndpointUrl: 'https://management.chinacloudapi.cn' },
    });
    const wizard = createAzureWizard(context, projectPath) as any;

    await wizard.options.executeSteps[0].execute(context);

    expect(addOrUpdateLocalAppSettings).toHaveBeenCalledWith(
      context,
      projectPath,
      expect.objectContaining({ [workflowManagementBaseURIKey]: 'https://management.chinacloudapi.cn/' })
    );
  });

  it('rejects an unsupported configured ARM endpoint before requesting subscriptions', async () => {
    const originalSettings = { OtherSetting: 'keep' };
    const settings = { ...originalSettings };
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: settings });
    vi.mocked(getConfiguredAzureEnv).mockReturnValue(customCloud);
    vi.mocked(context.ui.showQuickPick).mockImplementation(async (items) => (await items)[0]);
    const wizard = createAzureWizard(context, projectPath) as any;
    const [enableStep] = wizard.options.promptSteps;

    await enableStep.prompt(context);

    await expect(enableStep.getSubWizard(context)).rejects.toThrow(/ARM endpoint.*Azure Public.*Azure China.*Azure US Government/);
    expect(ext.azureAccountTreeItem.getSubscriptionPromptStep).not.toHaveBeenCalled();
    expect(promptForResourceGroup).not.toHaveBeenCalled();
    expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
    expect(ext.languageClient.sendNotification).not.toHaveBeenCalled();
    expect(ext.context.globalState.update).not.toHaveBeenCalled();
    expect(settings).toStrictEqual(originalSettings);
  });

  it.each(['automatic', 'explicit'])(
    'rejects a custom cloud after %s subscription selection without changing project settings',
    async (selection) => {
      const originalSettings = { OtherSetting: 'keep' };
      let settings = { ...originalSettings };
      vi.mocked(getLocalSettingsJson).mockImplementation(async () => ({ Values: { ...settings } }));
      vi.mocked(addOrUpdateLocalAppSettings).mockImplementation(async (_context, _projectPath, updates) => {
        settings = { ...settings, ...updates };
      });
      vi.mocked(getConfiguredAzureEnv).mockReturnValue(Environment.AzureCloud);
      vi.mocked(context.ui.showQuickPick).mockImplementation(async (items) => (await items)[0]);
      const subscription = { subscriptionId: 'subscription-id', tenantId: 'tenant-id', environment: customCloud };
      vi.mocked(ext.azureAccountTreeItem.getSubscriptionPromptStep).mockImplementation(async () => {
        if (selection === 'automatic') {
          Object.assign(context, subscription);
          return undefined;
        }

        return new (class extends AzureWizardPromptStep<IAzureConnectorsContext> {
          public shouldPrompt(): boolean {
            return true;
          }

          public async prompt(): Promise<void> {
            Object.assign(context, subscription);
          }
        })();
      });
      const wizard = createAzureWizard(context, projectPath) as any;
      const [enableStep] = wizard.options.promptSteps;
      const [saveStep] = wizard.options.executeSteps;

      const runWizard = async () => {
        await enableStep.prompt(context);
        const { promptSteps } = await enableStep.getSubWizard(context);
        for (const step of promptSteps) {
          await step.configureBeforePrompt?.(context);
          if (step.shouldPrompt(context)) {
            await step.prompt(context);
          }
        }
        await saveStep.execute(context);
      };

      await expect(runWizard()).rejects.toThrow(/ARM endpoint.*Azure Public.*Azure China.*Azure US Government/);
      expect(context).toMatchObject(subscription);
      expect(promptForResourceGroup).not.toHaveBeenCalled();
      expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
      expect(ext.languageClient.sendNotification).not.toHaveBeenCalled();
      expect(ext.context.globalState.update).not.toHaveBeenCalled();
      expect(settings).toStrictEqual(originalSettings);
      expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
    }
  );

  it('rejects an unsupported endpoint at save time without overwriting an existing blank setting', async () => {
    const originalSettings = { OtherSetting: 'keep', [workflowManagementBaseURIKey]: '' };
    let settings = { ...originalSettings };
    vi.mocked(addOrUpdateLocalAppSettings).mockImplementation(async (_context, _projectPath, updates) => {
      settings = { ...settings, ...updates };
    });
    Object.assign(context, {
      enabled: true,
      tenantId: 'tenant-id',
      subscriptionId: 'subscription-id',
      resourceGroup: { name: 'rg', location: 'westus' },
      environment: customCloud,
    });
    const wizard = createAzureWizard(context, projectPath) as any;

    await expect(wizard.options.executeSteps[0].execute(context)).rejects.toThrow(/ARM endpoint/);
    expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
    expect(ext.languageClient.sendNotification).not.toHaveBeenCalled();
    expect(settings).toStrictEqual(originalSettings);
  });

  it('executes only when Azure connectors are disabled or an Azure scope was selected', () => {
    const wizard = createAzureWizard(context, projectPath) as any;
    const saveStep = wizard.options.executeSteps[0];

    expect(saveStep.shouldExecute({ ...context, enabled: false })).toBe(true);
    expect(saveStep.shouldExecute({ ...context, subscriptionId: 'subscription-id' })).toBe(true);
    expect(saveStep.shouldExecute(context)).toBe(false);
  });
});
