import constants from '../../../common/constants';
import type { RootState } from '../../../core';
import { useNodeMetadata, useOperationInfo } from '../../../core';
import { useBeforeInputParameters, useBeforeSettings, useNodeCompareData } from '../../../core/state/compare';
import { useOperationManifest } from '../../../core/state/selectors/actionMetadataSelector';
import { useIsA2AWorkflow, useIsAgenticWorkflow } from '../../../core/state/designerView/designerViewSelectors';
import { usePanelTabHideKeys, useMonitoringView } from '../../../core/state/designerOptions/designerOptionsSelectors';
import { useParameterValidationErrors } from '../../../core/state/operation/operationSelector';
import { useIsNodePinnedToOperationPanel } from '../../../core/state/panel/panelSelectors';
import { useSettingValidationErrors } from '../../../core/state/setting/settingSelector';
import { useHasSchema } from '../../../core/state/staticresultschema/staitcresultsSelector';
import { selectEffectiveNodesMetadata, useRetryHistory } from '../../../core/state/workflow/workflowSelectors';
import { hasNodeParameterChanges, hasNodeSettingsChanges } from '../../../core/utils/compare';
import { isTriggerNode } from '../../../core/utils/graph';
import { aboutTab } from './tabs/aboutTab';
import { codeViewTab } from './tabs/codeViewTab';
import { monitoringTab } from './tabs/monitoringTab/monitoringTab';
import { parametersTab } from './tabs/parametersTab';
import { monitorRetryTab } from './tabs/retryTab';
import { scratchTab } from './tabs/scratchTab';
import { settingsTab } from './tabs/settingsTab';
import { testingTab } from './tabs/testingTab';
import type { PanelTabProps } from '@microsoft/designer-ui';
import { equals, getRecordEntry, isBuiltInAgentTool, SUBGRAPH_TYPES } from '@microsoft/logic-apps-shared';
import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { useSelector } from 'react-redux';
import { agentHarnessTab } from './tabs/agentHarnessTab/agentHarnessTab';
import { channelsTab } from './tabs/channelsTab';
import { handoffTab } from './tabs/handoffTab';

