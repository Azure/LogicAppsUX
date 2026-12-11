// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { configureStore, createReducer } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import type { ComponentProps, PropsWithChildren } from 'react';
import type { Workflow as DesignerWorkflow } from '@microsoft/logic-apps-designer-v2';
import type { CoPilotChatbot } from '@microsoft/logic-apps-chatbot';
import type { VFSObject } from '@microsoft/logic-apps-shared';
import type { DesignerCommandBar } from '../DesignerCommandBarV2';
import type { ConnectionsData, NotesData, Workflow as ArtifactResource, WorkflowJson } from '../Models/Workflow';
import { Artifact, VfsArtifact } from '../Models/Workflow';
import { changeRunId, setMonitoringView, setReadOnly, setRunHistoryEnabled } from '../../../state/workflowLoadingSlice';
import DesignerEditor from '../laDesignerV2';

type CustomCodeData = {
  files: Record<string, WorkflowJson | NotesData>;
  metadata: Record<string, VFSObject>;
};
type CommandBarProps = Pick<
  ComponentProps<typeof DesignerCommandBar>,
  | 'showMonitoringView'
  | 'showDesignerView'
  | 'showCodeView'
  | 'showCompareView'
  | 'isCodeView'
  | 'isCompareView'
  | 'isDesignerView'
  | 'isMonitoringView'
  | 'switchWorkflowMode'
  | 'discard'
>;
type CopilotProps = Pick<
  ComponentProps<typeof CoPilotChatbot>,
  'enableWorkflowEditing' | 'autoApply' | 'getUpdatedWorkflow' | 'onWorkflowProposed'
>;

const mocks = vi.hoisted(() => ({
  loadArtifacts: vi.fn<() => Promise<ArtifactResource>>(),
  loadCustomCode: vi.fn<() => Promise<CustomCodeData>>(),
  serializeBJSWorkflow: vi.fn<() => Promise<DesignerWorkflow>>(),
  queryClient: undefined as QueryClient | undefined,
  commandBar: undefined as CommandBarProps | undefined,
  copilot: undefined as CopilotProps | undefined,
  workflow: undefined as DesignerWorkflow | undefined,
  compareWorkflow: undefined as DesignerWorkflow | undefined,
  isCompareView: false,
  codeViewInitialWorkflow: undefined as { definition: any; kind?: string } | undefined,
  codeViewMounted: false,
  writeConnection: undefined as ((connectionAndSetting: any) => Promise<void>) | undefined,
  designerStoreState: {
    workflow: { isDirty: false },
    compare: { isCompareView: false },
    operations: { operationMetadata: {} },
  } as any,
  settings: { properties: {} as Record<string, string> },
  workflowApp: { location: 'West US', properties: {}, identity: { principalId: 'app-identity' } },
  runDefinition: undefined as DesignerWorkflow['definition'] | undefined,
}));

