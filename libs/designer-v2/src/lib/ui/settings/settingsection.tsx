import type { HeaderClickHandler, SettingSectionName } from '.';
import { useReadOnly } from '../../core/state/designerOptions/designerOptionsSelectors';
import { updateParameterConditionalVisibility } from '../../core/state/operation/operationMetadataSlice';
import { useOperationPanelSelectedNodeId } from '../../core/state/panel/panelSelectors';
import type { RunAfterProps } from './sections/runafterconfiguration';
import { RunAfter } from './sections/runafterconfiguration';
import { CustomizableMessageBar } from './validation/errorbar';
import type { ValidationError } from './validation/validation';
import { ValidationErrorType } from './validation/validation';
import { Badge, Button, Divider, type MessageBarIntent, mergeClasses, Tooltip } from '@fluentui/react-components';
import {
  ArrowUndo16Regular,
  bundleIcon,
  ChevronDown24Filled,
  ChevronDown24Regular,
  ChevronRight24Filled,
  ChevronRight24Regular,
  Dismiss24Filled,
  Dismiss24Regular,
} from '@fluentui/react-icons';
import {
  MultiSelectSetting,
  MultiAddExpressionEditor,
  ExpressionsEditor,
  Expressions,
  Expression,
  InfoDot,
  Label,
  ReactiveToggle,
  CustomValueSlider,
  SettingTextField,
  SettingToggle,
  SettingDictionary,
  SettingTokenField,
  SettingDropdown,
  SearchableDropdownWithAddAll,
  SettingTagPicker,
} from '@microsoft/designer-ui';
import type {
  MultiSelectSettingProps,
  MultiAddExpressionEditorProps,
  ExpressionsEditorProps,
  ExpressionsProps,
  ExpressionProps,
  ReactiveToggleProps,
  CustomValueSliderProps,
  SettingTextFieldProps,
  SettingTokenTextFieldProps,
  SettingToggleProps,
  SettingDictionaryProps,
  SettingDropdownProps,
  ChangeState,
  SearchableDropdownOption,
  SettingTagPickerProps,
} from '@microsoft/designer-ui';
import { guid } from '@microsoft/logic-apps-shared';
import { type AppDispatch, type RootState, storeStateToUndoRedoHistory, useOperationInfo } from '../../core';
import { useCompareLabels, useIsCompareView } from '../../core/state/compare';
import type { CompareStatus } from '../../core/utils/compare';
import { CompareStatusIcon } from '../CustomNodes/components/card/cardCompareStatusBadge';
import { useSettingSectionCompareStyles } from './settingsection.styles';
import type { FC } from 'react';
import { useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useSelector } from 'react-redux';
import { useActionMetadata } from '../../core/state/workflow/workflowSelectors';
import constants from '../../common/constants';
import { AdvancedSettingsMessage } from './advancedSettingsMessage';
import { updateParameterConditionalVisibilityAndRefreshOutputs } from '../../core/actions/bjsworkflow/initialize';
import { isTriggerNode } from '../../core/utils/graph';

const ClearIcon = bundleIcon(Dismiss24Filled, Dismiss24Regular);
const ChevronDownIcon = bundleIcon(ChevronDown24Filled, ChevronDown24Regular);
const ChevronRightIcon = bundleIcon(ChevronRight24Filled, ChevronRight24Regular);

export type CompareChangeStatus = Exclude<CompareStatus, 'unchanged'>;

export interface CompareSettingDiff {
  status: CompareChangeStatus;
  beforeSettingProp?: any;
  onRevert?: () => void;
}

type SettingBase = {
  visible?: boolean;
  nodeTitle?: string;
  compareDiff?: CompareSettingDiff;
};

