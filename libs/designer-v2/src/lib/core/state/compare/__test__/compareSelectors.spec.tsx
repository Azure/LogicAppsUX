import type React from 'react';
import { configureStore } from '@reduxjs/toolkit';
import { renderHook } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { describe, expect, it } from 'vitest';
import { getEdgeCompareKey } from '../../../utils/compare';
import {
  useBeforeInputParameters,
  useBeforeSettings,
  useCompareLabels,
  useCompareSummary,
  useEdgeCompareStatus,
  useIsCompareEditable,
  useIsCompareView,
  useIsNodeReadOnly,
  useNodeCompareStatus,
  useOrderedChangedNodeIds,
} from '../compareSelectors';
import { compareSlice, setCompareBaselineData, setCompareState } from '../compareSlice';
import { useRootTriggerId } from '../../workflow/workflowSelectors';
import { useNodeConnectionId } from '../../connection/connectionSelector';

const createWrapper = (
  isCompareView: boolean,
  labels?: { beforeLabel?: string; afterLabel?: string },
  messages?: Record<string, string>
) => {
  const store = configureStore({ reducer: { compare: compareSlice.reducer } });
  if (isCompareView) {
    store.dispatch(
      setCompareState({
        isCompareView: true,
        labels,
        diff: {
          nodes: {
            Action_1: {
              nodeId: 'Action_1',
              status: 'modified',
              before: { type: 'Compose', inputs: 'old' },
              after: { type: 'Compose', inputs: 'new' },
            },
          },
          edges: { [getEdgeCompareKey('Trigger', 'Action_1')]: { source: 'Trigger', target: 'Action_1', status: 'added' } },
          summary: { added: 0, modified: 1, removed: 0, unchanged: 1, edgeChanges: 1 },
        },
      })
    );
    store.dispatch(
      setCompareBaselineData({
        beforeInputParameters: { Action_1: { default: { id: 'default', parameters: [] } } },
        beforeSettings: { Action_1: { timeout: { isSupported: true, value: 'PT2M' } } },
      })
    );
  }
  return ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>
      {messages ? (
        <IntlProvider locale="fr" messages={messages}>
          {children}
        </IntlProvider>
      ) : (
        children
      )}
    </Provider>
  );
};

