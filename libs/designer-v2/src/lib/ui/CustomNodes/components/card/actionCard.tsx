import { mergeClasses, Text, Spinner, useRestoreFocusTarget } from '@fluentui/react-components';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { isUndefinedOrEmptyString, replaceWhiteSpaceWithUnderscore } from '@microsoft/logic-apps-shared';
import { useKeyboardInteraction } from './keyboardInteraction';
import type { MouseEventHandler } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import type { ConnectDragPreview, ConnectDragSource } from 'react-dnd';
import { useIntl } from 'react-intl';
import { useCardStyles } from './card.styles';
import { CardCompareStatusBadge, useCompareStatusLabel } from './cardCompareStatusBadge';
import { CardRunStatusBadge } from './cardRunStatusBadge';
import { CardErrorBadge } from './cardErrorBadge';
import { CardIndicatorBadges } from './cardIndicatorBadges';
import { CollapseToggle } from './collapseToggle';
import type { CompareStatus } from '../../../../core/utils/compare';

export interface ActionCardProps {
  active?: boolean;
  brandColor?: string;
  cloned?: boolean;
  comment?: string;
  connectorName?: string;
  drag: ConnectDragSource;
  dragPreview: ConnectDragPreview;
  errorMessages?: string[];
  icon?: string;
  id: string;
  isDragging?: boolean;
  isLoading?: boolean;
  isSelected?: boolean;
  isPinned?: boolean;
  isSecureInputsOutputs?: boolean;
  nodeIndex?: number;
  readOnly?: boolean;
  rootRef?: React.RefObject<HTMLDivElement>;
  staticResultsEnabled?: boolean;
  title: string;
  onClick?(e?: React.MouseEvent): void;
  onContextMenu?: MouseEventHandler<HTMLElement>;
  onDeleteClick?(): void;
  onCopyClick?(): void;
  runData?: LogicAppsV2.WorkflowRunAction | LogicAppsV2.WorkflowRunTrigger;
  compareStatus?: CompareStatus;
  setFocus?: boolean;
  isLoadingDynamicData?: boolean;
  subtleBackground?: boolean;
  copilotModified?: boolean;
  isScope?: boolean;
  collapsed?: boolean;
  handleCollapse?(includeNested?: boolean): void;
}

export const ActionCard: React.FC<ActionCardProps> = ({
  id,
  active = true,
  brandColor,
  comment,
  connectorName,
  drag,
  errorMessages = [],
  icon,
  isLoading,
  isSelected,
  isPinned,
  isSecureInputsOutputs,
  nodeIndex,
  onClick,
  onDeleteClick,
  onCopyClick,
  onContextMenu,
  title,
  runData,
  compareStatus,
  setFocus,
  isLoadingDynamicData,
  isScope = false,
  copilotModified,
  collapsed = false,
  handleCollapse,
  staticResultsEnabled,
}) => {
  const styles = useCardStyles();

  const handleClick: React.MouseEventHandler<HTMLElement> = (e) => {
    e.stopPropagation();
    onClick?.(e);
  };
  const focusRef = useRef<HTMLElement | null>(null);
  const keyboardInteraction = useKeyboardInteraction(onClick, onDeleteClick, onCopyClick);
  const restoreFocusTargetAttribute = useRestoreFocusTarget();

  useEffect(() => {
    if (setFocus) {
      // Canvas panning owns visibility; native scrolling would offset the viewport.
      focusRef.current?.focus({ preventScroll: true });
    }
  }, [setFocus]);

  const intl = useIntl();

  const cardAltTexts = useMemo(() => {
    const cardAltTextArgs = {
      connectorName,
      operationName: title,
    };

    return {
      withConnectorOnly: intl.formatMessage(
        {
          defaultMessage: '{connectorName} connector',
          id: '6sSPNb',
          description: 'Alt text on action/trigger card when there is a connector name but no operation name',
        },
        cardAltTextArgs
      ),
      withOperationOnly: intl.formatMessage(
        {
          defaultMessage: '{operationName} operation',
          id: '96JG8I',
          description: 'Alt text on action/trigger card when there is an operation name but no connector name',
        },
        cardAltTextArgs
      ),
      withConnectorAndOperation: intl.formatMessage(
        {
          defaultMessage: '{operationName} operation, {connectorName} connector',
          id: 'ncW1Sw',
          description: 'Alt text on action/trigger card when there are both an operation name and connector name',
        },
        cardAltTextArgs
      ),
    };
  }, [connectorName, intl, title]);

  const cardAltText = connectorName
    ? title
      ? cardAltTexts.withConnectorAndOperation
      : cardAltTexts.withConnectorOnly
    : cardAltTexts.withOperationOnly;

  const cardIcon = useMemo(
    () => (isLoading ? <Spinner size={'tiny'} /> : icon ? <img src={icon} alt="" /> : <Spinner size={'tiny'} />),
    [isLoading, icon]
  );

  const activeCompareStatus = compareStatus && compareStatus !== 'unchanged' ? compareStatus : undefined;
  const isCompareUnchanged = compareStatus === 'unchanged';
  const compareStatusLabel = useCompareStatusLabel(activeCompareStatus);
  const accessibleLabel = compareStatusLabel ? `${cardAltText}, ${compareStatusLabel}` : cardAltText;

  return (
    <div
      {...restoreFocusTargetAttribute}
      ref={(node) => {
        focusRef.current = node;
        drag(node);
      }}
      role="button"
      id={`msla-node-${id}`}
      aria-label={accessibleLabel}
      className={mergeClasses(
        styles.root,
        !active && styles.inactive,
        isCompareUnchanged && styles.compareUnchanged,
        runData?.status === 'Succeeded' && styles.statusSuccess,
        runData?.status === 'Failed' && styles.statusError,
        activeCompareStatus === 'added' && styles.compareAdded,
        activeCompareStatus === 'modified' && styles.compareModified,
        activeCompareStatus === 'removed' && styles.compareRemoved,
        isPinned && styles.pinned,
        isSelected && styles.selected,
        isScope && styles.scope,
        copilotModified && styles.copilotModified
      )}
      data-compare-status={compareStatus}
      data-testid={`card-${title}`}
      data-automation-id={`card-${replaceWhiteSpaceWithUnderscore(title)}`}
      onClick={handleClick}
      onContextMenu={onContextMenu}
      onKeyDown={keyboardInteraction.keyDown}
      onKeyUp={keyboardInteraction.keyUp}
      tabIndex={nodeIndex}
      style={
        {
          '--action-brand-color': isUndefinedOrEmptyString(brandColor) ? '#808080' : brandColor,
        } as React.CSSProperties
      }
    >
      {activeCompareStatus ? (
        <CardCompareStatusBadge status={activeCompareStatus} />
      ) : runData?.status ? (
        <CardRunStatusBadge status={runData?.status} duration={runData?.duration} />
      ) : errorMessages?.length > 0 ? (
        <CardErrorBadge messages={errorMessages} />
      ) : null}
      <div className={styles.icon}>{cardIcon}</div>
      <Text className={mergeClasses(styles.title, isScope && styles.scopeTitle)}>{title}</Text>
      {isLoadingDynamicData ? <Spinner size={'extra-tiny'} /> : null}
      <CardIndicatorBadges
        comment={comment}
        isSecureInputsOutputs={isSecureInputsOutputs}
        nodeIndex={nodeIndex}
        staticResultsEnabled={staticResultsEnabled}
      />
      {isScope ? (
        <CollapseToggle id={`${id}-collapse-toggle`} tabIndex={nodeIndex} collapsed={collapsed} handleCollapse={handleCollapse!} />
      ) : null}
    </div>
  );
};
