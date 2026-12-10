import { MenuItem, Tooltip } from '@fluentui/react-components';
import { useIntl } from 'react-intl';

import { bundleIcon, ReplayFilled, ReplayRegular } from '@fluentui/react-icons';

const ResubmitIcon = bundleIcon(ReplayFilled, ReplayRegular);
export interface ResubmitMenuItemProps {
  onClick: (e: any) => void;
  disabled?: boolean;
  tooltip?: string;
}

export const ResubmitMenuItem = (props: ResubmitMenuItemProps) => {
  const { onClick, disabled, tooltip } = props;

  const intl = useIntl();

  const resubmitDescription = intl.formatMessage({
    defaultMessage: 'Resubmit a workflow run from this action',
    id: 'S0N/tx',
    description: 'accessibility text for the resubmit button',
  });
  const resubmitButtonText = intl.formatMessage({
    defaultMessage: 'Submit from this action',
    id: 'I+85NV',
    description: 'Button label for submitting a workflow to rerun from this action',
  });

  const menuItem = (
    <MenuItem key={resubmitDescription} icon={<ResubmitIcon />} disabled={disabled} onClick={onClick}>
      {resubmitButtonText}
    </MenuItem>
  );

  if (tooltip) {
    return (
      <Tooltip content={tooltip} relationship="description" withArrow>
        {menuItem}
      </Tooltip>
    );
  }

  return menuItem;
};
