/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { HTTP_METHODS } from '@microsoft/logic-apps-shared';
import { managementApiPrefix } from '../../../../../constants';
import { ext } from '../../../../../extensionVariables';
import { localize } from '../../../../../localize';
import { sendRequest } from '../../../../utils/requestUtils';
import { getWorkflowProperties } from './overviewHelpers';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { ICallbackUrlResponse } from '@microsoft/vscode-extension-logic-apps';
import type { CodefulWorkflowData, OverviewWorkflowProperties } from './types';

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

function getCodefulHttpTriggerCallbackUrl(baseUrl: string, workflowName: string, triggerName: string): ICallbackUrlResponse {
  const origin = baseUrl.split(managementApiPrefix)[0] || baseUrl.replace(/\/runtime\/webhooks\/workflow\/api\/management$/, '');
  return {
    value: `${origin}/api/CodefulWorkflowHttpTrigger/scaleUnits/prod-00/workflows/${workflowName}/triggers/${triggerName}/invoke`,
    method: HTTP_METHODS.POST,
  };
}

export async function getCodefulWorkflowPropertiesList(
  context: IActionContext,
  codefulWorkflows: CodefulWorkflowData[],
  baseUrl: string,
  apiVersion: string,
  localSettings: Record<string, string>
): Promise<OverviewWorkflowProperties[]> {
  return await Promise.all(
    codefulWorkflows.map(async (workflowData) => {
      const hasHttpTrigger = isHttpRequestTrigger(workflowData);
      const codefulWorkflowContent = getCodefulWorkflowContent(workflowData, workflowData.triggerName, hasHttpTrigger);
      const codefulCallbackInfo = workflowData.triggerName
        ? await getCodefulWorkflowCallbackInfo(
            context,
            baseUrl,
            workflowData.workflowName,
            workflowData.triggerName,
            apiVersion,
            hasHttpTrigger
          )
        : undefined;

      return getWorkflowProperties(
        workflowData.workflowName,
        codefulWorkflowContent,
        localSettings,
        codefulCallbackInfo,
        workflowData.triggerName
      );
    })
  );
}

function isHttpRequestTrigger(workflowData: CodefulWorkflowData): boolean {
  const triggerType = workflowData.triggerType?.toLowerCase();
  const triggerKind = workflowData.triggerKind?.toLowerCase();
  if (triggerType === 'request') {
    return !triggerKind || triggerKind === 'http';
  }

  if (triggerKind === 'http') {
    return true;
  }

  return false;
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
