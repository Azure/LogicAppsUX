import type { MapDocument } from '../../model/mapModel';
import type { SchemaTree } from '../../model/schemaModel';
import { MapIrBuilder } from '../ir/mapIrBuilder';
import type { MapDiagnostic } from '../ir/mapIr';
import { LiquidEmitter, type FunctoidPreview } from './liquidEmitter';
import { formatLiquidJson } from './liquidFormatter';

export interface LiquidCompileResult {
  success: boolean;
  liquid?: string;
  errors: MapDiagnostic[];
  warnings: MapDiagnostic[];
  functoidPreviews?: FunctoidPreview[];
}

export class LiquidCompiler {
  public compile(map: MapDocument, source: SchemaTree, target: SchemaTree): LiquidCompileResult {
    if (source.sourceFormat !== 'jsonSchema' || target.sourceFormat !== 'jsonSchema') {
      return {
        success: false,
        errors: [{ message: 'Liquid maps require both source and target to be JSON Schemas. Mixed JSON/XML maps are not supported.' }],
        warnings: [],
      };
    }
    if (map.customXslt || map.customExtensionXml) {
      return { success: false, errors: [{ message: 'Custom XSLT and extension objects are not supported in Liquid maps.' }], warnings: [] };
    }
    const ir = new MapIrBuilder().build(map, source, target);
    const emitted = new LiquidEmitter().emit(ir);
    const errors = [...ir.errors, ...emitted.errors];
    return {
      success: errors.length === 0,
      ...(errors.length === 0 ? { liquid: formatLiquidJson(emitted.liquid), functoidPreviews: emitted.functoidPreviews } : {}),
      errors,
      warnings: [...ir.warnings, ...emitted.warnings],
    };
  }
}
