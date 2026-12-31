/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { ext } from '../../../extensionVariables';
import { dependencyUpdateCheckIntervalMs, lastDependencyUpdateCheckKey } from '../../../constants';
import { recordDependencyUpdateCheck, shouldCheckForDependencyUpdates } from '../dependencies';

describe('dependencies', () => {
  let globalStateGet: Mock;
  let globalStateUpdate: Mock;
  let originalStrictValidation: string | undefined;
  let originalDisableUpdateCheck: string | undefined;
  let originalVscodeRunningTests: string | undefined;

  beforeEach(() => {
    originalStrictValidation = process.env.LA_E2E_STRICT_DEPENDENCY_VALIDATION;
    originalDisableUpdateCheck = process.env.LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK;
    originalVscodeRunningTests = process.env.VSCODE_RUNNING_TESTS;
    delete process.env.LA_E2E_STRICT_DEPENDENCY_VALIDATION;
    delete process.env.LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK;
    process.env.VSCODE_RUNNING_TESTS = '1';
    globalStateGet = vi.fn();
    globalStateUpdate = vi.fn().mockResolvedValue(undefined);
    (ext as any).context = {
      globalState: {
        get: globalStateGet,
        update: globalStateUpdate,
      },
    };
  });

  afterEach(() => {
    if (originalStrictValidation === undefined) {
      delete process.env.LA_E2E_STRICT_DEPENDENCY_VALIDATION;
    } else {
      process.env.LA_E2E_STRICT_DEPENDENCY_VALIDATION = originalStrictValidation;
    }
    if (originalDisableUpdateCheck === undefined) {
      delete process.env.LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK;
    } else {
      process.env.LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK = originalDisableUpdateCheck;
    }
    if (originalVscodeRunningTests === undefined) {
      delete process.env.VSCODE_RUNNING_TESTS;
    } else {
      process.env.VSCODE_RUNNING_TESTS = originalVscodeRunningTests;
    }
  });

  it('deterministically disables network update checks for admitted E2E runtimes', () => {
    process.env.LA_E2E_DISABLE_DEPENDENCY_UPDATE_CHECK = '1';
    globalStateGet.mockReturnValue(undefined);
    expect(shouldCheckForDependencyUpdates()).toBe(false);
    expect(globalStateGet).not.toHaveBeenCalled();
  });

  describe.each([undefined, '0', '1'])('shouldCheckForDependencyUpdates with strict validation %s', (strictValidation) => {
    beforeEach(() => {
      if (strictValidation !== undefined) {
        process.env.LA_E2E_STRICT_DEPENDENCY_VALIDATION = strictValidation;
      }
    });

    it('returns true when no timestamp has been recorded', () => {
      globalStateGet.mockReturnValue(undefined);
      expect(shouldCheckForDependencyUpdates()).toBe(true);
      expect(globalStateGet).toHaveBeenCalledWith(lastDependencyUpdateCheckKey);
    });

    it('returns true when the stored value is not a number', () => {
      globalStateGet.mockReturnValue('not-a-number');
      expect(shouldCheckForDependencyUpdates()).toBe(true);
    });

    it('returns true when the stored value is NaN', () => {
      globalStateGet.mockReturnValue(Number.NaN);
      expect(shouldCheckForDependencyUpdates()).toBe(true);
    });

    it('returns true when more than the interval has elapsed', () => {
      const now = 1_000_000_000_000;
      globalStateGet.mockReturnValue(now - dependencyUpdateCheckIntervalMs - 1);
      expect(shouldCheckForDependencyUpdates(now)).toBe(true);
    });

    it('returns true when exactly the interval has elapsed', () => {
      const now = 1_000_000_000_000;
      globalStateGet.mockReturnValue(now - dependencyUpdateCheckIntervalMs);
      expect(shouldCheckForDependencyUpdates(now)).toBe(true);
    });

    it('returns false when less than the interval has elapsed', () => {
      const now = 1_000_000_000_000;
      globalStateGet.mockReturnValue(now - 1000);
      expect(shouldCheckForDependencyUpdates(now)).toBe(false);
    });

    it('returns false when the recorded timestamp is in the future', () => {
      const now = 1_000_000_000_000;
      globalStateGet.mockReturnValue(now + 1000);
      expect(shouldCheckForDependencyUpdates(now)).toBe(false);
    });

    it('returns true when ext.context is undefined', () => {
      (ext as any).context = undefined;
      expect(shouldCheckForDependencyUpdates()).toBe(true);
    });
  });

  describe('recordDependencyUpdateCheck', () => {
    it('persists the provided timestamp to global state', async () => {
      const now = 1_234_567_890;
      await recordDependencyUpdateCheck(now);
      expect(globalStateUpdate).toHaveBeenCalledWith(lastDependencyUpdateCheckKey, now);
    });

    it('does not throw when ext.context is undefined', async () => {
      (ext as any).context = undefined;
      await expect(recordDependencyUpdateCheck(123)).resolves.toBeUndefined();
    });
  });
});
