import { makeStyles, tokens } from '@fluentui/react-components';
import { workflowCardStyles } from '@microsoft/designer-ui';

export const colors = {
  success: tokens.colorStatusSuccessForeground1,
  danger: tokens.colorStatusDangerForeground1,
  neutral: '#808080',
  brand: tokens.colorBrandForeground1,
};

export const useCardStyles = makeStyles({
  root: {
    ...workflowCardStyles.root,

    '&:hover': {
      background: tokens.colorNeutralBackground1Hover,
    },
    '&:active': {
      background: tokens.colorNeutralBackground1Pressed,
    },
  },
  scope: {
    background: 'var(--action-brand-color)',

    '&:hover': {
      background: 'color-mix(in hsl, var(--action-brand-color), black 25%)',
    },
    '&:active': {
      background: 'color-mix(in hsl, var(--action-brand-color), black 35%)',
    },
  },
  small: {
    width: '120px',
    padding: '6px 4px 6px 8px',
  },
  inactive: {
    opacity: 0.3,
  },
  selected: {
    border: `2px solid ${colors.brand}`,
  },
  pinned: {
    border: '2px solid #f2610c',
  },
  statusSuccess: {
    border: `2px solid ${colors.success}`,
  },
  statusError: {
    border: `2px solid ${colors.danger}`,
  },
  compareAdded: {
    border: `2px solid ${colors.success}`,
  },
  compareModified: {
    border: `2px solid ${colors.brand}`,
  },
  compareRemoved: {
    border: `2px solid ${colors.danger}`,
  },
  compareUnchanged: {
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: 'none',
  },
  icon: {
    ...workflowCardStyles.icon,
  },
  toolIcon: {
    padding: '4px',
    width: '16px',
    height: '16px',
  },
  title: {
    ...workflowCardStyles.title,
  },
  scopeTitle: {
    color: '#fff',
  },
  smallTitle: {
    fontSize: '14px',
    lineHeight: '16px',
  },

  // Badge
  badge: {
    position: 'absolute',
    top: '-1px',
    right: '-1px',
    transform: 'translate(50%, -50%)',
    width: '20px',
    height: '20px',
    borderRadius: '50%',
    backgroundColor: colors.neutral,
    display: 'flex',

    '& > img': {
      width: '100%',
      height: '100%',
      objectFit: 'contain',
    },
  },
  badgeSuccess: {
    backgroundColor: colors.success,
  },
  badgeFailure: {
    backgroundColor: colors.danger,
  },
  badgeNeutral: {
    backgroundColor: colors.neutral,
  },
  badgeBrand: {
    backgroundColor: colors.brand,
  },
  spinner: {
    '& > .fui-Spinner__spinner': {
      width: '14px',
      height: '14px',
      margin: '3px',
    },
  },
  badgeText: {
    color: tokens.colorNeutralForegroundInverted,
    fontSize: '14px',
    fontWeight: '600',
    width: '100%',
    textAlign: 'center',
    lineHeight: '20px',
  },
  compareBadgeSymbol: {
    color: tokens.colorNeutralForegroundInverted,
    fontSize: '14px',
    fontWeight: '700',
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    lineHeight: '1',
    userSelect: 'none',
  },
  tooltipContent: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '4px',
    maxWidth: '200px',
  },

  // Indicators (testing / description / secure inputs & outputs)
  indicators: {
    position: 'absolute',
    right: 0,
    bottom: '-20px',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    color: tokens.colorNeutralForeground3,
    lineHeight: '20px',
  },
  indicator: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',

    '& > svg': {
      width: '14px',
      height: '14px',
    },
  },
  copilotModified: {
    overflow: 'visible',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: '-6px',
      left: '-6px',
      right: '-6px',
      bottom: '-6px',
      borderRadius: '10px',
      background: 'linear-gradient(90deg, transparent 0%,  #b4a0ff 10%, #7160e8 50%, #b4a0ff 90%, transparent 100%)',
      backgroundSize: '200% 100%',
      backgroundRepeat: 'no-repeat',
      backgroundPosition: '300% 0',
      animationName: {
        '0%': { backgroundPosition: '200% 0' },
        '100%': { backgroundPosition: '-100% 0' },
      },
      animationDuration: '1.5s',
      animationTimingFunction: 'ease-in-out',
      animationIterationCount: '1',
      zIndex: -1,
      pointerEvents: 'none',
    },
    '@media (prefers-reduced-motion)': {
      '&::after': {
        animationName: 'none',
        background: '#7160e8',
      },
    },
  },
});
