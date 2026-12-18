import { isCustomCodeParameter } from '@microsoft/designer-ui';
import type { CustomCodeFileNameMapping } from '../../..';
import Constants from '../../../common/constants';
import { getServiceProviderConnectionMapping } from '../../utils/connectors/connectionExpression';
import type { ConnectionMapping, ConnectionReference, ConnectionReferences, WorkflowParameter } from '../../../common/models/workflow';
import type { CompareBaselineOverlayMetadata } from '../../state/compare/compareSlice';
import type { DeserializedWorkflow } from '../../parsers/BJSWorkflow/BJSDeserializer';
import type { WorkflowNode } from '../../parsers/models/workflowNode';
import type { ConnectorWithParsedSwagger } from '../../queries/connections';
import { getConnectorWithSwagger } from '../../queries/connections';
import { getOperationInfo, getOperationManifest } from '../../queries/operation';
import type {
  DependencyInfo,
  ErrorInfo,
  NodeData,
  NodeDependencies,
  NodeInputs,
  NodeOperation,
  NodeOutputs,
} from '../../state/operation/operationMetadataSlice';
import operationMetadataReducer, {
  clearOperationInfo,
  ErrorLevel,
  updateErrorDetails,
  initializeOperationInfo,
  initializeNodes,
  updateDynamicDataLoadStatus,
} from '../../state/operation/operationMetadataSlice';
import { getConnectionsMappingForNodes } from './connections';
import { addResultSchema } from '../../state/staticresultschema/staticresultsSlice';
import type { NodeTokens, VariableDeclaration } from '../../state/tokens/tokensSlice';
import { initializeTokensAndVariables } from '../../state/tokens/tokensSlice';
import type { NodesMetadata, Operations, WorkflowKind } from '../../state/workflow/workflowInterfaces';
import type { RootState } from '../../store';
import { getConnectionReference, isConnectionReferenceValid, mockEmptyConnectionReference } from '../../utils/connectors/connections';
import { isTriggerNode } from '../../utils/graph';
import { getRepetitionContext } from '../../utils/loops';
import type { RepetitionContext } from '../../utils/parameters/helper';
import {
  flattenAndUpdateViewModel,
  getAllInputParameters,
  getParameterFromName,
  shouldIncludeSelfForRepetitionReference,
  updateDynamicDataInNode,
  updateScopePasteTokenMetadata,
  updateTokenMetadata,
} from '../../utils/parameters/helper';
import { isTokenValueSegment } from '../../utils/parameters/segment';
import { initializeOperationDetailsForSwagger } from '../../utils/swagger/operation';
import { convertOutputsToTokens, getBuiltInTokens, getTokenNodeIds } from '../../utils/tokens';
import { getVariableDeclarations, setVariableMetadata } from '../../utils/variables';
import { initializeAgentParameters } from '../../utils/agentParameters';
import type { PasteScopeParams } from './copypaste';
import {
  getCustomSwaggerIfNeeded,
  getInputParametersFromManifest,
  getOutputParametersFromManifest,
  getSupportedChannelsFromManifest,
  updateCallbackUrlInInputs,
  updateAgentUrlInInputs,
  updateCustomCodeInInputs,
  updateInvokerSettings,
} from './initialize';
import { getOperationSettings, getSplitOnValue } from './settings';
import type { Settings } from './settings';
import { applySettingDefaults } from '../../queries/settingDefaults';
import {
  LogEntryLevel,
  LoggerService,
  OperationManifestService,
  StaticResultService,
  getIntl,
  ManifestParser,
  isArmResourceId,
  uniqueArray,
  getPropertyValue,
  map,
  aggregate,
  equals,
  getRecordEntry,
  parseErrorMessage,
  cleanResourceId,
  deepCompareObjects,
  unmap,
  removeConnectionPrefix,
  getBrandColorFromConnector,
  getIconUriFromConnector,
  isNullOrUndefined,
  ConnectionService,
  AssertionException,
  AssertionErrorCode,
} from '@microsoft/logic-apps-shared';
import type { InputParameter, OutputParameter, LogicAppsV2, OperationManifest } from '@microsoft/logic-apps-shared';
import type { Dispatch } from '@reduxjs/toolkit';
import { operationSupportsSplitOn } from '../../utils/outputs';
import { initializeConnectorOperationDetails } from './agent';
import { isManagedMcpOperation } from '../../state/workflow/helper';

export interface NodeDataWithOperationMetadata extends NodeData {
  manifest?: OperationManifest;
  operationInfo?: NodeOperation;
}

export interface NodeInputsWithDependencies {
  inputs: NodeInputs;
  dependencies: Record<string, DependencyInfo>;
  dynamicInput?: InputParameter;
}

export interface NodeOutputsWithDependencies {
  outputs: NodeOutputs;
  dependencies: Record<string, DependencyInfo>;
  dynamicOutput?: OutputParameter;
}

export interface OperationMetadata {
  iconUri: string;
  brandColor: string;
}

export interface PasteScopeAdditionalParams extends PasteScopeParams {
  existingOutputTokens: Record<string, NodeTokens>;
  rootTriggerId: string;
}

const INVALID_CONNECTION_REFERENCE_VALIDATION_SOURCE = 'invalidConnectionReferenceValidation';

