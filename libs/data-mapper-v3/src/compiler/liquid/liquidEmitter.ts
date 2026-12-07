import type { SchemaNode } from '../../model/schemaModel';
import type { LoopOptions } from '../../model/mapModel';
import type { MapBinding, MapDiagnostic, MapExpression, MapIr, TargetNodeIr } from '../ir/mapIr';
import { getLiquidFunctoidSupport } from './liquidCapabilities';
import { emitLiquidExtension, getLiquidExtensionUnsupportedReason, type LiquidExtensionOptions } from './liquidExtensions';
import { assignLiteral, jsonEscapedExpression, output, tag } from './liquidSyntax';

type ValueType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'null' | 'unknown';
type SourceExpression = Extract<MapExpression, { kind: 'source' }>;

interface LoopScope {
  source: SchemaNode;
  variable: string;
  index: string;
  changes?: Map<string, LiquidValue>;
  initializers?: string[];
  iterationSetup?: string[];
  options?: LoopOptions;
}

interface EmitContext {
  scopes: LoopScope[];
  targetPath?: string;
  loopBranches?: Array<{ active: string; paths: string[] }>;
}

interface LiquidValue {
  expression: string;
  setup: string;
  valueType: ValueType;
  guards: string[];
  presence?: string[];
  explicitNull?: boolean;
  arrayItemType?: ValueType;
  arrayItemNullable?: boolean;
}

interface RenderedNode {
  setup: string;
  body: string;
  guards: string[];
}

export interface LiquidEmitResult {
  liquid: string;
  errors: MapDiagnostic[];
  warnings: MapDiagnostic[];
  functoidPreviews: FunctoidPreview[];
}

export interface FunctoidPreview {
  pageId: string;
  elementId: string;
  fragment: string;
}

export class LiquidEmitter {
  private counter = 0;
  private readonly globals: string[] = [];
  private readonly keyVariables = new Map<string, string>();
  private readonly errors: MapDiagnostic[] = [];
  private readonly warnings: MapDiagnostic[] = [];
  private readonly previewCandidates = new Map<string, { pageId: string; elementId: string; fragments: Set<string> }>();

  public emit(ir: MapIr): LiquidEmitResult {
    const root = this.renderNode(ir.root, { scopes: [] }, undefined, true);
    if (!root) {
      this.errors.push({ message: 'The target JSON schema cannot be emitted.' });
    }
    const liquid = this.globals.join('') + (root ? root.setup + this.wrap(root.guards, root.body, 'null') : '');
    const functoidPreviews = Array.from(this.previewCandidates.values()).flatMap(({ pageId, elementId, fragments }) => {
      if (fragments.size !== 1) {
        return [];
      }
      const fragment = Array.from(fragments)[0];
      const offset = fragment ? liquid.indexOf(fragment) : -1;
      return offset >= 0 && offset === liquid.lastIndexOf(fragment) ? [{ pageId, elementId, fragment }] : [];
    });
    return {
      liquid,
      errors: this.errors,
      warnings: this.warnings,
      functoidPreviews,
    };
  }

  private next(): string {
    return `dm_${++this.counter}`;
  }

  private loopScope(source: SchemaNode): LoopScope {
    return { source, variable: this.next(), index: this.next(), changes: new Map(), initializers: [], iterationSetup: [] };
  }

  private loopBody(loop: { collection: LiquidValue; scope: LoopScope }, body: string): string {
    const options = loop.scope.options;
    const modifiers =
      (options?.reverse ? ' reversed' : '') +
      (options?.take !== undefined ? ` limit: ${options.take}` : '') +
      (options?.skip !== undefined ? ` offset: ${options.skip}` : '');
    return (
      loop.collection.setup +
      (loop.scope.initializers ?? []).join('') +
      tag(`for ${loop.scope.variable} in ${loop.collection.expression}${modifiers}`) +
      tag(`assign ${loop.scope.index} = forloop.index`) +
      (loop.scope.iterationSetup ?? []).join('') +
      body +
      tag('endfor')
    );
  }

  private validateLoopOptions(options: LoopOptions | undefined, target: TargetNodeIr, binding?: MapBinding): boolean {
    if (!options) {
      return true;
    }
    const invalid = [options.skip, options.take].some(
      (value) => value !== undefined && (!Number.isInteger(value) || value < 0 || value > 2147483646)
    );
    if (invalid) {
      this.errors.push({
        message: 'Loop Skip and Take must be integers between 0 and 2147483646.',
        pageId: binding?.pageId,
        elementId: binding?.elementId,
        targetPath: target.node.path,
      });
    }
    return !invalid;
  }

  private key(name: string): string {
    let variable = this.keyVariables.get(name);
    if (!variable) {
      variable = this.next();
      this.keyVariables.set(name, variable);
      this.globals.push(assignLiteral(variable, name));
    }
    return variable;
  }

  private staticText(text: string): string {
    if (!text.includes('{{') && !text.includes('{%')) {
      return text;
    }
    const variable = this.next();
    this.globals.push(assignLiteral(variable, text));
    return output(variable);
  }

  private wrap(guards: string[], body: string, otherwise = ''): string {
    return guards.reduceRight(
      (inner, guard) => tag(`if ${guard}`) + inner + (otherwise ? tag('else') + otherwise : '') + tag('endif'),
      body
    );
  }

  private bindings(target: TargetNodeIr, context: EmitContext): MapBinding[] {
    if (!context.loopBranches) {
      return target.bindings;
    }
    let candidates = target.bindings;
    for (const group of context.loopBranches) {
      const active: MapBinding[] = [];
      const shared: MapBinding[] = [];
      for (const binding of candidates) {
        const sources: SourceExpression[] = [];
        this.collectSources(binding.expression, sources);
        const branches = group.paths.filter((path) =>
          sources.some((source) => source.ancestors.some((ancestor) => ancestor.path === path))
        );
        if (branches.includes(group.active) && branches.length > 1) {
          this.errors.push({
            message: `A looping expression cannot combine values from independent source arrays: ${target.node.path}`,
            targetPath: target.node.path,
            pageId: binding.pageId,
            elementId: binding.elementId,
          });
        } else if (branches.includes(group.active)) {
          active.push(binding);
        } else if (!branches.length) {
          shared.push(binding);
        }
      }
      candidates = active.length ? active : shared;
    }
    return candidates;
  }

  private binding(target: TargetNodeIr, context: EmitContext, inherited?: SourceExpression): MapExpression | undefined {
    const bindings = this.bindings(target, context);
    if (bindings.length > 1) {
      this.errors.push({
        message: `Multiple values are mapped to ${target.node.path}; use one value or a looping functoid.`,
        pageId: bindings[1].pageId,
        elementId: bindings[1].elementId,
        targetPath: target.node.path,
      });
    }
    return bindings[0]?.expression ?? inherited;
  }

  private sourceChild(parent: SourceExpression | undefined, target: SchemaNode): SourceExpression | undefined {
    if (!parent) {
      return undefined;
    }
    const child = parent.node.children.find((candidate) =>
      target.json?.isArrayItem
        ? candidate.json?.isArrayItem
        : !candidate.json?.isArrayItem && (candidate.json?.propertyName ?? candidate.name) === (target.json?.propertyName ?? target.name)
    );
    return child ? { kind: 'source', node: child, ancestors: [...parent.ancestors, child] } : undefined;
  }

