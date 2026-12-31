import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockHttpClient } from '../../../../__test__/mock-http-client';
import {
  ExpressionParser,
  InitConnectionService,
  InitExperimentationServiceService,
  InitLoggerService,
  InitOperationManifestService,
  InitWorkflowService,
  type LogicAppsV2,
  SerializationErrorCode,
  StandardOperationManifestService,
  StaticResultService,
} from '@microsoft/logic-apps-shared';
import { configureStore } from '@reduxjs/toolkit';
import { ValueSegmentType, type ParameterInfo } from '@microsoft/designer-ui';
import { revertCompareCodeFile, revertCompareVariables } from '../compare/revertThunks';
import type { Workflow } from '../../../../common/models/workflow';
import { Deserialize as BJSDeserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import { getReactQueryClient } from '../../../ReactQueryProvider';
import { initializeGraphState, isActiveGraphMetadataReady } from '../../../parsers/ParseReduxAction';
import {
  advanceGraphLoadGeneration,
  areLiveOperationsInitialized,
  isGraphLoadGenerationReady,
  markGraphLoadGenerationReady,
} from '../../../parsers/graphLoadGeneration';
import compareReducer, { setCompareState } from '../../../state/compare/compareSlice';
import connectionReducer, {
  initializeConnectionReferences,
  initializeConnectionsMappings,
} from '../../../state/connection/connectionSlice';
import customCodeReducer, {
  addOrUpdateCustomCode,
  deleteCustomCode,
  initCustomCode,
  renameCustomCodeFile,
} from '../../../state/customcode/customcodeSlice';
import designerOptionsReducer, { initDesignerOptions } from '../../../state/designerOptions/designerOptionsSlice';
import modalReducer from '../../../state/modal/modalSlice';
import { selectEffectiveNotes } from '../../../state/notes/notesSelectors';
import notesReducer, { deleteNote, initializeNotes, restoreNote } from '../../../state/notes/notesSlice';
import { ErrorLevel } from '../../../state/operation/errorLevel';
import operationsReducer, {
  addDynamicInputs,
  initializeNodes,
  initializeOperationInfo,
  updateErrorDetails,
  updateNodeParameters,
  updateNodeSettings,
} from '../../../state/operation/operationMetadataSlice';
import panelReducer, { changePanelNode } from '../../../state/panel/panelSlice';
import settingsReducer, { setValidationError } from '../../../state/setting/settingSlice';
import { revalidateNodeSettings, ValidationErrorKeys, ValidationErrorType } from '../../../../ui/settings/validation/validation';
import { resolveFoundryVersionDefaults } from '../../../../ui/panel/nodeDetailsPanel/tabs/parametersTab/helpers';
import staticResultsReducer from '../../../state/staticresultschema/staticresultsSlice';
import tokensReducer, { initializeTokensAndVariables } from '../../../state/tokens/tokensSlice';
import undoRedoReducer, { beginHistoryTransaction, endHistoryTransaction } from '../../../state/undoRedo/undoRedoSlice';
import type { WorkflowKind } from '../../../state/workflow/workflowInterfaces';
import {
  selectEffectiveNodesMetadata,
  selectEffectiveOperations,
  selectEffectiveWorkflowGraph,
} from '../../../state/workflow/workflowSelectors';
import workflowReducer, { replaceId, setIsWorkflowDirty, setWorkflowKind } from '../../../state/workflow/workflowSlice';
import workflowParametersReducer, {
  initializeParameters,
  updateParameter,
} from '../../../state/workflowparameters/workflowparametersSlice';
import { diffNonWorkflowData, mergeDeserializedWorkflows } from '../../../utils/compare';
import { getParameterCompareStatus } from '../../../utils/compare/parameterDiff';
import { restoreParameterValues } from '../../../utils/compare/revertParameter';
import { historyTransactionGuardMiddleware } from '../../../utils/middleware';
import { getCustomCodeFilesWithData, getParameterFromName } from '../../../utils/parameters/helper';
import { createExpressionToken, createLiteralValueSegment, createParameterToken } from '../../../utils/parameters/segment';
import {
  REMOVED_WORKFLOW_PARAM_ID_PREFIX,
  recomputeCompareDiff,
  revertCompareNode,
  revertCompareNote,
  revertCompareRunAfter,
  revertCompareWorkflowParameter,
} from '../compareRevert';
import { renameWorkflowCustomCode } from '../customCode';
import { deleteOperation } from '../delete';
import { clearPendingFoundryUpdate, getPendingFoundryUpdate, setPendingFoundryUpdate } from '../foundryUpdates';
import { deserializeCompareBaselineMetadata } from '../operationdeserializer';
import { serializeWorkflow } from '../serializer';
import { onRedoClick, onUndoClick } from '../undoRedo';
import constants from '../../../../common/constants';

const makeWorkflow = (actions: Record<string, any>, extra?: Partial<Workflow> & { triggers?: Record<string, any> }): Workflow => ({
  definition: {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    triggers: extra?.triggers ?? { manual: { type: 'Request', kind: 'Http' } },
    actions,
  } as any,
  connectionReferences: extra?.connectionReferences ?? {},
  parameters: extra?.parameters ?? {},
  notes: extra?.notes ?? {},
  kind: extra?.kind ?? 'Stateful',
});

const initPowerShellManifest = () => {
  getReactQueryClient().clear();
  InitOperationManifestService({
    isSupported: (type: string) => type === 'PowershellCode',
    isBuiltInConnector: () => true,
    isAliasingSupported: () => false,
    getOperationInfo: vi.fn().mockResolvedValue({ connectorId: 'connectionProviders/inlineCode', operationId: 'powershellCode' }),
    getOperationManifest: vi.fn().mockResolvedValue({
      properties: {
        inputs: {
          type: 'object',
          properties: { CodeFile: { 'x-ms-editor': 'code', 'x-ms-editor-options': { language: 'powershell', rawValue: true } } },
        },
        outputs: { type: 'object', properties: {} },
      },
    }),
  } as any);
};

const initConnectionTestManifest = (type: 'Compose' | 'ServiceProvider' | 'Http') => {
  getReactQueryClient().clear();
  InitOperationManifestService({
    isSupported: (operationType: string) => operationType === type,
    isBuiltInConnector: () => true,
    isAliasingSupported: () => false,
    getOperationInfo: vi.fn().mockResolvedValue({ connectorId: 'connectionProviders/test', operationId: 'compose' }),
    getOperationManifest: vi.fn().mockResolvedValue({
      properties: {
        connection: { required: type === 'ServiceProvider' },
        inputs: { type: 'object', properties: {} },
        outputs: { type: 'object', properties: {} },
      },
    }),
  } as any);
};

const buildTestStore = (draftWorkflow: Workflow, prodWorkflow: Workflow) => {
  markGraphLoadGenerationReady(advanceGraphLoadGeneration());
  const draftDeserialized = BJSDeserialize(draftWorkflow.definition, null, false, draftWorkflow.kind);
  const prodDeserialized = BJSDeserialize(prodWorkflow.definition, null, false, prodWorkflow.kind);
  const { diff } = mergeDeserializedWorkflows(draftDeserialized, prodDeserialized);
  const nonWorkflowDiff = diffNonWorkflowData({
    draftNotes: draftWorkflow.notes,
    prodNotes: prodWorkflow.notes,
    draftParameters: draftWorkflow.parameters,
    prodParameters: prodWorkflow.parameters,
    draftConnectionReferences: draftWorkflow.connectionReferences,
    prodConnectionReferences: prodWorkflow.connectionReferences,
  });

  const store = configureStore({
    reducer: {
      compare: compareReducer,
      workflow: workflowReducer,
      operations: operationsReducer,
      workflowParameters: workflowParametersReducer,
      connections: connectionReducer,
      notes: notesReducer,
      designerOptions: designerOptionsReducer,
      panel: panelReducer,
      tokens: tokensReducer,
      staticResults: staticResultsReducer,
      customCode: customCodeReducer,
      undoRedo: undoRedoReducer,
      settings: settingsReducer,
      modal: modalReducer,
    },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware({ serializableCheck: false }).prepend(historyTransactionGuardMiddleware),
  });

  // Pure Draft only in workflow/operations/parameters/notes/connections!
  store.dispatch({
    type: initializeGraphState.fulfilled.type,
    payload: {
      deserializedWorkflow: draftDeserialized,
      originalDefinition: draftWorkflow.definition,
    },
  });
  if (draftWorkflow.kind) {
    store.dispatch(setWorkflowKind(draftWorkflow.kind as WorkflowKind));
  }
  for (const [nodeId, op] of Object.entries(draftDeserialized.actionData)) {
    store.dispatch(
      initializeOperationInfo({
        id: nodeId,
        connectorId: 'connectionProviders/dataOperationNew',
        operationId: op.type.toLowerCase(),
        type: op.type,
        kind: op.kind,
      })
    );
  }
  store.dispatch(
    initializeNodes({
      nodes: Object.keys(draftDeserialized.actionData).map((nodeId) => ({
        id: nodeId,
        nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
        nodeOutputs: { outputs: {} },
        nodeDependencies: { inputs: {}, outputs: {} },
        settings: {},
      })),
    })
  );

  const draftParams: Record<string, any> = {};
  for (const [key, val] of Object.entries(draftWorkflow.parameters ?? {})) {
    draftParams[key] = { ...val, name: key };
  }
  store.dispatch(initializeParameters(draftParams));
  store.dispatch(initializeNotes(draftWorkflow.notes ?? {}));
  store.dispatch(initializeConnectionReferences(draftWorkflow.connectionReferences ?? {}));

  store.dispatch(
    setCompareState({
      isCompareView: true,
      diff,
      nonWorkflowDiff,
      baselineWorkflow: prodWorkflow,
      baselineDeserialized: prodDeserialized,
    })
  );

  return store;
};

describe('Editable Compare: pure-Draft overlay, live diff, and JSON-patch revert', () => {
  beforeEach(() => {
    InitOperationManifestService({
      isSupported: () => false,
      isBuiltInConnector: () => true,
      isAliasingSupported: () => false,
      getOperationInfo: vi.fn(),
      getOperationManifest: vi.fn(),
      getOperation: vi.fn(),
    } as any);
    vi.spyOn(StaticResultService(), 'getOperationResultSchema').mockResolvedValue(undefined);
    InitConnectionService({
      getConnections: vi.fn().mockResolvedValue([]),
      getConnection: vi.fn(),
      getUniqueConnectionName: vi.fn(),
      createConnection: vi.fn(),
      createAndAuthorizeOAuthConnection: vi.fn(),
      setupConnectionIfNeeded: vi.fn(),
      getConnectorAndSwagger: vi.fn(),
    } as any);
    InitWorkflowService({
      getDefinitionSchema: () => undefined,
    } as any);
    InitExperimentationServiceService({
      isFeatureEnabled: () => Promise.resolve(false),
      getFeatureValue: () => Promise.resolve(undefined),
    } as any);
    InitLoggerService([
      {
        log: vi.fn(),
        startTrace: vi.fn().mockReturnValue('trace-id'),
        endTrace: vi.fn(),
        logErrorWithFormatting: vi.fn(),
      } as any,
    ]);
  });

  it.each([false, true])('keeps wire-identical HTTP actions unchanged after live recompute (sibling edited: %s)', async (editSibling) => {
    getReactQueryClient().clear();
    InitOperationManifestService(
      new StandardOperationManifestService({
        apiVersion: '2018-11-01',
        baseUrl: 'https://example.invalid',
        httpClient: new MockHttpClient(),
      })
    );
    const prod = makeWorkflow({
      Fetch: {
        type: 'Http',
        inputs: { method: 'GET', uri: 'https://example.invalid/orders', retryPolicy: { type: 'fixed', count: 2, interval: 'PT5S' } },
        runAfter: {},
      },
      Notify: {
        type: 'Http',
        inputs: { method: 'POST', uri: 'https://example.invalid/notifications' },
        runAfter: { Fetch: ['Succeeded'] },
      },
    });
    const draft = structuredClone(prod);
    const store = buildTestStore(draft, prod);
    const status = (id: string) => store.getState().compare.nodes[id].status;
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));
    expect(status('Fetch')).toBe('unchanged');
    expect(status('Notify')).toBe('unchanged');

    if (editSibling) {
      const { id } = getParameterFromName(store.getState().operations.inputParameters.Notify, 'uri')!;
      store.dispatch(
        updateNodeParameters({
          nodeId: 'Notify',
          isUserAction: true,
          parameters: [
            {
              groupId: 'default',
              parameterId: id,
              propertiesToUpdate: { value: [createLiteralValueSegment('https://example.invalid/edited')], preservedValue: undefined },
            },
          ],
        })
      );
    }

    const { definition } = await serializeWorkflow(store.getState(), { skipValidation: true });
    const fetch = definition.actions?.Fetch;
    expect(fetch).toBeDefined();
    expect(JSON.parse(JSON.stringify(fetch))).toStrictEqual(prod.definition.actions?.Fetch);
    if (editSibling) {
      expect(definition.actions?.Notify).toMatchObject({ inputs: { uri: 'https://example.invalid/edited' } });
    }
    await store.dispatch(recomputeCompareDiff()).unwrap();

    expect(status('Notify')).toBe(editSibling ? 'modified' : 'unchanged');
    expect(status('Fetch')).toBe('unchanged');

    if (editSibling) {
      store.dispatch(
        updateNodeSettings({
          id: 'Fetch',
          settings: { retryPolicy: { isSupported: true, value: { type: 'fixed', count: 3, interval: 'PT5S' } } },
        })
      );
      await store.dispatch(recomputeCompareDiff()).unwrap();
      expect(store.getState().compare.nodes.Fetch).toMatchObject({
        status: 'modified',
        before: { inputs: { retryPolicy: { count: 2 } } },
        after: { inputs: { retryPolicy: { count: 3 } } },
      });
    }
  });

  it('keeps mutable Redux slices pure Draft, projects removed ghosts via selectors, and serializes pure Draft only', async () => {
    const prod = makeWorkflow(
      {
        Step_A: { type: 'Compose', inputs: 'before', runAfter: {} },
        Step_Removed: { type: 'Compose', inputs: 'gone', runAfter: { Step_A: ['Succeeded'] } },
      },
      {
        parameters: { Removed_Param: { type: 'String', value: 'old' } },
        notes: {
          note_removed: { content: 'Old note', color: '#FFFFCC', metadata: { position: { x: 10, y: 10 }, width: 100, height: 80 } },
        },
        connectionReferences: {
          conn_removed: { api: { id: '/apis/old' }, connection: { id: '/conns/old' } } as any,
        },
      }
    );
    const draft = makeWorkflow(
      {
        Step_A: { type: 'Compose', inputs: 'after', runAfter: {} },
        Step_Added: { type: 'Compose', inputs: 'new', runAfter: { Step_A: ['Succeeded'] } },
      },
      {
        parameters: { Live_Param: { type: 'String', value: 'live' } },
        notes: {
          note_live: { content: 'Live note', color: '#CCFFCC', metadata: { position: { x: 0, y: 0 }, width: 120, height: 90 } },
        },
      }
    );

    const store = buildTestStore(draft, prod);
    const state = store.getState();

    // Mutable Redux slices contain ONLY pure Draft items — zero removed ghosts!
    expect(Object.keys(state.workflow.operations).sort()).toEqual(['Step_A', 'Step_Added', 'manual']);
    expect(state.workflow.operations.Step_Removed).toBeUndefined();
    expect(Object.keys(state.notes.notes)).toEqual(['note_live']);
    expect(Object.keys(state.workflowParameters.definitions)).toEqual(['Live_Param']);
    expect(Object.keys(state.connections.connectionReferences)).toEqual([]);

    // Overlay selectors project removed ghosts & notes seamlessly for canvas/layout/panel rendering
    const effectiveGraph = selectEffectiveWorkflowGraph(state);
    const effectiveChildIds = (effectiveGraph?.children ?? []).map((c) => c.id).sort();
    expect(effectiveChildIds).toEqual(['Step_A', 'Step_Added', 'Step_Removed', 'manual']);
    expect(selectEffectiveOperations(state).Step_Removed).toBeDefined();
    expect(selectEffectiveNodesMetadata(state).Step_Removed).toBeDefined();
    expect(Object.keys(selectEffectiveNotes(state)).sort()).toEqual(['note_live', 'note_removed']);

    // Serialization outputs strictly pure Draft — never leaks removed ghosts
    const serialized = await serializeWorkflow(state, { skipValidation: true, ignoreNonCriticalErrors: true });
    expect(Object.keys(serialized.definition.actions ?? {}).sort()).toEqual(['Step_A', 'Step_Added']);
    expect(serialized.definition.actions?.Step_Removed).toBeUndefined();
    expect(Object.keys(serialized.parameters ?? {})).toEqual(['Live_Param']);
    expect(Object.keys(serialized.notes ?? {})).toEqual(['note_live']);
  });

  it('recomputes compare diff in place when draft notes or actions change without losing removed overlay ghosts', async () => {
    const prod = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'same', runAfter: {} },
      Step_Removed: { type: 'Compose', inputs: 'removed', runAfter: { Step_A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'same', runAfter: {} },
    });

    const store = buildTestStore(draft, prod);
    expect(store.getState().compare.nodes.Step_A.status).toBe('unchanged');
    expect(store.getState().compare.nodes.Step_Removed.status).toBe('removed');

    // Add a live note and recompute diff
    store.dispatch(
      restoreNote({
        id: 'new_note',
        note: { content: 'Added note', color: '#CCFFCC', metadata: { position: { x: 0, y: 0 }, width: 100, height: 80 } },
      })
    );
    await store.dispatch(recomputeCompareDiff());

    expect(store.getState().compare.notes.new_note.status).toBe('added');
    expect(store.getState().compare.nodes.Step_Removed.status).toBe('removed');
    expect(selectEffectiveOperations(store.getState()).Step_Removed).toBeDefined();

    // Delete the added note and recompute -> cleared cleanly
    store.dispatch(deleteNote('new_note'));
    await store.dispatch(recomputeCompareDiff());
    expect(store.getState().compare.notes.new_note).toBeUndefined();
  });

  it('reinstates only the baseline successor edge after deleting and reverting a mixed-status action', async () => {
    initConnectionTestManifest('Compose');
    const workflow = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'] } },
      C: { type: 'Compose', inputs: 'c', runAfter: { B: ['Failed'] } },
      Explicit: { type: 'Compose', inputs: 'd', runAfter: { A: ['Failed'], B: ['Failed'] } },
    });
    const store = buildTestStore(workflow, workflow);
    const serialize = () => serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });

    await store.dispatch(deleteOperation({ nodeId: 'B', isTrigger: false })).unwrap();
    await store.dispatch(recomputeCompareDiff()).unwrap();

    expect(store.getState().compare.nodes.B.status).toBe('removed');
    expect((await serialize()).definition.actions?.C.runAfter).toEqual({ A: ['Failed'] });

    await store.dispatch(revertCompareNode({ nodeId: 'B' })).unwrap();

    const actions = (await serialize()).definition.actions;
    expect(actions?.B.runAfter).toEqual({ A: ['Succeeded'] });
    expect(actions?.C.runAfter).toEqual({ B: ['Failed'] });
    expect(actions?.Explicit.runAfter).toEqual({ A: ['Failed'], B: ['Failed'] });
  });

  it('removes inherited upstream edges when reverting a deleted join', async () => {
    initConnectionTestManifest('Compose');
    const workflow = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      X: { type: 'Compose', inputs: 'x', runAfter: {} },
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'], X: ['TimedOut'] } },
      C: { type: 'Compose', inputs: 'c', runAfter: { B: ['Failed'] } },
    });
    const store = buildTestStore(workflow, workflow);
    const serialize = () => serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });

    await store.dispatch(deleteOperation({ nodeId: 'B', isTrigger: false })).unwrap();
    await store.dispatch(recomputeCompareDiff()).unwrap();

    expect(store.getState().compare.nodes.B.status).toBe('removed');
    expect((await serialize()).definition.actions?.C.runAfter).toEqual({ A: ['Succeeded'], X: ['TimedOut'] });

    await store.dispatch(revertCompareNode({ nodeId: 'B' })).unwrap();

    expect((await serialize()).definition.actions?.C.runAfter).toEqual({ B: ['Failed'] });
  });

  it('reverts added, modified, and removed actions via pure JSON patch + initializeGraphState and round-trips with Undo/Redo', async () => {
    const prod = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'before', runAfter: {} },
      Step_Removed: { type: 'Compose', inputs: 'restored', runAfter: { Step_A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'after', runAfter: {} },
      Step_Added: { type: 'Compose', inputs: 'extra', runAfter: { Step_A: ['Succeeded'] } },
    });
    const outputs = { result: { type: 'String', value: "@outputs('Step_Added')" } };
    draft.definition.outputs = outputs;
    const store = buildTestStore(draft, prod);
    const serialize = () => serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
    // Open Step_Added in operation panel so we verify panel closes on deleting the selected added node
    store.dispatch(changePanelNode('Step_Added'));
    expect(store.getState().panel.currentPanelMode).toBe('Operation');

    // 1. Revert added action -> deleted from pure Draft, panel cleared, 1 undo snapshot recorded
    await store.dispatch(revertCompareNode({ nodeId: 'Step_Added' }));
    expect(store.getState().workflow.operations.Step_Added).toBeUndefined();
    expect(store.getState().workflow.isDirty).toBe(true);
    expect(store.getState().panel.isCollapsed).toBe(true);
    expect(store.getState().panel.operationContent.selectedNodeId).toBeUndefined();
    expect(store.getState().undoRedo.past).toHaveLength(1);
    expect(store.getState().compare.nodes.Step_Added).toBeUndefined();
    expect((await serialize()).definition.outputs).toEqual({});

    // 2. Undo brings Step_Added back into Draft; Redo removes it again
    await store.dispatch(onUndoClick());
    expect(store.getState().workflow.operations.Step_Added).toBeDefined();
    expect(store.getState().undoRedo.future).toHaveLength(1);
    expect((await serialize()).definition.outputs).toEqual(outputs);

    await store.dispatch(onRedoClick());
    expect(store.getState().workflow.operations.Step_Added).toBeUndefined();
    expect((await serialize()).definition.outputs).toEqual({});

    // 3. Revert modified action Step_A -> inputs restored to 'before', status becomes unchanged
    store.dispatch(changePanelNode('Step_A'));
    await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }));
    expect((store.getState().workflow.operations.Step_A as any).inputs).toBe('before');
    expect(store.getState().compare.nodes.Step_A.status).toBe('unchanged');
    expect(store.getState().panel.operationContent.selectedNodeId).toBe('Step_A');

    // 4. Revert removed ghost Step_Removed -> restored into live Draft, status becomes unchanged
    await store.dispatch(revertCompareNode({ nodeId: 'Step_Removed' }));
    expect(store.getState().workflow.operations.Step_Removed).toBeDefined();
    expect((store.getState().workflow.operations.Step_Removed as any).runAfter).toEqual({ Step_A: ['Succeeded'] });
    expect(store.getState().compare.nodes.Step_Removed.status).toBe('unchanged');
    expect(store.getState().compare.summary.removed).toBe(0);
  });

  it('restores the saved script of a removed scope instead of publishing its deletion', async () => {
    initPowerShellManifest();
    const script = { type: 'PowershellCode', inputs: { CodeFile: 'Saved.ps1' }, runAfter: {} };
    const prod = makeWorkflow({ Scope: { type: 'Scope', actions: { Run: script }, runAfter: {} } });
    const store = buildTestStore(makeWorkflow({}), prod);
    store.dispatch(initCustomCode({ 'Saved.ps1': 'Write-Output "baseline"', 'Other.ps1': 'Write-Output "other"' }));
    store.dispatch(deleteCustomCode({ nodeId: 'Saved', fileName: 'Saved.ps1' }));
    store.dispatch(deleteCustomCode({ nodeId: 'Other', fileName: 'Other.ps1' }));

    await store.dispatch(revertCompareNode({ nodeId: 'Scope' })).unwrap();

    expect(store.getState().workflow.operations.Run).toMatchObject({ inputs: { CodeFile: 'Saved.ps1' } });
    expect(getCustomCodeFilesWithData(store.getState().customCode)).toMatchObject({
      'Saved.ps1': { fileData: 'Write-Output "baseline"', isDeleted: false, isModified: true },
      'Other.ps1': { isDeleted: true },
    });
    const parameter = getParameterFromName(store.getState().operations.inputParameters.Run, 'CodeFile');
    expect(parameter?.editorViewModel?.customCodeData).toMatchObject({ fileName: 'Saved.ps1', fileData: 'Write-Output "baseline"' });
    await store.dispatch(onUndoClick());
    expect(getCustomCodeFilesWithData(store.getState().customCode)['Saved.ps1'].isDeleted).toBe(true);
    await store.dispatch(onRedoClick());
    expect(getCustomCodeFilesWithData(store.getState().customCode)['Saved.ps1'].fileData).toBe('Write-Output "baseline"');
  });

  it.each([
    { renamedFile: 'Renamed.ps1', shared: false, deleted: true },
    { renamedFile: 'Renamed.ps1', shared: true, deleted: false },
    { renamedFile: 'run.ps1', shared: false, deleted: undefined },
  ])('reverts a same-content script rename to $renamedFile (shared: $shared)', async ({ renamedFile, shared, deleted }) => {
    initPowerShellManifest();
    const script = (CodeFile: string) => ({ type: 'PowershellCode', inputs: { CodeFile }, runAfter: {} });
    const prod = makeWorkflow({ Run: script('Run.ps1') });
    const draft = makeWorkflow({
      Run: { ...script(renamedFile), description: 'Keep this draft edit' },
      ...(shared ? { Sibling: script(renamedFile) } : {}),
    });
    const store = buildTestStore(draft, prod);
    const scriptContents = 'Write-Output "unchanged"';
    store.dispatch(initCustomCode({ 'Run.ps1': scriptContents }));
    store.dispatch(renameCustomCodeFile({ oldFileName: 'Run.ps1', newFileName: renamedFile }));
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isGraphLoadGenerationReady()).toBe(true));
    expect(store.getState().compare.isCompareView).toBe(true);
    expect(getParameterFromName(store.getState().operations.inputParameters.Run, 'CodeFile')?.value[0]?.value).toBe(renamedFile);

    await store.dispatch(revertCompareCodeFile({ nodeId: 'Run' })).unwrap();

    const savedFiles = () => getCustomCodeFilesWithData(store.getState().customCode);
    const action = () => store.getState().workflow.operations.Run;
    expect(action()).toMatchObject({ inputs: { CodeFile: 'Run.ps1' }, description: 'Keep this draft edit' });
    expect(savedFiles()['Run.ps1']).toMatchObject({ fileData: scriptContents, isModified: true, isDeleted: false });
    expect(savedFiles()[renamedFile]?.isDeleted).toBe(deleted);
    expect(store.getState().undoRedo.past).toHaveLength(1);
    await store.dispatch(onUndoClick());
    expect(action()).toMatchObject({ inputs: { CodeFile: renamedFile } });
    expect(savedFiles()['Run.ps1'].isDeleted).toBe(true);
    expect(savedFiles()[renamedFile].isDeleted).toBe(false);
    await store.dispatch(onRedoClick());
    expect(action()).toMatchObject({ inputs: { CodeFile: 'Run.ps1' } });
    expect(savedFiles()['Run.ps1'].isDeleted).toBe(false);
    expect(savedFiles()[renamedFile]?.isDeleted).toBe(deleted);

    if (shared) {
      const editedCode = 'Write-Output "edited after revert"';
      store.dispatch(addOrUpdateCustomCode({ nodeId: 'Run', fileName: 'Run.ps1', fileExtension: '.ps1', fileData: editedCode }));
      const saved = await serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
      expect(saved.definition.actions?.Run.inputs).toEqual({ CodeFile: 'Run.ps1' });
      expect(saved.definition.actions?.Sibling.inputs).toEqual({ CodeFile: renamedFile });
      expect(savedFiles()['Run.ps1']).toMatchObject({ fileData: editedCode, isDeleted: false, isModified: true });
      expect(savedFiles()[renamedFile]).toMatchObject({ fileData: scriptContents, isDeleted: false, isModified: true });
    }
  });

  it.each([false, true])('deletes a script only after the last live reference is gone (renamed: %s)', async (renamed) => {
    initPowerShellManifest();
    const shared = 'Shared.ps1';
    const contents = 'Write-Output "shared"';
    const script = { type: 'PowershellCode', inputs: { CodeFile: shared }, runAfter: {} };
    const draft = makeWorkflow({ Run: script, Sibling: script });
    const store = buildTestStore(draft, draft);
    store.dispatch(initCustomCode({ [shared]: contents }));
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: draft })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));

    const savedFiles = () => getCustomCodeFilesWithData(store.getState().customCode);
    if (renamed) {
      store.dispatch(renameWorkflowCustomCode('Run', shared, 'Run.ps1'));
      expect(savedFiles()[shared]).toMatchObject({ fileData: contents, isDeleted: false });
      expect(savedFiles()['Run.ps1']).toMatchObject({ fileData: contents, isDeleted: false, isModified: true });
      const { id } = getParameterFromName(store.getState().operations.inputParameters.Run, 'CodeFile')!;
      store.dispatch(
        updateNodeParameters({
          nodeId: 'Run',
          isUserAction: true,
          parameters: [{ groupId: 'default', parameterId: id, propertiesToUpdate: { value: [createLiteralValueSegment('Run.ps1')] } }],
        })
      );
    }

    await store.dispatch(deleteOperation({ nodeId: 'Sibling', isTrigger: false })).unwrap();

    expect(savedFiles()[shared].isDeleted).toBe(renamed);
    if (!renamed) {
      expect(savedFiles()[shared].fileData).toBe(contents);
    }
  });

  it.each([
    { path: 'initial load', wholeNode: false },
    { path: 'live recompute', wholeNode: true },
  ])('detects script-only edits on $path and restores empty saved bytes (whole node: $wholeNode)', async ({ path, wholeNode }) => {
    initPowerShellManifest();
    const fileName = 'Run.ps1';
    const editedCode = 'Write-Output "draft"';
    const script = { type: 'PowershellCode', inputs: { CodeFile: fileName }, runAfter: {} };
    const prod = makeWorkflow({ Run: script });
    const store = buildTestStore(prod, prod);
    store.dispatch(initCustomCode({ [fileName]: '' }));
    const stageEdit = () => store.dispatch(addOrUpdateCustomCode({ nodeId: 'Run', fileName, fileExtension: '.ps1', fileData: editedCode }));
    if (path === 'initial load') {
      stageEdit();
    }
    await store.dispatch(initializeGraphState({ workflowDefinition: prod, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));
    if (path === 'live recompute') {
      expect(store.getState().compare.nodes.Run.status).toBe('unchanged');
      stageEdit();
      await store.dispatch(recomputeCompareDiff()).unwrap();
    }
    await vi.waitFor(() => {
      const inputs = store.getState().compare.beforeInputParameters.Run;
      expect(getParameterFromName(inputs, 'CodeFile')?.editorViewModel?.customCodeData.fileData).toBe('');
    });
    expect(store.getState().compare.nodes.Run.status).toBe('modified');
    expect(store.getState().compare.summary.modified).toBe(1);
    if (path === 'initial load') {
      const { compare, operations } = store.getState();
      const before = getParameterFromName(compare.beforeInputParameters.Run, 'CodeFile');
      const after = getParameterFromName(operations.inputParameters.Run, 'CodeFile');
      expect(after).toBeDefined();
      expect(after && getParameterCompareStatus(before, after)).toBe('modified');
    }
    const draftToSave = await serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
    expect(draftToSave.definition.actions.Run).toMatchObject({ inputs: { CodeFile: fileName } });

    const revert = wholeNode ? revertCompareNode : revertCompareCodeFile;
    await store.dispatch(revert({ nodeId: 'Run' })).unwrap();

    const file = () => getCustomCodeFilesWithData(store.getState().customCode)[fileName];
    expect(store.getState().workflow.operations.Run).toMatchObject({ inputs: { CodeFile: fileName } });
    expect(file()).toMatchObject({ fileData: '', isModified: true, isDeleted: false });
    expect(store.getState().undoRedo.past).toHaveLength(1);
    expect(store.getState().compare.nodes.Run.status).toBe('unchanged');
    expect(store.getState().compare.summary.modified).toBe(0);
    await store.dispatch(onUndoClick());
    expect(file().fileData).toBe(editedCode);
    await store.dispatch(onRedoClick());
    expect(file().fileData).toBe('');
  });

  it('restores the saved script when reverting both the action definition and staged bytes', async () => {
    initPowerShellManifest();
    const fileName = 'Run.ps1';
    const script = { type: 'PowershellCode', inputs: { CodeFile: fileName }, runAfter: {} };
    const prod = makeWorkflow({ Run: script });
    const draft = makeWorkflow({ Run: { ...script, description: 'Draft description' } });
    const store = buildTestStore(draft, prod);
    const loadedCode = 'Write-Output "loaded"';
    store.dispatch(initCustomCode({ [fileName]: loadedCode }));
    store.dispatch(addOrUpdateCustomCode({ nodeId: 'Run', fileName, fileExtension: '.ps1', fileData: 'Write-Output "draft"' }));
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));

    await store.dispatch(revertCompareNode({ nodeId: 'Run' })).unwrap();

    expect(store.getState().workflow.operations.Run).not.toHaveProperty('description');
    expect(getCustomCodeFilesWithData(store.getState().customCode)[fileName]).toMatchObject({
      fileData: loadedCode,
      isModified: true,
      isDeleted: false,
    });
  });

  it('reverts a script reference without overwriting edits to the destination file shared with a sibling', async () => {
    initPowerShellManifest();
    const script = (CodeFile: string) => ({ type: 'PowershellCode', inputs: { CodeFile }, runAfter: {} });
    const prod = makeWorkflow({ Run: script('Shared.ps1'), Sibling: script('Shared.ps1') });
    const draft = makeWorkflow({ Run: script('Draft.ps1'), Sibling: script('Shared.ps1') });
    const store = buildTestStore(draft, prod);
    const editedCode = 'Write-Output "sibling edit"';
    store.dispatch(initCustomCode({ 'Shared.ps1': 'Write-Output "loaded"', 'Draft.ps1': 'Write-Output "run"' }));
    store.dispatch(addOrUpdateCustomCode({ nodeId: 'Sibling', fileName: 'Shared.ps1', fileExtension: '.ps1', fileData: editedCode }));
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));

    await store.dispatch(revertCompareNode({ nodeId: 'Run' })).unwrap();

    expect(store.getState().workflow.operations.Run).toMatchObject({ inputs: { CodeFile: 'Shared.ps1' } });
    expect(getCustomCodeFilesWithData(store.getState().customCode)['Shared.ps1']).toMatchObject({
      fileData: editedCode,
      isModified: true,
      isDeleted: false,
    });
  });

  it('cancels orphaned staged script writes when reverting an added scope without touching shared files', async () => {
    initPowerShellManifest();
    const script = (CodeFile: string) => ({ type: 'PowershellCode', inputs: { CodeFile }, runAfter: {} });
    const sibling = { Sibling: script('Shared.ps1') };
    const prod = makeWorkflow(sibling);
    const draft = makeWorkflow({
      ...sibling,
      Added: {
        type: 'Scope',
        actions: { New: script('New.ps1'), Saved: script('Saved.ps1'), AlsoShared: script('Shared.ps1') },
        runAfter: {},
      },
    });
    const store = buildTestStore(draft, prod);
    store.dispatch(initCustomCode({ 'Saved.ps1': 'loaded', 'Shared.ps1': 'shared' }));
    for (const nodeId of ['New', 'Saved', 'Shared']) {
      store.dispatch(addOrUpdateCustomCode({ nodeId, fileName: `${nodeId}.ps1`, fileExtension: '.ps1', fileData: 'draft' }));
    }
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));

    await store.dispatch(revertCompareNode({ nodeId: 'Added' })).unwrap();

    const files = () => getCustomCodeFilesWithData(store.getState().customCode);
    expect(store.getState().workflow.operations).not.toHaveProperty('Added');
    expect(files()).not.toHaveProperty('New.ps1');
    expect(files()['Saved.ps1']).toMatchObject({ fileData: 'loaded', isModified: false, isDeleted: false });
    expect(files()['Shared.ps1']).toMatchObject({ fileData: 'draft', isModified: true, isDeleted: false });
    await store.dispatch(onUndoClick());
    expect(files()['New.ps1']).toMatchObject({ fileData: 'draft', isModified: true });
    expect(files()['Saved.ps1']).toMatchObject({ fileData: 'draft', isModified: true });
    await store.dispatch(onRedoClick());
    store.dispatch(addOrUpdateCustomCode({ nodeId: 'New', fileName: 'New.ps1', fileExtension: '.ps1', fileData: 'draft' }));
    expect(files()['New.ps1']).toMatchObject({ fileData: 'draft', isModified: true });
  });

  it('rejects a missing saved script without treating an empty saved file as missing', async () => {
    const prod = makeWorkflow({ Run: { type: 'CSharpScriptCode', inputs: { CodeFile: 'Run.csx' }, runAfter: {} } });
    const store = buildTestStore(makeWorkflow({}), prod);

    await expect(store.dispatch(revertCompareNode({ nodeId: 'Run' })).unwrap()).rejects.toMatchObject({
      message: expect.stringContaining('saved custom code file is unavailable'),
    });
    expect(store.getState().workflow.operations.Run).toBeUndefined();
    expect(store.getState().undoRedo.past).toHaveLength(0);

    store.dispatch(initCustomCode({ 'Run.csx': '' }));
    store.dispatch(deleteCustomCode({ nodeId: 'Run', fileName: 'Run.csx' }));
    await store.dispatch(revertCompareNode({ nodeId: 'Run' })).unwrap();
    expect(getCustomCodeFilesWithData(store.getState().customCode)['Run.csx']).toMatchObject({
      fileData: '',
      isDeleted: false,
      isModified: true,
    });
  });

  it('restores critical metadata diagnostics and keeps Draft usable when undoing and redoing Revert', async () => {
    initConnectionTestManifest('Compose');
    const baseline = makeWorkflow({ Step: { type: 'Compose', inputs: 'baseline', runAfter: {} } });
    const unsupportedAction = { type: 'UnhandledOperation', inputs: { example: 'draft' }, runAfter: {} };
    const draft = makeWorkflow({ Step: unsupportedAction });
    const store = buildTestStore(draft, baseline);
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: baseline })).unwrap();
    await vi.waitFor(() => expect(isGraphLoadGenerationReady()).toBe(true));
    const diagnostic = store.getState().operations.errors.Step?.[ErrorLevel.Critical];
    expect(diagnostic?.message).toBeTruthy();
    expect(store.getState().operations.inputParameters.Step).toBeUndefined();

    await store.dispatch(revertCompareNode({ nodeId: 'Step' })).unwrap();
    expect(store.getState().operations.inputParameters.Step).toBeDefined();
    expect(store.getState().operations.errors.Step?.[ErrorLevel.Critical]).toBeUndefined();

    await store.dispatch(onUndoClick()).unwrap();
    expect(store.getState().operations.errors.Step?.[ErrorLevel.Critical]?.message).toBe(diagnostic?.message);
    expect(areLiveOperationsInitialized(store.getState() as any)).toBe(true);
    const serialized = await serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
    expect(serialized.definition.actions.Step).toEqual(unsupportedAction);

    await store.dispatch(onRedoClick()).unwrap();
    expect(store.getState().operations.errors.Step?.[ErrorLevel.Critical]).toBeUndefined();
    expect(areLiveOperationsInitialized(store.getState() as any)).toBe(true);
  });

  it('does not serialize inputs from a stale dynamic schema error after undoing Revert', async () => {
    getReactQueryClient().clear();
    InitOperationManifestService({
      isSupported: (type: string) => type === 'Compose' || type === 'Http',
      isBuiltInConnector: () => true,
      isAliasingSupported: () => false,
      getOperationInfo: ({ type }: LogicAppsV2.OperationDefinition) => ({ connectorId: 'connectionProviders/test', operationId: type }),
      getOperationManifest: vi.fn().mockResolvedValue({
        properties: {
          inputs: { type: 'object', properties: { value: { type: 'string' } } },
          outputs: { type: 'object', properties: {} },
        },
      }),
    } as any);
    const baseline = makeWorkflow({ Step: { type: 'Http', inputs: { value: 'baseline' }, runAfter: {} } });
    const draft = makeWorkflow({ Step: { type: 'Compose', inputs: { value: 'draft', legacy: 'not in the schema' }, runAfter: {} } });
    const store = buildTestStore(draft, baseline);
    const serializeStep = async () =>
      (await serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true })).definition.actions.Step;
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: baseline })).unwrap();
    await vi.waitFor(() => expect(isGraphLoadGenerationReady()).toBe(true));
    const value = getParameterFromName(store.getState().operations.inputParameters.Step, 'value')!;
    store.dispatch(addDynamicInputs({ nodeId: 'Step', groupId: 'default', inputs: [value], rawInputs: [] }));
    expect((await serializeStep()).inputs).toEqual({ value: 'draft' });

    await store.dispatch(revertCompareNode({ nodeId: 'Step' })).unwrap();
    expect(store.getState().workflow.operations.Step.type).toBe('Http');
    const inputsError = { level: ErrorLevel.DynamicInputs, message: 'Dynamic inputs failed', code: 400 };
    const outputsError = { level: ErrorLevel.DynamicOutputs, message: 'Dynamic outputs failed' };
    store.dispatch(updateErrorDetails({ id: 'Step', errorInfo: inputsError }));
    store.dispatch(updateErrorDetails({ id: 'Step', errorInfo: outputsError }));

    await store.dispatch(onUndoClick()).unwrap();
    const restored = await serializeStep();
    expect(restored.type).toBe('Compose');
    expect(restored.inputs).toEqual({ value: 'draft' });
    expect(store.getState().operations.errors.Step).toBeUndefined();

    await store.dispatch(onRedoClick()).unwrap();
    expect(store.getState().workflow.operations.Step.type).toBe('Http');
    expect(store.getState().operations.errors.Step).toMatchObject({
      [ErrorLevel.DynamicInputs]: inputsError,
      [ErrorLevel.DynamicOutputs]: outputsError,
    });
  });

  it('rehydrates variable declarations after field Revert and restores their consumers on Undo', async () => {
    getReactQueryClient().clear();
    InitOperationManifestService({
      isSupported: (type: string) => type === 'InitializeVariable',
      isBuiltInConnector: () => true,
      isAliasingSupported: () => false,
      getOperationInfo: vi.fn().mockResolvedValue({ connectorId: 'connectionProviders/variable', operationId: 'initializevariable' }),
      getOperationManifest: vi.fn().mockResolvedValue({
        properties: {
          inputs: {
            type: 'object',
            properties: { variables: { type: 'array', 'x-ms-editor': 'initializevariable' } },
            required: ['variables'],
          },
        },
      }),
    } as any);
    const initialize = (name: string) => ({
      type: 'InitializeVariable',
      inputs: { variables: [{ name, type: 'string', value: 'ready' }] },
      runAfter: {},
    });
    const baseline = makeWorkflow({ Init: initialize('Production') });
    const draft = makeWorkflow({ Init: initialize('Draft') });
    draft.definition.outputs = { result: { type: 'String', value: "@variables('Draft')" } };
    const store = buildTestStore(draft, baseline);
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: baseline })).unwrap();
    await vi.waitFor(() => expect(isActiveGraphMetadataReady(store.getState())).toBe(true));
    const serializeDraft = () => serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });

    await store.dispatch(revertCompareVariables({ nodeId: 'Init' })).unwrap();

    const reverted = (await serializeDraft()).definition;
    expect(reverted.actions.Init.inputs).toEqual(initialize('Production').inputs);
    expect(reverted.outputs?.result).toBeUndefined();
    expect(store.getState().tokens.variables.Init).toEqual([expect.objectContaining({ name: 'Production' })]);
    expect(store.getState().undoRedo.past).toHaveLength(1);

    await store.dispatch(onUndoClick()).unwrap();

    const restored = (await serializeDraft()).definition;
    expect(restored.actions.Init.inputs).toEqual(initialize('Draft').inputs);
    expect(restored.outputs).toEqual(draft.definition.outputs);
  });

  it('reverts only runAfter via revertCompareRunAfter while preserving other edits', async () => {
    const prod = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b-before', runAfter: { A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b-after', runAfter: { A: ['Failed'] } },
    });

    const store = buildTestStore(draft, prod);
    await store.dispatch(revertCompareRunAfter({ nodeId: 'B' }));

    expect((store.getState().workflow.operations.B as any).runAfter).toEqual({ A: ['Succeeded'] });
    expect((store.getState().workflow.operations.B as any).inputs).toBe('b-after');
    expect(store.getState().undoRedo.past).toHaveLength(1);
  });

  it('reverts added, modified (full & single-field), and removed workflow parameters safely', async () => {
    const prod = makeWorkflow(
      {},
      {
        parameters: {
          Mod_Param: { type: 'String', value: 'old-val', description: 'old-desc' },
          Rem_Param: { type: 'Int', value: 42 },
        },
      }
    );
    const draft = makeWorkflow(
      {},
      {
        parameters: {
          Mod_Param: { type: 'String', value: 'new-val', description: 'new-desc' },
          Add_Param: { type: 'Bool', value: true },
        },
      }
    );

    const store = buildTestStore(draft, prod);

    // Single-field revert on modified parameter
    await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'Mod_Param', field: 'value' }));
    expect(store.getState().workflowParameters.definitions.Mod_Param.value).toBe('old-val');
    expect(store.getState().workflowParameters.definitions.Mod_Param.description).toBe('new-desc');

    // Full revert on modified parameter
    await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'Mod_Param' }));
    expect(store.getState().workflowParameters.definitions.Mod_Param.description).toBe('old-desc');
    expect(store.getState().compare.workflowParameters.Mod_Param.status).toBe('unchanged');

    // Added parameter revert -> deleted from draft
    await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'Add_Param' }));
    expect(store.getState().workflowParameters.definitions.Add_Param).toBeUndefined();
    expect(store.getState().compare.workflowParameters.Add_Param).toBeUndefined();

    // Removed ghost parameter revert -> restored into draft
    await store.dispatch(revertCompareWorkflowParameter({ parameterId: `${REMOVED_WORKFLOW_PARAM_ID_PREFIX}Rem_Param` }));
    expect(store.getState().workflowParameters.definitions.Rem_Param?.value).toBe('42');
    expect(store.getState().compare.workflowParameters.Rem_Param.status).toBe('unchanged');
  });

  it.each([
    { field: 'value', removed: false, legacy: false },
    { field: 'defaultValue', removed: false, legacy: true },
    { field: 'value', removed: true, legacy: false },
    { field: 'defaultValue', removed: true, legacy: true },
  ] as const)('restores explicit null Object $field (removed: $removed)', async ({ field, removed, legacy }) => {
    const baseline = makeWorkflow({}, { parameters: { Config: { type: 'Object', [field]: null } } });
    const draft = makeWorkflow({}, { parameters: removed ? {} : { Config: { type: 'Object', [field]: { enabled: true } } } });
    const store = buildTestStore(draft, baseline);
    store.dispatch(initDesignerOptions({ useLegacyWorkflowParameters: legacy }));
    expect(store.getState().compare.workflowParameters.Config.status).toBe(removed ? 'removed' : 'modified');

    await store
      .dispatch(
        revertCompareWorkflowParameter(
          removed ? { parameterId: `${REMOVED_WORKFLOW_PARAM_ID_PREFIX}Config` } : { parameterId: 'Config', field }
        )
      )
      .unwrap();

    expect(store.getState().workflowParameters.validationErrors.Config).toBeUndefined();
    expect(store.getState().compare.workflowParameters.Config.status).toBe('unchanged');
    const saved = await serializeWorkflow(store.getState());
    expect(saved.parameters?.Config?.[field]).toBeNull();
  });

  it('still treats an omitted Object value as missing after Revert', async () => {
    const baseline = makeWorkflow({}, { parameters: { Config: { type: 'Object' } } });
    const draft = makeWorkflow({}, { parameters: { Config: { type: 'Object', value: { enabled: true } } } });
    const store = buildTestStore(draft, baseline);

    await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'Config', field: 'value' })).unwrap();

    expect(store.getState().workflowParameters.validationErrors.Config?.value).toBe('Must provide value for parameter.');
    expect(store.getState().compare.workflowParameters.Config.status).toBe('unchanged');
    const saved = await serializeWorkflow(store.getState());
    expect(JSON.parse(JSON.stringify(saved.parameters?.Config))).not.toHaveProperty('value');
  });

  it.each([false, true])('reconciles references by parameter name after reverting a Draft-only row (duplicate: %s)', async (duplicate) => {
    const consumer = { type: 'Compose', inputs: "@parameters('Config')", runAfter: {} };
    const baseline = makeWorkflow({ Consumer: { ...consumer, inputs: 'baseline' } });
    const draft = makeWorkflow({ Consumer: consumer }, { parameters: { Config: { type: 'String', value: 'draft' } } });
    const store = buildTestStore(draft, baseline);
    const parameterId = 'new-parameter-row';
    const config = { name: 'Config', type: 'String', value: 'draft', isEditable: true };
    store.dispatch(initializeParameters({ [parameterId]: config, ...(duplicate ? { anotherRow: config } : {}) }));
    const parameter = {
      id: 'inputs',
      type: 'string',
      parameterKey: 'inputs',
      parameterName: 'inputs',
      required: false,
      label: 'Inputs',
      info: {},
      value: [{ id: 'segment', type: ValueSegmentType.TOKEN, token: createParameterToken('Config'), value: "parameters('Config')" }],
    } satisfies ParameterInfo;
    const unrelated = {
      ...parameter,
      id: 'unrelated',
      parameterKey: 'unrelated',
      parameterName: 'unrelated',
      value: [],
      preservedValue: { kept: true },
    };
    store.dispatch(
      initializeNodes({
        nodes: [
          {
            id: 'Consumer',
            nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [parameter, unrelated] } } },
            nodeOutputs: { outputs: {} },
            nodeDependencies: { inputs: {}, outputs: {} },
            settings: {},
          },
        ],
      })
    );

    await store.dispatch(revertCompareWorkflowParameter({ parameterId })).unwrap();

    expect(store.getState().workflowParameters.definitions[parameterId]).toBeUndefined();
    const savedInputs = store.getState().operations.inputParameters.Consumer.parameterGroups.default.parameters;
    expect(savedInputs[0].value).toEqual(duplicate ? parameter.value : []);
    expect(savedInputs[1].preservedValue).toEqual({ kept: true });
  });

  it('does not reintroduce a deleted producer when reverting and saving a single field', async () => {
    initConnectionTestManifest('Compose');
    const compose = (inputs: string) => ({ type: 'Compose', inputs, runAfter: {} });
    const baseline = makeWorkflow({ Producer: compose('before'), Live: compose('available'), Consumer: compose('baseline') });
    const draft = makeWorkflow({ Live: compose('available'), Consumer: compose('draft') });
    const store = buildTestStore(draft, baseline);
    const token = (text: string) => ({
      id: text,
      type: ValueSegmentType.TOKEN,
      value: text,
      token: createExpressionToken(ExpressionParser.parseExpression(text)),
    });
    const deleted = token("outputs('Producer')");
    const nested = token("concat('prefix', body('Producer'))");
    const live = token("outputs('Live')");
    const literal = createLiteralValueSegment("outputs('Producer') is literal text");
    const before = {
      id: 'inputs',
      type: 'string',
      parameterKey: 'inputs.$',
      parameterName: 'inputs',
      required: false,
      label: 'Inputs',
      info: {},
      value: [deleted, literal, live],
      preservedValue: { string: "prefix @{body('Producer')}@{outputs('Live')}", escaped: "@@outputs('Producer')" },
      editorViewModel: { rows: [{ value: [nested, live] }] },
    } satisfies ParameterInfo;
    store.dispatch(
      initializeNodes({
        nodes: [
          {
            id: 'Consumer',
            nodeInputs: {
              parameterGroups: {
                default: {
                  id: 'default',
                  parameters: [
                    { ...before, value: [createLiteralValueSegment('draft')], preservedValue: undefined, editorViewModel: undefined },
                  ],
                },
              },
            },
            nodeOutputs: { outputs: {} },
            nodeDependencies: { inputs: {}, outputs: {} },
            settings: {},
          },
        ],
      })
    );

    const applyField = (propertiesToUpdate: Partial<ParameterInfo>) =>
      store.dispatch(
        updateNodeParameters({
          nodeId: 'Consumer',
          isUserAction: true,
          parameters: [{ groupId: 'default', parameterId: 'inputs', propertiesToUpdate }],
        })
      );
    applyField({ value: before.value, preservedValue: before.preservedValue, editorViewModel: before.editorViewModel });
    expect((await serializeWorkflow(store.getState())).definition.actions?.Consumer.inputs).toContain("@{body('Producer')}");

    const restored = restoreParameterValues(before, store.getState());
    applyField(restored);
    expect(restored).toEqual({
      value: [literal, live],
      preservedValue: { string: "prefix @{outputs('Live')}", escaped: "@@outputs('Producer')" },
      editorViewModel: { rows: [{ value: [live] }] },
    });
    const saved = await serializeWorkflow(store.getState());
    expect(saved.definition.actions?.Consumer.inputs).toEqual(JSON.stringify(restored.preservedValue));
    expect(saved.definition.actions?.Producer).toBeUndefined();
    applyField({ preservedValue: undefined });
    expect((await serializeWorkflow(store.getState())).definition.actions?.Consumer.inputs).toEqual(`${literal.value}@{outputs('Live')}`);
  });

  it('reverts added, modified, and removed notes in pure Draft state', async () => {
    const prod = makeWorkflow(
      {},
      {
        notes: {
          n_mod: { content: 'Before', color: '#FFFFCC', metadata: { position: { x: 1, y: 2 }, width: 100, height: 80 } },
          n_rem: { content: 'Removed', color: '#FFCCCC', metadata: { position: { x: 3, y: 4 }, width: 100, height: 80 } },
        },
      }
    );
    const draft = makeWorkflow(
      {},
      {
        notes: {
          n_mod: { content: 'After', color: '#CCFFCC', metadata: { position: { x: 5, y: 6 }, width: 100, height: 80 } },
          n_add: { content: 'Added', color: '#CCCCFF', metadata: { position: { x: 7, y: 8 }, width: 100, height: 80 } },
        },
      }
    );

    const store = buildTestStore(draft, prod);

    await store.dispatch(revertCompareNote({ noteId: 'n_add' }));
    expect(store.getState().notes.notes.n_add).toBeUndefined();

    await store.dispatch(revertCompareNote({ noteId: 'n_mod' }));
    expect(store.getState().notes.notes.n_mod.content).toBe('Before');
    expect(store.getState().compare.notes.n_mod.status).toBe('unchanged');

    await store.dispatch(revertCompareNote({ noteId: 'n_rem' }));
    expect(store.getState().notes.notes.n_rem.content).toBe('Removed');
    expect(store.getState().compare.notes.n_rem.status).toBe('unchanged');
  });

  it('moves timeout validation to the live ID on a compare rename and permits saving once fixed', async () => {
    initConnectionTestManifest('Http');
    const action = { type: 'Http', inputs: {}, runAfter: {} };
    const prod = makeWorkflow({ Shared: action });
    const draft = makeWorkflow({ Shared: { ...action, runtimeConfiguration: { requestOptions: { timeout: 'invalid' } } } });
    const store = buildTestStore(draft, prod);
    await store.dispatch(initializeGraphState({ workflowDefinition: draft, runInstance: null, compareWorkflow: prod })).unwrap();
    await vi.waitFor(() => expect(isGraphLoadGenerationReady()).toBe(true));
    const revalidate = (nodeId: string) => revalidateNodeSettings(nodeId, store.getState, store.dispatch);
    revalidate('Shared');
    expect(store.getState().settings.validationErrors.Shared).toContainEqual(
      expect.objectContaining({ key: ValidationErrorKeys.TIMEOUT_VALUE_INVALID })
    );

    store.dispatch(replaceId({ originalId: 'Shared', newId: 'Renamed' }));
    await store.dispatch(recomputeCompareDiff()).unwrap();

    expect(store.getState().settings.validationErrors.Shared).toBeUndefined();
    expect(store.getState().settings.validationErrors.Renamed).toContainEqual(
      expect.objectContaining({ key: ValidationErrorKeys.TIMEOUT_VALUE_INVALID })
    );
    await expect(serializeWorkflow(store.getState())).rejects.toMatchObject({ code: SerializationErrorCode.INVALID_SETTINS });
    store.dispatch(updateNodeSettings({ id: 'Renamed', settings: { requestOptions: { isSupported: true, value: { timeout: 'PT1M' } } } }));
    revalidate('Renamed');
    const serialized = await serializeWorkflow(store.getState());
    expect(serialized.definition.actions.Renamed).toMatchObject({ runtimeConfiguration: { requestOptions: { timeout: 'PT1M' } } });
  });

  it('flushes colliding action renames cleanly in recomputeCompareDiff', async () => {
    const prod = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
    });
    const draft = makeWorkflow({
      Step_Temp: { type: 'Compose', inputs: 'a', runAfter: {} },
    });

    const store = buildTestStore(draft, prod);
    const pendingUpdate = { projectEndpoint: 'https://example.com', agentId: 'agent', updates: { instructions: 'Draft' } };
    setPendingFoundryUpdate('Step_Temp', pendingUpdate);
    try {
      store.dispatch(replaceId({ originalId: 'Step_Temp', newId: 'Step_A' }));
      await store.dispatch(recomputeCompareDiff());

      expect(store.getState().workflow.operations.Step_A).toBeDefined();
      expect(store.getState().workflow.operations.Step_Temp).toBeUndefined();
      expect(store.getState().compare.nodes.Step_A.status).toBe('unchanged');
      expect(getPendingFoundryUpdate('Step_A')).toEqual(pendingUpdate);
      expect(getPendingFoundryUpdate('Step_Temp')).toBeUndefined();
    } finally {
      clearPendingFoundryUpdate('Step_A');
      clearPendingFoundryUpdate('Step_Temp');
    }
  });

  it('discards the old Draft operation identity when a rename exposes a baseline ghost', async () => {
    initConnectionTestManifest('Compose');
    const baseline = makeWorkflow({ Original: { type: 'Compose', inputs: 'baseline', runAfter: {} } });
    const draft = makeWorkflow({ Original: { type: 'Compose', inputs: 'draft', runAfter: {} } });
    const store = buildTestStore(draft, baseline);
    expect(store.getState().operations.operationInfo.Original?.connectorId).toBe('connectionProviders/dataOperationNew');

    store.dispatch(replaceId({ originalId: 'Original', newId: 'Renamed' }));
    await store.dispatch(recomputeCompareDiff()).unwrap();

    const { compare, operations } = store.getState();
    expect(compare.nodes.Original.status).toBe('removed');
    expect(compare.baselineMetadata.operationInfo.Original?.connectorId).toBe('connectionProviders/test');
    expect(operations.operationInfo.Original).toBeUndefined();
    expect(operations.operationInfo.Renamed?.operationId).toBe('compose');
  });

  it('keeps the editor locked until a colliding rename finishes hydrating', async () => {
    getReactQueryClient().clear();
    let resolveOperationInfo!: (info: { connectorId: string; operationId: string }) => void;
    const operationInfo = { connectorId: 'connectionProviders/dataOperationNew', operationId: 'compose' };
    InitOperationManifestService({
      isSupported: () => true,
      isBuiltInConnector: () => true,
      isAliasingSupported: () => false,
      getOperationInfo: vi
        .fn()
        .mockResolvedValue(operationInfo)
        .mockImplementationOnce(() => new Promise((resolve) => (resolveOperationInfo = resolve))),
      getOperationManifest: vi.fn().mockResolvedValue({ properties: { inputs: {}, outputs: {} } }),
      getOperation: vi.fn(),
    } as any);
    const baseline = makeWorkflow({ Step_A: { type: 'Compose', inputs: 'before', runAfter: {} } });
    const draft = makeWorkflow(
      { Step_Temp: { type: 'Compose', inputs: 'draft', runAfter: {} } },
      { notes: { note: { content: 'Keep', color: '#FFFFCC', metadata: { position: { x: 10, y: 10 }, width: 100, height: 80 } } } }
    );
    const store = buildTestStore(draft, baseline);
    store.dispatch(replaceId({ originalId: 'Step_Temp', newId: 'Step_A' }));
    const recompute = store.dispatch(recomputeCompareDiff());

    try {
      await vi.waitFor(() => expect(resolveOperationInfo).toBeDefined());
      store.dispatch(deleteNote('note'));
      expect(store.getState().notes.notes.note?.content).toBe('Keep');
    } finally {
      resolveOperationInfo?.(operationInfo);
      await recompute;
    }

    expect(store.getState().operations.operationInfo.Step_A?.operationId).toBe('compose');
    store.dispatch(deleteNote('note'));
    expect(store.getState().notes.notes.note).toBeUndefined();
  });

  it('blocks revert thunks when readOnly, monitoringView, or inside an active history transaction', async () => {
    const prod = makeWorkflow({ Step_A: { type: 'Compose', inputs: 'before', runAfter: {} } });
    const draft = makeWorkflow({ Step_A: { type: 'Compose', inputs: 'after', runAfter: {} } });
    const store = buildTestStore(draft, prod);

    // Active transaction guard
    store.dispatch(beginHistoryTransaction());
    await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }));
    expect((store.getState().workflow.operations.Step_A as any).inputs).toBe('after');
    store.dispatch(endHistoryTransaction());

    // Read-only guard
    store.dispatch(initDesignerOptions({ readOnly: true }));
    await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }));
    expect((store.getState().workflow.operations.Step_A as any).inputs).toBe('after');
  });

  it.each([{ readOnly: true }, { isMonitoringView: true }])(
    'aborts Revert when the host locks edits during serialization: %j',
    async (lock) => {
      const prod = makeWorkflow({ Step_A: { type: 'Compose', inputs: 'before', runAfter: {} } });
      const draft = makeWorkflow({ Step_A: { type: 'Compose', inputs: 'after', runAfter: {} } });
      const store = buildTestStore(draft, prod);
      const initialHistory = store.getState().undoRedo;

      const revert = store.dispatch(revertCompareNode({ nodeId: 'Step_A' }));
      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(1);
      store.dispatch(initDesignerOptions({ ...store.getState().designerOptions, ...lock }));
      await revert.unwrap();

      expect(store.getState().workflow.operations.Step_A).toMatchObject({ inputs: 'after' });
      expect(store.getState().workflow.isDirty).toBe(false);
      expect(store.getState().undoRedo.past).toEqual(initialHistory.past);
      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(0);
    }
  );

  it('awaits deferred graph hydration inside the revert transaction without dropping metadata writes and aborts stale generations', async () => {
    const composeManifest = {
      properties: {
        iconUri: 'https://example.com/compose.svg',
        brandColor: '#0078d4',
        inputs: { type: 'object', properties: { inputs: { type: 'string' } } },
        inputsLocation: [],
        outputs: { type: 'object', properties: {} },
      },
    };
    const getOperationInfo = vi.fn().mockImplementation(async (node: any) => ({
      connectorId: 'connectionProviders/dataOperationNew',
      operationId: node.type === 'Request' ? 'request' : 'compose',
    }));
    InitOperationManifestService({
      isSupported: () => true,
      isBuiltInConnector: () => true,
      isAliasingSupported: () => false,
      getOperationInfo,
      getOperationManifest: vi.fn().mockResolvedValue(composeManifest),
      getOperation: vi.fn(),
    } as any);

    const prod = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'hydrated-before', runAfter: {} },
      Step_Removed: { type: 'Compose', inputs: 'hydrated-restored', runAfter: { Step_A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'after', runAfter: {} },
    });

    const store = buildTestStore(draft, prod);
    await store.dispatch(revertCompareNode({ nodeId: 'Step_Removed' }));

    // Hydration writes were accepted inside the active history transaction rather than dropped by middleware
    expect(store.getState().operations.operationInfo.Step_Removed?.operationId).toBe('compose');
    expect(store.getState().operations.inputParameters.Step_Removed).toBeDefined();
    expect(isGraphLoadGenerationReady()).toBe(true);
    expect(areLiveOperationsInitialized(store.getState() as any)).toBe(true);

    // If a newer graph load generation supersedes an in-flight revert hydration, stale writes must not clobber state
    getReactQueryClient().clear();
    store.dispatch(setIsWorkflowDirty(false));
    let resolveSlowInfo!: (info: { connectorId: string; operationId: string }) => void;
    getOperationInfo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowInfo = resolve;
        })
    );
    const revertPromise = store.dispatch(revertCompareNode({ nodeId: 'Step_A' }));
    await vi.waitFor(() => expect(resolveSlowInfo).toBeDefined());
    expect(store.getState().workflow.operations.Step_A).toMatchObject({ inputs: 'hydrated-before' });
    expect(store.getState().workflow.isDirty).toBe(true);
    advanceGraphLoadGeneration();
    resolveSlowInfo({ connectorId: 'stale/connector', operationId: 'stale-op' });
    await revertPromise;
    expect(store.getState().operations.operationInfo.Step_A?.operationId).not.toBe('stale-op');
  });

  it('commits and serializes patched A2A workflowKind when reverting a trigger kind transition', async () => {
    const prod = makeWorkflow(
      { Step_A: { type: 'Compose', inputs: 'a', runAfter: {} } },
      { kind: 'Agent', triggers: { When_a_chat_request_is_received: { type: 'Request', kind: 'Agent' } } }
    );
    const draft = makeWorkflow(
      { Step_A: { type: 'Compose', inputs: 'a', runAfter: {} } },
      { kind: 'Stateful', triggers: { manual: { type: 'Request', kind: 'Http' } } }
    );

    const store = buildTestStore(draft, prod);
    expect(store.getState().workflow.workflowKind).toBe('Stateful');

    // Revert removed A2A trigger -> workflowKind transitions to 'agent' and serializes with patched kind
    await store.dispatch(revertCompareNode({ nodeId: 'When_a_chat_request_is_received' }));
    expect(store.getState().workflow.workflowKind).toBe('agent');
    const serialized = await serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
    expect(serialized.kind?.toLowerCase()).toBe('agent');
  });

  it('preserves queued Foundry updates on revertCompareRunAfter while clearing them on revertCompareNode', async () => {
    const prod = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b-before', runAfter: { A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b-after', runAfter: { A: ['Failed'] } },
    });

    const store = buildTestStore(draft, prod);
    setPendingFoundryUpdate('B', {
      projectEndpoint: 'https://foundry.example',
      agentId: 'agent-1',
      updates: { instructions: 'updated instructions' },
    });

    try {
      await store.dispatch(revertCompareRunAfter({ nodeId: 'B' }));
      expect((store.getState().workflow.operations.B as any).runAfter).toEqual({ A: ['Succeeded'] });
      expect(getPendingFoundryUpdate('B')).toBeDefined();

      await store.dispatch(revertCompareNode({ nodeId: 'B' }));
      expect(getPendingFoundryUpdate('B')).toBeUndefined();
    } finally {
      clearPendingFoundryUpdate('B');
    }
  });

  it.each([
    { messages: [{ role: 'system', content: '' }], expectedInstructions: '' },
    { messages: [{ role: 'user', content: 'Keep this prompt' }], expectedInstructions: 'version instructions' },
  ])(
    'keeps restored Foundry Messages $messages when initializing the selected version after Revert',
    async ({ messages, expectedInstructions }) => {
      InitOperationManifestService({
        isSupported: (type: string) => type === 'Agent',
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: vi.fn().mockResolvedValue({ connectorId: 'connectionProviders/agent', operationId: 'agent' }),
        getOperationManifest: vi.fn().mockResolvedValue({
          properties: {
            inputsLocation: ['inputs', 'parameters'],
            inputs: {
              type: 'object',
              properties: { deploymentId: { type: 'string' }, messages: { type: 'array', items: { type: 'object' } } },
            },
            outputs: { type: 'object', properties: {} },
          },
        }),
      } as any);
      const makeAgent = (deploymentId: string, messages: { role: string; content: string }[]) => ({
        type: 'Agent',
        inputs: {
          parameters: {
            agentModelType: 'FoundryAgentServiceV2',
            foundryAgentName: 'agent-1',
            foundryVersionName: 'v7',
            deploymentId,
            messages,
          },
        },
      });
      const store = buildTestStore(
        makeWorkflow({ Agent_1: makeAgent('draft-model', [{ role: 'system', content: 'draft instructions' }]) }),
        makeWorkflow({ Agent_1: makeAgent('restored-model', messages) })
      );
      setPendingFoundryUpdate('Agent_1', {
        projectEndpoint: 'https://foundry.example',
        agentId: 'agent-1',
        selectedVersion: '8',
        updates: { model: 'draft-model', instructions: 'draft instructions' },
      });

      try {
        await store.dispatch(revertCompareNode({ nodeId: 'Agent_1' })).unwrap();
        expect(getPendingFoundryUpdate('Agent_1')).toBeUndefined();
        const inputs = store.getState().operations.inputParameters.Agent_1?.parameterGroups.default?.parameters;
        const initialValues = {
          deployment: inputs?.find((p) => p.parameterName === 'deploymentId'),
          messages: inputs?.find((p) => p.parameterName === 'messages'),
          versionModel: 'version-model',
          versionInstructions: 'version instructions',
        };
        expect(resolveFoundryVersionDefaults({ ...initialValues, useWorkflowValues: true })).toEqual({
          model: 'restored-model',
          instructions: expectedInstructions,
          writeModel: false,
          writeInstructions: false,
        });
        expect(resolveFoundryVersionDefaults({ ...initialValues, useWorkflowValues: false })).toEqual({
          model: 'version-model',
          instructions: 'version instructions',
          writeModel: true,
          writeInstructions: true,
        });
      } finally {
        clearPendingFoundryUpdate('Agent_1');
      }
    }
  );

  it('retains baseline channel pseudo-nodes in deserializeCompareBaselineMetadata for removed or modified agents', async () => {
    const channelManifest = {
      properties: {
        iconUri: 'https://example.com/channel.svg',
        brandColor: '#0078d4',
        inputs: { type: 'object', properties: { prompt: { type: 'string' } } },
        inputsLocation: [],
        outputs: { type: 'object', properties: {} },
      },
    };
    InitOperationManifestService({
      isSupported: () => true,
      isBuiltInConnector: () => true,
      isAliasingSupported: () => false,
      getOperationInfo: vi.fn().mockResolvedValue({ connectorId: 'connectionProviders/agent', operationId: 'channel' }),
      getOperationManifest: vi.fn().mockResolvedValue(channelManifest),
      getOperation: vi.fn(),
    } as any);

    const agentId = 'Removed_Agent';
    const inChannelId = `${agentId}${constants.CHANNELS.INPUT}in1`;
    const outChannelId = `${agentId}${constants.CHANNELS.OUTPUT}out1`;
    const baseline = {
      graph: { id: 'root', type: 'GRAPH_NODE', children: [] },
      actionData: {
        [agentId]: { type: 'Agent', inputs: {} },
        [inChannelId]: { type: 'InChannel', inputs: { prompt: 'hello' } },
        [outChannelId]: { type: 'OutChannel', inputs: { prompt: 'bye' } },
        Unrelated_Step: { type: 'Compose', inputs: 'skip' },
      },
      nodesMetadata: {
        [agentId]: { graphId: 'root' },
        [inChannelId]: { graphId: agentId },
        [outChannelId]: { graphId: agentId },
        Unrelated_Step: { graphId: 'root' },
      },
    } as any;

    const result = await deserializeCompareBaselineMetadata(baseline, new Set([agentId]), {}, {}, {}, 'stateful');
    expect(result.beforeInputParameters[inChannelId]).toBeDefined();
    expect(result.beforeInputParameters[outChannelId]).toBeDefined();
    expect(result.beforeInputParameters.Unrelated_Step).toBeUndefined();
  });

  it('clears nested pending Foundry updates when reverting an added scope while preserving surviving siblings', async () => {
    const prod = makeWorkflow({
      Surviving_Agent: { type: 'Compose', inputs: 'keep', runAfter: {} },
    });
    const draft = makeWorkflow({
      Surviving_Agent: { type: 'Compose', inputs: 'keep', runAfter: {} },
      Added_Scope: {
        type: 'Scope',
        runAfter: { Surviving_Agent: ['Succeeded'] },
        actions: {
          Nested_Agent: { type: 'Compose', inputs: 'nested', runAfter: {} },
        },
      },
    });

    const store = buildTestStore(draft, prod);
    setPendingFoundryUpdate('Nested_Agent', {
      projectEndpoint: 'https://foundry.example',
      agentId: 'nested-agent',
      updates: { instructions: 'nested edit' },
    });
    setPendingFoundryUpdate('Surviving_Agent', {
      projectEndpoint: 'https://foundry.example',
      agentId: 'surviving-agent',
      updates: { instructions: 'surviving edit' },
    });

    try {
      await store.dispatch(revertCompareNode({ nodeId: 'Added_Scope' }));
      expect(store.getState().workflow.operations.Added_Scope).toBeUndefined();
      expect(store.getState().workflow.operations.Nested_Agent).toBeUndefined();
      expect(getPendingFoundryUpdate('Nested_Agent')).toBeUndefined();
      expect(getPendingFoundryUpdate('Surviving_Agent')).toBeDefined();
    } finally {
      clearPendingFoundryUpdate('Nested_Agent');
      clearPendingFoundryUpdate('Surviving_Agent');
    }
  });

  it.each(['revert', 'rename'])('allows validated serialization after an internal Compare %s removes an errored ID', async (change) => {
    initConnectionTestManifest('Compose');
    const sharedActions = {
      Shared: { type: 'Compose', inputs: 'shared', runAfter: {} },
      Sibling: { type: 'Compose', inputs: 'keep', runAfter: {} },
    };
    const prod = makeWorkflow(sharedActions);
    const draft = makeWorkflow({
      ...sharedActions,
      Added: { type: 'Compose', inputs: 'draft', runAfter: {} },
    });
    const store = buildTestStore(draft, prod);
    const previousId = change === 'revert' ? 'Added' : 'Shared';
    const previousVariables = [{ name: 'OldVariable', type: 'string' }];
    const previousAgentParameters = { condition: { OldParameter: { type: 'string', description: '' } } };
    const previousOutputTokens = { tokens: [], upstreamNodeIds: [] };
    store.dispatch(
      initializeTokensAndVariables({
        variables: { [previousId]: previousVariables },
        agentParameters: { [previousId]: previousAgentParameters },
        outputTokens: { [previousId]: previousOutputTokens },
      })
    );
    const errorInfo = {
      level: ErrorLevel.Connection,
      message: 'Invalid connection',
      ...(change === 'rename' ? { error: { source: 'invalidConnectionReferenceValidation' } } : {}),
    };
    store.dispatch(updateErrorDetails({ id: previousId, errorInfo }));
    const invalidConnections = { code: SerializationErrorCode.INVALID_CONNECTIONS };
    const serialize = () => serializeWorkflow(store.getState(), { skipValidation: false, ignoreNonCriticalErrors: true });
    await expect(serialize()).rejects.toMatchObject(invalidConnections);

    if (change === 'revert') {
      await store.dispatch(revertCompareNode({ nodeId: previousId })).unwrap();
    } else {
      store.dispatch(replaceId({ originalId: previousId, newId: 'Renamed' }));
      await store.dispatch(recomputeCompareDiff()).unwrap();
    }

    expect(store.getState().workflow.operations[previousId]).toBeUndefined();
    expect(store.getState().operations.errors[previousId]).toBeUndefined();
    expect(store.getState().tokens.variables).not.toHaveProperty(previousId);
    expect(store.getState().tokens.agentParameters).not.toHaveProperty(previousId);
    expect(store.getState().tokens.outputTokens).not.toHaveProperty(previousId);
    expect(store.getState().tokens.outputTokens).toHaveProperty('Sibling');
    const serialized = await serialize();
    expect(serialized.definition.actions).not.toHaveProperty(previousId);

    if (change === 'revert') {
      await store.dispatch(onUndoClick());
      expect(store.getState().workflow.operations[previousId]).toBeDefined();
      expect(store.getState().tokens.variables[previousId]).toEqual(previousVariables);
      expect(store.getState().tokens.agentParameters[previousId]).toEqual(previousAgentParameters);
      expect(store.getState().tokens.outputTokens[previousId]).toEqual(previousOutputTokens);
      await store.dispatch(onRedoClick());
      expect((await serialize()).definition.actions).not.toHaveProperty(previousId);
    } else {
      expect(serialized.definition.actions).toHaveProperty('Renamed');
    }
  });

  it.each(['revert', 'rename'])('keeps an independently owned connection error on a live action after Compare %s', async (change) => {
    initConnectionTestManifest('Compose');
    const sharedActions = { Shared: { type: 'Compose', inputs: 'keep', runAfter: {} } };
    const store = buildTestStore(
      makeWorkflow({ ...sharedActions, Added: { type: 'Compose', inputs: 'draft', runAfter: {} } }),
      makeWorkflow(sharedActions)
    );
    const errorInfo = { level: ErrorLevel.Connection, message: 'The managed identity no longer exists.' };
    store.dispatch(updateErrorDetails({ id: 'Shared', errorInfo }));

    if (change === 'revert') {
      await store.dispatch(revertCompareNode({ nodeId: 'Added' })).unwrap();
    } else {
      store.dispatch(replaceId({ originalId: 'Shared', newId: 'Renamed' }));
      await store.dispatch(recomputeCompareDiff()).unwrap();
      expect(store.getState().operations.errors.Shared).toBeUndefined();
    }

    const liveId = change === 'revert' ? 'Shared' : 'Renamed';
    expect(store.getState().operations.errors[liveId]?.[ErrorLevel.Connection]).toEqual(errorInfo);
    await expect(serializeWorkflow(store.getState())).rejects.toMatchObject({ code: SerializationErrorCode.INVALID_CONNECTIONS });
  });

  it.each([true, false])(
    'revalidates a reverted action without discarding errors for unchanged bindings (changed: %s)',
    async (changed) => {
      initConnectionTestManifest('ServiceProvider');
      const makeAction = (connectionName: string, value: string) => ({
        type: 'ServiceProvider',
        inputs: {
          serviceProviderConfiguration: { serviceProviderId: '/serviceProviders/test', operationId: 'compose', connectionName },
          parameters: { value },
        },
        runAfter: {},
      });
      const draftConnection = changed ? 'Draft' : 'Baseline';
      const prod = makeWorkflow({ Shared: makeAction('Baseline', 'before') });
      const draft = makeWorkflow({ Shared: makeAction(draftConnection, 'after') });
      const store = buildTestStore(draft, prod);
      store.dispatch(initializeConnectionsMappings({ Shared: draftConnection }));
      const errorInfo = { level: ErrorLevel.Connection, message: 'Previous connection setup failed.' };
      store.dispatch(updateErrorDetails({ id: 'Shared', errorInfo }));

      await store.dispatch(revertCompareNode({ nodeId: 'Shared' })).unwrap();

      expect(store.getState().connections.connectionsMapping.Shared).toBe('Baseline');
      const connectionError = store.getState().operations.errors.Shared?.[ErrorLevel.Connection];
      if (changed) {
        expect(connectionError?.error).toMatchObject({ source: 'invalidConnectionReferenceValidation' });
      } else {
        expect(connectionError).toEqual(errorInfo);
      }
      await expect(serializeWorkflow(store.getState())).rejects.toMatchObject({ code: SerializationErrorCode.INVALID_CONNECTIONS });

      await store.dispatch(onUndoClick()).unwrap();
      expect(store.getState().connections.connectionsMapping.Shared).toBe(draftConnection);
      expect(store.getState().operations.errors.Shared?.[ErrorLevel.Connection]).toEqual(errorInfo);

      await store.dispatch(onRedoClick()).unwrap();
      expect(store.getState().connections.connectionsMapping.Shared).toBe('Baseline');
      expect(store.getState().operations.errors.Shared?.[ErrorLevel.Connection]).toEqual(connectionError);
    }
  );

  it('restores a deleted action connection diagnostic on Undo and removes it again on Redo', async () => {
    initConnectionTestManifest('Compose');
    const draft = makeWorkflow({ Added: { type: 'Compose', inputs: 'draft', runAfter: {} } });
    const store = buildTestStore(draft, makeWorkflow({}));
    const errorInfo = { level: ErrorLevel.Connection, message: 'Managed identity missing.' };
    store.dispatch(updateErrorDetails({ id: 'Added', errorInfo }));

    await store.dispatch(revertCompareNode({ nodeId: 'Added' })).unwrap();
    await expect(serializeWorkflow(store.getState())).resolves.toBeDefined();

    await store.dispatch(onUndoClick()).unwrap();
    await expect(serializeWorkflow(store.getState())).rejects.toMatchObject({ code: SerializationErrorCode.INVALID_CONNECTIONS });

    await store.dispatch(onRedoClick()).unwrap();
    expect(store.getState().operations.errors.Added?.[ErrorLevel.Connection]).toBeUndefined();
    await expect(serializeWorkflow(store.getState())).resolves.toBeDefined();
  });

  it('clears stale settings.validationErrors for deleted and reverted nodes after revert', async () => {
    const prod = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'before', runAfter: {} },
    });
    const draft = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'after', runAfter: {} },
      Added_Invalid: { type: 'Compose', inputs: 'bad', runAfter: { Step_A: ['Succeeded'] } },
    });

    const store = buildTestStore(draft, prod);
    store.dispatch(
      setValidationError({
        nodeId: 'Added_Invalid',
        errors: [{ key: ValidationErrorKeys.TIMEOUT_VALUE_INVALID, errorType: ValidationErrorType.ERROR, message: 'Bad timeout' }],
      })
    );
    store.dispatch(
      setValidationError({
        nodeId: 'Step_A',
        errors: [{ key: ValidationErrorKeys.TIMEOUT_VALUE_INVALID, errorType: ValidationErrorType.ERROR, message: 'Stale error' }],
      })
    );

    // Reverting Added_Invalid removes its stale validation error and revalidates live Step_A
    await store.dispatch(revertCompareNode({ nodeId: 'Added_Invalid' }));
    expect(store.getState().settings.validationErrors.Added_Invalid).toBeUndefined();
    expect(store.getState().settings.validationErrors.Step_A).toBeUndefined();
  });

  it('preserves duplicate and blank workflow-parameter editor rows across compare revert and rename-collision reloads', async () => {
    const prod = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'before', runAfter: {} },
    });
    const draft = makeWorkflow({
      Step_A: { type: 'Compose', inputs: 'after', runAfter: {} },
    });

    const store = buildTestStore(draft, prod);
    store.dispatch(
      initializeParameters({
        param_1: { name: 'dupName', type: 'String', value: 'v1', isEditable: true },
        param_2: { name: 'other', type: 'String', value: 'v2', isEditable: true },
        param_3: { name: 'blankCandidate', type: 'String', value: 'v3', isEditable: true },
      })
    );
    // Create a duplicate name on param_2 and a blank name on param_3 (produces validationErrors)
    store.dispatch(
      updateParameter({
        id: 'param_2',
        newDefinition: { id: 'param_2', name: 'dupName', type: 'String', value: 'v2', isEditable: true },
      })
    );
    store.dispatch(
      updateParameter({
        id: 'param_3',
        newDefinition: { id: 'param_3', name: '', type: 'String', value: 'v3', isEditable: true },
      })
    );

    expect(Object.keys(store.getState().workflowParameters.definitions)).toEqual(['param_1', 'param_2', 'param_3']);
    expect(store.getState().workflowParameters.validationErrors.param_2?.name).toBeDefined();
    expect(store.getState().workflowParameters.validationErrors.param_3?.name).toBeDefined();

    // 1. Node revert reload must preserve all 3 editor rows and their validationErrors
    await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }));
    expect(Object.keys(store.getState().workflowParameters.definitions)).toEqual(['param_1', 'param_2', 'param_3']);
    expect(store.getState().workflowParameters.definitions.param_2.value).toBe('v2');
    expect(store.getState().workflowParameters.definitions.param_3.name).toBe('');
    expect(store.getState().workflowParameters.validationErrors.param_2?.name).toBeDefined();
    expect(store.getState().workflowParameters.validationErrors.param_3?.name).toBeDefined();

    // 2. Rename-collision recomputeCompareDiff reload must also preserve all 3 editor rows
    store.dispatch(replaceId({ originalId: 'Step_A', newId: 'Step_Renamed' }));
    await store.dispatch(recomputeCompareDiff());
    expect(Object.keys(store.getState().workflowParameters.definitions)).toEqual(['param_1', 'param_2', 'param_3']);
    expect(store.getState().workflowParameters.definitions.param_2.value).toBe('v2');
    expect(store.getState().workflowParameters.definitions.param_3.name).toBe('');
    expect(store.getState().workflowParameters.validationErrors.param_2?.name).toBeDefined();
    expect(store.getState().workflowParameters.validationErrors.param_3?.name).toBeDefined();
  });
});
