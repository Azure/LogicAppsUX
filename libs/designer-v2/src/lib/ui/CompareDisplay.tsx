import { Badge, Button, Card, Divider, makeStyles, mergeClasses, Text, tokens } from '@fluentui/react-components';
import { Note16Regular, PlugConnected16Regular, Settings16Regular } from '@fluentui/react-icons';
import { useCallback } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch } from 'react-redux';
import { useCompareSummary, useIsCompareView, useNonWorkflowCompareCounts } from '../core/state/compare';
import { openPanel } from '../core/state/panel/panelSlice';
import { CompareStatusIcon } from './CustomNodes/components/card/cardCompareStatusBadge';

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
  added: {
    backgroundColor: tokens.colorStatusSuccessForeground1,
  },
  modified: {
    backgroundColor: tokens.colorBrandForeground1,
  },
  removed: {
    backgroundColor: tokens.colorStatusDangerForeground1,
  },
  nonWorkflowRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
  },
  nonWorkflowButton: {
    minWidth: 'auto',
    paddingLeft: '8px',
    paddingRight: '8px',
    height: '24px',
    fontSize: tokens.fontSizeBase200,
  },
  nonWorkflowChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    height: '24px',
    paddingLeft: '8px',
    paddingRight: '8px',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
  },
  hint: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
});

export const CompareDisplay = () => {
  const isCompareView = useIsCompareView();
  const summary = useCompareSummary();
  const nonWorkflowCounts = useNonWorkflowCompareCounts();
  const dispatch = useDispatch();
  const styles = useCompareDisplayStyles();
  const intl = useIntl();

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
  const hasNonWorkflowChanges = parameterChanges > 0 || connectionChanges > 0 || noteChanges > 0;

  const totalChanges =
    summary.added + summary.modified + summary.removed + summary.edgeChanges + parameterChanges + connectionChanges + noteChanges;

  const titleText = intl.formatMessage({
    defaultMessage: 'Compare: Draft vs. Production',
    id: 'krVj2x',
    description: 'Header label for the compare view legend overlay on the canvas',
  });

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

  const notesChipLabel = intl.formatMessage({
    defaultMessage: 'Notes',
    id: 'BrezsN',
    description: 'Label in compare legend showing count of changed canvas notes',
  });

  const noChangesText = intl.formatMessage({
    defaultMessage: 'No differences between draft and production.',
    id: '+QLd/N',
    description: 'Message displayed in the compare legend when draft matches production',
  });

  const hintText = intl.formatMessage({
    defaultMessage: 'Select any step to inspect before & after changes.',
    id: 'PoAaJx',
    description: 'Helper text in the compare legend instructing users to click a step',
  });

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
            {hasNonWorkflowChanges && (
              <>
                <Divider />
                <div className={styles.nonWorkflowRow} data-testid="compare-non-workflow-summary">
                  {parameterChanges > 0 && (
                    <Button
                      size="small"
                      appearance="outline"
                      icon={<Settings16Regular />}
                      className={styles.nonWorkflowButton}
                      onClick={handleOpenParameters}
                      data-testid="compare-open-parameters-button"
                    >
                      {parametersChipLabel}
                      <Badge size="small" color="brand" appearance="filled" style={{ marginLeft: '6px' }}>
                        {parameterChanges}
                      </Badge>
                    </Button>
                  )}
                  {connectionChanges > 0 && (
                    <Button
                      size="small"
                      appearance="outline"
                      icon={<PlugConnected16Regular />}
                      className={styles.nonWorkflowButton}
                      onClick={handleOpenConnections}
                      data-testid="compare-open-connections-button"
                    >
                      {connectionsChipLabel}
                      <Badge size="small" color="brand" appearance="filled" style={{ marginLeft: '6px' }}>
                        {connectionChanges}
                      </Badge>
                    </Button>
                  )}
                  {noteChanges > 0 && (
                    <span className={styles.nonWorkflowChip} data-testid="compare-notes-changes-chip">
                      <Note16Regular />
                      <span>{notesChipLabel}</span>
                      <Badge size="small" color="brand" appearance="filled">
                        {noteChanges}
                      </Badge>
                    </span>
                  )}
                </div>
              </>
            )}
            <Text className={styles.hint}>{hintText}</Text>
          </>
        )}
      </Card>
    </div>
  );
};
