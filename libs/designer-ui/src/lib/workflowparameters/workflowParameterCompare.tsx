import * as React from 'react';
import { useIntl } from 'react-intl';
import { Badge, Button, makeStyles, mergeClasses, tokens, Tooltip, type ButtonProps } from '@fluentui/react-components';
import { Add12Filled, ArrowUndo16Regular, EditFilled, Subtract12Filled } from '@fluentui/react-icons';

type ActiveCompareStatus = 'added' | 'modified' | 'removed';

const useWorkflowParameterCompareStyles = makeStyles({
  diffStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    width: '100%',
  },
  beforeBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorStatusDangerBorder1}`,
    backgroundColor: tokens.colorStatusDangerBackground1,
  },
  afterBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '6px 8px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorStatusSuccessBorder1}`,
    backgroundColor: tokens.colorStatusSuccessBackground1,
  },
  beforeLabel: {
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorStatusDangerForeground1,
  },
  afterLabel: {
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorStatusSuccessForeground1,
  },
  revertButton: {
    minWidth: 'auto',
    height: '20px',
    padding: '0 6px',
    fontSize: tokens.fontSizeBase100,
    flexShrink: 0,
  },
});

const CompareStatusIcon: React.FC<{ status: ActiveCompareStatus; size?: number }> = ({ status, size = 12 }) => {
  switch (status) {
    case 'added':
      return <Add12Filled style={{ width: size, height: size }} aria-hidden="true" data-compare-icon="add" />;
    case 'modified':
      return <EditFilled fontSize={size} aria-hidden="true" data-compare-icon="edit" />;
    case 'removed':
      return <Subtract12Filled style={{ width: size, height: size }} aria-hidden="true" data-compare-icon="subtract" />;
  }
};

export interface WorkflowParameterCompareBadgeProps {
  status: ActiveCompareStatus;
  size?: 'small' | 'medium' | 'large';
  className?: string;
  style?: React.CSSProperties;
  'data-testid'?: string;
  'data-automation-id'?: string;
}

export const WorkflowParameterCompareBadge: React.FC<WorkflowParameterCompareBadgeProps> = ({
  status,
  size = 'large',
  className,
  style,
  'data-testid': dataTestId,
  'data-automation-id': dataAutomationId,
}) => {
  const intl = useIntl();
  const label = React.useMemo(() => {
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

export interface WorkflowParameterCompareDiffFieldProps {
  isModified?: boolean;
  showBefore?: boolean;
  showAfter?: boolean;
  beforeLabel?: string;
  afterLabel?: string;
  beforeContent?: React.ReactNode;
  afterContent?: React.ReactNode;
  className?: string;
  beforeClassName?: string;
  afterClassName?: string;
  'data-testid'?: string;
  beforeTestId?: string;
  afterTestId?: string;
}

export const WorkflowParameterCompareDiffField: React.FC<WorkflowParameterCompareDiffFieldProps> = ({
  isModified = true,
  showBefore,
  showAfter = true,
  beforeLabel,
  afterLabel,
  beforeContent,
  afterContent,
  className,
  beforeClassName,
  afterClassName,
  'data-testid': dataTestId,
  beforeTestId,
  afterTestId,
}) => {
  const intl = useIntl();
  const styles = useWorkflowParameterCompareStyles();
  const renderBefore = showBefore ?? isModified;
  const isCompareActive = isModified || renderBefore;

  const defaultBeforeName = intl.formatMessage({
    defaultMessage: 'Production',
    id: 'w1Zlwh',
    description: 'Default label for the baseline (production) workflow in compare view',
  });
  const defaultAfterName = intl.formatMessage({
    defaultMessage: 'Draft',
    id: 'qpjV4A',
    description: 'Default label for the target (draft) workflow in compare view',
  });

  const resolvedBeforeName = beforeLabel?.trim() || defaultBeforeName;
  const resolvedAfterName = afterLabel?.trim() || defaultAfterName;

  const formattedBeforeLabel = intl.formatMessage(
    {
      defaultMessage: 'Before ({beforeLabel})',
      id: 'AJ3Fws',
      description: 'Label for the baseline value in compare view',
    },
    { beforeLabel: resolvedBeforeName }
  );
  const formattedAfterLabel = intl.formatMessage(
    {
      defaultMessage: 'After ({afterLabel})',
      id: 'qhVR8a',
      description: 'Label for the target value in compare view',
    },
    { afterLabel: resolvedAfterName }
  );

  return (
    <div
      className={isCompareActive ? mergeClasses(styles.diffStack, className) : className}
      data-testid={isCompareActive ? dataTestId : undefined}
    >
      {renderBefore ? (
        <div key="compare-before" className={mergeClasses(styles.beforeBox, beforeClassName)} data-testid={beforeTestId}>
          <span className={styles.beforeLabel}>{formattedBeforeLabel}</span>
          {beforeContent}
        </div>
      ) : null}
      {showAfter ? (
        <div
          key="compare-after"
          className={isCompareActive ? mergeClasses(styles.afterBox, afterClassName) : afterClassName}
          data-testid={isCompareActive ? afterTestId : undefined}
        >
          {isCompareActive ? <span className={styles.afterLabel}>{formattedAfterLabel}</span> : null}
          {afterContent}
        </div>
      ) : null}
    </div>
  );
};

export interface WorkflowParameterCompareRevertButtonProps {
  onClick: () => void;
  label?: string;
  tooltip?: string;
  appearance?: ButtonProps['appearance'];
  size?: ButtonProps['size'];
  iconSize?: number;
  className?: string;
  stopPropagation?: boolean;
  'data-testid'?: string;
}

export const WorkflowParameterCompareRevertButton: React.FC<WorkflowParameterCompareRevertButtonProps> = ({
  onClick,
  label,
  tooltip,
  appearance = 'subtle',
  size = 'small',
  iconSize = 12,
  className,
  stopPropagation = true,
  'data-testid': dataTestId,
}) => {
  const intl = useIntl();
  const styles = useWorkflowParameterCompareStyles();

  const defaultLabel = intl.formatMessage({
    defaultMessage: 'Revert',
    id: 'zIew1G',
    description: 'Button label to revert a changed item back to baseline in compare view',
  });

  const buttonLabel = label ?? defaultLabel;
  const tooltipContent = tooltip ?? buttonLabel;

  return (
    <Tooltip content={tooltipContent} relationship="description">
      <Button
        appearance={appearance}
        size={size}
        icon={<ArrowUndo16Regular fontSize={iconSize} />}
        className={mergeClasses(styles.revertButton, className)}
        aria-label={buttonLabel}
        data-testid={dataTestId}
        onClick={(e) => {
          if (stopPropagation) {
            e.stopPropagation();
          }
          onClick();
        }}
      >
        {buttonLabel}
      </Button>
    </Tooltip>
  );
};
