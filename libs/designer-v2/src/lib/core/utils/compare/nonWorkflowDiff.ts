import { DEFAULT_NOTE_COLOR, sanitizeNotes } from '@microsoft/logic-apps-shared';
import type { ConnectionReference, ConnectionReferences, Note, WorkflowParameter } from '../../../common/models/workflow';
import type {
  CategoryCompareCounts,
  CompareStatus,
  ConnectionReferenceCompareData,
  NonWorkflowCompareDiff,
  NoteCompareData,
  WorkflowParameterCompareData,
} from './types';

const emptyCounts = (): CategoryCompareCounts => ({
  added: 0,
  modified: 0,
  removed: 0,
  unchanged: 0,
});

export const emptyNonWorkflowCounts = (): NonWorkflowCompareDiff['counts'] => ({
  notes: emptyCounts(),
  workflowParameters: emptyCounts(),
  connectionReferences: emptyCounts(),
});

const stableSerialize = (value: unknown): string => {
  if (value === undefined) {
    return 'undefined';
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
};

const normalizeNote = (note: Note) => ({
  content: note.content ?? '',
  color: (note.color || DEFAULT_NOTE_COLOR).toLowerCase(),
});

const normalizeWorkflowParameter = (param: WorkflowParameter) => ({
  type: (param.type ?? '').toLowerCase(),
  value: param.value,
  defaultValue: param.defaultValue,
  description: param.description ?? '',
  allowedValues: param.allowedValues,
  metadata: param.metadata,
});

const normalizeConnectionReference = (ref: ConnectionReference) => ({
  apiId: (ref.api?.id ?? '').toLowerCase(),
  connectionId: (ref.connection?.id ?? ref.connectionId ?? '').toLowerCase(),
  connectionName: ref.connectionName ?? '',
  connectionRuntimeUrl: ref.connectionRuntimeUrl ?? '',
  authentication: ref.authentication,
  impersonation: ref.impersonation,
  connectionProperties: ref.connectionProperties,
  resourceId: (ref.resourceId ?? '').toLowerCase(),
});

const incrementCounts = (counts: CategoryCompareCounts, status: CompareStatus) => {
  counts[status] += 1;
};

/**
 * Merges production and draft notes for compare view so removed production notes
 * remain visible on the canvas while modified/added notes use draft state.
 */
export const mergeCompareNotes = (draftNotes?: Record<string, Note>, prodNotes?: Record<string, Note>): Record<string, Note> => {
  return {
    ...sanitizeNotes(prodNotes),
    ...sanitizeNotes(draftNotes),
  };
};

export const diffNotes = (
  draftNotes?: Record<string, Note>,
  prodNotes?: Record<string, Note>
): { items: Record<string, NoteCompareData>; counts: CategoryCompareCounts } => {
  const sanitizedDraft = sanitizeNotes(draftNotes);
  const sanitizedProd = sanitizeNotes(prodNotes);
  const allIds = new Set([...Object.keys(sanitizedProd), ...Object.keys(sanitizedDraft)]);
  const items: Record<string, NoteCompareData> = {};
  const counts = emptyCounts();

  for (const noteId of allIds) {
    const before = sanitizedProd[noteId];
    const after = sanitizedDraft[noteId];

    let status: CompareStatus;
    if (!before && after) {
      status = 'added';
    } else if (before && !after) {
      status = 'removed';
    } else if (before && after) {
      status = stableSerialize(normalizeNote(before)) === stableSerialize(normalizeNote(after)) ? 'unchanged' : 'modified';
    } else {
      continue;
    }

    items[noteId] = { noteId, status, before, after };
    incrementCounts(counts, status);
  }

  return { items, counts };
};

export const diffWorkflowParameters = (
  draftParameters?: Record<string, WorkflowParameter>,
  prodParameters?: Record<string, WorkflowParameter>
): { items: Record<string, WorkflowParameterCompareData>; counts: CategoryCompareCounts } => {
  const draft = draftParameters ?? {};
  const prod = prodParameters ?? {};
  const allNames = new Set([...Object.keys(prod), ...Object.keys(draft)]);
  const items: Record<string, WorkflowParameterCompareData> = {};
  const counts = emptyCounts();

  for (const name of allNames) {
    // Consumption workflows store connection refs in parameters.$connections; skip here so it isn't double-counted.
    if (name === '$connections') {
      continue;
    }

    const before = prod[name];
    const after = draft[name];

    let status: CompareStatus;
    if (!before && after) {
      status = 'added';
    } else if (before && !after) {
      status = 'removed';
    } else if (before && after) {
      status =
        stableSerialize(normalizeWorkflowParameter(before)) === stableSerialize(normalizeWorkflowParameter(after))
          ? 'unchanged'
          : 'modified';
    } else {
      continue;
    }

    items[name] = { name, status, before, after };
    incrementCounts(counts, status);
  }

  return { items, counts };
};

export const diffConnectionReferences = (
  draftRefs?: ConnectionReferences,
  prodRefs?: ConnectionReferences
): { items: Record<string, ConnectionReferenceCompareData>; counts: CategoryCompareCounts } => {
  const draft = draftRefs ?? {};
  const prod = prodRefs ?? {};
  const allKeys = new Set([...Object.keys(prod), ...Object.keys(draft)]);
  const items: Record<string, ConnectionReferenceCompareData> = {};
  const counts = emptyCounts();

  for (const referenceKey of allKeys) {
    const before = prod[referenceKey];
    const after = draft[referenceKey];

    let status: CompareStatus;
    if (!before && after) {
      status = 'added';
    } else if (before && !after) {
      status = 'removed';
    } else if (before && after) {
      status =
        stableSerialize(normalizeConnectionReference(before)) === stableSerialize(normalizeConnectionReference(after))
          ? 'unchanged'
          : 'modified';
    } else {
      continue;
    }

    items[referenceKey] = { referenceKey, status, before, after };
    incrementCounts(counts, status);
  }

  return { items, counts };
};

export const diffNonWorkflowData = ({
  draftNotes,
  prodNotes,
  draftParameters,
  prodParameters,
  draftConnectionReferences,
  prodConnectionReferences,
}: {
  draftNotes?: Record<string, Note>;
  prodNotes?: Record<string, Note>;
  draftParameters?: Record<string, WorkflowParameter>;
  prodParameters?: Record<string, WorkflowParameter>;
  draftConnectionReferences?: ConnectionReferences;
  prodConnectionReferences?: ConnectionReferences;
}): NonWorkflowCompareDiff => {
  const notesDiff = diffNotes(draftNotes, prodNotes);
  const parametersDiff = diffWorkflowParameters(draftParameters, prodParameters);
  const connectionsDiff = diffConnectionReferences(draftConnectionReferences, prodConnectionReferences);

  return {
    notes: notesDiff.items,
    workflowParameters: parametersDiff.items,
    connectionReferences: connectionsDiff.items,
    counts: {
      notes: notesDiff.counts,
      workflowParameters: parametersDiff.counts,
      connectionReferences: connectionsDiff.counts,
    },
  };
};
