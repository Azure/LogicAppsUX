import type React from 'react';
import { configureStore } from '@reduxjs/toolkit';
import { renderHook } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { describe, expect, it } from 'vitest';
import { Deserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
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
import {
  selectEffectiveCompareOverlay,
  selectEffectiveWorkflowGraph,
  useEffectiveNodeIds,
  useHandoffActionsForAgent,
  useRootTriggerId,
} from '../../workflow/workflowSelectors';
import workflowReducer, { collapseGraphsToShowNode } from '../../workflow/workflowSlice';
import { useNodeConnectionId } from '../../connection/connectionSelector';
import { useOperationVisuals, useParameterStaticResult, useRawInputParameters } from '../../operation/operationSelector';
import { useOperationInfo } from '../../selectors/actionMetadataSelector';
import { StaticResultOption } from '../../../actions/bjsworkflow/staticresults';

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
    const createEditableStore = (
      hostReadOnly: boolean,
      isCompareView: boolean,
      activeHistoryTransactions = 0,
      isMonitoringView = false
    ) => {
      const store = configureStore({
        reducer: {
          compare: compareSlice.reducer,
          designerOptions: () => ({ readOnly: hostReadOnly, isMonitoringView }),
          undoRedo: () => ({ activeHistoryTransactions }),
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

    const reloadingCompare = createEditableStore(false, true, 1);
    expect(renderHook(() => useIsNodeReadOnly('Live_Action'), { wrapper: reloadingCompare }).result.current).toBe(true);

    const monitoringCompare = createEditableStore(false, true, 0, true);
    expect(renderHook(() => useIsCompareEditable(), { wrapper: monitoringCompare }).result.current).toBe(false);
    expect(renderHook(() => useIsNodeReadOnly('Live_Action'), { wrapper: monitoringCompare }).result.current).toBe(true);

    const normalDesigner = createEditableStore(false, false);
    expect(renderHook(() => useIsCompareEditable(), { wrapper: normalDesigner }).result.current).toBe(false);
    expect(renderHook(() => useIsNodeReadOnly('Removed_Action'), { wrapper: normalDesigner }).result.current).toBe(false);
  });

  it('memoizes selectEffectiveCompareOverlay independently of workflow.operations edits, includes removed ghosts in useEffectiveNodeIds, and expands collapsed ancestors for removed ghosts', () => {
    const draftGraph = {
      id: 'root',
      type: 'GRAPH_NODE',
      children: [
        { id: 'manual', type: 'OPERATION_NODE' },
        {
          id: 'Scope_1',
          type: 'GRAPH_NODE',
          children: [
            { id: 'Scope_1-#scope', type: 'SCOPE_CARD_NODE' },
            { id: 'Live_Child', type: 'OPERATION_NODE' },
          ],
          edges: [{ id: 'Scope_1-#scope-Live_Child', source: 'Scope_1-#scope', target: 'Live_Child', type: 'ONLY_EDGE' }],
        },
      ],
      edges: [{ id: 'manual-Scope_1', source: 'manual', target: 'Scope_1', type: 'ONLY_EDGE' }],
    } as any;
    const baselineGraph = {
      id: 'root',
      type: 'GRAPH_NODE',
      children: [
        { id: 'manual', type: 'OPERATION_NODE' },
        {
          id: 'Scope_1',
          type: 'GRAPH_NODE',
          children: [
            { id: 'Scope_1-#scope', type: 'SCOPE_CARD_NODE' },
            { id: 'Live_Child', type: 'OPERATION_NODE' },
            { id: 'Removed_Child', type: 'OPERATION_NODE' },
          ],
          edges: [
            { id: 'Scope_1-#scope-Live_Child', source: 'Scope_1-#scope', target: 'Live_Child', type: 'ONLY_EDGE' },
            { id: 'Live_Child-Removed_Child', source: 'Live_Child', target: 'Removed_Child', type: 'ONLY_EDGE' },
          ],
        },
      ],
      edges: [{ id: 'manual-Scope_1', source: 'manual', target: 'Scope_1', type: 'ONLY_EDGE' }],
    } as any;

    const store = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        workflow: workflowReducer,
        designerOptions: () => ({ readOnly: false, isMonitoringView: false }),
      },
      preloadedState: {
        workflow: {
          graph: draftGraph,
          operations: {
            manual: { type: 'Request', kind: 'Http' },
            Scope_1: { type: 'Scope', actions: {} },
            Live_Child: { type: 'Compose', inputs: 'v1' },
          },
          nodesMetadata: {
            manual: { graphId: 'root', isTrigger: true },
            Scope_1: { graphId: 'root', actionCount: 1 },
            Live_Child: { graphId: 'Scope_1' },
          },
          collapsedGraphIds: { Scope_1: true },
          focusedCanvasNodeId: undefined,
          idReplacements: {},
          newlyAddedOperations: {},
          isDirty: false,
          isDraftMode: false,
          timelineRepetitionIndex: 0,
          timelineRepetitionArray: [],
          agentsGraphLeafComponents: {},
          edgeCountsByLocation: {},
        } as any,
      },
    });
    store.dispatch(
      setCompareState({
        isCompareView: true,
        baselineDeserialized: {
          graph: baselineGraph,
          actionData: {
            manual: { type: 'Request', kind: 'Http' },
            Scope_1: { type: 'Scope', actions: {} },
            Live_Child: { type: 'Compose', inputs: 'v1' },
            Removed_Child: { type: 'Compose', inputs: 'gone' },
          },
          nodesMetadata: {
            manual: { graphId: 'root', isTrigger: true },
            Scope_1: { graphId: 'root', actionCount: 2 },
            Live_Child: { graphId: 'Scope_1' },
            Removed_Child: { graphId: 'Scope_1' },
          },
        } as any,
        diff: {
          nodes: {
            Removed_Child: { nodeId: 'Removed_Child', status: 'removed', before: { type: 'Compose', inputs: 'gone' } },
          },
          edges: {},
          summary: { added: 0, modified: 0, removed: 1, unchanged: 3, edgeChanges: 0 },
        },
      })
    );

    const state1 = store.getState() as any;
    const overlay1 = selectEffectiveCompareOverlay(state1);
    const stateWithEditedOperation = {
      ...state1,
      workflow: {
        ...state1.workflow,
        operations: {
          ...state1.workflow.operations,
          Live_Child: { type: 'Compose', inputs: 'v2' },
        },
      },
    };
    const overlay2 = selectEffectiveCompareOverlay(stateWithEditedOperation);
    expect(overlay2).toBe(overlay1);

    const wrapper = ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    const effectiveIds = renderHook(() => useEffectiveNodeIds(), { wrapper }).result.current;
    expect(effectiveIds).toContain('Removed_Child');
    expect(effectiveIds).toContain('Live_Child');

    // Expanding collapsed ancestors for a removed ghost using the effective graph uncollapses Scope_1
    const effectiveGraph = selectEffectiveWorkflowGraph(state1);
    expect(store.getState().workflow.collapsedGraphIds.Scope_1).toBe(true);
    store.dispatch(collapseGraphsToShowNode({ nodeId: 'Removed_Child', graph: effectiveGraph }));
    expect(store.getState().workflow.collapsedGraphIds.Scope_1).toBe(false);
  });

  it('useParameterStaticResult falls back to baseline staticResults only for removed ghost nodes, not live draft nodes that removed static results', () => {
    const store = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        operations: () => ({
          staticResults: {},
        }),
      },
    });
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
    store.dispatch(
      setCompareBaselineData({
        baselineMetadata: {
          operationInfo: {},
          operationMetadata: {},
          actionMetadata: {},
          outputParameters: {},
          dependencies: {},
          staticResults: {
            Live_Action: { name: 'Live_Action0', staticResultOptions: StaticResultOption.ENABLED },
            Removed_Action: { name: 'Removed_Action0', staticResultOptions: StaticResultOption.ENABLED },
          },
        },
      })
    );

    const wrapper = ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    expect(renderHook(() => useParameterStaticResult('Live_Action'), { wrapper }).result.current).toBeUndefined();
    expect(renderHook(() => useParameterStaticResult('Removed_Action'), { wrapper }).result.current).toEqual({
      name: 'Removed_Action0',
      staticResultOptions: StaticResultOption.ENABLED,
    });
  });

  it('uses only Production operation metadata for removed nodes, even while stale Draft data is present', () => {
    const staleInfo = { connectorId: 'draft', operationId: 'compose', type: 'Compose' };
    const baselineInfo = { connectorId: 'production', operationId: 'request', type: 'Request' };
    const staleInputs = { parameterGroups: {}, preservedConnectionInputs: { origin: 'draft' } };
    const baselineInputs = { parameterGroups: {}, preservedConnectionInputs: { origin: 'production' } };
    const store = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        operations: () => ({
          operationInfo: { Removed: staleInfo },
          operationMetadata: { Removed: { iconUri: 'draft.svg', brandColor: 'blue' } },
          inputParameters: { Removed: staleInputs, Live: staleInputs },
        }),
      },
    });
    store.dispatch(
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {
            Removed: { nodeId: 'Removed', status: 'removed', before: { type: 'Request' } },
            Live: { nodeId: 'Live', status: 'modified', before: { type: 'Request' }, after: { type: 'Compose' } },
          },
          edges: {},
          summary: { added: 0, modified: 1, removed: 1, unchanged: 0, edgeChanges: 0 },
        },
      })
    );
    store.dispatch(
      setCompareBaselineData({
        beforeInputParameters: { Removed: baselineInputs, Live: baselineInputs },
        beforeSettings: {},
        baselineMetadata: {
          ...store.getState().compare.baselineMetadata,
          operationInfo: { Removed: baselineInfo, Live: baselineInfo },
          operationMetadata: { Removed: { iconUri: 'production.svg', brandColor: 'green' } },
        },
      })
    );
    const wrapper = ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    const { result, rerender } = renderHook(
      ({ id }) => ({ info: useOperationInfo(id), visuals: useOperationVisuals(id), inputs: useRawInputParameters(id) }),
      { initialProps: { id: 'Removed' }, wrapper }
    );
    expect(result.current).toEqual({
      info: baselineInfo,
      visuals: { iconUri: 'production.svg', brandColor: 'green' },
      inputs: baselineInputs,
    });

    rerender({ id: 'Live' });
    expect(result.current.info.type).toBe('');
    expect(result.current.inputs).toEqual(staleInputs);
  });

  it("reads a removed agent's handoffs from Production, without restoring a live agent's deleted tools", () => {
    const agent = {
      type: 'Agent',
      tools: {
        Route: {
          type: 'AgentCondition',
          description: 'Route to support',
          actions: { Transfer: { type: 'AgentHandoff', inputs: { name: 'Support' } } },
        },
      },
    };
    const makeBaseline = (nodeId: string) =>
      Deserialize({ $schema: '', contentVersion: '1.0.0.0', actions: { [nodeId]: agent } }, null, false);
    const store = configureStore({
      reducer: {
        compare: compareSlice.reducer,
        operations: () => ({ inputParameters: {} }),
        workflow: () => ({ operations: { Live: { type: 'Agent', tools: {} } }, nodesMetadata: {} }),
      },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
    const setAgentBaseline = (nodeId: string, status: 'removed' | 'modified') =>
      store.dispatch(
        setCompareState({
          isCompareView: true,
          baselineDeserialized: makeBaseline(nodeId),
          diff: { nodes: { [nodeId]: { nodeId, status } }, edges: {}, summary: emptySummary },
        })
      );
    const emptySummary = { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 };
    setAgentBaseline('Removed', 'removed');
    const removed = renderHook(() => useHandoffActionsForAgent('Removed'), { wrapper });
    expect(removed.result.current).toEqual([
      { id: 'Transfer', toolId: 'Route', toolDescription: 'Route to support', targetId: 'Support', isSingleAction: true },
    ]);
    removed.unmount();
    setAgentBaseline('Live', 'modified');
    expect(renderHook(() => useHandoffActionsForAgent('Live'), { wrapper }).result.current).toEqual([]);
  });
});
