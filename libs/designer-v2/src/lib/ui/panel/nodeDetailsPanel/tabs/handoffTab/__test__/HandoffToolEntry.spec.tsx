import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { HandoffToolEntry } from '../HandoffToolEntry';

const mockDispatch = vi.fn();
let mockIsCompareView = true;

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: any) => any) =>
    selector({
      designerOptions: { readOnly: false },
      compare: { isCompareView: mockIsCompareView },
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

vi.mock('../../../../../../core/state/workflow/workflowSelectors', () => ({
  useHandoffActionsForAgent: () => [
    { id: 'action_1', toolId: 'tool_1', targetId: 'agent_2', toolDescription: 'Initial handoff description' },
  ],
  useNodeDisplayName: (id: string) => id,
  useReplacedIds: () => ({}),
  useWorkflowNode: () => ({ id: 'tool_1', children: [] }),
}));

vi.mock('../../../../../../core/state/operation/operationSelector', () => ({
  useOperationParameterByName: () => ({ id: 'desc-param-id' }),
}));

vi.mock('../../../../../../core', () => ({
  createLiteralValueSegment: (value: string) => ({ id: 'seg', type: 'literal', value }),
  getOutputTokenSections: () => [],
  getExpressionTokenSections: () => [],
}));

vi.mock('../../parametersTab', () => ({
  ParameterSection: () => null,
}));

describe('HandoffToolEntry read-only (Compare mode) protection', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
    mockIsCompareView = true;
  });

  it('disables Delete button and description textarea and blocks mutations when Compare mode is active', () => {
    const { getByRole, getByDisplayValue } = render(
      <IntlProvider locale="en" defaultLocale="en">
        <HandoffToolEntry agentId="agent_1" toolId="tool_1" />
      </IntlProvider>
    );

    const deleteButton = getByRole('button', { name: 'Delete handoff' }) as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(true);
    fireEvent.click(deleteButton);

    const descriptionTextarea = getByDisplayValue('Initial handoff description') as HTMLTextAreaElement;
    expect(descriptionTextarea.disabled).toBe(true);
    fireEvent.blur(descriptionTextarea, { target: { value: 'Edited in compare' } });

    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('enables controls and dispatches mutations when not in Compare mode', () => {
    mockIsCompareView = false;
    const { getByRole, getByDisplayValue } = render(
      <IntlProvider locale="en" defaultLocale="en">
        <HandoffToolEntry agentId="agent_1" toolId="tool_1" />
      </IntlProvider>
    );

    const deleteButton = getByRole('button', { name: 'Delete handoff' }) as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(false);
    fireEvent.click(deleteButton);

    const descriptionTextarea = getByDisplayValue('Initial handoff description') as HTMLTextAreaElement;
    expect(descriptionTextarea.disabled).toBe(false);
    fireEvent.blur(descriptionTextarea, { target: { value: 'Updated description' } });

    expect(mockDispatch).toHaveBeenCalledTimes(2);
  });
});
