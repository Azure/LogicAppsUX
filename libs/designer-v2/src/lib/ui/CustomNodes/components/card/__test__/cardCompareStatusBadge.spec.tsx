import { configureStore } from '@reduxjs/toolkit';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import '@testing-library/jest-dom/vitest';
import { compareSlice, setCompareState } from '../../../../../core/state/compare/compareSlice';
import { CardCompareStatusBadge } from '../cardCompareStatusBadge';

describe('CardCompareStatusBadge', () => {
  it('renders status icons and default or custom afterLabel badges for added, modified, and removed', () => {
    const store = configureStore({ reducer: { compare: compareSlice.reducer } });
    store.dispatch(
      setCompareState({
        isCompareView: true,
        diff: { nodes: {}, edges: {}, summary: { added: 0, modified: 0, removed: 0, unchanged: 0, edgeChanges: 0 } },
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

    expect(screen.getByLabelText('Added in v2').querySelector('[data-compare-icon="add"]')).toBeInTheDocument();
    expect(screen.getByLabelText('Modified in v2').querySelector('[data-compare-icon="edit"]')).toBeInTheDocument();
    expect(screen.getByLabelText('Removed from v2').querySelector('[data-compare-icon="subtract"]')).toBeInTheDocument();
  });
});
