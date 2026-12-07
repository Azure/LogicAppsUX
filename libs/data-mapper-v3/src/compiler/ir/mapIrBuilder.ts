import { FunctoidRegistry } from '../../functoids';
import { LinkEndpointType, ParameterType, SourceLinkOption } from '../../model/mapModel';
import type { MapDocument, MapFunctoid, MapLink, MapPage } from '../../model/mapModel';
import type { SchemaNode, SchemaTree } from '../../model/schemaModel';
import { linkSchemaPath, SchemaPathResolver } from '../../schema/schemaPathResolver';
import type { MapBinding, MapDiagnostic, MapExpression, MapIr, TargetNodeIr } from './mapIr';
import { foldConstantCall } from './constantFolding';

export class MapIrBuilder {
  public build(map: MapDocument, source: SchemaTree, target: SchemaTree): MapIr {
    const errors: MapDiagnostic[] = [];
    const warnings: MapDiagnostic[] = [];
    const bindings = new Map<string, MapBinding[]>();
    const sourcePaths = new SchemaPathResolver(source, map.options.ignoreNamespacesForLinks);
    const targetPaths = new SchemaPathResolver(target, map.options.ignoreNamespacesForLinks);
    const registry = FunctoidRegistry.getInstance();

    const diagnostic = (message: string, page?: MapPage, elementId?: string, targetPath?: string): void => {
      errors.push({ message, pageId: page?.id, pageName: page?.name, elementId, targetPath });
    };

    const expressionForLink = (link: MapLink, page: MapPage, visiting: Set<string>, targetPath: string): MapExpression | undefined => {
      if (link.sourceType === LinkEndpointType.SchemaNode) {
        const path = linkSchemaPath(link, 'source');
        const resolved = sourcePaths.resolve(path);
        if (!resolved || resolved.attribute) {
          diagnostic(`Unresolved or ambiguous source schema path: ${path}`, page, link.id, targetPath);
          return undefined;
        }
        if (link.sourceLinkOption === SourceLinkOption.NameCopy) {
          return { kind: 'constant', value: resolved.node.json?.propertyName ?? resolved.node.name };
        }
        return { kind: 'source', node: resolved.node, ancestors: resolved.ancestors };
      }

      const functoid = page.functoids.find((candidate) => candidate.id === link.sourceId);
      if (!functoid) {
        diagnostic(`Link references an unknown functoid: ${link.sourceId}`, page, link.id, targetPath);
        return undefined;
      }
      if (visiting.has(functoid.id)) {
        diagnostic(`Functoid inputs contain a cycle: ${functoid.name}`, page, functoid.id, targetPath);
        return undefined;
      }
      return expressionForFunctoid(functoid, page, new Set([...visiting, functoid.id]), targetPath);
    };

    const expressionForFunctoid = (
      functoid: MapFunctoid,
      page: MapPage,
      visiting: Set<string>,
      targetPath: string
    ): MapExpression | undefined => {
      const definition = registry.getFunctoid(functoid.functoidId);
      if (!definition) {
        diagnostic(`Unknown functoid: ${functoid.functoidId}`, page, functoid.id, targetPath);
        return undefined;
      }
      const incoming = page.links.filter((link) => link.targetType === LinkEndpointType.Functoid && link.targetId === functoid.id);
      const argumentsByIndex: Array<MapExpression | undefined> = [];
      const usedLinks = new Set<string>();

      for (const parameter of functoid.parameters || []) {
        if (parameter.type === ParameterType.Constant) {
          argumentsByIndex[parameter.index] = { kind: 'constant', value: parameter.value };
        }
      }

      const addLink = (link: MapLink, index: number, defaultValue?: string): void => {
        let value = expressionForLink(link, page, visiting, targetPath);
        if (value && defaultValue !== undefined && defaultValue !== '') {
          value = { kind: 'default', value, fallback: defaultValue };
        }
        argumentsByIndex[index] = value;
        usedLinks.add(link.id);
      };

      for (const parameter of functoid.parameters || []) {
        if (parameter.type !== ParameterType.Link) {
          continue;
        }
        const link = incoming.find((candidate) => candidate.id === parameter.value);
        if (!link) {
          diagnostic(`Functoid parameter references a missing input link: ${parameter.value}`, page, functoid.id, targetPath);
          continue;
        }
        addLink(link, parameter.index, parameter.defaultValue);
      }

      const order = functoid.inputLinks || [];
      const remaining = incoming
        .filter((link) => !usedLinks.has(link.id))
        .sort((left, right) => {
          const leftIndex = order.indexOf(left.id);
          const rightIndex = order.indexOf(right.id);
          return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex) - (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
        });
      for (const link of remaining) {
        const emptyIndex = argumentsByIndex.findIndex((argument) => argument === undefined);
        addLink(link, emptyIndex < 0 ? argumentsByIndex.length : emptyIndex);
      }

      if (argumentsByIndex.length < definition.minInputs || argumentsByIndex.length > definition.maxInputs) {
        const range =
          definition.minInputs === definition.maxInputs ? String(definition.minInputs) : `${definition.minInputs}-${definition.maxInputs}`;
        diagnostic(`${definition.name} requires ${range} input(s), but received ${argumentsByIndex.length}`, page, functoid.id, targetPath);
      }
      const call: Extract<MapExpression, { kind: 'call' }> = {
        kind: 'call',
        functoid,
        args: Array.from({ length: argumentsByIndex.length }, (_, index) => argumentsByIndex[index] ?? { kind: 'constant', value: '' }),
        pageId: page.id,
        pageName: page.name,
      };
      return argumentsByIndex.length >= definition.minInputs && argumentsByIndex.length <= definition.maxInputs
        ? (foldConstantCall(call) ?? call)
        : call;
    };

    for (const page of map.pages) {
      for (const functoid of page.functoids) {
        if (functoid.loopOptions && functoid.functoidId !== 424) {
          diagnostic('Loop options are only supported on the Looping functoid.', page, functoid.id);
        }
      }
      for (const link of page.links) {
        if (link.targetType !== LinkEndpointType.SchemaNode) {
          if (link.jsonOptions && Object.values(link.jsonOptions).some((value) => value !== undefined && value !== false)) {
            diagnostic('JSON link options require a schema target.', page, link.id);
          }
          continue;
        }
        const targetPath = linkSchemaPath(link, 'target');
        const resolved = targetPaths.resolve(targetPath);
        if (!resolved || resolved.attribute) {
          diagnostic(`Unresolved or ambiguous target schema path: ${targetPath}`, page, link.id, targetPath);
          continue;
        }
        const expression = expressionForLink(link, page, new Set(), resolved.path);
        if (!expression) {
          continue;
        }
        const nodeBindings = bindings.get(resolved.path) || [];
        nodeBindings.push({
          expression,
          sourceLinkOption: link.sourceLinkOption,
          jsonOptions: link.jsonOptions,
          pageId: page.id,
          elementId: link.id,
        });
        bindings.set(resolved.path, nodeBindings);
      }
    }

    for (const [path, value] of Object.entries(map.targetValues || {})) {
      const resolved = targetPaths.resolve(path);
      if (!resolved || resolved.attribute) {
        diagnostic(`Unresolved or ambiguous target value path: ${path}`, undefined, undefined, path);
        continue;
      }
      const nodeBindings = bindings.get(resolved.path) || [];
      nodeBindings.push({ expression: { kind: 'constant', value } });
      bindings.set(resolved.path, nodeBindings);
    }

    const buildTarget = (node: SchemaNode): TargetNodeIr => ({
      node,
      bindings: bindings.get(node.path) || [],
      children: node.children.map(buildTarget),
    });

    return { source, target, root: buildTarget(target.rootElement), errors, warnings };
  }
}
