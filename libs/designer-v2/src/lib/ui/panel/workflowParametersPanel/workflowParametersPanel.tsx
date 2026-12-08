import type { AppDispatch } from '../../../core/state/templates/store';
import { deleteWorkflowParameter } from '../../../core/actions/bjsworkflow/delete';
import { useIsCompareView, useWorkflowParameterCompareMap } from '../../../core/state/compare';
import { useLegacyWorkflowParameters, useReadOnly } from '../../../core/state/designerOptions/designerOptionsSelectors';
import { addParameter, updateParameter } from '../../../core/state/workflowparameters/workflowparametersSlice';
import {
  useWorkflowParameters,
  useWorkflowParameterValidationErrors,
} from '../../../core/state/workflowparameters/workflowparametersselector';
import type { CommonPanelProps, WorkflowParameterCompareInfo, WorkflowParameterUpdateEvent } from '@microsoft/designer-ui';
import { WorkflowParameters } from '@microsoft/designer-ui';
import { useCallback, useMemo } from 'react';
import { useDispatch } from 'react-redux';

const stringifyCompareField = (value: unknown): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
};

export const WorkflowParametersPanel = (props: CommonPanelProps) => {
  const dispatch = useDispatch<AppDispatch>();
  const readOnly = useReadOnly();
  const isCompareView = useIsCompareView();
  const useLegacy = useLegacyWorkflowParameters();
  const workflowParameters = useWorkflowParameters();
  const workflowParametersValidationErrors = useWorkflowParameterValidationErrors();
  const parameterCompareMap = useWorkflowParameterCompareMap();

  const mappedWorkflowParameters = useMemo(() => {
    const mapped = Object.entries(workflowParameters)
      .filter(([key]) => !(isCompareView && key === '$connections'))
      .map(([key, value]) => {
        if (!isCompareView) {
          return { id: key, ...value };
        }
        const compareEntry = parameterCompareMap[key] ?? (value.name ? parameterCompareMap[value.name] : undefined);
        const compareDiff: WorkflowParameterCompareInfo | undefined = compareEntry
          ? {
              status: compareEntry.status,
              before: compareEntry.before
                ? {
                    type: compareEntry.before.type,
                    value: stringifyCompareField(compareEntry.before.value),
                    defaultValue: stringifyCompareField(compareEntry.before.defaultValue),
                    description: compareEntry.before.description,
                  }
                : undefined,
            }
          : undefined;
        return {
          id: key,
          ...value,
          ...(compareDiff ? { compareDiff } : {}),
        };
      });

    if (!isCompareView) {
      return mapped;
    }

    const statusOrder: Record<string, number> = { added: 0, modified: 1, removed: 2, unchanged: 3 };
    return mapped.sort((a, b) => {
      const aRank = statusOrder[a.compareDiff?.status ?? 'unchanged'] ?? 3;
      const bRank = statusOrder[b.compareDiff?.status ?? 'unchanged'] ?? 3;
      return aRank - bRank;
    });
  }, [isCompareView, parameterCompareMap, workflowParameters]);

  const onWorkflowParameterAdd = useCallback(() => dispatch(addParameter()), [dispatch]);
  const onDeleteWorkflowParameter = useCallback((event: { id: string }) => dispatch(deleteWorkflowParameter(event.id)), [dispatch]);
  const onUpdateParameter = useCallback((event: WorkflowParameterUpdateEvent) => dispatch(updateParameter(event)), [dispatch]);

  return (
    <WorkflowParameters
      parameters={mappedWorkflowParameters}
      isReadOnly={readOnly || isCompareView}
      useLegacy={useLegacy}
      onDismiss={props.toggleCollapse}
      validationErrors={workflowParametersValidationErrors}
      onAddParameter={onWorkflowParameterAdd}
      onDeleteParameter={onDeleteWorkflowParameter}
      onUpdateParameter={onUpdateParameter}
    />
  );
};
