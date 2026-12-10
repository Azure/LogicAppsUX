import { describe, expect, it, vi } from 'vitest';
import { ConsumptionSearchService } from '../consumption/search';
import type { IHttpClient } from '../httpClient';
import { StandardSearchService } from '../standard/search';

describe.each([
  { name: 'Standard', Service: StandardSearchService, connectionKind: 'V2', excludedKind: 'V1' },
  { name: 'Consumption', Service: ConsumptionSearchService, connectionKind: 'V1', excludedKind: 'V2' },
])('$name custom connector pagination', ({ Service, connectionKind, excludedKind }) => {
  it('filters the initial request once and passes continuation URLs through unchanged, including after an empty page', async () => {
    const httpClient: IHttpClient = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      dispose: vi.fn(),
    };
    const service = new Service({
      apiVersion: '2024-01-01',
      baseUrl: '/runtime',
      apiHubServiceDetails: { apiVersion: '2016-06-01', subscriptionId: 'test-sub', location: 'westus' },
      locale: 'en-US',
      httpClient,
    });
    const initialUri =
      '/subscriptions/test-sub/providers/Microsoft.Web/customApis?api-version=2016-06-01&$filter=properties/integrationServiceEnvironmentResourceId eq null';
    const nextLink = `https://management.azure.com${initialUri}&$skiptoken=page%2B2%3D`;
    const finalLink =
      'https://management.azure.com/subscriptions/test-sub/providers/Microsoft.Web/customApis?api-version=2016-06-01&$skiptoken=page%2F3%3D';
    const connector = { id: 'supported', location: 'westus', properties: { supportedConnectionKinds: [connectionKind] } };
    const finalConnector = { ...connector, id: 'final' };
    vi.mocked(httpClient.get)
      .mockResolvedValueOnce({
        nextLink,
        value: [
          connector,
          { ...connector, id: 'wrong-kind', properties: { supportedConnectionKinds: [excludedKind] } },
          { ...connector, id: 'wrong-location', location: 'eastus' },
          { id: 'missing-properties', location: 'westus' },
        ],
      })
      .mockResolvedValueOnce({ nextLink: finalLink, value: [] })
      .mockResolvedValueOnce({ value: [finalConnector] });

    const firstPage = await service.getCustomConnectorsByNextlink();
    expect(firstPage).toEqual({ nextlink: nextLink, value: [connector] });
    const emptyPage = await service.getCustomConnectorsByNextlink(firstPage.nextlink);
    expect(emptyPage).toEqual({ nextlink: finalLink, value: [] });
    const finalPage = await service.getCustomConnectorsByNextlink(emptyPage.nextlink);
    expect(finalPage).toEqual({ nextlink: undefined, value: [finalConnector] });

    expect(httpClient.get).toHaveBeenCalledTimes(3);
    for (const [index, uri] of [initialUri, nextLink, finalLink].entries()) {
      expect(httpClient.get).toHaveBeenNthCalledWith(index + 1, { uri, headers: { 'Accept-Language': 'en-US' } });
    }
  });
});
