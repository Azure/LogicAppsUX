import * as React from 'react';
import { useIntl } from 'react-intl';
import { mergeClasses, Tooltip } from '@fluentui/react-components';
import { AddFilled, EditFilled, SubtractFilled } from '@fluentui/react-icons';
import type { CompareStatus } from '../../../../core/utils/compare';
import { useCardStyles } from './card.styles';

export type ActiveCompareStatus = Exclude<CompareStatus, 'unchanged'>;

export interface CompareStatusIconProps {
  status: ActiveCompareStatus;
  size?: number;
}

export const CompareStatusIcon: React.FC<CompareStatusIconProps> = ({ status, size = 12 }) => {
  switch (status) {
    case 'added':
      return <AddFilled fontSize={size} aria-hidden="true" data-compare-icon="add" />;
    case 'modified':
      return <EditFilled fontSize={size} aria-hidden="true" data-compare-icon="edit" />;
    case 'removed':
      return <SubtractFilled fontSize={size} aria-hidden="true" data-compare-icon="subtract" />;
  }
};

export interface CardCompareStatusBadgeProps {
  status: ActiveCompareStatus;
  className?: string;
}

export const CardCompareStatusBadge: React.FC<CardCompareStatusBadgeProps> = ({ status, className }) => {
  const styles = useCardStyles();
  const intl = useIntl();

  const label = React.useMemo(() => {
    switch (status) {
      case 'added':
        return intl.formatMessage({
          defaultMessage: 'Added in draft',
          id: 'nWzfvi',
          description: 'Tooltip label for a workflow node added in the draft compared to production',
        });
      case 'modified':
        return intl.formatMessage({
          defaultMessage: 'Modified from production',
          id: 'sC/j2n',
          description: 'Tooltip label for a workflow node modified in the draft compared to production',
        });
      case 'removed':
        return intl.formatMessage({
          defaultMessage: 'Removed from production',
          id: 'TWRSxn',
          description: 'Tooltip label for a workflow node removed in the draft compared to production',
        });
    }
  }, [intl, status]);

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
