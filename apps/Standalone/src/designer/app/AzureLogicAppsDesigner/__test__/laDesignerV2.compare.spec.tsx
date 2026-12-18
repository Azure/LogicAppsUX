// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { configureStore, createReducer } from '@reduxjs/toolkit';
import { Provider, useSelector } from 'react-redux';
import type { ComponentProps, PropsWithChildren } from 'react';
import type { BJSWorkflowProvider, Workflow as DesignerWorkflow } from '@microsoft/logic-apps-designer-v2';
import type { CoPilotChatbot } from '@microsoft/logic-apps-chatbot';
import type { VFSObject } from '@microsoft/logic-apps-shared';
import type { DesignerCommandBar } from '../DesignerCommandBarV2';
import type { ConnectionsData, NotesData, Workflow as ArtifactResource, WorkflowJson } from '../Models/Workflow';
import { Artifact, VfsArtifact } from '../Models/Workflow';
import { changeRunId, setMonitoringView, setReadOnly, setRunHistoryEnabled } from '../../../state/workflowLoadingSlice';
import DesignerEditor, { getConnectionsToUpdate } from '../laDesignerV2';

type CustomCodeData = { files: Record<string, WorkflowJson | NotesData>; metadata: Record<string, VFSObject> };
type CommandBarProps = Pick<
  ComponentProps<typeof DesignerCommandBar>,
  | 'showMonitoringView'
  | 'showDesignerView'
  | 'showCodeView'
  | 'showCompareView'
  | 'saveWorkflowFromCode'
  | 'isCompareView'
  | 'isDesignerView'
  | 'isMonitoringView'
>;
type CopilotProps = Pick<
  ComponentProps<typeof CoPilotChatbot>,
  'enableWorkflowEditing' | 'autoApply' | 'getUpdatedWorkflow' | 'onWorkflowProposed'
>;

const mocks = vi.hoisted(() => ({
  loadArtifacts: vi.fn<() => Promise<ArtifactResource>>(),
  loadCustomCode: vi.fn<() => Promise<CustomCodeData>>(),
  serializeBJSWorkflow: vi.fn<() => Promise<DesignerWorkflow>>(),
  validateWorkflowStandard: vi.fn<() => Promise<void>>(),
  saveWorkflowStandard: vi.fn<(...args: any[]) => Promise<void>>(),
  queryClient: undefined as QueryClient | undefined,
  commandBar: undefined as CommandBarProps | undefined,
  copilot: undefined as CopilotProps | undefined,
  workflow: undefined as DesignerWorkflow | undefined,
  compareWorkflow: undefined as DesignerWorkflow | undefined,
  restoredCustomCode: undefined as ReturnType<NonNullable<ComponentProps<typeof BJSWorkflowProvider>['takeRestoredCustomCode']>>,
  isCompareView: false,
  codeViewInitialWorkflow: undefined as { definition: any; kind?: string } | undefined,
  codeViewMounted: false,
  codeEditorValue: undefined as string | undefined,
  codeEditorHasChanges: false,
  writeConnection: undefined as ((connectionAndSetting: any) => Promise<void>) | undefined,
  designerStoreState: { workflow: { isDirty: false }, compare: { isCompareView: false }, operations: { operationMetadata: {} } } as any,
}));

vi.mock('../Services/WorkflowAndArtifacts', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  const appSettingsResult = { data: { properties: {} }, isLoading: false };
  const workflowAppResult = { data: { location: 'West US', properties: {}, identity: { principalId: 'app-id' } }, isLoading: false };
  const tenantIdResult = { data: 'tenant' };
  const objectIdResult = { data: 'object' };
  return {
    useAllCustomCodeFilesWithMetadata: (appId?: string, workflowName?: string) =>
      useQuery(['customCode', appId, workflowName], mocks.loadCustomCode),
    useWorkflowAndArtifactsStandard: (workflowId: string) => useQuery(['artifacts', workflowId], mocks.loadArtifacts),
    useAppSettings: () => appSettingsResult,
    useWorkflowApp: () => workflowAppResult,
    useCurrentTenantId: () => tenantIdResult,
    useCurrentObjectId: () => objectIdResult,
    saveWorkflowStandard: (...args: any[]) => (mocks.saveWorkflowStandard as any)(...args),
    deployArtifacts: vi.fn(),
    getCustomCodeAppFiles: vi.fn(),
    getConnectionStandard: vi.fn(),
    createOrUpdateConnection: vi.fn(),
    listCallbackUrl: vi.fn(),
    fetchAgentUrl: vi.fn(),
    validateWorkflowStandard: (...args: any[]) => (mocks.validateWorkflowStandard as any)(...args),
    uploadFileToKnowledgeHub: vi.fn(),
  };
});

vi.mock('../../../state/workflowLoadingSlice', async () => {
  const { createAction } = await import('@reduxjs/toolkit');
  return {
    changeRunId: createAction<string | undefined>('workflowLoader/changeRunId'),
    setMonitoringView: createAction<boolean>('workflowLoader/setMonitoringView'),
    setReadOnly: createAction<boolean>('workflowLoader/setReadOnly'),
    setRunHistoryEnabled: createAction<boolean>('workflowLoader/setRunHistoryEnabled'),
    setIsChatBotEnabled: createAction<boolean>('workflowLoader/setIsChatBotEnabled'),
  };
});

