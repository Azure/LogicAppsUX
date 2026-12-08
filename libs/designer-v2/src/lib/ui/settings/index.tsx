import type { PanelTabProps } from '@microsoft/designer-ui';
import constants from '../../common/constants';
import { useOperationInfo, storeStateToUndoRedoHistory } from '../../core';
import { updateOutputsAndTokens } from '../../core/actions/bjsworkflow/initialize';
import type { Settings } from '../../core/actions/bjsworkflow/settings';
import { bumpCompareRevertVersion } from '../../core/state/compare/compareSlice';
import { useBeforeSettings, useCompareLabels, useIsCompareEditable, useNodeCompareData } from '../../core/state/compare/compareSelectors';
import { useHostOptions, useReadOnly } from '../../core/state/designerOptions/designerOptionsSelectors';
import { updateNodeSettings } from '../../core/state/operation/operationMetadataSlice';
import { useRawInputParameters } from '../../core/state/operation/operationSelector';
import { useOperationDownloadChunkMetadata, useOperationUploadChunkMetadata } from '../../core/state/selectors/actionMetadataSelector';
import { SettingSectionName } from '../../core/state/setting/settingInterface';
import { useExpandedSections } from '../../core/state/setting/settingSelector';
import { setExpandedSections } from '../../core/state/setting/settingSlice';
import { updateTokenSecureStatus } from '../../core/state/tokens/tokensSlice';
import { useRootTriggerId } from '../../core/state/workflow/workflowSelectors';
import type { AppDispatch, RootState } from '../../core/store';
import { cloneCompareValue, getChangedSettingSections, SETTING_SECTION_KEYS } from '../../core/utils/compare';
import { isTriggerNode } from '../../core/utils/graph';
import { isSecureOutputsLinkedToInputs } from '../../core/utils/setting';
import { Button, Divider, mergeClasses } from '@fluentui/react-components';
import { bundleIcon, ChevronDown24Filled, ChevronDown24Regular, ChevronRight24Filled, ChevronRight24Regular } from '@fluentui/react-icons';
import { DataHandling } from './sections/datahandling';
import { General } from './sections/general';
import { HostSettings } from './sections/hostsettings';
import { Networking } from './sections/networking';
import { RunAfter } from './sections/runafter';
import { Security } from './sections/security';
import { Tracking } from './sections/tracking';
import { CompareDiffIndicator } from './settingsection';
import { useSettingSectionCompareStyles } from './settingsection.styles';
import type { ValidationError } from './validation/validation';
import { ValidationErrorKeys, validateNodeSettings } from './validation/validation';
import type { IDropdownOption } from '@fluentui/react';
import { equals, getRecordEntry, isObject, type UploadChunkMetadata, type DownloadChunkMetadata } from '@microsoft/logic-apps-shared';
import { useMemo, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useSelector } from 'react-redux';

const ChevronDownIcon = bundleIcon(ChevronDown24Filled, ChevronDown24Regular);
const ChevronRightIcon = bundleIcon(ChevronRight24Filled, ChevronRight24Regular);

export type ToggleHandler = (checked: boolean) => void;
export type TextChangeHandler = (newVal: string) => void;
export type NumberChangeHandler = (newVal: number) => void;
export type DropdownSelectionChangeHandler = (selectedOption: IDropdownOption) => void;

export { SettingSectionName } from '../../core/state/setting/settingInterface';

export interface SectionProps extends Settings {
  readOnly: boolean | undefined;
  nodeId: string;
  expanded: boolean;
  showHeading?: boolean;
  showSeparator?: boolean;
  onHeaderClick?: HeaderClickHandler;
  validationErrors?: ValidationError[];
}

interface SettingSectionProps {
  nodeId: string;
  isExpanded: boolean;
  showHeading?: boolean;
  showSeparator?: boolean;
  readOnly?: boolean;
  nodeSettings: Settings;
  validationErrors: ValidationError[];
  dispatch: AppDispatch;
  updateSettings: (settings: Settings, validateSetting?: boolean) => void;
  expandSettingSection: (sectionName: SettingSectionName) => void;
}

export interface MaximumWaitingRunsMetadata {
  min: number;
  max: number;
}

export type HeaderClickHandler = (sectionName: SettingSectionName) => void;

