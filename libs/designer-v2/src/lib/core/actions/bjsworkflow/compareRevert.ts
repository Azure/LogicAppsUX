import constants from '../../../common/constants';
import type { Workflow, WorkflowParameter } from '../../../common/models/workflow';
import type { WorkflowNode } from '../../parsers/models/workflowNode';
import type { DeserializedWorkflow } from '../../parsers/BJSWorkflow/BJSDeserializer';
import { Deserialize as BJSDeserialize } from '../../parsers/BJSWorkflow/BJSDeserializer';
import {
  areLiveOperationsInitialized,
  buildConnectionReferencesFromConnectionsParameter,
  getActiveGraphLoadGeneration,
  initializeGraphState,
  isActiveGraphMetadataReady,
} from '../../parsers/ParseReduxAction';
import {
  bumpCompareRevertVersion,
  mergeCompareBaselineData,
  restoreCompareRemovedConnectionReference,
  restoreCompareRemovedNodes,
  restoreCompareRemovedWorkflowParameter,
  updateCompareDiff,
} from '../../state/compare/compareSlice';
import { initializeConnectionReferences } from '../../state/connection/connectionSlice';
import { openKindChangeDialog } from '../../state/modal/modalSlice';
import { initializeNotes } from '../../state/notes/notesSlice';
import { updateStaticResultProperties } from '../../state/staticresultschema/staticresultsSlice';
import { isA2AWorkflow } from '../../state/workflow/helper';
import { getWorkflowNodeFromGraphState } from '../../state/workflow/workflowGraphTraversal';
import { WorkflowKind } from '../../state/workflow/workflowInterfaces';
import { replaceOperationDefinition, setIsWorkflowDirty, setWorkflowKind } from '../../state/workflow/workflowSlice';
import { replaceParameter, type WorkflowParameterDefinition } from '../../state/workflowparameters/workflowparametersSlice';
import type { AppDispatch, RootState } from '../../store';
import {
  diffNonWorkflowData,
  getRemovedCompareNodeIds,
  isConnectionReferenceRemovedInCompare,
  isNodeRemovedInCompare,
  isNoteRemovedInCompare,
  isWorkflowParameterRemovedInCompare,
  mergeDeserializedWorkflows,
  SCOPE_CHILD_KEYS,
} from '../../utils/compare';
import { getAllParentsForNode, isTriggerNode } from '../../utils/graph';
import { getCustomCodeFilesWithData } from '../../utils/parameters/helper';
import { deleteGraphNode, deleteOperation, deleteWorkflowParameter, replaceTriggerOperation } from './delete';
import { updateAllUpstreamNodes } from './initialize';
import { deserializeCompareBaselineMetadata } from './operationdeserializer';
import { addOperationRunAfter } from './runafter';
import { getWorkflowParameters, serializeOperation, serializeWorkflow } from './serializer';
import { storeStateToUndoRedoHistory } from './undoRedo';
import { updateNodeFromCodeView } from './updateNodeFromCodeView';
import {
  clone,
  equals,
  filterRecord,
  getRecordEntry,
  guid,
  isNullOrEmpty,
  removeIdTag,
  WORKFLOW_NODE_TYPES,
  type ConnectionReference,
  type LogicAppsV2,
} from '@microsoft/logic-apps-shared';
import { createAsyncThunk, type AnyAction, type ThunkDispatch } from '@reduxjs/toolkit';

