import { getRecordEntry, SUBGRAPH_TYPES } from '@microsoft/logic-apps-shared';
import constants from '../../common/constants';
import { ErrorLevel } from '../state/operation/operationMetadataSlice';
import type { RootState } from '../store';
import { isNodeRemovedInCompare } from '../utils/compare/compareFilters';

type GraphHydrationMode = 'full' | 'partial';

let activeGraphLoadGeneration = 0;
let readyGraphLoadGeneration = 0;
let pendingGraphHydrationMode: GraphHydrationMode | null = null;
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

export const advanceGraphLoadGeneration = (mode: GraphHydrationMode = 'full'): number => {
  activeGraphLoadGeneration += 1;
  pendingGraphHydrationMode = mode;
  notifyGraphLoadGenerationListeners();
  return activeGraphLoadGeneration;
};

export const invalidateGraphLoadGeneration = (): void => {
  activeGraphLoadGeneration += 1;
  pendingGraphHydrationMode = 'full';
  notifyGraphLoadGenerationListeners();
};

export const markGraphLoadGenerationReady = (generation: number): void => {
  if (generation !== activeGraphLoadGeneration) {
    return;
  }
  readyGraphLoadGeneration = generation;
  pendingGraphHydrationMode = null;
  notifyGraphLoadGenerationListeners();
};

export const isGraphLoadGenerationReady = (): boolean =>
  activeGraphLoadGeneration === 0 || readyGraphLoadGeneration === activeGraphLoadGeneration;

export const isGraphHydrationIdle = (): boolean => !hasActivePasteOperations() && isGraphLoadGenerationReady();

export const isFullGraphReloadPending = (): boolean => !isGraphLoadGenerationReady() && pendingGraphHydrationMode === 'full';

export const areLiveOperationsInitialized = (rootState: RootState, options?: { includeRemovedCompareNodes?: boolean }): boolean => {
  const operations = rootState.workflow?.operations ?? {};
  const operationInfo = rootState.operations?.operationInfo ?? {};
  const inputParameters = rootState.operations?.inputParameters ?? {};
  const errors = rootState.operations?.errors ?? {};
  const includeRemovedCompareNodes = options?.includeRemovedCompareNodes ?? false;
  for (const nodeId of Object.keys(operations)) {
    if (
      nodeId === constants.NODE.TYPE.PLACEHOLDER_TRIGGER ||
      (!includeRemovedCompareNodes && isNodeRemovedInCompare(rootState.compare, nodeId))
    ) {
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
