import type { SectionProps, ToggleHandler } from '..';
import { SettingSectionName } from '..';
import { useOperationInfo } from '../../../core';
import { isSecureOutputsLinkedToInputs } from '../../../core/utils/setting';
import type { SettingsSectionProps } from '../settingsection';
import { SettingsSection } from '../settingsection';
import { getSettingLabel } from '@microsoft/designer-ui';
import { useIntl } from 'react-intl';

export interface SecuritySectionProps extends SectionProps {
  onSecureInputsChange: ToggleHandler;
  onSecureOutputsChange: ToggleHandler;
  onSecureErrorResponseChange: ToggleHandler;
}

export const Security = ({
  nodeId,
  expanded,
  showHeading,
  showSeparator,
  readOnly,
  secureInputs,
  secureOutputs,
  secureErrorResponse,
  onSecureInputsChange,
  onSecureOutputsChange,
  onSecureErrorResponseChange,
  onHeaderClick,
}: SecuritySectionProps): JSX.Element | null => {
  const intl = useIntl();
  const operationInfo = useOperationInfo(nodeId);
  const onText = intl.formatMessage({
    defaultMessage: 'On',
    id: '2tTQ0A',
    description: 'label when setting is on',
  });
  const offText = intl.formatMessage({
    defaultMessage: 'Off',
    id: '1htSs7',
    description: 'label when setting is off',
  });
  const secureInputsTitle = intl.formatMessage({
    defaultMessage: 'Secure inputs',
    id: 'Y9VFj8',
    description: 'title for the secure inputs setting',
  });
  const secureInputsDescription = intl.formatMessage({
    defaultMessage: 'Enabling secure inputs will automatically secure outputs.',
    id: 'jfU6pn',
    description: 'description of the secure inputs setting',
  });
  const secureInputsTooltipText = intl.formatMessage({
    defaultMessage: 'Secure inputs of the operation',
    id: '632t9E',
    description: 'description of the secure inputs setting',
  });
  const secureOutputsTitle = intl.formatMessage({
    defaultMessage: 'Secure outputs',
    id: 'EX0g1d',
    description: 'title for secure outputs setting',
  });
  const secureOutputsTooltipText = intl.formatMessage({
    defaultMessage: 'Secure outputs of the operation and references of output properties',
    id: 'iSiVB0',
    description: 'description of secure outputs setting',
  });
  const secureErrorResponseTitle = intl.formatMessage({
    defaultMessage: 'Secure error responses',
    id: 'LTFBKx',
    description: 'title for secure error responses setting',
  });
  const secureErrorResponseTooltipText = intl.formatMessage({
    defaultMessage: 'Secure error response details for failed requests',
    id: 'BFWp39',
    description: 'description of secure error responses setting',
  });
  const securityTitle = intl.formatMessage({
    defaultMessage: 'Security',
    id: 'ptkf0D',
    description: 'title of security setting section',
  });

  const securitySectionProps: SettingsSectionProps = {
    id: 'security',
    nodeId,
    title: securityTitle,
    sectionName: SettingSectionName.SECURITY,
    isReadOnly: readOnly,
    expanded,
    showHeading,
    showSeparator,
    onHeaderClick,
    settings: [
      {
        settingType: 'SettingToggle',
        settingProp: {
          readOnly,
          checked: secureInputs?.value,
          onToggleInputChange: (_, checked) => onSecureInputsChange(!!checked),
          customLabel: getSettingLabel(
            secureInputsTitle,
            secureInputsTooltipText,
            isSecureOutputsLinkedToInputs(operationInfo?.type) ? secureInputsDescription : undefined
          ),
          onText,
          offText,
          ariaLabel: secureInputsTitle,
        },
        visible: secureInputs?.isSupported,
      },
      {
        settingType: 'SettingToggle',
        settingProp: {
          readOnly,
          checked: secureOutputs?.value,
          onToggleInputChange: (_, checked) => onSecureOutputsChange(!!checked),
          customLabel: getSettingLabel(secureOutputsTitle, secureOutputsTooltipText),
          onText,
          offText,
          ariaLabel: secureOutputsTitle,
        },
        visible: secureOutputs?.isSupported,
      },
      {
        settingType: 'SettingToggle',
        settingProp: {
          readOnly,
          checked: secureErrorResponse?.value,
          onToggleInputChange: (_, checked) => onSecureErrorResponseChange(!!checked),
          customLabel: getSettingLabel(secureErrorResponseTitle, secureErrorResponseTooltipText),
          onText,
          offText,
          ariaLabel: secureErrorResponseTitle,
        },
        visible: secureErrorResponse?.isSupported,
      },
    ],
  };

  return <SettingsSection {...securitySectionProps} />;
};
