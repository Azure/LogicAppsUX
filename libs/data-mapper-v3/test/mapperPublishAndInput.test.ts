// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishContext } from '../src/protocol/publishProtocol';
import { MapperBottomPanel } from '../webview/src/components/MapperBottomPanel';
import { PublishDialog } from '../webview/src/components/PublishDialog';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    'matchMedia',
    vi.fn((media: string) => ({
      matches: false,
      media,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('publish destination defaults', () => {
  const projects = [
    { id: 'orders', name: 'Orders', description: 'Orders project', artifactsPath: 'Orders/Artifacts' },
    { id: 'invoices', name: 'Invoices', description: 'Invoices project', artifactsPath: 'Invoices/Artifacts' },
  ];

  function dialog(localProjects = projects) {
    const loadContext = vi.fn(
      async (): Promise<PublishContext> => ({
        mapName: 'OrderToInvoice.btm',
        projectName: 'Mapper',
        localProjects,
      })
    );
    return {
      open: true,
      onClose: vi.fn(),
      loadContext,
      loadAzureResources: vi.fn(async () => []),
      onPublish: vi.fn(async () => true),
    };
  }

  it.each([{ localProjects: projects.slice(0, 1) }, { localProjects: projects }])(
    'selects and publishes the first of $localProjects.length local projects',
    async ({ localProjects }) => {
      const props = dialog(localProjects);
      render(React.createElement(PublishDialog, props));
      await waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Local Workspace' }).checked).toBe(true));
      expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Logic Apps project' }).value).toBe('Orders');
      expect(props.loadAzureResources).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /^Publish/ }));
      await waitFor(() => expect(props.onPublish).toHaveBeenCalledExactlyOnceWith({ kind: 'local', id: 'orders' }));
    }
  );

  it('disables local publishing and loads Azure subscriptions when no workflow projects exist', async () => {
    const props = dialog([]);
    render(React.createElement(PublishDialog, props));
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Logic Apps Standard in Azure' }).checked).toBe(true));
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Local Workspace' }).disabled).toBe(true);
    expect(screen.getByText('No Logic Apps project is present in the workspace.')).toBeDefined();
    expect(props.loadAzureResources).toHaveBeenCalledExactlyOnceWith({
      level: 'subscriptions',
      subscriptionId: undefined,
      resourceGroup: undefined,
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Publish/ }).disabled).toBe(true);
  });

  it('lets users override the defaults and resets them when reopened', async () => {
    const props = dialog();
    const view = render(React.createElement(PublishDialog, props));
    const picker = await screen.findByRole('combobox', { name: 'Logic Apps project' });
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: /Invoices/ }));
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Logic Apps project' }).value).toBe('Invoices');
    fireEvent.click(screen.getByRole('radio', { name: 'Logic Apps Standard in Azure' }));
    await screen.findByRole('combobox', { name: 'Subscription' });
    view.rerender(React.createElement(PublishDialog, { ...props, open: false }));
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
    view.rerender(React.createElement(PublishDialog, props));
    // Fluent can leave a reopened dialog aria-hidden until the previous focus scope is disposed.
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Local Workspace', hidden: true }).checked).toBe(true));
    expect((await screen.findByRole<HTMLInputElement>('combobox', { name: 'Logic Apps project', hidden: true })).value).toBe('Orders');
  });
});

describe('empty input shortcuts', () => {
  let panel: MapperBottomPanel;
  const callbacks = {
    onUploadInput: vi.fn(),
    onGenerateInstance: vi.fn(),
    onRunTest: vi.fn(),
    onInputChange: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    panel = new MapperBottomPanel();
    panel.configure(true, 'instance', false, callbacks);
    await act(async () => document.body.append(panel));
  });

  afterEach(async () => {
    await act(async () => panel.remove());
  });

  it('runs the existing upload and generation callbacks without testing the map', () => {
    fireEvent.click(screen.getByRole('button', { name: 'upload an input file' }));
    fireEvent.click(screen.getByRole('button', { name: 'generate an instance' }));
    expect(callbacks.onUploadInput).toHaveBeenCalledOnce();
    expect(callbacks.onGenerateInstance).toHaveBeenCalledOnce();
    expect(callbacks.onRunTest).not.toHaveBeenCalled();
  });

  it('hides shortcuts for typed or loaded XML and restores them when cleared', async () => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Source XML' }), { target: { value: '<Order/>' } });
    expect(screen.queryByRole('button', { name: 'upload an input file' })).toBeNull();
    expect(panel.getInputXml()).toBe('<Order/>');
    expect(callbacks.onInputChange).toHaveBeenCalledWith('<Order/>');
    fireEvent.change(screen.getByRole('textbox', { name: 'Source XML' }), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'upload an input file' })).toBeDefined();
    await act(async () => panel.setInputXml('<Generated/>'));
    expect(screen.queryByRole('button', { name: 'upload an input file' })).toBeNull();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Source XML' }).value).toBe('<Generated/>');
  });

  it('disables shortcuts when no map is available', async () => {
    await act(async () => panel.configure(false, 'instance', false, callbacks));
    fireEvent.click(screen.getByRole('button', { name: 'upload an input file' }));
    fireEvent.click(screen.getByRole('button', { name: 'generate an instance' }));
    expect(callbacks.onUploadInput).not.toHaveBeenCalled();
    expect(callbacks.onGenerateInstance).not.toHaveBeenCalled();
  });
});
