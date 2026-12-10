import { useConnectionById } from '../../../../core/queries/connections';
import { useCompareLabels, useConnectionReferenceCompareData, useIsCompareView } from '../../../../core/state/compare';
import { useMonitoringView, useReadOnly } from '../../../../core/state/designerOptions/designerOptionsSelectors';
import type { ConnectionReference } from '../../../../common/models/workflow';
import { openPanel } from '../../../../core/state/panel/panelSlice';
import { NodeLinkButton } from './nodeLinkButton';
import { css } from '@fluentui/react';
import { Badge, Button, Spinner, Text, Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { useConnectionContainerStyles } from '@microsoft/designer-ui';
import {
  Add12Filled,
  Open24Filled,
  ArrowSwap24Filled,
  CheckmarkCircle24Filled,
  EditFilled,
  ErrorCircle24Filled,
  PlugDisconnected24Filled,
  LinkMultiple24Regular,
  Subtract12Filled,
} from '@fluentui/react-icons';
import { HostService, cleanResourceId, getConnectionErrors } from '@microsoft/logic-apps-shared';
import isEqual from 'lodash.isequal';
import { useCallback, useMemo } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch } from 'react-redux';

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
  valueText: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    wordBreak: 'break-word',
  },
});

const SENSITIVE_KEY_PATTERN =
  /secret|password|passwd|token|apikey|api_key|privatekey|private_key|credential|sas|authorization|connectionstring|connection_string/i;
const REDACTED_VALUE = '********';

const redactSensitiveValues = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(redactSensitiveValues);
  }
  if (value !== null && typeof value === 'object') {
    const sortedEntries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    const result: Record<string, unknown> = {};
    for (const [k, v] of sortedEntries) {
      result[k] = SENSITIVE_KEY_PATTERN.test(k) && v !== undefined && v !== null && v !== '' ? REDACTED_VALUE : redactSensitiveValues(v);
    }
    return result;
  }
  return value;
};

const formatAuthDisplay = (auth: ConnectionReference['authentication']): string => {
  if (!auth) {
    return '';
  }
  const type = auth.type ?? '';
  const identity = auth.identity ? ` (${auth.identity})` : '';
  const base = `${type}${identity}`.trim();
  const extraKeys = Object.keys(auth).filter((k) => k !== 'type' && k !== 'identity');
  if (extraKeys.length === 0) {
    return base;
  }
  const extraObj: Record<string, unknown> = {};
  for (const key of extraKeys) {
    extraObj[key] = (auth as unknown as Record<string, unknown>)[key];
  }
  const redactedExtra = JSON.stringify(redactSensitiveValues(extraObj));
  return base ? `${base} ${redactedExtra}` : redactedExtra;
};

export const formatImpersonationDisplay = (impersonation: ConnectionReference['impersonation']): string => {
  if (!impersonation) {
    return '';
  }
  const parts: string[] = [];
  if (impersonation.source) {
    parts.push(impersonation.source);
  }
  if (impersonation.objectId) {
    parts.push(`(${impersonation.objectId})`);
  }
  if (parts.length > 0) {
    return parts.join(' ');
  }
  return Object.keys(impersonation).length > 0 ? JSON.stringify(redactSensitiveValues(impersonation)) : '';
};

export const formatConnectionPropertiesDisplay = (properties: ConnectionReference['connectionProperties']): string => {
  if (!properties || Object.keys(properties).length === 0) {
    return '';
  }
  return JSON.stringify(redactSensitiveValues(properties));
};

export const sanitizeRuntimeUrl = (url: string | undefined): string => {
  if (!url) {
    return '';
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const hasRedactedParts = Boolean(parsed.username || parsed.password || parsed.search || parsed.hash);
    const base = `${parsed.origin}${parsed.pathname}`;
    return hasRedactedParts ? `${base}?${REDACTED_VALUE}` : base;
  } catch {
    const stripped = trimmed.split(/[?#]/)[0];
    if (stripped.includes('@')) {
      return REDACTED_VALUE;
    }
    return stripped !== trimmed ? `${stripped}?${REDACTED_VALUE}` : stripped;
  }
};

export interface ConnectionCompareDiffField {
  key: string;
  label: string;
  beforeVal: string;
  afterVal: string;
}

export interface ConnectionCompareFieldLabels {
  connectionName: string;
  connectionId: string;
  authentication: string;
  impersonation: string;
  connectionRuntimeUrl: string;
  connectionProperties: string;
  resourceId: string;
  apiId: string;
  previousRedactedValue: string;
  updatedRedactedValue: string;
}

const normalizeRawCompareValue = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length === 0) {
    return undefined;
  }
  return value;
};

