import { LogEntryLevel, LoggerService } from '@microsoft/logic-apps-shared';
import { type AnyAction, createAsyncThunk } from '@reduxjs/toolkit';
import { default as CONSTANTS } from '../../../common/constants';
import { hasActivePasteOperations, isGraphLoadGenerationReady } from '../../parsers/graphLoadGeneration';
import { isWorkflowEditLocked } from '../../state/designerOptions/workflowEditLock';
import { setStateAfterUndoRedo } from '../../state/global';
import { changePanelNode, setSelectedPanelActiveTab } from '../../state/panel/panelSlice';
import { saveStateToHistory, updateStateHistoryOnRedoClick, updateStateHistoryOnUndoClick } from '../../state/undoRedo/undoRedoSlice';
import type { RootState } from '../../store';
import {
  getCompressedSlicesFromRootState,
  getEditedPanelNode,
  getEditedPanelTab,
  getRootStateFromCompressedSlices,
  shouldSkipSavingStateToHistory,
} from '../../utils/undoredo';
import { getAllPendingFoundryUpdates, restorePendingFoundryUpdates } from './foundryUpdates';

export const storeStateToUndoRedoHistory = createAsyncThunk(
  'storeStateToUndoRedoHistory',
  async (action: AnyAction & { includeDefinition?: boolean }, { dispatch, getState }): Promise<void> => {
    const rootState = getState() as RootState;
    const stateHistoryLimit = rootState.designerOptions.hostOptions.maxStateHistorySize ?? CONSTANTS.DEFAULT_MAX_STATE_HISTORY_SIZE;
    const idReplacements = rootState.workflow.idReplacements;

    if (shouldSkipSavingStateToHistory(action, stateHistoryLimit, idReplacements)) {
      return;
    }

    try {
      const editedPanelTab = getEditedPanelTab(action.type);
      const editedPanelNode = getEditedPanelNode(action.type, rootState);
      const compressedSlices = getCompressedSlicesFromRootState(rootState, action.includeDefinition === true);
      const pendingFoundryUpdates = getAllPendingFoundryUpdates();
      dispatch(
        saveStateToHistory({
          stateHistoryItem: {
            compressedSlices,
            ...(Object.keys(pendingFoundryUpdates).length > 0 ? { pendingFoundryUpdates } : {}),
            editedPanelTab,
            editedPanelNode,
          },
          limit: stateHistoryLimit,
        })
      );
    } catch (error) {
      LoggerService().log({
        level: LogEntryLevel.Error,
        area: 'storeStateToUndoRedoHistory',
        error: error instanceof Error ? error : undefined,
        message: 'Failed to save state to history for undo/redo',
      });
    }
  }
);

export const onUndoClick = createAsyncThunk('onUndoClick', async (_, { dispatch, getState }): Promise<void> => {
  const currentRootState = getState() as RootState;
  if (
    isWorkflowEditLocked(currentRootState.designerOptions) ||
    currentRootState.undoRedo.activeHistoryTransactions ||
    hasActivePasteOperations() ||
    !isGraphLoadGenerationReady()
  ) {
    return;
  }
  const undoRedoState = currentRootState.undoRedo;
  if (undoRedoState.past.length < 1) {
    // Undo is not possible, button should not have been enabled
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'onUndoClick',
      message: 'Failed to undo. Past array is empty. Undo button should not be enabled.',
    });
    return;
  }

  const previousStateHistoryItem = undoRedoState.past[undoRedoState.past.length - 1];
  const previousDecompressedState = getRootStateFromCompressedSlices(previousStateHistoryItem.compressedSlices, currentRootState);
  const currentCompressedSlices = getCompressedSlicesFromRootState(currentRootState, true);
  const currentPendingFoundryUpdates = getAllPendingFoundryUpdates();

  // Change current state to previous state
  dispatch(setStateAfterUndoRedo(previousDecompressedState));
  restorePendingFoundryUpdates(previousStateHistoryItem.pendingFoundryUpdates);

  // Store current state to state history
  dispatch(
    updateStateHistoryOnUndoClick({
      compressedSlices: currentCompressedSlices,
      ...(Object.keys(currentPendingFoundryUpdates).length > 0 ? { pendingFoundryUpdates: currentPendingFoundryUpdates } : {}),
    })
  );

  // If the updates were panel related, change panel node and tab to the changed ones
  const panelNode = previousStateHistoryItem.editedPanelNode;
  if (panelNode) {
    dispatch(changePanelNode(panelNode));
  }
  const panelTab = previousStateHistoryItem.editedPanelTab;
  if (panelTab) {
    dispatch(setSelectedPanelActiveTab(panelTab));
  }
});

export const onRedoClick = createAsyncThunk('onRedoClick', async (_, { dispatch, getState }): Promise<void> => {
  const currentRootState = getState() as RootState;
  if (
    isWorkflowEditLocked(currentRootState.designerOptions) ||
    currentRootState.undoRedo.activeHistoryTransactions ||
    hasActivePasteOperations() ||
    !isGraphLoadGenerationReady()
  ) {
    return;
  }
  const undoRedoState = currentRootState.undoRedo;
  if (undoRedoState.future.length < 1) {
    // Redo is not possible, button should not have been enabled.
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'onRedoClick',
      message: 'Failed to redo. Future array is empty. Redo button should not be enabled.',
    });
    return;
  }

  const nextStateHistoryItem = undoRedoState.future[0];
  const nextDecompressedState = getRootStateFromCompressedSlices(nextStateHistoryItem.compressedSlices, currentRootState);
  const currentCompressedSlices = getCompressedSlicesFromRootState(currentRootState, true);
  const currentPendingFoundryUpdates = getAllPendingFoundryUpdates();

  // Change current state to next state
  dispatch(setStateAfterUndoRedo(nextDecompressedState));
  restorePendingFoundryUpdates(nextStateHistoryItem.pendingFoundryUpdates);

  // Store current state to state history
  dispatch(
    updateStateHistoryOnRedoClick({
      compressedSlices: currentCompressedSlices,
      ...(Object.keys(currentPendingFoundryUpdates).length > 0 ? { pendingFoundryUpdates: currentPendingFoundryUpdates } : {}),
    })
  );

  // If the updates were panel related, change panel node and tab to the changed ones
  const panelNode = undoRedoState.currentEditedPanelNode;
  if (panelNode) {
    dispatch(changePanelNode(panelNode));
  }
  const panelTab = undoRedoState.currentEditedPanelTab;
  if (panelTab) {
    dispatch(setSelectedPanelActiveTab(panelTab));
  }
});
