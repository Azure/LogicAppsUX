import { makeStyles, tokens } from '@fluentui/react-components';

export const useNoteNodeStyles = makeStyles({
  noteNode: {
    position: 'relative',
    '&:hover .msla-note-toolbar, &:focus-within .msla-note-toolbar': {
      opacity: 1,
      pointerEvents: 'auto',
    },
  },
  compareUnchanged: {
    '& .fui-Card': {
      border: `1px solid ${tokens.colorNeutralStroke2}`,
      boxShadow: 'none',
    },
  },
  noteCard: {
    position: 'relative',
    boxShadow: '0 0 2px rgba(0,0,0,0.24), 0 2px 4px rgba(0,0,0,0.28)',
    minWidth: '100px',
    minHeight: '44px',
    height: '100%',
    color: 'black',
    transition: 'background-color 0.2s ease, box-shadow 0.2s ease',
  },
  compareAdded: {
    border: `2px solid ${tokens.colorStatusSuccessForeground1}`,
  },
  compareModified: {
    border: `2px solid ${tokens.colorBrandForeground1}`,
  },
  compareRemoved: {
    border: `2px solid ${tokens.colorStatusDangerForeground1}`,
  },
  compareDiffContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  compareSection: {
    borderRadius: '4px',
    padding: '6px 8px',
    backgroundColor: 'rgba(255, 255, 255, 0.82)',
    color: '#1f1f1f',
  },
  compareBeforeSection: {
    border: '1px solid rgba(197, 15, 31, 0.45)',
    backgroundColor: 'rgba(253, 243, 244, 0.9)',
  },
  compareAfterSection: {
    border: '1px solid rgba(16, 124, 16, 0.45)',
    backgroundColor: 'rgba(241, 250, 241, 0.9)',
  },
  compareSectionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '11px',
    fontWeight: 600,
    marginBottom: '4px',
  },
  compareBeforeLabel: {
    color: '#a4262c',
  },
  compareAfterLabel: {
    color: '#0b6a0b',
  },
  compareColorSwatch: {
    width: '10px',
    height: '10px',
    borderRadius: '2px',
    border: '1px solid rgba(0, 0, 0, 0.35)',
    display: 'inline-block',
    flexShrink: 0,
  },
  compareLayoutNotice: {
    marginTop: '6px',
    fontSize: '11px',
    fontWeight: 600,
    color: '#0f6cbd',
  },
  draggingNote: {
    boxShadow: '0 0 2px rgba(0,0,0,0.24), 0 8px 16px rgba(0,0,0,0.28)',
    '& iframe': {
      pointerEvents: 'none',
    },
  },
  noteTextarea: {
    margin: '-8px',
    height: '100%',
    '& > textarea': {
      padding: '7px 7px 5px',
      fieldSizing: 'content',
      maxHeight: 'none !important',
    },
  },
  reactMarkdown: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    gap: '20px',
    wordBreak: 'break-word',
  },
  markdownContainer: {
    height: '100%',
    overflow: 'auto',
    borderRadius: '4px',
    margin: '-12px',
    padding: '12px',
  },
  markdownImage: {
    borderRadius: '4px',
    maxWidth: '100%',
  },
  markdownHeading: {
    margin: '2px 0px 0px',
  },
  markdownParagraph: {
    margin: 0,
    whiteSpace: 'pre-wrap',
  },
  markdownList: {
    margin: '0px',
    paddingLeft: '24px',
  },
  markdownEmbed: {
    maxWidth: '100%',
    border: 'none',
    background: '#00000020',
    borderRadius: '4px',
    aspectRatio: '16 / 9',
    overflow: 'hidden',
    // pointerEvents: 'none',
  },
  dragHandle: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: '100%',
    zIndex: 1,
  },
  noteToolbar: {
    position: 'absolute',
    top: '100%',
    left: '0',
    width: '100%',
    margin: '-2px',
    paddingTop: '12px',
    display: 'flex',
    justifyContent: 'flex-start',
    gap: '4px',
    opacity: 0,
    pointerEvents: 'none',
  },
  noteToolbarVisible: {
    opacity: 1,
    pointerEvents: 'auto',
  },
});
