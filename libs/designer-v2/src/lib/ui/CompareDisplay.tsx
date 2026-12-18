import {
  Badge,
  Button,
  type ButtonProps,
  Card,
  Divider,
  makeStyles,
  mergeClasses,
  Text,
  tokens,
  Tooltip,
} from '@fluentui/react-components';
import { ChevronLeft16Regular, ChevronRight16Regular, PlugConnected16Regular, Settings16Regular } from '@fluentui/react-icons';
import { removeIdTag } from '@microsoft/logic-apps-shared';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useStore } from 'react-redux';
import type { RootState } from '../core/store';
import {
  useCompareLabels,
  useCompareSummary,
  useIsCompareView,
  useNodeCompareStatus,
  useNonWorkflowCompareCounts,
  useOrderedChangedNodeIds,
} from '../core/state/compare';
import { useCurrentPanelMode, useIsPanelCollapsed, useOperationPanelSelectedNodeId } from '../core/state/panel/panelSelectors';
import { changePanelNode, openPanel } from '../core/state/panel/panelSlice';
import { selectEffectiveWorkflowGraph, useNodeDisplayName } from '../core/state/workflow/workflowSelectors';
import { collapseGraphsToShowNode, setFocusNode } from '../core/state/workflow/workflowSlice';
import { CompareStatusIcon } from './compare';

const useCompareDisplayStyles = makeStyles({
  root: {
    position: 'absolute',
    top: '16px',
    left: '16px',
    zIndex: 999,
    pointerEvents: 'auto',
  },
  card: {
    padding: '10px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    boxShadow: tokens.shadow8,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground1,
    width: '320px',
    boxSizing: 'border-box',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
  },
  title: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase300,
    color: tokens.colorNeutralForeground1,
  },
  items: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    flexWrap: 'wrap',
  },
  item: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
  },
  badge: {
    width: '18px',
    height: '18px',
    borderRadius: '50%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '13px',
    fontWeight: '700',
    lineHeight: '1',
    color: tokens.colorNeutralForegroundInverted,
    flexShrink: 0,
  },
  pagerBadge: {
    width: '16px',
    height: '16px',
  },
  added: {
    backgroundColor: tokens.colorStatusSuccessForeground1,
  },
  modified: {
    backgroundColor: tokens.colorBrandForeground1,
  },
  removed: {
    backgroundColor: tokens.colorStatusDangerForeground1,
  },
  pagerRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    height: '24px',
    minWidth: 0,
  },
  pagerTarget: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
    flex: '1 1 0',
    overflow: 'hidden',
  },
  pagerNodeName: {
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: '1 1 0',
  },
  pagerPlaceholder: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: '1 1 0',
  },
  pagerControls: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '2px',
    flexShrink: 0,
  },
  pagerCount: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    fontVariantNumeric: 'tabular-nums',
    minWidth: '40px',
    textAlign: 'center',
  },
  pagerButton: {
    minWidth: '24px',
    height: '24px',
    padding: 0,
  },
  nonWorkflowRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  nonWorkflowButton: {
    width: '100%',
    justifyContent: 'space-between',
    paddingLeft: '8px',
    paddingRight: '8px',
    height: '28px',
    fontSize: tokens.fontSizeBase200,
  },
  nonWorkflowButtonLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
  },
  nonWorkflowBadges: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flexShrink: 0,
  },
  statusCountBadge: {
    fontVariantNumeric: 'tabular-nums',
  },
  hint: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  actionsRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: '8px',
    flexWrap: 'wrap',
  },
});

export interface CompareDisplayAction {
  id: string;
  label: string;
  onClick: () => void | Promise<void>;
  appearance?: ButtonProps['appearance'];
  icon?: ButtonProps['icon'];
  disabled?: boolean;
  tooltip?: string;
}

export interface CompareDisplayProps {
  actions?: CompareDisplayAction[];
}

