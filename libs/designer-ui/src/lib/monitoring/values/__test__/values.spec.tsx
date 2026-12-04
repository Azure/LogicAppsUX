/**
 * @vitest-environment jsdom
 *
 * The HTML value case sanitizes with DOMPurify, which is incompatible with happy-dom
 * (sanitize() strips the outermost element). jsdom matches production browser behavior.
 * See the same note in src/lib/html/plugins/toolbar/helper/__test__/util.spec.ts.
 */
import renderer from 'react-test-renderer';
import ShallowRenderer from 'react-test-renderer/shallow';
import { DateTimeValue } from '../datetime';
import { Value } from '../index';
import type { ValueProps } from '../types';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';
import React from 'react';

describe('ui/monitoring/values/value', () => {
  beforeAll(async () => {
    await import('../../../colorizer/highlight');
  });

  it('should render a body link value', () => {
    const props: ValueProps = {
      displayName: 'displayName',
      value: {
        contentHash: {
          algorithm: 'algorithm',
          value: 'value',
        },
        contentSize: 425,
        contentVersion: 'contentVersion',
        uri: 'uri',
      },
    };
    const tree = renderer.create(<Value {...props} />).toJSON();
    expect(tree).toMatchSnapshot();
  });

  describe('date-time', () => {
    let shallowRenderer: ShallowRenderer.ShallowRenderer;

    beforeEach(() => {
      shallowRenderer = ShallowRenderer.createRenderer();
    });

    afterEach(() => {
      shallowRenderer.unmount();
    });

    it('should render a date-time value', () => {
      const props: ValueProps = {
        displayName: 'date/time',
        format: 'date-time',
        value: new Date(2017, 8, 1, 0, 0, 0, 0).toISOString(),
      };
      shallowRenderer.render(<Value {...props} />);

      const value = shallowRenderer.getRenderOutput();
      expect(value.type).toEqual(DateTimeValue);
      expect(value.props).toEqual(props);
    });
  });

  it('should render a decimal value', async () => {
    const props: ValueProps = {
      displayName: 'display-name',
      format: 'decimal',
      value: '-123.45',
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<Value {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render a HTML value', () => {
    const props: ValueProps = {
      displayName: 'date/time',
      format: 'html',
      value: '<table><tbody><tr><td>1</td></tr></tbody></table>',
    };
    const tree = renderer.create(<Value {...props} />).toJSON();
    expect(tree).toMatchSnapshot();
  });

  it('should render a key-value pairs details list', () => {
    const props: ValueProps = {
      displayName: 'Headers',
      format: 'key-value-pairs',
      value: {
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Origin': '*',
        'Referrer-Policy': 'no-referred-when-downgrade',
      },
    };
    const tree = renderer.create(<Value {...props} />).toJSON();
    expect(tree).toMatchSnapshot();
  });

  it('should render a number value', async () => {
    const props: ValueProps = {
      displayName: 'display-name',
      value: -123.45,
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<Value {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render a raw value', async () => {
    const props: ValueProps = {
      displayName: 'raw',
      value: 'Hello World',
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<Value {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render an XML value', async () => {
    const props: ValueProps = {
      displayName: 'XML',
      value: {
        '$content-type': 'application/xml',
        $content: 'PHhtbD48L3htbD4=',
      },
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<Value {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should not render when not visible', () => {
    const props: ValueProps = {
      displayName: 'raw',
      value: 'Hello World',
      visible: false,
    };
    const tree = renderer.create(<Value {...props} />).toJSON();
    expect(tree).toMatchSnapshot();
  });
});