  private recordSource(expression?: MapExpression): SourceExpression | undefined {
    if (expression?.kind === 'source') {
      return expression;
    }
    if (expression?.kind === 'call' && expression.functoid.functoidId === 375) {
      return this.recordSource(expression.args[1]);
    }
    if (expression?.kind === 'call' && [424, 801, 802].includes(expression.functoid.functoidId)) {
      return this.recordSource(expression.args[0]);
    }
    return undefined;
  }

  private recordGate(expression?: MapExpression): MapExpression | undefined {
    if (expression?.kind !== 'call') {
      return undefined;
    }
    if (expression.functoid.functoidId === 375) {
      return expression;
    }
    return [424, 801, 802].includes(expression.functoid.functoidId) && expression.args.length === 1
      ? this.recordGate(expression.args[0])
      : undefined;
  }

  private renderNode(target: TargetNodeIr, context: EmitContext, inherited?: SourceExpression, root = false): RenderedNode | undefined {
    const node = target.node;
    const type = node.json?.jsonType;
    if (!type) {
      this.errors.push({ message: `Missing JSON type information for target node ${node.path}` });
      return undefined;
    }
    const expression = this.binding(target, context, inherited);
    const nodeContext = { ...context, targetPath: node.path };
    const binding = this.bindings(target, context)[0];
    const options = binding?.jsonOptions;
    const scalarOptions = options?.omitWhenEmpty || options?.nullWhenMissing;
    const loopOptions = options && (options.reverse || options.skip !== undefined || options.take !== undefined);
    if (
      scalarOptions &&
      (type === 'object' ||
        type === 'array' ||
        expression?.kind !== 'source' ||
        ['array', 'object'].includes(expression.node.json?.jsonType ?? ''))
    ) {
      this.errors.push({
        message: 'JSON omit/null options require a direct scalar source-to-scalar target link.',
        pageId: binding?.pageId,
        elementId: binding?.elementId,
        targetPath: node.path,
      });
      return undefined;
    }
    if (options?.nullWhenMissing && !node.json?.nullable) {
      this.errors.push({
        message: 'Null when missing requires a nullable target.',
        pageId: binding?.pageId,
        elementId: binding?.elementId,
        targetPath: node.path,
      });
      return undefined;
    }
    if (loopOptions && (type !== 'array' || expression?.kind !== 'source' || expression.node.json?.jsonType !== 'array')) {
      this.errors.push({
        message: 'Loop options require a direct source-array to target-array link.',
        pageId: binding?.pageId,
        elementId: binding?.elementId,
        targetPath: node.path,
      });
      return undefined;
    }
    if (!this.validateLoopOptions(options, target, binding)) {
      return undefined;
    }
    if (
      expression?.kind === 'call' &&
      expression.args.length > 1 &&
      (expression.functoid.functoidId === 801 || (expression.functoid.functoidId === 424 && type !== 'array'))
    ) {
      this.errors.push({
        message: `This multiple-input looping functoid is not supported for target ${node.path}`,
        pageId: expression.pageId,
        elementId: expression.functoid.id,
        targetPath: node.path,
      });
      return undefined;
    }
    if (type === 'array') {
      return this.renderArray(target, nodeContext, expression, root);
    }
    if (type === 'object') {
      return this.renderObject(target, nodeContext, expression, root);
    }
    return this.renderScalar(target, nodeContext, expression, root);
  }

  private renderObject(
    target: TargetNodeIr,
    context: EmitContext,
    expression: MapExpression | undefined,
    root: boolean
  ): RenderedNode | undefined {
    const source = this.recordSource(expression);
    let gate: LiquidValue | undefined;
    let booleanGate = false;
    if (expression && !source) {
      gate = this.compileExpression(expression, context);
      if (!gate) {
        return undefined;
      }
      if (gate.valueType !== 'boolean') {
        this.errors.push({
          message: `An object target requires an object, record link, or logical condition: ${target.node.path}`,
          targetPath: target.node.path,
        });
        return undefined;
      }
      booleanGate = true;
    } else {
      const gateExpression = this.recordGate(expression);
      if (gateExpression) {
        gate = this.compileExpression(gateExpression, context);
        if (!gate) {
          return undefined;
        }
      }
    }
    if (source && source.node.json?.jsonType !== 'object' && source.node.json?.jsonType !== 'array') {
      this.errors.push({
        message: `A scalar cannot be mapped directly to object target ${target.node.path}`,
        targetPath: target.node.path,
      });
      return undefined;
    }
    const separator = this.next();
    const properties: string[] = [];
    for (const child of target.children) {
      if (child.node.wildcard) {
        this.warnings.push({ message: `Dynamic properties cannot be copied to ${child.node.path}` });
        continue;
      }
      const rendered = this.renderNode(child, context, this.sourceChild(source, child.node));
      if (!rendered) {
        continue;
      }
      const property = this.staticText(`${JSON.stringify(child.node.json?.propertyName ?? child.node.name)}:`);
      properties.push(
        rendered.setup +
          this.wrap(
            rendered.guards,
            `${tag(`if ${separator}`)},${tag('endif')}${property}${rendered.body}${tag(`assign ${separator} = true`)}`
          )
      );
    }
    if (!root && !source && !gate && properties.length === 0 && !target.node.json?.required) {
      return undefined;
    }
    let setup = '';
    let guards: string[] = [];
    let body = `{ ${tag(`assign ${separator} = false`)}${properties.join('')}}`;
    if (source) {
      const value = this.sourceValue(source, context);
      setup += value.setup;
      guards = [...value.guards];
      const nullable = target.node.json?.jsonType === 'array' ? target.node.json.itemNullable : target.node.json?.nullable;
      const required = target.node.json?.jsonType === 'array' || target.node.json?.required;
      if (nullable && (required || root || value.presence?.length)) {
        if (!required && !root && value.presence) {
          guards.push(...value.presence);
        }
        body = `${tag(`if ${value.expression} == nil`)}null${tag('else')}${body}${tag('endif')}`;
      } else {
        guards.push(`${value.expression} != nil`);
      }
    } else if (!gate && !root && !target.node.json?.required) {
      const captured = this.next();
      setup += tag(`capture ${captured}`) + body + tag('endcapture');
      body = output(captured);
      guards.push(`${separator} == true`);
    }
    if (gate) {
      setup = gate.setup + setup;
      guards = [...gate.guards, ...(booleanGate ? [`${gate.expression} == true`] : []), ...guards];
    }
    return { setup, body, guards };
  }