export const usePanelTabs = ({ nodeId }: { nodeId: string }) => {
  const intl = useIntl();

  const isMonitoringView = useMonitoringView();
  const panelTabHideKeys = usePanelTabHideKeys();
  const isPinnedNode = useIsNodePinnedToOperationPanel(nodeId);
  const isTrigger = useSelector((state: RootState) => isTriggerNode(nodeId, selectEffectiveNodesMetadata(state)));
  const operationInfo = useOperationInfo(nodeId);
  const nodeMetaData = useNodeMetadata(nodeId);
  const hasSchema = useHasSchema(operationInfo?.connectorId, operationInfo?.operationId);
  const runHistory = useRetryHistory(nodeId);
  const isScopeNode = operationInfo?.type.toLowerCase() === constants.NODE.TYPE.SCOPE;
  const isAgentNode = useMemo(() => equals(operationInfo?.type ?? '', constants.NODE.TYPE.AGENT, true), [operationInfo?.type]);
  const isA2AWorkflow = useIsA2AWorkflow();
  const isAgenticWorkflow = useIsAgenticWorkflow();
  const operationManifestQuery = useOperationManifest(operationInfo);
  const enableAgentHarness = operationManifestQuery.data?.properties?.enableAgentHarness ?? false;
  const parameterValidationErrors = useParameterValidationErrors(nodeId);
  const settingValidationErrors = useSettingValidationErrors(nodeId);
  const nodeCompareData = useNodeCompareData(nodeId);
  const beforeInputParameters = useBeforeInputParameters(nodeId);
  const beforeSettings = useBeforeSettings(nodeId);
  const nodeInputParameters = useSelector((state: RootState) => getRecordEntry(state.operations?.inputParameters, nodeId));
  const nodeSettings = useSelector((state: RootState) => getRecordEntry(state.operations?.settings, nodeId));

  const isModifiedInCompare = nodeCompareData?.status === 'modified';

  const hasParameterChanges = useMemo(
    () => (isModifiedInCompare ? hasNodeParameterChanges(beforeInputParameters, nodeInputParameters) : false),
    [beforeInputParameters, isModifiedInCompare, nodeInputParameters]
  );

  const hasSettingChanges = useMemo(
    () =>
      isModifiedInCompare
        ? hasNodeSettingsChanges(
            beforeSettings,
            nodeSettings,
            nodeCompareData?.before?.runAfter as Record<string, string[]> | undefined,
            nodeCompareData?.after?.runAfter as Record<string, string[]> | undefined
          )
        : false,
    [beforeSettings, isModifiedInCompare, nodeCompareData?.after?.runAfter, nodeCompareData?.before?.runAfter, nodeSettings]
  );

  const tabProps: PanelTabProps = useMemo(
    () => ({
      isPanelPinned: isPinnedNode,
      nodeId,
      isAgenticConditionPanel: nodeMetaData?.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION,
    }),
    [isPinnedNode, nodeId, nodeMetaData?.subgraphType]
  );

  const monitoringTabItem = useMemo(
    () => ({
      ...monitoringTab(intl, tabProps),
      visible: !isScopeNode && isMonitoringView,
    }),
    [intl, isMonitoringView, isScopeNode, tabProps]
  );

  const parametersTabItem = useMemo(
    () => ({
      ...parametersTab(intl, tabProps),
      visible: !isMonitoringView,
      hasErrors: parameterValidationErrors.length > 0,
      hasChanges: hasParameterChanges,
    }),
    [intl, isMonitoringView, tabProps, parameterValidationErrors, hasParameterChanges]
  );

  const settingsTabItem = useMemo(
    () => ({
      ...settingsTab(intl, tabProps),
      hasErrors: settingValidationErrors.length > 0,
      hasChanges: hasSettingChanges,
      // Hide Settings tab for Agent REQUEST triggers
      visible: !(
        isTrigger &&
        equals(operationInfo?.type, constants.NODE.TYPE.REQUEST) &&
        equals(operationInfo?.kind, constants.NODE.KIND.AGENT)
      ),
    }),
    [intl, tabProps, settingValidationErrors.length, hasSettingChanges, isTrigger, operationInfo?.type, operationInfo?.kind]
  );

  const channelsTabItem = useMemo(
    () => ({
      ...channelsTab(intl, tabProps),
      visible: isAgentNode && isAgenticWorkflow,
    }),
    [intl, tabProps, isAgentNode, isAgenticWorkflow]
  );

  const handoffTabItem = useMemo(
    () => ({
      ...handoffTab(intl, tabProps),
      visible: isAgentNode && isA2AWorkflow && !isMonitoringView,
    }),
    [intl, tabProps, isAgentNode, isA2AWorkflow, isMonitoringView]
  );

  const agentHarnessTabItem = useMemo(
    () => ({
      ...agentHarnessTab(intl, tabProps),
      visible: isAgentNode && enableAgentHarness && !isMonitoringView,
    }),
    [intl, tabProps, isAgentNode, enableAgentHarness, isMonitoringView]
  );

  const codeViewTabItem = useMemo(() => codeViewTab(intl, tabProps), [intl, tabProps]);

  const testingTabItem = useMemo(
    () => ({
      ...testingTab(intl, tabProps),
      visible: !isTrigger && hasSchema && !isMonitoringView,
    }),
    [intl, isTrigger, hasSchema, isMonitoringView, tabProps]
  );

  const aboutTabItem = useMemo(() => aboutTab(intl, tabProps), [intl, tabProps]);

  const monitorRetryTabItem = useMemo(
    () => ({
      ...monitorRetryTab(intl, tabProps),
      visible: isMonitoringView && !!runHistory,
    }),
    [intl, isMonitoringView, tabProps, runHistory]
  );

  const scratchTabItem = useMemo(
    () => ({
      ...scratchTab,
      visible: process.env.NODE_ENV !== 'production',
    }),
    []
  );

  const tabs = useMemo(() => {
    // Switch cases and regular agent tools should only show parameters tab.
    // Built-in agent tools (e.g. code_interpreter) are excluded — they need the monitoring tab
    // to display their inputs/outputs since they don't have editable parameters.
    if (
      nodeMetaData &&
      !isBuiltInAgentTool(nodeId) &&
      (nodeMetaData.subgraphType === SUBGRAPH_TYPES.SWITCH_CASE || nodeMetaData.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION)
    ) {
      return [parametersTabItem];
    }

    const availableTabs =
      nodeMetaData?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT
        ? [monitoringTabItem, parametersTabItem, codeViewTabItem, aboutTabItem, scratchTabItem, testingTabItem]
        : [
            monitoringTabItem,
            parametersTabItem,
            settingsTabItem,
            channelsTabItem,
            handoffTabItem,
            agentHarnessTabItem,
            codeViewTabItem,
            testingTabItem,
            aboutTabItem,
            monitorRetryTabItem,
            scratchTabItem,
          ];

    return availableTabs
      .filter((a) => !panelTabHideKeys.includes(a.id as any))
      .filter((a) => a.visible)
      .sort((a, b) => a.order - b.order);
  }, [
    nodeId,
    aboutTabItem,
    agentHarnessTabItem,
    channelsTabItem,
    handoffTabItem,
    codeViewTabItem,
    monitorRetryTabItem,
    monitoringTabItem,
    nodeMetaData,
    parametersTabItem,
    scratchTabItem,
    settingsTabItem,
    testingTabItem,
    panelTabHideKeys,
  ]);

  return tabs;
};