vi.mock('../Services/WorkflowAndArtifacts', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    useAllCustomCodeFilesWithMetadata: (appId?: string, workflowName?: string) => {
      const query = useQuery(['customCode', appId, workflowName], mocks.loadCustomCode);
      return { ...query, refetch: query.refetch };
    },
    useWorkflowAndArtifactsStandard: (workflowId: string) => {
      const query = useQuery(['artifacts', workflowId], mocks.loadArtifacts);
      return { ...query, refetch: query.refetch };
    },
    useAppSettings: () => ({ data: mocks.settings, isLoading: false }),
    useWorkflowApp: () => ({ data: mocks.workflowApp, isLoading: false }),
    useCurrentTenantId: () => ({ data: 'tenant' }),
    useCurrentObjectId: () => ({ data: 'object' }),
    saveWorkflowStandard: vi.fn(),
    deployArtifacts: vi.fn(),
    getCustomCodeAppFiles: vi.fn(),
    getConnectionStandard: vi.fn(),
    createOrUpdateConnection: vi.fn(),
    listCallbackUrl: vi.fn(),
    fetchAgentUrl: vi.fn(),
    validateWorkflowStandard: vi.fn(),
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
  const { useLayoutEffect, useMemo } = await import('react');
  return {
    DesignerProvider: ({ children }: PropsWithChildren) => <>{children}</>,
    BJSWorkflowProvider: ({
      children,
      workflow,
      compareWorkflow,
      isCompareView,
    }: PropsWithChildren<{ workflow: DesignerWorkflow; compareWorkflow?: DesignerWorkflow; isCompareView?: boolean }>) => {
      useLayoutEffect(() => {
        mocks.workflow = structuredClone(workflow);
        mocks.compareWorkflow = compareWorkflow ? structuredClone(compareWorkflow) : undefined;
        mocks.isCompareView = Boolean(isCompareView);
      }, [workflow, compareWorkflow, isCompareView]);
      return <>{children}</>;
    },
    Designer: () => null,
    CombineInitializeVariableDialog: () => null,
    TriggerDescriptionDialog: () => null,
    getReactQueryClient: () => mocks.queryClient,
    getSKUDefaultHostOptions: () => ({}),
    Constants: { SKU: { STANDARD: 'standard' } },
    store: {
      dispatch: vi.fn(),
      getState: () => mocks.designerStoreState,
    },
    serializeBJSWorkflow: (...args: any[]) => (mocks.serializeBJSWorkflow as any)(...args),
    isActiveGraphMetadataReady: () => true,
    getActiveGraphLoadGeneration: () => 1,
    setIsWorkflowDirty: vi.fn(),
    setCopilotModifiedNodeIds: vi.fn(),
    clearCopilotModifiedNodeIds: vi.fn(),
    setFocusNode: vi.fn(),
    changePanelNode: vi.fn(),
    useRun: (runId?: string) => ({
      data: useMemo(
        () => (runId ? { properties: { workflow: { properties: { definition: mocks.runDefinition } } } } : undefined),
        [runId, mocks.runDefinition]
      ),
    }),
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
      getValue: () => JSON.stringify(props.initialWorkflow ?? {}),
      hasChanges: () => false,
    }));
    return <div data-testid="code-view" />;
  });
  return { default: MockCodeView };
});

vi.mock('../../../../../../../libs/designer-v2/src/lib/ui/FloatingRunButton', () => ({
  FloatingRunButton: () => null,
}));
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
const workflowId = `${siteId}/workflows/workflow`;
const prodTime = '2026-10-20T12:00:00Z';
const draftTime = '2026-10-26T15:00:00Z';

const vfsFile = (name: string, mtime: string): VFSObject => ({
  name,
  mtime,
  crtime: mtime,
  size: 1,
  mime: 'application/json',
  href: name,
  path: name,
});

const prodWorkflow: WorkflowJson = {
  kind: 'stateful',
  definition: {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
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
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    triggers: { Request: { type: 'Request', kind: 'Http', inputs: { schema: {} } } },
    actions: {
      Compose: { type: 'Compose', inputs: 'draft-edited', runAfter: {} },
    },
  },
};

const baseConnections: ConnectionsData = {
  serviceProviderConnections: {
    sql: {
      serviceProvider: { id: '/serviceProviders/sql' },
      displayName: 'SQL prod',
      parameterValues: { server: 'prod.sql.example', database: 'prod' },
    },
  },
};

const renderEditor = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  mocks.queryClient = queryClient;

  const workflowLoaderReducer = createReducer(
    {
      appId: siteId,
      workflowName: 'workflow',
      resourcePath: workflowId,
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

  const store = configureStore({
    reducer: { workflowLoader: workflowLoaderReducer },
  });

  return render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <DesignerEditor />
      </QueryClientProvider>
    </Provider>
  );
};

