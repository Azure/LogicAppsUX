import type { RootState as DesignerRootState, Workflow } from '@microsoft/logic-apps-designer-v2';

const DRAFT_RELEVANT_SLICE_KEYS = [
  'workflow',
  'operations',
  'workflowParameters',
  'connections',
  'notes',
  'staticResults',
  'compare',
  'customCode',
] as const;

export const hasDraftStateChanged = (snapshot: DesignerRootState, latestState: DesignerRootState): boolean =>
  DRAFT_RELEVANT_SLICE_KEYS.some((key) => snapshot[key] !== latestState[key]);

export const serializeFreshDraftWorkflow = async ({
  getState,
  isReady,
  getLoadGeneration,
  serialize,
  inFlightRef,
}: {
  getState: () => DesignerRootState;
  isReady: (state: DesignerRootState) => boolean;
  getLoadGeneration: () => number;
  serialize: (state: DesignerRootState) => Promise<Workflow>;
  inFlightRef: { current: boolean };
}): Promise<Workflow | null> => {
  if (inFlightRef.current) {
    return null;
  }
  const snapshot = getState();
  if (!isReady(snapshot)) {
    return null;
  }
  const loadGen = getLoadGeneration();
  inFlightRef.current = true;
  try {
    const serialized = await serialize(snapshot);
    const latestState = getState();
    if (
      getLoadGeneration() !== loadGen ||
      !isReady(latestState) ||
      hasDraftStateChanged(snapshot, latestState) ||
      !serialized?.definition
    ) {
      return null;
    }
    return serialized;
  } finally {
    inFlightRef.current = false;
  }
};