const isValidatorOwnedConnectionError = (errorInfo: ErrorInfo | undefined): boolean =>
  errorInfo?.error?.source === INVALID_CONNECTION_REFERENCE_VALIDATION_SOURCE;

export const initializeOperationMetadata = async (
  deserializedWorkflow: DeserializedWorkflow,
  references: ConnectionReferences,
  workflowParameters: Record<string, WorkflowParameter>,
  customCode: CustomCodeFileNameMapping,
  workflowKind: WorkflowKind,
  dispatch: Dispatch,
  pasteParams?: PasteScopeAdditionalParams
): Promise<void> => {
  if (!pasteParams) {
    dispatch(clearOperationInfo());
  }
  initializeConnectorsForReferences(references);

  const promises: Promise<NodeDataWithOperationMetadata[] | undefined>[] = [];
  const promiseNodeIds: string[] = [];
  const { actionData: operations, graph, nodesMetadata } = deserializedWorkflow;
  const operationManifestService = OperationManifestService();

  let triggerNodeId = '';

  for (const [operationId, operation] of Object.entries(operations)) {
    if (operationId === Constants.NODE.TYPE.PLACEHOLDER_TRIGGER) {
      continue;
    }

    // Guard against an undefined operation in the deserialized workflow data. Accessing
    // operation.type below on an undefined value throws "Cannot read properties of undefined
    // (reading 'type')" during load, which the portal error boundary surfaces as the generic
    // "renderComponentIntoRoot" error and blanks the entire Designer/Run History/Code view.
    if (isNullOrUndefined(operation)) {
      continue;
    }

    const isTrigger = isTriggerNode(operationId, nodesMetadata);

    if (isTrigger) {
      triggerNodeId = operationId;
    }

    let operationPromise: Promise<NodeDataWithOperationMetadata[] | undefined>;
    if (isManagedMcpOperation(operation)) {
      operationPromise = initializeOperationDetailsForManagedMcpServer(operationId, operation, references, workflowKind, dispatch);
    } else if (operation.type === Constants.NODE.TYPE.CONNECTOR) {
      operationPromise = initializeConnectorOperationDetails(operationId, operation as LogicAppsV2.ConnectorAction, workflowKind, dispatch);
    } else if (operationManifestService.isSupported(operation.type, operation.kind)) {
      operationPromise = initializeOperationDetailsForManifest(operationId, operation, customCode, !!isTrigger, workflowKind, dispatch);
    } else {
      operationPromise = initializeOperationDetailsForSwagger(operationId, operation, references, !!isTrigger, workflowKind, dispatch);
    }

    promiseNodeIds.push(operationId);
    promises.push(operationPromise);
  }

  // Initialize each operation independently: a single operation's failure must not block the entire
  // workflow load. Settle all promises and mark only the failing nodes with an error (issue #9223).
  const settledResults = await Promise.allSettled(promises);
  const resolvedNodeData = settledResults.map((result, index) => {
    if (result.status === 'fulfilled') {
      return result.value;
    }

    const failedNodeId = promiseNodeIds[index];
    const error = result.reason;
    const message = `Unable to initialize operation details for '${failedNodeId}'. Error details - ${parseErrorMessage(
      error,
      `Unknown error initializing operation '${failedNodeId}'.`
    )}`;
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'operation deserializer',
      message,
      error,
    });
    dispatch(updateErrorDetails({ id: failedNodeId, errorInfo: { level: ErrorLevel.Critical, error, message } }));
    return undefined;
  });

  const allNodeData = aggregate(resolvedNodeData.filter((data) => !!data) as NodeDataWithOperationMetadata[][]);
  const repetitionInfos = await initializeRepetitionInfos(triggerNodeId, operations, allNodeData, nodesMetadata);
  updateTokenMetadataInParameters(allNodeData, operations, workflowParameters, nodesMetadata, triggerNodeId, repetitionInfos, pasteParams);

  const triggerNodeManifest = allNodeData.find((nodeData) => nodeData.id === triggerNodeId)?.manifest;
  if (triggerNodeManifest) {
    for (const nodeData of allNodeData) {
      const { id, settings } = nodeData;
      if (settings) {
        updateInvokerSettings(
          id === triggerNodeId,
          triggerNodeManifest,
          settings,
          (invokerSettings: Settings) => (nodeData.settings = { ...settings, ...invokerSettings }),
          references
        );
      }
    }
  }

  dispatch(
    initializeNodes({
      nodes: allNodeData.map((data) => {
        const { id, nodeInputs, nodeOutputs, nodeDependencies, settings, operationMetadata, staticResult, supportedChannels } = data;
        return {
          id,
          nodeInputs,
          nodeOutputs,
          nodeDependencies,
          settings,
          operationMetadata,
          staticResult,
          supportedChannels,
          actionMetadata: getRecordEntry(nodesMetadata, id)?.actionMetadata,
          repetitionInfo: getRecordEntry(repetitionInfos, id),
        };
      }),
      clearExisting: !pasteParams,
    })
  );

  const variables = initializeVariables(operations, allNodeData);
  const agentParameters = initializeAgentParameters(nodesMetadata, allNodeData);
  const outputTokens = initializeOutputTokensForOperations(
    allNodeData,
    operations,
    graph,
    nodesMetadata,
    pasteParams ? Object.keys(pasteParams.existingOutputTokens) : []
  );
  dispatch(
    initializeTokensAndVariables({
      outputTokens,
      variables,
      agentParameters,
      clearExisting: !pasteParams,
    })
  );

  LoggerService().log({
    level: LogEntryLevel.Verbose,
    area: 'initializeOperationMetadata',
    message: 'Workflow Operation Metadata initialized',
  });
};

