import type { Workflow, WorkflowParameter } from '../../../../common/models/workflow';
import {
  clearDeferredGraphHydration,
  getActiveGraphLoadGeneration,
  initializeGraphState,
  isActiveGraphMetadataReady,
  runDeferredGraphHydration,
} from '../../../parsers/ParseReduxAction';
import { reconcileGraphSettingsValidation } from '../../../../ui/settings/validation/validation';
import { bumpCompareRevertVersion } from '../../../state/compare/compareSlice';
import { restoreCustomCodeFiles } from '../../../state/customcode/customcodeSlice';
import { isWorkflowEditLocked } from '../../../state/designerOptions/workflowEditLock';
import { deleteNote, restoreNote } from '../../../state/notes/notesSlice';
import { changePanelNode, clearPanel } from '../../../state/panel/panelSlice';
import { beginHistoryTransaction, endHistoryTransaction } from '../../../state/undoRedo/undoRedoSlice';
import type { WorkflowKind } from '../../../state/workflow/workflowInterfaces';
import { setIsWorkflowDirty } from '../../../state/workflow/workflowSlice';
import { replaceParameter, type WorkflowParameterDefinition } from '../../../state/workflowparameters/workflowparametersSlice';
import type { AppDispatch, RootState } from '../../../store';
import {
  cloneCompareValue as clone,
  collectDefinitionNodeIds,
  collectDefinitionScriptFiles,
  findNodeLocationInDefinition,
  isRevertibleCompareNode,
  patchWorkflowRevertCodeFile,
  patchWorkflowRevertNode,
  patchWorkflowRevertRunAfter,
  patchWorkflowRevertVariables,
  type RevertPatchResult,
} from '../../../utils/compare';
import { withHistoryTransaction } from '../../../utils/middleware';
import { getCustomCodeFilesWithData, getOperationScriptFileName } from '../../../utils/customCodeFiles';
import { deleteWorkflowParameter } from '../delete';
import { reconcilePendingFoundryUpdates } from '../foundryUpdates';
import { serializeWorkflow } from '../serializer';
import { storeStateToUndoRedoHistory } from '../undoRedo';
import { recomputeCompareDiff } from './recomputeDiff';
import { UIConstants } from '@microsoft/designer-ui';
import { equals, getRecordEntry, guid, LogEntryLevel, LoggerService, removeIdTag } from '@microsoft/logic-apps-shared';
import { createAsyncThunk } from '@reduxjs/toolkit';

const createRevertStalenessCheck = (getState: () => unknown, baselineWorkflow: Workflow | undefined) => {
  let expectedLoadGeneration = getActiveGraphLoadGeneration();
  const isStale = () => {
    const current = getState() as RootState;
    return (
      getActiveGraphLoadGeneration() !== expectedLoadGeneration ||
      !current.compare?.isCompareView ||
      (baselineWorkflow !== undefined && current.compare.baselineWorkflow !== baselineWorkflow)
    );
  };
  isStale.setExpectedLoadGeneration = (nextGeneration: number) => {
    expectedLoadGeneration = nextGeneration;
  };
  isStale.canCommit = () => !isStale() && !isWorkflowEditLocked((getState() as RootState).designerOptions);
  return isStale;
};

const canExecuteCompareRevert = (rootState: RootState): boolean => {
  const { compare, designerOptions, undoRedo } = rootState;
  return Boolean(
    compare?.isCompareView &&
      compare.baselineWorkflow &&
      !isWorkflowEditLocked(designerOptions) &&
      isActiveGraphMetadataReady(rootState) &&
      (undoRedo.activeHistoryTransactions ?? 0) === 0
  );
};

