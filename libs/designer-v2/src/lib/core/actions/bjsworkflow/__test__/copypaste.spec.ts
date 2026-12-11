// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { copyOperations, cutOperations, extendUpstreamNodeIdsForScopePaste, pasteOperation, pasteScopeOperation } from '../copypaste';
import * as serializer from '../serializer';
import * as addActions from '../add';
import * as operationDeserializer from '../operationdeserializer';
import { invalidateGraphLoadGeneration, isActiveGraphMetadataReady } from '../../../parsers/ParseReduxAction';
import { advanceGraphLoadGeneration, markGraphLoadGenerationReady } from '../../../parsers/graphLoadGeneration';
import type { RootState } from '../../..';
import { createWorkflowEdge, createWorkflowNode } from '../../../utils/graph';
import { clone, LOCAL_STORAGE_KEYS, type LogicAppsV2, WORKFLOW_NODE_TYPES } from '@microsoft/logic-apps-shared';
import { getMockedInitialRootState } from '../../../../__test__/mock-root-state';

// Graph shape:
//   root
//     manual (trigger)
//     Init_Variable          (source node at root, before the parallel split)
//     Init_Parallel          (parallel branch A — NOT upstream of branches B/C)
//     Condition_outer        (parallel branch B; scope with a True subgraph — paste site)
//        └── Condition_outer-actions (subgraph paste site inside the condition)
//     For_each               (parallel branch C; loop with an empty body — paste site)
const buildState = (): RootState => {
  const rootGraph = {
    id: 'root',
    type: WORKFLOW_NODE_TYPES.GRAPH_NODE,
    children: [
      createWorkflowNode('manual'),
      createWorkflowNode('Init_Variable'),
      createWorkflowNode('Init_Parallel'),
      {
        id: 'Condition_outer',
        type: WORKFLOW_NODE_TYPES.GRAPH_NODE,
        children: [
          createWorkflowNode('Condition_outer-#scope', WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE),
          {
            id: 'Condition_outer-actions',
            type: WORKFLOW_NODE_TYPES.SUBGRAPH_NODE,
            children: [createWorkflowNode('Condition_outer-actions-#subgraph', WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE)],
            edges: [],
          },
        ],
        edges: [createWorkflowEdge('Condition_outer-#scope', 'Condition_outer-actions')],
      },
      {
        id: 'For_each',
        type: WORKFLOW_NODE_TYPES.GRAPH_NODE,
        children: [createWorkflowNode('For_each-#scope', WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE)],
        edges: [],
      },
    ],
    edges: [
      createWorkflowEdge('manual', 'Init_Variable'),
      createWorkflowEdge('Init_Variable', 'Init_Parallel'),
      createWorkflowEdge('Init_Variable', 'Condition_outer'),
      createWorkflowEdge('Init_Variable', 'For_each'),
    ],
  } as any;

  return {
    workflow: {
      graph: rootGraph,
      nodesMetadata: {
        manual: { graphId: 'root', isRoot: true, isTrigger: true },
        Init_Variable: { graphId: 'root' },
        Init_Parallel: { graphId: 'root' },
        Condition_outer: { graphId: 'root' },
        'Condition_outer-actions': { graphId: 'Condition_outer', parentNodeId: 'Condition_outer', subgraphType: 'CONDITIONAL_TRUE' },
        For_each: { graphId: 'root' },
      },
    },
    tokens: {
      outputTokens: {},
    },
  } as unknown as RootState;
};

const nodeMap: Record<string, string> = {
  manual: 'manual',
  Init_Variable: 'Init_Variable',
  Init_Parallel: 'Init_Parallel',
  Condition_outer: 'Condition_outer',
  'Condition_outer-actions': 'Condition_outer-actions',
  For_each: 'For_each',
};

