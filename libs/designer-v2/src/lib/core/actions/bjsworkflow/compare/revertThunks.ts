import type { Workflow, WorkflowParameter } from '../../../../common/models/workflow';
import { revalidateNodeSettings } from '../../../../ui/settings/validation/validation';
import type { WorkflowNode } from '../../../parsers/models/workflowNode';
import { getActiveGraphLoadGeneration, initializeGraphState, isActiveGraphMetadataReady } from '../../../parsers/ParseReduxAction';
import {
  bumpCompareRevertVersion,
  restoreCompareRemovedConnectionReference,
  restoreCompareRemovedNodes,
  restoreCompareRemovedNote,
  restoreCompareRemovedWorkflowParameter,
} from '../../../state/compare/compareSlice';
import { initializeConnectionReferences } from '../../../state/connection/connectionSlice';
import { deleteNote, restoreNote } from '../../../state/notes/notesSlice';
import { clearPanel, setAlternateSelectedNode } from '../../../state/panel/panelSlice';
import { setValidationError } from '../../../state/setting/settingSlice';
import { updateStaticResultProperties } from '../../../state/staticresultschema/staticresultsSlice';
import { deinitializeTokensAndVariables } from '../../../state/tokens/tokensSlice';
import { beginHistoryTransaction, endHistoryTransaction } from '../../../state/undoRedo/undoRedoSlice';
import { isA2AWorkflow } from '../../../state/workflow/helper';
import { getWorkflowNodeFromGraphState } from '../../../state/workflow/workflowGraphTraversal';
import {
  deleteAgentTool,
  reparentCompareNode,
  replaceOperationDefinition,
  setIsWorkflowDirty,
} from '../../../state/workflow/workflowSlice';
import { replaceParameter, type WorkflowParameterDefinition } from '../../../state/workflowparameters/workflowparametersSlice';
import type { AppDispatch, RootState } from '../../../store';
import { getRemovedCompareNodeIds, isNodeRemovedInCompare, isRevertibleCompareNode, SCOPE_CHILD_KEYS } from '../../../utils/compare';
import { getAllParentsForNode, isTriggerNode } from '../../../utils/graph';
import { withHistoryTransaction } from '../../../utils/middleware';
import {
  deleteCustomCodeInfo,
  deleteGraphNode,
  deleteOperation,
  deleteWorkflowParameter,
  removeAllTokensFromNode,
  replaceTriggerOperation,
} from '../delete';
import { clearPendingFoundryUpdate } from '../foundryUpdates';
import { updateAllUpstreamNodes } from '../initialize';
import { serializeOperation, serializeWorkflow as serializeBJSWorkflow } from '../serializer';
import { storeStateToUndoRedoHistory } from '../undoRedo';
import { updateNodeFromCodeView } from '../updateNodeFromCodeView';
import {
  collectPreservableLiveNodeIds,
  extractLiveDraftNonWorkflowData,
  getBaselineConnectionReferences,
  recomputeCompareDiff,
} from './recomputeDiff';
import {
  filterAcyclicRunAfter,
  findOperationInDefinition,
  getLiveSiblingIdsInContainer,
  resolveLiveRunAfter,
  wouldCreateRunAfterCycle,
} from './runAfterResolution';
import { applyTriggerKindTransition, checkTriggerKindCompatibility } from './triggerKindTransition';
import {
  clone,
  equals,
  getRecordEntry,
  guid,
  removeIdTag,
  SUBGRAPH_TYPES,
  WORKFLOW_NODE_TYPES,
  type LogicAppsV2,
} from '@microsoft/logic-apps-shared';
import { createAsyncThunk } from '@reduxjs/toolkit';

const STRUCTURAL_SCOPE_TYPES = new Set(['scope', 'foreach', 'until', 'if', 'switch', 'agent']);
const SUBGRAPH_ONLY_CONTAINER_TYPES = new Set(['switch', 'agent']);

const isStructuralContainerOperation = (operation: LogicAppsV2.ActionDefinition | LogicAppsV2.TriggerDefinition | undefined): boolean =>
  Boolean(operation?.type && STRUCTURAL_SCOPE_TYPES.has(operation.type.toLowerCase()));

