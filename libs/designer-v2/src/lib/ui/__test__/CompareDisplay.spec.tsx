import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { CompareDisplay } from '../CompareDisplay';

const mockDispatch = vi.fn();

const mockState = vi.hoisted(() => ({
  isCompareView: false,
  summary: {
    added: 0,
    modified: 0,
    removed: 0,
    unchanged: 0,
    edgeChanges: 0,
  },
  nonWorkflowCounts: {
    workflowParameters: { added: 0, modified: 0, removed: 0, unchanged: 0 },
    connectionReferences: { added: 0, modified: 0, removed: 0, unchanged: 0 },
    notes: { added: 0, modified: 0, removed: 0, unchanged: 0 },
  },
}));

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
}));

vi.mock('../../core/state/compare', () => ({
  useIsCompareView: () => mockState.isCompareView,
  useCompareSummary: () => mockState.summary,
  useNonWorkflowCompareCounts: () => mockState.nonWorkflowCounts,
}));

describe('CompareDisplay', () => {
  beforeEach(() => {
    mockDispatch.mockClear();
    mockState.nonWorkflowCounts = {
      workflowParameters: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      connectionReferences: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      notes: { added: 0, modified: 0, removed: 0, unchanged: 0 },
    };
  });

  it('renders nothing when compare view is inactive', () => {
    mockState.isCompareView = false;
    const { container } = render(<CompareDisplay />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the no-differences message when all counts are zero', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 0, modified: 0, removed: 0, unchanged: 3, edgeChanges: 0 };
    render(<CompareDisplay />);
    expect(screen.getByTestId('msla-compare-display')).toBeInTheDocument();
    expect(screen.getByText('No differences between draft and production.')).toBeInTheDocument();
  });

  it('shows added, modified, and removed counts with Fluent icons when changes exist', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 2, modified: 1, removed: 3, unchanged: 4, edgeChanges: 2 };
    render(<CompareDisplay />);
    const addedItem = screen.getByTestId('compare-summary-added');
    const modifiedItem = screen.getByTestId('compare-summary-modified');
    const removedItem = screen.getByTestId('compare-summary-removed');
    expect(addedItem.querySelector('[data-compare-icon="add"]')).toBeInTheDocument();
    expect(addedItem).toHaveTextContent('2 Added');
    expect(modifiedItem.querySelector('[data-compare-icon="edit"]')).toBeInTheDocument();
    expect(modifiedItem).toHaveTextContent('1 Modified');
    expect(removedItem.querySelector('[data-compare-icon="subtract"]')).toBeInTheDocument();
    expect(removedItem).toHaveTextContent('3 Removed');
  });

  it('renders non-workflow change chips and opens WorkflowParameters / Connection panels on click', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 0, modified: 0, removed: 0, unchanged: 2, edgeChanges: 0 };
    mockState.nonWorkflowCounts = {
      workflowParameters: { added: 1, modified: 1, removed: 1, unchanged: 1 },
      connectionReferences: { added: 1, modified: 1, removed: 0, unchanged: 0 },
      notes: { added: 1, modified: 0, removed: 1, unchanged: 0 },
    };
    render(<CompareDisplay />);

    const paramsChip = screen.getByTestId('compare-open-parameters-button');
    const connectionsChip = screen.getByTestId('compare-open-connections-button');
    const notesChip = screen.getByTestId('compare-notes-changes-chip');

    expect(paramsChip).toHaveTextContent('Parameters');
    expect(paramsChip).toHaveTextContent('3');
    expect(connectionsChip).toHaveTextContent('Connections');
    expect(connectionsChip).toHaveTextContent('2');
    expect(notesChip).toHaveTextContent('Notes');
    expect(notesChip).toHaveTextContent('2');

    fireEvent.click(paramsChip);
    fireEvent.click(connectionsChip);
    expect(mockDispatch).toHaveBeenCalledTimes(2);
    expect(mockDispatch.mock.calls[0][0].payload).toEqual({ panelMode: 'WorkflowParameters' });
    expect(mockDispatch.mock.calls[1][0].payload).toEqual({ panelMode: 'Connection' });
  });
});
