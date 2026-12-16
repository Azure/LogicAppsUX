import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import React from 'react';
import { configureStore } from '@reduxjs/toolkit';
import reducer, {
  beginHistoryTransaction,
  endHistoryTransaction,
  saveStateToHistory,
  updateStateHistoryOnRedoClick,
  updateStateHistoryOnUndoClick,
} from '../undoRedo/undoRedoSlice';
import { useCanRedo, useCanUndo, useUndoRedoClickToggle } from '../undoRedo/undoRedoSelectors';
import { initWorkflowSpec } from '../workflow/workflowSlice';
import { clearCompareState, setCompareState } from '../compare/compareSlice';
import { StateHistory, StateHistoryItem } from '../undoRedo/undoRedoTypes';
import constants from '../../../common/constants';

describe('undo redo slice reducers', () => {
  const mockCompressedState1 = { compressedSlices: { connections: new Uint8Array([140, 27]) } };
  const mockCompressedState2 = {
    compressedSlices: { connections: new Uint8Array([120, 59]) },
    editedPanelTab: constants.PANEL_TAB_NAMES.PARAMETERS,
    editedPanelNode: 'Initialize_Variable',
  };
  const mockCompressedState3 = { compressedSlices: { connections: new Uint8Array([12, 1]) } };
  const mockCompressedState4 = { compressedSlices: { connections: new Uint8Array([63, 150]) } };
  const mockCompressedState5 = { compressedSlices: { connections: new Uint8Array([32, 47]) } };

  it('should save state to history based on limit', () => {
    let mockInitialState: StateHistory = {
      past: [],
      future: [],
      undoRedoClickToggle: 0,
    };

    const getMockPayload = (mockState: StateHistoryItem) => {
      return {
        stateHistoryItem: mockState,
        limit: 2,
      };
    };

    // Adds the first state to past array
    let state = reducer(mockInitialState, saveStateToHistory(getMockPayload(mockCompressedState1)));
    expect(state.past).toEqual([mockCompressedState1]);
    expect(state.future).toEqual([]);

    // Appends second state to past array
    state = reducer(state, saveStateToHistory(getMockPayload(mockCompressedState2)));
    expect(state.past).toEqual([mockCompressedState1, mockCompressedState2]);
    expect(state.future).toEqual([]);

    // Removes first state (oldest) and adds third state to past array
    state = reducer(state, saveStateToHistory(getMockPayload(mockCompressedState3)));
    expect(state.past).toEqual([mockCompressedState2, mockCompressedState3]);
    expect(state.future).toEqual([]);

    // Future array should go back to empty when a new state is saved
    mockInitialState = {
      past: [mockCompressedState2, mockCompressedState3],
      future: [mockCompressedState4],
      undoRedoClickToggle: 2,
    };
    state = reducer(mockInitialState, saveStateToHistory(getMockPayload(mockCompressedState5)));
    expect(state.past).toEqual([mockCompressedState3, mockCompressedState5]);
    expect(state.future).toEqual([]);
  });

  it('should update state history on undo click', () => {
    const mockInitialState = {
      past: [mockCompressedState1, mockCompressedState2],
      future: [mockCompressedState3],
      undoRedoClickToggle: 0,
    };

    // Current state gets put into future and latest past state gets removed to be used for current state
    let state = reducer(mockInitialState, updateStateHistoryOnUndoClick({ compressedSlices: mockCompressedState4.compressedSlices }));
    expect(state.past).toEqual([mockCompressedState1]);
    expect(state.future).toEqual([mockCompressedState4, mockCompressedState3]);
    expect(state.undoRedoClickToggle).toEqual(1);
    expect(state.currentEditedPanelNode).toEqual('Initialize_Variable');
    expect(state.currentEditedPanelTab).toEqual(constants.PANEL_TAB_NAMES.PARAMETERS);

    // On second undo click, state2 should be saved in future array with current panel details
    state = reducer(state, updateStateHistoryOnUndoClick({ compressedSlices: mockCompressedState2.compressedSlices }));
    expect(state.past).toEqual([]);
    expect(state.future).toEqual([mockCompressedState2, mockCompressedState4, mockCompressedState3]);
    expect(state.undoRedoClickToggle).toEqual(0);
    expect(state.currentEditedPanelNode).toEqual(undefined);
    expect(state.currentEditedPanelTab).toEqual(undefined);
  });

  it('should update state history on redo click', () => {
    const mockInitialState = {
      past: [mockCompressedState1],
      future: [mockCompressedState2, mockCompressedState3],
      undoRedoClickToggle: 0,
    };

    // Current state gets put into past and first future state gets removed to be used for current state
    let state = reducer(mockInitialState, updateStateHistoryOnRedoClick({ compressedSlices: mockCompressedState4.compressedSlices }));
    expect(state.past).toEqual([mockCompressedState1, mockCompressedState4]);
    expect(state.future).toEqual([mockCompressedState3]);
    expect(state.undoRedoClickToggle).toEqual(1);
    expect(state.currentEditedPanelNode).toEqual('Initialize_Variable');
    expect(state.currentEditedPanelTab).toEqual(constants.PANEL_TAB_NAMES.PARAMETERS);

    // On second redo click, state2 should be saved in past array with current panel details
    state = reducer(state, updateStateHistoryOnRedoClick({ compressedSlices: mockCompressedState2.compressedSlices }));
    expect(state.past).toEqual([mockCompressedState1, mockCompressedState4, mockCompressedState2]);
    expect(state.future).toEqual([]);
    expect(state.undoRedoClickToggle).toEqual(0);
    expect(state.currentEditedPanelNode).toEqual(undefined);
    expect(state.currentEditedPanelTab).toEqual(undefined);
  });

  it('tracks active history transactions and clears them on initWorkflowSpec', () => {
    let state: StateHistory = { past: [mockCompressedState1], future: [mockCompressedState2], undoRedoClickToggle: 0 };
    state = reducer(state, beginHistoryTransaction());
    expect(state.activeHistoryTransactions).toBe(1);
    state = reducer(state, initWorkflowSpec('BJS'));
    expect(state.activeHistoryTransactions).toBe(0);
    state = reducer(state, endHistoryTransaction());
    expect(state.activeHistoryTransactions).toBe(0);
  });

  it('disables useCanUndo and useCanRedo while a history transaction is active', () => {
    const store = configureStore({
      reducer: {
        undoRedo: reducer,
        designerOptions: (state = { readOnly: false, isMonitoringView: false }) => state,
      },
      preloadedState: {
        undoRedo: {
          past: [mockCompressedState1],
          future: [mockCompressedState2],
          undoRedoClickToggle: 1,
          activeHistoryTransactions: 1,
        },
        designerOptions: { readOnly: false, isMonitoringView: false },
      },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(Provider, { store }, children);

    const canUndo = renderHook(() => useCanUndo(), { wrapper });
    const canRedo = renderHook(() => useCanRedo(), { wrapper });
    const toggle = renderHook(() => useUndoRedoClickToggle(), { wrapper });

    expect(canUndo.result.current).toBe(false);
    expect(canRedo.result.current).toBe(false);
    expect(toggle.result.current).toBe(1);

    store.dispatch(endHistoryTransaction());
    canUndo.rerender();
    canRedo.rerender();
    expect(canUndo.result.current).toBe(true);
    expect(canRedo.result.current).toBe(true);
  });

  it('clears history on Designer <-> Compare mode transitions and baseline changes, but preserves it on same-baseline Compare reloads', () => {
    const baselineA = { definition: { triggers: {}, actions: {} } } as any;
    const baselineB = { definition: { triggers: {}, actions: { Step: {} } } } as any;
    const emptyComparePayload = {
      isCompareView: true,
      diff: {
        nodes: {},
        edges: {},
        summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
      },
    };

    // Designer -> Compare clears Designer history
    let state: StateHistory = {
      past: [mockCompressedState1],
      future: [mockCompressedState2],
      undoRedoClickToggle: 0,
      isCompareHistory: false,
    };
    state = reducer(state, setCompareState({ ...emptyComparePayload, baselineWorkflow: baselineA }));
    expect(state.past).toEqual([]);
    expect(state.future).toEqual([]);
    expect(state.isCompareHistory).toBe(true);

    // Same-baseline reload inside Compare preserves Compare undo history
    state = reducer(state, saveStateToHistory({ stateHistoryItem: mockCompressedState3, limit: 10 }));
    state = reducer(state, setCompareState({ ...emptyComparePayload, baselineWorkflow: baselineA }));
    expect(state.past).toEqual([mockCompressedState3]);

    // Switching to a different baseline clears history
    state = reducer(state, setCompareState({ ...emptyComparePayload, baselineWorkflow: baselineB }));
    expect(state.past).toEqual([]);
    expect(state.future).toEqual([]);

    // Compare -> Designer clears Compare history
    state = reducer(state, saveStateToHistory({ stateHistoryItem: mockCompressedState4, limit: 10 }));
    state = reducer(state, clearCompareState());
    expect(state.past).toEqual([]);
    expect(state.future).toEqual([]);
    expect(state.isCompareHistory).toBe(false);
  });
});
