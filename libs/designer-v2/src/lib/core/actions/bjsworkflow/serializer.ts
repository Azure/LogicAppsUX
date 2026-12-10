import Constants, { MCP_AUTH_PROPERTY_KEYS } from '../../../common/constants';
import {
  isExpressionConnectionMapping,
  type ConnectionReferences,
  type Workflow,
  type WorkflowParameter,
} from '../../../common/models/workflow';
import {
  isConnectionExpressionValid,
  remapConnectionExpression,
  remapConnectionExpressionValue,
  serializeServiceProviderConnectionKey,
} from '../../utils/connectors/connectionExpression';
import type { WorkflowNode } from '../../parsers/models/workflowNode';
import { getConnectorWithSwagger } from '../../queries/connections';
import { getOperationManifest } from '../../queries/operation';
import type { NodeInputs, NodeOperation, NodeOutputs, ParameterGroup } from '../../state/operation/operationMetadataSlice';
import { DynamicLoadStatus, ErrorLevel } from '../../state/operation/operationMetadataSlice';
import { getOperationInputParameters } from '../../state/operation/operationSelector';
import type { WorkflowParameterDefinition } from '../../state/workflowparameters/workflowparametersSlice';
import type { RootState } from '../../store';
import {
  isConnectionReferenceRemovedInCompare,
  isNodeRemovedInCompare,
  isNoteRemovedInCompare,
  isWorkflowParameterRemovedInCompare,
} from '../../utils/compare';
import { getNode, getTriggerNodeId, isRootNode, isTriggerNode } from '../../utils/graph';
import {
  encodePathValue,
  getAndEscapeSegment,
  getEncodeValue,
  getJSONValueFromString,
  parameterValueToString,
  shouldEncodeParameterValueForOperationBasedOnMetadata,
} from '../../utils/parameters/helper';
import { buildOperationDetailsFromControls, serializeFormData } from '../../utils/swagger/inputsbuilder';
import type { Settings } from './settings';
import type { NodeStaticResults } from './staticresults';
import {
  LogEntryLevel,
  LoggerService,
  OperationManifestService,
  ConnectionService,
  WorkflowService,
  getIntl,
  create,
  removeConnectionPrefix,
  cleanIndexedValue,
  isAncestorKey,
  parseEx,
  SegmentType,
  DeserializationType,
  PropertySerializationType,
  SerializationErrorCode,
  SerializationException,
  clone,
  deleteObjectProperty,
  getObjectPropertyValue,
  equals,
  isNullOrUndefined,
  safeSetObjectPropertyValue,
  AssertionErrorCode,
  AssertionException,
  ConnectionReferenceKeyFormat,
  optional,
  RecurrenceType,
  first,
  isNullOrEmpty,
  WORKFLOW_NODE_TYPES,
  replaceTemplatePlaceholders,
  unmap,
  filterRecord,
  excludePathValueFromTarget,
  getRecordEntry,
  RunAfterType,
} from '@microsoft/logic-apps-shared';
import type { ParameterInfo } from '@microsoft/designer-ui';
import { UIConstants } from '@microsoft/designer-ui';
import type { Segment, LocationSwapMap, LogicAppsV2, OperationManifest, SubGraphDetail } from '@microsoft/logic-apps-shared';
import merge from 'lodash.merge';
import { ConnectorManifest } from './agent';
import { isA2AWorkflow, isBuiltInMcpOperation, isManagedMcpOperation } from '../../../core/state/workflow/helper';

export interface SerializeOptions {
  skipValidation: boolean;
  ignoreNonCriticalErrors?: boolean;
}

export const serializeWorkflow = async (rootState: RootState, options?: SerializeOptions): Promise<Workflow> => {
  if (!options?.skipValidation) {
    const intl = getIntl();

    const operationsWithConnectionErrors = Object.entries(rootState.operations.errors)
      .filter(
        ([id, errors]) =>
          !isNodeRemovedInCompare(rootState.compare, id) &&
          !isExpressionConnectionMapping(rootState.connections.connectionsMapping[id]) &&
          !!errors[ErrorLevel.Connection]
      )
      .map(([id]) => id);
    for (const [id, mapping] of Object.entries(rootState.connections.connectionsMapping)) {
      if (
        !isNodeRemovedInCompare(rootState.compare, id) &&
        isExpressionConnectionMapping(mapping) &&
        !isConnectionExpressionValid(mapping.expression)
      ) {
        operationsWithConnectionErrors.push(id);
      }
    }
    if (operationsWithConnectionErrors.length > 0) {
      const invalidNodes = operationsWithConnectionErrors.join(', ');
      throw new SerializationException(
        SerializationErrorCode.INVALID_CONNECTIONS,
        intl.formatMessage(
          {
            defaultMessage: 'Workflow has invalid connections on the following operations: {invalidNodes}',
            id: 'WTZvGW',
            description: 'Error message to show when there are invalid connections in the nodes.',
          },
          { invalidNodes }
        ),
        {
          errorMessage: `Workflow has invalid connections on the following operations: ${invalidNodes}`,
        }
      );
    }

    const operationsWithSettingsErrors = (Object.entries(rootState.settings.validationErrors) ?? []).filter(
      ([id, errorArr]) => !isNodeRemovedInCompare(rootState.compare, id) && errorArr.length > 0
    );
    if (operationsWithSettingsErrors.length > 0) {
      const invalidNodes = operationsWithSettingsErrors.map(([id, _errorArr]) => id).join(', ');
      throw new SerializationException(
        SerializationErrorCode.INVALID_SETTINS,
        intl.formatMessage(
          {
            defaultMessage: 'Workflow has settings validation errors on the following operations: {invalidNodes}',
            id: 'H/QVod',
            description: 'Error message to show when there are invalid connections in the nodes.',
          },
          { invalidNodes }
        ),
        {
          errorMessage: `Workflow has settings validation errors on the following operations: ${invalidNodes}`,
        }
      );
    }

    const operationsWithParameterErrors = (Object.entries(rootState.operations.inputParameters) ?? []).filter(
      ([id, nodeInputs]: [id: string, i: NodeInputs]) =>
        !isNodeRemovedInCompare(rootState.compare, id) &&
        Object.values(nodeInputs.parameterGroups).some((parameterGroup: ParameterGroup) =>
          parameterGroup.parameters.some((parameter: ParameterInfo) => (parameter?.validationErrors?.length ?? 0) > 0)
        )
    );
    if (operationsWithParameterErrors.length > 0) {
      const invalidNodes = operationsWithParameterErrors.map(([id]) => id).join(', ');
      throw new SerializationException(
        SerializationErrorCode.INVALID_PARAMETERS,
        intl.formatMessage(
          {
            defaultMessage: 'The workflow has parameter validation errors in the following operations: {invalidNodes}',
            id: '8mDG0V',
            description: 'Error message to show when there are invalid connections in the nodes.',
          },
          { invalidNodes }
        ),
        {
          errorMessage: `Workflow has parameter validation errors on the following operations: ${invalidNodes}`,
        }
      );
    }
  }

  const { connectionsMapping, connectionReferences: referencesObject } = rootState.connections;
  const activeConnectionsMapping = rootState.compare?.isCompareView
    ? filterRecord(connectionsMapping ?? {}, (nodeId) => !isNodeRemovedInCompare(rootState.compare, nodeId))
    : (connectionsMapping ?? {});
  const preservedReferences = Object.values(activeConnectionsMapping).some(isExpressionConnectionMapping)
    ? filterRecord(
        referencesObject,
        (key, reference) =>
          !isConnectionReferenceRemovedInCompare(rootState.compare, key) && /(^|\/)serviceProviders\//i.test(reference.api.id)
      )
    : {};
  const connectionReferences = Object.keys(activeConnectionsMapping).reduce((references: ConnectionReferences, nodeId: string) => {
    const referenceKey = getRecordEntry(activeConnectionsMapping, nodeId);
    if (typeof referenceKey !== 'string' || !referenceKey) {
      return references;
    }

    const reference = referencesObject[referenceKey];
    if (!reference) {
      return references;
    }

    const operation = getRecordEntry(rootState.operations.operationInfo, nodeId);
    // Built-in MCP operations don't use connection references; exclude them
    if (operation && isBuiltInMcpOperation(operation)) {
      return references;
    }

    const referenceConnectionId = reference.connection?.id;
    if (
      referenceConnectionId?.startsWith('/connectionProviders/mcpclient/') ||
      referenceConnectionId?.startsWith('connectionProviders/mcpclient/')
    ) {
      return references;
    }

    references[referenceKey] = reference;
    return references;
  }, preservedReferences);

  const parameters =
    getWorkflowParameters(
      filterRecord(
        rootState.workflowParameters.definitions,
        (key, param) => key !== '' && !isWorkflowParameterRemovedInCompare(rootState.compare, key, param?.name)
      )
    ) ?? {};

  const notes = filterRecord(
    rootState.notes.notes,
    (key, note) => !isNoteRemovedInCompare(rootState.compare, key) && !isNullOrEmpty(note.content)
  );

  const serializedActions = await getActions(rootState, options);
  const serializedTriggers = await getTrigger(rootState, options);

  const filteredStaticResults = rootState.compare?.isCompareView
    ? (() => {
        const referencedNames = collectReferencedStaticResultNames(serializedActions);
        return filterRecord(rootState?.staticResults?.properties ?? {}, (key) => referencedNames.has(key));
      })()
    : (rootState?.staticResults?.properties ?? {});

  const baseDefinition = { ...rootState.workflow.originalDefinition };
  if (rootState.compare?.isCompareView && Object.keys(filteredStaticResults).length === 0) {
    delete baseDefinition.staticResults;
  }

  const serializedWorkflow: Workflow = {
    definition: {
      ...baseDefinition,
      $schema:
        WorkflowService().getDefinitionSchema?.(unmap(rootState.operations.operationInfo)) ?? rootState.workflow.originalDefinition.$schema,
      actions: serializedActions,
      ...(Object.keys(filteredStaticResults).length > 0 ? { staticResults: filteredStaticResults } : {}),
      triggers: serializedTriggers,
    },
    connectionReferences,
    parameters,
    notes,
    kind: rootState.workflow.workflowKind,
  };

  const workflowService = WorkflowService();
  if (workflowService && workflowService.getDefinitionWithDynamicInputs) {
    serializedWorkflow.definition = workflowService.getDefinitionWithDynamicInputs(
      serializedWorkflow.definition,
      rootState.operations.outputParameters
    );
  }

  return serializedWorkflow;
};

