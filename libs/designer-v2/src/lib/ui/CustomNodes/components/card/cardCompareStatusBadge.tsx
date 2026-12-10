import * as React from 'react';
import { useIntl } from 'react-intl';
import { Badge, mergeClasses, Tooltip } from '@fluentui/react-components';
import { Add12Filled, EditFilled, Subtract12Filled } from '@fluentui/react-icons';
import { useCompareLabels } from '../../../../core/state/compare';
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
      return <Add12Filled style={{ width: size, height: size }} aria-hidden="true" data-compare-icon="add" />;
    case 'modified':
      return <EditFilled fontSize={size} aria-hidden="true" data-compare-icon="edit" />;
    case 'removed':
      return <Subtract12Filled style={{ width: size, height: size }} aria-hidden="true" data-compare-icon="subtract" />;
  }
};

export interface CompareStatusBadgeProps {
  status: ActiveCompareStatus;
  style?: React.CSSProperties;
}

export const CompareStatusBadge: React.FC<CompareStatusBadgeProps> = ({ status, style }) => {
  const intl = useIntl();

  const label = React.useMemo(() => {
    switch (status) {
      case 'added':
        return intl.formatMessage({
          defaultMessage: 'Added',
          id: 'mzarvn',
          description: 'Panel header badge label for an added node in compare view',
        });
      case 'modified':
        return intl.formatMessage({
          defaultMessage: 'Modified',
          id: 'jPbqRg',
          description: 'Panel header badge label for a modified node in compare view',
        });
      case 'removed':
        return intl.formatMessage({
          defaultMessage: 'Removed',
          id: 'eGt//I',
          description: 'Panel header badge label for a removed node in compare view',
        });
    }
  }, [intl, status]);

  const color = status === 'added' ? 'success' : status === 'modified' ? 'brand' : 'danger';

  return (
    <Badge
      appearance="tint"
      color={color}
      size="large"
      icon={<CompareStatusIcon status={status} size={13} />}
      style={{ flexShrink: 0, ...style }}
      data-automation-id="msla-panel-header-compare-badge"
      data-compare-status={status}
    >
      {label}
    </Badge>
  );
};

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
