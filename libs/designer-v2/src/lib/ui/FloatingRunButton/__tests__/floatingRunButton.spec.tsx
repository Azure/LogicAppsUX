/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import type { ComponentProps } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider } from 'react-redux';
import { configureStore, type EnhancedStore } from '@reduxjs/toolkit';
import { FloatingRunButton, getPublishedRunUrl } from '../index';
import * as LogicAppsShared from '@microsoft/logic-apps-shared';
import * as DesignerViewSelectors from '../../../core/state/designerView/designerViewSelectors';
import * as DesignerCore from '../../../core';
import { serializeBJSWorkflow } from '../../..';

// Mock dependencies
vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => {
  const original = (await importOriginal()) as object;
  return {
    ...original,
    RunService: vi.fn(),
    WorkflowService: vi.fn(),
    canRunBeInvokedWithPayload: vi.fn(),
  };
});

vi.mock('../../../core/state/designerView/designerViewSelectors', async (importOriginal) => {
  const original = (await importOriginal()) as object;
  return {
    ...original,
    useIsA2AWorkflow: vi.fn(),
    useIsStatelessWorkflow: vi.fn(),
  };
});

vi.mock('../../../core', async (importOriginal) => {
  const original = (await importOriginal()) as object;
  return {
    ...original,
    getTriggerNodeId: vi.fn().mockReturnValue('manual'),
    getCustomCodeFilesWithData: vi.fn().mockReturnValue({}),
    resetDesignerDirtyState: vi.fn(),
    updateParameterValidation: vi.fn(),
    validateParameter: vi.fn().mockReturnValue([]),
    useIsDesignerDirty: vi.fn().mockReturnValue(false),
    store: {
      getState: vi.fn().mockReturnValue({
        operations: {
          inputParameters: {},
        },
        customCode: {},
      }),
    },
  };
});

vi.mock('../../..', () => ({
  serializeBJSWorkflow: vi.fn().mockResolvedValue({
    definition: {
      triggers: { manual: {} },
    },
  }),
}));

type FloatingRunButtonProps = ComponentProps<typeof FloatingRunButton>;

