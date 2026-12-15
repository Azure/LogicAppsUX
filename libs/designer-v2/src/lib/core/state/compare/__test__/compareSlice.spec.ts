import { describe, expect, it } from 'vitest';
import { compareSlice, clearCompareState, setCompareBaselineData, setCompareState } from '../compareSlice';
import { getEdgeCompareKey } from '../../../utils/compare';

const emptyDiff = {
  nodes: {},
  edges: {},
  summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
};

describe('compareSlice', () => {
  it('stores and trims custom labels, workflow/non-workflow diffs, and baseline data, then resets on clear', () => {
    const initial = compareSlice.reducer(undefined, { type: '@@INIT' });
    expect(initial.isCompareView).toBe(false);
    expect(initial.labels).toEqual({});

    const active = compareSlice.reducer(
      initial,
      setCompareState({
        isCompareView: true,
        labels: { beforeLabel: '   ', afterLabel: ' Staging ' },
        diff: {
          nodes: { Action_1: { nodeId: 'Action_1', status: 'added', after: { type: 'Compose' } } },
          edges: { [getEdgeCompareKey('Trigger', 'Action_1')]: { source: 'Trigger', target: 'Action_1', status: 'added' } },
          summary: { added: 1, modified: 0, removed: 0, unchanged: 0, edgeChanges: 1 },
        },
        nonWorkflowDiff: {
          notes: {
            n1: {
              noteId: 'n1',
              status: 'added',
              after: { content: 'New', color: '#CCFFCC', metadata: { position: { x: 0, y: 0 }, width: 200, height: 100 } },
            },
          },
          workflowParameters: {
            p1: { name: 'p1', status: 'modified', before: { type: 'Int', value: 1 }, after: { type: 'Int', value: 2 } },
          },
          connectionReferences: {
            c1: { referenceKey: 'c1', status: 'removed', before: { api: { id: '/sql' }, connection: { id: '/c/1' } } },
          },
          counts: {
            notes: { added: 1, modified: 0, removed: 0, unchanged: 0 },
            workflowParameters: { added: 0, modified: 1, removed: 0, unchanged: 0 },
            connectionReferences: { added: 0, modified: 0, removed: 1, unchanged: 0 },
          },
        },
      })
    );

    expect(active.isCompareView).toBe(true);
    expect(active.labels).toEqual({ afterLabel: 'Staging' });
    expect(active.nodes.Action_1.status).toBe('added');
    expect(active.notes.n1.status).toBe('added');
    expect(active.workflowParameters.p1.status).toBe('modified');
    expect(active.connectionReferences.c1.status).toBe('removed');

    const withBaseline = compareSlice.reducer(
      active,
      setCompareBaselineData({
        beforeInputParameters: { Action_1: { parameterGroups: { default: { id: 'default', parameters: [] } } } },
        beforeSettings: { Action_1: { timeout: { isSupported: true, value: 'PT1M' } } },
      })
    );
    expect(withBaseline.beforeInputParameters.Action_1?.parameterGroups.default?.id).toBe('default');
    expect(withBaseline.beforeSettings.Action_1?.timeout?.value).toBe('PT1M');

    const cleared = compareSlice.reducer(withBaseline, clearCompareState());
    expect(cleared).toMatchObject({
      isCompareView: false,
      labels: {},
      nodes: {},
      edges: {},
      beforeInputParameters: {},
      beforeSettings: {},
      notes: {},
      workflowParameters: {},
      connectionReferences: {},
      summary: emptyDiff.summary,
    });
  });
});
