import type * as React from 'react';
import { useIntl } from 'react-intl';
import { Button, mergeClasses, Tooltip, type ButtonProps } from '@fluentui/react-components';
import { ArrowUndo16Regular } from '@fluentui/react-icons';
import { useCompareStyles } from './compare.styles';

export interface CompareRevertButtonProps {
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

export const CompareRevertButton: React.FC<CompareRevertButtonProps> = ({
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
  const styles = useCompareStyles();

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