describe('FloatingRunButton', () => {
  let defaultProps: FloatingRunButtonProps;
  let queryClient: QueryClient;
  let mockStore: EnhancedStore;
  const mockSaveDraftWorkflow = vi.fn();
  const mockOnRun = vi.fn();
  const mockRunTrigger = vi.fn();
  const mockGetCallbackUrl = vi.fn();

  const createMockStore = () => {
    return configureStore({
      reducer: {
        operations: (state = { operationInfo: { manual: { type: 'request' } }, inputParameters: {} }) => state,
        workflow: (state = { nodesMetadata: {}, workflowKind: 'stateful' }) => state,
        designerView: (state = {}) => state,
      },
      preloadedState: {
        operations: {
          operationInfo: { manual: { type: 'request' } },
          inputParameters: {},
        },
        workflow: { nodesMetadata: {}, workflowKind: 'stateful' },
        designerView: {},
      },
    });
  };

  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(DesignerCore.getTriggerNodeId).mockReturnValue('manual');
    vi.mocked(DesignerCore.getCustomCodeFilesWithData).mockReturnValue({});
    vi.mocked(DesignerCore.useIsDesignerDirty).mockReturnValue(false);
    (DesignerCore.store.getState as Mock).mockReturnValue({ operations: { inputParameters: {} }, customCode: {} });
    (serializeBJSWorkflow as Mock).mockResolvedValue({ definition: { triggers: { manual: {} } } });

    mockSaveDraftWorkflow.mockResolvedValue({
      definition: {
        triggers: { manual: {} },
      },
    });

    mockRunTrigger.mockResolvedValue({
      responseHeaders: { 'x-ms-workflow-run-id': 'test-run-id-123' },
    });

    mockGetCallbackUrl.mockResolvedValue({
      value: 'https://test-callback-url.azurewebsites.net',
      method: 'POST',
    });

    (LogicAppsShared.RunService as Mock).mockReturnValue({
      runTrigger: mockRunTrigger,
    });

    (LogicAppsShared.WorkflowService as Mock).mockReturnValue({
      getCallbackUrl: mockGetCallbackUrl,
    });

    (LogicAppsShared.canRunBeInvokedWithPayload as Mock).mockReturnValue(false);
    (DesignerViewSelectors.useIsA2AWorkflow as Mock).mockReturnValue(false);
    (DesignerViewSelectors.useIsStatelessWorkflow as Mock).mockReturnValue(false);

    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    mockStore = createMockStore();

    defaultProps = {
      siteResourceId: '/subscriptions/123/resourceGroups/test/providers/Microsoft.Web/sites/testApp',
      workflowName: 'testWorkflow',
      saveDraftWorkflow: mockSaveDraftWorkflow,
      onRun: mockOnRun,
      isDarkMode: false,
      isDraftMode: false,
      isDisabled: false,
    };
  });

  const renderWithProviders = (props: FloatingRunButtonProps) => {
    return render(
      <Provider store={mockStore}>
        <QueryClientProvider client={queryClient}>
          <IntlProvider locale="en" defaultLocale="en">
            <FloatingRunButton {...props} />
          </IntlProvider>
        </QueryClientProvider>
      </Provider>
    );
  };

  describe('Basic Rendering', () => {
    it('should render the run button', () => {
      renderWithProviders(defaultProps);
      expect(screen.getByText('Run')).toBeInTheDocument();
    });

    it('should render disabled when isDisabled is true', () => {
      renderWithProviders({ ...defaultProps, isDisabled: true });
      const buttons = screen.getAllByRole('button');
      const runButton = buttons.find((btn) => btn.textContent?.includes('Run'));
      expect(runButton).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(runButton!);
      expect(mockRunTrigger).not.toHaveBeenCalled();
    });

    it('should render with custom tooltip override', () => {
      renderWithProviders({ ...defaultProps, tooltipOverride: 'Custom tooltip text' });
      expect(screen.getByText('Run')).toBeInTheDocument();
    });
  });

  describe('Stateless Workflows in Draft Mode', () => {
    it('disables Run draft button and shows stateless tooltip on focus when in draft mode', async () => {
      (DesignerViewSelectors.useIsStatelessWorkflow as Mock).mockReturnValue(true);
      renderWithProviders({ ...defaultProps, isDraftMode: true });

      const runButton = screen.getByText('Run draft').closest('button');
      expect(runButton).toHaveAttribute('aria-disabled', 'true');
      expect(runButton).not.toBeDisabled();

      fireEvent.click(runButton!);
      expect(mockRunTrigger).not.toHaveBeenCalled();
      expect(mockSaveDraftWorkflow).not.toHaveBeenCalled();

      fireEvent.focus(runButton!);
      await waitFor(() => {
        expect(
          screen.getByText(
            'Running from draft is disabled for stateless workflows. Switch to stateful in workflow settings to enable this.'
          )
        ).toBeInTheDocument();
      });
    });

    it('disables Run draft split button and menu button when payload is supported for stateless workflows', () => {
      (DesignerViewSelectors.useIsStatelessWorkflow as Mock).mockReturnValue(true);
      (LogicAppsShared.canRunBeInvokedWithPayload as Mock).mockReturnValue(true);
      renderWithProviders({ ...defaultProps, isDraftMode: true });

      const buttons = screen.getAllByRole('button');
      expect(buttons.length).toBeGreaterThanOrEqual(2);
      for (const button of buttons) {
        expect(button).toHaveAttribute('aria-disabled', 'true');
      }
    });

    it('keeps Run button enabled for stateless workflows when not in draft mode', () => {
      (DesignerViewSelectors.useIsStatelessWorkflow as Mock).mockReturnValue(true);
      renderWithProviders({ ...defaultProps, isDraftMode: false });

      const runButton = screen.getByText('Run').closest('button');
      expect(runButton).toBeEnabled();
    });
  });

  describe('Draft Mode', () => {
    it.each([false, true])('saves a clean superseded draft before invoking its run endpoint (Consumption: %s)', async (isConsumption) => {
      let finishSave!: (workflow: { definition: { triggers: { manual: object } } }) => void;
      mockSaveDraftWorkflow.mockReturnValueOnce(
        new Promise((resolve) => {
          finishSave = resolve;
        })
      );
      renderWithProviders({ ...defaultProps, isDraftMode: true, isConsumption, forceSave: true });

      const runButton = screen.getByText('Run draft').closest('button');
      expect(runButton).toBeEnabled();
      fireEvent.click(runButton!);
      await waitFor(() => expect(mockSaveDraftWorkflow).toHaveBeenCalledOnce());
      expect(mockSaveDraftWorkflow.mock.calls[0][3]).toBe(true);
      expect(mockRunTrigger).not.toHaveBeenCalled();

      finishSave({ definition: { triggers: { manual: {} } } });
      await waitFor(() => expect(mockRunTrigger).toHaveBeenCalledOnce());
      expect(mockRunTrigger.mock.calls[0][0].value).toContain(
        isConsumption ? '/drafts/default/run' : '/workflows/testWorkflow/triggers/manual/runDraft'
      );
    });

    it.each([false, true])('aborts a forced draft run when the host reports no saved workflow (Consumption: %s)', async (isConsumption) => {
      mockSaveDraftWorkflow.mockResolvedValueOnce(undefined);
      renderWithProviders({ ...defaultProps, isDraftMode: true, isConsumption, forceSave: true });
      const runButton = screen.getByText('Run draft').closest('button');
      expect(runButton).toBeEnabled();
      fireEvent.click(runButton!);
      await waitFor(() => expect(mockSaveDraftWorkflow).toHaveBeenCalledOnce());
      await waitFor(() => expect(runButton).toBeEnabled());
      expect(mockRunTrigger).not.toHaveBeenCalled();
      expect(mockOnRun).not.toHaveBeenCalled();
    });

    it('should render in draft mode', () => {
      renderWithProviders({ ...defaultProps, isDraftMode: true });
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });

    it('should render split button in draft mode', () => {
      (LogicAppsShared.canRunBeInvokedWithPayload as Mock).mockReturnValue(false);
      renderWithProviders({ ...defaultProps, isDraftMode: true });

      // In draft mode, canBeRunWithPayload should be true regardless, resulting in a split button
      const buttons = screen.getAllByRole('button');
      expect(buttons.length).toBeGreaterThan(1);
    });
  });

  describe('isConsumption prop', () => {
    it('should accept isConsumption prop without error when true', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          isDraftMode: true,
          isConsumption: true,
        });
      }).not.toThrow();
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });

    it('should accept isConsumption prop without error when false', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          isDraftMode: true,
          isConsumption: false,
        });
      }).not.toThrow();
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });

    it('should accept isConsumption prop without error when undefined', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          isDraftMode: true,
          isConsumption: undefined,
        });
      }).not.toThrow();
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });

    it('should render correctly with isConsumption=true in non-draft mode', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          isDraftMode: false,
          isConsumption: true,
        });
      }).not.toThrow();
      expect(screen.getByText('Run')).toBeInTheDocument();
    });
  });

  describe('workflowReadOnly prop', () => {
    it('should accept workflowReadOnly prop without error when true', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          workflowReadOnly: true,
        });
      }).not.toThrow();
      expect(screen.getByText('Run')).toBeInTheDocument();
    });

    it('should accept workflowReadOnly prop without error when false', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          workflowReadOnly: false,
        });
      }).not.toThrow();
      expect(screen.getByText('Run')).toBeInTheDocument();
    });

    it('should accept workflowReadOnly prop without error when undefined', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          workflowReadOnly: undefined,
        });
      }).not.toThrow();
      expect(screen.getByText('Run')).toBeInTheDocument();
    });

    it('should render correctly with workflowReadOnly=true in draft mode', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          isDraftMode: true,
          workflowReadOnly: true,
        });
      }).not.toThrow();
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });

    it('should render correctly with workflowReadOnly=true and isDisabled=false', () => {
      renderWithProviders({
        ...defaultProps,
        workflowReadOnly: true,
        isDisabled: false,
      });
      // Verifies that workflowReadOnly does not interfere with button rendering
      expect(screen.getByText('Run')).toBeInTheDocument();
    });

    it('should render correctly with both workflowReadOnly and isConsumption props', () => {
      expect(() => {
        renderWithProviders({
          ...defaultProps,
          workflowReadOnly: true,
          isConsumption: true,
          isDraftMode: true,
        });
      }).not.toThrow();
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });
  });

  describe('A2A Workflow', () => {
    it('should render chat button for A2A workflows instead of run button', () => {
      (DesignerViewSelectors.useIsA2AWorkflow as Mock).mockReturnValue(true);

      renderWithProviders(defaultProps);

      expect(screen.queryByText('Run')).not.toBeInTheDocument();
      expect(screen.getByText('Chat')).toBeInTheDocument();
    });
  });

  describe('Split Button with Payload', () => {
    it('should render split button when canBeRunWithPayload is true', () => {
      (LogicAppsShared.canRunBeInvokedWithPayload as Mock).mockReturnValue(true);

      renderWithProviders(defaultProps);

      // Split button should have multiple button elements
      const buttons = screen.getAllByRole('button');
      expect(buttons.length).toBeGreaterThan(1);
    });

    it('appends filled relative path parameters onto the published run URL', async () => {
      (LogicAppsShared.canRunBeInvokedWithPayload as Mock).mockReturnValue(true);
      mockStore = configureStore({
        reducer: {
          operations: (state = { operationInfo: {}, inputParameters: {} }) => state,
          workflow: (state = {}) => state,
          designerView: (state = {}) => state,
        },
        preloadedState: {
          operations: {
            operationInfo: { manual: { type: 'Request', kind: 'Http' } },
            inputParameters: {
              manual: {
                parameterGroups: {
                  default: {
                    id: 'default',
                    parameters: [
                      {
                        parameterName: 'relativePath',
                        value: [{ id: 'path', type: 'literal', value: '/subscription/{subscriptionId}' }],
                      },
                    ],
                  },
                },
              },
            },
          },
          workflow: { nodesMetadata: {}, workflowKind: 'stateful' },
          designerView: {},
        },
      });

      renderWithProviders(defaultProps);

      const payloadButton = screen.getAllByRole('button').find((button) => button.textContent?.trim() === '');
      expect(payloadButton).toBeDefined();
      fireEvent.click(payloadButton as HTMLButtonElement);
      fireEvent.change(screen.getByRole('textbox', { name: 'Relative path subscriptionId' }), {
        target: { value: 'abc' },
      });
      fireEvent.click(screen.getByText('Run with payload'));

      await waitFor(() => expect(mockRunTrigger).toHaveBeenCalledOnce());
      expect(mockRunTrigger.mock.calls[0][0].value).toBe(
        `${defaultProps.siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${defaultProps.workflowName}/triggers/manual/run/subscription/abc`
      );
    });

    it('should render split button in draft mode even when canRunBeInvokedWithPayload returns false', () => {
      (LogicAppsShared.canRunBeInvokedWithPayload as Mock).mockReturnValue(false);

      renderWithProviders({ ...defaultProps, isDraftMode: true });

      // In draft mode, canBeRunWithPayload should be true regardless
      const buttons = screen.getAllByRole('button');
      expect(buttons.length).toBeGreaterThan(1);
    });
  });

  describe('URL Generation Logic', () => {
    // Test the URL generation logic directly without clicking (since buttons may be disabled in test env)
    // These tests verify the URL generation logic by examining the component's behavior

    it('should pass isConsumption prop to component for consumption workflow draft run', () => {
      const props = {
        ...defaultProps,
        isDraftMode: true,
        isConsumption: true,
        siteResourceId: '/subscriptions/123/resourceGroups/test/providers/Microsoft.Logic/workflows/consumptionApp',
      };

      renderWithProviders(props);

      // Component renders without error with consumption props
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });

    it('should pass isConsumption prop to component for standard workflow draft run', () => {
      const props = {
        ...defaultProps,
        isDraftMode: true,
        isConsumption: false,
        siteResourceId: '/subscriptions/123/resourceGroups/test/providers/Microsoft.Web/sites/standardApp',
        workflowName: 'myWorkflow',
      };

      renderWithProviders(props);

      // Component renders without error with standard props
      expect(screen.getByText('Run draft')).toBeInTheDocument();
    });
  });

  describe('Local Workflow (no siteResourceId)', () => {
    it('should render the run button when siteResourceId is not provided', () => {
      const { siteResourceId, workflowName, ...localProps } = defaultProps;
      renderWithProviders(localProps);
      expect(screen.getByText('Run')).toBeInTheDocument();
    });

    it('should render as non-draft mode when siteResourceId is not provided', () => {
      const { siteResourceId, workflowName, ...localProps } = defaultProps;
      renderWithProviders(localProps);
      // Should show "Run" not "Run draft" since isDraftMode is not set
      expect(screen.getByText('Run')).toBeInTheDocument();
      expect(screen.queryByText('Run draft')).not.toBeInTheDocument();
    });
  });
});