const applyWorkflowRevertPatch = async ({
  nodeId,
  actionType,
  patchFn,
  clearFoundryUpdates = false,
  getState,
  dispatch,
  requestId,
}: {
  nodeId: string;
  actionType: string;
  patchFn: (draftWorkflow: Workflow, baselineWorkflow: Workflow, draftNodeId: string) => RevertPatchResult;
  clearFoundryUpdates?: boolean;
  getState: () => unknown;
  dispatch: AppDispatch;
  requestId: string;
}): Promise<void> => {
  const rootState = getState() as RootState;
  const baselineWorkflow = rootState.compare.baselineWorkflow;
  if (!baselineWorkflow) {
    return;
  }

  const isStale = createRevertStalenessCheck(getState, baselineWorkflow);
  const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as AppDispatch;
  const prevSelectedNodeId = rootState.panel.operationContent.selectedNodeId;
  const wasOperationPanelOpen = rootState.panel.currentPanelMode === 'Operation';
  let deferredLoadGeneration: number | undefined;
  let restoredScripts = false;

  txDispatch(beginHistoryTransaction());
  try {
    const serialized = await serializeWorkflow(rootState, {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
    if (!isStale.canCommit()) {
      return;
    }

    const latestState = getState() as RootState;
    const currentDraftWorkflow: Workflow = {
      ...serialized,
      connectionReferences: {
        ...(latestState.connections.connectionReferences ?? {}),
        ...(serialized.connectionReferences ?? {}),
      },
      notes: latestState.notes.notes,
      kind: (serialized.kind ?? latestState.workflow.workflowKind) as WorkflowKind | undefined,
    };

    const draftNodeId = getRecordEntry(latestState.workflow.idReplacements, nodeId) ?? nodeId;
    const patchResult = patchFn(currentDraftWorkflow, baselineWorkflow, draftNodeId);
    if (!patchResult.changed && !patchResult.restoreScriptContents) {
      if (patchResult.blockedByIdCollision) {
        LoggerService().log({
          level: LogEntryLevel.Warning,
          area: actionType,
          message: 'Compare revert was blocked because it would create duplicate operation IDs.',
        });
      } else if (patchResult.blockedByUntilLimit !== undefined) {
        LoggerService().log({
          level: LogEntryLevel.Warning,
          area: actionType,
          message: 'Compare revert was blocked because it would leave an Until loop without a count or timeout.',
          args: [patchResult.blockedByUntilLimit],
        });
      } else if (patchResult.blockedBySettingReference !== undefined) {
        LoggerService().log({
          level: LogEntryLevel.Warning,
          area: actionType,
          message: 'Compare revert was blocked because a setting would reference a missing workflow dependency.',
          args: [patchResult.blockedBySettingReference],
        });
      }
      return;
    }

    const scriptsToRestore: ReturnType<typeof restoreCustomCodeFiles>['payload']['files'] = [];
    const draftScriptFiles = collectDefinitionScriptFiles(currentDraftWorkflow.definition);
    const patchedScriptFiles = collectDefinitionScriptFiles(patchResult.workflow.definition);
    const liveScripts = getCustomCodeFilesWithData(latestState.customCode);
    const previousScript = getOperationScriptFileName(
      findNodeLocationInDefinition(currentDraftWorkflow.definition, draftNodeId)?.operation
    );
    const nextScript = getOperationScriptFileName(
      (
        findNodeLocationInDefinition(patchResult.workflow.definition, draftNodeId) ??
        findNodeLocationInDefinition(patchResult.workflow.definition, nodeId)
      )?.operation
    );
    const restoredFileName = previousScript !== nextScript ? nextScript : undefined;
    const previousFile = previousScript ? getRecordEntry(liveScripts, previousScript) : undefined;
    const restoredFile = restoredFileName ? getRecordEntry(liveScripts, restoredFileName) : undefined;
    const supersededFile =
      previousScript &&
      restoredFileName &&
      previousFile?.isModified &&
      (getRecordEntry(latestState.customCode.loadedFileData, previousScript) === undefined ||
        (restoredFile?.isDeleted && restoredFile.nodeId === previousFile.nodeId)) &&
      !patchedScriptFiles.has(previousScript)
        ? {
            name: previousScript,
            discardOnly: [...patchedScriptFiles.keys()].some((fileName) => equals(fileName, previousScript, true)),
          }
        : undefined;
    // Reverting an action or subtree can remove its last reference to a staged file.
    // Cancel that write without deleting a file that might be shared with another workflow.
    const unreferencedWrites = [...draftScriptFiles.keys()].filter((fileName) => {
      const file = getRecordEntry(liveScripts, fileName);
      return file?.isModified && !file.isDeleted && !patchedScriptFiles.has(fileName) && fileName !== supersededFile?.name;
    });
    for (const [fileName, scriptNodeId] of patchedScriptFiles) {
      const liveScript = getRecordEntry(liveScripts, fileName);
      const restoresContents = fileName === patchResult.restoreScriptContents;
      if (
        !restoresContents &&
        ((fileName !== restoredFileName && draftScriptFiles.has(fileName)) || (liveScript && !liveScript.isDeleted))
      ) {
        continue;
      }
      const fileData = getRecordEntry(latestState.customCode.loadedFileData, fileName);
      if (typeof fileData !== 'string') {
        const error = new Error('Compare cannot restore an action whose saved custom code file is unavailable.');
        LoggerService().log({ level: LogEntryLevel.Warning, area: actionType, message: error.message, args: [scriptNodeId] });
        throw error;
      }
      if (liveScript?.fileData !== fileData || liveScript.isDeleted) {
        scriptsToRestore.push({ nodeId: scriptNodeId, fileName, fileData });
      }
    }
    if (!patchResult.changed && scriptsToRestore.length === 0) {
      return;
    }

    if (!isStale.canCommit()) {
      return;
    }
    txDispatch(storeStateToUndoRedoHistory({ type: actionType, includeDefinition: true }));

    const beforeReloadGen = getActiveGraphLoadGeneration();
    isStale.setExpectedLoadGeneration(beforeReloadGen + 1);
    const initAction = await txDispatch(
      initializeGraphState({
        workflowDefinition: patchResult.workflow,
        runInstance: null,
        compareWorkflow: baselineWorkflow,
        compareLabels: latestState.compare.labels,
        deferHydration: true,
        revertedOperationIds: patchResult.revertedDraftIds,
        preserveWorkflowParameters: true,
      })
    );
    deferredLoadGeneration = (initAction as any)?.payload?.loadGeneration ?? getActiveGraphLoadGeneration();
    if (initializeGraphState.rejected.match(initAction) || isStale()) {
      return;
    }
    if (scriptsToRestore.length || supersededFile || unreferencedWrites.length) {
      txDispatch(restoreCustomCodeFiles({ files: scriptsToRestore, supersededFile, unreferencedWrites }));
      restoredScripts = true;
    }
    reconcilePendingFoundryUpdates(
      latestState.workflow.idReplacements,
      collectDefinitionNodeIds(patchResult.workflow.definition),
      clearFoundryUpdates ? new Set([nodeId, draftNodeId, ...(patchResult.revertedDraftIds ?? [])]) : undefined
    );
    txDispatch(setIsWorkflowDirty(true));

    // Run metadata & dynamic hydration after initializeGraphState.fulfilled has committed
    // the patched graph/workflowKind, while the history transaction is still active so writes are kept.
    if (deferredLoadGeneration !== undefined) {
      await runDeferredGraphHydration(deferredLoadGeneration, txDispatch, getState as () => RootState);
      deferredLoadGeneration = undefined;
    }
    if (isStale()) {
      return;
    }

    reconcileGraphSettingsValidation(getState as () => RootState, txDispatch);

    if (wasOperationPanelOpen && prevSelectedNodeId) {
      const cleanRevertedId = removeIdTag(nodeId);
      const cleanSelectedId = removeIdTag(prevSelectedNodeId);
      if (patchResult.deletedAddedNode && (prevSelectedNodeId === nodeId || cleanSelectedId === cleanRevertedId)) {
        txDispatch(clearPanel());
      } else {
        const postState = getState() as RootState;
        const targetPanelId = prevSelectedNodeId === nodeId ? cleanRevertedId : prevSelectedNodeId;
        const stillExists = Boolean(
          getRecordEntry(postState.workflow.operations, targetPanelId) ||
            getRecordEntry(postState.compare.baselineDeserialized?.actionData, targetPanelId)
        );
        if (stillExists) {
          txDispatch(changePanelNode(targetPanelId));
        } else {
          txDispatch(clearPanel());
        }
      }
    }

    txDispatch(bumpCompareRevertVersion());
  } finally {
    if (deferredLoadGeneration !== undefined) {
      clearDeferredGraphHydration(deferredLoadGeneration);
    }
    txDispatch(endHistoryTransaction());
  }
  if (restoredScripts) {
    await dispatch(recomputeCompareDiff());
  }
};

/**
 * Reverts a single node in editable Compare mode by applying a pure JSON patch against
 * the baseline workflow and re-initializing graph state with a single undo checkpoint:
 * - `added`: removes the added node (or scope subtree) and rewires dependents.
 * - `modified`: restores the baseline definition (preserving live draft children for same-type scopes).
 * - `removed`: restores the baseline node (and any missing ancestor container shells) and rewires `runAfter`.
 */
export const revertCompareNode = createAsyncThunk(
  'compare/revertNode',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch, requestId }) => {
    const rootState = getState() as RootState;
    if (!canExecuteCompareRevert(rootState)) {
      return;
    }

    const nodeCompare = rootState.compare.nodes[nodeId];
    if (!nodeCompare || nodeCompare.status === 'unchanged') {
      return;
    }

    const nodeMeta =
      getRecordEntry(rootState.workflow.nodesMetadata, nodeId) ??
      getRecordEntry(rootState.compare.baselineDeserialized?.nodesMetadata, nodeId);
    if (!isRevertibleCompareNode(nodeMeta?.subgraphType)) {
      return;
    }

    await applyWorkflowRevertPatch({
      nodeId,
      actionType: revertCompareNode.pending.type,
      patchFn: (draftWorkflow, baselineWorkflow, draftNodeId) =>
        patchWorkflowRevertNode(draftWorkflow, baselineWorkflow, nodeId, draftNodeId),
      clearFoundryUpdates: true,
      getState,
      dispatch: dispatch as AppDispatch,
      requestId,
    });
  }
);

