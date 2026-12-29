import constants from '../../../common/constants';
import type { Workflow } from '../../../common/models/workflow';
import { buildConnectionReferencesFromConnectionsParameter } from '../connectors/connectionsParameter';
import { getOperationScriptFileName } from '../customCodeFiles';
import { SCOPE_CHILD_KEYS } from './compareFilters';
import { cloneCompareValue as clone } from './parameterDiff';
import { cleanReferenceExpression } from './referenceExpressions';
import { equals, getRecordEntry, removeIdTag, type ConnectionReference, type LogicAppsV2 } from '@microsoft/logic-apps-shared';
import isEqual from 'lodash.isequal';

const CONTAINER_TYPES = new Set(['scope', 'if', 'foreach', 'until', 'switch', 'agent']);

export type ContainerSegment =
  | { kind: 'actions'; parentId: string }
  | { kind: 'else'; parentId: string }
  | { kind: 'case'; parentId: string; caseKey: string }
  | { kind: 'default'; parentId: string }
  | { kind: 'toolActions'; parentId: string; toolKey: string }
  | { kind: 'mcpTool'; parentId: string };

export interface NodeDefinitionLocation {
  isTrigger: boolean;
  isMcpTool: boolean;
  operation: any;
  container: Record<string, any>;
  segments: ContainerSegment[];
  pathKey: string;
}

export interface RevertPatchResult {
  workflow: Workflow;
  changed: boolean;
  deletedAddedNode?: boolean;
  restoredNode?: boolean;
  restoreScriptContents?: string;
  revertedDraftIds?: string[];
  blockedByIdCollision?: boolean;
  blockedByUntilLimit?: string;
  blockedBySettingReference?: string;
}

type RevertReferenceBlocker = { blockedByUntilLimit: string } | { blockedBySettingReference: string };

const serializePath = (segments: ContainerSegment[]): string =>
  segments
    .map((seg) => {
      switch (seg.kind) {
        case 'actions':
          return `${seg.parentId}:actions`;
        case 'else':
          return `${seg.parentId}:else`;
        case 'case':
          return `${seg.parentId}:case:${seg.caseKey}`;
        case 'default':
          return `${seg.parentId}:default`;
        case 'toolActions':
          return `${seg.parentId}:tool:${seg.toolKey}`;
        case 'mcpTool':
          return `${seg.parentId}:mcpTool`;
        default:
          return '';
      }
    })
    .join('/');

export const isA2ATriggerOperation = (operation: any): boolean =>
  equals(operation?.type ?? '', 'Request') && equals(operation?.kind ?? '', 'Agent');

const isStructuralContainerOperation = (operation: any): boolean => {
  if (!operation || typeof operation !== 'object') {
    return false;
  }
  if (typeof operation.type === 'string' && CONTAINER_TYPES.has(operation.type.toLowerCase())) {
    return true;
  }
  return SCOPE_CHILD_KEYS.some((key) => key in operation);
};

export const findNodeLocationInDefinition = (
  definition: LogicAppsV2.WorkflowDefinition | undefined,
  nodeId: string
): NodeDefinitionLocation | undefined => {
  if (!definition) {
    return undefined;
  }
  const cleanId = removeIdTag(nodeId);
  const triggers = (definition.triggers ?? {}) as Record<string, any>;
  if (Object.prototype.hasOwnProperty.call(triggers, cleanId)) {
    return {
      isTrigger: true,
      isMcpTool: false,
      operation: triggers[cleanId],
      container: triggers,
      segments: [],
      pathKey: 'triggers',
    };
  }

  const search = (actions: Record<string, any> | undefined, segments: ContainerSegment[]): NodeDefinitionLocation | undefined => {
    if (!actions || typeof actions !== 'object') {
      return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(actions, cleanId)) {
      return {
        isTrigger: false,
        isMcpTool: false,
        operation: actions[cleanId],
        container: actions,
        segments,
        pathKey: `root/${serializePath(segments)}`,
      };
    }

    for (const [parentId, action] of Object.entries(actions)) {
      if (!action || typeof action !== 'object') {
        continue;
      }
      if (action.actions) {
        const found = search(action.actions, [...segments, { kind: 'actions', parentId }]);
        if (found) {
          return found;
        }
      }
      if (action.else?.actions) {
        const found = search(action.else.actions, [...segments, { kind: 'else', parentId }]);
        if (found) {
          return found;
        }
      }
      if (action.cases && typeof action.cases === 'object') {
        for (const [caseKey, caseDef] of Object.entries(action.cases as Record<string, any>)) {
          if (caseDef?.actions) {
            const found = search(caseDef.actions, [...segments, { kind: 'case', parentId, caseKey }]);
            if (found) {
              return found;
            }
          }
        }
      }
      if (action.default?.actions) {
        const found = search(action.default.actions, [...segments, { kind: 'default', parentId }]);
        if (found) {
          return found;
        }
      }
      if (action.tools && typeof action.tools === 'object') {
        if (Object.prototype.hasOwnProperty.call(action.tools, cleanId) && !action.tools[cleanId]?.actions) {
          const mcpSegments: ContainerSegment[] = [...segments, { kind: 'mcpTool', parentId }];
          return {
            isTrigger: false,
            isMcpTool: true,
            operation: action.tools[cleanId],
            container: action.tools,
            segments: mcpSegments,
            pathKey: `root/${serializePath(mcpSegments)}`,
          };
        }
        for (const [toolKey, toolDef] of Object.entries(action.tools as Record<string, any>)) {
          if (toolDef?.actions) {
            const found = search(toolDef.actions, [...segments, { kind: 'toolActions', parentId, toolKey }]);
            if (found) {
              return found;
            }
          }
        }
      }
    }
    return undefined;
  };

  return search(definition.actions as Record<string, any> | undefined, []);
};

/**
 * Returns true if `targetId` is reachable by walking `runAfter` predecessors starting from `startId`.
 * Adding a dependency `nodeId -> candidatePredId` would create a cycle iff
 * `candidatePredId === nodeId || hasRunAfterPath(actionsMap, candidatePredId, nodeId)`.
 */
