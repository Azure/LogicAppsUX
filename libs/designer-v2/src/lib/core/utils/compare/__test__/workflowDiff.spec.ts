import { describe, expect, it } from 'vitest';
import { Deserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import { getOrderedChangedNodeIds, mergeDeserializedWorkflows, stripScopeChildren } from '../workflowDiff';
import {
  getRemovedCompareNodeIds,
  isConnectionReferenceRemovedInCompare,
  isNodeRemovedInCompare,
  isNoteRemovedInCompare,
  isWorkflowParameterRemovedInCompare,
} from '../compareFilters';
import { getEdgeCompareKey } from '../types';

const buildDefinition = (
  actions: Record<string, any>,
  triggers: Record<string, any> = {
    manual: {
      type: 'Request',
      kind: 'Http',
      inputs: {},
    },
  }
) => ({
  $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
  contentVersion: '1.0.0.0',
  triggers,
  actions,
  outputs: {},
});

const deserializePair = (draftDef: any, prodDef: any) => {
  const draft = Deserialize(draftDef, undefined, false);
  const prod = Deserialize(prodDef, undefined, false);
  return mergeDeserializedWorkflows(draft, prod);
};

describe('workflowDiff', () => {
  it('marks all nodes and edges unchanged when draft and prod are identical', () => {
    const def = buildDefinition({
      Step_A: { type: 'Compose', inputs: 'hello', runAfter: {} },
      Step_B: { type: 'Compose', inputs: 'world', runAfter: { Step_A: ['Succeeded'] } },
    });

    const { diff } = deserializePair(def, def);

    expect(diff.summary).toEqual({
      added: 0,
      modified: 0,
      removed: 0,
      unchanged: 3,
      edgeChanges: 0,
    });
    expect(diff.nodes.Step_A.status).toBe('unchanged');
    expect(diff.nodes.Step_B.status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Step_A', 'Step_B')].status).toBe('unchanged');
  });

  it('classifies added, modified, and removed nodes and preserves removed middle-chain edges', () => {
    const prodDef = buildDefinition({
      Init: { type: 'Compose', inputs: { value: 1 }, runAfter: {} },
      Legacy_Step: { type: 'Compose', inputs: 'old', runAfter: { Init: ['Succeeded'] } },
      Respond: { type: 'Response', kind: 'Http', inputs: { statusCode: 200 }, runAfter: { Legacy_Step: ['Succeeded'] } },
    });
    const draftDef = buildDefinition({
      Init: { type: 'Compose', inputs: { value: 2 }, runAfter: {} },
      New_Audit: { type: 'Compose', inputs: 'audit', runAfter: { Init: ['Succeeded'] } },
      Respond: {
        type: 'Response',
        kind: 'Http',
        inputs: { statusCode: 202 },
        runAfter: { Init: ['Succeeded'], New_Audit: ['Succeeded'] },
      },
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);

    expect(diff.nodes.manual.status).toBe('unchanged');
    expect(diff.nodes.Init.status).toBe('modified');
    expect(diff.nodes.New_Audit.status).toBe('added');
    expect(diff.nodes.Legacy_Step.status).toBe('removed');
    expect(diff.nodes.Respond.status).toBe('modified');

    // Removed node must still be present in merged graph & actionData so canvas + panel render it
    expect(mergedWorkflow.actionData.Legacy_Step).toBeDefined();
    expect(mergedWorkflow.graph.children?.some((c) => c.id === 'Legacy_Step')).toBe(true);

    // Edges incident to inline Added / Removed nodes are rendered as normal (unchanged) edges,
    // and the transitive bypass edge Init -> Respond is suppressed because New_Audit / Legacy_Step sit between Init and Respond.
    expect(diff.edges[getEdgeCompareKey('Init', 'Legacy_Step')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Legacy_Step', 'Respond')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Init', 'New_Audit')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('New_Audit', 'Respond')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Init', 'Respond')]).toBeUndefined();
    expect(mergedWorkflow.graph.edges?.some((e) => e.source === 'Init' && e.target === 'Respond')).toBe(false);

    // Summary counts
    expect(diff.summary.added).toBe(1);
    expect(diff.summary.modified).toBe(2);
    expect(diff.summary.removed).toBe(1);
    expect(diff.summary.unchanged).toBe(1);
    expect(diff.summary.edgeChanges).toBe(0);
  });

  it('marks edges as modified when runAfter statuses change on an existing edge', () => {
    const prodDef = buildDefinition({
      Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
      Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded'] } },
    });
    const draftDef = buildDefinition({
      Step_A: { type: 'Compose', inputs: 'a', runAfter: {} },
      Step_B: { type: 'Compose', inputs: 'b', runAfter: { Step_A: ['Succeeded', 'Failed'] } },
    });

    const { diff } = deserializePair(draftDef, prodDef);
    const edgeKey = getEdgeCompareKey('Step_A', 'Step_B');
    expect(diff.edges[edgeKey].status).toBe('modified');
    expect(diff.edges[edgeKey].beforeRunAfter).toEqual(['Succeeded']);
    expect(diff.edges[edgeKey].afterRunAfter).toEqual(['Succeeded', 'Failed']);
    expect(diff.summary.edgeChanges).toBe(1);
  });

  it('strips child actions when diffing scope headers so child edits do not falsely mark the scope modified', () => {
    const prodDef = buildDefinition({
      My_Scope: {
        type: 'Scope',
        actions: {
          Child_1: { type: 'Compose', inputs: 'old', runAfter: {} },
        },
        runAfter: {},
      },
    });
    const draftDef = buildDefinition({
      My_Scope: {
        type: 'Scope',
        actions: {
          Child_1: { type: 'Compose', inputs: 'new', runAfter: {} },
          Child_2: { type: 'Compose', inputs: 'added', runAfter: { Child_1: ['Succeeded'] } },
        },
        runAfter: {},
      },
    });

    const { diff } = deserializePair(draftDef, prodDef);

    expect(diff.nodes.My_Scope.status).toBe('unchanged');
    expect(diff.nodes.Child_1.status).toBe('modified');
    expect(diff.nodes.Child_2.status).toBe('added');
  });

  it('handles moved nodes across scopes without duplicating node IDs', () => {
    const prodDef = buildDefinition({
      Scope_A: {
        type: 'Scope',
        actions: {
          Movable: { type: 'Compose', inputs: 'same', runAfter: {} },
        },
        runAfter: {},
      },
      Scope_B: {
        type: 'Scope',
        actions: {},
        runAfter: { Scope_A: ['Succeeded'] },
      },
    });
    const draftDef = buildDefinition({
      Scope_A: {
        type: 'Scope',
        actions: {},
        runAfter: {},
      },
      Scope_B: {
        type: 'Scope',
        actions: {
          Movable: { type: 'Compose', inputs: 'same', runAfter: {} },
        },
        runAfter: { Scope_A: ['Succeeded'] },
      },
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);

    expect(diff.nodes.Movable.status).toBe('modified');
    expect(diff.nodes.Movable.movedFromParent).toBe('Scope_A');
    expect(diff.nodes.Movable.movedToParent).toBe('Scope_B');

    // Movable should only live under Scope_B (draft parent), not Scope_A
    const scopeANode = mergedWorkflow.graph.children?.find((c) => c.id === 'Scope_A');
    const scopeBNode = mergedWorkflow.graph.children?.find((c) => c.id === 'Scope_B');
    expect(scopeANode?.children?.some((c) => c.id === 'Movable')).toBe(false);
    expect(scopeBNode?.children?.some((c) => c.id === 'Movable')).toBe(true);
  });

  it('handles replaced triggers by marking draft trigger added and prod trigger removed', () => {
    const prodDef = buildDefinition(
      { Step_A: { type: 'Compose', inputs: 'a', runAfter: {} } },
      { Recurrence: { type: 'Recurrence', recurrence: { frequency: 'Minute', interval: 5 } } }
    );
    const draftDef = buildDefinition(
      { Step_A: { type: 'Compose', inputs: 'a', runAfter: {} } },
      { manual: { type: 'Request', kind: 'Http', inputs: {} } }
    );

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);

    expect(diff.nodes.manual.status).toBe('added');
    expect(diff.nodes.Recurrence.status).toBe('removed');
    expect(mergedWorkflow.graph.children?.some((c) => c.id === 'Recurrence')).toBe(true);
    expect(mergedWorkflow.graph.children?.some((c) => c.id === 'manual')).toBe(true);
  });

  it('strips scope child containers and ignores undefined values', () => {
    const stripped = stripScopeChildren({
      type: 'If',
      expression: { equals: [1, 1] },
      description: undefined,
      actions: { A: { type: 'Compose' } },
      else: { actions: { B: { type: 'Compose' } } },
    });
    expect(stripped).toEqual({ type: 'If', expression: { equals: [1, 1] } });
  });

  it('provides centralized ghost-filtering predicates for removed compare entities', () => {
    const compare = {
      isCompareView: true,
      nodes: {
        Removed_Node: { status: 'removed' as const },
        Live_Node: { status: 'modified' as const },
      },
      workflowParameters: {
        Removed_Param: { status: 'removed' as const },
        Live_Param: { status: 'added' as const },
      },
      notes: {
        note_removed: { status: 'removed' as const },
      },
      connectionReferences: {
        conn_removed: { status: 'removed' as const },
      },
    };

    expect(isNodeRemovedInCompare(compare, 'Removed_Node')).toBe(true);
    expect(isNodeRemovedInCompare(compare, 'Removed_Node-#scope')).toBe(true);
    expect(isNodeRemovedInCompare(compare, 'Live_Node')).toBe(false);
    expect(isNodeRemovedInCompare({ ...compare, isCompareView: false }, 'Removed_Node')).toBe(false);
    expect(getRemovedCompareNodeIds(compare)).toEqual(new Set(['Removed_Node']));
    expect(getRemovedCompareNodeIds({ ...compare, isCompareView: false })).toEqual(new Set());

    expect(isWorkflowParameterRemovedInCompare(compare, 'param-id', 'Removed_Param')).toBe(true);
    expect(isWorkflowParameterRemovedInCompare(compare, 'Removed_Param')).toBe(true);
    expect(isWorkflowParameterRemovedInCompare(compare, 'Live_Param')).toBe(false);

    expect(isNoteRemovedInCompare(compare, 'note_removed')).toBe(true);
    expect(isNoteRemovedInCompare(compare, 'note_other')).toBe(false);

    expect(isConnectionReferenceRemovedInCompare(compare, 'conn_removed')).toBe(true);
    expect(isConnectionReferenceRemovedInCompare(compare, 'conn_live')).toBe(false);
  });

  it('treats empty runAfter ({}) and omitted runAfter as equivalent without false-positive modification', () => {
    const prodDef = buildDefinition({
      First_Action: {
        type: 'Compose',
        inputs: 'hello',
        runAfter: {},
      },
    });
    const draftDef = buildDefinition({
      First_Action: {
        type: 'Compose',
        inputs: 'hello',
      },
    });

    const { diff } = deserializePair(draftDef, prodDef);
    expect(diff.nodes.First_Action.status).toBe('unchanged');
    expect(diff.summary.modified).toBe(0);
  });

  it('diffs inner children when a scope is moved into another scope', () => {
    const prodDef = buildDefinition({
      Inner_Scope: {
        type: 'Scope',
        runAfter: {},
        actions: {
          Step_A: { type: 'Compose', inputs: 'v1', runAfter: {} },
          Step_Removed: { type: 'Compose', inputs: 'bye', runAfter: { Step_A: ['Succeeded'] } },
        },
      },
      Outer_Scope: {
        type: 'Scope',
        runAfter: { Inner_Scope: ['Succeeded'] },
        actions: {},
      },
    });

    const draftDef = buildDefinition({
      Outer_Scope: {
        type: 'Scope',
        runAfter: {},
        actions: {
          Inner_Scope: {
            type: 'Scope',
            runAfter: {},
            actions: {
              Step_A: { type: 'Compose', inputs: 'v2', runAfter: {} },
              Step_Added: { type: 'Compose', inputs: 'hi', runAfter: { Step_A: ['Succeeded'] } },
            },
          },
        },
      },
    });

    const { diff } = deserializePair(draftDef, prodDef);

    expect(diff.nodes.Inner_Scope.status).toBe('modified');
    expect(diff.nodes.Inner_Scope.movedFromParent).toBe('root');
    expect(diff.nodes.Inner_Scope.movedToParent).toBe('Outer_Scope');
    expect(diff.nodes.Step_A.status).toBe('modified');
    expect(diff.nodes.Step_Added.status).toBe('added');
    expect(diff.nodes.Step_Removed.status).toBe('removed');
  });

  it('suppresses transitive bypass edges around inline added and removed node chains and keeps incident edges normal', () => {
    const prodDef = buildDefinition({
      Start: { type: 'Compose', inputs: 'start', runAfter: {} },
      Removed_Mid: { type: 'Compose', inputs: 'gone', runAfter: { Start: ['Succeeded'] } },
      Middle: { type: 'Compose', inputs: 'mid', runAfter: { Removed_Mid: ['Succeeded'] } },
      End: { type: 'Compose', inputs: 'end', runAfter: { Middle: ['Succeeded'] } },
    });
    const draftDef = buildDefinition({
      Start: { type: 'Compose', inputs: 'start', runAfter: {} },
      Middle: { type: 'Compose', inputs: 'mid', runAfter: { Start: ['Succeeded'] } },
      Added_1: { type: 'Compose', inputs: 'a1', runAfter: { Middle: ['Succeeded'] } },
      Added_2: { type: 'Compose', inputs: 'a2', runAfter: { Added_1: ['Succeeded'] } },
      End: { type: 'Compose', inputs: 'end', runAfter: { Added_2: ['Succeeded'] } },
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);

    // Bypass edges Start -> Middle (bypassing Removed_Mid) and Middle -> End (bypassing Added_1 -> Added_2) are removed
    expect(mergedWorkflow.graph.edges?.some((e) => e.source === 'Start' && e.target === 'Middle')).toBe(false);
    expect(mergedWorkflow.graph.edges?.some((e) => e.source === 'Middle' && e.target === 'End')).toBe(false);
    expect(diff.edges[getEdgeCompareKey('Start', 'Middle')]).toBeUndefined();
    expect(diff.edges[getEdgeCompareKey('Middle', 'End')]).toBeUndefined();

    // All inline chain edges exist and are classified as normal (unchanged)
    expect(diff.edges[getEdgeCompareKey('Start', 'Removed_Mid')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Removed_Mid', 'Middle')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Middle', 'Added_1')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Added_1', 'Added_2')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Added_2', 'End')].status).toBe('unchanged');
    expect(diff.summary.edgeChanges).toBe(0);
  });

  it('preserves added/removed edge coloring for genuine rewiring between existing nodes', () => {
    const prodDef = buildDefinition({
      Branch_A: { type: 'Compose', inputs: 'a', runAfter: {} },
      Branch_B: { type: 'Compose', inputs: 'b', runAfter: {} },
      Join: { type: 'Compose', inputs: 'j', runAfter: { Branch_A: ['Succeeded'] } },
    });
    const draftDef = buildDefinition({
      Branch_A: { type: 'Compose', inputs: 'a', runAfter: {} },
      Branch_B: { type: 'Compose', inputs: 'b', runAfter: {} },
      Join: { type: 'Compose', inputs: 'j', runAfter: { Branch_B: ['Succeeded'] } },
    });

    const { diff } = deserializePair(draftDef, prodDef);

    expect(diff.edges[getEdgeCompareKey('Branch_A', 'Join')].status).toBe('removed');
    expect(diff.edges[getEdgeCompareKey('Branch_B', 'Join')].status).toBe('added');
    expect(diff.summary.edgeChanges).toBe(2);
  });

  it('orders changed nodes deterministically in top-to-bottom workflow graph order', () => {
    const prodDef = buildDefinition({
      Step_A: { type: 'Compose', inputs: 'old-a', runAfter: {} },
      Step_Removed: { type: 'Compose', inputs: 'gone', runAfter: { Step_A: ['Succeeded'] } },
      Check: {
        type: 'If',
        expression: { and: [{ equals: [1, 1] }] },
        actions: {
          True_Child: { type: 'Compose', inputs: 'old-true', runAfter: {} },
        },
        else: {
          actions: {
            False_Child: { type: 'Compose', inputs: 'same', runAfter: {} },
          },
        },
        runAfter: { Step_Removed: ['Succeeded'] },
      },
      Final_Step: { type: 'Compose', inputs: 'same', runAfter: { Check: ['Succeeded'] } },
    });

    const draftDef = buildDefinition({
      Step_A: { type: 'Compose', inputs: 'new-a', runAfter: {} },
      Check: {
        type: 'If',
        expression: { and: [{ equals: [1, 1] }] },
        actions: {
          True_Added: { type: 'Compose', inputs: 'fresh', runAfter: {} },
          True_Child: { type: 'Compose', inputs: 'new-true', runAfter: { True_Added: ['Succeeded'] } },
        },
        else: {
          actions: {
            False_Child: { type: 'Compose', inputs: 'same', runAfter: {} },
          },
        },
        runAfter: { Step_A: ['Succeeded'] },
      },
      Final_Step: { type: 'Compose', inputs: 'changed-final', runAfter: { Check: ['Succeeded'] } },
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);
    const ordered = getOrderedChangedNodeIds(mergedWorkflow.graph, diff.nodes);

    expect(ordered).toEqual(['Step_A', 'Step_Removed', 'Check', 'True_Added', 'True_Child', 'Final_Step']);
  });

  it('pairs an action moved out of a removed scope without duplicating its ID or marking it removed', () => {
    const prodDef = buildDefinition({
      OldScope: {
        type: 'Scope',
        actions: {
          MovedStep: { type: 'Compose', inputs: 'v1', runAfter: {} },
          OnlyOldChild: { type: 'Compose', inputs: 'gone', runAfter: { MovedStep: ['Succeeded'] } },
        },
        runAfter: {},
      },
    });
    const draftDef = buildDefinition({
      MovedStep: { type: 'Compose', inputs: 'v2', runAfter: {} },
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);

    // MovedStep stays live as modified (not overwritten to removed)
    expect(diff.nodes.MovedStep?.status).toBe('modified');
    expect(diff.nodes.OldScope?.status).toBe('removed');
    expect(diff.nodes.OnlyOldChild?.status).toBe('removed');

    // Collect every node ID in mergedGraph and assert uniqueness
    const visitedIds: string[] = [];
    const walk = (node: typeof mergedWorkflow.graph) => {
      visitedIds.push(node.id);
      for (const child of node.children ?? []) {
        walk(child);
      }
    };
    walk(mergedWorkflow.graph);
    const movedOccurrences = visitedIds.filter((id) => id === 'MovedStep');
    expect(movedOccurrences).toHaveLength(1);
    expect(new Set(visitedIds).size).toBe(visitedIds.length);
  });

  it('pairs a baseline action moved into a newly added scope with unique IDs', () => {
    const prodDef = buildDefinition({
      MovedStep: { type: 'Compose', inputs: 'v1', runAfter: {} },
    });
    const draftDef = buildDefinition({
      NewScope: {
        type: 'Scope',
        actions: {
          MovedStep: { type: 'Compose', inputs: 'v2', runAfter: {} },
          FreshChild: { type: 'Compose', inputs: 'new', runAfter: { MovedStep: ['Succeeded'] } },
        },
        runAfter: {},
      },
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);

    expect(diff.nodes.NewScope?.status).toBe('added');
    expect(diff.nodes.FreshChild?.status).toBe('added');
    expect(diff.nodes.MovedStep?.status).toBe('modified');
    expect(diff.nodes.MovedStep?.before).toMatchObject({ type: 'Compose', inputs: 'v1' });
    expect(diff.nodes.MovedStep?.after).toMatchObject({ type: 'Compose', inputs: 'v2' });

    const visitedIds: string[] = [];
    const walk = (node: typeof mergedWorkflow.graph) => {
      visitedIds.push(node.id);
      for (const child of node.children ?? []) {
        walk(child);
      }
    };
    walk(mergedWorkflow.graph);
    expect(visitedIds.filter((id) => id === 'MovedStep')).toHaveLength(1);
    expect(new Set(visitedIds).size).toBe(visitedIds.length);
  });
});
