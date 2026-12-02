/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { HTTP_METHODS } from '@microsoft/logic-apps-shared';
import { managementApiPrefix } from '../../../../../constants';
import { ext } from '../../../../../extensionVariables';
import { localize } from '../../../../../localize';
import { sendRequest } from '../../../../utils/requestUtils';
import { extractTriggerNameFromCodeful, extractHttpTriggerName, hasHttpRequestTrigger } from '../../../../utils/codeful';
import { getCodefulWorkflowMetadata } from '../../../../languageServer/languageClient';
import { getWorkflowProperties } from './overviewHelpers';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { ICallbackUrlResponse } from '@microsoft/vscode-extension-logic-apps';
import type { CodefulTriggerData, CodefulWorkflowData, OverviewWorkflowProperties } from './types';

export async function getCodefulWorkflowCallbackInfo(
  context: IActionContext,
  baseUrl: string,
  workflowName: string,
  triggerName: string,
  apiVersion: string,
  hasRequestTrigger: boolean
): Promise<ICallbackUrlResponse | undefined> {
  if (hasRequestTrigger) {
    if (!baseUrl) {
      ext.outputChannel.appendLog(
        localize(
          'codefulCallbackUrlNoBaseUrl',
          'Cannot get callback URL for codeful workflow "{0}" with request trigger: baseUrl is not available. Make sure the workflow runtime is running.',
          workflowName
        )
      );
      return undefined;
    }

    const url = `${baseUrl}/workflows/${workflowName}/triggers/${triggerName}/listCallbackUrl?api-version=${apiVersion}`;
    try {
      const response: string = await sendRequest(context, {
        url,
        method: HTTP_METHODS.POST,
      });
      return JSON.parse(response);
    } catch (error) {
      ext.outputChannel.appendLog(
        localize(
          'codefulCallbackUrlApiFailed',
          'Falling back to CodefulWorkflowHttpTrigger URL for codeful workflow "{0}" trigger "{1}" (listCallbackUrl failed: {2}).',
          workflowName,
          triggerName,
          error instanceof Error ? error.message : String(error)
        )
      );
      return getCodefulHttpTriggerCallbackUrl(baseUrl, workflowName, triggerName);
    }
  }

  const fallbackBaseUrl = baseUrl || `http://localhost:7071${managementApiPrefix}`;
  return {
    value: `${fallbackBaseUrl}/workflows/${workflowName}/triggers/${triggerName}/run?api-version=${apiVersion}`,
    method: HTTP_METHODS.POST,
  };
}

export function getCodefulHttpTriggerCallbackUrl(baseUrl: string, workflowName: string, triggerName: string): ICallbackUrlResponse {
  const origin = baseUrl.split(managementApiPrefix)[0] || baseUrl.replace(/\/runtime\/webhooks\/workflow\/api\/management$/, '');
  return {
    value: `${origin}/api/CodefulWorkflowHttpTrigger/scaleUnits/prod-00/workflows/${workflowName}/triggers/${triggerName}/invoke`,
    method: HTTP_METHODS.POST,
  };
}

export async function getCodefulWorkflowPropertiesList(
  context: IActionContext,
  codefulWorkflows: CodefulWorkflowData[],
  workflowFilePath: string,
  workflowContent: string,
  baseUrl: string | undefined,
  apiVersion: string,
  localSettings: Record<string, string>
): Promise<OverviewWorkflowProperties[]> {
  return await Promise.all(
    codefulWorkflows.map(async (workflowData) => {
      const triggerData =
        baseUrl && (!workflowData.triggerName || !workflowData.triggerType)
          ? await getCodefulTriggerData(context, workflowData.workflowName, baseUrl, apiVersion).catch(() => undefined)
          : undefined;
      const resolvedWorkflowData: CodefulWorkflowData = {
        ...workflowData,
        triggerName: workflowData.triggerName ?? triggerData?.triggerName,
        triggerType: workflowData.triggerType ?? triggerData?.triggerType,
        triggerKind: workflowData.triggerKind ?? triggerData?.triggerKind,
      };
      const hasHttpTrigger = isHttpRequestTrigger(resolvedWorkflowData, workflowContent);
      const workflowTriggerName =
        resolvedWorkflowData.triggerName ??
        (await getCodefulWorkflowMetadata(workflowFilePath, resolvedWorkflowData.workflowName)
          .then((metadata) => metadata?.triggerName)
          .catch(() => undefined)) ??
        getFallbackCodefulTriggerName(workflowContent, hasHttpTrigger);
      const codefulWorkflowContent = getCodefulWorkflowContent(resolvedWorkflowData, workflowTriggerName, hasHttpTrigger);
      const codefulCallbackInfo =
        baseUrl && workflowTriggerName
          ? await getCodefulWorkflowCallbackInfo(
              context,
              baseUrl,
              resolvedWorkflowData.workflowName,
              workflowTriggerName,
              apiVersion,
              hasHttpTrigger
            )
          : undefined;

      return getWorkflowProperties(
        resolvedWorkflowData.workflowName,
        codefulWorkflowContent,
        localSettings,
        codefulCallbackInfo,
        workflowTriggerName
      );
    })
  );
}

export function getFallbackCodefulTriggerName(workflowContent: string, hasHttpTrigger: boolean): string | undefined {
  return hasHttpTrigger ? extractHttpTriggerName(workflowContent) : extractTriggerNameFromCodeful(workflowContent);
}

export function isHttpRequestTrigger(workflowData: CodefulWorkflowData, workflowContent?: string): boolean {
  const triggerType = workflowData.triggerType?.toLowerCase();
  const triggerKind = workflowData.triggerKind?.toLowerCase();
  if (triggerType === 'request') {
    return !triggerKind || triggerKind === 'http';
  }

  if (triggerKind === 'http') {
    return true;
  }

  return workflowContent ? hasHttpRequestTrigger(workflowContent) : false;
}

export function getCodefulWorkflowHasHttpTrigger(workflowProperties: OverviewWorkflowProperties): boolean {
  const trigger = workflowProperties.triggerName ? workflowProperties.definition?.triggers?.[workflowProperties.triggerName] : undefined;
  return trigger?.type?.toLowerCase() === 'request' && trigger?.kind?.toLowerCase() === 'http';
}

// TODO(aeldridge): This should be actual workflow content
export function getCodefulWorkflowContent(
  workflowData: CodefulWorkflowData,
  triggerName: string | undefined,
  hasHttpTrigger: boolean
): any {
  return {
    definition: {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
      triggers: triggerName
        ? {
            [triggerName]: hasHttpTrigger
              ? {
                  type: 'Request',
                  kind: 'Http',
                  inputs: {
                    schema: {},
                  },
                }
              : {
                  type: 'Unknown',
                },
          }
        : {},
      actions: {},
      outputs: {},
    },
    kind: workflowData.workflowKind ?? 'Stateful',
  };
}

export async function getCodefulTriggerData(
  context: IActionContext,
  workflowName: string,
  baseUrl: string,
  apiVersion: string
): Promise<CodefulTriggerData | undefined> {
  const triggersUrl = `${baseUrl}/workflows/${workflowName}/triggers?api-version=${apiVersion}`;
  const response: string = await sendRequest(context, {
    url: triggersUrl,
    method: HTTP_METHODS.GET,
  });
  const triggersData = JSON.parse(response);

  if (triggersData?.value?.length > 0) {
    const trigger = triggersData.value[0];
    return {
      triggerName: trigger.name,
      triggerType: trigger.properties?.type ?? trigger.type,
      triggerKind: trigger.properties?.kind ?? trigger.kind,
    };
  }
}
