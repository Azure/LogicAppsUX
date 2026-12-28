// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { NodeProps } from '@xyflow/react';
import NoteNode from '../NoteNode';

const mockDispatch = vi.fn();

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
}));

const mockUseReadOnly = vi.fn().mockReturnValue(false);
const mockUseNote = vi.fn();
const mockUseNoteCompareData = vi.fn();
const mockUseCompareLabels = vi.fn().mockReturnValue({ beforeLabel: 'Production', afterLabel: 'Draft' });
const mockUseIsCompareEditable = vi.fn().mockReturnValue(false);

vi.mock('../../../core/state/designerOptions/designerOptionsSelectors', () => ({
  useReadOnly: () => mockUseReadOnly(),
}));

vi.mock('../../../core/state/notes/notesSelectors', () => ({
  useNote: (...args: any[]) => mockUseNote(...args),
}));

vi.mock('../../../core/state/compare', () => ({
  useNoteCompareData: (...args: any[]) => mockUseNoteCompareData(...args),
  useCompareLabels: () => mockUseCompareLabels(),
  useIsCompareEditable: () => mockUseIsCompareEditable(),
}));

vi.mock('../NoteNode/NoteMarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <div data-testid="note-markdown">{content}</div>,
}));

vi.mock('../NoteNode/NoteColorButton', () => ({
  default: () => <button data-testid="note-color-button">Color</button>,
}));

const baseNoteProps = {
  id: 'note-1',
  dragging: false,
} as unknown as NodeProps;

describe('NoteNode compare styling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseReadOnly.mockReturnValue(true);
    mockUseCompareLabels.mockReturnValue({ beforeLabel: 'Production', afterLabel: 'Draft' });
    mockUseNote.mockReturnValue({
      content: 'Sample note',
      color: '#fff4ce',
      metadata: { width: 220, height: 100, position: { x: 0, y: 0 } },
    });
    mockUseNoteCompareData.mockReturnValue(undefined);
  });

  it('keeps normal note wrapper and card styling for unchanged notes in compare mode while preserving data-compare-status', () => {
    const firstRender = render(<NoteNode {...baseNoteProps} />);
    const normalWrapper = screen.getByTestId('note-node-note-1');
    const normalCard = normalWrapper.querySelector('.fui-Card') as HTMLElement;
    expect(normalCard).toBeInTheDocument();

    const normalWrapperClasses = normalWrapper.className;
    const normalCardClasses = normalCard.className;
    const normalCardStyle = getComputedStyle(normalCard);
    const normalCardSnapshot = {
      border: normalCardStyle.border,
      boxShadow: normalCardStyle.boxShadow,
    };
    expect(normalWrapper).not.toHaveAttribute('data-compare-status');
    firstRender.unmount();

    mockUseNoteCompareData.mockReturnValue({
      noteId: 'note-1',
      status: 'unchanged',
      before: { content: 'Sample note', color: '#fff4ce' },
      after: { content: 'Sample note', color: '#fff4ce' },
    });
    const unchangedRender = render(<NoteNode {...baseNoteProps} />);
    const unchangedWrapper = screen.getByTestId('note-node-note-1');
    const unchangedCard = unchangedWrapper.querySelector('.fui-Card') as HTMLElement;

    expect(unchangedWrapper).toHaveAttribute('data-compare-status', 'unchanged');
    expect(unchangedWrapper.className).toBe(normalWrapperClasses);
    expect(unchangedCard.className).toBe(normalCardClasses);
    const unchangedCardStyle = getComputedStyle(unchangedCard);
    expect({
      border: unchangedCardStyle.border,
      boxShadow: unchangedCardStyle.boxShadow,
    }).toEqual(normalCardSnapshot);
    expect(unchangedWrapper.querySelector('[data-compare-badge]')).toBeNull();
    unchangedRender.unmount();

    mockUseNoteCompareData.mockReturnValue({
      noteId: 'note-1',
      status: 'added',
      after: { content: 'Sample note', color: '#fff4ce' },
    });
    render(<NoteNode {...baseNoteProps} />);
    const addedWrapper = screen.getByTestId('note-node-note-1');
    const addedCard = addedWrapper.querySelector('.fui-Card') as HTMLElement;

    expect(addedWrapper).toHaveAttribute('data-compare-status', 'added');
    expect(addedCard.className).not.toBe(normalCardClasses);
    expect(addedWrapper.querySelector('[data-compare-badge="added"]')).toBeInTheDocument();
  });
});
