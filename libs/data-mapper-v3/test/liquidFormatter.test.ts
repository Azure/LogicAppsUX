import { describe, expect, test } from 'vitest';
import { formatLiquidJson } from '../src/compiler/liquid/liquidFormatter';

describe('formatLiquidJson', () => {
  test('pretty-prints JSON structure without changing Liquid expressions', () => {
    const template =
      `{% assign dm_1 = 'firstName' %}{% assign dm_2 = 'lastName' %}` +
      `{"firstName":"{{ content.firstName }}","profile":{"active":true},"items":[1,2]}`;

    expect(formatLiquidJson(template)).toBe(
      `{% assign dm_1 = 'firstName' %}\n` +
        `{% assign dm_2 = 'lastName' %}\n` +
        `{
  "firstName": "{{ content.firstName }}",
  "profile": {
    "active": true
  },
  "items": [
    1,
    2
  ]
}`
    );
  });

  test('does not reformat captured Liquid text', () => {
    const capture = '{% capture dm_1 %}{% raw %}{{literal}}{% endraw %}{% endcapture %}';
    const template = `${capture}{"key":"{{ dm_1 }}"}`;

    expect(formatLiquidJson(template)).toBe(`${capture}\n{\n  "key": "{{ dm_1 }}"\n}`);
  });
});
