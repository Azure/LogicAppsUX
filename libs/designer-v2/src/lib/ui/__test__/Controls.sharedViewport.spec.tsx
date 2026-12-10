import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CustomControls from '../Controls';
import { toggleMinimap } from '../../core/state/designerView/designerViewSlice';
import { openPanel } from '../../core/state/panel/panelSlice';
import { getViewportForBounds } from '@xyflow/react';
import { DESIGNER_MIN_ZOOM } from '../designerViewport';

const controls = vi.hoisted(() => ({
  shared: true,
  accepted: false,
  dispatch: vi.fn(),
  flow: {
    fitView: vi.fn(),
    fitBounds: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    setViewport: vi.fn(),
    getNodes: vi.fn(() => [
      { id: 'visible', data: {}, position: { x: 0, y: 0 }, initialWidth: 232, initialHeight: 600 },
      { id: 'hidden', hidden: true, data: {}, position: { x: 1000, y: 1000 } },
    ]),
    getNodesBounds: vi.fn(() => ({ x: 0, y: 0, width: 232, height: 600 })),
  },
}));
vi.mock('react-redux', () => ({ useDispatch: () => controls.dispatch }));
vi.mock('../../core', () => ({ openPanel: (payload: unknown) => ({ type: 'panel/openPanel', payload }) }));
vi.mock('../../core/state/panel/panelSlice', () => ({ openPanel: (payload: unknown) => ({ type: 'panel/openPanel', payload }) }));
vi.mock('../../core/state/designerView/designerViewSlice', () => ({
  toggleMinimap: () => ({ type: 'designerView/toggleMinimap' }),
}));
vi.mock('../../core/state/designerOptions/designerOptionsSelectors', () => ({ useSharedNodeUi: () => controls.shared }));
vi.mock('../../core/state/designerView/designerViewSelectors', () => ({ useShowMinimap: () => false }));
vi.mock('../../core/graphlayout', () => ({
  useLayout: () => [[{ id: 'real', data: { presentation: { shared: controls.accepted } } }], [], [272, 640]],
}));
vi.mock('../common/controls/collapseExpandControl', () => ({ default: () => null }));
vi.mock('@xyflow/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@xyflow/react')>()),
  useReactFlow: () => controls.flow,
  useStore: (selector: (state: { minZoom: number; maxZoom: number }) => unknown) => selector({ minZoom: DESIGNER_MIN_ZOOM, maxZoom: 2 }),
  Controls: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  ControlButton: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props} />,
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false }))
  );
});

