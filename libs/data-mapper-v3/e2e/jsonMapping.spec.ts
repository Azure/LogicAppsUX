import { LiquidCompiler } from '../src/compiler/liquid/liquidCompiler';
import { BtmSerializer } from '../src/schema/btmSerializer';
import { JsonSchemaParser } from '../src/schema/json/jsonSchemaParser';
import { expect, test } from './fixtures/mapperHost';
import { createMap } from './fixtures/testData';

test('selects JSON schemas, links fields, compiles a BTM, and sends JSON to Test Map', async ({ mapper }) => {
  const sourcePath = 'Schemas/Order.schema.json';
  const targetPath = 'Schemas/Invoice.schema.json';
  const source = new JsonSchemaParser().parse(
    JSON.stringify({ title: 'Order', type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }),
    sourcePath
  );
  const target = new JsonSchemaParser().parse(
    JSON.stringify({ title: 'Invoice', type: 'object', properties: { invoiceId: { type: 'string' } }, required: ['invoiceId'] }),
    targetPath
  );
  const map = createMap();
  await mapper.open({ map, sourceSchema: null, targetSchema: null, availableSchemas: [sourcePath, targetPath] });
  const { host, ui } = mapper;

  for (const [side, schema, path] of [
    ['source', source, sourcePath],
    ['target', target, targetPath],
  ] as const) {
    const request = host.waitForNext('loadSchema');
    await ui.schemaPicker(side).click();
    await ui.page.getByRole('option', { name: path, exact: true }).click();
    expect(await request).toMatchObject({ side, path });
    await host.send({ type: 'schemaLoaded', data: { side, schema, path } });
    await expect(ui.treeNode(side, schema.rootElement.path)).toBeVisible();
  }

  await ui.connectSchemaNodes('/Order/id', '/Invoice/invoiceId');
  await expect(ui.links).toHaveCount(1);
  const compileRequest = host.waitForNext('compile');
  await ui.validateButton.click();
  const { data: currentMap } = await compileRequest;
  const serializer = new BtmSerializer();
  const reopened = serializer.deserialize(serializer.serialize(currentMap));
  expect(reopened.sourceSchema.format).toBe('jsonSchema');
  expect(reopened.targetSchema.format).toBe('jsonSchema');
  const result = new LiquidCompiler().compile(reopened, source, target);
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  expect(result.liquid).toBeTruthy();
  await host.send({
    type: 'compileResult',
    data: { success: true, outputKind: 'liquid', liquid: result.liquid, errors: [], warnings: [] },
  });
  await ui.page.getByRole('tab', { name: /Liquid/ }).click();
  await expect(ui.page.getByRole('document', { name: 'Read-only Liquid template preview' })).toHaveText(result.liquid!);

  const generate = host.waitForNext('generateInstance');
  await ui.testMapButton.click();
  expect((await generate).side).toBe('source');
  const run = host.waitForNext('testMapWithInput');
  await host.send({ type: 'instanceGenerated', data: { side: 'source', json: '{"id":"A-1"}' } });
  const request = await run;
  expect(request.data.inputJson).toBe('{"id":"A-1"}');
  await host.send({ type: 'testMapResult', data: { output: '{"invoiceId":"A-1"}', outputFormat: 'json' } });
  await expect(ui.page.locator('#mapper-output-panel pre')).toHaveText('{"invoiceId":"A-1"}');
});
