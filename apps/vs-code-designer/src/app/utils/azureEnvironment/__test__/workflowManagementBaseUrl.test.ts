import { getConfiguredAzureEnv } from '@microsoft/vscode-azext-azureauth';
import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { workflowManagementBaseURIKey } from '../../../../constants';
import { ext } from '../../../../extensionVariables';
import { addOrUpdateLocalAppSettings, getLocalSettingsJson } from '../../appSettings/localSettings';
import { resolveWorkflowManagementBaseUrl, WorkflowManagementBaseUrlError } from '../workflowManagementBaseUrl';

vi.mock('../../../../localize', () => ({
  localize: (_key: string, message: string, ...args: unknown[]) =>
    message.replace(/{(\d+)}/g, (_match, index) => String(args[Number(index)] ?? '')),
}));

vi.mock('../../appSettings/localSettings', () => ({
  addOrUpdateLocalAppSettings: vi.fn(),
  getLocalSettingsJson: vi.fn(),
}));

const clouds = {
  public: { name: 'AzureCloud', resourceManagerEndpointUrl: 'https://management.azure.com/' },
  china: { name: 'AzureChinaCloud', resourceManagerEndpointUrl: 'https://management.chinacloudapi.cn' },
  usGov: { name: 'AzureUSGovernment', resourceManagerEndpointUrl: 'https://management.usgovcloudapi.net' },
  custom: { name: 'ContosoCloud', resourceManagerEndpointUrl: 'https://management.contoso-cloud.example/' },
};

const projectPath = 'D:\\workspace\\LogicApp';

// In-memory local.settings.json.
let fileValues: Record<string, unknown>;
let fileWrites: Record<string, string>[];

const useFile = (values: Record<string, unknown>) => {
  fileValues = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
};

const useCloud = (cloud: { name: string; resourceManagerEndpointUrl: string }) => {
  vi.mocked(getConfiguredAzureEnv).mockReturnValue({ ...cloud, isCustomCloud: false } as any);
};

beforeEach(() => {
  vi.clearAllMocks();
  fileWrites = [];
  useFile({});
  useCloud(clouds.public);
  vi.mocked(addOrUpdateLocalAppSettings).mockImplementation(async (_context, _projectPath, settings) => {
    fileValues = { ...fileValues, ...settings };
    fileWrites.push(settings);
  });
  vi.mocked(getLocalSettingsJson).mockImplementation(async () => ({ Values: { ...fileValues } }) as any);
});

