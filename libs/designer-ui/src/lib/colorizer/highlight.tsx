import { type Language, Highlight, themes } from 'prism-react-renderer';
import type React from 'react';
import { useMemo } from 'react';

export interface ColorizerHighlightProps {
  code: string;
  language: Language;
  isInverted: boolean;
  elementRef: React.MutableRefObject<HTMLPreElement | null>;
}

export const ColorizerHighlight: React.FC<ColorizerHighlightProps> = ({ code, language, isInverted, elementRef }) => {
  const theme = useMemo(() => (isInverted ? themes.vsDark : themes.vsLight), [isInverted]);

  return (
    <Highlight code={code} language={language} theme={theme}>
      {({ className, style, tokens, getLineProps, getTokenProps }) => (
        <pre ref={elementRef} className={className} style={style}>
          {tokens.map((line, i) => (
            <div key={i} {...getLineProps({ line })}>
              {line.map((token, key) => (
                <span key={key} {...getTokenProps({ token })} />
              ))}
            </div>
          ))}
        </pre>
      )}
    </Highlight>
  );
};
