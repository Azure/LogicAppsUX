import { describe, expect, it } from 'vitest';
import { setStateAfterUndoRedo } from '../../global';
import { compareSlice, clearCompareState, mergeCompareBaselineData, setCompareBaselineData, setCompareState } from '../compareSlice';
import { getEdgeCompareKey } from '../../../utils/compare';

describe('compareSlice', () => {
  it('initializes with compare view disabled, default labels, and empty diffs', () => {
    const state = compareSlice.reducer(undefined, { type: '@@INIT' });
    expect(state.isCompareView).toBe(false);
    expect(state.labels).toEqual({ beforeLabel: 'Production', afterLabel: 'Draft' });
    expect(state.nodes).toEqual({});
    expect(state.edges).toEqual({});
    expect(state.summary).toEqual({
      added: 0,
      modified: 0,
      removed: 0,
      unchanged: 0,
      edgeChanges: 0,
    });
  });

  it('stores custom compareLabels with default fallback and resets them on clearCompareState', () => {
    const emptyDiff = {
      nodes: {},
      edges: {},
      summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
    };

    const custom = compareSlice.reducer(
      undefined,
      setCompareState({
        isCompareView: true,
        diff: emptyDiff,
        labels: { beforeLabel: 'Version 1', afterLabel: 'Version 2' },
      })
    );
    expect(custom.labels).toEqual({ beforeLabel: 'Version 1', afterLabel: 'Version 2' });

    const partial = compareSlice.reducer(
      undefined,
      setCompareState({
        isCompareView: true,
        diff: emptyDiff,
        labels: { beforeLabel: '   ', afterLabel: 'Staging' },
      })
    );
    expect(partial.labels).toEqual({ beforeLabel: 'Production', afterLabel: 'Staging' });

    const cleared = compareSlice.reducer(custom, clearCompareState());
    expect(cleared.labels).toEqual({ beforeLabel: 'Production', afterLabel: 'Draft' });
  });

  it('populates compare state on setCompareState and resets on clearCompareState', () => {
    const payload = {
      isCompareView: true,
      diff: {
        nodes: {
          Action_1: {
            nodeId: 'Action_1',
            status: 'added' as const,
            after: { type: 'Compose' },
          },
        },
        edges: {
          [getEdgeCompareKey('Trigger', 'Action_1')]: {
            source: 'Trigger',
            target: 'Action_1',
            status: 'added' as const,
          },
        },
        summary: {
          added: 1,
          modified: 0,
          removed: 0,
          unchanged: 0,
          edgeChanges: 1,
        },
      },
    };

    const activeState = compareSlice.reducer(undefined, setCompareState(payload));
    expect(activeState.isCompareView).toBe(true);
    expect(activeState.nodes.Action_1.status).toBe('added');
    expect(activeState.summary.added).toBe(1);

    const clearedState = compareSlice.reducer(activeState, clearCompareState());
    expect(clearedState.isCompareView).toBe(false);
    expect(clearedState.nodes).toEqual({});
    expect(clearedState.edges).toEqual({});
    expect(clearedState.summary.added).toBe(0);
    expect(clearedState.beforeInputParameters).toEqual({});
    expect(clearedState.beforeSettings).toEqual({});
  });

  it('stores and clears baseline inputs and settings for modified nodes', () => {
    const withBaseline = compareSlice.reducer(
      undefined,
      setCompareBaselineData({
        beforeInputParameters: { Action_1: { default: { id: 'default', parameters: [] } } },
        beforeSettings: { Action_1: { timeout: { isSupported: true, value: 'PT1M' } } },
      })
    );
    expect(withBaseline.beforeInputParameters.Action_1).toBeDefined();
    expect(withBaseline.beforeSettings.Action_1?.timeout?.value).toBe('PT1M');

    const cleared = compareSlice.reducer(withBaseline, clearCompareState());
    expect(cleared.beforeInputParameters).toEqual({});
    expect(cleared.beforeSettings).toEqual({});
  });

  it('merges baseline inputs and settings without overwriting other nodes when compare view is active', () => {
    const active = compareSlice.reducer(
      undefined,
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {},
          edges: {},
          summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
        },
      })
    );
    const initial = compareSlice.reducer(
      active,
      setCompareBaselineData({
        beforeInputParameters: { Action_1: { parameterGroups: {} } as any },
        beforeSettings: { Action_1: { timeout: { isSupported: true, value: 'PT1M' } } as any },
      })
    );
    const merged = compareSlice.reducer(
      initial,
      mergeCompareBaselineData({
        beforeInputParameters: { Action_2: { parameterGroups: {} } as any },
        beforeSettings: { Action_2: { timeout: { isSupported: true, value: 'PT5M' } } as any },
      })
    );
    expect(merged.beforeInputParameters.Action_1).toBeDefined();
    expect(merged.beforeInputParameters.Action_2).toBeDefined();
    expect(merged.beforeSettings.Action_1?.timeout?.value).toBe('PT1M');
    expect(merged.beforeSettings.Action_2?.timeout?.value).toBe('PT5M');

    const ignoredWhenInactive = compareSlice.reducer(
      undefined,
      mergeCompareBaselineData({
        beforeInputParameters: { Action_2: { parameterGroups: {} } as any },
      })
    );
    expect(ignoredWhenInactive.beforeInputParameters).toEqual({});
  });

  it('stores and clears non-workflow diffs (notes, parameters, connectionReferences)', () => {
    const activeState = compareSlice.reducer(
      undefined,
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {},
          edges: {},
          summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
        },
        nonWorkflowDiff: {
          notes: {
            n1: {
              noteId: 'n1',
              status: 'added',
              after: { content: 'New note', color: '#CCFFCC', metadata: { position: { x: 0, y: 0 }, width: 200, height: 100 } },
            },
          },
          workflowParameters: {
            p1: {
              name: 'p1',
              status: 'modified',
              before: { type: 'Int', value: 100 },
              after: { type: 'Int', value: 250 },
            },
          },
          connectionReferences: {
            c1: {
              referenceKey: 'c1',
              status: 'removed',
              before: { api: { id: '/serviceProviders/sql' }, connection: { id: '/conn/1' } },
            },
          },
          counts: {
            notes: { added: 1, modified: 0, removed: 0, unchanged: 0 },
            workflowParameters: { added: 0, modified: 1, removed: 0, unchanged: 0 },
            connectionReferences: { added: 0, modified: 0, removed: 1, unchanged: 0 },
          },
        },
      })
    );

    expect(activeState.notes.n1.status).toBe('added');
    expect(activeState.workflowParameters.p1.status).toBe('modified');
    expect(activeState.connectionReferences.c1.status).toBe('removed');
    expect(activeState.nonWorkflowCounts.notes.added).toBe(1);
    expect(activeState.nonWorkflowCounts.workflowParameters.modified).toBe(1);
    expect(activeState.nonWorkflowCounts.connectionReferences.removed).toBe(1);

    const cleared = compareSlice.reducer(activeState, clearCompareState());
    expect(cleared.notes).toEqual({});
    expect(cleared.workflowParameters).toEqual({});
    expect(cleared.connectionReferences).toEqual({});
    expect(cleared.nonWorkflowCounts.notes.added).toBe(0);
    expect(cleared.nonWorkflowCounts.workflowParameters.modified).toBe(0);
    expect(cleared.nonWorkflowCounts.connectionReferences.removed).toBe(0);
  });

  it('restores exact removed membership from compareRemovedMembership on setStateAfterUndoRedo', () => {
    const activeState = compareSlice.reducer(
      undefined,
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {
            Action_1: { nodeId: 'Action_1', status: 'removed', before: { type: 'Compose', inputs: 'a' } },
            Action_2: { nodeId: 'Action_2', status: 'removed', before: { type: 'Compose', inputs: 'b' } },
          },
          edges: {},
          summary: { added: 0, modified: 0, removed: 2, unchanged: 0, edgeChanges: 0 },
        },
        nonWorkflowDiff: {
          notes: {
            n1: { noteId: 'n1', status: 'removed', before: { content: 'old', color: '#fff', metadata: {} as any } },
          },
          workflowParameters: {
            p1: { name: 'p1', status: 'removed', before: { type: 'String', value: 'v1' } },
          },
          connectionReferences: {
            c1: { referenceKey: 'c1', status: 'removed', before: { api: { id: '/a' }, connection: { id: '/c' } } },
          },
          counts: {
            notes: { added: 0, modified: 0, removed: 1, unchanged: 0 },
            workflowParameters: { added: 0, modified: 1, removed: 1, unchanged: 0 },
            connectionReferences: { added: 0, modified: 0, removed: 1, unchanged: 0 },
          },
        },
      })
    );

    // Action_2 stays in compareRemovedMembership even though its ghost operation is still in workflow.operations.
    // Action_1, p1, n1, and c1 are no longer in compareRemovedMembership (e.g., undone back into the draft).
    const restored = compareSlice.reducer(
      activeState,
      setStateAfterUndoRedo({
        workflow: {
          operations: {
            Action_1: { type: 'Compose', inputs: 'a' },
            Action_2: { type: 'Compose', inputs: 'b' },
          },
        },
        workflowParameters: { definitions: { p1: { name: 'p1', type: 'String', value: 'v1' } } },
        notes: { notes: { n1: { content: 'old' } } },
        connections: { connectionReferences: { c1: { api: { id: '/a' }, connection: { id: '/c' } } } },
        compareRemovedMembership: {
          nodeIds: ['Action_2'],
          workflowParameterNames: [],
          noteIds: [],
          connectionReferenceKeys: [],
        },
      } as any)
    );

    expect(restored.nodes.Action_1.status).toBe('unchanged');
    expect(restored.nodes.Action_2.status).toBe('removed');
    expect(restored.workflowParameters.p1.status).toBe('unchanged');
    expect(restored.notes.n1.status).toBe('unchanged');
    expect(restored.connectionReferences.c1.status).toBe('unchanged');

    // Undoing back to a state where Action_1 was removed re-marks it as removed.
    const reRemoved = compareSlice.reducer(
      restored,
      setStateAfterUndoRedo({
        workflow: {
          operations: {
            Action_1: { type: 'Compose', inputs: 'a' },
            Action_2: { type: 'Compose', inputs: 'b' },
          },
        },
        compareRemovedMembership: {
          nodeIds: ['Action_1', 'Action_2'],
          workflowParameterNames: ['p1'],
          noteIds: ['n1'],
          connectionReferenceKeys: ['c1'],
        },
      } as any)
    );

    expect(reRemoved.nodes.Action_1.status).toBe('removed');
    expect(reRemoved.nodes.Action_2.status).toBe('removed');
    expect(reRemoved.workflowParameters.p1.status).toBe('removed');
    expect(reRemoved.notes.n1.status).toBe('removed');
    expect(reRemoved.connectionReferences.c1.status).toBe('removed');
  });
});