const CompareSettingsDiffSection = ({
  title,
  sectionName,
  expanded,
  onHeaderClick,
  onRevert,
  beforeContent,
  afterContent,
}: {
  title: string;
  sectionName: SettingSectionName;
  expanded: boolean;
  onHeaderClick: HeaderClickHandler;
  onRevert?: () => void;
  beforeContent: ReactNode;
  afterContent: ReactNode;
}): JSX.Element | null => {
  const intl = useIntl();
  const { beforeLabel, afterLabel } = useCompareLabels();
  const compareStyles = useSettingSectionCompareStyles();
  const beforeVersionLabel = intl.formatMessage(
    {
      defaultMessage: 'Before ({beforeLabel})',
      id: 'bp6B8m',
      description: 'Label above the baseline value of a changed parameter or setting in compare mode',
    },
    { beforeLabel }
  );
  const afterVersionLabel = intl.formatMessage(
    {
      defaultMessage: 'After ({afterLabel})',
      id: 'ukM0CI',
      description: 'Label above the target value of a changed parameter or setting in compare mode',
    },
    { afterLabel }
  );

  if (!beforeContent && !afterContent) {
    return null;
  }

  return (
    <div className="msla-setting-section" data-testid={`compare-settings-section-${sectionName}`}>
      <div className="msla-setting-section-content">
        <div className={compareStyles.sectionHeaderRow}>
          <Button
            className="msla-setting-section-header"
            onClick={() => onHeaderClick(sectionName)}
            icon={expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
            appearance={'subtle'}
          >
            {title}
          </Button>
          <CompareDiffIndicator status="modified" onRevert={onRevert} revertTestId={`compare-revert-section-${sectionName}`} />
        </div>
        {expanded ? (
          <div className="msla-setting-section-settings">
            <div className={compareStyles.compareStack}>
              {beforeContent ? (
                <div
                  className={mergeClasses(compareStyles.compareValueBlock, compareStyles.compareValueBefore)}
                  data-testid="compare-setting-before"
                >
                  <div className={mergeClasses(compareStyles.compareVersionHeader, compareStyles.compareVersionBefore)}>
                    <span>{beforeVersionLabel}</span>
                  </div>
                  {beforeContent}
                </div>
              ) : null}
              {afterContent ? (
                <div
                  className={mergeClasses(compareStyles.compareValueBlock, compareStyles.compareValueAfter)}
                  data-testid="compare-setting-after"
                >
                  <div className={mergeClasses(compareStyles.compareVersionHeader, compareStyles.compareVersionAfter)}>
                    <span>{afterVersionLabel}</span>
                  </div>
                  {afterContent}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {expanded ? <Divider className="msla-setting-section-divider" /> : null}
      </div>
    </div>
  );
};

export const SettingsPanel: React.FC<PanelTabProps> = (props) => {
  const dispatch = useDispatch<AppDispatch>();
  const intl = useIntl();
  const { nodeId: selectedNode } = props;
  const readOnly = useReadOnly();
  const isCompareEditable = useIsCompareEditable();
  const expandedSections = useExpandedSections();
  const operationInfo = useOperationInfo(selectedNode);
  const { result: uploadChunkMetadata } = useOperationUploadChunkMetadata(operationInfo);
  const { result: downloadChunkMetadata } = useOperationDownloadChunkMetadata(operationInfo);
  const rootState = useSelector((state: RootState) => state);
  const nodeCompareData = useNodeCompareData(selectedNode);
  const beforeSettings = useBeforeSettings(selectedNode);
  const effectiveReadOnly = readOnly || nodeCompareData?.status === 'removed';
  const [compareToggledSections, setCompareToggledSections] = useState<Record<string, boolean>>({});

  const { nodeSettings, nodeSettingValidationErrors } = useSelector((state: RootState) => {
    return {
      nodeSettings: getRecordEntry(state.operations.settings, selectedNode) ?? {},
      nodeSettingValidationErrors: getRecordEntry(state.settings.validationErrors, selectedNode) ?? [],
    };
  });

  const isModifiedInCompare = nodeCompareData?.status === 'modified';

  const changedCompareSections = useMemo(() => {
    if (!isModifiedInCompare) {
      return new Set<SettingSectionName>();
    }
    return getChangedSettingSections(
      beforeSettings,
      nodeSettings,
      nodeCompareData?.before?.runAfter as Record<string, string[]> | undefined,
      nodeCompareData?.after?.runAfter as Record<string, string[]> | undefined
    );
  }, [beforeSettings, isModifiedInCompare, nodeCompareData?.after?.runAfter, nodeCompareData?.before?.runAfter, nodeSettings]);

  const handleUpdateSettings = (settings: Settings, settingSection: SettingSectionName, shouldValidateSetting?: boolean) => {
    dispatch(
      updateNodeSettings({
        id: selectedNode,
        settings,
      })
    );
    if (shouldValidateSetting) {
      validateNodeSettings(selectedNode, settings, settingSection, rootState, dispatch);
    }
  };

  const expandSettingSection = (sectionName: SettingSectionName): void => {
    if (changedCompareSections.has(sectionName)) {
      const toggleKey = `${selectedNode}:${sectionName}`;
      const currentlyExpanded = compareToggledSections[toggleKey] ?? true;
      setCompareToggledSections((prev) => ({ ...prev, [toggleKey]: !currentlyExpanded }));
      return;
    }
    dispatch(setExpandedSections(sectionName));
  };

  const getPropsBasedOnSection = (settingSection: SettingSectionName): { isExpanded: boolean; validationErrors: ValidationError[] } => {
    const validationErrors: ValidationError[] = [];
    switch (settingSection) {
      case SettingSectionName.GENERAL: {
        validationErrors.push(
          ...nodeSettingValidationErrors.filter(
            ({ key }) =>
              key === ValidationErrorKeys.TRIGGER_CONDITION_EMPTY ||
              key === ValidationErrorKeys.CHUNK_SIZE_INVALID ||
              key === ValidationErrorKeys.SINGLE_INSTANCE_SPLITON
          )
        );
        break;
      }
      case SettingSectionName.RUNAFTER: {
        validationErrors.push(
          ...nodeSettingValidationErrors.filter(
            ({ key }) =>
              key === ValidationErrorKeys.CANNOT_DELETE_LAST_ACTION ||
              key === ValidationErrorKeys.CANNOT_DELETE_LAST_STATUS ||
              key === ValidationErrorKeys.CANNOT_RUN_AFTER_TRIGGER_AND_ACTION
          )
        );
        break;
      }
      case SettingSectionName.NETWORKING: {
        validationErrors.push(
          ...nodeSettingValidationErrors.filter(
            ({ key }) =>
              key === ValidationErrorKeys.PAGING_COUNT ||
              key === ValidationErrorKeys.RETRY_COUNT_INVALID ||
              key === ValidationErrorKeys.RETRY_INTERVAL_INVALID ||
              key === ValidationErrorKeys.TIMEOUT_VALUE_INVALID
          )
        );
        break;
      }
      default:
        break;
    }
    const isExpanded = changedCompareSections.has(settingSection)
      ? (compareToggledSections[`${selectedNode}:${settingSection}`] ?? true)
      : expandedSections.includes(settingSection);
    return { isExpanded, validationErrors };
  };

  const handleRevertSettingSection = (sectionName: SettingSectionName) => {
    if (!beforeSettings || effectiveReadOnly || !isCompareEditable) {
      return;
    }
    const keys = SETTING_SECTION_KEYS[sectionName];
    if (!keys || keys.length === 0) {
      return;
    }
    const revertedPatch: Settings = {};
    for (const key of keys) {
      const beforeItem = beforeSettings[key];
      const afterItem = nodeSettings[key];
      if (beforeItem !== undefined) {
        (revertedPatch as any)[key] = cloneCompareValue(beforeItem);
      } else if (afterItem !== undefined && typeof afterItem === 'object') {
        (revertedPatch as any)[key] = { ...(cloneCompareValue(afterItem) as Record<string, unknown>), value: undefined };
      }
    }
    dispatch(storeStateToUndoRedoHistory({ type: updateNodeSettings.type }));
    handleUpdateSettings(revertedPatch, sectionName, true);
    dispatch(bumpCompareRevertVersion());
  };

  const baseSettingProps = { nodeId: selectedNode, readOnly: effectiveReadOnly, nodeSettings, expandSettingSection, dispatch };
  const compareBeforeBaseProps = beforeSettings
    ? {
        nodeId: selectedNode,
        readOnly: true,
        nodeSettings: beforeSettings,
        expandSettingSection,
        dispatch,
        showHeading: false,
        showSeparator: false,
      }
    : undefined;
  const compareAfterBaseProps = {
    nodeId: selectedNode,
    readOnly: effectiveReadOnly,
    nodeSettings,
    expandSettingSection,
    dispatch,
    showHeading: false,
    showSeparator: false,
  };

  const sectionTitles = {
    [SettingSectionName.DATAHANDLING]: intl.formatMessage({
      defaultMessage: 'Data handling',
      id: 'z/vIwi',
      description: 'title for data handling setting section',
    }),
    [SettingSectionName.GENERAL]: intl.formatMessage({
      defaultMessage: 'General',
      id: 'V+/c21',
      description: 'title for general setting section',
    }),
    [SettingSectionName.NETWORKING]: intl.formatMessage({
      defaultMessage: 'Networking',
      id: 'i4C4aB',
      description: 'title for networking setting section',
    }),
    [SettingSectionName.SECURITY]: intl.formatMessage({
      defaultMessage: 'Security',
      id: 'ptkf0D',
      description: 'title of security setting section',
    }),
    [SettingSectionName.TRACKING]: intl.formatMessage({
      defaultMessage: 'Tracking',
      id: '0KMjv6',
      description: 'title for tracking component',
    }),
  };

  const dataHandlingProps = getPropsBasedOnSection(SettingSectionName.DATAHANDLING);
  const generalProps = getPropsBasedOnSection(SettingSectionName.GENERAL);
  const networkingProps = getPropsBasedOnSection(SettingSectionName.NETWORKING);
  const runAfterProps = getPropsBasedOnSection(SettingSectionName.RUNAFTER);
  const securityProps = getPropsBasedOnSection(SettingSectionName.SECURITY);
  const trackingProps = getPropsBasedOnSection(SettingSectionName.TRACKING);

  const noopUpdateSettings = () => undefined;

  return (
    <div key={`${selectedNode} settings`}>
      {changedCompareSections.has(SettingSectionName.DATAHANDLING) && compareBeforeBaseProps ? (
        <CompareSettingsDiffSection
          title={sectionTitles[SettingSectionName.DATAHANDLING]}
          sectionName={SettingSectionName.DATAHANDLING}
          expanded={dataHandlingProps.isExpanded}
          onHeaderClick={expandSettingSection}
          onRevert={isCompareEditable && !effectiveReadOnly ? () => handleRevertSettingSection(SettingSectionName.DATAHANDLING) : undefined}
          beforeContent={
            <DataHandlingSettings {...compareBeforeBaseProps} updateSettings={noopUpdateSettings} isExpanded={true} validationErrors={[]} />
          }
          afterContent={
            <DataHandlingSettings
              {...compareAfterBaseProps}
              updateSettings={(settings, validateSetting) =>
                handleUpdateSettings(settings, SettingSectionName.DATAHANDLING, validateSetting)
              }
              isExpanded={true}
              validationErrors={dataHandlingProps.validationErrors}
            />
          }
        />
      ) : (
        <DataHandlingSettings
          {...baseSettingProps}
          updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.DATAHANDLING, validateSetting)}
          {...dataHandlingProps}
        />
      )}
      {changedCompareSections.has(SettingSectionName.GENERAL) && compareBeforeBaseProps ? (
        <CompareSettingsDiffSection
          title={sectionTitles[SettingSectionName.GENERAL]}
          sectionName={SettingSectionName.GENERAL}
          expanded={generalProps.isExpanded}
          onHeaderClick={expandSettingSection}
          onRevert={isCompareEditable && !effectiveReadOnly ? () => handleRevertSettingSection(SettingSectionName.GENERAL) : undefined}
          beforeContent={
            <GeneralSettings {...compareBeforeBaseProps} updateSettings={noopUpdateSettings} isExpanded={true} validationErrors={[]} />
          }
          afterContent={
            <GeneralSettings
              {...compareAfterBaseProps}
              updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.GENERAL, validateSetting)}
              isExpanded={true}
              validationErrors={generalProps.validationErrors}
            />
          }
        />
      ) : (
        <GeneralSettings
          {...baseSettingProps}
          updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.GENERAL, validateSetting)}
          {...generalProps}
        />
      )}
      {changedCompareSections.has(SettingSectionName.NETWORKING) && compareBeforeBaseProps ? (
        <CompareSettingsDiffSection
          title={sectionTitles[SettingSectionName.NETWORKING]}
          sectionName={SettingSectionName.NETWORKING}
          expanded={networkingProps.isExpanded}
          onHeaderClick={expandSettingSection}
          onRevert={isCompareEditable && !effectiveReadOnly ? () => handleRevertSettingSection(SettingSectionName.NETWORKING) : undefined}
          beforeContent={
            <NetworkingSettings
              {...compareBeforeBaseProps}
              uploadChunkMetadata={uploadChunkMetadata}
              downloadChunkMetadata={downloadChunkMetadata}
              updateSettings={noopUpdateSettings}
              isExpanded={true}
              validationErrors={[]}
            />
          }
          afterContent={
            <NetworkingSettings
              {...compareAfterBaseProps}
              uploadChunkMetadata={uploadChunkMetadata}
              downloadChunkMetadata={downloadChunkMetadata}
              updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.NETWORKING, validateSetting)}
              isExpanded={true}
              validationErrors={networkingProps.validationErrors}
            />
          }
        />
      ) : (
        <NetworkingSettings
          {...baseSettingProps}
          uploadChunkMetadata={uploadChunkMetadata}
          downloadChunkMetadata={downloadChunkMetadata}
          updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.NETWORKING, validateSetting)}
          {...networkingProps}
        />
      )}
      <RunAfterSettings
        {...baseSettingProps}
        updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.RUNAFTER, validateSetting)}
        {...runAfterProps}
      />
      {changedCompareSections.has(SettingSectionName.SECURITY) && compareBeforeBaseProps ? (
        <CompareSettingsDiffSection
          title={sectionTitles[SettingSectionName.SECURITY]}
          sectionName={SettingSectionName.SECURITY}
          expanded={securityProps.isExpanded}
          onHeaderClick={expandSettingSection}
          onRevert={isCompareEditable && !effectiveReadOnly ? () => handleRevertSettingSection(SettingSectionName.SECURITY) : undefined}
          beforeContent={
            <SecuritySettings {...compareBeforeBaseProps} updateSettings={noopUpdateSettings} isExpanded={true} validationErrors={[]} />
          }
          afterContent={
            <SecuritySettings
              {...compareAfterBaseProps}
              updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.SECURITY, validateSetting)}
              isExpanded={true}
              validationErrors={securityProps.validationErrors}
            />
          }
        />
      ) : (
        <SecuritySettings
          {...baseSettingProps}
          updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.SECURITY, validateSetting)}
          {...securityProps}
        />
      )}
      {changedCompareSections.has(SettingSectionName.TRACKING) && compareBeforeBaseProps ? (
        <CompareSettingsDiffSection
          title={sectionTitles[SettingSectionName.TRACKING]}
          sectionName={SettingSectionName.TRACKING}
          expanded={trackingProps.isExpanded}
          onHeaderClick={expandSettingSection}
          onRevert={isCompareEditable && !effectiveReadOnly ? () => handleRevertSettingSection(SettingSectionName.TRACKING) : undefined}
          beforeContent={
            <TrackingSettings {...compareBeforeBaseProps} updateSettings={noopUpdateSettings} isExpanded={true} validationErrors={[]} />
          }
          afterContent={
            <TrackingSettings
              {...compareAfterBaseProps}
              updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.TRACKING, validateSetting)}
              isExpanded={true}
              validationErrors={trackingProps.validationErrors}
            />
          }
        />
      ) : (
        <TrackingSettings
          {...baseSettingProps}
          updateSettings={(settings, validateSetting) => handleUpdateSettings(settings, SettingSectionName.TRACKING, validateSetting)}
          {...trackingProps}
        />
      )}
      {nodeSettings.hostSettings && Object.keys(nodeSettings.hostSettings).length > 0 && (
        <HostSettings
          nodeId={selectedNode}
          expanded={expandedSections.includes(SettingSectionName.HOSTSETTINGS)}
          hostSettings={nodeSettings.hostSettings}
          onHeaderClick={(sectionName) => dispatch(setExpandedSections(sectionName))}
        />
      )}
    </div>
  );
};