describe('resolveWorkflowManagementBaseUrl', () => {
  let context: any;

  const resolve = () => resolveWorkflowManagementBaseUrl(context, projectPath);

  const expectUnchanged = () => {
    expect(fileWrites).toEqual([]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    context = { telemetry: { properties: {}, measurements: {} } };
  });

  describe('keeps any of the three allowed endpoints, whichever cloud VS Code is configured for', () => {
    it.each([
      ['Azure Public', 'https://management.azure.com/', 'https://management.azure.com/'],
      ['Azure China', 'https://management.chinacloudapi.cn/', 'https://management.chinacloudapi.cn/'],
      ['Azure US Government', 'https://management.usgovcloudapi.net/', 'https://management.usgovcloudapi.net/'],
      ['without a trailing slash', 'https://management.chinacloudapi.cn', 'https://management.chinacloudapi.cn/'],
      ['with different casing and whitespace', '  https://Management.USGovCloudAPI.net/ ', 'https://management.usgovcloudapi.net/'],
    ])('%s', async (_label, storedValue, expected) => {
      useFile({ [workflowManagementBaseURIKey]: storedValue });

      await expect(resolve()).resolves.toBe(expected);

      expectUnchanged();
      expect(context.telemetry.properties.workflowManagementBaseUrlResult).toBe('allowed');
    });

    it('does not read the configured cloud or call Azure', async () => {
      useFile({ [workflowManagementBaseURIKey]: 'https://management.chinacloudapi.cn/' });

      await resolve();

      expect(getConfiguredAzureEnv).not.toHaveBeenCalled();
      expect(axios.get).not.toHaveBeenCalled();
    });
  });

  describe('replaces anything else with the configured cloud endpoint', () => {
    it.each([
      ['empty', ''],
      ['whitespace', '   '],
      ['an unresolved app setting expression', "@appsetting('WORKFLOWS_MANAGEMENT_BASE_URI')"],
      ['an http URL', 'http://management.azure.com/'],
      ['not a URL', 'management.azure.com'],
      ['an allowed host with a path', 'https://management.azure.com/subscriptions/abc'],
      ['the legacy management.core endpoint', 'https://management.core.windows.net/'],
      ['a typo', 'https://managment.azure.com/'],
      ['a custom endpoint', 'https://management.contoso-cloud.example/'],
      ['a URL without the explicit separator', 'https:management.usgovcloudapi.net'],
      ['a URL with one separator slash', 'https:/management.usgovcloudapi.net'],
      ['a numeric JSON value', 123],
      ['a boolean JSON value', false],
      ['an object JSON value', {}],
      ['an array JSON value', []],
    ])('when the value is %s', async (_label, storedValue: unknown) => {
      useCloud(clouds.china);
      useFile({ [workflowManagementBaseURIKey]: storedValue, OtherSetting: 'kept' });

      await expect(resolve()).resolves.toBe('https://management.chinacloudapi.cn/');

      expect(fileWrites).toEqual([{ [workflowManagementBaseURIKey]: 'https://management.chinacloudapi.cn/' }]);
      expect(fileValues.OtherSetting).toBe('kept');
      expect(context.telemetry.properties.workflowManagementBaseUrlResult).toBe('repaired');
      expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
      expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining('AzureChinaCloud'));
      expect(axios.get).not.toHaveBeenCalled();
    });

    it.each([
      ['Azure Public', clouds.public, 'https://management.azure.com/'],
      ['Azure China', clouds.china, 'https://management.chinacloudapi.cn/'],
      ['Azure US Government', clouds.usGov, 'https://management.usgovcloudapi.net/'],
    ])('uses the %s endpoint and tells the user what changed', async (_label, cloud, expected) => {
      useCloud(cloud);
      useFile({ [workflowManagementBaseURIKey]: 'management.usgovcloudapi.net' });

      await expect(resolve()).resolves.toBe(expected);

      const notice = vi.mocked(vscode.window.showInformationMessage).mock.calls[0][0];
      expect(notice).toContain(`to "${expected}"`);
    });

    it('words the notice as "Set" when the value was empty', async () => {
      useFile({ [workflowManagementBaseURIKey]: '' });

      await resolve();

      expect(vi.mocked(vscode.window.showInformationMessage).mock.calls[0][0]).toMatch(/^Set "WORKFLOWS_MANAGEMENT_BASE_URI"/);
    });
  });

  describe('leaves the file alone when the key is absent', () => {
    it.each([
      ['Azure China', clouds.china, 'https://management.chinacloudapi.cn/'],
      ['a custom cloud', clouds.custom, 'https://management.contoso-cloud.example/'],
    ])('when VS Code is configured for %s', async (_label, cloud, expected) => {
      useCloud(cloud);
      useFile({ OtherSetting: 'kept' });

      await expect(resolve()).resolves.toBe(expected);

      expectUnchanged();
      expect(fileValues).toEqual({ OtherSetting: 'kept' });
      expect(context.telemetry.properties.workflowManagementBaseUrlResult).toBe('skipped:keyAbsent');
    });
  });

  describe('blocks when a replacement is needed but the configured cloud is not Public, China, or US Government', () => {
    it.each([
      ['is a custom cloud', () => useCloud(clouds.custom)],
      ['has no valid ARM endpoint', () => useCloud({ name: 'Broken', resourceManagerEndpointUrl: '' })],
      [
        'cannot be read',
        () =>
          vi.mocked(getConfiguredAzureEnv).mockImplementation(() => {
            throw new Error('The custom cloud choice is not configured.');
          }),
      ],
    ])('when the configured cloud %s', async (_label, configure) => {
      configure();
      useFile({ [workflowManagementBaseURIKey]: 'management.usgovcloudapi.net' });

      const error = await resolve().catch((e) => e);

      expect(error).toBeInstanceOf(WorkflowManagementBaseUrlError);
      expect(error.message).toContain('microsoft-sovereign-cloud.environment');
      expect(context.telemetry.properties.workflowManagementBaseUrlResult).toBe('blocked:invalidConfiguredCloud');
      expectUnchanged();
      expect(fileValues[workflowManagementBaseURIKey]).toBe('management.usgovcloudapi.net');
    });

    it('still keeps an allowed endpoint when the configured cloud is broken', async () => {
      useCloud({ name: 'Broken', resourceManagerEndpointUrl: '' });
      useFile({ [workflowManagementBaseURIKey]: 'https://management.azure.com/' });

      await expect(resolve()).resolves.toBe('https://management.azure.com/');
    });
  });
});