vi.mock('@microsoft/logic-apps-designer-v2', async () => {
  const { useLayoutEffect } = await import('react');
  return {
    DesignerProvider: ({ children }: PropsWithChildren) => <>{children}</>,
    BJSWorkflowProvider: ({
      children,
      workflow,
      compareWorkflow,
      isCompareView,
      takeRestoredCustomCode,
    }: ComponentProps<typeof BJSWorkflowProvider>) => {
      const monitoring = useSelector((state: { workflowLoader: { isMonitoringView: boolean } }) => state.workflowLoader.isMonitoringView);
      useLayoutEffect(() => {
        mocks.workflow = structuredClone(workflow);
        mocks.compareWorkflow = compareWorkflow ? structuredClone(compareWorkflow) : undefined;
        mocks.isCompareView = Boolean(isCompareView);
        if (!monitoring && takeRestoredCustomCode) {
          mocks.restoredCustomCode = takeRestoredCustomCode(workflow.definition) ?? mocks.restoredCustomCode;
        }
      }, [workflow, compareWorkflow, isCompareView, monitoring, takeRestoredCustomCode]);
      return <>{children}</>;
    },
    Designer: () => null,
    CombineInitializeVariableDialog: () => null,
    TriggerDescriptionDialog: () => null,
    getReactQueryClient: () => mocks.queryClient,
    getSKUDefaultHostOptions: () => ({}),
    Constants: { SKU: { STANDARD: 'standard' } },
    store: { dispatch: vi.fn(), getState: () => mocks.designerStoreState },
    getCustomCodeFilesWithData: () => ({}),
    serializeBJSWorkflow: (...args: any[]) => (mocks.serializeBJSWorkflow as any)(...args),
    isConnectionReferenceRemovedInCompare: (compare: any, referenceKey: string) =>
      Boolean(compare?.isCompareView && compare?.connections?.[referenceKey]?.status === 'removed'),
    isActiveGraphMetadataReady: () => true,
    getActiveGraphLoadGeneration: () => 1,
    setIsWorkflowDirty: vi.fn(),
    setCopilotModifiedNodeIds: vi.fn(),
    clearCopilotModifiedNodeIds: vi.fn(),
    setFocusNode: vi.fn(),
    changePanelNode: vi.fn(),
    useRun: () => ({ data: undefined }),
  };
});

vi.mock('../DesignerCommandBarV2', () => ({
  DesignerCommandBar: (props: CommandBarProps) => {
    mocks.commandBar = props;
    return <div data-testid="command-bar" />;
  },
}));
vi.mock('@microsoft/logic-apps-chatbot', () => ({
  CoPilotChatbot: (props: CopilotProps) => {
    mocks.copilot = props;
    return null;
  },
}));
vi.mock('@microsoft/logic-apps-designer', () => ({}));
vi.mock('../CodeViewV2', async () => {
  const { forwardRef, useEffect, useImperativeHandle } = await import('react');
  const MockCodeView = forwardRef((props: { initialWorkflow?: { definition: any; kind?: string } }, ref) => {
    useEffect(() => {
      mocks.codeViewMounted = true;
      mocks.codeViewInitialWorkflow = props.initialWorkflow ? structuredClone(props.initialWorkflow) : undefined;
      return () => {
        mocks.codeViewMounted = false;
      };
    }, [props.initialWorkflow]);
    useImperativeHandle(ref, () => ({
      getValue: () => mocks.codeEditorValue ?? JSON.stringify(props.initialWorkflow ?? {}),
      hasChanges: () => mocks.codeEditorHasChanges,
    }));
    return <div data-testid="code-view" />;
  });
  return { default: MockCodeView };
});
vi.mock('../../../../../../../libs/designer-v2/src/lib/ui/FloatingRunButton', () => ({ FloatingRunButton: () => null }));
vi.mock('../../../../environments/environment', () => ({ environment: {} }));

vi.mock('@microsoft/logic-apps-shared', async () => {
  const helpers = await import('../../../../../../../libs/logic-apps-shared/src/utils/src/lib/helpers/functions');
  const connections = await import('../../../../../../../libs/logic-apps-shared/src/utils/src/lib/helpers/connections');
  const { guid } = await import('../../../../../../../libs/logic-apps-shared/src/utils/src/lib/helpers/guid');
  class Service {}
  class ConnectionService {
    constructor(public options: any) {
      mocks.writeConnection = options?.writeConnection;
    }
  }
  return {
    clone: helpers.clone,
    equals: helpers.equals,
    optional: helpers.optional,
    guid,
    isArmResourceId: connections.isArmResourceId,
    resolveConnectionsReferences: connections.resolveConnectionsReferences,
    StandardConnectionService: ConnectionService,
    BaseApiManagementService: Service,
    BaseAppServiceService: Service,
    BaseChatbotService: Service,
    BaseCopilotWorkflowEditorService: Service,
    BaseExperimentationService: Service,
    BaseUserPreferenceService: Service,
    BaseFunctionService: Service,
    BaseGatewayService: Service,
    BaseRoleService: Service,
    BaseTenantService: Service,
    StandardConnectorService: Service,
    StandardCustomCodeService: Service,
    StandardOperationManifestService: Service,
    StandardRunService: Service,
    StandardSearchService: Service,
    BaseCognitiveServiceService: Service,
    BaseResourceService: Service,
    AGENT_MSI_REQUIRED_ROLE_DEFINITION_IDS: [],
    RoleService: () => ({ addAppRoleAssignmentForResource: vi.fn() }),
    normalizeAgentConnectionResourceIdForRoleAssignment: (id: string) => id,
  };
});
vi.mock('../Services/HttpClient', () => ({ HttpClient: class {} }));
vi.mock('../Services/StandardManagement', () => {
  const management = {};
  return { useAzureStandardManagement: () => management };
});
vi.mock('../Services/Artifact', () => ({ ArtifactService: class {} }));
vi.mock('../Services/ChildWorkflow', () => ({ ChildWorkflowService: class {} }));
vi.mock('../Services/FileSystemConnectionCreationClient', () => ({ FileSystemConnectionCreationClient: class {} }));
vi.mock('../Services/OAuthService', () => ({ StandaloneOAuthService: class {} }));
vi.mock('../Services/customConnectionParameterEditorServiceV2', () => ({ CustomConnectionParameterEditorServiceV2: class {} }));
vi.mock('../Services/customEditorService', () => ({ CustomEditorService: class {} }));

