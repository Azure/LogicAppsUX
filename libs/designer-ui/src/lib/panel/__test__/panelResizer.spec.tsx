import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'react-intl';
import { createRef } from 'react';
import { PanelResizer } from '../panelResizer';

const renderResizer = (panelWidth: number, minWidth = 400) => {
  const panelRef = createRef<HTMLDivElement>();
  const updatePanelWidth = vi.fn();
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <div ref={panelRef}>
        <PanelResizer minWidth={minWidth} panelRef={panelRef} updatePanelWidth={updatePanelWidth} />
      </div>
    </IntlProvider>
  );
  vi.spyOn(panelRef.current as HTMLDivElement, 'getBoundingClientRect').mockReturnValue({ width: panelWidth, right: 1000 } as DOMRect);
  return { updatePanelWidth, resizer: screen.getByRole('separator', { name: 'Resize panel' }) };
};

describe('PanelResizer', () => {
  it('is a focusable vertical separator that reports the panel width', async () => {
    const { resizer } = renderResizer(500);

    expect(resizer).toHaveAttribute('aria-orientation', 'vertical');
    await userEvent.tab();
    expect(resizer).toHaveFocus();
    expect(resizer).toHaveAttribute('aria-valuenow', '500');
  });

  it('widens with ArrowLeft and narrows with ArrowRight', async () => {
    const { resizer, updatePanelWidth } = renderResizer(500);
    resizer.focus();

    await userEvent.keyboard('{ArrowLeft}');
    expect(updatePanelWidth).toHaveBeenLastCalledWith('520px');

    await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(updatePanelWidth).toHaveBeenLastCalledWith('400px');
  });

  it('does not shrink below the minimum width', async () => {
    const { resizer, updatePanelWidth } = renderResizer(410);
    resizer.focus();

    await userEvent.keyboard('{ArrowRight}');
    expect(updatePanelWidth).toHaveBeenLastCalledWith('400px');
    expect(resizer).toHaveAttribute('aria-valuenow', '400');
  });

  it('exposes a valid value range for assistive technology', () => {
    const { resizer } = renderResizer(500);

    expect(resizer).toHaveAttribute('aria-valuemin', '400');
    expect(Number(resizer.getAttribute('aria-valuemax'))).toBeGreaterThanOrEqual(400);
  });

  it('keeps the reported width in sync when resizing with the mouse', () => {
    const { resizer, updatePanelWidth } = renderResizer(500);

    fireEvent.mouseDown(resizer);
    fireEvent.mouseMove(window, { clientX: 300 });
    fireEvent.mouseUp(window);

    expect(updatePanelWidth).toHaveBeenLastCalledWith('700px');
    expect(resizer).toHaveAttribute('aria-valuenow', '700');
  });

  it('ignores unrelated keys', async () => {
    const { resizer, updatePanelWidth } = renderResizer(500);
    resizer.focus();

    await userEvent.keyboard('{ArrowUp}a{Enter}');
    expect(updatePanelWidth).not.toHaveBeenCalled();
  });
});