export const collectReferencedStaticResultNames = (
  actions: LogicAppsV2.Actions | undefined,
  names: Set<string> = new Set()
): Set<string> => {
  if (!actions) {
    return names;
  }
  for (const action of Object.values(actions)) {
    if (!action || typeof action !== 'object') {
      continue;
    }
    const staticResultName = (action as any).runtimeConfiguration?.staticResult?.name;
    if (typeof staticResultName === 'string' && staticResultName.length > 0) {
      names.add(staticResultName);
    }
    const anyAction = action as Record<string, any>;
    if (anyAction.actions && typeof anyAction.actions === 'object') {
      collectReferencedStaticResultNames(anyAction.actions, names);
    }
    if (anyAction.else?.actions && typeof anyAction.else.actions === 'object') {
      collectReferencedStaticResultNames(anyAction.else.actions, names);
    }
    if (anyAction.default?.actions && typeof anyAction.default.actions === 'object') {
      collectReferencedStaticResultNames(anyAction.default.actions, names);
    }
    if (anyAction.cases && typeof anyAction.cases === 'object') {
      for (const caseDef of Object.values(anyAction.cases)) {
        if ((caseDef as any)?.actions) {
          collectReferencedStaticResultNames((caseDef as any).actions, names);
        }
      }
    }
    if (anyAction.tools && typeof anyAction.tools === 'object') {
      for (const toolDef of Object.values(anyAction.tools)) {
        if ((toolDef as any)?.actions) {
          collectReferencedStaticResultNames((toolDef as any).actions, names);
        }
      }
    }
  }
  return names;
};

const getActions = async (rootState: RootState, options?: SerializeOptions): Promise<LogicAppsV2.Actions> => {
  const idReplacements = rootState.workflow.idReplacements;
  const rootGraph = rootState.workflow.graph as WorkflowNode;
  const actionsInRootGraph = (rootGraph.children?.filter(
    (child) => !isTriggerNode(child.id, rootState.workflow.nodesMetadata) && !isNodeRemovedInCompare(rootState.compare, child.id)
  ) ?? []) as WorkflowNode[];
  const promises: Promise<LogicAppsV2.ActionDefinition | null>[] = [];

  for (const action of actionsInRootGraph) {
    promises.push(serializeOperation(rootState, action.id, options));
  }

  return (await Promise.all(promises)).reduce(
    (actions: LogicAppsV2.Actions, action: LogicAppsV2.ActionDefinition | null, index: number) => {
      const originalId = actionsInRootGraph[index].id;
      if (!isNullOrEmpty(action)) {
        actions[getRecordEntry(idReplacements, originalId) ?? originalId] = action as LogicAppsV2.ActionDefinition;
      }
      return actions;
    },
    {}
  );
};

const getTrigger = async (rootState: RootState, options?: SerializeOptions): Promise<LogicAppsV2.Triggers> => {
  const rootGraph = rootState.workflow.graph as WorkflowNode;
  let rootNodeId = getTriggerNodeId(rootState.workflow);
  if (rootNodeId && (isNodeRemovedInCompare(rootState.compare, rootNodeId) || rootNodeId === Constants.NODE.TYPE.PLACEHOLDER_TRIGGER)) {
    const activeTrigger = rootGraph?.children?.find(
      (child) =>
        isTriggerNode(child.id, rootState.workflow.nodesMetadata) &&
        child.id !== Constants.NODE.TYPE.PLACEHOLDER_TRIGGER &&
        !isNodeRemovedInCompare(rootState.compare, child.id)
    );
    rootNodeId =
      activeTrigger?.id ?? (rootNodeId === Constants.NODE.TYPE.PLACEHOLDER_TRIGGER ? Constants.NODE.TYPE.PLACEHOLDER_TRIGGER : '');
  }
  if (rootNodeId === Constants.NODE.TYPE.PLACEHOLDER_TRIGGER) {
    return {}; // Placeholder trigger was found, return empty object
  }
  const idReplacements = rootState.workflow.idReplacements;
  return rootNodeId
    ? {
        [getRecordEntry(idReplacements, rootNodeId) ?? rootNodeId]: ((await serializeOperation(rootState, rootNodeId, options)) ??
          {}) as LogicAppsV2.TriggerDefinition,
      }
    : {};
};

export const getWorkflowParameters = (
  workflowParameters: Record<string, WorkflowParameterDefinition>
): Record<string, WorkflowParameter> | undefined => {
  return Object.keys(workflowParameters).reduce((result: Record<string, WorkflowParameter>, parameterId: string) => {
    const parameter = getRecordEntry(workflowParameters, parameterId);
    const parameterDefinition: any = { ...parameter };
    const value = parameterDefinition.value;
    const defaultValue = parameterDefinition.defaultValue;

    delete parameterDefinition['name'];
    delete parameterDefinition['isEditable'];

    parameterDefinition.value = parseWorkflowParameterValue(parameterDefinition.type, value);
    parameterDefinition.defaultValue = parseWorkflowParameterValue(parameterDefinition.type, defaultValue);
    result[parameter?.name ?? parameterId] = parameterDefinition;
    return result;
  }, {});
};

export const parseWorkflowParameterValue = (parameterType: any, parameterValue: any) => {
  try {
    const isStringParameter =
      equals(parameterType, UIConstants.WORKFLOW_PARAMETER_TYPE.STRING) ||
      equals(parameterType, UIConstants.WORKFLOW_PARAMETER_TYPE.SECURE_STRING);

    return isStringParameter
      ? parameterValue
      : parameterValue === ''
        ? undefined
        : typeof parameterValue !== 'string'
          ? parameterValue
          : JSON.parse(parameterValue);
  } catch {
    // Return the raw value rather than undefined to avoid silently dropping parameter data
    return parameterValue;
  }
};

