import renderer from 'react-test-renderer';
import { RawValue } from '../raw';
import type { ValueProps } from '../types';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';
import React from 'react';
describe('ui/monitoring/values/_raw', () => {
  let props: ValueProps;

  beforeAll(async () => {
    await import('../../../colorizer/highlight');
  });

  beforeEach(() => {
    props = {
      displayName: 'display-name',
      value: 'value',
    };
  });

  it('should render', async () => {
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<RawValue {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should rendered a zero-width space if value is empty', async () => {
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<RawValue {...props} value="" />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should not render when not visible', () => {
    const tree = renderer.create(<RawValue {...props} visible={false} />).toJSON();
    expect(tree).toMatchSnapshot();
  });
});