export const hasRunAfterPath = (actionsMap: Record<string, any>, startId: string, targetId: string): boolean => {
  const visited = new Set<string>();
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const curr = queue.shift() as string;
    if (curr === targetId) {
      return true;
    }
    if (visited.has(curr)) {
      continue;
    }
    visited.add(curr);
    const runAfter = actionsMap[curr]?.runAfter;
    if (runAfter && typeof runAfter === 'object') {
      for (const pred of Object.keys(runAfter)) {
        if (!visited.has(pred)) {
          queue.push(pred);
        }
      }
    }
  }
  return false;
};

/**
 * Resolves a baseline `runAfter` map to surviving siblings in `draftSiblings` without introducing cycles.
 * If a baseline predecessor is missing from `draftSiblings`, walks upward through `baselineSiblings`
 * to inherit the nearest surviving ancestors.
 */
export const resolveAcyclicRunAfter = (
  nodeId: string,
  baselineRunAfter: Record<string, string[]> | undefined,
  baselineSiblings: Record<string, any> | undefined,
  draftSiblings: Record<string, any>
): Record<string, string[]> => {
  if (!baselineRunAfter || typeof baselineRunAfter !== 'object') {
    return {};
  }

  const resolved = new Map<string, string[]>();
  const visited = new Set([nodeId]);
  // Visit direct edges before any inherited ones, so explicit statuses take precedence.
  const queue = Object.entries(baselineRunAfter);
  for (const [candidateId, statuses] of queue) {
    if (visited.has(candidateId)) {
      continue;
    }
    visited.add(candidateId);

    if (Object.prototype.hasOwnProperty.call(draftSiblings, candidateId)) {
      if (!hasRunAfterPath(draftSiblings, candidateId, nodeId)) {
        resolved.set(candidateId, clone(statuses));
      }
      continue;
    }

    const upstreamRunAfter = getRecordEntry(baselineSiblings, candidateId)?.runAfter as Record<string, string[]> | undefined;
    if (upstreamRunAfter && typeof upstreamRunAfter === 'object') {
      queue.push(...Object.entries(upstreamRunAfter));
    }
  }

  return Object.fromEntries(resolved);
};

const rewireDependentsOnDelete = (actionsMap: Record<string, any>, deletedId: string): void => {
  const deletedPreds = Object.keys(actionsMap[deletedId]?.runAfter ?? {});
  delete actionsMap[deletedId];

  for (const [sibId, sibOp] of Object.entries(actionsMap)) {
    if (!sibOp?.runAfter || !Object.prototype.hasOwnProperty.call(sibOp.runAfter, deletedId)) {
      continue;
    }
    const successorStatuses = sibOp.runAfter[deletedId];
    delete sibOp.runAfter[deletedId];
    for (const predId of deletedPreds) {
      if (
        predId !== sibId &&
        Object.prototype.hasOwnProperty.call(actionsMap, predId) &&
        !Object.prototype.hasOwnProperty.call(sibOp.runAfter, predId) &&
        !hasRunAfterPath(actionsMap, predId, sibId)
      ) {
        sibOp.runAfter[predId] = clone(successorStatuses);
      }
    }
  }
};

const areSameRunAfterStatuses = (a: string[] | undefined, b: string[] | undefined): boolean => {
  const listA = [...(a ?? [])].sort();
  const listB = [...(b ?? [])].sort();
  if (listA.length !== listB.length) {
    return false;
  }
  return listA.every((status, index) => equals(status, listB[index], true));
};

const rewireBaselineSuccessorsOnRestore = (
  draftSiblings: Record<string, any>,
  baselineSiblings: Record<string, any> | undefined,
  restoredId: string
): void => {
  if (!baselineSiblings) {
    return;
  }
  const restoredRunAfter = (draftSiblings[restoredId]?.runAfter ?? {}) as Record<string, string[]>;
  const baselineRestoredRunAfter = (baselineSiblings[restoredId]?.runAfter ?? {}) as Record<string, string[]>;
  const restoredPreds = Object.keys(restoredRunAfter);
  const wasJoin = Object.keys(baselineRestoredRunAfter).length > 1;

  for (const [sibId, sibOp] of Object.entries(draftSiblings)) {
    if (sibId === restoredId || !sibOp || typeof sibOp !== 'object') {
      continue;
    }
    const baselineSibRunAfter = baselineSiblings[sibId]?.runAfter as Record<string, string[]> | undefined;
    if (!baselineSibRunAfter || !Object.prototype.hasOwnProperty.call(baselineSibRunAfter, restoredId)) {
      continue;
    }
    if (hasRunAfterPath(draftSiblings, restoredId, sibId)) {
      continue;
    }
    const currentRunAfter = (sibOp.runAfter ?? {}) as Record<string, string[]>;
    // Preserve any existing Draft edge to restoredId without overwriting its statuses.
    if (Object.prototype.hasOwnProperty.call(currentRunAfter, restoredId)) {
      continue;
    }
    const successorStatuses = baselineSibRunAfter[restoredId];
    const nextRunAfter: Record<string, string[]> = {
      ...currentRunAfter,
      [restoredId]: clone(successorStatuses),
    };
    for (const inheritedPred of restoredPreds) {
      if (
        Object.prototype.hasOwnProperty.call(baselineSibRunAfter, inheritedPred) ||
        !Object.prototype.hasOwnProperty.call(currentRunAfter, inheritedPred)
      ) {
        continue;
      }
      const currentStatuses = currentRunAfter[inheritedPred];
      // Single-parent deletion keeps the successor's conditions. Join deletion and
      // Run After Revert through missing ancestors can carry upstream conditions instead.
      // JSON cannot distinguish a generated bypass from a manually added identical edge.
      const canInheritUpstreamStatuses = wasJoin || !Object.prototype.hasOwnProperty.call(baselineRestoredRunAfter, inheritedPred);
      if (
        areSameRunAfterStatuses(currentStatuses, successorStatuses) ||
        (canInheritUpstreamStatuses && areSameRunAfterStatuses(currentStatuses, restoredRunAfter[inheritedPred]))
      ) {
        delete nextRunAfter[inheritedPred];
      }
    }
    sibOp.runAfter = nextRunAfter;
  }
};

