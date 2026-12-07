import { describe, expect, test } from 'vitest';
import { FunctoidCategory, LinkEndpointType } from '../src/model';
import { BtmSerializer } from '../src/schema/btmSerializer';
import { escapeJsonSchemaPathSegment } from '../src/schema/json/jsonSchemaPath';

describe('JSON Schema BTM persistence', () => {
  const serializer = new BtmSerializer();

  test('round-trips JSON formats and escaped property paths, with no change to XSD references', () => {
    const map = serializer.createNew('Schemas/source.schema.json', 'Schemas/target.schema.json', 'Json map');
    map.sourceSchema = { location: map.sourceSchema.location, rootName: 'Order', format: 'jsonSchema' };
    map.targetSchema = { location: map.targetSchema.location, rootName: 'Invoice', format: 'jsonSchema' };
    const sourcePath = `/Order/${escapeJsonSchemaPathSegment('a&b/"~[x]\\')}`;
    const targetPath = `/Invoice/${escapeJsonSchemaPathSegment('@id')}`;
    map.pages[0].links.push({
      id: 'one',
      sourceId: sourcePath,
      sourcePath,
      targetId: targetPath,
      targetPath,
      sourceType: LinkEndpointType.SchemaNode,
      targetType: LinkEndpointType.SchemaNode,
    });
    let saved = serializer.serialize(map);
    expect(saved).toContain('Location="Schemas/source.schema.json" Format="JsonSchema"');
    expect(saved).toContain('RootNode_Name="Order"');
    for (let index = 0; index < 3; index++) {
      const reopened = serializer.deserialize(saved);
      expect(reopened.sourceSchema).toMatchObject({ format: 'jsonSchema', rootName: 'Order' });
      expect(reopened.targetSchema).toMatchObject({ format: 'jsonSchema', rootName: 'Invoice' });
      expect(reopened.pages[0].links[0]).toMatchObject({ sourcePath, targetPath });
      saved = serializer.serialize(reopened);
    }

    const xsd = serializer.createNew('source.xsd', 'target.xsd');
    const before = serializer.serialize(xsd);
    xsd.sourceSchema.format = 'xsd';
    xsd.targetSchema.format = 'xsd';
    expect(serializer.serialize(xsd)).toBe(before);
    expect(before).not.toContain('Format=');
    expect(serializer.deserialize(before).sourceSchema.format).toBeUndefined();
  });

  test('rejects unknown formats and inline or locationless JSON schema references', () => {
    expect(() => serializer.deserialize('<mapsource><SrcTree><Reference Location="x" Format="Yaml"/></SrcTree></mapsource>')).toThrow(
      /Unsupported/
    );
    expect(() => serializer.deserialize('<mapsource><SrcTree><Reference Format="JsonSchema"/></SrcTree></mapsource>')).toThrow(/Location/);
    const map = serializer.createNew('', 'target.xsd');
    map.sourceSchema.format = 'jsonSchema';
    expect(() => serializer.serialize(map)).toThrow(/Location/);
  });

  test('preserves empty, structural-looking and XML-sensitive JSON property paths', () => {
    const map = serializer.createNew('source.json', 'target.json');
    map.sourceSchema.format = 'jsonSchema';
    map.targetSchema.format = 'jsonSchema';
    const names = ['', 'a/b', '\\', '[1]', '~', '<Sequence>', '@id', 'first\nline', 'quoted"&'];
    map.pages[0].links = names.map((name, index) => {
      const path = `/Root/${escapeJsonSchemaPathSegment(name)}`;
      return {
        id: String(index),
        sourceId: path,
        sourcePath: path,
        targetId: path,
        targetPath: path,
        sourceType: LinkEndpointType.SchemaNode,
        targetType: LinkEndpointType.SchemaNode,
      };
    });
    const reopened = serializer.deserialize(serializer.serialize(map));
    expect(reopened.pages[0].links.map((link) => link.sourcePath)).toEqual(map.pages[0].links.map((link) => link.sourcePath));
    expect(reopened.pages[0].links.map((link) => link.targetPath)).toEqual(map.pages[0].links.map((link) => link.targetPath));
  });

  test('retains all Liquid extension FIDs and categories from native and saved BTMs', () => {
    const categories: [number[], FunctoidCategory][] = [
      [[9101, 9102, 9103, 9104, 9105, 9106, 9107, 9108, 9109, 9110, 9111, 9112], FunctoidCategory.String],
      [[9120, 9121, 9122, 9123, 9124, 9125, 9126], FunctoidCategory.Logical],
      [[9130], FunctoidCategory.Math],
      [[9140], FunctoidCategory.DateTime],
      [[9150, 9151, 9152, 9153, 9154], FunctoidCategory.Advanced],
    ];
    const functoids = categories
      .flatMap(([ids]) => ids)
      .map((id) => `<Functoid FunctoidID="${id}" Functoid-FID="${id}"/>`)
      .join('');
    const native = `<mapsource><SrcTree/><TrgTree/><Pages><Page Name="Page"><Functoids>${functoids}</Functoids></Page></Pages></mapsource>`;
    const parsed = serializer.deserialize(native);
    const reopened = serializer.deserialize(serializer.serialize(parsed));
    for (const [ids, category] of categories) {
      for (const id of ids) {
        expect(parsed.pages[0].functoids.find((f) => f.functoidId === id)?.category).toBe(category);
        expect(reopened.pages[0].functoids.find((f) => f.id === String(id))).toMatchObject({ functoidId: id, category });
      }
    }
  });
});
