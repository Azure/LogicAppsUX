// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { SUBGRAPH_TYPES } from '@microsoft/logic-apps-shared';
import { SubgraphCard } from '../subgraphCard';

vi.mock('../collapseToggle', () => ({
  CollapseToggle: ({ collapsed, handleCollapse }: { collapsed?: boolean; handleCollapse?: () => void }) => (
    <button data-testid="collapse-toggle" onClick={handleCollapse}>
      {collapsed ? 'Expand' : 'Collapse'}
    </button>
  ),
}));

vi.mock('../cardErrorBadge', () => ({
  CardErrorBadge: ({ messages }: { messages: string[] }) => <div data-testid="error-badge">{messages.join(',')}</div>,
}));

describe('SubgraphCard compare styling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps normal card styling for unchanged large subgraph cards while preserving data-compare-status', () => {
    const baseProps = {
      id: 'case-1',
      parentId: 'switch-1',
      title: 'Case 1',
      subgraphType: SUBGRAPH_TYPES.SWITCH_CASE,
      handleCollapse: vi.fn(),
    };

    const { rerender } = render(<SubgraphCard {...baseProps} compareStatus={undefined} />);
    const card = screen.getByTestId('card-Case 1');
    const normalClasses = card.className;
    const normalStyle = getComputedStyle(card);
    const normalSnapshot = {
      backgroundColor: normalStyle.backgroundColor,
      border: normalStyle.border,
      boxShadow: normalStyle.boxShadow,
      width: normalStyle.width,
    };
    expect(card).not.toHaveAttribute('data-compare-status');

    rerender(<SubgraphCard {...baseProps} compareStatus="unchanged" />);
    expect(card).toHaveAttribute('data-compare-status', 'unchanged');
    expect(card.className).toBe(normalClasses);
    const unchangedStyle = getComputedStyle(card);
    expect({
      backgroundColor: unchangedStyle.backgroundColor,
      border: unchangedStyle.border,
      boxShadow: unchangedStyle.boxShadow,
      width: unchangedStyle.width,
    }).toEqual(normalSnapshot);
    expect(card.querySelector('[data-compare-badge]')).toBeNull();

    rerender(<SubgraphCard {...baseProps} compareStatus="added" />);
    expect(card).toHaveAttribute('data-compare-status', 'added');
    expect(card.className).not.toBe(normalClasses);
    expect(card.querySelector('[data-compare-badge="added"]')).toBeInTheDocument();
  });

  it('keeps normal card styling for unchanged small subgraph cards while preserving data-compare-status', () => {
    const baseProps = {
      id: 'branch-true',
      parentId: 'condition-1',
      title: 'True',
      subgraphType: SUBGRAPH_TYPES.CONDITIONAL_TRUE,
      handleCollapse: vi.fn(),
    };

    const { rerender } = render(<SubgraphCard {...baseProps} compareStatus={undefined} />);
    const card = screen.getByRole('button', { name: /True/ });
    const normalClasses = card.className;
    const normalStyle = getComputedStyle(card);
    const normalSnapshot = {
      backgroundColor: normalStyle.backgroundColor,
      border: normalStyle.border,
      boxShadow: normalStyle.boxShadow,
      width: normalStyle.width,
    };
    expect(card).not.toHaveAttribute('data-compare-status');

    rerender(<SubgraphCard {...baseProps} compareStatus="unchanged" />);
    expect(card).toHaveAttribute('data-compare-status', 'unchanged');
    expect(card.className).toBe(normalClasses);
    const unchangedStyle = getComputedStyle(card);
    expect({
      backgroundColor: unchangedStyle.backgroundColor,
      border: unchangedStyle.border,
      boxShadow: unchangedStyle.boxShadow,
      width: unchangedStyle.width,
    }).toEqual(normalSnapshot);
  });
});
