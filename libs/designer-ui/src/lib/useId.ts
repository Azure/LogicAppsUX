import * as React from 'react';

let nextId = 0;

export function useId(prefix = 'id__', providedId?: string): string {
  const ref = React.useRef<string | undefined>(providedId);
  if (!ref.current) {
    ref.current = `${prefix}${nextId++}`;
  }
  return ref.current;
}
