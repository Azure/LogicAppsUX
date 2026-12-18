import { describe, expect, it } from 'vitest';
import { Environment } from '@azure/ms-rest-azure-env';
import { getAllowedArmEndpoint, normalizeArmEndpoint } from '../armEndpoint';

describe('normalizeArmEndpoint', () => {
  it.each([
    ['https://management.azure.com/', 'https://management.azure.com/'],
    ['https://management.azure.com', 'https://management.azure.com/'],
    ['https://management.chinacloudapi.cn', 'https://management.chinacloudapi.cn/'],
    ['https://management.usgovcloudapi.net', 'https://management.usgovcloudapi.net/'],
    ['https://management.contoso-cloud.example/', 'https://management.contoso-cloud.example/'],
    ['  https://Management.ChinaCloudAPI.cn  ', 'https://management.chinacloudapi.cn/'],
    ['https://management.azure.com/subscriptions/sub-id?api-version=1#frag', 'https://management.azure.com/'],
  ])('normalizes %j to %j', (value, expected) => {
    expect(normalizeArmEndpoint(value)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    '   ',
    'http://management.azure.com/',
    'https:management.azure.com',
    'https:/management.azure.com',
    'https:///management.azure.com/',
    123,
    true,
    false,
    null,
    "@appsetting('WORKFLOWS_MANAGEMENT_BASE_URI')",
    'management.azure.com',
    'https://user:secret@management.azure.com/',
  ])('rejects %j', (value) => {
    expect(normalizeArmEndpoint(value)).toBeUndefined();
  });
});

describe('getAllowedArmEndpoint', () => {
  it('uses the Azure SDK ARM endpoints for the three supported clouds', () => {
    expect(
      [
        Environment.AzureCloud.resourceManagerEndpointUrl,
        Environment.ChinaCloud.resourceManagerEndpointUrl,
        Environment.USGovernment.resourceManagerEndpointUrl,
      ].map((endpoint) => getAllowedArmEndpoint(endpoint))
    ).toEqual(['https://management.azure.com/', 'https://management.chinacloudapi.cn/', 'https://management.usgovcloudapi.net/']);
  });

  it.each([
    ['https://management.azure.com', 'https://management.azure.com/'],
    ['https://management.chinacloudapi.cn/', 'https://management.chinacloudapi.cn/'],
    [' https://MANAGEMENT.usgovcloudapi.net ', 'https://management.usgovcloudapi.net/'],
  ])('accepts %j', (value, expected) => {
    expect(getAllowedArmEndpoint(value)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    'http://management.azure.com/',
    'https://management.azure.com/subscriptions/x',
    'https://management.azure.com/?a=1',
    'https://management.core.windows.net/',
    'https://management.contoso-cloud.example/',
    'https:management.azure.com',
    'https:/management.azure.com',
    'https:///management.azure.com/',
    123,
    true,
    false,
    null,
  ])('rejects %j', (value) => {
    expect(getAllowedArmEndpoint(value)).toBeUndefined();
  });
});