  private renderScalar(
    target: TargetNodeIr,
    context: EmitContext,
    expression: MapExpression | undefined,
    root: boolean
  ): RenderedNode | undefined {
    const node = target.node;
    if (!expression && node.defaultValue !== undefined) {
      expression = { kind: 'constant', value: node.defaultValue };
    }
    if (!expression) {
      if (node.json?.nullable && (node.json.required || root)) {
        return { setup: '', body: 'null', guards: [] };
      }
      if (node.json?.required) {
        this.warnings.push({ message: `Required target property is not mapped: ${node.path}` });
      }
      return undefined;
    }

    const previousErrorCount = this.errors.length;
    let value = this.compileExpression(expression, context);
    if (!value) {
      if (this.errors.length === previousErrorCount) {
        this.errors.push({ message: `Cannot emit the mapped expression for target ${node.path}`, targetPath: node.path });
      }
      return undefined;
    }
    const options = this.bindings(target, context)[0]?.jsonOptions;
    let present: string | undefined;
    let empty: string | undefined;
    if (options?.nullWhenMissing || options?.omitWhenEmpty) {
      present = this.next();
      value.setup += tag(`assign ${present} = false`) + this.wrap(value.presence ?? [], tag(`assign ${present} = true`));
      if (options.omitWhenEmpty && value.valueType === 'string') {
        empty = this.next();
        value.setup +=
          tag(`assign ${empty} = false`) +
          tag(`if ${present} == true`) +
          tag(`if ${value.expression} == ''`) +
          tag(`assign ${empty} = true`) +
          tag('endif') +
          tag('endif');
      }
    }
    const defaultValue = node.json?.defaultValue;
    if (defaultValue !== undefined && !options?.nullWhenMissing && defaultValue !== null && typeof defaultValue !== 'object') {
      const defaulted = this.next();
      let fallback: string;
      if (typeof defaultValue === 'boolean' && value.valueType === 'boolean') {
        fallback = tag(`assign ${defaulted} = ${String(defaultValue)}`);
      } else {
        fallback = assignLiteral(defaulted, String(defaultValue));
      }
      value = {
        ...value,
        expression: defaulted,
        setup:
          value.setup +
          tag(`assign ${defaulted} = ${value.expression}`) +
          tag(`if ${value.expression} == nil`) +
          fallback +
          (value.valueType === 'string' ? tag(`elsif ${value.expression} == ''`) + fallback : '') +
          tag('endif'),
        presence: undefined,
      };
    }
    const targetType = node.json?.jsonType;
    if (targetType === 'string' && value.valueType === 'boolean') {
      const text = this.next();
      value = {
        ...value,
        expression: text,
        setup:
          value.setup +
          tag(`assign ${text} = nil`) +
          tag(`if ${value.expression} != nil`) +
          tag(`assign ${text} = 'false'`) +
          tag(`if ${value.expression} == true`) +
          tag(`assign ${text} = 'true'`) +
          tag('endif') +
          tag('endif'),
        valueType: 'string',
      };
    }
    if (
      ((targetType === 'number' || targetType === 'integer') && value.valueType === 'boolean') ||
      (targetType === 'boolean' && (value.valueType === 'number' || value.valueType === 'integer'))
    ) {
      this.errors.push({ message: `Incompatible scalar types for target ${node.path}; add an explicit conversion.` });
      return undefined;
    }
    if ((targetType === 'number' || targetType === 'integer') && value.valueType === 'string') {
      const number = this.next();
      this.warnings.push({ message: `String input to numeric target ${node.path} is converted using Liquid Round.` });
      value = {
        ...value,
        expression: number,
        setup:
          value.setup +
          tag(`assign ${number} = nil`) +
          tag(`if ${value.expression} != nil`) +
          tag(`assign ${number} = ${value.expression} | Round: 15`) +
          tag('endif'),
        valueType: 'number',
      };
    }
    if (targetType === 'boolean' && value.valueType === 'string') {
      const boolean = this.next();
      this.warnings.push({ message: `String input to boolean target ${node.path} must be true or false.` });
      value = {
        ...value,
        expression: boolean,
        setup:
          value.setup +
          tag(`assign ${boolean} = nil`) +
          tag(`if ${value.expression} == 'true'`) +
          tag(`assign ${boolean} = true`) +
          tag(`elsif ${value.expression} == 'false'`) +
          tag(`assign ${boolean} = false`) +
          tag('endif'),
        valueType: 'boolean',
      };
    }
    if ((value.valueType === 'object' || value.valueType === 'array') && targetType !== 'null') {
      this.errors.push({ message: `A collection cannot be mapped directly to scalar target ${node.path}` });
      return undefined;
    }

    let body: string;
    if (targetType === 'string') {
      body = `"${output(jsonEscapedExpression(value.expression))}"`;
    } else if (targetType === 'boolean') {
      body = `${tag(`if ${value.expression} == true`)}true${tag(`elsif ${value.expression} == false`)}false${tag('else')}null${tag('endif')}`;
    } else if (targetType === 'null') {
      body = 'null';
    } else {
      body = output(value.expression);
    }
    const guards = [...value.guards];
    if (value.explicitNull || targetType === 'null') {
      if (!node.json?.nullable && targetType !== 'null') {
        this.warnings.push({ message: `Null is mapped to a non-nullable target: ${node.path}` });
      }
    } else if (options?.nullWhenMissing || (node.json?.nullable && (node.json.required || root))) {
      body = `${tag(`if ${value.expression} == nil`)}null${tag('else')}${body}${tag('endif')}`;
    } else if (node.json?.nullable && value.presence?.length) {
      guards.push(...value.presence);
      body = `${tag(`if ${value.expression} == nil`)}null${tag('else')}${body}${tag('endif')}`;
    } else {
      guards.push(`${value.expression} != nil`);
    }
    if (empty) {
      guards.push(`${empty} == false`);
    }
    return { setup: value.setup, body, guards };
  }

  private renderComputedArray(
    target: TargetNodeIr,
    context: EmitContext,
    collectionExpression: MapExpression,
    original: MapExpression,
    root: boolean
  ): RenderedNode | undefined {
    const binding = this.bindings(target, context)[0];
    const fail = (message: string): undefined => {
      this.errors.push({
        message,
        pageId: original.kind === 'call' ? original.pageId : binding?.pageId,
        pageName: original.kind === 'call' ? original.pageName : undefined,
        elementId: original.kind === 'call' ? original.functoid.id : binding?.elementId,
        targetPath: target.node.path,
      });
      return undefined;
    };
    if (target.children.some((child) => this.hasBindings(child))) {
      return fail('A computed array cannot be combined with separately mapped item fields.');
    }
    const collection = this.compileExpression(collectionExpression, context);
    if (!collection) {
      return undefined;
    }
    if (collection.valueType !== 'array') {
      return fail('An array target requires an array or looping input.');
    }
    const itemType = target.node.json?.itemType;
    const actualType = collection.arrayItemType;
    if (!itemType || !actualType || actualType === 'unknown' || itemType === 'object' || itemType === 'array') {
      return fail('Computed arrays require known scalar source and target item types.');
    }
    if (actualType !== itemType && !(itemType === 'number' && actualType === 'integer')) {
      return fail(`Computed array item type ${actualType} is incompatible with target item type ${itemType}.`);
    }
    if (collection.arrayItemNullable && !target.node.json?.itemNullable) {
      return fail('A computed array with nullable items requires a nullable target item schema.');
    }
    const scope = this.loopScope(target.node);
    if (original.kind === 'call' && original.functoid.functoidId === 424) {
      if (!this.validateLoopOptions(original.functoid.loopOptions, target, binding)) {
        return undefined;
      }
      scope.options = original.functoid.loopOptions;
    }
    let item: string;
    if (itemType === 'string') {
      item = `"${output(jsonEscapedExpression(scope.variable))}"`;
    } else if (itemType === 'boolean') {
      item = `${tag(`if ${scope.variable} == true`)}true${tag('else')}false${tag('endif')}`;
    } else if (itemType === 'null') {
      item = 'null';
    } else {
      item = output(scope.variable);
    }
    if (target.node.json?.itemNullable && itemType !== 'null') {
      item = `${tag(`if ${scope.variable} == nil`)}null${tag('else')}${item}${tag('endif')}`;
    }
    const separator = this.next();
    const body = `[${tag(`assign ${separator} = false`)}${this.loopBody(
      { collection: { ...collection, setup: '' }, scope },
      `${tag(`if ${separator}`)},${tag('endif')}${item}${tag(`assign ${separator} = true`)}`
    )}]`;
    const guards = [...collection.guards];
    if (target.node.json?.nullable) {
      if (!root && !target.node.json.required && collection.presence?.length) {
        guards.push(...collection.presence);
      }
      return {
        setup: collection.setup,
        body: `${tag(`if ${collection.expression} == nil`)}null${tag('else')}${body}${tag('endif')}`,
        guards,
      };
    }
    guards.push(`${collection.expression} != nil`);
    return { setup: collection.setup, body, guards };
  }

