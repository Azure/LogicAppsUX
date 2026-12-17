import { describe, expect, it, vi } from 'vitest';
import type { IHttpClient } from '../../httpClient';
import { StandardCustomCodeService } from '../customcode';

const createService = (httpClient: Partial<IHttpClient>) =>
  new StandardCustomCodeService({
    apiVersion: '2022-03-01',
    baseUrl: 'https://management.azure.com',
    subscriptionId: 'sub',
    resourceGroup: 'rg',
    appName: 'app',
    workflowName: 'wf',
    httpClient: httpClient as IHttpClient,
  });

describe('StandardCustomCodeService', () => {
  it('propagates HTTP 404 failures from uploadCustomCode and uploadCustomCodeAppFile', async () => {
    const notFoundError = Object.assign(new Error('Not Found'), { httpStatusCode: 404 });
    const put = vi.fn().mockRejectedValue(notFoundError);
    const service = createService({ put });

    await expect(
      service.uploadCustomCode({
        fileName: 'notes.json',
        fileData: '{}',
        fileExtension: '.json',
      })
    ).rejects.toBe(notFoundError);

    await expect(
      service.uploadCustomCodeAppFile({
        fileName: 'helper.cs',
        fileData: 'class Helper {}',
      })
    ).rejects.toBe(notFoundError);
  });

  it('treats HTTP 404 as idempotent on deleteCustomCode while rethrowing other errors', async () => {
    const notFoundError = Object.assign(new Error('Not Found'), { httpStatusCode: 404 });
    const serverError = Object.assign(new Error('Internal Server Error'), { httpStatusCode: 500 });
    const del = vi.fn().mockRejectedValueOnce(notFoundError).mockRejectedValueOnce(serverError);
    const service = createService({ delete: del });

    await expect(service.deleteCustomCode('missing.js')).resolves.toBeUndefined();
    await expect(service.deleteCustomCode('broken.js')).rejects.toBe(serverError);
  });
});
