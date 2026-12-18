import { describe, expect, it } from 'vitest';
import type { Workflow } from '../../../../common/models/workflow';
import {
  findNodeLocationInDefinition,
  hasRunAfterPath,
  isA2ATriggerOperation,
  patchWorkflowRevertNode,
  patchWorkflowRevertRunAfter,
  patchWorkflowRevertVariables,
  resolveAcyclicRunAfter,
} from '../revertPatch';

const makeWorkflow = (
  actions: Record<string, any>,
  extra?: Partial<Workflow> & { triggers?: Record<string, any>; staticResults?: Record<string, any> }
): Workflow => ({
  definition: {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    triggers: extra?.triggers ?? { manual: { type: 'Request', kind: 'Http' } },
    actions,
    ...(extra?.staticResults ? { staticResults: extra.staticResults } : {}),
  } as any,
  connectionReferences: extra?.connectionReferences ?? {},
  parameters: extra?.parameters ?? {},
  notes: extra?.notes ?? {},
  kind: extra?.kind ?? 'Stateful',
});

it('clears unresolved baseline expressions only where Revert restored them', () => {
  const consumer = {
    type: 'Compose',
    inputs: {
      missingAction: "@concat(outputs('Producer'), '!')",
      missingVariable: "@variables('removed')",
      missingParameter: "@parameters('RemovedParam')",
      mixed: "keep @{outputs('Live')} @{outputs('Producer')}@{parameters('LiveParam')}",
      literal: "@@outputs('Producer')",
    },
    runAfter: {},
  };
  const live = { type: 'Compose', inputs: 'live', runAfter: {} };
  const unrelated = { type: 'Compose', inputs: "@outputs('AlreadyMissing')", runAfter: {} };
  const baseline = makeWorkflow(
    {
      Consumer: consumer,
      Producer: live,
      Init: { type: 'InitializeVariable', inputs: { variables: [{ name: 'removed', type: 'string' }] }, runAfter: {} },
      Live: live,
    },
    { parameters: { RemovedParam: { type: 'String', value: 'old' }, LiveParam: { type: 'String', value: 'baseline' } } }
  );
  const draft = makeWorkflow({ Live: live, Unrelated: unrelated }, { parameters: { LiveParam: { type: 'String', value: 'draft' } } });

  const result = patchWorkflowRevertNode(draft, baseline, 'Consumer');

  expect(result.workflow.definition.actions?.Consumer.inputs).toEqual({
    missingAction: '',
    missingVariable: '',
    missingParameter: '',
    mixed: "keep @{outputs('Live')} @{parameters('LiveParam')}",
    literal: consumer.inputs.literal,
  });
  expect(result.workflow.definition.actions?.Unrelated).toEqual(unrelated);
  expect(draft.definition.actions?.Consumer).toBeUndefined();
});

