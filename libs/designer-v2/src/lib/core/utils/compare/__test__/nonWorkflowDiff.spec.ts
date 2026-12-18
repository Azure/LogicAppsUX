import { describe, expect, it } from 'vitest';
import type { ConnectionReferences, Note, WorkflowParameter } from '../../../../common/models/workflow';
import { diffConnectionReferences, diffNonWorkflowData, diffNotes, diffWorkflowParameters, mergeCompareNotes } from '../nonWorkflowDiff';
import { isWorkflowParameterRemovedInCompare } from '../compareFilters';

const makeNote = (content: string, color = '#FFFBCC', x = 100): Note => ({
  content,
  color,
  metadata: { position: { x, y: 100 }, width: 240, height: 140 },
});
const makeRef = (provider: string, name: string, authType?: string) => ({
  api: { id: `/serviceProviders/${provider}` },
  connection: { id: `/serviceProviders/${provider}/connections/${name}` },
  connectionName: name,
  ...(authType ? { authentication: { type: authType } } : {}),
});

describe('nonWorkflowDiff', () => {
  it('diffs and merges notes (ignoring position-only edits), workflow parameters (ignoring $connections), and connection references', () => {
    const prodNotes = { unchanged: makeNote('Same', '#FFFBCC', 100), modified: makeNote('Old'), removed: makeNote('Gone') };
    const draftNotes = { unchanged: makeNote('Same', '#FFFBCC', 150), modified: makeNote('New', '#CCE5FF'), added: makeNote('Fresh') };
    const notesDiff = diffNotes(draftNotes, prodNotes);
    expect(notesDiff.counts).toEqual({ added: 1, modified: 1, removed: 1, unchanged: 1 });
    expect(notesDiff.items.unchanged.status).toBe('unchanged');
    expect(mergeCompareNotes(draftNotes, prodNotes).removed.content).toBe('Gone');

    const prodParams: Record<string, WorkflowParameter> = {
      $connections: { type: 'Object', value: { sql: {} } },
      threshold: { type: 'Int', value: 100 },
      legacyFlag: { type: 'Bool', value: true },
      env: { type: 'String', value: 'prod' },
    };
    const draftParams: Record<string, WorkflowParameter> = {
      $connections: { type: 'Object', value: { sql: {}, blob: {} } },
      threshold: { type: 'Int', value: 250 },
      discount: { type: 'Float', value: 0.15 },
      env: { type: 'String', value: 'prod' },
    };
    const paramsDiff = diffWorkflowParameters(draftParams, prodParams);
    expect(paramsDiff.items.$connections).toBeUndefined();
    expect(paramsDiff.counts).toEqual({ added: 1, modified: 1, removed: 1, unchanged: 1 });

    const prodRefs: ConnectionReferences = {
      sb: makeRef('serviceBus', 'sb-v1', 'Raw'),
      legacySql: makeRef('sql', 'old-sql'),
      queues: makeRef('azurequeues', 'q1'),
    };
    const draftRefs: ConnectionReferences = {
      sb: makeRef('serviceBus', 'sb-v2', 'ManagedServiceIdentity'),
      blob: makeRef('azureblob', 'audit'),
      queues: makeRef('azurequeues', 'q1'),
    };
    expect(diffConnectionReferences(draftRefs, prodRefs).counts).toEqual({ added: 1, modified: 1, removed: 1, unchanged: 1 });

    expect(diffNonWorkflowData({}).counts.notes.added).toBe(0);
    const agg = diffNonWorkflowData({
      draftNotes: { n1: makeNote('hello') },
      draftParameters: { p1: { type: 'String', value: 'a' } },
      prodConnectionReferences: { c1: makeRef('sql', 's1') },
    });
    expect(agg.counts.notes.added).toBe(1);
    expect(agg.counts.workflowParameters.added).toBe(1);
    expect(agg.counts.connectionReferences.removed).toBe(1);
  });

  it('does not fall back to stale Redux key after repeated workflow parameter renames', () => {
    const compareState = {
      isCompareView: true,
      workflowParameters: { foo: { status: 'removed' as const }, bar: { status: 'added' as const } },
    };
    expect(isWorkflowParameterRemovedInCompare(compareState, 'foo', 'baz')).toBe(false);
    expect(isWorkflowParameterRemovedInCompare(compareState, 'foo', 'foo')).toBe(true);
    expect(isWorkflowParameterRemovedInCompare(compareState, 'foo')).toBe(true);
  });
});