describe('extendUpstreamNodeIdsForScopePaste', () => {
  it('returns only the caller ids when there is no enclosing graph or parent', () => {
    const state = buildState();
    const result = extendUpstreamNodeIdsForScopePaste(['Init_Variable'], undefined, undefined, state, nodeMap);
    expect(result).toEqual(['Init_Variable']);
  });

  it('surfaces the ancestor variable when pasting into a Condition subgraph', () => {
    // Pasting a scope into the True branch of Condition_outer. graphId is the subgraph node.
    const state = buildState();
    const result = extendUpstreamNodeIdsForScopePaste([], 'Condition_outer-actions', 'Condition_outer', state, nodeMap);
    expect(result).toContain('Init_Variable');
    expect(result).not.toContain('Init_Parallel');
  });

  it('surfaces the ancestor variable when pasting into a For each body even if parentId is undefined', () => {
    // Regression: pasting a Condition as the first/only action inside a For each. There is no
    // predecessor action, so parentId is undefined. The enclosing graphId (For_each) must still
    // surface the upstream Init_Variable while excluding the parallel-branch Init_Parallel.
    const state = buildState();
    const result = extendUpstreamNodeIdsForScopePaste([], 'For_each', undefined, state, nodeMap);
    expect(result).toContain('Init_Variable');
    expect(result).not.toContain('Init_Parallel');
  });

  it('deduplicates ids that already appear in the caller-provided upstream list', () => {
    const state = buildState();
    const result = extendUpstreamNodeIdsForScopePaste(['Init_Variable'], 'For_each', undefined, state, nodeMap);
    expect(result.filter((id) => id === 'Init_Variable')).toHaveLength(1);
  });
});

