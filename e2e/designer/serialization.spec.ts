import { test, expect } from '@playwright/test';
import { GoToMockWorkflow } from './utils/GoToWorkflow';
import { getSerializedWorkflowFromState, getSerializedWorkflowFromStateV2 } from './utils/designerFunctions';
import panelData from '../../__mocks__/workflows/Panel.json' with { type: 'json' };
import switchData from '../../__mocks__/workflows/Switch.json' with { type: 'json' };
import unicodeKeysData from '../../__mocks__/workflows/UnicodeKeys.json' with { type: 'json' };
import foreachData from '../../__mocks__/workflows/simpleForeach.json' with { type: 'json' };
import runAfterData from '../../__mocks__/workflows/RunAfter.json' with { type: 'json' };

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
      await page.goto('/v2');
      await GoToMockWorkflow(page, 'ForEach');

      const serialized = await getSerializedWorkflowFromStateV2(page);
      const { Foreach, Foreach_empty } = foreachData.definition.actions;
      const { Increment_variable_2, Foreach_nested } = Foreach.actions;

      // The serializer omits empty runAfter maps for the first actions inside a loop.
      expect(serialized.definition.actions.Foreach).toEqual({
        ...Foreach,
        actions: {
          ...Foreach.actions,
          Increment_variable_2: { ...Increment_variable_2, runAfter: undefined },
          Foreach_nested: {
            ...Foreach_nested,
            actions: {
              ...Foreach_nested.actions,
              Increment_variable_4: { ...Foreach_nested.actions.Increment_variable_4, runAfter: undefined },
            },
          },
        },
      });
      expect(serialized.definition.actions.Foreach_empty).toEqual(Foreach_empty);
    });

    test('V2 preserves multi-predecessor run-after statuses and response settings through a round trip', async ({ page }) => {
      await page.goto('/v2');
      await GoToMockWorkflow(page, 'General Run After');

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
