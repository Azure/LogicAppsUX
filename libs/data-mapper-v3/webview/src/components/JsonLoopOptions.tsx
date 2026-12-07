import { Checkbox, Field, Input, makeStyles, tokens } from '@fluentui/react-components';
// biome-ignore lint/style/useImportType: The classic JSX transform requires React at runtime.
import React from 'react';
import type { LoopOptions } from '../../../src/model/mapModel';

export interface JsonLoopOptionsDraft {
  reverse: boolean;
  skip: string;
  take: string;
}

export type JsonLoopOptionsValue = LoopOptions;

const MAX_LOOP_COUNT = 2147483646;

export function validJsonLoopCount(value: string): boolean {
  return value === '' || (/^\d+$/.test(value) && Number(value) <= MAX_LOOP_COUNT);
}

export function toJsonLoopOptions(draft: JsonLoopOptionsDraft): JsonLoopOptionsValue {
  return {
    reverse: draft.reverse || undefined,
    skip: draft.skip === '' ? undefined : Number(draft.skip),
    take: draft.take === '' ? undefined : Number(draft.take),
  };
}

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalS },
  fields: { display: 'flex', gap: tokens.spacingHorizontalM },
});

export function JsonLoopOptions({
  value,
  onChange,
}: {
  value: JsonLoopOptionsDraft;
  onChange(value: JsonLoopOptionsDraft): void;
}): React.ReactElement {
  const styles = useStyles();
  return (
    <div className={styles.root} role="group" aria-label="Loop options">
      <Checkbox
        label="Reverse order"
        checked={value.reverse}
        onChange={(_event, data) => onChange({ ...value, reverse: data.checked === true })}
      />
      <span>Skip and take are applied before reversing.</span>
      <div className={styles.fields}>
        {(['skip', 'take'] as const).map((field) => (
          <Field
            key={field}
            label={field === 'skip' ? 'Skip' : 'Take'}
            validationState={validJsonLoopCount(value[field]) ? 'none' : 'error'}
            validationMessage={validJsonLoopCount(value[field]) ? undefined : `Enter a whole number from 0 to ${MAX_LOOP_COUNT}.`}
            hint={field === 'take' ? 'Blank means unlimited.' : 'Blank means 0.'}
          >
            <Input
              aria-label={field === 'skip' ? 'Skip' : 'Take'}
              value={value[field]}
              inputMode="numeric"
              onChange={(_event, data) => onChange({ ...value, [field]: data.value })}
            />
          </Field>
        ))}
      </div>
    </div>
  );
}
