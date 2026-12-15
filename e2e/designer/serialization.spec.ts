import { test, expect } from '@playwright/test';
import { GoToMockWorkflow } from './utils/GoToWorkflow';
import { getSerializedWorkflowFromState, getSerializedWorkflowFromStateV2 } from './utils/designerFunctions';
import panelData from '../../__mocks__/workflows/Panel.json' with { type: 'json' };
import switchData from '../../__mocks__/workflows/Switch.json' with { type: 'json' };
import unicodeKeysData from '../../__mocks__/workflows/UnicodeKeys.json' with { type: 'json' };
import allScopeNodesData from '../../__mocks__/workflows/AllScopeNodes.json' with { type: 'json' };
import runAfterData from '../../__mocks__/workflows/RunAfter.json' with { type: 'json' };
import { openSharedWorkflow } from './utils/sharedNodeUi';

test.describe(
  'Serialization Tests',
  {
    tag: '@mock',
  },
  () => {
    test('Should serialize the workflow after deserializing it and match', async ({ page }) => {
      await page.goto('/');

      await GoToMockWorkflow(page, 'Panel');

      const serialized: any = await getSerializedWorkflowFromState(page);

      expect({
        connectionReferences: panelData.connectionReferences,
        parameters: panelData.parameters,
        definition: panelData.definition,
      }).toEqual(serialized as any);
    });

    test('Should serialize the workflow after deserializing it and match with a switch statement', async ({ page }) => {
      await page.goto('/');
      await GoToMockWorkflow(page, 'Switch');

      const serialized: any = await getSerializedWorkflowFromState(page);

      expect({ connectionReferences: {}, parameters: {}, definition: switchData.definition }).toEqual(serialized as any);
    });

    test('Should serialize the workflow after deserializing it and match with some strings and keys containing unicode characters', async ({
      page,
    }) => {
      await page.goto('/');

      await GoToMockWorkflow(page, 'Unicode Keys');

      const serialized: any = await getSerializedWorkflowFromState(page);

      expect({ connectionReferences: {}, parameters: {}, definition: unicodeKeysData.definition }).toEqual(serialized as any);
    });

    test('V2 preserves nested and empty foreach definitions through a round trip', async ({ page }) => {
      await openSharedWorkflow(page, 'All Scope Nodes', 'omitted');

      const serialized = await getSerializedWorkflowFromStateV2(page);
      const actual = serialized.definition.actions.Switch.cases.ForEach_Case.actions.ForEach;
      const expected = structuredClone(allScopeNodesData.definition.actions.Switch.cases.ForEach_Case.actions.ForEach);

      // The serializer omits empty runAfter maps on the first action in each nested graph.
      Reflect.deleteProperty(expected, 'runAfter');
      Reflect.deleteProperty(expected.actions.ForEach_Action_1, 'runAfter');
      Reflect.deleteProperty(expected.actions.ForEach_nested.actions.ForEach_Action_2, 'runAfter');

      expect(actual).toStrictEqual(expected);
    });

    test('V2 preserves multi-predecessor run-after statuses and response settings through a round trip', async ({ page }) => {
      await openSharedWorkflow(page, 'General Run After', 'omitted');

      const serialized = await getSerializedWorkflowFromStateV2(page);
      const response = serialized.definition.actions.Response;
      const expected = runAfterData.definition.actions.Response;

      expect(response.runAfter).toEqual(expected.runAfter);
      expect(serialized.definition.actions.Terminate_2.runAfter).toEqual(runAfterData.definition.actions.Terminate_2.runAfter);
      expect(response.inputs).toEqual(expected.inputs);
      expect(response.kind).toEqual(expected.kind);
      expect(response.operationOptions).toEqual(expected.operationOptions);
      expect(response.runtimeConfiguration).toEqual(expected.runtimeConfiguration);
      expect(response.trackedProperties).toEqual(expected.trackedProperties);
    });
  }
);