const CONSUMPTION_CONNECTION_PARAM_REGEX = /^@parameters\('\$connections'\)\['([^']+)'\]/;

const addNonExpressionConnectionKey = (connectionKeys: Set<string>, value: unknown): void => {
  if (typeof value === 'string' && value.length > 0 && !value.startsWith('@')) {
    connectionKeys.add(value);
  }
};

const extractOperationConnectionKeys = (operation: any, connectionKeys: Set<string>): void => {
  const inputs = operation?.inputs;
  if (!inputs || typeof inputs !== 'object') {
    return;
  }

  // OpenAPI / Managed API / Consumption / HybridTrigger host connection formats
  const hostConnection = inputs.host?.connection;
  if (typeof hostConnection === 'string') {
    addNonExpressionConnectionKey(connectionKeys, hostConnection);
  } else if (hostConnection && typeof hostConnection === 'object') {
    addNonExpressionConnectionKey(connectionKeys, hostConnection.referenceName);
    if (typeof hostConnection.name === 'string') {
      const match = CONSUMPTION_CONNECTION_PARAM_REGEX.exec(hostConnection.name);
      if (match?.[1]) {
        connectionKeys.add(match[1]);
      } else {
        addNonExpressionConnectionKey(connectionKeys, hostConnection.name);
      }
    }
  }
  addNonExpressionConnectionKey(connectionKeys, inputs.host?.connectionReferenceName);

  // ServiceProvider, Function, ApiManagement, Managed MCP, and Agent modelConfigurations
  addNonExpressionConnectionKey(connectionKeys, inputs.serviceProviderConfiguration?.connectionName);
  addNonExpressionConnectionKey(connectionKeys, inputs.function?.connectionName);
  addNonExpressionConnectionKey(connectionKeys, inputs.apiManagement?.connection);
  addNonExpressionConnectionKey(connectionKeys, inputs.connectionReference?.connectionName);

  if (inputs.modelConfigurations && typeof inputs.modelConfigurations === 'object') {
    for (const modelConfig of Object.values(inputs.modelConfigurations as Record<string, any>)) {
      addNonExpressionConnectionKey(connectionKeys, modelConfig?.referenceName);
    }
  }
};

const collectReferencedAssets = (operation: any, connectionKeys: Set<string>, staticResultKeys: Set<string>): void => {
  if (!operation || typeof operation !== 'object') {
    return;
  }
  extractOperationConnectionKeys(operation, connectionKeys);

  const staticResultName = operation?.runtimeConfiguration?.staticResult?.name;
  if (typeof staticResultName === 'string' && staticResultName) {
    staticResultKeys.add(staticResultName);
  }

  const walkMap = (map: Record<string, any> | undefined) => {
    if (map && typeof map === 'object') {
      for (const child of Object.values(map)) {
        collectReferencedAssets(child, connectionKeys, staticResultKeys);
      }
    }
  };

  walkMap(operation.actions);
  walkMap(operation.else?.actions);
  if (operation.cases && typeof operation.cases === 'object') {
    for (const caseDef of Object.values(operation.cases as Record<string, any>)) {
      walkMap(caseDef?.actions);
    }
  }
  walkMap(operation.default?.actions);
  if (operation.tools && typeof operation.tools === 'object') {
    for (const toolDef of Object.values(operation.tools as Record<string, any>)) {
      collectReferencedAssets(toolDef, connectionKeys, staticResultKeys);
    }
  }
  if (operation.channels && typeof operation.channels === 'object') {
    if (operation.channels.in && typeof operation.channels.in === 'object') {
      for (const channelDef of Object.values(operation.channels.in as Record<string, any>)) {
        collectReferencedAssets(channelDef?.trigger, connectionKeys, staticResultKeys);
      }
    }
    if (operation.channels.out && typeof operation.channels.out === 'object') {
      for (const channelDef of Object.values(operation.channels.out as Record<string, any>)) {
        collectReferencedAssets(channelDef?.action, connectionKeys, staticResultKeys);
      }
    }
  }
};

const walkOperationChildren = (
  operation: any,
  ids: Set<string>,
  excludeSubtreeId?: string,
  visit?: (operation: any, id: string) => void
): void => {
  if (!operation || typeof operation !== 'object') {
    return;
  }
  const walkActions = (actionsMap: Record<string, any> | undefined) => {
    if (!actionsMap || typeof actionsMap !== 'object') {
      return;
    }
    for (const [id, op] of Object.entries(actionsMap)) {
      if (id === excludeSubtreeId) {
        continue;
      }
      ids.add(id);
      visit?.(op, id);
      walkOperationChildren(op, ids, excludeSubtreeId, visit);
    }
  };
  walkActions(operation.actions);
  walkActions(operation.else?.actions);
  if (operation.cases && typeof operation.cases === 'object') {
    for (const caseDef of Object.values(operation.cases as Record<string, any>)) {
      walkActions(caseDef?.actions);
    }
  }
  walkActions(operation.default?.actions);
  if (operation.tools && typeof operation.tools === 'object') {
    for (const [toolId, toolDef] of Object.entries(operation.tools as Record<string, any>)) {
      if (toolId === excludeSubtreeId) {
        continue;
      }
      ids.add(toolId);
      visit?.(toolDef, toolId);
      walkActions(toolDef?.actions);
    }
  }
};

export const collectDefinitionScriptFiles = (definition: LogicAppsV2.WorkflowDefinition): Map<string, string> => {
  const files = new Map<string, string>();
  walkOperationChildren({ actions: definition.actions }, new Set(), undefined, (operation, id) => {
    const fileName = getOperationScriptFileName(operation);
    if (fileName !== undefined) {
      files.set(fileName, id);
    }
  });
  return files;
};

export const collectWorkflowParameterNames = (workflow: Workflow): Set<string> =>
  new Set(
    [...Object.keys(workflow.parameters ?? {}), ...Object.keys(workflow.definition.parameters ?? {})].map((name) => name.toLowerCase())
  );