const canReparentToBaselineContainer = (
  rootState: RootState,
  baselineWorkflow: Workflow,
  nodeId: string,
  targetGraphId: string
): boolean => {
  if (targetGraphId === 'root') {
    return true;
  }
  const targetGraphNode = getWorkflowNodeFromGraphState(rootState.workflow, targetGraphId);
  if (
    !targetGraphNode ||
    (targetGraphNode.type !== WORKFLOW_NODE_TYPES.GRAPH_NODE && targetGraphNode.type !== WORKFLOW_NODE_TYPES.SUBGRAPH_NODE)
  ) {
    return false;
  }
  const movingNodeMeta = getRecordEntry(rootState.workflow.nodesMetadata, nodeId);
  if (targetGraphNode.type === WORKFLOW_NODE_TYPES.GRAPH_NODE && !movingNodeMeta?.subgraphType) {
    const targetOp = getRecordEntry(rootState.workflow.operations, targetGraphId);
    if (targetOp?.type && SUBGRAPH_ONLY_CONTAINER_TYPES.has(targetOp.type.toLowerCase())) {
      return false;
    }
  }

  const ancestorChain = Array.from(
    new Set([
      targetGraphId,
      ...getAllParentsForNode(targetGraphId, rootState.workflow.nodesMetadata),
      ...getAllParentsForNode(targetGraphId, rootState.workflow.nodesMetadata, true),
    ])
  ).filter((id) => id !== 'root');

  for (const ancestorId of ancestorChain) {
    if (ancestorId === nodeId) {
      return false;
    }
    const ancestorNode = getWorkflowNodeFromGraphState(rootState.workflow, ancestorId);
    if (
      !ancestorNode ||
      (ancestorNode.type !== WORKFLOW_NODE_TYPES.GRAPH_NODE && ancestorNode.type !== WORKFLOW_NODE_TYPES.SUBGRAPH_NODE)
    ) {
      return false;
    }
    const ancestorMeta = getRecordEntry(rootState.workflow.nodesMetadata, ancestorId);
    if (ancestorNode.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE) {
      if (ancestorMeta?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT) {
        return false;
      }
      continue;
    }
    const ancestorOp = getRecordEntry(rootState.workflow.operations, ancestorId);
    if (!isStructuralContainerOperation(ancestorOp)) {
      return false;
    }
    const baselineAncestor = findOperationInDefinition(baselineWorkflow.definition, removeIdTag(ancestorId));
    if (baselineAncestor && !equals(ancestorOp?.type, baselineAncestor.operation?.type)) {
      return false;
    }
  }

  return true;
};

const clearScopeChildrenForStructuralRevert = (operation: Record<string, any>): void => {
  if (operation.actions && typeof operation.actions === 'object') {
    operation.actions = {};
  }
  if (operation.else && typeof operation.else === 'object' && 'actions' in operation.else) {
    operation.else = { ...operation.else, actions: {} };
  }
  if (operation.cases && typeof operation.cases === 'object') {
    const emptyCases: Record<string, any> = {};
    for (const [caseKey, caseDef] of Object.entries(operation.cases)) {
      emptyCases[caseKey] = caseDef && typeof caseDef === 'object' ? { ...caseDef, actions: {} } : caseDef;
    }
    operation.cases = emptyCases;
  }
  if (operation.default && typeof operation.default === 'object' && 'actions' in operation.default) {
    operation.default = { ...operation.default, actions: {} };
  }
  if (operation.tools && typeof operation.tools === 'object') {
    operation.tools = {};
  }
};

const createRevertStalenessCheck = (getState: () => unknown, baselineWorkflow: Workflow | undefined) => {
  let expectedLoadGeneration = getActiveGraphLoadGeneration();
  const isStale = () => {
    const current = getState() as RootState;
    return (
      getActiveGraphLoadGeneration() !== expectedLoadGeneration ||
      !current.compare?.isCompareView ||
      (baselineWorkflow !== undefined && current.compare.baselineWorkflow !== baselineWorkflow)
    );
  };
  isStale.setExpectedLoadGeneration = (nextGeneration: number) => {
    expectedLoadGeneration = nextGeneration;
  };
  return isStale;
};

