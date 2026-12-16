import { describe, expect, it } from 'vitest';
import { getOutputTokenSections } from '../tokens';
import type { CompareState } from '../../state/compare/compareSlice';

describe('getOutputTokenSections in compare mode (#5)', () => {
  const compareState: CompareState = {
    isCompareView: true,
    baselineWorkflow: undefined,
    baselineParameters: undefined,
    baselineConnectionReferences: undefined,
    baselineNotes: undefined,
    nodes: {
      LiveAction: { nodeId: 'LiveAction', status: 'modified' },
      LiveUpstream: { nodeId: 'LiveUpstream', status: 'unchanged' },
      RemovedUpstream: { nodeId: 'RemovedUpstream', status: 'removed' },
    },
    edges: {},
    notes: {},
    workflowParameters: {
      liveParam: { name: 'liveParam', status: 'unchanged' },
      removedParam: { name: 'removedParam', status: 'removed' },
    },
    connectionReferences: {},
    beforeInputParameters: {},
    beforeSettings: {},
    summary: { added: 0, modified: 1, removed: 1, unchanged: 1, edgeChanges: 0 },
    nonWorkflowCounts: {
      notes: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      workflowParameters: { added: 0, modified: 0, removed: 1, unchanged: 1 },
      connectionReferences: { added: 0, modified: 0, removed: 0, unchanged: 0 },
    },
    labels: {},
  };

  const tokenState: any = {
    outputTokens: {
      LiveAction: {
        isLoading: false,
        upstreamNodeIds: ['LiveUpstream', 'RemovedUpstream'],
        tokens: [],
      },
      LiveUpstream: {
        isLoading: false,
        upstreamNodeIds: [],
        tokens: [
          {
            key: 'outputs.$.body',
            name: 'body',
            title: 'Live Body',
            type: 'string',
            brandColor: '#000',
            icon: '',
            outputInfo: { type: 'Outputs', actionName: 'LiveUpstream' },
          },
        ],
      },
      RemovedUpstream: {
        isLoading: false,
        upstreamNodeIds: ['LiveUpstream', 'RemovedUpstream'],
        tokens: [
          {
            key: 'outputs.$.body',
            name: 'body',
            title: 'Removed Body',
            type: 'string',
            brandColor: '#000',
            icon: '',
            outputInfo: { type: 'Outputs', actionName: 'RemovedUpstream' },
          },
        ],
      },
    },
    variables: {
      LiveUpstream: [{ name: 'liveVar', type: 'string' }],
      RemovedUpstream: [{ name: 'removedVar', type: 'string' }],
    },
    agentParameters: {},
  };

  const workflowParametersState: any = {
    definitions: {
      p1: { id: 'p1', name: 'liveParam', type: 'String', value: 'live', isEditable: true },
      p2: { id: 'p2', name: 'removedParam', type: 'String', value: 'gone', isEditable: false },
    },
    validationErrors: {},
  };

  const workflowState: any = {
    nodesMetadata: {
      LiveAction: { graphId: 'root' },
      LiveUpstream: { graphId: 'root' },
      RemovedUpstream: { graphId: 'root' },
    },
    operations: {},
  };

  it('excludes removed workflow parameters, removed upstream node outputs, and removed-only variables for live nodes', () => {
    const sections = getOutputTokenSections(
      'LiveAction',
      'action',
      tokenState,
      workflowParametersState,
      workflowState,
      {},
      false,
      compareState
    );

    const allTokenNames = sections.flatMap((s) => s.tokens.map((t) => t.title));
    expect(allTokenNames).toContain('liveParam');
    expect(allTokenNames).not.toContain('removedParam');
    expect(allTokenNames).toContain('Live Body');
    expect(allTokenNames).not.toContain('Removed Body');
    expect(allTokenNames).toContain('liveVar');
    expect(allTokenNames).not.toContain('removedVar');
  });

  it('retains removed tokens when inspecting a removed node in read-only mode', () => {
    const sections = getOutputTokenSections(
      'RemovedUpstream',
      'action',
      tokenState,
      workflowParametersState,
      workflowState,
      {},
      false,
      compareState
    );

    const allTokenNames = sections.flatMap((s) => s.tokens.map((t) => t.title));
    expect(allTokenNames).toContain('removedParam');
    expect(allTokenNames).toContain('removedVar');
  });

  it('retains a live renamed parameter whose stable Redux paramId matches its old removed baseline name (#6)', () => {
    const renamedCompareState: CompareState = {
      ...compareState,
      workflowParameters: {
        ...compareState.workflowParameters,
        renamedParam: { name: 'renamedParam', status: 'added' },
      },
    };
    const renamedParamsState: any = {
      definitions: {
        // Stable Redux key is still 'removedParam', while live name is 'renamedParam'
        removedParam: { id: 'removedParam', name: 'renamedParam', type: 'String', value: 'updated', isEditable: true },
      },
      validationErrors: {},
    };

    const sections = getOutputTokenSections(
      'LiveAction',
      'action',
      tokenState,
      renamedParamsState,
      workflowState,
      {},
      false,
      renamedCompareState
    );

    const allTokenNames = sections.flatMap((s) => s.tokens.map((t) => t.title));
    expect(allTokenNames).toContain('renamedParam');
  });

  it('excludes live nodes only reachable through removed production-only edges or removed intermediate nodes', () => {
    // Production had LiveUpstream -> RemovedUpstream -> LiveAction, while Draft removed
    // RemovedUpstream and made LiveUpstream and LiveAction parallel (runAfter: {}).
    // Even if merged display edges touching RemovedUpstream are marked unchanged,
    // LiveAction must NOT see LiveUpstream's outputs or variables.
    const parallelCompareState: CompareState = {
      ...compareState,
      edges: {
        'LiveUpstream->RemovedUpstream': {
          source: 'LiveUpstream',
          target: 'RemovedUpstream',
          status: 'unchanged',
        },
        'RemovedUpstream->LiveAction': {
          source: 'RemovedUpstream',
          target: 'LiveAction',
          status: 'unchanged',
        },
      },
    };
    const parallelWorkflowState: any = {
      ...workflowState,
      idReplacements: {},
      nodesMetadata: {
        Trigger: { graphId: 'root', isRoot: true },
        LiveUpstream: { graphId: 'root' },
        RemovedUpstream: { graphId: 'root' },
        LiveAction: { graphId: 'root' },
      },
      operations: {
        Trigger: { type: 'Request', kind: 'Http' },
        LiveUpstream: { type: 'Compose', inputs: 'a', runAfter: {} },
        RemovedUpstream: { type: 'Compose', inputs: 'b', runAfter: { LiveUpstream: ['Succeeded'] } },
        LiveAction: { type: 'Compose', inputs: 'c', runAfter: {} },
      },
      graph: {
        id: 'root',
        type: 'GRAPH_NODE',
        children: [
          { id: 'Trigger', type: 'OPERATION_NODE' },
          { id: 'LiveUpstream', type: 'OPERATION_NODE' },
          { id: 'RemovedUpstream', type: 'OPERATION_NODE' },
          { id: 'LiveAction', type: 'OPERATION_NODE' },
        ],
        edges: [
          { id: 'Trigger-LiveUpstream', source: 'Trigger', target: 'LiveUpstream' },
          { id: 'Trigger-LiveAction', source: 'Trigger', target: 'LiveAction' },
          { id: 'LiveUpstream-RemovedUpstream', source: 'LiveUpstream', target: 'RemovedUpstream' },
          { id: 'RemovedUpstream-LiveAction', source: 'RemovedUpstream', target: 'LiveAction' },
        ],
      },
    };

    const sections = getOutputTokenSections(
      'LiveAction',
      'action',
      tokenState,
      workflowParametersState,
      parallelWorkflowState,
      {},
      false,
      parallelCompareState
    );

    const allTokenNames = sections.flatMap((s) => s.tokens.map((t) => t.title));
    expect(allTokenNames).not.toContain('Live Body');
    expect(allTokenNames).not.toContain('liveVar');
    expect(allTokenNames).not.toContain('Removed Body');
    expect(allTokenNames).not.toContain('removedVar');
  });

  it('retains live upstream nodes connected via a Draft bypass around a removed intermediate node', () => {
    // Production had LiveUpstream -> RemovedUpstream -> LiveAction; Draft removed
    // RemovedUpstream and connected LiveAction directly after LiveUpstream.
    // Even if the merged display graph routes through RemovedUpstream without a direct
    // LiveUpstream -> LiveAction edge, LiveAction must still see LiveUpstream (and not RemovedUpstream).
    const bypassWorkflowState: any = {
      ...workflowState,
      idReplacements: {},
      nodesMetadata: {
        Trigger: { graphId: 'root', isRoot: true },
        LiveUpstream: { graphId: 'root' },
        RemovedUpstream: { graphId: 'root' },
        LiveAction: { graphId: 'root' },
      },
      operations: {
        Trigger: { type: 'Request', kind: 'Http' },
        LiveUpstream: { type: 'Compose', inputs: 'a', runAfter: {} },
        RemovedUpstream: { type: 'Compose', inputs: 'b', runAfter: { LiveUpstream: ['Succeeded'] } },
        LiveAction: { type: 'Compose', inputs: 'c', runAfter: { LiveUpstream: ['Succeeded'] } },
      },
      graph: {
        id: 'root',
        type: 'GRAPH_NODE',
        children: [
          { id: 'Trigger', type: 'OPERATION_NODE' },
          { id: 'LiveUpstream', type: 'OPERATION_NODE' },
          { id: 'RemovedUpstream', type: 'OPERATION_NODE' },
          { id: 'LiveAction', type: 'OPERATION_NODE' },
        ],
        edges: [
          { id: 'Trigger-LiveUpstream', source: 'Trigger', target: 'LiveUpstream' },
          { id: 'LiveUpstream-RemovedUpstream', source: 'LiveUpstream', target: 'RemovedUpstream' },
          { id: 'RemovedUpstream-LiveAction', source: 'RemovedUpstream', target: 'LiveAction' },
        ],
      },
    };

    const sections = getOutputTokenSections(
      'LiveAction',
      'action',
      tokenState,
      workflowParametersState,
      bypassWorkflowState,
      {},
      false,
      compareState
    );

    const allTokenNames = sections.flatMap((s) => s.tokens.map((t) => t.title));
    expect(allTokenNames).toContain('Live Body');
    expect(allTokenNames).toContain('liveVar');
    expect(allTokenNames).not.toContain('Removed Body');
    expect(allTokenNames).not.toContain('removedVar');
  });

  it('traverses inside scopes via the full operationMap even when idReplacements is empty (#8)', () => {
    // LiveUpstream is inside Upstream_Scope (unchanged), which runs before LiveAction at root.
    // Because idReplacements is empty, passing idReplacements alone to getAllNodesInsideNode would
    // fail to resolve Upstream_Scope's inner nodes and drop LiveUpstream's tokens.
    const scopedCompareState: CompareState = {
      ...compareState,
      nodes: {
        Upstream_Scope: { nodeId: 'Upstream_Scope', status: 'unchanged' },
        LiveUpstream: { nodeId: 'LiveUpstream', status: 'unchanged' },
        RemovedUpstream: { nodeId: 'RemovedUpstream', status: 'removed' },
        LiveAction: { nodeId: 'LiveAction', status: 'modified' },
      },
    };
    const scopedWorkflowState: any = {
      ...workflowState,
      idReplacements: {},
      nodesMetadata: {
        Trigger: { graphId: 'root', isRoot: true },
        Upstream_Scope: { graphId: 'root' },
        LiveUpstream: { graphId: 'Upstream_Scope', parentNodeId: 'Upstream_Scope' },
        RemovedUpstream: { graphId: 'Upstream_Scope', parentNodeId: 'Upstream_Scope' },
        LiveAction: { graphId: 'root' },
      },
      operations: {
        Trigger: { type: 'Request', kind: 'Http' },
        Upstream_Scope: { type: 'Scope', runAfter: {} },
        LiveUpstream: { type: 'Compose', inputs: 'inside', runAfter: {} },
        RemovedUpstream: { type: 'Compose', inputs: 'gone', runAfter: {} },
        LiveAction: { type: 'Compose', inputs: 'after', runAfter: { Upstream_Scope: ['Succeeded'] } },
      },
      graph: {
        id: 'root',
        type: 'GRAPH_NODE',
        children: [
          { id: 'Trigger', type: 'OPERATION_NODE' },
          {
            id: 'Upstream_Scope',
            type: 'GRAPH_NODE',
            children: [
              { id: 'Upstream_Scope-#scope', type: 'SCOPE_CARD_NODE' },
              { id: 'LiveUpstream', type: 'OPERATION_NODE' },
              { id: 'RemovedUpstream', type: 'OPERATION_NODE' },
            ],
            edges: [
              { id: 'Upstream_Scope-#scope-LiveUpstream', source: 'Upstream_Scope-#scope', target: 'LiveUpstream' },
              { id: 'Upstream_Scope-#scope-RemovedUpstream', source: 'Upstream_Scope-#scope', target: 'RemovedUpstream' },
            ],
          },
          { id: 'LiveAction', type: 'OPERATION_NODE' },
        ],
        edges: [
          { id: 'Trigger-Upstream_Scope', source: 'Trigger', target: 'Upstream_Scope' },
          { id: 'Upstream_Scope-LiveAction', source: 'Upstream_Scope', target: 'LiveAction' },
        ],
      },
    };

    const sections = getOutputTokenSections(
      'LiveAction',
      'action',
      tokenState,
      workflowParametersState,
      scopedWorkflowState,
      {},
      false,
      scopedCompareState
    );

    const allTokenNames = sections.flatMap((s) => s.tokens.map((t) => t.title));
    expect(allTokenNames).toContain('Live Body');
    expect(allTokenNames).toContain('liveVar');
    expect(allTokenNames).not.toContain('Removed Body');
    expect(allTokenNames).not.toContain('removedVar');
  });
});
