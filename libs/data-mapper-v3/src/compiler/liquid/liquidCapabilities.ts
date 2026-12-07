export type LiquidSupportLevel = 'native' | 'emulated' | 'deferred' | 'unsupported';

export interface LiquidFunctoidSupport {
  level: LiquidSupportLevel;
  unsupportedReason?: string;
}

const native = new Set([
  102, 103, 105, 107, 108, 109, 110, 111, 115, 118, 119, 120, 121, 123, 124, 125, 311, 312, 313, 314, 315, 316, 317, 320, 321, 322, 323,
  374, 375, 376, 424, 474, 701, 706, 801, 9103, 9104, 9105, 9106, 9107, 9108, 9109, 9110, 9111, 9112, 9120, 9121, 9122, 9123, 9130, 9140,
  9150, 9151, 9152, 9153,
]);

const emulated = new Set([
  101, 104, 106, 112, 113, 114, 116, 318, 319, 324, 325, 326, 327, 328, 705, 802, 9101, 9102, 9124, 9125, 9126, 9154,
]);
const deferred = new Set([126, 127, 128, 129, 138, 703, 704, 800]);

export function getLiquidFunctoidSupport(id: number): LiquidFunctoidSupport {
  if (native.has(id)) {
    return { level: 'native' };
  }
  if (emulated.has(id)) {
    return { level: 'emulated' };
  }
  if (deferred.has(id)) {
    return {
      level: 'deferred',
      unsupportedReason: 'This functoid is not yet available in Liquid maps; perform this operation before the Transform JSON action.',
    };
  }
  return {
    level: 'unsupported',
    unsupportedReason: 'This functoid cannot be emitted safely for Liquid maps; perform this operation before the Transform JSON action.',
  };
}
