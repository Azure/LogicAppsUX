import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { CompareDisplay } from '../CompareDisplay';

const mockDispatch = vi.fn();

const mockState = vi.hoisted(() => ({
  isCompareView: false,
  labels: {
    beforeLabel: 'Production',
    afterLabel: 'Draft',
  },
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
  orderedChangedNodeIds: [] as string[],
  nodeStatuses: {} as Record<string, 'added' | 'modified' | 'removed' | 'unchanged'>,
  nodeDisplayNames: {} as Record<string, string>,
  selectedNodeId: undefined as string | undefined,
  isPanelCollapsed: true,
  currentPanelMode: undefined as string | undefined,
}));

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
}));

vi.mock('../../core/state/compare', () => ({
  useIsCompareView: () => mockState.isCompareView,
  useCompareLabels: () => mockState.labels,
  useCompareSummary: () => mockState.summary,
  useNonWorkflowCompareCounts: () => mockState.nonWorkflowCounts,
  useOrderedChangedNodeIds: () => mockState.orderedChangedNodeIds,
  useNodeCompareStatus: (nodeId?: string) => (nodeId ? mockState.nodeStatuses[nodeId] : undefined),
}));

vi.mock('../../core/state/panel/panelSelectors', () => ({
  useOperationPanelSelectedNodeId: () => mockState.selectedNodeId,
  useIsPanelCollapsed: () => mockState.isPanelCollapsed,
  useCurrentPanelMode: () => mockState.currentPanelMode,
}));

vi.mock('../../core/state/workflow/workflowSelectors', () => ({
  useNodeDisplayName: (nodeId?: string) => (nodeId ? (mockState.nodeDisplayNames[nodeId] ?? nodeId) : ''),
}));