export const serializeOperation = async (
  rootState: RootState,
  operationId: string,
  _options?: SerializeOptions
): Promise<LogicAppsV2.OperationDefinition | null> => {
  const errors = getRecordEntry(rootState.operations.errors, operationId);

  if (errors?.[ErrorLevel.Critical]) {
    return getRecordEntry(rootState.workflow.operations, operationId) ?? null;
  }

  const operation = getRecordEntry(rootState.operations.operationInfo, operationId);
  if (!operation) {
    return null;
  }

  let serializedOperation: LogicAppsV2.OperationDefinition;
  const isManagedMcpClient = isManagedMcpOperation(operation);
  // Consumption-only: inline `inputs.Connection` (PR #8953). Standard has workflowKind set and
  // falls through to the manifest branch, which emits `inputs.connectionReference.connectionName`.
  const isConsumptionBuiltInMcpClient = isBuiltInMcpOperation(operation) && !rootState.workflow.workflowKind;

  if (isManagedMcpClient) {
    serializedOperation = await serializeManagedMcpOperation(rootState, operationId);
  } else if (isConsumptionBuiltInMcpClient) {
    serializedOperation = await serializeConsumptionBuiltInMcpOperation(rootState, operationId);
  } else if (OperationManifestService().isSupported(operation.type, operation.kind)) {
    serializedOperation = await serializeManifestBasedOperation(rootState, operationId);
  } else {
    switch (operation.type.toLowerCase()) {
      case Constants.NODE.TYPE.API_CONNECTION:
      case Constants.NODE.TYPE.API_CONNECTION_NOTIFICATION:
      case Constants.NODE.TYPE.API_CONNECTION_WEBHOOK: {
        serializedOperation = await serializeSwaggerBasedOperation(rootState, operationId);
        break;
      }
      case Constants.NODE.TYPE.CONNECTOR: {
        serializedOperation = await serializeAgentConnectorOperation(rootState, operationId);
        break;
      }

      default: {
        LoggerService().log({
          level: LogEntryLevel.Error,
          area: 'operation serializer',
          message: `Do not recognize type: '${operation.type} as swagger based operation'`,
        });
        serializedOperation = (getRecordEntry(rootState.workflow.operations, operationId) as any) ?? {};
        break;
      }
    }
  }

  const actionMetadata = getRecordEntry(rootState.operations.actionMetadata, operationId);
  if (actionMetadata) {
    serializedOperation.metadata = {
      ...serializedOperation.metadata,
      ...actionMetadata,
    };
  }

  // This is temporary for A2A until backend supports actions running after the trigger
  if (isA2AWorkflow(rootState.workflow)) {
    const triggerId = getTriggerNodeId(rootState.workflow);
    const replacedTriggerId = getRecordEntry(rootState.workflow.idReplacements, triggerId) ?? triggerId;
    // Remove any runAfter properties pointing to the trigger, EXCEPT for agent actions
    removeRunAfterTriggerFromOperation(serializedOperation, replacedTriggerId);
  }

  // If dynamic inputs are not yet available (still loading, failed, or never started) and
  // no stashed parameters exist, preserve the original definition's inputs so dynamic
  // parameter values are not lost on save.
  const nodeInputs = getRecordEntry(rootState.operations.inputParameters, operationId);
  const hasDynamicInputsError = !!errors?.[ErrorLevel.DynamicInputs];
  const nodeExpectsDynamicInputs =
    nodeInputs?.dynamicLoadStatus !== undefined && nodeInputs.dynamicLoadStatus !== DynamicLoadStatus.SUCCEEDED;
  const hasStash = !!nodeInputs?.stashedDynamicParameterValues?.length;
  const hasDynamicParamsInGroups = getOperationInputParameters(nodeInputs as NodeInputs).some((p) => p.info.isDynamic);
  if (
    !isExpressionConnectionMapping(rootState.connections.connectionsMapping[operationId]) &&
    !nodeInputs?.preservedConnectionInputs &&
    (hasDynamicInputsError || nodeExpectsDynamicInputs) &&
    !hasStash &&
    !hasDynamicParamsInGroups
  ) {
    const originalDef = getRecordEntry(rootState.workflow.operations, operationId);
    if (originalDef && 'inputs' in originalDef && originalDef.inputs && 'inputs' in serializedOperation) {
      serializedOperation = {
        ...serializedOperation,
        inputs: merge({}, originalDef.inputs, serializedOperation.inputs),
      };
    }
  }

  return serializedOperation;
};

const serializeChannel = async (
  rootState: RootState,
  _operationId: string,
  _operation: NodeOperation,
  channelPrefix: string
): Promise<any> => {
  const allInputParameterKeys = Object.keys(rootState.operations.inputParameters ?? {});
  const channelOperationId = allInputParameterKeys.find((id) => id.toLowerCase().startsWith(channelPrefix.toLowerCase()));

  if (channelOperationId) {
    const channelOperation = getRecordEntry(rootState.operations.operationInfo, channelOperationId);

    if (!channelOperation) {
      throw new AssertionException(AssertionErrorCode.OPERATION_NOT_FOUND, `Operation with id ${channelOperationId} not found`);
    }
    const channelManifest = await getOperationManifest(channelOperation);
    const inputsToSerialize = getOperationInputsToSerialize(rootState, channelOperationId);
    const inputs = serializeParametersFromManifest(inputsToSerialize, channelManifest);

    return {
      type: channelOperation.type,
      ...optional('kind', channelOperation.kind),
      inputs,
    };
  }
  return undefined;
};

const serializeAllChannels = async (rootState: RootState, operationId: string): Promise<any> => {
  const operation = getRecordEntry(rootState.operations.operationInfo, operationId);
  if (!operation) {
    throw new AssertionException(AssertionErrorCode.OPERATION_NOT_FOUND, `Operation with id ${operationId} not found`);
  }

  // NOTE: Channels is applicable for Agents only so keeping it strictly specific for now
  if (!equals(operation.type, Constants.NODE.TYPE.AGENT, true)) {
    return undefined;
  }

  let serializedInputChannel: Record<string, any> | undefined = undefined;
  let serializedOutputChannel: Record<string, any> | undefined = undefined;

  const serializedInputChannelTrigger = await serializeChannel(
    rootState,
    operationId,
    operation,
    `${operationId}${Constants.CHANNELS.INPUT}`
  );

  if (serializedInputChannelTrigger) {
    serializedInputChannel = {
      'in-channel-1': {
        trigger: serializedInputChannelTrigger,
      },
    };
  }

  const serializedOutputChannelTrigger = await serializeChannel(
    rootState,
    operationId,
    operation,
    `${operationId}${Constants.CHANNELS.OUTPUT}`
  );

  if (serializedOutputChannelTrigger) {
    serializedOutputChannel = {
      'out-channel-1': {
        action: serializedOutputChannelTrigger,
      },
    };
  }

  const channels = {
    ...optional('in', serializedInputChannel),
    ...optional('out', serializedOutputChannel),
  };

  return Object.keys(channels).length === 0 ? undefined : channels;
};

const serializeManifestBasedOperation = async (rootState: RootState, operationId: string): Promise<LogicAppsV2.OperationDefinition> => {
  const idReplacements = rootState.workflow.idReplacements;
  const operation = getRecordEntry(rootState.operations.operationInfo, operationId);
  if (!operation) {
    throw new AssertionException(AssertionErrorCode.OPERATION_NOT_FOUND, `Operation with id ${operationId} not found`);
  }
  const manifest = await getOperationManifest(operation);
  const isTrigger = isTriggerNode(operationId, rootState.workflow.nodesMetadata);
  const inputsToSerialize = getOperationInputsToSerialize(rootState, operationId);
  const nodeSettings = getRecordEntry(rootState.operations.settings, operationId) ?? {};
  const nodeStaticResults = getRecordEntry(rootState.operations.staticResults, operationId) ?? ({} as NodeStaticResults);
  let inputPathValue = serializeParametersFromManifest(inputsToSerialize, manifest);
  const nodeInputs = getRecordEntry(rootState.operations.inputParameters, operationId);
  if (isExpressionConnectionMapping(rootState.connections.connectionsMapping[operationId]) || nodeInputs?.preservedConnectionInputs) {
    const rawInputs: Record<string, unknown> = {
      ...clone(
        nodeInputs?.preservedConnectionInputs ??
          (getRecordEntry(rootState.workflow.operations, operationId) as LogicAppsV2.ServiceProvider)?.inputs ??
          {}
      ),
    };
    delete rawInputs.serviceProviderConfiguration;
    for (const input of inputsToSerialize) {
      const segments = parseEx(input.parameterKey);
      if (segments[0]?.value === 'inputs') {
        deleteObjectProperty(rawInputs, [
          ...(manifest.properties.inputsLocation?.slice(1) ?? []),
          ...segments.slice(2).map((segment) => String(segment.value)),
        ]);
      }
    }
    inputPathValue = merge(
      remapConnectionExpressionValue(rawInputs, idReplacements, getParameterNameReplacements(rootState)),
      inputPathValue
    );
  }

  // For FoundryAgentServiceV2, strip system messages — instructions live on the Foundry agent definition
  if (inputPathValue?.parameters?.agentModelType === 'FoundryAgentServiceV2' && Array.isArray(inputPathValue?.parameters?.messages)) {
    inputPathValue.parameters.messages = inputPathValue.parameters.messages.filter(
      (msg: { role?: string }) => msg.role?.toLowerCase() !== 'system'
    );
  }
  const hostInfo = serializeHost(operationId, manifest, rootState);
  const inputs = hostInfo !== undefined ? mergeHostWithInputs(hostInfo, inputPathValue) : inputPathValue;
  const operationFromWorkflow = getRecordEntry(rootState.workflow.operations, operationId) as LogicAppsV2.OperationDefinition;
  const runAfter =
    isRootNode(operationId, rootState.workflow.nodesMetadata) || manifest.properties.runAfter?.type === RunAfterType.NotSupported
      ? undefined
      : getRunAfter(operationFromWorkflow, idReplacements, rootState);
  const recurrence =
    isTrigger && manifest.properties.recurrence && manifest.properties.recurrence.type !== RecurrenceType.None
      ? constructInputValues('recurrence.$.recurrence', inputsToSerialize, false /* encodePathComponents */)
      : undefined;
  const childOperations = manifest.properties.allowChildOperations
    ? await serializeNestedOperations(operationId, manifest, rootState)
    : undefined;

  const inputsLocation = manifest.properties.inputsLocation ?? ['inputs'];
  const inputsObject = inputsLocation.length ? optional(inputsLocation[0], inputs) : inputs;

  const channels = await serializeAllChannels(rootState, operationId);

  setRetryPolicy(inputsObject, nodeSettings);

  return {
    type: operation.type,
    ...optional('description', operationFromWorkflow?.description),
    ...optional('kind', operation.kind),
    ...inputsObject,
    ...childOperations,
    ...optional('channels', channels),
    ...optional('runAfter', runAfter),
    ...optional('recurrence', recurrence),
    ...serializeSettings(nodeSettings, nodeStaticResults, isTrigger, operationFromWorkflow),
  };
};