const reconcileOperationReferences = (
  before: LogicAppsV2.WorkflowDefinition,
  after: LogicAppsV2.WorkflowDefinition,
  missingBaselineParameters: ReadonlySet<string>
): RevertReferenceBlocker | undefined => {
  const liveIds = collectDefinitionNodeIds(after);
  const removedIds = collectDefinitionNodeIds(before);
  for (const id of liveIds) {
    removedIds.delete(id);
  }
  const collectVariables = (definition: LogicAppsV2.WorkflowDefinition): Set<string> => {
    const names = new Set<string>();
    walkOperationChildren({ actions: definition.actions }, new Set(), undefined, (operation) => {
      if (equals(operation?.type, 'InitializeVariable') && Array.isArray(operation.inputs?.variables)) {
        for (const variable of operation.inputs.variables) {
          if (typeof variable?.name === 'string') {
            names.add(variable.name.toLowerCase());
          }
        }
      }
    });
    return names;
  };
  const liveVariables = collectVariables(after);
  const removedVariables = collectVariables(before);
  for (const name of liveVariables) {
    removedVariables.delete(name);
  }

  const cleanValue = (value: unknown, previous: unknown): unknown => {
    const checkNewReferences = value !== previous;
    if (!checkNewReferences && !removedIds.size && !removedVariables.size) {
      return value;
    }
    if (typeof value === 'string') {
      return cleanReferenceExpression(value, (kind, name) => {
        switch (kind) {
          case 'parameter':
            return checkNewReferences && missingBaselineParameters.has(name);
          case 'variable':
            return removedVariables.has(name) || (checkNewReferences && !liveVariables.has(name));
          case 'operation':
            return removedIds.has(name) || (checkNewReferences && !liveIds.has(name));
        }
      });
    }
    if (value && typeof value === 'object') {
      let changed = false;
      const cleanChild = (child: unknown, previousChild: unknown) => {
        const cleaned = cleanValue(child, previousChild);
        changed ||= !Object.is(child, cleaned);
        return cleaned;
      };
      const cleaned = Array.isArray(value)
        ? value.map((entry, index) => cleanChild(entry, Array.isArray(previous) ? previous[index] : undefined))
        : Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [
              key,
              cleanChild(
                entry,
                previous && typeof previous === 'object' ? getRecordEntry(previous as Record<string, unknown>, key) : undefined
              ),
            ])
          );
      return changed ? cleaned : value;
    }
    return value;
  };
  const previousOperations = new Map<string, object>(Object.entries(before.triggers ?? {}));
  walkOperationChildren({ actions: before.actions }, new Set(), undefined, (operation, id) => previousOperations.set(id, operation));
  const getRequestOptions = (runtimeConfiguration: unknown): unknown =>
    runtimeConfiguration && typeof runtimeConfiguration === 'object' && 'requestOptions' in runtimeConfiguration
      ? runtimeConfiguration.requestOptions
      : undefined;
  let blockedLoopId: string | undefined;
  let blockedSettingId: string | undefined;
  const cleanOperation = (operation: object | undefined, id: string) => {
    if (!operation) {
      return;
    }
    const fields = operation as Record<string, unknown>;
    const previousFields = previousOperations.get(id) as Record<string, unknown> | undefined;
    for (const key of ['inputs', 'expression', 'foreach', 'splitOn', 'conditions', 'trackedProperties', 'channels']) {
      if (key in fields) {
        fields[key] = cleanValue(fields[key], getRecordEntry(previousFields, key));
      }
    }
    const requestOptions = getRequestOptions(fields.runtimeConfiguration);
    const previousRequestOptions = getRequestOptions(previousFields?.runtimeConfiguration);
    const previousSplitOnConfiguration = previousFields?.splitOn ? previousFields.splitOnConfiguration : undefined;
    if (
      cleanValue(fields.correlation, previousFields?.correlation) !== fields.correlation ||
      (fields.splitOn && cleanValue(fields.splitOnConfiguration, previousSplitOnConfiguration) !== fields.splitOnConfiguration) ||
      cleanValue(requestOptions, previousRequestOptions) !== requestOptions
    ) {
      blockedSettingId ??= id;
    }
    if (fields.limit && typeof fields.limit === 'object') {
      const limit = fields.limit as LogicAppsV2.Limit;
      const previousLimit = previousFields?.limit as LogicAppsV2.Limit | undefined;
      const dropCount = cleanValue(limit.count, previousLimit?.count) !== limit.count;
      const dropTimeout = cleanValue(limit.timeout, previousLimit?.timeout) !== limit.timeout;
      // Unlike text inputs, a partially cleaned limit need not be a valid count or duration.
      if (dropCount) {
        delete limit.count;
      }
      if (dropTimeout) {
        delete limit.timeout;
      }
      if (
        (dropCount || dropTimeout) &&
        !limit.count &&
        !limit.timeout &&
        typeof fields.type === 'string' &&
        equals(fields.type, constants.SERIALIZED_TYPE.UNTIL)
      ) {
        blockedLoopId ??= id;
      }
    }
  };
  for (const [id, trigger] of Object.entries(after.triggers ?? {})) {
    cleanOperation(trigger, id);
  }
  walkOperationChildren({ actions: after.actions }, new Set(), undefined, cleanOperation);
  if (after.outputs) {
    for (const [name, output] of Object.entries(after.outputs)) {
      if (!Object.is(output?.value, cleanValue(output?.value, output?.value))) {
        // An empty string or a partially cleaned value may violate the declared output type.
        delete after.outputs[name];
      }
    }
  }
  if (blockedLoopId !== undefined) {
    return { blockedByUntilLimit: blockedLoopId };
  }
  return blockedSettingId === undefined ? undefined : { blockedBySettingReference: blockedSettingId };
};

