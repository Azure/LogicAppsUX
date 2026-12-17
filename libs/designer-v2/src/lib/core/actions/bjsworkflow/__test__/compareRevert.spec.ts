import { describe, expect, it, vi, beforeEach } from 'vitest';
import { addOperationRunAfter } from '../runafter';
import { isValidDesignerConnection } from '../../../../ui/DesignerReactFlow';
import {
  InitOperationManifestService,
  InitConnectionService,
  InitWorkflowService,
  InitLoggerService,
  InitExperimentationServiceService,
  RUN_AFTER_STATUS,
  SUBGRAPH_TYPES,
  type LogicAppsV2,
} from '@microsoft/logic-apps-shared';
import { deleteOperation, deleteWorkflowParameter } from '../delete';
import { moveOperation } from '../move';
import * as addActions from '../add';
import { copyOperation, duplicateOperations, pasteOperation } from '../copypaste';
import { isNodeOrAncestorRemovedInCompare, isRevertibleCompareNode } from '../../../utils/compare/compareFilters';
import { configureStore } from '@reduxjs/toolkit';
import {
  areLiveOperationsInitialized,
  filterAcyclicRunAfter,
  findOperationInDefinition,
  getLiveSiblingIdsInContainer,
  recomputeCompareDiff,
  resolveLiveRunAfter,
  revertCompareNode,
  revertCompareNote,
  revertCompareRunAfter,
  revertCompareWorkflowParameter,
  wouldCreateRunAfterCycle,
} from '../compareRevert';
import { collectPreservableLiveNodeIds } from '../compare/recomputeDiff';
import { getPendingFoundryUpdate, restorePendingFoundryUpdates, setPendingFoundryUpdate } from '../foundryUpdates';
import { onRedoClick, onUndoClick, storeStateToUndoRedoHistory } from '../undoRedo';
import { getReactQueryClient } from '../../../ReactQueryProvider';
import { selectAllConnectionErrors } from '../../../state/operation/operationSelector';
import {
  advanceGraphLoadGeneration,
  beginActivePasteOperation,
  endActivePasteOperation,
  markGraphLoadGenerationReady,
} from '../../../parsers/graphLoadGeneration';
import { collectReferencedStaticResultNames, serializeWorkflow } from '../serializer';
import compareReducer, { clearCompareState, setCompareBaselineData, setCompareState } from '../../../state/compare/compareSlice';
import modalReducer from '../../../state/modal/modalSlice';
import { WorkflowKind } from '../../../state/workflow/workflowInterfaces';
import workflowReducer, {
  initWorkflowSpec,
  pasteNode,
  reparentCompareNode,
  replaceId,
  replaceOperationDefinition,
  setWorkflowKind,
  wrapNodesInScope,
} from '../../../state/workflow/workflowSlice';
import { historyTransactionGuardMiddleware, withHistoryTransaction } from '../../../utils/middleware';
import {
  getActiveGraphLoadGeneration,
  initializeGraphState,
  invalidateGraphLoadGeneration,
  isActiveGraphMetadataReady,
} from '../../../parsers/ParseReduxAction';
import operationsReducer, {
  ErrorLevel,
  initializeNodes,
  initializeOperationInfo,
  updateNodeParameters,
  updateNodeSettings,
} from '../../../state/operation/operationMetadataSlice';
import { TokenType, ValueSegmentType } from '@microsoft/designer-ui';
import workflowParametersReducer, {
  initializeParameters,
  updateParameter,
} from '../../../state/workflowparameters/workflowparametersSlice';
import connectionReducer, {
  initializeConnectionReferences,
  initializeConnectionsMappings,
  setNodeConnectionMapping,
} from '../../../state/connection/connectionSlice';
import notesReducer, { deleteNote, initializeNotes, updateNote } from '../../../state/notes/notesSlice';
import designerOptionsReducer from '../../../state/designerOptions/designerOptionsSlice';
import panelReducer, { setSelectedNodeId } from '../../../state/panel/panelSlice';
import tokensReducer, { initializeTokensAndVariables } from '../../../state/tokens/tokensSlice';
import staticResultsReducer from '../../../state/staticresultschema/staticresultsSlice';
import customCodeReducer from '../../../state/customcode/customcodeSlice';
import undoRedoReducer, { beginHistoryTransaction, endHistoryTransaction } from '../../../state/undoRedo/undoRedoSlice';
import settingsReducer, { setValidationError } from '../../../state/setting/settingSlice';
import { ValidationErrorKeys, ValidationErrorType } from '../../../../ui/settings/validation/validation';
import { Deserialize as BJSDeserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import { diffNonWorkflowData, mergeDeserializedWorkflows } from '../../../utils/compare';
import type { Workflow } from '../../../../common/models/workflow';

const buildTestStore = (draftWorkflow: Workflow, prodWorkflow: Workflow, options?: { withHistoryGuard?: boolean }) => {
  markGraphLoadGenerationReady(advanceGraphLoadGeneration());
  const draftDeserialized = BJSDeserialize(draftWorkflow.definition, null, false, draftWorkflow.kind);
  const prodDeserialized = BJSDeserialize(prodWorkflow.definition, null, false, prodWorkflow.kind);
  const { mergedWorkflow, diff } = mergeDeserializedWorkflows(draftDeserialized, prodDeserialized);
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
    middleware: (getDefaultMiddleware) => {
      const defaults = getDefaultMiddleware({ serializableCheck: false });
      return options?.withHistoryGuard ? defaults.prepend(historyTransactionGuardMiddleware) : defaults;
    },
  });

  store.dispatch({
    type: initializeGraphState.fulfilled.type,
    payload: {
      deserializedWorkflow: mergedWorkflow,
      originalDefinition: draftWorkflow.definition,
    },
  });
  if (draftWorkflow.kind) {
    store.dispatch(setWorkflowKind(draftWorkflow.kind as WorkflowKind));
  }

  for (const [nodeId, op] of Object.entries(mergedWorkflow.actionData)) {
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
      nodes: Object.keys(mergedWorkflow.actionData).map((nodeId) => ({
        id: nodeId,
        nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
        nodeOutputs: { outputs: {} },
        nodeDependencies: { inputs: {}, outputs: {} },
        settings: {},
      })),
    })
  );

  // Merge prod + draft parameters and notes just like ParseReduxAction does
  const mergedParams: Record<string, any> = {};
  for (const [key, val] of Object.entries(prodWorkflow.parameters ?? {})) {
    mergedParams[key] = { ...val, name: key };
  }
  for (const [key, val] of Object.entries(draftWorkflow.parameters ?? {})) {
    mergedParams[key] = { ...val, name: key };
  }
  store.dispatch(initializeParameters(mergedParams));

  store.dispatch(
    initializeNotes({
      ...(prodWorkflow.notes ?? {}),
      ...(draftWorkflow.notes ?? {}),
    })
  );

  store.dispatch(
    initializeConnectionReferences({
      ...(prodWorkflow.connectionReferences ?? {}),
      ...(draftWorkflow.connectionReferences ?? {}),
    })
  );

  store.dispatch(
    setCompareState({
      isCompareView: true,
      diff,
      nonWorkflowDiff,
      baselineWorkflow: prodWorkflow,
    })
  );

  return store;
};

