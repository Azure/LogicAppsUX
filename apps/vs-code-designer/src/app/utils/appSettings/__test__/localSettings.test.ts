/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Use the real fs-extra implementation so we can verify actual local.settings.json writes on disk,
// overriding the lightweight fs-extra mock installed by the global test-setup.ts.
vi.unmock('fs-extra');

const encryptionMockState = vi.hoisted(() => ({ decryptCallCount: 0, encryptCallCount: 0 }));
vi.mock('../../../commands/appSettings/decryptLocalSettings', () => ({
  decryptLocalSettings: vi.fn(async (uri) => {
    const fse = await import('fs-extra');
    const settings = await fse.readJson(uri.fsPath);
    encryptionMockState.decryptCallCount += 1;
    settings.IsEncrypted = false;
    await fse.writeJson(uri.fsPath, settings);
  }),
}));
vi.mock('../../../commands/appSettings/encryptLocalSettings', () => ({
  encryptLocalSettings: vi.fn(async (uri) => {
    const fse = await import('fs-extra');
    const settings = await fse.readJson(uri.fsPath);
    encryptionMockState.encryptCallCount += 1;
    settings.IsEncrypted = true;
    await fse.writeJson(uri.fsPath, settings);
  }),
}));

import * as fse from 'fs-extra';
import * as path from 'path';
import { DialogResponses } from '@microsoft/vscode-azext-utils';
import { MismatchBehavior, ProjectType, TargetFramework } from '@microsoft/vscode-extension-logic-apps';
import {
  addCustomCodeDotNetVersionSetting,
  getAzureWebJobsStorage,
  getLocalSettingsJson,
  removeAppKindFromLocalSettings,
  removeLocalAppSettings,
  setLocalAppSetting,
} from '../localSettings';