describe('CompareDisplay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockDispatch.mockClear();
    mockState.labels = { beforeLabel: 'Production', afterLabel: 'Draft' };
    mockState.orderedChangedNodeIds = [];
    mockState.nodeStatuses = {};
    mockState.nodeDisplayNames = {};
    mockState.selectedNodeId = undefined;
    mockState.isPanelCollapsed = true;
    mockState.currentPanelMode = undefined;
    mockState.nonWorkflowCounts = {
      workflowParameters: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      connectionReferences: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      notes: { added: 0, modified: 0, removed: 0, unchanged: 0 },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders nothing when compare view is inactive', () => {
    mockState.isCompareView = false;
    const { container } = render(<CompareDisplay />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the no-differences message and configured before/after labels when all counts are zero', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 0, modified: 0, removed: 0, unchanged: 3, edgeChanges: 0 };
    const { rerender } = render(<CompareDisplay />);
    expect(screen.getByTestId('msla-compare-display')).toBeInTheDocument();
    expect(screen.getByText('Compare: Production vs. Draft')).toBeInTheDocument();
    expect(screen.getByText('No differences between Production and Draft.')).toBeInTheDocument();

    mockState.labels = { beforeLabel: 'Version 1', afterLabel: 'Version 2' };
    rerender(<CompareDisplay />);
    expect(screen.getByText('Compare: Version 1 vs. Version 2')).toBeInTheDocument();
    expect(screen.getByText('No differences between Version 1 and Version 2.')).toBeInTheDocument();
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

  it('steps through changed nodes with wrap-around, syncs with panel selection, and focuses the canvas', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 1, modified: 1, removed: 1, unchanged: 2, edgeChanges: 0 };
    mockState.orderedChangedNodeIds = ['Init_Total', 'Legacy_Step', 'VIP_Discount'];
    mockState.nodeStatuses = {
      Init_Total: 'modified',
      Legacy_Step: 'removed',
      VIP_Discount: 'added',
    };
    mockState.nodeDisplayNames = {
      Init_Total: 'Initialize Order Total',
      Legacy_Step: 'Validate Legacy Format',
      VIP_Discount: 'Calculate VIP Discount',
    };

    const { container, rerender } = render(<CompareDisplay />);
    expect(screen.getByTestId('compare-change-pager')).toBeInTheDocument();
    expect(screen.getByTestId('compare-pager-count')).toHaveTextContent('– / 3');
    // No divider between the summary counts row and the change pager
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(0);

    // Next from unselected navigates to first changed node
    fireEvent.click(screen.getByTestId('compare-pager-next'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => c[0].type)).toEqual([
      'workflow/collapseGraphsToShowNode',
      'panel/changePanelNode',
      'workflow/setFocusNode',
    ]);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual(['Init_Total', 'Init_Total', 'Init_Total']);

    // Previous from unselected wraps to last changed node
    mockDispatch.mockClear();
    fireEvent.click(screen.getByTestId('compare-pager-prev'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual(['VIP_Discount', 'VIP_Discount', 'VIP_Discount']);

    // When a changed node is selected in the Operation panel, pager reflects its index and title
    mockState.currentPanelMode = 'Operation';
    mockState.isPanelCollapsed = false;
    mockState.selectedNodeId = 'VIP_Discount';
    rerender(<CompareDisplay />);

    expect(screen.getByTestId('compare-pager-count')).toHaveTextContent('3 / 3');
    expect(screen.getByTestId('compare-pager-node-name')).toHaveTextContent('Calculate VIP Discount');

    // Next from last wraps back to first
    mockDispatch.mockClear();
    fireEvent.click(screen.getByTestId('compare-pager-next'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual(['Init_Total', 'Init_Total', 'Init_Total']);

    // Previous from last moves to second
    mockDispatch.mockClear();
    fireEvent.click(screen.getByTestId('compare-pager-prev'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual(['Legacy_Step', 'Legacy_Step', 'Legacy_Step']);
  });

  it('renders non-workflow buttons with per-status count+icon badges (omitting zeros) and opens panels on click', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 0, modified: 0, removed: 0, unchanged: 2, edgeChanges: 0 };
    mockState.nonWorkflowCounts = {
      workflowParameters: { added: 2, modified: 1, removed: 3, unchanged: 1 },
      connectionReferences: { added: 1, modified: 2, removed: 0, unchanged: 0 },
      notes: { added: 1, modified: 0, removed: 1, unchanged: 0 },
    };
    const { container } = render(<CompareDisplay />);

    expect(screen.queryByTestId('compare-change-pager')).not.toBeInTheDocument();
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);

    const paramsButton = screen.getByTestId('compare-open-parameters-button');
    const connectionsButton = screen.getByTestId('compare-open-connections-button');

    expect(paramsButton).toHaveTextContent('Parameters');
    expect(paramsButton).toHaveAttribute('aria-label', 'Parameters: 2 added, 1 modified, 3 removed');
    const paramsAdded = screen.getByTestId('compare-parameters-badge-added');
    const paramsModified = screen.getByTestId('compare-parameters-badge-modified');
    const paramsRemoved = screen.getByTestId('compare-parameters-badge-removed');
    expect(paramsAdded).toHaveTextContent('2');
    expect(paramsAdded).toHaveAttribute('aria-label', '2 added');
    expect(paramsAdded.querySelector('[data-compare-icon="add"]')).toBeInTheDocument();
    expect(paramsModified).toHaveTextContent('1');
    expect(paramsModified).toHaveAttribute('aria-label', '1 modified');
    expect(paramsModified.querySelector('[data-compare-icon="edit"]')).toBeInTheDocument();
    expect(paramsRemoved).toHaveTextContent('3');
    expect(paramsRemoved).toHaveAttribute('aria-label', '3 removed');
    expect(paramsRemoved.querySelector('[data-compare-icon="subtract"]')).toBeInTheDocument();

    expect(connectionsButton).toHaveTextContent('Connections');
    expect(connectionsButton).toHaveAttribute('aria-label', 'Connections: 1 added, 2 modified');
    const connectionsAdded = screen.getByTestId('compare-connections-badge-added');
    const connectionsModified = screen.getByTestId('compare-connections-badge-modified');
    expect(connectionsAdded).toHaveTextContent('1');
    expect(connectionsAdded).toHaveAttribute('aria-label', '1 added');
    expect(connectionsAdded.querySelector('[data-compare-icon="add"]')).toBeInTheDocument();
    expect(connectionsModified).toHaveTextContent('2');
    expect(connectionsModified).toHaveAttribute('aria-label', '2 modified');
    expect(connectionsModified.querySelector('[data-compare-icon="edit"]')).toBeInTheDocument();
    expect(screen.queryByTestId('compare-connections-badge-removed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('compare-notes-changes-chip')).not.toBeInTheDocument();

    fireEvent.click(paramsButton);
    fireEvent.click(connectionsButton);
    expect(mockDispatch).toHaveBeenCalledTimes(2);
    expect(mockDispatch.mock.calls[0][0].payload).toEqual({ panelMode: 'WorkflowParameters' });
    expect(mockDispatch.mock.calls[1][0].payload).toEqual({ panelMode: 'Connection' });
  });

  it('renders custom footer action buttons with divider when actions are provided, including with zero changes', () => {
    mockState.isCompareView = true;
    mockState.summary = { added: 0, modified: 0, removed: 0, unchanged: 2, edgeChanges: 0 };
    const onClose = vi.fn();
    const onPromote = vi.fn();

    const { container, rerender } = render(
      <CompareDisplay
        actions={[
          { id: 'close', label: 'Close', onClick: onClose },
          {
            id: 'promote',
            label: 'Promote',
            appearance: 'primary',
            onClick: onPromote,
            disabled: true,
            tooltip: 'Publish draft to production',
          },
        ]}
      />
    );

    expect(screen.getByTestId('compare-display-actions')).toBeInTheDocument();
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);

    const closeBtn = screen.getByTestId('compare-action-close');
    const promoteBtn = screen.getByTestId('compare-action-promote');
    expect(closeBtn).toHaveTextContent('Close');
    expect(closeBtn).not.toBeDisabled();
    expect(promoteBtn).toHaveTextContent('Promote');
    expect(promoteBtn).toBeDisabled();

    fireEvent.click(closeBtn);
    fireEvent.click(promoteBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPromote).not.toHaveBeenCalled();

    // Omitting actions removes the footer row and divider
    rerender(<CompareDisplay actions={[]} />);
    expect(screen.queryByTestId('compare-display-actions')).not.toBeInTheDocument();
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(0);
  });
});
