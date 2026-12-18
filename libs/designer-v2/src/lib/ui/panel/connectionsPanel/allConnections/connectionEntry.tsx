import { useConnectionById } from '../../../../core/queries/connections';
import { useCompareLabels, useConnectionReferenceCompareData, useIsCompareView } from '../../../../core/state/compare';
import { useMonitoringView, useReadOnly } from '../../../../core/state/designerOptions/designerOptionsSelectors';
import type { ConnectionReference } from '../../../../common/models/workflow';
import { openPanel } from '../../../../core/state/panel/panelSlice';
import {
  computeConnectionCompareDiffFields,
  formatConnectionPropertiesDisplay,
  formatImpersonationDisplay,
  sanitizeRuntimeUrl,
  type ConnectionCompareDiffField,
  type ConnectionCompareFieldLabels,
} from '../../../../core/utils/compare/connectionDiff';
import { NodeLinkButton } from './nodeLinkButton';
import { css } from '@fluentui/react';
import { Button, Spinner, Text, Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { CompareDiffField, CompareStatusBadge } from '../../../compare';
import { useConnectionContainerStyles } from '@microsoft/designer-ui';
import {
  Open24Filled,
  ArrowSwap24Filled,
  CheckmarkCircle24Filled,
  ErrorCircle24Filled,
  PlugDisconnected24Filled,
  LinkMultiple24Regular,
} from '@fluentui/react-icons';
import { HostService, cleanResourceId, getConnectionErrors } from '@microsoft/logic-apps-shared';
import { useCallback, useMemo } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch } from 'react-redux';

export {
  computeConnectionCompareDiffFields,
  formatConnectionPropertiesDisplay,
  formatImpersonationDisplay,
  sanitizeRuntimeUrl,
  type ConnectionCompareDiffField,
  type ConnectionCompareFieldLabels,
};

const useConnectionCompareStyles = makeStyles({
  unchanged: {
    opacity: 0.6,
  },
  compareBadge: {
    marginLeft: 'auto',
    flexShrink: 0,
  },
  diffContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginTop: '8px',
  },
  diffField: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  diffFieldLabel: {
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
  },
  valueText: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    wordBreak: 'break-word',
  },
});

export interface ConnectionReferenceWithNodes extends ConnectionReference {
  nodes: string[];
}

interface ConnectionEntryProps {
  connectorId: string;
  refId?: string;
  connectionReference?: ConnectionReferenceWithNodes;
  brandColor?: string;
  iconUri?: string;
  disconnectedNodeIds?: string[];
  runtimeNodeIds?: string[];
}