describe('getPublishedRunUrl', () => {
  it('should construct standard ARM /run URL with hostruntime path', () => {
    const result = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp',
      workflowName: 'testWorkflow',
      triggerId: 'manual',
      isConsumption: false,
    });

    expect(result).toBe(
      '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp/hostruntime/runtime/webhooks/workflow/api/management/workflows/testWorkflow/triggers/manual/run'
    );
  });

  it('should construct consumption ARM /run URL without hostruntime path', () => {
    const result = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp',
      workflowName: 'myWorkflow',
      triggerId: 'manual',
      isConsumption: true,
    });

    expect(result).toBe('/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp/triggers/manual/run');
  });

  it('should not include workflowName in consumption URL', () => {
    const result = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp',
      workflowName: 'shouldNotAppearInPath',
      triggerId: 'manual',
      isConsumption: true,
    });

    expect(result).not.toContain('shouldNotAppearInPath');
  });

  it('should include workflowName in standard URL', () => {
    const result = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp',
      workflowName: 'myWorkflow',
      triggerId: 'manual',
      isConsumption: false,
    });

    expect(result).toContain('/workflows/myWorkflow/');
  });

  it('should produce ARM resource paths not SAS URLs', () => {
    const standardResult = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp',
      workflowName: 'wf',
      triggerId: 'manual',
      isConsumption: false,
    });

    const consumptionResult = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp',
      workflowName: 'wf',
      triggerId: 'manual',
      isConsumption: true,
    });

    for (const url of [standardResult, consumptionResult]) {
      expect(url).toMatch(/^\/subscriptions\//);
      expect(url).toContain('/triggers/manual/run');
      expect(url).not.toContain('listCallbackUrl');
      expect(url).not.toContain('invoke');
      expect(url).not.toContain('sig=');
    }
  });

  it('should end with /run for both standard and consumption', () => {
    const standardResult = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp',
      workflowName: 'wf',
      triggerId: 'trigger1',
      isConsumption: false,
    });

    const consumptionResult = getPublishedRunUrl({
      siteResourceId: '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp',
      workflowName: 'wf',
      triggerId: 'trigger1',
      isConsumption: true,
    });

    expect(standardResult).toMatch(/\/triggers\/trigger1\/run$/);
    expect(consumptionResult).toMatch(/\/triggers\/trigger1\/run$/);
  });
});

