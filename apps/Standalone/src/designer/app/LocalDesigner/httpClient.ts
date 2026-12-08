import type { HttpRequestOptions, IHttpClient } from '@microsoft/logic-apps-shared';
import { localChildWorkflowRuns } from './localServiceDevData';

const childWorkflowRunsLookup = /\/workflows\/([^/?]+)\/runs\?.*\$filter=ClientTrackingId/;

export class HttpClient implements IHttpClient {
  async get<ReturnType>(options: HttpRequestOptions<unknown>): Promise<ReturnType> {
    const childWorkflowName = options.uri?.match(childWorkflowRunsLookup)?.[1];
    if (childWorkflowName) {
      return { value: localChildWorkflowRuns[decodeURIComponent(childWorkflowName)] ?? [] } as any;
    }
    return {} as any;
  }
  async patch<ReturnType, BodyType>(_options: HttpRequestOptions<BodyType>): Promise<ReturnType> {
    return {} as any;
  }
  async post<ReturnType, BodyType>(_options: HttpRequestOptions<BodyType>): Promise<ReturnType> {
    return {} as any;
  }
  async put<ReturnType, BodyType>(_options: HttpRequestOptions<BodyType>): Promise<ReturnType> {
    return {} as any;
  }
  async delete<ReturnType>(_options: HttpRequestOptions<unknown>): Promise<ReturnType> {
    return {} as any;
  }
  dispose(): void {}
}
