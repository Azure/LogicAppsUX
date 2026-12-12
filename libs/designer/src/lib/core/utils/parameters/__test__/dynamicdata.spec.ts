import { createLiteralValueSegment, DynamicLoadStatus, isBuiltInConnector } from '@microsoft/designer-ui';
import { getDynamicInputsFromSchema, getDynamicOutputsFromSchema, getDynamicValues, getFolderItems } from '../dynamicdata';
import { getInputDependencies } from '../../../actions/bjsworkflow/initialize';
import {
  InitConnectionService,
  InitOperationManifestService,
  InitWorkflowService,
  SwaggerParser,
  unmap,
} from '@microsoft/logic-apps-shared';
import { expect, describe, test, afterEach, vitest } from 'vitest';
import * as ConnectorQueries from '../../../queries/connector';
import { getReactQueryClient } from '../../../ReactQueryProvider';
import { testSwagger } from './mocks';

describe('DynamicData', () => {
  describe('getDynamicInputsFromSchema', () => {
    const manifestService: any = {
      isSupported: () => true,
      isAliasingSupported: () => false,
      getOperationManifest() {
        return Promise.resolve({ properties: { inputsLocationSwapMap: [] } } as any);
      },
      isBuiltInConnector: () => false,
    };
    const dynamicSchema = {
      type: 'object',
      properties: {
        details: { type: 'object', properties: { name: { type: 'string' }, code: { type: 'number' } } },
        id: { type: 'string' },
      },
    };
    const dynamicParameter = {
      key: 'inputs.$.dynamicData',
      name: 'dynamicData',
      type: 'any',
      dynamicSchema: {
        extension: {
          dynamicState: { extension: { operationId: 'getApimSchema' }, isInput: true },
          parameters: { operationId: { parameterRefernce: 'apiManagement.operationId', required: true } },
        },
        type: 'DynamicProperties',
      },
    };
    test('should return parent parameter in dynamic schema when containing template expression', async () => {
      InitOperationManifestService(manifestService);

      const dynamicInputs = await getDynamicInputsFromSchema(
        dynamicSchema,
        dynamicParameter,
        { connectorId: '/connectionProviders/test', operationId: 'test', type: 'Test' },
        ['inputs.$.operationId'],
        { inputs: { operationId: 'SomeValue', dynamicData: { id: 'abc', details: '@triggerBody()' } } }
      );

      expect(dynamicInputs).toBeDefined();
      expect(dynamicInputs.length).toEqual(2);
      expect(dynamicInputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'inputs.$.dynamicData.details', value: '@triggerBody()' }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.id', value: 'abc' }),
        ])
      );
    });

    test('should return leaf parameters in dynamic schema when property values are present in definition', async () => {
      InitOperationManifestService(manifestService);

      const dynamicInputs = await getDynamicInputsFromSchema(
        dynamicSchema,
        dynamicParameter,
        { connectorId: '/connectionProviders/test', operationId: 'test', type: 'ApiManagement' },
        ['inputs.$.operationId'],
        { inputs: { operationId: 'SomeValue', dynamicData: { id: 'abc', details: { name: 'test', code: 123 } } } }
      );

      expect(dynamicInputs).toBeDefined();
      expect(dynamicInputs.length).toEqual(3);
      expect(dynamicInputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'inputs.$.dynamicData.details.name', value: 'test' }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.details.code', value: 123 }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.id', value: 'abc' }),
        ])
      );
    });

    test('should return only leaf parameters in dynamic schema for newly added action and not present in definition', async () => {
      InitOperationManifestService(manifestService);

      const dynamicInputs = await getDynamicInputsFromSchema(
        dynamicSchema,
        dynamicParameter,
        { connectorId: '/connectionProviders/test', operationId: 'test', type: 'ApiManagement' },
        ['inputs.$.operationId']
      );

      expect(dynamicInputs).toBeDefined();
      expect(dynamicInputs.length).toEqual(3);
      expect(dynamicInputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'inputs.$.dynamicData.details.name' }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.details.code' }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.id' }),
        ])
      );
    });

    test('should return object parameter in dynamic schema if it does not contain leaf properties', async () => {
      InitOperationManifestService(manifestService);
      const schema = {
        type: 'object',
        properties: {
          details: { type: 'object', properties: {} },
          id: { type: 'string' },
        },
      };

      const dynamicInputsWithDefinition = await getDynamicInputsFromSchema(
        schema,
        dynamicParameter,
        { connectorId: '/connectionProviders/test', operationId: 'test', type: 'ApiManagement' },
        ['inputs.$.operationId'],
        { inputs: { operationId: 'SomeValue', dynamicData: { id: 'abc', details: { name: 'test', code: 123 } } } }
      );

      expect(dynamicInputsWithDefinition).toBeDefined();
      expect(dynamicInputsWithDefinition.length).toEqual(2);
      expect(dynamicInputsWithDefinition).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'inputs.$.dynamicData.details', value: expect.objectContaining({ code: 123, name: 'test' }) }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.id', value: 'abc' }),
        ])
      );

      const dynamicInputs = await getDynamicInputsFromSchema(
        schema,
        dynamicParameter,
        { connectorId: '/connectionProviders/test', operationId: 'test', type: 'ApiManagement' },
        ['inputs.$.operationId']
      );

      expect(dynamicInputs).toBeDefined();
      expect(dynamicInputs.length).toEqual(2);
      expect(dynamicInputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'inputs.$.dynamicData.details' }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.id' }),
        ])
      );
    });

    test('should return only leaf parameters in dynamic schema with aliasing parameters for the property values are present in definition', async () => {
      InitOperationManifestService(manifestService);
      const dynamicSchemaWithAliases = {
        type: 'object',
        properties: {
          details: {
            type: 'object',
            properties: {
              name: { type: 'string', 'x-ms-alias': 'inputs/dynamicData/name' },
              code: { type: 'number', 'x-ms-alias': 'inputs/dynamicData/code' },
            },
          },
          id: { type: 'string' },
        },
      };

      const dynamicInputs = await getDynamicInputsFromSchema(
        dynamicSchemaWithAliases,
        { ...dynamicParameter, alias: 'inputs/dynamicData' },
        { connectorId: '/connectionProviders/test', operationId: 'test', type: 'ApiManagement' },
        ['inputs.$.operationId'],
        { inputs: { operationId: 'SomeValue', dynamicData: { id: 'abc', details: { name: 'test', code: 123 } } } }
      );

      expect(dynamicInputs).toBeDefined();
      expect(dynamicInputs.length).toEqual(3);
      expect(dynamicInputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'inputs.$.dynamicData.details.name', value: 'test' }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.details.code', value: 123 }),
          expect.objectContaining({ key: 'inputs.$.dynamicData.id', value: 'abc' }),
        ])
      );
    });
  });

  describe('getDynamicOutputsFromSchema', () => {
    const manifestService: any = {
      isSupported: () => true,
      isAliasingSupported: () => false,
      getOperationManifest() {
        return Promise.resolve({ properties: { inputsLocationSwapMap: [] } } as any);
      },
    };
    const dynamicSchema = {
      type: 'object',
      properties: {
        body: {
          type: 'object',
          properties: {
            value: {
              type: 'array',
              'x-ms-property-name-alias': 'body/value',
            },
          },
          'x-ms-property-name-alias': 'body',
        },
      },
    };
    const dynamicParameter = {
      key: 'outputs.$.body',
      name: 'body',
      type: 'object',
      schema: {
        type: 'object',
        properties: {
          value: {
            type: 'array',
            'x-ms-property-name-alias': 'body/value',
          },
        },
        'x-ms-property-name-alias': 'body',
      },
      alias: 'body',
    };

    test('should not apply aliases to dynamicOutputs when aliasing is disabled', async () => {
      InitOperationManifestService(manifestService);

      const dynamicOutputs = await getDynamicOutputsFromSchema(dynamicSchema, dynamicParameter, {
        connectorId: '/connectionProviders/test',
        operationId: 'test',
        type: 'ApiManagement',
      });

      expect(dynamicOutputs).toBeDefined();

      const objectOutput = dynamicOutputs['body.$.body.body.value'];
      expect(objectOutput).toBeDefined();
      expect(objectOutput).toEqual(
        expect.objectContaining({ key: 'body.$.body.body.value', name: 'body.body.value', title: 'value', alias: undefined, type: 'array' })
      );
    });

    test('should apply aliases to dynamicOutputs when aliasing is enabled', async () => {
      manifestService.isAliasingSupported = () => true;
      InitOperationManifestService(manifestService);

      const dynamicOutputs = await getDynamicOutputsFromSchema(dynamicSchema, dynamicParameter, {
        connectorId: '/connectionProviders/testOpenAPI',
        operationId: 'testOpenAPI',
        type: 'OpenApiConnection',
      });

      expect(dynamicOutputs).toBeDefined();

      const objectOutput = dynamicOutputs['body.$.body.body.body/value'];
      expect(objectOutput).toBeDefined();
      expect(objectOutput).toEqual(
        expect.objectContaining({
          key: 'body.$.body.body.body/value',
          name: 'body/value',
          title: 'body/value',
          alias: 'body/value',
          type: 'array',
        })
      );
    });
  });

  describe('getDynamicValues', () => {
    afterEach(() => {
      vitest.clearAllMocks();
      vitest.resetAllMocks();
      vitest.resetModules();
      vitest.restoreAllMocks();

      getReactQueryClient().clear();
    });

    const dependencyInfo = {
      definition: {
        type: 'LegacyDynamicValues',
        extension: {
          operationId: 'GetLibraries',
          'value-collection': 'data',
          'value-title': 'display_name',
          'value-path': 'id',
        },
      },
      dependencyType: 'ListValues',
      dependentParameters: {},
      parameter: {
        key: 'body.$.libraryId',
        name: 'libraryId',
        required: true,
        type: 'string',
      },
    } as any;
    const nodeInputs = {
      dynamicLoadStatus: DynamicLoadStatus.NOTSTARTED,
      parameterGroups: { default: { id: 'default', parameters: [], rawInputs: [] } },
    };
    const operationInfo = { connectorId: '/connectionProviders/test', operationId: 'test', type: 'apiconnection' };
    const connectionReference = { connection: { id: 'test' }, api: { id: operationInfo.connectorId } };

    const connectionService: any = {
      getSwaggerFromConnector: () => Promise.resolve(testSwagger),
      getConnector: () => Promise.resolve({ id: operationInfo.connectorId }),
      getConnections: () => Promise.resolve([{ id: connectionReference.connection.id }]),
    };
    const workflowService: any = {};
    test('should make dynamic calls with non referenced default parameters in dynamic operation', async () => {
      InitConnectionService(connectionService);
      InitOperationManifestService({ isBuiltInConnector: () => false } as any);
      InitWorkflowService(workflowService);
      const spy = vitest.spyOn(ConnectorQueries, 'getLegacyDynamicValues').mockResolvedValueOnce([{ value: 'test', displayName: 'test' }]);

      await getDynamicValues(dependencyInfo, nodeInputs, operationInfo, connectionReference, {}, {});
      expect(spy).toHaveBeenCalledOnce();
      expect(spy).toHaveBeenCalledWith(
        connectionReference.connection.id,
        operationInfo.connectorId,
        expect.objectContaining({
          method: 'get',
          headers: {
            'x-im-connector-id': 'imanage-work-for-admins',
          },
          path: '/getLibraries',
        }),
        expect.objectContaining(dependencyInfo.definition.extension),
        '',
        undefined
      );
    });
  });

  describe('getFolderItems with legacy file-picker metadata', () => {
    afterEach(() => {
      vitest.restoreAllMocks();
      getReactQueryClient().clear();
    });

    const deepFreeze = <T>(value: T): T => {
      if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value as Record<string, unknown>)) {
          deepFreeze(child);
        }
      }
      return value;
    };

    const queryParameter = (name: string) => ({ name, in: 'query', required: false, type: 'string' });
    const createPickerSwagger = (fieldMappings: Record<string, any> | undefined, browseParameters: Record<string, any>) => ({
      swagger: '2.0',
      info: { title: 'Picker test connector', version: '1.0' },
      host: 'example.invalid',
      basePath: '/apim/pickertest',
      schemes: ['https'],
      paths: {
        '/{connectionId}/run': {
          post: {
            operationId: 'RunItem',
            parameters: [
              { name: 'connectionId', in: 'path', required: true, type: 'string', 'x-ms-visibility': 'internal' },
              queryParameter('source'),
              queryParameter('drive'),
              queryParameter('itemSource'),
              queryParameter('itemDrive'),
              queryParameter('itemFolder'),
              {
                ...queryParameter('itemId'),
                'x-ms-dynamic-values': {
                  capability: 'file-picker',
                  operationId: 'ListRoot',
                  'value-path': 'Id',
                  ...(fieldMappings ? { parameters: fieldMappings } : {}),
                },
              },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
        '/{connectionId}/root': {
          get: {
            operationId: 'ListRoot',
            'x-ms-visibility': 'internal',
            parameters: [
              { name: 'connectionId', in: 'path', required: true, type: 'string', 'x-ms-visibility': 'internal' },
              queryParameter('source'),
              queryParameter('drive'),
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
        '/{connectionId}/folders/{folderId}': {
          get: {
            operationId: 'ListFolder',
            'x-ms-visibility': 'internal',
            parameters: [
              { name: 'connectionId', in: 'path', required: true, type: 'string', 'x-ms-visibility': 'internal' },
              { name: 'folderId', in: 'path', required: true, type: 'string' },
              queryParameter('source'),
              queryParameter('drive'),
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
      'x-ms-capabilities': {
        'file-picker': {
          open: { operationId: 'ListRoot', parameters: { source: { parameter: 'source' }, drive: { parameter: 'drive' } } },
          browse: { operationId: 'ListFolder', parameters: browseParameters },
          'value-title': 'DisplayName',
          'value-folder-property': 'IsFolder',
        },
      },
    });

    const defaultBrowseParameters = {
      source: { parameter: 'source' },
      drive: { parameter: 'drive' },
      folderId: { 'value-property': 'Id' },
    };
    const distinctLibraryMappings = { source: { parameter: 'itemSource' }, drive: { parameter: 'itemDrive' } };
    const operationInfo = { connectorId: '/connectionProviders/pickertest', operationId: 'RunItem', type: 'ApiConnection' };
    const connectionReference = { connection: { id: 'picker-connection' }, api: { id: operationInfo.connectorId } };

    const literalParameter = (parameterName: string, value: string) => ({
      id: parameterName,
      parameterKey: `inputs.$.${parameterName}`,
      parameterName,
      label: parameterName,
      type: 'string',
      required: false,
      info: {},
      value: [createLiteralValueSegment(value)],
    });
    const createNodeInputs = (values: Record<string, string>) =>
      deepFreeze({
        dynamicLoadStatus: DynamicLoadStatus.NOTSTARTED,
        parameterGroups: {
          default: {
            id: 'default',
            rawInputs: [],
            parameters: Object.entries(values).map(([name, value]) => literalParameter(name, value)),
          },
        },
      }) as any;

    const requestFolderItems = async (
      swagger: any,
      nodeValues: Record<string, string>,
      selectedValue?: any
    ): Promise<{ operationId: string; request: any }> => {
      InitConnectionService({
        getSwaggerFromConnector: () => Promise.resolve(swagger),
        getConnector: () => Promise.resolve({ id: operationInfo.connectorId, properties: {} }),
        getConnections: () => Promise.resolve([{ id: connectionReference.connection.id }]),
      } as any);
      InitOperationManifestService({ isBuiltInConnector: () => false } as any);
      InitWorkflowService({} as any);

      const parser = new SwaggerParser(swagger);
      const nodeInputs = createNodeInputs(nodeValues);
      const inputs = unmap(
        parser.getInputParameters('RunItem', { excludeInternalParameters: false, excludeInternalOperations: false }).byId
      );
      const dependencies = getInputDependencies(nodeInputs, inputs, /* supportsLegacyExtension */ true, parser);
      const dependency = deepFreeze(Object.values(dependencies).find((info) => info.dependencyType === 'TreeNavigation'));
      expect(dependency).toBeDefined();

      const spy = vitest.spyOn(ConnectorQueries, 'getLegacyDynamicTreeItems').mockResolvedValue([]);
      await getFolderItems(selectedValue, dependency as any, nodeInputs, operationInfo, connectionReference as any, {}, {});
      expect(spy).toHaveBeenCalledOnce();
      const [, , operationId, request] = spy.mock.calls[0];
      return { operationId, request };
    };

    const libraryValues = {
      source: 'workbook-site',
      drive: 'workbook-library',
      itemSource: 'script-site',
      itemDrive: 'script-library',
    };

    test('opens the field library instead of the connector-wide default library', async () => {
      const { operationId, request } = await requestFolderItems(
        createPickerSwagger(distinctLibraryMappings, defaultBrowseParameters),
        libraryValues
      );

      expect(operationId).toBe('ListRoot');
      expect(request).toEqual(
        expect.objectContaining({ method: 'get', path: '/root', queries: { source: 'script-site', drive: 'script-library' } })
      );
    });

    test('browses the selected folder in the field library', async () => {
      const { operationId, request } = await requestFolderItems(
        createPickerSwagger(distinctLibraryMappings, defaultBrowseParameters),
        libraryValues,
        { Id: 'nested-folder', IsFolder: true }
      );

      expect(operationId).toBe('ListFolder');
      expect(request).toEqual(
        expect.objectContaining({
          method: 'get',
          path: '/folders/nested-folder',
          queries: { source: 'script-site', drive: 'script-library' },
        })
      );
    });

    test.each([
      ['value-property', { 'value-property': 'Id' }],
      ['selectedItemValuePath', { selectedItemValuePath: 'Id' }],
    ])('keeps %s navigation when a field mapping uses the same parameter', async (_name, navigation) => {
      const { request } = await requestFolderItems(
        createPickerSwagger({ folderId: { parameter: 'itemFolder' } }, { ...defaultBrowseParameters, folderId: navigation }),
        { ...libraryValues, itemFolder: 'field-folder' },
        { Id: 'selected-folder', IsFolder: true }
      );

      expect(request.path).toBe('/folders/selected-folder');
      expect(request.queries).toEqual({ source: 'workbook-site', drive: 'workbook-library' });
    });

    test.each([
      ['absent', undefined],
      ['empty', {}],
    ])('keeps connector-wide picker defaults when field mappings are %s', async (_name, fieldMappings) => {
      const swagger = createPickerSwagger(fieldMappings, defaultBrowseParameters);
      const root = await requestFolderItems(swagger, libraryValues);
      getReactQueryClient().clear();
      vitest.restoreAllMocks();
      const nested = await requestFolderItems(swagger, libraryValues, { Id: 'nested folder/a', IsFolder: true });

      expect(root.request.queries).toEqual({ source: 'workbook-site', drive: 'workbook-library' });
      expect(nested.request.queries).toEqual({ source: 'workbook-site', drive: 'workbook-library' });
      expect(nested.request.path).toBe(`/folders/${encodeURIComponent('nested folder/a')}`);
    });

    test('keeps single-library requests unchanged when field and default values match', async () => {
      const sameLibrary = { ...libraryValues, itemSource: 'workbook-site', itemDrive: 'workbook-library' };
      const { request } = await requestFolderItems(createPickerSwagger(distinctLibraryMappings, defaultBrowseParameters), sameLibrary, {
        Id: 'nested-folder',
        IsFolder: true,
      });

      expect(request).toEqual(
        expect.objectContaining({ path: '/folders/nested-folder', queries: { source: 'workbook-site', drive: 'workbook-library' } })
      );
    });
  });
});