const serializeManagedMcpOperation = async (rootState: RootState, nodeId: string): Promise<LogicAppsV2.OperationDefinition> => {
  const operationInfo = getRecordEntry(rootState.operations.operationInfo, nodeId) as NodeOperation;
  if (!operationInfo) {
    throw new AssertionException(AssertionErrorCode.OPERATION_NOT_FOUND, `Operation with id ${nodeId} not found`);
  }
  const { type, kind, connectorId, operationId } = operationInfo;

  const inputsToSerialize = getOperationInputsToSerialize(rootState, nodeId);

  const nativeMcpOperationInfo = { connectorId: 'connectionProviders/mcpclient', operationId: 'nativemcpclient' };
  const manifest = await getOperationManifest(nativeMcpOperationInfo);
  const inputParameters = serializeParametersFromManifest(inputsToSerialize, manifest);

  const operationFromWorkflow = getRecordEntry(rootState.workflow.operations, nodeId) as LogicAppsV2.OperationDefinition;

  const { parsedSwagger } = await getConnectorWithSwagger(connectorId);
  const operation = parsedSwagger.getOperationByOperationId(operationId);
  if (!operation) {
    throw new Error('APIM Operation not found');
  }
  const { path } = operation;
  const operationPath = removeConnectionPrefix(path);

  const inputs = {
    connectionReference: {
      connectionName: getRecordEntry(rootState.connections.connectionsMapping, nodeId),
    },
    parameters: {
      ...inputParameters.parameters,
      mcpServerPath: operationPath,
    },
  };

  return {
    type: type,
    kind: kind,
    ...optional('description', operationFromWorkflow.description),
    ...optional('inputs', inputs),
  };
};

// Consumption has no `agentMcpConnections` category, so the tool must inline
// `inputs.Connection.{McpServerUrl,Authentication}`. Standard is routed via the manifest path.
const serializeConsumptionBuiltInMcpOperation = async (rootState: RootState, nodeId: string): Promise<LogicAppsV2.OperationDefinition> => {
  const operationInfo = getRecordEntry(rootState.operations.operationInfo, nodeId) as NodeOperation;
  if (!operationInfo) {
    throw new AssertionException(AssertionErrorCode.OPERATION_NOT_FOUND, `Operation with id ${nodeId} not found`);
  }
  const { type, kind } = operationInfo;

  const inputsToSerialize = getOperationInputsToSerialize(rootState, nodeId);

  const nativeMcpOperationInfo = { connectorId: 'connectionProviders/mcpclient', operationId: 'nativemcpclient' };
  const manifest = await getOperationManifest(nativeMcpOperationInfo);
  const inputParameters = serializeParametersFromManifest(inputsToSerialize, manifest);

  const operationFromWorkflow = getRecordEntry(rootState.workflow.operations, nodeId) as LogicAppsV2.OperationDefinition;

  // Built-in MCP operations should serialize Connection settings when available.
  // If we can resolve the connection URL, emit the Connection block.
  // Otherwise fall back to the parameter-based format to avoid sending an
  // incomplete Connection object that the backend would reject.
  const existingConnectionInput = (operationFromWorkflow as any)?.inputs?.Connection;
  const referenceKey = getRecordEntry(rootState.connections.connectionsMapping, nodeId);
  const connectionReference = typeof referenceKey === 'string' ? rootState.connections.connectionReferences[referenceKey] : undefined;
  const connectionId = connectionReference?.connection?.id;

  // All auth-related property keys that can appear in parameterValues

  let mcpServerUrl = existingConnectionInput?.McpServerUrl ?? '';
  // Authentication can be a string (e.g., 'None') or an object (e.g., { type: 'ManagedServiceIdentity', audience: '...' })
  // Collect all auth-related params so we can rebuild the full Authentication object
  let authenticationType = 'None';
  let authParams: Record<string, any> = {};
  const existingAuth = existingConnectionInput?.Authentication;
  if (typeof existingAuth === 'object' && existingAuth !== null) {
    authenticationType = existingAuth.type ?? 'None';
    for (const prop of MCP_AUTH_PROPERTY_KEYS) {
      if (existingAuth[prop] != null) {
        authParams[prop] = existingAuth[prop];
      }
    }
  } else {
    authenticationType = existingAuth ?? 'None';
  }

  if (connectionId) {
    try {
      const connection = await ConnectionService().getConnection(connectionId);
      const parameterValues = (connection?.properties as any)?.parameterValues;
      if (parameterValues) {
        mcpServerUrl = parameterValues.mcpServerUrl ?? mcpServerUrl;
        authenticationType = parameterValues.authenticationType ?? authenticationType;
        // Collect all auth-related params from parameterValues
        authParams = {};
        for (const prop of MCP_AUTH_PROPERTY_KEYS) {
          if (parameterValues[prop] != null) {
            authParams[prop] = parameterValues[prop];
          }
        }
      }
    } catch {
      // Keep existing values when connection lookup fails.
    }
  }

  // Merge the Connection block with manifest-serialized parameters (e.g., allowedTools, headers)
  // so user-configured inputs are preserved alongside the connection settings.
  const hasParameters = !!inputParameters?.parameters && Object.keys(inputParameters.parameters).length > 0;

  let inputs: Record<string, any> | undefined;
  if (mcpServerUrl) {
    const connectionBlock: Record<string, any> = {
      McpServerUrl: mcpServerUrl,
    };
    // Build Authentication as an object for non-None auth types (expected by consumption backend)
    if (authenticationType && authenticationType !== 'None') {
      connectionBlock.Authentication = { type: authenticationType, ...authParams };
    } else {
      connectionBlock.Authentication = authenticationType;
    }
    inputs = {
      Connection: connectionBlock,
      ...(hasParameters ? { parameters: { ...inputParameters.parameters } } : {}),
    };
  } else if (hasParameters) {
    inputs = {
      parameters: { ...inputParameters.parameters },
    };
  }

  return {
    type: type,
    kind: kind,
    ...optional('description', operationFromWorkflow.description),
    ...optional('inputs', inputs),
  };
};

const serializeSwaggerBasedOperation = async (rootState: RootState, operationId: string): Promise<LogicAppsV2.OperationDefinition> => {
  const idReplacements = rootState.workflow.idReplacements;
  const operationInfo = getRecordEntry(rootState.operations.operationInfo, operationId) as NodeOperation;
  const { type, kind } = operationInfo;
  const isTrigger = isTriggerNode(operationId, rootState.workflow.nodesMetadata);
  const isRoot = isRootNode(operationId, rootState.workflow.nodesMetadata);
  const inputsToSerialize = getOperationInputsToSerialize(rootState, operationId);
  const nodeSettings = getRecordEntry(rootState.operations.settings, operationId) ?? {};
  const nodeStaticResults = getRecordEntry(rootState.operations.staticResults, operationId) ?? ({} as NodeStaticResults);
  const operationFromWorkflow = getRecordEntry(rootState.workflow.operations, operationId) as LogicAppsV2.OperationDefinition;
  const runAfter = isRoot ? undefined : getRunAfter(operationFromWorkflow, idReplacements, rootState);
  const recurrence =
    isTrigger && equals(type, Constants.NODE.TYPE.API_CONNECTION)
      ? constructInputValues('recurrence.$.recurrence', inputsToSerialize, false /* encodePathComponents */)
      : undefined;
  const retryPolicy = getRetryPolicy(nodeSettings);
  const inputPathValue = await serializeParametersFromSwagger(inputsToSerialize, operationInfo);
  const hostInfo = {
    host: {
      connection: {
        referenceName: getRecordEntry(rootState.connections.connectionsMapping, operationId),
      },
    },
  };
  const inputs = { ...hostInfo, ...inputPathValue, retryPolicy };
  const serializedType = equals(type, Constants.NODE.TYPE.API_CONNECTION)
    ? Constants.SERIALIZED_TYPE.API_CONNECTION
    : equals(type, Constants.NODE.TYPE.API_CONNECTION_NOTIFICATION)
      ? Constants.SERIALIZED_TYPE.API_CONNECTION_NOTIFICATION
      : equals(type, Constants.NODE.TYPE.API_CONNECTION_WEBHOOK)
        ? Constants.SERIALIZED_TYPE.API_CONNECTION_WEBHOOK
        : type;

  return {
    type: serializedType,
    ...optional('description', operationFromWorkflow.description),
    ...optional('kind', kind),
    ...optional('inputs', inputs),
    ...optional('runAfter', runAfter),
    ...optional('recurrence', recurrence),
    ...serializeSettings(nodeSettings, nodeStaticResults, isTrigger, operationFromWorkflow),
  };
};

