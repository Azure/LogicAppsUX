import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoRuntimeDependenciesPathSettingKey, dotnetDependencyName } from '../../../../constants';
import { binariesExist, getLatestDotNetVersion } from '../../../utils/binaries';
import { shouldCheckForDependencyUpdates } from '../../../state/dependencies';
import { getDotNetCommand, getLocalDotNetVersionFromBinaries } from '../../../utils/dotnet/dotnet';
import { installDotNet } from '../installDotNet';
import { validateDotNetIsLatest } from '../validateDotNetIsLatest';
import { getGlobalSetting } from '../../../utils/vsCodeConfig/settings';
import * as fs from 'fs';
import * as path from 'path';

const createContext = (): IActionContext =>
  ({
    telemetry: { properties: {}, measurements: {}, suppressIfSuccessful: false, suppressAll: false },
    errorHandling: { suppressDisplay: false, rethrow: false, issueProperties: {} },
    ui: {} as any,
    valuesToMask: [],
  }) as unknown as IActionContext;

vi.mock('../../../utils/binaries', () => ({
  binariesExist: vi.fn(),
  getLatestDotNetVersion: vi.fn(),
}));

vi.mock('../../../state/dependencies', () => ({
  shouldCheckForDependencyUpdates: vi.fn(),
}));

vi.mock('../../../utils/dotnet/dotnet', () => ({
  getDotNetCommand: vi.fn(),
  getLocalDotNetVersionFromBinaries: vi.fn(),
}));

vi.mock('../installDotNet', () => ({
  installDotNet: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('fs')>()) }));

vi.mock('../../../utils/vsCodeConfig/settings', () => ({
  getGlobalSetting: vi.fn(),
}));

describe('validateDotNetIsLatest', () => {
  let context: IActionContext;
  const roots: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    context = createContext();
    vi.mocked(getDotNetCommand).mockReturnValue('dotnet');
    // Default to performing update checks; throttled behavior is covered explicitly below.
    vi.mocked(shouldCheckForDependencyUpdates).mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it('uses the admitted product-visible root and never installs when the normal user DotNetSDK is absent', async () => {
    const root = fs.mkdtempSync(path.join(path.resolve(process.env.TEMP || process.cwd()), 'validate-e2e-dotnet-'));
    roots.push(root);
    for (const version of ['6.0.428', '8.0.428', '10.0.405']) {
      fs.mkdirSync(path.join(root, 'DotNetSDK', 'sdk', version), { recursive: true });
    }
    vi.stubEnv('VSCODE_RUNNING_TESTS', '1');
    vi.stubEnv('LA_E2E_REQUIRE_STAGED_DOTNET', '1');
    vi.stubEnv('LA_E2E_RUNTIME_DEPS_ROOT', root);
    vi.stubEnv('LA_E2E_STAGED_DOTNET_VERSIONS', '6.0.428,8.0.428,10.0.405');
    vi.mocked(getGlobalSetting).mockImplementation((key: string) =>
      key === autoRuntimeDependenciesPathSettingKey ? (root as any) : undefined
    );
    vi.mocked(getDotNetCommand).mockReturnValue(path.join(root, 'DotNetSDK', process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'));

    await validateDotNetIsLatest(context, '6,8,10');

    expect(installDotNet).not.toHaveBeenCalled();
    expect(binariesExist).not.toHaveBeenCalled();
    expect(getLatestDotNetVersion).not.toHaveBeenCalled();
    expect(getLocalDotNetVersionFromBinaries).not.toHaveBeenCalled();
    expect(context.telemetry.properties.dotnetVersionSource).toBe('e2e-admitted');
  });

  it('installs without checking GitHub latest version when binaries are missing', async () => {
    vi.mocked(binariesExist).mockResolvedValue(false);

    await validateDotNetIsLatest(context, '8');

    expect(binariesExist).toHaveBeenCalledWith(dotnetDependencyName);
    expect(installDotNet).toHaveBeenCalledWith(context, '8');
    expect(getLocalDotNetVersionFromBinaries).not.toHaveBeenCalled();
    expect(getLatestDotNetVersion).not.toHaveBeenCalled();
    expect(context.telemetry.properties.binariesExist).toBe('false');
  });

  it('checks latest version when binaries are present and local version exists', async () => {
    vi.mocked(binariesExist).mockResolvedValue(true);
    vi.mocked(getLocalDotNetVersionFromBinaries).mockResolvedValue('8.0.318');
    vi.mocked(getLatestDotNetVersion).mockResolvedValue('8.0.318');

    await validateDotNetIsLatest(context, '8');

    expect(getLocalDotNetVersionFromBinaries).toHaveBeenCalledWith('8');
    expect(getLatestDotNetVersion).toHaveBeenCalledWith(context, '8');
    expect(installDotNet).not.toHaveBeenCalled();
    expect(context.telemetry.properties.binariesExist).toBe('true');
  });

  it('skips the GitHub latest-version lookup when the update check is throttled', async () => {
    vi.mocked(shouldCheckForDependencyUpdates).mockReturnValue(false);
    vi.mocked(binariesExist).mockResolvedValue(true);
    vi.mocked(getLocalDotNetVersionFromBinaries).mockResolvedValue('8.0.318');

    await validateDotNetIsLatest(context, '8');

    // The local presence check still runs, but the network "is there a newer version?" lookup is skipped.
    expect(getLocalDotNetVersionFromBinaries).toHaveBeenCalledWith('8');
    expect(getLatestDotNetVersion).not.toHaveBeenCalled();
    expect(installDotNet).not.toHaveBeenCalled();
  });

  it('reinstalls a missing local version even when the update check is throttled', async () => {
    vi.mocked(shouldCheckForDependencyUpdates).mockReturnValue(false);
    vi.mocked(binariesExist).mockResolvedValue(true);
    vi.mocked(getLocalDotNetVersionFromBinaries).mockResolvedValue(null);

    await validateDotNetIsLatest(context, '8');

    // A present-but-unrunnable SDK must still be reinstalled regardless of the throttle.
    expect(installDotNet).toHaveBeenCalledWith(context, '8');
    expect(getLatestDotNetVersion).not.toHaveBeenCalled();
  });

  it('does not throw when majorVersion is undefined (CDN feed unavailable)', async () => {
    vi.mocked(binariesExist).mockResolvedValue(true);
    vi.mocked(getLocalDotNetVersionFromBinaries).mockResolvedValue('10.0.403');
    vi.mocked(getLatestDotNetVersion).mockResolvedValue('10.0.403');

    await expect(validateDotNetIsLatest(context, undefined)).resolves.not.toThrow();
    expect(getLocalDotNetVersionFromBinaries).toHaveBeenCalledWith('10');
    expect(context.telemetry.properties.dotnetVersionSource).toBe('fallback');
  });

  it('installs .NET 10 by default when the CDN feed and binaries are unavailable', async () => {
    vi.mocked(binariesExist).mockResolvedValue(false);

    await validateDotNetIsLatest(context);

    expect(installDotNet).toHaveBeenCalledExactlyOnceWith(context, '10');
  });

  it('installs the default .NET 10 SDK when only older SDKs are present', async () => {
    vi.mocked(binariesExist).mockResolvedValue(true);
    vi.mocked(getLocalDotNetVersionFromBinaries).mockResolvedValue(null);

    await validateDotNetIsLatest(context);

    expect(getLocalDotNetVersionFromBinaries).toHaveBeenCalledWith('10');
    expect(installDotNet).toHaveBeenCalledExactlyOnceWith(context, '10');
  });
});
