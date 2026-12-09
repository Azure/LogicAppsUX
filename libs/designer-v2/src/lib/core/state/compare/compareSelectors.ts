import { getRecordEntry, removeIdTag } from '@microsoft/logic-apps-shared';
import { createSelector } from '@reduxjs/toolkit';
import { useContext, useSyncExternalStore } from 'react';
import { ReactReduxContext, useSelector } from 'react-redux';
import type { Settings } from '../../actions/bjsworkflow/settings';
import type { RootState } from '../../store';
import {
  emptyNonWorkflowCounts,
  getEdgeCompareKey,
  getOrderedChangedNodeIds,
  type CompareStatus,
  type CompareSummary,
  type ConnectionReferenceCompareData,
  type EdgeCompareData,
  type NodeCompareData,
  type NonWorkflowCompareDiff,
  type NoteCompareData,
  type WorkflowParameterCompareData,
} from '../../utils/compare';
import type { NodeInputs } from '../operation/operationMetadataSlice';
import { DEFAULT_COMPARE_LABELS, type ResolvedCompareLabels } from './compareSlice';

const emptySummary: CompareSummary = {
  added: 0,
  modified: 0,
  removed: 0,
  unchanged: 0,
  edgeChanges: 0,
};

const defaultNonWorkflowCounts = emptyNonWorkflowCounts();
const emptyNotesMap: Record<string, NoteCompareData> = {};
const emptyParametersMap: Record<string, WorkflowParameterCompareData> = {};
const emptyConnectionsMap: Record<string, ConnectionReferenceCompareData> = {};
const noopSubscribe = () => () => undefined;

export const useIsCompareView = (): boolean => {
  return useSelector((state: RootState) => Boolean(state.compare?.isCompareView));
};

export const useIsCompareEditable = (): boolean => {
  return useSelector((state: RootState) =>
    Boolean(state.compare?.isCompareView && !state.designerOptions?.readOnly && !state.designerOptions?.isMonitoringView)
  );
};

export const useIsNodeCompareRemoved = (nodeId: string | undefined): boolean => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return false;
    }
    const data = getRecordEntry(state.compare.nodes, nodeId) ?? getRecordEntry(state.compare.nodes, removeIdTag(nodeId));
    return data?.status === 'removed';
  });
};

export const useCompareRevertVersion = (): number => {
  return useSelector((state: RootState) => state.compare?.revertVersion ?? 0);
};

// Uses ReactReduxContext + useSyncExternalStore so components rendered outside a Redux Provider
// (e.g. unit tests or standalone previews) safely fall back to DEFAULT_COMPARE_LABELS.
export const useCompareLabels = (): ResolvedCompareLabels => {
  const reduxContext = useContext(ReactReduxContext);
  const store = reduxContext?.store;
  const subscribe = store ? store.subscribe : noopSubscribe;
  const getSnapshot = () => (store?.getState() as RootState | undefined)?.compare?.labels ?? DEFAULT_COMPARE_LABELS;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

export const useCompareSummary = (): CompareSummary => {
  return useSelector((state: RootState) => state.compare?.summary ?? emptySummary);
};

const EMPTY_NODES: Record<string, NodeCompareData> = {};

export const useCompareNodes = (): Record<string, NodeCompareData> => {
  return useSelector((state: RootState) => state.compare?.nodes ?? EMPTY_NODES);
};

export const useNodeCompareData = (nodeId: string | undefined): NodeCompareData | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    return getRecordEntry(state.compare.nodes, nodeId) ?? getRecordEntry(state.compare.nodes, removeIdTag(nodeId));
  });
};

export const useNodeCompareStatus = (nodeId: string | undefined): CompareStatus | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    const data = getRecordEntry(state.compare.nodes, nodeId) ?? getRecordEntry(state.compare.nodes, removeIdTag(nodeId));
    return data?.status;
  });
};

export const useEdgeCompareData = (source: string | undefined, target: string | undefined): EdgeCompareData | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !source || !target) {
      return undefined;
    }
    return (
      state.compare.edges[getEdgeCompareKey(source, target)] ??
      state.compare.edges[getEdgeCompareKey(removeIdTag(source), removeIdTag(target))]
    );
  });
};

export const useEdgeCompareStatus = (source: string | undefined, target: string | undefined): CompareStatus | undefined => {
  return useEdgeCompareData(source, target)?.status;
};

export const useBeforeInputParameters = (nodeId: string | undefined): NodeInputs | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    return (
      getRecordEntry(state.compare.beforeInputParameters, nodeId) ??
      getRecordEntry(state.compare.beforeInputParameters, removeIdTag(nodeId))
    );
  });
};

export const useBeforeSettings = (nodeId: string | undefined): Settings | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    return getRecordEntry(state.compare.beforeSettings, nodeId) ?? getRecordEntry(state.compare.beforeSettings, removeIdTag(nodeId));
  });
};

export const useNoteCompareData = (noteId: string | undefined): NoteCompareData | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !noteId) {
      return undefined;
    }
    return state.compare.notes?.[noteId];
  });
};

export const useNoteCompareMap = (): Record<string, NoteCompareData> => {
  return useSelector((state: RootState) => (state.compare?.isCompareView ? (state.compare.notes ?? emptyNotesMap) : emptyNotesMap));
};

export const useWorkflowParameterCompareMap = (): Record<string, WorkflowParameterCompareData> => {
  return useSelector((state: RootState) =>
    state.compare?.isCompareView ? (state.compare.workflowParameters ?? emptyParametersMap) : emptyParametersMap
  );
};

export const useConnectionReferenceCompareMap = (): Record<string, ConnectionReferenceCompareData> => {
  return useSelector((state: RootState) =>
    state.compare?.isCompareView ? (state.compare.connectionReferences ?? emptyConnectionsMap) : emptyConnectionsMap
  );
};

export const useConnectionReferenceCompareData = (referenceKey: string | undefined): ConnectionReferenceCompareData | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !referenceKey) {
      return undefined;
    }
    return state.compare.connectionReferences?.[referenceKey];
  });
};

export const useNonWorkflowCompareCounts = (): NonWorkflowCompareDiff['counts'] => {
  return useSelector((state: RootState) => state.compare?.nonWorkflowCounts ?? defaultNonWorkflowCounts);
};

const emptyChangedNodeIds: string[] = [];

const selectOrderedChangedNodeIds = createSelector(
  (state: RootState) => state.compare?.isCompareView,
  (state: RootState) => state.workflow?.graph,
  (state: RootState) => state.compare?.nodes,
  (isCompareView, graph, nodes) => {
    if (!isCompareView || !nodes) {
      return emptyChangedNodeIds;
    }
    return getOrderedChangedNodeIds(graph, nodes);
  }
);

export const useOrderedChangedNodeIds = (): string[] => {
  return useSelector(selectOrderedChangedNodeIds);
};
