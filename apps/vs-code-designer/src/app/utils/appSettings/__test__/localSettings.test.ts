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
import { ProjectType, TargetFramework } from '@microsoft/vscode-extension-logic-apps';
import { addCustomCodeDotNetVersionSetting } from '../localSettings';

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
    mockContext = { telemetry: { properties: {} }, errorHandling: {} } as any;
  });

  afterEach(async () => {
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
    it.each([undefined, TargetFramework.Net8, TargetFramework.Net10, TargetFramework.NetFx])(
      'defaults new regular projects to .NET 10 with framework=%s and preserves unrelated settings',
      async (targetFramework) => {
        const values = {
          AzureWebJobsStorage: 'UseDevelopmentStorage=true',
          FUNCTIONS_WORKER_RUNTIME: 'dotnet',
          FUNCTIONS_INPROC_NET8_ENABLED: '1',
          MyCustomSetting: 'keep-me',
        };
        await writeExistingLocalSettings(values);

        await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.logicApp, targetFramework, true);

        expect(await readLocalSettings()).toEqual({
          IsEncrypted: false,
          Values: { ...values, LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0' },
        });
      }
    );

    it('preserves encryption when initializing a new regular project', async () => {
      await writeExistingLocalSettings({ ExistingSecret: 'encrypted-value' }, true);

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.logicApp, undefined, true);

      expect(await readLocalSettings()).toEqual({
        IsEncrypted: true,
        Values: { ExistingSecret: 'encrypted-value', LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0' },
      });
      expect(encryptionMockState.decryptCallCount).toBe(1);
      expect(encryptionMockState.encryptCallCount).toBe(2);
    });

    it.each([TargetFramework.Net10, TargetFramework.Net8, TargetFramework.NetFx, undefined])(
      'initializes a new codeful project to net10.0 for framework=%s',
      async (targetFramework) => {
        await writeExistingLocalSettings({ WORKFLOW_CODEFUL_ENABLED: 'true' });

        await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.codeful, targetFramework, true);

        expect((await readLocalSettings()).Values).toEqual({
          WORKFLOW_CODEFUL_ENABLED: 'true',
          LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
        });
      }
    );

    it.each([undefined, 'net8'])('does not backfill or overwrite an existing codeful project setting=%s', async (version) => {
      await writeExistingLocalSettings(version ? { LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: version } : {});
      const settingsPath = path.join(projectPath, 'local.settings.json');
      const before = await fse.readFile(settingsPath, 'utf8');

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.codeful, TargetFramework.Net10, false);

      expect(await fse.readFile(settingsPath, 'utf8')).toBe(before);
    });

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
      expect(encryptionMockState.encryptCallCount).toBe(2);
    });
  });

  describe('negative cases (no-op, must not modify local.settings.json)', () => {
    it.each([
      [ProjectType.rulesEngine, TargetFramework.Net10],
      [ProjectType.rulesEngine, undefined],
      [ProjectType.customCode, TargetFramework.NetFx],
      [ProjectType.customCode, undefined],
      [undefined, TargetFramework.Net10],
    ])('does not alter excluded new project type=%s framework=%s', async (projectType, targetFramework) => {
      await writeExistingLocalSettings({ Existing: 'keep-me' }, true);
      const settingsPath = path.join(projectPath, 'local.settings.json');
      const before = await fse.readFile(settingsPath, 'utf8');

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, projectType, targetFramework, true);

      expect(await fse.readFile(settingsPath, 'utf8')).toBe(before);
      expect(encryptionMockState.decryptCallCount).toBe(0);
      expect(encryptionMockState.encryptCallCount).toBe(0);
    });

    it.each([undefined, 'net8', 'net10.0'])('does not backfill or overwrite an existing regular project setting=%s', async (version) => {
      await writeExistingLocalSettings(version ? { LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: version } : {});
      const settingsPath = path.join(projectPath, 'local.settings.json');
      const before = await fse.readFile(settingsPath, 'utf8');

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, ProjectType.logicApp, TargetFramework.Net10);

      expect(await fse.readFile(settingsPath, 'utf8')).toBe(before);
    });

    it.each([
      ['rulesEngine', ProjectType.rulesEngine, TargetFramework.Net8],
      ['codeful', ProjectType.codeful, TargetFramework.Net10],
      ['existing logicApp (standard)', ProjectType.logicApp, TargetFramework.Net8],
    ])('does not add the setting for projectType=%s', async (_label, projectType, targetFramework) => {
      await writeExistingLocalSettings({ AzureWebJobsStorage: 'UseDevelopmentStorage=true' });

      await addCustomCodeDotNetVersionSetting(mockContext, projectPath, projectType, targetFramework);

      const localSettings = await readLocalSettings();
      expect(localSettings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBeUndefined();
      expect(localSettings.Values.AzureWebJobsStorage).toBe('UseDevelopmentStorage=true');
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
});