/**
 * Deserializes Production (before) inputs and settings for modified nodes in compare mode
 * without mutating the primary `state.operations` slice.
 */
export const deserializeCompareBaselineMetadata = async (
  prodWorkflow: DeserializedWorkflow,
  modifiedNodeIds: ReadonlySet<string>,
  references: ConnectionReferences,
  workflowParameters: Record<string, WorkflowParameter>,
  customCode: CustomCodeFileNameMapping,
  workflowKind: WorkflowKind,
  dynamicHydrateNodeIds?: ReadonlySet<string>
): Promise<{
  beforeInputParameters: Record<string, NodeInputs>;
  beforeSettings: Record<string, Settings>;
  baselineMetadata: CompareBaselineOverlayMetadata;
}> => {
  const emptyBaselineMetadata: CompareBaselineOverlayMetadata = {
    operationInfo: {},
    operationMetadata: {},
    outputParameters: {},
    staticResults: {},
    dependencies: {},
    connectionsMapping: {},
  };
  if (modifiedNodeIds.size === 0) {
    return { beforeInputParameters: {}, beforeSettings: {}, baselineMetadata: emptyBaselineMetadata };
  }

  await initializeConnectorsForReferences(references);

  const capturedActions: Parameters<typeof operationMetadataReducer>[1][] = [];
  const captureDispatch = ((action: Parameters<typeof operationMetadataReducer>[1]) => {
    if (action && typeof action === 'object' && 'type' in action) {
      capturedActions.push(action);
    }
    return action;
  }) as unknown as Dispatch;
  const promises: Promise<NodeDataWithOperationMetadata[] | undefined>[] = [];
  const { actionData: operations, nodesMetadata } = prodWorkflow;
  const operationManifestService = OperationManifestService();

  let triggerNodeId = '';

  for (const [operationId, operation] of Object.entries(operations)) {
    if (operationId === Constants.NODE.TYPE.PLACEHOLDER_TRIGGER || isNullOrUndefined(operation)) {
      continue;
    }

    const isTrigger = isTriggerNode(operationId, nodesMetadata);
    if (isTrigger) {
      triggerNodeId = operationId;
    }

    let operationPromise: Promise<NodeDataWithOperationMetadata[] | undefined>;
    if (isManagedMcpOperation(operation)) {
      operationPromise = initializeOperationDetailsForManagedMcpServer(operationId, operation, references, workflowKind, captureDispatch);
    } else if (operation.type === Constants.NODE.TYPE.CONNECTOR) {
      operationPromise = initializeConnectorOperationDetails(
        operationId,
        operation as LogicAppsV2.ConnectorAction,
        workflowKind,
        captureDispatch
      );
    } else if (operationManifestService.isSupported(operation.type, operation.kind)) {
      operationPromise = initializeOperationDetailsForManifest(
        operationId,
        operation,
        customCode,
        !!isTrigger,
        workflowKind,
        captureDispatch
      );
    } else {
      operationPromise = initializeOperationDetailsForSwagger(
        operationId,
        operation,
        references,
        !!isTrigger,
        workflowKind,
        captureDispatch
      );
    }

    promises.push(operationPromise);
  }

  const settledResults = await Promise.allSettled(promises);
  const resolvedNodeData = settledResults
    .filter((result): result is PromiseFulfilledResult<NodeDataWithOperationMetadata[] | undefined> => result.status === 'fulfilled')
    .map((result) => result.value)
    .filter((data): data is NodeDataWithOperationMetadata[] => Boolean(data));

  const allNodeData = aggregate(resolvedNodeData);
  const repetitionInfos = await initializeRepetitionInfos(triggerNodeId, operations, allNodeData, nodesMetadata);
  updateTokenMetadataInParameters(allNodeData, operations, workflowParameters, nodesMetadata, triggerNodeId, repetitionInfos);

  const triggerNodeManifest = allNodeData.find((nodeData) => nodeData.id === triggerNodeId)?.manifest;
  if (triggerNodeManifest) {
    for (const nodeData of allNodeData) {
      const { id, settings } = nodeData;
      if (settings) {
        updateInvokerSettings(
          id === triggerNodeId,
          triggerNodeManifest,
          settings,
          (invokerSettings: Settings) => (nodeData.settings = { ...settings, ...invokerSettings }),
          references
        );
      }
    }
  }

  // Hydrate dynamic inputs (e.g. Swagger/OpenAPI connector dynamic schemas and values)
  // in an isolated operations reducer against the Production baseline so Before parameters
  // match the hydrated After parameters without mutating the live Redux store.
  let isolatedOperationsState = operationMetadataReducer(undefined, { type: '@@INIT' });
  for (const action of capturedActions) {
    isolatedOperationsState = operationMetadataReducer(isolatedOperationsState, action);
  }
  isolatedOperationsState = operationMetadataReducer(isolatedOperationsState, initializeNodes({ nodes: allNodeData }));
  let connectionsMapping: ConnectionMapping = {};
  try {
    connectionsMapping = await getConnectionsMappingForNodes(prodWorkflow).catch(() => ({}));
    const dynamicIds = dynamicHydrateNodeIds ?? modifiedNodeIds;
    if (dynamicIds.size > 0) {
      const variables = initializeVariables(operations, allNodeData);
      const outputTokens = initializeOutputTokensForOperations(allNodeData, operations, prodWorkflow.graph, nodesMetadata);
      const workflowParameterDefinitions = Object.entries(workflowParameters).reduce<Record<string, WorkflowParameter & { name: string }>>(
        (acc, [name, param]) => {
          acc[name] = { ...param, name };
          return acc;
        },
        {}
      );
      const getIsolatedState = () =>
        ({
          operations: isolatedOperationsState,
          workflow: { operations, nodesMetadata, workflowKind, idReplacements: {} },
          connections: { connectionsMapping, connectionReferences: references },
          tokens: { variables, outputTokens },
          workflowParameters: { definitions: workflowParameterDefinitions },
        }) as unknown as RootState;
      const isolatedDispatch: Dispatch = (action) => {
        isolatedOperationsState = operationMetadataReducer(isolatedOperationsState, action);
        return action;
      };
      await initializeDynamicDataInNodes(getIsolatedState, isolatedDispatch, Array.from(dynamicIds));
    }
  } catch {
    // Fall back to static deserialized inputs when dynamic hydration services are unavailable.
  }

  const getChannelOwnerAgentId = (nodeId: string): string | undefined => {
    const inputIdx = nodeId.indexOf(Constants.CHANNELS.INPUT);
    if (inputIdx > 0) {
      return nodeId.slice(0, inputIdx);
    }
    const outputIdx = nodeId.indexOf(Constants.CHANNELS.OUTPUT);
    if (outputIdx > 0) {
      return nodeId.slice(0, outputIdx);
    }
    return undefined;
  };

  const beforeInputParameters: Record<string, NodeInputs> = {};
  const beforeSettings: Record<string, Settings> = {};
  for (const data of allNodeData) {
    const channelOwnerAgentId = getChannelOwnerAgentId(data.id);
    if (!modifiedNodeIds.has(data.id) && (!channelOwnerAgentId || !modifiedNodeIds.has(channelOwnerAgentId))) {
      continue;
    }
    const hydratedInputs = isolatedOperationsState.inputParameters[data.id] ?? data.nodeInputs;
    if (hydratedInputs) {
      beforeInputParameters[data.id] = hydratedInputs;
    }
    if (data.settings) {
      beforeSettings[data.id] = data.settings;
    }
  }

  const baselineMetadata: CompareBaselineOverlayMetadata = {
    operationInfo: { ...isolatedOperationsState.operationInfo },
    operationMetadata: { ...isolatedOperationsState.operationMetadata },
    outputParameters: { ...isolatedOperationsState.outputParameters },
    staticResults: { ...isolatedOperationsState.staticResults },
    dependencies: { ...isolatedOperationsState.dependencies },
    connectionsMapping,
  };

  return { beforeInputParameters, beforeSettings, baselineMetadata };
};

