import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { HandoffToolEntry } from '../HandoffToolEntry';

const mockDispatch = vi.fn();

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: any) => any) =>
    selector({
      designerOptions: { readOnly: false },
      compare: { isCompareView: true },
      operations: { inputParameters: {} },
      tokens: { variables: {}, outputTokens: {} },
      workflowParameters: { definitions: {} },
      workflow: {
        nodesMetadata: {},
        operations: {
          tool_1: { type: 'Handoff', inputs: {} },
        },
        idReplacements: {},
      },
    }),
}));

vi.mock('../../../../../core/state/workflow/workflowSelectors', () => ({
  useHandoffActionsForAgent: () => ({
    tool_1: { id: 'action_1', targetId: 'agent_2', toolDescription: 'Initial handoff description' },
  }),
  useNodeDisplayName: (id: string) => id,
  useWorkflowNode: () => ({ id: 'tool_1', children: [] }),
}));

vi.mock('../../../../../core/state/operation/operationSelector', () => ({
  useOperationParameterByName: () => ({ id: 'desc-param-id' }),
}));

vi.mock('../../../../../core/utils/tokens', () => ({
  getOutputTokenSections: () => [],
  getExpressionTokenSections: () => [],
}));

vi.mock('../../../../../core/state/panel/panelSelectors', () => ({
  useSelectedNodeId: () => 'agent_1',
}));

vi.mock('../../../../settings/settingsection/settingTokenField', () => ({
  SettingTokenField: () => null,
}));

describe('HandoffToolEntry read-only (Compare mode) protection', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
  });

  it('disables Delete button and description textarea and blocks mutations when readOnly is true', () => {
    const { getByRole } = render(
      <IntlProvider locale="en" defaultLocale="en">
        <HandoffToolEntry agentId="agent_1" toolId="tool_1" />
      </IntlProvider>
    );

    const deleteButton = getByRole('button', { name: 'Delete handoff' }) as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(true);
    fireEvent.click(deleteButton);

    const descriptionTextarea = getByRole('textbox', { name: /Handoff description/i }) as HTMLTextAreaElement;
    expect(descriptionTextarea.disabled).toBe(true);
    fireEvent.blur(descriptionTextarea, { target: { value: 'Edited in compare' } });

    expect(mockDispatch).not.toHaveBeenCalled();
  });
});
