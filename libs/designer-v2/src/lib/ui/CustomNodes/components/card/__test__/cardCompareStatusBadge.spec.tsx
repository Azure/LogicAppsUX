import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { CardCompareStatusBadge } from '../cardCompareStatusBadge';

describe('CardCompareStatusBadge', () => {
  it('renders AddFilled icon badge for added status', () => {
    render(<CardCompareStatusBadge status="added" />);
    const badge = screen.getByLabelText('Added in draft');
    expect(badge).toHaveAttribute('data-compare-badge', 'added');
    expect(badge.querySelector('[data-compare-icon="add"]')).toBeInTheDocument();
  });

  it('renders EditFilled icon badge for modified status', () => {
    render(<CardCompareStatusBadge status="modified" />);
    const badge = screen.getByLabelText('Modified from production');
    expect(badge).toHaveAttribute('data-compare-badge', 'modified');
    expect(badge.querySelector('[data-compare-icon="edit"]')).toBeInTheDocument();
  });

  it('renders SubtractFilled icon badge for removed status', () => {
    render(<CardCompareStatusBadge status="removed" />);
    const badge = screen.getByLabelText('Removed from production');
    expect(badge).toHaveAttribute('data-compare-badge', 'removed');
    expect(badge.querySelector('[data-compare-icon="subtract"]')).toBeInTheDocument();
  });
});
