import { LinkEndpointType, ParameterType, type MapFunctoid, type MapLink } from '../../../src/model/mapModel';
import type { FunctoidSummary } from '../../../src/protocol/mapEditorProtocol';

export type MapperSnippetId = 'firstIteration' | 'zeroBasedIndex' | 'evenIteration';

export interface MapperSnippetDefinition {
  id: MapperSnippetId;
  label: string;
  steps: readonly { fid: number; constant?: string }[];
}

export const mapperSnippets: readonly MapperSnippetDefinition[] = [
  { id: 'firstIteration', label: 'Is first iteration', steps: [{ fid: 474 }, { fid: 315, constant: '1' }] },
  { id: 'zeroBasedIndex', label: 'Zero-based iteration index', steps: [{ fid: 474 }, { fid: 119, constant: '1' }] },
  { id: 'evenIteration', label: 'Is even iteration', steps: [{ fid: 474 }, { fid: 115, constant: '2' }, { fid: 315, constant: '0' }] },
];

export function createMapperSnippet(
  snippet: MapperSnippetDefinition,
  definitions: readonly FunctoidSummary[],
  y: number
): { functoids: MapFunctoid[]; links: MapLink[] } | undefined {
  const resolved = snippet.steps.map((step) => definitions.find((definition) => definition.id === step.fid));
  if (resolved.some((definition) => !definition)) {
    return undefined;
  }
  const ids = snippet.steps.map(() => `f_${crypto.randomUUID()}`);
  const linkIds = snippet.steps.slice(1).map(() => `link_${crypto.randomUUID()}`);
  const functoids = snippet.steps.map((step, index): MapFunctoid => {
    const definition = resolved[index]!;
    return {
      id: ids[index],
      functoidId: definition.id,
      name: definition.name,
      category: definition.category,
      x: 200 + index * 150,
      y,
      inputLinks: index ? [linkIds[index - 1]] : [],
      outputLinks: index < linkIds.length ? [linkIds[index]] : [],
      parameters: index
        ? [
            { index: 0, type: ParameterType.Link, value: linkIds[index - 1] },
            ...(step.constant !== undefined ? [{ index: 1, type: ParameterType.Constant, value: step.constant }] : []),
          ]
        : [],
    };
  });
  const links = linkIds.map(
    (id, index): MapLink => ({
      id,
      sourceId: ids[index],
      sourceType: LinkEndpointType.Functoid,
      targetId: ids[index + 1],
      targetType: LinkEndpointType.Functoid,
    })
  );
  return { functoids, links };
}
