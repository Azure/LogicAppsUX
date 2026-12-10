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

  it('excludes live nodes only reachable through removed production-only edges', () => {
    // Production had LiveUpstream -> LiveAction, but Draft made them parallel (edge removed).
    // Both nodes remain live, yet LiveAction must not see LiveUpstream's outputs or variables.
    const parallelCompareState: CompareState = {
      ...compareState,
      edges: {
        'LiveUpstream->LiveAction': {
          source: 'LiveUpstream',
          target: 'LiveAction',
          status: 'removed',
        },
      },
    };
    const parallelWorkflowState: any = {
      ...workflowState,
      idReplacements: {},
      graph: {
        id: 'root',
        type: 'GRAPH_NODE',
        children: [
          { id: 'Trigger', type: 'OPERATION_NODE' },
          { id: 'LiveUpstream', type: 'OPERATION_NODE' },
          { id: 'LiveAction', type: 'OPERATION_NODE' },
        ],
        edges: [
          { id: 'Trigger-LiveUpstream', source: 'Trigger', target: 'LiveUpstream' },
          { id: 'Trigger-LiveAction', source: 'Trigger', target: 'LiveAction' },
          { id: 'LiveUpstream-LiveAction', source: 'LiveUpstream', target: 'LiveAction' },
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
  });
});
