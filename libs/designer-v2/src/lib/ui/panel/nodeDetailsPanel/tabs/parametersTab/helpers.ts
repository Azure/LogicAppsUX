import { convertSegmentsToString, type ValueSegment } from '@microsoft/designer-ui';
import type { Connection, ParameterInfo } from '@microsoft/logic-apps-shared';
import { equals, foundryServiceConnectionRegex } from '@microsoft/logic-apps-shared';
import { AgentUtils } from '../../../../../common/utilities/Utils';
import type { PendingFoundryUpdate } from '../../../../../core/actions/bjsworkflow/foundryUpdates';
import type { NodeDependencies, NodeInputs, ParameterGroup } from '../../../../../core/state/operation/operationMetadataSlice';
import { getCognitiveServiceAccountDeploymentsForConnection } from '../../../connectionsPanel/createConnection/custom/useCognitiveService';
import type { RootState } from '../../../../../core';
import { ParameterGroupKeys } from '../../../../../core/utils/parameters/helper';
import { cloneCompareValue } from '../../../../../core/utils/compare';

interface CategorizedConnections {
  azureOpenAI: Connection[];
  foundry: Connection[];
}

export const agentModelTypeParameterKey = 'inputs.$.agentModelType';

export const deploymentModelPropertyKeys = {
  name: 'inputs.$.agentModelSettings.deploymentModelProperties.name',
  format: 'inputs.$.agentModelSettings.deploymentModelProperties.format',
  version: 'inputs.$.agentModelSettings.deploymentModelProperties.version',
};

export const buildDeploymentModelDependencies = (
  parameters: ParameterInfo[],
  deploymentParameterId: string,
  getValue: (target: ParameterInfo) => ValueSegment[] | undefined
): NodeDependencies['inputs'] => {
  const dependencies: NodeDependencies['inputs'] = {};
  for (const key of Object.values(deploymentModelPropertyKeys)) {
    const target = parameters.find((parameter) => parameter.parameterKey === key);
    const value = target && getValue(target);
    if (target && value !== undefined) {
      dependencies[key] = {
        definition: target.schema,
        dependencyType: 'AgentSchema',
        dependentParameters: { [deploymentParameterId]: { isValid: true } },
        parameter: { key, name: target.parameterName, type: target.type, value },
      };
    }
  }
  return dependencies;
};

export const getBaselineDeploymentModelDependencies = (
  parameters: ParameterInfo[],
  deploymentParameterId: string,
  beforeInputs: NodeInputs
): NodeDependencies['inputs'] => {
  const baselineParameters = Object.values(beforeInputs.parameterGroups).flatMap((group) => group.parameters);
  return buildDeploymentModelDependencies(parameters, deploymentParameterId, (parameter) =>
    cloneCompareValue(baselineParameters.find((baseline) => baseline.parameterKey === parameter.parameterKey)?.value ?? [])
  );
};

export const isAgentConnectorAndDeploymentId = (id: string, key: string): boolean => {
  return AgentUtils.isConnector(id) && AgentUtils.isDeploymentOrModelIdParameter(key);
};

export const isAgentConnectorAndFoundryAgentName = (id: string, key: string): boolean => {
  return AgentUtils.isConnector(id) && AgentUtils.isFoundryAgentNameParameter(key);
};

export const isAgentConnectorAndAgentModel = (id: string, key: string): boolean => {
  return AgentUtils.isConnector(id) && AgentUtils.isAgentModelTypeParameter(key);
};

export const isAgentConnectorAndAgentServiceModel = (
  connectorId: string,
  groupId: string,
  parameterGroups: Record<string, ParameterGroup>
) => {
  const agentConnector = AgentUtils.isConnector(connectorId ?? '');
  const parameterGroup = parameterGroups[groupId];
  const parameter = parameterGroup?.parameters?.find((param: any) => param.parameterKey === agentModelTypeParameterKey);
  return agentConnector && parameter?.value?.[0]?.value === 'FoundryAgentServiceV2';
};

export const categorizeConnections = (connections: Connection[]): CategorizedConnections => {
  return connections.reduce<CategorizedConnections>(
    (acc, connection) => {
      const cognitiveServiceId = connection.properties?.connectionParameters?.cognitiveServiceAccountId?.metadata?.value ?? '';

      if (foundryServiceConnectionRegex.test(cognitiveServiceId)) {
        acc.foundry.push(connection);
      } else {
        acc.azureOpenAI.push(connection);
      }

      return acc;
    },
    { azureOpenAI: [], foundry: [] }
  );
};

export interface FirstDeploymentInfo {
  deploymentName: string;
  modelName: string;
  modelFormat?: string;
  modelVersion?: string;
}

export const getFirstDeploymentInfo = async (connection: Connection): Promise<FirstDeploymentInfo | undefined> => {
  const deploymentModels = await getCognitiveServiceAccountDeploymentsForConnection(connection);
  if (deploymentModels.length === 0) {
    return undefined;
  }
  const first = deploymentModels[0];
  return {
    deploymentName: first.name ?? '',
    modelName: first.properties?.model?.name ?? '',
    modelFormat: first.properties?.model?.format,
    modelVersion: first.properties?.model?.version,
  };
};

