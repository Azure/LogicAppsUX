import * as React from 'react';
import { useIntl } from 'react-intl';
import { mergeClasses, Tooltip } from '@fluentui/react-components';
import {
  CompareStatusBadge as DesignerUiCompareStatusBadge,
  CompareStatusIcon,
  type ActiveCompareStatus,
  type CompareStatusIconProps,
} from '@microsoft/designer-ui';
import { useCompareLabels } from '../../../../core/state/compare';
import { useCardStyles } from './card.styles';

export { CompareStatusIcon, type ActiveCompareStatus, type CompareStatusIconProps };

export interface CompareStatusBadgeProps {
  status: ActiveCompareStatus;
  style?: React.CSSProperties;
}

export const CompareStatusBadge: React.FC<CompareStatusBadgeProps> = ({ status, style }) => (
  <DesignerUiCompareStatusBadge status={status} style={style} data-automation-id="msla-panel-header-compare-badge" />
);

export const useCompareStatusLabel = (status: ActiveCompareStatus | undefined): string | undefined => {
  const intl = useIntl();
  const { afterLabel } = useCompareLabels();

  return React.useMemo(() => {
    switch (status) {
      case 'added':
        return intl.formatMessage(
          {
            defaultMessage: 'Added in {afterLabel}',
            id: 'FBeVME',
            description: 'Tooltip label for a workflow node added in the compared target version',
          },
          { afterLabel }
        );
      case 'modified':
        return intl.formatMessage(
          {
            defaultMessage: 'Modified in {afterLabel}',
            id: 'wbHKUA',
            description: 'Tooltip label for a workflow node modified in the compared target version',
          },
          { afterLabel }
        );
      case 'removed':
        return intl.formatMessage(
          {
            defaultMessage: 'Removed from {afterLabel}',
            id: 'wg7fuF',
            description: 'Tooltip label for a workflow node removed from the compared target version',
          },
          { afterLabel }
        );
      default:
        return undefined;
    }
  }, [afterLabel, intl, status]);
};

export interface CardCompareStatusBadgeProps {
  status: ActiveCompareStatus;
  className?: string;
}

export const CardCompareStatusBadge: React.FC<CardCompareStatusBadgeProps> = ({ status, className }) => {
  const styles = useCardStyles();
  const label = useCompareStatusLabel(status) ?? '';

  const colorClass = React.useMemo(() => {
    switch (status) {
      case 'added':
        return styles.badgeSuccess;
      case 'modified':
        return styles.badgeBrand;
      case 'removed':
        return styles.badgeFailure;
    }
  }, [status, styles.badgeBrand, styles.badgeFailure, styles.badgeSuccess]);

  return (
    <Tooltip relationship="label" content={label} positioning="after" withArrow>
      <div className={mergeClasses(styles.badge, colorClass, className)} data-compare-badge={status} aria-label={label}>
        <span className={styles.compareBadgeSymbol}>
          <CompareStatusIcon status={status} size={12} />
        </span>
      </div>
    </Tooltip>
  );
};
