import constants from '../../common/constants';
import { isExpressionConnectionMapping, type Workflow } from '../../common/models/workflow';
import { getConnectionsApiAndMapping } from '../actions/bjsworkflow/connections';
import { updateWorkflowParameters } from '../actions/bjsworkflow/initialize';
import {
  deserializeCompareBaselineMetadata,
  initializeOperationMetadata,
  initializeDynamicDataInNodes,
} from '../actions/bjsworkflow/operationdeserializer';
import { getConnectionsQuery } from '../queries/connections';
import {
  clearCompareState,
  mergeCompareBaselineData,
  setCompareBaselineData,
  setCompareState,
  type CompareLabels,
} from '../state/compare/compareSlice';
import { initializeConnectionReferences } from '../state/connection/connectionSlice';
import { openCombineVariableModal } from '../state/modal/modalSlice';
import { initializeNotes } from '../state/notes/notesSlice';
import { ErrorLevel } from '../state/operation/errorLevel';
import { updateErrorDetails } from '../state/operation/operationMetadataSlice';
import { initializeStaticResultProperties } from '../state/staticresultschema/staticresultsSlice';
import type { WorkflowKind } from '../state/workflow/workflowInterfaces';
import { setCollapsedGraphIds } from '../state/workflow/workflowSlice';
import type { RootState } from '../store';
import { cloneCompareValue, diffNonWorkflowData, mergeDeserializedWorkflows } from '../utils/compare';
import { getConnectionReference } from '../utils/connectors/connections';
import { buildConnectionReferencesFromConnectionsParameter } from '../utils/connectors/connectionsParameter';
import { getCustomCodeFilesWithData, getLoadedCustomCodeFilesWithData } from '../utils/parameters/helper';
import { parseWorkflowKind } from '../utils/workflow';
import {
  advanceGraphLoadGeneration,
  areLiveOperationsInitialized,
  beginActivePasteOperation,
  endActivePasteOperation,
  getActiveGraphLoadGeneration,
  hasActivePasteOperations,
  invalidateGraphLoadGeneration,
  isGraphHydrationIdle,
  isGraphLoadGenerationReady,
  markGraphLoadGenerationReady,
  subscribeGraphLoadGeneration,
} from './graphLoadGeneration';
import type { DeserializedWorkflow } from './BJSWorkflow/BJSDeserializer';
import { Deserialize as BJSDeserialize } from './BJSWorkflow/BJSDeserializer';
import type { WorkflowNode } from './models/workflowNode';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import {
  deepCompareObjects,
  getRecordEntry,
  LOCAL_STORAGE_KEYS,
  LoggerService,
  Status,
  VARIABLE_EDITOR_MAX_VARIABLES,
  WORKFLOW_NODE_TYPES,
} from '@microsoft/logic-apps-shared';
import { createAsyncThunk, type Dispatch } from '@reduxjs/toolkit';
import { useSyncExternalStore } from 'react';
import { useSelector } from 'react-redux';

interface InitWorkflowPayload {
  deserializedWorkflow: DeserializedWorkflow;
  originalDefinition: LogicAppsV2.WorkflowDefinition;
  workflowKind?: WorkflowKind;
  loadGeneration?: number;
}

type DeferredGraphHydrationRunner = (dispatch: Dispatch, getState: () => RootState) => Promise<void>;
const pendingGraphHydrations = new Map<number, DeferredGraphHydrationRunner>();
const nonConnectionErrorLevels = Object.values(ErrorLevel).filter((level) => level !== ErrorLevel.Connection);

export const runDeferredGraphHydration = async (loadGeneration: number, dispatch: Dispatch, getState: () => RootState): Promise<void> => {
  const runner = pendingGraphHydrations.get(loadGeneration);
  pendingGraphHydrations.delete(loadGeneration);
  if (runner) {
    await runner(dispatch, getState);
  }
};

export const clearDeferredGraphHydration = (loadGeneration: number): void => {
  pendingGraphHydrations.delete(loadGeneration);
};

