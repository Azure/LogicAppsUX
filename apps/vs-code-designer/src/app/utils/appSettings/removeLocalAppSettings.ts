/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { localSettingsFileName } from '../../../constants';
import { encryptLocalSettings } from '../../commands/appSettings/encryptLocalSettings';
import { writeFormattedJson } from '../fs';
import { parseJson } from '../parseJson';
import { getLocalSettingsJson } from './localSettings';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { ILocalSettingsJson } from '@microsoft/vscode-extension-logic-apps';
import * as fse from 'fs-extra';
import * as path from 'path';
import { Uri } from 'vscode';

export async function removeLocalAppSettings(context: IActionContext, projectPath: string, settingsToRemove: string[]): Promise<void> {
  const localSettingsPath = path.join(projectPath, localSettingsFileName);
  const existingContent = fse.existsSync(localSettingsPath) ? (await fse.readFile(localSettingsPath)).toString() : '';
  let wasEncrypted = false;
  if (/[^\s]/.test(existingContent)) {
    try {
      wasEncrypted = Boolean((parseJson(existingContent) as ILocalSettingsJson | undefined)?.IsEncrypted);
    } catch {
      // getLocalSettingsJson reports the repository-standard localized parse error below.
    }
  }
  const settings = await getLocalSettingsJson(context, projectPath);
  settings.Values ??= {};

  let changed = false;
  for (const key of settingsToRemove) {
    if (settings.Values[key] !== undefined) {
      delete settings.Values[key];
      changed = true;
    }
  }

  if (!changed) {
    return;
  }

  await writeFormattedJson(localSettingsPath, settings);
  if (wasEncrypted) {
    await encryptLocalSettings(Uri.file(localSettingsPath));
  }
}