const rewireBaselineSuccessors = (
  restoredCleanId: string,
  resolvedRunAfter: LogicAppsV2.RunAfter,
  siblingActions: Record<string, LogicAppsV2.ActionDefinition> | undefined,
  liveSiblingIds: Set<string>,
  stillRemovedNodeIds: Set<string>,
  getState: () => unknown,
  dispatch: any
) => {
  if (!siblingActions) {
    return;
  }
  const restoredPredecessorIds = new Set(Object.keys(resolvedRunAfter));
  for (const [siblingId, siblingBaseline] of Object.entries(siblingActions)) {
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
    // Remove bypass predecessors that were only present because `restoredCleanId` was absent.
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
};

const reviveRemovedCompareNodes = (restoredIds: string[], baselineWorkflow: Workflow, getState: () => unknown, dispatch: any) => {
  // Restore connection references and static result payloads for every restored node.
  for (const id of restoredIds) {
    const opFound = findOperationInDefinition(baselineWorkflow.definition, id);
    ensureBaselineConnectionRef(getState() as RootState, baselineWorkflow, opFound?.operation, dispatch);
    ensureBaselineStaticResult(getState() as RootState, baselineWorkflow, opFound?.operation, dispatch);
  }

  // Mark restored nodes as no longer removed so serialization and runAfter resolution include them.
  dispatch(restoreCompareRemovedNodes(restoredIds));

  // Resolve and acyclic-validate runAfter for every restored non-trigger node against its current
  // draft container siblings, then rewire baseline successors in the same container.
  for (const restoredId of restoredIds) {
    const currentState = getState() as RootState;
    const restoredCleanId = removeIdTag(restoredId);
    if (restoredId !== restoredCleanId || isTriggerNode(restoredId, currentState.workflow.nodesMetadata)) {
      continue;
    }
    const restoredFound = findOperationInDefinition(baselineWorkflow.definition, restoredCleanId);
    if (!restoredFound || restoredFound.isTrigger || (!restoredFound.siblingActions && !('runAfter' in restoredFound.operation))) {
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

    rewireBaselineSuccessors(
      restoredCleanId,
      resolvedRunAfter,
      restoredFound.siblingActions,
      liveSiblingIds,
      stillRemovedNodeIds,
      getState,
      dispatch
    );
  }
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
 * Reverts a single node in editable Compare mode:
 * - `added`: deletes the added node (or scope subtree) from the draft.
 * - `modified`: restores the node's baseline definition (preserving live draft children for scopes).
 * - `removed`: restores the ghost node (and any removed descendants) back into the draft and rewires `runAfter`.
 */
export const revertCompareNode = createAsyncThunk(
  'compare/revertNode',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch, requestId }) => {
    const rootState = getState() as RootState;
    const { compare, designerOptions, undoRedo } = rootState;
    if (
      !compare?.isCompareView ||
      !compare.baselineWorkflow ||
      designerOptions.readOnly ||
      designerOptions.isMonitoringView ||
      !isActiveGraphMetadataReady(rootState) ||
      (undoRedo.activeHistoryTransactions ?? 0) > 0
    ) {
      return;
    }

    const cleanId = removeIdTag(nodeId);
    const nodeMetadata = getRecordEntry(rootState.workflow.nodesMetadata, nodeId);
    if (!isRevertibleCompareNode(nodeMetadata?.subgraphType)) {
      return;
    }
    const nodeCompare = compare.nodes[nodeId] ?? compare.nodes[cleanId];
    if (!nodeCompare || nodeCompare.status === 'unchanged') {
      return;
    }

    const baselineWorkflow = compare.baselineWorkflow;
    const isStale = createRevertStalenessCheck(getState, baselineWorkflow);
    const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as AppDispatch;

    if (nodeCompare.status === 'added') {
      let mutated = false;
      txDispatch(beginHistoryTransaction());
      try {
        await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareNode.pending.type }));
        if (isStale()) {
          return;
        }
        const workflowNode = getWorkflowNodeFromGraphState(rootState.workflow, nodeId);
        const isTrigger = nodeMetadata?.isTrigger ?? false;
        if (
          workflowNode &&
          (workflowNode.type === WORKFLOW_NODE_TYPES.GRAPH_NODE || workflowNode.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE)
        ) {
          await txDispatch(deleteGraphNode({ graphId: nodeId, graphNode: workflowNode, clearFocus: true }));
        } else {
          await txDispatch(deleteOperation({ nodeId, isTrigger, clearFocus: true }));
        }
        if (nodeMetadata?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT && nodeMetadata.graphId) {
          txDispatch(deleteAgentTool({ toolId: nodeId, agentId: nodeMetadata.graphId }));
        }
        clearPendingFoundryUpdate(nodeId);
        if (cleanId !== nodeId) {
          clearPendingFoundryUpdate(cleanId);
        }
        if (isStale()) {
          return;
        }
        txDispatch(setIsWorkflowDirty(true));
        mutated = true;
      } finally {
        txDispatch(endHistoryTransaction());
      }
      if (mutated && !isStale()) {
        await dispatch(recomputeCompareDiff());
      }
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
      const initialGraphId = getRecordEntry(rootState.workflow.nodesMetadata, nodeId)?.graphId;
      const targetBaselineGraphId = nodeCompare.movedFromParent;
      if (
        !isTriggerRevert &&
        targetBaselineGraphId &&
        initialGraphId &&
        targetBaselineGraphId !== initialGraphId &&
        !canReparentToBaselineContainer(rootState, baselineWorkflow, nodeId, targetBaselineGraphId)
      ) {
        return;
      }
      const wasA2A = isA2AWorkflow(rootState.workflow);
      const currentOp = getRecordEntry(rootState.workflow.operations, nodeId);
      const currentIsContainer = isStructuralContainerOperation(currentOp);
      const baselineIsContainer = isStructuralContainerOperation(found.operation);
      const isStructuralChange =
        !isTriggerRevert &&
        (currentIsContainer !== baselineIsContainer ||
          (currentIsContainer && baselineIsContainer && !equals(currentOp?.type, found.operation?.type)));
      let didStructuralReload = false;

      txDispatch(beginHistoryTransaction());
      try {
        await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareNode.pending.type }));
        if (isStale()) {
          return;
        }

        const baselineOp = clone(found.operation) as any;

        // For non-structural scope reverts (same container type), preserve live draft child
        // operations while reverting the scope's own properties (expression, foreach, limit,
        // settings, description, runAfter).
        const hasScopeChildren = !isStructuralChange && SCOPE_CHILD_KEYS.some((key) => key in baselineOp);
        if (hasScopeChildren) {
          const currentSerialized = (await serializeOperation(rootState, nodeId, {
            skipValidation: true,
            ignoreNonCriticalErrors: true,
          })) as any;
          if (isStale()) {
            return;
          }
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

        // If this action was moved to a different container in the draft, move it back to its
        // baseline container first (reviving that container and any removed ancestors if needed).
        const currentGraphId = getRecordEntry((getState() as RootState).workflow.nodesMetadata, nodeId)?.graphId;
        const baselineGraphId = nodeCompare.movedFromParent;
        let didReparent = false;
        if (!isTriggerRevert && baselineGraphId && currentGraphId && baselineGraphId !== currentGraphId) {
          const preMoveState = getState() as RootState;
          const removedTargetAncestors = Array.from(
            new Set([
              ...(baselineGraphId !== 'root' ? [baselineGraphId] : []),
              ...getAllParentsForNode(baselineGraphId, preMoveState.workflow.nodesMetadata),
              ...getAllParentsForNode(baselineGraphId, preMoveState.workflow.nodesMetadata, true),
            ])
          )
            .filter((id) => id !== 'root' && isNodeRemovedInCompare(preMoveState.compare, id))
            .reverse();
          if (removedTargetAncestors.length > 0) {
            reviveRemovedCompareNodes(removedTargetAncestors, baselineWorkflow, getState, txDispatch);
          }
          const preReparentState = getState() as RootState;
          txDispatch(
            reparentCompareNode({
              nodeId,
              targetGraphId: baselineGraphId,
              compareRemovedNodeIds: Array.from(getRemovedCompareNodeIds(preReparentState.compare)),
            })
          );
          didReparent = getRecordEntry((getState() as RootState).workflow.nodesMetadata, nodeId)?.graphId === baselineGraphId;
        }

        const latestState = getState() as RootState;
        let resolvedRunAfter: LogicAppsV2.RunAfter | undefined;
        if (!found.isTrigger && 'runAfter' in baselineOp) {
          const removedNodeIds = getRemovedCompareNodeIds(latestState.compare);
          const liveSiblingIds = getLiveSiblingIdsInContainer(latestState, nodeId, removedNodeIds);
          const resolved = resolveLiveRunAfter(baselineOp.runAfter, found.siblingActions, removedNodeIds, liveSiblingIds);
          resolvedRunAfter = filterAcyclicRunAfter(nodeId, resolved, latestState.workflow.operations, liveSiblingIds);
          baselineOp.runAfter = resolvedRunAfter;
        }

        ensureBaselineConnectionRef(latestState, baselineWorkflow, baselineOp, txDispatch);
        ensureBaselineStaticResult(latestState, baselineWorkflow, baselineOp, txDispatch);

        if (isStructuralChange) {
          clearScopeChildrenForStructuralRevert(baselineOp);
          if (didReparent && !found.isTrigger) {
            const postMoveState = getState() as RootState;
            const stillRemovedNodeIds = getRemovedCompareNodeIds(postMoveState.compare);
            const liveSiblingIds = getLiveSiblingIdsInContainer(postMoveState, nodeId, stillRemovedNodeIds);
            rewireBaselineSuccessors(
              cleanId,
              resolvedRunAfter ?? {},
              found.siblingActions,
              liveSiblingIds,
              stillRemovedNodeIds,
              getState,
              txDispatch
            );
          }

          const preCleanState = getState() as RootState;
          const currentWorkflowNode = getWorkflowNodeFromGraphState(preCleanState.workflow, nodeId);
          const removedSubtreeIds = currentWorkflowNode ? collectSubtreeNodeIds(currentWorkflowNode) : [nodeId];
          const removedSubtreeSet = new Set(removedSubtreeIds);

          // Clean up output and variable tokens referencing deleted descendants before serializing
          // the rebuilt draft, while preserving references to the retained parent (`nodeId`).
          for (const removedId of removedSubtreeIds) {
            if (removedId !== nodeId) {
              const currentState = getState() as RootState;
              if (!isNodeRemovedInCompare(currentState.compare, removedId)) {
                deleteCustomCodeInfo(removedId, txDispatch, currentState);
                removeAllTokensFromNode(currentState, txDispatch, removedId, undefined, false);
                const replacedId = getRecordEntry(currentState.workflow.idReplacements, removedId);
                if (replacedId && replacedId !== removedId && replacedId !== nodeId && replacedId !== cleanId) {
                  removeAllTokensFromNode(getState() as RootState, txDispatch, replacedId, undefined, false);
                }
                txDispatch(deinitializeTokensAndVariables({ id: removedId }));
              }
            }
            txDispatch(setValidationError({ nodeId: removedId, errors: [] }));
            clearPendingFoundryUpdate(removedId);
          }
          clearPendingFoundryUpdate(cleanId);
          const preRebuildState = getState() as RootState;
          const serializedNodeName = getRecordEntry(preRebuildState.workflow.idReplacements, nodeId) ?? cleanId;
          clearPendingFoundryUpdate(serializedNodeName);

          const serializedDraft = await serializeBJSWorkflow(preRebuildState, {
            skipValidation: true,
            ignoreNonCriticalErrors: true,
          });
          if (isStale()) {
            return;
          }

          const draftTarget = findOperationInDefinition(serializedDraft.definition, serializedNodeName);
          if (!draftTarget || draftTarget.isTrigger || !draftTarget.siblingActions) {
            return;
          }
          if (serializedNodeName !== cleanId) {
            delete draftTarget.siblingActions[serializedNodeName];
            for (const sibling of Object.values(draftTarget.siblingActions)) {
              if (sibling?.runAfter && serializedNodeName in sibling.runAfter) {
                sibling.runAfter[cleanId] = sibling.runAfter[serializedNodeName];
                delete sibling.runAfter[serializedNodeName];
              }
            }
          }
          draftTarget.siblingActions[cleanId] = baselineOp;

          const selectedNodeId = preRebuildState.panel.operationContent.selectedNodeId;
          if (selectedNodeId && selectedNodeId !== cleanId && removedSubtreeSet.has(selectedNodeId)) {
            txDispatch(clearPanel());
          }
          const pinnedNode = preRebuildState.panel.operationContent.alternateSelectedNode;
          if (
            pinnedNode &&
            pinnedNode.persistence === 'pinned' &&
            pinnedNode.nodeId &&
            pinnedNode.nodeId !== cleanId &&
            removedSubtreeSet.has(pinnedNode.nodeId)
          ) {
            txDispatch(setAlternateSelectedNode({ nodeId: '' }));
          }

          const { draftNotes, draftParameters, draftConnectionReferences } = extractLiveDraftNonWorkflowData(preRebuildState);
          const rebuiltDraftWorkflow: Workflow = {
            ...serializedDraft,
            notes: draftNotes,
            parameters: draftParameters,
            connectionReferences: draftConnectionReferences,
          };

          const preserveExistingNodeIds = collectPreservableLiveNodeIds(
            preRebuildState,
            Object.keys(preRebuildState.workflow.operations),
            removedSubtreeSet
          );

          let resolveHydrationSettled: (() => void) | undefined;
          const hydrationSettledPromise = new Promise<void>((resolve) => {
            resolveHydrationSettled = resolve;
          });
          const beforeReloadGen = getActiveGraphLoadGeneration();
          isStale.setExpectedLoadGeneration(beforeReloadGen + 1);
          const reloadResult = await txDispatch(
            initializeGraphState({
              workflowDefinition: rebuiltDraftWorkflow,
              runInstance: null,
              compareWorkflow: baselineWorkflow,
              compareLabels: preRebuildState.compare.labels,
              preserveExistingNodeIds,
              onHydrationSettled: () => resolveHydrationSettled?.(),
            })
          );
          if (initializeGraphState.fulfilled.match(reloadResult)) {
            await hydrationSettledPromise;
          }
          if (isStale()) {
            return;
          }
          revalidateNodeSettings(cleanId, getState as () => RootState, txDispatch as AppDispatch);
          txDispatch(setIsWorkflowDirty(true));
          didStructuralReload = true;
        } else {
          await txDispatch(updateNodeFromCodeView({ nodeId, serializedOperation: baselineOp }));
          if (isStale()) {
            return;
          }
          clearPendingFoundryUpdate(nodeId);
          if (cleanId !== nodeId) {
            clearPendingFoundryUpdate(cleanId);
          }

          if (didReparent && !found.isTrigger) {
            const postMoveState = getState() as RootState;
            const stillRemovedNodeIds = getRemovedCompareNodeIds(postMoveState.compare);
            const liveSiblingIds = getLiveSiblingIdsInContainer(postMoveState, nodeId, stillRemovedNodeIds);
            rewireBaselineSuccessors(
              cleanId,
              resolvedRunAfter ?? {},
              found.siblingActions,
              liveSiblingIds,
              stillRemovedNodeIds,
              getState,
              txDispatch
            );
            updateAllUpstreamNodes(getState() as RootState, txDispatch);
          }

          if (isTriggerRevert) {
            await applyTriggerKindTransition(wasA2A, nodeId, found.operation, () => getState() as RootState, txDispatch);
            if (isStale()) {
              return;
            }
          }
          txDispatch(setIsWorkflowDirty(true));
        }
      } finally {
        txDispatch(endHistoryTransaction());
      }
      if (!isStale()) {
        if (!didStructuralReload) {
          await dispatch(recomputeCompareDiff());
        }
        const postRecomputeState = getState() as RootState;
        if (postRecomputeState.compare?.isCompareView && postRecomputeState.compare.baselineWorkflow === baselineWorkflow) {
          dispatch(bumpCompareRevertVersion());
        }
      }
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
      const removedParentGraphId = nodeMetadata?.graphId;
      if (
        !found.isTrigger &&
        removedParentGraphId &&
        !canReparentToBaselineContainer(rootState, baselineWorkflow, nodeId, removedParentGraphId)
      ) {
        return;
      }
      const wasA2A = isA2AWorkflow(rootState.workflow);

      txDispatch(beginHistoryTransaction());
      try {
        await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareNode.pending.type }));
        if (isStale()) {
          return;
        }

        // Revive any removed ancestor containers so restoring a nested child doesn't get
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
                child.id !== nodeId &&
                isTriggerNode(child.id, rootState.workflow.nodesMetadata) &&
                !isNodeRemovedInCompare(compare, child.id)
            )
            .map((child) => child.id);
          for (const otherTriggerId of otherLiveTriggerIds) {
            await txDispatch(replaceTriggerOperation({ oldTriggerId: otherTriggerId, newTriggerId: nodeId }));
            if (isStale()) {
              return;
            }
          }
        }

        reviveRemovedCompareNodes(restoredIds, baselineWorkflow, getState, txDispatch);

        if (found.isTrigger) {
          await applyTriggerKindTransition(wasA2A, nodeId, found.operation, () => getState() as RootState, txDispatch);
          if (isStale()) {
            return;
          }
        }

        updateAllUpstreamNodes(getState() as RootState, txDispatch);
        txDispatch(setIsWorkflowDirty(true));
      } finally {
        txDispatch(endHistoryTransaction());
      }
      if (!isStale()) {
        await dispatch(recomputeCompareDiff());
        const postRecomputeState = getState() as RootState;
        if (postRecomputeState.compare?.isCompareView && postRecomputeState.compare.baselineWorkflow === baselineWorkflow) {
          dispatch(bumpCompareRevertVersion());
        }
      }
    }
  }
);

