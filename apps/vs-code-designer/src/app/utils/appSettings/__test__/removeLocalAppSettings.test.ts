/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { removeLocalAppSettings } from '../removeLocalAppSettings';

describe('removeLocalAppSettings', () => {
  let tempDir: string;
  let projectPath: string;
  const context = { telemetry: { properties: {} }, errorHandling: {} } as any;

  beforeEach(async () => {
    encryptionMockState.decryptCallCount = 0;
    encryptionMockState.encryptCallCount = 0;
    const tmpBase = process.env.TEMP || process.env.TMP || process.cwd();
    tempDir = await fse.mkdtemp(path.join(tmpBase, 'logic-apps-remove-localsettings-test-'));
    projectPath = path.join(tempDir, 'TestLogicApp');
    await fse.ensureDir(projectPath);
  });

  afterEach(async () => {
    await fse.remove(tempDir);
  });

  it('removes selected settings while preserving unrelated values', async () => {
    await fse.writeJson(path.join(projectPath, 'local.settings.json'), {
      IsEncrypted: false,
      Values: {
        Existing: 'keep-me',
        LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
      },
    });

    await removeLocalAppSettings(context, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

    expect(await fse.readJson(path.join(projectPath, 'local.settings.json'))).toEqual({
      IsEncrypted: false,
      Values: { Existing: 'keep-me' },
    });
  });

  it('does not rewrite when none of the requested settings exist', async () => {
    const settingsPath = path.join(projectPath, 'local.settings.json');
    await fse.writeJson(settingsPath, {
      IsEncrypted: false,
      Values: { Existing: 'keep-me' },
    });
    const before = await fse.readFile(settingsPath, 'utf8');

    await removeLocalAppSettings(context, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

    expect(await fse.readFile(settingsPath, 'utf8')).toBe(before);
  });

  it('preserves the standard parse error for malformed settings', async () => {
    const settingsPath = path.join(projectPath, 'local.settings.json');
    await fse.writeFile(settingsPath, '{ malformed');

    await expect(removeLocalAppSettings(context, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION'])).rejects.toThrow('Failed to parse');
    expect(await fse.readFile(settingsPath, 'utf8')).toBe('{ malformed');
  });

  it('re-encrypts encrypted settings after removal', async () => {
    await fse.writeJson(path.join(projectPath, 'local.settings.json'), {
      IsEncrypted: true,
      Values: {
        Existing: 'keep-me',
        LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
      },
    });

    await removeLocalAppSettings(context, projectPath, ['LOGIC_APPS_CUSTOMCODE_DOTNETVERSION']);

    expect(await fse.readJson(path.join(projectPath, 'local.settings.json'))).toEqual({
      IsEncrypted: true,
      Values: { Existing: 'keep-me' },
    });
    expect(encryptionMockState.decryptCallCount).toBe(1);
    expect(encryptionMockState.encryptCallCount).toBe(2);
  });
});
