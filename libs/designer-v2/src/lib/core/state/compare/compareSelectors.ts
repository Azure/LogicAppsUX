import { removeIdTag } from '@microsoft/logic-apps-shared';
import { useSelector } from 'react-redux';
import type { Settings } from '../../actions/bjsworkflow/settings';
import type { RootState } from '../../store';
import {
  emptyNonWorkflowCounts,
  getEdgeCompareKey,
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

export const useIsCompareView = (): boolean => {
  return useSelector((state: RootState) => Boolean(state.compare?.isCompareView));
};

export const useCompareSummary = (): CompareSummary => {
  return useSelector((state: RootState) => state.compare?.summary ?? emptySummary);
};

export const useNodeCompareData = (nodeId: string | undefined): NodeCompareData | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    return state.compare.nodes[nodeId] ?? state.compare.nodes[removeIdTag(nodeId)];
  });
};

export const useNodeCompareStatus = (nodeId: string | undefined): CompareStatus | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    const data = state.compare.nodes[nodeId] ?? state.compare.nodes[removeIdTag(nodeId)];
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
    return state.compare.beforeInputParameters?.[nodeId] ?? state.compare.beforeInputParameters?.[removeIdTag(nodeId)];
  });
};

export const useBeforeSettings = (nodeId: string | undefined): Settings | undefined => {
  return useSelector((state: RootState) => {
    if (!state.compare?.isCompareView || !nodeId) {
      return undefined;
    }
    return state.compare.beforeSettings?.[nodeId] ?? state.compare.beforeSettings?.[removeIdTag(nodeId)];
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