const initializeConnectorsForReferences = async (references: ConnectionReferences): Promise<ConnectorWithParsedSwagger[]> => {
  const connectorIds = uniqueArray(Object.keys(references || {}).map((key) => cleanResourceId(references[key].api.id)));
  const connectorPromises: Promise<ConnectorWithParsedSwagger | undefined>[] = [];

  for (const connectorId of connectorIds) {
    if (isArmResourceId(connectorId)) {
      connectorPromises.push(
        getConnectorWithSwagger(connectorId).catch(() =>
          // NOTE: Attempt to fetch all connectors even if some fail.
          Promise.resolve(undefined)
        )
      );
    }
  }

  return (await Promise.all(connectorPromises)).filter((result) => !!result) as ConnectorWithParsedSwagger[];
};

export const initializeOperationDetailsForManagedMcpServer = async (
  nodeId: string,
  operation: LogicAppsV2.ActionDefinition | LogicAppsV2.TriggerDefinition,
  references: ConnectionReferences,
  workflowKind: WorkflowKind,
  dispatch: Dispatch
): Promise<NodeDataWithOperationMetadata[] | undefined> => {
  try {
    const referenceName = (operation as any)?.inputs?.connectionReference?.connectionName || '';

    const reference = references[referenceName];
    if (!reference || !reference.api || !reference.api.id) {
      throw new Error(`Incomplete information for operation '${nodeId}'`);
    }
    const connectorId = cleanResourceId(reference.api.id);

    const { connector, parsedSwagger } = await getConnectorWithSwagger(connectorId);
    if (!parsedSwagger) {
      throw new Error(`Could not fetch swagger for connector - ${connectorId}`);
    }

    const mcpServerPath = (operation as any).inputs?.parameters?.mcpServerPath;
    if (!mcpServerPath) {
      throw new Error('Could not fetch operation input info from swagger and definition');
    }

    const filteredOperations: any = unmap(parsedSwagger.getOperations())
      .filter((operation) => equals(removeConnectionPrefix(operation.path), mcpServerPath))
      .map((operation) => operation.operationId);

    const operationId = filteredOperations && filteredOperations.length > 0 ? filteredOperations[0] : null;

    if (!operationId) {
      throw new Error('Operation Id cannot be determined from definition and swagger');
    }

    const builtinMcpServerOperationInfo = {
      connectorId: 'connectionProviders/mcpclient',
      operationId: 'nativemcpclient',
      type: 'McpClientTool',
      kind: 'Builtin',
    };
    const builtinMcpServerManifest = await getOperationManifest(builtinMcpServerOperationInfo);

    const operationInfo = { connectorId, operationId, type: operation.type, kind: operation.kind, operationPath: mcpServerPath };
    dispatch(initializeOperationInfo({ id: nodeId, ...operationInfo }));

    const operationForParameters = {
      inputs: {
        parameters: {
          ...(operation as any).inputs.parameters,
        },
      },
    };
    // Remove mcpServerPath from parameters so it's not treated as a user parameter
    if (operationForParameters.inputs?.parameters?.mcpServerPath) {
      delete operationForParameters.inputs.parameters.mcpServerPath;
    }

    const { inputs: nodeInputs, dependencies: inputDependencies } = getInputParametersFromManifest(
      nodeId,
      builtinMcpServerOperationInfo,
      builtinMcpServerManifest,
      /* presetParameterValues */ undefined,
      /* customSwagger */ undefined,
      operationForParameters
    );

    const { outputs: nodeOutputs, dependencies: outputDependencies } = getOutputParametersFromManifest(
      nodeId,
      builtinMcpServerManifest,
      /* isTrigger */ false,
      nodeInputs,
      builtinMcpServerOperationInfo,
      dispatch
    );

    const nodeDependencies = { inputs: inputDependencies, outputs: outputDependencies };

    const settings = getOperationSettings(
      /* isTrigger */ false,
      builtinMcpServerOperationInfo,
      builtinMcpServerManifest,
      undefined /* swagger */,
      operation,
      workflowKind
    );

    return [
      {
        id: nodeId,
        nodeInputs,
        nodeOutputs,
        nodeDependencies,
        operationMetadata: { brandColor: getBrandColorFromConnector(connector), iconUri: getIconUriFromConnector(connector) },
        settings,
        staticResult: operation?.runtimeConfiguration?.staticResult,
      },
    ];
  } catch (error: any) {
    const errorString = parseErrorMessage(error);
    const message = `Unable to initialize operation details for managed MCP server operation - ${nodeId}. Error details - ${errorString}`;
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'operation deserializer',
      message,
      error,
    });

    dispatch(updateErrorDetails({ id: nodeId, errorInfo: { level: ErrorLevel.Critical, error, message } }));
    return;
  }
};

