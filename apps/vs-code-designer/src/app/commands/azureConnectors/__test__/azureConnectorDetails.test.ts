import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  workflowLocationKey,
  workflowManagementBaseURIKey,
  workflowResourceGroupNameKey,
  workflowSubscriptionIdKey,
  workflowTenantIdKey,
} from '../../../../constants';

vi.mock('../../../../extensionVariables', () => ({
  ext: {
    context: {
      globalState: {
        get: vi.fn().mockReturnValue(undefined),
        update: vi.fn().mockResolvedValue(undefined),
      },
    },
  },
}));

import { ext } from '../../../../extensionVariables';

vi.mock('../../../../localize', () => ({
  localize: (_key: string, defaultMessage: string, ...args: unknown[]) =>
    defaultMessage.replace(/{(\d+)}/g, (_match, index) => String(args[Number(index)] ?? '')),
}));

vi.mock('../../../utils/appSettings/localSettings', () => ({
  addOrUpdateLocalAppSettings: vi.fn(),
  getLocalSettingsJson: vi.fn(),
}));

vi.mock('../azureConnectorWizard', () => ({
  createAzureWizard: vi.fn(),
}));

vi.mock('../../../utils/codeless/getAuthorizationToken', () => ({
  getAuthData: vi.fn(),
}));

vi.mock('../../../utils/services/VSCodeAzureSubscriptionProvider', () => ({
  getAzureDevOpsFederatedCredentialConfig: vi.fn(),
}));

vi.mock('../../../utils/azureEnvironment/workflowManagementBaseUrl', () => ({
  resolveWorkflowManagementBaseUrl: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  DialogResponses: {
    cancel: { title: 'Cancel' },
  },
  parseError: (error: any) => ({
    isUserCancelledError: error?.isUserCancelledError === true,
    message: error?.message ?? String(error),
  }),
  openUrl: vi.fn(),
}));

vi.mock('fs', () => ({
  readFileSync: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  pathExists: vi.fn(),
  readdir: vi.fn(),
  lstat: vi.fn(),
  writeFile: vi.fn(),
}));

import { addOrUpdateLocalAppSettings, getLocalSettingsJson } from '../../../utils/appSettings/localSettings';
import { getAuthData } from '../../../utils/codeless/getAuthorizationToken';
import { resolveWorkflowManagementBaseUrl } from '../../../utils/azureEnvironment/workflowManagementBaseUrl';
import { getAzureDevOpsFederatedCredentialConfig } from '../../../utils/services/VSCodeAzureSubscriptionProvider';
import { createAzureWizard } from '../azureConnectorWizard';
import {
  getAzureConnectorDetailsForLocalProject,
  getAzureConnectorDetailsForLocalProjectNonInteractive,
  invalidateAzureDetailsCache,
} from '../azureConnectorDetails';
import { setConnectorSetupSkipped } from '../../../state/connectors';

