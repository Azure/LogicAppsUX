import type { SectionProps } from '../';
import { SettingSectionName } from '../';
import type { AppDispatch, RootState } from '../../../core';
import { revertCompareRunAfter } from '../../../core/actions/bjsworkflow/compareRevert';
import { addOperationRunAfter, removeOperationRunAfter } from '../../../core/actions/bjsworkflow/runafter';
import { useIsCompareEditable, useIsNodeReadOnly, useNodeCompareData } from '../../../core/state/compare/compareSelectors';
import { useActionMetadata, useIsAgentLoop, useRootTriggerId } from '../../../core/state/workflow/workflowSelectors';
import { updateRunAfter } from '../../../core/state/workflow/workflowSlice';
import { useIsA2AWorkflow } from '../../../core/state/designerView/designerViewSelectors';
import { areRunAfterMapsEqual } from '../../../core/utils/compare';
import type { SettingsSectionProps } from '../settingsection';
import { SettingsSection } from '../settingsection';
import { validateNodeSettings } from '../validation/validation';
import type { RunAfterActionDetailsProps } from './runafterconfiguration';
import { getRecordEntry, type LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { useEffect, useMemo } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useSelector } from 'react-redux';

export { areRunAfterMapsEqual };

export const RunAfter = ({ nodeId, readOnly = false, expanded, validationErrors, onHeaderClick }: SectionProps): JSX.Element | null => {
  const nodeData = useActionMetadata(nodeId) as LogicAppsV2.ActionDefinition;
  const nodeCompareData = useNodeCompareData(nodeId);
  const isCompareEditable = useIsCompareEditable();
  const isNodeReadOnly = useIsNodeReadOnly(nodeId);
  const effectiveReadOnly = readOnly || isNodeReadOnly;
  const dispatch = useDispatch<AppDispatch>();

  const isA2AWorkflow = useIsA2AWorkflow();

  const isAgentAction = useIsAgentLoop(nodeId);

  const rootState = useSelector((state: RootState) => state);

  const rootTriggerId = useRootTriggerId();

  useEffect(() => {
    validateNodeSettings(nodeId, {}, SettingSectionName.RUNAFTER, rootState, dispatch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId, nodeData?.runAfter, dispatch]);

  const intl = useIntl();

  const runAfterTitle = intl.formatMessage({
    defaultMessage: 'Run after',
    id: 'mQJXU4',
    description: 'title for run after setting section',
  });

  const handleStatusChange = (parentId: string, status: string, checked?: boolean) => {
    if (!nodeData?.runAfter) {
      return;
    }
    const updatedStatus: string[] = [...(getRecordEntry(nodeData?.runAfter ?? {}, parentId) ?? [])].filter(
      (x) => x?.toLowerCase() !== status?.toLowerCase()
    );

    if (checked) {
      updatedStatus.push(status);
    }

    if (updatedStatus.length === 0) {
      return;
    }

    dispatch(
      updateRunAfter({
        childOperation: nodeId,
        parentOperation: parentId,
        statuses: updatedStatus,
      })
    );
  };

  const dummyTriggerRunAfterSetting = useMemo(
    () => ({
      [rootTriggerId]: ['Succeeded'],
    }),
    [rootTriggerId]
  );

  const buildRunAfterItems = (
    runAfterRecord: Record<string, string[]> | undefined,
    itemReadOnly: boolean
  ): RunAfterActionDetailsProps[] => {
    const items: RunAfterActionDetailsProps[] = [];
    const allowRunAfterTrigger = isA2AWorkflow && isAgentAction;
    const runAfterValue = Object.keys(runAfterRecord ?? {}).length
      ? (runAfterRecord ?? {})
      : allowRunAfterTrigger
        ? {}
        : dummyTriggerRunAfterSetting;
    const isSingleRunAfter = Object.keys(runAfterValue).length === 1;
    const isAfterTrigger = Object.keys(runAfterValue)?.[0] === rootTriggerId;
    Object.entries(runAfterValue).forEach(([id, value]) => {
      items.push({
        collapsible: true,
        expanded: false,
        id: id,
        disableDelete: isSingleRunAfter && !allowRunAfterTrigger,
        disableStatusChange: isAfterTrigger,
        readOnly: itemReadOnly,
        statuses: value,
        onStatusChange: itemReadOnly
          ? undefined
          : (status, checked) => {
              handleStatusChange(id, status, checked);
            },
        onDelete: itemReadOnly
          ? undefined
          : () => {
              dispatch(
                removeOperationRunAfter({
                  parentOperationId: id,
                  childOperationId: nodeId,
                })
              );
            },
      });
    });
    return items;
  };

  const beforeRunAfter = nodeCompareData?.before?.runAfter as Record<string, string[]> | undefined;
  const afterRunAfter = (nodeCompareData?.after?.runAfter ?? nodeData?.runAfter) as Record<string, string[]> | undefined;
  const hasRunAfterDiff = nodeCompareData?.status === 'modified' && !areRunAfterMapsEqual(beforeRunAfter, afterRunAfter);
  const onRevertRunAfter =
    hasRunAfterDiff && isCompareEditable && !effectiveReadOnly ? () => dispatch(revertCompareRunAfter({ nodeId })) : undefined;

  const runAfterSectionProps: SettingsSectionProps = {
    id: 'runAfter',
    nodeId,
    title: runAfterTitle,
    sectionName: SettingSectionName.RUNAFTER,
    expanded,
    isReadOnly: effectiveReadOnly,
    compareStatus: hasRunAfterDiff ? 'modified' : undefined,
    onCompareRevert: onRevertRunAfter,
    onHeaderClick,
    settings: [
      {
        settingType: 'RunAfter',
        settingProp: {
          items: buildRunAfterItems(effectiveReadOnly && hasRunAfterDiff ? afterRunAfter : nodeData?.runAfter, effectiveReadOnly),
          readOnly: effectiveReadOnly,
          onEdgeAddition: (parentNode: string) => {
            dispatch(
              addOperationRunAfter({
                parentOperationId: parentNode,
                childOperationId: nodeId,
              })
            );
          },
        },
        compareDiff: hasRunAfterDiff
          ? {
              status: 'modified',
              beforeSettingProp: {
                items: buildRunAfterItems(beforeRunAfter, true),
                readOnly: true,
                onEdgeAddition: () => undefined,
              },
              onRevert: onRevertRunAfter,
            }
          : undefined,
      },
    ],
    validationErrors,
  };

  return <SettingsSection {...runAfterSectionProps} />;
};