export {
  areLiveOperationsInitialized,
  beginActivePasteOperation,
  endActivePasteOperation,
  getActiveGraphLoadGeneration,
  invalidateGraphLoadGeneration,
};

const hasActiveHistoryTransactions = (rootState: RootState): boolean => (rootState.undoRedo?.activeHistoryTransactions ?? 0) > 0;

export const isActiveGraphMetadataReady = (rootState: RootState): boolean => {
  if (hasActivePasteOperations() || hasActiveHistoryTransactions(rootState)) {
    return false;
  }
  if (!isGraphLoadGenerationReady()) {
    return false;
  }
  return areLiveOperationsInitialized(rootState);
};

export const useIsActiveGraphMetadataReady = (): boolean => {
  const isHydrationIdle = useSyncExternalStore(subscribeGraphLoadGeneration, isGraphHydrationIdle, isGraphHydrationIdle);
  const liveInitialized = useSelector(areLiveOperationsInitialized);
  const inHistoryTransaction = useSelector(hasActiveHistoryTransactions);
  return isHydrationIdle && liveInitialized && !inHistoryTransaction;
};

export const initializeGraphState = createAsyncThunk<
  InitWorkflowPayload,
  {
    workflowDefinition: Workflow;
    runInstance: LogicAppsV2.RunInstanceDefinition | null | undefined;
    isMultiVariableEnabled?: boolean;
    compareWorkflow?: Workflow;
    compareLabels?: CompareLabels;
    deferHydration?: boolean;
    revertedOperationIds?: string[];
    preserveWorkflowParameters?: boolean;
    onMetadataReady?: () => void;
    onHydrationSettled?: () => void;
  },
  { state: RootState }