function DataHandlingSettings({
  nodeId,
  readOnly,
  isExpanded,
  showHeading,
  showSeparator,
  nodeSettings,
  updateSettings,
  expandSettingSection,
}: SettingSectionProps): JSX.Element {
  const { disableAutomaticDecompression, requestSchemaValidation } = nodeSettings;

  const onAutomaticDecompressionChange = (checked: boolean): void => {
    updateSettings({
      disableAutomaticDecompression: {
        isSupported: !!disableAutomaticDecompression?.isSupported,
        value: checked,
      },
    });
  };
  const onSchemaValidationChange = (checked: boolean): void => {
    updateSettings({
      requestSchemaValidation: {
        isSupported: !!requestSchemaValidation?.isSupported,
        value: checked,
      },
    });
  };

  return (
    <>
      {requestSchemaValidation?.isSupported || disableAutomaticDecompression?.isSupported ? (
        <DataHandling
          nodeId={nodeId}
          readOnly={readOnly}
          expanded={isExpanded}
          showHeading={showHeading}
          showSeparator={showSeparator}
          requestSchemaValidation={requestSchemaValidation}
          disableAutomaticDecompression={disableAutomaticDecompression}
          onHeaderClick={expandSettingSection}
          onAutomaticDecompressionChange={onAutomaticDecompressionChange}
          onSchemaValidationChange={onSchemaValidationChange}
        />
      ) : null}
    </>
  );
}