  private renderArray(
    target: TargetNodeIr,
    context: EmitContext,
    expression: MapExpression | undefined,
    root: boolean
  ): RenderedNode | undefined {
    if (expression?.kind === 'call' && expression.functoid.functoidId === 424 && expression.args.length > 1) {
      return this.renderMultipleSourceArray(target, context, expression, root);
    }
    const source = this.recordSource(expression);
    if (expression && !source) {
      const collectionExpression =
        expression.kind === 'call' && expression.functoid.functoidId === 424 && expression.args.length === 1
          ? expression.args[0]
          : expression;
      return this.renderComputedArray(target, context, collectionExpression, expression, root);
    }

    const sources: SourceExpression[] = [];
    if (source) {
      sources.push(source);
    }
    const gateExpression = this.recordGate(expression);
    if (gateExpression) {
      this.collectSources(gateExpression, sources);
    }
    const collectTarget = (node: TargetNodeIr): void => {
      for (const binding of this.bindings(node, context)) {
        this.collectSources(binding.expression, sources);
      }
      node.children.forEach(collectTarget);
    };
    target.children.forEach(collectTarget);
    const hasNestedTargetArray = (node: TargetNodeIr): boolean =>
      node.children.some((child) => child.node.json?.jsonType === 'array' || hasNestedTargetArray(child));
    const arrays = this.sourceArrays(sources, context, hasNestedTargetArray(target));
    if (arrays === undefined) {
      return undefined;
    }
    if (!arrays.length && !expression && !target.children.some((child) => this.hasBindings(child))) {
      if (!root && !target.node.json?.required) {
        return undefined;
      }
      return { setup: '', body: '[]', guards: [] };
    }

    const loops: Array<{ source: SourceExpression; collection: LiquidValue; scope: LoopScope }> = [];
    let itemContext = context;
    for (const array of arrays) {
      const collection = this.sourceValue(array, itemContext);
      const scope = this.loopScope(array.node);
      loops.push({ source: array, collection, scope });
      itemContext = { ...itemContext, scopes: [...itemContext.scopes, scope] };
    }
    const binding = this.bindings(target, context)[0];
    const loopOptions =
      expression?.kind === 'call' && expression.functoid.functoidId === 424 ? expression.functoid.loopOptions : binding?.jsonOptions;
    if (loopOptions && !this.validateLoopOptions(loopOptions, target, binding)) {
      return undefined;
    }
    if (loopOptions && (loopOptions.reverse || loopOptions.skip !== undefined || loopOptions.take !== undefined)) {
      if (loops.length !== 1 || !source || source.node.path !== loops[0].source.node.path) {
        this.errors.push({
          message: 'Loop options require one directly mapped source array.',
          pageId: binding?.pageId,
          elementId: binding?.elementId,
          targetPath: target.node.path,
        });
        return undefined;
      }
      loops[0].scope.options = loopOptions;
    }

    const item = target.children.find((child) => child.node.json?.isArrayItem);
    let rendered: RenderedNode | undefined;
    if (item) {
      const inheritedItem = this.sourceChild(source, item.node) ?? (source && source.node.json?.jsonType !== 'array' ? source : undefined);
      rendered = this.renderNode(item, itemContext, inheritedItem);
    } else {
      rendered = this.renderObject(target, itemContext, source, true);
    }
    if (!rendered) {
      rendered = { setup: '', body: 'null', guards: [] };
    }
    if (gateExpression) {
      const gate = this.compileExpression(gateExpression, itemContext);
      if (!gate) {
        return undefined;
      }
      rendered = { ...rendered, setup: gate.setup + rendered.setup, guards: [...gate.guards, ...rendered.guards] };
    }

    const separator = this.next();
    let itemBody =
      rendered.setup +
      this.wrap(rendered.guards, `${tag(`if ${separator}`)},${tag('endif')}${rendered.body}${tag(`assign ${separator} = true`)}`);
    for (let index = loops.length - 1; index >= 0; index--) {
      const loop = loops[index];
      itemBody = this.loopBody(loop, itemBody);
    }
    const guards: string[] = [];
    let body = `[${tag(`assign ${separator} = false`)}${itemBody}]`;
    const firstLoop = loops[0];
    if (firstLoop) {
      const collection = firstLoop.collection;
      const preserveNull = target.node.json?.nullable && source?.node.path === firstLoop.source.node.path;
      if (!root && !target.node.json?.required) {
        guards.push(...(collection.presence?.length ? collection.presence : [`${collection.expression} != nil`]));
        if (!preserveNull) {
          guards.push(`${collection.expression} != nil`);
        }
      }
      if (preserveNull) {
        body = `${tag(`if ${collection.expression} == nil`)}null${tag('else')}${body}${tag('endif')}`;
      }
    }
    return { setup: '', body, guards };
  }

  private renderMultipleSourceArray(
    target: TargetNodeIr,
    context: EmitContext,
    expression: Extract<MapExpression, { kind: 'call' }>,
    root: boolean
  ): RenderedNode | undefined {
    if (
      expression.functoid.loopOptions &&
      (expression.functoid.loopOptions.reverse ||
        expression.functoid.loopOptions.skip !== undefined ||
        expression.functoid.loopOptions.take !== undefined)
    ) {
      this.errors.push({
        message: 'Loop options on multi-source Looping are not supported; map each source separately.',
        pageId: expression.pageId,
        pageName: expression.pageName,
        elementId: expression.functoid.id,
        targetPath: target.node.path,
      });
      return undefined;
    }
    const sources = expression.args.map((argument) => this.recordSource(argument));
    if (sources.some((source) => !source || source.node.json?.jsonType !== 'array')) {
      this.errors.push({
        message: 'Multiple-source Looping requires source arrays for every input.',
        pageId: expression.pageId,
        elementId: expression.functoid.id,
        targetPath: target.node.path,
      });
      return undefined;
    }
    const sourceArrays = sources as SourceExpression[];
    const paths = [...new Set(sourceArrays.map((source) => source.node.path))];
    const separator = this.next();
    const present = this.next();
    const nonNull = this.next();
    let setup = tag(`assign ${present} = false`) + tag(`assign ${nonNull} = false`);
    let branches = '';
    const hasNestedTargetArray = (node: TargetNodeIr): boolean =>
      node.children.some((child) => child.node.json?.jsonType === 'array' || hasNestedTargetArray(child));

    for (const [sourceIndex, source] of sourceArrays.entries()) {
      const branchContext: EmitContext = {
        ...context,
        loopBranches: [...(context.loopBranches ?? []), { active: source.node.path, paths }],
      };
      const referenced = [source];
      const gateExpression = this.recordGate(expression.args[sourceIndex]);
      if (gateExpression) {
        this.collectSources(gateExpression, referenced);
      }
      const collectTarget = (node: TargetNodeIr): void => {
        for (const binding of this.bindings(node, branchContext)) {
          this.collectSources(binding.expression, referenced);
        }
        node.children.forEach(collectTarget);
      };
      target.children.forEach(collectTarget);
      const arrays = this.sourceArrays(referenced, branchContext, hasNestedTargetArray(target));
      if (!arrays?.length) {
        if (arrays) {
          this.errors.push({
            message: 'Multiple-source Looping inputs must contain an unscoped source array.',
            pageId: expression.pageId,
            elementId: expression.functoid.id,
            targetPath: target.node.path,
          });
        }
        return undefined;
      }

      const loops: Array<{ collection: LiquidValue; scope: LoopScope }> = [];
      let itemContext = branchContext;
      for (const array of arrays) {
        const collection = this.sourceValue(array, itemContext);
        const scope = this.loopScope(array.node);
        loops.push({ collection, scope });
        itemContext = { ...itemContext, scopes: [...itemContext.scopes, scope] };
      }
      const first = loops[0].collection;
      setup +=
        first.setup +
        this.wrap(first.presence?.length ? first.presence : [`${first.expression} != nil`], tag(`assign ${present} = true`)) +
        tag(`if ${first.expression} != nil`) +
        tag(`assign ${nonNull} = true`) +
        tag('endif');

      const item = target.children.find((child) => child.node.json?.isArrayItem);
      const inheritedItem = item ? this.sourceChild(source, item.node) : undefined;
      let rendered = item ? this.renderNode(item, itemContext, inheritedItem) : this.renderObject(target, itemContext, source, true);
      if (gateExpression) {
        const gate = this.compileExpression(gateExpression, itemContext);
        if (!gate) {
          return undefined;
        }
        rendered = {
          setup: gate.setup + (rendered?.setup ?? ''),
          body: rendered?.body ?? 'null',
          guards: [...gate.guards, ...(rendered?.guards ?? [])],
        };
      }
      let itemBody =
        (rendered?.setup ?? '') +
        this.wrap(
          rendered?.guards ?? [],
          `${tag(`if ${separator}`)},${tag('endif')}${rendered?.body ?? 'null'}${tag(`assign ${separator} = true`)}`
        );
      for (let index = loops.length - 1; index >= 0; index--) {
        const loop = loops[index];
        itemBody = this.loopBody(loop, itemBody);
      }
      branches += itemBody;
    }
    let body = `[${tag(`assign ${separator} = false`)}${branches}]`;
    if (target.node.json?.nullable) {
      body = `${tag(`if ${nonNull} == false`)}null${tag('else')}${body}${tag('endif')}`;
    }
    return { setup, body, guards: !root && !target.node.json?.required ? [`${present} == true`] : [] };
  }

