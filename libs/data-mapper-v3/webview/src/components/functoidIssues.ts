import type { MapPage } from '../../../src/model/mapModel';

export interface FunctoidIssue {
  functoidId: string;
  name: string;
  severity: 'error' | 'warning';
  message: string;
  guidance?: string;
}

export interface PageErrors {
  pageId: string;
  name: string;
  errors: FunctoidIssue[];
}

export function getFunctoidConnectionIssues(page: MapPage): FunctoidIssue[] {
  const inputs = new Set(page.links.map((link) => link.targetId));
  const outputs = new Set(page.links.map((link) => link.sourceId));
  return page.functoids.flatMap<FunctoidIssue>((functoid) => {
    const hasInput = inputs.has(functoid.id);
    const hasOutput = outputs.has(functoid.id);
    const subject = { functoidId: functoid.id, name: functoid.name };
    if (!hasInput && !hasOutput) {
      const scriptBody = functoid.parameters?.find((parameter) => parameter.type === 'scriptBody')?.value || functoid.scriptContent || '';
      // BizTalk maps use unconnected scripts to hold shared declarations (helper methods, xsl:key, named templates).
      const holdsScript = functoid.functoidId === 260 && scriptBody.trim() !== '';
      return {
        ...subject,
        severity: holdsScript ? 'warning' : 'error',
        message: 'not connected — no input or output links',
        guidance: 'Connect the required inputs and link the output to a target field or another functoid. If unused, remove the functoid.',
      };
    }
    if (!hasInput && !['Date', 'Time', 'Date and Time', 'Iteration', 'Scripting'].includes(functoid.name)) {
      return { ...subject, severity: 'warning', message: 'no input links' };
    }
    if (hasInput && !hasOutput) {
      return { ...subject, severity: 'warning', message: 'no output link — result is not connected to target' };
    }
    return [];
  });
}

export function getPageErrors(pages: MapPage[], definitions: readonly { id: number }[]): PageErrors[] {
  const available = new Set(definitions.map(({ id }) => id));
  return pages.map((page) => ({
    pageId: page.id,
    name: page.name,
    errors: [
      ...getFunctoidConnectionIssues(page).filter(({ severity }) => severity === 'error'),
      ...page.functoids.flatMap<FunctoidIssue>((functoid) =>
        available.has(functoid.functoidId)
          ? []
          : {
              functoidId: functoid.id,
              name: functoid.name,
              severity: 'error',
              message: `Functoid not found (FID ${functoid.functoidId})`,
              guidance: 'Make the functoid available to the mapper or replace it with an available functoid.',
            }
      ),
    ],
  }));
}