function GeneralSettings({
  nodeId,
  readOnly,
  nodeSettings,
  isExpanded,
  showHeading,
  showSeparator,
  validationErrors,
  dispatch,
  updateSettings,
}: SettingSectionProps): JSX.Element | null {
  const isTrigger = useSelector((state: RootState) => isTriggerNode(nodeId, state.workflow.nodesMetadata));
  const maximumWaitingRunsMetadata = useHostOptions().maxWaitingRuns;
  const operationInfo = useOperationInfo(nodeId) ?? ({} as any);
  const nodeInputs = useRawInputParameters(nodeId) ?? ({} as any);

  const { timeout, splitOn, splitOnConfiguration, concurrency, conditionExpressions, invokerConnection, count, shouldFailOperation } =
    useSelector((state: RootState) => getRecordEntry(state.operations.settings, nodeId) ?? {});

  const onConcurrencyToggle = (checked: boolean): void => {
    const value = checked ? (concurrency?.value?.runs ?? constants.CONCURRENCY_ACTION_SLIDER_LIMITS.DEFAULT) : undefined;
    updateSettings({
      concurrency: {
        isSupported: !!concurrency?.isSupported,
        value: { runs: value, enabled: checked },
      },
    });
  };

  const onShouldFailOperationToggle = (checked: boolean): void => {
    updateSettings({
      shouldFailOperation: {
        isSupported: !!shouldFailOperation?.isSupported,
        value: checked,
      },
    });
  };

  const onConcurrencyRunValueChange = (value: number): void => {
    updateSettings({
      concurrency: {
        isSupported: !!concurrency?.isSupported,
        value: { enabled: true, runs: value, maximumWaitingRuns: concurrency?.value?.maximumWaitingRuns },
      },
    });
  };

  const onConcurrencyMaxWaitRunChange = (value: number): void => {
    updateSettings({
      concurrency: {
        isSupported: !!concurrency?.isSupported,
        value: { enabled: true, runs: concurrency?.value?.runs, maximumWaitingRuns: value },
      },
    });
  };

  const onSplitOnToggle = (checked: boolean): void => {
    const splitOnSetting = {
      isSupported: !!splitOn?.isSupported,
      value: {
        enabled: checked,
        value: splitOn?.value?.value ?? undefined,
      },
    };

    updateSettings({ splitOn: splitOnSetting });
    updateOutputsAndTokens(nodeId, operationInfo, dispatch, isTrigger, nodeInputs, { ...nodeSettings, splitOn: splitOnSetting });
  };

  const onTimeoutValueChange = (newVal: string): void => {
    updateSettings({
      timeout: {
        isSupported: !!timeout?.isSupported,
        value: newVal,
      },
    });
  };

  const onCountValueChange = (value: number): void => {
    updateSettings({
      count: {
        isSupported: !!count?.isSupported,
        value: value,
      },
    });
  };

  const onTriggerConditionsChange = (newExpressions: string[]): void => {
    updateSettings(
      {
        conditionExpressions: {
          isSupported: !!conditionExpressions?.isSupported,
          value: newExpressions,
        },
      },
      true
    );
  };

  const onClientTrackingIdChange = (newVal: string): void => {
    updateSettings({
      splitOnConfiguration: {
        correlation: { clientTrackingId: newVal },
      },
    });
  };

  const onSplitOnSelectionChanged = (selectedOption: IDropdownOption): void => {
    const splitOnSetting = {
      isSupported: !!splitOn?.isSupported,
      value: {
        enabled: splitOn?.value?.enabled ?? true,
        value: selectedOption.key.toString(),
      },
    };

    updateSettings({ splitOn: splitOnSetting });
    updateOutputsAndTokens(nodeId, operationInfo, dispatch, isTrigger, nodeInputs, { ...nodeSettings, splitOn: splitOnSetting });
  };

  const onInvokerConnectionToggle = (checked: boolean): void => {
    dispatch(
      updateNodeSettings({
        id: nodeId,
        settings: {
          invokerConnection: {
            isSupported: !!invokerConnection?.isSupported,
            value: { value: invokerConnection?.value?.value, enabled: checked },
          },
        },
      })
    );
  };

  if (
    splitOn?.isSupported ||
    timeout?.isSupported ||
    concurrency?.isSupported ||
    conditionExpressions?.isSupported ||
    invokerConnection?.isSupported ||
    count?.isSupported
  ) {
    return (
      <General
        nodeId={nodeId}
        readOnly={readOnly}
        expanded={isExpanded}
        showHeading={showHeading}
        showSeparator={showSeparator}
        validationErrors={validationErrors}
        splitOn={splitOn}
        count={count}
        timeout={timeout}
        concurrency={concurrency}
        shouldFailOperation={shouldFailOperation}
        invokerConnection={invokerConnection}
        conditionExpressions={conditionExpressions}
        splitOnConfiguration={splitOnConfiguration}
        onHeaderClick={(sectionName) => dispatch(setExpandedSections(sectionName))}
        onConcurrencyToggle={onConcurrencyToggle}
        onShouldFailOperationToggle={onShouldFailOperationToggle}
        onConcurrencyRunValueChange={onConcurrencyRunValueChange}
        onConcurrencyMaxWaitRunChange={onConcurrencyMaxWaitRunChange}
        onInvokerConnectionToggle={onInvokerConnectionToggle}
        onSplitOnToggle={onSplitOnToggle}
        onSplitOnSelectionChanged={onSplitOnSelectionChanged}
        onTimeoutValueChange={onTimeoutValueChange}
        onCountValueChange={onCountValueChange}
        onTriggerConditionsChange={onTriggerConditionsChange}
        onClientTrackingIdChange={onClientTrackingIdChange}
        maximumWaitingRunsMetadata={maximumWaitingRunsMetadata ?? constants.MAXIMUM_WAITING_RUNS.DEFAULT}
      />
    );
  }
  return null;
}