describe('copyOperations clipboard payload', () => {
  const createState = () => {
    const state = clone(getMockedInitialRootState());
    state.workflow.idReplacements = { Resolve: 'Resolve_Renamed' };
    state.workflow.operations = {
      Query: {
        type: 'ServiceProvider',
        description: 'Keep the authored query',
        inputs: {
          serviceProviderConfiguration: {
            serviceProviderId: '/serviceProviders/sql',
            operationId: 'executeQuery',
            connectionName: "@outputs('Resolve')",
          },
          parameters: { query: 'select 1' },
        },
        runAfter: { Outside: ['Succeeded'] },
      },
      Follow: { type: 'Compose', inputs: 'next', runAfter: { Query: ['Succeeded'], Outside: ['Succeeded'] } },
    };
    state.operations.operationInfo = {
      Query: { type: 'ServiceProvider', connectorId: '/serviceProviders/sql', operationId: 'executeQuery' },
      Follow: { type: 'Compose', connectorId: 'connectionless', operationId: 'compose' },
    };
    state.operations.inputParameters = { Query: { parameterGroups: {} }, Follow: { parameterGroups: {} } };
    state.connections.connectionsMapping = {
      Query: { kind: 'expression', expression: "@outputs('Resolve')", designTimeReferenceKey: 'SqlDesign' },
      Follow: null,
    };
    state.connections.connectionReferences = {
      SqlDesign: { api: { id: '/serviceProviders/sql' }, connection: { id: '/connections/SqlDesign' } },
    };
    state.tokens.outputTokens = { Query: { tokens: [], upstreamNodeIds: [] }, Follow: { tokens: [], upstreamNodeIds: ['Query'] } };
    return state;
  };
  const createStore = (state: RootState) => configureStore({ reducer: () => state });
  const readClipboard = () => JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.CLIPBOARD) ?? '{}');

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.removeItem(LOCAL_STORAGE_KEYS.CLIPBOARD);
  });

  it('copies each selected action once, preserving runtime inputs and only the internal runAfter edge', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    const state = createState();
    const original = clone(state);

    await createStore(state)
      .dispatch(copyOperations({ nodeIds: ['Query', 'Follow'] }))
      .unwrap();

    const copied = readClipboard();
    expect(copied).toMatchObject({
      mslaNode: true,
      isMultiNode: true,
      edges: [{ source: 'Query-copy', target: 'Follow-copy' }],
    });
    expect(copied.nodes).toHaveLength(2);
    expect(copied.nodes[0]).toMatchObject({
      nodeId: 'Query-copy',
      isScopeNode: false,
      nodeComment: 'Keep the authored query',
      nodeConnectionData: {
        kind: 'expression',
        expression: "@outputs('Resolve_Renamed')",
        designTimeReferenceKey: 'SqlDesign',
      },
      nodeData: { nodeInputs: { preservedConnectionInputs: (state.workflow.operations.Query as LogicAppsV2.ServiceProvider).inputs } },
    });
    expect(copied.nodes[1]).toMatchObject({ nodeId: 'Follow-copy', isScopeNode: false, nodeConnectionData: null });
    expect(state).toEqual(original);
  });

  it('embeds selected scope children only once and retains their connection binding and static result', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    const state = createState();
    const scope = {
      type: 'Scope',
      actions: { Query: state.workflow.operations.Query },
      runAfter: {},
    } as LogicAppsV2.ScopeAction;
    state.workflow.operations.Container = scope;
    state.operations.operationInfo.Container = { type: 'Scope', connectorId: 'connectionless', operationId: 'scope' };
    const staticResult = { outputs: { body: 'mocked SQL result' } };
    state.staticResults.properties.Query0 = staticResult;
    const serialize = vi.spyOn(serializer, 'serializeOperation').mockResolvedValue(scope);
    const store = createStore(state);

    await store.dispatch(copyOperations({ nodeIds: ['Container', 'Query', 'Follow'] })).unwrap();

    const copied = readClipboard();
    expect(copied.nodes.map((node: { nodeId: string }) => node.nodeId)).toEqual(['Container-copy', 'Follow-copy']);
    expect(copied.nodes[0]).toEqual({
      nodeId: 'Container-copy',
      serializedOperation: scope,
      isScopeNode: true,
      allConnectionData: {
        Query: {
          mapping: { kind: 'expression', expression: "@outputs('Resolve_Renamed')", designTimeReferenceKey: 'SqlDesign' },
          referenceKey: 'SqlDesign',
          connectionReference: state.connections.connectionReferences.SqlDesign,
        },
      },
      staticResults: { Query: staticResult },
    });
    expect(serialize).toHaveBeenCalledTimes(2);
    expect(serialize).toHaveBeenNthCalledWith(1, store.getState(), 'Container', {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
    expect(serialize).toHaveBeenNthCalledWith(2, store.getState(), 'Container', {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
  });

  it('leaves the clipboard untouched for an empty selection', async () => {
    localStorage.setItem(LOCAL_STORAGE_KEYS.CLIPBOARD, 'previous clipboard');

    await createStore(createState())
      .dispatch(copyOperations({ nodeIds: [] }))
      .unwrap();

    expect(localStorage.getItem(LOCAL_STORAGE_KEYS.CLIPBOARD)).toBe('previous clipboard');
  });

  it('does not delete the copied selection if the host enters monitoring before Copy settles', async () => {
    const authoring = createState();
    const monitoring = { ...authoring, designerOptions: { ...authoring.designerOptions, readOnly: false, isMonitoringView: true } };
    let currentState = authoring;
    let finishCopy!: () => void;
    const copyPending = new Promise<void>((resolve) => {
      finishCopy = resolve;
    });
    const dispatch = vi.fn(() => copyPending);
    const cutPending = cutOperations({ nodeIds: ['Follow'] })(dispatch, () => currentState, undefined);
    currentState = monitoring;
    finishCopy();
    await cutPending;

    expect(dispatch).toHaveBeenCalledTimes(3); // Cut pending, Copy thunk, Cut fulfilled. No Delete thunk.
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: cutOperations.fulfilled.type }));
  });

  it('writes the same multi-node envelope to the native clipboard when that API is available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { readText: vi.fn(), writeText } });
    localStorage.setItem(LOCAL_STORAGE_KEYS.CLIPBOARD, 'local fallback');

    await createStore(createState())
      .dispatch(copyOperations({ nodeIds: ['Follow'] }))
      .unwrap();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writeText.mock.calls[0][0])).toMatchObject({
      mslaNode: true,
      isMultiNode: true,
      nodes: [{ nodeId: 'Follow-copy', isScopeNode: false }],
      edges: [],
    });
    expect(localStorage.getItem(LOCAL_STORAGE_KEYS.CLIPBOARD)).toBe('local fallback');
  });
});

