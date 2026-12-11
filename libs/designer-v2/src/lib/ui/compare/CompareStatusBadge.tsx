import * as React from 'react';
import { useIntl } from 'react-intl';
import { Badge, mergeClasses } from '@fluentui/react-components';
import { CompareStatusIcon, type ActiveCompareStatus } from './CompareStatusIcon';
import { useCompareStyles } from './compare.styles';

export interface CompareStatusBadgeProps {
  status: ActiveCompareStatus;
  variant?: 'badge' | 'indicator';
  size?: 'small' | 'medium' | 'large';
  className?: string;
  style?: React.CSSProperties;
  'data-testid'?: string;
  'data-automation-id'?: string;
}

export const useCompareStatusText = (status: ActiveCompareStatus): string => {
  const intl = useIntl();

  return React.useMemo(() => {
    switch (status) {
      case 'added':
        return intl.formatMessage({
          defaultMessage: 'Added',
          id: 'qozk5e',
          description: 'Status label for an added item in compare view',
        });
      case 'modified':
        return intl.formatMessage({
          defaultMessage: 'Modified',
          id: '4dhGlP',
          description: 'Status label for a modified item in compare view',
        });
      case 'removed':
        return intl.formatMessage({
          defaultMessage: 'Removed',
          id: 'Ei+r4a',
          description: 'Status label for a removed item in compare view',
        });
    }
  }, [intl, status]);
};

export const CompareStatusBadge: React.FC<CompareStatusBadgeProps> = ({
  status,
  variant = 'badge',
  size = 'large',
  className,
  style,
  'data-testid': dataTestId,
  'data-automation-id': dataAutomationId,
}) => {
  const styles = useCompareStyles();
  const label = useCompareStatusText(status);

  if (variant === 'indicator') {
    const statusClass =
      status === 'added' ? styles.indicatorAdded : status === 'removed' ? styles.indicatorRemoved : styles.indicatorModified;
    return (
      <span
        className={mergeClasses(styles.indicator, statusClass, className)}
        style={style}
        data-testid={dataTestId}
        data-automation-id={dataAutomationId}
        data-compare-status={status}
      >
        <CompareStatusIcon status={status} size={11} />
        <span>{label}</span>
      </span>
    );
  }

  const color = status === 'added' ? 'success' : status === 'modified' ? 'brand' : 'danger';
  const iconSize = size === 'large' ? 13 : 12;

  return (
    <Badge
      appearance="tint"
      color={color}
      size={size}
      icon={<CompareStatusIcon status={status} size={iconSize} />}
      className={className}
      style={{ flexShrink: 0, ...style }}
      data-testid={dataTestId}
      data-automation-id={dataAutomationId}
      data-compare-status={status}
    >
      {label}
    </Badge>
  );
};
