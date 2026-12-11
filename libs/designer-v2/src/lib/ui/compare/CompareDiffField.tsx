import type * as React from 'react';
import { useIntl } from 'react-intl';
import { mergeClasses } from '@fluentui/react-components';
import { useCompareStyles } from './compare.styles';

export interface CompareDiffFieldProps {
  isModified?: boolean;
  showBefore?: boolean;
  showAfter?: boolean;
  beforeLabel?: string;
  afterLabel?: string;
  beforeContent?: React.ReactNode;
  afterContent?: React.ReactNode;
  beforeHeaderExtra?: React.ReactNode;
  afterHeaderExtra?: React.ReactNode;
  className?: string;
  beforeClassName?: string;
  afterClassName?: string;
  'data-testid'?: string;
  beforeTestId?: string;
  afterTestId?: string;
  onAfterClick?: React.MouseEventHandler<HTMLDivElement>;
}

/**
 * Renders a stacked Before / After comparison container while keeping the live
 * After slot in a stable React tree position so input focus is never lost when
 * toggling between unchanged and modified states.
 */
export const CompareDiffField: React.FC<CompareDiffFieldProps> = ({
  isModified = true,
  showBefore,
  showAfter = true,
  beforeLabel,
  afterLabel,
  beforeContent,
  afterContent,
  beforeHeaderExtra,
  afterHeaderExtra,
  className,
  beforeClassName,
  afterClassName,
  'data-testid': dataTestId,
  beforeTestId,
  afterTestId,
  onAfterClick,
}) => {
  const intl = useIntl();
  const styles = useCompareStyles();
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
          {beforeHeaderExtra ? (
            <div className={styles.beforeHeader}>
              <span className={styles.beforeLabel}>{formattedBeforeLabel}</span>
              {beforeHeaderExtra}
            </div>
          ) : (
            <span className={styles.beforeLabel}>{formattedBeforeLabel}</span>
          )}
          {beforeContent}
        </div>
      ) : null}
      {showAfter ? (
        <div
          key="compare-after"
          className={isCompareActive ? mergeClasses(styles.afterBox, afterClassName) : afterClassName}
          data-testid={isCompareActive ? afterTestId : undefined}
          onClick={onAfterClick}
        >
          {isCompareActive ? (
            afterHeaderExtra ? (
              <div className={styles.afterHeader}>
                <span className={styles.afterLabel}>{formattedAfterLabel}</span>
                {afterHeaderExtra}
              </div>
            ) : (
              <span className={styles.afterLabel}>{formattedAfterLabel}</span>
            )
          ) : null}
          {afterContent}
        </div>
      ) : null}
    </div>
  );
};

export const CompareDiffStack = CompareDiffField;
