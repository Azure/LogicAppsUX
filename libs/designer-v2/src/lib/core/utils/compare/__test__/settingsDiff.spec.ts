import { describe, expect, it } from 'vitest';
import type { Settings } from '../../../actions/bjsworkflow/settings';
import { SettingSectionName } from '../../../state/setting/settingInterface';
import { buildSettingSectionRevertPatch } from '../../../../ui/settings';
import { areRunAfterMapsEqual, getChangedSettingSections, hasNodeSettingsChanges } from '../settingsDiff';

describe('settingsDiff', () => {
  it.each([
    ['operation', 'Removed', "@outputs('Removed')"],
    ['variable', 'removed', "@{variables('Removed')}"],
    ['parameter', 'removed', "@concat('prefix', parameters('Removed'))"],
  ] as const)('does not restore a setting with a missing %s', (kind, name, reference) => {
    const baseline = { trackedProperties: { isSupported: true, value: { marker: reference } } };
    const draft = { trackedProperties: { isSupported: true, value: { marker: 'draft' } } };
    const isMissing = (referenceKind: string, referenceName: string) => referenceKind === kind && referenceName === name;

    expect(buildSettingSectionRevertPatch(SettingSectionName.TRACKING, baseline, draft, isMissing)).toBeUndefined();
    expect(buildSettingSectionRevertPatch(SettingSectionName.TRACKING, baseline, draft, () => false)).toEqual(baseline);
  });

  it('does not re-enable Split On with a missing dependency, even if the disabled value was retained', () => {
    const value = "@parameters('removed')";
    const baseline = { splitOn: { isSupported: true, value: { enabled: true, value } } };
    const draft = { splitOn: { isSupported: true, value: { enabled: false, value } } };
    const isMissing = (kind: string, name: string) => kind === 'parameter' && name === 'removed';

    expect(buildSettingSectionRevertPatch(SettingSectionName.GENERAL, baseline, draft, isMissing)).toBeUndefined();
    expect(buildSettingSectionRevertPatch(SettingSectionName.GENERAL, draft, baseline, isMissing)).toEqual(draft);
  });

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