  private hasBindings(target: TargetNodeIr): boolean {
    return target.bindings.length > 0 || target.children.some((child) => this.hasBindings(child));
  }

  private collectSources(expression: MapExpression, sources: SourceExpression[]): void {
    if (expression.kind === 'source') {
      sources.push(expression);
    } else if (expression.kind === 'default') {
      this.collectSources(expression.value, sources);
    } else if (expression.kind === 'call') {
      expression.args.forEach((argument) => this.collectSources(argument, sources));
    }
  }

  private sourceArrays(sources: SourceExpression[], context: EmitContext, oneLevel = false): SourceExpression[] | undefined {
    const scoped = new Set(context.scopes.map((scope) => scope.source.path));
    const found = new Map<string, SourceExpression>();
    for (const source of sources) {
      let added = false;
      source.ancestors.forEach((node, index) => {
        if (oneLevel && added) {
          return;
        }
        if (node.json?.jsonType === 'array' && !scoped.has(node.path) && !found.has(node.path)) {
          found.set(node.path, { kind: 'source', node, ancestors: source.ancestors.slice(0, index + 1) });
          added = true;
        } else if (node.json?.jsonType === 'array' && !scoped.has(node.path)) {
          added = true;
        }
      });
    }
    const arrays = [...found.values()].sort((left, right) => left.ancestors.length - right.ancestors.length);
    for (let index = 1; index < arrays.length; index++) {
      if (!arrays[index].ancestors.some((ancestor) => ancestor.path === arrays[index - 1].node.path)) {
        this.errors.push({
          message: 'A target array maps independent source arrays. Use explicit looping to define how they are combined.',
          targetPath: context.targetPath,
        });
        return undefined;
      }
    }
    return arrays;
  }

  private sourceValue(source: SourceExpression, context: EmitContext): LiquidValue {
    const ancestors = source.ancestors;
    let expression = 'content';
    let start = 1;
    let foundScope = false;
    for (let index = context.scopes.length - 1; index >= 0; index--) {
      const scope = context.scopes[index];
      const position = ancestors.findIndex((ancestor) => ancestor.path === scope.source.path);
      if (position >= 0) {
        expression = scope.variable;
        start = position + 1;
        foundScope = true;
        break;
      }
    }
    if (!foundScope && ancestors[0]?.json?.jsonType === 'array' && ancestors.length > 1) {
      expression += '[0]';
    }
    const presence: string[] = [];
    for (let index = start; index < ancestors.length; index++) {
      const node = ancestors[index];
      if (!node.json?.isArrayItem) {
        const key = this.key(node.json?.propertyName ?? node.name);
        presence.push(`${expression} != nil`, `${expression} hasKey ${key}`);
        expression += `[${key}]`;
      }
      if (node.json?.jsonType === 'array' && index < ancestors.length - 1) {
        expression += '[0]';
      }
    }
    return {
      expression,
      setup: '',
      valueType: source.node.json?.jsonType ?? 'unknown',
      guards: [],
      presence,
      arrayItemType: source.node.json?.itemType,
      arrayItemNullable: source.node.json?.itemNullable,
    };
  }

  private compileExpression(expression: MapExpression, context: EmitContext): LiquidValue | undefined {
    if (expression.kind === 'source') {
      return this.sourceValue(expression, context);
    }
    if (expression.kind === 'constant') {
      const variable = this.next();
      return {
        expression: variable,
        setup:
          expression.valueType === 'boolean' ? tag(`assign ${variable} = ${expression.value}`) : assignLiteral(variable, expression.value),
        valueType: expression.valueType ?? 'string',
        guards: [],
      };
    }
    if (expression.kind === 'default') {
      const value = this.compileExpression(expression.value, context);
      if (!value) {
        return undefined;
      }
      const variable = this.next();
      return {
        expression: variable,
        setup:
          value.setup +
          tag(`assign ${variable} = ${value.expression}`) +
          tag(`if ${variable} == nil or ${variable} == ''`) +
          assignLiteral(variable, expression.fallback) +
          tag('endif'),
        valueType: value.valueType,
        guards: value.guards,
      };
    }
    const value = this.compileCall(expression, context);
    const key = JSON.stringify([expression.pageId, expression.functoid.id]);
    const candidate = this.previewCandidates.get(key) ?? {
      pageId: expression.pageId,
      elementId: expression.functoid.id,
      fragments: new Set<string>(),
    };
    candidate.fragments.add(value?.setup ?? '');
    this.previewCandidates.set(key, candidate);
    return value;
  }