export const collectDefinitionNodeIds = (definition: LogicAppsV2.WorkflowDefinition, excludeSubtreeId?: string): Set<string> => {
  const ids = new Set<string>();
  const triggers = definition?.triggers as Record<string, any> | undefined;
  if (triggers && typeof triggers === 'object') {
    for (const triggerId of Object.keys(triggers)) {
      if (triggerId !== excludeSubtreeId) {
        ids.add(triggerId);
      }
    }
  }
  walkOperationChildren({ actions: definition?.actions }, ids, excludeSubtreeId);
  return ids;
};

const hasDuplicateOperationNames = (definition: LogicAppsV2.WorkflowDefinition): boolean => {
  const lowercase = new Set<string>();
  const uppercase = new Set<string>();
  let duplicate = false;
  const checkName = (id: string) => {
    const lower = id.toLowerCase();
    const upper = id.toUpperCase();
    // Match the editor's case-insensitive equals, which accepts either normalization.
    duplicate ||= lowercase.has(lower) || uppercase.has(upper);
    lowercase.add(lower);
    uppercase.add(upper);
  };
  Object.keys(definition.triggers ?? {}).forEach(checkName);
  walkOperationChildren({ actions: definition.actions }, new Set(), undefined, (_, id) => checkName(id));
  return duplicate;
};

const collectOperationSubtreeIds = (operation: any, rootId: string): string[] => {
  const ids = new Set<string>([rootId]);
  walkOperationChildren(operation, ids);
  return Array.from(ids);
};

/**
 * Policy when restoring a removed or replaced baseline container:
 * prune any baseline descendants that still exist elsewhere in Draft (e.g. moved out of
 * the deleted scope) so restoring the scope never introduces duplicate globally-keyed
 * action IDs in BJSDeserializer, while rewiring remaining restored siblings around them.
 */
const pruneLiveDraftDescendants = (operation: any, liveDraftIds: Set<string>): void => {
  if (!operation || typeof operation !== 'object' || liveDraftIds.size === 0) {
    return;
  }

  const pruneActionsMap = (actionsMap: Record<string, any> | undefined) => {
    if (!actionsMap || typeof actionsMap !== 'object') {
      return;
    }
    for (const childId of Object.keys(actionsMap)) {
      if (liveDraftIds.has(childId)) {
        rewireDependentsOnDelete(actionsMap, childId);
      } else {
        pruneLiveDraftDescendants(actionsMap[childId], liveDraftIds);
      }
    }
  };

  pruneActionsMap(operation.actions);
  pruneActionsMap(operation.else?.actions);
  if (operation.cases && typeof operation.cases === 'object') {
    for (const caseDef of Object.values(operation.cases as Record<string, any>)) {
      pruneActionsMap(caseDef?.actions);
    }
  }
  pruneActionsMap(operation.default?.actions);
  if (operation.tools && typeof operation.tools === 'object') {
    for (const toolId of Object.keys(operation.tools)) {
      if (liveDraftIds.has(toolId)) {
        delete operation.tools[toolId];
      } else {
        pruneActionsMap(operation.tools[toolId]?.actions);
      }
    }
  }
};

const getBaselineConnectionRefsMap = (baselineWorkflow: Workflow): Record<string, ConnectionReference> => ({
  ...(baselineWorkflow.connectionReferences ?? {}),
  ...(Object.keys(baselineWorkflow.connectionReferences ?? {}).length === 0
    ? buildConnectionReferencesFromConnectionsParameter(baselineWorkflow.parameters?.['$connections']?.value)
    : {}),
});

const restoreReferencedAssets = (draftWorkflow: Workflow, baselineWorkflow: Workflow, operation: any): void => {
  const connectionKeys = new Set<string>();
  const staticResultKeys = new Set<string>();
  collectReferencedAssets(operation, connectionKeys, staticResultKeys);

  if (connectionKeys.size > 0) {
    const baselineRefs = getBaselineConnectionRefsMap(baselineWorkflow);
    const baselineConnectionsParam = baselineWorkflow.parameters?.['$connections']?.value as Record<string, any> | undefined;
    for (const key of connectionKeys) {
      if (baselineRefs[key] && !draftWorkflow.connectionReferences?.[key]) {
        draftWorkflow.connectionReferences = {
          ...(draftWorkflow.connectionReferences ?? {}),
          [key]: clone(baselineRefs[key]),
        };
      }
      if (
        baselineConnectionsParam?.[key] &&
        !(draftWorkflow.parameters?.['$connections']?.value as Record<string, any> | undefined)?.[key]
      ) {
        const existingParam = draftWorkflow.parameters?.['$connections'] ?? {
          type: baselineWorkflow.parameters?.['$connections']?.type ?? 'Object',
          value: {},
        };
        draftWorkflow.parameters = {
          ...(draftWorkflow.parameters ?? {}),
          $connections: {
            ...existingParam,
            value: {
              ...((existingParam.value as Record<string, any>) ?? {}),
              [key]: clone(baselineConnectionsParam[key]),
            },
          },
        };
      }
    }
  }

  if (staticResultKeys.size > 0) {
    const baselineStaticResults = (baselineWorkflow.definition as any)?.staticResults as Record<string, any> | undefined;
    if (baselineStaticResults) {
      for (const key of staticResultKeys) {
        if (baselineStaticResults[key]) {
          (draftWorkflow.definition as any).staticResults = {
            ...((draftWorkflow.definition as any).staticResults ?? {}),
            [key]: clone(baselineStaticResults[key]),
          };
        }
      }
    }
  }
};

const stripScopeChildren = (operation: any): any => {
  if (!operation || typeof operation !== 'object') {
    return operation;
  }
  const stripped = { ...operation };
  for (const key of SCOPE_CHILD_KEYS) {
    delete stripped[key];
  }
  return stripped;
};

const collectDefinitionStaticResultKeys = (definition: any): Set<string> => {
  const connectionKeys = new Set<string>();
  const staticResultKeys = new Set<string>();
  for (const trigger of Object.values(definition?.triggers ?? {})) {
    collectReferencedAssets(trigger, connectionKeys, staticResultKeys);
  }
  for (const action of Object.values(definition?.actions ?? {})) {
    collectReferencedAssets(action, connectionKeys, staticResultKeys);
  }
  return staticResultKeys;
};

