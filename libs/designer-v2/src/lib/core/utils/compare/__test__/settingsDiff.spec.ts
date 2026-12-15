import { describe, expect, it } from 'vitest';
import type { Settings } from '../../../actions/bjsworkflow/settings';
import { SettingSectionName } from '../../../state/setting/settingInterface';
import { areRunAfterMapsEqual, getChangedSettingSections, hasNodeSettingsChanges } from '../settingsDiff';

describe('settingsDiff', () => {
  it('detects changed runAfter and settings sections', () => {
    const beforeSettings: Settings = {
      timeout: { isSupported: true, value: 'PT1M' },
      secureInputs: { isSupported: true, value: false },
    };
    const sameAfterSettings: Settings = {
      timeout: { isSupported: true, value: 'PT1M' },
      secureInputs: { isSupported: true, value: false },
    };
    const changedAfterSettings: Settings = {
      timeout: { isSupported: true, value: 'PT5M' },
      secureInputs: { isSupported: true, value: false },
    };

    expect(hasNodeSettingsChanges(beforeSettings, sameAfterSettings, { A: ['Succeeded'] }, { A: ['Succeeded'] })).toBe(false);

    const changedTimeout = getChangedSettingSections(beforeSettings, changedAfterSettings, { A: ['Succeeded'] }, { A: ['Succeeded'] });
    expect(changedTimeout.has(SettingSectionName.GENERAL)).toBe(true);
    expect(changedTimeout.has(SettingSectionName.RUNAFTER)).toBe(false);
    expect(hasNodeSettingsChanges(beforeSettings, changedAfterSettings, { A: ['Succeeded'] }, { A: ['Succeeded'] })).toBe(true);

    const changedRunAfter = getChangedSettingSections(
      beforeSettings,
      sameAfterSettings,
      { A: ['Succeeded'] },
      { A: ['Succeeded', 'Failed'] }
    );
    expect(changedRunAfter.has(SettingSectionName.RUNAFTER)).toBe(true);
    expect(hasNodeSettingsChanges(beforeSettings, sameAfterSettings, { A: ['Succeeded'] }, { A: ['Succeeded', 'Failed'] })).toBe(true);
  });

  it('compares runAfter maps order-insensitively', () => {
    expect(areRunAfterMapsEqual({ A: ['Succeeded', 'Failed'] }, { A: ['Failed', 'Succeeded'] })).toBe(true);
    expect(areRunAfterMapsEqual({ A: ['Succeeded'] }, { B: ['Succeeded'] })).toBe(false);
  });

  it('detects changes in raw Settings properties (splitOnConfiguration and singleInstance)', () => {
    const beforeSettings: Settings = {
      splitOnConfiguration: { correlation: { clientTrackingId: 'old-id' } },
      singleInstance: { isSupported: true, value: false } as any,
    };
    const sameAfterSettings: Settings = {
      splitOnConfiguration: { correlation: { clientTrackingId: 'old-id' } },
      singleInstance: { isSupported: true, value: false } as any,
    };
    const changedSplitOnConfig: Settings = {
      splitOnConfiguration: { correlation: { clientTrackingId: 'new-id' } },
      singleInstance: { isSupported: true, value: false } as any,
    };

    expect(hasNodeSettingsChanges(beforeSettings, sameAfterSettings, undefined, undefined)).toBe(false);
    const changedSections = getChangedSettingSections(beforeSettings, changedSplitOnConfig, undefined, undefined);
    expect(changedSections.has(SettingSectionName.GENERAL)).toBe(true);
    expect(hasNodeSettingsChanges(beforeSettings, changedSplitOnConfig, undefined, undefined)).toBe(true);
  });
});