describe('localSettings - addCustomCodeDotNetVersionSetting', () => {
  let tempDir: string;
  let projectPath: string;
  let mockContext: any;

  beforeEach(async () => {
    encryptionMockState.decryptCallCount = 0;
    encryptionMockState.encryptCallCount = 0;
    const tmpBase = process.env.TEMP || process.env.TMP || process.cwd();
    tempDir = await fse.mkdtemp(path.join(tmpBase, 'logic-apps-localsettings-test-'));
    projectPath = path.join(tempDir, 'TestLogicApp');
    await fse.ensureDir(projectPath);
    mockContext = {
      telemetry: { properties: {} },
      errorHandling: {},
      ui: { showWarningMessage: vi.fn() },
    } as any;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fse.remove(tempDir);
  });

  const writeExistingLocalSettings = async (values: Record<string, string>, isEncrypted = false) => {
    await fse.writeJson(path.join(projectPath, 'local.settings.json'), {
      IsEncrypted: isEncrypted,
      Values: values,
    });
  };

  const readLocalSettings = async () => fse.readJson(path.join(projectPath, 'local.settings.json'));

  describe('positive cases', () => {
    it('writes LOGIC_APPS_CUSTOMCODE_DOTNETVERSION="net8" for customCode + Net8', async () => {
      await writeExistingLocalSettings({ AzureWebJobsStorage: 'UseDevelopmentStorage=true' });

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.Net8);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net8');
    });

    it('writes LOGIC_APPS_CUSTOMCODE_DOTNETVERSION="net10.0" for customCode + Net10', async () => {
      await writeExistingLocalSettings({ AzureWebJobsStorage: 'UseDevelopmentStorage=true' });

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.Net10);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
    });

    it('preserves unrelated existing app settings (merge behavior via addOrUpdateLocalAppSettings)', async () => {
      await writeExistingLocalSettings({
        AzureWebJobsStorage: 'UseDevelopmentStorage=true',
        FUNCTIONS_WORKER_RUNTIME: 'node',
        MyCustomSetting: 'someValue',
      });

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.Net8);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.AzureWebJobsStorage).toBe('UseDevelopmentStorage=true');
      expect(localSettings.Values.FUNCTIONS_WORKER_RUNTIME).toBe('node');
      expect(localSettings.Values.MyCustomSetting).toBe('someValue');
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net8');
    });

    it('overwrites a stale LOGIC_APPS_CUSTOMCODE_DOTNETVERSION value when the target framework changes', async () => {
      await writeExistingLocalSettings({ LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net8' });

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.Net10);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
    });

    it('writes to the authoritative projectPath and not any derived path', async () => {
      await writeExistingLocalSettings({});

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.Net8);

      // The setting must land in <projectPath>/local.settings.json exactly.
      expect(await fse.pathExists(path.join(projectPath, 'local.settings.json'))).toBe(true);
      // No local.settings.json should have been created in a sibling/derived "Functions" folder.
      expect(await fse.pathExists(path.join(tempDir, 'Functions', 'local.settings.json'))).toBe(false);
      expect(await fse.pathExists(path.join(tempDir, 'local.settings.json'))).toBe(false);
    });

    it('re-encrypts an existing encrypted local.settings.json after merging the custom-code version', async () => {
      await writeExistingLocalSettings({ ExistingSecret: 'encrypted-value' }, true);

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.Net10);

      const localSettings = await readLocalSettings();
      expect(localSettings.IsEncrypted).toBe(true);
      expect(localSettings.Values.ExistingSecret).toBe('encrypted-value');
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
      expect(encryptionMockState.decryptCallCount).toBe(1);
      expect(encryptionMockState.encryptCallCount).toBe(1);
    });
  });

  describe('negative cases (no-op, must not modify local.settings.json)', () => {
    it.each([
      [ProjectType.rulesEngine, TargetFramework.Net10],
      [ProjectType.rulesEngine, undefined],
      [ProjectType.logicApp, TargetFramework.Net10],
      [ProjectType.codeful, TargetFramework.Net10],
      [ProjectType.customCode, TargetFramework.NetFx],
      [ProjectType.customCode, undefined],
      [undefined, TargetFramework.Net10],
    ])('does not alter excluded project type=%s framework=%s', async (projectType, targetFramework) => {
      await writeExistingLocalSettings({ Existing: 'keep-me' }, true);
      const settingsPath = path.join(projectPath, 'local.settings.json');
      const before = await fse.readFile(settingsPath, 'utf8');

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, projectType, targetFramework);

      expect(await fse.readFile(settingsPath, 'utf8')).toBe(before);
      expect(encryptionMockState.decryptCallCount).toBe(0);
      expect(encryptionMockState.encryptCallCount).toBe(0);
    });

    it('does not add the setting for customCode + NetFx (net472)', async () => {
      await writeExistingLocalSettings({});

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, TargetFramework.NetFx);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
    });

    it('does not add the setting when targetFramework is undefined', async () => {
      await writeExistingLocalSettings({});

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.customCode, undefined);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
    });

    it('does not add the setting when projectType is undefined', async () => {
      await writeExistingLocalSettings({});

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, undefined, TargetFramework.Net8);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
    });

    it('does not create a local.settings.json file at all when it did not previously exist and inputs are a no-op', async () => {
      // No pre-existing local.settings.json for this case.
      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.rulesEngine, TargetFramework.Net8);

      expect(await fse.pathExists(path.join(projectPath, 'local.settings.json'))).toBe(false);
    });
  });

  describe('removeLocalAppSettings', () => {
    it('removes selected settings while preserving unrelated values', async () => {
      await writeExistingLocalSettings({
        Existing: 'keep-me',
        LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
      });

      await removeLocalAppSettings(mockContext, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

      expect(await readLocalSettings()).toEqual({
        IsEncrypted: false,
        Values: { Existing: 'keep-me' },
      });
    });

    it('does not rewrite when none of the requested settings exist', async () => {
      await writeExistingLocalSettings({ Existing: 'keep-me' });
      const settingsPath = path.join(projectPath, 'local.settings.json');
      const before = await fse.readFile(settingsPath, 'utf8');

      await removeLocalAppSettings(mockContext, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

      expect(await fse.readFile(settingsPath, 'utf8')).toBe(before);
    });

    it('does not create a missing settings file', async () => {
      await removeLocalAppSettings(mockContext, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

      expect(await fse.pathExists(path.join(projectPath, 'local.settings.json'))).toBe(false);
    });

    it('preserves the standard parse error for malformed settings', async () => {
      const settingsPath = path.join(projectPath, 'local.settings.json');
      await fse.writeFile(settingsPath, '{ malformed');

      await expect(removeLocalAppSettings(mockContext, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION'])).rejects.toThrow(
        'Failed to parse'
      );
      expect(await fse.readFile(settingsPath, 'utf8')).toBe('{ malformed');
    });

    it('re-encrypts encrypted settings after removal', async () => {
      await writeExistingLocalSettings(
        {
          Existing: 'keep-me',
          LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
        },
        true
      );

      await removeLocalAppSettings(mockContext, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

      expect(await readLocalSettings()).toEqual({
        IsEncrypted: true,
        Values: { Existing: 'keep-me' },
      });
      expect(encryptionMockState.decryptCallCount).toBe(1);
      expect(encryptionMockState.encryptCallCount).toBe(1);
    });
  });

  describe('shared local settings utilities', () => {
    it('reads and restores an encrypted settings file', async () => {
      await writeExistingLocalSettings({ Existing: 'value' }, true);

      const settings = await getLocalSettingsJson(mockContext, projectPath);

      expect(settings.Values).toEqual({ Existing: 'value' });
      expect(encryptionMockState.decryptCallCount).toBe(1);
      expect(encryptionMockState.encryptCallCount).toBe(1);
      expect((await readLocalSettings()).IsEncrypted).toBe(true);
    });

    it('sets a new local app setting', async () => {
      await writeExistingLocalSettings({ Existing: 'keep-me' });

      await setLocalAppSetting(mockContext, projectPath, 'NewSetting', 'new-value');

      expect((await readLocalSettings()).Values).toEqual({
        Existing: 'keep-me',
        NewSetting: 'new-value',
      });
    });

    it('preserves an existing setting when mismatch behavior is DontChange', async () => {
      await writeExistingLocalSettings({ Existing: 'original' });

      await setLocalAppSetting(mockContext, projectPath, 'Existing', 'replacement', MismatchBehavior.DontChange);

      expect((await readLocalSettings()).Values.Existing).toBe('original');
    });

    it('prompts before replacing an existing setting', async () => {
      await writeExistingLocalSettings({ Existing: 'original' });
      vi.mocked(mockContext.ui.showWarningMessage).mockResolvedValue(DialogResponses.yes);

      await setLocalAppSetting(mockContext, projectPath, 'Existing', 'replacement');

      expect(mockContext.ui.showWarningMessage).toHaveBeenCalled();
      expect((await readLocalSettings()).Values.Existing).toBe('replacement');
    });

    it('returns AzureWebJobsStorage from the environment before reading the file', async () => {
      vi.stubEnv('AzureWebJobsStorage', 'environment-storage');

      expect(await getAzureWebJobsStorage(mockContext, projectPath)).toBe('environment-storage');
    });

    it('returns AzureWebJobsStorage from local.settings.json', async () => {
      await writeExistingLocalSettings({ AzureWebJobsStorage: 'file-storage' });

      expect(await getAzureWebJobsStorage(mockContext, projectPath)).toBe('file-storage');
    });

    it('removes APP_KIND while preserving other settings', async () => {
      await writeExistingLocalSettings({ APP_KIND: 'workflowapp', Existing: 'keep-me' });

      await removeAppKindFromLocalSettings(projectPath, mockContext);

      expect((await readLocalSettings()).Values).toEqual({ Existing: 'keep-me' });
    });
  });
});
