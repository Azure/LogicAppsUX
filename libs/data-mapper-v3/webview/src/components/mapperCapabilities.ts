import type { FunctoidSummary, MapperMode } from '../../../src/protocol/mapEditorProtocol';

export function isFunctoidAvailableInMode(functoid: Pick<FunctoidSummary, 'liquidOnly' | 'liquidSupport'>, mode: MapperMode): boolean {
  if (mode === 'mixed') {
    return false;
  }
  if (mode !== 'liquid') {
    return !functoid.liquidOnly;
  }
  return functoid.liquidSupport?.level !== 'unsupported' && functoid.liquidSupport?.level !== 'deferred';
}

// Before both schemas are loaded the mode is unknown, so preserve the unfiltered palette.
export function isFunctoidVisibleInPalette(functoid: Pick<FunctoidSummary, 'liquidOnly' | 'liquidSupport'>, mode: MapperMode): boolean {
  return mode === 'incomplete' || isFunctoidAvailableInMode(functoid, mode);
}
