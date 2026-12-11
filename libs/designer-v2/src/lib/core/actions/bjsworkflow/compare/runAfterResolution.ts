import constants from '../../../../common/constants';
import { isA2AWorkflow } from '../../../state/workflow/helper';
import type { RootState } from '../../../store';
import { equals, getRecordEntry, removeIdTag, type LogicAppsV2 } from '@microsoft/logic-apps-shared';

export interface FoundOperationLocation {
  operation: LogicAppsV2.OperationDefinition;
  isTrigger: boolean;
  siblingActions?: Record<string, LogicAppsV2.ActionDefinition>;
}

const searchActionsRecursive = (
  actions: Record<string, LogicAppsV2.ActionDefinition> | undefined,
  targetId: string
): FoundOperationLocation | undefined => {
  if (!actions) {
    return undefined;
  }

  for (const [id, action] of Object.entries(actions)) {
    if (id === targetId) {
      return { operation: action, isTrigger: false, siblingActions: actions };
    }

    const scopeAction = action as LogicAppsV2.ScopeAction & {
      else?: { actions?: Record<string, LogicAppsV2.ActionDefinition> };
      cases?: Record<string, { actions?: Record<string, LogicAppsV2.ActionDefinition> }>;
      default?: { actions?: Record<string, LogicAppsV2.ActionDefinition> };
      tools?: Record<string, { actions?: Record<string, LogicAppsV2.ActionDefinition> }>;
    };

    const inActions = searchActionsRecursive(scopeAction.actions, targetId);
    if (inActions) {
      return inActions;
    }

    const inElse = searchActionsRecursive(scopeAction.else?.actions, targetId);
    if (inElse) {
      return inElse;
    }

    if (scopeAction.cases) {
      for (const caseDef of Object.values(scopeAction.cases)) {
        const inCase = searchActionsRecursive(caseDef?.actions, targetId);
        if (inCase) {
          return inCase;
        }
      }
    }

    const inDefault = searchActionsRecursive(scopeAction.default?.actions, targetId);
    if (inDefault) {
      return inDefault;
    }

    if (scopeAction.tools) {
      for (const toolDef of Object.values(scopeAction.tools)) {
        const inTool = searchActionsRecursive(toolDef?.actions, targetId);
        if (inTool) {
          return inTool;
        }
      }
    }
  }

  return undefined;
};

export const findOperationInDefinition = (
  definition: LogicAppsV2.WorkflowDefinition | undefined,
  nodeId: string
): FoundOperationLocation | undefined => {
  if (!definition) {
    return undefined;
  }
  const cleanId = removeIdTag(nodeId);
  if (definition.triggers?.[cleanId]) {
    return { operation: definition.triggers[cleanId], isTrigger: true };
  }
  return searchActionsRecursive(definition.actions, cleanId);
};

/**
 * Resolves a baseline `runAfter` map so every predecessor points to a live (non-removed)
 * action in the draft. If a baseline predecessor is still removed, walks up its baseline
 * `runAfter` ancestors until live draft actions are found.
 */
export const resolveLiveRunAfter = (
  baselineRunAfter: LogicAppsV2.RunAfter | undefined,
  siblingBaselineActions: Record<string, LogicAppsV2.ActionDefinition> | undefined,
  removedNodeIds: Set<string>,
  liveNodeIds: Set<string>
): LogicAppsV2.RunAfter => {
  if (!baselineRunAfter) {
    return {};
  }

  const resolved: LogicAppsV2.RunAfter = {};
  const visited = new Set<string>();

  const walk = (predId: string, statuses: string[]) => {
    if (visited.has(predId)) {
      return;
    }
    visited.add(predId);

    if (liveNodeIds.has(predId) && !removedNodeIds.has(predId)) {
      resolved[predId] = statuses;
      return;
    }

    const predBaseline = siblingBaselineActions?.[predId];
    if (predBaseline?.runAfter) {
      for (const [ancestorId, ancestorStatuses] of Object.entries(predBaseline.runAfter)) {
        walk(ancestorId, statuses.length > 0 ? statuses : ancestorStatuses);
      }
    }
  };

  for (const [predId, statuses] of Object.entries(baselineRunAfter)) {
    walk(predId, statuses);
  }

  return resolved;
};

/**
 * Collects live (non-removed) sibling node IDs in the same draft container as `nodeId`.
 * Triggers are excluded except as valid root predecessors for root-level A2A Agent actions.
 */
export const getLiveSiblingIdsInContainer = (rootState: RootState, nodeId: string, removedNodeIds: Set<string>): Set<string> => {
  const containerGraphId = getRecordEntry(rootState.workflow.nodesMetadata, nodeId)?.graphId ?? 'root';
  const nodeOp = getRecordEntry(rootState.workflow.operations, nodeId);
  const allowRootTriggerPredecessor =
    containerGraphId === 'root' && isA2AWorkflow(rootState.workflow) && equals(nodeOp?.type, constants.NODE.TYPE.AGENT);
  const siblings = new Set<string>();
  for (const id of Object.keys(rootState.workflow.operations)) {
    if (id === nodeId || removedNodeIds.has(id)) {
      continue;
    }
    const meta = getRecordEntry(rootState.workflow.nodesMetadata, id);
    if (meta?.isTrigger && !allowRootTriggerPredecessor) {
      continue;
    }
    if ((meta?.graphId ?? 'root') === containerGraphId) {
      siblings.add(id);
    }
  }
  return siblings;
};

/**
 * Returns true if adding `targetNodeId` running after `candidatePredId` (edge `candidatePredId -> targetNodeId`)
 * would introduce a cycle in the current `operations` runAfter graph.
 */
export const wouldCreateRunAfterCycle = (
  targetNodeId: string,
  candidatePredId: string,
  operations: Record<string, LogicAppsV2.OperationDefinition>
): boolean => {
  if (candidatePredId === targetNodeId) {
    return true;
  }
  const visited = new Set<string>();
  const stack = [candidatePredId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    const op = getRecordEntry(operations, current) as LogicAppsV2.ActionDefinition | undefined;
    const preds = op?.runAfter;
    if (!preds) {
      continue;
    }
    for (const predId of Object.keys(preds)) {
      if (predId === targetNodeId) {
        return true;
      }
      if (!visited.has(predId)) {
        stack.push(predId);
      }
    }
  }
  return false;
};

/**
 * Filters a candidate `runAfter` map to only same-container live siblings that do not create cycles.
 */
export const filterAcyclicRunAfter = (
  nodeId: string,
  candidateRunAfter: LogicAppsV2.RunAfter,
  operations: Record<string, LogicAppsV2.OperationDefinition>,
  liveSiblingIds: Set<string>
): LogicAppsV2.RunAfter => {
  const safe: LogicAppsV2.RunAfter = {};
  for (const [predId, statuses] of Object.entries(candidateRunAfter)) {
    if (!liveSiblingIds.has(predId)) {
      continue;
    }
    if (wouldCreateRunAfterCycle(nodeId, predId, operations)) {
      continue;
    }
    safe[predId] = [...statuses];
  }
  return safe;
};