describe('revertPatch (pure JSON compare revert)', () => {
  it('reverts only the variable declarations and reconciles their consumers', () => {
    const baseline = makeWorkflow({
      Init: { type: 'InitializeVariable', inputs: { variables: [{ name: 'Production', type: 'string' }] }, runAfter: {} },
    });
    const draft = makeWorkflow({
      Init: {
        type: 'InitializeVariable',
        description: 'Draft description',
        inputs: { variables: [{ name: 'Draft', type: 'string' }] },
        runAfter: {},
      },
      Other: { type: 'InitializeVariable', inputs: { variables: [{ name: 'Shared', type: 'string' }] }, runAfter: {} },
      Consumer: { type: 'Compose', inputs: "keep @{variables('Shared')}@{variables('Draft')}", runAfter: {} },
    });
    draft.definition.outputs = { result: { type: 'String', value: "@variables('Draft')" } };

    const { workflow, changed } = patchWorkflowRevertVariables(draft, baseline, 'Init', 'Init');

    expect(changed).toBe(true);
    expect(workflow.definition.actions.Init).toEqual({ ...baseline.definition.actions.Init, description: 'Draft description' });
    expect(workflow.definition.actions.Consumer.inputs).toBe("keep @{variables('Shared')}");
    expect(workflow.definition.outputs).toEqual({});
    expect(draft.definition.actions.Consumer.inputs).toContain("variables('Draft')");
  });

  it('clears only newly dangling channel expressions after removing an upstream action', () => {
    const channels = {
      in: { incoming: { trigger: { type: 'Request', inputs: "@outputs('Upstream')" } } },
      out: {
        outgoing: { action: { type: 'Compose', inputs: "keep @{outputs('Live')}@{outputs('Upstream')}@{outputs('AlreadyMissing')}" } },
      },
    };
    const live = { type: 'Compose', inputs: 'live', runAfter: {} };
    const baseline = makeWorkflow({ Agent: { type: 'Agent', channels, runAfter: {} }, Live: live });
    const draft = makeWorkflow({ ...baseline.definition.actions, Upstream: live });

    const { workflow } = patchWorkflowRevertNode(draft, baseline, 'Upstream');

    expect(workflow.definition.actions.Agent.channels).toEqual({
      in: { incoming: { trigger: { type: 'Request', inputs: '' } } },
      out: { outgoing: { action: { type: 'Compose', inputs: "keep @{outputs('Live')}@{outputs('AlreadyMissing')}" } } },
    });
    expect(draft.definition.actions.Agent.channels).toEqual(channels);
  });

  it.each([
    { correlation: { clientTrackingId: "@parameters('removed')" } },
    { splitOn: '@triggerBody()', splitOnConfiguration: { correlation: { clientTrackingId: "@parameters('removed')" } } },
    { runtimeConfiguration: { requestOptions: { timeout: "@parameters('removed')" } } },
  ])('blocks whole-node Revert when it would restore a missing dependency in %j', (settings) => {
    const trigger = { type: 'Request', kind: 'Http' };
    const baseline = makeWorkflow({}, { triggers: { manual: { ...trigger, ...settings } }, parameters: { Removed: { type: 'String' } } });
    const draft = makeWorkflow({}, { triggers: { manual: trigger } });

    expect(patchWorkflowRevertNode(draft, baseline, 'manual')).toEqual({
      workflow: draft,
      changed: false,
      blockedBySettingReference: 'manual',
    });
  });

  it('clears references to removed descendants without changing surviving tokens or Draft input', () => {
    const consumer = {
      type: 'Compose',
      inputs: {
        mixed: "keep @{outputs('Scope')} then @{outputs('Child')}!",
        variable: "@variables('removed')",
        nested: "@concat(body('Child'), 'suffix')",
        literal: "@@outputs('Child')",
      },
      runAfter: {},
    };
    const baseline = makeWorkflow({ Scope: { type: 'Compose', inputs: 'baseline', runAfter: {} }, Consumer: consumer });
    const draft = makeWorkflow({
      Scope: {
        type: 'Scope',
        runAfter: {},
        actions: {
          Child: { type: 'Compose', inputs: 'draft', runAfter: {} },
          Init: { type: 'InitializeVariable', inputs: { variables: [{ name: 'removed', type: 'string' }] }, runAfter: {} },
        },
      },
      Consumer: consumer,
    });
    const outputs = {
      childCount: { type: 'Integer', value: "@outputs('Child')" },
      summary: { type: 'Object', value: { count: ["@variables('removed')"] } },
      retained: { type: 'String', value: "kept @{outputs('Scope')}", description: 'Unchanged' },
      literal: { type: 'String', value: "@@outputs('Child')" },
      constant: { type: 'Object', value: { flags: [true, false] } },
    };
    draft.definition.outputs = outputs;

    const result = patchWorkflowRevertNode(draft, baseline, 'Scope');
    expect(result.workflow.definition.actions.Consumer.inputs).toEqual({
      mixed: "keep @{outputs('Scope')} then !",
      variable: '',
      nested: '',
      literal: "@@outputs('Child')",
    });
    expect(draft.definition.actions.Consumer.inputs).toEqual(consumer.inputs);
    expect(result.workflow.definition.outputs).toEqual({
      retained: outputs.retained,
      literal: outputs.literal,
      constant: outputs.constant,
    });
    expect(Object.keys(draft.definition.outputs)).toEqual(['childCount', 'summary', 'retained', 'literal', 'constant']);
  });

  it.each([
    ["formDataValue('Added', 'key')", "formDataValue('Live', 'Added')"],
    ["FORMDATAMULTIVALUES('Added', 'key')", "formDataMultiValues('Live', 'Added')"],
    ["multipartBody('Added', 0)", "multipartBody('Live', 0)"],
  ])('clears %s when its action is reverted without clearing surviving references', (removedReference, liveReference) => {
    const consumer = {
      type: 'Compose',
      inputs: { removed: `@${removedReference}`, mixed: `keep @{${liveReference}}@{${removedReference}}` },
      runAfter: {},
    };
    const action = { type: 'Compose', inputs: 'value', runAfter: {} };
    const baseline = makeWorkflow({ Consumer: consumer, Live: action });
    const draft = makeWorkflow({ ...baseline.definition.actions, Added: action });
    draft.definition.outputs = {
      removed: { type: 'Object', value: `@${removedReference}` },
      live: { type: 'Object', value: `@${liveReference}` },
    };

    const { workflow } = patchWorkflowRevertNode(draft, baseline, 'Added');

    expect(workflow.definition.actions.Consumer.inputs).toEqual({ removed: '', mixed: `keep @{${liveReference}}` });
    expect(workflow.definition.outputs).toEqual({ live: draft.definition.outputs.live });
  });

  it.each([
    [{ count: "@outputs('Added')", timeout: "@outputs('Live')" }, { timeout: "@outputs('Live')" }],
    [{ count: 10, timeout: "PT@{outputs('Added')}M" }, { count: 10 }],
    [{ count: "@outputs('Added')", timeout: "@outputs('Added')" }, undefined],
  ])('does not leave an Until limit dangling after reverting its producer', (limit, expectedLimit) => {
    const action = { type: 'Compose', inputs: 'value', runAfter: {} };
    const baseline = makeWorkflow({ Live: action });
    const draft = makeWorkflow({
      Live: action,
      Added: action,
      Loop: { type: 'Until', expression: '@equals(1, 1)', actions: {}, runAfter: {}, limit },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Added');

    expect(draft.definition.actions.Loop).toHaveProperty('limit', limit);
    if (expectedLimit) {
      expect(result.workflow.definition.actions.Added).toBeUndefined();
      expect(result.workflow.definition.actions.Loop).toHaveProperty('limit', expectedLimit);
    } else {
      expect(result.changed).toBe(false);
      expect(result.blockedByUntilLimit).toBe('Loop');
      expect(result.workflow).toBe(draft);
    }
  });

  it('reverts an added action by deleting it and rewiring downstream dependents without cycles', () => {
    const baseline = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      C: { type: 'Compose', inputs: 'c', runAfter: { A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      Added_B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'] } },
      C: { type: 'Compose', inputs: 'c', runAfter: { Added_B: ['Failed', 'TimedOut'] } },
      D: { type: 'Compose', inputs: 'd', runAfter: { A: ['Skipped'], Added_B: ['Failed'] } },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Added_B');
    expect(result.changed).toBe(true);
    expect(result.deletedAddedNode).toBe(true);
    expect(result.workflow.definition.actions?.Added_B).toBeUndefined();
    expect(result.workflow.definition.actions?.C.runAfter).toEqual({ A: ['Failed', 'TimedOut'] });
    expect(result.workflow.definition.actions?.D.runAfter).toEqual({ A: ['Skipped'] });
    // Original draft input is not mutated
    expect(draft.definition.actions?.Added_B).toBeDefined();
  });

  it('supports draftNodeIdOverride when reverting a renamed added action', () => {
    const baseline = makeWorkflow({ A: { type: 'Compose', inputs: 'a', runAfter: {} } });
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      Renamed_Added: { type: 'Compose', inputs: 'x', runAfter: { A: ['Succeeded'] } },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Added_Orig', 'Renamed_Added');
    expect(result.changed).toBe(true);
    expect(result.deletedAddedNode).toBe(true);
    expect(result.workflow.definition.actions?.Renamed_Added).toBeUndefined();
  });

  it('reverts an added MCP client tool under an Agent', () => {
    const baseline = makeWorkflow({
      Agent_1: {
        type: 'Agent',
        tools: {
          Tool_Base: { type: 'McpClientTool', description: 'base' },
        },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({
      Agent_1: {
        type: 'Agent',
        tools: {
          Tool_Base: { type: 'McpClientTool', description: 'base' },
          Tool_Added: { type: 'McpClientTool', description: 'added' },
        },
        runAfter: {},
      },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Tool_Added');
    expect(result.changed).toBe(true);
    expect(result.deletedAddedNode).toBe(true);
    expect((result.workflow.definition.actions?.Agent_1 as any).tools.Tool_Added).toBeUndefined();
    expect((result.workflow.definition.actions?.Agent_1 as any).tools.Tool_Base).toBeDefined();
  });

  it('reverts a modified action and restores its baseline connection reference and static result', () => {
    const baseline = makeWorkflow(
      {
        Conn_Action: {
          type: 'ApiConnection',
          inputs: { host: { connection: { referenceName: 'sql_ref' } }, body: 'before' },
          runtimeConfiguration: { staticResult: { name: 'Conn_Action0', staticResultOptions: 'Enabled' } },
          runAfter: {},
        },
      },
      {
        connectionReferences: {
          sql_ref: { api: { id: '/apis/sql' }, connection: { id: '/conns/sql' } } as any,
        },
        staticResults: {
          Conn_Action0: { status: 'Succeeded', outputs: { ok: true } },
        },
      }
    );
    const draft = makeWorkflow({
      Conn_Action: {
        type: 'Compose',
        inputs: 'after',
        runAfter: {},
      },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Conn_Action');
    expect(result.changed).toBe(true);
    expect(result.workflow.definition.actions?.Conn_Action).toEqual(baseline.definition.actions?.Conn_Action);
    expect(result.workflow.connectionReferences?.sql_ref).toEqual(baseline.connectionReferences?.sql_ref);
    expect((result.workflow.definition as any).staticResults?.Conn_Action0).toEqual({
      status: 'Succeeded',
      outputs: { ok: true },
    });
  });

  it('preserves live draft child actions when reverting a modified same-type scope', () => {
    const baseline = makeWorkflow({
      Check_Flag: {
        type: 'If',
        expression: { equals: [1, 1] },
        actions: { Base_True: { type: 'Compose', inputs: 'base', runAfter: {} } },
        else: { actions: { Base_False: { type: 'Compose', inputs: 'f', runAfter: {} } } },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({
      Check_Flag: {
        type: 'If',
        expression: { equals: [1, 2] },
        actions: { Draft_True: { type: 'Compose', inputs: 'live-edit', runAfter: {} } },
        else: { actions: {} },
        runAfter: {},
      },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Check_Flag');
    expect(result.changed).toBe(true);
    const revertedIf = result.workflow.definition.actions?.Check_Flag as any;
    expect(revertedIf.expression).toEqual({ equals: [1, 1] });
    // Live draft children preserved!
    expect(revertedIf.actions).toEqual({ Draft_True: { type: 'Compose', inputs: 'live-edit', runAfter: {} } });
    expect(revertedIf.else).toEqual({ actions: {} });
  });

  it('replaces the entire operation when a modified node changed structural type (Scope <-> Compose)', () => {
    const baseline = makeWorkflow({
      Node_1: {
        type: 'Scope',
        actions: { Child_1: { type: 'Compose', inputs: 'child', runAfter: {} } },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({
      Node_1: { type: 'Compose', inputs: 'flattened', runAfter: {} },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Node_1');
    expect(result.changed).toBe(true);
    expect(result.workflow.definition.actions?.Node_1).toEqual(baseline.definition.actions?.Node_1);
  });

  it('reverts a moved action back to its baseline container and rewires both containers', () => {
    const baseline = makeWorkflow({
      Scope_A: {
        type: 'Scope',
        actions: {
          Moved_Step: { type: 'Compose', inputs: 'orig', runAfter: {} },
          After_Moved: { type: 'Compose', inputs: 'after', runAfter: { Moved_Step: ['Succeeded'] } },
        },
        runAfter: {},
      },
      Root_Tail: { type: 'Compose', inputs: 'tail', runAfter: { Scope_A: ['Succeeded'] } },
    });
    const draft = makeWorkflow({
      Scope_A: {
        type: 'Scope',
        actions: {
          After_Moved: { type: 'Compose', inputs: 'after', runAfter: {} },
        },
        runAfter: {},
      },
      Moved_Step: { type: 'Compose', inputs: 'moved', runAfter: { Scope_A: ['Succeeded'] } },
      Root_Tail: { type: 'Compose', inputs: 'tail', runAfter: { Moved_Step: ['Succeeded'] } },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Moved_Step');
    expect(result.changed).toBe(true);
    expect(result.workflow.definition.actions?.Moved_Step).toBeUndefined();
    expect(result.workflow.definition.actions?.Root_Tail.runAfter).toEqual({ Scope_A: ['Succeeded'] });
    const scopeActions = (result.workflow.definition.actions?.Scope_A as any).actions;
    expect(scopeActions.Moved_Step).toEqual({ type: 'Compose', inputs: 'orig', runAfter: {} });
    expect(scopeActions.After_Moved.runAfter).toEqual({ Moved_Step: ['Succeeded'] });
  });

  it('leaves the Draft intact when reverting a moved scope would recreate one of its children as an ancestor', () => {
    const baseline = makeWorkflow({
      Outer: { type: 'Scope', actions: { Inner: { type: 'Scope', actions: {}, runAfter: {} } }, runAfter: {} },
    });
    const draft = makeWorkflow({
      Inner: {
        type: 'Scope',
        actions: { Outer: { type: 'Scope', actions: { Keep: { type: 'Compose', inputs: 'draft', runAfter: {} } }, runAfter: {} } },
        runAfter: {},
      },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Inner');

    expect(result.changed).toBe(false);
    expect(result.workflow).toBe(draft);
  });

  it.each(['removed action', 'restored descendant', 'recreated ancestor', 'restored trigger'] as const)(
    'rejects case-insensitive name collisions for a %s',
    (scenario) => {
      const step = { type: 'Compose', inputs: 'baseline', runAfter: {} };
      const draftStep = { ...step, inputs: 'draft' };
      const scope = { type: 'Scope', actions: { Step: step }, runAfter: {} };
      const trigger = { type: 'Request', kind: 'Http' };
      const scenarios = {
        'removed action': { baseline: makeWorkflow({ Step: step }), draft: makeWorkflow({ step: draftStep }), id: 'Step' },
        'restored descendant': {
          baseline: makeWorkflow({ Group: scope }),
          draft: makeWorkflow({}, { triggers: { step: trigger } }),
          id: 'Group',
        },
        'recreated ancestor': { baseline: makeWorkflow({ Group: scope }), draft: makeWorkflow({ group: draftStep }), id: 'Step' },
        'restored trigger': {
          baseline: makeWorkflow({}, { triggers: { Step: trigger } }),
          draft: makeWorkflow({ step: draftStep }),
          id: 'Step',
        },
      };
      const { baseline, draft, id } = scenarios[scenario];
      const result = patchWorkflowRevertNode(draft, baseline, id);

      expect(result).toMatchObject({ changed: false, blockedByIdCollision: true });
      expect(result.workflow).toBe(draft);
    }
  );

  it('can revert a case-only rename when the original Draft operation is replaced', () => {
    const step = { type: 'Compose', inputs: 'baseline', runAfter: {} };
    const result = patchWorkflowRevertNode(makeWorkflow({ step }), makeWorkflow({ Step: step }), 'Step', 'step');

    expect(result.changed).toBe(true);
    expect(result.workflow.definition.actions).toEqual({ Step: step });
  });

  it('restores a removed middle action, walks up missing predecessors, and rewires baseline successors', () => {
    const baseline = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Failed', 'TimedOut'] } },
      C: { type: 'Compose', inputs: 'c', runAfter: { B: ['Succeeded'] } },
      D: { type: 'Compose', inputs: 'd', runAfter: { C: ['Succeeded'] } },
    });
    // Both B and C were removed in draft, so D now runs directly after A.
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      D: { type: 'Compose', inputs: 'd', runAfter: { A: ['Failed', 'TimedOut'] } },
    });

    // Restoring C should inherit nearest surviving ancestor A and rewire D -> C (dropping transitive A -> D)
    const result = patchWorkflowRevertNode(draft, baseline, 'C');
    expect(result.changed).toBe(true);
    expect(result.restoredNode).toBe(true);
    expect(result.workflow.definition.actions?.C.runAfter).toEqual({ A: ['Failed', 'TimedOut'] });
    expect(result.workflow.definition.actions?.D.runAfter).toEqual({ C: ['Succeeded'] });
  });

  it('retains explicit Run After statuses when a missing path reaches the same surviving predecessor', () => {
    const a = { type: 'Compose', inputs: 'a', runAfter: {} };
    const draft = makeWorkflow({ A: a, C: { type: 'Compose', inputs: 'draft', runAfter: {} } });
    const baseline = makeWorkflow({
      A: a,
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'] } },
      C: { type: 'Compose', inputs: 'baseline', runAfter: { B: ['Skipped'], A: ['Failed'] } },
    });

    const result = patchWorkflowRevertRunAfter(draft, baseline, 'C');

    expect(result.workflow.definition.actions?.C.runAfter).toEqual({ A: ['Failed'] });
  });

  it('revives missing ancestor container shells when restoring a removed nested child action', () => {
    const baseline = makeWorkflow({
      Removed_Switch: {
        type: 'Switch',
        expression: '@triggerBody()',
        cases: {
          Case_1: {
            case: 'one',
            actions: {
              Nested_Child: { type: 'Compose', inputs: 'nested', runAfter: {} },
              Sibling_Child: { type: 'Compose', inputs: 'other', runAfter: { Nested_Child: ['Succeeded'] } },
            },
          },
        },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({});

    const result = patchWorkflowRevertNode(draft, baseline, 'Nested_Child');
    expect(result.changed).toBe(true);
    expect(result.restoredNode).toBe(true);
    const revivedSwitch = result.workflow.definition.actions?.Removed_Switch as any;
    expect(revivedSwitch).toBeDefined();
    expect(revivedSwitch.cases.Case_1.case).toBe('one');
    expect(revivedSwitch.cases.Case_1.actions.Nested_Child).toEqual({ type: 'Compose', inputs: 'nested', runAfter: {} });
    // Sibling child inside the revived shell was NOT automatically restored
    expect(revivedSwitch.cases.Case_1.actions.Sibling_Child).toBeUndefined();
  });

  it('returns changed: false when restoring a removed child whose ancestor container changed structural type', () => {
    const baseline = makeWorkflow({
      Parent_1: {
        type: 'Scope',
        actions: { Child_1: { type: 'Compose', inputs: 'c', runAfter: {} } },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({
      Parent_1: { type: 'Compose', inputs: 'not-a-scope', runAfter: {} },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Child_1');
    expect(result.changed).toBe(false);
  });

  it('reverts a removed or modified trigger and synchronizes A2A workflow kind', () => {
    const baseline = makeWorkflow(
      {},
      {
        kind: 'Agent',
        triggers: { A2A_Trigger: { type: 'Request', kind: 'Agent' } },
      }
    );
    const draft = makeWorkflow(
      {},
      {
        kind: 'Stateful',
        triggers: { Http_Trigger: { type: 'Request', kind: 'Http' } },
      }
    );

    expect(isA2ATriggerOperation(baseline.definition.triggers?.A2A_Trigger)).toBe(true);
    const restored = patchWorkflowRevertNode(draft, baseline, 'A2A_Trigger');
    expect(restored.changed).toBe(true);
    expect(restored.restoredNode).toBe(true);
    expect(Object.keys(restored.workflow.definition.triggers ?? {})).toEqual(['A2A_Trigger']);
    expect(restored.workflow.kind).toBe('Agent');

    // Reverting back from Agent to Stateful trigger
    const revertedBack = patchWorkflowRevertNode(restored.workflow, draft, 'Http_Trigger');
    expect(revertedBack.changed).toBe(true);
    expect(Object.keys(revertedBack.workflow.definition.triggers ?? {})).toEqual(['Http_Trigger']);
    expect(revertedBack.workflow.kind).toBe('Stateful');
  });

  it('reverts only runAfter via patchWorkflowRevertRunAfter while preventing cycles', () => {
    const baseline = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'] } },
    });
    // In draft, A was inverted to run after B, and B's inputs were modified.
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: { B: ['Succeeded'] } },
      B: { type: 'Compose', inputs: 'b-edited', runAfter: {} },
    });

    // Reverting B's runAfter cannot add B -> A because A already depends on B (would cycle!)
    const cyclicGuard = patchWorkflowRevertRunAfter(draft, baseline, 'B');
    expect(cyclicGuard.changed).toBe(true);
    expect(cyclicGuard.workflow.definition.actions?.B.runAfter).toEqual({});
    expect(cyclicGuard.workflow.definition.actions?.B.inputs).toBe('b-edited');
    expect(hasRunAfterPath(draft.definition.actions as any, 'A', 'B')).toBe(true);

    // Non-cyclic case: A has no runAfter, B changed status from Succeeded to Failed -> restores Succeeded
    const nonCyclicDraft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b-edited', runAfter: { A: ['Failed'] } },
    });
    const restored = patchWorkflowRevertRunAfter(nonCyclicDraft, baseline, 'B');
    expect(restored.changed).toBe(true);
    expect(restored.workflow.definition.actions?.B.runAfter).toEqual({ A: ['Succeeded'] });
    expect(restored.workflow.definition.actions?.B.inputs).toBe('b-edited');
  });

  it('locates actions across else, default, and agent tool containers via findNodeLocationInDefinition', () => {
    const wf = makeWorkflow({
      If_1: {
        type: 'If',
        actions: {},
        else: { actions: { In_Else: { type: 'Compose', inputs: 1, runAfter: {} } } },
        runAfter: {},
      },
      Switch_1: {
        type: 'Switch',
        cases: {},
        default: { actions: { In_Default: { type: 'Compose', inputs: 2, runAfter: {} } } },
        runAfter: {},
      },
      Agent_1: {
        type: 'Agent',
        tools: {
          Custom_Tool: {
            actions: { In_Tool: { type: 'Compose', inputs: 3, runAfter: {} } },
          },
        },
        runAfter: {},
      },
    });

    expect(findNodeLocationInDefinition(wf.definition, 'In_Else')?.segments).toEqual([{ kind: 'else', parentId: 'If_1' }]);
    expect(findNodeLocationInDefinition(wf.definition, 'In_Default')?.segments).toEqual([{ kind: 'default', parentId: 'Switch_1' }]);
    expect(findNodeLocationInDefinition(wf.definition, 'In_Tool')?.segments).toEqual([
      { kind: 'toolActions', parentId: 'Agent_1', toolKey: 'Custom_Tool' },
    ]);
    expect(resolveAcyclicRunAfter('X', undefined, undefined, {})).toEqual({});
  });

  it('prunes live draft descendants moved out of a removed scope when restoring that scope (no duplicate IDs)', () => {
    const baseline = makeWorkflow({
      Removed_Scope: {
        type: 'Scope',
        actions: {
          Step_1: { type: 'Compose', inputs: 's1', runAfter: {} },
          Moved_Out: { type: 'Compose', inputs: 'moved-base', runAfter: { Step_1: ['Succeeded'] } },
          Step_3: { type: 'Compose', inputs: 's3', runAfter: { Moved_Out: ['Succeeded'] } },
        },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({
      Moved_Out: { type: 'Compose', inputs: 'moved-live', runAfter: {} },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'Removed_Scope');
    expect(result.changed).toBe(true);
    expect(result.restoredNode).toBe(true);
    const restoredScopeActions = (result.workflow.definition.actions?.Removed_Scope as any).actions;
    expect(restoredScopeActions.Moved_Out).toBeUndefined();
    expect(restoredScopeActions.Step_1).toBeDefined();
    expect(restoredScopeActions.Step_3.runAfter).toEqual({ Step_1: ['Succeeded'] });
    expect(result.workflow.definition.actions?.Moved_Out).toEqual({ type: 'Compose', inputs: 'moved-live', runAfter: {} });
  });

  it('restores baseline connection references across all connector formats and $connections parameters, skipping expressions', () => {
    const baseline = makeWorkflow(
      {
        Multi_Format_Scope: {
          type: 'Scope',
          runAfter: {},
          actions: {
            Host_String: { type: 'ApiConnection', inputs: { host: { connection: 'host_str_ref' } }, runAfter: {} },
            Consumption_Param: {
              type: 'ApiConnection',
              inputs: { host: { connection: { name: "@parameters('$connections')['cons_ref']['connectionId']" } } },
              runAfter: {},
            },
            Service_Provider: {
              type: 'ServiceProvider',
              inputs: { serviceProviderConfiguration: { connectionName: 'sp_ref' } },
              runAfter: {},
            },
            Service_Provider_Expr: {
              type: 'ServiceProvider',
              inputs: { serviceProviderConfiguration: { connectionName: "@parameters('dynamicConn')" } },
              runAfter: {},
            },
            Function_Op: { type: 'Function', inputs: { function: { connectionName: 'fn_ref' } }, runAfter: {} },
            Apim_Op: { type: 'ApiManagement', inputs: { apiManagement: { connection: 'apim_ref' } }, runAfter: {} },
            ConnRef_Op: { type: 'OpenApiConnection', inputs: { connectionReference: { connectionName: 'cr_ref' } }, runAfter: {} },
            Agent_Op: {
              type: 'Agent',
              inputs: {
                modelConfigurations: [{ referenceName: 'model_ref' }],
              },
              channels: {
                in: {
                  ch1: {
                    trigger: { type: 'ApiConnection', inputs: { host: { connection: { referenceName: 'chan_in_ref' } } } },
                  },
                },
                out: {
                  ch2: {
                    action: { type: 'ApiConnection', inputs: { host: { connection: { referenceName: 'chan_out_ref' } } } },
                  },
                },
              },
              runAfter: {},
            },
          },
        },
      },
      {
        connectionReferences: {
          host_str_ref: { api: { id: '/apis/a' }, connection: { id: '/conns/a' } } as any,
          cons_ref: { api: { id: '/apis/b' }, connection: { id: '/conns/b' } } as any,
          sp_ref: { api: { id: '/serviceProviders/sp' }, connection: { id: '/conns/sp' } } as any,
          fn_ref: { api: { id: '/apis/fn' }, connection: { id: '/conns/fn' } } as any,
          apim_ref: { api: { id: '/apis/apim' }, connection: { id: '/conns/apim' } } as any,
          cr_ref: { api: { id: '/apis/cr' }, connection: { id: '/conns/cr' } } as any,
          model_ref: { api: { id: '/apis/model' }, connection: { id: '/conns/model' } } as any,
          chan_in_ref: { api: { id: '/apis/in' }, connection: { id: '/conns/in' } } as any,
          chan_out_ref: { api: { id: '/apis/out' }, connection: { id: '/conns/out' } } as any,
        },
        parameters: {
          $connections: {
            type: 'Object',
            value: {
              cons_ref: { id: '/apis/b', connectionId: '/conns/b', connectionName: 'cons' },
            },
          },
        },
      }
    );
    const draft = makeWorkflow({});

    const result = patchWorkflowRevertNode(draft, baseline, 'Multi_Format_Scope');
    expect(result.changed).toBe(true);
    expect(Object.keys(result.workflow.connectionReferences ?? {}).sort()).toEqual([
      'apim_ref',
      'chan_in_ref',
      'chan_out_ref',
      'cons_ref',
      'cr_ref',
      'fn_ref',
      'host_str_ref',
      'model_ref',
      'sp_ref',
    ]);
    expect((result.workflow.parameters?.['$connections']?.value as any)?.cons_ref).toEqual({
      id: '/apis/b',
      connectionId: '/conns/b',
      connectionName: 'cons',
    });
  });

  it('preserves existing draft successor runAfter edges and custom statuses when restoring a removed action', () => {
    const baseline = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      B: { type: 'Compose', inputs: 'b', runAfter: { A: ['Succeeded'] } },
      C: { type: 'Compose', inputs: 'c', runAfter: { B: ['Failed'] } },
    });
    // The Draft changed the generated A/Failed bypass to A/Succeeded and added a dependency on X.
    const draft = makeWorkflow({
      A: { type: 'Compose', inputs: 'a', runAfter: {} },
      X: { type: 'Compose', inputs: 'x', runAfter: {} },
      C: { type: 'Compose', inputs: 'c', runAfter: { A: ['Succeeded'], X: ['Succeeded'] } },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'B');
    expect(result.changed).toBe(true);
    expect(result.workflow.definition.actions?.C.runAfter).toEqual({
      A: ['Succeeded'],
      X: ['Succeeded'],
      B: ['Failed'],
    });
  });

  it('prunes restored scope descendants whose IDs collide with a live draft trigger ID', () => {
    const baseline = makeWorkflow(
      {
        MyScope: {
          type: 'Scope',
          runAfter: {},
          actions: {
            SharedId: { type: 'Compose', inputs: 'baseline-child', runAfter: {} },
            AfterChild: { type: 'Compose', inputs: 'after', runAfter: { SharedId: ['Succeeded'] } },
          },
        },
      },
      { triggers: { manual: { type: 'Request', kind: 'Http' } } }
    );
    const draft = makeWorkflow({}, { triggers: { SharedId: { type: 'Request', kind: 'Http', inputs: { schema: {} } } } });

    const result = patchWorkflowRevertNode(draft, baseline, 'MyScope');
    expect(result.changed).toBe(true);
    expect(result.workflow.definition.triggers?.SharedId).toEqual(draft.definition.triggers?.SharedId);
    const restoredScope = result.workflow.definition.actions?.MyScope as any;
    expect(restoredScope.actions.SharedId).toBeUndefined();
    expect(restoredScope.actions.AfterChild).toBeDefined();
    expect(restoredScope.actions.AfterChild.runAfter).toEqual({});
  });

  it('reuses a moved ancestor container in place instead of creating duplicate parent IDs when restoring a child, and rejects incompatible collisions', () => {
    const baseline = makeWorkflow({
      P: {
        type: 'Scope',
        runAfter: {},
        actions: {
          Child: { type: 'Compose', inputs: 'restored-child', runAfter: {} },
        },
      },
    });
    const draftWithMovedParent = makeWorkflow({
      Wrapper: {
        type: 'Scope',
        runAfter: {},
        actions: {
          P: {
            type: 'Scope',
            runAfter: {},
            actions: {
              Existing: { type: 'Compose', inputs: 'keep', runAfter: {} },
            },
          },
        },
      },
    });

    const reusedResult = patchWorkflowRevertNode(draftWithMovedParent, baseline, 'Child');
    expect(reusedResult.changed).toBe(true);
    expect(reusedResult.restoredNode).toBe(true);
    // Must not create a second root-level P shell
    expect(reusedResult.workflow.definition.actions?.P).toBeUndefined();
    const movedP = (reusedResult.workflow.definition.actions?.Wrapper as any).actions.P;
    expect(movedP.actions.Child).toEqual({ type: 'Compose', inputs: 'restored-child', runAfter: {} });
    expect(movedP.actions.Existing).toEqual({ type: 'Compose', inputs: 'keep', runAfter: {} });

    // If P exists elsewhere with an incompatible type (e.g. Compose or Trigger), reject cleanly without mutating
    const draftWithIncompatibleParent = makeWorkflow({
      Wrapper: {
        type: 'Scope',
        runAfter: {},
        actions: {
          P: { type: 'Compose', inputs: 'not-a-scope', runAfter: {} },
        },
      },
    });
    const rejectedResult = patchWorkflowRevertNode(draftWithIncompatibleParent, baseline, 'Child');
    expect(rejectedResult.changed).toBe(false);
    expect(rejectedResult.workflow).toBe(draftWithIncompatibleParent);
  });

  it('restores baseline channels when reverting a modified Agent while preserving live draft tools', () => {
    const baseline = makeWorkflow({
      My_Agent: {
        type: 'Agent',
        inputs: { model: 'gpt-4o' },
        channels: {
          in: {
            ch1: { trigger: { type: 'ApiConnection', inputs: { host: { connection: { referenceName: 'chan_ref' } } } } },
          },
        },
        tools: {
          Base_Tool: { actions: { Base_Step: { type: 'Compose', inputs: 'base', runAfter: {} } } },
        },
        runAfter: {},
      },
    });
    const draft = makeWorkflow({
      My_Agent: {
        type: 'Agent',
        inputs: { model: 'gpt-4o-mini' },
        channels: {
          in: {
            ch2: { trigger: { type: 'Request', kind: 'Http' } },
          },
        },
        tools: {
          Draft_Tool: { actions: { Draft_Step: { type: 'Compose', inputs: 'draft', runAfter: {} } } },
        },
        runAfter: {},
      },
    });

    const result = patchWorkflowRevertNode(draft, baseline, 'My_Agent');
    expect(result.changed).toBe(true);
    const revertedAgent = result.workflow.definition.actions?.My_Agent as any;
    expect(revertedAgent.inputs).toEqual({ model: 'gpt-4o' });
    expect(revertedAgent.channels).toEqual((baseline.definition.actions?.My_Agent as any).channels);
    expect(revertedAgent.tools).toEqual((draft.definition.actions?.My_Agent as any).tools);
  });

  it('overwrites modified staticResults payloads from baseline on node revert while preserving live scope child staticResults', () => {
    const baseline = makeWorkflow(
      {
        HTTP_1: {
          type: 'Http',
          inputs: { uri: 'https://baseline.example' },
          runtimeConfiguration: { staticResult: { name: 'HTTP_10', staticResultOptions: 'Enabled' } },
          runAfter: {},
        },
        My_Scope: {
          type: 'Scope',
          runAfter: { HTTP_1: ['Succeeded'] },
          actions: {
            Child_Http: {
              type: 'Http',
              inputs: { uri: 'https://child-base.example' },
              runtimeConfiguration: { staticResult: { name: 'Child_Http0', staticResultOptions: 'Enabled' } },
              runAfter: {},
            },
          },
        },
      },
      {
        staticResults: {
          HTTP_10: { status: 'Succeeded', outputs: { body: 'baseline-mock' } },
          Child_Http0: { status: 'Succeeded', outputs: { body: 'child-baseline-mock' } },
        },
      }
    );
    const draft = makeWorkflow(
      {
        HTTP_1: {
          type: 'Http',
          inputs: { uri: 'https://draft.example' },
          runtimeConfiguration: { staticResult: { name: 'HTTP_10', staticResultOptions: 'Enabled' } },
          runAfter: {},
        },
        My_Scope: {
          type: 'Scope',
          description: 'edited-scope',
          runAfter: { HTTP_1: ['Succeeded'] },
          actions: {
            Child_Http: {
              type: 'Http',
              inputs: { uri: 'https://child-draft.example' },
              runtimeConfiguration: { staticResult: { name: 'Child_Http0', staticResultOptions: 'Enabled' } },
              runAfter: {},
            },
          },
        },
      },
      {
        staticResults: {
          HTTP_10: { status: 'Failed', outputs: { body: 'draft-mock' } },
          Child_Http0: { status: 'Failed', outputs: { body: 'child-draft-mock' } },
        },
      }
    );

    const revertedHttp = patchWorkflowRevertNode(draft, baseline, 'HTTP_1');
    expect(revertedHttp.changed).toBe(true);
    expect((revertedHttp.workflow.definition as any).staticResults?.HTTP_10).toEqual({
      status: 'Succeeded',
      outputs: { body: 'baseline-mock' },
    });
    expect((revertedHttp.workflow.definition as any).staticResults?.Child_Http0).toEqual({
      status: 'Failed',
      outputs: { body: 'child-draft-mock' },
    });

    // Reverting same-type Scope preserves live child Child_Http and its edited staticResults
    const revertedScope = patchWorkflowRevertNode(draft, baseline, 'My_Scope');
    expect(revertedScope.changed).toBe(true);
    expect((revertedScope.workflow.definition as any).staticResults?.Child_Http0).toEqual({
      status: 'Failed',
      outputs: { body: 'child-draft-mock' },
    });
  });
});