const pruneUnreferencedStaticResults = (draftWorkflow: Workflow, removedOperation: any): void => {
  const staticResults = (draftWorkflow.definition as any)?.staticResults as Record<string, any> | undefined;
  if (!staticResults) {
    return;
  }
  const candidateKeys = new Set<string>();
  collectReferencedAssets(removedOperation, new Set<string>(), candidateKeys);
  if (candidateKeys.size === 0) {
    return;
  }
  const stillReferenced = collectDefinitionStaticResultKeys(draftWorkflow.definition);
  for (const key of candidateKeys) {
    if (!stillReferenced.has(key)) {
      delete staticResults[key];
    }
  }
};

const createEmptyContainerShell = (baselineContainerOp: any): any => {
  const shell = clone(baselineContainerOp);
  if ('actions' in shell) {
    shell.actions = {};
  }
  if ('else' in shell) {
    delete shell.else;
  }
  if ('cases' in shell) {
    shell.cases = {};
  }
  if ('default' in shell) {
    delete shell.default;
  }
  if ('tools' in shell) {
    shell.tools = {};
  }
  return shell;
};

const ensureContainerInDraft = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  segments: ContainerSegment[]
): Record<string, any> | undefined => {
  if (!draftWorkflow.definition.actions || typeof draftWorkflow.definition.actions !== 'object') {
    draftWorkflow.definition.actions = {};
  }
  let currentDraftMap = draftWorkflow.definition.actions as Record<string, any>;
  let currentBaselineMap = (baselineWorkflow.definition.actions ?? {}) as Record<string, any>;

  for (const seg of segments) {
    const baselineParent = currentBaselineMap[seg.parentId];
    if (!baselineParent || typeof baselineParent !== 'object') {
      return undefined;
    }

    let draftParent: any;
    if (Object.prototype.hasOwnProperty.call(currentDraftMap, seg.parentId)) {
      draftParent = currentDraftMap[seg.parentId];
    } else {
      const existingLoc = findNodeLocationInDefinition(draftWorkflow.definition, seg.parentId);
      if (existingLoc) {
        if (existingLoc.isTrigger || existingLoc.isMcpTool || !equals(existingLoc.operation?.type ?? '', baselineParent.type ?? '')) {
          return undefined;
        }
        // Reuse the moved ancestor container in place so restoring a child never introduces duplicate IDs.
        draftParent = existingLoc.operation;
      } else {
        const shell = createEmptyContainerShell(baselineParent);
        shell.runAfter = resolveAcyclicRunAfter(seg.parentId, baselineParent.runAfter, currentBaselineMap, currentDraftMap);
        currentDraftMap[seg.parentId] = shell;
        rewireBaselineSuccessorsOnRestore(currentDraftMap, currentBaselineMap, seg.parentId);
        restoreReferencedAssets(draftWorkflow, baselineWorkflow, shell);
        draftParent = shell;
      }
    }

    if (!draftParent || typeof draftParent !== 'object' || !equals(draftParent.type ?? '', baselineParent.type ?? '')) {
      return undefined;
    }

    switch (seg.kind) {
      case 'actions': {
        if (!draftParent.actions || typeof draftParent.actions !== 'object') {
          draftParent.actions = {};
        }
        currentDraftMap = draftParent.actions;
        currentBaselineMap = baselineParent.actions ?? {};
        break;
      }
      case 'else': {
        if (!draftParent.else || typeof draftParent.else !== 'object') {
          draftParent.else = { actions: {} };
        }
        if (!draftParent.else.actions || typeof draftParent.else.actions !== 'object') {
          draftParent.else.actions = {};
        }
        currentDraftMap = draftParent.else.actions;
        currentBaselineMap = baselineParent.else?.actions ?? {};
        break;
      }
      case 'case': {
        if (!draftParent.cases || typeof draftParent.cases !== 'object') {
          draftParent.cases = {};
        }
        if (!draftParent.cases[seg.caseKey]) {
          const baselineCase = baselineParent.cases?.[seg.caseKey];
          draftParent.cases[seg.caseKey] = {
            ...(baselineCase ? clone(baselineCase) : {}),
            actions: {},
          };
        }
        if (!draftParent.cases[seg.caseKey].actions) {
          draftParent.cases[seg.caseKey].actions = {};
        }
        currentDraftMap = draftParent.cases[seg.caseKey].actions;
        currentBaselineMap = baselineParent.cases?.[seg.caseKey]?.actions ?? {};
        break;
      }
      case 'default': {
        if (!draftParent.default || typeof draftParent.default !== 'object') {
          draftParent.default = { actions: {} };
        }
        if (!draftParent.default.actions || typeof draftParent.default.actions !== 'object') {
          draftParent.default.actions = {};
        }
        currentDraftMap = draftParent.default.actions;
        currentBaselineMap = baselineParent.default?.actions ?? {};
        break;
      }
      case 'toolActions': {
        if (!draftParent.tools || typeof draftParent.tools !== 'object') {
          draftParent.tools = {};
        }
        if (!draftParent.tools[seg.toolKey]) {
          if (findNodeLocationInDefinition(draftWorkflow.definition, seg.toolKey)) {
            return undefined;
          }
          const baselineTool = baselineParent.tools?.[seg.toolKey];
          draftParent.tools[seg.toolKey] = {
            ...(baselineTool ? clone(baselineTool) : {}),
            actions: {},
          };
        }
        if (!draftParent.tools[seg.toolKey].actions) {
          draftParent.tools[seg.toolKey].actions = {};
        }
        currentDraftMap = draftParent.tools[seg.toolKey].actions;
        currentBaselineMap = baselineParent.tools?.[seg.toolKey]?.actions ?? {};
        break;
      }
      case 'mcpTool': {
        if (!draftParent.tools || typeof draftParent.tools !== 'object') {
          draftParent.tools = {};
        }
        return draftParent.tools;
      }
      default:
        return undefined;
    }
  }

  return currentDraftMap;
};