/**
 * Reverts a modified node's `runAfter` configuration back to baseline (resolved to live draft siblings without cycles).
 */
export const revertCompareRunAfter = createAsyncThunk(
  'compare/revertRunAfter',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch, requestId }) => {
    const rootState = getState() as RootState;
    const { compare, designerOptions, undoRedo } = rootState;
    if (
      !compare?.isCompareView ||
      !compare.baselineWorkflow ||
      designerOptions.readOnly ||
      designerOptions.isMonitoringView ||
      !isActiveGraphMetadataReady(rootState) ||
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

    const isStale = createRevertStalenessCheck(getState, compare.baselineWorkflow);
    const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as typeof dispatch;
    txDispatch(beginHistoryTransaction());
    try {
      await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareRunAfter.pending.type }));
      if (isStale()) {
        return;
      }

      const removedNodeIds = getRemovedCompareNodeIds(compare);
      const liveSiblingIds = getLiveSiblingIdsInContainer(rootState, nodeId, removedNodeIds);
      const resolvedCandidate = resolveLiveRunAfter(
        (found.operation as LogicAppsV2.ActionDefinition).runAfter,
        found.siblingActions,
        removedNodeIds,
        liveSiblingIds
      );
      const resolvedRunAfter = filterAcyclicRunAfter(nodeId, resolvedCandidate, rootState.workflow.operations, liveSiblingIds);

      txDispatch(
        replaceOperationDefinition({
          nodeId,
          operationDefinition: {
            ...existingOp,
            runAfter: resolvedRunAfter,
          },
        })
      );
      revalidateNodeSettings(nodeId, getState as () => RootState, txDispatch as AppDispatch);
      updateAllUpstreamNodes(getState() as RootState, txDispatch);
      txDispatch(setIsWorkflowDirty(true));
    } finally {
      txDispatch(endHistoryTransaction());
    }
    if (!isStale()) {
      await dispatch(recomputeCompareDiff());
      const postRecomputeState = getState() as RootState;
      if (postRecomputeState.compare?.isCompareView && postRecomputeState.compare.baselineWorkflow === compare.baselineWorkflow) {
        dispatch(bumpCompareRevertVersion());
      }
    }
  }
);

