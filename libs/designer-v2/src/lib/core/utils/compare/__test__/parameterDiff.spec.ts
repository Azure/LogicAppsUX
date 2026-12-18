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

const lit = (value: string, id = 'seg') => [{ id, type: ValueSegmentType.LITERAL, value }];
const makeParam = (overrides: Partial<ParameterInfo>): ParameterInfo =>
  ({
    id: 'p1',
    parameterKey: 'inputs.$.body',
    parameterName: 'body',
    label: 'Body',
    info: {},
    required: false,
    type: 'string',
    value: lit('hello'),
    ...overrides,
  }) as ParameterInfo;
const makeNodeInputs = (parameters: ParameterInfo[]): NodeInputs => ({ parameterGroups: { default: { id: 'default', parameters } } });

describe('parameterDiff', () => {
  it('matches before parameters by parameterKey, parameterName, or label', () => {
    const beforeInputs = makeNodeInputs([
      makeParam({ id: 'id-a', parameterKey: 'inputs.$.a', parameterName: 'a', label: 'Alpha' }),
      makeParam({ id: 'id-b', parameterKey: 'inputs.$.b', parameterName: 'b', label: 'Beta' }),
    ]);

    expect(findMatchingBeforeParameter(beforeInputs, makeParam({ parameterKey: 'inputs.$.b', parameterName: 'x', label: 'X' }))?.id).toBe(
      'id-b'
    );
    expect(findMatchingBeforeParameter(beforeInputs, makeParam({ parameterKey: '', parameterName: 'a', label: 'X' }))?.id).toBe('id-a');
    expect(findMatchingBeforeParameter(beforeInputs, makeParam({ parameterKey: '', parameterName: 'x', label: 'Beta' }))?.id).toBe('id-b');
    expect(findMatchingBeforeParameter(beforeInputs, makeParam({ parameterKey: 'y', parameterName: 'z', label: 'None' }))).toBeUndefined();
  });

  it('does not pair different schema keys just because their name or label matches', () => {
    const before = makeParam({ parameterKey: 'inputs.$.headers.value', parameterName: 'value', label: 'Value' });
    const draft = makeParam({ parameterKey: 'inputs.$.body.value', parameterName: 'value', label: 'Value' });

    expect(findMatchingBeforeParameter(makeNodeInputs([before]), draft)).toBeUndefined();
  });

  it('ignores random IDs in segments and nested QueryBuilder editorViewModel groups', () => {
    const queryGroup = (gid: string, rid: string, rhs: string) =>
      makeParam({
        value: lit('', gid),
        editorViewModel: {
          items: {
            id: gid,
            type: 'group',
            condition: 'and',
            items: [{ id: rid, type: 'row', operand1: lit('100', gid), operator: 'greater', operand2: lit(rhs, rid) }],
          },
        },
      });

    expect(isParameterEffectivelyEmpty(queryGroup('g1', 'r1', '50'))).toBe(false);
    expect(getParameterCompareStatus(queryGroup('g1', 'r1', '50'), queryGroup('g2', 'r2', '50'))).toBe('unchanged');
    expect(getParameterCompareStatus(queryGroup('g1', 'r1', '50'), queryGroup('g2', 'r2', '250'))).toBe('modified');
  });

  it('classifies added, removed, modified, and unchanged parameters and node-level changes', () => {
    const before = makeParam({ value: lit('old', '1') });
    const afterSame = makeParam({ value: lit('old', '2') });
    const afterDiff = makeParam({ value: lit('new', '3') });
    const empty = makeParam({ value: lit('', '4') });

    expect(getParameterCompareStatus(before, afterSame)).toBe('unchanged');
    expect(getParameterCompareStatus(before, afterDiff)).toBe('modified');
    expect(getParameterCompareStatus(undefined, afterDiff)).toBe('added');
    expect(getParameterCompareStatus(empty, afterDiff)).toBe('added');
    expect(getParameterCompareStatus(before, empty)).toBe('removed');
    expect(getParameterCompareStatus(undefined, empty)).toBe('unchanged');

    const a = makeParam({ parameterKey: 'inputs.$.a', parameterName: 'a', label: 'A' });
    const b = makeParam({ parameterKey: 'inputs.$.b', parameterName: 'b', label: 'B' });
    expect(hasNodeParameterChanges(makeNodeInputs([before]), makeNodeInputs([afterSame]))).toBe(false);
    expect(hasNodeParameterChanges(makeNodeInputs([before]), makeNodeInputs([afterDiff]))).toBe(true);
    expect(hasNodeParameterChanges(makeNodeInputs([a, b]), makeNodeInputs([a]))).toBe(true);
    expect(hasNodeParameterChanges(undefined, makeNodeInputs([afterDiff]))).toBe(false);
  });
});
