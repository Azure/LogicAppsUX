import { useContext } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useIntl } from 'react-intl';
import { Button, MenuItem, Tooltip } from '@fluentui/react-components';
import { ArrowExport24Regular } from '@fluentui/react-icons';
import { ProviderWrappedContext } from '../../../core/ProviderWrappedContext';
import type { AppDispatch, RootState } from '../../../core/store';
import { setWorkflowExtractionDialogOpen } from '../../../core/state/designerView/designerViewSlice';
import { getOrderedSelectedChain, getTopLevelSelectedNodes } from '../../../core/utils/multiselect';

export const WorkflowExtractionAction = ({ variant = 'button', onClick }: { variant?: 'button' | 'menuItem'; onClick?: () => void }) => {
  const service = useContext(ProviderWrappedContext)?.workflowExtractionService;
  const dispatch = useDispatch<AppDispatch>();
  const intl = useIntl();
  const { selectedIds, workflow, readOnly, monitoring } = useSelector((state: RootState) => ({
    selectedIds: state.panel.operationContent.selectedNodeIds ?? [],
    workflow: state.workflow,
    readOnly: state.designerOptions.readOnly,
    monitoring: state.designerOptions.isMonitoringView,
  }));
  if (!service || service.hostingPlan !== 'standard' || readOnly || monitoring || selectedIds.length < 2) {
    return null;
  }
  const topLevelIds = getTopLevelSelectedNodes(workflow, selectedIds);
  const valid = topLevelIds.length >= 2 && !!getOrderedSelectedChain(workflow, topLevelIds);
  const label = intl.formatMessage({
    id: 'PHpOlN',
    defaultMessage: 'Extract to new workflow',
    description: 'Extract selected actions command',
  });
  const reason = intl.formatMessage({
    defaultMessage: 'Select a connected, contiguous sequence of actions in the same workflow scope.',
    id: '7+B3BY',
    description: 'Extraction selection connectivity requirement',
  });
  const onExtract = () => {
    onClick?.();
    dispatch(setWorkflowExtractionDialogOpen(true));
  };
  return (
    <Tooltip content={valid ? label : reason} relationship="description">
      {variant === 'menuItem' ? (
        <MenuItem icon={<ArrowExport24Regular />} disabled={!valid} onClick={onExtract}>
          {label}
        </MenuItem>
      ) : (
        <Button icon={<ArrowExport24Regular />} aria-label={label} disabled={!valid} onClick={onExtract}>
          {intl.formatMessage({
            id: '6PWlzT',
            defaultMessage: 'Extract',
            description: 'Short label for the selected actions extraction button',
          })}
        </Button>
      )}
    </Tooltip>
  );
};