const siteId = '/subscriptions/sub/resourceGroups/group/providers/Microsoft.Web/sites/app';
const vfsFile = (name: string, mtime: string): VFSObject => ({
  name,
  mtime,
  crtime: mtime,
  size: 1,
  mime: 'application/json',
  href: name,
  path: name,
});
const connRef = (provider: string, connectionName: string, connectionId = `/serviceProviders/${provider}`) => ({
  api: { id: `/serviceProviders/${provider}` },
  connection: { id: connectionId },
  connectionName,
});

const prodWorkflow: WorkflowJson = {
  kind: 'stateful',
  definition: {
    $schema: '',
    contentVersion: '1.0.0.0',
    triggers: { Request: { type: 'Request', kind: 'Http', inputs: { schema: {} } } },
    actions: {
      Compose: { type: 'Compose', inputs: 'prod', runAfter: {} },
      ProdGhost: { type: 'Compose', inputs: 'removed-in-draft', runAfter: { Compose: ['Succeeded'] } },
    },
  },
};
const draftWorkflow: WorkflowJson = {
  kind: 'stateful',
  definition: {
    $schema: '',
    contentVersion: '1.0.0.0',
    triggers: { Request: { type: 'Request', kind: 'Http', inputs: { schema: {} } } },
    actions: { Compose: { type: 'Compose', inputs: 'draft-edited', runAfter: {} } },
  },
};
const baseConnections: ConnectionsData = {
  serviceProviderConnections: {
    sql: { serviceProvider: { id: '/serviceProviders/sql' }, displayName: 'SQL prod', parameterValues: { server: 'prod.sql.example' } },
  },
};
const makeSerialized = (connectionReferences: Record<string, any>, definition = draftWorkflow.definition): DesignerWorkflow => ({
  definition,
  kind: 'stateful',
  connectionReferences,
  parameters: { env: { type: 'String', value: 'draft' } },
  notes: {},
});

const renderEditor = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
  mocks.queryClient = queryClient;
  const workflowLoaderReducer = createReducer(
    {
      appId: siteId,
      workflowName: 'workflow',
      resourcePath: `${siteId}/workflows/workflow`,
      readOnly: false,
      isMonitoringView: false,
      isDarkMode: false,
      runId: undefined as string | undefined,
      language: 'en',
      hostOptions: { enableMultiVariable: false },
      showChatBot: true,
      suppressDefaultNodeSelect: false,
      showPerformanceDebug: false,
      isFirstDesignerV2Load: false,
    },
    (builder) => {
      builder
        .addCase(changeRunId, (state, action) => {
          state.runId = action.payload;
        })
        .addCase(setMonitoringView, (state, action) => {
          state.isMonitoringView = action.payload;
        })
        .addCase(setReadOnly, (state, action) => {
          state.readOnly = action.payload;
        })
        .addCase(setRunHistoryEnabled, () => {});
    }
  );
  const store = configureStore({ reducer: { workflowLoader: workflowLoaderReducer } });
  return render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <DesignerEditor />
      </QueryClientProvider>
    </Provider>
  );
};

const enterCompare = async () => {
  await act(async () => {
    await mocks.commandBar?.showCompareView?.();
  });
  await waitFor(() => expect(mocks.isCompareView).toBe(true));
};
const exitCompare = async () => {
  await act(async () => {
    await mocks.commandBar?.showDesignerView?.();
  });
  await waitFor(() => expect(mocks.isCompareView).toBe(false));
};

