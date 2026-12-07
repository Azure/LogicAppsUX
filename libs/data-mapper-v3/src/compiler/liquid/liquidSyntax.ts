const liquidDelimiters = ['{{', '}}', '{%', '%}'];

/** Returns a Liquid expression which constructs an arbitrary literal string. */
export function liquidString(value: string): string {
  const containsDelimiter = liquidDelimiters.some((delimiter) => value.includes(delimiter));
  if (!containsDelimiter && !value.includes("'")) {
    return `'${value}'`;
  }
  if (!containsDelimiter && !value.includes('"')) {
    return `"${value}"`;
  }
  return `''${Array.from(value)
    .map((character) => ` | Append: ${character === "'" ? `"${character}"` : `'${character}'`}`)
    .join('')}`;
}

export function assignLiteral(variable: string, value: string): string {
  if (!value.includes('\n') && !value.includes('\r')) {
    return tag(`assign ${variable} = ${liquidString(value)}`);
  }
  const text = value
    .split(/({%)/g)
    .map((part) => {
      if (part === '{%') {
        return output("'{'") + output("'%'");
      }
      return part ? tag('raw') + part + tag('endraw') : '';
    })
    .join('');
  return tag(`capture ${variable}`) + text + tag('endcapture');
}

/**
 * DotLiquid 2.0.361 has no JSON filter. Its Replace filter takes a regular
 * expression, so escape backslashes before quotes and control characters.
 */
export function jsonEscapedExpression(expression: string): string {
  const slash = '\\';
  let result = `${expression} | Replace: '${slash}${slash}', '${slash}${slash}'`;
  result += ` | Replace: '"', '${slash}"'`;
  for (let code = 0; code < 32; code++) {
    const hex = code.toString(16).padStart(2, '0');
    result += ` | Replace: '${slash}x${hex}', '${slash}u00${hex}'`;
  }
  return result;
}

export function tag(markup: string): string {
  return `{% ${markup} %}`;
}

export function output(expression: string): string {
  return `{{ ${expression} }}`;
}
