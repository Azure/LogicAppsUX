import type { Workflow } from '../../../common/models/workflow';
import type { Settings } from '../../actions/bjsworkflow/settings';
import { resetWorkflowState } from '../global';
import type { NodeInputs } from '../operation/operationMetadataSlice';
import {
  emptyNonWorkflowCounts,
  type CompareDiffResult,
  type CompareSummary,
  type ConnectionReferenceCompareData,
  type EdgeCompareData,
  type NodeCompareData,
  type NonWorkflowCompareDiff,
  type NoteCompareData,
  type WorkflowParameterCompareData,
} from '../../utils/compare';
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export interface CompareLabels {
  beforeLabel?: string;
  afterLabel?: string;
}

export interface ResolvedCompareLabels {
  beforeLabel: string;
  afterLabel: string;
}

export interface CompareState {
  isCompareView: boolean;
  labels: CompareLabels;
  baselineWorkflow?: Workflow;
  nodes: Record<string, NodeCompareData>;
  edges: Record<string, EdgeCompareData>;
  summary: CompareSummary;
  notes: Record<string, NoteCompareData>;
  workflowParameters: Record<string, WorkflowParameterCompareData>;
  connectionReferences: Record<string, ConnectionReferenceCompareData>;
  nonWorkflowCounts: NonWorkflowCompareDiff['counts'];
  beforeInputParameters: Record<string, NodeInputs>;
  beforeSettings: Record<string, Settings>;
  /** Monotonically incremented whenever compare state is loaded so code previews refresh. */
  diffRevision: number;
}

const emptySummary: CompareSummary = {
  added: 0,
  modified: 0,
  removed: 0,
  unchanged: 0,
  edgeChanges: 0,
};

export const initialCompareState: CompareState = {
  isCompareView: false,
  labels: {},
  baselineWorkflow: undefined,
  nodes: {},
  edges: {},
  summary: emptySummary,
  notes: {},
  workflowParameters: {},
  connectionReferences: {},
  nonWorkflowCounts: emptyNonWorkflowCounts(),
  beforeInputParameters: {},
  beforeSettings: {},
  diffRevision: 0,
};

export const compareSlice = createSlice({
  name: 'compare',
  initialState: initialCompareState,
  reducers: {
    setCompareState: (
      state,
      action: PayloadAction<{
        isCompareView: boolean;
        diff: CompareDiffResult;
        nonWorkflowDiff?: NonWorkflowCompareDiff;
        labels?: CompareLabels;
        baselineWorkflow?: Workflow;
      }>
    ) => {
      state.isCompareView = action.payload.isCompareView;
      const beforeLabel = action.payload.labels?.beforeLabel?.trim() || undefined;
      const afterLabel = action.payload.labels?.afterLabel?.trim() || undefined;
      state.labels = {
        ...(beforeLabel ? { beforeLabel } : {}),
        ...(afterLabel ? { afterLabel } : {}),
      };
      state.baselineWorkflow = action.payload.baselineWorkflow;
      state.nodes = action.payload.diff.nodes;
      state.edges = action.payload.diff.edges;
      state.summary = action.payload.diff.summary;
      state.notes = action.payload.nonWorkflowDiff?.notes ?? {};
      state.workflowParameters = action.payload.nonWorkflowDiff?.workflowParameters ?? {};
      state.connectionReferences = action.payload.nonWorkflowDiff?.connectionReferences ?? {};
      state.nonWorkflowCounts = action.payload.nonWorkflowDiff?.counts ?? emptyNonWorkflowCounts();
      state.beforeInputParameters = {};
      state.beforeSettings = {};
      state.diffRevision += 1;
    },
    setCompareBaselineData: (
      state,
      action: PayloadAction<{
        beforeInputParameters: Record<string, NodeInputs>;
        beforeSettings: Record<string, Settings>;
      }>
    ) => {
      state.beforeInputParameters = action.payload.beforeInputParameters;
      state.beforeSettings = action.payload.beforeSettings;
    },
    clearCompareState: () => initialCompareState,
  },
  extraReducers: (builder) => {
    builder.addCase(resetWorkflowState, () => initialCompareState);
  },
});

export const { setCompareState, setCompareBaselineData, clearCompareState } = compareSlice.actions;

export default compareSlice.reducer;