export const initializeOperationDetailsForManifest = async (
  nodeId: string,
  _operation: LogicAppsV2.ActionDefinition | LogicAppsV2.TriggerDefinition,
  customCode: CustomCodeFileNameMapping,
  isTrigger: boolean,
  workflowKind: WorkflowKind,
  dispatch: Dispatch
): Promise<NodeDataWithOperationMetadata[] | undefined> => {
  const operation = { ..._operation };
  try {
    const staticResultService = StaticResultService();
    const operationInfo = await getOperationInfo(nodeId, operation, isTrigger);

    if (!operationInfo) {
      return;
    }
    const nodeOperationInfo = { ...operationInfo, type: operation.type, kind: operation.kind };
    const manifest = await getOperationManifest(operationInfo);
    const { iconUri, brandColor } = manifest.properties;

    dispatch(initializeOperationInfo({ id: nodeId, ...nodeOperationInfo }));

    const { connectorId, operationId } = nodeOperationInfo;
    const parsedManifest = new ManifestParser(manifest, OperationManifestService().isAliasingSupported(operation.type, operation.kind));
    const schema = staticResultService.getOperationResultSchema(connectorId, operationId, parsedManifest);
    schema.then((schema) => {
      if (schema) {
        dispatch(addResultSchema({ id: `${connectorId}-${operationId}`, schema }));
      }
    });

    const customSwagger = await getCustomSwaggerIfNeeded(manifest.properties, operation);
    const { inputs: nodeInputs, dependencies: inputDependencies } = getInputParametersFromManifest(
      nodeId,
      nodeOperationInfo,
      manifest,
      /* presetParameterValues */ undefined,
      customSwagger,
      operation
    );

    const serviceProviderInputs = (operation as LogicAppsV2.ServiceProvider).inputs;
    if (
      operation.type.toLowerCase() === 'serviceprovider' &&
      typeof serviceProviderInputs?.serviceProviderConfiguration?.connectionName === 'string' &&
      typeof getServiceProviderConnectionMapping(serviceProviderInputs.serviceProviderConfiguration.connectionName) === 'object'
    ) {
      nodeInputs.preservedConnectionInputs = serviceProviderInputs;
    }

    if (isTrigger) {
      await updateCallbackUrlInInputs(nodeId, nodeOperationInfo, nodeInputs);
      await updateAgentUrlInInputs(nodeOperationInfo, nodeInputs);
    }

    const customCodeParameter = getParameterFromName(nodeInputs, Constants.DEFAULT_CUSTOM_CODE_INPUT);
    // Populate Customcode with values gotten from file system
    if (customCodeParameter && isCustomCodeParameter(customCodeParameter)) {
      updateCustomCodeInInputs(customCodeParameter, customCode);
    }

    const { outputs: nodeOutputs, dependencies: outputDependencies } = getOutputParametersFromManifest(
      nodeId,
      manifest,
      isTrigger,
      nodeInputs,
      nodeOperationInfo,
      dispatch,
      operationSupportsSplitOn(isTrigger) ? getSplitOnValue(manifest, undefined, undefined, operation) : undefined
    );
    const nodeDependencies = { inputs: inputDependencies, outputs: outputDependencies };

    const supportedChannels = getSupportedChannelsFromManifest(nodeId, nodeOperationInfo, manifest);

    let settings = getOperationSettings(isTrigger, nodeOperationInfo, manifest, undefined /* swagger */, operation, workflowKind);
    settings = await applySettingDefaults(
      settings,
      nodeOperationInfo.connectorId,
      nodeOperationInfo.operationId,
      workflowKind,
      nodeOperationInfo.type
    );

    const childGraphInputs = processChildGraphAndItsInputs(manifest, operation, dispatch);

    return [
      {
        id: nodeId,
        nodeInputs,
        nodeOutputs,
        nodeDependencies,
        settings,
        operationInfo: nodeOperationInfo,
        manifest,
        supportedChannels,
        operationMetadata: { iconUri, brandColor },
        staticResult: operation?.runtimeConfiguration?.staticResult,
      },
      ...childGraphInputs,
    ];
  } catch (error: any) {
    const errorMessage = parseErrorMessage(error);
    const message = `Can't initialize operation details for operation: ${nodeId}. Error details: ${errorMessage}`;
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'operation deserializer',
      message,
      error,
    });

    dispatch(updateErrorDetails({ id: nodeId, errorInfo: { level: ErrorLevel.Critical, error, message } }));
    return;
  }
};