const formatParameterValueForStore = (param: WorkflowParameter | undefined, field: 'value' | 'defaultValue'): string | undefined => {
  const raw = param?.[field];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
};

export const REMOVED_WORKFLOW_PARAM_ID_PREFIX = '__compare_removed__:';

/**
 * Reverts a workflow parameter (or a single field of a modified parameter) to its compare baseline.
 */
export const revertCompareWorkflowParameter = createAsyncThunk(
  'compare/revertWorkflowParameter',
  async (
    { parameterId, field }: { parameterId: string; field?: 'type' | 'value' | 'defaultValue' | 'description' },
    { getState, dispatch, requestId }
  ) => {
    const rootState = getState() as RootState;
    const { compare, designerOptions, undoRedo } = rootState;
    if (
      !compare?.isCompareView ||
      designerOptions.readOnly ||
      designerOptions.isMonitoringView ||
      !isActiveGraphMetadataReady(rootState) ||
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

    const isStale = createRevertStalenessCheck(getState, compare.baselineWorkflow);
    const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as typeof dispatch;
    let mutated = false;
    txDispatch(beginHistoryTransaction());
    try {
      if (compareData.status === 'added') {
        await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareWorkflowParameter.pending.type }));
        if (isStale()) {
          return;
        }
        await txDispatch(deleteWorkflowParameter(parameterId));
        if (isStale()) {
          return;
        }
        mutated = true;
      } else {
        const beforeParam = compareData.before;
        if (!beforeParam) {
          return;
        }

        await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareWorkflowParameter.pending.type }));
        if (isStale()) {
          return;
        }

        if (compareData.status === 'removed') {
          txDispatch(restoreCompareRemovedWorkflowParameter(paramName));
        }

        // If a renamed live parameter still occupies `paramName` as its Redux key, allocate a fresh
        // ID for the restored baseline parameter so we do not overwrite the renamed live parameter.
        const targetId = isRemovedGhost ? (rootState.workflowParameters.definitions[paramName] ? guid() : paramName) : parameterId;

        const restBefore = clone(beforeParam);
        delete restBefore.value;
        delete restBefore.defaultValue;
        const formattedValue = formatParameterValueForStore(beforeParam, 'value');
        const formattedDefaultValue = formatParameterValueForStore(beforeParam, 'defaultValue');

        const nextDefinition: WorkflowParameterDefinition =
          field && currentDef
            ? {
                ...currentDef,
                ...(field === 'type' ? { type: beforeParam.type } : {}),
                ...(field === 'value' ? { value: formattedValue } : {}),
                ...(field === 'defaultValue' ? { defaultValue: formattedDefaultValue } : {}),
                ...(field === 'description' ? { description: beforeParam.description } : {}),
              }
            : {
                ...restBefore,
                name: paramName,
                isEditable: currentDef?.isEditable ?? true,
                type: beforeParam.type,
                ...(formattedValue !== undefined ? { value: formattedValue } : {}),
                ...(formattedDefaultValue !== undefined ? { defaultValue: formattedDefaultValue } : {}),
              };

        txDispatch(
          replaceParameter({
            id: targetId,
            definition: nextDefinition,
            useLegacy: Boolean(designerOptions.useLegacyWorkflowParameters),
          })
        );
        mutated = true;
      }
    } finally {
      txDispatch(endHistoryTransaction());
    }
    if (mutated && !isStale()) {
      await dispatch(recomputeCompareDiff());
    }
  }
);