>(
  'parser/deserialize',
  async (
    graphState: {
      workflowDefinition: Workflow;
      runInstance: any;
      isMultiVariableEnabled?: boolean;
      compareWorkflow?: Workflow;
      compareLabels?: CompareLabels;
      deferHydration?: boolean;
      revertedOperationIds?: string[];
      preserveWorkflowParameters?: boolean;
      onMetadataReady?: () => void;
      onHydrationSettled?: () => void;
    },
    { getState, dispatch }
  ): Promise<InitWorkflowPayload> => {
    const {
      workflowDefinition,
      runInstance,
      isMultiVariableEnabled,
      compareWorkflow,
      compareLabels,
      deferHydration,
      revertedOperationIds,
      onMetadataReady,
      onHydrationSettled,
    } = graphState;
    const { workflow, designerOptions, compare, connections: previousConnections, customCode } = getState() as RootState;
    const spec = workflow.workflowSpec;
    pendingGraphHydrations.clear();
    const loadGeneration = advanceGraphLoadGeneration();
    const isStaleLoad = () => loadGeneration !== getActiveGraphLoadGeneration();
    const parsedWorkflowKind = workflowDefinition.kind ? parseWorkflowKind(workflowDefinition.kind) : undefined;
    const effectiveWorkflowKind = parsedWorkflowKind ?? workflow.workflowKind;
    const parsedCompareKind = compareWorkflow?.kind ? parseWorkflowKind(compareWorkflow.kind) : undefined;
    const effectiveCompareKind = parsedCompareKind ?? effectiveWorkflowKind;

    if (spec === undefined) {
      throw new Error('Trying to import workflow without specifying the workflow type');
    }
    if (spec === 'BJS') {
      const traceId = LoggerService().startTrace({
        name: 'Initialize Graph State',
        action: 'initializeGraphState',
        source: 'ParseReduxAction.ts',
      });

      getConnectionsQuery();

      const { definition, connectionReferences, parameters, notes } = workflowDefinition;
      const isCompareMode = Boolean(compareWorkflow?.definition);
      // Check if there are sequential initialize variable actions (skip in compare mode to preserve exact draft diff)
      const hasSequentialVars = !isCompareMode && isMultiVariableEnabled && detectSequentialInitializeVariables(definition);
      let selectedDefinition = definition;

      if (hasSequentialVars) {
        const savedChoice = localStorage.getItem(LOCAL_STORAGE_KEYS.COMBINE_INITIALIZE_VARIABLES);
        if (savedChoice !== null) {
          const useCombined = JSON.parse(savedChoice);
          if (useCombined) {
            selectedDefinition = combineSequentialInitializeVariables(definition);
          }
        } else {
          const useCombined = await new Promise<boolean>((resolve) => {
            dispatch(openCombineVariableModal({ resolve }));
          });

          if (useCombined) {
            selectedDefinition = combineSequentialInitializeVariables(definition);
          }
        }
      }

      // For Consumption workflows, connectionReferences may be empty because connections
      // are stored in parameters.$connections.value instead. Build connectionReferences from
      // $connections so that operation deserialization can resolve connector metadata.
      const prodConnectionReferences = isCompareMode
        ? {
            ...(compareWorkflow?.connectionReferences ?? {}),
            ...(Object.keys(compareWorkflow?.connectionReferences ?? {}).length === 0
              ? buildConnectionReferencesFromConnectionsParameter(compareWorkflow?.parameters?.['$connections']?.value)
              : {}),
          }
        : {};
      const draftConnectionReferences = {
        ...(connectionReferences ?? {}),
        ...(Object.keys(connectionReferences ?? {}).length === 0
          ? buildConnectionReferencesFromConnectionsParameter(workflowDefinition.parameters?.['$connections']?.value)
          : {}),
      };

      let deserializedWorkflow: DeserializedWorkflow;
      let prodDeserializedForCompare: DeserializedWorkflow | undefined;
      let baselineCompareNodeIds: Set<string> = new Set();
      let dynamicBaselineNodeIds: Set<string> = new Set();
      if (isCompareMode && compareWorkflow) {
        const isEditableCompare = !(designerOptions.readOnly || designerOptions.isMonitoringView);
        const draftDeserialized = BJSDeserialize(
          selectedDefinition,
          null,
          isEditableCompare,
          workflowDefinition.kind ?? effectiveWorkflowKind
        );
        const prodDeserialized = BJSDeserialize(
          compareWorkflow.definition,
          null,
          false,
          compareWorkflow.kind ?? workflowDefinition.kind ?? effectiveCompareKind
        );
        const previousBaselineFlattened = flattenWorkflowNodes(compare?.baselineDeserialized?.graph?.children || []);
        updateChildrenDimensions(prodDeserialized.graph?.children || [], previousBaselineFlattened);
        const { diff } = mergeDeserializedWorkflows(draftDeserialized, prodDeserialized, { customCode });
        // Keep Redux workflow/operations/connections/notes/parameters 100% pure Draft;
        // removed baseline ghosts are projected at the selector/layout layer from compare.baselineDeserialized.
        deserializedWorkflow = draftDeserialized;
        prodDeserializedForCompare = prodDeserialized;
        baselineCompareNodeIds = new Set(
          Object.values(diff.nodes)
            .filter((node) => node.status === 'modified' || node.status === 'unchanged' || node.status === 'removed')
            .map((node) => node.nodeId)
        );
        dynamicBaselineNodeIds = new Set(
          Object.values(diff.nodes)
            .filter((node) => node.status === 'modified' || node.status === 'removed')
            .map((node) => node.nodeId)
        );
        const nonWorkflowDiff = diffNonWorkflowData({
          draftNotes: notes,
          prodNotes: compareWorkflow.notes,
          draftParameters: parameters,
          prodParameters: compareWorkflow.parameters,
          draftConnectionReferences,
          prodConnectionReferences,
        });
        dispatch(
          setCompareState({
            isCompareView: true,
            diff,
            nonWorkflowDiff,
            labels: compareLabels,
            baselineWorkflow: compareWorkflow,
            baselineDeserialized: prodDeserialized,
          })
        );
      } else {
        dispatch(clearCompareState());
        deserializedWorkflow = BJSDeserialize(
          selectedDefinition,
          runInstance,
          !(designerOptions.readOnly || designerOptions.isMonitoringView),
          workflowDefinition.kind
        );
      }

      // For situations where there is an existing workflow, respect the node dimensions so that they are not reset
      const previousGraphFlattened = flattenWorkflowNodes(workflow.graph?.children || []);
      updateChildrenDimensions(deserializedWorkflow?.graph?.children || [], previousGraphFlattened);

      dispatch(initializeConnectionReferences(draftConnectionReferences));
      dispatch(initializeStaticResultProperties(deserializedWorkflow.staticResults ?? {}));
      if (!graphState.preserveWorkflowParameters) {
        updateWorkflowParameters(parameters ?? {}, dispatch);
      }
      dispatch(initializeNotes(notes ?? {}));

      // If host option has 'collapseGraphsByDefault' set to true, collapse all graphs
      const collapseGraphsByDefaultFlag = designerOptions?.hostOptions?.collapseGraphsByDefault;
      if (collapseGraphsByDefaultFlag) {
        const allGraphIds: string[] = [];
        const collapseGraphs = (graph: WorkflowNode) => {
          if (graph.children && graph.type !== WORKFLOW_NODE_TYPES.HIDDEN_NODE) {
            // Don't collapse agent loops - they should always be expanded by default
            const isAgentLoop = graph.id && deserializedWorkflow.actionData[graph.id]?.type?.toLowerCase() === 'agent';
            if (!isAgentLoop) {
              allGraphIds.push(graph.id);
            }
            graph.children.forEach(collapseGraphs);
          }
        };
        collapseGraphs(deserializedWorkflow.graph);
        dispatch(setCollapsedGraphIds(allGraphIds));
      }

      const { connections } = getState();

      const runHydration: DeferredGraphHydrationRunner = async (hydrationDispatch, hydrationGetState) => {
        const guardedDispatch: Dispatch = ((action: any) => {
          if (isStaleLoad()) {
            return action;
          }
          return hydrationDispatch(action);
        }) as Dispatch;

        try {
          if (isStaleLoad()) {
            LoggerService().endTrace(traceId, { status: Status.Success });
            return;
          }
          const previousErrors = isCompareMode && deferHydration ? hydrationGetState().operations.errors : undefined;
          if (previousErrors) {
            const liveOperations = deserializedWorkflow.actionData;
            const revertedIds = new Set(revertedOperationIds);
            for (const id of Object.keys(previousErrors)) {
              if (!getRecordEntry(liveOperations, id)) {
                guardedDispatch(updateErrorDetails({ id, clear: true }));
              } else if (revertedIds.has(id)) {
                guardedDispatch(updateErrorDetails({ id, clearLevels: nonConnectionErrorLevels }));
              }
            }
            // Renaming alone doesn't repair connection setup or identity errors. Move these to
            // the new ID and let hydration refresh validator-owned errors against the live mapping.
            for (const [id, renamedId] of Object.entries(workflow.idReplacements)) {
              const connectionError = getRecordEntry(previousErrors, id)?.[ErrorLevel.Connection];
              if (connectionError && renamedId !== id && getRecordEntry(liveOperations, renamedId) && !revertedIds.has(renamedId)) {
                guardedDispatch(updateErrorDetails({ id: renamedId, errorInfo: connectionError }));
              }
            }
          }
          const customCodeWithData = getCustomCodeFilesWithData(hydrationGetState().customCode);
          await Promise.all([
            initializeOperationMetadata(
              deserializedWorkflow,
              connections.connectionReferences,
              parameters ?? {},
              customCodeWithData,
              effectiveWorkflowKind,
              guardedDispatch
            ),
            getConnectionsApiAndMapping(deserializedWorkflow, guardedDispatch),
          ]);
          if (isStaleLoad()) {
            LoggerService().endTrace(traceId, { status: Status.Success });
            return;
          }
          if (previousErrors && revertedOperationIds?.length) {
            // Metadata hydration can rebuild action errors, but only a changed binding makes an
            // independently reported connection error obsolete.
            const currentConnections = hydrationGetState().connections;
            for (const id of revertedOperationIds) {
              const previousError = getRecordEntry(previousErrors, id)?.[ErrorLevel.Connection];
              const currentError = getRecordEntry(hydrationGetState().operations.errors, id)?.[ErrorLevel.Connection];
              const operation = getRecordEntry(deserializedWorkflow.actionData, id);
              if (!previousError || currentError !== previousError || !operation) {
                continue;
              }
              const previousOperation = getRecordEntry(workflow.operations, id);
              const previousMapping = getRecordEntry(previousConnections.connectionsMapping, id);
              const currentMapping = getRecordEntry(currentConnections.connectionsMapping, id);
              if (
                previousOperation?.type !== operation.type ||
                previousOperation?.kind !== operation.kind ||
                (previousMapping !== currentMapping &&
                  (!isExpressionConnectionMapping(previousMapping) ||
                    !isExpressionConnectionMapping(currentMapping) ||
                    !deepCompareObjects(previousMapping, currentMapping))) ||
                !deepCompareObjects(getConnectionReference(previousConnections, id), getConnectionReference(currentConnections, id))
              ) {
                guardedDispatch(updateErrorDetails({ id, clearLevels: [ErrorLevel.Connection] }));
              }
            }
          }
          markGraphLoadGenerationReady(loadGeneration);
          onMetadataReady?.();
          if (isCompareMode && prodDeserializedForCompare && baselineCompareNodeIds.size > 0) {
            const baselineConnectionReferences =
              compareWorkflow?.connectionReferences !== undefined || Object.keys(prodConnectionReferences).length > 0
                ? prodConnectionReferences
                : connections.connectionReferences;
            const baselineData = await deserializeCompareBaselineMetadata(
              prodDeserializedForCompare,
              baselineCompareNodeIds,
              baselineConnectionReferences,
              compareWorkflow?.parameters ?? parameters ?? {},
              getLoadedCustomCodeFilesWithData(hydrationGetState().customCode),
              effectiveCompareKind,
              dynamicBaselineNodeIds
            );
            if (isStaleLoad()) {
              LoggerService().endTrace(traceId, { status: Status.Success });
              return;
            }
            guardedDispatch(setCompareBaselineData(baselineData));
          }
          if (!designerOptions.hostOptions?.skipDynamicDataInitialization) {
            await initializeDynamicDataInNodes(hydrationGetState, guardedDispatch);
          }
          if (isStaleLoad()) {
            LoggerService().endTrace(traceId, { status: Status.Success });
            return;
          }
          if (isCompareMode) {
            const postDynamicState = hydrationGetState();
            if (postDynamicState.compare?.isCompareView && !postDynamicState.workflow.isDirty) {
              const refreshedBeforeInputs: Record<string, (typeof postDynamicState.operations.inputParameters)[string]> = {};
              const refreshedBeforeSettings: Record<string, (typeof postDynamicState.operations.settings)[string]> = {};
              for (const [nodeId, nodeDiff] of Object.entries(postDynamicState.compare.nodes)) {
                if (nodeDiff.status !== 'unchanged') {
                  continue;
                }
                const currentInputs = getRecordEntry(postDynamicState.operations.inputParameters, nodeId);
                if (currentInputs) {
                  refreshedBeforeInputs[nodeId] = cloneCompareValue(currentInputs);
                }
                const currentSettings = getRecordEntry(postDynamicState.operations.settings, nodeId);
                if (currentSettings) {
                  refreshedBeforeSettings[nodeId] = cloneCompareValue(currentSettings);
                }
              }
              if (Object.keys(refreshedBeforeInputs).length > 0 || Object.keys(refreshedBeforeSettings).length > 0) {
                guardedDispatch(
                  mergeCompareBaselineData({
                    beforeInputParameters: refreshedBeforeInputs,
                    beforeSettings: refreshedBeforeSettings,
                  })
                );
              }
            }
          }

          LoggerService().endTrace(traceId, { status: Status.Success });
        } catch (error) {
          LoggerService().endTrace(traceId, { status: Status.Failure, data: error instanceof Error ? error : undefined });
        } finally {
          onHydrationSettled?.();
        }
      };

      if (deferHydration) {
        pendingGraphHydrations.set(loadGeneration, runHydration);
      } else {
        // Schedule after initializeGraphState.fulfilled commits workflow state to Redux.
        Promise.resolve().then(() => runHydration(dispatch, getState as () => RootState));
      }

      return { deserializedWorkflow, originalDefinition: definition, workflowKind: parsedWorkflowKind, loadGeneration };
    }
    if (spec === 'CNCF') {
      throw new Error('Spec not implemented.');
    }
    throw new Error('Invalid Workflow Spec');
  }
);

