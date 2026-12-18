import {
  ExpressionBuilder,
  ExpressionParser,
  isFunction,
  isStringInterpolation,
  isStringLiteral,
  isTemplateExpression,
  type Expression,
} from '@microsoft/logic-apps-shared';

const operationReferenceFunctions = new Set([
  'action',
  'actions',
  'body',
  'outputs',
  'items',
  'result',
  'iterationindexes',
  'formdatavalue',
  'formdatamultivalues',
  'multipartbody',
]);
const expressionBuilder = new ExpressionBuilder();

export const referencesMissing = (
  expression: Expression,
  isMissing: (kind: 'operation' | 'variable' | 'parameter', name: string) => boolean
): boolean => {
  if (!isFunction(expression)) {
    return false;
  }
  const name = expression.name.toLowerCase();
  const target = expression.arguments[0];
  if (target && isStringLiteral(target)) {
    if (name === 'parameters' && isMissing('parameter', target.value.toLowerCase())) {
      return true;
    }
    if (name === 'variables' && isMissing('variable', target.value.toLowerCase())) {
      return true;
    }
    if (operationReferenceFunctions.has(name) && isMissing('operation', target.value)) {
      return true;
    }
  }
  return (
    expression.arguments.some((arg) => referencesMissing(arg, isMissing)) ||
    expression.dereferences.some(({ expression }) => referencesMissing(expression, isMissing))
  );
};

export const cleanReferenceExpression = (value: string, isMissing: Parameters<typeof referencesMissing>[1]): string => {
  if (!isTemplateExpression(value)) {
    return value;
  }
  let expression: Expression;
  try {
    expression = ExpressionParser.parseTemplateExpression(value);
  } catch {
    // Leave incomplete Draft expressions intact.
    return value;
  }
  if (isStringInterpolation(expression)) {
    const segments = expression.segments.filter((segment) => !referencesMissing(segment, isMissing));
    return segments.length === expression.segments.length ? value : expressionBuilder.buildTemplateExpression({ ...expression, segments });
  }
  return referencesMissing(expression, isMissing) ? '' : value;
};

export const introducesMissingReference = (
  value: unknown,
  previous: unknown,
  isMissing: Parameters<typeof referencesMissing>[1]
): boolean => {
  if (value === previous) {
    return false;
  }
  if (typeof value === 'string') {
    return cleanReferenceExpression(value, isMissing) !== value;
  }
  return (
    !!value &&
    typeof value === 'object' &&
    Object.entries(value).some(([key, child]) =>
      introducesMissingReference(
        child,
        previous && typeof previous === 'object' && Object.prototype.hasOwnProperty.call(previous, key)
          ? (previous as Record<string, unknown>)[key]
          : undefined,
        isMissing
      )
    )
  );
};