export const CompareDisplay = ({ actions }: CompareDisplayProps = {}) => {
  const isCompareView = useIsCompareView();
  const { beforeLabel, afterLabel } = useCompareLabels();
  const summary = useCompareSummary();
  const nonWorkflowCounts = useNonWorkflowCompareCounts();
  const changedNodeIds = useOrderedChangedNodeIds();
  const selectedNodeId = useOperationPanelSelectedNodeId();
  const isPanelCollapsed = useIsPanelCollapsed();
  const currentPanelMode = useCurrentPanelMode();
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const styles = useCompareDisplayStyles();
  const intl = useIntl();
  const focusTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (focusTimeoutRef.current) {
        clearTimeout(focusTimeoutRef.current);
      }
    };
  }, []);

  const currentIndex = useMemo(() => {
    if (currentPanelMode !== 'Operation' || isPanelCollapsed || !selectedNodeId) {
      return -1;
    }
    const exactIndex = changedNodeIds.indexOf(selectedNodeId);
    if (exactIndex >= 0) {
      return exactIndex;
    }
    return changedNodeIds.indexOf(removeIdTag(selectedNodeId));
  }, [changedNodeIds, currentPanelMode, isPanelCollapsed, selectedNodeId]);

  const focusedNodeId = currentIndex >= 0 ? changedNodeIds[currentIndex] : undefined;
  const focusedNodeStatus = useNodeCompareStatus(focusedNodeId);
  const focusedNodeTitle = useNodeDisplayName(focusedNodeId);

  const focusChangedNode = useCallback(
    (nodeId: string) => {
      const effectiveGraph = selectEffectiveWorkflowGraph(store.getState());
      dispatch(collapseGraphsToShowNode({ nodeId, graph: effectiveGraph ?? undefined }));
      dispatch(changePanelNode(nodeId));
      if (focusTimeoutRef.current) {
        clearTimeout(focusTimeoutRef.current);
      }
      focusTimeoutRef.current = setTimeout(() => {
        dispatch(setFocusNode(nodeId));
      }, 100);
    },
    [dispatch, store]
  );

  const handlePrevious = useCallback(() => {
    if (changedNodeIds.length === 0) {
      return;
    }
    const targetIndex = currentIndex <= 0 ? changedNodeIds.length - 1 : currentIndex - 1;
    focusChangedNode(changedNodeIds[targetIndex]);
  }, [changedNodeIds, currentIndex, focusChangedNode]);

  const handleNext = useCallback(() => {
    if (changedNodeIds.length === 0) {
      return;
    }
    const targetIndex = currentIndex < 0 || currentIndex >= changedNodeIds.length - 1 ? 0 : currentIndex + 1;
    focusChangedNode(changedNodeIds[targetIndex]);
  }, [changedNodeIds, currentIndex, focusChangedNode]);

  const handleOpenParameters = useCallback(() => {
    dispatch(openPanel({ panelMode: 'WorkflowParameters' }));
  }, [dispatch]);

  const handleOpenConnections = useCallback(() => {
    dispatch(openPanel({ panelMode: 'Connection' }));
  }, [dispatch]);

  if (!isCompareView) {
    return null;
  }

  const parameterChanges =
    nonWorkflowCounts.workflowParameters.added +
    nonWorkflowCounts.workflowParameters.modified +
    nonWorkflowCounts.workflowParameters.removed;
  const connectionChanges =
    nonWorkflowCounts.connectionReferences.added +
    nonWorkflowCounts.connectionReferences.modified +
    nonWorkflowCounts.connectionReferences.removed;
  const noteChanges = nonWorkflowCounts.notes.added + nonWorkflowCounts.notes.modified + nonWorkflowCounts.notes.removed;
  const hasNonWorkflowPanelChanges = parameterChanges > 0 || connectionChanges > 0;

  const totalChanges =
    summary.added + summary.modified + summary.removed + summary.edgeChanges + parameterChanges + connectionChanges + noteChanges;

  const titleText = intl.formatMessage(
    {
      defaultMessage: 'Compare: {beforeLabel} vs. {afterLabel}',
      id: 'nYYagE',
      description: 'Header label for the compare view legend overlay on the canvas',
    },
    { beforeLabel, afterLabel }
  );

  const addedLabel = intl.formatMessage(
    {
      defaultMessage: '{count} Added',
      id: 'xYkfQG',
      description: 'Legend item showing count of added workflow nodes',
    },
    { count: summary.added }
  );

  const modifiedLabel = intl.formatMessage(
    {
      defaultMessage: '{count} Modified',
      id: '+vsT+h',
      description: 'Legend item showing count of modified workflow nodes',
    },
    { count: summary.modified }
  );

  const removedLabel = intl.formatMessage(
    {
      defaultMessage: '{count} Removed',
      id: 'OFmNfg',
      description: 'Legend item showing count of removed workflow nodes',
    },
    { count: summary.removed }
  );

  const parametersChipLabel = intl.formatMessage({
    defaultMessage: 'Parameters',
    id: '8bCILB',
    description: 'Button label in compare legend to open the Workflow Parameters panel',
  });

  const connectionsChipLabel = intl.formatMessage({
    defaultMessage: 'Connections',
    id: 'gnNY3+',
    description: 'Button label in compare legend to open the Connections panel',
  });

  const noChangesText = intl.formatMessage(
    {
      defaultMessage: 'No differences between {beforeLabel} and {afterLabel}.',
      id: 'ruRROq',
      description: 'Message displayed in the compare legend when the compared workflow versions match',
    },
    { beforeLabel, afterLabel }
  );

  const stepThroughLabel = intl.formatMessage({
    defaultMessage: 'Step through changes',
    id: '+Fhba6',
    description: 'Placeholder label in the compare change pager before a changed step is selected',
  });

  const previousChangeTooltip = intl.formatMessage({
    defaultMessage: 'Previous changed step',
    id: 'uvCzeA',
    description: 'Tooltip and accessible label for the previous change button in the compare pager',
  });

  const nextChangeTooltip = intl.formatMessage({
    defaultMessage: 'Next changed step',
    id: 'g1zZ82',
    description: 'Tooltip and accessible label for the next change button in the compare pager',
  });

  const focusedBadgeClass =
    focusedNodeStatus === 'added'
      ? styles.added
      : focusedNodeStatus === 'removed'
        ? styles.removed
        : focusedNodeStatus === 'modified'
          ? styles.modified
          : undefined;

  const formatStatusCountLabel = (status: 'added' | 'modified' | 'removed', count: number) => {
    switch (status) {
      case 'added':
        return intl.formatMessage(
          {
            defaultMessage: '{count} added',
            id: '6oZQj1',
            description: 'Accessible label for the count of added items in compare summary',
          },
          { count }
        );
      case 'modified':
        return intl.formatMessage(
          {
            defaultMessage: '{count} modified',
            id: 'ZoHX4m',
            description: 'Accessible label for the count of modified items in compare summary',
          },
          { count }
        );
      case 'removed':
        return intl.formatMessage(
          {
            defaultMessage: '{count} removed',
            id: 'Mwdekk',
            description: 'Accessible label for the count of removed items in compare summary',
          },
          { count }
        );
    }
  };

  const buildStatusSummary = (counts: { added: number; modified: number; removed: number }) => {
    const parts: string[] = [];
    if (counts.added > 0) {
      parts.push(formatStatusCountLabel('added', counts.added));
    }
    if (counts.modified > 0) {
      parts.push(formatStatusCountLabel('modified', counts.modified));
    }
    if (counts.removed > 0) {
      parts.push(formatStatusCountLabel('removed', counts.removed));
    }
    return parts.join(', ');
  };

  const parametersButtonAriaLabel = `${parametersChipLabel}: ${buildStatusSummary(nonWorkflowCounts.workflowParameters)}`;
  const connectionsButtonAriaLabel = `${connectionsChipLabel}: ${buildStatusSummary(nonWorkflowCounts.connectionReferences)}`;

  const renderStatusBadges = (counts: { added: number; modified: number; removed: number }, testIdPrefix: string) => (
    <span className={styles.nonWorkflowBadges}>
      {counts.added > 0 && (
        <Badge
          size="small"
          color="success"
          appearance="tint"
          icon={<CompareStatusIcon status="added" size={10} />}
          iconPosition="after"
          className={styles.statusCountBadge}
          aria-label={formatStatusCountLabel('added', counts.added)}
          data-testid={`${testIdPrefix}-added`}
        >
          {counts.added}
        </Badge>
      )}
      {counts.modified > 0 && (
        <Badge
          size="small"
          color="brand"
          appearance="tint"
          icon={<CompareStatusIcon status="modified" size={10} />}
          iconPosition="after"
          className={styles.statusCountBadge}
          aria-label={formatStatusCountLabel('modified', counts.modified)}
          data-testid={`${testIdPrefix}-modified`}
        >
          {counts.modified}
        </Badge>
      )}
      {counts.removed > 0 && (
        <Badge
          size="small"
          color="danger"
          appearance="tint"
          icon={<CompareStatusIcon status="removed" size={10} />}
          iconPosition="after"
          className={styles.statusCountBadge}
          aria-label={formatStatusCountLabel('removed', counts.removed)}
          data-testid={`${testIdPrefix}-removed`}
        >
          {counts.removed}
        </Badge>
      )}
    </span>
  );

  return (
    <div className={styles.root} data-testid="msla-compare-display">
      <Card className={styles.card}>
        <div className={styles.header}>
          <Text className={styles.title}>{titleText}</Text>
        </div>
        {totalChanges === 0 ? (
          <Text className={styles.hint}>{noChangesText}</Text>
        ) : (
          <>
            <div className={styles.items}>
              <span className={styles.item} data-testid="compare-summary-added">
                <span className={mergeClasses(styles.badge, styles.added)}>
                  <CompareStatusIcon status="added" size={11} />
                </span>
                <span>{addedLabel}</span>
              </span>
              <span className={styles.item} data-testid="compare-summary-modified">
                <span className={mergeClasses(styles.badge, styles.modified)}>
                  <CompareStatusIcon status="modified" size={11} />
                </span>
                <span>{modifiedLabel}</span>
              </span>
              <span className={styles.item} data-testid="compare-summary-removed">
                <span className={mergeClasses(styles.badge, styles.removed)}>
                  <CompareStatusIcon status="removed" size={11} />
                </span>
                <span>{removedLabel}</span>
              </span>
            </div>
            {changedNodeIds.length > 0 && (
              <div className={styles.pagerRow} data-testid="compare-change-pager">
                <div className={styles.pagerControls}>
                  <Tooltip content={previousChangeTooltip} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<ChevronLeft16Regular />}
                      aria-label={previousChangeTooltip}
                      className={styles.pagerButton}
                      onClick={handlePrevious}
                      data-testid="compare-pager-prev"
                    />
                  </Tooltip>
                  <Text className={styles.pagerCount} data-testid="compare-pager-count">
                    {currentIndex >= 0 ? `${currentIndex + 1} / ${changedNodeIds.length}` : `– / ${changedNodeIds.length}`}
                  </Text>
                  <Tooltip content={nextChangeTooltip} relationship="label">
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<ChevronRight16Regular />}
                      aria-label={nextChangeTooltip}
                      className={styles.pagerButton}
                      onClick={handleNext}
                      data-testid="compare-pager-next"
                    />
                  </Tooltip>
                </div>
                <div className={styles.pagerTarget}>
                  {focusedNodeId && focusedNodeStatus && focusedNodeStatus !== 'unchanged' ? (
                    <>
                      <span className={mergeClasses(styles.badge, styles.pagerBadge, focusedBadgeClass)}>
                        <CompareStatusIcon status={focusedNodeStatus} size={10} />
                      </span>
                      <Text className={styles.pagerNodeName} title={focusedNodeTitle} data-testid="compare-pager-node-name">
                        {focusedNodeTitle}
                      </Text>
                    </>
                  ) : (
                    <Text className={styles.pagerPlaceholder}>{stepThroughLabel}</Text>
                  )}
                </div>
              </div>
            )}
            {hasNonWorkflowPanelChanges && (
              <>
                <Divider />
                <div className={styles.nonWorkflowRow} data-testid="compare-non-workflow-summary">
                  {parameterChanges > 0 && (
                    <Button
                      size="small"
                      appearance="outline"
                      className={styles.nonWorkflowButton}
                      aria-label={parametersButtonAriaLabel}
                      onClick={handleOpenParameters}
                      data-testid="compare-open-parameters-button"
                    >
                      <span className={styles.nonWorkflowButtonLabel}>
                        <Settings16Regular />
                        <span>{parametersChipLabel}</span>
                      </span>
                      {renderStatusBadges(nonWorkflowCounts.workflowParameters, 'compare-parameters-badge')}
                    </Button>
                  )}
                  {connectionChanges > 0 && (
                    <Button
                      size="small"
                      appearance="outline"
                      className={styles.nonWorkflowButton}
                      aria-label={connectionsButtonAriaLabel}
                      onClick={handleOpenConnections}
                      data-testid="compare-open-connections-button"
                    >
                      <span className={styles.nonWorkflowButtonLabel}>
                        <PlugConnected16Regular />
                        <span>{connectionsChipLabel}</span>
                      </span>
                      {renderStatusBadges(nonWorkflowCounts.connectionReferences, 'compare-connections-badge')}
                    </Button>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {actions && actions.length > 0 && (
          <>
            <Divider />
            <div className={styles.actionsRow} data-testid="compare-display-actions">
              {actions.map((action) => {
                const button = (
                  <Button
                    key={action.id}
                    size="small"
                    appearance={action.appearance ?? 'secondary'}
                    icon={action.icon}
                    disabled={action.disabled}
                    onClick={action.onClick}
                    data-testid={`compare-action-${action.id}`}
                  >
                    {action.label}
                  </Button>
                );
                return action.tooltip ? (
                  <Tooltip key={action.id} content={action.tooltip} relationship="description">
                    {button}
                  </Tooltip>
                ) : (
                  button
                );
              })}
            </div>
          </>
        )}
      </Card>
    </div>
  );
};
