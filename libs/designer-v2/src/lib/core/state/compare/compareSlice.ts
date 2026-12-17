import type { ConnectionMapping, Workflow } from '../../../common/models/workflow';
import type { Settings } from '../../actions/bjsworkflow/settings';
import type { NodeStaticResults } from '../../actions/bjsworkflow/staticresults';
import type { DeserializedWorkflow } from '../../parsers/BJSWorkflow/BJSDeserializer';
import type { WorkflowNode } from '../../parsers/models/workflowNode';
import { resetWorkflowState } from '../global';
import type { NodeDependencies, NodeInputs, NodeOperation } from '../operation/operationMetadataSlice';
import { updateNodeSizes } from '../workflow/workflowSlice';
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
import type { NodeOutputs } from '@microsoft/logic-apps-shared';
import { createSlice, isDraft, original, type PayloadAction } from '@reduxjs/toolkit';

export interface CompareLabels {
  beforeLabel?: string;
  afterLabel?: string;
}

export interface ResolvedCompareLabels {
  beforeLabel: string;
  afterLabel: string;
}

export interface CompareBaselineOverlayMetadata {
  operationInfo: Record<string, NodeOperation>;
  operationMetadata: Record<string, { brandColor: string; iconUri: string }>;
  outputParameters: Record<string, NodeOutputs>;
  staticResults: Record<string, NodeStaticResults>;
  dependencies: Record<string, NodeDependencies>;
  connectionsMapping: ConnectionMapping;
}

export const emptyBaselineOverlayMetadata = (): CompareBaselineOverlayMetadata => ({
  operationInfo: {},
  operationMetadata: {},
  outputParameters: {},
  staticResults: {},
  dependencies: {},
  connectionsMapping: {},
});

export interface CompareState {
  isCompareView: boolean;
  labels: CompareLabels;
  baselineWorkflow?: Workflow;
  /** Deserialized baseline workflow kept outside `state.workflow` and projected as a read-only overlay. */
  baselineDeserialized?: DeserializedWorkflow;
  /** Read-only metadata for baseline operations so removed ghost cards/panels render without polluting live Redux slices. */
  baselineMetadata: CompareBaselineOverlayMetadata;
  nodes: Record<string, NodeCompareData>;
  edges: Record<string, EdgeCompareData>;
  summary: CompareSummary;
  notes: Record<string, NoteCompareData>;
  workflowParameters: Record<string, WorkflowParameterCompareData>;
  connectionReferences: Record<string, ConnectionReferenceCompareData>;
  nonWorkflowCounts: NonWorkflowCompareDiff['counts'];
  beforeInputParameters: Record<string, NodeInputs>;
  beforeSettings: Record<string, Settings>;
  /** Incremented after compare revert actions so uncontrolled editors remount with baseline values. */
  revertVersion: number;
  /** Monotonically incremented whenever the compare diff updates so pinned subtree previews refresh. */
  diffRevision: number;
}

const emptySummary: CompareSummary = {
  added: 0,
  modified: 0,
  removed: 0,
  unchanged: 0,
  edgeChanges: 0,
};

const updateBaselineGraphNodeDimensions = (nodes: WorkflowNode[] | undefined, sizeById: Map<string, { width: number; height: number }>) => {
  if (!nodes || sizeById.size === 0) {
    return;
  }
  for (const node of nodes) {
    const dims = sizeById.get(node.id);
    if (dims) {
      node.width = dims.width;
      node.height = dims.height;
      node.dimensionsObserved = true;
    }
    if (node.children) {
      updateBaselineGraphNodeDimensions(node.children, sizeById);
    }
  }
};