export const serializeAgentConnectorOperation = async (
  rootState: RootState,
  operationId: string
): Promise<LogicAppsV2.OperationDefinition> => {
  const idReplacements = rootState.workflow.idReplacements;
  const operation = getRecordEntry(rootState.operations.operationInfo, operationId);
  if (!operation) {
    throw new AssertionException(AssertionErrorCode.OPERATION_NOT_FOUND, `Operation with id ${operationId} not found`);
  }
  const inputsToSerialize = getOperationInputsToSerialize(rootState, operationId);
  const inputPathValue = serializeParametersFromManifest(inputsToSerialize, ConnectorManifest);
  const operationFromWorkflow = getRecordEntry(rootState.workflow.operations, operationId) as LogicAppsV2.OperationDefinition;
  const runAfter = getRunAfter(operationFromWorkflow, idReplacements, rootState);

  return {
    type: operation.type,
    ...optional('description', operationFromWorkflow?.description),
    ...optional('kind', operation.kind),
    ...optional('inputs', inputPathValue),
    ...optional('runAfter', runAfter),
  };
};

const getRunAfter = (
  operation: LogicAppsV2.ActionDefinition,
  idReplacements: Record<string, string>,
  rootState?: RootState
): LogicAppsV2.RunAfter => {
  if (!operation.runAfter) {
    return {};
  }
  return Object.entries(operation.runAfter).reduce((acc: LogicAppsV2.RunAfter, [key, value]) => {
    if (rootState && isNodeRemovedInCompare(rootState.compare, key)) {
      return acc;
    }
    acc[getRecordEntry(idReplacements, key) ?? key] = value;
    return acc;
  }, {});
};

//#region Parameters Serialization
export interface SerializedParameter extends ParameterInfo {
  value: any;
}

export const getOperationInputsToSerialize = (rootState: RootState, operationId: string): SerializedParameter[] => {
  const idReplacements = rootState.workflow.idReplacements;
  const nodeInputs = getRecordEntry(rootState.operations.inputParameters, operationId) as NodeInputs;
  const shouldEncode = shouldEncodeParameterValueForOperationBasedOnMetadata(rootState.operations.operationInfo[operationId] ?? {});

  const currentParams = getOperationInputParameters(nodeInputs);
  const serialized = currentParams.map((input) => ({
    ...input,
    value: parameterValueToString(input, true /* isDefinitionValue */, idReplacements, shouldEncode),
  }));

  // If dynamic parameters were stashed (cleared during loading or after failure),
  // include them as fallback so their values are not lost on save.
  const stashed = nodeInputs?.stashedDynamicParameterValues;
  if (stashed?.length) {
    const currentKeys = new Set(currentParams.map((p) => p.parameterKey));
    const missingStashed = stashed.filter((p) => !currentKeys.has(p.parameterKey));
    for (const param of missingStashed) {
      serialized.push({
        ...param,
        value: parameterValueToString(param, true /* isDefinitionValue */, idReplacements, shouldEncode),
      });
    }
  }

  return serialized;
};

const serializeParametersFromManifest = (inputs: SerializedParameter[], manifest: OperationManifest): Record<string, any> => {
  const inputsLocation = (manifest.properties.inputsLocation ?? ['inputs']).slice(1);
  const inputPathValue = constructInputValues('inputs.$', inputs, false /* encodePathComponents */);
  let parametersValue: any = inputPathValue;

  while (inputsLocation.length) {
    const property = inputsLocation.pop() as string;
    parametersValue = property === '[*]' ? [parametersValue] : { [property]: parametersValue };
  }

  return swapInputsLocationIfNeeded(parametersValue, manifest.properties.inputsLocationSwapMap);
};

export const constructInputValues = (key: string, inputs: SerializedParameter[], encodePathComponents: boolean): any => {
  let result: any;

  const rootParameter = first((parameter) => cleanIndexedValue(parameter.parameterKey) === cleanIndexedValue(key), inputs);
  if (rootParameter) {
    result = getJSONValueFromString(rootParameter.value, rootParameter.type);
    if (encodePathComponents) {
      const encodeCount = getEncodeValue(rootParameter.info.encode ?? '');
      result = encodePathValue(result, encodeCount);
    }
    return result !== undefined ? result : rootParameter.required ? null : undefined;
  }
  const propertyNameParameters: SerializedParameter[] = [];
  const pathTemplateParameters: SerializedParameter[] = [];
  const formDataParameters: SerializedParameter[] = [];
  const isPathTemplateParameter = (param: SerializedParameter) =>
    param.info.deserialization?.type === DeserializationType.PathTemplateProperties;
  const isFormDataParameter = (param: SerializedParameter) => param.info.serialization?.property?.type === 'formdata';

  const serializedParameters = inputs
    .filter((item) => isAncestorKey(item.parameterKey, key))
    .map((descendantParameter) => {
      let parameterValue = getJSONValueFromString(descendantParameter.value, descendantParameter.type);
      if (encodePathComponents) {
        const encodeCount = getEncodeValue(descendantParameter.info.encode ?? '');
        parameterValue = encodePathValue(parameterValue, encodeCount);
      }

      const serializedParameter = {
        ...descendantParameter,
        value: parameterValue,
      };
      if (descendantParameter.info.serialization?.property?.type === PropertySerializationType.ParentObject) {
        propertyNameParameters.push(serializedParameter);
      }

      if (isPathTemplateParameter(descendantParameter)) {
        pathTemplateParameters.push(serializedParameter);
      }

      if (isFormDataParameter(descendantParameter)) {
        formDataParameters.push({
          ...serializedParameter,
          parameterKey: serializedParameter.info.serialization?.property?.parameterReference ?? serializedParameter.parameterKey,
        });
      }

      return serializedParameter;
    });

  const pathParameters = pathTemplateParameters.reduce((allPathParams: Record<string, string>, current: SerializedParameter) => {
    allPathParams[current.parameterName.split('.').at(-1) as string] = current.value;
    return allPathParams;
  }, {});
  const parametersToSerialize = serializedParameters.filter((param) => !isPathTemplateParameter(param) && !isFormDataParameter(param));
  for (const serializedParameter of parametersToSerialize) {
    if (serializedParameter.info.serialization?.property?.type === PropertySerializationType.PathTemplate) {
      serializedParameter.value = replaceTemplatePlaceholders(pathParameters, serializedParameter.value);
      result = serializeParameterWithPath(result, serializedParameter.value, key, serializedParameter);
    } else if (serializedParameter.info.serialization?.value) {
      result = serializeParameterWithPath(
        result,
        serializedParameter.value ? serializedParameter.value : serializedParameter.info.serialization.value,
        key,
        serializedParameter
      );
    } else if (!propertyNameParameters.find((param) => param.parameterKey === serializedParameter.parameterKey)) {
      let parameterKey = serializedParameter.parameterKey;
      for (const propertyNameParameter of propertyNameParameters) {
        const propertyName = propertyNameParameter.info.serialization?.property?.name as string;
        parameterKey = parameterKey.replace(propertyName, propertyNameParameter.value);
      }

      result = serializeParameterWithPath(result, serializedParameter.value, key, { ...serializedParameter, parameterKey });
    }
  }

  return formDataParameters.length ? { ...result, ...serializeFormData(formDataParameters) } : result;
};

