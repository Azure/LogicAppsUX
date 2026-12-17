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

export const hasInvalidWorkflowParameterNames = (state: DesignerRootState): boolean => {
  const definitions = state.workflowParameters?.definitions;
  if (!definitions) {
    return false;
  }
  const compareWorkflowParams = state.compare?.isCompareView ? state.compare.workflowParameters : undefined;
  const seenNames = new Set<string>();
  for (const [id, param] of Object.entries(definitions)) {
    const lookupKey = param?.name || id;
    if (compareWorkflowParams?.[lookupKey]?.status === 'removed') {
      continue;
    }
    const normalized = param?.name?.trim().toLowerCase() ?? '';
    if (!normalized || seenNames.has(normalized)) {
      return true;
    }
    seenNames.add(normalized);
  }
  return false;
};

export const buildCodeViewPublishWorkflow = (
  codeWorkflow: { definition?: Workflow['definition']; kind?: string },
  draftArtifacts: {
    fallbackKind?: string;
    connectionReferences?: Workflow['connectionReferences'];
    parameters?: Workflow['parameters'];
    notes?: Workflow['notes'];
  }
): Workflow => {
  if (!codeWorkflow?.definition) {
    throw new Error('Code view workflow is missing a definition.');
  }
  return {
    definition: codeWorkflow.definition,
    kind: codeWorkflow.kind ?? draftArtifacts.fallbackKind,
    connectionReferences: draftArtifacts.connectionReferences ?? {},
    parameters: draftArtifacts.parameters,
    notes: draftArtifacts.notes,
  };
};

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
  if (!isReady(snapshot) || hasInvalidWorkflowParameterNames(snapshot)) {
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
      hasInvalidWorkflowParameterNames(latestState) ||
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
