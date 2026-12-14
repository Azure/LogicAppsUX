import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { ChannelsTab } from '../index';
import { advanceGraphLoadGeneration } from '../../../../../../core/parsers/graphLoadGeneration';
import { initializeNodeOperationInputsData } from '../../../../../../core/state/operation/operationMetadataSlice';
import { setIsWorkflowParametersDirty } from '../../../../../../core/state/workflowparameters/workflowparametersSlice';

const { getAllNodeDataMock } = vi.hoisted(() => ({
  getAllNodeDataMock: vi.fn(),
}));

vi.mock('../../../../../../core/configuretemplate/utils/helper', () => ({
  getAllNodeData: (...args: unknown[]) => getAllNodeDataMock(...args),
}));

vi.mock('../../../../../../core/templates/utils/parametershelper', () => ({
  initializeOperationDetails: vi.fn((id: string) => Promise.resolve({ id })),
}));

vi.mock('../../../../../../core/state/designerOptions/designerOptionsSelectors', () => ({
  useReadOnly: () => false,
  useSupportedChannels: () => [
    {
      input: { type: 'agentInput', default: {} },
      output: { type: 'agentOutput', default: {} },
    },
  ],
}));

const createMockStore = (initialState: {
  readOnly?: boolean;
  isCompareView?: boolean;
}) => {
  const dispatched: Array<{ type: string }> = [];
  const stateRef = {
    designerOptions: { readOnly: initialState.readOnly ?? false },
    compare: { isCompareView: initialState.isCompareView ?? false },
    operations: { inputParameters: {} },
  };
  const store = configureStore({
    reducer: (state = stateRef, action: { type: string }) => {
      if (action.type === 'test/setCompareView') {
        return { ...state, compare: { isCompareView: true } };
      }
      if (!action.type.startsWith('@@')) {
        dispatched.push(action);
      }
      return state;
    },
  });
  return { store, dispatched };
};

const makeResolvedOps = () => [
  { id: 'input', nodeInputs: { parameterGroups: {} } },
  { id: 'output', nodeInputs: { parameterGroups: {} } },
];

describe('ChannelsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('aborts channel dispatches when Compare mode activates during async metadata load', async () => {
    let resolveLoad!: (value: unknown) => void;
    getAllNodeDataMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        })
    );

    const { store, dispatched } = createMockStore({ isCompareView: false });
    const { getByDisplayValue } = render(
      <Provider store={store}>
        <IntlProvider locale="en">
          <ChannelsTab nodeId="Agent_1" />
        </IntlProvider>
      </Provider>
    );

    fireEvent.click(getByDisplayValue('input-ouput'));
    expect(getAllNodeDataMock).toHaveBeenCalledTimes(1);

    store.dispatch({ type: 'test/setCompareView' });
    resolveLoad(makeResolvedOps());

    await waitFor(() => {
      expect((getByDisplayValue('input-ouput') as HTMLInputElement).disabled).toBe(false);
    });

    expect(dispatched.some((a) => a.type === initializeNodeOperationInputsData.type)).toBe(false);
    expect(dispatched.some((a) => a.type === setIsWorkflowParametersDirty.type)).toBe(false);
  });

  it('aborts channel dispatches when graph load generation advances during async metadata load', async () => {
    let resolveLoad!: (value: unknown) => void;
    getAllNodeDataMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        })
    );

    const { store, dispatched } = createMockStore({ isCompareView: false });
    const { getByDisplayValue } = render(
      <Provider store={store}>
        <IntlProvider locale="en">
          <ChannelsTab nodeId="Agent_1" />
        </IntlProvider>
      </Provider>
    );

    fireEvent.click(getByDisplayValue('input-ouput'));
    advanceGraphLoadGeneration();
    resolveLoad(makeResolvedOps());

    await waitFor(() => {
      expect((getByDisplayValue('input-ouput') as HTMLInputElement).disabled).toBe(false);
    });

    expect(dispatched.some((a) => a.type === initializeNodeOperationInputsData.type)).toBe(false);
    expect(dispatched.some((a) => a.type === setIsWorkflowParametersDirty.type)).toBe(false);
  });

  it('dispatches channel updates normally when editable and generation is unchanged', async () => {
    getAllNodeDataMock.mockResolvedValue(makeResolvedOps());

    const { store, dispatched } = createMockStore({ isCompareView: false });
    const { getByDisplayValue } = render(
      <Provider store={store}>
        <IntlProvider locale="en">
          <ChannelsTab nodeId="Agent_1" />
        </IntlProvider>
      </Provider>
    );

    fireEvent.click(getByDisplayValue('input-ouput'));

    await waitFor(() => {
      expect(dispatched.some((a) => a.type === initializeNodeOperationInputsData.type)).toBe(true);
      expect(dispatched.some((a) => a.type === setIsWorkflowParametersDirty.type)).toBe(true);
    });
  });
});
