/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { isNullOrUndefined } from '@microsoft/logic-apps-shared';
import { autoRuntimeDependenciesPathSettingKey, defaultDotnetMajorVersion, dotnetDependencyName } from '../../../constants';
import { binariesExist, getLatestDotNetVersion } from '../../utils/binaries';
import { shouldCheckForDependencyUpdates } from '../../state/dependencies';
import { getDotNetCommand, getLocalDotNetVersionFromBinaries } from '../../utils/dotnet/dotnet';
import { getGlobalSetting } from '../../utils/vsCodeConfig/settings';
import { installDotNet } from './installDotNet';
import * as fs from 'fs';
import * as path from 'path';
import * as semver from 'semver';
import type { IActionContext } from '@microsoft/vscode-azext-utils';

export async function validateDotNetIsLatest(context: IActionContext, majorVersion?: string): Promise<void> {
  context.errorHandling.suppressDisplay = true;
  context.telemetry.properties.isActivationEvent = 'true';

  if (process.env.VSCODE_RUNNING_TESTS === '1' && process.env.LA_E2E_REQUIRE_STAGED_DOTNET === '1') {
    const runtimeRoot = process.env.LA_E2E_RUNTIME_DEPS_ROOT;
    if (!runtimeRoot || !path.isAbsolute(runtimeRoot)) {
      throw new Error('E2E staged .NET validation requires an absolute LA_E2E_RUNTIME_DEPS_ROOT');
    }
    const configuredRoot = getGlobalSetting<string>(autoRuntimeDependenciesPathSettingKey);
    const normalize = (value: string) => {
      const resolved = path.resolve(value);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    if (!configuredRoot || normalize(configuredRoot) !== normalize(runtimeRoot)) {
      throw new Error('E2E staged .NET validation requires autoRuntimeDependenciesPath to match the admitted test root');
    }
    const requiredVersions = (process.env.LA_E2E_STAGED_DOTNET_VERSIONS || '').split(',').filter(Boolean);
    if (requiredVersions.join(',') !== '6.0.428,8.0.428,10.0.405') {
      throw new Error(`Unexpected E2E staged .NET version contract: ${requiredVersions.join(',')}`);
    }
    const sdkRoot = path.join(runtimeRoot, dotnetDependencyName, 'sdk');
    for (const version of requiredVersions) {
      const versionRoot = path.join(sdkRoot, version);
      if (!fs.existsSync(versionRoot) || !fs.statSync(versionRoot).isDirectory()) {
        throw new Error(`Admitted E2E .NET SDK ${version} is missing from ${sdkRoot}`);
      }
    }
    context.telemetry.properties.dotnetVersionSource = 'e2e-admitted';
    context.telemetry.properties.binariesExist = 'true';
    context.telemetry.properties.binaryCommand = getDotNetCommand();
    return;
  }

  if (!majorVersion) {
    context.telemetry.properties.dotnetVersionSource = 'fallback';
    majorVersion = defaultDotnetMajorVersion;
  }

  const majorVersions = majorVersion.split(',');

  const binaries = await binariesExist(dotnetDependencyName);
  context.telemetry.properties.binariesExist = `${binaries}`;

  if (binaries) {
    for (const version of majorVersions) {
      const localVersion: string | null = await getLocalDotNetVersionFromBinaries(version);
      if (isNullOrUndefined(localVersion)) {
        await installDotNet(context, version);
      } else {
        context.telemetry.properties.localVersion = localVersion;
        // Throttle: only re-check the newest published version once per window (see
        // shouldCheckForDependencyUpdates). Missing/unrunnable SDKs are still reinstalled above.
        if (shouldCheckForDependencyUpdates()) {
          const newestVersion: string | undefined = await getLatestDotNetVersion(context, version);

          if (semver.major(newestVersion) === semver.major(localVersion) && semver.gt(newestVersion, localVersion)) {
            context.telemetry.properties.outOfDateDotNet = 'true';
            await installDotNet(context, version);
          }
        }
      }
    }
  } else {
    for (const version of majorVersions) {
      await installDotNet(context, version);
    }
  }
  context.telemetry.properties.binaryCommand = `${getDotNetCommand()}`;
}