  private compileCall(expression: Extract<MapExpression, { kind: 'call' }>, context: EmitContext): LiquidValue | undefined {
    const id = expression.functoid.functoidId;
    const support = getLiquidFunctoidSupport(id);
    if (support.level === 'unsupported' || support.level === 'deferred') {
      this.errors.push({
        message: `${expression.functoid.name}: ${support.unsupportedReason}`,
        pageId: expression.pageId,
        pageName: expression.pageName,
        elementId: expression.functoid.id,
        targetPath: context.targetPath,
      });
      return undefined;
    }
    if (id === 9126) {
      return this.compileValueChanged(expression, context);
    }
    if (id === 374) {
      const sources: SourceExpression[] = [];
      expression.args.forEach((argument) => this.collectSources(argument, sources));
      const arrays = this.sourceArrays(sources, context);
      if (!arrays) {
        return undefined;
      }
      if (arrays.length) {
        return this.compileFlattening(expression, context, arrays);
      }
    }
    if ([322, 324, 325, 326, 327, 328].includes(id)) {
      return this.compileAggregate(expression, context);
    }
    if (id === 323) {
      return this.compileIndex(expression, context);
    }
    const args = expression.args.map((argument) => this.compileExpression(argument, context));
    if (args.some((argument) => !argument)) {
      return undefined;
    }
    const values = args as LiquidValue[];
    let setup = values.map((value) => value.setup).join('');
    let computation = '';
    const guards = values.flatMap((value) => value.guards);
    const numericGuards: string[] = [];
    const result = this.next();
    const argument = (index: number): string => values[index]?.expression ?? "''";
    const normalize = (index: number, guard = true): string => {
      const number = this.next();
      setup +=
        tag(`assign ${number} = nil`) +
        tag(`if ${argument(index)} != nil`) +
        tag(`assign ${number} = ${argument(index)} | Round: 15`) +
        tag('endif');
      if (guard) {
        numericGuards.push(`${number} != nil`);
      }
      return number;
    };
    const assign = (value: string): void => {
      computation += tag(`assign ${result} = ${value}`);
    };
    const condition = (test: string): void => {
      computation += tag(`assign ${result} = false`) + tag(`if ${test}`) + tag(`assign ${result} = true`) + tag('endif');
    };
    const logical = (index: number): string => {
      if (values[index]?.valueType === 'boolean') {
        return argument(index);
      }
      const truth = this.next();
      const number = normalize(index, false);
      const text = this.next();
      setup += tag(`assign ${truth} = false`) + tag(`assign ${text} = ${argument(index)} | Append: '' | Strip | Downcase`);
      setup +=
        tag(`if ${text} == 'true'`) +
        tag(`assign ${truth} = true`) +
        tag(`elsif ${number} != nil`) +
        tag(`if ${number} > 0`) +
        tag(`assign ${truth} = true`) +
        tag('endif') +
        tag('endif');
      return truth;
    };
    let valueType: ValueType = 'string';
    let explicitNull = false;

    switch (id) {
      case 101: {
        valueType = 'number';
        computation +=
          tag(`assign ${result} = 0`) +
          tag(`if ${argument(1)} == ''`) +
          tag(`assign ${result} = 1`) +
          tag(`elsif ${argument(0)} contains ${argument(1)}`) +
          tag(`assign ${result} = ${argument(0)} | Split: ${argument(1)} | First | Size | Plus: 1`) +
          tag('endif');
        break;
      }
      case 102: {
        const length = normalize(1);
        assign(`${argument(0)} | Slice: 0, ${length}`);
        break;
      }
      case 103:
        assign(`${argument(0)} | Downcase`);
        break;
      case 104: {
        const length = normalize(1);
        const start = this.next();
        computation += tag(`assign ${start} = ${length} | Times: -1`);
        assign(`${argument(0)} | Slice: ${start}, ${length}`);
        break;
      }
      case 105: {
        valueType = 'number';
        assign(`${argument(0)} | Append: '' | Size`);
        break;
      }
      case 106: {
        const start = normalize(1);
        const end = normalize(2);
        const offset = this.next();
        const length = this.next();
        computation += tag(`assign ${offset} = ${start} | Minus: 1`) + tag(`assign ${length} = ${end} | Minus: ${start} | Plus: 1`);
        assign(`${argument(0)} | Slice: ${offset}, ${length}`);
        break;
      }
      case 107:
        assign(values.slice(1).reduce((acc, value) => `${acc} | Append: ${value.expression}`, argument(0)));
        break;
      case 108:
      case 109:
        assign(argument(0) + (id === 108 ? ' | Lstrip' : ' | Rstrip'));
        break;
      case 110:
        assign(`${argument(0)} | Upcase`);
        break;
      case 111: {
        valueType = 'number';
        assign(`${normalize(0)} | Abs`);
        break;
      }
      case 112: {
        valueType = 'number';
        const number = normalize(0);
        assign(`${number} | Round`);
        computation += tag(`if ${result} > ${number}`) + tag(`assign ${result} = ${result} | Minus: 1`) + tag('endif');
        break;
      }
      case 113:
      case 114: {
        valueType = 'number';
        const numbers = values.map((_, index) => normalize(index));
        assign(numbers[0]);
        for (const number of numbers.slice(1)) {
          computation += tag(`if ${number}${id === 113 ? ' > ' : ' < '}${result}`) + tag(`assign ${result} = ${number}`) + tag('endif');
        }
        break;
      }
      case 115:
      case 118:
      case 119:
      case 120:
      case 121: {
        valueType = 'number';
        const numbers = values.map((_, index) => normalize(index));
        const filter = { 115: 'Modulo', 118: 'Plus', 119: 'Minus', 120: 'Times', 121: 'DividedBy' }[id];
        if (id === 115 || id === 121) {
          computation += tag(`assign ${result} = nil`) + tag(`if ${numbers[1]} != 0`);
        }
        assign(numbers.slice(1).reduce((acc, number) => `${acc} | ${filter}: ${number}`, numbers[0]));
        if (id === 115 || id === 121) {
          computation += tag('endif');
        }
        break;
      }
      case 116: {
        valueType = 'number';
        const number = normalize(0);
        const difference = this.next();
        let scaled = number;
        let factor: string | undefined;
        let places = 0;
        if (expression.args.length === 2) {
          const placesArg = expression.args[1];
          if (placesArg.kind !== 'constant' || !/^[+-]?\d+$/.test(placesArg.value.trim())) {
            this.errors.push({
              message: 'Round decimal places must be a constant integer between -12 and 12 in Liquid maps.',
              pageId: expression.pageId,
              pageName: expression.pageName,
              elementId: expression.functoid.id,
              targetPath: context.targetPath,
            });
            return undefined;
          }
          places = Number(placesArg.value);
          if (!Number.isInteger(places) || places < -12 || places > 12) {
            this.errors.push({
              message: 'Round decimal places must be a constant integer between -12 and 12 in Liquid maps.',
              pageId: expression.pageId,
              pageName: expression.pageName,
              elementId: expression.functoid.id,
              targetPath: context.targetPath,
            });
            return undefined;
          }
          if (places !== 0) {
            factor = this.next();
            scaled = this.next();
            setup += tag(`assign ${factor} = ${10 ** Math.abs(places)} | Round: 15`);
            numericGuards.push(`${number} >= -1000000000000000`, `${number} <= 1000000000000000`);
            this.warnings.push({
              message:
                'Round with decimal places omits values outside -1000000000000000 to 1000000000000000 to avoid DotLiquid numeric overflow.',
              pageId: expression.pageId,
              pageName: expression.pageName,
              elementId: expression.functoid.id,
              targetPath: context.targetPath,
            });
            computation += tag(`assign ${scaled} = ${number}${places > 0 ? ' | Times: ' : ' | DividedBy: '}${factor}`);
          }
        }
        assign(`${scaled} | Round`);
        computation +=
          tag(`assign ${difference} = ${scaled} | Minus: ${result}`) +
          tag(`if ${difference} == 0.5`) +
          tag(`assign ${result} = ${result} | Plus: 1`) +
          tag('endif');
        if (factor) {
          computation += tag(`assign ${result} = ${result}${places > 0 ? ' | DividedBy: ' : ' | Times: '}${factor}`);
        }
        break;
      }
      case 123:
      case 124:
      case 125: {
        const format = { 123: 'yyyy-MM-dd', 124: 'HH:mm:ss', 125: 'yyyy-MM-ddTHH:mm:ss' }[id];
        assign(`'now' | Date: '${format}'`);
        break;
      }
      case 311:
      case 312:
      case 313:
      case 314:
      case 315:
      case 316: {
        valueType = 'boolean';
        const operator = { 311: '>', 312: '>=', 313: '<', 314: '<=', 315: '==', 316: '!=' }[id];
        if (id >= 315 && values.every((value) => value.valueType === 'string')) {
          const leftNumber = normalize(0, false);
          const rightNumber = normalize(1, false);
          computation += tag(`if ${leftNumber} != nil and ${rightNumber} != nil`);
          condition(`${leftNumber} ${operator} ${rightNumber}`);
          computation += tag('else');
          condition(`${argument(0)} ${operator} ${argument(1)}`);
          computation += tag('endif');
          break;
        }
        const numeric = id <= 314 || values.some((value) => value.valueType === 'number' || value.valueType === 'integer');
        const left = numeric ? normalize(0) : argument(0);
        const right = numeric ? normalize(1) : argument(1);
        condition(`${left} ${operator} ${right}`);
        break;
      }
      case 317: {
        valueType = 'boolean';
        condition(`${argument(0)} != nil and ${argument(0)} != ''`);
        break;
      }
      case 318: {
        valueType = 'boolean';
        const formatted = this.next();
        computation += tag(`assign ${formatted} = ${argument(0)} | Date: 'yyyyMMddHHmmssfff'`);
        condition(`${argument(0)} != nil and ${argument(0)} != '' and ${formatted} != ${argument(0)}`);
        break;
      }
      case 319: {
        valueType = 'boolean';
        const number = normalize(0, false);
        condition(`${argument(0)} != nil and ${argument(0)} != '' and ${number} != nil`);
        break;
      }
      case 320:
      case 321: {
        valueType = 'boolean';
        condition(values.map((_, index) => logical(index)).join(id === 320 ? ' or ' : ' and '));
        break;
      }
      case 374:
      case 375:
        return {
          expression: argument(1),
          setup,
          valueType: values[1]?.valueType ?? 'unknown',
          guards: [...guards, `${argument(0)} == true`],
          presence: values[1]?.presence,
        };
      case 376: {
        assign('nil');
        valueType = 'null';
        explicitNull = true;
        break;
      }
      case 474: {
        valueType = 'number';
        if (!context.scopes.length) {
          this.errors.push({
            message: 'Iteration must be used inside a mapped array.',
            pageId: expression.pageId,
            elementId: expression.functoid.id,
          });
          return undefined;
        }
        assign(context.scopes[context.scopes.length - 1].index);
        break;
      }
      case 701: {
        valueType = 'boolean';
        condition(values[0]?.valueType === 'array' ? `${argument(0)} != nil and ${argument(0)}.size > 0` : `${argument(0)} != nil`);
        break;
      }
      case 705: {
        valueType = 'boolean';
        computation += tag(`assign ${result} = true`) + tag(`if ${logical(0)}`) + tag(`assign ${result} = false`) + tag('endif');
        break;
      }
      case 706: {
        valueType = 'boolean';
        condition(`${argument(0)} == nil or ${argument(0)} == ''`);
        break;
      }
      default: {
        const options: LiquidExtensionOptions = {
          argumentTypes: values.map((value) => value.valueType),
          argumentElementTypes: values.map((value) => value.arrayItemType ?? 'unknown'),
          argumentLiterals: expression.args.map((arg) => {
            if (arg.kind !== 'constant') {
              return undefined;
            }
            if (arg.valueType === 'boolean') {
              return arg.value === 'true';
            }
            if (arg.valueType === 'number') {
              return Number(arg.value);
            }
            return arg.value;
          }),
        };
        const arguments_ = values.map((value) => value.expression);
        const extension = emitLiquidExtension(id, arguments_, () => this.next(), options);
        if (!extension) {
          this.errors.push({
            message:
              getLiquidExtensionUnsupportedReason(id, arguments_, options) ??
              `Liquid emission for functoid ${expression.functoid.name} is not implemented.`,
            pageId: expression.pageId,
            pageName: expression.pageName,
            elementId: expression.functoid.id,
            targetPath: context.targetPath,
          });
          return undefined;
        }
        const arrayItemType =
          extension.valueType === 'array'
            ? id === 9154
              ? 'integer'
              : id === 9150
                ? 'string'
                : (values[0]?.arrayItemType ?? extension.arrayElementType)
            : undefined;
        const guardedArray = id >= 9150 && id <= 9153;
        return {
          expression: extension.expression,
          setup:
            setup +
            (guardedArray
              ? tag(`assign ${extension.expression} = nil`) + this.wrap([`${argument(0)} != nil`], extension.setup)
              : extension.setup),
          valueType: extension.valueType,
          guards: [...guards, ...(extension.guard ? [extension.guard] : [])],
          arrayItemType,
          arrayItemNullable: id === 9153 || id === 9150 || id === 9154 ? false : values[0]?.arrayItemNullable,
          presence: guardedArray ? values[0]?.presence : undefined,
        };
      }
    }
    const computationGuards = [...numericGuards];
    if ([101, 102, 103, 104, 105, 106, 108, 109, 110].includes(id)) {
      computationGuards.push(`${argument(0)} != nil`);
      if (id === 101) {
        computationGuards.push(`${argument(1)} != nil`);
      }
    }
    const guardedComputation = computationGuards.length
      ? tag(`assign ${result} = nil`) + this.wrap(computationGuards, computation)
      : computation;
    return {
      expression: result,
      setup: setup + guardedComputation,
      valueType,
      guards,
      presence: values.length === 1 ? values[0].presence : undefined,
      explicitNull,
    };
  }

