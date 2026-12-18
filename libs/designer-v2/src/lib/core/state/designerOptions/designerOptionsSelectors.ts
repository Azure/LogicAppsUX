import type { RootState } from '../../store';
import { useSelector } from 'react-redux';
import { useIsAgenticWorkflow } from '../designerView/designerViewSelectors';
import { useOperationInfo } from '../selectors/actionMetadataSelector';
import { useEffect, useState } from 'react';
import { equals } from '@microsoft/logic-apps-shared';
import { getSupportedChannels } from '../../utils/agent';
import constants from '../../../common/constants';
import { isWorkflowEditLocked } from './workflowEditLock';

export const useReadOnly = () => {
  return useSelector((state: RootState) =>
    state.compare?.isCompareView
      ? isWorkflowEditLocked(state.designerOptions) || Boolean(state.undoRedo?.activeHistoryTransactions)
      : Boolean(state.designerOptions.readOnly)
  );
};

export const useHostReadOnly = () => {
  return useSelector((state: RootState) => state.designerOptions.readOnly);
};

export const useSharedNodeUi = () =>
  useSelector((state: RootState) => (state.compare?.isCompareView ? false : (state.designerOptions.useSharedNodeUi ?? false)));

export const useMonitoringView = () => {
  return useSelector((state: RootState) => state.designerOptions.isMonitoringView);
};

export const useIsDraft = () => {
  return useSelector((state: RootState) => state.designerOptions.isDraft);
};

export const useLegacyWorkflowParameters = () => {
  return useSelector((state: RootState) => state.designerOptions.useLegacyWorkflowParameters);
};
export const useHostOptions = () => {
  return useSelector((state: RootState) => state.designerOptions.hostOptions);
};

export const useIsXrmConnectionReferenceMode = () => {
  return useSelector((state: RootState) => state.designerOptions.isXrmConnectionReferenceMode);
};

export const useIsDarkMode = () => {
  return useSelector((state: RootState) => state.designerOptions.isDarkMode);
};

export const useIsVSCode = () => {
  return useSelector((state: RootState) => state.designerOptions.isVSCode);
};

export const useSuppressDefaultNodeSelectFunctionality = () => {
  return useSelector((state: RootState) => state.designerOptions.suppressDefaultNodeSelectFunctionality);
};

export const useNodeSelectAdditionalCallback = () => {
  return useSelector((state: RootState) => state.designerOptions.nodeSelectAdditionalCallback);
};

export const usePanelTabHideKeys = () => {
  return useSelector((state: RootState) => state.designerOptions.panelTabHideKeys ?? []);
};

export const useShowPerformanceDebug = () => {
  return useSelector((state: RootState) => state.designerOptions.showPerformanceDebug ?? false);
};

export const useIsFirstDesignerV2Load = () => {
  return useSelector((state: RootState) => state.designerOptions.isFirstDesignerV2Load ?? false);
};

export const useEnableNestedAgentLoops = () => {
  return useSelector((state: RootState) => state.designerOptions.hostOptions?.enableNestedAgentLoops ?? false);
};

export const useDisableMcpClientTools = () => {
  return useSelector((state: RootState) => state.designerOptions.hostOptions?.disableMcpClientTools ?? false);
};

export const useDisableNativeMcpClientTools = () => {
  return useSelector((state: RootState) => state.designerOptions.hostOptions?.disableNativeMcpClientTools ?? false);
};

export const useEditableCodeViewEnabled = () => {
  return useSelector((state: RootState) => state.designerOptions.hostOptions?.enableEditableCodeView ?? false);
};

export const useAreDesignerOptionsInitialized = () => {
  return useSelector((state: RootState) => state.designerOptions?.designerOptionsInitialized ?? false);
};

export const useAreServicesInitialized = () => {
  return useSelector((state: RootState) => state.designerOptions?.servicesInitialized ?? false);
};

export const useSupportedChannels = (nodeId: string) => {
  const isAgenticWorkflow = useIsAgenticWorkflow();
  const operationInfo = useOperationInfo(nodeId);
  const [supportedChannels, setSupportedChannels] = useState<any[]>([]);

  useEffect(() => {
    const refreshChannels = async () => {
      if (equals(operationInfo.type ?? '', constants.NODE.TYPE.AGENT) && isAgenticWorkflow) {
        const channels = await getSupportedChannels(nodeId, operationInfo);
        setSupportedChannels(channels);
      }
    };

    refreshChannels();
  }, [isAgenticWorkflow, nodeId, operationInfo]);

  return supportedChannels;
};
