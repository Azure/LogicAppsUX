import { describe, test, expect, beforeEach, vi } from 'vitest';
import { ConsumptionRunService } from '../run';
import type { IHttpClient } from '../../httpClient';
import { InitLoggerService } from '../../logger';

describe('ConsumptionRunService', () => {
  let runService: ConsumptionRunService;
  let mockHttpClient: IHttpClient;
  let mockOptions: any;

  beforeEach(() => {
    mockHttpClient = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      patch: vi.fn(),
      dispose: vi.fn(),
    };

    mockOptions = {
      baseUrl: 'https://api.example.com',
      apiVersion: '2016-06-01',
      accessToken: 'Bearer test-token',
      httpClient: mockHttpClient,
      workflowId: 'test-workflow',
    };

    runService = new ConsumptionRunService(mockOptions);
    InitLoggerService([{ log: vi.fn() } as any]);
  });

  describe('getContent', () => {
    test('should return empty object when API returns empty response (204 No Content)', async () => {
      vi.mocked(mockHttpClient.get).mockResolvedValue('');

      const result = await runService.getContent({ uri: 'https://test.com/content', contentSize: 100 });
      expect(result).toEqual({});
    });

    test('should return empty object when API returns null response', async () => {
      vi.mocked(mockHttpClient.get).mockResolvedValue(null);

      const result = await runService.getContent({ uri: 'https://test.com/content', contentSize: 100 });
      expect(result).toEqual({});
    });

    test('should return empty object when API returns undefined response', async () => {
      vi.mocked(mockHttpClient.get).mockResolvedValue(undefined);

      const result = await runService.getContent({ uri: 'https://test.com/content', contentSize: 100 });
      expect(result).toEqual({});
    });

    test('should return actual content when API returns valid data', async () => {
      const mockContent = { body: { key: 'value' } };
      vi.mocked(mockHttpClient.get).mockResolvedValue(mockContent);

      const result = await runService.getContent({ uri: 'https://test.com/content', contentSize: 100 });
      expect(result).toEqual(mockContent);
    });

    test('should return undefined when content size exceeds 2MB', async () => {
      const result = await runService.getContent({ uri: 'https://test.com/content', contentSize: 3000000 });
      expect(result).toBeUndefined();
      expect(mockHttpClient.get).not.toHaveBeenCalled();
    });
  });

  describe('getActionLinks', () => {
    test.each(['inputs', 'outputs'] as const)('should preserve the other side when %s returns 204 No Content', async (emptySide) => {
      const inputsLink = { uri: 'https://test.com/inputs', contentSize: 100 };
      const outputsLink = { uri: 'https://test.com/outputs', contentSize: 100 };
      const inputs = { method: 'GET' };
      const outputs = { statusCode: 200 };
      const mockResponses = {
        [inputsLink.uri]: emptySide === 'inputs' ? '' : inputs,
        [outputsLink.uri]: emptySide === 'outputs' ? '' : outputs,
      };
      vi.mocked(mockHttpClient.get).mockImplementation(async ({ uri }) => mockResponses[uri]);

      const result = await runService.getActionLinks({ inputsLink, outputsLink }, 'action');

      expect(result).toEqual({
        inputs: emptySide === 'inputs' ? {} : inputs,
        outputs: emptySide === 'outputs' ? {} : outputs,
      });
    });
  });

  describe('getMoreScopeRepetitions', () => {
    test('should fetch more scope repetitions using continuation token', async () => {
      const mockResponse = {
        value: [
          {
            id: 'rep1',
            properties: {
              repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 0 }],
              status: 'Failed',
              startTime: '2023-01-01T00:00:00Z',
              endTime: '2023-01-01T00:01:00Z',
            },
          },
          {
            id: 'rep2',
            properties: {
              repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 1 }],
              status: 'Failed',
              startTime: '2023-01-01T00:02:00Z',
              endTime: '2023-01-01T00:03:00Z',
            },
          },
        ],
        nextLink: 'https://api.example.com/next',
      };

      vi.mocked(mockHttpClient.get).mockResolvedValue(mockResponse);

      const continuationToken = 'https://api.example.com/scope-repetitions?continuationToken=abc123';
      const result = await runService.getMoreScopeRepetitions(continuationToken);

      expect(mockHttpClient.get).toHaveBeenCalledWith({
        uri: continuationToken,
        headers: expect.any(Object),
      });

      expect(result).toEqual(mockResponse);
    });

    test('should handle empty response', async () => {
      const mockResponse = {
        value: [],
        nextLink: undefined,
      };

      vi.mocked(mockHttpClient.get).mockResolvedValue(mockResponse);

      const continuationToken = 'https://api.example.com/scope-repetitions?continuationToken=empty';
      const result = await runService.getMoreScopeRepetitions(continuationToken);

      expect(mockHttpClient.get).toHaveBeenCalledWith({
        uri: continuationToken,
        headers: expect.any(Object),
      });

      expect(result).toEqual(mockResponse);
    });

    test('should throw error when HTTP request fails', async () => {
      const errorMessage = 'Network error';
      vi.mocked(mockHttpClient.get).mockRejectedValue(new Error(errorMessage));

      const continuationToken = 'https://api.example.com/scope-repetitions?continuationToken=error';

      await expect(runService.getMoreScopeRepetitions(continuationToken)).rejects.toThrow(errorMessage);

      expect(mockHttpClient.get).toHaveBeenCalledWith({
        uri: continuationToken,
        headers: expect.any(Object),
      });
    });

    test('should handle invalid continuation token', async () => {
      const errorMessage = 'Invalid continuation token';
      vi.mocked(mockHttpClient.get).mockRejectedValue(new Error(errorMessage));

      const continuationToken = 'invalid-token';

      await expect(runService.getMoreScopeRepetitions(continuationToken)).rejects.toThrow(errorMessage);

      expect(mockHttpClient.get).toHaveBeenCalledWith({
        uri: continuationToken,
        headers: expect.any(Object),
      });
    });

    test('should include correct authorization headers', async () => {
      const mockResponse = { value: [], nextLink: undefined };
      vi.mocked(mockHttpClient.get).mockResolvedValue(mockResponse);

      const continuationToken = 'https://api.example.com/scope-repetitions?continuationToken=auth-test';
      await runService.getMoreScopeRepetitions(continuationToken);

      expect(mockHttpClient.get).toHaveBeenCalledWith({
        uri: continuationToken,
        headers: expect.any(Object),
      });

      // Verify the headers contain the correct authorization
      const call = vi.mocked(mockHttpClient.get).mock.calls[0][0];
      expect(call.headers).toBeInstanceOf(Headers);
      expect(call.headers.get('Authorization')).toBe(mockOptions.accessToken);
    });
  });

  describe('getRun', () => {
    const armWorkflowId = '/subscriptions/sub-1/resourceGroups/rg-1/providers/Microsoft.Logic/workflows/my-workflow';
    const expectedUri = `https://management.azure.com${armWorkflowId}/runs/08584222487129015244CU91?api-version=2016-06-01&$expand=properties/actions,workflow/properties`;
    let armRunService: ConsumptionRunService;

    beforeEach(() => {
      armRunService = new ConsumptionRunService({ ...mockOptions, baseUrl: 'https://management.azure.com', workflowId: armWorkflowId });
      vi.mocked(mockHttpClient.get).mockResolvedValue({ id: 'run' });
    });

    test('should resolve a bare run name against the workflow', async () => {
      await armRunService.getRun('08584222487129015244CU91');

      expect(mockHttpClient.get).toHaveBeenCalledWith({ uri: expectedUri });
    });

    test('should use a full run resource id as-is', async () => {
      await armRunService.getRun(`${armWorkflowId}/runs/08584222487129015244CU91`);

      expect(mockHttpClient.get).toHaveBeenCalledWith({ uri: expectedUri });
    });

    test('should preserve HTTP status and error code when the request fails', async () => {
      vi.mocked(mockHttpClient.get).mockRejectedValue({
        httpStatusCode: 404,
        error: { code: 'WorkflowRunNotFound', message: 'The workflow run could not be found.' },
      });

      await expect(armRunService.getRun('08584222487129015244CU91')).rejects.toMatchObject({
        message: 'The workflow run could not be found.',
        status: 404,
        code: 'WorkflowRunNotFound',
      });
    });
  });

  describe('resubmitRun', () => {
    test('should construct URL with workflowId path segment', async () => {
      vi.mocked(mockHttpClient.post).mockResolvedValue({});

      await runService.resubmitRun('run-123', 'manual');

      expect(mockHttpClient.post).toHaveBeenCalledWith({
        uri: 'https://api.example.comtest-workflow/triggers/manual/histories/run-123/resubmit?api-version=2016-06-01',
        headers: { 'If-Match': '*' },
      });
    });

    test('should include workflowId for ARM resource paths', async () => {
      const armOptions = {
        ...mockOptions,
        baseUrl: 'https://management.azure.com',
        workflowId: '/subscriptions/sub-1/resourceGroups/rg-1/providers/Microsoft.Logic/workflows/my-workflow',
      };
      const armRunService = new ConsumptionRunService(armOptions);
      vi.mocked(mockHttpClient.post).mockResolvedValue({});

      await armRunService.resubmitRun('08584222487129015244', 'When_an_HTTP_request_is_received');

      expect(mockHttpClient.post).toHaveBeenCalledWith({
        uri: 'https://management.azure.com/subscriptions/sub-1/resourceGroups/rg-1/providers/Microsoft.Logic/workflows/my-workflow/triggers/When_an_HTTP_request_is_received/histories/08584222487129015244/resubmit?api-version=2016-06-01',
        headers: { 'If-Match': '*' },
      });
    });

    test('should throw error when HTTP request fails', async () => {
      vi.mocked(mockHttpClient.post).mockRejectedValue(new Error('Forbidden'));

      await expect(runService.resubmitRun('run-123', 'manual')).rejects.toThrow('Forbidden');
    });
  });

  describe('integration with getScopeRepetitions', () => {
    test('should work with getScopeRepetitions pagination flow', async () => {
      // Mock the first page response
      const firstPageResponse = {
        value: [
          {
            id: 'rep1',
            properties: {
              repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 0 }],
              status: 'Failed',
              startTime: '2023-01-01T00:00:00Z',
              endTime: '2023-01-01T00:01:00Z',
            },
          },
        ],
        nextLink: 'https://api.example.com/next-page',
      };

      // Mock the second page response
      const secondPageResponse = {
        value: [
          {
            id: 'rep2',
            properties: {
              repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 1 }],
              status: 'Failed',
              startTime: '2023-01-01T00:02:00Z',
              endTime: '2023-01-01T00:03:00Z',
            },
          },
        ],
        nextLink: undefined,
      };

      // First call should return first page
      vi.mocked(mockHttpClient.get).mockResolvedValueOnce(firstPageResponse).mockResolvedValueOnce(secondPageResponse);

      // Test first page
      const action = { nodeId: 'testScope', runId: 'run123' };
      const firstResult = await runService.getScopeRepetitions(action, 'Failed');
      expect(firstResult).toEqual(firstPageResponse);

      // Test second page using continuation token
      const secondResult = await runService.getMoreScopeRepetitions(firstPageResponse.nextLink);
      expect(secondResult).toEqual(secondPageResponse);

      // Verify HTTP calls
      expect(mockHttpClient.get).toHaveBeenCalledTimes(2);
      expect(mockHttpClient.get).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          uri: expect.stringContaining('testScope/scopeRepetitions'),
        })
      );
      expect(mockHttpClient.get).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          uri: 'https://api.example.com/next-page',
        })
      );
    });
  });
});
