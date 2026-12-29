import type { Workflow } from '../../../../common/models/workflow';
import { reconcileGraphSettingsValidation } from '../../../../ui/settings/validation/validation';
import type { DeserializedWorkflow } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import { Deserialize as BJSDeserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import {
  areLiveOperationsInitialized,
  buildConnectionReferencesFromConnectionsParameter,
  clearDeferredGraphHydration,
  getActiveGraphLoadGeneration,
  initializeGraphState,
  isActiveGraphMetadataReady,
  runDeferredGraphHydration,
} from '../../../parsers/ParseReduxAction';
import { mergeCompareBaselineData, updateCompareDiff } from '../../../state/compare/compareSlice';
import { changePanelNode } from '../../../state/panel/panelSlice';
import { beginHistoryTransaction, endHistoryTransaction } from '../../../state/undoRedo/undoRedoSlice';
import type { WorkflowKind } from '../../../state/workflow/workflowInterfaces';
import { setIsWorkflowDirty } from '../../../state/workflow/workflowSlice';
import type { AppDispatch, RootState } from '../../../store';
import { collectDefinitionNodeIds, diffNonWorkflowData, mergeDeserializedWorkflows } from '../../../utils/compare';
import { getLoadedCustomCodeFilesWithData } from '../../../utils/parameters/helper';
import { withHistoryTransaction } from '../../../utils/middleware';
import { reconcilePendingFoundryUpdates } from '../foundryUpdates';
import { deserializeCompareBaselineMetadata } from '../operationdeserializer';
import { getWorkflowParameters, serializeWorkflow } from '../serializer';
import {
  filterRecord,
  getRecordEntry,
  isNullOrEmpty,
  removeIdTag,
  type ConnectionReference,
  type LogicAppsV2,
} from '@microsoft/logic-apps-shared';
import { createAsyncThunk, type Action } from '@reduxjs/toolkit';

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

export const extractLiveDraftNonWorkflowData = (rootState: RootState) => {
  const baselineNotes = rootState.compare.baselineWorkflow?.notes ?? {};
  const draftNotes = filterRecord(rootState.notes.notes, (id, note) => !isNullOrEmpty(note?.content) || Boolean(baselineNotes[id]));

  const draftParameters = getWorkflowParameters(filterRecord(rootState.workflowParameters.definitions, (key) => key !== '')) ?? {};

  const draftConnectionReferences = rootState.connections.connectionReferences ?? {};

  return { draftNotes, draftParameters, draftConnectionReferences };
};

export const getBaselineConnectionReferences = (baselineWorkflow: Workflow): Record<string, ConnectionReference> => ({
  ...(baselineWorkflow.connectionReferences ?? {}),
  ...(Object.keys(baselineWorkflow.connectionReferences ?? {}).length === 0
    ? buildConnectionReferencesFromConnectionsParameter(baselineWorkflow.parameters?.['$connections']?.value)
    : {}),
});

export { areLiveOperationsInitialized };

const hasDraftSliceChanged = (before: RootState, after: RootState): boolean =>
  before.workflow !== after.workflow ||
  before.operations !== after.operations ||
  before.workflowParameters !== after.workflowParameters ||
  before.connections !== after.connections ||
  before.notes !== after.notes ||
  before.staticResults !== after.staticResults ||
  before.customCode !== after.customCode;

/**
 * Recomputes the compare diff against the stored baseline workflow using the pure Draft state.
 * Because removed baseline ghosts are projected at the selector layer, edits and deletions update
 * the diff in place without reloading the graph — reloading only when an action rename collides
 * with a baseline node ID so `idReplacements` can flush cleanly.
 */
export const recomputeCompareDiff = createAsyncThunk('compare/recomputeDiff', async (_, { getState, dispatch, requestId }) => {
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
  if (isStale(postSerializeState) || !isActiveGraphMetadataReady(postSerializeState)) {
    return;
  }
  if (hasDraftSliceChanged(rootState, postSerializeState)) {
    (dispatch as AppDispatch)(recomputeCompareDiff());
    return;
  }

  const draftDeserialized = BJSDeserialize(currentDraft.definition, null, false, currentDraft.kind);
  const prodDeserialized =
    postSerializeState.compare.baselineDeserialized ??
    getCachedDeserializedBaseline(baselineWorkflow.definition, baselineWorkflow.kind ?? currentDraft.kind);
  const { diff } = mergeDeserializedWorkflows(draftDeserialized, prodDeserialized, { customCode: postSerializeState.customCode });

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

  // Flush `idReplacements` via a clean graph reload only when a rename collides with a baseline
  // node ID (e.g. renaming baseline action A -> B, or renaming added action X -> removed A),
  // because the selector overlay matches Draft and baseline nodes by store ID.
  const idReplacements = postSerializeState.workflow.idReplacements ?? {};
  const hasRenameCollision = Object.entries(idReplacements).some(([storeId, newName]) => {
    if (!newName || storeId === newName) {
      return false;
    }
    return Boolean(getRecordEntry(prodDeserialized.actionData, storeId) || getRecordEntry(prodDeserialized.actionData, newName));
  });

  if (hasRenameCollision) {
    const prevSelectedNodeId = postSerializeState.panel.operationContent.selectedNodeId;
    const nextSelectedNodeId = prevSelectedNodeId ? (idReplacements[prevSelectedNodeId] ?? prevSelectedNodeId) : undefined;
    const draftForReload: Workflow = {
      ...currentDraft,
      notes: draftNotes,
      parameters: draftParameters,
      connectionReferences: draftConnectionReferences,
    };
    const expectedReloadGen = loadGeneration + 1;
    const txDispatch = <T extends Action>(action: T): T => dispatch(withHistoryTransaction(action, requestId));
    // The graph commit changes store IDs before operation metadata is rebuilt. Keep edits locked across both steps.
    txDispatch(beginHistoryTransaction());
    try {
      const result = await (dispatch as AppDispatch)(
        withHistoryTransaction(
          initializeGraphState({
            workflowDefinition: draftForReload,
            runInstance: null,
            compareWorkflow: baselineWorkflow,
            compareLabels: postSerializeState.compare.labels,
            preserveWorkflowParameters: true,
            deferHydration: true,
          }),
          requestId
        )
      );
      if (!initializeGraphState.fulfilled.match(result) || isStale(getState() as RootState, expectedReloadGen)) {
        return;
      }
      reconcilePendingFoundryUpdates(idReplacements, collectDefinitionNodeIds(currentDraft.definition));
      txDispatch(setIsWorkflowDirty(true));
      await runDeferredGraphHydration(expectedReloadGen, txDispatch, getState as () => RootState);
      if (isStale(getState() as RootState, expectedReloadGen)) {
        return;
      }
      reconcileGraphSettingsValidation(getState as () => RootState, txDispatch);
      if (nextSelectedNodeId) {
        txDispatch(changePanelNode(nextSelectedNodeId));
      }
    } finally {
      clearDeferredGraphHydration(expectedReloadGen);
      txDispatch(endHistoryTransaction());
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

  // Lazily hydrate baseline input parameters / settings / overlay metadata for any node that
  // transitioned into 'modified' or 'removed' without pre-populated baseline metadata.
  const latestCompare = postSerializeState.compare;
  const missingBaselineNodeIds = new Set<string>();
  for (const nodeDiff of Object.values(diff.nodes)) {
    if (nodeDiff.status !== 'modified' && nodeDiff.status !== 'removed') {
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
    const hasOverlayMeta =
      nodeDiff.status !== 'removed' ||
      Boolean(
        getRecordEntry(latestCompare.baselineMetadata?.operationMetadata, nodeDiff.nodeId) ??
          getRecordEntry(latestCompare.baselineMetadata?.operationMetadata, removeIdTag(nodeDiff.nodeId))
      );
    if (!hasBeforeInputs || !hasBeforeSettings || !hasOverlayMeta) {
      missingBaselineNodeIds.add(nodeDiff.nodeId);
    }
  }

  if (missingBaselineNodeIds.size > 0) {
    try {
      const customCodeWithData = getLoadedCustomCodeFilesWithData(postSerializeState.customCode);
      const baselineRefs = {
        ...postSerializeState.connections.connectionReferences,
        ...prodConnectionReferences,
      };
      const hydratedBaseline = await deserializeCompareBaselineMetadata(
        prodDeserialized,
        missingBaselineNodeIds,
        baselineRefs,
        baselineWorkflow.parameters ?? {},
        customCodeWithData,
        (baselineWorkflow.kind as WorkflowKind) ?? postSerializeState.workflow.workflowKind,
        missingBaselineNodeIds
      );
      const postHydrateState = getState() as RootState;
      if (isStale(postHydrateState)) {
        return;
      }
      if (hasDraftSliceChanged(rootState, postHydrateState)) {
        (dispatch as AppDispatch)(recomputeCompareDiff());
        return;
      }
      if (
        Object.keys(hydratedBaseline.beforeInputParameters).length > 0 ||
        Object.keys(hydratedBaseline.beforeSettings).length > 0 ||
        Object.keys(hydratedBaseline.baselineMetadata.operationMetadata).length > 0
      ) {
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
});
