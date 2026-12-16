import constants from '../../../../common/constants';
import type { Workflow } from '../../../../common/models/workflow';
import type { DeserializedWorkflow } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import { Deserialize as BJSDeserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import type { WorkflowEdge, WorkflowNode } from '../../../parsers/models/workflowNode';
import {
  areLiveOperationsInitialized,
  buildConnectionReferencesFromConnectionsParameter,
  getActiveGraphLoadGeneration,
  initializeGraphState,
  isActiveGraphMetadataReady,
} from '../../../parsers/ParseReduxAction';
import { mergeCompareBaselineData, updateCompareDiff } from '../../../state/compare/compareSlice';
import { initializeNotes } from '../../../state/notes/notesSlice';
import type { WorkflowKind } from '../../../state/workflow/workflowInterfaces';
import { setIsWorkflowDirty, syncCompareDisplayEdges } from '../../../state/workflow/workflowSlice';
import type { AppDispatch, RootState } from '../../../store';
import {
  diffNonWorkflowData,
  isConnectionReferenceRemovedInCompare,
  isNodeRemovedInCompare,
  isNoteRemovedInCompare,
  isWorkflowParameterRemovedInCompare,
  mergeDeserializedWorkflows,
} from '../../../utils/compare';
import { getWorkflowEdgeId } from '../../../utils/graph';
import { getCustomCodeFilesWithData } from '../../../utils/parameters/helper';
import { deserializeCompareBaselineMetadata } from '../operationdeserializer';
import { getWorkflowParameters, serializeWorkflow } from '../serializer';
import {
  clone,
  filterRecord,
  getRecordEntry,
  isNullOrEmpty,
  removeIdTag,
  type ConnectionReference,
  type LogicAppsV2,
} from '@microsoft/logic-apps-shared';
import { createAsyncThunk } from '@reduxjs/toolkit';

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
  const compare = rootState.compare;
  const liveMappedConnKeys = new Set<string>();
  for (const [nodeId, mapping] of Object.entries(rootState.connections.connectionsMapping ?? {})) {
    if (!isNodeRemovedInCompare(compare, nodeId) && typeof mapping === 'string' && mapping) {
      liveMappedConnKeys.add(mapping);
    }
  }

  const baselineNotes = compare.baselineWorkflow?.notes ?? {};
  const draftNotes = filterRecord(
    rootState.notes.notes,
    (id, note) => !isNoteRemovedInCompare(compare, id) && (!isNullOrEmpty(note?.content) || Boolean(baselineNotes[id]))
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

const hasPreservedOrNonOpDraftChanged = (before: RootState, after: RootState, preservedIds: string[]): boolean => {
  if (
    before.workflow !== after.workflow ||
    before.workflowParameters !== after.workflowParameters ||
    before.notes !== after.notes ||
    before.staticResults.properties !== after.staticResults.properties ||
    before.customCode !== after.customCode ||
    before.connections.connectionReferences !== after.connections.connectionReferences
  ) {
    return true;
  }
  return preservedIds.some(
    (id) =>
      getRecordEntry(before.operations.inputParameters, id) !== getRecordEntry(after.operations.inputParameters, id) ||
      getRecordEntry(before.operations.settings, id) !== getRecordEntry(after.operations.settings, id) ||
      getRecordEntry(before.operations.actionMetadata, id) !== getRecordEntry(after.operations.actionMetadata, id) ||
      getRecordEntry(before.connections.connectionsMapping, id) !== getRecordEntry(after.connections.connectionsMapping, id)
  );
};

const collectMergedDisplayEdgesByContainer = (
  mergedGraph: WorkflowNode,
  serializedNameToStoreId: Record<string, string>
): Record<string, WorkflowEdge[]> => {
  const hasRenames = Object.keys(serializedNameToStoreId).length > 0;
  const remapNodeId = (id: string): string => {
    if (!hasRenames) {
      return id;
    }
    if (serializedNameToStoreId[id]) {
      return serializedNameToStoreId[id];
    }
    const clean = removeIdTag(id);
    if (clean !== id && serializedNameToStoreId[clean]) {
      return `${serializedNameToStoreId[clean]}${id.slice(clean.length)}`;
    }
    return id;
  };

  const result: Record<string, WorkflowEdge[]> = {};
  const stack: WorkflowNode[] = [mergedGraph];
  while (stack.length > 0) {
    const container = stack.pop() as WorkflowNode;
    const containerId = remapNodeId(container.id);
    result[containerId] = (container.edges ?? []).map((edge) => {
      const source = remapNodeId(edge.source);
      const target = remapNodeId(edge.target);
      return source === edge.source && target === edge.target
        ? edge
        : {
            ...edge,
            id: getWorkflowEdgeId(source, target),
            source,
            target,
          };
    });
    for (const child of container.children ?? []) {
      if (child.children && child.children.length > 0) {
        stack.push(child);
      }
    }
  }
  return result;
};

/**
 * Recomputes the compare diff against the stored baseline workflow using the live edited draft state.
 * Preserves existing panel selection and editor focus for in-place edits; re-merges the graph only
 * when a baseline node was freshly deleted from the draft canvas so it appears as a Removed ghost.
 */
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
  const { mergedWorkflow, diff } = mergeDeserializedWorkflows(draftDeserialized, prodDeserialized);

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
    const renamedStoreIds = new Set<string>();
    const renamedTargetIds = new Set<string>();
    for (const [storeId, newName] of Object.entries(idReplacements)) {
      if (newName && storeId !== newName) {
        renamedStoreIds.add(storeId);
        renamedTargetIds.add(newName);
      }
    }
    const preserveExistingNodeIds = Object.keys(mergedWorkflow.actionData).filter(
      (nodeId) =>
        nodeId !== constants.NODE.TYPE.PLACEHOLDER_TRIGGER &&
        !isNodeRemovedInCompare(postSerializeState.compare, nodeId) &&
        diff.nodes[nodeId]?.status !== 'removed' &&
        !renamedStoreIds.has(nodeId) &&
        !renamedTargetIds.has(nodeId) &&
        Boolean(getRecordEntry(postSerializeState.workflow.operations, nodeId)) &&
        Boolean(getRecordEntry(postSerializeState.operations.operationInfo, nodeId)) &&
        Boolean(getRecordEntry(postSerializeState.operations.inputParameters, nodeId))
    );
    const beforeReloadGen = getActiveGraphLoadGeneration();
    const expectedReloadGen = beforeReloadGen + 1;
    let hydratedSnapshot: RootState | undefined;
    await (dispatch as AppDispatch)(
      initializeGraphState({
        workflowDefinition: mergedDraftForReload,
        runInstance: null,
        compareWorkflow: baselineWorkflow,
        compareLabels: postSerializeState.compare.labels,
        preserveExistingNodeIds,
        onMetadataReady: () => {
          const latestState = getState() as RootState;
          if (
            hydratedSnapshot &&
            !isStale(latestState, expectedReloadGen) &&
            hasPreservedOrNonOpDraftChanged(hydratedSnapshot, latestState, preserveExistingNodeIds)
          ) {
            (dispatch as AppDispatch)(recomputeCompareDiff());
          }
        },
      })
    );
    if (!isStale(getState() as RootState, expectedReloadGen)) {
      dispatch(setIsWorkflowDirty(true));
      hydratedSnapshot = getState() as RootState;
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
        ...postSerializeState.connections.connectionReferences,
        ...prodConnectionReferences,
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

  const mergedEdgesByContainer = collectMergedDisplayEdgesByContainer(mergedWorkflow.graph, serializedNameToStoreId);
  dispatch(syncCompareDisplayEdges(mergedEdgesByContainer));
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
