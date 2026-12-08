import { memo, useCallback, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';
import type { NodeProps } from '@xyflow/react';
import { Button, Card, mergeClasses, Textarea } from '@fluentui/react-components';
import { useIntl } from 'react-intl';
import { DEFAULT_NOTE_COLOR, DEFAULT_NOTE_SIZE, isUndefinedOrEmptyString } from '@microsoft/logic-apps-shared';

import type { AppDispatch } from '../../../core';
import { useCompareLabels, useNoteCompareData } from '../../../core/state/compare';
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

  const noteData = useNote(id);
  const noteCompare = useNoteCompareData(id);
  const { beforeLabel: compareBeforeLabel, afterLabel: compareAfterLabel } = useCompareLabels();
  const compareStatus = noteCompare?.status;
  const effectiveReadOnly = isReadOnly || compareStatus === 'removed';

  const [isEditing, setIsEditing] = useState(false);
  const [isColorPickerOpen, setIsColorPickerOpen] = useState(false);

  const deleteCallback = useCallback(() => {
    if (effectiveReadOnly) {
      return;
    }
    dispatch(deleteNote(id));
  }, [dispatch, id, effectiveReadOnly]);

  const placeholderText = intl.formatMessage({
    defaultMessage: 'This is a note. You can use **Markdown** to format the text.',
    id: 'RO1UJU',
    description: 'Placeholder text for an empty note node',
  });

  const beforeLabel = intl.formatMessage(
    {
      defaultMessage: 'Before ({beforeLabel})',
      id: 'yBOqhC',
      description: 'Label for the baseline note content in compare mode',
    },
    { beforeLabel: compareBeforeLabel }
  );

  const afterLabel = intl.formatMessage(
    {
      defaultMessage: 'After ({afterLabel})',
      id: '1gA62Y',
      description: 'Label for the target note content in compare mode',
    },
    { afterLabel: compareAfterLabel }
  );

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
    <div
      className={mergeClasses(styles.noteNode, compareStatus === 'unchanged' && styles.compareUnchanged)}
      data-testid={`note-node-${id}`}
      data-compare-status={compareStatus}
    >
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
          <div className={mergeClasses(styles.markdownContainer, styles.compareDiffContainer, 'note-drag-handle')}>
            <div className={mergeClasses(styles.compareSection, styles.compareBeforeSection)} data-testid={`note-compare-before-${id}`}>
              <div className={mergeClasses(styles.compareSectionHeader, styles.compareBeforeLabel)}>
                <span>{beforeLabel}</span>
                {colorChanged && (
                  <span
                    className={styles.compareColorSwatch}
                    style={{ backgroundColor: noteCompare?.before?.color || DEFAULT_NOTE_COLOR }}
                    title={noteCompare?.before?.color || DEFAULT_NOTE_COLOR}
                  />
                )}
              </div>
              <MarkdownRenderer
                content={
                  isUndefinedOrEmptyString(noteCompare?.before?.content) ? `*${placeholderText}*` : noteCompare?.before?.content || ''
                }
              />
            </div>
            <div
              className={mergeClasses(styles.compareSection, styles.compareAfterSection)}
              data-testid={`note-compare-after-${id}`}
              onClick={editClick}
            >
              <div className={mergeClasses(styles.compareSectionHeader, styles.compareAfterLabel)}>
                <span>{afterLabel}</span>
                {colorChanged && (
                  <span
                    className={styles.compareColorSwatch}
                    style={{ backgroundColor: noteCompare?.after?.color || DEFAULT_NOTE_COLOR }}
                    title={noteCompare?.after?.color || DEFAULT_NOTE_COLOR}
                  />
                )}
              </div>
              <MarkdownRenderer content={markdownContent} />
            </div>
          </div>
        ) : (
          <div className={mergeClasses(styles.markdownContainer, 'note-drag-handle')} onClick={editClick}>
            <MarkdownRenderer content={markdownContent} />
            {compareStatus === 'modified' && <div className={styles.compareLayoutNotice}>{layoutChangedLabel}</div>}
          </div>
        )}
      </Card>
      {compareStatus && compareStatus !== 'unchanged' && <CardCompareStatusBadge status={compareStatus} />}
      {/* Note Action Buttons */}
      {!effectiveReadOnly && (
        <div className={mergeClasses(styles.noteToolbar, isColorPickerOpen && styles.noteToolbarVisible, 'msla-note-toolbar')}>
          <ColorButton id={id} selectedColor={noteData?.color} onOpenChange={(_, data) => setIsColorPickerOpen(data.open)} />
          <Button icon={<DeleteIcon />} size="small" appearance="transparent" onClick={deleteCallback} />
        </div>
      )}
    </div>
  );
};

NoteNode.displayName = 'NoteNode';

export default memo(NoteNode);
