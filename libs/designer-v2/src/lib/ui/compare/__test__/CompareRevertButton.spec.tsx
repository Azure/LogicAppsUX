// @vitest-environment jsdom
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { IntlProvider } from 'react-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompareRevertButton } from '../CompareRevertButton';

const renderWithProviders = (ui: React.ReactElement) =>
  render(
    <FluentProvider theme={webLightTheme}>
      <IntlProvider locale="en">{ui}</IntlProvider>
    </FluentProvider>
  );

describe('CompareRevertButton', () => {
  afterEach(() => cleanup());

  it('renders default localized Revert label and stops click propagation by default', () => {
    const onParentClick = vi.fn();
    const onClick = vi.fn();

    renderWithProviders(
      <div onClick={onParentClick}>
        <CompareRevertButton onClick={onClick} data-testid="revert-btn" />
      </div>
    );

    const button = screen.getByTestId('revert-btn');
    expect(button).toHaveTextContent('Revert');
    expect(button).toHaveAttribute('aria-label', 'Revert');

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it('supports custom label, tooltip, and stopPropagation=false', () => {
    const onParentClick = vi.fn();
    const onClick = vi.fn();

    renderWithProviders(
      <div onClick={onParentClick}>
        <CompareRevertButton
          onClick={onClick}
          label="Restore action"
          tooltip="Restore action from Production"
          stopPropagation={false}
          data-testid="restore-btn"
        />
      </div>
    );

    const button = screen.getByTestId('restore-btn');
    expect(button).toHaveTextContent('Restore action');
    expect(button).toHaveAttribute('aria-label', 'Restore action');

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onParentClick).toHaveBeenCalledTimes(1);
  });
});
