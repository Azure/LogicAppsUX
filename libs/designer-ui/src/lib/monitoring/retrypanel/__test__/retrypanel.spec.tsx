import type { RetryPanelProps } from '../index';
import { RetryPanel } from '../index';
import { setIconOptions } from '@fluentui/react';
import React from 'react';
import renderer from 'react-test-renderer';
import ShallowRenderer from 'react-test-renderer/shallow';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';
import timezoneMock from 'timezone-mock';
describe('lib/monitoring/retrypanel', () => {
  let minimal: RetryPanelProps;

  beforeAll(async () => {
    setIconOptions({
      disableWarnings: true,
    });
    timezoneMock.register('Etc/GMT-4');
    await import('../../../colorizer/highlight');
  });

  afterAll(() => {
    timezoneMock.unregister();
  });

  beforeEach(() => {
    minimal = {
      retryHistories: [
        {
          clientRequestId: 'clientRequestId',
          code: 'code',
          startTime: '2022-02-08T19:52:00Z',
          endTime: '2022-02-10T19:52:00Z',
        },
      ],
    };
  });

  it('should render', async () => {
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<RetryPanel {...minimal} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render an end time and duration when available', async () => {
    const props = {
      ...minimal,
      retryHistories: [
        {
          ...minimal.retryHistories[0],
          endTime: '2022-02-08T20:10:00Z',
        },
      ],
    };

    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<RetryPanel {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render a service request ID when available', async () => {
    const props = {
      ...minimal,
      retryHistories: [
        {
          ...minimal.retryHistories[0],
          serviceRequestId: 'serviceRequestId',
        },
      ],
    };

    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<RetryPanel {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render an error when available', async () => {
    const props: RetryPanelProps = {
      ...minimal,
      retryHistories: [
        {
          ...minimal.retryHistories[0],
          error: {
            error: {
              code: 'errorCode',
              message: 'errorMessage',
            },
          },
        },
      ],
    };

    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<RetryPanel {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  describe('visible', () => {
    let renderer: ShallowRenderer.ShallowRenderer;

    beforeEach(() => {
      renderer = ShallowRenderer.createRenderer();
    });

    afterEach(() => {
      renderer.unmount();
    });

    it('should not render when not visible', () => {
      renderer.render(<RetryPanel {...minimal} visible={false} />);
      expect(renderer.getRenderOutput()).toBeNull();
    });
  });
});
