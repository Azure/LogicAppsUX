export interface FuncHostTerminalOwnership {
  matchingTerminalCount: number;
  selectedTerminalCurrent: boolean;
  activeTerminalCurrent: boolean;
  processIdMatches: boolean;
}

export interface FuncHostTerminalFindState {
  findValue: string;
  found: boolean;
}

export type FuncHostTerminalValidationSource = 'visible-find' | 'owned-buffer';

export function resolveFuncHostTerminalValidationSource(
  searchText: string,
  requiredText: readonly string[],
  visibleState: FuncHostTerminalFindState,
  terminalBufferText: string,
  ownership: FuncHostTerminalOwnership
): FuncHostTerminalValidationSource | undefined {
  if (visibleState.findValue === searchText && visibleState.found) {
    return 'visible-find';
  }
  if (
    ownership.matchingTerminalCount !== 1 ||
    !ownership.selectedTerminalCurrent ||
    !ownership.activeTerminalCurrent ||
    !ownership.processIdMatches
  ) {
    return undefined;
  }
  const compactBuffer = compactTerminalText(terminalBufferText);
  return requiredText.every((value) => compactBuffer.includes(compactTerminalText(value))) ? 'owned-buffer' : undefined;
}

export function compactTerminalText(value: string): string {
  return value.replace(/\s+/g, '');
}
