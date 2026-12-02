import type { ColorizerProps } from '../index';
import { Colorizer } from '../index';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { describe, vi, beforeEach, it, expect } from 'vitest';

const renderColorizer = (props: ColorizerProps) =>
  render(
    <IntlProvider locale="en">
      <Colorizer {...props} />
    </IntlProvider>
  );

describe('lib/colorizer', () => {
  let minimal: ColorizerProps;

  beforeEach(() => {
    minimal = {
      ariaLabel: 'start time',
      code: '12:00',
    };
  });

  it('should render with copy button and lazy-loaded highlighted code', async () => {
    const { container } = renderColorizer(minimal);

    const wrapper = screen.getByRole('textbox', { name: 'start time' });
    expect(wrapper).toBeTruthy();
    expect(wrapper.className).toContain('msla-colorizer-wrapper');
    expect(wrapper.className).not.toContain('date-time');
    expect(screen.getByRole('button', { name: "Copy the value of 'start time' to the clipboard" })).toBeTruthy();
    await waitFor(() => {
      expect(container.querySelector('pre.prism-code')?.textContent).toBe('12:00');
    });
  });

  it('should render UTC toggle button when utc time format props are given and call toggleUTC on click', async () => {
    const toggleUTC = vi.fn();
    renderColorizer({ ...minimal, utcProps: { toggleUTC, showUTC: true }, ariaLabel: 'start time' });

    const wrapper = screen.getByRole('textbox', { name: 'start time' });
    expect(wrapper.className).toContain('date-time');

    const utcButton = screen.getByRole('button', { name: "Switch 'start time' to the local time" });
    expect(utcButton).toBeTruthy();
    fireEvent.click(utcButton);
    expect(toggleUTC).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('12:00')).toBeTruthy();
  });

  it('should copy code to clipboard when copy button is clicked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    renderColorizer(minimal);
    const copyButton = screen.getByRole('button', { name: "Copy the value of 'start time' to the clipboard" });
    fireEvent.click(copyButton);
    expect(writeText).toHaveBeenCalledWith('12:00');
    expect(await screen.findByText('12:00')).toBeTruthy();
  });

  it('should fall back to document.execCommand when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const originalExecCommand = document.execCommand;
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand;

    try {
      renderColorizer(minimal);
      const copyButton = screen.getByRole('button', { name: "Copy the value of 'start time' to the clipboard" });
      fireEvent.click(copyButton);

      await waitFor(() => {
        expect(execCommand).toHaveBeenCalledWith('copy');
      });
      expect(document.querySelector('textarea')).toBeNull();
    } finally {
      document.execCommand = originalExecCommand;
    }
  });

  it('should fall back to document.execCommand when navigator.clipboard is unavailable', () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    const originalExecCommand = document.execCommand;
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand;

    try {
      renderColorizer(minimal);
      const copyButton = screen.getByRole('button', { name: "Copy the value of 'start time' to the clipboard" });
      fireEvent.click(copyButton);

      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(document.querySelector('textarea')).toBeNull();
    } finally {
      document.execCommand = originalExecCommand;
    }
  });
});
