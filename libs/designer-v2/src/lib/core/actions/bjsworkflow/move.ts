import type { MoveNodePayload } from '../../parsers/moveNodeInWorkflow';
import { isWorkflowEditLocked } from '../../state/designerOptions/workflowEditLock';
import { moveNode } from '../../state/workflow/workflowSlice';
import type { RootState } from '../../store';
import { getRemovedCompareNodeIds, isNodeOrAncestorRemovedInCompare } from '../../utils/compare';
import { updateAllUpstreamNodes } from './initialize';
import { createAsyncThunk } from '@reduxjs/toolkit';

export const moveOperation = createAsyncThunk('moveOperation', async (movePayload: MoveNodePayload, { dispatch, getState }) => {
  const state = getState() as RootState;
  const nodesMetadata = state.workflow?.nodesMetadata;
  if (
    (state.designerOptions && isWorkflowEditLocked(state.designerOptions)) ||
    isNodeOrAncestorRemovedInCompare(state.compare, nodesMetadata, movePayload.nodeId) ||
    isNodeOrAncestorRemovedInCompare(state.compare, nodesMetadata, movePayload.oldGraphId) ||
    isNodeOrAncestorRemovedInCompare(state.compare, nodesMetadata, movePayload.newGraphId) ||
    isNodeOrAncestorRemovedInCompare(state.compare, nodesMetadata, movePayload.relationshipIds?.graphId) ||
    isNodeOrAncestorRemovedInCompare(state.compare, nodesMetadata, movePayload.relationshipIds?.parentId) ||
    isNodeOrAncestorRemovedInCompare(state.compare, nodesMetadata, movePayload.relationshipIds?.childId)
  ) {
    return;
  }

  const compareRemovedNodeIds = state.compare?.isCompareView ? Array.from(getRemovedCompareNodeIds(state.compare)) : undefined;
  dispatch(moveNode({ ...movePayload, compareRemovedNodeIds }));
  updateAllUpstreamNodes(getState() as RootState, dispatch);

  // Update settings for children + parents

  return;
});
