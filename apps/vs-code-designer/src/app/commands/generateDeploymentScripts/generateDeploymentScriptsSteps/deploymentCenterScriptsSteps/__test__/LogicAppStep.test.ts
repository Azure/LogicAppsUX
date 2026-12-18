import type { Site } from '@azure/arm-appservice';
import type { IAzureQuickPickItem } from '@microsoft/vscode-azext-utils';
import { DeploymentTargetType } from '@microsoft/vscode-extension-logic-apps';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAzureDeploymentScriptsContext } from '../../../generateDeploymentScripts';
import { LogicAppStep } from '../LogicAppStep';

const { discoverApps, findSubscription } = vi.hoisted(() => ({
  discoverApps: vi.fn(),
  findSubscription: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  AzureWizardPromptStep: class {},
}));
vi.mock('../../../../../../extensionVariables', () => ({
  ext: { rgApi: { appResourceTree: { findTreeItem: findSubscription } } },
}));
vi.mock('../../../../../../LogicAppResolver', () => ({
  LogicAppResolver: class {
    getAppResourceSiteBySubscription = discoverApps;
  },
}));
vi.mock('../../../../../tree/LogicAppResourceTree', () => ({
  LogicAppResourceTree: class {
    site: { siteName: string };
    constructor(_subscription: unknown, site: Site) {
      this.site = { siteName: site.name };
    }
  },
}));
vi.mock('../../../../../tree/slotsTree/SlotTreeItem', () => ({
  SlotTreeItem: class {
    site: { siteName: string };
    constructor(_parent: unknown, resourceTree: { site: { siteName: string } }) {
      this.site = resourceTree.site;
    }
  },
}));

describe('Deployment Center LogicAppStep', () => {
  const standardApp: Site = {
    id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Web/sites/standard-app',
    name: 'standard-app',
  };
  const hybridApp = {
    id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.App/containerApps/hybrid-app',
    name: 'hybrid-app',
  };

  beforeEach(() => {
    findSubscription.mockResolvedValue({ subscription: { subscriptionId: 'sub' } });
  });

  it('only offers Standard apps, sorted by name, when discovery also returns Hybrid apps', async () => {
    const anotherApp = { ...standardApp, name: 'another-app' };
    discoverApps.mockResolvedValue({
      logicApps: new Map([
        [standardApp.id, standardApp],
        ['another-id', anotherApp],
      ]),
      hybridLogicApps: new Map([[hybridApp.id, hybridApp]]),
    });
    const showQuickPick = vi.fn(async (picks: Promise<IAzureQuickPickItem<Site>[]>) => {
      const resolved = await picks;
      expect(resolved.map(({ label }) => label)).toEqual(['another-app', 'standard-app']);
      return resolved[1];
    });
    const context = {
      telemetry: { properties: {} },
      subscriptionId: 'sub',
      deploymentTarget: DeploymentTargetType.hybrid,
      ui: { showQuickPick },
    } as IAzureDeploymentScriptsContext;

    await new LogicAppStep().prompt(context);

    expect(context.logicAppName).toBe(standardApp.name);
    expect(context.logicAppNode.site.siteName).toBe(standardApp.name);
    expect(context.deploymentTarget).toBe(DeploymentTargetType.standard);
  });

  it('offers no targets when the subscription only contains Hybrid apps', async () => {
    discoverApps.mockResolvedValue({
      logicApps: new Map(),
      hybridLogicApps: new Map([[hybridApp.id, hybridApp]]),
    });
    const cancelled = new Error('QuickPick cancelled');
    const showQuickPick = vi.fn(async (picks: Promise<IAzureQuickPickItem<Site>[]>) => {
      expect(await picks).toEqual([]);
      throw cancelled;
    });
    const context = {
      telemetry: { properties: {} },
      subscriptionId: 'sub',
      ui: { showQuickPick },
    } as IAzureDeploymentScriptsContext;

    await expect(new LogicAppStep().prompt(context)).rejects.toBe(cancelled);
    expect(context.logicAppNode).toBeUndefined();
  });
});