describe('shared fit command wiring', () => {
  it('keeps zoom, minimap and search commands on their existing host actions', () => {
    render(<CustomControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle minimap' }));
    fireEvent.click(screen.getByRole('button', { name: 'Search workflow actions' }));
    expect(controls.flow.zoomIn).toHaveBeenCalledWith({ duration: 250 });
    expect(controls.flow.zoomOut).toHaveBeenCalledWith({ duration: 250 });
    expect(controls.dispatch.mock.calls.map(([action]) => action)).toEqual([
      toggleMinimap(),
      openPanel({ panelMode: 'NodeSearch', focusReturnElementId: 'control-search-button' }),
    ]);
  });
  it('compounds rapid consecutive zoom clicks onto the pending target zoom', () => {
    const getZoom = vi.fn(() => 0.4);
    const zoomTo = vi.fn();
    Object.assign(controls.flow, { getZoom, zoomTo });
    try {
      render(<CustomControls />);
      const zoomInButton = screen.getByRole('button', { name: 'Zoom in' });
      fireEvent.click(zoomInButton);
      fireEvent.click(zoomInButton);
      expect(controls.flow.zoomIn).toHaveBeenCalledTimes(1);
      expect(zoomTo).toHaveBeenCalledTimes(1);
      expect(zoomTo.mock.calls[0][0]).toBeCloseTo(0.4 * 1.2 * 1.2, 5);
      expect(zoomTo.mock.calls[0][1]).toEqual({ duration: 250 });
    } finally {
      delete (controls.flow as Record<string, unknown>).getZoom;
      delete (controls.flow as Record<string, unknown>).zoomTo;
    }
  });
  it('fits all accepted native bounds rather than limiting the command to DOM-measured nodes', () => {
    controls.shared = true;
    controls.accepted = false;
    render(<CustomControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view to fit' }));
    expect(controls.flow.fitView).not.toHaveBeenCalled();
    expect(controls.flow.getNodesBounds).toHaveBeenCalledWith([expect.objectContaining({ id: 'visible' })]);
    expect(controls.flow.fitBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 232, height: 600 }, { duration: 250 });
    expect(controls.flow.setViewport).not.toHaveBeenCalled();
  });
  it('leaves the viewport unchanged when there are no native nodes to fit', () => {
    controls.shared = false;
    controls.accepted = false;
    controls.flow.getNodes.mockReturnValueOnce([]);
    render(<CustomControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view to fit' }));
    expect(controls.flow.getNodesBounds).not.toHaveBeenCalled();
    expect(controls.flow.fitBounds).not.toHaveBeenCalled();
    expect(controls.flow.setViewport).not.toHaveBeenCalled();
  });
  it('uses accepted root extents for shared geometry even while the live flag is toggled off', () => {
    controls.shared = false;
    controls.accepted = true;
    const canvas = document.createElement('div');
    canvas.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1280,
      bottom: 720,
      width: 1280,
      height: 720,
      toJSON: () => ({}),
    });
    render(<CustomControls canvasRef={{ current: canvas }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view to fit' }));
    expect(controls.flow.fitView).not.toHaveBeenCalled();
    expect(controls.flow.setViewport).toHaveBeenCalledOnce();
    const expected = getViewportForBounds({ x: 0, y: 0, width: 272, height: 640 }, 1280, 720, DESIGNER_MIN_ZOOM, 2, 0.1);
    expect(Object.values(expected).every(Number.isFinite)).toBe(true);
    expect(expected).not.toEqual(getViewportForBounds({ x: 0, y: 0, width: 232, height: 600 }, 1280, 720, DESIGNER_MIN_ZOOM, 2, 0.1));
    expect(controls.flow.setViewport).toHaveBeenCalledWith(expected, { duration: 250 });
  });
  it('disables zoom and fit animations when reduced motion is requested', () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList);
    render(<CustomControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view to fit' }));
    expect(controls.flow.zoomIn).toHaveBeenCalledWith({ duration: 0 });
    expect(controls.flow.zoomOut).toHaveBeenCalledWith({ duration: 0 });
    expect(controls.flow.fitBounds).toHaveBeenCalledWith(expect.anything(), { duration: 0 });
  });
  it('passes reduced-motion options through native canvas fitting', () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList);
    controls.accepted = false;
    const canvas = document.createElement('div');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ width: 1280, height: 720 } as DOMRect);
    render(<CustomControls canvasRef={{ current: canvas }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view to fit' }));
    expect(controls.flow.setViewport).toHaveBeenCalledWith(expect.anything(), { duration: 0 });
  });
  it('clamps pending zoom targets to active minZoom and maxZoom bounds', () => {
    const flowWithZoom = controls.flow as typeof controls.flow & {
      getZoom?: ReturnType<typeof vi.fn>;
      zoomTo?: ReturnType<typeof vi.fn>;
    };
    flowWithZoom.getZoom = vi.fn(() => DESIGNER_MIN_ZOOM);
    flowWithZoom.zoomTo = vi.fn();
    try {
      render(<CustomControls />);
      fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      expect(flowWithZoom.zoomOut).toHaveBeenCalledWith({ duration: 250 });
      expect(flowWithZoom.zoomTo).toHaveBeenCalledWith(DESIGNER_MIN_ZOOM * 1.2, { duration: 250 });
    } finally {
      flowWithZoom.getZoom = undefined;
      flowWithZoom.zoomTo = undefined;
    }
  });
});
