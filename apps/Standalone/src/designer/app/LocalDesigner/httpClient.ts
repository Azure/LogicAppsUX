import type { HttpRequestOptions, IHttpClient } from '@microsoft/logic-apps-shared';
import { localChildWorkflowRuns } from './localServiceDevData';

const getChildWorkflowRunsLookupName = (uri: string | undefined): string | undefined => {
  if (!uri) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(uri, 'http://localhost');
  } catch {
    return undefined;
  }
  if (!url.searchParams.get('$filter')?.startsWith('ClientTrackingId')) {
    return undefined;
  }
  const segments = url.pathname.split('/');
  const runsIndex = segments.length - 1;
  if (segments[runsIndex] !== 'runs' || segments[runsIndex - 2] !== 'workflows' || !segments[runsIndex - 1]) {
    return undefined;
  }
  return decodeURIComponent(segments[runsIndex - 1]);
};

export class HttpClient implements IHttpClient {
  async get<ReturnType>(options: HttpRequestOptions<unknown>): Promise<ReturnType> {
    const childWorkflowName = getChildWorkflowRunsLookupName(options.uri);
    if (childWorkflowName) {
      return { value: localChildWorkflowRuns[childWorkflowName] ?? [] } as any;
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
