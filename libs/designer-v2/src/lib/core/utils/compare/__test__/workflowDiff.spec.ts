import { describe, expect, it } from 'vitest';
import { Deserialize } from '../../../parsers/BJSWorkflow/BJSDeserializer';
import { getOrderedChangedNodeIds, mergeDeserializedWorkflows, projectCompareOverlayGraph, stripScopeChildren } from '../workflowDiff';
import {
  getRemovedCompareNodeIds,
  isConnectionReferenceRemovedInCompare,
  isNodeRemovedInCompare,
  isNoteRemovedInCompare,
  isWorkflowParameterRemovedInCompare,
} from '../compareFilters';
import { getEdgeCompareKey } from '../types';

const compose = (inputs: any, runAfter: Record<string, string[]> = {}) => ({ type: 'Compose', inputs, runAfter });
const buildDefinition = (
  actions: Record<string, any>,
  triggers: Record<string, any> = { manual: { type: 'Request', kind: 'Http', inputs: {} } }
) => ({
  $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
  contentVersion: '1.0.0.0',
  triggers,
  actions,
  outputs: {},
});
const deserializePair = (draftDef: any, prodDef: any) =>
  mergeDeserializedWorkflows(Deserialize(draftDef, undefined, false), Deserialize(prodDef, undefined, false));

const collectNodeIds = (node: { id: string; children?: any[] }, out: string[] = []): string[] => {
  out.push(node.id);
  for (const child of node.children ?? []) {
    collectNodeIds(child, out);
  }
  return out;
};

