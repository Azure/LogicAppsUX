import { type DropdownProps, makeStyles, tokens } from '@fluentui/react-components';

export const schemaPickerPositioning = {
  source: { align: 'start', matchTargetSize: undefined },
  target: { align: 'end', matchTargetSize: undefined },
} satisfies Record<'source' | 'target', DropdownProps['positioning']>;

export const useSchemaPickerStyles = makeStyles({
  picker: { width: '100%', minWidth: 0, boxSizing: 'border-box' },
  button: { minWidth: 0 },
  text: { display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  listbox: { width: 'max-content', minWidth: 0 },
  option: { fontSize: tokens.fontSizeBase200, whiteSpace: 'normal', overflowWrap: 'anywhere' },
});