export const computeConnectionCompareDiffFields = (
  compareStatus: 'added' | 'modified' | 'removed' | 'unchanged' | undefined,
  before: ConnectionReference | undefined,
  after: ConnectionReference | undefined,
  labels: ConnectionCompareFieldLabels
): ConnectionCompareDiffField[] => {
  if (!compareStatus || compareStatus === 'unchanged') {
    return [];
  }

  const candidates: Array<{
    key: string;
    label: string;
    beforeVal: string;
    afterVal: string;
    rawBefore: unknown;
    rawAfter: unknown;
    caseInsensitive?: boolean;
  }> = [
    {
      key: 'connectionName',
      label: labels.connectionName,
      beforeVal: before?.connectionName ?? '',
      afterVal: after?.connectionName ?? '',
      rawBefore: before?.connectionName,
      rawAfter: after?.connectionName,
    },
    {
      key: 'connectionId',
      label: labels.connectionId,
      beforeVal: before?.connection?.id ?? before?.connectionId ?? '',
      afterVal: after?.connection?.id ?? after?.connectionId ?? '',
      rawBefore: before?.connection?.id ?? before?.connectionId,
      rawAfter: after?.connection?.id ?? after?.connectionId,
      caseInsensitive: true,
    },
    {
      key: 'authentication',
      label: labels.authentication,
      beforeVal: formatAuthDisplay(before?.authentication),
      afterVal: formatAuthDisplay(after?.authentication),
      rawBefore: before?.authentication,
      rawAfter: after?.authentication,
    },
    {
      key: 'impersonation',
      label: labels.impersonation,
      beforeVal: formatImpersonationDisplay(before?.impersonation),
      afterVal: formatImpersonationDisplay(after?.impersonation),
      rawBefore: before?.impersonation,
      rawAfter: after?.impersonation,
    },
    {
      key: 'connectionRuntimeUrl',
      label: labels.connectionRuntimeUrl,
      beforeVal: sanitizeRuntimeUrl(before?.connectionRuntimeUrl),
      afterVal: sanitizeRuntimeUrl(after?.connectionRuntimeUrl),
      rawBefore: before?.connectionRuntimeUrl,
      rawAfter: after?.connectionRuntimeUrl,
    },
    {
      key: 'connectionProperties',
      label: labels.connectionProperties,
      beforeVal: formatConnectionPropertiesDisplay(before?.connectionProperties),
      afterVal: formatConnectionPropertiesDisplay(after?.connectionProperties),
      rawBefore: before?.connectionProperties,
      rawAfter: after?.connectionProperties,
    },
    {
      key: 'resourceId',
      label: labels.resourceId,
      beforeVal: before?.resourceId ?? '',
      afterVal: after?.resourceId ?? '',
      rawBefore: before?.resourceId,
      rawAfter: after?.resourceId,
      caseInsensitive: true,
    },
    {
      key: 'apiId',
      label: labels.apiId,
      beforeVal: before?.api?.id ?? '',
      afterVal: after?.api?.id ?? '',
      rawBefore: before?.api?.id,
      rawAfter: after?.api?.id,
      caseInsensitive: true,
    },
  ];

  if (compareStatus === 'modified') {
    return candidates
      .filter((field) => {
        const normBefore = normalizeRawCompareValue(field.rawBefore);
        const normAfter = normalizeRawCompareValue(field.rawAfter);
        if (field.caseInsensitive) {
          return String(normBefore ?? '').toLowerCase() !== String(normAfter ?? '').toLowerCase();
        }
        return !isEqual(normBefore, normAfter);
      })
      .map(({ key, label, beforeVal, afterVal }) => {
        if (beforeVal === afterVal && beforeVal !== '') {
          return {
            key,
            label,
            beforeVal: `${beforeVal} (${labels.previousRedactedValue})`,
            afterVal: `${afterVal} (${labels.updatedRedactedValue})`,
          };
        }
        return { key, label, beforeVal, afterVal };
      });
  }
  if (compareStatus === 'added') {
    return candidates
      .filter((field) => field.key !== 'apiId' && field.afterVal !== '')
      .map(({ key, label, beforeVal, afterVal }) => ({ key, label, beforeVal, afterVal }));
  }
  return candidates
    .filter((field) => field.key !== 'apiId' && field.beforeVal !== '')
    .map(({ key, label, beforeVal, afterVal }) => ({ key, label, beforeVal, afterVal }));
};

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
  const beforeLabel = intl.formatMessage(
    {
      defaultMessage: 'Before ({beforeLabel})',
      id: 'ALVV2m',
      description: 'Label for the baseline connection value in compare view',
    },
    { beforeLabel: compareBeforeLabel }
  );
  const afterLabel = intl.formatMessage(
    {
      defaultMessage: 'After ({afterLabel})',
      id: 'tj/mZB',
      description: 'Label for the target connection value in compare view',
    },
    { afterLabel: compareAfterLabel }
  );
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
    if (!isCompareChanged) {
      return null;
    }
    if (compareStatus === 'added') {
      return (
        <Badge
          appearance="tint"
          color="success"
          size="large"
          icon={<Add12Filled style={{ width: 13, height: 13 }} />}
          className={compareStyles.compareBadge}
          data-testid={`connection-compare-badge-${refId ?? connectorId}`}
          data-compare-status="added"
        >
          {intl.formatMessage({
            defaultMessage: 'Added',
            id: '8DFcla',
            description: 'Badge label for an added connection reference in compare view',
          })}
        </Badge>
      );
    }
    if (compareStatus === 'modified') {
      return (
        <Badge
          appearance="tint"
          color="brand"
          size="large"
          icon={<EditFilled fontSize={13} />}
          className={compareStyles.compareBadge}
          data-testid={`connection-compare-badge-${refId ?? connectorId}`}
          data-compare-status="modified"
        >
          {intl.formatMessage({
            defaultMessage: 'Modified',
            id: '2MyHQN',
            description: 'Badge label for a modified connection reference in compare view',
          })}
        </Badge>
      );
    }
    return (
      <Badge
        appearance="tint"
        color="danger"
        size="large"
        icon={<Subtract12Filled style={{ width: 13, height: 13 }} />}
        className={compareStyles.compareBadge}
        data-testid={`connection-compare-badge-${refId ?? connectorId}`}
        data-compare-status="removed"
      >
        {intl.formatMessage({
          defaultMessage: 'Removed',
          id: 'qMG2CS',
          description: 'Badge label for a removed connection reference in compare view',
        })}
      </Badge>
    );
  }, [compareStatus, compareStyles.compareBadge, connectorId, intl, isCompareChanged, refId]);

  const previousRedactedValueLabel = intl.formatMessage({
    defaultMessage: 'previous sensitive value', id: 'Dt+OFZ',
    description: 'Indicator shown when a redacted connection field had a different previous value in compare view',
  });
  const updatedRedactedValueLabel = intl.formatMessage({
    defaultMessage: 'updated sensitive value', id: 'ynzz+2',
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
              {(compareStatus === 'modified' || compareStatus === 'removed') && (
                <div className={compareStyles.beforeBox}>
                  <span className={compareStyles.beforeLabel}>{beforeLabel}</span>
                  <Text className={compareStyles.valueText}>{field.beforeVal || emptyValueText}</Text>
                </div>
              )}
              {(compareStatus === 'modified' || compareStatus === 'added') && (
                <div className={compareStyles.afterBox}>
                  <span className={compareStyles.afterLabel}>{afterLabel}</span>
                  <Text className={compareStyles.valueText}>{field.afterVal || emptyValueText}</Text>
                </div>
              )}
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
