import { makeStyles, shorthands, tokens } from '@fluentui/react-components';

export const useSettingSectionCompareStyles = makeStyles({
  settingsContainer: {
    display: 'flex',
    flexDirection: 'column',
    rowGap: '8px',
  },
  compareFieldContainer: {
    paddingTop: '2px',
    paddingBottom: '2px',
  },
  sectionHeaderRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  sectionHeaderBadge: {
    marginLeft: '8px',
  },
  compareIndicatorGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flexShrink: 0,
  },
  compareIndicator: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '1px 6px',
    borderRadius: tokens.borderRadiusSmall,
    fontSize: '11px',
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: '16px',
    flexShrink: 0,
  },
  revertButton: {
    minWidth: 'auto',
    height: '20px',
    padding: '0 6px',
    fontSize: '11px',
    lineHeight: '16px',
    gap: '3px',
  },
  indicatorAdded: {
    backgroundColor: tokens.colorStatusSuccessBackground1,
    color: tokens.colorStatusSuccessForeground1,
    ...shorthands.border('1px', 'solid', tokens.colorStatusSuccessBorder1),
  },
  indicatorModified: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
    ...shorthands.border('1px', 'solid', tokens.colorBrandStroke1),
  },
  indicatorRemoved: {
    backgroundColor: tokens.colorStatusDangerBackground1,
    color: tokens.colorStatusDangerForeground1,
    ...shorthands.border('1px', 'solid', tokens.colorStatusDangerBorder1),
  },
  labelRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    marginBottom: '6px',
  },
  labelWithHelp: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '6px',
    minWidth: 0,
  },
  compareStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  compareValueBlock: {
    padding: '6px 8px 8px 8px',
    borderRadius: tokens.borderRadiusMedium,
  },
  compareValueBefore: {
    ...shorthands.border('1px', 'solid', tokens.colorStatusDangerBorder1),
    backgroundColor: tokens.colorStatusDangerBackground1,
  },
  compareValueAfter: {
    ...shorthands.border('1px', 'solid', tokens.colorStatusSuccessBorder1),
    backgroundColor: tokens.colorStatusSuccessBackground1,
  },
  compareVersionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '11px',
    fontWeight: tokens.fontWeightSemibold,
    marginBottom: '4px',
  },
  compareVersionBefore: {
    color: tokens.colorStatusDangerForeground1,
  },
  compareVersionAfter: {
    color: tokens.colorStatusSuccessForeground1,
  },
});