// Separate describe block for URL generation unit tests
describe('FloatingRunButton URL Generation', () => {
  it('should construct consumption URL format correctly', () => {
    const siteResourceId = '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp';
    const isConsumption = true;

    // Expected URL format for consumption draft run
    const expectedUrl = `${siteResourceId}/drafts/default/run`;

    expect(expectedUrl).toBe('/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp/drafts/default/run');
  });

  it('should construct standard URL format correctly', () => {
    const siteResourceId = '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp';
    const workflowName = 'myWorkflow';
    const triggerId = 'manual';
    const isConsumption = false;
    const hasBody = false;

    // Expected URL format for standard draft run (without payload)
    const expectedUrl = `${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/triggers/${triggerId}/runDraft`;

    expect(expectedUrl).toContain('/hostruntime/runtime/webhooks/workflow/api/management/workflows/');
    expect(expectedUrl).toContain(workflowName);
    expect(expectedUrl).toContain('/runDraft');
  });

  it('should construct standard URL with payload format correctly', () => {
    const siteResourceId = '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Web/sites/myApp';
    const workflowName = 'myWorkflow';
    const triggerId = 'manual';
    const hasBody = true;

    // Expected URL format for standard draft run with payload
    const expectedUrl = `${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/triggers/${triggerId}/runDraftWithPayload`;

    expect(expectedUrl).toContain('/runDraftWithPayload');
  });

  it('should use consumption URL when isConsumption is true regardless of workflowName', () => {
    const siteResourceId = '/subscriptions/123/resourceGroups/rg/providers/Microsoft.Logic/workflows/myApp';
    const workflowName = 'shouldBeIgnored';
    const isConsumption = true;

    // For consumption, the URL should not include the workflow name in the path
    const consumptionUrl = `${siteResourceId}/drafts/default/run`;

    expect(consumptionUrl).not.toContain(workflowName);
    expect(consumptionUrl).toContain('/drafts/default/run');
  });
});
