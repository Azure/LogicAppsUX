import { describe, expect, it } from 'vitest';
import type { ParameterInfo } from '@microsoft/designer-ui';
import { ValueSegmentType } from '@microsoft/designer-ui';
import type { NodeInputs } from '../../../state/operation/operationMetadataSlice';
import {
  findMatchingBeforeParameter,
  getParameterCompareStatus,
  hasNodeParameterChanges,
  isParameterEffectivelyEmpty,
} from '../parameterDiff';

const makeParam = (overrides: Partial<ParameterInfo>): ParameterInfo =>
  ({
    id: 'param-1',
    parameterKey: 'inputs.$.body',
    parameterName: 'body',
    label: 'Body',
    info: {},
    required: false,
    type: 'string',
    value: [{ id: 'seg-1', type: ValueSegmentType.LITERAL, value: 'hello' }],
    ...overrides,
  }) as ParameterInfo;

const makeNodeInputs = (parameters: ParameterInfo[]): NodeInputs => ({
  parameterGroups: {
    default: {
      id: 'default',
      parameters,
    },
  },
});

describe('parameterDiff', () => {
  it('matches before parameters by parameterKey, parameterName, or label', () => {
    const beforeInputs = makeNodeInputs([
      makeParam({ id: 'id-a', parameterKey: 'inputs.$.a', parameterName: 'a', label: 'Alpha' }),
      makeParam({ id: 'id-b', parameterKey: 'inputs.$.b', parameterName: 'b', label: 'Beta' }),
    ]);

    expect(
      findMatchingBeforeParameter(
        beforeInputs,
        makeParam({ id: 'new-id', parameterKey: 'inputs.$.b', parameterName: 'other', label: 'Other' })
      )?.id
    ).toBe('id-b');
    expect(
      findMatchingBeforeParameter(beforeInputs, makeParam({ id: 'new-id', parameterKey: 'other', parameterName: 'a', label: 'Other' }))?.id
    ).toBe('id-a');
    expect(
      findMatchingBeforeParameter(beforeInputs, makeParam({ id: 'new-id', parameterKey: 'other', parameterName: 'other', label: 'Beta' }))
        ?.id
    ).toBe('id-b');
    expect(
      findMatchingBeforeParameter(beforeInputs, makeParam({ id: 'x', parameterKey: 'y', parameterName: 'z', label: 'None' }))
    ).toBeUndefined();
  });

  it('ignores random ValueSegment and editorViewModel IDs when comparing parameter values', () => {
    const before = makeParam({
      value: [{ id: 'random-guid-1', type: ValueSegmentType.LITERAL, value: 'same text' }],
      editorViewModel: {
        items: [{ id: 'row-guid-1', key: [{ id: 'k-1', type: ValueSegmentType.LITERAL, value: 'x' }] }],
      },
    });
    const afterSame = makeParam({
      value: [{ id: 'random-guid-2', type: ValueSegmentType.LITERAL, value: 'same text' }],
      editorViewModel: {
        items: [{ id: 'row-guid-2', key: [{ id: 'k-2', type: ValueSegmentType.LITERAL, value: 'x' }] }],
      },
    });
    const afterDiff = makeParam({
      value: [{ id: 'random-guid-3', type: ValueSegmentType.LITERAL, value: 'changed text' }],
      editorViewModel: {
        items: [{ id: 'row-guid-2', key: [{ id: 'k-2', type: ValueSegmentType.LITERAL, value: 'x' }] }],
      },
    });

    expect(getParameterCompareStatus(before, afterSame)).toBe('unchanged');
    expect(getParameterCompareStatus(before, afterDiff)).toBe('modified');
  });

  it('normalizes nested object editorViewModel.items (e.g., Condition/QueryBuilder groups)', () => {
    const before = makeParam({
      value: [{ id: 'v1', type: ValueSegmentType.LITERAL, value: '' }],
      editorViewModel: {
        items: {
          id: 'group-1',
          type: 'group',
          condition: 'and',
          items: [
            {
              id: 'row-1',
              type: 'row',
              operand1: [{ id: 's1', type: ValueSegmentType.LITERAL, value: '100' }],
              operator: 'greater',
              operand2: [{ id: 's2', type: ValueSegmentType.LITERAL, value: '50' }],
            },
          ],
        },
      },
    });
    const afterSame = makeParam({
      value: [{ id: 'v2', type: ValueSegmentType.LITERAL, value: '' }],
      editorViewModel: {
        items: {
          id: 'group-999',
          type: 'group',
          condition: 'and',
          items: [
            {
              id: 'row-999',
              type: 'row',
              operand1: [{ id: 's9', type: ValueSegmentType.LITERAL, value: '100' }],
              operator: 'greater',
              operand2: [{ id: 's8', type: ValueSegmentType.LITERAL, value: '50' }],
            },
          ],
        },
      },
    });
    const afterChanged = makeParam({
      value: [{ id: 'v2', type: ValueSegmentType.LITERAL, value: '' }],
      editorViewModel: {
        items: {
          id: 'group-999',
          type: 'group',
          condition: 'and',
          items: [
            {
              id: 'row-999',
              type: 'row',
              operand1: [{ id: 's9', type: ValueSegmentType.LITERAL, value: '100' }],
              operator: 'greater',
              operand2: [{ id: 's8', type: ValueSegmentType.LITERAL, value: '250' }],
            },
          ],
        },
      },
    });

    expect(isParameterEffectivelyEmpty(before)).toBe(false);
    expect(getParameterCompareStatus(before, afterSame)).toBe('unchanged');
    expect(getParameterCompareStatus(before, afterChanged)).toBe('modified');
  });

  it('classifies added, removed, modified, and unchanged parameters', () => {
    const before = makeParam({ value: [{ id: '1', type: ValueSegmentType.LITERAL, value: 'old' }] });
    const afterSame = makeParam({ value: [{ id: '2', type: ValueSegmentType.LITERAL, value: 'old' }] });
    const afterDiff = makeParam({ value: [{ id: '3', type: ValueSegmentType.LITERAL, value: 'new' }] });
    const empty = makeParam({ value: [{ id: '4', type: ValueSegmentType.LITERAL, value: '' }] });

    expect(getParameterCompareStatus(before, afterSame)).toBe('unchanged');
    expect(getParameterCompareStatus(before, afterDiff)).toBe('modified');
    expect(getParameterCompareStatus(undefined, afterDiff)).toBe('added');
    expect(getParameterCompareStatus(empty, afterDiff)).toBe('added');
    expect(getParameterCompareStatus(before, empty)).toBe('removed');
    expect(getParameterCompareStatus(undefined, empty)).toBe('unchanged');
  });

  it('detects whether a node has any visible parameter changes with hasNodeParameterChanges', () => {
    const unchangedBefore = makeNodeInputs([makeParam({ value: [{ id: '1', type: ValueSegmentType.LITERAL, value: 'same' }] })]);
    const unchangedAfter = makeNodeInputs([makeParam({ value: [{ id: '2', type: ValueSegmentType.LITERAL, value: 'same' }] })]);
    const modifiedAfter = makeNodeInputs([makeParam({ value: [{ id: '3', type: ValueSegmentType.LITERAL, value: 'updated' }] })]);
    const removedBefore = makeNodeInputs([
      makeParam({ parameterKey: 'inputs.$.a', parameterName: 'a', label: 'A' }),
      makeParam({ parameterKey: 'inputs.$.b', parameterName: 'b', label: 'B' }),
    ]);
    const removedAfter = makeNodeInputs([makeParam({ parameterKey: 'inputs.$.a', parameterName: 'a', label: 'A' })]);

    expect(hasNodeParameterChanges(unchangedBefore, unchangedAfter)).toBe(false);
    expect(hasNodeParameterChanges(unchangedBefore, modifiedAfter)).toBe(true);
    expect(hasNodeParameterChanges(removedBefore, removedAfter)).toBe(true);
    expect(hasNodeParameterChanges(undefined, modifiedAfter)).toBe(false);
  });
});