describe('laDesignerV2 compare view transitions and guards', () => {
  beforeEach(() => {
    mocks.commandBar = undefined;
    mocks.copilot = undefined;
    mocks.workflow = undefined;
    mocks.compareWorkflow = undefined;
    mocks.isCompareView = false;
    mocks.codeViewInitialWorkflow = undefined;
    mocks.codeViewMounted = false;
    mocks.writeConnection = undefined;
    mocks.designerStoreState = {
      workflow: { isDirty: false },
      compare: { isCompareView: false },
      operations: { operationMetadata: {} },
    };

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
      files: {
        [Artifact.DraftFile]: draftWorkflow,
        [VfsArtifact.NotesFile]: {},
        [VfsArtifact.DraftNotesFile]: {},
      },
      metadata: {
        [Artifact.WorkflowFile]: vfsFile(Artifact.WorkflowFile, prodTime),
        [Artifact.DraftFile]: vfsFile(Artifact.DraftFile, draftTime),
      },
    });

    mocks.serializeBJSWorkflow.mockResolvedValue({
      definition: draftWorkflow.definition,
      kind: 'stateful',
      connectionReferences: {
        sql: {
          api: { id: '/serviceProviders/sql' },
          connection: { id: '/serviceProviders/sql' },
          connectionName: 'sql',
        },
      },
      parameters: { env: { type: 'String', value: 'draft' } },
      notes: {},
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('passes clean host draft to CodeView on Compare -> Code without production ghost actions', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());

    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));

    mocks.serializeBJSWorkflow.mockClear();
    await act(async () => {
      await mocks.commandBar?.showCodeView?.();
    });

    await waitFor(() => expect(mocks.codeViewMounted).toBe(true));
    expect(mocks.codeViewInitialWorkflow?.definition).toEqual(draftWorkflow.definition);
    expect(mocks.codeViewInitialWorkflow?.definition?.actions?.ProdGhost).toBeUndefined();
    expect(mocks.serializeBJSWorkflow).not.toHaveBeenCalled();
  });

  it('preserves unsaved connectionReferences across Designer -> Compare -> Designer and Compare -> Monitoring -> Workflow', async () => {
    const unsavedRefs = {
      sql: {
        api: { id: '/serviceProviders/sql' },
        connection: { id: '/serviceProviders/sql' },
        connectionName: 'sql',
      },
      unsavedBlob: {
        api: { id: '/serviceProviders/AzureBlob' },
        connection: { id: '/serviceProviders/AzureBlob' },
        connectionName: 'unsavedBlob',
      },
    };
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      definition: draftWorkflow.definition,
      kind: 'stateful',
      connectionReferences: unsavedRefs,
      parameters: { env: { type: 'String', value: 'draft' } },
      notes: {},
    });

    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());

    // Designer -> Compare
    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));
    expect(mocks.workflow?.connectionReferences).toEqual(unsavedRefs);
    expect(mocks.compareWorkflow?.connectionReferences?.unsavedBlob).toBeUndefined();

    // Compare -> Designer
    await act(async () => {
      await mocks.commandBar?.showDesignerView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(false));
    expect(mocks.workflow?.connectionReferences).toEqual(unsavedRefs);

    // Designer -> Compare -> Monitoring -> Workflow
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      definition: draftWorkflow.definition,
      kind: 'stateful',
      connectionReferences: unsavedRefs,
      parameters: { env: { type: 'String', value: 'draft' } },
      notes: {},
    });
    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));

    await act(async () => {
      mocks.commandBar?.showMonitoringView?.();
    });
    await waitFor(() => expect(mocks.commandBar?.isMonitoringView).toBe(true));

    await act(async () => {
      await mocks.commandBar?.showDesignerView?.();
    });
    await waitFor(() => expect(mocks.commandBar?.isMonitoringView).toBe(false));
    expect(mocks.workflow?.connectionReferences).toEqual(unsavedRefs);
  });

  it('disables Copilot editing in Compare, returns clean host draft from getUpdatedWorkflow, and rejects stale/in-Compare proposals and Undo closures', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.copilot).toBeDefined());

    expect(mocks.copilot?.enableWorkflowEditing).toBe(true);
    expect(mocks.copilot?.autoApply).toBe(true);

    // Capture epoch-0 onWorkflowProposed closure (as CopilotChatbot does for an in-flight request and its Undo button)
    const epoch0OnWorkflowProposed = mocks.copilot?.onWorkflowProposed;
    expect(epoch0OnWorkflowProposed).toBeDefined();

    // Apply a legitimate Copilot edit in epoch 0 (before entering Compare)
    const epoch0AppliedDef = {
      ...draftWorkflow.definition,
      actions: {
        Compose: { type: 'Compose', inputs: 'copilot-applied-in-epoch-0', runAfter: {} },
      },
    };
    await act(async () => {
      await mocks.copilot?.getUpdatedWorkflow?.();
      epoch0OnWorkflowProposed?.({ definition: epoch0AppliedDef, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-in-epoch-0');

    // Serialize returns the applied edit when entering Compare
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      definition: epoch0AppliedDef,
      kind: 'stateful',
      connectionReferences: {},
      parameters: { env: { type: 'String', value: 'draft' } },
      notes: {},
    });

    // Enter Compare (epoch 1)
    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));
    expect(mocks.copilot?.enableWorkflowEditing).toBe(false);
    expect(mocks.copilot?.autoApply).toBe(false);

    // getUpdatedWorkflow in Compare returns clean host draft without serializing the merged Compare store
    mocks.serializeBJSWorkflow.mockClear();
    const compareSnapshot = await mocks.copilot?.getUpdatedWorkflow?.();
    expect(mocks.serializeBJSWorkflow).not.toHaveBeenCalled();
    expect(compareSnapshot?.definition).toEqual(epoch0AppliedDef);

    // Proposal arriving while in Compare is ignored
    const staleOverwriteDef = {
      ...draftWorkflow.definition,
      actions: {
        Compose: { type: 'Compose', inputs: 'copilot-overwritten', runAfter: {} },
      },
    };
    await act(async () => {
      mocks.copilot?.onWorkflowProposed?.({ definition: staleOverwriteDef, kind: 'stateful' } as any);
      epoch0OnWorkflowProposed?.({ definition: staleOverwriteDef, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-in-epoch-0');

    // Exit Compare back to Designer (epoch 2)
    await act(async () => {
      await mocks.commandBar?.showDesignerView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(false));

    // (a) Old Undo button closure from epoch 0 is rejected even though epoch 0 already applied an edit
    await act(async () => {
      epoch0OnWorkflowProposed?.({ definition: draftWorkflow.definition, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-in-epoch-0');

    // (b) Starting a new getUpdatedWorkflow() in epoch 2 does NOT re-stamp the epoch 0 closure
    await act(async () => {
      await mocks.copilot?.getUpdatedWorkflow?.();
      epoch0OnWorkflowProposed?.({ definition: staleOverwriteDef, kind: 'stateful' } as any);
    });
    expect((mocks.workflow?.definition?.actions?.Compose as any)?.inputs).toBe('copilot-applied-in-epoch-0');
  });

  it('preserves unsaved local connectionReferences and merges unrelated server updates when originalConnectionsData refetches during Compare', async () => {
    const unsavedRefs = {
      unsavedBlob: {
        api: { id: '/serviceProviders/AzureBlob' },
        connection: { id: '/serviceProviders/AzureBlob' },
        connectionName: 'unsavedBlob',
      },
    };
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      definition: draftWorkflow.definition,
      kind: 'stateful',
      connectionReferences: unsavedRefs,
      parameters: { env: { type: 'String', value: 'draft' } },
      notes: {},
    });

    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());

    // Designer -> Compare captures the unsaved local connection reference
    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));
    expect(mocks.workflow?.connectionReferences?.unsavedBlob).toEqual(unsavedRefs.unsavedBlob);

    // Simulate a background React Query refetch of originalConnectionsData while Compare is open,
    // returning a new server-side connection without the unsaved local Redux-only reference
    const refreshedConnections: ConnectionsData = {
      serviceProviderConnections: {
        ...baseConnections.serviceProviderConnections,
        serverAddedConn: {
          displayName: 'Server Added',
          parameterValues: {},
          serviceProvider: { id: '/serviceProviders/serviceBus' },
        },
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

    // Wait for the background server connection to propagate
    await waitFor(() => expect(mocks.workflow?.connectionReferences?.serverAddedConn).toBeDefined());
    // Unsaved local connection reference must survive the refetch
    expect(mocks.workflow?.connectionReferences?.unsavedBlob).toEqual(unsavedRefs.unsavedBlob);

    // Compare -> Designer retains BOTH the unsaved local connection reference and the unrelated server update
    await act(async () => {
      await mocks.commandBar?.showDesignerView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(false));
    expect(mocks.workflow?.connectionReferences?.unsavedBlob).toEqual(unsavedRefs.unsavedBlob);
    expect(mocks.workflow?.connectionReferences?.serverAddedConn).toBeDefined();
  });

  it('reflects in-place connectionsData mutations from addConnection without stale memoization', async () => {
    renderEditor();
    await waitFor(() => expect(mocks.commandBar?.showCompareView).toBeDefined());
    expect(mocks.writeConnection).toBeDefined();

    // Mutate connectionsData in place via writeConnection (addConnectionDataInternal -> addConnectionInJson)
    await act(async () => {
      await mocks.writeConnection?.({
        connectionKey: 'inPlaceBlob',
        pathLocation: ['serviceProviderConnections'],
        connectionData: {
          displayName: 'In-Place Blob',
          parameterValues: {},
          serviceProvider: { id: '/serviceProviders/AzureBlob' },
        },
        settings: {},
      });
    });

    // Simulate a realistic serializer returning only connection references currently referenced
    // by actions in the workflow (omitting both the unchanged unused site connection `sql` and
    // the unassigned locally added connection `inPlaceBlob`).
    mocks.serializeBJSWorkflow.mockResolvedValueOnce({
      definition: draftWorkflow.definition,
      kind: 'stateful',
      connectionReferences: {
        usedConn: {
          api: { id: '/serviceProviders/serviceBus' },
          connection: { id: '/serviceProviders/serviceBus/connections/usedConn' },
          connectionName: 'Used Conn',
        },
      },
      parameters: { env: { type: 'String', value: 'draft' } },
      notes: {},
    });
    await act(async () => {
      await mocks.commandBar?.showCompareView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(true));
    // All three must be present in Compare: the serializer-referenced connection, the unchanged
    // unused site connection, and the unassigned in-place added connection.
    expect(mocks.workflow?.connectionReferences?.usedConn).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.sql).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.inPlaceBlob).toEqual({
      api: { id: '/serviceProviders/AzureBlob' },
      connection: { id: '/serviceProviders/AzureBlob/connections/inPlaceBlob' },
      connectionName: 'In-Place Blob',
    });

    // Compare -> Designer must also preserve both omitted connections without deleting them.
    await act(async () => {
      await mocks.commandBar?.showDesignerView?.();
    });
    await waitFor(() => expect(mocks.isCompareView).toBe(false));
    expect(mocks.workflow?.connectionReferences?.usedConn).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.sql).toBeDefined();
    expect(mocks.workflow?.connectionReferences?.inPlaceBlob).toEqual({
      api: { id: '/serviceProviders/AzureBlob' },
      connection: { id: '/serviceProviders/AzureBlob/connections/inPlaceBlob' },
      connectionName: 'In-Place Blob',
    });
  });
});
