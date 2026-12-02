/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockUseShowMinimap = vi.fn<() => boolean>();
const mockUseIsDarkMode = vi.fn<() => boolean>();
const mockSetCenter = vi.fn();

let capturedMiniMapProps: {
  nodeColor?: (node: { type: string }) => string;
  nodeStrokeColor?: (node: { type: string }) => string;
  onClick?: (event: unknown, position: { x: number; y: number }) => void;
} | null = null;

vi.mock('../../core/state/designerView/designerViewSelectors', () => ({
  useShowMinimap: () => mockUseShowMinimap(),
}));

vi.mock('../../core/state/designerOptions/designerOptionsSelectors', () => ({
  useIsDarkMode: () => mockUseIsDarkMode(),
}));

vi.mock('@xyflow/react', () => ({
  useReactFlow: () => ({ setCenter: mockSetCenter }),
  MiniMap: (props: typeof capturedMiniMapProps) => {
    capturedMiniMapProps = props;
    return (
      <button type="button" data-testid="mock-minimap" onClick={(e) => props?.onClick?.(e, { x: 120, y: 240 })}>
        MiniMap
      </button>
    );
  },
}));

import Minimap from '../Minimap';

describe('ui/Minimap', () => {
  beforeEach(() => {
    capturedMiniMapProps = null;
    mockUseShowMinimap.mockReset();
    mockUseIsDarkMode.mockReset();
    mockSetCenter.mockReset();
  });

  it('renders nothing when showMinimap is false', () => {
    mockUseShowMinimap.mockReturnValue(false);
    mockUseIsDarkMode.mockReturnValue(false);

    const { container } = render(<Minimap />);
    expect(container.firstChild).toBeNull();
  });

  it('uses light and dark node palettes based on useIsDarkMode and centers on click', () => {
    mockUseShowMinimap.mockReturnValue(true);
    mockUseIsDarkMode.mockReturnValue(false);

    const { rerender } = render(<Minimap />);
    expect(capturedMiniMapProps?.nodeColor?.({ type: 'OPERATION_NODE' })).toBe('#ECECEC');
    expect(capturedMiniMapProps?.nodeStrokeColor?.({ type: 'OPERATION_NODE' })).toBe('#A19F9D');

    fireEvent.click(screen.getByTestId('mock-minimap'));
    expect(mockSetCenter).toHaveBeenCalledWith(120, 240);

    mockUseIsDarkMode.mockReturnValue(true);
    rerender(<Minimap />);
    expect(capturedMiniMapProps?.nodeColor?.({ type: 'OPERATION_NODE' })).toBe('#323130');
    expect(capturedMiniMapProps?.nodeStrokeColor?.({ type: 'OPERATION_NODE' })).toBe('#8A8886');
  });
});
