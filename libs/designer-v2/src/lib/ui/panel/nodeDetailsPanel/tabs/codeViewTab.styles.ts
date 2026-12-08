import { makeStyles, tokens } from '@fluentui/react-components';

export const useCodeViewCompareStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '4px 0 16px',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '8px',
    padding: '8px 10px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  headerAdded: {
    backgroundColor: tokens.colorStatusSuccessBackground1,
    border: `1px solid ${tokens.colorStatusSuccessBorder1}`,
  },
  headerModified: {
    backgroundColor: tokens.colorBrandBackground2,
    border: `1px solid ${tokens.colorBrandStroke1}`,
  },
  headerRemoved: {
    backgroundColor: tokens.colorStatusDangerBackground1,
    border: `1px solid ${tokens.colorStatusDangerBorder1}`,
  },
  headerStatus: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
  },
  statusBadge: {
    width: '18px',
    height: '18px',
    borderRadius: '50%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: tokens.colorNeutralForegroundInverted,
    flexShrink: 0,
  },
  badgeAdded: {
    backgroundColor: tokens.colorStatusSuccessForeground1,
  },
  badgeModified: {
    backgroundColor: tokens.colorBrandForeground1,
  },
  badgeRemoved: {
    backgroundColor: tokens.colorStatusDangerForeground1,
  },
  statusLabel: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
  },
  legend: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '10px',
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
  },
  legendBefore: {
    color: tokens.colorStatusDangerForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
  legendAfter: {
    color: tokens.colorStatusSuccessForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
  diffContainer: {
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    overflowX: 'auto',
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: '1.5',
  },
  diffLine: {
    display: 'flex',
    gap: '8px',
    padding: '1px 10px',
    whiteSpace: 'pre',
  },
  diffLineAdded: {
    backgroundColor: tokens.colorStatusSuccessBackground1,
    color: tokens.colorNeutralForeground1,
  },
  diffLineRemoved: {
    backgroundColor: tokens.colorStatusDangerBackground1,
    color: tokens.colorNeutralForeground1,
  },
  diffLineUnchanged: {
    color: tokens.colorNeutralForeground2,
  },
  diffPrefix: {
    width: '12px',
    flexShrink: 0,
    userSelect: 'none',
    fontWeight: '700',
  },
  diffPrefixAdded: {
    color: tokens.colorStatusSuccessForeground1,
  },
  diffPrefixRemoved: {
    color: tokens.colorStatusDangerForeground1,
  },
});