export function updateChildrenDimensions(currentChildren: WorkflowNode[], previousChildren: WorkflowNode[]) {
  for (const node of currentChildren) {
    const previousNode = previousChildren.find((item) => item.id === node.id);
    if (previousNode?.height && previousNode?.width) {
      node.height = previousNode.height;
      node.width = previousNode.width;
      if (previousNode.dimensionsObserved) {
        node.dimensionsObserved = true;
      }
    }
    updateChildrenDimensions(node.children || [], previousChildren);
  }
}

export function flattenWorkflowNodes(nodes: WorkflowNode[]): WorkflowNode[] {
  const result: WorkflowNode[] = [];

  for (const node of nodes) {
    if (node.children) {
      const flattenedChildren = flattenWorkflowNodes(node.children);
      result.push(...flattenedChildren);
    }

    // make a copy of the current node before modifying its children
    const nodeCopy = { ...node };
    nodeCopy.children = undefined;
    result.push(nodeCopy);
  }

  return result;
}

export { buildConnectionReferencesFromConnectionsParameter };

export const detectSequentialInitializeVariables = (definition: LogicAppsV2.WorkflowDefinition): boolean => {
  const actions = definition.actions || {};
  let foundSequential = false;

  Object.entries(actions).forEach(([_actionName, action]) => {
    if (action?.type === constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE && action?.runAfter) {
      const runAfterKeys = Object.keys(action.runAfter);
      if (runAfterKeys.length === 1) {
        const prevActionName = runAfterKeys[0];
        const prevAction = actions[prevActionName];
        if (prevAction?.type === constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE) {
          foundSequential = true;
        }
      }
    }
  });

  return foundSequential;
};

