import { createSelector } from '@reduxjs/toolkit';
import { getRecordEntry } from '@microsoft/logic-apps-shared';
import commonConstants from '../../../common/constants';
import type { RootState } from '../../store';
import { isNodeRemovedInCompare } from '../../utils/compare/compareFilters';
import { projectCompareOverlayGraph } from '../../utils/compare/workflowDiff';
import type { Operations } from '../workflow/workflowInterfaces';

export const getEffectiveOperationEntry = <T>(
  compare: RootState['compare'],
  nodeId: string,
  draft: Record<string, T> | undefined,
  baseline: Record<string, T> | undefined
): T | undefined => getRecordEntry(isNodeRemovedInCompare(compare, nodeId) ? baseline : draft, nodeId);

export const selectEffectiveCompareOverlay = createSelector(
  [
    (state: RootState) => state.workflow?.graph,
    (state: RootState) => state.workflow?.nodesMetadata,
    (state: RootState) => state.compare?.isCompareView,
    (state: RootState) => state.compare?.baselineDeserialized?.graph,
    (state: RootState) => state.compare?.baselineDeserialized?.nodesMetadata,
    (state: RootState) => Boolean(state.compare?.isCompareView) && !state.designerOptions?.readOnly,
  ],
  (graph, nodesMetadata, isCompareView, baselineGraph, baselineNodesMetadata, preserveDraftPlaceholderTrigger) => {
    if (!isCompareView || !graph || !baselineGraph || !baselineNodesMetadata) {
      return undefined;
    }
    return projectCompareOverlayGraph(
      { graph, nodesMetadata },
      { graph: baselineGraph, nodesMetadata: baselineNodesMetadata },
      { preserveDraftPlaceholderTrigger }
    );
  }
);

export const selectEffectiveWorkflowGraph = createSelector(
  [selectEffectiveCompareOverlay, (state: RootState) => state.workflow?.graph],
  (overlay, graph) => overlay?.graph ?? graph
);

export const selectEffectiveOperations = createSelector(
  [
    (state: RootState) => state.workflow?.operations,
    (state: RootState) => state.workflow?.nodesMetadata,
    (state: RootState) => state.compare?.isCompareView,
    (state: RootState) => state.compare?.baselineDeserialized?.actionData,
    (state: RootState) => state.compare?.baselineDeserialized?.nodesMetadata,
    (state: RootState) => Boolean(state.compare?.isCompareView) && !state.designerOptions?.readOnly,
  ],
  (operations, nodesMetadata, isCompareView, baselineActionData, baselineNodesMetadata, preserveDraftPlaceholderTrigger) => {
    if (!isCompareView || !baselineActionData) {
      return operations;
    }
    const merged: Operations = {
      ...baselineActionData,
      ...operations,
    };
    const draftHasRealTrigger = Object.entries(nodesMetadata ?? {}).some(
      ([id, meta]) => meta?.isTrigger && id !== commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER
    );
    const baselineHasRealTrigger = Object.entries(baselineNodesMetadata ?? {}).some(
      ([id, meta]) => meta?.isTrigger && id !== commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER
    );
    if (draftHasRealTrigger || (baselineHasRealTrigger && !preserveDraftPlaceholderTrigger)) {
      delete merged[commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER];
    }
    return merged;
  }
);

export const selectEffectiveNodesMetadata = createSelector(
  [selectEffectiveCompareOverlay, (state: RootState) => state.workflow?.nodesMetadata],
  (overlay, nodesMetadata) => overlay?.nodesMetadata ?? nodesMetadata
);