export type Settings = SettingBase &
  (
    | {
        settingType: 'MultiSelectSetting';
        settingProp: MultiSelectSettingProps;
      }
    | {
        settingType: 'MultiAddExpressionEditor';
        settingProp: MultiAddExpressionEditorProps;
      }
    | {
        settingType: 'ExpressionsEditor';
        settingProp: ExpressionsEditorProps;
      }
    | {
        settingType: 'Expressions';
        settingProp: ExpressionsProps;
      }
    | {
        settingType: 'Expression';
        settingProp: ExpressionProps;
      }
    | {
        settingType: 'ReactiveToggle';
        settingProp: ReactiveToggleProps;
      }
    | {
        settingType: 'CustomValueSlider';
        settingProp: CustomValueSliderProps;
      }
    | {
        settingType: 'SettingTextField';
        settingProp: SettingTextFieldProps;
      }
    | {
        settingType: 'SettingToggle';
        settingProp: SettingToggleProps;
      }
    | {
        settingType: 'SettingDictionary';
        settingProp: SettingDictionaryProps;
      }
    | {
        settingType: 'SettingTokenField';
        settingProp: SettingTokenTextFieldProps;
      }
    | {
        settingType: 'RunAfter';
        settingProp: RunAfterProps;
      }
    | {
        settingType: 'SettingDropdown';
        settingProp: SettingDropdownProps;
      }
    | {
        settingType: 'SettingTagPicker';
        settingProp: SettingTagPickerProps;
      }
  );

type WarningDismissHandler = (key?: string, message?: string) => void;
export interface SettingsSectionProps {
  nodeId?: string;
  id?: string;
  title?: string;
  sectionName?: string;
  showHeading?: boolean;
  showSeparator?: boolean;
  expanded?: boolean;
  settings: Settings[];
  isReadOnly?: boolean;
  compareStatus?: CompareChangeStatus;
  onCompareRevert?: () => void;
  onHeaderClick?: HeaderClickHandler;
  validationErrors?: ValidationError[];
  onDismiss?: WarningDismissHandler;
}

export const CompareDiffIndicator: FC<{
  status: CompareChangeStatus;
  className?: string;
  onRevert?: () => void;
  revertTestId?: string;
}> = ({ status, className, onRevert, revertTestId }) => {
  const intl = useIntl();
  const styles = useSettingSectionCompareStyles();

  const label =
    status === 'added'
      ? intl.formatMessage({
          defaultMessage: 'Added',
          id: 'fTK6D0',
          description: 'Indicator badge for an added parameter or setting in compare view',
        })
      : status === 'removed'
        ? intl.formatMessage({
            defaultMessage: 'Removed',
            id: 'HJiIkW',
            description: 'Indicator badge for a removed parameter or setting in compare view',
          })
        : intl.formatMessage({
            defaultMessage: 'Modified',
            id: 'wcDyF8',
            description: 'Indicator badge for a modified parameter or setting in compare view',
          });

  const revertLabel = intl.formatMessage({
    defaultMessage: 'Revert',
    id: 'VdvdtD',
    description: 'Button label to revert an added, modified, or removed property back to baseline in compare view',
  });

  const statusClass =
    status === 'added' ? styles.indicatorAdded : status === 'removed' ? styles.indicatorRemoved : styles.indicatorModified;

  const badge = (
    <span
      className={mergeClasses(styles.compareIndicator, statusClass, !onRevert && className)}
      data-testid={`compare-diff-indicator-${status}`}
    >
      <CompareStatusIcon status={status} size={11} />
      <span>{label}</span>
    </span>
  );

  if (!onRevert) {
    return badge;
  }

  return (
    <span className={mergeClasses(styles.compareIndicatorGroup, className)}>
      {badge}
      <Tooltip content={revertLabel} relationship="description">
        <Button
          appearance="subtle"
          size="small"
          icon={<ArrowUndo16Regular fontSize={12} />}
          className={styles.revertButton}
          aria-label={revertLabel}
          data-testid={revertTestId ?? `compare-revert-${status}`}
          onClick={(e) => {
            e.stopPropagation();
            onRevert();
          }}
        >
          {revertLabel}
        </Button>
      </Tooltip>
    </span>
  );
};