/**
 * Reverts only the `runAfter` dependencies of a modified action to its compare baseline,
 * resolved against surviving non-cyclic siblings in the draft container.
 */
export const revertCompareRunAfter = createAsyncThunk(
  'compare/revertRunAfter',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch, requestId }) => {
    const rootState = getState() as RootState;
    if (!canExecuteCompareRevert(rootState)) {
      return;
    }

    const nodeCompare = rootState.compare.nodes[nodeId];
    if (!nodeCompare || nodeCompare.status !== 'modified') {
      return;
    }

    await applyWorkflowRevertPatch({
      nodeId,
      actionType: revertCompareRunAfter.pending.type,
      patchFn: (draftWorkflow, baselineWorkflow, draftNodeId) =>
        patchWorkflowRevertRunAfter(draftWorkflow, baselineWorkflow, nodeId, draftNodeId),
      getState,
      dispatch: dispatch as AppDispatch,
      requestId,
    });
  }
);

export const revertCompareVariables = createAsyncThunk(
  'compare/revertVariables',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch, requestId }) => {
    if (!canExecuteCompareRevert(getState() as RootState)) {
      return;
    }

    await applyWorkflowRevertPatch({
      nodeId,
      actionType: revertCompareVariables.pending.type,
      patchFn: (draft, baseline, draftNodeId) => patchWorkflowRevertVariables(draft, baseline, nodeId, draftNodeId),
      getState,
      dispatch: dispatch as AppDispatch,
      requestId,
    });
  }
);

