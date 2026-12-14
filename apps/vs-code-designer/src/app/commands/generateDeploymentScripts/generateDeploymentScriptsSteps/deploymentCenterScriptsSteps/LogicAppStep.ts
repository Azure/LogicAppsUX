import {
  type AzExtParentTreeItem,
  AzureWizardPromptStep,
  type IAzureQuickPickItem,
  type ISubscriptionContext,
} from '@microsoft/vscode-azext-utils';
import type { IAzureDeploymentScriptsContext } from '../../generateDeploymentScripts';
import { localize } from '../../../../../localize';
import { ext } from '../../../../../extensionVariables';
import { LogicAppResourceTree } from '../../../../tree/LogicAppResourceTree';
import { SlotTreeItem } from '../../../../tree/slotsTree/SlotTreeItem';
import type { Site } from '@azure/arm-appservice';
import { LogicAppResolver } from '../../../../../LogicAppResolver';
import { DeploymentTargetType } from '@microsoft/vscode-extension-logic-apps';

export class LogicAppStep extends AzureWizardPromptStep<IAzureDeploymentScriptsContext> {
  public hideStepCount = true;

  public shouldPrompt(): boolean {
    return true;
  }

  public async prompt(context: IAzureDeploymentScriptsContext): Promise<void> {
    context.telemetry.properties.lastStep = 'LogicAppStep';
    const placeHolder: string = localize('selectLogicApp', 'Select Logic App (Standard) in Azure');
    const subscriptionNode = await ext.rgApi.appResourceTree.findTreeItem(`/subscriptions/${context.subscriptionId}`, context);
    if (!subscriptionNode) {
      throw new Error(`Failed to find a subscription with ID "${context.subscriptionId}".`);
    }

    const site = (await context.ui.showQuickPick(LogicAppStep.getLogicAppsPicks(context, subscriptionNode.subscription), { placeHolder }))
      .data;

    const resourceTree = new LogicAppResourceTree(subscriptionNode.subscription, site);

    context.logicAppNode = new SlotTreeItem(subscriptionNode as AzExtParentTreeItem, resourceTree);
    context.logicAppName = context.logicAppNode.site.siteName;
    context.deploymentTarget = DeploymentTargetType.standard;
  }

  private static async getLogicAppsPicks(
    context: IAzureDeploymentScriptsContext,
    subContext: ISubscriptionContext
  ): Promise<IAzureQuickPickItem<Site>[]> {
    const logicAppsResolver = new LogicAppResolver();
    const sites = await logicAppsResolver.getAppResourceSiteBySubscription(context, subContext);
    const picks: { label: string; data: Site; description?: string }[] = [];

    Array.from(sites.logicApps).forEach(([_id, site]) => {
      picks.push({ label: site.name, data: site });
    });

    picks.sort((a, b) => a.label.localeCompare(b.label));

    return picks;
  }
}