function NetworkingSettings({
  nodeId,
  readOnly,
  nodeSettings,
  isExpanded,
  showHeading,
  showSeparator,
  validationErrors,
  updateSettings,
  dispatch,
  uploadChunkMetadata,
  downloadChunkMetadata,
}: SettingSectionProps & {
  uploadChunkMetadata: UploadChunkMetadata | undefined;
  downloadChunkMetadata: DownloadChunkMetadata | undefined;
}): JSX.Element | null {
  const {
    asynchronous,
    disableAsyncPattern,
    suppressWorkflowHeaders,
    suppressWorkflowHeadersOnResponse,
    requestOptions,
    retryPolicy,
    uploadChunk,
    paging,
    downloadChunkSize,
  } = nodeSettings;

  const { hideContentTransferSettings } = useHostOptions();

  const onAsyncPatternToggle = (checked: boolean): void => {
    updateSettings({
      disableAsyncPattern: {
        isSupported: !!disableAsyncPattern?.isSupported,
        value: checked,
      },
    });
  };

  const onAsyncResponseToggle = (checked: boolean): void => {
    updateSettings({
      asynchronous: {
        isSupported: !!asynchronous?.isSupported,
        value: checked,
      },
    });
  };

  const onRequestOptionsChange = (newVal: string): void => {
    updateSettings(
      {
        requestOptions: {
          isSupported: !!requestOptions?.isSupported,
          value: { timeout: newVal },
        },
      },
      true
    );
  };

  const onSuppressHeadersToggle = (checked: boolean): void => {
    updateSettings({
      suppressWorkflowHeaders: {
        isSupported: !!suppressWorkflowHeaders?.isSupported,
        value: checked,
      },
    });
  };

  const onPaginationToggle = (checked: boolean): void => {
    updateSettings(
      {
        paging: {
          isSupported: !!paging?.isSupported,
          value: { ...paging?.value, enabled: checked },
        },
      },
      true
    );
  };

  const onPaginationValueChange = (newVal: string): void => {
    updateSettings(
      {
        paging: {
          isSupported: !!paging?.isSupported,
          value: {
            enabled: !!paging?.value?.enabled,
            value: Number(newVal),
          },
        },
      },
      true
    );
  };

  const onHeadersOnResponseToggle = (checked: boolean): void => {
    updateSettings({
      suppressWorkflowHeadersOnResponse: {
        isSupported: !!suppressWorkflowHeadersOnResponse?.isSupported,
        value: checked,
      },
    });
  };

  const onContentTransferToggle = (checked: boolean): void => {
    updateSettings({
      uploadChunk: {
        isSupported: !!uploadChunk?.isSupported,
        value: checked ? { ...uploadChunk?.value, transferMode: constants.SETTINGS.TRANSFER_MODE.CHUNKED } : undefined,
      },
    });
  };

  const onUploadChunkSizeChange = (newVal: string): void => {
    updateSettings(
      {
        uploadChunk: {
          isSupported: !!uploadChunk?.isSupported,
          value: {
            ...(uploadChunk?.value as any),
            ...{ uploadChunkSize: newVal === '' ? undefined : Number.parseInt(newVal, 10) },
          },
        },
      },
      true
    );
  };

  const onDownloadChunkSizeChange = (newVal: string): void => {
    updateSettings(
      {
        downloadChunkSize: {
          isSupported: !!downloadChunkSize?.isSupported,
          value: newVal === '' ? undefined : Number.parseInt(newVal, 10),
        },
      },
      true
    );
  };

  const onRetryPolicyChange = (selectedOption: IDropdownOption): void => {
    updateSettings(
      {
        retryPolicy: {
          isSupported: !!retryPolicy?.isSupported,
          value: {
            type: selectedOption.key.toString(),
            count: retryPolicy?.value?.count,
            interval: retryPolicy?.value?.interval,
          },
        },
      },
      true
    );
  };

  const onRetryCountChange = (newVal: string): void => {
    updateSettings(
      {
        retryPolicy: {
          isSupported: !!retryPolicy?.isSupported,
          value: {
            ...(retryPolicy?.value as any),
            count: Number.isNaN(Number(newVal)) ? newVal : Number(newVal),
          },
        },
      },
      true
    );
  };

  const onRetryIntervalChange = (newVal: string): void => {
    updateSettings(
      {
        retryPolicy: {
          isSupported: !!retryPolicy?.isSupported,
          value: {
            ...(retryPolicy?.value as any),
            interval: newVal,
          },
        },
      },
      true
    );
  };

  const onRetryMinIntervalChange = (newVal: string): void => {
    updateSettings(
      {
        retryPolicy: {
          isSupported: !!retryPolicy?.isSupported,
          value: {
            ...(retryPolicy?.value as any),
            minimumInterval: newVal,
          },
        },
      },
      true
    );
  };

  const onRetryMaxIntervalChange = (newVal: string): void => {
    updateSettings(
      {
        retryPolicy: {
          isSupported: !!retryPolicy?.isSupported,
          value: {
            ...(retryPolicy?.value as any),
            maximumInterval: newVal,
          },
        },
      },
      true
    );
  };

  const onRetryHttpStatusCodesChange = (selectedCodes: number[]): void => {
    updateSettings(
      {
        retryPolicy: {
          isSupported: !!retryPolicy?.isSupported,
          value: {
            ...(retryPolicy?.value as any),
            httpStatusCodes: selectedCodes.length > 0 ? selectedCodes : undefined,
          },
        },
      },
      true
    );
  };

  if (
    retryPolicy?.isSupported ||
    suppressWorkflowHeaders?.isSupported ||
    suppressWorkflowHeadersOnResponse?.isSupported ||
    paging?.isSupported ||
    uploadChunk?.isSupported ||
    downloadChunkSize?.isSupported ||
    asynchronous?.isSupported ||
    disableAsyncPattern?.isSupported ||
    requestOptions?.isSupported
  ) {
    return (
      <Networking
        nodeId={nodeId}
        readOnly={readOnly}
        expanded={isExpanded}
        showHeading={showHeading}
        showSeparator={showSeparator}
        validationErrors={validationErrors}
        suppressWorkflowHeaders={suppressWorkflowHeaders}
        suppressWorkflowHeadersOnResponse={suppressWorkflowHeadersOnResponse}
        paging={paging}
        asynchronous={asynchronous}
        requestOptions={requestOptions}
        disableAsyncPattern={disableAsyncPattern}
        chunkedTransferMode={equals(uploadChunk?.value?.transferMode, constants.SETTINGS.TRANSFER_MODE.CHUNKED)}
        uploadChunkMetadata={uploadChunkMetadata}
        downloadChunkMetadata={downloadChunkMetadata}
        retryPolicy={retryPolicy}
        uploadChunk={uploadChunk}
        downloadChunkSize={downloadChunkSize}
        hideContentTransferSettings={hideContentTransferSettings}
        onHeaderClick={(sectionName) => dispatch(setExpandedSections(sectionName))}
        onAsyncPatternToggle={onAsyncPatternToggle}
        onAsyncResponseToggle={onAsyncResponseToggle}
        onContentTransferToggle={onContentTransferToggle}
        onUploadChunkSizeChange={onUploadChunkSizeChange}
        onDownloadChunkSizeChange={onDownloadChunkSizeChange}
        onPaginationToggle={onPaginationToggle}
        onPaginationValueChange={onPaginationValueChange}
        onRequestOptionsChange={onRequestOptionsChange}
        onHeadersOnResponseToggle={onHeadersOnResponseToggle}
        onSuppressHeadersToggle={onSuppressHeadersToggle}
        onRetryPolicyChange={onRetryPolicyChange}
        onRetryCountChange={onRetryCountChange}
        onRetryIntervalChange={onRetryIntervalChange}
        onRetryMinIntervalChange={onRetryMinIntervalChange}
        onRetryMaxIntervalChange={onRetryMaxIntervalChange}
        onRetryHttpStatusCodesChange={onRetryHttpStatusCodesChange}
      />
    );
  }
  return null;
}