describe('pasteOperation / pasteScopeOperation compare edit lock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const makeCompareState = (isCompareView: boolean): RootState => {
    const state = clone(getMockedInitialRootState());
    state.designerOptions.readOnly = false;
    state.designerOptions.isMonitoringView = false;
    state.compare = { ...(state.compare ?? {}), isCompareView } as any;
    state.workflow.nodesMetadata = {
      manual: { graphId: 'root', isRoot: true, isTrigger: true },
    } as any;
    return state;
  };

  const singlePastePayload = {
    relationshipIds: { graphId: 'root', parentId: 'manual' },
    nodeId: 'Compose-copy',
    nodeData: {
      id: 'Compose-copy',
      nodeInputs: { parameterGroups: {} },
      nodeOutputs: { outputs: {} },
      nodeDependencies: { inputs: {}, outputs: {} },
    } as any,
    nodeTokenData: { tokens: [] } as any,
    operationInfo: { connectorId: 'connectionProviders/dataOperationNew', operationId: 'compose', type: 'Compose' },
  };

  const scopePastePayload = {
    relationshipIds: { graphId: 'root', parentId: 'manual' },
    nodeId: 'Scope-copy',
    serializedValue: { type: 'Scope', actions: {}, runAfter: {} } as LogicAppsV2.OperationDefinition,
    allConnectionData: {},
    staticResults: {},
    upstreamNodeIds: ['manual'],
  };

  it('is a no-op for pasteOperation when compare.isCompareView is true', async () => {
    const state = makeCompareState(true);
    const dispatch = vi.fn();

    await pasteOperation(singlePastePayload)(dispatch, () => state, undefined);

    const dispatchedTypes = dispatch.mock.calls.map(([action]) => action?.type);
    expect(dispatchedTypes).not.toContain('workflow/pasteNode');
    expect(dispatchedTypes).not.toContain('operations/initializeNodes');
    expect(dispatchedTypes).not.toContain('panel/setIsPanelLoading');
  });

  it('is a no-op for pasteScopeOperation when compare.isCompareView is true', async () => {
    const state = makeCompareState(true);
    const dispatch = vi.fn();

    await pasteScopeOperation(scopePastePayload)(dispatch, () => state, undefined);

    const dispatchedTypes = dispatch.mock.calls.map(([action]) => action?.type);
    expect(dispatchedTypes).not.toContain('workflow/pasteScopeNode');
    expect(dispatchedTypes).not.toContain('panel/setIsPanelLoading');
  });

  it('aborts pasteOperation continuation dispatches and clears panel loading if Compare activates during await', async () => {
    let currentState = makeCompareState(false);
    let resolveInit!: () => void;
    vi.spyOn(addActions, 'initializeOperationDetails').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInit = resolve;
        })
    );

    const dispatch = vi.fn();
    const pending = pasteOperation(singlePastePayload)(dispatch, () => currentState, undefined);

    await vi.waitFor(() => expect(resolveInit).toBeDefined());
    currentState = makeCompareState(true);
    resolveInit();
    await pending;

    const dispatchedTypes = dispatch.mock.calls.map(([action]) => action?.type);
    expect(dispatchedTypes).toContain('workflow/pasteNode');
    expect(dispatchedTypes).not.toContain('operations/initializeNodes');
    expect(dispatchedTypes).not.toContain('tokens/addDynamicTokens');
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'panel/setIsPanelLoading', payload: false }));
  });

  it('aborts pasteScopeOperation continuation dispatches and clears panel loading if Compare activates during await', async () => {
    let currentState = makeCompareState(false);
    let resolveMetadata!: () => void;
    vi.spyOn(operationDeserializer, 'initializeOperationMetadata').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveMetadata = resolve;
        })
    );
    const initDynamicSpy = vi.spyOn(operationDeserializer, 'initializeDynamicDataInNodes').mockResolvedValue(undefined as any);

    const dispatch = vi.fn();
    const pending = pasteScopeOperation(scopePastePayload)(dispatch, () => currentState, undefined);

    await vi.waitFor(() => expect(resolveMetadata).toBeDefined());
    currentState = makeCompareState(true);
    resolveMetadata();
    await pending;

    expect(initDynamicSpy).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'panel/setIsPanelLoading', payload: false }));
  });

  it('reports isActiveGraphMetadataReady=false while pasteOperation and pasteScopeOperation are awaiting async hydration', async () => {
    const state = makeCompareState(false);
    // Start with an empty workflow so areLiveOperationsInitialized(state) is true
    state.workflow.operations = {};
    expect(isActiveGraphMetadataReady(state)).toBe(true);

    let resolveSingle!: () => void;
    vi.spyOn(addActions, 'initializeOperationDetails').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSingle = resolve;
        })
    );
    const singlePending = pasteOperation(singlePastePayload)(vi.fn(), () => state, undefined);
    await vi.waitFor(() => expect(resolveSingle).toBeDefined());
    expect(isActiveGraphMetadataReady(state)).toBe(false);
    resolveSingle();
    await singlePending;
    expect(isActiveGraphMetadataReady(state)).toBe(true);

    let resolveScope!: () => void;
    vi.spyOn(operationDeserializer, 'initializeOperationMetadata').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveScope = resolve;
        })
    );
    vi.spyOn(operationDeserializer, 'initializeDynamicDataInNodes').mockResolvedValue(undefined as any);
    const scopePending = pasteScopeOperation(scopePastePayload)(vi.fn(), () => state, undefined);
    await vi.waitFor(() => expect(resolveScope).toBeDefined());
    expect(isActiveGraphMetadataReady(state)).toBe(false);
    resolveScope();
    await scopePending;
    expect(isActiveGraphMetadataReady(state)).toBe(true);
  });

  it('blocks scopedDispatch writes from pasteOperation helpers after Compare activates or graph generation advances', async () => {
    // Case 1: compare.isCompareView flips to true while initializeOperationDetails is in flight
    let currentState = makeCompareState(false);
    let capturedDispatch!: any;
    let resolveInit!: () => void;
    vi.spyOn(addActions, 'initializeOperationDetails').mockImplementation((_id, _info, _getState, passedDispatch) => {
      capturedDispatch = passedDispatch;
      return new Promise<void>((resolve) => {
        resolveInit = resolve;
      });
    });

    const dispatch = vi.fn();
    const pending = pasteOperation(singlePastePayload)(dispatch, () => currentState, undefined);
    await vi.waitFor(() => expect(resolveInit).toBeDefined());

    dispatch.mockClear();
    currentState = makeCompareState(true);
    capturedDispatch({ type: 'operations/lateHelperWrite' });
    expect(dispatch).not.toHaveBeenCalled();
    resolveInit();
    await pending;

    expect(dispatch.mock.calls.map(([a]) => a?.type)).toEqual(['panel/setIsPanelLoading', 'pasteOperation/fulfilled']);

    // Case 2: graph load generation advances (e.g., quick Compare round-trip back to a new normal graph)
    currentState = makeCompareState(false);
    capturedDispatch = undefined;
    resolveInit = undefined as any;
    const dispatchGen = vi.fn();
    const pendingGen = pasteOperation(singlePastePayload)(dispatchGen, () => currentState, undefined);
    await vi.waitFor(() => expect(resolveInit).toBeDefined());

    dispatchGen.mockClear();
    invalidateGraphLoadGeneration();
    capturedDispatch({ type: 'operations/lateStaleGenerationWrite' });
    resolveInit();
    await pendingGen;

    expect(dispatchGen.mock.calls.map(([a]) => a?.type)).toEqual(['pasteOperation/fulfilled']);
  });

  it('blocks scopedDispatch writes from pasteScopeOperation helpers after Compare activates or graph generation advances', async () => {
    let currentState = makeCompareState(false);
    let capturedMetaDispatch!: any;
    let resolveMetadata!: () => void;
    vi.spyOn(operationDeserializer, 'initializeOperationMetadata').mockImplementation(
      (_workflow, _connRefs, _params, _customCode, _kind, passedDispatch) => {
        capturedMetaDispatch = passedDispatch;
        return new Promise<void>((resolve) => {
          resolveMetadata = resolve;
        });
      }
    );
    let capturedDynamicDispatch!: any;
    let resolveDynamic!: () => void;
    vi.spyOn(operationDeserializer, 'initializeDynamicDataInNodes').mockImplementation((_getState, passedDispatch) => {
      capturedDynamicDispatch = passedDispatch;
      return new Promise<void>((resolve) => {
        resolveDynamic = resolve;
      }) as any;
    });

    // Case 1: compare.isCompareView flips during initializeOperationMetadata
    const dispatch1 = vi.fn();
    const pending1 = pasteScopeOperation(scopePastePayload)(dispatch1, () => currentState, undefined);
    await vi.waitFor(() => expect(resolveMetadata).toBeDefined());

    dispatch1.mockClear();
    currentState = makeCompareState(true);
    capturedMetaDispatch({ type: 'operations/lateScopeMetaWrite' });
    expect(dispatch1).not.toHaveBeenCalled();
    resolveMetadata();
    await pending1;
    expect(dispatch1.mock.calls.map(([a]) => a?.type)).toEqual(['panel/setIsPanelLoading', 'pasteScopeOperation/fulfilled']);

    // Case 2: generation advances during initializeDynamicDataInNodes
    currentState = makeCompareState(false);
    vi.spyOn(operationDeserializer, 'initializeOperationMetadata').mockResolvedValue(undefined as any);
    const dispatch2 = vi.fn();
    const pending2 = pasteScopeOperation(scopePastePayload)(dispatch2, () => currentState, undefined);
    await vi.waitFor(() => expect(resolveDynamic).toBeDefined());

    dispatch2.mockClear();
    invalidateGraphLoadGeneration();
    capturedDynamicDispatch({ type: 'operations/lateScopeDynamicWrite' });
    resolveDynamic();
    await pending2;
    expect(dispatch2.mock.calls.map(([a]) => a?.type)).toEqual(['pasteScopeOperation/fulfilled']);
  });

  it('does not let a superseded paste block readiness or clear panel loading for a replacement graph generation', async () => {
    const state = makeCompareState(false);
    state.workflow.operations = {};

    const gen1 = advanceGraphLoadGeneration();
    markGraphLoadGenerationReady(gen1);
    expect(isActiveGraphMetadataReady(state)).toBe(true);

    let resolveSupersededPaste!: () => void;
    vi.spyOn(addActions, 'initializeOperationDetails').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSupersededPaste = resolve;
        })
    );

    const supersededDispatch = vi.fn();
    const supersededPending = pasteOperation(singlePastePayload)(supersededDispatch, () => state, undefined);
    await vi.waitFor(() => expect(resolveSupersededPaste).toBeDefined());

    // Generation 1 is blocked while its paste is in flight
    expect(isActiveGraphMetadataReady(state)).toBe(false);

    // Replace the graph with generation 2 and mark it ready while generation 1's paste is still pending
    const gen2 = advanceGraphLoadGeneration();
    markGraphLoadGenerationReady(gen2);
    expect(isActiveGraphMetadataReady(state)).toBe(true);

    // When the superseded generation 1 paste settles later, it must NOT dispatch setIsPanelLoading(false)
    supersededDispatch.mockClear();
    resolveSupersededPaste();
    await supersededPending;
    expect(supersededDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'panel/setIsPanelLoading', payload: false }));
    expect(isActiveGraphMetadataReady(state)).toBe(true);
  });
});
