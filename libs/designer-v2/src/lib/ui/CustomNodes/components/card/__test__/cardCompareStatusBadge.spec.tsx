import { configureStore } from '@reduxjs/toolkit';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import '@testing-library/jest-dom/vitest';
import { compareSlice, setCompareState } from '../../../../../core/state/compare/compareSlice';
import { CardCompareStatusBadge } from '../cardCompareStatusBadge';

describe('CardCompareStatusBadge', () => {
  it('renders Add12Filled icon badge for added status', () => {
    render(<CardCompareStatusBadge status="added" />);
    const badge = screen.getByLabelText('Added in Draft');
    expect(badge).toHaveAttribute('data-compare-badge', 'added');
    const icon = badge.querySelector('[data-compare-icon="add"]');
    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute('data-icon-name', 'Add12Filled');
  });

  it('renders EditFilled icon badge for modified status', () => {
    render(<CardCompareStatusBadge status="modified" />);
    const badge = screen.getByLabelText('Modified in Draft');
    expect(badge).toHaveAttribute('data-compare-badge', 'modified');
    expect(badge.querySelector('[data-compare-icon="edit"]')).toBeInTheDocument();
  });

  it('renders Subtract12Filled icon badge for removed status', () => {
    render(<CardCompareStatusBadge status="removed" />);
    const badge = screen.getByLabelText('Removed from Draft');
    expect(badge).toHaveAttribute('data-compare-badge', 'removed');
    const icon = badge.querySelector('[data-compare-icon="subtract"]');
    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute('data-icon-name', 'Subtract12Filled');
  });

  it('uses configured afterLabel from compare state when rendered inside Redux Provider', () => {
    const store = configureStore({ reducer: { compare: compareSlice.reducer } });
    store.dispatch(
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {},
          edges: {},
          summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 },
        },
        labels: { beforeLabel: 'v1', afterLabel: 'v2' },
      })
    );

    render(
      <Provider store={store}>
        <CardCompareStatusBadge status="added" />
        <CardCompareStatusBadge status="modified" />
        <CardCompareStatusBadge status="removed" />
      </Provider>
    );

    expect(screen.getByLabelText('Added in v2')).toBeInTheDocument();
    expect(screen.getByLabelText('Modified in v2')).toBeInTheDocument();
    expect(screen.getByLabelText('Removed from v2')).toBeInTheDocument();
  });
});
