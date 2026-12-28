import { getRecordEntry, SUBGRAPH_TYPES } from '@microsoft/logic-apps-shared';
import constants from '../../common/constants';
import { ErrorLevel } from '../state/operation/operationMetadataSlice';
import type { RootState } from '../store';

let activeGraphLoadGeneration = 0;
let inFlightGraphLoadGeneration: number | undefined;
const activePasteOperationsByGeneration = new Map<number, number>();
const graphLoadGenerationListeners = new Set<() => void>();

const notifyGraphLoadGenerationListeners = (): void => {
  for (const listener of graphLoadGenerationListeners) {
    listener();
  }
};

export const subscribeGraphLoadGeneration = (listener: () => void): (() => void) => {
  graphLoadGenerationListeners.add(listener);
  return () => {
    graphLoadGenerationListeners.delete(listener);
  };
};

export const getActiveGraphLoadGeneration = (): number => activeGraphLoadGeneration;

export const advanceGraphLoadGeneration = (): number => {
  activeGraphLoadGeneration += 1;
  inFlightGraphLoadGeneration = activeGraphLoadGeneration;
  notifyGraphLoadGenerationListeners();
  return activeGraphLoadGeneration;
};

export const invalidateGraphLoadGeneration = (): void => {
  activeGraphLoadGeneration += 1;
  inFlightGraphLoadGeneration = undefined;
  notifyGraphLoadGenerationListeners();
};

export const markGraphLoadGenerationReady = (generation: number): void => {
  if (generation !== activeGraphLoadGeneration) {
    return;
  }
  inFlightGraphLoadGeneration = undefined;
  notifyGraphLoadGenerationListeners();
};

export const isGraphLoadGenerationReady = (): boolean => inFlightGraphLoadGeneration === undefined;

export const isGraphHydrationIdle = (): boolean => !hasActivePasteOperations() && isGraphLoadGenerationReady();

export const areLiveOperationsInitialized = (rootState: RootState): boolean => {
  const operations = rootState.workflow?.operations ?? {};
  const operationInfo = rootState.operations?.operationInfo ?? {};
  const inputParameters = rootState.operations?.inputParameters ?? {};
  const errors = rootState.operations?.errors ?? {};
  for (const nodeId of Object.keys(operations)) {
    if (nodeId === constants.NODE.TYPE.PLACEHOLDER_TRIGGER) {
      continue;
    }
    const meta = getRecordEntry(rootState.workflow.nodesMetadata, nodeId);
    if (meta?.subgraphType && meta.subgraphType !== SUBGRAPH_TYPES.UNTIL_DO && meta.subgraphType !== SUBGRAPH_TYPES.MCP_CLIENT) {
      continue;
    }
    if (
      (!getRecordEntry(operationInfo, nodeId) || !getRecordEntry(inputParameters, nodeId)) &&
      !getRecordEntry(errors, nodeId)?.[ErrorLevel.Critical]
    ) {
      return false;
    }
  }
  return true;
};

export const beginActivePasteOperation = (generation = activeGraphLoadGeneration): void => {
  activePasteOperationsByGeneration.set(generation, (activePasteOperationsByGeneration.get(generation) ?? 0) + 1);
  notifyGraphLoadGenerationListeners();
};

export const endActivePasteOperation = (generation = activeGraphLoadGeneration): void => {
  const next = (activePasteOperationsByGeneration.get(generation) ?? 0) - 1;
  if (next <= 0) {
    activePasteOperationsByGeneration.delete(generation);
  } else {
    activePasteOperationsByGeneration.set(generation, next);
  }
  notifyGraphLoadGenerationListeners();
};

export const hasActivePasteOperations = (generation = activeGraphLoadGeneration): boolean =>
  (activePasteOperationsByGeneration.get(generation) ?? 0) > 0;