describe('compareRevert & Draft-only serialization', () => {
  beforeEach(() => {
    InitOperationManifestService({
      isSupported: () => false,
      isBuiltInConnector: () => true,
      getOperationInfo: vi.fn(),
      getOperationManifest: vi.fn(),
      getOperation: vi.fn(),
    } as any);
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

  describe('findOperationInDefinition', () => {
    const definition: LogicAppsV2.WorkflowDefinition = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
      triggers: {
        manual: { type: 'Request', kind: 'Http' },
      },
      actions: {
        Compose_Top: { type: 'Compose', inputs: 'hello', runAfter: {} },
        Condition_1: {
          type: 'If',
          expression: { and: [] },
          runAfter: { Compose_Top: ['Succeeded'] },
          actions: {
            Nested_True: { type: 'Compose', inputs: 'yes', runAfter: {} },
          },
          else: {
            actions: {
              Nested_False: { type: 'Compose', inputs: 'no', runAfter: {} },
            },
          },
        },
      },
    };

    it('finds triggers, top-level actions, and nested branch actions', () => {
      expect(findOperationInDefinition(definition, 'manual')?.isTrigger).toBe(true);
      expect(findOperationInDefinition(definition, 'Compose_Top')?.operation.type).toBe('Compose');
      expect(findOperationInDefinition(definition, 'Nested_True')?.operation.type).toBe('Compose');
      expect(findOperationInDefinition(definition, 'Nested_False')?.operation.type).toBe('Compose');
      expect(findOperationInDefinition(definition, 'Does_Not_Exist')).toBeUndefined();
    });
  });

  describe('resolveLiveRunAfter', () => {
    const siblings: Record<string, LogicAppsV2.ActionDefinition> = {
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'] } },
      C: { type: 'Compose', inputs: 'c', runAfter: { B: ['Succeeded'] } },
    };

    it('keeps live predecessors and walks through removed ancestors to live ones', () => {
      const removed = new Set(['B']);
      const live = new Set(['A', 'C']);

      expect(resolveLiveRunAfter({ B: ['Succeeded'] }, siblings, removed, live)).toEqual({
        A: ['Succeeded'],
      });
      expect(resolveLiveRunAfter({ A: ['Succeeded'] }, siblings, removed, live)).toEqual({
        A: ['Succeeded'],
      });
    });

    it('returns empty runAfter when all ancestors are removed', () => {
      const removed = new Set(['A', 'B']);
      const live = new Set(['C']);

      expect(resolveLiveRunAfter({ B: ['Succeeded'] }, siblings, removed, live)).toEqual({});
    });
  });

  describe('Draft-only serialization in compare mode', () => {
    it('excludes removed ghost nodes, notes, workflow parameters, and connection references', async () => {
      const prodWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: {
            manual: { type: 'Request', kind: 'Http' },
          },
          actions: {
            Step_Keep: { type: 'Compose', inputs: 'prod', runAfter: {} },
            Step_Removed: { type: 'Compose', inputs: 'legacy', runAfter: { Step_Keep: ['Succeeded'] } },
            Step_Final: { type: 'Compose', inputs: 'done', runAfter: { Step_Removed: ['Succeeded'] } },
          },
        },
        parameters: {
          keepParam: { type: 'String', value: 'v1' },
          removedParam: { type: 'String', value: 'old' },
        },
        notes: {
          keepNote: { content: 'Keep me', color: '#FFFFCC', metadata: { position: { x: 0, y: 0 }, width: 200, height: 100 } },
          removedNote: { content: 'Remove me', color: '#FFFFCC', metadata: { position: { x: 10, y: 10 }, width: 200, height: 100 } },
        },
        connectionReferences: {
          keepConn: { api: { id: '/apis/keep' }, connection: { id: '/conn/keep' } },
          removedConn: { api: { id: '/apis/removed' }, connection: { id: '/conn/removed' } },
        },
      };

      const draftWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: {
            manual: { type: 'Request', kind: 'Http' },
          },
          actions: {
            Step_Keep: { type: 'Compose', inputs: 'draft', runAfter: {} },
            Step_Added: { type: 'Compose', inputs: 'new', runAfter: { Step_Keep: ['Succeeded'] } },
            Step_Final: { type: 'Compose', inputs: 'done', runAfter: { Step_Added: ['Succeeded'] } },
          },
        },
        parameters: {
          keepParam: { type: 'String', value: 'v2' },
          addedParam: { type: 'Int', value: 42 },
        },
        notes: {
          keepNote: { content: 'Keep me updated', color: '#FFFFCC', metadata: { position: { x: 0, y: 0 }, width: 200, height: 100 } },
        },
        connectionReferences: {
          keepConn: { api: { id: '/apis/keep' }, connection: { id: '/conn/keep' } },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      store.dispatch(
        initializeConnectionsMappings({
          Step_Keep: 'keepConn',
          Step_Removed: 'removedConn',
        })
      );
      const serialized = await serializeWorkflow(store.getState() as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });

      expect(Object.keys(serialized.definition.actions ?? {}).sort()).toEqual(['Step_Added', 'Step_Final', 'Step_Keep']);
      expect(serialized.definition.actions?.Step_Removed).toBeUndefined();
      expect(serialized.definition.actions?.Step_Final.runAfter).toEqual({ Step_Added: ['Succeeded'] });

      expect(Object.keys(serialized.parameters ?? {}).sort()).toEqual(['addedParam', 'keepParam']);
      expect(serialized.parameters?.removedParam).toBeUndefined();

      expect(Object.keys(serialized.notes ?? {})).toEqual(['keepNote']);
      expect(serialized.notes?.removedNote).toBeUndefined();

      expect(Object.keys(serialized.connectionReferences ?? {})).toEqual(['keepConn']);
      expect(serialized.connectionReferences?.removedConn).toBeUndefined();
    });
  });

  describe('revertCompareWorkflowParameter', () => {
    const baseDef: LogicAppsV2.WorkflowDefinition = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
      triggers: { manual: { type: 'Request', kind: 'Http' } },
      actions: {},
    };

    const prodWorkflow: Workflow = {
      kind: 'Stateful',
      definition: baseDef,
      parameters: {
        threshold: { type: 'Int', value: 100, description: 'Old desc' },
        legacyParam: { type: 'String', value: 'v1' },
      },
    };

    const draftWorkflow: Workflow = {
      kind: 'Stateful',
      definition: baseDef,
      parameters: {
        threshold: { type: 'Int', value: 250, description: 'New desc' },
        newParam: { type: 'Float', value: 0.15 },
      },
    };

    it('reverts a single modified field and an entire modified parameter back to baseline', async () => {
      const store = buildTestStore(draftWorkflow, prodWorkflow);

      // Revert only the value field first
      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'threshold', field: 'value' }) as any);
      expect(store.getState().workflowParameters.definitions.threshold.value).toBe('100');
      expect(store.getState().workflowParameters.definitions.threshold.description).toBe('New desc');
      expect(store.getState().compare.workflowParameters.threshold.status).toBe('modified');

      // Revert the full parameter — should become unchanged
      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'threshold' }) as any);
      expect(store.getState().workflowParameters.definitions.threshold.description).toBe('Old desc');
      expect(store.getState().compare.workflowParameters.threshold.status).toBe('unchanged');
    });

    it('reverts an added parameter by removing it from the draft', async () => {
      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.workflowParameters.newParam.status).toBe('added');

      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'newParam' }) as any);
      expect(store.getState().workflowParameters.definitions.newParam).toBeUndefined();
      expect(store.getState().compare.workflowParameters.newParam).toBeUndefined();
    });

    it('reverts a removed parameter by restoring it into the draft and saves an undo snapshot', async () => {
      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.workflowParameters.legacyParam.status).toBe('removed');
      expect(store.getState().undoRedo.past).toHaveLength(0);

      await store.dispatch(revertCompareWorkflowParameter({ parameterId: '__compare_removed__:legacyParam' }) as any);
      expect(store.getState().workflowParameters.definitions.legacyParam.value).toBe('v1');
      expect(store.getState().compare.workflowParameters.legacyParam.status).toBe('unchanged');
      expect(store.getState().undoRedo.past).toHaveLength(1);
      expect(store.getState().undoRedo.past[0].compareRemovedMembership?.workflowParameterNames).toContain('legacyParam');

      await store.dispatch(onUndoClick() as any);
      expect(store.getState().compare.workflowParameters.legacyParam.status).toBe('removed');
      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      expect(serialized.parameters?.legacyParam).toBeUndefined();
    });

    it('revalidates when reverting a single field leaves an invalid type/value combination', async () => {
      const invalidDraft: Workflow = {
        ...draftWorkflow,
        parameters: {
          env: { type: 'String', value: 'not-a-number' },
        },
      };
      const intProd: Workflow = {
        ...prodWorkflow,
        parameters: {
          env: { type: 'Int', value: 42 },
        },
      };
      const store = buildTestStore(invalidDraft, intProd);
      // Revert only the type back to Int while value stays 'not-a-number'
      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'env', field: 'type' }) as any);
      expect(store.getState().workflowParameters.definitions.env.type).toBe('Int');
      expect(store.getState().workflowParameters.validationErrors.env?.value).toBeDefined();
    });
  });

  describe('revertCompareNode and revertCompareRunAfter', () => {
    const prodWorkflow: Workflow = {
      kind: 'Stateful',
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: {
          Step_A: { type: 'Compose', inputs: 'prod-a', runAfter: {} },
          Step_Legacy: { type: 'Compose', inputs: 'legacy', runAfter: { Step_A: ['Succeeded'] } },
          Step_End: { type: 'Compose', inputs: 'end', runAfter: { Step_Legacy: ['Succeeded'] } },
        },
      },
    };

    const draftWorkflow: Workflow = {
      kind: 'Stateful',
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: {
          Step_A: { type: 'Compose', inputs: 'draft-a', runAfter: {} },
          Step_New: { type: 'Compose', inputs: 'new', runAfter: { Step_A: ['Succeeded'] } },
          Step_End: { type: 'Compose', inputs: 'end', runAfter: { Step_A: ['Succeeded', 'Failed'] } },
        },
      },
    };

    it('restores a removed node into the draft, rewires downstream runAfter, and saves a reversible undo snapshot', async () => {
      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.nodes.Step_Legacy.status).toBe('removed');

      await store.dispatch(revertCompareNode({ nodeId: 'Step_Legacy' }) as any);

      expect(store.getState().compare.nodes.Step_Legacy.status).toBe('unchanged');
      expect((store.getState().workflow.operations.Step_End as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_Legacy: ['Succeeded'],
      });
      expect(store.getState().compare.revertVersion).toBeGreaterThan(0);
      expect(store.getState().undoRedo.past).toHaveLength(1);
      expect(store.getState().undoRedo.past[0].compareRemovedMembership?.nodeIds).toContain('Step_Legacy');

      await store.dispatch(onUndoClick() as any);
      expect(store.getState().compare.nodes.Step_Legacy.status).toBe('removed');
      expect((store.getState().workflow.operations.Step_End as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_A: ['Succeeded', 'Failed'],
      });
    });

    it('reverts a modified node runAfter back to live baseline predecessors and saves an undo snapshot', async () => {
      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.nodes.Step_End.status).toBe('modified');
      expect(store.getState().undoRedo.past).toHaveLength(0);

      // Because Step_Legacy is still removed, resolving baseline runAfter walks up to Step_A: ['Succeeded']
      await store.dispatch(revertCompareRunAfter({ nodeId: 'Step_End' }) as any);
      expect((store.getState().workflow.operations.Step_End as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_A: ['Succeeded'],
      });
      expect(store.getState().compare.revertVersion).toBeGreaterThan(0);
      expect(store.getState().undoRedo.past).toHaveLength(1);
    });

    it('discards stale in-flight recomputeCompareDiff results if compare view exits mid-flight', async () => {
      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.isCompareView).toBe(true);

      const inFlight = store.dispatch(recomputeCompareDiff() as any);
      // Exit compare view before serializeWorkflow resolves
      store.dispatch(clearCompareState());
      await inFlight;

      expect(store.getState().compare.isCompareView).toBe(false);
      expect(store.getState().compare.nodes).toEqual({});
    });
  });

  describe('editing a previously unchanged node in compare mode', () => {
    const composeManifest = {
      properties: {
        iconUri: '',
        brandColor: '#8c6cff',
        description: 'Compose',
        inputs: {
          type: 'object',
          properties: {
            inputs: {
              type: 'any',
              title: 'Inputs',
            },
          },
        },
        inputsLocation: ['inputs'],
        outputs: { type: 'object', properties: {} },
        settings: {
          trackedProperties: {},
        },
      },
    };

    const baseWorkflow: Workflow = {
      kind: 'Stateful',
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: {
          Step_Unchanged: { type: 'Compose', inputs: 'original-value', runAfter: {} },
        },
      },
    };

    const initStoreForUnchangedCompose = () => {
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'compose',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn().mockResolvedValue({
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'compose',
        }),
        getOperationManifest: vi.fn().mockResolvedValue(composeManifest),
        getOperation: vi.fn(),
        isAliasingSupported: () => false,
      } as any);

      const store = buildTestStore(baseWorkflow, baseWorkflow);
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'Step_Unchanged',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        info: { isDynamic: false },
                        label: 'Inputs',
                        parameterKey: 'inputs.$',
                        parameterName: '$',
                        required: true,
                        type: 'any',
                        value: [{ id: 'seg-orig', type: ValueSegmentType.LITERAL, value: 'original-value' }],
                      },
                    ],
                  },
                },
              },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {
                trackedProperties: { isSupported: true, value: undefined },
              },
            },
          ],
          clearDescriptions: false,
        })
      );
      return store;
    };

    it('updates status to modified, lazily hydrates missing baseline metadata, and reverts back to unchanged on parameter edit', async () => {
      const store = initStoreForUnchangedCompose();
      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('unchanged');
      expect(store.getState().compare.beforeInputParameters.Step_Unchanged).toBeUndefined();
      expect(store.getState().compare.beforeSettings.Step_Unchanged).toBeUndefined();

      // Edit the previously unchanged node's input parameter (without setting isUserAction)
      store.dispatch(
        updateNodeParameters({
          nodeId: 'Step_Unchanged',
          parameters: [
            {
              groupId: 'default',
              parameterId: 'inputs',
              propertiesToUpdate: {
                value: [{ id: 'seg-edited', type: ValueSegmentType.LITERAL, value: 'edited-value' }],
              },
            },
          ],
        })
      );

      await store.dispatch(recomputeCompareDiff() as any);

      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('modified');
      expect(store.getState().compare.summary.modified).toBe(1);
      expect(store.getState().compare.summary.unchanged).toBe(1);
      expect(store.getState().compare.beforeInputParameters.Step_Unchanged).toBeDefined();
      expect(store.getState().compare.beforeSettings.Step_Unchanged).toBeDefined();

      // Reverting the edited node returns it to unchanged
      await store.dispatch(revertCompareNode({ nodeId: 'Step_Unchanged' }) as any);
      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('unchanged');
      expect(store.getState().compare.summary.modified).toBe(0);
    });

    it('updates status to modified and hydrates baseline settings when editing settings on an unchanged node', async () => {
      const store = initStoreForUnchangedCompose();
      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('unchanged');

      store.dispatch(
        updateNodeSettings({
          id: 'Step_Unchanged',
          settings: {
            trackedProperties: {
              isSupported: true,
              value: { orderId: '123' },
            },
          },
          ignoreDirty: true,
        })
      );

      await store.dispatch(recomputeCompareDiff() as any);

      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('modified');
      expect(store.getState().compare.beforeSettings.Step_Unchanged).toBeDefined();
    });

    it('ignores revertCompareNode while a history transaction is active', async () => {
      const store = initStoreForUnchangedCompose();
      store.dispatch(
        updateNodeParameters({
          nodeId: 'Step_Unchanged',
          parameters: [
            {
              groupId: 'default',
              parameterId: 'inputs',
              propertiesToUpdate: {
                value: [{ id: 'seg-edited', type: ValueSegmentType.LITERAL, value: 'edited-during-tx' }],
              },
            },
          ],
        })
      );
      await store.dispatch(recomputeCompareDiff() as any);
      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('modified');

      store.dispatch(beginHistoryTransaction());
      await store.dispatch(revertCompareNode({ nodeId: 'Step_Unchanged' }) as any);
      // Should be a no-op while history transaction is active
      expect(store.getState().compare.nodes.Step_Unchanged.status).toBe('modified');
      store.dispatch(endHistoryTransaction());
    });

    it('reconciles non-colliding idReplacements back to the stable Redux store ID during recomputeCompareDiff', async () => {
      const addedDraft: Workflow = {
        ...baseWorkflow,
        definition: {
          ...baseWorkflow.definition,
          actions: {
            ...baseWorkflow.definition.actions,
            Step_Added: { type: 'Compose', inputs: 'fresh', runAfter: { Step_Unchanged: ['Succeeded'] } },
          },
        },
      };
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'compose',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn().mockResolvedValue({
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'compose',
        }),
        getOperationManifest: vi.fn().mockResolvedValue(composeManifest),
        getOperation: vi.fn(),
        isAliasingSupported: () => false,
      } as any);

      const store = buildTestStore(addedDraft, baseWorkflow);
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'Step_Unchanged',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_Added',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
        })
      );
      store.dispatch(
        initializeOperationInfo([
          { id: 'Step_Unchanged', connectorId: 'connectionProviders/dataOperationNew', operationId: 'compose' },
          { id: 'Step_Added', connectorId: 'connectionProviders/dataOperationNew', operationId: 'compose' },
        ])
      );
      // Rename the added action in-place (Redux id remains Step_Added, serialized name becomes Step_Added_Renamed)
      store.dispatch({ type: 'workflow/replaceId', payload: { originalId: 'Step_Added', newId: 'Step_Added_Renamed' } });
      await store.dispatch(recomputeCompareDiff() as any);

      expect(store.getState().compare.nodes.Step_Added?.status).toBe('added');
    });
  });

  describe('sibling runAfter scoping and cycle prevention (#3)', () => {
    it('restricts live siblings to the target container and drops cross-scope or cycle-forming predecessors', () => {
      const rootState = {
        workflow: {
          operations: {
            manual: { type: 'Request' },
            A: { type: 'Compose', runAfter: { B: ['Succeeded'] } },
            B: { type: 'Compose', runAfter: {} },
            MyScope: { type: 'Scope', runAfter: {} },
            InsideScope: { type: 'Compose', runAfter: {} },
          },
          nodesMetadata: {
            manual: { graphId: 'root', isRoot: true, isTrigger: true },
            A: { graphId: 'root' },
            B: { graphId: 'root' },
            MyScope: { graphId: 'root' },
            InsideScope: { graphId: 'MyScope' },
          },
        },
      } as any;

      const rootSiblings = getLiveSiblingIdsInContainer(rootState, 'B', new Set());
      expect(rootSiblings.has('A')).toBe(true);
      expect(rootSiblings.has('B')).toBe(false);
      expect(rootSiblings.has('manual')).toBe(false);
      expect(rootSiblings.has('InsideScope')).toBe(false);

      // Draft has A running after B; reverting B to run after A would create a cycle A -> B -> A
      const operations = rootState.workflow.operations;
      expect(wouldCreateRunAfterCycle('B', 'A', operations)).toBe(true);
      expect(wouldCreateRunAfterCycle('A', 'B', operations)).toBe(false);

      const filtered = filterAcyclicRunAfter('B', { A: ['Succeeded'], InsideScope: ['Succeeded'] }, operations, rootSiblings);
      expect(filtered).toEqual({});
    });

    it('scrubs cross-scope runAfter on restored descendants when reviving a removed scope (#2)', async () => {
      const prodWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            OldScope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
                Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'] } },
              },
            },
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.nodes.OldScope.status).toBe('removed');
      expect(store.getState().compare.nodes.Step_B.status).toBe('removed');
      expect(store.getState().compare.nodes.Step_A.status).toBe('modified');
      expect((store.getState().workflow.operations.Step_B as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_A: ['Succeeded'],
      });

      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'scope',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn(),
        getOperationManifest: vi.fn().mockResolvedValue({
          properties: {
            allowChildOperations: true,
            childOperationsLocation: ['actions'],
            inputs: {},
            outputs: {},
            connector: {},
          },
        }),
        getOperation: vi.fn(),
      } as any);

      await store.dispatch(revertCompareNode({ nodeId: 'OldScope' }) as any);

      expect(store.getState().compare.nodes.OldScope.status).not.toBe('removed');
      expect(store.getState().compare.nodes.Step_B.status).not.toBe('removed');
      // Step_A lives at root, not inside OldScope, so Step_B must not keep a cross-scope runAfter pointing to Step_A
      expect((store.getState().workflow.operations.Step_B as LogicAppsV2.ActionDefinition).runAfter ?? {}).toEqual({});
      const serialized = await serializeWorkflow(store.getState() as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      const restoredScope = serialized.definition.actions?.OldScope as LogicAppsV2.ScopeAction | undefined;
      expect(restoredScope?.actions?.Step_B?.runAfter ?? {}).toEqual({});
      expect(serialized.definition.actions?.Step_A).toBeDefined();
    });
  });

  describe('single-slot trigger replacement on revertCompareNode (#3)', () => {
    it('replaces the live draft trigger cleanly, rewires root edges without empty sources, and serializes the restored trigger', async () => {
      const prodWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Recurrence: { type: 'Recurrence', recurrence: { frequency: 'Minute', interval: 5 } } },
          actions: {
            Compose: { type: 'Compose', inputs: 'hello', runAfter: {} },
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Request: { type: 'Request', kind: 'Http' } },
          actions: {
            Compose: { type: 'Compose', inputs: 'hello', runAfter: {} },
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      expect(store.getState().compare.nodes.Recurrence.status).toBe('removed');
      expect(store.getState().compare.nodes.Request.status).toBe('added');

      // Seed a downstream action parameter using an unnamed @triggerBody() token and an explicit old-trigger token
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'Compose',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        parameterKey: 'inputs.$',
                        parameterName: 'inputs',
                        label: 'Inputs',
                        type: 'any',
                        required: true,
                        info: { dependencies: [] },
                        value: [
                          {
                            id: 'seg-trigger-body',
                            type: ValueSegmentType.TOKEN,
                            value: "triggerBody()?['id']",
                            token: {
                              key: 'outputs.$.body.id',
                              tokenType: TokenType.OUTPUTS,
                              name: 'id',
                              title: 'id',
                              brandColor: '#000',
                              value: "triggerBody()?['id']",
                            },
                          },
                          {
                            id: 'seg-old-trigger-named',
                            type: ValueSegmentType.TOKEN,
                            value: "outputs('Request')",
                            token: {
                              key: 'outputs.$',
                              tokenType: TokenType.OUTPUTS,
                              actionName: 'Request',
                              name: 'outputs',
                              title: 'outputs',
                              brandColor: '#000',
                              value: "outputs('Request')",
                            },
                          },
                        ],
                      } as any,
                    ],
                  },
                },
              },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
            },
          ],
        })
      );

      await store.dispatch(revertCompareNode({ nodeId: 'Recurrence' }) as any);

      const state = store.getState();
      expect(state.workflow.operations.Request).toBeUndefined();
      expect(state.workflow.operations.Recurrence).toBeDefined();
      expect(state.compare.nodes.Recurrence.status).toBe('unchanged');

      // Unnamed trigger-relative token (@triggerBody()) must be preserved while explicit old-trigger token is removed (#1)
      const composeSegments = state.operations.inputParameters.Compose.parameterGroups.default.parameters[0].value;
      expect(composeSegments.map((s) => s.id)).toEqual(['seg-trigger-body']);

      const rootEdges = state.workflow.graph?.edges ?? [];
      expect(rootEdges.some((e) => e.source === '')).toBe(false);
      expect(rootEdges.some((e) => e.source === 'Recurrence' && e.target === 'Compose')).toBe(true);

      const serialized = await serializeWorkflow(state as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect(Object.keys(serialized.definition.triggers ?? {})).toEqual(['Recurrence']);
      expect(Object.keys(serialized.definition.actions ?? {})).toEqual(['Compose']);
    });

    it('remaps explicit trigger runAfter references on real A2A Agent actions onto the restored A2A trigger (#3)', async () => {
      const prodWorkflow: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Prod: { type: 'Request', kind: 'Agent' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Chat_Prod: ['Succeeded'] } } as any,
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Draft: { type: 'Request', kind: 'Agent' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Chat_Draft: ['Succeeded'] } } as any,
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      await store.dispatch(revertCompareNode({ nodeId: 'Chat_Prod' }) as any);

      const state = store.getState();
      expect(state.workflow.workflowKind).toBe(WorkflowKind.AGENT);
      const agentOp = state.workflow.operations.Agent_1 as LogicAppsV2.ActionDefinition;
      expect(agentOp.runAfter).toEqual({ Chat_Prod: ['Succeeded'] });

      const serialized = await serializeWorkflow(state as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect(Object.keys(serialized.definition.triggers ?? {})).toEqual(['Chat_Prod']);
      expect((serialized.definition.actions?.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Chat_Prod: ['Succeeded'],
      });
    });

    it('transitions Stateful -> A2A when restoring an A2A trigger and adds trigger runAfter to root Agent actions', async () => {
      const prodWorkflow: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Chat_Trigger: ['Succeeded'] } } as any,
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: WorkflowKind.STATEFUL,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      await store.dispatch(revertCompareNode({ nodeId: 'Chat_Trigger' }) as any);

      const state = store.getState();
      expect(state.workflow.workflowKind).toBe(WorkflowKind.AGENT);
      expect(state.modal.kindChangeDialogType).toBeUndefined();
      expect((state.workflow.operations.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Chat_Trigger: [RUN_AFTER_STATUS.SUCCEEDED],
      });

      const serialized = await serializeWorkflow(state as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect(Object.keys(serialized.definition.triggers ?? {})).toEqual(['Chat_Trigger']);
      expect((serialized.definition.actions?.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Chat_Trigger: [RUN_AFTER_STATUS.SUCCEEDED],
      });
    });

    it('transitions A2A -> Stateful when restoring a non-A2A trigger and clears trigger runAfter from root Agent actions', async () => {
      const prodWorkflow: Workflow = {
        kind: WorkflowKind.STATEFUL,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Chat_Trigger: ['Succeeded'] } } as any,
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      await store.dispatch(revertCompareNode({ nodeId: 'Http_Trigger' }) as any);

      const state = store.getState();
      expect(state.workflow.workflowKind).toBe(WorkflowKind.STATEFUL);
      expect(state.modal.kindChangeDialogType).toBeUndefined();
      expect((state.workflow.operations.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({});
      expect(state.workflow.graph?.edges?.some((e) => e.source === 'Http_Trigger' && e.target === 'Agent_1')).toBe(true);

      const serialized = await serializeWorkflow(state as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect(Object.keys(serialized.definition.triggers ?? {})).toEqual(['Http_Trigger']);
      expect((serialized.definition.actions?.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({});
    });

    it('always sets WorkflowKind.STATEFUL on A2A -> non-A2A trigger revert even when prod baseline is Stateless', async () => {
      const prodWorkflow: Workflow = {
        kind: WorkflowKind.STATELESS,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
          actions: {
            Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Chat_Trigger: ['Succeeded'] } } as any,
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      await store.dispatch(revertCompareNode({ nodeId: 'Http_Trigger' }) as any);

      const state = store.getState();
      expect(state.workflow.workflowKind).toBe(WorkflowKind.STATEFUL);
      expect(state.modal.kindChangeDialogType).toBeUndefined();
      expect((state.workflow.operations.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({});

      const serialized = await serializeWorkflow(state as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect(serialized.kind).toBe(WorkflowKind.STATEFUL);
      expect(Object.keys(serialized.definition.triggers ?? {})).toEqual(['Http_Trigger']);
      expect((serialized.definition.actions?.Agent_1 as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({});
    });

    it('blocks incompatible trigger kind transitions and opens kindChangeDialog without mutating the workflow', async () => {
      // 1. Stateless -> A2A ('fromStateless')
      const statelessStore = buildTestStore(
        {
          kind: WorkflowKind.STATELESS,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
            actions: {},
          },
        },
        {
          kind: WorkflowKind.AGENT,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
            actions: {},
          },
        }
      );
      await statelessStore.dispatch(revertCompareNode({ nodeId: 'Chat_Trigger' }) as any);
      expect(statelessStore.getState().modal.kindChangeDialogType).toBe('fromStateless');
      expect(statelessStore.getState().workflow.operations.Http_Trigger).toBeDefined();
      expect(statelessStore.getState().compare.nodes.Chat_Trigger.status).toBe('removed');

      // 2. A2A with live handoffs -> Stateful ('toStateful')
      const handoffStore = buildTestStore(
        {
          kind: WorkflowKind.AGENT,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
            actions: {
              Agent_1: {
                type: 'Agent',
                inputs: {},
                tools: {
                  Handoff_Tool: {
                    description: 'handoff to agent 2',
                    actions: {
                      Handoff_Action: {
                        type: 'AgentHandoff',
                        inputs: { name: 'Agent_2' },
                      },
                    },
                  },
                },
                runAfter: { Chat_Trigger: ['Succeeded'] },
              } as any,
              Agent_2: {
                type: 'Agent',
                inputs: {},
                tools: {},
                runAfter: {},
              } as any,
            },
          },
        },
        {
          kind: WorkflowKind.STATEFUL,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
            actions: {
              Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
              Agent_2: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
            },
          },
        }
      );
      await handoffStore.dispatch(revertCompareNode({ nodeId: 'Http_Trigger' }) as any);
      expect(handoffStore.getState().modal.kindChangeDialogType).toBe('toStateful');
      expect(handoffStore.getState().workflow.operations.Chat_Trigger).toBeDefined();
      expect(handoffStore.getState().compare.nodes.Http_Trigger.status).toBe('removed');

      // 3. Stateful with live action running after an Agent -> A2A ('toA2A')
      const afterAgentStore = buildTestStore(
        {
          kind: WorkflowKind.STATEFUL,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
            actions: {
              Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
              After_Agent: { type: 'Compose', inputs: 'post', runAfter: { Agent_1: ['Succeeded'] } },
            },
          },
        },
        {
          kind: WorkflowKind.AGENT,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
            actions: {
              Agent_1: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Chat_Trigger: ['Succeeded'] } } as any,
            },
          },
        }
      );
      await afterAgentStore.dispatch(revertCompareNode({ nodeId: 'Chat_Trigger' }) as any);
      expect(afterAgentStore.getState().modal.kindChangeDialogType).toBe('toA2A');
      expect(afterAgentStore.getState().workflow.operations.Http_Trigger).toBeDefined();
      expect(afterAgentStore.getState().compare.nodes.Chat_Trigger.status).toBe('removed');
    });
  });

  describe('staticResults omission when empty in compare mode (#7)', () => {
    it('omits definition.staticResults when the only static result belonged to a removed action', async () => {
      const prodWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            RemovedAction: {
              type: 'Compose',
              inputs: 'old',
              runAfter: {},
              runtimeConfiguration: { staticResult: { name: 'RemovedAction0', staticResultOptions: 'Enabled' } },
            },
          },
          staticResults: {
            RemovedAction0: { status: 'Succeeded', outputs: { value: 'mock' } },
          },
        },
      };

      const draftWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            LiveAction: { type: 'Compose', inputs: 'new', runAfter: {} },
          },
          // Simulate originalDefinition carrying over a stale staticResults object
          staticResults: {
            RemovedAction0: { status: 'Succeeded', outputs: { value: 'mock' } },
          },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);
      const serialized = await serializeWorkflow(store.getState() as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });

      expect(serialized.definition.staticResults).toBeUndefined();
      expect('staticResults' in serialized.definition).toBe(false);
    });
  });

  describe('Copilot review regression fixes', () => {
    it('retries recomputeCompareDiff from fresh state when a draft slice changes during serialization', async () => {
      const prod: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'prod', runAfter: {} },
          },
        },
        notes: {
          'note-1': { content: 'prod-note', color: '#fff', metadata: { position: { x: 0, y: 0 }, width: 200, height: 100 } },
        },
      };
      const draft: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'prod', runAfter: {} },
          },
        },
        notes: {
          'note-1': { content: 'prod-note', color: '#fff', metadata: { position: { x: 0, y: 0 }, width: 200, height: 100 } },
        },
      };

      const store = buildTestStore(draft, prod);
      const firstRun = store.dispatch(recomputeCompareDiff() as any);
      // Mutate a draft slice synchronously while serializeWorkflow is still pending
      store.dispatch(updateNote({ id: 'note-1', note: { content: 'edited-in-flight' } }));
      await firstRun;
      // Allow the retried recompute dispatched from the stale-check branch to settle
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(store.getState().notes.notes['note-1']?.content).toBe('edited-in-flight');
      expect(store.getState().compare.notes['note-1']?.status).toBe('modified');
    });

    it('keeps a manually deleted baseline note visible as a Removed ghost without marking notes dirty or serializing it', async () => {
      const baselineNote = {
        content: 'Important prod note',
        color: '#fff',
        metadata: { position: { x: 10, y: 20 }, width: 200, height: 100 },
      };
      const prod: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} },
          },
        },
        notes: { 'prod-note': baselineNote },
      };
      const draft: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} },
          },
        },
        notes: { 'prod-note': baselineNote },
      };

      const store = buildTestStore(draft, prod);
      store.dispatch(deleteNote('prod-note'));
      expect(store.getState().notes.notes['prod-note']).toBeUndefined();

      await store.dispatch(recomputeCompareDiff() as any);

      expect(store.getState().compare.notes['prod-note']?.status).toBe('removed');
      expect(store.getState().notes.notes['prod-note']).toEqual(baselineNote);

      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      expect(serialized.notes?.['prod-note']).toBeUndefined();
    });

    it('preserves live root trigger runAfter for root-level A2A Agent actions in getLiveSiblingIdsInContainer and revertCompareRunAfter', async () => {
      const prod: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
          actions: {
            My_Agent: { type: 'Agent', inputs: {}, runAfter: { Chat_Trigger: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };
      const draft: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { Chat_Trigger: { type: 'Request', kind: 'Agent' } },
          actions: {
            My_Agent: { type: 'Agent', inputs: {}, runAfter: {} },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      const liveSiblings = getLiveSiblingIdsInContainer(store.getState() as any, 'My_Agent', new Set());
      expect(liveSiblings.has('Chat_Trigger')).toBe(true);

      await store.dispatch(revertCompareRunAfter({ nodeId: 'My_Agent' }) as any);

      const agentOp = store.getState().workflow.operations.My_Agent as LogicAppsV2.ActionDefinition;
      expect(agentOp.runAfter).toEqual({ Chat_Trigger: [RUN_AFTER_STATUS.SUCCEEDED] });
    });

    it('revives removed ancestor scopes when reverting a removed nested child action', async () => {
      const prod: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Removed_Scope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Child_One: { type: 'Compose', inputs: 'one', runAfter: {} },
                Child_Two: { type: 'Compose', inputs: 'two', runAfter: { Child_One: [RUN_AFTER_STATUS.SUCCEEDED] } },
              },
            },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {},
        },
      };

      const store = buildTestStore(draft, prod);
      expect(store.getState().compare.nodes.Removed_Scope?.status).toBe('removed');
      expect(store.getState().compare.nodes.Child_One?.status).toBe('removed');

      await store.dispatch(revertCompareNode({ nodeId: 'Child_One' }) as any);

      expect(store.getState().compare.nodes.Removed_Scope?.status).not.toBe('removed');
      expect(store.getState().compare.nodes.Child_One?.status).not.toBe('removed');
      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      const restoredScope = serialized.definition.actions?.Removed_Scope as LogicAppsV2.ScopeAction | undefined;
      expect(restoredScope).toBeDefined();
      expect(restoredScope?.actions?.Child_One).toBeDefined();
    });
  });

  describe('generation-scoped graph metadata readiness (#4)', () => {
    it('reports not ready and discards in-flight recomputeCompareDiff after invalidateGraphLoadGeneration even with the same baseline', async () => {
      const prodWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: { Step_A: { type: 'Compose', inputs: 'a', runAfter: {} } },
        },
      };
      const draftWorkflow: Workflow = {
        kind: 'Stateful',
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: { Step_A: { type: 'Compose', inputs: 'changed', runAfter: {} } },
        },
      };

      const store = buildTestStore(draftWorkflow, prodWorkflow);

      // Before any generation invalidation, initialized operations are ready
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      const genBefore = getActiveGraphLoadGeneration();

      // Mutate Step_A back to baseline in operations, start recomputeCompareDiff, and invalidate generation mid-flight
      store.dispatch(
        replaceOperationDefinition({
          nodeId: 'Step_A',
          operationDefinition: { type: 'Compose', inputs: 'a', runAfter: {} },
        })
      );
      const recomputePromise = store.dispatch(recomputeCompareDiff() as any);
      invalidateGraphLoadGeneration();
      expect(getActiveGraphLoadGeneration()).toBe(genBefore + 1);
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

      await recomputePromise;
      // Stale in-flight recompute must be discarded — Step_A remains 'modified' instead of being overwritten to 'unchanged'
      expect(store.getState().compare.nodes.Step_A.status).toBe('modified');
    });
  });

  describe('staticResults filtering by referenced names (#6)', () => {
    it('collects only staticResult names referenced by live actions across nested scopes', () => {
      const actions: Record<string, any> = {
        LiveStep: {
          type: 'Compose',
          inputs: 'ok',
          runtimeConfiguration: { staticResult: { name: 'CustomStaticResultKey0', staticResultOptions: 'Enabled' } },
        },
        MyIf: {
          type: 'If',
          actions: {
            NestedStep: {
              type: 'Compose',
              runtimeConfiguration: { staticResult: { name: 'NestedStaticKey0', staticResultOptions: 'Enabled' } },
            },
          },
        },
      };

      const referenced = collectReferencedStaticResultNames(actions);
      expect(referenced.has('CustomStaticResultKey0')).toBe(true);
      expect(referenced.has('NestedStaticKey0')).toBe(true);
      expect(referenced.has('RemovedStepStaticKey0')).toBe(false);
    });
  });

  describe('operation metadata readiness guard (#8)', () => {
    it('returns false when any live non-removed node lacks operationInfo and has no critical error', () => {
      const partialState = {
        workflow: {
          operations: {
            LiveA: { type: 'Compose' },
            RemovedB: { type: 'Compose' },
          },
          nodesMetadata: {
            LiveA: { graphId: 'root' },
            RemovedB: { graphId: 'root' },
          },
        },
        compare: {
          isCompareView: true,
          nodes: {
            LiveA: { status: 'unchanged' },
            RemovedB: { status: 'removed' },
          },
        },
        operations: {
          operationInfo: {},
          inputParameters: {},
          errors: {},
        },
      } as any;

      expect(areLiveOperationsInitialized(partialState)).toBe(false);

      partialState.operations.operationInfo.LiveA = { connectorId: 'c', operationId: 'o' };
      expect(areLiveOperationsInitialized(partialState)).toBe(false);

      partialState.operations.inputParameters.LiveA = { parameterGroups: {} };
      expect(areLiveOperationsInitialized(partialState)).toBe(true);
    });
  });

  describe('compare-mode connection and run-after guards', () => {
    it('allows reconnecting two live nodes when only a removed comparison edge exists between them', () => {
      const edges = [{ source: 'Branch_A', target: 'Join' }];
      const compareNodes = {
        Branch_A: { status: 'unchanged' },
        Join: { status: 'modified' },
        RemovedGhost: { status: 'removed' },
      };
      const removedCompareEdges = {
        'Branch_A->Join': { status: 'removed' },
      };
      const liveCompareEdges = {
        'Branch_A->Join': { status: 'unchanged' },
      };

      expect(isValidDesignerConnection({ source: 'Branch_A', target: 'Join' }, edges, compareNodes, removedCompareEdges)).toBe(true);
      expect(isValidDesignerConnection({ source: 'Branch_A', target: 'Join' }, edges, compareNodes, liveCompareEdges)).toBe(false);
      expect(isValidDesignerConnection({ source: 'RemovedGhost', target: 'Join' }, [], compareNodes, {})).toBe(false);
      expect(isValidDesignerConnection({ source: 'Branch_A', target: 'RemovedGhost' }, [], compareNodes, {})).toBe(false);
    });

    it('rejects addOperationRunAfter when either endpoint is a removed compare node', async () => {
      const dispatch = vi.fn();
      const getState = () =>
        ({
          compare: {
            isCompareView: true,
            nodes: {
              LiveAction: { status: 'unchanged' },
              RemovedGhost: { status: 'removed' },
            },
          },
        }) as any;

      await addOperationRunAfter({ parentOperationId: 'RemovedGhost', childOperationId: 'LiveAction' })(dispatch, getState, undefined);
      await addOperationRunAfter({ parentOperationId: 'LiveAction', childOperationId: 'RemovedGhost' })(dispatch, getState, undefined);

      // Only the thunk pending/fulfilled lifecycle actions should fire; addRunAfter must never be dispatched
      const dispatchedTypes = dispatch.mock.calls.map(([action]) => action?.type);
      expect(dispatchedTypes).not.toContain('workflow/addRunAfter');
    });
  });

  describe('revertCompareNote and compare error selectors', () => {
    const baseDef = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
      triggers: { manual: { type: 'Request', kind: 'Http' } },
      actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
    };

    const prodNote = {
      content: 'Baseline note',
      color: '#FFFBCC',
      metadata: { position: { x: 10, y: 20 }, width: 200, height: 100 },
    };
    const modifiedNote = {
      content: 'Edited note',
      color: '#CCE5FF',
      metadata: { position: { x: 40, y: 50 }, width: 220, height: 120 },
    };
    const removedNote = {
      content: 'Removed baseline note',
      color: '#FFE0E0',
      metadata: { position: { x: 80, y: 90 }, width: 180, height: 110 },
    };
    const addedNote = {
      content: 'Brand new draft note',
      color: '#E0FFE0',
      metadata: { position: { x: 120, y: 130 }, width: 190, height: 115 },
    };

    it('reverts added, modified, and removed notes with undo snapshots and accurate serialization', async () => {
      const store = buildTestStore(
        { definition: baseDef, notes: { noteMod: modifiedNote, noteAdded: addedNote } },
        { definition: baseDef, notes: { noteMod: prodNote, noteRemoved: removedNote } }
      );

      expect(store.getState().compare.notes.noteAdded?.status).toBe('added');
      expect(store.getState().compare.notes.noteMod?.status).toBe('modified');
      expect(store.getState().compare.notes.noteRemoved?.status).toBe('removed');

      // 1. Revert added note -> deleted from draft and undo snapshot saved
      await store.dispatch(revertCompareNote({ noteId: 'noteAdded' }) as any);
      expect(store.getState().notes.notes.noteAdded).toBeUndefined();
      expect(store.getState().compare.notes.noteAdded).toBeUndefined();
      expect(store.getState().undoRedo.past).toHaveLength(1);

      // 2. Revert modified note -> restored to baseline content/color/metadata
      await store.dispatch(revertCompareNote({ noteId: 'noteMod' }) as any);
      expect(store.getState().notes.notes.noteMod).toEqual(prodNote);
      expect(store.getState().compare.notes.noteMod?.status).toBe('unchanged');
      expect(store.getState().undoRedo.past).toHaveLength(2);

      // 3. Revert removed note -> restored into draft and included in serialized output
      await store.dispatch(revertCompareNote({ noteId: 'noteRemoved' }) as any);
      expect(store.getState().notes.notes.noteRemoved).toEqual(removedNote);
      expect(store.getState().compare.notes.noteRemoved?.status).toBe('unchanged');
      expect(store.getState().undoRedo.past).toHaveLength(3);
      expect(store.getState().undoRedo.past[2].compareRemovedMembership?.noteIds).toContain('noteRemoved');

      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      expect(serialized.notes).toEqual({ noteMod: prodNote, noteRemoved: removedNote });

      // Undo rolls back the removed-note restore
      await store.dispatch(onUndoClick() as any);
      expect(store.getState().compare.notes.noteRemoved?.status).toBe('removed');
    });

    it('excludes removed compare ghost nodes from selectAllConnectionErrors', () => {
      const state = {
        operations: {
          errors: {
            LiveNode: { [ErrorLevel.Connection]: { message: 'Missing connection' } },
            RemovedGhost: { [ErrorLevel.Connection]: { message: 'Stale prod connection error' } },
          },
        },
        compare: {
          isCompareView: true,
          nodes: {
            LiveNode: { status: 'modified' },
            RemovedGhost: { status: 'removed' },
          },
        },
      } as any;

      expect(selectAllConnectionErrors(state)).toEqual({ LiveNode: 'Missing connection' });
    });
  });

  describe('Round 2 compare correctness regressions', () => {
    const schemaHeader = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
    };

    it('clears stale workflow.idReplacements when initializeGraphState.fulfilled runs (#1)', () => {
      const def = {
        ...schemaHeader,
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
      };
      const store = buildTestStore({ definition: def }, { definition: def });
      store.dispatch(replaceId({ originalId: 'Step_A', newId: 'Step_A_Renamed' }));
      expect(store.getState().workflow.idReplacements.Step_A).toBe('Step_A_Renamed');

      const freshDeserialized = BJSDeserialize(def, null, false);
      store.dispatch(
        initializeGraphState.fulfilled({ deserializedWorkflow: freshDeserialized, originalDefinition: def } as any, 'req-reload', {} as any)
      );
      expect(store.getState().workflow.idReplacements).toEqual({});
    });

    it('reconciles workflow.graph.edges with merged compare display edges without bumping changeCount (#4)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      // Simulate user removing Step_A from Step_B.runAfter in draft
      store.dispatch(
        replaceOperationDefinition({
          nodeId: 'Step_B',
          operationDefinition: { type: 'Compose', inputs: 'b', runAfter: {} },
        })
      );
      const changeCountBefore = store.getState().workflow.changeCount;
      await store.dispatch(recomputeCompareDiff() as any);

      // Recompute must not bump changeCount (prevents CompareEditWatcher feedback loop)
      expect(store.getState().workflow.changeCount).toBe(changeCountBefore);
      // Compare diff records Step_A -> Step_B as removed AND workflow.graph.edges contains it for canvas rendering
      expect(store.getState().compare.edges['Step_A->Step_B']?.status).toBe('removed');
      expect(store.getState().workflow.graph?.edges?.some((e) => e.source === 'Step_A' && e.target === 'Step_B')).toBe(true);

      // Reverting Step_B runAfter restores Step_A -> Step_B as unchanged and drops manual -> Step_B added edge
      await store.dispatch(revertCompareRunAfter({ nodeId: 'Step_B' }) as any);
      expect(store.getState().compare.edges['Step_A->Step_B']?.status).toBe('unchanged');
      expect(store.getState().workflow.graph?.edges?.some((e) => e.source === 'Step_A' && e.target === 'Step_B')).toBe(true);
      expect(store.getState().workflow.graph?.edges?.some((e) => e.source === 'manual' && e.target === 'Step_B')).toBe(false);
    });

    it('reparents a moved modified node back to its live baseline scope on revert (#5)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Target: { type: 'Compose', inputs: 'baseline', runAfter: {} },
              },
            },
            Scope_B: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Sibling_B: { type: 'Compose', inputs: 'b', runAfter: {} },
              },
            },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: {
              type: 'Scope',
              runAfter: {},
              actions: {},
            },
            Scope_B: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Sibling_B: { type: 'Compose', inputs: 'b', runAfter: {} },
                Target: { type: 'Compose', inputs: 'edited', runAfter: { Sibling_B: [RUN_AFTER_STATUS.SUCCEEDED] } },
              },
            },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'scope',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn(),
        getOperationManifest: vi.fn().mockResolvedValue({
          properties: {
            allowChildOperations: true,
            childOperationsLocation: ['actions'],
            inputs: {},
            outputs: {},
            connector: {},
          },
        }),
        getOperation: vi.fn(),
      } as any);
      expect(store.getState().compare.nodes.Target?.status).toBe('modified');
      expect(store.getState().compare.nodes.Target?.movedFromParent).toBe('Scope_A');
      expect(store.getState().workflow.nodesMetadata.Target?.graphId).toBe('Scope_B');

      await store.dispatch(revertCompareNode({ nodeId: 'Target' }) as any);

      expect(store.getState().workflow.nodesMetadata.Target?.graphId).toBe('Scope_A');
      expect(store.getState().compare.nodes.Target?.status).toBe('unchanged');
      expect(store.getState().undoRedo.activeHistoryTransactions ?? 0).toBe(0);

      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      const scopeA = serialized.definition.actions?.Scope_A as LogicAppsV2.ScopeAction;
      const scopeB = serialized.definition.actions?.Scope_B as LogicAppsV2.ScopeAction;
      expect((scopeA.actions?.Target as any)?.inputs).toBe('baseline');
      expect(scopeB.actions?.Target).toBeUndefined();
    });

    it('revives a removed baseline scope before reparenting a moved modified node back into it (#5)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Removed_Scope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Moved_Action: { type: 'Compose', inputs: 'v1', runAfter: {} },
              },
            },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Moved_Action: { type: 'Compose', inputs: 'v2', runAfter: {} },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'scope',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn(),
        getOperationManifest: vi.fn().mockResolvedValue({
          properties: {
            allowChildOperations: true,
            childOperationsLocation: ['actions'],
            inputs: {},
            outputs: {},
            connector: {},
          },
        }),
        getOperation: vi.fn(),
      } as any);
      expect(store.getState().compare.nodes.Removed_Scope?.status).toBe('removed');
      expect(store.getState().compare.nodes.Moved_Action?.movedFromParent).toBe('Removed_Scope');
      expect(store.getState().workflow.nodesMetadata.Moved_Action?.graphId).toBe('root');

      await store.dispatch(revertCompareNode({ nodeId: 'Moved_Action' }) as any);

      expect(store.getState().compare.nodes.Removed_Scope?.status).not.toBe('removed');
      expect(store.getState().workflow.nodesMetadata.Moved_Action?.graphId).toBe('Removed_Scope');
      expect(store.getState().compare.nodes.Moved_Action?.status).toBe('unchanged');
      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      const scope = serialized.definition.actions?.Removed_Scope as LogicAppsV2.ScopeAction;
      expect((scope?.actions?.Moved_Action as any)?.inputs).toBe('v1');
      expect(serialized.definition.actions?.Moved_Action).toBeUndefined();
    });

    it('preserves allowedValues and metadata when reverting a whole workflow parameter (#6)', async () => {
      const def = {
        ...schemaHeader,
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
      };
      const prod: Workflow = {
        definition: def,
        parameters: {
          envParam: {
            type: 'String',
            value: 'prod',
            allowedValues: ['prod', 'stage'],
            metadata: { owner: 'platform' },
          } as any,
        },
      };
      const draft: Workflow = {
        definition: def,
        parameters: {
          envParam: {
            type: 'String',
            value: 'dev',
          } as any,
        },
      };

      const store = buildTestStore(draft, prod);
      expect(store.getState().compare.workflowParameters.envParam?.status).toBe('modified');

      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'envParam' }) as any);

      const revertedDef = Object.values(store.getState().workflowParameters.definitions).find((d) => d.name === 'envParam') as any;
      expect(revertedDef.value).toBe('prod');
      expect(revertedDef.allowedValues).toEqual(['prod', 'stage']);
      expect(revertedDef.metadata).toEqual({ owner: 'platform' });
      expect(store.getState().compare.workflowParameters.envParam?.status).toBe('unchanged');
    });

    it('wraps revertCompareNode in a history transaction and aborts cleanly if load generation changes mid-flight (#2)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: { Step_A: { type: 'Compose', inputs: 'v2', runAfter: {} } },
        },
      };

      const store = buildTestStore(draft, prod);
      const observedTxCounts: number[] = [];
      const unsubscribe = store.subscribe(() => {
        observedTxCounts.push(store.getState().undoRedo.activeHistoryTransactions ?? 0);
      });

      const revertPromise = store.dispatch(revertCompareNode({ nodeId: 'Step_A' }) as any);
      invalidateGraphLoadGeneration();
      await revertPromise;
      unsubscribe();

      expect(observedTxCounts.some((count) => count > 0)).toBe(true);
      expect(store.getState().undoRedo.activeHistoryTransactions ?? 0).toBe(0);
    });
  });

  describe('Round 3 compare fixes', () => {
    const schemaHeader = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
    };

    it('rewires deleted live actions using draft dependencies instead of removed compare ghosts (#1)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Start: { type: 'Compose', inputs: 'start', runAfter: {} },
            Removed_Mid: { type: 'Compose', inputs: 'gone', runAfter: { Start: ['Succeeded'] } },
            Middle: { type: 'Compose', inputs: 'mid', runAfter: { Removed_Mid: ['Succeeded'] } },
            End: { type: 'Compose', inputs: 'end', runAfter: { Middle: ['Succeeded'] } },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Start: { type: 'Compose', inputs: 'start', runAfter: {} },
            Middle: { type: 'Compose', inputs: 'mid', runAfter: { Start: ['Succeeded'] } },
            End: { type: 'Compose', inputs: 'end', runAfter: { Middle: ['Succeeded'] } },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      // Merged graph suppresses Start -> Middle bypass, so Middle's graph parent is Removed_Mid
      expect(store.getState().workflow.graph?.edges?.some((e) => e.source === 'Removed_Mid' && e.target === 'Middle')).toBe(true);

      await store.dispatch(deleteOperation({ nodeId: 'Middle', isTrigger: false }) as any);

      expect((store.getState().workflow.operations.End as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Start: ['Succeeded'],
      });
      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      expect((serialized.definition.actions?.End as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Start: ['Succeeded'],
      });
    });

    it('blocks deleting removed compare ghost operations, descendants, and removed workflow parameters (#2)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Removed_Scope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Removed_Child: { type: 'Compose', inputs: 'child', runAfter: {} },
              },
            },
            Live_Step: { type: 'Compose', inputs: 'live', runAfter: {} },
          },
        },
        parameters: {
          removedParam: { type: 'String', value: 'v1' },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Live_Step: { type: 'Compose', inputs: 'live', runAfter: {} },
          },
        },
        parameters: {},
      };

      const store = buildTestStore(draft, prod);
      await store.dispatch(deleteOperation({ nodeId: 'Removed_Scope', isTrigger: false }) as any);
      await store.dispatch(deleteOperation({ nodeId: 'Removed_Child', isTrigger: false }) as any);
      expect(store.getState().workflow.operations.Removed_Scope).toBeDefined();
      expect(store.getState().workflow.operations.Removed_Child).toBeDefined();

      const removedParamId = Object.entries(store.getState().workflowParameters.definitions).find(
        ([, def]) => def.name === 'removedParam'
      )?.[0];
      expect(removedParamId).toBeDefined();
      store.dispatch(deleteWorkflowParameter({ id: removedParamId! }) as any);
      expect(store.getState().workflowParameters.definitions[removedParamId!]).toBeDefined();
    });

    it('detects removed ancestors including structural subgraphs and blocks move/copy/paste/duplicate into them (#3)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Removed_If: {
              type: 'If',
              expression: { equals: [1, 1] },
              runAfter: {},
              actions: {
                True_Child: { type: 'Compose', inputs: 't', runAfter: {} },
              },
              else: {
                actions: {
                  False_Child: { type: 'Compose', inputs: 'f', runAfter: {} },
                },
              },
            },
            Live_Step: { type: 'Compose', inputs: 'live', runAfter: {} },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Live_Step: { type: 'Compose', inputs: 'live', runAfter: {} },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      const { compare, workflow } = store.getState();
      const elseSubgraphId = `${'Removed_If'}-#false`;
      expect(isNodeOrAncestorRemovedInCompare(compare, workflow.nodesMetadata, 'Removed_If')).toBe(true);
      expect(isNodeOrAncestorRemovedInCompare(compare, workflow.nodesMetadata, elseSubgraphId)).toBe(true);
      expect(isNodeOrAncestorRemovedInCompare(compare, workflow.nodesMetadata, 'False_Child')).toBe(true);
      expect(isNodeOrAncestorRemovedInCompare(compare, workflow.nodesMetadata, 'Live_Step')).toBe(false);

      // Moving a live step into the removed If's else subgraph is a no-op
      store.dispatch(
        moveOperation({
          nodeId: 'Live_Step',
          oldGraphId: 'root',
          newGraphId: elseSubgraphId,
          relationshipIds: { graphId: elseSubgraphId, parentId: elseSubgraphId },
        }) as any
      );
      expect(store.getState().workflow.nodesMetadata.Live_Step?.graphId).toBe('root');

      // Copying a removed node and pasting into a removed container are no-ops
      await store.dispatch(copyOperation({ nodeId: 'False_Child' }) as any);
      await store.dispatch(
        pasteOperation({
          relationshipIds: { graphId: elseSubgraphId, parentId: elseSubgraphId },
          nodeId: 'Live_Step',
          isParallelBranch: false,
        }) as any
      );
      await store.dispatch(duplicateOperations({ nodeIds: ['False_Child'] }) as any);
      expect(Object.keys(store.getState().workflow.operations).sort()).toEqual(Object.keys(workflow.operations).sort());
    });

    it('wraps selected live actions in a Scope using draft dependencies without leaking removed ghosts into runAfter (#4)', () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Removed_Mid: { type: 'Compose', inputs: 'gone', runAfter: { Step_A: ['Succeeded'] } },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Removed_Mid: ['Succeeded'] } },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: { Step_B: ['Succeeded'] } },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'] } },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: { Step_B: ['Succeeded'] } },
          },
        },
      };

      const store = buildTestStore(draft, prod);
      store.dispatch(
        wrapNodesInScope({
          nodeIds: ['Step_A', 'Step_B'],
          scopeId: 'New_Scope',
          graphId: 'root',
          operation: { type: 'Scope', actions: {} },
          compareRemovedNodeIds: ['Removed_Mid'],
        })
      );

      const ops = store.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      expect(ops.New_Scope.runAfter ?? {}).toEqual({});
      expect(ops.Step_A.runAfter ?? {}).toEqual({});
      expect(ops.Step_B.runAfter).toEqual({ Step_A: ['Succeeded'] });
      expect(ops.Step_C.runAfter).toEqual({ New_Scope: ['Succeeded'] });
      expect(store.getState().workflow.nodesMetadata.Step_A?.graphId).toBe('New_Scope');
      expect(store.getState().workflow.nodesMetadata.Step_B?.graphId).toBe('New_Scope');
    });

    it('reverts UNTIL_DO actions and direct MCP_CLIENT agent tools (#5)', async () => {
      expect(isRevertibleCompareNode(SUBGRAPH_TYPES.UNTIL_DO)).toBe(true);
      expect(isRevertibleCompareNode(SUBGRAPH_TYPES.MCP_CLIENT)).toBe(true);
      expect(isRevertibleCompareNode(SUBGRAPH_TYPES.SWITCH_CASE)).toBe(false);

      // 1. UNTIL_DO revert
      const untilProd: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Until: {
              type: 'Until',
              expression: '@equals(1, 1)',
              limit: { count: 10, timeout: 'PT1H' },
              actions: { Inside: { type: 'Compose', inputs: 'v1', runAfter: {} } },
              runAfter: {},
            },
          },
        },
      };
      const untilDraft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Until: {
              type: 'Until',
              expression: '@equals(1, 2)',
              limit: { count: 20, timeout: 'PT1H' },
              actions: { Inside: { type: 'Compose', inputs: 'v1', runAfter: {} } },
              runAfter: {},
            },
          },
        },
      };

      const untilStore = buildTestStore(untilDraft, untilProd);
      expect(untilStore.getState().workflow.nodesMetadata.Until?.subgraphType).toBe(SUBGRAPH_TYPES.UNTIL_DO);
      expect(untilStore.getState().compare.nodes.Until?.status).toBe('modified');
      await untilStore.dispatch(revertCompareNode({ nodeId: 'Until' }) as any);
      expect((untilStore.getState().workflow.operations.Until as any).expression).toBe('@equals(1, 1)');
      expect((untilStore.getState().workflow.operations.Until as any).limit?.count).toBe(10);

      // 2. MCP_CLIENT direct tool lookup, added revert, and removed revival
      const mcpToolDef = {
        type: 'McpClientTool',
        description: 'MCP tool',
        inputs: { host: { connection: { referenceName: 'mcp' } }, parameters: {} },
      };
      const agentWithMcp: Workflow = {
        kind: WorkflowKind.STATEFUL,
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            My_Agent: {
              type: 'Agent',
              inputs: { parameters: { messages: [] } },
              tools: {
                My_Mcp_Tool: mcpToolDef,
              },
              runAfter: {},
            } as any,
          },
        },
      };
      const agentWithoutMcp: Workflow = {
        kind: WorkflowKind.STATEFUL,
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            My_Agent: {
              type: 'Agent',
              inputs: { parameters: { messages: [] } },
              tools: {},
              runAfter: {},
            } as any,
          },
        },
      };

      expect(findOperationInDefinition(agentWithMcp.definition, 'My_Mcp_Tool')?.operation).toEqual(mcpToolDef);

      // Enable Agent manifest serialization so serializeNestedOperations serializes subGraphLocation='tools' children
      const agentManifest = {
        properties: {
          allowChildOperations: true,
          subGraphDetails: {
            tools: { allowOperations: true, location: ['actions'] },
          },
          inputs: { type: 'object', properties: {} },
          inputsLocation: ['inputs'],
        },
      };
      InitOperationManifestService({
        isSupported: (type: string) => type === 'Agent',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn(),
        getOperationManifest: vi.fn().mockResolvedValue(agentManifest),
        getOperation: vi.fn(),
      } as any);

      // Reverting an added MCP_CLIENT tool removes it cleanly
      const addedMcpStore = buildTestStore(agentWithMcp, agentWithoutMcp);
      expect(addedMcpStore.getState().workflow.nodesMetadata.My_Mcp_Tool?.subgraphType).toBe(SUBGRAPH_TYPES.MCP_CLIENT);
      expect(addedMcpStore.getState().compare.nodes.My_Mcp_Tool?.status).toBe('added');
      await addedMcpStore.dispatch(revertCompareNode({ nodeId: 'My_Mcp_Tool' }) as any);
      expect(addedMcpStore.getState().workflow.operations.My_Mcp_Tool).toBeUndefined();

      // Reverting a removed MCP_CLIENT tool revives it without attaching runAfter
      const removedMcpStore = buildTestStore(agentWithoutMcp, agentWithMcp);
      expect(removedMcpStore.getState().compare.nodes.My_Mcp_Tool?.status).toBe('removed');
      await removedMcpStore.dispatch(revertCompareNode({ nodeId: 'My_Mcp_Tool' }) as any);
      expect(removedMcpStore.getState().compare.nodes.My_Mcp_Tool?.status).toBe('unchanged');
      expect('runAfter' in (removedMcpStore.getState().workflow.operations.My_Mcp_Tool as Record<string, unknown>)).toBe(false);
    });
  });

  describe('Round 4 compare fixes', () => {
    const schemaHeader = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
    };

    it('tags compare revert dispatches with historyTransaction metadata so concurrent edits are blocked and reload resets activeHistoryTransactions (#1)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'baseline', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'keep', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'edited', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'keep', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      const revertPromise = store.dispatch(revertCompareNode({ nodeId: 'Step_A' }) as any);

      // Concurrent unrelated edit dispatched while revertCompareNode is awaiting async work must be blocked
      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(1);
      await store.dispatch(deleteOperation({ nodeId: 'Step_B', isTrigger: false }) as any);

      await revertPromise;

      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(0);
      expect((store.getState().workflow.operations.Step_A as any)?.inputs).toBe('baseline');
      expect(store.getState().workflow.operations.Step_B).toBeDefined();
      expect(store.getState().compare.nodes.Step_A?.status).toBe('unchanged');

      // initializeGraphState/pending must also clear activeHistoryTransactions if a workflow reloads mid-transaction
      store.dispatch(beginHistoryTransaction());
      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(1);
      store.dispatch({ type: initializeGraphState.pending.type });
      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(0);
    });

    it('duplicating a live action or scope in Compare mode rewires draft children across removed ghosts and avoids cycles on reordered graphs (#2)', async () => {
      // Case A: Baseline Start -> Removed_Mid -> Next; Draft Start -> Next (hidden bypass edge)
      const bypassProd: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Start: { type: 'Compose', inputs: 'start', runAfter: {} },
            Removed_Mid: { type: 'Compose', inputs: 'gone', runAfter: { Start: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Next: { type: 'Compose', inputs: 'next', runAfter: { Removed_Mid: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };
      const bypassDraft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Start: { type: 'Compose', inputs: 'start', runAfter: {} },
            Next: { type: 'Compose', inputs: 'next', runAfter: { Start: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };

      const bypassStore = buildTestStore(bypassDraft, bypassProd);
      await bypassStore.dispatch(duplicateOperations({ nodeIds: ['Start'] }) as any);

      const bypassOps = bypassStore.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      const copyId = Object.keys(bypassOps).find((id) => id.startsWith('Start') && id !== 'Start');
      expect(copyId).toBeDefined();
      expect(bypassOps[copyId!]?.runAfter).toEqual({ Start: [RUN_AFTER_STATUS.SUCCEEDED] });
      expect(bypassOps.Next?.runAfter).toEqual({ [copyId!]: [RUN_AFTER_STATUS.SUCCEEDED] });
      expect(bypassOps.Removed_Mid?.runAfter).toEqual({ Start: [RUN_AFTER_STATUS.SUCCEEDED] });

      // Case B: Baseline Scope_A -> Removed_Mid -> Next; Draft Scope_A -> Next (scope duplicate via pasteScopeInWorkflow)
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'scope',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn(),
        getOperationManifest: vi.fn().mockResolvedValue({
          properties: {
            allowChildOperations: true,
            childOperationsLocation: ['actions'],
            inputs: {},
            outputs: {},
            connector: {},
          },
        }),
        getOperation: vi.fn(),
      } as any);
      const scopeProd: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: { type: 'Scope', runAfter: {}, actions: { Inner: { type: 'Compose', inputs: 'i', runAfter: {} } } },
            Removed_Mid: { type: 'Compose', inputs: 'gone', runAfter: { Scope_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Next: { type: 'Compose', inputs: 'next', runAfter: { Removed_Mid: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };
      const scopeDraft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: { type: 'Scope', runAfter: {}, actions: { Inner: { type: 'Compose', inputs: 'i', runAfter: {} } } },
            Next: { type: 'Compose', inputs: 'next', runAfter: { Scope_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };

      const scopeStore = buildTestStore(scopeDraft, scopeProd);
      await scopeStore.dispatch(duplicateOperations({ nodeIds: ['Scope_A'] }) as any);

      const scopeOps = scopeStore.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      const scopeCopyId = Object.keys(scopeOps).find((id) => id.startsWith('Scope_A') && id !== 'Scope_A');
      expect(scopeCopyId).toBeDefined();
      expect(scopeOps[scopeCopyId!]?.runAfter).toEqual({ Scope_A: [RUN_AFTER_STATUS.SUCCEEDED] });
      expect(scopeOps.Next?.runAfter).toEqual({ [scopeCopyId!]: [RUN_AFTER_STATUS.SUCCEEDED] });

      // Case C: Baseline A -> B -> C; Draft A -> C -> B (all live, no removed nodes; merged graph still has removed edge B -> C)
      const reorderedProd: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: { Step_B: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };
      const reorderedDraft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_C: [RUN_AFTER_STATUS.SUCCEEDED] } },
          },
        },
      };

      const reorderedStore = buildTestStore(reorderedDraft, reorderedProd);
      await reorderedStore.dispatch(duplicateOperations({ nodeIds: ['Step_B'] }) as any);

      const reorderedOps = reorderedStore.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      const stepBCopyId = Object.keys(reorderedOps).find((id) => id.startsWith('Step_B') && id !== 'Step_B');
      expect(stepBCopyId).toBeDefined();
      expect(reorderedOps[stepBCopyId!]?.runAfter).toEqual({ Step_B: [RUN_AFTER_STATUS.SUCCEEDED] });
      expect(reorderedOps.Step_C?.runAfter).toEqual({ Step_A: [RUN_AFTER_STATUS.SUCCEEDED] });
    });

    it('moves and reparents live nodes using draft runAfter topology without creating self-cycles from baseline-only edges (#3)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: { Step_B: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Target_Scope: { type: 'Scope', runAfter: {}, actions: {} },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: { Step_A: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_C: [RUN_AFTER_STATUS.SUCCEEDED] } },
            Target_Scope: { type: 'Scope', runAfter: {}, actions: {} },
          },
        },
      };

      // 1. moveOperation moving Step_B into Target_Scope must NOT wire Step_C.runAfter.Step_C
      const moveStore = buildTestStore(draft, prod);
      expect(moveStore.getState().workflow.graph?.edges?.some((e) => e.source === 'Step_B' && e.target === 'Step_C')).toBe(true);
      await moveStore.dispatch(
        moveOperation({
          nodeId: 'Step_B',
          oldGraphId: 'root',
          newGraphId: 'Target_Scope',
          relationshipIds: { graphId: 'Target_Scope', parentId: 'Target_Scope-#scope' },
        }) as any
      );

      const moveOps = moveStore.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      expect(moveStore.getState().workflow.nodesMetadata.Step_B?.graphId).toBe('Target_Scope');
      expect(moveOps.Step_C?.runAfter).toEqual({ Step_A: [RUN_AFTER_STATUS.SUCCEEDED] });
      expect(moveOps.Step_B?.runAfter).toBeUndefined();

      // 2. reparentCompareNode under the same reordered graph must NOT create a self-cycle on Step_C
      const reparentStore = buildTestStore(draft, prod);
      reparentStore.dispatch(reparentCompareNode({ nodeId: 'Step_B', targetGraphId: 'Target_Scope', compareRemovedNodeIds: [] }));
      const reparentOps = reparentStore.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      expect(reparentStore.getState().workflow.nodesMetadata.Step_B?.graphId).toBe('Target_Scope');
      expect(reparentOps.Step_C?.runAfter).toEqual({ Step_A: [RUN_AFTER_STATUS.SUCCEEDED] });
    });

    it('keeps a cleared baseline note marked modified and editable instead of locking it as removed (#4)', async () => {
      const baselineNote = {
        content: 'Baseline content',
        color: '#FFFBCC',
        metadata: { position: { x: 10, y: 20 }, width: 200, height: 100 },
      };
      const def = {
        ...schemaHeader,
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
      };
      const store = buildTestStore(
        { definition: def, notes: { note1: baselineNote } },
        { definition: def, notes: { note1: baselineNote } }
      );

      // Clearing the text of a baseline note while editing must mark it modified (not removed)
      store.dispatch(updateNote({ id: 'note1', note: { content: '' } }));
      await store.dispatch(recomputeCompareDiff() as any);

      expect(store.getState().compare.notes.note1?.status).toBe('modified');
      expect(store.getState().notes.notes.note1?.content).toBe('');

      // User can continue typing replacement text and later revert to baseline
      store.dispatch(updateNote({ id: 'note1', note: { content: 'Replacement content' } }));
      await store.dispatch(recomputeCompareDiff() as any);
      expect(store.getState().compare.notes.note1?.status).toBe('modified');
      expect(store.getState().notes.notes.note1?.content).toBe('Replacement content');

      await store.dispatch(revertCompareNote({ noteId: 'note1' }) as any);
      expect(store.getState().compare.notes.note1?.status).toBe('unchanged');
      expect(store.getState().notes.notes.note1?.content).toBe('Baseline content');

      // Explicit deletion still marks the baseline note as removed
      store.dispatch(deleteNote('note1'));
      await store.dispatch(recomputeCompareDiff() as any);
      expect(store.getState().compare.notes.note1?.status).toBe('removed');
    });
  });

  describe('Round 5 compare fixes', () => {
    const schemaHeader = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
    };

    it('restores a live workflow parameter when renamed away from a baseline name and then renamed back (#1)', async () => {
      const def = {
        ...schemaHeader,
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
      };
      const store = buildTestStore(
        { definition: def, parameters: { Env: { type: 'String', value: 'prod' } } },
        { definition: def, parameters: { Env: { type: 'String', value: 'prod' } } }
      );

      // Rename Env -> Region; diff marks Env removed and Region added
      store.dispatch(
        updateParameter({
          id: 'Env',
          newDefinition: { id: 'Env', name: 'Region', type: 'String', value: 'prod', isEditable: true },
        })
      );
      await store.dispatch(recomputeCompareDiff() as any);
      expect(store.getState().compare.workflowParameters.Env?.status).toBe('removed');
      expect(store.getState().compare.workflowParameters.Region?.status).toBe('added');

      // Rename Region back to Env; Env must immediately be treated as live for serialization and diffing
      store.dispatch(
        updateParameter({
          id: 'Env',
          newDefinition: { id: 'Env', name: 'Env', type: 'String', value: 'prod', isEditable: true },
        })
      );
      const serializedBeforeDiff = await serializeWorkflow(store.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
      expect(serializedBeforeDiff.parameters?.Env).toEqual({ type: 'String', value: 'prod' });

      await store.dispatch(recomputeCompareDiff() as any);
      expect(store.getState().compare.workflowParameters.Env?.status).toBe('unchanged');
      expect(store.getState().compare.workflowParameters.Region).toBeUndefined();
    });

    it('reverts a trigger to A2A without wiring trigger runAfter onto a non-root Agent that only had a removed baseline edge (#2)', async () => {
      const prod: Workflow = {
        kind: WorkflowKind.AGENT,
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Agent' } },
          actions: {
            Compose: { type: 'Compose', inputs: 'prep', runAfter: {} },
            MyAgent: { type: 'Agent', inputs: {}, tools: {}, runAfter: { manual: [RUN_AFTER_STATUS.SUCCEEDED] } } as any,
            RootAgent: { type: 'Agent', inputs: {}, tools: {}, runAfter: { manual: [RUN_AFTER_STATUS.SUCCEEDED] } } as any,
          },
        },
      };
      const draft: Workflow = {
        kind: WorkflowKind.STATEFUL,
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Compose: { type: 'Compose', inputs: 'prep', runAfter: {} },
            MyAgent: { type: 'Agent', inputs: {}, tools: {}, runAfter: { Compose: [RUN_AFTER_STATUS.SUCCEEDED] } } as any,
            RootAgent: { type: 'Agent', inputs: {}, tools: {}, runAfter: {} } as any,
          },
        },
      };

      const store = buildTestStore(draft, prod);
      // Merged display graph includes the removed baseline edge manual -> MyAgent
      expect(store.getState().workflow.graph?.edges?.some((e) => e.source === 'manual' && e.target === 'MyAgent')).toBe(true);

      await store.dispatch(revertCompareNode({ nodeId: 'manual' }) as any);

      const ops = store.getState().workflow.operations as Record<string, LogicAppsV2.ActionDefinition>;
      expect(store.getState().workflow.workflowKind).toBe(WorkflowKind.AGENT);
      // MyAgent still runs after Compose only (never invalidly after both manual and Compose)
      expect(ops.MyAgent?.runAfter).toEqual({ Compose: [RUN_AFTER_STATUS.SUCCEEDED] });
      // RootAgent has no live action predecessors so it receives trigger runAfter
      expect(ops.RootAgent?.runAfter).toEqual({ manual: [RUN_AFTER_STATUS.SUCCEEDED] });
    });

    it('preserves remaining live runAfter predecessors and avoids setting isRoot when deleting one root parallel branch in Compare mode (#3)', async () => {
      // 1. Top-level parallel branches A and C joining at B: deleting A must keep B.runAfter.C and B.isRoot = false
      const topLevel: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Branch_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Branch_C: { type: 'Compose', inputs: 'c', runAfter: {} },
            Join_B: {
              type: 'Compose',
              inputs: 'b',
              runAfter: { Branch_A: [RUN_AFTER_STATUS.SUCCEEDED], Branch_C: [RUN_AFTER_STATUS.SUCCEEDED] },
            },
          },
        },
      };

      const topStore = buildTestStore(topLevel, topLevel);
      await topStore.dispatch(deleteOperation({ nodeId: 'Branch_A', isTrigger: false }) as any);

      expect(topStore.getState().workflow.nodesMetadata.Join_B?.isRoot).toBe(false);
      expect((topStore.getState().workflow.operations.Join_B as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Branch_C: [RUN_AFTER_STATUS.SUCCEEDED],
      });
      const serializedTop = await serializeWorkflow(topStore.getState(), { skipValidation: true, ignoreNonCriticalErrors: true });
      expect((serializedTop.definition.actions?.Join_B as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Branch_C: [RUN_AFTER_STATUS.SUCCEEDED],
      });

      // 2. Nested Scope parallel branches Inner_A and Inner_C joining at Inner_B: deleting Inner_A keeps Inner_B.isRoot = false and Inner_B.runAfter.Inner_C
      const nested: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            My_Scope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Inner_A: { type: 'Compose', inputs: 'a', runAfter: {} },
                Inner_C: { type: 'Compose', inputs: 'c', runAfter: {} },
                Inner_B: {
                  type: 'Compose',
                  inputs: 'b',
                  runAfter: { Inner_A: [RUN_AFTER_STATUS.SUCCEEDED], Inner_C: [RUN_AFTER_STATUS.SUCCEEDED] },
                },
              },
            },
          },
        },
      };

      const nestedStore = buildTestStore(nested, nested);
      await nestedStore.dispatch(deleteOperation({ nodeId: 'Inner_A', isTrigger: false }) as any);

      expect(nestedStore.getState().workflow.nodesMetadata.Inner_B?.isRoot).toBe(false);
      expect((nestedStore.getState().workflow.operations.Inner_B as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({
        Inner_C: [RUN_AFTER_STATUS.SUCCEEDED],
      });
    });

    it('preserves active history transaction on transaction-owned Compare re-merge reloads while canceling on external reloads (#4)', async () => {
      // 1. Direct middleware + slice invariant: tagged reload stays inside active tx; untagged external reload cancels it
      const baseDef = {
        ...schemaHeader,
        triggers: { manual: { type: 'Request', kind: 'Http' } },
        actions: { Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} } },
      };
      const guardStore = buildTestStore({ definition: baseDef }, { definition: baseDef }, { withHistoryGuard: true });
      guardStore.dispatch(withHistoryTransaction(beginHistoryTransaction(), 'tx-internal') as any);
      expect(guardStore.getState().undoRedo.activeHistoryTransactions).toBe(1);

      // Transaction-owned reload boundaries do NOT cancel the active transaction or reset activeHistoryTransactions
      guardStore.dispatch(withHistoryTransaction({ type: initializeGraphState.pending.type }, 'tx-internal') as any);
      guardStore.dispatch(withHistoryTransaction(initWorkflowSpec('BJS'), 'tx-internal') as any);
      expect(guardStore.getState().undoRedo.activeHistoryTransactions).toBe(1);
      // Subsequent tagged writes in the same transaction are NOT dropped
      guardStore.dispatch(
        withHistoryTransaction(
          replaceOperationDefinition({ nodeId: 'Step_A', operationDefinition: { type: 'Compose', inputs: 'tx-write', runAfter: {} } }),
          'tx-internal'
        ) as any
      );
      expect((guardStore.getState().workflow.operations.Step_A as any)?.inputs).toBe('tx-write');
      guardStore.dispatch(withHistoryTransaction(endHistoryTransaction(), 'tx-internal') as any);
      expect(guardStore.getState().undoRedo.activeHistoryTransactions).toBe(0);

      // Untagged external reload DOES cancel the active transaction and drop late writes
      guardStore.dispatch(withHistoryTransaction(beginHistoryTransaction(), 'tx-stale') as any);
      expect(guardStore.getState().undoRedo.activeHistoryTransactions).toBe(1);
      guardStore.dispatch({ type: initializeGraphState.pending.type });
      expect(guardStore.getState().undoRedo.activeHistoryTransactions).toBe(0);
      guardStore.dispatch(
        withHistoryTransaction(
          replaceOperationDefinition({ nodeId: 'Step_A', operationDefinition: { type: 'Compose', inputs: 'late-write', runAfter: {} } }),
          'tx-stale'
        ) as any
      );
      expect((guardStore.getState().workflow.operations.Step_A as any)?.inputs).toBe('tx-write');

      // 2. End-to-end: reverting an added scope containing a moved baseline action triggers Compare re-merge cleanly under historyTransactionGuardMiddleware
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Moved_Step: { type: 'Compose', inputs: 'baseline', runAfter: {} },
          },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Added_Scope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Moved_Step: { type: 'Compose', inputs: 'baseline', runAfter: {} },
              },
            },
          },
        },
      };

      const revertStore = buildTestStore(draft, prod, { withHistoryGuard: true });
      expect(revertStore.getState().compare.nodes.Added_Scope?.status).toBe('added');

      await revertStore.dispatch(revertCompareNode({ nodeId: 'Added_Scope' }) as any);

      expect(revertStore.getState().undoRedo.activeHistoryTransactions).toBe(0);
      expect(revertStore.getState().workflow.operations.Added_Scope).toBeUndefined();
      // Re-merge restored Moved_Step into the merged canvas as a removed baseline ghost
      expect(revertStore.getState().workflow.operations.Moved_Step).toBeDefined();
      expect(revertStore.getState().compare.nodes.Moved_Step?.status).toBe('removed');
    });

    it('cancels pending re-merge metadata hydration on Undo/Redo so late writes cannot overwrite restored draft state', async () => {
      const composeManifest = {
        properties: {
          iconUri: '',
          brandColor: '#8c6cff',
          description: 'Compose',
          inputs: {
            type: 'object',
            properties: {
              inputs: {
                type: 'any',
                title: 'Inputs',
              },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          settings: {
            trackedProperties: {},
          },
        },
      };
      const scopeManifest = {
        properties: {
          allowChildOperations: true,
          childOperationsLocation: ['actions'],
          inputs: {},
          outputs: {},
          connector: {},
        },
      };

      let resolveDelayedComposeManifest: ((value: any) => void) | undefined;
      let delayComposeManifest = false;

      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'compose' || type.toLowerCase() === 'scope',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn().mockImplementation(async (def: any) => ({
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: def?.type?.toLowerCase() === 'scope' ? 'scopeDelayedUndoTest' : 'composeDelayedUndoTest',
        })),
        getOperationManifest: vi.fn().mockImplementation((_connectorId: string, operationId: string) => {
          if (operationId === 'scopeDelayedUndoTest') {
            return Promise.resolve(scopeManifest);
          }
          if (delayComposeManifest) {
            return new Promise((resolve) => {
              resolveDelayedComposeManifest = resolve;
            });
          }
          return Promise.resolve(composeManifest);
        }),
        getOperation: vi.fn(),
        isAliasingSupported: () => false,
      } as any);

      const prod: Workflow = {
        kind: 'Stateful',
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Moved_Step: { type: 'Compose', inputs: 'baseline', runAfter: {} },
          },
        },
      };
      const draft: Workflow = {
        kind: 'Stateful',
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Added_Scope: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Moved_Step: { type: 'Compose', inputs: 'draft-updated', runAfter: {} },
              },
            },
          },
        },
      };

      const makeInputParams = (val: string) => ({
        parameterGroups: {
          default: {
            id: 'default',
            parameters: [
              {
                id: 'inputs',
                parameterKey: 'inputs.$',
                parameterName: 'inputs',
                info: { isDynamic: false },
                label: 'Inputs',
                required: true,
                type: 'any',
                value: [{ id: 'seg-1', type: ValueSegmentType.LITERAL, value: val }],
              },
            ],
          },
        },
      });

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'request',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Added_Scope',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'scopeDelayedUndoTest',
          type: 'Scope',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Moved_Step',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeDelayedUndoTest',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Added_Scope',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Moved_Step',
              nodeInputs: makeInputParams('draft-updated'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
        })
      );
      store.dispatch(
        setCompareBaselineData({
          beforeInputParameters: { Moved_Step: makeInputParams('baseline') },
          beforeSettings: {},
        })
      );

      // Pause compose manifest resolution during revert's re-merge hydration
      delayComposeManifest = true;
      await store.dispatch(revertCompareNode({ nodeId: 'Added_Scope' }) as any);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(resolveDelayedComposeManifest).toBeDefined();
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);
      // Same-baseline re-merge preserves previously hydrated beforeInputParameters while re-hydrating
      expect(store.getState().compare.beforeInputParameters.Moved_Step).toBeDefined();

      // Undo while re-merge's asyncInitialize() is still pending
      await store.dispatch(onUndoClick() as any);

      expect(store.getState().workflow.operations.Added_Scope).toBeDefined();
      expect(store.getState().operations.inputParameters.Added_Scope).toBeDefined();
      expect(store.getState().operations.inputParameters.Moved_Step?.parameterGroups.default.parameters[0].value[0].value).toBe(
        'draft-updated'
      );
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);

      // Now let the stale background hydration finish
      resolveDelayedComposeManifest?.(composeManifest);
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Stale hydration must not overwrite restored draft inputs or wipe Added_Scope metadata
      expect(store.getState().operations.inputParameters.Added_Scope).toBeDefined();
      expect(store.getState().operations.inputParameters.Moved_Step?.parameterGroups.default.parameters[0].value[0].value).toBe(
        'draft-updated'
      );
      expect(store.getState().compare.beforeInputParameters.Moved_Step).toBeDefined();
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);

      // Redo also advances activeGraphLoadGeneration and rehydrates the interrupted revert snapshot
      delayComposeManifest = false;
      const generationBeforeRedo = getActiveGraphLoadGeneration();
      await store.dispatch(onRedoClick() as any);
      expect(getActiveGraphLoadGeneration()).not.toBe(generationBeforeRedo);
      await vi.waitFor(() => {
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      });
      expect(store.getState().workflow.operations.Added_Scope).toBeUndefined();
      expect(store.getState().operations.inputParameters.Moved_Step?.parameterGroups.default.parameters[0].value[0].value).toBe('baseline');
    });

    it('rewires every surviving successor to all draft predecessors when deleting a multi-parent node', async () => {
      const prod: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: {} },
            Step_D: { type: 'Compose', inputs: 'd', runAfter: { Step_A: ['Succeeded'], Step_C: ['Failed'] } },
            Step_E: { type: 'Compose', inputs: 'e', runAfter: { Step_A: ['Failed'], Step_C: ['Failed'] } },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draft: Workflow = {
        ...prod,
        definition: {
          ...prod.definition,
          actions: {
            Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
            Step_C: { type: 'Compose', inputs: 'c', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'], Step_C: ['Failed'] } },
            Step_D: { type: 'Compose', inputs: 'd', runAfter: { Step_B: ['Succeeded'] } },
            Step_E: { type: 'Compose', inputs: 'e', runAfter: { Step_B: ['Succeeded'], Step_A: ['Failed'] } },
          },
        },
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      await store.dispatch(revertCompareNode({ nodeId: 'Step_B' }) as any);

      const state = store.getState();
      expect(state.workflow.operations.Step_B).toBeUndefined();
      expect((state.workflow.operations.Step_D as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_A: ['Succeeded'],
        Step_C: ['Failed'],
      });
      expect((state.workflow.operations.Step_E as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_A: ['Failed'],
        Step_C: ['Failed'],
      });
      expect(state.workflow.nodesMetadata.Step_D?.isRoot).toBeFalsy();
      expect(state.workflow.nodesMetadata.Step_E?.isRoot).toBeFalsy();

      const edges = state.workflow.graph?.edges ?? [];
      for (const [source, target] of [
        ['Step_A', 'Step_D'],
        ['Step_C', 'Step_D'],
        ['Step_A', 'Step_E'],
        ['Step_C', 'Step_E'],
      ]) {
        expect(edges.some((e) => e.source === source && e.target === target)).toBe(true);
      }
    });

    it('rehydrates missing live operation metadata on Redo after Undo interrupts a rename re-merge', async () => {
      const pendingManifestResolvers: Array<(value: any) => void> = [];
      let delayRenamedManifest = false;

      const renamedComposeManifest = {
        properties: {
          connector: { id: 'connectionProviders/dataOperationNew', properties: { displayName: 'Data Operations' } },
          inputs: {
            type: 'object',
            properties: {
              inputs: { title: 'Inputs', type: 'any' },
            },
            required: ['inputs'],
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          settings: {
            trackedProperties: {},
          },
          isInputsOptional: false,
          isOutputsOptional: true,
        },
      };

      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async (definition: any) => {
          const type = String(definition?.type ?? '').toLowerCase();
          if (type === 'request') {
            return { connectorId: 'connectionProviders/request', operationId: 'requestRedoRehydrateTest' };
          }
          if (definition?.inputs === 'renamed-value') {
            return { connectorId: 'connectionProviders/dataOperationNew', operationId: 'composeRedoRehydrateRenamedTest' };
          }
          return { connectorId: 'connectionProviders/dataOperationNew', operationId: 'composeRedoRehydrateBaseTest' };
        },
        getOperationManifest: async (_connectorId: string, operationId: string) => {
          const normalizedId = operationId.toLowerCase();
          if (normalizedId === 'requestredorehydratetest') {
            return {
              properties: {
                connector: { id: 'connectionProviders/request', properties: { displayName: 'Request' } },
                inputs: { type: 'object', properties: {} },
                outputs: { type: 'object', properties: {} },
              },
            } as any;
          }
          if (normalizedId === 'composeredorehydraterenamedtest' && delayRenamedManifest) {
            return new Promise((resolve) => {
              pendingManifestResolvers.push(resolve);
            }) as any;
          }
          return renamedComposeManifest as any;
        },
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      const prod: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'renamed-value', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const makeInputParams = (val: string) => ({
        parameterGroups: {
          default: {
            id: 'default',
            parameters: [
              {
                id: 'inputs',
                parameterKey: 'inputs.$',
                parameterName: 'inputs',
                info: { isDynamic: false },
                label: 'Inputs',
                required: true,
                type: 'any',
                value: [{ id: 'seg-1', type: ValueSegmentType.LITERAL, value: val }],
              },
            ],
          },
        },
      });

      const store = buildTestStore(prod, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestRedoRehydrateTest',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Step_A',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeRedoRehydrateBaseTest',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_A',
              nodeInputs: makeInputParams('renamed-value'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
        })
      );

      // Save pre-rename snapshot into undo history, rename Step_A -> Step_B, and trigger re-merge while Step_B's manifest hangs
      const renameAction = replaceId({ originalId: 'Step_A', newId: 'Step_B' });
      await store.dispatch(storeStateToUndoRedoHistory(renameAction) as any);
      store.dispatch(renameAction);

      delayRenamedManifest = true;
      await store.dispatch(recomputeCompareDiff() as any);
      await vi.waitFor(() => {
        expect(pendingManifestResolvers.length).toBeGreaterThanOrEqual(1);
      });

      // Step_B is in workflow.operations without completed operation metadata yet
      expect(store.getState().workflow.operations.Step_B).toBeDefined();
      expect(store.getState().operations.operationInfo.Step_B).toBeUndefined();
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

      // Undo interrupts the in-flight re-merge hydration and restores Step_A ready immediately
      await store.dispatch(onUndoClick() as any);
      expect(store.getState().workflow.operations.Step_A).toBeDefined();
      expect(store.getState().workflow.operations.Step_B).toBeUndefined();
      expect(store.getState().operations.operationInfo.Step_A).toBeDefined();
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);

      // Resolving the stale pre-Undo manifest must NOT overwrite Step_A
      const staleResolvers = pendingManifestResolvers.splice(0);
      for (const resolve of staleResolvers) {
        resolve(renamedComposeManifest);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(store.getState().operations.operationInfo.Step_B).toBeUndefined();
      expect(store.getState().operations.operationInfo.Step_A).toBeDefined();

      // Clear query cache so Redo's rehydration also pauses on the manifest before resolving
      getReactQueryClient().clear();

      // Redo restores the incomplete Step_B snapshot and restarts generation-guarded rehydration
      await store.dispatch(onRedoClick() as any);
      expect(store.getState().workflow.operations.Step_B).toBeDefined();
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

      await vi.waitFor(() => {
        expect(pendingManifestResolvers.length).toBeGreaterThanOrEqual(1);
      });
      delayRenamedManifest = false;
      for (const resolve of pendingManifestResolvers.splice(0)) {
        resolve(renamedComposeManifest);
      }

      await vi.waitFor(() => {
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      });
      expect(store.getState().operations.operationInfo.Step_B).toBeDefined();
      expect(store.getState().operations.inputParameters.Step_B?.parameterGroups.default.parameters[0].value[0].value).toBe(
        'renamed-value'
      );
    });

    it('preserves edited connectionsMapping on already-initialized nodes during partial Undo/Redo rehydration (Round 8)', async () => {
      getReactQueryClient().clear();

      const spManifest = {
        properties: {
          connector: { id: '/serviceProviders/serviceBus', properties: { displayName: 'Service Bus' } },
          inputs: {
            type: 'object',
            properties: {
              queueName: { type: 'string', title: 'Queue Name' },
            },
          },
          inputsLocation: ['inputs', 'parameters'],
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };

      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async (definition: any) => {
          const type = String(definition?.type ?? '').toLowerCase();
          if (type === 'request') {
            return { connectorId: 'connectionProviders/request', operationId: 'requestPartialConnTest' };
          }
          return { connectorId: '/serviceProviders/serviceBus', operationId: 'sendMessagePartialConnTest' };
        },
        getOperationManifest: async (_connectorId: string, operationId: string) => {
          if (operationId.toLowerCase() === 'requestpartialconntest') {
            return {
              properties: {
                connector: { id: 'connectionProviders/request', properties: { displayName: 'Request' } },
                inputs: { type: 'object', properties: {} },
                outputs: { type: 'object', properties: {} },
              },
            } as any;
          }
          return spManifest as any;
        },
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      const baseWorkflow: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_Existing: {
              type: 'ServiceProvider',
              inputs: {
                parameters: { queueName: 'original-queue' },
                serviceProviderConfiguration: {
                  connectionName: 'conn_original',
                  operationId: 'sendMessagePartialConnTest',
                  serviceProviderId: '/serviceProviders/serviceBus',
                },
              },
              runAfter: {},
            },
          },
        },
        connectionReferences: {
          conn_original: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_original' },
          },
          conn_edited: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_edited' },
          },
          conn_new: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_new' },
          },
          conn_pasted_override: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_pasted_override' },
          },
        },
        parameters: {},
      };

      const store = buildTestStore(baseWorkflow, baseWorkflow, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestPartialConnTest',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Step_Existing',
          connectorId: '/serviceProviders/serviceBus',
          operationId: 'sendMessagePartialConnTest',
          type: 'ServiceProvider',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_Existing',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'queueName',
                        parameterKey: 'inputs.$.parameters.queueName',
                        parameterName: 'queueName',
                        info: { isDynamic: false },
                        label: 'Queue Name',
                        required: false,
                        type: 'string',
                        value: [{ id: 'seg-edited', type: ValueSegmentType.LITERAL, value: 'edited-queue' }],
                      },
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
      // User edited Step_Existing's connection in memory away from workflow.operations ('conn_original' -> 'conn_edited')
      store.dispatch(setNodeConnectionMapping({ nodeId: 'Step_Existing', mapping: 'conn_edited' }));

      // Save clean snapshot before an interrupted paste of Step_New and Step_Pasted
      const stepNewDef = {
        type: 'ServiceProvider',
        inputs: {
          parameters: { queueName: 'new-queue' },
          serviceProviderConfiguration: {
            connectionName: 'conn_new',
            operationId: 'sendMessagePartialConnTest',
            serviceProviderId: '/serviceProviders/serviceBus',
          },
        },
        runAfter: { Step_Existing: ['Succeeded'] },
      } as any;
      const stepPastedDef = {
        type: 'ServiceProvider',
        inputs: {
          parameters: { queueName: 'pasted-queue' },
          serviceProviderConfiguration: {
            connectionName: 'conn_original',
            operationId: 'sendMessagePartialConnTest',
            serviceProviderId: '/serviceProviders/serviceBus',
          },
        },
        runAfter: { Step_New: ['Succeeded'] },
      } as any;
      const pasteNewAction = pasteNode({
        nodeId: 'Step_New',
        relationshipIds: { graphId: 'root', parentId: 'Step_Existing' },
        operation: stepNewDef,
      });
      await store.dispatch(storeStateToUndoRedoHistory(pasteNewAction) as any);

      // Simulate an in-flight paste where Step_New and Step_Pasted exist in workflow.operations
      // without completed operationInfo/inputParameters while the graph load generation is still ready.
      store.dispatch(pasteNewAction);
      store.dispatch(replaceOperationDefinition({ nodeId: 'Step_New', operationDefinition: stepNewDef }));
      store.dispatch(
        pasteNode({
          nodeId: 'Step_Pasted',
          relationshipIds: { graphId: 'root', parentId: 'Step_New' },
          operation: stepPastedDef,
        })
      );
      store.dispatch(replaceOperationDefinition({ nodeId: 'Step_Pasted', operationDefinition: stepPastedDef }));
      store.dispatch(setNodeConnectionMapping({ nodeId: 'Step_Pasted', mapping: 'conn_pasted_override' }));

      // Undo saves the partially-initialized state to `future` without requiresMetadataRehydration
      await store.dispatch(onUndoClick() as any);
      expect(store.getState().workflow.operations.Step_New).toBeUndefined();
      expect(store.getState().connections.connectionsMapping.Step_Existing).toBe('conn_edited');

      // Redo triggers partial rehydration (preserveExistingNodeIds includes Step_Existing)
      await store.dispatch(onRedoClick() as any);
      await vi.waitFor(() => {
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      });

      // Step_Existing must keep its edited connection mapping and edited input parameters
      expect(store.getState().connections.connectionsMapping.Step_Existing).toBe('conn_edited');
      expect(store.getState().operations.inputParameters.Step_Existing?.parameterGroups.default.parameters[0].value[0].value).toBe(
        'edited-queue'
      );

      // Step_New must have its metadata and connection mapping hydrated from workflow.operations
      expect(store.getState().operations.operationInfo.Step_New).toBeDefined();
      expect(store.getState().connections.connectionsMapping.Step_New).toBe('conn_new');

      // Step_Pasted must have its metadata hydrated while preserving its copied connection mapping override
      expect(store.getState().operations.operationInfo.Step_Pasted).toBeDefined();
      expect(store.getState().connections.connectionsMapping.Step_Pasted).toBe('conn_pasted_override');
    });

    it('blocks Undo during a delayed pasteOperation while operationInfo is present without inputParameters and preserves copied data on subsequent Undo/Redo (Round 9)', async () => {
      const baseWorkflow: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_Source: {
              type: 'Compose',
              inputs: 'copied-secret-payload',
              runAfter: {},
            },
          },
        },
        connectionReferences: {
          conn_copied: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_copied' },
          },
        },
        parameters: {},
      };

      const store = buildTestStore(baseWorkflow, baseWorkflow, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestDelayedPasteTest',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Step_Source',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeDelayedPasteTest',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_Source',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        parameterKey: 'inputs.$',
                        parameterName: 'inputs',
                        info: { isDynamic: false },
                        label: 'Inputs',
                        required: false,
                        type: 'any',
                        value: [{ id: 'seg-src', type: ValueSegmentType.LITERAL, value: 'copied-secret-payload' }],
                      },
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

      // Record pre-paste history snapshot (simulating storeStateToUndoRedoHistory on pasteNode)
      await store.dispatch(
        storeStateToUndoRedoHistory(
          pasteNode({
            nodeId: 'Step_Source-copy',
            relationshipIds: { graphId: 'root', parentId: 'Step_Source' },
            operation: { type: 'Compose' } as any,
          })
        ) as any
      );
      expect(store.getState().undoRedo.past).toHaveLength(1);

      let resolveDetails!: () => void;
      const detailsPromise = new Promise<void>((resolve) => {
        resolveDetails = resolve;
      });
      const detailsSpy = vi.spyOn(addActions, 'initializeOperationDetails').mockReturnValue(detailsPromise);

      try {
        const startGeneration = getActiveGraphLoadGeneration();
        const pastePromise = store.dispatch(
          pasteOperation({
            relationshipIds: { graphId: 'root', parentId: 'Step_Source' },
            nodeId: 'Step_Source-copy',
            nodeData: {
              id: 'Step_Source-copy',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        parameterKey: 'inputs.$',
                        parameterName: 'inputs',
                        info: { isDynamic: false },
                        label: 'Inputs',
                        required: false,
                        type: 'any',
                        value: [{ id: 'seg-copy', type: ValueSegmentType.LITERAL, value: 'copied-secret-payload' }],
                      },
                    ],
                  },
                },
              },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            } as any,
            operationInfo: {
              connectorId: 'connectionProviders/dataOperationNew',
              operationId: 'composeDelayedPasteTest',
              type: 'Compose',
            },
            connectionData: 'conn_copied',
            comment: 'copied comment',
          }) as any
        );

        // Wait until pasteOperation has dispatched operationInfo and is awaiting initializeOperationDetails
        await vi.waitFor(() => {
          expect(store.getState().operations.operationInfo['Step_Source-copy']).toBeDefined();
        });
        expect(store.getState().operations.inputParameters['Step_Source-copy']).toBeUndefined();
        expect(areLiveOperationsInitialized(store.getState() as any)).toBe(false);
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

        // Clicking Undo during the active paste metadata wait must be blocked (no history pop, no generation advance)
        await store.dispatch(onUndoClick() as any);
        expect(getActiveGraphLoadGeneration()).toBe(startGeneration);
        expect(store.getState().undoRedo.past).toHaveLength(1);
        expect(store.getState().undoRedo.future).toHaveLength(0);
        expect(store.getState().workflow.operations['Step_Source-copy']).toBeDefined();

        // Let the paste finish committing copied nodeData, connectionData, and comment
        resolveDetails();
        await pastePromise;
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
        expect(store.getState().operations.inputParameters['Step_Source-copy']?.parameterGroups.default.parameters[0].value[0].value).toBe(
          'copied-secret-payload'
        );
        expect(store.getState().connections.connectionsMapping['Step_Source-copy']).toBe('conn_copied');

        // Once paste completes, Undo removes the pasted action and Redo restores all copied data intact
        await store.dispatch(onUndoClick() as any);
        expect(store.getState().workflow.operations['Step_Source-copy']).toBeUndefined();

        await store.dispatch(onRedoClick() as any);
        expect(store.getState().workflow.operations['Step_Source-copy']).toBeDefined();
        expect(store.getState().operations.inputParameters['Step_Source-copy']?.parameterGroups.default.parameters[0].value[0].value).toBe(
          'copied-secret-payload'
        );
        expect(store.getState().connections.connectionsMapping['Step_Source-copy']).toBe('conn_copied');
        expect(store.getState().workflow.operations['Step_Source-copy']?.description).toBe('copied comment');
      } finally {
        detailsSpy.mockRestore();
      }
    });

    it('preserves edited inputs and connection mappings across repeated Undo/Redo while partial hydration is pending with delayed metadata (Round 9)', async () => {
      getReactQueryClient().clear();
      const spManifest = {
        properties: {
          connector: { id: '/serviceProviders/serviceBus', properties: { displayName: 'Service Bus' } },
          inputs: {
            type: 'object',
            properties: {
              queueName: { type: 'string', title: 'Queue Name' },
            },
          },
          inputsLocation: ['inputs', 'parameters'],
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };

      const manifestResolvers: Array<(val: any) => void> = [];
      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async (definition: any) => {
          const type = String(definition?.type ?? '').toLowerCase();
          if (type === 'request') {
            return { connectorId: 'connectionProviders/request', operationId: 'requestRepeatedPartialTest' };
          }
          return { connectorId: '/serviceProviders/serviceBus', operationId: 'sendMessageRepeatedPartialTest' };
        },
        getOperationManifest: async (_connectorId: string, operationId: string) => {
          if (operationId.toLowerCase() === 'requestrepeatedpartialtest') {
            return {
              properties: {
                connector: { id: 'connectionProviders/request', properties: { displayName: 'Request' } },
                inputs: { type: 'object', properties: {} },
                outputs: { type: 'object', properties: {} },
                isInputsOptional: true,
                isOutputsOptional: true,
              },
            } as any;
          }
          return new Promise((resolve) => {
            manifestResolvers.push(resolve);
          });
        },
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      const baseWorkflow: Workflow = {
        definition: {
          $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
          contentVersion: '1.0.0.0',
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_Existing: {
              type: 'ServiceProvider',
              inputs: {
                parameters: { queueName: 'stale-queue' },
                serviceProviderConfiguration: {
                  connectionName: 'conn_stale',
                  operationId: 'sendMessageRepeatedPartialTest',
                  serviceProviderId: '/serviceProviders/serviceBus',
                },
              },
              runAfter: {},
            },
          },
        },
        connectionReferences: {
          conn_stale: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_stale' },
          },
          conn_edited: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_edited' },
          },
          conn_new: {
            api: { id: '/serviceProviders/serviceBus' },
            connection: { id: '/serviceProviders/serviceBus/connections/conn_new' },
          },
        },
        parameters: {},
      };

      const store = buildTestStore(baseWorkflow, baseWorkflow, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestRepeatedPartialTest',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Step_Existing',
          connectorId: '/serviceProviders/serviceBus',
          operationId: 'sendMessageRepeatedPartialTest',
          type: 'ServiceProvider',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_Existing',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'queueName',
                        parameterKey: 'inputs.$.parameters.queueName',
                        parameterName: 'queueName',
                        info: { isDynamic: false },
                        label: 'Queue Name',
                        required: false,
                        type: 'string',
                        value: [{ id: 'seg-edited', type: ValueSegmentType.LITERAL, value: 'edited-queue' }],
                      },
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
      store.dispatch(setNodeConnectionMapping({ nodeId: 'Step_Existing', mapping: 'conn_edited' }));

      const stepNewDef = {
        type: 'ServiceProvider',
        inputs: {
          parameters: { queueName: 'new-queue' },
          serviceProviderConfiguration: {
            connectionName: 'conn_new',
            operationId: 'sendMessageRepeatedPartialTest',
            serviceProviderId: '/serviceProviders/serviceBus',
          },
        },
        runAfter: { Step_Existing: ['Succeeded'] },
      } as any;
      const pasteNewAction = pasteNode({
        nodeId: 'Step_New',
        relationshipIds: { graphId: 'root', parentId: 'Step_Existing' },
        operation: stepNewDef,
      });
      await store.dispatch(storeStateToUndoRedoHistory(pasteNewAction) as any);
      store.dispatch(pasteNewAction);
      store.dispatch(replaceOperationDefinition({ nodeId: 'Step_New', operationDefinition: stepNewDef }));

      // First Undo -> Redo starts partial hydration for Step_New, blocked on delayed manifest fetch
      await store.dispatch(onUndoClick() as any);
      await store.dispatch(onRedoClick() as any);
      await vi.waitFor(() => {
        expect(manifestResolvers.length).toBeGreaterThanOrEqual(1);
      });
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

      // Second Undo WHILE partial hydration is still pending must NOT promote snapshot to full rehydration
      await store.dispatch(onUndoClick() as any);
      expect(store.getState().undoRedo.future[0]?.requiresMetadataRehydration).toBeUndefined();
      expect(store.getState().workflow.operations.Step_New).toBeUndefined();

      // Resolve the stale first manifest request and perform a second Redo
      manifestResolvers.splice(0).forEach((resolve) => resolve(spManifest));
      getReactQueryClient().clear();

      await store.dispatch(onRedoClick() as any);
      await vi.waitFor(() => {
        expect(manifestResolvers.length).toBeGreaterThanOrEqual(1);
      });
      manifestResolvers.splice(0).forEach((resolve) => resolve(spManifest));

      await vi.waitFor(() => {
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      });

      // Already-initialized Step_Existing must keep BOTH its edited inputs and edited connection mapping
      expect(store.getState().connections.connectionsMapping.Step_Existing).toBe('conn_edited');
      expect(store.getState().operations.inputParameters.Step_Existing?.parameterGroups.default.parameters[0].value[0].value).toBe(
        'edited-queue'
      );
      // Step_New must finish partial hydration cleanly
      expect(store.getState().operations.errors.Step_New).toBeUndefined();
      expect(store.getState().operations.operationInfo.Step_New).toBeDefined();
      expect(store.getState().operations.inputParameters.Step_New).toBeDefined();
      expect(store.getState().connections.connectionsMapping.Step_New).toBe('conn_new');
    });

    it('preserves already-initialized live node edits during compare re-merge and recomputes diff when edited mid-hydration (Round 10)', async () => {
      getReactQueryClient().clear();
      const composeManifest = {
        properties: {
          connector: { id: 'connectionProviders/dataOperationNew', properties: { displayName: 'Data Operations' } },
          inputs: {
            type: 'object',
            properties: {
              inputs: { title: 'Inputs', type: 'any' },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };

      const delayedGhostResolvers: Array<(val: any) => void> = [];
      let delayGhostManifest = false;

      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async (definition: any) => {
          const type = String(definition?.type ?? '').toLowerCase();
          if (type === 'request') {
            return { connectorId: 'connectionProviders/request', operationId: 'requestPreserveMergeTest' };
          }
          if (definition?.inputs === 'deleted-ghost-val') {
            return { connectorId: 'connectionProviders/dataOperationNew', operationId: 'composePreserveMergeGhostTest' };
          }
          return { connectorId: 'connectionProviders/dataOperationNew', operationId: 'composePreserveMergeLiveTest' };
        },
        getOperationManifest: async (_connectorId: string, operationId: string) => {
          const normalized = operationId.toLowerCase();
          if (normalized === 'requestpreservemergetest') {
            return {
              properties: {
                connector: { id: 'connectionProviders/request', properties: { displayName: 'Request' } },
                inputs: { type: 'object', properties: {} },
                outputs: { type: 'object', properties: {} },
              },
            } as any;
          }
          if (normalized === 'composepreservemergeghosttest' && delayGhostManifest) {
            return new Promise((resolve) => {
              delayedGhostResolvers.push(resolve);
            }) as any;
          }
          return composeManifest as any;
        },
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Deleted_Step: { type: 'Compose', inputs: 'deleted-ghost-val', runAfter: {} },
            Live_Step: { type: 'Compose', inputs: 'initial-live-val', runAfter: { Deleted_Step: ['Succeeded'] } },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const makeInputParams = (val: string) => ({
        parameterGroups: {
          default: {
            id: 'default',
            parameters: [
              {
                id: 'inputs',
                parameterKey: 'inputs.$',
                parameterName: 'inputs',
                info: { isDynamic: false },
                label: 'Inputs',
                required: false,
                type: 'any',
                value: [{ id: 'seg-live', type: ValueSegmentType.LITERAL, value: val }],
              },
            ],
          },
        },
      });

      const store = buildTestStore(prod, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestPreserveMergeTest',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Deleted_Step',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composePreserveMergeGhostTest',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Live_Step',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composePreserveMergeLiveTest',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Deleted_Step',
              nodeInputs: makeInputParams('deleted-ghost-val'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Live_Step',
              nodeInputs: makeInputParams('initial-live-val'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
        })
      );

      // Delete baseline node to trigger compare re-merge with delayed ghost hydration
      await store.dispatch(deleteOperation({ nodeId: 'Deleted_Step', isTrigger: false }) as any);
      delayGhostManifest = true;
      await store.dispatch(recomputeCompareDiff() as any);

      await vi.waitFor(() => {
        expect(delayedGhostResolvers.length).toBeGreaterThanOrEqual(1);
      });
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

      // Edit already-initialized Live_Step while re-merge hydration of Deleted_Step is still in flight
      store.dispatch(
        updateNodeParameters({
          nodeId: 'Live_Step',
          parameters: [
            {
              groupId: 'default',
              parameterId: 'inputs',
              propertiesToUpdate: {
                value: [{ id: 'seg-live', type: ValueSegmentType.LITERAL, value: 'mid-hydration-edit' }],
              },
            },
          ],
        })
      );

      // Finish ghost hydration
      delayGhostManifest = false;
      delayedGhostResolvers.splice(0).forEach((resolve) => resolve(composeManifest));

      await vi.waitFor(() => {
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      });
      await vi.waitFor(() => {
        expect(store.getState().compare.nodes.Live_Step?.status).toBe('modified');
      });

      // Mid-hydration edit on Live_Step must survive re-merge intact and Deleted_Step must be a removed ghost
      expect(store.getState().operations.inputParameters.Live_Step?.parameterGroups.default.parameters[0].value[0].value).toBe(
        'mid-hydration-edit'
      );
      expect(store.getState().compare.nodes.Deleted_Step?.status).toBe('removed');
    });

    it('rebuilds graph structure when reverting a modified node whose baseline differs structurally (Scope <-> Compose) and supports Undo (Round 10)', async () => {
      getReactQueryClient().clear();
      const composeManifest = {
        properties: {
          connector: { id: 'connectionProviders/dataOperationNew', properties: { displayName: 'Data Operations' } },
          inputs: {
            type: 'object',
            properties: {
              inputs: { title: 'Inputs', type: 'any' },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };
      const scopeManifest = {
        properties: {
          connector: { id: 'connectionProviders/control', properties: { displayName: 'Control' } },
          allowChildOperations: true,
          childOperationsLocation: ['actions'],
          inputs: { type: 'object', properties: {} },
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };

      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async (definition: any) => {
          const type = String(definition?.type ?? '').toLowerCase();
          if (type === 'request') {
            return { connectorId: 'connectionProviders/request', operationId: 'requestStructuralRevertTest' };
          }
          if (type === 'scope') {
            return { connectorId: 'connectionProviders/control', operationId: 'scopeStructuralRevertTest' };
          }
          return { connectorId: 'connectionProviders/dataOperationNew', operationId: 'composeStructuralRevertTest' };
        },
        getOperationManifest: async (_connectorId: string, operationId: string) => {
          const normalized = operationId.toLowerCase();
          if (normalized === 'requeststructuralreverttest') {
            return {
              properties: {
                connector: { id: 'connectionProviders/request', properties: { displayName: 'Request' } },
                inputs: { type: 'object', properties: {} },
                outputs: { type: 'object', properties: {} },
              },
            } as any;
          }
          if (normalized === 'scopestructuralreverttest') {
            return scopeManifest as any;
          }
          return composeManifest as any;
        },
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      // 1. Draft replaced baseline Compose with Scope containing draft child Inner_Draft
      const prodLeaf: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_X: { type: 'Compose', inputs: 'baseline-leaf', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draftScope: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_X: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Inner_Draft: { type: 'Compose', inputs: 'child-val', runAfter: {} },
              },
            },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const makeComposeParams = (val: string) => ({
        parameterGroups: {
          default: {
            id: 'default',
            parameters: [
              {
                id: 'inputs',
                parameterKey: 'inputs.$',
                parameterName: 'inputs',
                info: { isDynamic: false },
                label: 'Inputs',
                required: false,
                type: 'any',
                value: [{ id: `seg-${val}`, type: ValueSegmentType.LITERAL, value: val }],
              },
            ],
          },
        },
      });
      const emptyNodeParams = { parameterGroups: { default: { id: 'default', parameters: [] } } };

      const store1 = buildTestStore(draftScope, prodLeaf, { withHistoryGuard: true });
      store1.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestStructuralRevertTest',
          type: 'Request',
        })
      );
      store1.dispatch(
        initializeOperationInfo({
          id: 'Step_X',
          connectorId: 'connectionProviders/control',
          operationId: 'scopeStructuralRevertTest',
          type: 'Scope',
        })
      );
      store1.dispatch(
        initializeOperationInfo({
          id: 'Inner_Draft',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeStructuralRevertTest',
          type: 'Compose',
        })
      );
      store1.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: emptyNodeParams,
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_X',
              nodeInputs: emptyNodeParams,
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Inner_Draft',
              nodeInputs: makeComposeParams('child-val'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
        })
      );
      store1.dispatch(setSelectedNodeId('Inner_Draft'));
      store1.dispatch(
        setValidationError({
          nodeId: 'Inner_Draft',
          errors: [{ key: ValidationErrorKeys.RETRY_COUNT_INVALID, errorType: ValidationErrorType.ERROR, message: 'bad retry' }],
        })
      );

      const revertResult1 = await store1.dispatch(revertCompareNode({ nodeId: 'Step_X' }) as any);
      expect(revertResult1.error).toBeUndefined();

      expect(store1.getState().undoRedo.activeHistoryTransactions).toBe(0);
      expect(store1.getState().workflow.operations.Step_X?.type).toBe('Compose');
      expect(store1.getState().workflow.operations.Inner_Draft).toBeUndefined();
      expect(store1.getState().workflow.graph?.children?.find((c) => c.id === 'Step_X')?.type).toBe('OPERATION_NODE');
      expect(store1.getState().settings.validationErrors.Inner_Draft).toBeUndefined();
      expect(store1.getState().panel.operationContent.selectedNodeId).toBeUndefined();
      expect(store1.getState().compare.nodes.Step_X?.status).toBe('unchanged');

      // Undo restores the Scope and its draft child
      await store1.dispatch(onUndoClick() as any);
      expect(store1.getState().workflow.operations.Step_X?.type).toBe('Scope');
      expect(store1.getState().workflow.operations.Inner_Draft).toBeDefined();
      expect(store1.getState().workflow.graph?.children?.find((c) => c.id === 'Step_X')?.type).toBe('GRAPH_NODE');

      // 2. Draft replaced baseline Scope (with child Inner_Prod) with Compose
      const prodScope: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_X: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Inner_Prod: { type: 'Compose', inputs: 'prod-child', runAfter: {} },
              },
            },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draftLeaf: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_X: { type: 'Compose', inputs: 'draft-leaf', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const store2 = buildTestStore(draftLeaf, prodScope, { withHistoryGuard: true });
      store2.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestStructuralRevertTest',
          type: 'Request',
        })
      );
      store2.dispatch(
        initializeOperationInfo({
          id: 'Step_X',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeStructuralRevertTest',
          type: 'Compose',
        })
      );
      store2.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: emptyNodeParams,
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_X',
              nodeInputs: makeComposeParams('draft-leaf'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
        })
      );
      const revertResult2 = await store2.dispatch(revertCompareNode({ nodeId: 'Step_X' }) as any);
      expect(revertResult2.error).toBeUndefined();

      expect(store2.getState().undoRedo.activeHistoryTransactions).toBe(0);
      expect(store2.getState().workflow.operations.Step_X?.type).toBe('Scope');
      expect(store2.getState().workflow.graph?.children?.find((c) => c.id === 'Step_X')?.type).toBe('GRAPH_NODE');
      expect(store2.getState().compare.nodes.Step_X?.status).toBe('unchanged');
      // Baseline child remains a Removed ghost inside the rebuilt Scope rather than being silently resurrected into the draft
      expect(store2.getState().compare.nodes.Inner_Prod?.status).toBe('removed');
    });

    it('blocks compare revert thunks while an async paste operation is in flight (Round 10)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'baseline', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'] } },
          },
        },
        parameters: { Param1: { type: 'String', value: 'v1' } },
        notes: { note1: { content: 'baseline note', color: '#fff', metadata: { position: { x: 0, y: 0 }, width: 100, height: 100 } } },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'edited', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: {} },
          },
        },
        parameters: { Param1: { type: 'String', value: 'v2' } },
        notes: { note1: { content: 'edited note', color: '#fff', metadata: { position: { x: 0, y: 0 }, width: 100, height: 100 } } },
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      beginActivePasteOperation();
      try {
        await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }) as any);
        await store.dispatch(revertCompareRunAfter({ nodeId: 'Step_B' }) as any);
        await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'Param1' }) as any);
        await store.dispatch(revertCompareNote({ noteId: 'note1' }) as any);

        expect((store.getState().workflow.operations.Step_A as any)?.inputs).toBe('edited');
        expect((store.getState().workflow.operations.Step_B as any)?.runAfter).toEqual({});
        expect(store.getState().workflowParameters.definitions.Param1?.value).toBe('v2');
        expect(store.getState().notes.notes.note1?.content).toBe('edited note');
        expect(store.getState().undoRedo.past).toHaveLength(0);
      } finally {
        endActivePasteOperation();
      }
    });

    it('syncs actionMetadata and revalidates settings validation errors on node and runAfter revert (Round 10)', async () => {
      getReactQueryClient().clear();
      const composeManifest = {
        properties: {
          connector: { id: 'connectionProviders/dataOperationNew', properties: { displayName: 'Data Operations' } },
          inputs: {
            type: 'object',
            properties: {
              inputs: { title: 'Inputs', type: 'any' },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };

      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async () => ({
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeMetadataValidationTest',
        }),
        getOperationManifest: async () => composeManifest as any,
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'] } },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v2', metadata: { apiDefinitionUrl: 'https://stale.example' }, runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { manual: ['Succeeded'], Step_A: ['Succeeded'] } },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'Step_A',
              nodeInputs: { parameterGroups: { default: { id: 'default', parameters: [] } } },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
              actionMetadata: { apiDefinitionUrl: 'https://stale.example' },
            },
          ],
          clearExisting: false,
        })
      );
      store.dispatch(
        setValidationError({
          nodeId: 'Step_A',
          errors: [{ key: ValidationErrorKeys.RETRY_COUNT_INVALID, errorType: ValidationErrorType.ERROR, message: 'Invalid retry' }],
        })
      );
      store.dispatch(
        setValidationError({
          nodeId: 'Step_B',
          errors: [
            {
              key: ValidationErrorKeys.CANNOT_RUN_AFTER_TRIGGER_AND_ACTION,
              errorType: ValidationErrorType.ERROR,
              message: 'Cannot run after both trigger and action',
            },
          ],
        })
      );

      // Revert Step_A -> clears stale actionMetadata in both slices and clears stale validation errors
      await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }) as any);
      expect(store.getState().operations.actionMetadata.Step_A).toBeUndefined();
      expect(store.getState().workflow.nodesMetadata.Step_A?.actionMetadata).toBeUndefined();
      expect(store.getState().settings.validationErrors.Step_A).toBeUndefined();

      // Revert Step_B runAfter -> clears stale run-after validation error
      await store.dispatch(revertCompareRunAfter({ nodeId: 'Step_B' }) as any);
      expect((store.getState().workflow.operations.Step_B as LogicAppsV2.ActionDefinition).runAfter).toEqual({
        Step_A: ['Succeeded'],
      });
      expect(store.getState().settings.validationErrors.Step_B).toBeUndefined();
    });

    it('treats uninitialized UNTIL_DO and MCP_CLIENT live operations as not ready in areLiveOperationsInitialized (Round 10)', () => {
      const makeState = (subgraphType: string, initialized: boolean) =>
        ({
          workflow: {
            operations: { Target_Op: { type: 'Compose' } },
            nodesMetadata: { Target_Op: { graphId: 'root', subgraphType } },
          },
          operations: {
            operationInfo: initialized ? { Target_Op: { connectorId: 'c', operationId: 'o', type: 'Compose' } } : {},
            inputParameters: initialized ? { Target_Op: { parameterGroups: {} } } : {},
            errors: {},
          },
          compare: { isCompareView: false, nodes: {} },
        }) as any;

      expect(areLiveOperationsInitialized(makeState(SUBGRAPH_TYPES.UNTIL_DO, false))).toBe(false);
      expect(areLiveOperationsInitialized(makeState(SUBGRAPH_TYPES.UNTIL_DO, true))).toBe(true);
      expect(areLiveOperationsInitialized(makeState(SUBGRAPH_TYPES.MCP_CLIENT, false))).toBe(false);
      expect(areLiveOperationsInitialized(makeState(SUBGRAPH_TYPES.MCP_CLIENT, true))).toBe(true);
      // Pure structural subgraphs (e.g. CONDITIONAL_FALSE) are still skipped
      expect(areLiveOperationsInitialized(makeState(SUBGRAPH_TYPES.CONDITIONAL_FALSE, false))).toBe(true);
    });

    it('excludes consumer nodes referencing renamed action IDs from preserveExistingNodeIds so reload remaps them (Round 11)', async () => {
      const composeManifest = {
        properties: {
          iconUri: '',
          brandColor: '#8c6cff',
          description: 'Compose',
          inputs: {
            type: 'object',
            properties: {
              inputs: { type: 'any', title: 'Inputs' },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          settings: { trackedProperties: {} },
        },
      };
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'compose',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn().mockResolvedValue({
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'compose',
        }),
        getOperationManifest: vi.fn().mockResolvedValue(composeManifest),
        getOperation: vi.fn(),
        isAliasingSupported: () => false,
      } as any);

      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'hello', runAfter: {} },
            Consumer_Token: { type: 'Compose', inputs: "@outputs('Step_A')", runAfter: { Step_A: ['Succeeded'] } },
            Consumer_Conn: { type: 'Compose', inputs: 'conn', runAfter: { Step_A: ['Succeeded'] } },
            Unrelated_Step: { type: 'Compose', inputs: 'keep', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'hello', runAfter: {} },
            Consumer_Token: { type: 'Compose', inputs: "@outputs('Step_A')", runAfter: { Step_A: ['Succeeded'] } },
            Consumer_Conn: { type: 'Compose', inputs: 'conn', runAfter: { Step_A: ['Succeeded'] } },
            Unrelated_Step: { type: 'Compose', inputs: 'keep', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'Consumer_Token',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        parameterKey: 'inputs.$',
                        parameterName: '$',
                        label: 'Inputs',
                        type: 'any',
                        required: true,
                        info: { isDynamic: false },
                        value: [
                          {
                            id: 'seg-1',
                            type: ValueSegmentType.TOKEN,
                            value: "outputs('Step_A')",
                            token: {
                              key: 'outputs.$.body',
                              name: 'outputs',
                              tokenType: TokenType.OUTPUTS,
                              actionName: 'Step_A',
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
          clearExisting: false,
        })
      );
      store.dispatch(
        setNodeConnectionMapping({
          nodeId: 'Consumer_Conn',
          mapping: { kind: 'expression', expression: "@outputs('Step_A')" },
        })
      );

      // Rename baseline Step_A -> Step_B
      store.dispatch(replaceId({ originalId: 'Step_A', newId: 'Step_B' }));

      const preservable = collectPreservableLiveNodeIds(
        store.getState() as any,
        ['manual', 'Step_A', 'Step_B', 'Consumer_Token', 'Consumer_Conn', 'Unrelated_Step'],
        new Set(['Step_A'])
      );
      expect(preservable).toContain('Unrelated_Step');
      expect(preservable).toContain('manual');
      expect(preservable).not.toContain('Step_A');
      expect(preservable).not.toContain('Step_B');
      expect(preservable).not.toContain('Consumer_Token');
      expect(preservable).not.toContain('Consumer_Conn');

      // Run recomputeCompareDiff so the rename collision reload executes, clears idReplacements,
      // and rehydrates Consumer_Token with the remapped reference rather than preserving stale Step_A.
      await store.dispatch(recomputeCompareDiff() as any);
      // Wait for initializeGraphState's async hydration batch to complete
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(store.getState().workflow.idReplacements).toEqual({});
      expect((store.getState().workflow.operations.Consumer_Token as any)?.inputs).toBe("@outputs('Step_B')");
      const reserialized = await serializeWorkflow(store.getState() as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect((reserialized.definition.actions?.Consumer_Token as any)?.inputs).toBe("@outputs('Step_B')");
    });

    it('blocks all compare revert thunks while graph metadata hydration is pending so untagged hydration writes are not dropped (Round 11)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'] } },
          },
        },
        parameters: { myParam: { type: 'String', value: 'v1' } },
        notes: {
          'note-1': { content: 'v1', color: '#fff', metadata: { position: { x: 0, y: 0 }, width: 100, height: 100 } },
        },
        connectionReferences: {},
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v2', runAfter: {} },
            Step_B: { type: 'Compose', inputs: 'b', runAfter: {} },
          },
        },
        parameters: { myParam: { type: 'String', value: 'v2' } },
        notes: {
          'note-1': { content: 'v2', color: '#fff', metadata: { position: { x: 0, y: 0 }, width: 100, height: 100 } },
        },
        connectionReferences: {},
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      const pendingGen = advanceGraphLoadGeneration('full');
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);

      await store.dispatch(revertCompareNode({ nodeId: 'Step_A' }) as any);
      await store.dispatch(revertCompareRunAfter({ nodeId: 'Step_B' }) as any);
      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'myParam' }) as any);
      await store.dispatch(revertCompareNote({ noteId: 'note-1' }) as any);

      // No revert mutated state, started a history transaction, or saved undo snapshots
      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(0);
      expect(store.getState().undoRedo.past).toHaveLength(0);
      expect((store.getState().workflow.operations.Step_A as any)?.inputs).toBe('v2');
      expect((store.getState().workflow.operations.Step_B as LogicAppsV2.ActionDefinition)?.runAfter).toEqual({});
      expect(store.getState().workflowParameters.definitions.myParam?.value).toBe('v2');
      expect(store.getState().notes.notes['note-1']?.content).toBe('v2');

      // An untagged metadata hydration write completes unobstructed
      store.dispatch(initializeOperationInfo({ id: 'Step_A', connectorId: 'c', operationId: 'compose', type: 'Compose' }));
      expect(store.getState().operations.operationInfo.Step_A?.operationId).toBe('compose');
      markGraphLoadGenerationReady(pendingGen);
    });

    it('clears queued Foundry updates when reverting added or modified nodes and restores/clears them on Undo/Redo (Round 11)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Keep_Agent: { type: 'Compose', inputs: 'keep', runAfter: {} },
            Modified_Agent: { type: 'Compose', inputs: 'v1', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Keep_Agent: { type: 'Compose', inputs: 'keep', runAfter: {} },
            Modified_Agent: { type: 'Compose', inputs: 'v2', runAfter: {} },
            Added_Agent: { type: 'Compose', inputs: 'new', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      try {
        restorePendingFoundryUpdates({});
        const store = buildTestStore(draft, prod, { withHistoryGuard: true });
        setPendingFoundryUpdate('Added_Agent', {
          projectEndpoint: 'https://foundry.example/proj',
          agentId: 'agent-added',
          updates: { model: 'gpt-4o' },
        });
        setPendingFoundryUpdate('Keep_Agent', {
          projectEndpoint: 'https://foundry.example/proj',
          agentId: 'agent-keep',
          updates: { model: 'gpt-4o-mini' },
        });
        setPendingFoundryUpdate('Modified_Agent', {
          projectEndpoint: 'https://foundry.example/proj',
          agentId: 'agent-mod',
          updates: { instructions: 'updated' },
        });

        // Reverting an added node clears its queued Foundry update without touching unrelated agents
        await store.dispatch(revertCompareNode({ nodeId: 'Added_Agent' }) as any);
        expect(getPendingFoundryUpdate('Added_Agent')).toBeUndefined();
        expect(getPendingFoundryUpdate('Keep_Agent')?.agentId).toBe('agent-keep');
        expect(getPendingFoundryUpdate('Modified_Agent')?.agentId).toBe('agent-mod');

        // Undo restores the reverted node's queued Foundry update; Redo discards it again
        await store.dispatch(onUndoClick() as any);
        expect(getPendingFoundryUpdate('Added_Agent')?.agentId).toBe('agent-added');
        expect(getPendingFoundryUpdate('Keep_Agent')?.agentId).toBe('agent-keep');

        await store.dispatch(onRedoClick() as any);
        expect(getPendingFoundryUpdate('Added_Agent')).toBeUndefined();
        expect(getPendingFoundryUpdate('Keep_Agent')?.agentId).toBe('agent-keep');

        // Reverting a modified node also clears its queued Foundry update, and Undo restores it
        await store.dispatch(revertCompareNode({ nodeId: 'Modified_Agent' }) as any);
        expect(getPendingFoundryUpdate('Modified_Agent')).toBeUndefined();
        expect(getPendingFoundryUpdate('Keep_Agent')?.agentId).toBe('agent-keep');

        await store.dispatch(onUndoClick() as any);
        expect(getPendingFoundryUpdate('Modified_Agent')?.agentId).toBe('agent-mod');
      } finally {
        restorePendingFoundryUpdates({});
      }
    });

    it('reports active graph metadata as not ready while a non-structural revert history transaction is in flight (Round 12)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_A: { type: 'Compose', inputs: 'v2', runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);

      let releaseManifest!: () => void;
      const manifestDeferred = new Promise<void>((resolve) => {
        releaseManifest = resolve;
      });
      const composeManifest = {
        properties: {
          iconUri: '',
          brandColor: '#000000',
          inputs: {
            type: 'object',
            properties: {
              inputs: { type: 'any', title: 'Inputs' },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          settings: { trackedProperties: {} },
        },
      };
      getReactQueryClient().clear();
      InitOperationManifestService({
        isSupported: (type: string) => type.toLowerCase() === 'compose',
        isBuiltInConnector: () => true,
        getOperationInfo: vi.fn().mockResolvedValue({
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'compose-round12-deferred',
        }),
        getOperationManifest: vi.fn().mockImplementation(async () => {
          await manifestDeferred;
          return composeManifest;
        }),
        getOperation: vi.fn(),
      } as any);
      store.dispatch(
        initializeOperationInfo({
          id: 'Step_A',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'compose-round12-deferred',
          type: 'Compose',
        })
      );

      const revertPromise = store.dispatch(revertCompareNode({ nodeId: 'Step_A' }) as any);

      try {
        // Yield microtasks so beginHistoryTransaction + updateNodeFromCodeView start and pause on manifest fetch
        await new Promise((r) => setTimeout(r, 10));
        expect(store.getState().undoRedo.activeHistoryTransactions).toBeGreaterThan(0);
        expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(false);
      } finally {
        releaseManifest();
      }
      await revertPromise;

      expect(store.getState().undoRedo.activeHistoryTransactions).toBe(0);
      expect(isActiveGraphMetadataReady(store.getState() as any)).toBe(true);
      expect((store.getState().workflow.operations.Step_A as any)?.inputs).toBe('v1');
    });

    it('refuses to reparent a moved action into a baseline container replaced with a non-container or incompatible container (Round 12)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: {
              type: 'Scope',
              actions: {
                Target: { type: 'Compose', inputs: 'prod-val', runAfter: {} },
              },
              runAfter: {},
            },
            Scope_B: {
              type: 'Scope',
              actions: {},
              runAfter: { Scope_A: ['Succeeded'] },
            },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draftWithComposeReplacement: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: {
              type: 'Compose',
              inputs: 'replaced-with-leaf',
              runAfter: {},
            },
            Scope_B: {
              type: 'Scope',
              actions: {
                Target: { type: 'Compose', inputs: 'draft-val', runAfter: {} },
              },
              runAfter: { Scope_A: ['Succeeded'] },
            },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const store = buildTestStore(draftWithComposeReplacement, prod, { withHistoryGuard: true });
      expect(store.getState().compare.nodes.Target?.movedFromParent).toBe('Scope_A');
      expect(store.getState().workflow.nodesMetadata.Target?.graphId).toBe('Scope_B');

      // Reverting Target while Scope_A is a non-container Compose must be a safe no-op
      await store.dispatch(revertCompareNode({ nodeId: 'Target' }) as any);

      expect(store.getState().workflow.nodesMetadata.Target?.graphId).toBe('Scope_B');
      expect(store.getState().undoRedo.past).toHaveLength(0);
      const serialized = await serializeWorkflow(store.getState() as any, { skipValidation: true, ignoreNonCriticalErrors: true });
      expect((serialized.definition.actions as any)?.Scope_B?.actions?.Target).toBeDefined();
      expect((serialized.definition.actions as any)?.Scope_A?.actions).toBeUndefined();

      // Also verify reparentCompareNode defensively rejects targeting an OPERATION_NODE directly
      store.dispatch(reparentCompareNode({ nodeId: 'Target', targetGraphId: 'Scope_A' }));
      expect(store.getState().workflow.nodesMetadata.Target?.graphId).toBe('Scope_B');

      // Also verify incompatible container type replacement (Scope -> Switch) is rejected
      const draftWithSwitchReplacement: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Scope_A: {
              type: 'Switch',
              expression: '@triggerBody()',
              cases: { Case_1: { case: '1', actions: {} } },
              default: { actions: {} },
              runAfter: {},
            },
            Scope_B: {
              type: 'Scope',
              actions: {
                Target: { type: 'Compose', inputs: 'draft-val', runAfter: {} },
              },
              runAfter: { Scope_A: ['Succeeded'] },
            },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const switchStore = buildTestStore(draftWithSwitchReplacement, prod, { withHistoryGuard: true });
      await switchStore.dispatch(revertCompareNode({ nodeId: 'Target' }) as any);
      expect(switchStore.getState().workflow.nodesMetadata.Target?.graphId).toBe('Scope_B');
      expect(switchStore.getState().undoRedo.past).toHaveLength(0);
    });

    it('cleans up deleted descendants output and variable tokens on structural revert while preserving retained parent tokens and undo (Round 13)', async () => {
      getReactQueryClient().clear();
      const composeManifest = {
        properties: {
          connector: { id: 'connectionProviders/dataOperationNew', properties: { displayName: 'Data Operations' } },
          inputs: {
            type: 'object',
            properties: {
              inputs: { title: 'Inputs', type: 'any' },
            },
          },
          inputsLocation: ['inputs'],
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };
      const emptyManifest = {
        properties: {
          connector: { id: 'connectionProviders/control', properties: { displayName: 'Control' } },
          inputs: { type: 'object', properties: {} },
          outputs: { type: 'object', properties: {} },
          isInputsOptional: true,
          isOutputsOptional: true,
        },
      };
      InitOperationManifestService({
        isSupported: () => true,
        isBuiltInConnector: () => true,
        isAliasingSupported: () => false,
        getOperationInfo: async (definition: any) => {
          const type = String(definition?.type ?? '').toLowerCase();
          if (type === 'request') {
            return { connectorId: 'connectionProviders/request', operationId: 'requestRound13TokenCleanup' };
          }
          if (type === 'scope') {
            return { connectorId: 'connectionProviders/control', operationId: 'scopeRound13TokenCleanup' };
          }
          if (type === 'initializevariable') {
            return { connectorId: 'connectionProviders/variable', operationId: 'initVarRound13TokenCleanup' };
          }
          return { connectorId: 'connectionProviders/dataOperationNew', operationId: 'composeRound13TokenCleanup' };
        },
        getOperationManifest: async (_connectorId: string, operationId: string) => {
          if (operationId.toLowerCase() === 'composeround13tokencleanup') {
            return composeManifest as any;
          }
          return emptyManifest as any;
        },
        getOperation: async () => ({ properties: {} }) as any,
      } as any);

      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_X: { type: 'Compose', inputs: 'baseline-compose', runAfter: {} },
            After: { type: 'Compose', inputs: "@{outputs('Step_X')}", runAfter: { Step_X: ['Succeeded'] } },
          },
        },
        connectionReferences: {},
        parameters: {},
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Step_X: {
              type: 'Scope',
              runAfter: {},
              actions: {
                Inner_Draft: { type: 'Compose', inputs: 'inner-val', runAfter: {} },
                Init_Var: {
                  type: 'InitializeVariable',
                  inputs: { variables: [{ name: 'myVar', type: 'string', value: 'hello' }] },
                  runAfter: {},
                },
              },
            },
            After: {
              type: 'Compose',
              inputs: "@{outputs('Step_X')}-@{outputs('Inner_Draft')}-@{variables('myVar')}",
              runAfter: { Step_X: ['Succeeded'] },
            },
          },
        },
        connectionReferences: {},
        parameters: {},
      };

      const emptyNodeParams = { parameterGroups: { default: { id: 'default', parameters: [] } } };
      const afterSegments = [
        {
          id: 'seg-parent',
          type: ValueSegmentType.TOKEN,
          value: "outputs('Step_X')",
          token: { key: 'outputs.$.body', name: 'outputs', tokenType: TokenType.OUTPUTS, actionName: 'Step_X' },
        },
        { id: 'seg-sep-1', type: ValueSegmentType.LITERAL, value: '-' },
        {
          id: 'seg-inner',
          type: ValueSegmentType.TOKEN,
          value: "outputs('Inner_Draft')",
          token: { key: 'outputs.$.body', name: 'outputs', tokenType: TokenType.OUTPUTS, actionName: 'Inner_Draft' },
        },
        { id: 'seg-sep-2', type: ValueSegmentType.LITERAL, value: '-' },
        {
          id: 'seg-var',
          type: ValueSegmentType.TOKEN,
          value: "variables('myVar')",
          token: { key: 'variables.$.myVar', name: 'myVar', tokenType: TokenType.VARIABLE },
        },
      ];

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeOperationInfo({
          id: 'manual',
          connectorId: 'connectionProviders/request',
          operationId: 'requestRound13TokenCleanup',
          type: 'Request',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Step_X',
          connectorId: 'connectionProviders/control',
          operationId: 'scopeRound13TokenCleanup',
          type: 'Scope',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Inner_Draft',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeRound13TokenCleanup',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'Init_Var',
          connectorId: 'connectionProviders/variable',
          operationId: 'initVarRound13TokenCleanup',
          type: 'InitializeVariable',
        })
      );
      store.dispatch(
        initializeOperationInfo({
          id: 'After',
          connectorId: 'connectionProviders/dataOperationNew',
          operationId: 'composeRound13TokenCleanup',
          type: 'Compose',
        })
      );
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'manual',
              nodeInputs: emptyNodeParams,
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Step_X',
              nodeInputs: emptyNodeParams,
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Inner_Draft',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        parameterKey: 'inputs.$',
                        parameterName: 'inputs',
                        info: { isDynamic: false },
                        label: 'Inputs',
                        required: false,
                        type: 'any',
                        value: [{ id: 'seg-inner-val', type: ValueSegmentType.LITERAL, value: 'inner-val' }],
                      },
                    ],
                  },
                },
              },
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Init_Var',
              nodeInputs: emptyNodeParams,
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'After',
              nodeInputs: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        id: 'inputs',
                        parameterKey: 'inputs.$',
                        parameterName: 'inputs',
                        info: { isDynamic: false },
                        label: 'Inputs',
                        required: false,
                        type: 'any',
                        value: afterSegments,
                        preservedValue: "@{outputs('Step_X')}-@{outputs('Inner_Draft')}-@{variables('myVar')}",
                      },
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
      store.dispatch(
        initializeTokensAndVariables({
          outputTokens: {
            Inner_Draft: { tokens: [], upstreamNodeIds: ['manual'] },
            Init_Var: { tokens: [], upstreamNodeIds: ['manual'] },
          },
          variables: {
            Init_Var: [{ name: 'myVar', type: 'string' }],
          },
        })
      );

      // Revert draft Scope Step_X back to baseline Compose
      const revertResult = await store.dispatch(revertCompareNode({ nodeId: 'Step_X' }) as any);
      expect(revertResult.error).toBeUndefined();

      // Single undo checkpoint kept
      expect(store.getState().undoRedo.past).toHaveLength(1);
      expect(store.getState().workflow.operations.Step_X?.type).toBe('Compose');
      expect(store.getState().workflow.operations.Inner_Draft).toBeUndefined();
      expect(store.getState().workflow.operations.Init_Var).toBeUndefined();
      expect(store.getState().tokens.variables.Init_Var).toBeUndefined();

      // Surviving action After had deleted descendants' output and variable tokens removed, while retaining Step_X
      const afterTokens = (store.getState().operations.inputParameters.After?.parameterGroups.default.parameters[0].value ?? [])
        .filter((seg) => seg.type === ValueSegmentType.TOKEN)
        .map((seg) => seg.value);
      expect(afterTokens).toEqual(["outputs('Step_X')"]);

      const serialized = await serializeWorkflow(store.getState() as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      const serializedAfterInputs = String((serialized.definition.actions?.After as any)?.inputs ?? '');
      expect(serializedAfterInputs).toContain("outputs('Step_X')");
      expect(serializedAfterInputs).not.toContain('Inner_Draft');
      expect(serializedAfterInputs).not.toContain('myVar');

      // Undo restores Scope, descendants, variable declarations, and all surviving action tokens
      await store.dispatch(onUndoClick() as any);
      expect(store.getState().workflow.operations.Step_X?.type).toBe('Scope');
      expect(store.getState().workflow.operations.Inner_Draft).toBeDefined();
      expect(store.getState().workflow.operations.Init_Var).toBeDefined();
      expect(store.getState().tokens.variables.Init_Var).toEqual([{ name: 'myVar', type: 'string' }]);
      const restoredTokens = (store.getState().operations.inputParameters.After?.parameterGroups.default.parameters[0].value ?? [])
        .filter((seg) => seg.type === ValueSegmentType.TOKEN)
        .map((seg) => seg.value);
      expect(restoredTokens).toEqual(["outputs('Step_X')", "outputs('Inner_Draft')", "variables('myVar')"]);
    });

    it('preserves baseline parameter tokens on removed nodes and descendants when deleting a workflow parameter (Round 14)', async () => {
      const prod: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Live_A: { type: 'Compose', inputs: "@parameters('Env')", runAfter: {} },
            Removed_B: { type: 'Compose', inputs: "@parameters('Env')", runAfter: { Live_A: ['Succeeded'] } },
            Removed_Scope: {
              type: 'Scope',
              runAfter: { Live_A: ['Succeeded'] },
              actions: {
                Removed_Child: { type: 'Compose', inputs: "@parameters('Env')", runAfter: {} },
              },
            },
          },
        },
        connectionReferences: {},
        parameters: {
          Env: { type: 'String', value: 'prod' },
        },
      };
      const draft: Workflow = {
        definition: {
          ...schemaHeader,
          triggers: { manual: { type: 'Request', kind: 'Http' } },
          actions: {
            Live_A: { type: 'Compose', inputs: "@parameters('Env')", runAfter: {} },
          },
        },
        connectionReferences: {},
        parameters: {
          Env: { type: 'String', value: 'prod' },
        },
      };

      const makeParamTokenInputs = (segId: string) => ({
        parameterGroups: {
          default: {
            id: 'default',
            parameters: [
              {
                id: 'inputs',
                parameterKey: 'inputs.$',
                parameterName: 'inputs',
                info: { isDynamic: false },
                label: 'Inputs',
                required: false,
                type: 'any',
                value: [
                  {
                    id: segId,
                    type: ValueSegmentType.TOKEN,
                    value: "parameters('Env')",
                    token: {
                      key: 'parameters.$.Env',
                      name: 'Env',
                      tokenType: TokenType.PARAMETER,
                    },
                  },
                ],
                preservedValue: "@parameters('Env')",
              },
            ],
          },
        },
      });

      const store = buildTestStore(draft, prod, { withHistoryGuard: true });
      store.dispatch(
        initializeNodes({
          nodes: [
            {
              id: 'Live_A',
              nodeInputs: makeParamTokenInputs('seg-live'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Removed_B',
              nodeInputs: makeParamTokenInputs('seg-removed-b'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
            {
              id: 'Removed_Child',
              nodeInputs: makeParamTokenInputs('seg-removed-child'),
              nodeOutputs: { outputs: {} },
              nodeDependencies: { inputs: {}, outputs: {} },
              settings: {},
            },
          ],
          clearExisting: false,
        })
      );

      // Delete live parameter Env while Removed_B and Removed_Scope/Removed_Child are removed baseline ghosts
      await store.dispatch(deleteWorkflowParameter('Env') as any);

      // Live_A had its Env token stripped, while removed baseline ghosts retained their baseline tokens
      expect(store.getState().operations.inputParameters.Live_A?.parameterGroups.default.parameters[0].value).toEqual([]);
      expect(store.getState().operations.inputParameters.Removed_B?.parameterGroups.default.parameters[0].value).toHaveLength(1);
      expect(store.getState().operations.inputParameters.Removed_B?.parameterGroups.default.parameters[0].value[0].value).toBe(
        "parameters('Env')"
      );
      expect(store.getState().operations.inputParameters.Removed_Child?.parameterGroups.default.parameters[0].value).toHaveLength(1);
      expect(store.getState().operations.inputParameters.Removed_Child?.parameterGroups.default.parameters[0].value[0].value).toBe(
        "parameters('Env')"
      );

      // Recompute compare diff so Env shows as removed, then revert Env and Removed_B
      await store.dispatch(recomputeCompareDiff() as any);
      await store.dispatch(revertCompareWorkflowParameter({ parameterId: 'Env' }) as any);
      await store.dispatch(revertCompareNode({ nodeId: 'Removed_B' }) as any);

      const serialized = await serializeWorkflow(store.getState() as any, {
        skipValidation: true,
        ignoreNonCriticalErrors: true,
      });
      expect((serialized.definition.actions?.Removed_B as any)?.inputs).toBe("@parameters('Env')");
    });
  });
});
