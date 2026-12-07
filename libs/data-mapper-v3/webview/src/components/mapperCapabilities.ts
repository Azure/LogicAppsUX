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

export function getFunctoidUnavailableReason(
  functoid: Pick<FunctoidSummary, 'liquidOnly' | 'liquidSupport'>,
  mode: MapperMode
): string | undefined {
  if (isFunctoidAvailableInMode(functoid, mode)) {
    return undefined;
  }
  if (mode === 'mixed') {
    return 'JSON and XML schemas cannot be mixed in one map.';
  }
  if (functoid.liquidOnly) {
    return 'Available only for JSON-to-JSON Liquid maps.';
  }
  if (mode === 'liquid') {
    return (
      functoid.liquidSupport?.unsupportedReason ??
      (functoid.liquidSupport?.level === 'deferred'
        ? 'Not yet supported in JSON-to-JSON Liquid maps.'
        : 'Not supported in JSON-to-JSON Liquid maps.')
    );
  }
  return undefined;
}
