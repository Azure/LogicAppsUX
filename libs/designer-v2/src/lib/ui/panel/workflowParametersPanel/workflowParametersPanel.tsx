import type { AppDispatch } from '../../../core/store';
import { REMOVED_WORKFLOW_PARAM_ID_PREFIX, revertCompareWorkflowParameter } from '../../../core/actions/bjsworkflow/compareRevert';
import { deleteWorkflowParameter } from '../../../core/actions/bjsworkflow/delete';
import { useCompareLabels, useIsCompareEditable, useIsCompareView, useWorkflowParameterCompareMap } from '../../../core/state/compare';
import { useLegacyWorkflowParameters, useReadOnly } from '../../../core/state/designerOptions/designerOptionsSelectors';
import { addParameter, updateParameter } from '../../../core/state/workflowparameters/workflowparametersSlice';
import {
  useWorkflowParameters,
  useWorkflowParameterValidationErrors,
} from '../../../core/state/workflowparameters/workflowparametersselector';
import type {
  CommonPanelProps,
  WorkflowParameterCompareInfo,
  WorkflowParameterRevertEvent,
  WorkflowParameterUpdateEvent,
} from '@microsoft/designer-ui';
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
  const isCompareEditable = useIsCompareEditable();
  const compareLabels = useCompareLabels();
  const useLegacy = useLegacyWorkflowParameters();
  const workflowParameters = useWorkflowParameters();
  const workflowParametersValidationErrors = useWorkflowParameterValidationErrors();
  const parameterCompareMap = useWorkflowParameterCompareMap();

  const mappedWorkflowParameters = useMemo(() => {
    const presentNames = new Set<string>();
    const mapped = Object.entries(workflowParameters)
      .filter(([key]) => !(isCompareView && key === '$connections'))
      .map(([key, value]) => {
        if (value.name) {
          presentNames.add(value.name);
        }
        if (!isCompareView) {
          return { id: key, ...value };
        }
        // Match live parameters by their current name (not stale Redux key, which stays as the
        // original name after a rename) so renaming foo -> bar shows bar as added and preserves
        // the baseline ghost foo as removed.
        const compareLookupKey = value.name || key;
        const compareEntry = parameterCompareMap[compareLookupKey];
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

    // Include baseline parameters removed during editable compare so they remain inspectable and revertible.
    for (const [paramName, compareEntry] of Object.entries(parameterCompareMap)) {
      if (compareEntry.status === 'removed' && compareEntry.before && !presentNames.has(paramName)) {
        mapped.push({
          id: `${REMOVED_WORKFLOW_PARAM_ID_PREFIX}${paramName}`,
          name: paramName,
          type: compareEntry.before.type,
          value: stringifyCompareField(compareEntry.before.value),
          defaultValue: stringifyCompareField(compareEntry.before.defaultValue),
          description: compareEntry.before.description,
          isEditable: true,
          compareDiff: {
            status: 'removed',
            before: {
              type: compareEntry.before.type,
              value: stringifyCompareField(compareEntry.before.value),
              defaultValue: stringifyCompareField(compareEntry.before.defaultValue),
              description: compareEntry.before.description,
            },
          },
        });
      }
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
  const onRevertParameter = useCallback(
    (event: WorkflowParameterRevertEvent) => {
      dispatch(revertCompareWorkflowParameter({ parameterId: event.id, field: event.field }));
    },
    [dispatch]
  );

  return (
    <WorkflowParameters
      parameters={mappedWorkflowParameters}
      isReadOnly={readOnly}
      useLegacy={useLegacy}
      compareLabels={isCompareView ? compareLabels : undefined}
      onDismiss={props.toggleCollapse}
      validationErrors={workflowParametersValidationErrors}
      onAddParameter={onWorkflowParameterAdd}
      onDeleteParameter={onDeleteWorkflowParameter}
      onRevertParameter={isCompareEditable ? onRevertParameter : undefined}
      onUpdateParameter={onUpdateParameter}
    />
  );
};