const processChildGraphAndItsInputs = (
  manifest: OperationManifest,
  operation: LogicAppsV2.ActionDefinition | LogicAppsV2.TriggerDefinition,
  dispatch: Dispatch
): NodeDataWithOperationMetadata[] => {
  const { subGraphDetails, brandColor = '', iconUri = '' } = manifest.properties;
  const nodesData: NodeDataWithOperationMetadata[] = [];

  if (subGraphDetails) {
    for (const subGraphKey of Object.keys(subGraphDetails)) {
      const { inputs, isAdditive, ...restOfManifest } = subGraphDetails[subGraphKey];
      const subOperation = getPropertyValue(operation, subGraphKey) ?? {};
      if (inputs) {
        const subManifest = {
          properties: { inputs, ...restOfManifest, iconUri, brandColor },
        } as OperationManifest;
        if (isAdditive) {
          for (const subNodeKey of Object.keys(subOperation)) {
            const { inputs: subNodeInputs, dependencies: subNodeInputDependencies } = getInputParametersFromManifest(
              subNodeKey,
              { type: '', kind: '', connectorId: '', operationId: '' },
              subManifest,
              /* presetParameterValues */ undefined,
              /* customSwagger */ undefined,
              subOperation[subNodeKey]
            );

            const { outputs: subNodeOutputs, dependencies: subNodeOutputDependencies } = getOutputParametersFromManifest(
              subNodeKey,
              subManifest,
              false,
              subNodeInputs,
              { type: '', kind: '', connectorId: '', operationId: '' },
              dispatch,
              /* splitOnValue */ undefined
            );

            nodesData.push({
              id: subNodeKey,
              nodeInputs: subNodeInputs,
              nodeOutputs: subNodeOutputs,
              nodeDependencies: { inputs: subNodeInputDependencies, outputs: subNodeOutputDependencies },
              operationInfo: { type: '', kind: '', connectorId: '', operationId: '' },
              manifest: subManifest,
              operationMetadata: { iconUri, brandColor },
            });
          }
        }
      }
    }
  }
  return nodesData;
};

export const updateTokenMetadataInParameters = (
  nodes: NodeDataWithOperationMetadata[],
  operations: Operations,
  workflowParameters: Record<string, WorkflowParameter>,
  nodesMetadata: NodesMetadata,
  triggerNodeId: string,
  repetitionInfos: Record<string, RepetitionContext>,
  pasteParams?: PasteScopeAdditionalParams
) => {
  const nodesData = map(nodes, 'id');
  const actionNodesArray = nodes.map((node) => node.id).filter((nodeId) => nodeId !== triggerNodeId);
  const actionNodes: Record<string, string> = {};
  for (const id of actionNodesArray) {
    actionNodes[id] = id;
  }

  for (const nodeData of nodes) {
    const { id, nodeInputs } = nodeData;
    const allParameters = getAllInputParameters(nodeInputs);
    const repetitionInfo = getRecordEntry(repetitionInfos, id) ?? { repetitionReferences: [] };
    for (const parameter of allParameters) {
      const { value: segments, editorViewModel, type } = parameter;
      let error = '';
      let hasToken = false;
      if (segments && segments.length) {
        parameter.value = segments.map((segment) => {
          let updatedSegment = segment;

          if (isTokenValueSegment(segment)) {
            updatedSegment = updateTokenMetadata(
              updatedSegment,
              repetitionInfo,
              actionNodes,
              pasteParams ? pasteParams.rootTriggerId : triggerNodeId,
              nodesData,
              operations,
              workflowParameters,
              nodesMetadata,
              type,
              id
            );

            if (pasteParams) {
              const { updatedTokenSegment, tokenError } = updateScopePasteTokenMetadata(updatedSegment, pasteParams);
              updatedSegment = updatedTokenSegment;
              error = tokenError;
              hasToken = true;
            }
          }
          return updatedSegment;
        });
      }
      if (pasteParams) {
        if (hasToken) {
          parameter.preservedValue = undefined;
        }
        if (error) {
          parameter.validationErrors = [error];
        }
      }
      if (editorViewModel) {
        flattenAndUpdateViewModel(
          id,
          repetitionInfo,
          editorViewModel,
          actionNodes,
          triggerNodeId,
          nodesData,
          operations,
          workflowParameters,
          nodesMetadata,
          parameter.type
        );
      }
    }
  }
};