describe('compareSelectors', () => {
  it('resolves inactive defaults and tagged scope IDs when compare view is active', () => {
    const off = createWrapper(false);
    expect(renderHook(() => useIsCompareView(), { wrapper: off }).result.current).toBe(false);
    expect(renderHook(() => useNodeCompareStatus('Action_1'), { wrapper: off }).result.current).toBeUndefined();
    expect(renderHook(() => useOrderedChangedNodeIds(), { wrapper: off }).result.current).toEqual([]);

    const on = createWrapper(true, { beforeLabel: 'v1.0', afterLabel: 'v2.0' });
    expect(renderHook(() => useIsCompareView(), { wrapper: on }).result.current).toBe(true);
    expect(renderHook(() => useCompareSummary(), { wrapper: on }).result.current.modified).toBe(1);
    expect(renderHook(() => useNodeCompareStatus('Action_1-#scope'), { wrapper: on }).result.current).toBe('modified');
    expect(renderHook(() => useEdgeCompareStatus('Trigger-#scope', 'Action_1-#scope'), { wrapper: on }).result.current).toBe('added');
    expect(renderHook(() => useBeforeInputParameters('Action_1-#scope'), { wrapper: on }).result.current?.default).toBeDefined();
    expect(renderHook(() => useBeforeSettings('Action_1-#scope'), { wrapper: on }).result.current?.timeout?.value).toBe('PT2M');
    expect(renderHook(() => useOrderedChangedNodeIds(), { wrapper: on }).result.current).toEqual(['Action_1']);
    expect(renderHook(() => useCompareLabels(), { wrapper: on }).result.current).toEqual({ beforeLabel: 'v1.0', afterLabel: 'v2.0' });
  });

  it('localizes default compare labels from IntlProvider and preserves partial overrides', () => {
    const messages = { w1Zlwh: 'Production (FR)', qpjV4A: 'Brouillon' };
    expect(renderHook(() => useCompareLabels(), { wrapper: createWrapper(true, undefined, messages) }).result.current).toEqual({
      beforeLabel: 'Production (FR)',
      afterLabel: 'Brouillon',
    });
    expect(
      renderHook(() => useCompareLabels(), { wrapper: createWrapper(true, { beforeLabel: 'Live v1' }, messages) }).result.current
    ).toEqual({
      beforeLabel: 'Live v1',
      afterLabel: 'Brouillon',
    });
  });

  it('useRootTriggerId skips removed Production triggers in Compare mode and falls back if no live trigger exists', () => {
    const store = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        workflow: () => ({
          nodesMetadata: {
            Old_Trigger: { graphId: 'root', isTrigger: true },
            New_Trigger: { graphId: 'root', isTrigger: true },
          },
        }),
      },
    });
    store.dispatch(
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {
            Old_Trigger: { nodeId: 'Old_Trigger', status: 'removed', before: { type: 'Request' } },
            New_Trigger: { nodeId: 'New_Trigger', status: 'added', after: { type: 'Recurrence' } },
          },
          edges: {},
          summary: { added: 1, modified: 0, removed: 1, unchanged: 0, edgeChanges: 0 },
        },
      })
    );
    const wrapper = ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    expect(renderHook(() => useRootTriggerId(), { wrapper }).result.current).toBe('New_Trigger');

    // Falls back to removed trigger if there is no live trigger
    const removedOnlyStore = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        workflow: () => ({ nodesMetadata: { Old_Trigger: { graphId: 'root', isTrigger: true } } }),
      },
    });
    removedOnlyStore.dispatch(
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: { Old_Trigger: { nodeId: 'Old_Trigger', status: 'removed', before: { type: 'Request' } } },
          edges: {},
          summary: { added: 0, modified: 0, removed: 1, unchanged: 0, edgeChanges: 0 },
        },
      })
    );
    const removedOnlyWrapper = ({ children }: { children: React.ReactNode }) => <Provider store={removedOnlyStore}>{children}</Provider>;
    expect(renderHook(() => useRootTriggerId(), { wrapper: removedOnlyWrapper }).result.current).toBe('Old_Trigger');
  });

  it('useNodeConnectionId resolves Production baseline connection metadata for removed nodes when shared reference key changed in Draft', () => {
    const store = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        connections: () => ({
          connectionsMapping: { Removed_Sql: 'sql', Live_Sql: 'sql' },
          connectionReferences: {
            sql: { api: { id: '/apis/sql' }, connection: { id: '/connections/draft-sql' }, connectionName: 'draft-sql' },
          },
        }),
      },
    });
    store.dispatch(
      setCompareState({
        isCompareView: true,
        baselineWorkflow: {
          definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: {} },
          connectionReferences: {
            sql: { api: { id: '/apis/sql' }, connection: { id: '/connections/prod-sql' }, connectionName: 'prod-sql' },
          },
        },
        diff: {
          nodes: {
            Removed_Sql: { nodeId: 'Removed_Sql', status: 'removed', before: { type: 'ApiConnection' } },
            Live_Sql: { nodeId: 'Live_Sql', status: 'unchanged', before: { type: 'ApiConnection' }, after: { type: 'ApiConnection' } },
          },
          edges: {},
          summary: { added: 0, modified: 0, removed: 1, unchanged: 1, edgeChanges: 0 },
        },
      })
    );
    const wrapper = ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    expect(renderHook(() => useNodeConnectionId('Removed_Sql'), { wrapper }).result.current).toBe('/connections/prod-sql');
    expect(renderHook(() => useNodeConnectionId('Live_Sql'), { wrapper }).result.current).toBe('/connections/draft-sql');

    // Consumption baseline without baselineWorkflow.connectionReferences reads normalized nonWorkflowDiff.connectionReferences before entries
    store.dispatch(
      setCompareState({
        isCompareView: true,
        baselineWorkflow: { definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: {} } },
        diff: {
          nodes: {
            Removed_Sql: { nodeId: 'Removed_Sql', status: 'removed', before: { type: 'ApiConnection' } },
          },
          edges: {},
          summary: { added: 0, modified: 0, removed: 1, unchanged: 0, edgeChanges: 0 },
        },
        nonWorkflowDiff: {
          notes: {},
          workflowParameters: {},
          connectionReferences: {
            sql: {
              referenceKey: 'sql',
              status: 'modified',
              before: { api: { id: '/apis/sql' }, connection: { id: '/connections/consumption-prod-sql' }, connectionName: 'prod-sql' },
              after: { api: { id: '/apis/sql' }, connection: { id: '/connections/draft-sql' }, connectionName: 'draft-sql' },
            },
          },
          counts: {
            notes: { added: 0, modified: 0, removed: 0, unchanged: 0 },
            workflowParameters: { added: 0, modified: 0, removed: 0, unchanged: 0 },
            connectionReferences: { added: 0, modified: 1, removed: 0, unchanged: 0 },
          },
        },
      })
    );
    expect(renderHook(() => useNodeConnectionId('Removed_Sql'), { wrapper }).result.current).toBe('/connections/consumption-prod-sql');
  });

  it('useIsCompareEditable and useIsNodeReadOnly allow editing live nodes in editable compare while locking removed nodes and host readOnly', () => {
    const createEditableStore = (hostReadOnly: boolean, isCompareView: boolean) => {
      const store = configureStore({
        reducer: {
          compare: compareSlice.reducer,
          designerOptions: () => ({ readOnly: hostReadOnly, isMonitoringView: false }),
        },
      });
      if (isCompareView) {
        store.dispatch(
          setCompareState({
            isCompareView: true,
            diff: {
              nodes: {
                Live_Action: { nodeId: 'Live_Action', status: 'modified', before: { type: 'Compose' }, after: { type: 'Compose' } },
                Removed_Action: { nodeId: 'Removed_Action', status: 'removed', before: { type: 'Compose' } },
              },
              edges: {},
              summary: { added: 0, modified: 1, removed: 1, unchanged: 0, edgeChanges: 0 },
            },
          })
        );
      }
      return ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    };

    const editableCompare = createEditableStore(false, true);
    expect(renderHook(() => useIsCompareEditable(), { wrapper: editableCompare }).result.current).toBe(true);
    expect(renderHook(() => useIsNodeReadOnly('Live_Action'), { wrapper: editableCompare }).result.current).toBe(false);
    expect(renderHook(() => useIsNodeReadOnly('Removed_Action'), { wrapper: editableCompare }).result.current).toBe(true);
    expect(renderHook(() => useIsNodeReadOnly('Removed_Action-#scope'), { wrapper: editableCompare }).result.current).toBe(true);

    const hostLockedCompare = createEditableStore(true, true);
    expect(renderHook(() => useIsCompareEditable(), { wrapper: hostLockedCompare }).result.current).toBe(false);
    expect(renderHook(() => useIsNodeReadOnly('Live_Action'), { wrapper: hostLockedCompare }).result.current).toBe(true);

    const normalDesigner = createEditableStore(false, false);
    expect(renderHook(() => useIsCompareEditable(), { wrapper: normalDesigner }).result.current).toBe(false);
    expect(renderHook(() => useIsNodeReadOnly('Removed_Action'), { wrapper: normalDesigner }).result.current).toBe(false);
  });
});