const serializeParameterWithPath = (
  parent: any,
  serializedValue: any,
  parentKey: string,
  serializedParameter: SerializedParameter
): any => {
  const parameterAlias = serializedParameter.info?.alias;
  const valueKeys = serializedParameter.alternativeKey
    ? [serializedParameter.parameterKey, serializedParameter.alternativeKey]
    : [serializedParameter.parameterKey];
  const required = serializedParameter.required;
  let result = parent;

  for (const valueKey of valueKeys) {
    if (parentKey === valueKey) {
      return serializedValue;
    }

    if (!required && serializedValue === undefined) {
      return result;
    }

    const parentSegments = parseEx(parentKey);
    const valueSegments = parseEx(valueKey);
    const pathSegments = valueSegments.slice(parentSegments.length);
    if (result === undefined) {
      const firstSegment = pathSegments[0];
      if (firstSegment.type === SegmentType.Index) {
        result = [];
      } else {
        result = {};
      }
    }

    if (parameterAlias) {
      // Aliased inputs (e.g., OpenAPI) may appear in the following format:
      //   'inputs.$.foo.foo/bar.foo/bar/baz'
      // This branch handles the case where we do NOT want the parameters to maintain that path, so the result should be:
      //   'foo/bar/baz'
      // To do this, eliminate the redundant path segments.
      for (let i = 0; i < pathSegments.length - 1; i++) {
        const currentPathSegmentStringValue = `${pathSegments[i].value}`;
        const nextPathSegmentStringValue = `${pathSegments[i + 1].value}`;

        if (nextPathSegmentStringValue.startsWith(`${currentPathSegmentStringValue}/`)) {
          pathSegments.splice(i, 1);
          i--;
        }
      }
    }

    let p = result;
    while (pathSegments.length > 0) {
      const pathSegment = pathSegments.shift() as Segment;
      const propertyKey = getAndEscapeSegment(pathSegment, /** decodeSegment*/ false); // Disable decoding as it already happens with parseEx(valueKey) above
      const lastSegment = pathSegments.length === 0;
      if (lastSegment) {
        p[propertyKey] = serializedValue !== undefined ? serializedValue : null;
      } else {
        const nextSegment = pathSegments[0];
        if (p[propertyKey] === undefined) {
          p[propertyKey] = nextSegment.type === SegmentType.Index ? [] : {};
        }
        p = p[propertyKey];
      }
    }
  }

  return result;
};

export const serializeParametersFromSwagger = async (
  inputs: SerializedParameter[],
  operationInfo: NodeOperation
): Promise<Record<string, any>> => {
  const { operationId, connectorId, type } = operationInfo;
  const { parsedSwagger } = await getConnectorWithSwagger(connectorId);

  const operation = parsedSwagger.getOperationByOperationId(operationId);
  if (!operation) {
    throw new Error('APIM Operation not found');
  }

  const { method, path } = operation;
  const operationPath = removeConnectionPrefix(path);
  const operationMethod = equals(type, Constants.NODE.TYPE.API_CONNECTION_WEBHOOK) ? undefined : method;
  const parameterInputs = equals(type, Constants.NODE.TYPE.API_CONNECTION_NOTIFICATION)
    ? constructInputValues(create(['inputs', '$']) as string, inputs, false /* encodePathComponents */)
    : buildOperationDetailsFromControls(inputs, operationPath, false /* encodePathComponents */, operationMethod);

  // Ignore unencoded newline characters in the operation path since
  // the regular expression used to match paths to their operations
  // does not match across multiple lines.
  if (parameterInputs.path) {
    parameterInputs.path = parameterInputs.path.replace(/[\r\n]/g, '');
  }

  return parameterInputs;
};

const swapInputsLocationIfNeeded = (parametersValue: any, swapMap: LocationSwapMap[] | undefined): any => {
  if (!swapMap?.length) {
    return parametersValue;
  }
  let finalValue = clone(parametersValue);
  for (const { source, target } of swapMap) {
    const propertyValue = getObjectPropertyValue(parametersValue, source);
    deleteObjectProperty(finalValue, source);

    if (typeof propertyValue !== 'object') {
      finalValue = safeSetObjectPropertyValue(finalValue, target, propertyValue);
      continue;
    }

    const value = {
      ...excludePathValueFromTarget(parametersValue, source, target),
      ...getObjectPropertyValue(parametersValue, source),
    };
    finalValue = target.length ? safeSetObjectPropertyValue(finalValue, target, value) : { ...finalValue, ...value };
  }

  return finalValue;
};

//#endregion

//#region Host Serialization
interface ApiManagementConnectionInfo {
  apiManagement: {
    connection: string;
  };
}

interface FunctionConnectionInfo {
  function: {
    connectionName: string;
  };
}

interface OpenApiConnectionInfo {
  host: LogicAppsV2.OpenApiConnectionHost;
}

interface HybridTriggerConnectionInfo {
  host: LogicAppsV2.HybridTriggerConnectionHost;
}

interface ServiceProviderConnectionConfigInfo {
  serviceProviderConfiguration: {
    connectionName: string;
    operationId: string;
    serviceProviderId: string;
  };
}

const getParameterNameReplacements = (rootState: RootState): Record<string, string> =>
  Object.fromEntries(
    Object.entries(rootState.workflowParameters?.definitions ?? {})
      .filter(([id, definition]) => definition.name && definition.name !== id)
      .map(([id, definition]) => [id, definition.name])
  );

interface AgentConnectionInfo {
  modelConfigurations: {
    model1: {
      referenceName: string;
    };
  };
}

interface McpConnectionInfo {
  connectionReference: {
    connectionName: string;
  };
}

// Resolve the authoritative `agentMcpConnections` key from a Redux reference. Prefers connection.id's
// last segment (which by construction matches the connections.json key) and falls back to the raw
// referenceKey when the id is missing or produces an empty segment (e.g. trailing slash). Exported
// for unit tests.
export const resolveMcpConnectionName = (referenceKey: string, connectionId: string | undefined): string =>
  connectionId?.split('/').pop() || referenceKey;

const serializeHost = (
  nodeId: string,
  manifest: OperationManifest,
  rootState: RootState
):
  | FunctionConnectionInfo
  | ApiManagementConnectionInfo
  | OpenApiConnectionInfo
  | ServiceProviderConnectionConfigInfo
  | AgentConnectionInfo
  | McpConnectionInfo
  | HybridTriggerConnectionInfo
  | undefined => {
  if (!manifest.properties.connectionReference) {
    return undefined;
  }

  const intl = getIntl();
  const { referenceKeyFormat } = manifest.properties.connectionReference;
  const mapping = getRecordEntry(rootState.connections.connectionsMapping, nodeId);
  const referenceKey = typeof mapping === 'string' ? mapping : '';
  const { connectorId, operationId } = getRecordEntry(rootState.operations.operationInfo, nodeId) ?? ({} as any);

  switch (referenceKeyFormat) {
    case ConnectionReferenceKeyFormat.Function:
      return {
        function: {
          connectionName: referenceKey,
        },
      };
    case ConnectionReferenceKeyFormat.ApiManagement:
      return {
        apiManagement: {
          connection: referenceKey,
        },
      };
    case ConnectionReferenceKeyFormat.OpenApi:
      return {
        host: {
          apiId: connectorId,
          connection: referenceKey,
          operationId,
        },
      };
    case ConnectionReferenceKeyFormat.OpenApiConnection: {
      const connectorSegments = connectorId.split('/');
      return {
        host: {
          apiId: `/${connectorSegments.at(-2)}/${connectorSegments.at(-1)}`,
          connection: {
            referenceName: referenceKey,
          },
          operationId,
        },
      };
    }
    case ConnectionReferenceKeyFormat.ServiceProvider:
      return {
        serviceProviderConfiguration: {
          connectionName: isExpressionConnectionMapping(mapping)
            ? remapConnectionExpression(mapping.expression, rootState.workflow.idReplacements, getParameterNameReplacements(rootState))
            : serializeServiceProviderConnectionKey(referenceKey),
          operationId,
          serviceProviderId: connectorId,
        },
      };
    case ConnectionReferenceKeyFormat.AgentConnection:
      return {
        modelConfigurations: {
          model1: {
            referenceName: referenceKey,
          },
        },
      };
    case ConnectionReferenceKeyFormat.HybridTrigger:
      return {
        host: {
          connection: {
            name: `@parameters('$connections')['${referenceKey}']['connectionId']`,
          },
        },
      };
    case ConnectionReferenceKeyFormat.McpConnection: {
      const reference = getRecordEntry(rootState.connections.connectionReferences, referenceKey);
      return {
        connectionReference: {
          connectionName: resolveMcpConnectionName(referenceKey, reference?.connection?.id),
        },
      };
    }
    default:
      throw new AssertionException(
        AssertionErrorCode.UNSUPPORTED_MANIFEST_CONNECTION_REFERENCE_FORMAT,
        intl.formatMessage(
          {
            defaultMessage: `Unsupported manifest connection reference format: ''{referenceKeyFormat}''`,
            id: 'qAlTD5',
            description:
              'Error message to show when reference format is unsupported, {referenceKeyFormat} will be replaced based on action definition. Do not remove the double single quotes around the display name, as it is needed to wrap the placeholder text.',
          },
          {
            referenceKeyFormat,
          }
        )
      );
  }
};