/**
 * Checks if a variable value contains references to other variables.
 * Detects variables() calls in any context including:
 * - Direct references: @variables('name') or @{variables('name')}
 * - Nested in expressions: @{substring(variables('name'), ...)}
 * - Inside other functions: @{length(variables('name'))}
 */
export const hasVariableReference = (value: any): boolean => {
  if (typeof value === 'string') {
    // Check for variable(s)(...) anywhere in the string, including nested in expressions.
    // This catches @variable('x'), @variables('x'), @{variables('x')}, and @{substring(variables('x'), ...)} etc.
    const variableReferencePattern = /\bvariables?\s*\(/i;
    return variableReferencePattern.test(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasVariableReference(item));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some((v) => hasVariableReference(v));
  }
  return false;
};

export const combineSequentialInitializeVariables = (definition: LogicAppsV2.WorkflowDefinition): LogicAppsV2.WorkflowDefinition => {
  if (!definition.actions) {
    return definition;
  }
  const actionsCopy = { ...definition.actions };
  const mergedActions: Record<string, any> = {};
  const actionsToRemove = new Set<string>();

  // we'll do a traversal of the actions to find the bottom-most InitializeVariable actions
  const bottomMostActions = Object.keys(actionsCopy).filter((actionName) => {
    const action = actionsCopy[actionName];
    if (action?.type !== constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE) {
      return false;
    }

    // Check if this action is used as a runAfter dependency by another InitializeVariable action
    return !Object.values(actionsCopy).some(
      (otherAction) =>
        otherAction.runAfter &&
        Object.keys(otherAction.runAfter).includes(actionName) &&
        otherAction.type === constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE
    );
  });

  // Only iterate through these actions to ensure we aren't repeating the same sequence
  bottomMostActions.forEach((bottomActionName) => {
    let currentName = bottomActionName;
    let currentAction = actionsCopy[currentName] as LogicAppsV2.InitializeVariableAction;

    const mergedVariables: any[] = [];
    const sequenceActionsToRemove = new Set<string>();
    let trackedProperties: Record<string, any> = {};

    let topMostRunAfter = currentAction.runAfter;

    // DFS upwards each sequence starting from each bottom-most initialize action until we reach the top of the sequence
    while (
      currentAction?.type === constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE &&
      currentAction.runAfter &&
      Object.keys(currentAction.runAfter).length === 1
    ) {
      const prevActionName = Object.keys(currentAction.runAfter)[0];
      const prevAction = actionsCopy[prevActionName];

      if (prevAction?.type !== constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE) {
        break;
      }

      // Add current action's variables to the start to maintain order of variables
      mergedVariables.unshift(...currentAction.inputs.variables);

      if (currentAction.trackedProperties) {
        trackedProperties = { ...trackedProperties, ...currentAction.trackedProperties };
      }

      // Mark for removal and move upwards
      sequenceActionsToRemove.add(currentName);
      currentName = prevActionName;
      currentAction = prevAction as LogicAppsV2.InitializeVariableAction;
      topMostRunAfter = currentAction.runAfter;
    }

    // Add the top-most action's variables
    if (currentAction?.inputs?.variables) {
      mergedVariables.unshift(...currentAction.inputs.variables);
    }

    // Add the top-most action's trackedProperties
    if (currentAction?.trackedProperties) {
      trackedProperties = { ...trackedProperties, ...currentAction.trackedProperties };
    }

    sequenceActionsToRemove.add(currentName);

    // If the merged variables exceed the maximum limit, don't combine this sequence
    if (mergedVariables.length > VARIABLE_EDITOR_MAX_VARIABLES) {
      return;
    }

    // If any variable value references another variable, don't combine this sequence (not supported by backend)
    const hasVariableReferences = mergedVariables.some((variable) => hasVariableReference(variable.value));
    if (hasVariableReferences) {
      return;
    }

    // Check if any action in the sequence (except the bottom-most) is referenced by other actions outside the sequence
    // This prevents breaking runAfter references when we remove actions from the sequence
    const isReferencedByExternalActions = Array.from(sequenceActionsToRemove).some((actionName) => {
      if (actionName === bottomActionName) {
        return false; // Bottom-most action is okay to be referenced since it won't be removed
      }

      // Check if any action (that we're not removing) references this action
      return Object.entries(actionsCopy).some(([otherActionName, otherAction]) => {
        if (sequenceActionsToRemove.has(otherActionName)) {
          return false; // Actions we're removing don't count
        }

        return otherAction.runAfter && Object.keys(otherAction.runAfter).includes(actionName);
      });
    });

    if (isReferencedByExternalActions) {
      return;
    }

    // Store the merged action under the bottom-most action name, so that subsequent runAfters are preserved
    // Eric - I had tried to rename the mergedActionName to something that would combine the names of the actions being merged,
    // but even after updating runAfter references, it was still causing some infinite loop, so I'm just using the bottom-most action name for now
    mergedActions[bottomActionName] = {
      type: constants.SERIALIZED_TYPE.INITIALIZE_VARIABLE,
      inputs: { variables: mergedVariables },
      runAfter: topMostRunAfter,
    };

    // Only add trackedProperties if there are any
    if (Object.keys(trackedProperties).length > 0) {
      mergedActions[bottomActionName].trackedProperties = trackedProperties;
    }

    // Add this sequence's actions to the global removal set
    sequenceActionsToRemove.forEach((name) => actionsToRemove.add(name));
  });

  // Remove the original sequential actions
  actionsToRemove.forEach((name) => delete actionsCopy[name]);

  // Merge the new action back into the definition
  return { ...definition, actions: { ...actionsCopy, ...mergedActions } };
};
