import { getRecordEntry, LogEntryLevel, LoggerService } from '@microsoft/logic-apps-shared';
import { type AnyAction, createAsyncThunk, type ThunkDispatch } from '@reduxjs/toolkit';
import { default as CONSTANTS } from '../../../common/constants';
import type { WorkflowParameter } from '../../../common/models/workflow';
import type { DeserializedWorkflow } from '../../parsers/BJSWorkflow/BJSDeserializer';
import {
  advanceGraphLoadGeneration,
  areLiveOperationsInitialized,
  getActiveGraphLoadGeneration,
  hasActivePasteOperations,
  isFullGraphReloadPending,
  markGraphLoadGenerationReady,
} from '../../parsers/graphLoadGeneration';
import { isWorkflowEditLocked } from '../../state/designerOptions/workflowEditLock';
import { setStateAfterUndoRedo } from '../../state/global';
import { changePanelNode, setSelectedPanelActiveTab } from '../../state/panel/panelSlice';
import { saveStateToHistory, updateStateHistoryOnRedoClick, updateStateHistoryOnUndoClick } from '../../state/undoRedo/undoRedoSlice';
import type { RootState } from '../../store';
import { getCustomCodeFilesWithData } from '../../utils/parameters/helper';
import {
  getCompareRemovedMembership,
  getCompressedSlicesFromRootState,
  getEditedPanelNode,
  getEditedPanelTab,
  getRootStateFromCompressedSlices,
  shouldSkipSavingStateToHistory,
} from '../../utils/undoredo';
import { getConnectionsApiAndMapping } from './connections';
import { getAllPendingFoundryUpdates, restorePendingFoundryUpdates } from './foundryUpdates';
import { initializeDynamicDataInNodes, initializeOperationMetadata } from './operationdeserializer';