export const initialCompareState: CompareState = {
  isCompareView: false,
  labels: {},
  baselineWorkflow: undefined,
  baselineDeserialized: undefined,
  baselineMetadata: emptyBaselineOverlayMetadata(),
  nodes: {},
  edges: {},
  summary: emptySummary,
  notes: {},
  workflowParameters: {},
  connectionReferences: {},
  nonWorkflowCounts: emptyNonWorkflowCounts(),
  beforeInputParameters: {},
  beforeSettings: {},
  revertVersion: 0,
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
        baselineDeserialized?: DeserializedWorkflow;
      }>
    ) => {
      const prevBaseline =
        state.baselineWorkflow && isDraft(state.baselineWorkflow) ? original(state.baselineWorkflow) : state.baselineWorkflow;
      const isSameBaseline =
        Boolean(state.isCompareView) &&
        Boolean(action.payload.isCompareView) &&
        prevBaseline !== undefined &&
        prevBaseline === action.payload.baselineWorkflow;
      state.isCompareView = action.payload.isCompareView;
      const beforeLabel = action.payload.labels?.beforeLabel?.trim() || undefined;
      const afterLabel = action.payload.labels?.afterLabel?.trim() || undefined;
      state.labels = {
        ...(beforeLabel ? { beforeLabel } : {}),
        ...(afterLabel ? { afterLabel } : {}),
      };
      state.baselineWorkflow = action.payload.baselineWorkflow;
      if (action.payload.baselineDeserialized !== undefined) {
        state.baselineDeserialized = action.payload.baselineDeserialized;
      } else if (!isSameBaseline) {
        state.baselineDeserialized = undefined;
      }
      state.nodes = action.payload.diff.nodes;
      state.edges = action.payload.diff.edges;
      state.summary = action.payload.diff.summary;
      state.notes = action.payload.nonWorkflowDiff?.notes ?? {};
      state.workflowParameters = action.payload.nonWorkflowDiff?.workflowParameters ?? {};
      state.connectionReferences = action.payload.nonWorkflowDiff?.connectionReferences ?? {};
      state.nonWorkflowCounts = action.payload.nonWorkflowDiff?.counts ?? emptyNonWorkflowCounts();
      if (!isSameBaseline) {
        state.baselineMetadata = emptyBaselineOverlayMetadata();
        state.beforeInputParameters = {};
        state.beforeSettings = {};
      }
      state.diffRevision += 1;
    },
    updateCompareDiff: (
      state,
      action: PayloadAction<{
        diff: CompareDiffResult;
        nonWorkflowDiff?: NonWorkflowCompareDiff;
      }>
    ) => {
      if (!state.isCompareView) {
        return;
      }
      state.nodes = action.payload.diff.nodes;
      state.edges = action.payload.diff.edges;
      state.summary = action.payload.diff.summary;
      if (action.payload.nonWorkflowDiff) {
        state.notes = action.payload.nonWorkflowDiff.notes;
        state.workflowParameters = action.payload.nonWorkflowDiff.workflowParameters;
        state.connectionReferences = action.payload.nonWorkflowDiff.connectionReferences;
        state.nonWorkflowCounts = action.payload.nonWorkflowDiff.counts;
      }
      state.diffRevision += 1;
    },
    setCompareBaselineData: (
      state,
      action: PayloadAction<{
        beforeInputParameters: Record<string, NodeInputs>;
        beforeSettings: Record<string, Settings>;
        baselineMetadata?: CompareBaselineOverlayMetadata;
      }>
    ) => {
      state.beforeInputParameters = action.payload.beforeInputParameters;
      state.beforeSettings = action.payload.beforeSettings;
      if (action.payload.baselineMetadata) {
        state.baselineMetadata = action.payload.baselineMetadata;
      }
    },
    mergeCompareBaselineData: (
      state,
      action: PayloadAction<{
        beforeInputParameters?: Record<string, NodeInputs>;
        beforeSettings?: Record<string, Settings>;
        baselineMetadata?: Partial<CompareBaselineOverlayMetadata>;
      }>
    ) => {
      if (!state.isCompareView) {
        return;
      }
      if (action.payload.beforeInputParameters) {
        state.beforeInputParameters = {
          ...state.beforeInputParameters,
          ...action.payload.beforeInputParameters,
        };
      }
      if (action.payload.beforeSettings) {
        state.beforeSettings = {
          ...state.beforeSettings,
          ...action.payload.beforeSettings,
        };
      }
      if (action.payload.baselineMetadata) {
        const incoming = action.payload.baselineMetadata;
        if (incoming.operationInfo) {
          state.baselineMetadata.operationInfo = { ...state.baselineMetadata.operationInfo, ...incoming.operationInfo };
        }
        if (incoming.operationMetadata) {
          state.baselineMetadata.operationMetadata = { ...state.baselineMetadata.operationMetadata, ...incoming.operationMetadata };
        }
        if (incoming.outputParameters) {
          state.baselineMetadata.outputParameters = { ...state.baselineMetadata.outputParameters, ...incoming.outputParameters };
        }
        if (incoming.staticResults) {
          state.baselineMetadata.staticResults = { ...state.baselineMetadata.staticResults, ...incoming.staticResults };
        }
        if (incoming.dependencies) {
          state.baselineMetadata.dependencies = { ...state.baselineMetadata.dependencies, ...incoming.dependencies };
        }
        if (incoming.connectionsMapping) {
          state.baselineMetadata.connectionsMapping = { ...state.baselineMetadata.connectionsMapping, ...incoming.connectionsMapping };
        }
      }
    },
    bumpCompareRevertVersion: (state) => {
      state.revertVersion += 1;
    },
    clearCompareState: () => initialCompareState,
  },
  extraReducers: (builder) => {
    builder.addCase(resetWorkflowState, () => initialCompareState);
    builder.addCase(updateNodeSizes, (state, action) => {
      if (!state.isCompareView || !state.baselineDeserialized?.graph?.children) {
        return;
      }
      const sizeById = new Map<string, { width: number; height: number }>();
      for (const change of action.payload) {
        if (change.type === 'dimensions' && change.dimensions?.width && change.dimensions?.height) {
          sizeById.set(change.id, { width: change.dimensions.width, height: change.dimensions.height });
        }
      }
      if (sizeById.size > 0) {
        updateBaselineGraphNodeDimensions(state.baselineDeserialized.graph.children, sizeById);
      }
    });
  },
});

export const {
  setCompareState,
  updateCompareDiff,
  setCompareBaselineData,
  mergeCompareBaselineData,
  bumpCompareRevertVersion,
  clearCompareState,
} = compareSlice.actions;

export default compareSlice.reducer;