describe('getAzureConnectorDetailsForLocalProject', () => {
  const projectPath = 'D:\\workspace\\LogicApp';
  let context: any;
  let mockGlobalStateGet: ReturnType<typeof vi.fn>;
  let mockGlobalStateUpdate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    invalidateAzureDetailsCache(projectPath);
    context = {
      telemetry: { properties: {}, measurements: {} },
    };
    mockGlobalStateGet = vi.mocked(ext.context.globalState.get);
    mockGlobalStateUpdate = vi.mocked(ext.context.globalState.update);
    mockGlobalStateGet.mockReturnValue(undefined);
    vi.mocked(getAzureDevOpsFederatedCredentialConfig).mockReturnValue(undefined);
    vi.mocked(resolveWorkflowManagementBaseUrl).mockResolvedValue('https://management.chinacloudapi.cn/');
  });

  const existingSettings = {
    Values: {
      [workflowSubscriptionIdKey]: 'subscription-id',
      WORKFLOWS_TENANT_ID: 'tenant-id',
      WORKFLOWS_RESOURCE_GROUP_NAME: 'rg',
      WORKFLOWS_LOCATION_NAME: 'chinaeast2',
      WORKFLOWS_MANAGEMENT_BASE_URI: 'https://management.azure.com/',
    },
  };

  it('checks the management base URI after sign-in and returns the resolved endpoint', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue(existingSettings as any);
    vi.mocked(getAuthData).mockResolvedValue({ accessToken: 'token', account: { id: 'client-id.home-tenant-id' } } as any);

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledWith(context, projectPath);
    // The resolver re-reads the file, so a value changed during sign-in is the one used.
    expect(vi.mocked(getAuthData).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(resolveWorkflowManagementBaseUrl).mock.invocationCallOrder[0]
    );
    expect(details.workflowManagementBaseUrl).toBe('https://management.chinacloudapi.cn/');
  });

  it('propagates a blocked check and does not cache it', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue(existingSettings as any);
    vi.mocked(getAuthData).mockResolvedValue({ accessToken: 'token' } as any);
    vi.mocked(resolveWorkflowManagementBaseUrl).mockRejectedValue(new Error("can't be repaired"));

    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).rejects.toThrow("can't be repaired");
    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).rejects.toThrow("can't be repaired");

    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledTimes(2);
  });

  it('revalidates the endpoint on a cache hit without repeating authentication', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue(existingSettings as any);
    vi.mocked(getAuthData).mockResolvedValue({ accessToken: 'token' } as any);
    vi.mocked(resolveWorkflowManagementBaseUrl)
      .mockResolvedValueOnce('https://management.chinacloudapi.cn/')
      .mockResolvedValueOnce('https://management.usgovcloudapi.net/');

    const first = await getAzureConnectorDetailsForLocalProject(context, projectPath);
    const second = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(first.workflowManagementBaseUrl).toBe('https://management.chinacloudapi.cn/');
    expect(second.workflowManagementBaseUrl).toBe('https://management.usgovcloudapi.net/');
    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledTimes(2);
    expect(getAuthData).toHaveBeenCalledTimes(1);
  });

  it('refreshes connector details when connector settings change during the cache lifetime', async () => {
    let settings = existingSettings;
    vi.mocked(getLocalSettingsJson).mockImplementation(async () => settings as any);
    vi.mocked(getAuthData).mockResolvedValue({ accessToken: 'token' } as any);

    await getAzureConnectorDetailsForLocalProject(context, projectPath);
    settings = {
      Values: {
        ...existingSettings.Values,
        [workflowSubscriptionIdKey]: 'updated-subscription-id',
      },
    };

    const updated = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(updated.subscriptionId).toBe('updated-subscription-id');
    expect(getAuthData).toHaveBeenCalledTimes(2);
    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledTimes(2);
  });

  it('checks the endpoint again after the wizard selects a subscription', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);
    vi.mocked(getAuthData).mockResolvedValue({ accessToken: 'token' } as any);
    vi.mocked(createAzureWizard).mockImplementation((wizardContext: any) => ({
      prompt: vi.fn(async () => {
        Object.assign(wizardContext, {
          enabled: true,
          tenantId: 'tenant-id',
          subscriptionId: 'subscription-id',
          resourceGroup: { name: 'rg', location: 'usgovvirginia' },
          environment: { resourceManagerEndpointUrl: 'https://management.usgovcloudapi.net' },
        });
      }),
      execute: vi.fn(),
    })) as any;

    await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(resolveWorkflowManagementBaseUrl).toHaveBeenNthCalledWith(1, context, projectPath, { connectorsEnabled: false });
    expect(resolveWorkflowManagementBaseUrl).toHaveBeenNthCalledWith(2, context, projectPath);
  });

  it('returns disabled details without persisting skip state when Azure connector discovery is cancelled', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);
    context.enabled = true;
    vi.mocked(createAzureWizard).mockReturnValue({
      prompt: vi.fn().mockRejectedValue({ isUserCancelledError: true }),
      execute: vi.fn(),
    } as any);

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(details).toEqual({ enabled: false });
    expect(mockGlobalStateUpdate).not.toHaveBeenCalled();
    expect(context.enabled).toBeUndefined();
    expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
    expect(getAuthData).not.toHaveBeenCalled();
  });

  it('caches default disabled details after wizard cancellation', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} });
    vi.mocked(createAzureWizard).mockReturnValue({
      prompt: vi.fn().mockRejectedValue({ isUserCancelledError: true }),
      execute: vi.fn(),
    } as any);

    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).resolves.toEqual({ enabled: false });
    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).resolves.toEqual({ enabled: false });

    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledTimes(2);
    expect(createAzureWizard).toHaveBeenCalledOnce();
    expect(getAuthData).not.toHaveBeenCalled();
  });

  it('handles undefined projectPath', async () => {
    const details = await getAzureConnectorDetailsForLocalProject(context, undefined as any);

    expect(details).toEqual({ enabled: false });
    expect(getLocalSettingsJson).not.toHaveBeenCalled();
    expect(createAzureWizard).not.toHaveBeenCalled();
    expect(context.telemetry.properties.azureConnectorDetailsProjectPathMissing).toBe('true');
  });

  it('skips wizard when globalState indicates user previously skipped', async () => {
    mockGlobalStateGet.mockReturnValue(true);
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(details.enabled).toBe(false);
    expect(createAzureWizard).not.toHaveBeenCalled();
    expect(getAuthData).not.toHaveBeenCalled();
    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledWith(context, projectPath, { connectorsEnabled: false });
  });

  it('blocks before connector setup when connectors are off and the value cannot be repaired', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: { WORKFLOWS_MANAGEMENT_BASE_URI: 'management.usgovcloudapi.net' } } as any);
    vi.mocked(resolveWorkflowManagementBaseUrl).mockRejectedValue(new Error("can't be repaired"));

    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).rejects.toThrow("can't be repaired");

    expect(createAzureWizard).not.toHaveBeenCalled();
  });

  it('caches disabled details when setup was previously skipped', async () => {
    mockGlobalStateGet.mockReturnValue(true);
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} });

    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).resolves.toEqual({ enabled: false });
    mockGlobalStateGet.mockReturnValue(false);
    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).resolves.toEqual({ enabled: false });

    expect(resolveWorkflowManagementBaseUrl).toHaveBeenCalledTimes(2);
    expect(createAzureWizard).not.toHaveBeenCalled();
  });

  it.each(['skipped', 'cancelled'] as const)('does not publish stale %s early-return details after invalidation', async (earlyReturn) => {
    let resolveOldSettings!: (settings: any) => void;
    vi.mocked(getLocalSettingsJson)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOldSettings = resolve;
        })
      )
      .mockResolvedValueOnce({ Values: {} } as any)
      .mockResolvedValueOnce({
        Values: {
          [workflowSubscriptionIdKey]: 'new-subscription',
          [workflowTenantIdKey]: 'new-tenant',
        },
      } as any);
    vi.mocked(getAuthData).mockResolvedValue({
      accessToken: 'new-token',
      account: { id: 'new-client.home' },
    } as any);
    if (earlyReturn === 'skipped') {
      mockGlobalStateGet.mockReturnValue(true);
    } else {
      vi.mocked(createAzureWizard).mockReturnValue({
        prompt: vi.fn().mockRejectedValue({ isUserCancelledError: true }),
        execute: vi.fn(),
      } as any);
    }

    const oldLoad = getAzureConnectorDetailsForLocalProject(context, projectPath);
    await expect(getAzureConnectorDetailsForLocalProjectNonInteractive(context, projectPath)).resolves.toEqual({ enabled: false });
    resolveOldSettings({ Values: {} });
    await expect(oldLoad).resolves.toEqual({ enabled: false });
    mockGlobalStateGet.mockReturnValue(false);

    const subsequent = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(subsequent).toEqual(
      expect.objectContaining({
        accessToken: 'Bearer new-token',
        subscriptionId: 'new-subscription',
        tenantId: 'new-tenant',
      })
    );
    expect(getLocalSettingsJson).toHaveBeenCalledTimes(3);
  });

  it('treats empty string subscription as absent and checks globalState', async () => {
    mockGlobalStateGet.mockReturnValue(true);
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: { [workflowSubscriptionIdKey]: '' } } as any);

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(details.enabled).toBe(false);
    expect(createAzureWizard).not.toHaveBeenCalled();
    expect(getAuthData).not.toHaveBeenCalled();
  });

  it('shows wizard when subscription is empty and globalState is not skipped', async () => {
    mockGlobalStateGet.mockReturnValue(undefined);
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: { [workflowSubscriptionIdKey]: '' } } as any);
    vi.mocked(createAzureWizard).mockImplementation((wizardContext: any) => ({
      prompt: vi.fn(async () => {
        wizardContext.enabled = false;
      }),
      execute: vi.fn(async () => {
        await setConnectorSetupSkipped(projectPath);
      }),
    })) as any;

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(details.enabled).toBe(false);
    expect(createAzureWizard).toHaveBeenCalled();
  });

  it('returns enabled startup details after first-time wizard execution', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);
    vi.mocked(resolveWorkflowManagementBaseUrl).mockResolvedValue('https://management.usgovcloudapi.net/');
    vi.mocked(createAzureWizard).mockImplementation((wizardContext: any) => ({
      prompt: vi.fn(async () => {
        Object.assign(wizardContext, {
          enabled: true,
          environment: { resourceManagerEndpointUrl: 'https://management.usgovcloudapi.net/' },
          resourceGroup: { location: 'usgovvirginia', name: 'resource-group' },
          subscriptionId: 'subscription-id',
          tenantId: 'selected-tenant-id',
        });
      }),
      execute: vi.fn(),
    })) as any;
    vi.mocked(getAuthData).mockResolvedValue({
      accessToken: 'access-token',
      account: { id: 'client-id.home-tenant-id' },
    } as any);

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(getAuthData).toHaveBeenCalledWith('selected-tenant-id');
    expect(details).toEqual({
      accessToken: 'Bearer access-token',
      clientId: 'client-id',
      enabled: true,
      location: 'usgovvirginia',
      resourceGroupName: 'resource-group',
      subscriptionId: 'subscription-id',
      tenantId: 'selected-tenant-id',
      workflowManagementBaseUrl: 'https://management.usgovcloudapi.net/',
    });
  });

  it('throws non-cancellation wizard failures', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);
    vi.mocked(createAzureWizard).mockReturnValue({
      prompt: vi.fn().mockRejectedValue(new Error('wizard failed')),
      execute: vi.fn(),
    } as any);

    await expect(getAzureConnectorDetailsForLocalProject(context, projectPath)).rejects.toThrow('wizard failed');
    expect(mockGlobalStateUpdate).not.toHaveBeenCalled();
  });

  it('persists disabled state to globalState when the Azure wizard explicitly skips connectors', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);
    vi.mocked(createAzureWizard).mockImplementation((wizardContext: any) => ({
      prompt: vi.fn(async () => {
        wizardContext.enabled = false;
      }),
      execute: vi.fn(async () => {
        await setConnectorSetupSkipped(projectPath);
      }),
    })) as any;

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(details.enabled).toBe(false);
    expect(mockGlobalStateUpdate).toHaveBeenCalledWith(`azureConnectors.skipped.${projectPath}`, true);
    expect(addOrUpdateLocalAppSettings).not.toHaveBeenCalled();
  });

  it('reads existing Azure connector settings without launching the wizard', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({
      Values: {
        [workflowSubscriptionIdKey]: 'subscription-id',
        WORKFLOWS_TENANT_ID: 'tenant-id',
        WORKFLOWS_RESOURCE_GROUP_NAME: 'rg',
        WORKFLOWS_LOCATION_NAME: 'westus',
      },
    } as any);
    vi.mocked(getAuthData).mockResolvedValue({ accessToken: 'token', account: { id: 'client-id.home-tenant-id' } } as any);

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(createAzureWizard).not.toHaveBeenCalled();
    expect(details).toEqual(
      expect.objectContaining({
        enabled: true,
        accessToken: 'Bearer token',
        subscriptionId: 'subscription-id',
        tenantId: 'tenant-id',
        clientId: 'client-id',
      })
    );
  });

  it('preserves the selected tenant and uses the configured WIF client ID for SDK sessions', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({
      Values: {
        [workflowSubscriptionIdKey]: 'subscription-id',
        WORKFLOWS_TENANT_ID: 'selected-tenant-id',
        WORKFLOWS_RESOURCE_GROUP_NAME: 'rg',
        WORKFLOWS_LOCATION_NAME: 'westus',
      },
    } as any);
    vi.mocked(getAzureDevOpsFederatedCredentialConfig).mockReturnValue({
      serviceConnectionId: 'service-connection-id',
      domain: 'wif-tenant-id',
      clientId: 'wif-client-id',
    });
    vi.mocked(getAuthData).mockResolvedValue({
      accessToken: 'wif-token',
      account: { id: 'wif-tenant-id', label: 'wif-tenant-id' },
      id: 'wif-tenant-id',
      scopes: [],
    });

    const details = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(details).toEqual(
      expect.objectContaining({
        enabled: true,
        accessToken: 'Bearer wif-token',
        subscriptionId: 'subscription-id',
        tenantId: 'selected-tenant-id',
        clientId: 'wif-client-id',
      })
    );
  });

  it('loads persisted details noninteractively with tenant-scoped silent authentication', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({
      Values: {
        [workflowLocationKey]: 'westus',
        [workflowManagementBaseURIKey]: 'https://management.azure.com/',
        [workflowResourceGroupNameKey]: 'resource-group',
        [workflowSubscriptionIdKey]: 'subscription-id',
        [workflowTenantIdKey]: 'selected-tenant-id',
      },
    } as any);
    vi.mocked(getAuthData).mockResolvedValue({
      accessToken: 'new-token',
      account: { id: 'client-id.home-tenant-id' },
    } as any);

    const details = await getAzureConnectorDetailsForLocalProjectNonInteractive(context, projectPath);

    expect(createAzureWizard).not.toHaveBeenCalled();
    expect(getLocalSettingsJson).toHaveBeenCalledWith(context, projectPath, {
      allowEncryptedSettings: false,
    });
    expect(getAuthData).toHaveBeenCalledWith('selected-tenant-id', { silent: true });
    expect(resolveWorkflowManagementBaseUrl).not.toHaveBeenCalled();
    expect(details).toEqual(
      expect.objectContaining({
        accessToken: 'Bearer new-token',
        clientId: 'client-id',
        enabled: true,
        subscriptionId: 'subscription-id',
        tenantId: 'selected-tenant-id',
      })
    );
  });

  it('bypasses stale cached details when loading noninteractively', async () => {
    vi.mocked(getLocalSettingsJson)
      .mockResolvedValueOnce({
        Values: {
          [workflowSubscriptionIdKey]: 'old-subscription',
          [workflowTenantIdKey]: 'old-tenant',
        },
      } as any)
      .mockResolvedValueOnce({
        Values: {
          [workflowSubscriptionIdKey]: 'new-subscription',
          [workflowTenantIdKey]: 'new-tenant',
        },
      } as any);
    vi.mocked(getAuthData)
      .mockResolvedValueOnce({ accessToken: 'old-token', account: { id: 'old-client.home' } } as any)
      .mockResolvedValueOnce({ accessToken: 'new-token', account: { id: 'new-client.home' } } as any);

    await getAzureConnectorDetailsForLocalProject(context, projectPath);
    const details = await getAzureConnectorDetailsForLocalProjectNonInteractive(context, projectPath);

    expect(getLocalSettingsJson).toHaveBeenCalledTimes(2);
    expect(details).toEqual(
      expect.objectContaining({
        accessToken: 'Bearer new-token',
        subscriptionId: 'new-subscription',
        tenantId: 'new-tenant',
      })
    );
  });

  it('does not let a pre-invalidation regular load repopulate the cache', async () => {
    let signalOldAuthStarted!: () => void;
    let resolveOldAuth!: (value: any) => void;
    const oldAuthStarted = new Promise<void>((resolve) => {
      signalOldAuthStarted = resolve;
    });
    const oldAuth = new Promise<any>((resolve) => {
      resolveOldAuth = resolve;
    });
    vi.mocked(getLocalSettingsJson)
      .mockResolvedValueOnce({
        Values: {
          [workflowSubscriptionIdKey]: 'old-subscription',
          [workflowTenantIdKey]: 'old-tenant',
        },
      } as any)
      .mockResolvedValueOnce({
        Values: {
          [workflowSubscriptionIdKey]: 'new-subscription',
          [workflowTenantIdKey]: 'new-tenant',
        },
      } as any)
      .mockResolvedValueOnce({
        Values: {
          [workflowSubscriptionIdKey]: 'new-subscription',
          [workflowTenantIdKey]: 'new-tenant',
        },
      } as any);
    vi.mocked(getAuthData).mockImplementation((tenantId, options) => {
      if (tenantId === 'old-tenant') {
        signalOldAuthStarted();
        return oldAuth;
      }
      if (tenantId === 'new-tenant' && options?.silent) {
        return Promise.resolve({
          accessToken: 'refresh-token',
          account: { id: 'refresh-client.home' },
        } as any);
      }
      if (tenantId === 'new-tenant') {
        return Promise.resolve({
          accessToken: 'latest-token',
          account: { id: 'latest-client.home' },
        } as any);
      }
      throw new Error(`Unexpected authentication request: ${tenantId}`);
    });

    const oldLoad = getAzureConnectorDetailsForLocalProject(context, projectPath);
    await oldAuthStarted;
    const refreshed = await getAzureConnectorDetailsForLocalProjectNonInteractive(context, projectPath);
    resolveOldAuth({
      accessToken: 'old-token',
      account: { id: 'old-client.home' },
    });
    const oldDetails = await oldLoad;
    const subsequent = await getAzureConnectorDetailsForLocalProject(context, projectPath);

    expect(refreshed).toEqual(
      expect.objectContaining({
        accessToken: 'Bearer refresh-token',
        subscriptionId: 'new-subscription',
      })
    );
    expect(oldDetails).toEqual(
      expect.objectContaining({
        accessToken: 'Bearer old-token',
        subscriptionId: 'old-subscription',
      })
    );
    expect(subsequent).toEqual(
      expect.objectContaining({
        accessToken: 'Bearer latest-token',
        subscriptionId: 'new-subscription',
        tenantId: 'new-tenant',
      })
    );
    expect(getLocalSettingsJson).toHaveBeenCalledTimes(3);
    expect(getAuthData).toHaveBeenNthCalledWith(1, 'old-tenant');
    expect(getAuthData).toHaveBeenNthCalledWith(2, 'new-tenant', { silent: true });
    expect(getAuthData).toHaveBeenNthCalledWith(3, 'new-tenant');
  });

  it('returns disabled details noninteractively without opening setup or requesting auth', async () => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({
      Values: {
        [workflowResourceGroupNameKey]: 'stale-resource-group',
        [workflowTenantIdKey]: 'stale-tenant',
      },
    } as any);

    await expect(getAzureConnectorDetailsForLocalProjectNonInteractive(context, projectPath)).resolves.toEqual({ enabled: false });

    expect(createAzureWizard).not.toHaveBeenCalled();
    expect(getAuthData).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('uses the public management endpoint when persisted management URI is %j', async (managementUri) => {
    vi.mocked(getLocalSettingsJson).mockResolvedValue({
      Values: {
        [workflowManagementBaseURIKey]: managementUri,
        [workflowSubscriptionIdKey]: 'subscription-id',
        [workflowTenantIdKey]: 'tenant-id',
      },
    } as any);
    vi.mocked(getAuthData).mockResolvedValue({
      accessToken: 'token',
      account: { id: 'client.home' },
    } as any);

    const details = await getAzureConnectorDetailsForLocalProjectNonInteractive(context, projectPath);

    expect(details.workflowManagementBaseUrl).toBe('https://management.azure.com/');
  });
});
