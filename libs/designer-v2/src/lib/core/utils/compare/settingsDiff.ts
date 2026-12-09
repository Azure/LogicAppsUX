import type { Settings } from '../../actions/bjsworkflow/settings';
import { SettingSectionName } from '../../state/setting/settingInterface';

export const SETTING_SECTION_KEYS: Partial<Record<SettingSectionName, Array<keyof Settings>>> = {
  [SettingSectionName.DATAHANDLING]: ['disableAutomaticDecompression', 'requestSchemaValidation'],
  [SettingSectionName.GENERAL]: [
    'splitOn',
    'splitOnConfiguration',
    'timeout',
    'count',
    'concurrency',
    'conditionExpressions',
    'invokerConnection',
    'shouldFailOperation',
    'singleInstance',
  ],
  [SettingSectionName.NETWORKING]: [
    'asynchronous',
    'disableAsyncPattern',
    'suppressWorkflowHeaders',
    'suppressWorkflowHeadersOnResponse',
    'requestOptions',
    'paging',
    'uploadChunk',
    'downloadChunkSize',
    'retryPolicy',
  ],
  [SettingSectionName.SECURITY]: ['secureInputs', 'secureOutputs', 'secureErrorResponse'],
  [SettingSectionName.TRACKING]: ['trackedProperties', 'correlation'],
};

const canonicalizeSettingValue = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return null;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalizeSettingValue);
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(val as Record<string, unknown>).sort()) {
      const child = (val as Record<string, unknown>)[key];
      if (child !== undefined) {
        out[key] = canonicalizeSettingValue(child);
      }
    }
    return out;
  }
  return val;
};

export const areRunAfterMapsEqual = (a: Record<string, string[]> | undefined, b: Record<string, string[]> | undefined): boolean => {
  const keysA = Object.keys(a ?? {}).sort();
  const keysB = Object.keys(b ?? {}).sort();
  if (keysA.length !== keysB.length) {
    return false;
  }
  return keysA.every((key, idx) => {
    if (key !== keysB[idx]) {
      return false;
    }
    const statusesA = [...(a?.[key] ?? [])].map((s) => s.toLowerCase()).sort();
    const statusesB = [...(b?.[key] ?? [])].map((s) => s.toLowerCase()).sort();
    return statusesA.length === statusesB.length && statusesA.every((status, sIdx) => status === statusesB[sIdx]);
  });
};

const RAW_SETTING_KEYS = new Set<keyof Settings>(['splitOnConfiguration', 'singleInstance']);

export const hasSectionSettingChanges = (
  beforeSettings: Settings | undefined,
  afterSettings: Settings | undefined,
  keys: Array<keyof Settings>
): boolean => {
  if (!beforeSettings || !afterSettings) {
    return false;
  }
  return keys.some((key) => {
    if (RAW_SETTING_KEYS.has(key)) {
      return JSON.stringify(canonicalizeSettingValue(beforeSettings[key])) !== JSON.stringify(canonicalizeSettingValue(afterSettings[key]));
    }
    const beforeItem = beforeSettings[key] as { isSupported?: boolean; value?: unknown } | undefined;
    const afterItem = afterSettings[key] as { isSupported?: boolean; value?: unknown } | undefined;
    if (!beforeItem?.isSupported && !afterItem?.isSupported) {
      return false;
    }
    return JSON.stringify(canonicalizeSettingValue(beforeItem?.value)) !== JSON.stringify(canonicalizeSettingValue(afterItem?.value));
  });
};

export const getChangedSettingSections = (
  beforeSettings: Settings | undefined,
  afterSettings: Settings | undefined,
  beforeRunAfter: Record<string, string[]> | undefined,
  afterRunAfter: Record<string, string[]> | undefined
): Set<SettingSectionName> => {
  const changed = new Set<SettingSectionName>();
  if (!areRunAfterMapsEqual(beforeRunAfter, afterRunAfter)) {
    changed.add(SettingSectionName.RUNAFTER);
  }
  for (const [section, keys] of Object.entries(SETTING_SECTION_KEYS)) {
    if (keys && hasSectionSettingChanges(beforeSettings, afterSettings, keys)) {
      changed.add(section as SettingSectionName);
    }
  }
  return changed;
};

export const hasNodeSettingsChanges = (
  beforeSettings: Settings | undefined,
  afterSettings: Settings | undefined,
  beforeRunAfter: Record<string, string[]> | undefined,
  afterRunAfter: Record<string, string[]> | undefined
): boolean => {
  return getChangedSettingSections(beforeSettings, afterSettings, beforeRunAfter, afterRunAfter).size > 0;
};