export const initializeOutputTokensForOperations = (
  allNodesData: NodeDataWithOperationMetadata[],
  operations: Operations,
  graph: WorkflowNode,
  nodesMetadata: NodesMetadata,
  existingOutputTokens: string[] = []
): Record<string, NodeTokens> => {
  const nodeMap: Record<string, string> = {};
  for (const id of Object.keys(operations)) {
    nodeMap[id] = id;
  }

  const nodesWithData: Record<string, NodeDataWithOperationMetadata> = {};
  const operationInfos: Record<string, NodeOperation> = {};

  for (const node of allNodesData) {
    nodesWithData[node.id] = node;
    operationInfos[node.id] = node.operationInfo as NodeOperation;
  }

  const result: Record<string, NodeTokens> = {};

  for (const operationId of Object.keys(operations)) {
    const upstreamNodeIds = getTokenNodeIds(operationId, graph, nodesMetadata, nodesWithData, operationInfos, nodeMap);
    const nodeTokens: NodeTokens = { tokens: [], upstreamNodeIds: [...upstreamNodeIds, ...existingOutputTokens] };

    try {
      const nodeData = nodesWithData[operationId];
      const {
        manifest,
        nodeOutputs,
        operationMetadata: { iconUri, brandColor },
      } = nodeData;

      nodeTokens.tokens.push(...getBuiltInTokens(manifest));
      nodeTokens.tokens.push(
        ...convertOutputsToTokens(
          isTriggerNode(operationId, nodesMetadata) ? undefined : operationId,
          operations[operationId]?.type,
          nodeOutputs.outputs ?? {},
          { iconUri, brandColor },
          nodesWithData[operationId]?.settings,
          nodesWithData[operationId]?.nodeInputs
        )
      );
    } catch (error: any) {
      // No tokens will be added if there is an exception. This will allow continuining loading other operations.
      const errorMessage = parseErrorMessage(error);
      LoggerService().log({
        level: LogEntryLevel.Warning,
        area: 'OperationDeserializer:InitializeOutputTokens',
        message: `Error occurred while initializing output tokens for operation: ${operationId}. Error details: ${errorMessage}`,
      });
    }

    result[operationId] = nodeTokens;
  }

  return result;
};

export const initializeVariables = (
  operations: Operations,
  allNodesData: NodeDataWithOperationMetadata[]
): Record<string, VariableDeclaration[]> => {
  const declarations: Record<string, VariableDeclaration[]> = {};
  let detailsInitialized = false;

  for (const nodeData of allNodesData) {
    const { id, nodeInputs, manifest } = nodeData;
    if (equals(getRecordEntry(operations, id)?.type, Constants.NODE.TYPE.INITIALIZE_VARIABLE)) {
      if (!detailsInitialized && manifest) {
        setVariableMetadata(manifest.properties.iconUri, manifest.properties.brandColor);
        detailsInitialized = true;
      }

      const variables = getVariableDeclarations(nodeInputs);
      if (variables.length) {
        declarations[id] = variables;
      }
    }
  }

  return declarations;
};

export const initializeRepetitionInfos = async (
  triggerNodeId: string,
  allOperations: Operations,
  nodesData: NodeDataWithOperationMetadata[],
  nodesMetadata: NodesMetadata
): Promise<Record<string, RepetitionContext>> => {
  const promises: Promise<{ id: string; repetition: RepetitionContext }>[] = [];
  const operationInfos: Record<string, any> = {};
  const inputs: Record<string, any> = {};
  const settings: Record<string, any> = {};
  for (const nodeData of nodesData) {
    const { id, nodeInputs, operationInfo, settings: _settings } = nodeData;
    operationInfos[id] = operationInfo as NodeOperation;
    inputs[id] = nodeInputs;
    settings[id] = _settings;
  }

  const splitOn = settings[triggerNodeId]
    ? settings[triggerNodeId].splitOn?.value?.enabled
      ? (settings[triggerNodeId].splitOn?.value?.value as string)
      : undefined
    : (allOperations[triggerNodeId] as LogicAppsV2.Trigger)?.splitOn;

  const getNodeRepetition = async (nodeId: string, includeSelf: boolean): Promise<{ id: string; repetition: RepetitionContext }> => {
    const repetition = await getRepetitionContext(nodeId, operationInfos, inputs, nodesMetadata, includeSelf, splitOn);
    return { id: nodeId, repetition };
  };

  for (const nodeData of nodesData) {
    const { id, manifest } = nodeData;
    const includeSelf = manifest ? shouldIncludeSelfForRepetitionReference(manifest) : false;
    promises.push(getNodeRepetition(id, includeSelf));
  }

  const allRepetitions = (await Promise.all(promises)).filter((data) => !!data);
  const mappedRepitions: Record<string, RepetitionContext> = {};
  for (const { id, repetition } of allRepetitions) {
    mappedRepitions[id] = repetition;
  }
  return mappedRepitions;
};