  private compileValueChanged(expression: Extract<MapExpression, { kind: 'call' }>, context: EmitContext): LiquidValue | undefined {
    const scope = context.scopes[context.scopes.length - 1];
    const fail = (reason: string): undefined => {
      this.errors.push({
        message: `Value Changed ${reason}`,
        pageId: expression.pageId,
        pageName: expression.pageName,
        elementId: expression.functoid.id,
        targetPath: context.targetPath,
      });
      return undefined;
    };
    if (!scope?.changes || !scope.initializers || !scope.iterationSetup) {
      return fail('requires a mapped array loop.');
    }
    const key = `${expression.pageId}:${expression.functoid.id}`;
    const existing = scope.changes.get(key);
    if (existing) {
      return existing;
    }
    const sources: SourceExpression[] = [];
    this.collectSources(expression.args[0], sources);
    const unscoped = this.sourceArrays(sources, context);
    if (!unscoped || unscoped.length) {
      return fail('requires its input arrays to be in the current loop scope.');
    }
    const input = this.compileExpression(expression.args[0], context);
    if (!input) {
      return undefined;
    }
    if (!['string', 'number', 'integer', 'boolean', 'null'].includes(input.valueType) || input.guards.length) {
      return fail('requires an unconditional scalar input with a known JSON type.');
    }
    const previous = this.next();
    const seen = this.next();
    const current = this.next();
    const result = this.next();
    const value: LiquidValue = { expression: result, setup: '', valueType: 'boolean', guards: [] };
    scope.changes.set(key, value);
    scope.initializers.push(tag(`assign ${seen} = false`));
    let setup = input.setup + tag(`assign ${current} = ${input.expression}`);
    if (input.valueType === 'number' || input.valueType === 'integer') {
      setup += tag(`if ${current} != nil`) + tag(`assign ${current} = ${current} | Round: 15`) + tag('endif');
    }
    setup +=
      tag(`assign ${result} = false`) +
      tag(`if ${seen} == false`) +
      tag(`assign ${result} = true`) +
      tag(`elsif ${current} != ${previous}`) +
      tag(`assign ${result} = true`) +
      tag('endif') +
      tag(`assign ${previous} = ${current}`) +
      tag(`assign ${seen} = true`);
    scope.iterationSetup.push(setup);
    return value;
  }