function RunAfterSettings({
  nodeId,
  readOnly,
  isExpanded,
  validationErrors,
  expandSettingSection,
}: SettingSectionProps): JSX.Element | null {
  // Don't show run after for the root trigger
  const rootTriggerId = useRootTriggerId();
  if (nodeId === rootTriggerId) {
    return null;
  }

  return (
    <RunAfter
      nodeId={nodeId}
      readOnly={readOnly}
      expanded={isExpanded}
      validationErrors={validationErrors}
      onHeaderClick={expandSettingSection}
    />
  );
}

function SecuritySettings({
  nodeId,
  readOnly,
  nodeSettings,
  isExpanded,
  showHeading,
  showSeparator,
  dispatch,
  updateSettings,
}: SettingSectionProps): JSX.Element | null {
  const { secureInputs, secureOutputs, secureErrorResponse } = nodeSettings;
  const operationInfo = useOperationInfo(nodeId);
  const onSecureInputsChange = (checked: boolean): void => {
    updateSettings({ secureInputs: { isSupported: !!secureInputs?.isSupported, value: checked } });
    if (isSecureOutputsLinkedToInputs(operationInfo?.type)) {
      dispatch(updateTokenSecureStatus({ id: nodeId, isSecure: checked }));
    }
  };

  const onSecureOutputsChange = (checked: boolean): void => {
    updateSettings({ secureOutputs: { isSupported: !!secureOutputs?.isSupported, value: checked } });
    dispatch(updateTokenSecureStatus({ id: nodeId, isSecure: checked }));
  };

  const onSecureErrorResponseChange = (checked: boolean): void => {
    updateSettings({ secureErrorResponse: { isSupported: !!secureErrorResponse?.isSupported, value: checked } });
  };

  return secureInputs?.isSupported || secureOutputs?.isSupported || secureErrorResponse?.isSupported ? (
    <Security
      nodeId={nodeId}
      readOnly={readOnly}
      expanded={isExpanded}
      showHeading={showHeading}
      showSeparator={showSeparator}
      secureInputs={secureInputs}
      secureOutputs={secureOutputs}
      secureErrorResponse={secureErrorResponse}
      onHeaderClick={(sectionName) => dispatch(setExpandedSections(sectionName))}
      onSecureInputsChange={onSecureInputsChange}
      onSecureOutputsChange={onSecureOutputsChange}
      onSecureErrorResponseChange={onSecureErrorResponseChange}
    />
  ) : null;
}