export const storeStateToUndoRedoHistory = createAsyncThunk(
  'storeStateToUndoRedoHistory',
  async (action: AnyAction, { dispatch, getState }): Promise<void> => {
    const rootState = getState() as RootState;
    const stateHistoryLimit = rootState.designerOptions.hostOptions.maxStateHistorySize ?? CONSTANTS.DEFAULT_MAX_STATE_HISTORY_SIZE;
    const idReplacements = rootState.workflow.idReplacements;

    if (shouldSkipSavingStateToHistory(action, stateHistoryLimit, idReplacements)) {
      return;
    }

    try {
      const editedPanelTab = getEditedPanelTab(action.type);
      const editedPanelNode = getEditedPanelNode(action.type, rootState);
      const compressedSlices = getCompressedSlicesFromRootState(rootState);
      const compareRemovedMembership = getCompareRemovedMembership(rootState);
      const pendingFoundryUpdates = getAllPendingFoundryUpdates();
      const requiresMetadataRehydration = isFullGraphReloadPending();
      dispatch(
        saveStateToHistory({
          stateHistoryItem: {
            compressedSlices,
            ...(compareRemovedMembership ? { compareRemovedMembership } : {}),
            ...(Object.keys(pendingFoundryUpdates).length > 0 ? { pendingFoundryUpdates } : {}),
            ...(requiresMetadataRehydration ? { requiresMetadataRehydration: true } : {}),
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

const reconcileHydrationAfterUndoRedo = (
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>,
  getState: () => unknown,
  requiresMetadataRehydration: boolean
): void => {
  const restoredState = getState() as RootState;
  const hasUninitializedOps = !areLiveOperationsInitialized(restoredState, { includeRemovedCompareNodes: true });

  if (!requiresMetadataRehydration && !hasUninitializedOps) {
    const nextGeneration = advanceGraphLoadGeneration('full');
    markGraphLoadGenerationReady(nextGeneration);
    return;
  }

  const nextGeneration = advanceGraphLoadGeneration(requiresMetadataRehydration ? 'full' : 'partial');
  const graph = restoredState.workflow?.graph;
  if (!graph) {
    markGraphLoadGenerationReady(nextGeneration);
    return;
  }

  const isStaleLoad = () => nextGeneration !== getActiveGraphLoadGeneration();
  const guardedDispatch = ((action: AnyAction) => {
    if (isStaleLoad()) {
      return action;
    }
    return dispatch(action);
  }) as typeof dispatch;

  const deserializedWorkflow: DeserializedWorkflow = {
    graph,
    actionData: restoredState.workflow.operations,
    nodesMetadata: restoredState.workflow.nodesMetadata,
    staticResults: restoredState.staticResults?.properties ?? {},
  };

  const liveWorkflowParameters = Object.entries(restoredState.workflowParameters?.definitions ?? {}).reduce<
    Record<string, WorkflowParameter>
  >((acc, [key, param]) => {
    if (param) {
      acc[param.name || key] = param;
    }
    return acc;
  }, {});
  const mergedParameters = restoredState.compare?.isCompareView
    ? { ...(restoredState.compare.baselineWorkflow?.parameters ?? {}), ...liveWorkflowParameters }
    : liveWorkflowParameters;
  const customCodeWithData = getCustomCodeFilesWithData(restoredState.customCode);
  const connectionReferences = restoredState.connections?.connectionReferences ?? {};
  const workflowKind = restoredState.workflow.workflowKind;

  // When the snapshot was NOT captured during a full graph reload/re-merge (e.g. an in-flight
  // addOperation), preserve already-initialized nodes so any unsaved in-memory parameter or
  // connection edits on other nodes are not overwritten from `workflow.operations`.
  let preserveExistingNodeIds: Set<string> | undefined;
  let preserveConnectionNodeIds: Set<string> | undefined;
  let operationsToInitialize: string[] | undefined;
  if (!requiresMetadataRehydration) {
    preserveExistingNodeIds = new Set<string>();
    preserveConnectionNodeIds = new Set<string>();
    const operationInfo = restoredState.operations?.operationInfo ?? {};
    const inputParameters = restoredState.operations?.inputParameters ?? {};
    const existingConnectionsMapping = restoredState.connections?.connectionsMapping ?? {};
    for (const nodeId of Object.keys(restoredState.workflow.operations)) {
      if (getRecordEntry(operationInfo, nodeId) && getRecordEntry(inputParameters, nodeId)) {
        preserveExistingNodeIds.add(nodeId);
        preserveConnectionNodeIds.add(nodeId);
      } else {
        const existingMapping = getRecordEntry(existingConnectionsMapping, nodeId);
        if (existingMapping !== undefined && existingMapping !== null) {
          preserveConnectionNodeIds.add(nodeId);
        }
      }
    }
    operationsToInitialize = Object.keys(restoredState.workflow.operations).filter((nodeId) => !preserveExistingNodeIds?.has(nodeId));
  }

  const asyncRehydrate = async () => {
    try {
      if (isStaleLoad()) {
        return;
      }
      await Promise.all([
        initializeOperationMetadata(
          deserializedWorkflow,
          connectionReferences,
          mergedParameters,
          customCodeWithData,
          workflowKind,
          guardedDispatch,
          undefined,
          preserveExistingNodeIds
        ),
        getConnectionsApiAndMapping(deserializedWorkflow, guardedDispatch, preserveConnectionNodeIds),
      ]);
      if (isStaleLoad()) {
        return;
      }
      markGraphLoadGenerationReady(nextGeneration);
      await initializeDynamicDataInNodes(() => getState() as RootState, guardedDispatch, operationsToInitialize);
    } catch (error) {
      LoggerService().log({
        level: LogEntryLevel.Error,
        area: 'reconcileHydrationAfterUndoRedo',
        error: error instanceof Error ? error : undefined,
        message: 'Failed to rehydrate operation metadata after undo/redo',
      });
    }
  };
  asyncRehydrate();
};

export const onUndoClick = createAsyncThunk('onUndoClick', async (_, { dispatch, getState }): Promise<void> => {
  const currentRootState = getState() as RootState;
  if (
    isWorkflowEditLocked(currentRootState.designerOptions) ||
    currentRootState.undoRedo.activeHistoryTransactions ||
    hasActivePasteOperations()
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
  const isCompareView = Boolean(currentRootState.compare?.isCompareView);
  if (
    Boolean(undoRedoState.isCompareHistory) !== isCompareView ||
    isCompareView !== Boolean(previousStateHistoryItem.compareRemovedMembership)
  ) {
    LoggerService().log({
      level: LogEntryLevel.Warning,
      area: 'onUndoClick',
      message: 'Skipping incompatible undo snapshot across Compare/Designer mode boundary.',
    });
    return;
  }
  const previousDecompressedState = getRootStateFromCompressedSlices(previousStateHistoryItem.compressedSlices, currentRootState);
  const currentCompressedSlices = getCompressedSlicesFromRootState(currentRootState, true);
  const currentCompareRemovedMembership = getCompareRemovedMembership(currentRootState);
  const currentPendingFoundryUpdates = getAllPendingFoundryUpdates();
  const currentRequiresMetadataRehydration = isFullGraphReloadPending();

  // Change current state to previous state
  dispatch(
    setStateAfterUndoRedo(
      previousStateHistoryItem.compareRemovedMembership
        ? { ...previousDecompressedState, compareRemovedMembership: previousStateHistoryItem.compareRemovedMembership }
        : previousDecompressedState
    )
  );
  restorePendingFoundryUpdates(previousStateHistoryItem.pendingFoundryUpdates);
  reconcileHydrationAfterUndoRedo(dispatch, getState, Boolean(previousStateHistoryItem.requiresMetadataRehydration));

  // Store current state to state history
  dispatch(
    updateStateHistoryOnUndoClick({
      compressedSlices: currentCompressedSlices,
      ...(currentCompareRemovedMembership ? { compareRemovedMembership: currentCompareRemovedMembership } : {}),
      ...(Object.keys(currentPendingFoundryUpdates).length > 0 ? { pendingFoundryUpdates: currentPendingFoundryUpdates } : {}),
      ...(currentRequiresMetadataRehydration ? { requiresMetadataRehydration: true } : {}),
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
    hasActivePasteOperations()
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
  const isCompareView = Boolean(currentRootState.compare?.isCompareView);
  if (
    Boolean(undoRedoState.isCompareHistory) !== isCompareView ||
    isCompareView !== Boolean(nextStateHistoryItem.compareRemovedMembership)
  ) {
    LoggerService().log({
      level: LogEntryLevel.Warning,
      area: 'onRedoClick',
      message: 'Skipping incompatible redo snapshot across Compare/Designer mode boundary.',
    });
    return;
  }
  const nextDecompressedState = getRootStateFromCompressedSlices(nextStateHistoryItem.compressedSlices, currentRootState);
  const currentCompressedSlices = getCompressedSlicesFromRootState(currentRootState, true);
  const currentCompareRemovedMembership = getCompareRemovedMembership(currentRootState);
  const currentPendingFoundryUpdates = getAllPendingFoundryUpdates();
  const currentRequiresMetadataRehydration = isFullGraphReloadPending();

  // Change current state to next state
  dispatch(
    setStateAfterUndoRedo(
      nextStateHistoryItem.compareRemovedMembership
        ? { ...nextDecompressedState, compareRemovedMembership: nextStateHistoryItem.compareRemovedMembership }
        : nextDecompressedState
    )
  );
  restorePendingFoundryUpdates(nextStateHistoryItem.pendingFoundryUpdates);
  reconcileHydrationAfterUndoRedo(dispatch, getState, Boolean(nextStateHistoryItem.requiresMetadataRehydration));

  // Store current state to state history
  dispatch(
    updateStateHistoryOnRedoClick({
      compressedSlices: currentCompressedSlices,
      ...(currentCompareRemovedMembership ? { compareRemovedMembership: currentCompareRemovedMembership } : {}),
      ...(Object.keys(currentPendingFoundryUpdates).length > 0 ? { pendingFoundryUpdates: currentPendingFoundryUpdates } : {}),
      ...(currentRequiresMetadataRehydration ? { requiresMetadataRehydration: true } : {}),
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
