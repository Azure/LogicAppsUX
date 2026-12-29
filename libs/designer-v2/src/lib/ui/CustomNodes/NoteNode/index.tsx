import { memo, useCallback, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';
import type { NodeProps } from '@xyflow/react';
import { Button, Card, mergeClasses, Textarea } from '@fluentui/react-components';
import { useIntl } from 'react-intl';
import { CompareDiffField, CompareRevertButton } from '../../compare';
import { DEFAULT_NOTE_COLOR, DEFAULT_NOTE_SIZE, isUndefinedOrEmptyString } from '@microsoft/logic-apps-shared';

import type { AppDispatch } from '../../../core';
import { revertCompareNote } from '../../../core/actions/bjsworkflow/compareRevert';
import { useCompareLabels, useIsCompareEditable, useNoteCompareData } from '../../../core/state/compare';
import { deleteNote, updateNote } from '../../../core/state/notes/notesSlice';
import { useReadOnly } from '../../../core/state/designerOptions/designerOptionsSelectors';
import { useNote } from '../../../core/state/notes/notesSelectors';

import { bundleIcon, DeleteFilled, DeleteRegular } from '@fluentui/react-icons';
import { CardCompareStatusBadge } from '../components/card/cardCompareStatusBadge';
import ColorButton from './NoteColorButton';
import { useNoteNodeStyles } from './NoteNode.styles';
import MarkdownRenderer from './NoteMarkdownRenderer';

const DeleteIcon = bundleIcon(DeleteFilled, DeleteRegular);

const NoteNode = ({ id, dragging }: NodeProps) => {
  const intl = useIntl();
  const styles = useNoteNodeStyles();
  const dispatch = useDispatch<AppDispatch>();

  const isReadOnly = useReadOnly();
  const isCompareEditable = useIsCompareEditable();

  const noteData = useNote(id);
  const noteCompare = useNoteCompareData(id);
  const { beforeLabel: compareBeforeLabel, afterLabel: compareAfterLabel } = useCompareLabels();
  const compareStatus = noteCompare?.status;
  const effectiveReadOnly = isReadOnly || compareStatus === 'removed';
  const canRevertNote = isCompareEditable && Boolean(compareStatus && compareStatus !== 'unchanged');

  const [isEditing, setIsEditing] = useState(false);
  const [isColorPickerOpen, setIsColorPickerOpen] = useState(false);

  const deleteCallback = useCallback(() => {
    if (effectiveReadOnly) {
      return;
    }
    dispatch(deleteNote(id));
  }, [dispatch, id, effectiveReadOnly]);

  const revertCallback = useCallback(() => {
    if (!canRevertNote) {
      return;
    }
    setIsEditing(false);
    dispatch(revertCompareNote({ noteId: id }));
  }, [canRevertNote, dispatch, id]);

  const placeholderText = intl.formatMessage({
    defaultMessage: 'This is a note. You can use **Markdown** to format the text.',
    id: 'RO1UJU',
    description: 'Placeholder text for an empty note node',
  });

  const layoutChangedLabel = intl.formatMessage({
    defaultMessage: 'Position or size changed',
    id: 'gihpkd',
    description: 'Label shown on a modified note when only its position or dimensions changed',
  });

  const editClick = useCallback(
    (e: any) => {
      if (e.target.tagName === 'A') {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      if (effectiveReadOnly) {
        return;
      }
      setIsEditing(true);
    },
    [effectiveReadOnly]
  );

  const markdownContent = useMemo(
    () => (isUndefinedOrEmptyString(noteData?.content) ? `*${placeholderText}*` : noteData?.content || ''),
    [noteData?.content, placeholderText]
  );

  const compareCardClass = useMemo(() => {
    switch (compareStatus) {
      case 'added':
        return styles.compareAdded;
      case 'modified':
        return styles.compareModified;
      case 'removed':
        return styles.compareRemoved;
      default:
        return undefined;
    }
  }, [compareStatus, styles.compareAdded, styles.compareModified, styles.compareRemoved]);

  const beforeColor = (noteCompare?.before?.color || DEFAULT_NOTE_COLOR).toLowerCase();
  const afterColor = (noteCompare?.after?.color || DEFAULT_NOTE_COLOR).toLowerCase();
  const contentChanged = compareStatus === 'modified' && (noteCompare?.before?.content ?? '') !== (noteCompare?.after?.content ?? '');
  const colorChanged = compareStatus === 'modified' && beforeColor !== afterColor;
  const showCompareBeforeAfter = compareStatus === 'modified' && (contentChanged || colorChanged);

  return (
    <div className={styles.noteNode} data-testid={`note-node-${id}`} data-compare-status={compareStatus}>
      <Card
        className={mergeClasses(styles.noteCard, dragging && styles.draggingNote, compareCardClass)}
        style={{
          backgroundColor: noteData?.color || DEFAULT_NOTE_COLOR,
          width: noteData?.metadata?.width ?? DEFAULT_NOTE_SIZE.width,
          resize: effectiveReadOnly ? 'none' : 'horizontal',
        }}
      >
        {isEditing ? (
          <Textarea
            ref={(el) => el?.focus()} // This autofocuses when entering edit mode
            className={mergeClasses(styles.noteTextarea, 'nodrag')}
            placeholder={placeholderText}
            appearance="outline"
            value={noteData?.content || ''}
            onChange={(e) => {
              if (effectiveReadOnly) {
                return;
              }
              dispatch(updateNote({ id, note: { content: e.target.value } }));
            }}
            onBlur={() => setIsEditing(false)}
          />
        ) : showCompareBeforeAfter ? (
          <CompareDiffField
            isModified
            beforeLabel={compareBeforeLabel}
            afterLabel={compareAfterLabel}
            className={mergeClasses(styles.markdownContainer, 'note-drag-handle')}
            beforeClassName={mergeClasses(styles.compareSection, styles.compareBeforeSection)}
            afterClassName={mergeClasses(styles.compareSection, styles.compareAfterSection)}
            beforeTestId={`note-compare-before-${id}`}
            afterTestId={`note-compare-after-${id}`}
            onAfterClick={editClick}
            beforeHeaderExtra={
              colorChanged ? (
                <span
                  className={styles.compareColorSwatch}
                  style={{ backgroundColor: noteCompare?.before?.color || DEFAULT_NOTE_COLOR }}
                  title={noteCompare?.before?.color || DEFAULT_NOTE_COLOR}
                />
              ) : undefined
            }
            afterHeaderExtra={
              colorChanged ? (
                <span
                  className={styles.compareColorSwatch}
                  style={{ backgroundColor: noteCompare?.after?.color || DEFAULT_NOTE_COLOR }}
                  title={noteCompare?.after?.color || DEFAULT_NOTE_COLOR}
                />
              ) : undefined
            }
            beforeContent={
              <MarkdownRenderer
                content={
                  isUndefinedOrEmptyString(noteCompare?.before?.content) ? `*${placeholderText}*` : noteCompare?.before?.content || ''
                }
              />
            }
            afterContent={<MarkdownRenderer content={markdownContent} />}
          />
        ) : (
          <div className={mergeClasses(styles.markdownContainer, 'note-drag-handle')} onClick={editClick}>
            <MarkdownRenderer content={markdownContent} />
            {compareStatus === 'modified' && <div className={styles.compareLayoutNotice}>{layoutChangedLabel}</div>}
          </div>
        )}
      </Card>
      {compareStatus && compareStatus !== 'unchanged' && <CardCompareStatusBadge status={compareStatus} />}
      {/* Note Action Buttons */}
      {(!effectiveReadOnly || canRevertNote) && (
        <div className={mergeClasses(styles.noteToolbar, isColorPickerOpen && styles.noteToolbarVisible, 'msla-note-toolbar')}>
          {!effectiveReadOnly && (
            <>
              <ColorButton id={id} selectedColor={noteData?.color} onOpenChange={(_, data) => setIsColorPickerOpen(data.open)} />
              <Button icon={<DeleteIcon />} size="small" appearance="transparent" onClick={deleteCallback} />
            </>
          )}
          {canRevertNote && <CompareRevertButton onClick={revertCallback} data-testid={`note-compare-revert-${id}`} />}
        </div>
      )}
    </div>
  );
};

NoteNode.displayName = 'NoteNode';

export default memo(NoteNode);
