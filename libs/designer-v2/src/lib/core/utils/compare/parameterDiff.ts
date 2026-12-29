import type { ParameterInfo, ValueSegment } from '@microsoft/designer-ui';
import type { NodeInputs } from '../../state/operation/operationMetadataSlice';
import { shouldUseParameterInGroup } from '../parameters/helper';
import isEqual from 'lodash.isequal';
import type { CompareStatus } from './types';

const normalizeSegment = (segment: ValueSegment) => ({
  type: segment.type,
  value: segment.value,
  token: segment.token
    ? {
        key: segment.token.key,
        name: segment.token.name,
        value: segment.token.value,
        tokenType: segment.token.tokenType,
        actionName: segment.token.actionName,
      }
    : undefined,
});

const stripRandomIds = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(stripRandomIds);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'id') {
        continue;
      }
      out[k] = stripRandomIds(v);
    }
    return out;
  }
  return value;
};

const isValueSegmentsEmpty = (segments: ValueSegment[] | undefined): boolean => {
  if (!segments || segments.length === 0) {
    return true;
  }
  return segments.every((seg) => !seg.token && (seg.value === undefined || seg.value === null || seg.value === ''));
};

const hasEditorViewModelContent = (editorViewModel: any): boolean => {
  if (!editorViewModel || typeof editorViewModel !== 'object') {
    return false;
  }
  const itemsList = Array.isArray(editorViewModel.items)
    ? editorViewModel.items
    : Array.isArray(editorViewModel.items?.items)
      ? editorViewModel.items.items
      : undefined;
  if (itemsList) {
    return itemsList.some((item: any) => {
      if (!item || typeof item !== 'object') {
        return Boolean(item);
      }
      const hasKey = Array.isArray(item.key) ? !isValueSegmentsEmpty(item.key) : Boolean(item.key);
      const hasVal = Array.isArray(item.value) ? !isValueSegmentsEmpty(item.value) : Boolean(item.value);
      const hasOperand =
        Array.isArray(item.operand1) || Array.isArray(item.operand2)
          ? !isValueSegmentsEmpty(item.operand1) || !isValueSegmentsEmpty(item.operand2)
          : false;
      const hasNested = Array.isArray(item.items) && item.items.length > 0;
      return hasKey || hasVal || hasOperand || hasNested;
    });
  }
  if (Array.isArray(editorViewModel.variables)) {
    return editorViewModel.variables.length > 0;
  }
  return false;
};

export const isParameterEffectivelyEmpty = (param: ParameterInfo | undefined): boolean => {
  if (!param) {
    return true;
  }
  if (param.conditionalVisibility === false && isValueSegmentsEmpty(param.value) && !hasEditorViewModelContent(param.editorViewModel)) {
    return true;
  }
  return isValueSegmentsEmpty(param.value) && !hasEditorViewModelContent(param.editorViewModel);
};

export const findMatchingBeforeParameter = (
  beforeNodeInputs: NodeInputs | undefined,
  afterParam: ParameterInfo
): ParameterInfo | undefined => {
  if (!beforeNodeInputs?.parameterGroups) {
    return undefined;
  }
  const allBeforeParams = Object.values(beforeNodeInputs.parameterGroups).flatMap((group) => group?.parameters ?? []);
  const fallbackCandidates = afterParam.parameterKey ? allBeforeParams.filter((p) => !p.parameterKey) : allBeforeParams;
  return (
    allBeforeParams.find((p) => p.parameterKey && p.parameterKey === afterParam.parameterKey) ??
    fallbackCandidates.find((p) => p.parameterName && p.parameterName === afterParam.parameterName) ??
    fallbackCandidates.find((p) => p.label && p.label === afterParam.label)
  );
};

export const getParameterCompareStatus = (beforeParam: ParameterInfo | undefined, afterParam: ParameterInfo): CompareStatus => {
  const beforeEmpty = isParameterEffectivelyEmpty(beforeParam);
  const afterEmpty = isParameterEffectivelyEmpty(afterParam);

  if (beforeEmpty && afterEmpty) {
    return 'unchanged';
  }
  if (beforeEmpty && !afterEmpty) {
    return 'added';
  }
  if (!beforeEmpty && afterEmpty) {
    return 'removed';
  }

  const beforeSegments = (beforeParam?.value ?? []).map(normalizeSegment);
  const afterSegments = (afterParam.value ?? []).map(normalizeSegment);
  const segmentsEqual = isEqual(beforeSegments, afterSegments);

  if (!segmentsEqual) {
    return 'modified';
  }

  // Some editors (e.g. condition / dictionary / initializevariable) keep structured state in editorViewModel
  const beforeVm = beforeParam?.editorViewModel ? stripRandomIds(beforeParam.editorViewModel) : undefined;
  const afterVm = afterParam.editorViewModel ? stripRandomIds(afterParam.editorViewModel) : undefined;
  if (!isEqual(beforeVm, afterVm)) {
    return 'modified';
  }

  return 'unchanged';
};

export const cloneCompareValue = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneCompareValue(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = cloneCompareValue(v);
      }
      return out as T;
    }
  }
  return value;
};

export const hasNodeParameterChanges = (beforeNodeInputs: NodeInputs | undefined, afterNodeInputs: NodeInputs | undefined): boolean => {
  if (!beforeNodeInputs || !afterNodeInputs) {
    return false;
  }

  const matchedBeforeKeys = new Set<string>();

  for (const group of Object.values(afterNodeInputs.parameterGroups ?? {})) {
    const visibleParams = (group?.parameters ?? []).filter((p) => !p.hideInUI && shouldUseParameterInGroup(p, group.parameters));
    for (const param of visibleParams) {
      const beforeParam = findMatchingBeforeParameter(beforeNodeInputs, param);
      if (beforeParam?.parameterKey) {
        matchedBeforeKeys.add(beforeParam.parameterKey);
      }
      if (getParameterCompareStatus(beforeParam, param) !== 'unchanged') {
        return true;
      }
    }
  }

  for (const beforeGroup of Object.values(beforeNodeInputs.parameterGroups ?? {})) {
    for (const beforeParam of beforeGroup?.parameters ?? []) {
      if (beforeParam.hideInUI || matchedBeforeKeys.has(beforeParam.parameterKey) || isParameterEffectivelyEmpty(beforeParam)) {
        continue;
      }
      return true;
    }
  }

  return false;
};