const syncWorkflowKindForTrigger = (nextDraft: Workflow, baselineWorkflow: Workflow, targetTrigger: any): void => {
  const targetIsA2A = isA2ATriggerOperation(targetTrigger);
  const currentIsA2A = equals(nextDraft.kind ?? '', 'Agent');
  if (targetIsA2A && !currentIsA2A) {
    nextDraft.kind = 'Agent';
  } else if (!targetIsA2A && currentIsA2A) {
    nextDraft.kind = baselineWorkflow.kind && !equals(baselineWorkflow.kind, 'Agent') ? baselineWorkflow.kind : 'Stateful';
  }
};

/**
 * Pure JSON patch that reverts a single node (added, modified, or removed trigger/action/scope/MCP tool)
 * in `draftWorkflow` back to its state in `baselineWorkflow`.
 */
const patchWorkflowRevertNodeDefinition = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeIdOverride?: string
): RevertPatchResult => {
  const nextDraft = clone(draftWorkflow);
  const baselineId = removeIdTag(nodeId);
  const draftId = removeIdTag(draftNodeIdOverride ?? nodeId);

  const draftLoc = findNodeLocationInDefinition(nextDraft.definition, draftId);
  const baselineLoc = findNodeLocationInDefinition(baselineWorkflow.definition, baselineId);

  // Case 1: Added node (exists in draft, not in baseline) -> remove & rewire dependents.
  if (draftLoc && !baselineLoc) {
    const revertedDraftIds = collectOperationSubtreeIds(draftLoc.operation, draftId);
    if (draftLoc.isTrigger || draftLoc.isMcpTool) {
      delete draftLoc.container[draftId];
    } else {
      rewireDependentsOnDelete(draftLoc.container, draftId);
    }
    pruneUnreferencedStaticResults(nextDraft, draftLoc.operation);
    return { workflow: nextDraft, changed: true, deletedAddedNode: true, revertedDraftIds };
  }

  // Case 2: Removed node (exists in baseline, not in draft) -> restore into target container.
  if (!draftLoc && baselineLoc) {
    if (baselineLoc.isTrigger) {
      const restoredTrigger = clone(baselineLoc.operation);
      nextDraft.definition.triggers = { [baselineId]: restoredTrigger };
      restoreReferencedAssets(nextDraft, baselineWorkflow, restoredTrigger);
      syncWorkflowKindForTrigger(nextDraft, baselineWorkflow, restoredTrigger);
      return { workflow: nextDraft, changed: true, restoredNode: true, revertedDraftIds: [baselineId] };
    }

    const targetContainer = ensureContainerInDraft(nextDraft, baselineWorkflow, baselineLoc.segments);
    if (!targetContainer) {
      return { workflow: draftWorkflow, changed: false };
    }

    const restoredOp = clone(baselineLoc.operation);
    if (isStructuralContainerOperation(restoredOp)) {
      pruneLiveDraftDescendants(restoredOp, collectDefinitionNodeIds(nextDraft.definition));
    }
    if (!baselineLoc.isMcpTool) {
      restoredOp.runAfter = resolveAcyclicRunAfter(baselineId, baselineLoc.operation?.runAfter, baselineLoc.container, targetContainer);
    }
    targetContainer[baselineId] = restoredOp;
    if (!baselineLoc.isMcpTool) {
      rewireBaselineSuccessorsOnRestore(targetContainer, baselineLoc.container, baselineId);
    }
    restoreReferencedAssets(nextDraft, baselineWorkflow, restoredOp);
    return { workflow: nextDraft, changed: true, restoredNode: true, revertedDraftIds: [baselineId] };
  }

  // Case 3: Modified node (exists in both draft and baseline).
  if (draftLoc && baselineLoc) {
    if (baselineLoc.isTrigger) {
      const revertedDraftIds = Array.from(new Set([...collectOperationSubtreeIds(draftLoc.operation, draftId), baselineId]));
      const restoredTrigger = clone(baselineLoc.operation);
      if (!draftLoc.isTrigger) {
        rewireDependentsOnDelete(draftLoc.container, draftId);
      }
      nextDraft.definition.triggers = { [baselineId]: restoredTrigger };
      restoreReferencedAssets(nextDraft, baselineWorkflow, restoredTrigger);
      pruneUnreferencedStaticResults(nextDraft, draftLoc.operation);
      syncWorkflowKindForTrigger(nextDraft, baselineWorkflow, restoredTrigger);
      return { workflow: nextDraft, changed: true, revertedDraftIds };
    }

    const currentIsContainer = isStructuralContainerOperation(draftLoc.operation);
    const baselineIsContainer = isStructuralContainerOperation(baselineLoc.operation);
    const isSameContainerType =
      currentIsContainer && baselineIsContainer && equals(draftLoc.operation?.type ?? '', baselineLoc.operation?.type ?? '');
    const revertedDraftIds = isSameContainerType
      ? Array.from(new Set([draftId, baselineId]))
      : Array.from(new Set([...collectOperationSubtreeIds(draftLoc.operation, draftId), baselineId]));

    const nextOp = clone(baselineLoc.operation);
    if (isSameContainerType) {
      for (const key of SCOPE_CHILD_KEYS) {
        if (key in draftLoc.operation) {
          nextOp[key] = clone(draftLoc.operation[key]);
        } else {
          delete nextOp[key];
        }
      }
    }

    const isMoved = draftLoc.pathKey !== baselineLoc.pathKey || draftId !== baselineId;
    let targetContainer = draftLoc.container;
    if (isMoved) {
      // Remove from current location first, then restore into baseline location.
      if (draftLoc.isTrigger || draftLoc.isMcpTool) {
        delete draftLoc.container[draftId];
      } else {
        rewireDependentsOnDelete(draftLoc.container, draftId);
      }
      const restoredContainer = ensureContainerInDraft(nextDraft, baselineWorkflow, baselineLoc.segments);
      if (!restoredContainer) {
        return { workflow: draftWorkflow, changed: false };
      }
      targetContainer = restoredContainer;
    }

    const remainingIds = collectDefinitionNodeIds(nextDraft.definition, isMoved ? undefined : draftId);
    // Restoring an ancestor shell can reuse an ID from the children we are about to put back.
    if (
      remainingIds.has(baselineId) ||
      (isSameContainerType && collectOperationSubtreeIds(nextOp, baselineId).some((id) => remainingIds.has(id)))
    ) {
      return { workflow: draftWorkflow, changed: false, blockedByIdCollision: true };
    }
    if (baselineIsContainer && !isSameContainerType) {
      pruneLiveDraftDescendants(nextOp, remainingIds);
    }
    if (!baselineLoc.isMcpTool) {
      nextOp.runAfter = resolveAcyclicRunAfter(baselineId, baselineLoc.operation?.runAfter, baselineLoc.container, targetContainer);
    }
    targetContainer[baselineId] = nextOp;
    if (isMoved && !baselineLoc.isMcpTool) {
      rewireBaselineSuccessorsOnRestore(targetContainer, baselineLoc.container, baselineId);
    }

    restoreReferencedAssets(nextDraft, baselineWorkflow, isSameContainerType ? stripScopeChildren(nextOp) : nextOp);
    pruneUnreferencedStaticResults(nextDraft, isSameContainerType ? stripScopeChildren(draftLoc.operation) : draftLoc.operation);
    return { workflow: nextDraft, changed: true, revertedDraftIds };
  }

  return { workflow: draftWorkflow, changed: false };
};

