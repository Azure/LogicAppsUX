import renderer from 'react-test-renderer';
import type { ValueProps } from '../types';
import { XmlValue } from '../xml';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';
import React from 'react';
describe('ui/monitoring/values/xml', () => {
  let props: ValueProps;

  beforeAll(async () => {
    await import('../../../colorizer/highlight');
  });

  beforeEach(() => {
    props = {
      displayName: 'XML',
      value: {
        '$content-type': 'application/xml',
        $content: 'PHhtbD48L3htbD4=',
      },
    };
  });

  it('should render XML', async () => {
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<XmlValue {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render XML without the UTF-8 byte order mark (BOM)', async () => {
    props.value = {
      '$content-type': 'application/xml',
      $content: '77u/PHhtbD48L3htbD4=', // <xml></xml> with a prepended UTF-8 BOM
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<XmlValue {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render a zero-width space if value is empty', async () => {
    props.value = {
      '$content-type': 'application/xml',
      $content: '',
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<XmlValue {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should render XML with encoded UTF-8 Chinese correctly', async () => {
    props.value = {
      '$content-type': 'application/xml',
      $content:
        '77u/PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0idXRmLTgiPz48cm9vdD48bmFtZSB1c2VybmFtZT0iSlMx55So5oi35ZCNIj7kvaDlpb0gSm9objwvbmFtZT48bmFtZSB1c2VybmFtZT0iTUkx55So5oi35ZCNIj7kuK3mlofmtYvor5U8L25hbWU+PC9yb290Pg==',
    };
    let component!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      component = renderer.create(<XmlValue {...props} />);
    });
    expect(component.toJSON()).toMatchSnapshot();
  });

  it('should not render when not visible', () => {
    const tree = renderer.create(<XmlValue {...props} visible={false} />).toJSON();
    expect(tree).toMatchSnapshot();
  });
});