/**
 * Reverts a single note in editable compare view back to its baseline state:
 * - `added`: deletes the note from draft.
 * - `modified`: restores the baseline note content, color, and layout metadata.
 * - `removed`: restores the removed baseline note back into draft and clears its removed ghost status.
 */
export const revertCompareNote = createAsyncThunk(
  'compare/revertNote',
  async ({ noteId }: { noteId: string }, { getState, dispatch, requestId }) => {
    const rootState = getState() as RootState;
    const { compare, designerOptions, undoRedo } = rootState;
    if (
      !compare?.isCompareView ||
      !compare.baselineWorkflow ||
      designerOptions.readOnly ||
      designerOptions.isMonitoringView ||
      !isActiveGraphMetadataReady(rootState) ||
      (undoRedo.activeHistoryTransactions ?? 0) > 0
    ) {
      return;
    }

    const noteCompare = compare.notes[noteId];
    if (!noteCompare || noteCompare.status === 'unchanged') {
      return;
    }

    const isStale = createRevertStalenessCheck(getState, compare.baselineWorkflow);
    const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as typeof dispatch;
    let mutated = false;
    txDispatch(beginHistoryTransaction());
    try {
      await txDispatch(storeStateToUndoRedoHistory({ type: revertCompareNote.pending.type }));
      if (isStale()) {
        return;
      }

      if (noteCompare.status === 'added') {
        txDispatch(deleteNote(noteId));
        mutated = true;
      } else {
        const baselineNote = noteCompare.before;
        if (!baselineNote) {
          return;
        }

        if (noteCompare.status === 'removed') {
          txDispatch(restoreCompareRemovedNote(noteId));
        }
        txDispatch(restoreNote({ id: noteId, note: clone(baselineNote) }));
        mutated = true;
      }
    } finally {
      txDispatch(endHistoryTransaction());
    }
    if (mutated && !isStale()) {
      await dispatch(recomputeCompareDiff());
    }
  }
);
