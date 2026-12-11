import { makeStyles, tokens } from '@fluentui/react-components';

export const usePeekStyles = makeStyles({
  root: {
    height: '100%',
    minHeight: 0,
    boxSizing: 'border-box',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    overflow: 'hidden',
  },
});
