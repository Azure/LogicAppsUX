import { makeStyles } from '@fluentui/react-components';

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
});