export const patchWorkflowRevertNode = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeIdOverride?: string
): RevertPatchResult => {
  const result = patchWorkflowRevertNodeDefinition(draftWorkflow, baselineWorkflow, nodeId, draftNodeIdOverride);
  if (!result.changed) {
    return result;
  }
  if (!result.deletedAddedNode && hasDuplicateOperationNames(result.workflow.definition)) {
    return { workflow: draftWorkflow, changed: false, blockedByIdCollision: true };
  }
  const blocker = reconcileRevertedWorkflowReferences(draftWorkflow, result.workflow, baselineWorkflow);
  if (blocker) {
    return { workflow: draftWorkflow, changed: false, ...blocker };
  }
  const baseline = findNodeLocationInDefinition(baselineWorkflow.definition, removeIdTag(nodeId))?.operation;
  const draft = findNodeLocationInDefinition(draftWorkflow.definition, removeIdTag(draftNodeIdOverride ?? nodeId))?.operation;
  const fileName = getOperationScriptFileName(baseline);
  // A file reference change must not overwrite edits already staged for the destination file.
  return fileName && fileName === getOperationScriptFileName(draft) ? { ...result, restoreScriptContents: fileName } : result;
};

const reconcileRevertedWorkflowReferences = (draft: Workflow, next: Workflow, baseline: Workflow): RevertReferenceBlocker | undefined => {
  const missingBaselineParameters = collectWorkflowParameterNames(baseline);
  for (const name of collectWorkflowParameterNames(next)) {
    missingBaselineParameters.delete(name);
  }
  return reconcileOperationReferences(draft.definition, next.definition, missingBaselineParameters);
};

export const patchWorkflowRevertVariables = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeId: string
): RevertPatchResult => {
  const baseline = findNodeLocationInDefinition(baselineWorkflow.definition, nodeId)?.operation;
  const nextDraft = clone(draftWorkflow);
  const draft = findNodeLocationInDefinition(nextDraft.definition, draftNodeId)?.operation;
  if (
    !equals(draft?.type, constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE) ||
    !equals(baseline?.type, constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE) ||
    !Array.isArray(baseline.inputs?.variables) ||
    isEqual(draft.inputs?.variables, baseline.inputs.variables)
  ) {
    return { workflow: draftWorkflow, changed: false };
  }
  draft.inputs = { ...draft.inputs, variables: clone(baseline.inputs.variables) };
  const blocker = reconcileRevertedWorkflowReferences(draftWorkflow, nextDraft, baselineWorkflow);
  if (blocker) {
    return { workflow: draftWorkflow, changed: false, ...blocker };
  }
  return { workflow: nextDraft, changed: true, revertedDraftIds: [draftNodeId] };
};

export const patchWorkflowRevertCodeFile = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeId: string
): RevertPatchResult => {
  const baseline = findNodeLocationInDefinition(baselineWorkflow.definition, nodeId)?.operation;
  const fileName = getOperationScriptFileName(baseline);
  const nextDraft = clone(draftWorkflow);
  const draft = findNodeLocationInDefinition(nextDraft.definition, draftNodeId)?.operation;
  if (!fileName || !draft || !equals(draft.type, baseline.type)) {
    return { workflow: draftWorkflow, changed: false };
  }
  if (getOperationScriptFileName(draft) === fileName) {
    return { workflow: draftWorkflow, changed: false, restoreScriptContents: fileName };
  }
  draft.inputs ??= {};
  draft.inputs[constants.DEFAULT_CUSTOM_CODE_INPUT] = fileName;
  return { workflow: nextDraft, changed: true };
};

/**
 * Pure JSON patch that reverts only a modified action's `runAfter` map to baseline,
 * resolved to surviving non-cyclic siblings in the action's current container.
 */
export const patchWorkflowRevertRunAfter = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeIdOverride?: string
): RevertPatchResult => {
  const nextDraft = clone(draftWorkflow);
  const baselineId = removeIdTag(nodeId);
  const draftId = removeIdTag(draftNodeIdOverride ?? nodeId);

  const draftLoc = findNodeLocationInDefinition(nextDraft.definition, draftId);
  const baselineLoc = findNodeLocationInDefinition(baselineWorkflow.definition, baselineId);
  if (!draftLoc || !baselineLoc || draftLoc.isTrigger || baselineLoc.isTrigger || draftLoc.isMcpTool || baselineLoc.isMcpTool) {
    return { workflow: draftWorkflow, changed: false };
  }

  draftLoc.operation.runAfter = resolveAcyclicRunAfter(draftId, baselineLoc.operation?.runAfter, baselineLoc.container, draftLoc.container);
  return { workflow: nextDraft, changed: true };
};