const mergeHostWithInputs = (hostInfo: Record<string, any>, inputs: any): any => {
  const result = { ...inputs };
  for (const [key, value] of Object.entries(hostInfo)) {
    result[key] = result[key] ? { ...result[key], ...value } : value;
  }
  return result;
};

//#endregion

//#region Nested Operations Serialization
const serializeNestedOperations = async (
  nodeId: string,
  manifest: OperationManifest,
  rootState: RootState
): Promise<Partial<LogicAppsV2.Action>> => {
  const { childOperationsLocation, subGraphDetails } = manifest.properties;
  const idReplacements = rootState.workflow.idReplacements;
  const node = getNode(nodeId, rootState.workflow.graph as WorkflowNode) as WorkflowNode;
  let result: Partial<LogicAppsV2.Action> = {};

  if (childOperationsLocation) {
    result = merge(result, await serializeSubGraph(node, childOperationsLocation ?? [], [], rootState, {}));
  }

  if (subGraphDetails) {
    const subGraphNodes =
      node.children?.filter(
        (child) => child.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE && !isNodeRemovedInCompare(rootState.compare, child.id)
      ) ?? [];
    const operationNodes =
      node.children?.filter(
        (child) => child.type === WORKFLOW_NODE_TYPES.OPERATION_NODE && !isNodeRemovedInCompare(rootState.compare, child.id)
      ) ?? [];
    for (const subGraphLocation of Object.keys(subGraphDetails)) {
      const subGraphDetail = getRecordEntry(subGraphDetails, subGraphLocation);
      const subGraphs = subGraphNodes.filter((graph) => graph.subGraphLocation === subGraphLocation);

      if (subGraphDetail?.allowOperations) {
        const operations = operationNodes.filter((graph) => graph.subGraphLocation === subGraphLocation);
        const nestedOperationsPromises = operations.map((nestedOperation) =>
          serializeOperation(rootState, nestedOperation.id)
        ) as Promise<LogicAppsV2.OperationDefinition>[];
        const nestedOperations = await Promise.all(nestedOperationsPromises);
        const idReplacements = rootState.workflow.idReplacements;

        const newResult = {};
        safeSetObjectPropertyValue(
          newResult,
          [subGraphLocation],
          nestedOperations.reduce((actions: LogicAppsV2.Actions, action: LogicAppsV2.OperationDefinition, index: number) => {
            if (!isNullOrEmpty(action)) {
              const actionId = operations[index].id;
              actions[getRecordEntry(idReplacements, actionId) ?? actionId] = action;
              return actions;
            }

            return actions;
          }, {})
        );

        result = merge(result, newResult);
      }

      if (subGraphDetail?.isAdditive) {
        for (const subGraph of subGraphs) {
          const subGraphId = getRecordEntry(idReplacements, subGraph.id) ?? subGraph.id;
          result = merge(
            result,
            await serializeSubGraph(
              subGraph,
              [subGraphLocation, subGraphId, ...(subGraphDetail?.location ?? [])],
              [subGraphLocation, subGraphId],
              rootState,
              subGraphDetail
            )
          );
        }
      } else if (subGraphs.length === 1) {
        result = merge(
          result,
          await serializeSubGraph(
            subGraphs[0],
            [subGraphLocation, ...(subGraphDetail?.location ?? [])],
            [subGraphLocation],
            rootState,
            subGraphDetail
          )
        );
      }
    }
  }

  return result;
};

const serializeSubGraph = async (
  graph: WorkflowNode,
  graphLocation: string[],
  graphInputsLocation: string[],
  rootState: RootState,
  graphDetail?: SubGraphDetail
): Promise<Partial<LogicAppsV2.Action>> => {
  const { id: graphId, children } = graph;
  const result: Partial<LogicAppsV2.Action> = {};

  const nestedNodes =
    children?.filter((child) => isWorkflowOperationNode(child) && !isNodeRemovedInCompare(rootState.compare, child.id)) ?? [];
  const nestedActionsPromises = nestedNodes.map((nestedNode) =>
    serializeOperation(rootState, nestedNode.id)
  ) as Promise<LogicAppsV2.OperationDefinition>[];
  const nestedActions = await Promise.all(nestedActionsPromises);
  const idReplacements = rootState.workflow.idReplacements;

  safeSetObjectPropertyValue(
    result,
    graphLocation,
    nestedActions.reduce((actions: LogicAppsV2.Actions, action: LogicAppsV2.OperationDefinition, index: number) => {
      if (!isNullOrEmpty(action)) {
        const actionId = nestedNodes[index].id;
        actions[getRecordEntry(idReplacements, actionId) ?? actionId] = action;
        return actions;
      }

      return actions;
    }, {})
  );

  if (graphDetail?.inputs && graphDetail?.inputsLocation) {
    const inputs = serializeParametersFromManifest(getOperationInputsToSerialize(rootState, graphId), { properties: graphDetail } as any);
    safeSetObjectPropertyValue(result, [...graphInputsLocation, ...graphDetail.inputsLocation], inputs, true);
    if (inputs?.agentParameterSchema?.required) {
      safeSetObjectPropertyValue(
        result,
        [...graphInputsLocation, 'agentParameterSchema', 'required'],
        inputs?.agentParameterSchema?.required
      );
    }
  }

  return result;
};

export const isWorkflowOperationNode = (node: WorkflowNode) =>
  node.type === WORKFLOW_NODE_TYPES.OPERATION_NODE || node.type === WORKFLOW_NODE_TYPES.GRAPH_NODE;
//#endregion

//#region Settings Serialization
export const serializeSettings = (
  settings: Settings,
  nodeStaticResults: NodeStaticResults,
  isTrigger: boolean,
  originalDefinition?: LogicAppsV2.OperationDefinition
): Partial<LogicAppsV2.Action | LogicAppsV2.Trigger> => {
  const conditionExpressions = settings.conditionExpressions;
  const conditions = conditionExpressions
    ? conditionExpressions.value?.filter((expression) => !!expression).map((expression) => ({ expression }))
    : undefined;
  const timeout = settings.timeout?.isSupported ? settings.timeout.value : undefined;
  const count = settings.count?.isSupported ? settings.count.value : undefined;
  const limit = timeout || count ? { count, timeout } : undefined;

  const trackedProperties = settings.trackedProperties?.value;

  return {
    ...optional('correlation', settings.correlation?.value),
    ...(settings.invokerConnection?.value?.enabled
      ? optional('isInvokerConnectionEnabled', settings.invokerConnection?.value?.enabled)
      : {}),
    ...optional('conditions', conditions),
    ...optional('limit', limit),
    ...optional('operationOptions', getSerializedOperationOptions(settings, originalDefinition)),
    ...optional('runtimeConfiguration', getSerializedRuntimeConfiguration(settings, nodeStaticResults, isTrigger)),
    ...optional('trackedProperties', trackedProperties),
    ...(getSplitOn(isTrigger, settings) ?? {}),
  };
};