export const revertCompareCodeFile = createAsyncThunk(
  'compare/revertCodeFile',
  async ({ nodeId }: { nodeId: string }, { getState, dispatch, requestId }) => {
    if (!canExecuteCompareRevert(getState() as RootState)) {
      return;
    }
    await applyWorkflowRevertPatch({
      nodeId,
      actionType: revertCompareCodeFile.pending.type,
      patchFn: (draft, baseline, draftNodeId) => patchWorkflowRevertCodeFile(draft, baseline, nodeId, draftNodeId),
      getState,
      dispatch: dispatch as AppDispatch,
      requestId,
    });
  }
);

const formatParameterValueForStore = (param: WorkflowParameter, field: 'value' | 'defaultValue'): string | null | undefined => {
  const raw = param[field];
  if (raw === null) {
    return equals(param.type, UIConstants.WORKFLOW_PARAMETER_TYPE.OBJECT) ? null : undefined;
  }
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
};

export const REMOVED_WORKFLOW_PARAM_ID_PREFIX = '__compare_removed__:';

/**
 * Reverts a workflow parameter (or a single field of a modified parameter) to its compare baseline.
 */
export const revertCompareWorkflowParameter = createAsyncThunk(
  'compare/revertWorkflowParameter',
  async (
    { parameterId, field }: { parameterId: string; field?: 'type' | 'value' | 'defaultValue' | 'description' },
    { getState, dispatch, requestId }
  ) => {
    const rootState = getState() as RootState;
    if (!canExecuteCompareRevert(rootState)) {
      return;
    }

    const { compare, designerOptions } = rootState;
    const isRemovedGhost = parameterId.startsWith(REMOVED_WORKFLOW_PARAM_ID_PREFIX);
    const currentDef = isRemovedGhost ? undefined : rootState.workflowParameters.definitions[parameterId];
    const paramName = isRemovedGhost ? parameterId.slice(REMOVED_WORKFLOW_PARAM_ID_PREFIX.length) : currentDef?.name || parameterId;
    const compareData = compare.workflowParameters[paramName] ?? (isRemovedGhost ? undefined : compare.workflowParameters[parameterId]);
    if (!compareData || compareData.status === 'unchanged') {
      return;
    }

    const isStale = createRevertStalenessCheck(getState, compare.baselineWorkflow);
    const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as AppDispatch;
    let mutated = false;
    txDispatch(beginHistoryTransaction());
    try {
      if (compareData.status === 'added') {
        if (!isStale.canCommit()) {
          return;
        }
        txDispatch(storeStateToUndoRedoHistory({ type: revertCompareWorkflowParameter.pending.type }));
        await txDispatch(deleteWorkflowParameter(parameterId));
        if (isStale()) {
          return;
        }
        mutated = true;
      } else {
        const beforeParam = compareData.before;
        if (!beforeParam) {
          return;
        }

        if (!isStale.canCommit()) {
          return;
        }
        txDispatch(storeStateToUndoRedoHistory({ type: revertCompareWorkflowParameter.pending.type }));

        // If a renamed live parameter still occupies `paramName` as its Redux key, allocate a fresh
        // ID for the restored baseline parameter so we do not overwrite the renamed live parameter.
        const targetId = isRemovedGhost ? (rootState.workflowParameters.definitions[paramName] ? guid() : paramName) : parameterId;

        const restBefore = clone(beforeParam);
        delete restBefore.value;
        delete restBefore.defaultValue;
        const formattedValue = formatParameterValueForStore(beforeParam, 'value');
        const formattedDefaultValue = formatParameterValueForStore(beforeParam, 'defaultValue');

        const nextDefinition: WorkflowParameterDefinition =
          field && currentDef
            ? {
                ...currentDef,
                ...(field === 'type' ? { type: beforeParam.type } : {}),
                ...(field === 'value' ? { value: formattedValue } : {}),
                ...(field === 'defaultValue' ? { defaultValue: formattedDefaultValue } : {}),
                ...(field === 'description' ? { description: beforeParam.description } : {}),
              }
            : {
                ...restBefore,
                name: paramName,
                isEditable: currentDef?.isEditable ?? true,
                type: beforeParam.type,
                ...(formattedValue !== undefined ? { value: formattedValue } : {}),
                ...(formattedDefaultValue !== undefined ? { defaultValue: formattedDefaultValue } : {}),
              };

        txDispatch(
          replaceParameter({
            id: targetId,
            definition: nextDefinition,
            useLegacy: Boolean(designerOptions.useLegacyWorkflowParameters),
          })
        );
        mutated = true;
      }
    } finally {
      txDispatch(endHistoryTransaction());
    }
    if (mutated && !isStale()) {
      await dispatch(recomputeCompareDiff());
    }
  }
);

