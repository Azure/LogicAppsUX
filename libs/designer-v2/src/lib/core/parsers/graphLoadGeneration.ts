import { getRecordEntry } from '@microsoft/logic-apps-shared';
import constants from '../../common/constants';
import { ErrorLevel } from '../state/operation/operationMetadataSlice';
import type { RootState } from '../store';
import { isNodeRemovedInCompare } from '../utils/compare/compareFilters';

type GraphHydrationMode = 'full' | 'partial';

let activeGraphLoadGeneration = 0;
let readyGraphLoadGeneration = 0;
let pendingGraphHydrationMode: GraphHydrationMode | null = null;
const activePasteOperationsByGeneration = new Map<number, number>();

export const getActiveGraphLoadGeneration = (): number => activeGraphLoadGeneration;

export const advanceGraphLoadGeneration = (mode: GraphHydrationMode = 'full'): number => {
  activeGraphLoadGeneration += 1;
  pendingGraphHydrationMode = mode;
  return activeGraphLoadGeneration;
};

export const invalidateGraphLoadGeneration = (): void => {
  activeGraphLoadGeneration += 1;
  pendingGraphHydrationMode = 'full';
};

export const markGraphLoadGenerationReady = (generation: number): void => {
  if (generation !== activeGraphLoadGeneration) {
    return;
  }
  readyGraphLoadGeneration = generation;
  pendingGraphHydrationMode = null;
};

export const isGraphLoadGenerationReady = (): boolean =>
  activeGraphLoadGeneration === 0 || readyGraphLoadGeneration === activeGraphLoadGeneration;

export const isFullGraphReloadPending = (): boolean => !isGraphLoadGenerationReady() && pendingGraphHydrationMode === 'full';

export const areLiveOperationsInitialized = (rootState: RootState): boolean => {
  const operations = rootState.workflow?.operations ?? {};
  const operationInfo = rootState.operations?.operationInfo ?? {};
  const inputParameters = rootState.operations?.inputParameters ?? {};
  const errors = rootState.operations?.errors ?? {};
  for (const nodeId of Object.keys(operations)) {
    if (nodeId === constants.NODE.TYPE.PLACEHOLDER_TRIGGER || isNodeRemovedInCompare(rootState.compare, nodeId)) {
      continue;
    }
    const meta = getRecordEntry(rootState.workflow.nodesMetadata, nodeId);
    if (meta?.subgraphType) {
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
};

export const endActivePasteOperation = (generation = activeGraphLoadGeneration): void => {
  const next = (activePasteOperationsByGeneration.get(generation) ?? 0) - 1;
  if (next <= 0) {
    activePasteOperationsByGeneration.delete(generation);
  } else {
    activePasteOperationsByGeneration.set(generation, next);
  }
};

export const hasActivePasteOperations = (generation = activeGraphLoadGeneration): boolean =>
  (activePasteOperationsByGeneration.get(generation) ?? 0) > 0;
