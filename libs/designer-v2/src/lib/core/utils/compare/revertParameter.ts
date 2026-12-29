import { getRecordEntry } from '@microsoft/logic-apps-shared';
import { ValueSegmentType, type ParameterInfo, type ValueSegment } from '@microsoft/designer-ui';
import type { RootState } from '../../store';
import { isValueSegment } from '../parameters/segment';
import { cloneCompareValue } from './parameterDiff';
import { collectWorkflowParameterNames } from './revertPatch';
import { cleanReferenceExpression } from './referenceExpressions';

type ParameterValues = Pick<ParameterInfo, 'value' | 'preservedValue' | 'editorViewModel'>;

export const restoreParameterValues = (
  baseline: ParameterValues | undefined,
  state: Pick<RootState, 'compare' | 'tokens' | 'workflow' | 'workflowParameters'>
): ParameterValues => {
  const { operations, idReplacements } = state.workflow;
  const liveVariableNames = new Set(
    Object.entries(state.tokens.variables).flatMap(([nodeId, declarations]) =>
      getRecordEntry(operations, nodeId) ? declarations.map(({ name }) => name.toLowerCase()) : []
    )
  );
  const liveParameterNames = new Set(Object.values(state.workflowParameters.definitions).map(({ name }) => name.toLowerCase()));
  const baselineParameterNames = state.compare.baselineWorkflow && collectWorkflowParameterNames(state.compare.baselineWorkflow);
  const isMissing: Parameters<typeof cleanReferenceExpression>[1] = (kind, name) => {
    switch (kind) {
      case 'operation':
        return !getRecordEntry(operations, getRecordEntry(idReplacements, name) ?? name);
      case 'variable':
        return !liveVariableNames.has(name);
      case 'parameter':
        return baselineParameterNames?.has(name) === true && !liveParameterNames.has(name);
    }
  };

  const cleanSegments = (segments: ValueSegment[]) => {
    const liveSegments = segments.filter((segment) => {
      if (segment.type === ValueSegmentType.LITERAL) {
        return true;
      }
      const { actionName, arrayDetails, value } = segment.token ?? {};
      const source = arrayDetails?.loopSource ?? actionName;
      return (
        (!source || !isMissing('operation', source)) &&
        [segment.value, value].every(
          (text) => !text || cleanReferenceExpression(text.startsWith('@') ? text : `@${text}`, isMissing) !== ''
        )
      );
    });
    return cloneCompareValue(liveSegments);
  };

  const cleanValue = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return cleanReferenceExpression(value, isMissing);
    }
    if (Array.isArray(value)) {
      return value.every((item): item is ValueSegment => isValueSegment(item) && typeof item.value === 'string')
        ? cleanSegments(value)
        : value.map(cleanValue);
    }
    return value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanValue(item)]))
      : value;
  };

  return {
    value: cleanSegments(baseline?.value ?? []),
    editorViewModel: cleanValue(baseline?.editorViewModel),
    preservedValue: cleanValue(baseline?.preservedValue),
  };
};