/**
 * Reverts a single note in editable compare view back to its baseline state:
 * - `added`: deletes the note from draft.
 * - `modified` / `removed`: restores the baseline note content, color, and layout metadata into draft.
 */
export const revertCompareNote = createAsyncThunk(
  'compare/revertNote',
  async ({ noteId }: { noteId: string }, { getState, dispatch, requestId }) => {
    const rootState = getState() as RootState;
    if (!canExecuteCompareRevert(rootState)) {
      return;
    }

    const { compare } = rootState;
    const noteCompare = compare.notes[noteId];
    if (!noteCompare || noteCompare.status === 'unchanged') {
      return;
    }

    const isStale = createRevertStalenessCheck(getState, compare.baselineWorkflow);
    const txDispatch = ((action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any)) as AppDispatch;
    let mutated = false;
    txDispatch(beginHistoryTransaction());
    try {
      if (!isStale.canCommit()) {
        return;
      }
      txDispatch(storeStateToUndoRedoHistory({ type: revertCompareNote.pending.type }));

      if (noteCompare.status === 'added') {
        txDispatch(deleteNote(noteId));
        mutated = true;
      } else {
        const baselineNote = noteCompare.before;
        if (!baselineNote) {
          return;
        }
        txDispatch(restoreNote({ id: noteId, note: clone(baselineNote) }));
        mutated = true;
      }
    } finally {
      txDispatch(endHistoryTransaction());
    }
    if (mutated && !isStale()) {
      await dispatch(recomputeCompareDiff());
    }
  }
);
