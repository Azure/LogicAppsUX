import type { Workflow } from '../../../common/models/workflow';
import { addForeachToNode } from '../../../core/utils/loops';
import type { PendingFoundryUpdate } from '../../actions/bjsworkflow/foundryUpdates';
import type { RootState } from '../../store';
import { updateParameterAndDependencies } from '../../utils/parameters/helper';
import { updateStaticResults } from '../operation/operationMetadataSlice';
import {
  addAgentTool,
  addRunAfter,
  addNode,
  addSwitchCase,
  moveNode,
  pasteNode,
  removeRunAfter,
  replaceId,
  updateRunAfter,
} from '../workflow/workflowSlice';

export const HISTORY_TRANSACTION_META = 'historyTransaction';

export interface StateHistory {
  past: StateHistoryItem[];
  future: StateHistoryItem[];
  // Toggle whenever undo/redo is clicked. This is needed to re-render parameter panel on undo/redo
  undoRedoClickToggle: number;
  // Counts in-flight multi-step mutations (e.g. Shared Duplicate) that own a single undo checkpoint,
  // blocking Undo/Redo and overlapping batches until the transaction settles.
  activeHistoryTransactions?: number;
  // On undo/redo, we don't want to lose track of what the edited panel was for past/future state when we change the current state
  currentEditedPanelTab?: string;
  currentEditedPanelNode?: string;
  // Tracks whether the stored history belongs to Compare view and which baseline it targets,
  // so toggling between Designer and Compare (or switching baselines) resets incompatible snapshots.
  isCompareHistory?: boolean;
  compareBaseline?: Workflow;
}

export const UNDO_REDO_SLICE_NAMES = [
  'connections',
  'customCode',
  'operations',
  'panel',
  'settings',
  'staticResults',
  'tokens',
  'workflow',
  'workflowParameters',
  'notes',
] as const;

export type UndoRedoSliceName = (typeof UNDO_REDO_SLICE_NAMES)[number];

// Per-slice compressed data. Absent entries mean the slice was unchanged from the previous snapshot.
export type CompressedSliceMap = Partial<Record<UndoRedoSliceName, Uint8Array>>;

export interface CompareRemovedMembership {
  nodeIds: string[];
  workflowParameterNames: string[];
  noteIds: string[];
  connectionReferenceKeys: string[];
}

export interface StateHistoryItem {
  compressedSlices: CompressedSliceMap;
  compareRemovedMembership?: CompareRemovedMembership;
  // Snapshot of queued Foundry agent model/instruction updates so Undo/Redo restores or discards them cleanly.
  pendingFoundryUpdates?: Record<string, PendingFoundryUpdate>;
  // Set when captured while a graph reload/re-merge hydration was still in flight,
  // so restoring this snapshot rehydrates operation metadata from `workflow.operations`.
  requiresMetadataRehydration?: boolean;
  // Track which panel triggered the state save to set it back on undo/redo to show users where the change was.
  editedPanelTab?: string;
  editedPanelNode?: string;
}

// Omitted slices: designerView, designerOptions, dev, undoRedo
export type UndoRedoPartialRootState = Pick<RootState, UndoRedoSliceName> & {
  compareRemovedMembership?: CompareRemovedMembership;
};

export const undoableWorkflowActionTypes = [
  addNode,
  moveNode,
  addSwitchCase,
  addAgentTool,
  addForeachToNode.pending,
  pasteNode,
  updateRunAfter,
  removeRunAfter,
  addRunAfter,
  /**
   * Following operations trigger state save outside of middleware:
   * 1. Delete node operations are tracked through DeleteModal since there are different delete actions for different node types
   * 2. updateParameterConditionalVisibility is tracked through settingsection to avoid storing multiple states on hide/show all
   */
].map((action) => action.type);

export const undoablePanelActionTypes = [
  replaceId,
  updateParameterAndDependencies.pending,
  updateStaticResults,
  /*
   * The following two actions are not triggering state saves since they are dispatched for each keystroke for text input
   * updateNodeSettings // Settings tab - settings text field dispatches updateNodeSettings on change (i.e. on each keystroke)
   * setNodeDescription, // Add a description - onCommentChange in nodeDetailsPanel
   */
].map((action) => action.type);

export const undoableActionTypes = undoableWorkflowActionTypes.concat(undoablePanelActionTypes, [
  'updateNodeConnectionExpression/pending',
  'updateNodeConnection/pending',
  'pasteScopeOperation/pending',
]);