export const getFirstDeploymentModelName = async (connection: Connection): Promise<string> => {
  const info = await getFirstDeploymentInfo(connection);
  return info?.deploymentName ?? '';
};

export const getDeploymentIdParameter = (state: RootState, nodeId: string): ParameterInfo | undefined => {
  const parameterGroups = state.operations.inputParameters[nodeId]?.parameterGroups;
  const defaultGroup = parameterGroups[ParameterGroupKeys.DEFAULT];

  // Find either deploymentId (for Azure OpenAI/Foundry/APIM) or modelId (for V1ChatCompletionsService)
  return (
    defaultGroup.parameters.find((param) => param.parameterKey === 'inputs.$.deploymentId') ||
    defaultGroup.parameters.find((param) => param.parameterKey === 'inputs.$.modelId')
  );
};

export const getConnectionToAssign = (
  modelType: string,
  azureOpenAIConnections: Connection[],
  foundryConnections: Connection[]
): Connection | null => {
  const connections = modelType === 'AzureOpenAI' || modelType === 'MicrosoftFoundry' ? azureOpenAIConnections : foundryConnections;

  if (connections.length === 0) {
    return null;
  }

  return connections[0];
};

export const extractSystemInstructionsFromMessages = (segments?: ValueSegment[], preservedValue?: unknown): string | undefined => {
  const fromArray = (items: unknown[]): string | undefined => {
    const systemMsg = items.find(
      (m): m is { role?: string; content?: unknown } =>
        Boolean(m) &&
        typeof m === 'object' &&
        typeof (m as { role?: unknown }).role === 'string' &&
        equals((m as { role: string }).role, 'system', true)
    );
    return typeof systemMsg?.content === 'string' ? systemMsg.content : undefined;
  };

  const raw = segments?.length ? convertSegmentsToString(segments) : '';
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return fromArray(parsed);
      }
    } catch {
      // Fall through to preservedValue if segments are not raw JSON
    }
  }

  if (Array.isArray(preservedValue)) {
    return fromArray(preservedValue);
  }

  return undefined;
};

export const resolveFoundryVersionDefaults = ({
  deployment,
  messages,
  versionModel,
  versionInstructions,
  useWorkflowValues,
}: {
  deployment?: Pick<ParameterInfo, 'value'>;
  messages?: Pick<ParameterInfo, 'value' | 'preservedValue'>;
  versionModel?: string;
  versionInstructions?: string;
  useWorkflowValues: boolean;
}) => {
  const workflowModel = useWorkflowValues && deployment?.value?.length ? convertSegmentsToString(deployment.value) : undefined;
  const workflowInstructions = useWorkflowValues
    ? extractSystemInstructionsFromMessages(messages?.value, messages?.preservedValue)
    : undefined;
  const hasWorkflowMessages =
    useWorkflowValues && (messages?.value?.some(({ value, token }) => Boolean(value || token)) || messages?.preservedValue !== undefined);
  return {
    model: workflowModel ?? versionModel,
    instructions: workflowInstructions ?? versionInstructions,
    writeModel: workflowModel === undefined && Boolean(versionModel),
    writeInstructions: !hasWorkflowMessages && versionInstructions !== undefined,
  };
};

export interface ReconcileFoundryMessagesRevertResult {
  nextPendingUpdate: PendingFoundryUpdate | undefined;
  nextPendingInstructions: string | undefined;
}

export const reconcilePendingFoundryUpdateOnMessagesRevert = ({
  currentPending,
  selectedAgent,
  revertedInstructions,
  baselineAgentModel,
  baselineAgentInstructions,
  latestVersionNumber,
}: {
  currentPending: PendingFoundryUpdate | undefined;
  selectedAgent?: Pick<PendingFoundryUpdate, 'projectEndpoint' | 'agentId' | 'selectedVersion'>;
  revertedInstructions: string | undefined;
  baselineAgentModel: string | undefined;
  baselineAgentInstructions: string | undefined;
  latestVersionNumber: string | undefined;
}): ReconcileFoundryMessagesRevertResult => {
  const reconciledInstructions = revertedInstructions ?? baselineAgentInstructions;
  const hasRevertedInstructionsDiff = revertedInstructions !== undefined && revertedInstructions !== (baselineAgentInstructions ?? '');

  if (!currentPending) {
    return {
      nextPendingUpdate:
        selectedAgent && hasRevertedInstructionsDiff ? { ...selectedAgent, updates: { instructions: revertedInstructions } } : undefined,
      nextPendingInstructions: reconciledInstructions,
    };
  }

  const hasPendingModelEdit = currentPending.updates.model !== undefined && currentPending.updates.model !== baselineAgentModel;
  const hasPendingVersionChange = Boolean(
    currentPending.selectedVersion && latestVersionNumber && currentPending.selectedVersion !== latestVersionNumber
  );
  if (!hasPendingModelEdit && !hasPendingVersionChange && !hasRevertedInstructionsDiff) {
    return {
      nextPendingUpdate: undefined,
      nextPendingInstructions: reconciledInstructions,
    };
  }

  return {
    nextPendingUpdate: {
      ...currentPending,
      updates: {
        ...currentPending.updates,
        instructions: reconciledInstructions,
      },
    },
    nextPendingInstructions: reconciledInstructions,
  };
};