interface FoundOperationLocation {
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

const getConnectionRefNameFromOperation = (operation: LogicAppsV2.OperationDefinition | undefined): string | undefined => {
  const inputs = (operation as any)?.inputs;
  return (
    inputs?.host?.connection?.referenceName ??
    inputs?.host?.connectionReferenceName ??
    inputs?.connectionReference?.connectionName ??
    inputs?.connection?.referenceName
  );
};

const collectSubtreeNodeIds = (node: WorkflowNode | undefined, acc: string[] = []): string[] => {
  if (!node) {
    return acc;
  }
  acc.push(node.id);
  for (const child of node.children ?? []) {
    collectSubtreeNodeIds(child, acc);
  }
  return acc;
};

const baselineDeserializedCache = new WeakMap<LogicAppsV2.WorkflowDefinition, { kind?: string; deserialized: DeserializedWorkflow }>();

const getCachedDeserializedBaseline = (definition: LogicAppsV2.WorkflowDefinition, kind?: string): DeserializedWorkflow => {
  const cached = baselineDeserializedCache.get(definition);
  if (cached && cached.kind === kind) {
    return cached.deserialized;
  }
  const deserialized = BJSDeserialize(definition, null, false, kind);
  baselineDeserializedCache.set(definition, { kind, deserialized });
  return deserialized;
};

let latestRecomputeSeq = 0;

const extractLiveDraftNonWorkflowData = (rootState: RootState) => {
  const compare = rootState.compare;
  const liveMappedConnKeys = new Set<string>();
  for (const [nodeId, mapping] of Object.entries(rootState.connections.connectionsMapping ?? {})) {
    if (!isNodeRemovedInCompare(compare, nodeId) && typeof mapping === 'string' && mapping) {
      liveMappedConnKeys.add(mapping);
    }
  }

  const draftNotes = filterRecord(
    rootState.notes.notes,
    (id, note) => !isNoteRemovedInCompare(compare, id) && !isNullOrEmpty(note?.content)
  );

  const draftParameters =
    getWorkflowParameters(
      filterRecord(
        rootState.workflowParameters.definitions,
        (key, def) => key !== '' && !isWorkflowParameterRemovedInCompare(compare, key, def?.name)
      )
    ) ?? {};

  const draftConnectionReferences = filterRecord(
    rootState.connections.connectionReferences,
    (key) => !isConnectionReferenceRemovedInCompare(compare, key) || liveMappedConnKeys.has(key)
  );

  return { draftNotes, draftParameters, draftConnectionReferences };
};

const getBaselineConnectionReferences = (baselineWorkflow: Workflow): Record<string, ConnectionReference> => ({
  ...(baselineWorkflow.connectionReferences ?? {}),
  ...(Object.keys(baselineWorkflow.connectionReferences ?? {}).length === 0
    ? buildConnectionReferencesFromConnectionsParameter(baselineWorkflow.parameters?.['$connections']?.value)
    : {}),
});

/**
 * Recomputes the compare diff against the stored baseline workflow using the live edited draft state.
 * Preserves existing panel selection and editor focus for in-place edits; re-merges the graph only
 * when a baseline node was freshly deleted from the draft canvas so it appears as a Removed ghost.
 */
export { areLiveOperationsInitialized };

const hasDraftSliceChanged = (before: RootState, after: RootState): boolean =>
  before.workflow !== after.workflow ||
  before.operations !== after.operations ||
  before.workflowParameters !== after.workflowParameters ||
  before.connections !== after.connections ||
  before.notes !== after.notes ||
  before.staticResults !== after.staticResults ||
  before.customCode !== after.customCode;

export const recomputeCompareDiff = createAsyncThunk('compare/recomputeDiff', async (_, { getState, dispatch }) => {
  const rootState = getState() as RootState;
  const compare = rootState.compare;
  if (!compare?.isCompareView || !compare.baselineWorkflow) {
    return;
  }
  if (!isActiveGraphMetadataReady(rootState)) {
    return;
  }

  const seq = ++latestRecomputeSeq;
  const loadGeneration = getActiveGraphLoadGeneration();
  const baselineWorkflow = compare.baselineWorkflow;
  const isStale = (state: RootState, expectedLoadGeneration = loadGeneration) =>
    seq !== latestRecomputeSeq ||
    getActiveGraphLoadGeneration() !== expectedLoadGeneration ||
    !state.compare?.isCompareView ||
    state.compare.baselineWorkflow !== baselineWorkflow;

  const currentDraft = await serializeWorkflow(rootState, {
    skipValidation: true,
    ignoreNonCriticalErrors: true,
  });

  const postSerializeState = getState() as RootState;
  if (isStale(postSerializeState)) {
    return;
  }
  if (hasDraftSliceChanged(rootState, postSerializeState)) {
    (dispatch as AppDispatch)(recomputeCompareDiff());
    return;
  }

  const draftDeserialized = BJSDeserialize(currentDraft.definition, null, false, currentDraft.kind);
  const prodDeserialized = getCachedDeserializedBaseline(baselineWorkflow.definition, baselineWorkflow.kind ?? currentDraft.kind);
  const { diff } = mergeDeserializedWorkflows(draftDeserialized, prodDeserialized);

  const { draftNotes, draftParameters, draftConnectionReferences } = extractLiveDraftNonWorkflowData(postSerializeState);
  const prodConnectionReferences = getBaselineConnectionReferences(baselineWorkflow);

  const nonWorkflowDiff = diffNonWorkflowData({
    draftNotes,
    prodNotes: baselineWorkflow.notes,
    draftParameters,
    prodParameters: baselineWorkflow.parameters,
    draftConnectionReferences,
    prodConnectionReferences,
  });

  // Check if the user manually deleted a baseline node from the draft canvas — if so, it's now
  // missing from `workflow.operations` and we need to re-merge so it appears as a Removed ghost node.
  // Also re-merge when a renamed action (`idReplacements[storeId] = newName`) collides with a
  // removed baseline ID or an existing store slot (e.g., renaming baseline action A -> B would
  // otherwise keep live action B at store ID A and misclassify it as removed ghost A).
  const idReplacements = postSerializeState.workflow.idReplacements ?? {};
  const hasRenameCollision = Object.entries(idReplacements).some(([storeId, newName]) => {
    if (!newName || storeId === newName) {
      return false;
    }
    return diff.nodes[storeId]?.status === 'removed' || Boolean(getRecordEntry(postSerializeState.workflow.operations, newName));
  });
  const hasMissingRemovedNode =
    hasRenameCollision ||
    Object.values(diff.nodes).some(
      (node) => node.status === 'removed' && !getRecordEntry(postSerializeState.workflow.operations, node.nodeId)
    );

  if (hasMissingRemovedNode) {
    const mergedDraftForReload: Workflow = {
      ...currentDraft,
      notes: draftNotes,
      parameters: draftParameters,
      connectionReferences: draftConnectionReferences,
    };
    const beforeReloadGen = getActiveGraphLoadGeneration();
    await (dispatch as AppDispatch)(
      initializeGraphState({
        workflowDefinition: mergedDraftForReload,
        runInstance: null,
        compareWorkflow: baselineWorkflow,
        compareLabels: postSerializeState.compare.labels,
      })
    );
    if (!isStale(getState() as RootState, beforeReloadGen + 1)) {
      dispatch(setIsWorkflowDirty(true));
    }
    return;
  }

  // Reconcile non-colliding action renames (e.g. an Added action X renamed to Y) so diff.nodes
  // and diff.edges remain keyed by the stable Redux store ID X rather than the serialized name Y.
  const serializedNameToStoreId: Record<string, string> = {};
  for (const [storeId, newName] of Object.entries(idReplacements)) {
    if (newName && storeId !== newName) {
      serializedNameToStoreId[newName] = storeId;
    }
  }
  if (Object.keys(serializedNameToStoreId).length > 0) {
    const remappedNodes: typeof diff.nodes = {};
    for (const [nodeId, nodeDiff] of Object.entries(diff.nodes)) {
      const mappedId = serializedNameToStoreId[nodeId] ?? nodeId;
      remappedNodes[mappedId] = mappedId === nodeId ? nodeDiff : { ...nodeDiff, nodeId: mappedId };
    }
    const remappedEdges: typeof diff.edges = {};
    for (const edgeDiff of Object.values(diff.edges)) {
      const source = serializedNameToStoreId[edgeDiff.source] ?? edgeDiff.source;
      const target = serializedNameToStoreId[edgeDiff.target] ?? edgeDiff.target;
      const key = `${source}->${target}`;
      remappedEdges[key] = source === edgeDiff.source && target === edgeDiff.target ? edgeDiff : { ...edgeDiff, source, target };
    }
    diff.nodes = remappedNodes;
    diff.edges = remappedEdges;
  }

  // Lazily hydrate baseline input parameters / settings for any node that transitioned into
  // 'modified' without pre-populated baseline metadata (e.g. originally unchanged nodes whose
  // baseline wasn't captured during initialization).
  const latestCompare = postSerializeState.compare;
  const missingBaselineNodeIds = new Set<string>();
  for (const nodeDiff of Object.values(diff.nodes)) {
    if (nodeDiff.status !== 'modified') {
      continue;
    }
    const hasBeforeInputs = Boolean(
      getRecordEntry(latestCompare.beforeInputParameters, nodeDiff.nodeId) ??
        getRecordEntry(latestCompare.beforeInputParameters, removeIdTag(nodeDiff.nodeId))
    );
    const hasBeforeSettings = Boolean(
      getRecordEntry(latestCompare.beforeSettings, nodeDiff.nodeId) ??
        getRecordEntry(latestCompare.beforeSettings, removeIdTag(nodeDiff.nodeId))
    );
    if (!hasBeforeInputs || !hasBeforeSettings) {
      missingBaselineNodeIds.add(nodeDiff.nodeId);
    }
  }

  if (missingBaselineNodeIds.size > 0) {
    try {
      const customCodeWithData = getCustomCodeFilesWithData(postSerializeState.customCode);
      const baselineRefs = {
        ...prodConnectionReferences,
        ...postSerializeState.connections.connectionReferences,
      };
      const hydratedBaseline = await deserializeCompareBaselineMetadata(
        prodDeserialized,
        missingBaselineNodeIds,
        baselineRefs,
        baselineWorkflow.parameters ?? {},
        customCodeWithData,
        (baselineWorkflow.kind as WorkflowKind) ?? postSerializeState.workflow.workflowKind
      );
      const postHydrateState = getState() as RootState;
      if (isStale(postHydrateState)) {
        return;
      }
      if (hasDraftSliceChanged(rootState, postHydrateState)) {
        (dispatch as AppDispatch)(recomputeCompareDiff());
        return;
      }
      if (Object.keys(hydratedBaseline.beforeInputParameters).length > 0 || Object.keys(hydratedBaseline.beforeSettings).length > 0) {
        dispatch(mergeCompareBaselineData(hydratedBaseline));
      }
    } catch {
      // Best-effort lazy baseline hydration; still publish the updated diff below.
    }
  }

  const finalState = getState() as RootState;
  if (isStale(finalState)) {
    return;
  }
  if (hasDraftSliceChanged(rootState, finalState)) {
    (dispatch as AppDispatch)(recomputeCompareDiff());
    return;
  }

  dispatch(updateCompareDiff({ diff, nonWorkflowDiff }));

  // Keep manually deleted baseline notes visible on the canvas as Removed ghosts (without
  // marking notes dirty), while extractLiveDraftNonWorkflowData continues excluding them.
  const currentNotes = finalState.notes.notes ?? {};
  const missingRemovedNotes: Record<string, NonNullable<typeof baselineWorkflow.notes>[string]> = {};
  for (const [noteId, noteDiff] of Object.entries(nonWorkflowDiff.notes)) {
    if (noteDiff.status === 'removed' && noteDiff.before && !currentNotes[noteId]) {
      missingRemovedNotes[noteId] = clone(noteDiff.before);
    }
  }
  if (Object.keys(missingRemovedNotes).length > 0) {
    dispatch(initializeNotes({ ...currentNotes, ...missingRemovedNotes }));
  }
});

const ensureBaselineConnectionRef = (
  rootState: RootState,
  baselineWorkflow: Workflow,
  operation: LogicAppsV2.OperationDefinition | undefined,
  dispatch: any
) => {
  const refName = getConnectionRefNameFromOperation(operation);
  if (!refName) {
    return;
  }
  const baselineRefs = getBaselineConnectionReferences(baselineWorkflow);
  const baselineRef = baselineRefs[refName];
  if (!baselineRef) {
    return;
  }
  if (!rootState.connections.connectionReferences[refName]) {
    dispatch(
      initializeConnectionReferences({
        ...rootState.connections.connectionReferences,
        [refName]: clone(baselineRef),
      })
    );
  }
  if (rootState.compare.connectionReferences[refName]?.status === 'removed') {
    dispatch(restoreCompareRemovedConnectionReference(refName));
  }
};

const ensureBaselineStaticResult = (
  rootState: RootState,
  baselineWorkflow: Workflow,
  operation: LogicAppsV2.OperationDefinition | undefined,
  dispatch: any
) => {
  const staticResultName = (operation as any)?.runtimeConfiguration?.staticResult?.name;
  if (typeof staticResultName !== 'string' || staticResultName.length === 0) {
    return;
  }
  const baselineStaticResult = baselineWorkflow.definition?.staticResults?.[staticResultName];
  if (baselineStaticResult !== undefined && !rootState.staticResults?.properties?.[staticResultName]) {
    dispatch(updateStaticResultProperties({ name: staticResultName, properties: clone(baselineStaticResult) }));
  }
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

const isA2ATriggerOperation = (operation: LogicAppsV2.OperationDefinition | undefined): boolean =>
  Boolean(operation && equals(operation.type, 'Request') && equals((operation as LogicAppsV2.TriggerDefinition).kind, 'Agent'));

const checkTriggerKindCompatibility = (
  rootState: RootState,
  baselineTrigger: LogicAppsV2.OperationDefinition,
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>
): boolean => {
  const { workflow: workflowState, compare } = rootState;
  const isA2ATrigger = isA2ATriggerOperation(baselineTrigger);

  if (equals(workflowState.workflowKind, WorkflowKind.STATELESS) && isA2ATrigger) {
    dispatch(openKindChangeDialog({ type: 'fromStateless' }));
    return false;
  }

  if (isA2AWorkflow(workflowState)) {
    if (!isA2ATrigger) {
      const workflowHasHandoffs = Object.entries(workflowState.nodesMetadata).some(
        ([id, node]) => !isNodeRemovedInCompare(compare, id) && Object.values(node?.handoffs ?? {}).length > 0
      );
      if (workflowHasHandoffs) {
        dispatch(openKindChangeDialog({ type: 'toStateful' }));
        return false;
      }
    }
  } else if (isA2ATrigger) {
    const liveAgentIds = new Set(
      Object.entries(workflowState.operations)
        .filter(([id, op]) => !isNodeRemovedInCompare(compare, id) && equals(op?.type, constants.NODE.TYPE.AGENT))
        .map(([id]) => id)
    );
    const workflowHasActionsAfterAgent = Object.entries(workflowState.operations).some(([id, node]) => {
      if (isNodeRemovedInCompare(compare, id)) {
        return false;
      }
      const runningAfter = Object.keys((node as LogicAppsV2.ActionDefinition)?.runAfter ?? {});
      return runningAfter.some((predId) => liveAgentIds.has(predId));
    });
    if (workflowHasActionsAfterAgent) {
      dispatch(openKindChangeDialog({ type: 'toA2A' }));
      return false;
    }
  }

  return true;
};

const applyTriggerKindTransition = async (
  wasA2A: boolean,
  triggerId: string,
  baselineTrigger: LogicAppsV2.OperationDefinition,
  getState: () => RootState,
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>
): Promise<void> => {
  const isA2ATrigger = isA2ATriggerOperation(baselineTrigger);
  const currentState = getState();
  const { workflow: workflowState, compare } = currentState;
  const edges = workflowState.graph?.edges ?? [];
  const liveRootAgentChildren = edges
    .filter((edge) => edge.source === triggerId && !isNodeRemovedInCompare(compare, edge.target))
    .map((edge) => edge.target)
    .filter((targetId) => {
      const childOp = getRecordEntry(workflowState.operations, targetId);
      return Boolean(childOp && equals(childOp.type, constants.NODE.TYPE.AGENT));
    });

  if (wasA2A && !isA2ATrigger) {
    dispatch(setWorkflowKind(WorkflowKind.STATEFUL));
    for (const childId of liveRootAgentChildren) {
      const childOp = getRecordEntry(getState().workflow.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
      if (!childOp?.runAfter) {
        continue;
      }
      const nextRunAfter: LogicAppsV2.RunAfter = {};
      let removedAny = false;
      for (const [parentId, statuses] of Object.entries(childOp.runAfter)) {
        if (equals(parentId, triggerId)) {
          removedAny = true;
        } else {
          nextRunAfter[parentId] = statuses;
        }
      }
      if (removedAny) {
        dispatch(
          replaceOperationDefinition({
            nodeId: childId,
            operationDefinition: {
              ...childOp,
              runAfter: nextRunAfter,
            },
          })
        );
      }
    }
  } else if (!wasA2A && isA2ATrigger) {
    dispatch(setWorkflowKind(WorkflowKind.AGENT));
    for (const childId of liveRootAgentChildren) {
      const childOp = getRecordEntry(getState().workflow.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
      const alreadyRunsAfterTrigger = Object.keys(childOp?.runAfter ?? {}).some((parentId) => equals(parentId, triggerId));
      if (!alreadyRunsAfterTrigger) {
        await dispatch(
          addOperationRunAfter({
            parentOperationId: triggerId,
            childOperationId: childId,
          })
        );
      }
    }
  }
};

/**
 * Reverts a single node in editable Compare mode:
 * - `added`: deletes the added node (or scope subtree) from the draft.
 * - `modified`: restores the node's baseline definition (preserving live draft children for scopes).
 * - `removed`: restores the ghost node (and any removed descendants) back into the draft and rewires `runAfter`.
 */
export const revertCompareNode = createAsyncThunk('compare/revertNode', async ({ nodeId }: { nodeId: string }, { getState, dispatch }) => {
  const rootState = getState() as RootState;
  const { compare, designerOptions, undoRedo } = rootState;
  if (
    !compare?.isCompareView ||
    !compare.baselineWorkflow ||
    designerOptions.readOnly ||
    designerOptions.isMonitoringView ||
    (undoRedo.activeHistoryTransactions ?? 0) > 0
  ) {
    return;
  }

  const cleanId = removeIdTag(nodeId);
  const nodeCompare = compare.nodes[nodeId] ?? compare.nodes[cleanId];
  if (!nodeCompare || nodeCompare.status === 'unchanged') {
    return;
  }

  const baselineWorkflow = compare.baselineWorkflow;

  if (nodeCompare.status === 'added') {
    await dispatch(storeStateToUndoRedoHistory({ type: revertCompareNode.pending.type }));
    const workflowNode = getWorkflowNodeFromGraphState(rootState.workflow, nodeId);
    const isTrigger = getRecordEntry(rootState.workflow.nodesMetadata, nodeId)?.isTrigger ?? false;
    if (workflowNode && (workflowNode.type === WORKFLOW_NODE_TYPES.GRAPH_NODE || workflowNode.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE)) {
      await dispatch(deleteGraphNode({ graphId: nodeId, graphNode: workflowNode, clearFocus: true }));
    } else {
      await dispatch(deleteOperation({ nodeId, isTrigger, clearFocus: true }));
    }
    dispatch(setIsWorkflowDirty(true));
    await dispatch(recomputeCompareDiff());
    return;
  }

  if (nodeCompare.status === 'modified') {
    const found = findOperationInDefinition(baselineWorkflow.definition, cleanId);
    if (!found) {
      return;
    }

    const isTriggerRevert = found.isTrigger || isTriggerNode(nodeId, rootState.workflow.nodesMetadata);
    if (isTriggerRevert && !checkTriggerKindCompatibility(rootState, found.operation, dispatch)) {
      return;
    }
    const wasA2A = isA2AWorkflow(rootState.workflow);

    await dispatch(storeStateToUndoRedoHistory({ type: revertCompareNode.pending.type }));
    const baselineOp = clone(found.operation) as any;

    // For scopes/composite actions, preserve live draft child operations while reverting
    // the scope's own properties (expression, foreach, limit, settings, description, runAfter).
    const hasScopeChildren = SCOPE_CHILD_KEYS.some((key) => key in baselineOp);
    if (hasScopeChildren) {
      const currentSerialized = (await serializeOperation(rootState, nodeId, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      })) as any;
      if (currentSerialized) {
        for (const key of SCOPE_CHILD_KEYS) {
          if (key in currentSerialized) {
            baselineOp[key] = currentSerialized[key];
          } else {
            delete baselineOp[key];
          }
        }
      }
    }

    if (!found.isTrigger && 'runAfter' in baselineOp) {
      const removedNodeIds = getRemovedCompareNodeIds(compare);
      const liveSiblingIds = getLiveSiblingIdsInContainer(rootState, nodeId, removedNodeIds);
      const resolved = resolveLiveRunAfter(baselineOp.runAfter, found.siblingActions, removedNodeIds, liveSiblingIds);
      baselineOp.runAfter = filterAcyclicRunAfter(nodeId, resolved, rootState.workflow.operations, liveSiblingIds);
    }

    ensureBaselineConnectionRef(rootState, baselineWorkflow, baselineOp, dispatch);
    ensureBaselineStaticResult(rootState, baselineWorkflow, baselineOp, dispatch);

    await dispatch(updateNodeFromCodeView({ nodeId, serializedOperation: baselineOp }));
    if (isTriggerRevert) {
      await applyTriggerKindTransition(wasA2A, nodeId, found.operation, () => getState() as RootState, dispatch);
    }
    dispatch(setIsWorkflowDirty(true));
    await dispatch(recomputeCompareDiff());
    dispatch(bumpCompareRevertVersion());
    return;
  }

  if (nodeCompare.status === 'removed') {
    const found = findOperationInDefinition(baselineWorkflow.definition, cleanId);
    if (!found) {
      return;
    }

    if (found.isTrigger && !checkTriggerKindCompatibility(rootState, found.operation, dispatch)) {
      return;
    }
    const wasA2A = isA2AWorkflow(rootState.workflow);

    // Removed-node ghost status lives in the compare slice outside undo history, so skip
    // pushing a snapshot that Ctrl+Z would not be able to roll back cleanly.
    // Also revive any removed ancestor containers so restoring a nested child doesn't get
    // dropped on the next serialization when its enclosing scope is still marked removed.
    const removedAncestorIds = Array.from(
      new Set([
        ...getAllParentsForNode(nodeId, rootState.workflow.nodesMetadata),
        ...getAllParentsForNode(nodeId, rootState.workflow.nodesMetadata, true),
      ])
    )
      .filter((id) => id !== 'root' && isNodeRemovedInCompare(compare, id))
      .reverse();
    const workflowNode = getWorkflowNodeFromGraphState(rootState.workflow, nodeId);
    const subtreeIds = workflowNode ? collectSubtreeNodeIds(workflowNode) : [nodeId];
    const removedSubtreeIds = subtreeIds.filter((id) => isNodeRemovedInCompare(compare, id));
    const restoredIds = Array.from(new Set([...removedAncestorIds, ...(removedSubtreeIds.length > 0 ? removedSubtreeIds : [nodeId])]));

    // If restoring a removed trigger while another live trigger exists (e.g. trigger replacement),
    // replace the existing live draft trigger atomically and rewire its outgoing root edges to
    // the restored baseline trigger without inserting a placeholder trigger or empty-source edges.
    if (found.isTrigger) {
      const rootGraph = rootState.workflow.graph as WorkflowNode | undefined;
      const otherLiveTriggerIds = (rootGraph?.children ?? [])
        .filter(
          (child) =>
            child.id !== nodeId && isTriggerNode(child.id, rootState.workflow.nodesMetadata) && !isNodeRemovedInCompare(compare, child.id)
        )
        .map((child) => child.id);
      for (const otherTriggerId of otherLiveTriggerIds) {
        await dispatch(replaceTriggerOperation({ oldTriggerId: otherTriggerId, newTriggerId: nodeId }));
      }
    }

    // Restore connection references and static result payloads for every restored node
    for (const id of restoredIds) {
      const opFound = findOperationInDefinition(baselineWorkflow.definition, id);
      ensureBaselineConnectionRef(getState() as RootState, baselineWorkflow, opFound?.operation, dispatch);
      ensureBaselineStaticResult(getState() as RootState, baselineWorkflow, opFound?.operation, dispatch);
    }

    // Mark restored nodes as no longer removed so serialization and runAfter resolution include them
    dispatch(restoreCompareRemovedNodes(restoredIds));

    // Resolve and acyclic-validate runAfter for every restored non-trigger node (including
    // revived ancestor scopes and descendants inside a restored scope) against its own current
    // draft container siblings.
    for (const restoredId of restoredIds) {
      const currentState = getState() as RootState;
      const restoredCleanId = removeIdTag(restoredId);
      if (restoredId !== restoredCleanId || isTriggerNode(restoredId, currentState.workflow.nodesMetadata)) {
        continue;
      }
      const restoredFound = findOperationInDefinition(baselineWorkflow.definition, restoredCleanId);
      if (!restoredFound || restoredFound.isTrigger) {
        continue;
      }
      const stillRemovedNodeIds = getRemovedCompareNodeIds(currentState.compare);
      const liveSiblingIds = getLiveSiblingIdsInContainer(currentState, restoredId, stillRemovedNodeIds);
      const baselineOp = clone(restoredFound.operation) as LogicAppsV2.ActionDefinition;
      const resolvedCandidate = resolveLiveRunAfter(baselineOp.runAfter, restoredFound.siblingActions, stillRemovedNodeIds, liveSiblingIds);
      const resolvedRunAfter = filterAcyclicRunAfter(restoredId, resolvedCandidate, currentState.workflow.operations, liveSiblingIds);
      const existingOp = getRecordEntry(currentState.workflow.operations, restoredId) as LogicAppsV2.ActionDefinition | undefined;
      if (existingOp) {
        dispatch(
          replaceOperationDefinition({
            nodeId: restoredId,
            operationDefinition: {
              ...existingOp,
              runAfter: resolvedRunAfter,
            },
          })
        );
      }

      // Rewire any live sibling actions in the same container that originally ran after `restoredCleanId` in baseline
      if (restoredFound.siblingActions) {
        const restoredPredecessorIds = new Set(Object.keys(resolvedRunAfter));
        for (const [siblingId, siblingBaseline] of Object.entries(restoredFound.siblingActions)) {
          if (siblingId === restoredCleanId || !liveSiblingIds.has(siblingId) || stillRemovedNodeIds.has(siblingId)) {
            continue;
          }
          const baselineStatuses = siblingBaseline.runAfter?.[restoredCleanId];
          if (!baselineStatuses) {
            continue;
          }
          const latestState = getState() as RootState;
          if (wouldCreateRunAfterCycle(siblingId, restoredCleanId, latestState.workflow.operations)) {
            continue;
          }
          const currentSiblingOp = getRecordEntry(latestState.workflow.operations, siblingId) as LogicAppsV2.ActionDefinition | undefined;
          if (!currentSiblingOp) {
            continue;
          }
          const updatedRunAfter: LogicAppsV2.RunAfter = { ...(currentSiblingOp.runAfter ?? {}) };
          // Remove bypass predecessors that were only present because `restoredCleanId` was removed
          for (const bypassPred of restoredPredecessorIds) {
            if (!siblingBaseline.runAfter?.[bypassPred]) {
              delete updatedRunAfter[bypassPred];
            }
          }
          updatedRunAfter[restoredCleanId] = [...baselineStatuses];
          dispatch(
            replaceOperationDefinition({
              nodeId: siblingId,
              operationDefinition: {
                ...currentSiblingOp,
                runAfter: updatedRunAfter,
              },
            })
          );
        }
      }
    }

    if (found.isTrigger) {
      await applyTriggerKindTransition(wasA2A, nodeId, found.operation, () => getState() as RootState, dispatch);
    }

    updateAllUpstreamNodes(getState() as RootState, dispatch);
    dispatch(setIsWorkflowDirty(true));
    await dispatch(recomputeCompareDiff());
    dispatch(bumpCompareRevertVersion());
  }
});

/**
 * Reverts a modified node's `runAfter` configuration back to baseline (resolved to live draft siblings without cycles).
 */
export const revertCompareRunAfter = createAsyncThunk(
  'compare/revertRunAfter',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch }) => {
    const rootState = getState() as RootState;
    const { compare, designerOptions, undoRedo } = rootState;
    if (
      !compare?.isCompareView ||
      !compare.baselineWorkflow ||
      designerOptions.readOnly ||
      designerOptions.isMonitoringView ||
      (undoRedo.activeHistoryTransactions ?? 0) > 0
    ) {
      return;
    }

    const found = findOperationInDefinition(compare.baselineWorkflow.definition, nodeId);
    if (!found || found.isTrigger) {
      return;
    }

    const existingOp = getRecordEntry(rootState.workflow.operations, nodeId) as LogicAppsV2.ActionDefinition | undefined;
    if (!existingOp) {
      return;
    }

    await dispatch(storeStateToUndoRedoHistory({ type: revertCompareRunAfter.pending.type }));

    const removedNodeIds = getRemovedCompareNodeIds(compare);
    const liveSiblingIds = getLiveSiblingIdsInContainer(rootState, nodeId, removedNodeIds);
    const resolvedCandidate = resolveLiveRunAfter(
      (found.operation as LogicAppsV2.ActionDefinition).runAfter,
      found.siblingActions,
      removedNodeIds,
      liveSiblingIds
    );
    const resolvedRunAfter = filterAcyclicRunAfter(nodeId, resolvedCandidate, rootState.workflow.operations, liveSiblingIds);

    dispatch(
      replaceOperationDefinition({
        nodeId,
        operationDefinition: {
          ...existingOp,
          runAfter: resolvedRunAfter,
        },
      })
    );
    updateAllUpstreamNodes(getState() as RootState, dispatch);
    dispatch(setIsWorkflowDirty(true));
    await dispatch(recomputeCompareDiff());
    dispatch(bumpCompareRevertVersion());
  }
);

const formatParameterValueForStore = (param: WorkflowParameter | undefined, field: 'value' | 'defaultValue'): string | undefined => {
  const raw = param?.[field];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
};

/**
 * Reverts a workflow parameter (or a single modified field on a workflow parameter) back to baseline.
 */
export const REMOVED_WORKFLOW_PARAM_ID_PREFIX = '__compare_removed__:';

/**
 * Reverts a workflow parameter (or a single field of a modified parameter) to its compare baseline.
 */
export const revertCompareWorkflowParameter = createAsyncThunk(
  'compare/revertWorkflowParameter',
  async (
    { parameterId, field }: { parameterId: string; field?: 'type' | 'value' | 'defaultValue' | 'description' },
    { getState, dispatch }
  ) => {
    const rootState = getState() as RootState;
    const { compare, designerOptions, undoRedo } = rootState;
    if (
      !compare?.isCompareView ||
      designerOptions.readOnly ||
      designerOptions.isMonitoringView ||
      (undoRedo.activeHistoryTransactions ?? 0) > 0
    ) {
      return;
    }

    const isRemovedGhost = parameterId.startsWith(REMOVED_WORKFLOW_PARAM_ID_PREFIX);
    const currentDef = isRemovedGhost ? undefined : rootState.workflowParameters.definitions[parameterId];
    const paramName = isRemovedGhost ? parameterId.slice(REMOVED_WORKFLOW_PARAM_ID_PREFIX.length) : currentDef?.name || parameterId;
    const compareData = compare.workflowParameters[paramName] ?? (isRemovedGhost ? undefined : compare.workflowParameters[parameterId]);
    if (!compareData || compareData.status === 'unchanged') {
      return;
    }

    if (compareData.status === 'added') {
      await dispatch(storeStateToUndoRedoHistory({ type: revertCompareWorkflowParameter.pending.type }));
      await dispatch(deleteWorkflowParameter(parameterId));
      await dispatch(recomputeCompareDiff());
      return;
    }

    const beforeParam = compareData.before;
    if (!beforeParam) {
      return;
    }

    if (compareData.status === 'removed') {
      // Removed-parameter ghost status lives in the compare slice outside undo history.
      dispatch(restoreCompareRemovedWorkflowParameter(paramName));
    } else {
      await dispatch(storeStateToUndoRedoHistory({ type: revertCompareWorkflowParameter.pending.type }));
    }

    // If a renamed live parameter still occupies `paramName` as its Redux key, allocate a fresh
    // ID for the restored baseline parameter so we do not overwrite the renamed live parameter.
    const targetId = isRemovedGhost ? (rootState.workflowParameters.definitions[paramName] ? guid() : paramName) : parameterId;

    const nextDefinition: WorkflowParameterDefinition =
      field && currentDef
        ? {
            ...currentDef,
            ...(field === 'type' ? { type: beforeParam.type } : {}),
            ...(field === 'value' ? { value: formatParameterValueForStore(beforeParam, 'value') } : {}),
            ...(field === 'defaultValue' ? { defaultValue: formatParameterValueForStore(beforeParam, 'defaultValue') } : {}),
            ...(field === 'description' ? { description: beforeParam.description } : {}),
          }
        : {
            name: paramName,
            isEditable: currentDef?.isEditable ?? true,
            type: beforeParam.type,
            ...(beforeParam.value !== undefined ? { value: formatParameterValueForStore(beforeParam, 'value') } : {}),
            ...(beforeParam.defaultValue !== undefined ? { defaultValue: formatParameterValueForStore(beforeParam, 'defaultValue') } : {}),
            ...(beforeParam.description !== undefined ? { description: beforeParam.description } : {}),
          };

    dispatch(
      replaceParameter({
        id: targetId,
        definition: nextDefinition,
        useLegacy: Boolean(designerOptions.useLegacyWorkflowParameters),
      })
    );
    await dispatch(recomputeCompareDiff());
  }
);
