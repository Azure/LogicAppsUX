import { act, render } from '@testing-library/react';
import type { Edge, Node } from '@xyflow/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReactFlowWrapper } from '../ReactFlow';

const mocks = vi.hoisted(() => ({
  flowEdges: [] as unknown[][],
  updateNodeInternals: vi.fn(),
  states: { nodes: [] as Node[], edges: [] as Edge[] },
}));

vi.mock('@xyflow/react', () => ({
  PanOnScrollMode: { Vertical: 'vertical' },
  ReactFlow: (props: { edges: Edge[] }) => {
    mocks.flowEdges.push(props.edges);
    return null;
  },
  useNodesInitialized: () => true,
  useReactFlow: () => ({ getIntersectingNodes: vi.fn(), screenToFlowPosition: vi.fn(), getInternalNode: vi.fn() }),
  useUpdateNodeInternals: () => mocks.updateNodeInternals,
}));
vi.mock('react-redux', () => ({
  useDispatch: () => vi.fn(),
  useSelector: (selector: (state: unknown) => unknown) =>
    selector({
      dataMap: {
        present: {
          isDirty: false,
          curDataMapOperation: {
            needsLayout: false,
            sourceSchema: undefined,
            targetSchema: undefined,
            sourceSchemaTreeData: { startIndex: 0 },
            targetSchemaTreeData: { startIndex: 0 },
          },
        },
      },
    }),
}));
vi.mock('react-intl', () => ({ useIntl: () => ({ formatMessage: ({ defaultMessage }: { defaultMessage: string }) => defaultMessage }) }));
vi.mock('react-dnd', () => ({ useDrop: () => [{}, vi.fn()] }));
vi.mock('use-resize-observer', () => ({ default: () => ({ width: 800, height: 600 }) }));
vi.mock('../useReactflowStates', () => ({ default: () => mocks.states }));
vi.mock('../../../core/state/selectors/selectors', () => ({ useSchemasButNoConnections: () => false }));
vi.mock('../../../ui/hooks/useAutoLayout', () => ({ autoLayout: vi.fn() }));
vi.mock('../styles', () => ({ reactFlowStyle: {}, useStyles: () => ({}) }));
vi.mock('../EdgePopOver', () => ({ default: () => null }));
vi.mock('../../common/reactflow/nodes/SchemaPanelNode', () => ({ default: () => null }));
vi.mock('../../common/reactflow/edges/ConnectionLine', () => ({ default: () => null }));
vi.mock('../../common/reactflow/edges/ConnectedEdge', () => ({ default: () => null }));
vi.mock('../../common/reactflow/FunctionNode', () => ({ FunctionNode: () => null }));
vi.mock('../../common/reactflow/CanvasNode', () => ({ default: () => null }));

const node = (id: string, x = 0): Node => ({ id, position: { x, y: 0 }, data: {} });
const edge: Edge = { id: 'a-b', source: 'a', target: 'b' };
const lastEdges = () => mocks.flowEdges[mocks.flowEdges.length - 1];
const flushFrames = async () => {
  await act(async () => {
    await vi.runAllTimersAsync();
  });
};

describe('ReactFlowWrapper edge readiness', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    mocks.flowEdges.length = 0;
    mocks.updateNodeInternals.mockClear();
    mocks.states = { nodes: [node('a'), node('b')], edges: [edge] };
  });

  it('keeps edges visible for position-only updates and re-measures when node membership changes', async () => {
    const { rerender } = render(<ReactFlowWrapper />);
    await flushFrames();
    expect(lastEdges()).toEqual([edge]);
    expect(mocks.updateNodeInternals).toHaveBeenLastCalledWith(['a', 'b']);

    mocks.states = { nodes: [node('a', 50), node('b')], edges: [edge] };
    rerender(<ReactFlowWrapper />);
    expect(lastEdges()).toEqual([edge]);
    expect(mocks.updateNodeInternals).toHaveBeenCalledTimes(1);

    mocks.states = { nodes: [node('a', 50), node('b'), node('c')], edges: [edge] };
    rerender(<ReactFlowWrapper />);
    expect(lastEdges()).toEqual([]);
    await flushFrames();
    expect(lastEdges()).toEqual([edge]);
    expect(mocks.updateNodeInternals).toHaveBeenLastCalledWith(['a', 'b', 'c']);
  });
});
