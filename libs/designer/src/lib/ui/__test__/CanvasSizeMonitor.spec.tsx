import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import { CanvasSizeMonitor } from '../CanvasSizeMonitor';

interface MockNode {
  position: { x: number; y: number };
  internals?: { positionAbsolute?: { x: number; y: number } };
  measured?: { width?: number; height?: number };
}

const state = vi.hoisted(() => ({
  viewport: { x: 0, y: 0, zoom: 1 },
  setViewport: vi.fn(),
  nodes: new Map<string, MockNode>(),
  selectedNodeId: '',
  isPanelCollapsed: false,
  resize: (_entry: { contentRect: { width: number; height: number } }) => {},
}));

vi.mock('@xyflow/react', () => ({
  useReactFlow: () => ({
    getViewport: () => ({ ...state.viewport }),
    setViewport: state.setViewport,
    getInternalNode: (id: string) => state.nodes.get(id),
  }),
}));
vi.mock('@react-hookz/web', () => ({
  useResizeObserver: (_ref: RefObject<Element>, callback: typeof state.resize) => {
    state.resize = callback;
  },
}));
vi.mock('../../core/graphlayout', () => ({
  useLayout: () => [[], [], [3000, 3000]],
}));
vi.mock('../../core/state/panel/panelSelectors', () => ({
  useOperationPanelSelectedNodeId: () => state.selectedNodeId,
  useIsPanelCollapsed: () => state.isPanelCollapsed,
}));
vi.mock('../../core/utils/graph', () => ({
  DEFAULT_NODE_SIZE: { width: 200, height: 100 },
}));
vi.mock('@microsoft/logic-apps-shared', () => ({
  InitLoggerService: vi.fn(),
  clamp: (value: number, min: number, max: number) => Math.min(Math.max(value, min), max),
}));

describe('CanvasSizeMonitor', () => {
  let canvasRect: { left: number; top: number; width: number; height: number };

  beforeEach(() => {
    state.viewport = { x: 0, y: 0, zoom: 1 };
    state.nodes.clear();
    state.selectedNodeId = '';
    state.isPanelCollapsed = false;
    canvasRect = { left: 0, top: 0, width: 1200, height: 800 };
    state.setViewport.mockReset().mockImplementation((viewport) => {
      state.viewport = viewport;
    });
  });

  const mount = () => {
    const canvas = document.createElement('div');
    vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => canvasRect as DOMRect);
    render(<CanvasSizeMonitor canvasRef={{ current: canvas }} />);
  };

  const resize = (width: number, height = 800, left = canvasRect.left) => {
    canvasRect = { ...canvasRect, left, width, height };
    state.resize({ contentRect: { width, height } });
  };

  it('does not shift the view when the selected node is not covered by a right-side panel', () => {
    state.viewport = { x: 400, y: 100, zoom: 1 };
    state.selectedNodeId = 'HTTP';
    state.nodes.set('HTTP', {
      position: { x: 0, y: 0 },
      internals: { positionAbsolute: { x: 0, y: 0 } },
      measured: { width: 200, height: 80 },
    });

    mount();
    act(() => {
      resize(1000);
      resize(800);
      resize(720);
    });

    // Node sits at x = 400..600, which is clear of 720 - 24 = 696.
    expect(state.setViewport).not.toHaveBeenCalled();
    expect(state.viewport).toEqual({ x: 400, y: 100, zoom: 1 });
  });

  it('shifts left incrementally only once a right-side panel would cover the selected node', () => {
    state.viewport = { x: 200, y: 100, zoom: 1 };
    state.selectedNodeId = 'HTTP';
    state.nodes.set('HTTP', {
      position: { x: 600, y: 0 },
      internals: { positionAbsolute: { x: 600, y: 0 } },
      measured: { width: 200, height: 80 },
    });

    mount();
    act(() => {
      // Node right edge is 200 + 600 + 200 = 1000.
      resize(1100); // 1100 - 24 = 1076 >= 1000 -> no shift
      resize(1000); // 1000 - 24 = 976  < 1000  -> shift by -24 (v.x = 176)
      resize(800); //  800 - 24 = 776  < 976   -> shift by -200 (v.x = -24)
    });

    expect(state.setViewport.mock.calls.map(([viewport]) => viewport.x)).toEqual([176, -24]);
    expect(state.viewport).toEqual({ x: -24, y: 100, zoom: 1 });

    // Closing the panel (canvas growing back) leaves the view stationary.
    state.setViewport.mockClear();
    act(() => {
      resize(1000);
      resize(1200);
    });
    expect(state.setViewport).not.toHaveBeenCalled();
  });

  it('keeps the view stationary on screen for a left-side panel and only shifts when it would cover the selected node', () => {
    state.viewport = { x: 200, y: 0, zoom: 1 };
    state.selectedNodeId = 'HTTP';
    state.nodes.set('HTTP', {
      position: { x: 0, y: 0 },
      internals: { positionAbsolute: { x: 0, y: 0 } },
      measured: { width: 200, height: 80 },
    });

    mount();
    act(() => {
      // Left panel grows to 150px: node stays at screen x = 200 (canvas x = 50 >= 24).
      resize(1050, 800, 150);
    });
    expect(state.viewport.x).toBe(50);

    act(() => {
      // Left panel grows to 300px: canvas x would be -100 < 24, so shift right to canvas x = 24.
      resize(900, 800, 300);
    });
    expect(state.viewport.x).toBe(24);
  });

  it('resolves scope header cards and respects zoom when checking coverage', () => {
    state.viewport = { x: 100, y: 0, zoom: 1.5 };
    state.selectedNodeId = 'Scope';
    state.nodes.set('Scope-#scope', {
      position: { x: 400, y: 0 },
      internals: { positionAbsolute: { x: 400, y: 0 } },
      measured: { width: 200, height: 44 },
    });

    mount();
    act(() => {
      // Node right edge = 100 + (400 + 200) * 1.5 = 1000; canvas shrinks to 800 -> target right = 776.
      resize(800);
    });
    expect(state.viewport).toEqual({ x: -124, y: 0, zoom: 1.5 });
  });

  it('keeps viewport bounds enforced during a resize', () => {
    state.viewport.x = 1000;
    mount();
    act(() => resize(900));
    expect(state.viewport.x).toBe(900 - 200 - 64);
  });
});
