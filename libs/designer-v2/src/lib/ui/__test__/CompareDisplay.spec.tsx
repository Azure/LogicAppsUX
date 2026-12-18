import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { CompareDisplay } from '../CompareDisplay';

const mockDispatch = vi.fn();
const zeroCounts = { added: 0, modified: 0, removed: 0, unchanged: 0 };

const mockState = vi.hoisted(() => ({
  isCompareView: false,
  labels: { beforeLabel: 'Production', afterLabel: 'Draft' },
  summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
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
  effectiveGraph: undefined as any,
}));

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useStore: () => ({ getState: () => ({}) }),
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
  selectEffectiveWorkflowGraph: () => mockState.effectiveGraph,
}));

describe('CompareDisplay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockDispatch.mockClear();
    Object.assign(mockState, {
      isCompareView: true,
      labels: { beforeLabel: 'Production', afterLabel: 'Draft' },
      summary: { added: 0, modified: 0, removed: 0, unchanged: 2, edgeChanges: 0 },
      orderedChangedNodeIds: [],
      nodeStatuses: {},
      nodeDisplayNames: {},
      selectedNodeId: undefined,
      isPanelCollapsed: true,
      currentPanelMode: undefined,
      effectiveGraph: { id: 'root', children: [{ id: 'Init_Total' }, { id: 'Legacy_Step' }, { id: 'VIP_Discount' }] },
      nonWorkflowCounts: { workflowParameters: { ...zeroCounts }, connectionReferences: { ...zeroCounts }, notes: { ...zeroCounts } },
    });
  });

  afterEach(() => vi.useRealTimers());

  it('hides when inactive and shows configured labels and zero-diff state when active', () => {
    mockState.isCompareView = false;
    const { container, rerender } = render(<CompareDisplay />);
    expect(container.firstChild).toBeNull();

    mockState.isCompareView = true;
    mockState.labels = { beforeLabel: 'Version 1', afterLabel: 'Version 2' };
    rerender(<CompareDisplay />);
    expect(screen.getByText('Compare: Version 1 vs. Version 2')).toBeInTheDocument();
    expect(screen.getByText('No differences between Version 1 and Version 2.')).toBeInTheDocument();
  });

  it('steps through changed nodes with wrap-around, syncs with panel selection, and focuses the canvas using the effective graph', () => {
    mockState.summary = { added: 1, modified: 1, removed: 1, unchanged: 2, edgeChanges: 0 };
    mockState.orderedChangedNodeIds = ['Init_Total', 'Legacy_Step', 'VIP_Discount'];
    mockState.nodeStatuses = { Init_Total: 'modified', Legacy_Step: 'removed', VIP_Discount: 'added' };
    mockState.nodeDisplayNames = { VIP_Discount: 'Calculate VIP Discount' };

    const { rerender } = render(<CompareDisplay />);
    expect(screen.getByTestId('compare-summary-added')).toHaveTextContent('1 Added');
    expect(screen.getByTestId('compare-pager-count')).toHaveTextContent('– / 3');

    fireEvent.click(screen.getByTestId('compare-pager-next'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => [c[0].type, c[0].payload])).toEqual([
      ['workflow/collapseGraphsToShowNode', { nodeId: 'Init_Total', graph: mockState.effectiveGraph }],
      ['panel/changePanelNode', 'Init_Total'],
      ['workflow/setFocusNode', 'Init_Total'],
    ]);

    mockDispatch.mockClear();
    fireEvent.click(screen.getByTestId('compare-pager-prev'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual([
      { nodeId: 'VIP_Discount', graph: mockState.effectiveGraph },
      'VIP_Discount',
      'VIP_Discount',
    ]);

    mockState.currentPanelMode = 'Operation';
    mockState.isPanelCollapsed = false;
    mockState.selectedNodeId = 'VIP_Discount';
    rerender(<CompareDisplay />);
    expect(screen.getByTestId('compare-pager-count')).toHaveTextContent('3 / 3');
    expect(screen.getByTestId('compare-pager-node-name')).toHaveTextContent('Calculate VIP Discount');

    mockDispatch.mockClear();
    fireEvent.click(screen.getByTestId('compare-pager-next'));
    vi.advanceTimersByTime(100);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual([
      { nodeId: 'Init_Total', graph: mockState.effectiveGraph },
      'Init_Total',
      'Init_Total',
    ]);
  });

  it('renders accessible non-workflow buttons and custom footer actions', () => {
    mockState.nonWorkflowCounts = {
      workflowParameters: { added: 2, modified: 1, removed: 3, unchanged: 1 },
      connectionReferences: { added: 1, modified: 2, removed: 0, unchanged: 0 },
      notes: { added: 1, modified: 0, removed: 1, unchanged: 0 },
    };
    const onClose = vi.fn();
    const onPromote = vi.fn();
    const { rerender } = render(
      <CompareDisplay
        actions={[
          { id: 'close', label: 'Close', onClick: onClose },
          { id: 'promote', label: 'Promote', appearance: 'primary', onClick: onPromote, disabled: true },
        ]}
      />
    );

    const paramsBtn = screen.getByTestId('compare-open-parameters-button');
    const connBtn = screen.getByTestId('compare-open-connections-button');
    expect(paramsBtn).toHaveAttribute('aria-label', 'Parameters: 2 added, 1 modified, 3 removed');
    expect(screen.getByTestId('compare-parameters-badge-added')).toHaveAttribute('aria-label', '2 added');
    expect(connBtn).toHaveAttribute('aria-label', 'Connections: 1 added, 2 modified');
    expect(screen.queryByTestId('compare-connections-badge-removed')).not.toBeInTheDocument();

    fireEvent.click(paramsBtn);
    fireEvent.click(connBtn);
    expect(mockDispatch.mock.calls.map((c) => c[0].payload)).toEqual([{ panelMode: 'WorkflowParameters' }, { panelMode: 'Connection' }]);

    fireEvent.click(screen.getByTestId('compare-action-close'));
    fireEvent.click(screen.getByTestId('compare-action-promote'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPromote).not.toHaveBeenCalled();

    rerender(<CompareDisplay actions={[]} />);
    expect(screen.queryByTestId('compare-display-actions')).not.toBeInTheDocument();
  });
});
