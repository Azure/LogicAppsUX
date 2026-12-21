import { RenderedWorkflowHeader } from '../RenderedWorkflowHeader';
import { designerSlice, initializeDesigner } from '../../../state/DesignerSlice';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { describe, expect, it } from 'vitest';

describe('RenderedWorkflowHeader', () => {
  it('shows the selected workflow, provider, read-only badge, and build status', () => {
    const store = configureStore({
      reducer: {
        designer: designerSlice.reducer,
      },
    });
    store.dispatch(
      initializeDesigner({
        panelMetadata: {
          workflowName: 'orders',
          standardApp: { name: 'orders', kind: 'Stateful', definition: { triggers: {}, actions: {} } },
          renderedWorkflows: [
            { name: 'orders', kind: 'Stateful', definition: { triggers: {}, actions: {} } },
            { name: 'shipping', kind: 'Stateless', definition: { triggers: {}, actions: {} } },
          ],
          renderedWorkflowSource: {
            providerTypeName: 'Contoso.OrderWorkflowProvider',
            sourceFilePath: 'D:\\workspace\\OrderWorkflowProvider.cs',
            sourceIsNewerThanBuild: false,
          },
        },
        connectionData: {},
        baseUrl: 'http://localhost:8000',
        workflowRuntimeBaseUrl: '',
        apiVersion: '2019-10-01',
        apiHubServiceDetails: {},
        readOnly: true,
        isLocal: true,
        isMonitoringView: false,
        runId: '',
        oauthRedirectUrl: '',
        hostVersion: '1.0.0',
      })
    );

    render(
      <IntlProvider locale="en">
        <Provider store={store}>
          <RenderedWorkflowHeader />
        </Provider>
      </IntlProvider>
    );

    expect(screen.getByText('orders')).toBeInTheDocument();
    expect(screen.getByText('OrderWorkflowProvider')).toBeInTheDocument();
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(screen.getByText('Generated from the last successful build. Edit the source to make changes.')).toBeInTheDocument();
  });
});
