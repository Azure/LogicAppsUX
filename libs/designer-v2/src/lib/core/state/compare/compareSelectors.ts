import { getIntl, getRecordEntry, removeIdTag } from '@microsoft/logic-apps-shared';
import { createSelector } from '@reduxjs/toolkit';
import { useContext, useMemo, useSyncExternalStore } from 'react';
import { IntlContext } from 'react-intl';
import { ReactReduxContext, useSelector } from 'react-redux';
import type { Settings } from '../../actions/bjsworkflow/settings';
import type { RootState } from '../../store';
import { isNodeOrAncestorRemovedInCompare, isNodeRemovedInCompare } from '../../utils/compare/compareFilters';
import { emptyNonWorkflowCounts } from '../../utils/compare/nonWorkflowDiff';
import {
  getEdgeCompareKey,
  type CompareStatus,
  type CompareSummary,
  type ConnectionReferenceCompareData,
  type EdgeCompareData,
  type NodeCompareData,
  type NonWorkflowCompareDiff,
  type NoteCompareData,
  type WorkflowParameterCompareData,
} from '../../utils/compare/types';
import { getOrderedChangedNodeIds } from '../../utils/compare/workflowDiff';
import type { NodeInputs } from '../operation/operationMetadataSlice';
import { useReadOnly } from '../designerOptions/designerOptionsSelectors';
import { selectEffectiveWorkflowGraph } from './compareOverlaySelectors';
import type { CompareLabels, ResolvedCompareLabels } from './compareSlice';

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
const emptyCompareLabels: CompareLabels = {};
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
  return useSelector((state: RootState) => Boolean(nodeId && isNodeRemovedInCompare(state.compare, nodeId)));
};

export const useIsNodeOrAncestorRemovedInCompare = (nodeId: string | undefined): boolean => {
  return useSelector((state: RootState) =>
    Boolean(nodeId && isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, nodeId))
  );
};

export const useIsNodeReadOnly = (nodeId?: string, parentNodeId?: string): boolean => {
  const isReadOnly = useReadOnly();
  const isCompareRemoved = useSelector((state: RootState) =>
    Boolean(
      isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, nodeId) ||
        isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, parentNodeId)
    )
  );
  return isReadOnly || isCompareRemoved;
};

export const useCompareRevertVersion = (): number => {
  return useSelector((state: RootState) => state.compare?.revertVersion ?? 0);
};

// Uses ReactReduxContext + useSyncExternalStore and IntlContext ?? getIntl() so components
// rendered outside a Redux Provider or IntlProvider (e.g. unit tests or standalone previews)
// safely fall back to localized default labels while reacting to locale changes when mounted
// inside IntlProvider.
export const useCompareLabels = (): ResolvedCompareLabels => {
  const reduxContext = useContext(ReactReduxContext);
  const store = reduxContext?.store;
  const subscribe = store ? store.subscribe : noopSubscribe;
  const getSnapshot = () => (store?.getState() as RootState | undefined)?.compare?.labels ?? emptyCompareLabels;
  const labelOverrides = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const intl = useContext(IntlContext) ?? getIntl();

  return useMemo(() => {
    const defaultBeforeLabel = intl.formatMessage({
      defaultMessage: 'Production',
      id: 'w1Zlwh',
      description: 'Default label for the baseline (production) workflow in compare view',
    });
    const defaultAfterLabel = intl.formatMessage({
      defaultMessage: 'Draft',
      id: 'qpjV4A',
      description: 'Default label for the target (draft) workflow in compare view',
    });
    return {
      beforeLabel: labelOverrides.beforeLabel?.trim() || defaultBeforeLabel,
      afterLabel: labelOverrides.afterLabel?.trim() || defaultAfterLabel,
    };
  }, [intl, labelOverrides.beforeLabel, labelOverrides.afterLabel]);
};

export const useCompareSummary = (): CompareSummary => {
  return useSelector((state: RootState) => state.compare?.summary ?? emptySummary);
};

const EMPTY_NODES: Record<string, NodeCompareData> = {};
const EMPTY_EDGES: Record<string, EdgeCompareData> = {};

export const useCompareNodes = (): Record<string, NodeCompareData> => {
  return useSelector((state: RootState) => state.compare?.nodes ?? EMPTY_NODES);
};

export const useCompareEdges = (): Record<string, EdgeCompareData> => {
  return useSelector((state: RootState) => (state.compare?.isCompareView ? state.compare.edges : EMPTY_EDGES));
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
  selectEffectiveWorkflowGraph,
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
