import { describe, expect, it } from 'vitest';
import type { ConnectionReferences, Note, WorkflowParameter } from '../../../../common/models/workflow';
import { diffConnectionReferences, diffNonWorkflowData, diffNotes, diffWorkflowParameters, mergeCompareNotes } from '../nonWorkflowDiff';
import { isWorkflowParameterRemovedInCompare } from '../compareFilters';

const makeNote = (content: string, color = '#FFFBCC', x = 100, y = 100): Note => ({
  content,
  color,
  metadata: {
    position: { x, y },
    width: 240,
    height: 140,
  },
});

describe('nonWorkflowDiff', () => {
  describe('diffNotes and mergeCompareNotes', () => {
    it('classifies added, modified, removed, and unchanged notes accurately', () => {
      const prodNotes: Record<string, Note> = {
        unchanged: makeNote('Same text', '#FFFBCC', 100, 100),
        modified: makeNote('Old text', '#FFFBCC', 200, 100),
        removed: makeNote('Deprecated note', '#FFCCCC', 300, 100),
      };
      const draftNotes: Record<string, Note> = {
        unchanged: makeNote('Same text', '#FFFBCC', 150, 120), // position-only change is ignored
        modified: makeNote('New text', '#CCE5FF', 200, 100),
        added: makeNote('Brand new note', '#CCFFCC', 400, 100),
      };

      const { items, counts } = diffNotes(draftNotes, prodNotes);

      expect(items.unchanged.status).toBe('unchanged');
      expect(items.modified.status).toBe('modified');
      expect(items.modified.before?.content).toBe('Old text');
      expect(items.modified.after?.content).toBe('New text');
      expect(items.removed.status).toBe('removed');
      expect(items.removed.before?.content).toBe('Deprecated note');
      expect(items.removed.after).toBeUndefined();
      expect(items.added.status).toBe('added');
      expect(items.added.after?.content).toBe('Brand new note');
      expect(counts).toEqual({ added: 1, modified: 1, removed: 1, unchanged: 1 });

      const merged = mergeCompareNotes(draftNotes, prodNotes);
      expect(Object.keys(merged).sort()).toEqual(['added', 'modified', 'removed', 'unchanged']);
      expect(merged.modified.content).toBe('New text');
      expect(merged.removed.content).toBe('Deprecated note');
    });
  });

  describe('diffWorkflowParameters', () => {
    it('classifies added, modified, removed, and unchanged parameters while ignoring $connections', () => {
      const prodParams: Record<string, WorkflowParameter> = {
        $connections: { type: 'Object', value: { sql: {} } },
        threshold: { type: 'Int', value: 100, description: 'Old desc' },
        legacyFlag: { type: 'Bool', value: true },
        env: { type: 'String', value: 'prod' },
      };
      const draftParams: Record<string, WorkflowParameter> = {
        $connections: { type: 'Object', value: { sql: {}, blob: {} } },
        threshold: { type: 'Int', value: 250, description: 'New desc' },
        discount: { type: 'Float', value: 0.15 },
        env: { type: 'String', value: 'prod' },
      };

      const { items, counts } = diffWorkflowParameters(draftParams, prodParams);

      expect(items.$connections).toBeUndefined();
      expect(items.threshold.status).toBe('modified');
      expect(items.threshold.before?.value).toBe(100);
      expect(items.threshold.after?.value).toBe(250);
      expect(items.discount.status).toBe('added');
      expect(items.legacyFlag.status).toBe('removed');
      expect(items.env.status).toBe('unchanged');
      expect(counts).toEqual({ added: 1, modified: 1, removed: 1, unchanged: 1 });
    });
  });

  describe('diffConnectionReferences', () => {
    it('classifies added, modified, removed, and unchanged connection references', () => {
      const prodRefs: ConnectionReferences = {
        serviceBus: {
          api: { id: '/serviceProviders/serviceBus' },
          connection: { id: '/serviceProviders/serviceBus/connections/sb-v1' },
          connectionName: 'sb-v1',
          authentication: { type: 'Raw' },
        },
        legacySql: {
          api: { id: '/serviceProviders/sql' },
          connection: { id: '/serviceProviders/sql/connections/old-sql' },
          connectionName: 'old-sql',
        },
        queues: {
          api: { id: '/serviceProviders/azurequeues' },
          connection: { id: '/serviceProviders/azurequeues/connections/q1' },
          connectionName: 'q1',
        },
      };
      const draftRefs: ConnectionReferences = {
        serviceBus: {
          api: { id: '/serviceProviders/serviceBus' },
          connection: { id: '/serviceProviders/serviceBus/connections/sb-v2' },
          connectionName: 'sb-v2',
          authentication: { type: 'ManagedServiceIdentity' },
        },
        blobAudit: {
          api: { id: '/serviceProviders/azureblob' },
          connection: { id: '/serviceProviders/azureblob/connections/audit' },
          connectionName: 'audit',
        },
        queues: {
          api: { id: '/serviceProviders/azurequeues' },
          connection: { id: '/serviceProviders/azurequeues/connections/q1' },
          connectionName: 'q1',
        },
      };

      const { items, counts } = diffConnectionReferences(draftRefs, prodRefs);

      expect(items.serviceBus.status).toBe('modified');
      expect(items.serviceBus.before?.connectionName).toBe('sb-v1');
      expect(items.serviceBus.after?.connectionName).toBe('sb-v2');
      expect(items.blobAudit.status).toBe('added');
      expect(items.legacySql.status).toBe('removed');
      expect(items.queues.status).toBe('unchanged');
      expect(counts).toEqual({ added: 1, modified: 1, removed: 1, unchanged: 1 });
    });
  });

  describe('diffNonWorkflowData', () => {
    it('aggregates all three non-workflow categories cleanly when empty or populated', () => {
      const empty = diffNonWorkflowData({});
      expect(empty.counts).toEqual({
        notes: { added: 0, modified: 0, removed: 0, unchanged: 0 },
        workflowParameters: { added: 0, modified: 0, removed: 0, unchanged: 0 },
        connectionReferences: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      });

      const populated = diffNonWorkflowData({
        draftNotes: { n1: makeNote('hello') },
        draftParameters: { p1: { type: 'String', value: 'a' } },
        prodConnectionReferences: {
          c1: { api: { id: '/serviceProviders/sql' }, connection: { id: '/conn/1' } },
        },
      });
      expect(populated.counts.notes.added).toBe(1);
      expect(populated.counts.workflowParameters.added).toBe(1);
      expect(populated.counts.connectionReferences.removed).toBe(1);
    });
  });

  describe('isWorkflowParameterRemovedInCompare', () => {
    it('does not fall back to stale Redux key after repeated renames (foo -> bar -> baz)', () => {
      const compareState = {
        isCompareView: true,
        workflowParameters: {
          foo: { status: 'removed' as const },
          bar: { status: 'added' as const },
        },
      };
      // Live parameter originally keyed at 'foo' is now named 'baz' before next recompute.
      expect(isWorkflowParameterRemovedInCompare(compareState, 'foo', 'baz')).toBe(false);
      // Unrenamed removed parameter still resolves as removed.
      expect(isWorkflowParameterRemovedInCompare(compareState, 'foo', 'foo')).toBe(true);
      expect(isWorkflowParameterRemovedInCompare(compareState, 'foo')).toBe(true);
    });
  });
});