function TrackingSettings({
  nodeId,
  readOnly,
  nodeSettings,
  isExpanded,
  showHeading,
  showSeparator,
  dispatch,
  updateSettings,
}: SettingSectionProps): JSX.Element | null {
  const { trackedProperties, correlation } = nodeSettings;

  const onClientTrackingIdChange = (newValue: string): void => {
    updateSettings({
      correlation: {
        isSupported: !!correlation?.isSupported,
        value: {
          clientTrackingId: newValue,
        },
      },
    });
  };

  const onTrackedPropertiesDictionaryValueChanged = (newValue: Record<string, string>): void => {
    let trackedPropertiesInput: Record<string, any> | undefined = {}; // tslint:disable-line: no-any
    if (isObject(newValue) && Object.keys(newValue).length > 0 && Object.keys(newValue).some((key) => newValue[key] !== undefined)) {
      trackedPropertiesInput = {};
      for (const key of Object.keys(newValue)) {
        let propertyValue: any; // tslint:disable-line: no-any
        try {
          propertyValue = JSON.parse(newValue[key]);
        } catch {
          propertyValue = newValue[key];
        }

        trackedPropertiesInput[key] = propertyValue;
      }
    }
    // if tracked properties is empty, set it to undefined
    if (Object.keys(trackedPropertiesInput).length === 0) {
      trackedPropertiesInput = undefined;
    }
    updateSettings({
      trackedProperties: {
        isSupported: !!trackedProperties?.isSupported,
        value: trackedPropertiesInput,
      },
    });
  };

  const onTrackedPropertiesStringValueChange = (newValue: string): void => {
    let trackedPropertiesInput: any = ''; // tslint:disable-line: no-any
    if (newValue) {
      try {
        trackedPropertiesInput = JSON.parse(newValue);
      } catch {
        trackedPropertiesInput = newValue;
      }
    }

    if (trackedPropertiesInput === '') {
      trackedPropertiesInput = undefined;
    }
    updateSettings({
      trackedProperties: {
        isSupported: !!trackedProperties?.isSupported,
        value: trackedPropertiesInput,
      },
    });
  };

  if (trackedProperties?.isSupported || correlation?.isSupported) {
    return (
      <Tracking
        nodeId={nodeId}
        readOnly={readOnly}
        expanded={isExpanded}
        showHeading={showHeading}
        showSeparator={showSeparator}
        trackedProperties={trackedProperties}
        correlation={correlation}
        onHeaderClick={(sectionName) => dispatch(setExpandedSections(sectionName))}
        onClientTrackingIdChange={onClientTrackingIdChange}
        onTrackedPropertiesDictionaryValueChanged={onTrackedPropertiesDictionaryValueChanged}
        onTrackedPropertiesStringValueChange={onTrackedPropertiesStringValueChange}
      />
    );
  }
  return null;
}