export const SettingsSection: FC<SettingsSectionProps> = ({
  id,
  nodeId,
  title = 'Settings',
  sectionName,
  showHeading = true,
  showSeparator = true,
  expanded,
  isReadOnly,
  compareStatus,
  onCompareRevert,
  settings,
  onHeaderClick,
  validationErrors,
  onDismiss,
}) => {
  const selectedNodeId = useOperationPanelSelectedNodeId();
  const settingNodeId = nodeId ?? selectedNodeId;
  const compareStyles = useSettingSectionCompareStyles();

  const intl = useIntl();
  const expandedLabel = intl.formatMessage({
    defaultMessage: 'Expanded',
    id: 'r4zp7m',
    description: 'A label to represent setting section being expanded',
  });
  const collapsedLabel = intl.formatMessage({
    defaultMessage: 'Collapsed',
    id: 'PDMP/Z',
    description: 'A label to represent setting section being collapsed',
  });
  const expandAriaLabel = intl.formatMessage({
    defaultMessage: 'Select to collapse',
    id: 'BJXKTR',
    description: 'An accessible label for button to collapse setting section',
  });
  const collapseAriaLabel = intl.formatMessage({
    defaultMessage: 'Select to expand',
    id: 'Os4sgu',
    description: 'An accessible label for button to expand setting section',
  });
  const internalSettings = (
    <>
      {expanded
        ? (validationErrors ?? []).map(({ key: errorKey, errorType, message }, i) => (
            <CustomizableMessageBar
              key={i}
              type={matchErrorTypeToMessageBar(errorType)}
              message={message}
              onWarningDismiss={onDismiss ? () => onDismiss?.(errorKey) : undefined}
            />
          ))
        : null}
      {expanded || !showHeading ? <Setting id={id} isReadOnly={isReadOnly} nodeId={settingNodeId} settings={settings} /> : null}
      {expanded && showSeparator ? <Divider className="msla-setting-section-divider" /> : null}
    </>
  );
  if (!showHeading) {
    return internalSettings;
  }
  const handleSectionClick = (sectionName?: SettingSectionName): void => {
    if (onHeaderClick && sectionName) {
      onHeaderClick(sectionName);
    }
  };

  return (
    <div className="msla-setting-section">
      <div className="msla-setting-section-content">
        {compareStatus && onCompareRevert ? (
          <div className={compareStyles.sectionHeaderRow}>
            <Button
              className="msla-setting-section-header"
              onClick={() => handleSectionClick(sectionName as SettingSectionName | undefined)}
              icon={expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
              appearance={'subtle'}
              aria-label={`${expanded ? expandedLabel : collapsedLabel} ${title}, ${expanded ? expandAriaLabel : collapseAriaLabel}`}
            >
              {title}
              {(validationErrors?.length ?? 0) > 0 && <Badge className="error-dot" size="extra-small" color="danger" />}
            </Button>
            <CompareDiffIndicator
              status={compareStatus}
              onRevert={onCompareRevert}
              revertTestId={sectionName ? `compare-revert-section-${sectionName}` : undefined}
            />
          </div>
        ) : (
          <Button
            className="msla-setting-section-header"
            onClick={() => handleSectionClick(sectionName as SettingSectionName | undefined)}
            icon={expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
            appearance={'subtle'}
            aria-label={`${expanded ? expandedLabel : collapsedLabel} ${title}, ${expanded ? expandAriaLabel : collapseAriaLabel}`}
          >
            {title}
            {compareStatus ? <CompareDiffIndicator status={compareStatus} className={compareStyles.sectionHeaderBadge} /> : null}
            {(validationErrors?.length ?? 0) > 0 && <Badge className="error-dot" size="extra-small" color="danger" />}
          </Button>
        )}
        {internalSettings}
      </div>
    </div>
  );
};

const Setting = ({
  id,
  nodeId,
  settings,
  isReadOnly,
}: { id?: string; nodeId: string; settings: Settings[]; isReadOnly?: boolean }): JSX.Element => {
  const intl = useIntl();
  const dispatch = useDispatch<AppDispatch>();
  const readOnly = useReadOnly();
  const isCompareView = useIsCompareView();
  const { beforeLabel, afterLabel } = useCompareLabels();
  const compareStyles = useSettingSectionCompareStyles();
  const [hideErrorMessage, setHideErrorMessage] = useState<boolean[]>(new Array(settings.length).fill(false));
  const node = useActionMetadata(nodeId);
  const normalizedType = node?.type.toLowerCase();
  const isAgent = normalizedType === constants.NODE.TYPE.AGENT;

  const operationInfo = useOperationInfo(nodeId);
  const isTrigger = useSelector((state: RootState) => isTriggerNode(nodeId, state.workflow.nodesMetadata));

  const updateHideErrorMessage = (index: number, b: boolean) => {
    setHideErrorMessage([...hideErrorMessage.slice(0, index), b, ...hideErrorMessage.slice(index + 1)]);
  };

  const allConditionalSettings = useMemo(
    () => settings.filter((setting) => (setting.settingProp as any).conditionalVisibility !== undefined),
    [settings]
  );

  const conditionallyInvisibleSettings = useMemo(
    () => settings.filter((setting) => (setting.settingProp as any).conditionalVisibility === false),
    [settings]
  );

  const addNewParamText = intl.formatMessage(
    {
      defaultMessage: 'Showing {countShowing} of {countTotal}',
      id: 'jTHUFb',
      description: 'Placeholder text for the number of advanced parameters showing',
    },
    {
      countShowing: allConditionalSettings.length - conditionallyInvisibleSettings.length,
      countTotal: allConditionalSettings.length,
    }
  );

  const addAllButtonText = intl.formatMessage({
    defaultMessage: 'Show all',
    id: 'yRDuqj',
    description: 'Button text to add all advanced parameters',
  });
  const removeAllButtonText = intl.formatMessage({
    defaultMessage: 'Clear all',
    id: 'bt2CaQ',
    description: 'Button text to clear all advanced parameters',
  });
  const addAllButtonTooltip = intl.formatMessage({
    defaultMessage: 'Show all advanced parameters',
    id: '63fQWE',
    description: 'Button tooltip to add all advanced parameters',
  });
  const removeAllButtonTooltip = intl.formatMessage({
    defaultMessage: 'Remove and clear all advanced parameters and their values',
    id: 'AhvQ7r',
    description: 'Button tooltip to remove all advanced parameters',
  });
  const advancedParametersLabel = intl.formatMessage({
    defaultMessage: 'Advanced parameters',
    id: 'XFzzaw',
    description: 'The label for advanced parameters',
  });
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

  const renderSettingControl = (settingType: Settings['settingType'], prop: any, i: number): JSX.Element | null => {
    switch (settingType) {
      case 'MultiSelectSetting':
        return <MultiSelectSetting {...prop} />;
      case 'MultiAddExpressionEditor':
        return <MultiAddExpressionEditor {...prop} />;
      case 'ExpressionsEditor':
        return <ExpressionsEditor {...prop} />;
      case 'Expressions':
        return <Expressions {...prop} />;
      case 'Expression':
        return <Expression {...prop} />;
      case 'ReactiveToggle':
        return <ReactiveToggle {...prop} />;
      case 'CustomValueSlider':
        return <CustomValueSlider {...prop} />;
      case 'SettingTextField':
        return <SettingTextField {...prop} />;
      case 'SettingToggle':
        return <SettingToggle {...prop} />;
      case 'SettingDictionary':
        return <SettingDictionary {...prop} />;
      case 'SettingTokenField':
        return (
          <SettingTokenField
            {...{
              hideValidationErrors: (newState: ChangeState) => {
                updateHideErrorMessage(i, newState.viewModel.hideErrorMessage);
              },
              ...prop,
            }}
          />
        );
      case 'RunAfter':
        return <RunAfter {...prop} />;
      case 'SettingDropdown':
        return <SettingDropdown {...prop} />;
      case 'SettingTagPicker':
        return <SettingTagPicker {...prop} />;
      default:
        return null;
    }
  };

  const renderSetting = (setting: Settings, i: number) => {
    const { settingType, settingProp, visible = true, compareDiff } = setting;
    const { id: parameterId, conditionalVisibility, readOnly, validationErrors, editorViewModel } = settingProp as any;
    if (!readOnly) {
      settingProp.readOnly = isReadOnly;
    }
    const errorMessage = validationErrors?.reduce((acc: string, message: any) => `${acc + message} `, '');

    const getClassName = (): string => (settingType === 'MultiAddExpressionEditor' ? 'msla-setting-section-expression-field' : '');

    const renderSettingContent = (): JSX.Element | null => {
      if (settingType === 'SettingTokenField' && (compareDiff || isCompareView)) {
        const tokenProp = settingProp as SettingTokenTextFieldProps;
        const beforeTokenProp = compareDiff?.beforeSettingProp as SettingTokenTextFieldProps | undefined;
        const displayLabel = tokenProp.label ?? beforeTokenProp?.label;
        const displayHelpText = tokenProp.helpText ?? beforeTokenProp?.helpText;
        const baseId = tokenProp.id ?? beforeTokenProp?.id ?? `param-${i}`;
        const showBefore =
          Boolean(compareDiff) && (compareDiff?.status === 'modified' || compareDiff?.status === 'removed') && Boolean(beforeTokenProp);
        const showAfter = !compareDiff || compareDiff.status === 'modified' || compareDiff.status === 'added';

        return (
          <div
            className={compareDiff ? compareStyles.compareFieldContainer : undefined}
            data-testid={compareDiff ? `compare-setting-field-${compareDiff.status}` : undefined}
          >
            {compareDiff ? (
              <div className={mergeClasses('msla-input-parameter-label', compareStyles.labelRow)}>
                <div className={compareStyles.labelWithHelp}>
                  {displayLabel ? <Label isRequiredField={tokenProp.required} text={displayLabel} /> : null}
                  {displayHelpText ? <InfoDot title={displayLabel} description={displayHelpText} /> : null}
                  <CompareDiffIndicator
                    status={compareDiff.status}
                    onRevert={compareDiff.onRevert}
                    revertTestId={`compare-revert-param-${baseId}`}
                  />
                </div>
              </div>
            ) : null}
            <div className={compareDiff ? compareStyles.compareStack : undefined}>
              {showBefore && beforeTokenProp ? (
                <div
                  key="compare-before"
                  className={mergeClasses(compareStyles.compareValueBlock, compareStyles.compareValueBefore)}
                  data-testid="compare-setting-before"
                >
                  <div className={mergeClasses(compareStyles.compareVersionHeader, compareStyles.compareVersionBefore)}>
                    <span>{beforeVersionLabel}</span>
                  </div>
                  {renderSettingControl(
                    'SettingTokenField',
                    {
                      ...beforeTokenProp,
                      id: `${baseId}-compare-before`,
                      hideLabel: true,
                      readOnly: true,
                    },
                    i
                  )}
                </div>
              ) : null}
              {showAfter ? (
                <div
                  key="compare-after"
                  className={compareDiff ? mergeClasses(compareStyles.compareValueBlock, compareStyles.compareValueAfter) : undefined}
                  data-testid={compareDiff ? 'compare-setting-after' : undefined}
                >
                  {compareDiff ? (
                    <div className={mergeClasses(compareStyles.compareVersionHeader, compareStyles.compareVersionAfter)}>
                      <span>{afterVersionLabel}</span>
                    </div>
                  ) : null}
                  {renderSettingControl(
                    'SettingTokenField',
                    compareDiff
                      ? {
                          ...tokenProp,
                          id: baseId,
                          hideLabel: true,
                          readOnly: Boolean(isReadOnly || tokenProp.readOnly),
                        }
                      : {
                          ...tokenProp,
                          id: baseId,
                        },
                    i
                  )}
                </div>
              ) : null}
            </div>
          </div>
        );
      }

      if (!compareDiff) {
        return renderSettingControl(settingType, settingProp, i);
      }

      const showBefore = (compareDiff.status === 'modified' || compareDiff.status === 'removed') && Boolean(compareDiff.beforeSettingProp);
      const showAfter = compareDiff.status === 'modified' || compareDiff.status === 'added';

      return (
        <div
          className={mergeClasses(compareStyles.compareStack, compareStyles.compareFieldContainer)}
          data-testid={`compare-setting-field-${compareDiff.status}`}
        >
          {showBefore && compareDiff.beforeSettingProp ? (
            <div
              className={mergeClasses(compareStyles.compareValueBlock, compareStyles.compareValueBefore)}
              data-testid="compare-setting-before"
            >
              <div className={mergeClasses(compareStyles.compareVersionHeader, compareStyles.compareVersionBefore)}>
                <span>{beforeVersionLabel}</span>
              </div>
              {renderSettingControl(settingType, { ...compareDiff.beforeSettingProp, readOnly: true }, i)}
            </div>
          ) : null}
          {showAfter ? (
            <div
              className={mergeClasses(compareStyles.compareValueBlock, compareStyles.compareValueAfter)}
              data-testid="compare-setting-after"
            >
              <div className={mergeClasses(compareStyles.compareVersionHeader, compareStyles.compareVersionAfter)}>
                <span>{afterVersionLabel}</span>
              </div>
              {renderSettingControl(settingType, { ...settingProp, readOnly: Boolean(isReadOnly || (settingProp as any).readOnly) }, i)}
            </div>
          ) : null}
        </div>
      );
    };

    const removeParamCallback = () => {
      dispatch(storeStateToUndoRedoHistory({ type: updateParameterConditionalVisibility.type }));
      dispatch(
        updateParameterConditionalVisibilityAndRefreshOutputs({
          nodeId,
          groupId: id ?? '',
          parameterId,
          value: false,
          operationInfo,
          isTrigger,
        })
      );
    };

    const removeParamTooltip = intl.formatMessage(
      {
        defaultMessage: `Remove parameter ''{parameterName}'' and its value`,
        id: 'uxt1xW',
        description:
          'Tooltip for button to remove parameter. Do not remove the double single quotes around the display name, as it is needed to wrap the placeholder text.',
      },
      { parameterName: (settingProp as any).label }
    );

    return visible && conditionalVisibility !== false ? (
      <div key={i} style={{ display: 'flex', gap: '4px' }}>
        <div className={getClassName()} style={{ flex: '1 1 auto', width: '100%' }}>
          {renderSettingContent()}
          {errorMessage && !hideErrorMessage[i] && !editorViewModel?.hideParameterErrors && (
            <span className="msla-input-parameter-error" role="alert">
              {errorMessage}
            </span>
          )}
        </div>
        {!readOnly && !isReadOnly && conditionalVisibility === true ? (
          <Tooltip relationship="label" content={removeParamTooltip}>
            <Button
              appearance="subtle"
              onClick={removeParamCallback}
              icon={<ClearIcon />}
              style={{ marginTop: '30px', color: 'var(--colorBrandForeground1)', height: '32px' }}
            />
          </Tooltip>
        ) : null}
      </div>
    ) : null;
  };

  return (
    <div className={mergeClasses('msla-setting-section-settings', compareStyles.settingsContainer)}>
      {/* Render Required, Important, or Parameters with Values*/}
      {settings?.filter((setting) => (setting.settingProp as any).conditionalVisibility === undefined).map(renderSetting)}
      {/* Render the dropdown list of advanced parameters */}
      {allConditionalSettings.length > 0 && !readOnly && !isReadOnly ? (
        <div style={{ padding: '24px 0px 16px' }}>
          <Divider style={{ padding: '16px 0px' }} />
          <AdvancedSettingsMessage shouldShowMessage={isAgent} />
          <SearchableDropdownWithAddAll
            multiselect={true}
            options={conditionallyInvisibleSettings.map(
              (setting): SearchableDropdownOption => ({
                key: (setting.settingProp as any).id ?? guid(),
                text: (setting.settingProp as any).label ?? '',
              })
            )}
            placeholder={addNewParamText}
            onItemSelectionChanged={(parameterId, value) => {
              dispatch(updateParameterConditionalVisibility({ nodeId, groupId: id ?? '', parameterId, value }));
            }}
            onDismiss={() => dispatch(storeStateToUndoRedoHistory({ type: updateParameterConditionalVisibility.type }))}
            onShowAllClick={() => {
              dispatch(storeStateToUndoRedoHistory({ type: updateParameterConditionalVisibility.type }));
              conditionallyInvisibleSettings.forEach((setting) =>
                dispatch(
                  updateParameterConditionalVisibility({
                    nodeId,
                    groupId: id ?? '',
                    parameterId: (setting.settingProp as any).id,
                    value: true,
                  })
                )
              );
            }}
            onHideAllClick={() => {
              dispatch(storeStateToUndoRedoHistory({ type: updateParameterConditionalVisibility.type }));
              allConditionalSettings.forEach(
                (setting) =>
                  (setting.settingProp as any).conditionalVisibility &&
                  dispatch(
                    updateParameterConditionalVisibility({
                      nodeId,
                      groupId: id ?? '',
                      parameterId: (setting.settingProp as any).id,
                      value: false,
                    })
                  )
              );
            }}
            addAllButtonText={addAllButtonText}
            addAllButtonTooltip={addAllButtonTooltip}
            addAllButtonEnabled={conditionallyInvisibleSettings.length > 0}
            removeAllButtonText={removeAllButtonText}
            removeAllButtonTooltip={removeAllButtonTooltip}
            removeAllButtonEnabled={conditionallyInvisibleSettings.length !== allConditionalSettings.length}
            label={advancedParametersLabel}
          />
        </div>
      ) : null}
      {/* Render all advanced parameters that are conditionally visible */}
      {settings?.filter((setting) => (setting.settingProp as any)?.conditionalVisibility === true).map(renderSetting)}
    </div>
  );
};

const matchErrorTypeToMessageBar = (errorType: ValidationErrorType): MessageBarIntent => {
  switch (errorType) {
    case ValidationErrorType.ERROR:
      return 'error';
    case ValidationErrorType.WARNING:
      return 'warning';
    case ValidationErrorType.INFO:
      return 'info';
    default:
      return 'info';
  }
};
