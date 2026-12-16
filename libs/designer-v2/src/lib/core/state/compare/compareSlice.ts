import type { Workflow } from '../../../common/models/workflow';
import type { Settings } from '../../actions/bjsworkflow/settings';
import { resetWorkflowState, setStateAfterUndoRedo } from '../global';
import type { UndoRedoPartialRootState } from '../undoRedo/undoRedoTypes';
import { replaceParameter, updateParameter } from '../workflowparameters/workflowparametersSlice';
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
import { createSlice, isDraft, original, type PayloadAction } from '@reduxjs/toolkit';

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
      state.nodes = action.payload.diff.nodes;
      state.edges = action.payload.diff.edges;
      state.summary = action.payload.diff.summary;
      state.notes = action.payload.nonWorkflowDiff?.notes ?? {};
      state.workflowParameters = action.payload.nonWorkflowDiff?.workflowParameters ?? {};
      state.connectionReferences = action.payload.nonWorkflowDiff?.connectionReferences ?? {};
      state.nonWorkflowCounts = action.payload.nonWorkflowDiff?.counts ?? emptyNonWorkflowCounts();
      if (!isSameBaseline) {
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
    restoreCompareRemovedNodes: (state, action: PayloadAction<string[]>) => {
      for (const nodeId of action.payload) {
        const existing = state.nodes[nodeId];
        if (existing?.status === 'removed') {
          state.nodes[nodeId] = {
            ...existing,
            status: 'unchanged',
            after: existing.before,
          };
        }
      }
    },
    restoreCompareRemovedWorkflowParameter: (state, action: PayloadAction<string>) => {
      const existing = state.workflowParameters[action.payload];
      if (existing?.status === 'removed') {
        state.workflowParameters[action.payload] = {
          ...existing,
          status: 'unchanged',
          after: existing.before,
        };
      }
    },
    restoreCompareRemovedNote: (state, action: PayloadAction<string>) => {
      const existing = state.notes[action.payload];
      if (existing?.status === 'removed') {
        state.notes[action.payload] = {
          ...existing,
          status: 'unchanged',
          after: existing.before,
        };
      }
    },
    restoreCompareRemovedConnectionReference: (state, action: PayloadAction<string>) => {
      const existing = state.connectionReferences[action.payload];
      if (existing?.status === 'removed') {
        state.connectionReferences[action.payload] = {
          ...existing,
          status: 'unchanged',
          after: existing.before,
        };
      }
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
    mergeCompareBaselineData: (
      state,
      action: PayloadAction<{
        beforeInputParameters?: Record<string, NodeInputs>;
        beforeSettings?: Record<string, Settings>;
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
    },
    bumpCompareRevertVersion: (state) => {
      state.revertVersion += 1;
    },
    clearCompareState: () => initialCompareState,
  },
  extraReducers: (builder) => {
    builder.addCase(resetWorkflowState, () => initialCompareState);
    // Clear removed status immediately when a live parameter is renamed or replaced to match a
    // previously removed baseline parameter name so serializeWorkflow / recomputeCompareDiff
    // do not keep excluding the live entry before the next diff pass completes.
    builder.addCase(updateParameter, (state, action) => {
      if (!state.isCompareView || action.payload.id.startsWith('__compare_removed__:')) {
        return;
      }
      const nextName = action.payload.newDefinition?.name;
      if (nextName && state.workflowParameters[nextName]?.status === 'removed') {
        state.workflowParameters[nextName] = {
          ...state.workflowParameters[nextName],
          status: 'modified',
        };
      }
    });
    builder.addCase(replaceParameter, (state, action) => {
      if (!state.isCompareView || action.payload.id.startsWith('__compare_removed__:')) {
        return;
      }
      const nextName = action.payload.definition?.name;
      if (nextName && state.workflowParameters[nextName]?.status === 'removed') {
        state.workflowParameters[nextName] = {
          ...state.workflowParameters[nextName],
          status: 'modified',
        };
      }
    });
    builder.addCase(setStateAfterUndoRedo, (state, action: PayloadAction<UndoRedoPartialRootState>) => {
      if (!state.isCompareView) {
        return;
      }
      const snapshotRemoved = action.payload.compareRemovedMembership;
      if (!snapshotRemoved) {
        return;
      }
      // Restore exact compare removed-membership from the undo/redo snapshot so undoing an
      // unrelated edit keeps baseline-only removed ghosts excluded from the draft, while
      // undoing a restore/delete accurately flips items between removed and live.
      const removedNodeIds = new Set(snapshotRemoved.nodeIds);
      for (const [nodeId, entry] of Object.entries(state.nodes)) {
        if (removedNodeIds.has(nodeId)) {
          if (entry.status !== 'removed') {
            state.nodes[nodeId] = { ...entry, status: 'removed' };
          }
        } else if (entry.status === 'removed') {
          state.nodes[nodeId] = { ...entry, status: 'unchanged' };
        }
      }
      const removedParamNames = new Set(snapshotRemoved.workflowParameterNames);
      for (const [paramName, entry] of Object.entries(state.workflowParameters)) {
        if (removedParamNames.has(paramName)) {
          if (entry.status !== 'removed') {
            state.workflowParameters[paramName] = { ...entry, status: 'removed' };
          }
        } else if (entry.status === 'removed') {
          state.workflowParameters[paramName] = { ...entry, status: 'unchanged' };
        }
      }
      const removedNoteIds = new Set(snapshotRemoved.noteIds);
      for (const [noteId, entry] of Object.entries(state.notes)) {
        if (removedNoteIds.has(noteId)) {
          if (entry.status !== 'removed') {
            state.notes[noteId] = { ...entry, status: 'removed' };
          }
        } else if (entry.status === 'removed') {
          state.notes[noteId] = { ...entry, status: 'unchanged' };
        }
      }
      const removedConnRefKeys = new Set(snapshotRemoved.connectionReferenceKeys);
      for (const [refKey, entry] of Object.entries(state.connectionReferences)) {
        if (removedConnRefKeys.has(refKey)) {
          if (entry.status !== 'removed') {
            state.connectionReferences[refKey] = { ...entry, status: 'removed' };
          }
        } else if (entry.status === 'removed') {
          state.connectionReferences[refKey] = { ...entry, status: 'unchanged' };
        }
      }
    });
  },
});

export const {
  setCompareState,
  updateCompareDiff,
  restoreCompareRemovedNodes,
  restoreCompareRemovedWorkflowParameter,
  restoreCompareRemovedNote,
  restoreCompareRemovedConnectionReference,
  setCompareBaselineData,
  mergeCompareBaselineData,
  bumpCompareRevertVersion,
  clearCompareState,
} = compareSlice.actions;

export default compareSlice.reducer;