  private compileFlattening(
    expression: Extract<MapExpression, { kind: 'call' }>,
    context: EmitContext,
    arrays: SourceExpression[]
  ): LiquidValue | undefined {
    let loopContext = context;
    const loops: Array<{ collection: LiquidValue; scope: LoopScope }> = [];
    for (const array of arrays) {
      const collection = this.sourceValue(array, loopContext);
      const scope = this.loopScope(array.node);
      loops.push({ collection, scope });
      loopContext = { ...loopContext, scopes: [...loopContext.scopes, scope] };
    }
    const condition = this.compileExpression(expression.args[0], loopContext);
    const value = this.compileExpression(expression.args[1], loopContext);
    if (!condition || !value) {
      return undefined;
    }
    const result = this.next();
    const found = this.next();
    let body =
      condition.setup +
      value.setup +
      this.wrap(
        [...condition.guards, ...value.guards, `${condition.expression} == true`],
        tag(`assign ${result} = ${value.expression}`) + tag(`assign ${found} = true`) + tag('break')
      );
    for (let index = loops.length - 1; index >= 0; index--) {
      const loop = loops[index];
      body = this.loopBody(loop, body + tag(`if ${found}`) + tag('break') + tag('endif'));
    }
    return {
      expression: result,
      setup: tag(`assign ${result} = nil`) + tag(`assign ${found} = false`) + body,
      valueType: value.valueType,
      guards: [`${found} == true`],
    };
  }

  private compileIndex(expression: Extract<MapExpression, { kind: 'call' }>, context: EmitContext): LiquidValue | undefined {
    const input = expression.args[0];
    if (expression.args.length !== 2) {
      this.errors.push({
        message: 'Index requires a source value and one 1-based position.',
        pageId: expression.pageId,
        elementId: expression.functoid.id,
        targetPath: context.targetPath,
      });
      return undefined;
    }
    const index = this.compileExpression(expression.args[1], context);
    if (!input || !index) {
      return undefined;
    }
    const sources: SourceExpression[] = [];
    this.collectSources(input, sources);
    const arrays = this.sourceArrays(sources, context);
    if (!arrays || arrays.length !== 1 || input.kind !== 'source') {
      this.errors.push({
        message: 'Index requires a source value from one array in the current scope.',
        pageId: expression.pageId,
        elementId: expression.functoid.id,
      });
      return undefined;
    }
    const collection = this.sourceValue(arrays[0], context);
    const number = this.next();
    const offset = this.next();
    const item = this.next();
    const result = this.next();
    const itemContext = { ...context, scopes: [...context.scopes, { source: arrays[0].node, variable: item, index: number }] };
    const selected = this.sourceValue(input, itemContext);
    const itemNode = input.node.json?.jsonType === 'array' ? input.node.children.find((child) => child.json?.isArrayItem) : input.node;
    return {
      expression: result,
      setup:
        index.setup +
        collection.setup +
        tag(`assign ${number} = nil`) +
        tag(`if ${index.expression} != nil`) +
        tag(`assign ${number} = ${index.expression} | Round: 15`) +
        tag('endif') +
        tag(`assign ${result} = nil`) +
        tag(`if ${number} != nil and ${number} >= 1`) +
        tag(`assign ${offset} = ${number} | Minus: 1`) +
        tag(`assign ${item} = ${collection.expression}[${offset}]`) +
        tag(`assign ${result} = ${selected.expression}`) +
        tag('endif'),
      valueType: itemNode?.json?.jsonType ?? 'unknown',
      guards: [...index.guards],
    };
  }

  private compileAggregate(expression: Extract<MapExpression, { kind: 'call' }>, context: EmitContext): LiquidValue | undefined {
    const input = expression.args[0];
    if (!input) {
      return undefined;
    }
    const id = expression.functoid.functoidId;
    const sources: SourceExpression[] = [];
    this.collectSources(input, sources);
    const arrays = this.sourceArrays(sources, context);
    if (!arrays) {
      return undefined;
    }
    let loopContext = context;
    const loops: Array<{ collection: LiquidValue; scope: LoopScope }> = [];
    for (const array of arrays) {
      const collection = this.sourceValue(array, loopContext);
      const scope = this.loopScope(array.node);
      loops.push({ collection, scope });
      loopContext = { ...loopContext, scopes: [...loopContext.scopes, scope] };
    }
    const value = this.compileExpression(input, loopContext);
    const separator = id === 328 && expression.args[1] ? this.compileExpression(expression.args[1], context) : undefined;
    if (!value || (id === 328 && expression.args[1] && !separator)) {
      return undefined;
    }
    const result = this.next();
    const count = this.next();
    const number = this.next();
    let initial =
      tag(`assign ${count} = 0`) +
      tag(`assign ${result}${id === 326 || id === 327 ? ' = nil' : id === 328 ? " = ''" : ' = 0 | Round: 15'}`);
    let body = value.setup;
    if (id === 322) {
      body += this.wrap([...value.guards, ...(value.presence ?? [])], tag(`assign ${count} = ${count} | Plus: 1`));
    } else if (id === 328) {
      body += this.wrap(
        [...value.guards, `${value.expression} != nil`],
        tag(`if ${count} > 0`) +
          tag(`assign ${result} = ${result} | Append: ${separator?.expression ?? "','"}`) +
          tag('endif') +
          tag(`assign ${result} = ${result} | Append: ${value.expression}`) +
          tag(`assign ${count} = ${count} | Plus: 1`)
      );
    } else {
      body +=
        tag(`assign ${number} = nil`) +
        tag(`if ${value.expression} != nil`) +
        tag(`assign ${number} = ${value.expression} | Round: 15`) +
        tag('endif') +
        this.wrap(
          [...value.guards, `${number} != nil`],
          (id === 326 || id === 327
            ? tag(`if ${result} == nil or ${number}${id === 326 ? ' < ' : ' > '}${result}`) +
              tag(`assign ${result} = ${number}`) +
              tag('endif')
            : tag(`assign ${result} = ${result} | Plus: ${number}`)) + tag(`assign ${count} = ${count} | Plus: 1`)
        );
    }
    for (let index = loops.length - 1; index >= 0; index--) {
      const loop = loops[index];
      body = this.loopBody(loop, body);
    }
    if (id === 322) {
      body += tag(`assign ${result} = ${count}`);
    } else if (id === 325) {
      body +=
        tag(`if ${count} > 0`) +
        tag(`assign ${result} = ${result} | DividedBy: ${count}`) +
        tag('else') +
        tag(`assign ${result} = nil`) +
        tag('endif');
    }
    initial = (separator?.setup ?? '') + initial;
    return {
      expression: result,
      setup: initial + body,
      valueType: id === 328 ? 'string' : 'number',
      guards: separator?.guards ?? [],
    };
  }
}