export const initializeDynamicDataInNodes = async (
  getState: () => RootState,
  dispatch: Dispatch,
  operationsToInitialize?: string[]
): Promise<void> => {
  const rootState = getState();
  const {
    workflow: { nodesMetadata, operations },
    operations: { dependencies, operationInfo, errors },
    connections,
  } = rootState;
  await Promise.all(
    Object.entries(operations).map(([nodeId, operation]) => {
      if (operationsToInitialize && !operationsToInitialize.includes(nodeId)) {
        return;
      }
      if (nodeId === Constants.NODE.TYPE.PLACEHOLDER_TRIGGER) {
        return;
      }
      if (getRecordEntry(errors, nodeId)?.[ErrorLevel.Critical]) {
        return;
      }

      const nodeOperationInfo = getRecordEntry(operationInfo, nodeId);
      const nodeDependencies = getRecordEntry(dependencies, nodeId);
      if (!nodeOperationInfo || !nodeDependencies) {
        return;
      }

      const isTrigger = isTriggerNode(nodeId, nodesMetadata);
      const connectionReference = getConnectionReference(connections, nodeId);
      const isFreshCreatedAgent =
        (Object.keys(connections.connectionReferences).length === 0 ||
          deepCompareObjects(connectionReference, mockEmptyConnectionReference)) &&
        equals(operation.type, Constants.NODE.TYPE.AGENT);

      return updateDynamicDataForValidConnection(
        nodeId,
        isTrigger,
        nodeOperationInfo,
        connectionReference,
        nodeDependencies,
        dispatch,
        getState,
        operation,
        isFreshCreatedAgent
      );
    })
  );

  dispatch(updateDynamicDataLoadStatus(true));
};

const updateDynamicDataForValidConnection = async (
  nodeId: string,
  isTrigger: boolean,
  operationInfo: NodeOperation,
  reference: ConnectionReference | undefined,
  dependencies: NodeDependencies,
  dispatch: Dispatch,
  getState: () => RootState,
  operation: LogicAppsV2.ActionDefinition | LogicAppsV2.TriggerDefinition,
  isFreshCreatedAgent: boolean
): Promise<void> => {
  const getRegisteredConnectionService = () => {
    try {
      return ConnectionService();
    } catch (error) {
      if (error instanceof AssertionException && error.code === AssertionErrorCode.SERVICE_NOT_INITIALIZED) {
        return undefined;
      }
      throw error;
    }
  };
  const mapping = getState().connections.connectionsMapping[nodeId];
  const connectionServiceAtValidationStart = getRegisteredConnectionService();
  const isCurrentConnection = () => {
    const { connections } = getState();
    return (
      connections.connectionsMapping[nodeId] === mapping &&
      getConnectionReference(connections, nodeId) === reference &&
      getRegisteredConnectionService() === connectionServiceAtValidationStart
    );
  };
  if (mapping && typeof mapping !== 'string') {
    // Runtime selection does not require a design-time connection. Keep raw inputs intact.
    if (!reference) {
      return;
    }
  }
  const isValidConnection = await isConnectionReferenceValid(operationInfo, reference);
  const currentConnectionError = getRecordEntry(getState().operations.errors, nodeId)?.[ErrorLevel.Connection];
  // Mapping changes can keep the same design-time reference; all three identities own the pending outcome.
  if (!isCurrentConnection()) {
    return;
  }

  if (isValidConnection) {
    // Resource validity does not resolve independently owned identity or connection-setup errors.
    if (!currentConnectionError || isValidatorOwnedConnectionError(currentConnectionError)) {
      dispatch(updateErrorDetails({ id: nodeId, clearLevels: [ErrorLevel.Connection] }));
    }
    const {
      tokens: { variables },
      workflowParameters: { definitions },
    } = getState() as RootState;
    // Schema/value loading also awaits remote results; stale owners must not write dynamic metadata.
    const dispatchForCurrentConnection: Dispatch = (action) => (isCurrentConnection() ? dispatch(action) : action);
    await updateDynamicDataInNode(
      nodeId,
      isTrigger,
      operationInfo,
      reference,
      dependencies,
      dispatchForCurrentConnection,
      getState,
      variables,
      definitions,
      true /* updateTokenMetadata */,
      operation
    );
  } else if (!isFreshCreatedAgent && (!mapping || typeof mapping === 'string')) {
    if (currentConnectionError && !isValidatorOwnedConnectionError(currentConnectionError)) {
      return;
    }

    LoggerService().log({
      level: LogEntryLevel.Warning,
      area: 'OperationDeserializer:UpdateDynamicData',
      message: 'Invalid connection message shown on the card.',
    });

    const intl = getIntl();
    dispatch(
      updateErrorDetails({
        id: nodeId,
        errorInfo: {
          level: ErrorLevel.Connection,
          error: { source: INVALID_CONNECTION_REFERENCE_VALIDATION_SOURCE },
          message: intl.formatMessage({
            defaultMessage: 'Invalid connection. To load complete details, complete or update the connection.',
            id: '4bT5AR',
            description: 'Error message to show for connection error during deserialization.',
          }),
        },
      })
    );
  }
};