describe('workflowDiff', () => {
  it('marks identical workflows unchanged and ignores empty vs omitted runAfter', () => {
    const prod = buildDefinition({ Step_A: compose('hello'), Step_B: compose('world', { Step_A: ['Succeeded'] }) });
    const draft = buildDefinition({ Step_A: { type: 'Compose', inputs: 'hello' }, Step_B: compose('world', { Step_A: ['Succeeded'] }) });

    const { diff } = deserializePair(draft, prod);
    expect(diff.summary).toEqual({ added: 0, modified: 0, removed: 0, unchanged: 3, edgeChanges: 0 });
    expect(diff.edges[getEdgeCompareKey('Step_A', 'Step_B')].status).toBe('unchanged');
  });

  it('classifies added/modified/removed nodes, suppresses transitive bypass edges, and preserves genuine rewiring & runAfter diffs', () => {
    const prodDef = buildDefinition({
      Start: compose('start'),
      Removed_Mid: compose('gone', { Start: ['Succeeded'] }),
      Middle: compose('mid', { Removed_Mid: ['Succeeded'] }),
      End: compose('end', { Middle: ['Succeeded'] }),
    });
    const draftDef = buildDefinition({
      Start: compose('start-v2'),
      Middle: compose('mid', { Start: ['Succeeded'] }),
      Added_1: compose('a1', { Middle: ['Succeeded'] }),
      Added_2: compose('a2', { Added_1: ['Succeeded'] }),
      End: compose('end', { Added_2: ['Succeeded'] }),
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);
    expect(diff.nodes.Start.status).toBe('modified');
    expect(diff.nodes.Removed_Mid.status).toBe('removed');
    expect(diff.nodes.Added_1.status).toBe('added');
    expect(mergedWorkflow.actionData.Removed_Mid).toBeDefined();
    expect(mergedWorkflow.graph.edges?.some((e) => e.source === 'Start' && e.target === 'Middle')).toBe(false);
    expect(mergedWorkflow.graph.edges?.some((e) => e.source === 'Middle' && e.target === 'End')).toBe(false);
    expect(diff.edges[getEdgeCompareKey('Start', 'Removed_Mid')].status).toBe('unchanged');
    expect(diff.edges[getEdgeCompareKey('Added_1', 'Added_2')].status).toBe('unchanged');
    expect(diff.summary).toEqual({ added: 2, modified: 3, removed: 1, unchanged: 1, edgeChanges: 0 });

    // Genuine rewiring between existing nodes + runAfter status modification
    const rewireProd = buildDefinition({
      Branch_A: compose('a'),
      Branch_B: compose('b'),
      Join: compose('j', { Branch_A: ['Succeeded'] }),
      Tail: compose('t', { Join: ['Succeeded'] }),
    });
    const rewireDraft = buildDefinition({
      Branch_A: compose('a'),
      Branch_B: compose('b'),
      Join: compose('j', { Branch_B: ['Succeeded'] }),
      Tail: compose('t', { Join: ['Succeeded', 'Failed'] }),
    });
    const { diff: rewireDiff } = deserializePair(rewireDraft, rewireProd);
    expect(rewireDiff.edges[getEdgeCompareKey('Branch_A', 'Join')].status).toBe('removed');
    expect(rewireDiff.edges[getEdgeCompareKey('Branch_B', 'Join')].status).toBe('added');
    expect(rewireDiff.edges[getEdgeCompareKey('Join', 'Tail')]).toMatchObject({
      status: 'modified',
      beforeRunAfter: ['Succeeded'],
      afterRunAfter: ['Succeeded', 'Failed'],
    });
    expect(rewireDiff.summary.edgeChanges).toBe(3);
  });

  it('strips scope children when diffing scope headers and handles replaced triggers', () => {
    expect(
      stripScopeChildren({
        type: 'If',
        expression: { equals: [1, 1] },
        description: undefined,
        actions: { A: {} },
        else: { actions: { B: {} } },
      })
    ).toEqual({ type: 'If', expression: { equals: [1, 1] } });

    const prodDef = buildDefinition(
      { My_Scope: { type: 'Scope', actions: { Child_1: compose('old') }, runAfter: {} } },
      { Recurrence: { type: 'Recurrence', recurrence: { frequency: 'Minute', interval: 5 } } }
    );
    const draftDef = buildDefinition(
      {
        My_Scope: {
          type: 'Scope',
          actions: { Child_1: compose('new'), Child_2: compose('add', { Child_1: ['Succeeded'] }) },
          runAfter: {},
        },
      },
      { manual: { type: 'Request', kind: 'Http', inputs: {} } }
    );
    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);
    expect(diff.nodes.My_Scope.status).toBe('unchanged');
    expect(diff.nodes.Child_1.status).toBe('modified');
    expect(diff.nodes.Child_2.status).toBe('added');
    expect(diff.nodes.manual.status).toBe('added');
    expect(diff.nodes.Recurrence.status).toBe('removed');
    expect(mergedWorkflow.graph.children?.some((c) => c.id === 'Recurrence')).toBe(true);
  });

  it('handles moved nodes across scopes, into/out of added or removed scopes, and inner children of moved scopes with unique IDs', () => {
    // Scope moved into another scope with inner child edits
    const nestedProd = buildDefinition({
      Inner: { type: 'Scope', runAfter: {}, actions: { A: compose('v1'), Gone: compose('x', { A: ['Succeeded'] }) } },
      Outer: { type: 'Scope', runAfter: { Inner: ['Succeeded'] }, actions: {} },
    });
    const nestedDraft = buildDefinition({
      Outer: {
        type: 'Scope',
        runAfter: {},
        actions: { Inner: { type: 'Scope', runAfter: {}, actions: { A: compose('v2'), New: compose('y', { A: ['Succeeded'] }) } } },
      },
    });
    const { diff: nestedDiff } = deserializePair(nestedDraft, nestedProd);
    expect(nestedDiff.nodes.Inner).toMatchObject({ status: 'modified', movedFromParent: 'root', movedToParent: 'Outer' });
    expect(nestedDiff.nodes.A.status).toBe('modified');
    expect(nestedDiff.nodes.New.status).toBe('added');
    expect(nestedDiff.nodes.Gone.status).toBe('removed');

    // Action moved out of removed scope
    const outRes = deserializePair(
      buildDefinition({ MovedStep: compose('v2') }),
      buildDefinition({
        OldScope: {
          type: 'Scope',
          runAfter: {},
          actions: { MovedStep: compose('v1'), OnlyOld: compose('g', { MovedStep: ['Succeeded'] }) },
        },
      })
    );
    expect(outRes.diff.nodes.MovedStep?.status).toBe('modified');
    expect(outRes.diff.nodes.OldScope?.status).toBe('removed');
    expect(outRes.diff.nodes.OnlyOld?.status).toBe('removed');
    const outIds = collectNodeIds(outRes.mergedWorkflow.graph);
    expect(outIds.filter((id) => id === 'MovedStep')).toHaveLength(1);
    expect(new Set(outIds).size).toBe(outIds.length);

    // Baseline action moved into newly added scope
    const inRes = deserializePair(
      buildDefinition({
        NewScope: { type: 'Scope', runAfter: {}, actions: { MovedStep: compose('v2'), Fresh: compose('n', { MovedStep: ['Succeeded'] }) } },
      }),
      buildDefinition({ MovedStep: compose('v1') })
    );
    expect(inRes.diff.nodes.NewScope?.status).toBe('added');
    expect(inRes.diff.nodes.MovedStep?.status).toBe('modified');
    const inIds = collectNodeIds(inRes.mergedWorkflow.graph);
    expect(inIds.filter((id) => id === 'MovedStep')).toHaveLength(1);
    expect(new Set(inIds).size).toBe(inIds.length);
  });

  it('orders changed nodes deterministically in top-to-bottom workflow graph order', () => {
    const prodDef = buildDefinition({
      Step_A: compose('old-a'),
      Step_Removed: compose('gone', { Step_A: ['Succeeded'] }),
      Check: {
        type: 'If',
        expression: { and: [{ equals: [1, 1] }] },
        actions: { True_Child: compose('old-true') },
        else: { actions: { False_Child: compose('same') } },
        runAfter: { Step_Removed: ['Succeeded'] },
      },
      Final_Step: compose('same', { Check: ['Succeeded'] }),
    });
    const draftDef = buildDefinition({
      Step_A: compose('new-a'),
      Check: {
        type: 'If',
        expression: { and: [{ equals: [1, 1] }] },
        actions: { True_Added: compose('fresh'), True_Child: compose('new-true', { True_Added: ['Succeeded'] }) },
        else: { actions: { False_Child: compose('same') } },
        runAfter: { Step_A: ['Succeeded'] },
      },
      Final_Step: compose('changed-final', { Check: ['Succeeded'] }),
    });

    const { mergedWorkflow, diff } = deserializePair(draftDef, prodDef);
    expect(getOrderedChangedNodeIds(mergedWorkflow.graph, diff.nodes)).toEqual([
      'Step_A',
      'Step_Removed',
      'Check',
      'True_Added',
      'True_Child',
      'Final_Step',
    ]);
  });

  it('provides centralized ghost-filtering predicates for removed compare entities', () => {
    const compare = {
      isCompareView: true,
      nodes: { Removed_Node: { status: 'removed' as const }, Live_Node: { status: 'modified' as const } },
      workflowParameters: { Removed_Param: { status: 'removed' as const }, Live_Param: { status: 'added' as const } },
      notes: { note_removed: { status: 'removed' as const } },
      connectionReferences: { conn_removed: { status: 'removed' as const } },
    };

    expect(isNodeRemovedInCompare(compare, 'Removed_Node-#scope')).toBe(true);
    expect(isNodeRemovedInCompare(compare, 'Live_Node')).toBe(false);
    expect(isNodeRemovedInCompare({ ...compare, isCompareView: false }, 'Removed_Node')).toBe(false);
    expect(getRemovedCompareNodeIds(compare)).toEqual(new Set(['Removed_Node']));
    expect(isWorkflowParameterRemovedInCompare(compare, 'param-id', 'Removed_Param')).toBe(true);
    expect(isWorkflowParameterRemovedInCompare(compare, 'Live_Param')).toBe(false);
    expect(isNoteRemovedInCompare(compare, 'note_removed')).toBe(true);
    expect(isConnectionReferenceRemovedInCompare(compare, 'conn_removed')).toBe(true);
  });

  it('tracks real Until (UNTIL_DO) and MCP tool (MCP_CLIENT) actions as diffable nodes', () => {
    const prodDef = buildDefinition({
      Retry_Loop: {
        type: 'Until',
        expression: '@equals(1, 1)',
        limit: { count: 10, timeout: 'PT1H' },
        actions: { Step: compose('same') },
        runAfter: {},
      },
      My_Agent: {
        type: 'Agent',
        inputs: { parameters: { messages: 'hi' } },
        tools: {
          Mcp_Tool: { type: 'McpClientTool', kind: 'Builtin', inputs: { parameters: { url: 'https://v1' } } },
        },
        runAfter: { Retry_Loop: ['Succeeded'] },
      },
    });
    const draftDef = buildDefinition({
      Retry_Loop: {
        type: 'Until',
        expression: '@equals(1, 2)',
        limit: { count: 20, timeout: 'PT1H' },
        actions: { Step: compose('same') },
        runAfter: {},
      },
      My_Agent: {
        type: 'Agent',
        inputs: { parameters: { messages: 'hi' } },
        tools: {
          Mcp_Tool: { type: 'McpClientTool', kind: 'Builtin', inputs: { parameters: { url: 'https://v2' } } },
        },
        runAfter: { Retry_Loop: ['Succeeded'] },
      },
    });

    const { diff } = deserializePair(draftDef, prodDef);
    expect(diff.nodes.Retry_Loop?.status).toBe('modified');
    expect(diff.nodes.Retry_Loop?.before?.expression).toBe('@equals(1, 1)');
    expect(diff.nodes.Retry_Loop?.after?.expression).toBe('@equals(1, 2)');
    expect(diff.nodes.Mcp_Tool?.status).toBe('modified');
    expect(diff.nodes.Mcp_Tool?.before?.inputs?.parameters?.url).toBe('https://v1');
    expect(diff.nodes.Mcp_Tool?.after?.inputs?.parameters?.url).toBe('https://v2');
  });

  it('keeps draft placeholder trigger alongside removed baseline trigger ghost when preserveDraftPlaceholderTrigger is enabled', () => {
    const prodDeserialized = Deserialize(
      buildDefinition({ Step_A: compose('a') }, { Prod_Trigger: { type: 'Request', kind: 'Http', inputs: {} } }),
      undefined,
      false
    );
    const draftDeserialized = Deserialize(buildDefinition({ Step_A: compose('a') }, {}), undefined, false);

    const editableOverlay = projectCompareOverlayGraph(
      { graph: draftDeserialized.graph, nodesMetadata: draftDeserialized.nodesMetadata },
      { graph: prodDeserialized.graph, nodesMetadata: prodDeserialized.nodesMetadata },
      { preserveDraftPlaceholderTrigger: true }
    );
    const editableRootIds = (editableOverlay.graph.children ?? []).map((c) => c.id);
    expect(editableRootIds).toContain('Prod_Trigger');
    expect(editableRootIds).toContain('builtin:newWorkflowTrigger');

    const readOnlyOverlay = projectCompareOverlayGraph(
      { graph: draftDeserialized.graph, nodesMetadata: draftDeserialized.nodesMetadata },
      { graph: prodDeserialized.graph, nodesMetadata: prodDeserialized.nodesMetadata },
      { preserveDraftPlaceholderTrigger: false }
    );
    const readOnlyRootIds = (readOnlyOverlay.graph.children ?? []).map((c) => c.id);
    expect(readOnlyRootIds).toContain('Prod_Trigger');
    expect(readOnlyRootIds).not.toContain('builtin:newWorkflowTrigger');
  });
});