export const ConnectionEntry = ({
  connectorId,
  refId,
  connectionReference,
  iconUri,
  disconnectedNodeIds = [],
  runtimeNodeIds = [],
}: ConnectionEntryProps) => {
  const dispatch = useDispatch();
  const isReadOnly = useReadOnly();
  const isMonitoringView = useMonitoringView();
  const isCompareView = useIsCompareView();
  const compareData = useConnectionReferenceCompareData(refId);
  const compareStatus = isCompareView ? compareData?.status : undefined;
  const isCompareChanged = compareStatus !== undefined && compareStatus !== 'unchanged';
  const readOnly = isReadOnly || isMonitoringView || compareStatus === 'removed';
  const styles = useConnectionContainerStyles();
  const compareStyles = useConnectionCompareStyles();
  const runtime = runtimeNodeIds.length > 0;
  const connectionId = cleanResourceId(connectionReference?.connection?.id);
  const connection = useConnectionById(runtime ? '' : connectionId, runtime ? '' : connectorId);
  const nodeIds = useMemo(
    () => (runtime ? runtimeNodeIds : connectionReference?.nodes || disconnectedNodeIds),
    [runtime, runtimeNodeIds, connectionReference?.nodes, disconnectedNodeIds]
  );

  const disconnected = useMemo(() => disconnectedNodeIds.length > 0, [disconnectedNodeIds.length]);

  const intl = useIntl();
  const openConnectionTooltipText = intl.formatMessage({
    defaultMessage: 'Open connection',
    id: '41drjl',
    description: 'Tooltip for the button to open a connection',
  });
  const connectedActionsText = intl.formatMessage({
    defaultMessage: 'Actions',
    id: 'WvvJYw',
    description: 'Header for the connected actions section',
  });
  const reassignButtonText = intl.formatMessage({
    defaultMessage: 'Reassign',
    id: 'en/5A3',
    description: 'Button text to reassign actions',
  });
  const reassignConnectionTooltipText = intl.formatMessage({
    defaultMessage: 'Reassign all connected actions to a new connection',
    id: 'evyGYj',
    description: 'Tooltip for the button to reassign actions',
  });
  const connectionValidStatusText = intl.formatMessage({
    defaultMessage: 'Connection is valid',
    id: 'cZv9J0',
    description: 'Tooltip for the button to reassign actions',
  });
  const connectionInvalidStatusText = intl.formatMessage({
    defaultMessage: 'Connection is invalid',
    id: 'mUURJW',
    description: 'Tooltip for the button to reassign actions',
  });
  const disconnectedText = intl.formatMessage({
    defaultMessage: 'Disconnected',
    id: 'TsJbGH',
    description: 'Text to show when a connection is disconnected',
  });
  const runtimeConnectionText = intl.formatMessage({
    defaultMessage: 'Connection selected at runtime',
    id: 'elDTa6',
    description: 'Status for a connection selected at runtime by an expression',
  });
  const { beforeLabel: compareBeforeLabel, afterLabel: compareAfterLabel } = useCompareLabels();
  const emptyValueText = intl.formatMessage({
    defaultMessage: '(none)',
    id: 'GMtJqn',
    description: 'Placeholder when a connection property is absent in compare view',
  });
  const connectionNameFieldLabel = intl.formatMessage({
    defaultMessage: 'Connection name',
    id: 'SSkRN4',
    description: 'Label for connection name field in compare diff',
  });
  const connectionIdFieldLabel = intl.formatMessage({
    defaultMessage: 'Connection ID',
    id: 'Yp+GrG',
    description: 'Label for connection ID field in compare diff',
  });
  const authenticationFieldLabel = intl.formatMessage({
    defaultMessage: 'Authentication',
    id: 'u93P6t',
    description: 'Label for authentication field in compare diff',
  });
  const impersonationFieldLabel = intl.formatMessage({
    defaultMessage: 'Impersonation',
    id: 'jwiYhU',
    description: 'Label for impersonation field in compare diff',
  });
  const connectionRuntimeUrlFieldLabel = intl.formatMessage({
    defaultMessage: 'Connection runtime URL',
    id: 'ZnufIw',
    description: 'Label for connection runtime URL field in compare diff',
  });
  const connectionPropertiesFieldLabel = intl.formatMessage({
    defaultMessage: 'Connection properties',
    id: 'Kw37pY',
    description: 'Label for connection properties field in compare diff',
  });
  const resourceIdFieldLabel = intl.formatMessage({
    defaultMessage: 'Resource ID',
    id: 'QykJnd',
    description: 'Label for resource ID field in compare diff',
  });
  const apiIdFieldLabel = intl.formatMessage({
    defaultMessage: 'API ID',
    id: '+KBhLh',
    description: 'Label for connector API ID field in compare diff',
  });

  const onReassignButtonClick = useCallback(() => {
    dispatch(openPanel({ nodeIds, panelMode: 'Connection', referencePanelMode: 'Connection' }));
  }, [dispatch, nodeIds]);

  const errors = useMemo(() => {
    if (runtime || connection?.isLoading) {
      return [];
    }
    if (!connection?.result) {
      return isCompareView ? [] : [connectionInvalidStatusText];
    }
    return getConnectionErrors(connection?.result);
  }, [connection, connectionInvalidStatusText, isCompareView, runtime]);

  const statusIconComponent = useMemo(() => {
    if (runtime) {
      return <LinkMultiple24Regular />;
    }
    if (connection?.isLoading) {
      return <Spinner size="extra-small" />;
    }
    if (disconnected) {
      return <PlugDisconnected24Filled />;
    }
    if (isCompareView && !connection?.result) {
      return null;
    }
    const hasErrors = errors.length > 0;
    return (
      <Tooltip content={hasErrors ? connectionInvalidStatusText : connectionValidStatusText} relationship="label">
        {hasErrors ? (
          <ErrorCircle24Filled className={mergeClasses(styles.connectionStatusIcon, styles.iconError)} />
        ) : (
          <CheckmarkCircle24Filled className={mergeClasses(styles.connectionStatusIcon, styles.iconSuccess)} />
        )}
      </Tooltip>
    );
  }, [
    connection?.isLoading,
    connection?.result,
    connectionInvalidStatusText,
    connectionValidStatusText,
    errors.length,
    disconnected,
    isCompareView,
    runtime,
    styles.connectionStatusIcon,
    styles.iconError,
    styles.iconSuccess,
  ]);

  const compareBadge = useMemo(() => {
    if (!isCompareChanged || !compareStatus) {
      return null;
    }
    return (
      <CompareStatusBadge
        status={compareStatus}
        className={compareStyles.compareBadge}
        data-testid={`connection-compare-badge-${refId ?? connectorId}`}
      />
    );
  }, [compareStatus, compareStyles.compareBadge, connectorId, isCompareChanged, refId]);

  const previousRedactedValueLabel = intl.formatMessage({
    defaultMessage: 'previous sensitive value',
    id: 'Dt+OFZ',
    description: 'Indicator shown when a redacted connection field had a different previous value in compare view',
  });
  const updatedRedactedValueLabel = intl.formatMessage({
    defaultMessage: 'updated sensitive value',
    id: 'ynzz+2',
    description: 'Indicator shown when a redacted connection field has an updated value in compare view',
  });

  const compareDiffFields = useMemo(() => {
    if (!isCompareChanged || !compareData) {
      return [];
    }
    return computeConnectionCompareDiffFields(compareStatus, compareData.before, compareData.after, {
      connectionName: connectionNameFieldLabel,
      connectionId: connectionIdFieldLabel,
      authentication: authenticationFieldLabel,
      impersonation: impersonationFieldLabel,
      connectionRuntimeUrl: connectionRuntimeUrlFieldLabel,
      connectionProperties: connectionPropertiesFieldLabel,
      resourceId: resourceIdFieldLabel,
      apiId: apiIdFieldLabel,
      previousRedactedValue: previousRedactedValueLabel,
      updatedRedactedValue: updatedRedactedValueLabel,
    });
  }, [
    apiIdFieldLabel,
    authenticationFieldLabel,
    compareData,
    compareStatus,
    connectionIdFieldLabel,
    connectionNameFieldLabel,
    connectionPropertiesFieldLabel,
    connectionRuntimeUrlFieldLabel,
    impersonationFieldLabel,
    isCompareChanged,
    previousRedactedValueLabel,
    resourceIdFieldLabel,
    updatedRedactedValueLabel,
  ]);

  // Only show the open connection button if the service method is supplied
  const openConnectionSupported = useMemo(() => HostService().openConnectionResource !== undefined, []);
  const openConnectionCallback = useCallback(() => {
    if (!connection?.result?.id) {
      return;
    }
    HostService().openConnectionResource?.(connection?.result?.id);
  }, [connection?.result?.id]);

  const cardTitle = runtime
    ? runtimeConnectionText
    : (connection?.result?.properties?.displayName ?? connectionReference?.connectionName ?? refId ?? disconnectedText);

  const showActionsSection = !isCompareView || nodeIds.length > 0;

  return (
    <div
      key={refId}
      className={css(
        'msla-connector-connections-card-connection',
        disconnected && 'disconnected',
        compareStatus === 'unchanged' && compareStyles.unchanged
      )}
      data-compare-status={compareStatus}
    >
      <div className="msla-flex-header">
        {statusIconComponent}
        <Text size={300} weight="semibold" className="msla-flex-header-title">
          {cardTitle}
        </Text>
        {!runtime && (
          <Text size={300} className="msla-flex-header-subtitle">
            {connection?.result?.name}
          </Text>
        )}
        {compareBadge}
        {!runtime && !isCompareView && openConnectionSupported && (
          <Tooltip content={openConnectionTooltipText} relationship="label">
            <Button
              icon={<Open24Filled />}
              appearance="subtle"
              style={{ margin: '-6px', marginLeft: 'auto' }}
              onClick={openConnectionCallback}
            />
          </Tooltip>
        )}
      </div>
      {compareDiffFields.length > 0 && (
        <div className={compareStyles.diffContainer} data-testid={`connection-compare-diff-${refId ?? connectorId}`}>
          {compareDiffFields.map((field) => (
            <div key={field.key} className={compareStyles.diffField}>
              <Text className={compareStyles.diffFieldLabel}>{field.label}</Text>
              <CompareDiffField
                isModified
                showBefore={compareStatus === 'modified' || compareStatus === 'removed'}
                showAfter={compareStatus === 'modified' || compareStatus === 'added'}
                beforeLabel={compareBeforeLabel}
                afterLabel={compareAfterLabel}
                beforeContent={<Text className={compareStyles.valueText}>{field.beforeVal || emptyValueText}</Text>}
                afterContent={<Text className={compareStyles.valueText}>{field.afterVal || emptyValueText}</Text>}
              />
            </div>
          ))}
        </div>
      )}
      {showActionsSection && (
        <div className="msla-connector-connections-card-connection-body">
          <div className="msla-flex-header">
            <Text>{connectedActionsText}</Text>
            {!isCompareView && (
              <Tooltip content={reassignConnectionTooltipText} relationship="label">
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<ArrowSwap24Filled />}
                  disabled={readOnly}
                  onClick={readOnly ? undefined : onReassignButtonClick}
                  style={readOnly ? undefined : { color: 'var(--colorBrandForeground1)' }}
                >
                  {reassignButtonText}
                </Button>
              </Tooltip>
            )}
          </div>
          <div className="msla-connector-connections-card-connection-nodes">
            {nodeIds.map((nodeId: string) => (
              <NodeLinkButton key={nodeId} nodeId={nodeId} iconUri={iconUri} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
