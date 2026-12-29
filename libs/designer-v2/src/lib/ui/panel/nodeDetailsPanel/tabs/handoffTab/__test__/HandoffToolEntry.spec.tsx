import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { HandoffToolEntry } from '../HandoffToolEntry';

const mockDispatch = vi.fn();
let mockReadOnly = false;
let mockIsCompareView = true;
let mockCompareNodes: Record<string, { status: string }> = {};

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: any) => any) =>
    selector({
      designerOptions: { readOnly: mockReadOnly },
      compare: { isCompareView: mockIsCompareView, nodes: mockCompareNodes },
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
  selectEffectiveWorkflowGraph: (state: any) => state.workflow?.graph,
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

describe('HandoffToolEntry read-only and removed compare node protection', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
    mockReadOnly = false;
    mockIsCompareView = true;
    mockCompareNodes = {};
  });

  it('disables Delete button and description textarea and blocks mutations when the handoff tool is removed in Compare mode', () => {
    mockCompareNodes = { tool_1: { status: 'removed' } };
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

  it('disables controls and blocks mutations when designer is readOnly', () => {
    mockReadOnly = true;
    mockIsCompareView = false;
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
    fireEvent.blur(descriptionTextarea, { target: { value: 'Edited while readOnly' } });

    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('enables controls and dispatches mutations for live nodes in Editable Compare mode', () => {
    mockIsCompareView = true;
    mockCompareNodes = { tool_1: { status: 'modified' } };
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
