import { makeStyles, tokens } from '@fluentui/react-components';

export const useWorkflowParametersStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalM,
  },

  heading: {
    marginTop: tokens.spacingVerticalXL,
    display: 'flex',
    gap: tokens.spacingHorizontalXS,
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
  },

  addButton: {
    paddingLeft: '0px',
  },

  messageBar: {
    '& .fui-MessageBar': {
      padding: '8px 12px',
    },
  },

  listCell: {
    paddingBottom: tokens.spacingVerticalM,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    '&:last-child': {
      borderBottom: 'none',
    },
  },

  emptyState: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    marginTop: '8%',
    marginBottom: '30px',
  },

  emptyStateText: {
    textAlign: 'center',
    padding: '30px 50px',
  },

  parametersList: {
    display: 'flex',
    flexDirection: 'column',
  },

  parameterItem: {
    paddingBottom: tokens.spacingVerticalM,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    '&:last-child': {
      borderBottom: 'none',
    },
  },
});

export const useWorkflowParameterStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
    padding: '16px 0px',
  },

  heading: {
    display: 'flex',
    gap: tokens.spacingHorizontalXS,
    alignItems: 'center',
  },

  headingButton: {
    flexGrow: 1,
  },

  typeBadge: {
    display: 'flex',
    alignItems: 'center',
    marginLeft: 'auto',
    marginRight: tokens.spacingHorizontalXS,
  },

  editOrDeleteButton: {
    display: 'flex',
    alignItems: 'center',
  },

  content: {
    padding: `0px ${tokens.spacingHorizontalM} ${tokens.spacingVerticalM} ${tokens.spacingHorizontalM}`,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
  },

  errorDot: {
    display: 'inline-block',
    marginLeft: tokens.spacingHorizontalXS,
  },

  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXXS,
    minHeight: 'auto',
  },

  fieldLabel: {
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: tokens.lineHeightBase200,
  },

  fieldEditor: {
    width: '100%', // Take full panel width
    '& .fui-Input': {
      width: '100%',
    },
    '& .fui-Dropdown': {
      width: '100%',
    },
  },

  valueField: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXXS,
    alignItems: 'flex-start',
  },

  fieldError: {
    color: tokens.colorPaletteRedForeground1,
    fontSize: tokens.fontSizeBase200,
    marginTop: tokens.spacingVerticalXXS,
  },

  compareUnchanged: {
    opacity: 0.6,
  },

  compareBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    marginLeft: 'auto',
    marginRight: tokens.spacingHorizontalXS,
    flexShrink: 0,
  },

  compareBadgeGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flexShrink: 0,
  },

  compareRevertButton: {
    minWidth: 'auto',
    padding: '0 6px',
    height: '20px',
    fontSize: tokens.fontSizeBase100,
    lineHeight: tokens.lineHeightBase100,
    fontWeight: tokens.fontWeightSemibold,
  },

  compareFieldHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
  },

  compareFieldStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },

  compareBeforeBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorStatusDangerBorder1}`,
    backgroundColor: tokens.colorStatusDangerBackground1,
  },

  compareAfterBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorStatusSuccessBorder1}`,
    backgroundColor: tokens.colorStatusSuccessBackground1,
  },

  compareBeforeLabel: {
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorStatusDangerForeground1,
  },

  compareAfterLabel: {
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorStatusSuccessForeground1,
  },

  compareReadOnlyValue: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
});