const getSerializedRuntimeConfiguration = (
  settings: Settings,
  nodeStaticResults: NodeStaticResults,
  isTrigger: boolean
): LogicAppsV2.RuntimeConfiguration | undefined => {
  const runtimeConfiguration: LogicAppsV2.RuntimeConfiguration = {};

  const transferMode = settings.uploadChunk?.value?.transferMode;
  const uploadChunkSize = settings.uploadChunk?.value?.uploadChunkSize;
  const downloadChunkSize = settings.downloadChunkSize?.value;
  const pagingItemCount = settings.paging?.value?.enabled ? settings.paging.value.value : undefined;

  if (Object.keys(nodeStaticResults).length > 0) {
    safeSetObjectPropertyValue(runtimeConfiguration, [Constants.SETTINGS.PROPERTY_NAMES.STATIC_RESULT], nodeStaticResults);
  }

  if (transferMode) {
    safeSetObjectPropertyValue(
      runtimeConfiguration,
      [Constants.SETTINGS.PROPERTY_NAMES.CONTENT_TRANSFER, Constants.SETTINGS.PROPERTY_NAMES.TRANSFER_MODE],
      transferMode
    );
  }

  if (uploadChunkSize !== undefined) {
    safeSetObjectPropertyValue(
      runtimeConfiguration,
      [Constants.SETTINGS.PROPERTY_NAMES.CONTENT_TRANSFER, Constants.SETTINGS.PROPERTY_NAMES.UPLOAD_CHUNK_SIZE],
      uploadChunkSize
    );
  }

  if (downloadChunkSize !== undefined) {
    safeSetObjectPropertyValue(
      runtimeConfiguration,
      [Constants.SETTINGS.PROPERTY_NAMES.CONTENT_TRANSFER, Constants.SETTINGS.PROPERTY_NAMES.DOWNLOAD_CHUNK_SIZE],
      downloadChunkSize
    );
  }

  if (pagingItemCount !== undefined) {
    safeSetObjectPropertyValue(
      runtimeConfiguration,
      [Constants.SETTINGS.PROPERTY_NAMES.PAGINATION_POLICY, Constants.SETTINGS.PROPERTY_NAMES.MINIMUM_ITEM_COUNT],
      pagingItemCount
    );
  }

  if (!isTrigger) {
    if (!settings.sequential) {
      const repetitions = settings.concurrency?.value?.enabled ? settings.concurrency.value.runs : undefined;

      if (repetitions !== undefined) {
        safeSetObjectPropertyValue(
          runtimeConfiguration,
          [Constants.SETTINGS.PROPERTY_NAMES.CONCURRENCY, Constants.SETTINGS.PROPERTY_NAMES.REPETITIONS],
          repetitions
        );
      }
    }
  } else if (!settings.singleInstance) {
    const runs = settings.concurrency?.value?.enabled ? settings.concurrency.value.runs : undefined;
    const maximumWaitingRuns = settings.concurrency?.value?.enabled ? settings.concurrency.value.maximumWaitingRuns : undefined;

    if (runs !== undefined) {
      safeSetObjectPropertyValue(
        runtimeConfiguration,
        [Constants.SETTINGS.PROPERTY_NAMES.CONCURRENCY, Constants.SETTINGS.PROPERTY_NAMES.RUNS],
        runs
      );
      safeSetObjectPropertyValue(
        runtimeConfiguration,
        [Constants.SETTINGS.PROPERTY_NAMES.CONCURRENCY, Constants.SETTINGS.PROPERTY_NAMES.MAXIMUM_WAITING_RUNS],
        maximumWaitingRuns
      );
    }
  }

  const isSecureInputsSet = settings.secureInputs?.value;
  const isSecureOutputsSet = settings.secureOutputs?.value;
  const isSecureErrorResponseSet = settings.secureErrorResponse?.value;

  if (isSecureInputsSet || isSecureOutputsSet || isSecureErrorResponseSet) {
    const secureData: LogicAppsV2.SecureData = {
      properties: [
        ...(isSecureInputsSet ? [Constants.SETTINGS.SECURE_DATA_PROPERTY_NAMES.INPUTS] : []),
        ...(isSecureOutputsSet ? [Constants.SETTINGS.SECURE_DATA_PROPERTY_NAMES.OUTPUTS] : []),
        ...(isSecureErrorResponseSet ? [Constants.SETTINGS.SECURE_DATA_PROPERTY_NAMES.ERROR_RESPONSE] : []),
      ],
    };

    safeSetObjectPropertyValue(runtimeConfiguration, [Constants.SETTINGS.PROPERTY_NAMES.SECURE_DATA], secureData);
  }

  const requestOptions = settings.requestOptions?.value;
  if (requestOptions?.timeout) {
    safeSetObjectPropertyValue(runtimeConfiguration, ['requestOptions'], requestOptions);
  }

  // TODO - Might need to add for Static results

  return runtimeConfiguration && !Object.keys(runtimeConfiguration).length ? undefined : runtimeConfiguration;
};

const getSerializedOperationOptions = (
  settings: Settings,
  originalDefinition: LogicAppsV2.OperationDefinition | undefined
): string | undefined => {
  const originalOptions = originalDefinition?.operationOptions;
  const deserializedOptions = isNullOrUndefined(originalOptions) ? [] : originalOptions.split(',').map((option) => option.trim());

  updateOperationOptions(Constants.SETTINGS.OPERATION_OPTIONS.SINGLE_INSTANCE, true, !!settings.singleInstance, deserializedOptions);
  updateOperationOptions(Constants.SETTINGS.OPERATION_OPTIONS.SEQUENTIAL, true, !!settings.sequential, deserializedOptions);
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.ASYNCHRONOUS,
    !!settings.asynchronous?.isSupported,
    !!settings.asynchronous?.value,
    deserializedOptions
  );
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.DISABLE_ASYNC,
    !!settings.disableAsyncPattern?.isSupported,
    !!settings.disableAsyncPattern?.value,
    deserializedOptions
  );
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.DISABLE_AUTOMATIC_DECOMPRESSION,
    !!settings.disableAutomaticDecompression?.isSupported,
    !!settings.disableAutomaticDecompression?.value,
    deserializedOptions
  );
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.SUPPRESS_WORKFLOW_HEADERS,
    !!settings.suppressWorkflowHeaders?.isSupported,
    !!settings.suppressWorkflowHeaders?.value,
    deserializedOptions
  );
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.SUPPRESS_WORKFLOW_HEADERS_ON_RESPONSE,
    !!settings.suppressWorkflowHeadersOnResponse?.isSupported,
    !!settings.suppressWorkflowHeadersOnResponse?.value,
    deserializedOptions
  );
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.REQUEST_SCHEMA_VALIDATION,
    !!settings.requestSchemaValidation?.isSupported,
    !!settings.requestSchemaValidation?.value,
    deserializedOptions
  );
  updateOperationOptions(
    Constants.SETTINGS.OPERATION_OPTIONS.FAILWHENLIMITSREACHED,
    !!settings.shouldFailOperation?.isSupported,
    !!settings.shouldFailOperation?.value,
    deserializedOptions
  );

  return deserializedOptions.length ? deserializedOptions.join(', ') : undefined;
};

const updateOperationOptions = (
  operationOption: string,
  isOptionSupported: boolean,
  isOptionSet: boolean,
  existingOperationOptions: string[]
): void => {
  if (isOptionSupported) {
    const optionIndex = existingOperationOptions.findIndex((option) => equals(option, operationOption));
    if (isOptionSet && optionIndex === -1) {
      existingOperationOptions.push(operationOption);
    }

    if (!isOptionSet && optionIndex !== -1) {
      existingOperationOptions.splice(optionIndex, 1);
    }
  }
};

export const getRetryPolicy = (settings: Settings): LogicAppsV2.RetryPolicy | undefined => {
  const retryPolicy = settings.retryPolicy?.value;
  if (!retryPolicy) {
    return undefined;
  }

  // If the value came from API defaults (defaultHint is set), treat as unset — omit from definition
  if (settings.retryPolicy?.defaultHint) {
    return undefined;
  }

  const retryPolicyType = retryPolicy.type && retryPolicy.type.toLowerCase();
  switch (retryPolicyType) {
    case Constants.RETRY_POLICY_TYPE.DEFAULT:
      return undefined;

    case Constants.RETRY_POLICY_TYPE.FIXED:
    case Constants.RETRY_POLICY_TYPE.EXPONENTIAL:
      return { ...retryPolicy, type: retryPolicyType };

    case Constants.RETRY_POLICY_TYPE.NONE:
      return { type: Constants.RETRY_POLICY_TYPE.NONE };

    default:
      throw new Error(`Unable to serialize retry policy with type ${retryPolicyType}`);
  }
};

const setRetryPolicy = (inputs: any, nodeSettings: Settings): void => {
  // Retry policy should always be in `inputs.retryPolicy`
  // This should happen after the location swap to avoid moving it to a different location
  const retryPolicy = getRetryPolicy(nodeSettings);
  if (retryPolicy) {
    if (!inputs?.inputs) {
      inputs.inputs = {};
    }
    inputs.inputs.retryPolicy = retryPolicy;
  }
};

const getSplitOn = (
  isTrigger: boolean,
  { splitOn, splitOnConfiguration }: Settings
):
  | {
      splitOn: string;
      splitOnConfiguration?: { correlation?: { clientTrackingId?: string } };
    }
  | undefined => {
  if (!isTrigger || !splitOn?.value?.enabled) {
    return undefined;
  }

  return {
    splitOn: splitOn.value.value as string,
    ...(splitOnConfiguration ? { splitOnConfiguration } : {}),
  };
};

const removeRunAfterTriggerFromOperation = (operation: LogicAppsV2.ActionDefinition, triggerId: string): void => {
  // If the action has a runAfter property pointing to the trigger, remove it
  //   (only for non-agent actions)
  if (operation?.runAfter?.[triggerId] && !equals(operation.type, 'agent')) {
    delete operation?.runAfter[triggerId];
  }
};

/**
 * Gets the node output operations based on the provided root state.
 * @param {RootState} rootState The root state object containing the current designer state.
 * @returns A promise that resolves to the serialized unit test definition.
 */
export const getNodeOutputOperations = (state: RootState) => {
  const outputOperations: {
    operationInfo: Record<string, NodeOperation>;
    outputParameters: Record<string, NodeOutputs>;
  } = {
    operationInfo: state.operations.operationInfo,
    outputParameters: state.operations.outputParameters,
  };
  return outputOperations;
};