describe('laDesignerV2 compare view transitions and guards', () => {
  beforeEach(() => {
    Object.assign(mocks, {
      commandBar: undefined,
      copilot: undefined,
      workflow: undefined,
      compareWorkflow: undefined,
      restoredCustomCode: undefined,
      isCompareView: false,
      codeViewInitialWorkflow: undefined,
      codeViewMounted: false,
      codeEditorValue: undefined,
      codeEditorHasChanges: false,
      writeConnection: undefined,
      designerStoreState: { workflow: { isDirty: false }, compare: { isCompareView: false }, operations: { operationMetadata: {} } },
    });
    mocks.loadArtifacts.mockResolvedValue({
      properties: {
        files: {
          [Artifact.WorkflowFile]: prodWorkflow,
          [Artifact.ConnectionsFile]: baseConnections,
          [Artifact.DraftConnectionsFile]: baseConnections,
          [Artifact.ParametersFile]: { env: { type: 'String', value: 'prod' } },
          [Artifact.DraftParametersFile]: { env: { type: 'String', value: 'draft' } },
        },
      },
    } as unknown as ArtifactResource);
    mocks.loadCustomCode.mockResolvedValue({
      files: { [Artifact.DraftFile]: draftWorkflow, [VfsArtifact.NotesFile]: {}, [VfsArtifact.DraftNotesFile]: {} },
      metadata: {
        [Artifact.WorkflowFile]: vfsFile(Artifact.WorkflowFile, '2026-10-20T12:00:00Z'),
        [Artifact.DraftFile]: vfsFile(Artifact.DraftFile, '2026-10-26T15:00:00Z'),
      },
    });
    mocks.serializeBJSWorkflow.mockResolvedValue(makeSerialized({ sql: connRef('sql', 'sql') }));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('syncs editable Compare changes to CodeView and Designer without production ghost actions', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    await enterCompare();

    const compareEditedDef = {
      ...draftWorkflow.definition,
      actions: { Compose: { type: 'Compose', inputs: 'edited-in-compare', runAfter: {} } },
    };
    mocks.serializeBJSWorkflow.mockClear();
    mocks.serializeBJSWorkflow.mockResolvedValueOnce(makeSerialized({ sql: connRef('sql', 'sql') }, compareEditedDef));
    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });
    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));
    expect(mocks.serializeBJSWorkflow).toHaveBeenCalledTimes(1);
    expect(mocks.codeViewInitialWorkflow?.definition).toEqual(compareEditedDef);
    expect(mocks.codeViewInitialWorkflow?.definition?.actions?.ProdGhost).toBeUndefined();

    // Return to Compare from CodeView (reads code editor, does not serialize), make another edit, and verify Compare -> Designer preserves it
    await enterCompare();
    const compareEditedDef2 = {
      ...draftWorkflow.definition,
      actions: { Compose: { type: 'Compose', inputs: 'edited-in-compare-2', runAfter: {} } },
    };
    mocks.serializeBJSWorkflow.mockResolvedValueOnce(makeSerialized({ sql: connRef('sql', 'sql') }, compareEditedDef2));
    await exitCompare();
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('edited-in-compare-2');
  });

  it('preserves unsaved connectionReferences across Compare, Monitoring, and background originalConnectionsData refetches', async () => {
    const unsavedRefs = { sql: connRef('sql', 'sql'), unsavedBlob: connRef('AzureBlob', 'unsavedBlob') };
    mocks.serializeBJSWorkflow.mockResolvedValue(makeSerialized(unsavedRefs));

    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    await enterCompare();
    expect(mocks.workflow?.connectionReferences).toEqual(unsavedRefs);
    expect(mocks.compareWorkflow?.connectionReferences?.unsavedBlob).toBeUndefined();

    // Background React Query refetch during Compare must keep unsaved local refs AND merge unrelated server updates
    const refreshedConnections: ConnectionsData = {
      serviceProviderConnections: {
        ...baseConnections.serviceProviderConnections,
        serverAddedConn: { displayName: 'Server Added', parameterValues: {}, serviceProvider: { id: '/serviceProviders/serviceBus' } },
      },
    };
    mocks.loadArtifacts.mockResolvedValue({
      properties: {
        files: {
          [Artifact.WorkflowFile]: prodWorkflow,
          [Artifact.ConnectionsFile]: baseConnections,
          [Artifact.DraftConnectionsFile]: refreshedConnections,
          [Artifact.ParametersFile]: { env: { type: 'String', value: 'prod' } },
          [Artifact.DraftParametersFile]: { env: { type: 'String', value: 'draft' } },
        },
      },
    } as unknown as ArtifactResource);
    await act(async () => {
      await mocks.queryClient?.invalidateQueries(['artifacts']);
    });
    await waitFor(() => expect(mocks.workflow?.connectionReferences?.serverAddedConn).toBeDefined());
    expect(mocks.workflow?.connectionReferences?.unsavedBlob).toEqual(unsavedRefs.unsavedBlob);

    // Compare -> Designer and Compare -> Monitoring -> Designer retain both
    await exitCompare();
    expect(mocks.workflow?.connectionReferences?.unsavedBlob).toEqual(unsavedRefs.unsavedBlob);
    expect(mocks.workflow?.connectionReferences?.serverAddedConn).toBeDefined();

    await enterCompare();
    await act(async () => {
      mocks.commandBar?.showMonitoringView?.();
    });
    await waitFor(() => expect(mocks.commandBar?.isMonitoringView).toBe(true));
    await act(async () => {
      await mocks.commandBar?.showDesignerView?.();
    });
    await waitFor(() => expect(mocks.commandBar?.isMonitoringView).toBe(false));
    expect(mocks.workflow?.connectionReferences?.unsavedBlob).toEqual(unsavedRefs.unsavedBlob);
  });

  it('disables Copilot editing in Compare, returns clean host draft, and rejects stale/in-Compare proposals and Undo closures', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.copilot).toBeDefined());
    expect(mocks.copilot?.enableWorkflowEditing).toBe(true);
    const epoch0OnWorkflowProposed = mocks.copilot?.onWorkflowProposed;

    const appliedDef = {
      ...draftWorkflow.definition,
      actions: { Compose: { type: 'Compose', inputs: 'copilot-applied-0', runAfter: {} } },
    };
    const staleDef = { ...draftWorkflow.definition, actions: { Compose: { type: 'Compose', inputs: 'copilot-stale', runAfter: {} } } };
    await act(async () => {
      await mocks.copilot?.getUpdatedWorkflow?.();
      epoch0OnWorkflowProposed?.({ definition: appliedDef, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-0');

    mocks.serializeBJSWorkflow.mockResolvedValue(makeSerialized({}, appliedDef));
    await enterCompare();
    expect(mocks.copilot?.enableWorkflowEditing).toBe(false);
    expect(mocks.copilot?.autoApply).toBe(false);

    mocks.serializeBJSWorkflow.mockClear();
    expect((await mocks.copilot?.getUpdatedWorkflow?.())?.definition).toEqual(appliedDef);
    expect(mocks.serializeBJSWorkflow).not.toHaveBeenCalled();

    await act(async () => {
      mocks.copilot?.onWorkflowProposed?.({ definition: staleDef, kind: 'stateful' } as any);
      epoch0OnWorkflowProposed?.({ definition: staleDef, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-0');

    await exitCompare();
    // Both old Undo closure and re-calling getUpdatedWorkflow in the new epoch must keep epoch 0 closure rejected
    await act(async () => {
      epoch0OnWorkflowProposed?.({ definition: draftWorkflow.definition, kind: 'stateful' } as any);
      await mocks.copilot?.getUpdatedWorkflow?.();
      epoch0OnWorkflowProposed?.({ definition: staleDef, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-0');
  });

  it('reflects in-place connectionsData mutations and preserves unused site connections omitted by serializer', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());

    await act(async () => {
      await mocks.writeConnection?.({
        connectionKey: 'inPlaceBlob',
        pathLocation: ['serviceProviderConnections'],
        connectionData: { displayName: 'In-Place Blob', parameterValues: {}, serviceProvider: { id: '/serviceProviders/AzureBlob' } },
        settings: {},
      });
    });

    mocks.serializeBJSWorkflow.mockResolvedValue(
      makeSerialized({ usedConn: connRef('serviceBus', 'Used Conn', '/serviceProviders/serviceBus/connections/usedConn') })
    );
    await enterCompare();
    const expectedBlob = connRef('AzureBlob', 'In-Place Blob', '/serviceProviders/AzureBlob/connections/inPlaceBlob');
    expect(mocks.workflow?.connectionReferences?.usedConn).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.sql).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.inPlaceBlob).toEqual(expectedBlob);

    await exitCompare();
    expect(mocks.workflow?.connectionReferences?.usedConn).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.sql).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.inPlaceBlob).toEqual(expectedBlob);
  });

  it('aborts pending Compare transition if the user switches to Code view before serialization resolves', async () => {
    let resolveSerialize!: (wf: DesignerWorkflow) => void;
    mocks.serializeBJSWorkflow.mockImplementationOnce(
      () =>
        new Promise<DesignerWorkflow>((resolve) => {
          resolveSerialize = resolve;
        })
    );

    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());

    let comparePromise!: Promise<void>;
    await act(async () => {
      comparePromise = mocks.commandBar?.showCompareView?.() ?? Promise.resolve();
    });
    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });
    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));

    await act(async () => {
      resolveSerialize(makeSerialized({ sql: connRef('sql', 'sql') }));
      await comparePromise;
    });

    expect(mocks.isCompareView).toBe(false);
    expect(mocks.codeViewMounted).toBe(true);
  });

  it('completes Compare -> Monitoring -> Compare transition without aborting and preserves captured draft across artifact refreshes', async () => {
    const editedDef = {
      ...draftWorkflow.definition,
      actions: { Compose: { type: 'Compose', inputs: 'unsaved-local-edit', runAfter: {} } },
    };
    mocks.serializeBJSWorkflow.mockResolvedValue(makeSerialized({ sql: connRef('sql', 'sql') }, editedDef));

    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    await enterCompare();
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('unsaved-local-edit');

    // Refetch artifacts during Compare must not overwrite the captured unsaved draft definition
    await act(async () => {
      await mocks.queryClient?.invalidateQueries(['artifacts']);
      await mocks.queryClient?.invalidateQueries(['customCode']);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('unsaved-local-edit');

    const stagedCustomCode = {
      files: { 'Script.csx': { nodeId: 'Script', fileExtension: 'csx', isModified: true } },
      fileData: { 'Script.csx': '' },
      loadedFileData: { 'Script.csx': 'pristine' },
    };
    mocks.designerStoreState.customCode = stagedCustomCode;
    // Compare -> Monitoring -> Compare must succeed and retain the captured draft
    await act(async () => {
      await mocks.commandBar?.showMonitoringView?.();
    });
    await waitFor(() => expect(mocks.commandBar?.isMonitoringView).toBe(true));
    mocks.designerStoreState.customCode = { files: {}, fileData: {}, loadedFileData: {} };

    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));
    expect(mocks.commandBar?.isMonitoringView).toBe(false);
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('unsaved-local-edit');
    expect(mocks.restoredCustomCode).toEqual(stagedCustomCode);
  });

  it.each(['Designer', 'Compare'] as const)('preserves staged scripts when applying Code View JSON to %s', async (target) => {
    const liveDefinition = {
      ...draftWorkflow.definition,
      actions: {
        ...draftWorkflow.definition.actions,
        Script: { type: 'CSharpScriptCode', inputs: { CodeFile: 'Script.csx' }, runAfter: {} },
      },
    };
    mocks.serializeBJSWorkflow.mockResolvedValue(makeSerialized({ sql: connRef('sql', 'sql') }, liveDefinition));
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    await enterCompare();
    const stagedScript = {
      files: { 'Script.csx': { nodeId: 'Script', fileExtension: 'csx', isModified: true } },
      fileData: { 'Script.csx': '' },
      loadedFileData: { 'Script.csx': 'pristine' },
    };
    mocks.designerStoreState.customCode = stagedScript;
    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });
    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));

    const editedDefinition = {
      ...liveDefinition,
      actions: {
        ...liveDefinition.actions,
        Compose: { type: 'Compose', inputs: 'edited in Code View', runAfter: {} },
      },
    };
    mocks.codeEditorValue = JSON.stringify({ definition: editedDefinition, kind: 'Stateful' });
    mocks.codeEditorHasChanges = true;
    await act(async () => {
      if (target === 'Designer') {
        await mocks.commandBar?.showDesignerView?.();
      } else {
        await mocks.commandBar?.showCompareView?.();
      }
    });

    expect(mocks.commandBar?.isDesignerView).toBe(target === 'Designer');
    expect(mocks.isCompareView).toBe(target === 'Compare');
    expect(mocks.workflow?.definition).toEqual(editedDefinition);
    expect(mocks.restoredCustomCode).toEqual(stagedScript);
  });

  it('validates Code -> Compare JSON and rejects invalid definitions or stale validation results', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    mocks.validateWorkflowStandard.mockResolvedValue(undefined);

    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCodeView).toBeDefined());
    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });
    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));

    // Invalid workflow JSON ({}) must keep Code view open and not clear workflow.definition
    mocks.codeEditorValue = '{}';
    mocks.codeEditorHasChanges = true;
    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    expect(mocks.isCompareView).toBe(false);
    expect(mocks.codeViewMounted).toBe(true);
    expect(alertSpy).toHaveBeenCalled();

    // Stale async validation must be rejected when editor contents change before validation resolves
    let resolveValidation!: () => void;
    mocks.validateWorkflowStandard.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveValidation = resolve;
        })
    );
    const validCodeA = JSON.stringify({
      definition: { ...draftWorkflow.definition, actions: { Compose: { type: 'Compose', inputs: 'code-edit-a', runAfter: {} } } },
      kind: 'Stateful',
    });
    const validCodeB = JSON.stringify({
      definition: { ...draftWorkflow.definition, actions: { Compose: { type: 'Compose', inputs: 'newer-edit', runAfter: {} } } },
      kind: 'Stateful',
    });
    mocks.codeEditorValue = validCodeA;
    mocks.codeEditorHasChanges = true;

    let comparePromise!: Promise<void>;
    await act(async () => {
      comparePromise = mocks.commandBar?.showCompareView?.() ?? Promise.resolve();
    });
    mocks.codeEditorValue = validCodeB;
    await act(async () => {
      resolveValidation();
      await comparePromise;
    });
    expect(mocks.isCompareView).toBe(false);
    expect(mocks.codeViewMounted).toBe(true);

    mocks.codeEditorValue = undefined;
    mocks.codeEditorHasChanges = false;
    alertSpy.mockRestore();
  });

  it('omits removed compare connectionReferences when syncing Compare edits back to Designer', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    await enterCompare();

    mocks.designerStoreState = {
      workflow: { isDirty: true },
      connections: {
        connectionReferences: {
          sql: connRef('sql', 'sql'),
          unusedDraftConn: connRef('AzureQueues', 'Unused Draft Conn'),
          removedProdConn: connRef('AzureBlob', 'Removed Prod Conn'),
        },
      },
      compare: {
        isCompareView: true,
        connections: {
          sql: { status: 'unchanged' },
          unusedDraftConn: { status: 'added' },
          removedProdConn: { status: 'removed' },
        },
      },
      operations: { operationMetadata: {} },
    };
    mocks.serializeBJSWorkflow.mockResolvedValueOnce(
      makeSerialized({
        sql: connRef('sql', 'sql'),
      })
    );

    await exitCompare();
    expect(mocks.workflow?.connectionReferences?.sql).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.unusedDraftConn).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.removedProdConn).toBeUndefined();
  });

  it('publishes pending Compare parameters and notes alongside Code View definition when saving from Code View', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    await enterCompare();

    const compareEditedParams = { env: { type: 'String', value: 'edited-in-compare' } };
    const compareEditedNotes = {
      note1: { content: 'Compare note', color: '#FFFFCC', metadata: { position: { x: 1, y: 2 }, width: 100, height: 80 } },
    };
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      ...makeSerialized({ sql: connRef('sql', 'sql') }),
      parameters: compareEditedParams,
      notes: compareEditedNotes,
    });

    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });
    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));

    const codeEditedDef = {
      ...draftWorkflow.definition,
      actions: { Compose: { type: 'Compose', inputs: 'published-from-code', runAfter: {} } },
    };
    mocks.codeEditorValue = JSON.stringify({ definition: codeEditedDef, kind: 'stateful' });
    mocks.codeEditorHasChanges = true;
    const clearDirtyState = vi.fn();
    const beforePublish = vi.fn().mockResolvedValue(true);
    mocks.saveWorkflowStandard.mockImplementationOnce(async (...args) => {
      expect(await args[10].beforePublish()).toBe(true);
    });

    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      ...makeSerialized({ sql: connRef('sql', 'sql') }),
      parameters: compareEditedParams,
      notes: compareEditedNotes,
    });
    await act(async () => {
      await mocks.commandBar?.saveWorkflowFromCode?.(clearDirtyState, beforePublish);
    });

    expect(mocks.saveWorkflowStandard).toHaveBeenCalledTimes(1);
    const [, workflowsArg, , parametersArg, , , , notesArg, , clearDirtyArg, , isDraftSaveArg] = mocks.saveWorkflowStandard.mock.calls[0];
    expect(workflowsArg[0].workflow.definition).toEqual(codeEditedDef);
    expect(parametersArg).toEqual(compareEditedParams);
    expect(notesArg).toEqual(compareEditedNotes);
    expect(clearDirtyArg).toBe(clearDirtyState);
    expect(isDraftSaveArg).toBe(false);
    expect(beforePublish).toHaveBeenCalledOnce();

    mocks.codeEditorValue = undefined;
    mocks.codeEditorHasChanges = false;
  });

  it.each(['edit', 'delete'])('publishes a pending Designer artifact %s after switching directly to Code View', async (change) => {
    const savedNote = { content: 'Published note', color: '#FFFFCC', metadata: { position: { x: 1, y: 2 }, width: 100, height: 80 } };
    const customCode = await mocks.loadCustomCode();
    mocks.loadCustomCode.mockResolvedValue({
      ...customCode,
      files: { ...customCode.files, [VfsArtifact.NotesFile]: { note1: savedNote }, [VfsArtifact.DraftNotesFile]: { note1: savedNote } },
    });
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCodeView).toBeDefined());
    mocks.designerStoreState = { ...mocks.designerStoreState, workflow: { isDirty: true } };
    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });
    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));

    const parameters: DesignerWorkflow['parameters'] = change === 'delete' ? {} : { env: { type: 'String', value: 'unsaved' } };
    const notes: DesignerWorkflow['notes'] = change === 'delete' ? {} : { note1: { ...savedNote, content: 'Unsaved note' } };
    const codeDefinition = {
      ...draftWorkflow.definition,
      actions: { Compose: { type: 'Compose', inputs: 'edited in code', runAfter: {} } },
    };
    mocks.codeEditorValue = JSON.stringify({ definition: codeDefinition, kind: 'stateful' });
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({ ...makeSerialized({ sql: connRef('sql', 'sql') }), parameters, notes });

    const clearDirtyState = vi.fn();
    await act(async () => {
      await mocks.commandBar?.saveWorkflowFromCode?.(clearDirtyState, async () => true);
    });

    expect(mocks.saveWorkflowStandard).toHaveBeenCalledTimes(1);
    const [, workflows, , savedParameters, , , , savedNotes] = mocks.saveWorkflowStandard.mock.calls[0];
    expect(workflows[0].workflow.definition).toEqual(codeDefinition);
    expect(savedParameters).toEqual(parameters);
    expect(savedNotes).toEqual(notes);
  });

  it.each(['Draft artifacts', 'Code View text'])(
    'does not publish or clear dirty state if %s became stale during serialization',
    async (change) => {
      renderEditor();
      await waitFor(() => expect(mocks.commandBar?.showCodeView).toBeDefined());
      await act(async () => {
        await mocks.commandBar?.showCodeView?.();
      });
      await waitFor(() => expect(mocks.codeViewMounted).toBe(true));
      mocks.codeEditorValue = JSON.stringify({ definition: draftWorkflow.definition, kind: 'stateful' });
      mocks.serializeBJSWorkflow.mockImplementationOnce(async () => {
        if (change === 'Draft artifacts') {
          mocks.designerStoreState = { ...mocks.designerStoreState, notes: { notes: {} } };
        } else {
          mocks.codeEditorValue = JSON.stringify({ definition: draftWorkflow.definition, kind: 'stateless' });
        }
        return makeSerialized({ sql: connRef('sql', 'sql') });
      });
      const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
      try {
        const clearDirtyState = vi.fn();
        const beforePublish = vi.fn().mockResolvedValue(true);
        await act(async () => {
          await mocks.commandBar?.saveWorkflowFromCode?.(clearDirtyState, beforePublish);
        });

        expect(mocks.saveWorkflowStandard).not.toHaveBeenCalled();
        expect(beforePublish).not.toHaveBeenCalled();
        expect(clearDirtyState).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith(expect.stringContaining('The Draft was not ready or changed'));
      } finally {
        alert.mockRestore();
      }
    }
  );

  it.each(['malformed JSON', 'stale after validation', 'stale during Foundry flush'])(
    'does not persist a Code View publish that is %s',
    async (scenario) => {
      renderEditor();
      await waitFor(() => expect(mocks.commandBar?.showCodeView).toBeDefined());
      await act(async () => {
        await mocks.commandBar?.showCodeView?.();
      });
      await waitFor(() => expect(mocks.codeViewMounted).toBe(true));
      mocks.codeEditorValue =
        scenario === 'malformed JSON' ? '{' : JSON.stringify({ definition: draftWorkflow.definition, kind: 'stateful' });
      const beforePublish = vi.fn(async () => {
        if (scenario === 'stale during Foundry flush') {
          mocks.codeEditorValue = JSON.stringify({ definition: draftWorkflow.definition, kind: 'stateless' });
        }
        return true;
      });
      const persist = vi.fn();
      if (scenario !== 'malformed JSON') {
        mocks.saveWorkflowStandard.mockImplementationOnce(async (...args) => {
          if (scenario === 'stale after validation') {
            mocks.designerStoreState = { ...mocks.designerStoreState, notes: { notes: {} } };
          }
          if (await args[10].beforePublish()) {
            persist();
          }
        });
      }
      const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
      try {
        const clearDirtyState = vi.fn();
        await act(async () => {
          await mocks.commandBar?.saveWorkflowFromCode?.(clearDirtyState, beforePublish);
        });

        expect(beforePublish).toHaveBeenCalledTimes(scenario === 'stale during Foundry flush' ? 1 : 0);
        expect(persist).not.toHaveBeenCalled();
        expect(clearDirtyState).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith(
          expect.stringContaining(scenario === 'malformed JSON' ? 'SyntaxError' : 'The Draft was not ready or changed')
        );
      } finally {
        alert.mockRestore();
      }
    }
  );

  it.each([true, false])(
    'publishes draft artifacts without dropping retained connection parameters (connection update: %s)',
    async (updateConnections) => {
      const prodConnections: ConnectionsData = {
        serviceProviderConnections: {
          sql: {
            displayName: 'SQL',
            parameterValues: { conn: "@appsetting('SQL_CONN')" },
            serviceProvider: { id: '/serviceProviders/sql' },
          },
          prodOnlyConn: {
            displayName: 'Prod Only',
            parameterValues: { endpoint: "@{parameters('ProdOnlyEndpoint')}", credential: "@parameters('ProdOnlyCredential')" },
            serviceProvider: { id: '/serviceProviders/serviceBus' },
          },
        },
      };
      const draftOnlyConnections: ConnectionsData = {
        serviceProviderConnections: {
          sql: {
            displayName: 'SQL',
            parameterValues: { conn: "@appsetting('SQL_CONN')" },
            serviceProvider: { id: '/serviceProviders/sql' },
          },
          ...(updateConnections
            ? {
                draftOnlyConn: {
                  displayName: 'Draft Only',
                  parameterValues: { conn: "@appsetting('DRAFT_CONN')" },
                  serviceProvider: { id: '/serviceProviders/AzureBlob' },
                },
              }
            : {}),
        },
      };
      const draftNotes = {
        draftNote: { content: 'Saved in draft', color: '#FFFFCC', metadata: { position: { x: 10, y: 20 }, width: 120, height: 90 } },
      };
      const draftParams = {
        env: { type: 'String', value: 'draft' },
        draftOnlyParam: { type: 'String', value: 'from-draft' },
      };
      const requiredProdParams = {
        ProdOnlyEndpoint: { type: 'String', value: 'https://example.test/production' },
        ProdOnlyCredential: { type: 'String', value: "@appsetting('PROD_CREDENTIAL')" },
      };

      mocks.loadArtifacts.mockResolvedValue({
        properties: {
          files: {
            [Artifact.WorkflowFile]: prodWorkflow,
            [Artifact.ConnectionsFile]: prodConnections,
            [Artifact.DraftConnectionsFile]: draftOnlyConnections,
            [Artifact.ParametersFile]: {
              env: { type: 'String', value: 'prod' },
              ...requiredProdParams,
              Unreferenced: { type: 'String', value: 'remove-me' },
            },
            [Artifact.DraftParametersFile]: draftParams,
          },
        },
      } as unknown as ArtifactResource);
      mocks.loadCustomCode.mockResolvedValue({
        files: {
          [Artifact.DraftFile]: draftWorkflow,
          [VfsArtifact.NotesFile]: {},
          [VfsArtifact.DraftNotesFile]: draftNotes,
        },
        metadata: {
          [Artifact.WorkflowFile]: vfsFile(Artifact.WorkflowFile, '2026-10-20T12:00:00Z'),
          [Artifact.DraftFile]: vfsFile(Artifact.DraftFile, '2026-10-26T15:00:00Z'),
        },
      });

      renderEditor();
      await waitFor(() => expect(mocks.commandBar?.saveWorkflowFromCode).toBeDefined());

      // Enter Code View without modifying parameters, connections, or notes in this session (they still match saved draft)
      await act(async () => {
        await mocks.commandBar?.showCodeView?.();
      });
      await waitFor(() => expect(mocks.codeViewMounted).toBe(true));

      mocks.codeEditorValue = JSON.stringify({ definition: draftWorkflow.definition, kind: 'stateful' });
      const clearDirtyState = vi.fn();
      mocks.serializeBJSWorkflow.mockResolvedValueOnce({
        ...makeSerialized({ sql: connRef('sql', 'sql') }),
        parameters: draftParams,
        notes: draftNotes,
      });
      await act(async () => {
        await mocks.commandBar?.saveWorkflowFromCode?.(clearDirtyState, async () => true);
      });

      expect(mocks.saveWorkflowStandard).toHaveBeenCalledTimes(1);
      const [, , connectionsArg, parametersArg, , , , notesArg, , , , isDraftSaveArg] = mocks.saveWorkflowStandard.mock.calls[0];
      expect(isDraftSaveArg).toBe(false);
      expect(parametersArg).toEqual({ ...draftParams, ...requiredProdParams });
      expect(notesArg).toEqual(draftNotes);
      if (updateConnections) {
        expect(connectionsArg?.serviceProviderConnections?.draftOnlyConn?.parameterValues?.conn).toBe("@appsetting('DRAFT_CONN')");
        expect(connectionsArg?.serviceProviderConnections?.sql?.parameterValues?.conn).toBe("@appsetting('SQL_CONN')");
        expect(connectionsArg?.serviceProviderConnections?.prodOnlyConn).toEqual(prodConnections.serviceProviderConnections?.prodOnlyConn);
      } else {
        expect(connectionsArg).toBeUndefined();
      }

      mocks.codeEditorValue = undefined;
    }
  );

  it('preserves unchanged expression fields per-property and avoids clobbering sibling managedApiConnection runtime URLs', () => {
    const rawOriginal: ConnectionsData = {
      serviceProviderConnections: {
        sql: {
          displayName: 'SQL',
          parameterValues: {
            connectionString: "@parameters('connStr')",
            timeout: 30,
          },
          serviceProvider: { id: '/serviceProviders/sql' },
        },
      },
      managedApiConnections: {
        unchangedApi: {
          api: { id: '/apis/office365' },
          connection: { id: '/connections/office365' },
          connectionRuntimeUrl: "@appsetting('OFFICE_RUNTIME_URL')",
          authentication: { type: 'Raw' },
        },
        updatedApi: {
          api: { id: '/apis/teams' },
          connection: { id: '/connections/teams' },
          connectionRuntimeUrl: 'https://old.runtime.url/',
          authentication: { type: 'Raw' },
        },
      },
    };
    const resolvedBaseline: ConnectionsData = {
      serviceProviderConnections: {
        sql: {
          displayName: 'SQL',
          parameterValues: {
            connectionString: 'Server=old;Secret=123;',
            timeout: 30,
          },
          serviceProvider: { id: '/serviceProviders/sql' },
        },
      },
      managedApiConnections: {
        unchangedApi: {
          api: { id: '/apis/office365' },
          connection: { id: '/connections/office365' },
          connectionRuntimeUrl: 'https://office.runtime.url/',
          authentication: { type: 'Raw' },
        },
        updatedApi: {
          api: { id: '/apis/teams' },
          connection: { id: '/connections/teams' },
          connectionRuntimeUrl: 'https://old.runtime.url/',
          authentication: { type: 'Raw' },
        },
      },
    };
    const resolvedWithUpdatedParam: ConnectionsData = {
      ...resolvedBaseline,
      serviceProviderConnections: {
        sql: {
          ...resolvedBaseline.serviceProviderConnections!.sql,
          parameterValues: {
            connectionString: 'Server=new;Secret=456;',
            timeout: 30,
          },
        },
      },
    };

    // Unchanged connections with @appsetting runtime URL must not trigger a false-positive update
    expect(getConnectionsToUpdate(rawOriginal, resolvedBaseline, resolvedBaseline, undefined, undefined, resolvedBaseline)).toBeUndefined();

    // Changing workflow parameter value alone must preserve @parameters('connStr') and return undefined
    expect(
      getConnectionsToUpdate(rawOriginal, resolvedWithUpdatedParam, resolvedBaseline, undefined, undefined, resolvedWithUpdatedParam)
    ).toBeUndefined();

    // Editing a sibling field (timeout) and a sibling connection's runtime URL must preserve unchanged expressions
    const editedConnections: ConnectionsData = {
      serviceProviderConnections: {
        sql: {
          displayName: 'SQL',
          parameterValues: {
            connectionString: 'Server=new;Secret=456;',
            timeout: 60,
          },
          serviceProvider: { id: '/serviceProviders/sql' },
        },
      },
      managedApiConnections: {
        unchangedApi: {
          ...resolvedBaseline.managedApiConnections!.unchangedApi,
        },
        updatedApi: {
          ...resolvedBaseline.managedApiConnections!.updatedApi,
          connectionRuntimeUrl: 'https://new.runtime.url/',
        },
      },
    };

    const result = getConnectionsToUpdate(rawOriginal, editedConnections, resolvedBaseline, undefined, undefined, resolvedWithUpdatedParam);
    expect(result).toBeDefined();
    expect(result?.serviceProviderConnections?.sql?.parameterValues).toEqual({
      connectionString: "@parameters('connStr')",
      timeout: 60,
    });
    expect(result?.managedApiConnections?.unchangedApi?.connectionRuntimeUrl).toBe("@appsetting('OFFICE_RUNTIME_URL')");
    expect(result?.managedApiConnections?.updatedApi?.connectionRuntimeUrl).toBe('https://new.runtime.url/');
  });
});
