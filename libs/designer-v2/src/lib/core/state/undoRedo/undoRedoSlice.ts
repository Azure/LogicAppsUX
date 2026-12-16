import { createSlice, original, type PayloadAction } from '@reduxjs/toolkit';
import { clearCompareState, setCompareState } from '../compare/compareSlice';
import { resetWorkflowState } from '../global';
import { initWorkflowSpec } from '../workflow/workflowSlice';
import { HISTORY_TRANSACTION_META, type StateHistory, type StateHistoryItem } from './undoRedoTypes';

export const initialState: StateHistory = {
  past: [],
  future: [],
  undoRedoClickToggle: 0,
  activeHistoryTransactions: 0,
  isCompareHistory: false,
  compareBaseline: undefined,
};

export const undoRedoSlice = createSlice({
  name: 'undoRedo',
  initialState,
  reducers: {
    beginHistoryTransaction: (state) => {
      state.activeHistoryTransactions = (state.activeHistoryTransactions ?? 0) + 1;
    },
    endHistoryTransaction: (state) => {
      state.activeHistoryTransactions = Math.max(0, (state.activeHistoryTransactions ?? 0) - 1);
    },
    saveStateToHistory: (state, action: PayloadAction<{ stateHistoryItem: StateHistoryItem; limit: number }>) => {
      state.past = [
        ...(state.past.length < action.payload.limit ? state.past : state.past.slice(1, state.past.length)),
        { ...action.payload.stateHistoryItem },
      ];
      state.future = [];
      state.currentEditedPanelTab = undefined;
      state.currentEditedPanelNode = undefined;
    },
    updateStateHistoryOnUndoClick: (state, action: PayloadAction<StateHistoryItem>) => {
      // Add current edited panel details to state being added to history
      const newStateItem: StateHistoryItem = {
        compressedSlices: action.payload.compressedSlices,
        ...(action.payload.compareRemovedMembership ? { compareRemovedMembership: action.payload.compareRemovedMembership } : {}),
        ...(action.payload.pendingFoundryUpdates ? { pendingFoundryUpdates: action.payload.pendingFoundryUpdates } : {}),
        ...(action.payload.requiresMetadataRehydration ? { requiresMetadataRehydration: true } : {}),
        editedPanelTab: state.currentEditedPanelTab,
        editedPanelNode: state.currentEditedPanelNode,
      };

      // Update current edited panel details to the one from the state we are undoing to
      // This ensures we don't lose track of edited panel details on undo/redo click when state is updated
      state.currentEditedPanelTab = state.past[state.past.length - 1].editedPanelTab;
      state.currentEditedPanelNode = state.past[state.past.length - 1].editedPanelNode;
      state.past = state.past.slice(0, state.past.length - 1);
      state.future = [newStateItem, ...state.future];
      state.undoRedoClickToggle = state.undoRedoClickToggle === 0 ? 1 : 0;
    },
    updateStateHistoryOnRedoClick: (state, action: PayloadAction<StateHistoryItem>) => {
      // Add current edited panel details to state being added to history
      const newStateItem: StateHistoryItem = {
        compressedSlices: action.payload.compressedSlices,
        ...(action.payload.compareRemovedMembership ? { compareRemovedMembership: action.payload.compareRemovedMembership } : {}),
        ...(action.payload.pendingFoundryUpdates ? { pendingFoundryUpdates: action.payload.pendingFoundryUpdates } : {}),
        ...(action.payload.requiresMetadataRehydration ? { requiresMetadataRehydration: true } : {}),
        editedPanelTab: state.currentEditedPanelTab,
        editedPanelNode: state.currentEditedPanelNode,
      };

      // Update current edited panel details to the one from the state we are redoing to
      // This ensures we don't lose track of edited panel details on undo/redo click when state is updated
      state.currentEditedPanelTab = state.future[0].editedPanelTab;
      state.currentEditedPanelNode = state.future[0].editedPanelNode;
      state.future = state.future.slice(1);
      state.past = [...state.past, newStateItem];
      state.undoRedoClickToggle = state.undoRedoClickToggle === 0 ? 1 : 0;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(resetWorkflowState, () => initialState);
    // Host workflow reloads replace the graph without always dispatching resetWorkflowState;
    // clear any in-flight history transaction counter so Undo/Redo/Duplicate cannot stay locked,
    // while leaving internal transaction-owned reloads (e.g. Compare re-merge) intact.
    builder.addCase(initWorkflowSpec, (state, action) => {
      if (!(action as { meta?: Record<string, unknown> }).meta?.[HISTORY_TRANSACTION_META]) {
        state.activeHistoryTransactions = 0;
      }
    });
    // Clear undo/redo history when entering Compare view or switching to a different baseline,
    // while preserving history across in-place Compare reloads against the same baseline.
    builder.addCase(setCompareState, (state, action) => {
      const nextIsCompare = Boolean(action.payload.isCompareView);
      const nextBaseline = action.payload.baselineWorkflow;
      const prevBaseline = state.compareBaseline ? original(state.compareBaseline) : undefined;
      if (Boolean(state.isCompareHistory) !== nextIsCompare || prevBaseline !== nextBaseline) {
        state.past = [];
        state.future = [];
        state.currentEditedPanelTab = undefined;
        state.currentEditedPanelNode = undefined;
      }
      state.isCompareHistory = nextIsCompare;
      state.compareBaseline = nextBaseline;
    });
    // Clear undo/redo history when leaving Compare view so ghost-containing Compare snapshots
    // cannot be restored into regular Designer mode.
    builder.addCase(clearCompareState, (state) => {
      if (state.isCompareHistory) {
        state.past = [];
        state.future = [];
        state.currentEditedPanelTab = undefined;
        state.currentEditedPanelNode = undefined;
      }
      state.isCompareHistory = false;
      state.compareBaseline = undefined;
    });
    // Also reset activeHistoryTransactions on external initializeGraphState.pending
    // ('parser/deserialize/pending') to match historyTransactionGuardMiddleware's reset when a
    // host workflow reload starts mid-transaction.
    builder.addMatcher(
      (action) =>
        (action.type === 'initializeGraphState/pending' || action.type === 'parser/deserialize/pending') &&
        !(action as { meta?: Record<string, unknown> }).meta?.[HISTORY_TRANSACTION_META],
      (state) => {
        state.activeHistoryTransactions = 0;
      }
    );
  },
});

export const {
  beginHistoryTransaction,
  endHistoryTransaction,
  saveStateToHistory,
  updateStateHistoryOnUndoClick,
  updateStateHistoryOnRedoClick,
} = undoRedoSlice.actions;

export default undoRedoSlice.reducer;
