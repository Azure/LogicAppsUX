import type React from 'react';
import { lazy, Suspense, useCallback, useRef } from 'react';
import { useTheme } from '@fluentui/react';
import type { UTCDateTimeProps } from '../monitoring/values/types';
import type { Language } from 'prism-react-renderer';
import { useIntl } from 'react-intl';
import { CalendarClockFilled, CalendarClockRegular, CopyFilled, CopyRegular, bundleIcon } from '@fluentui/react-icons';
import { Button, mergeClasses, Tooltip } from '@fluentui/react-components';

const LazyColorizerHighlight = lazy(() => import('./highlight').then((module) => ({ default: module.ColorizerHighlight })));

const ClockIcon = bundleIcon(CalendarClockFilled, CalendarClockRegular);
const CopyIcon = bundleIcon(CopyFilled, CopyRegular);

export interface ColorizerProps {
  ariaLabel: string;
  code: string;
  language?: Language;
  // only used when format is 'date-time'
  utcProps?: UTCDateTimeProps;
}

export const Colorizer: React.FC<ColorizerProps> = ({ ariaLabel, code, utcProps, language = 'json' }) => {
  const { isInverted } = useTheme();
  const elementRef = useRef<HTMLPreElement | null>(null);
  const copyText = useCallback(() => {
    const fallbackCopy = () => {
      if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        try {
          textarea.select();
          document.execCommand('copy');
        } catch {
          // Ignore copy failure in non-interactive environments
        } finally {
          document.body.removeChild(textarea);
        }
      }
    };

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        Promise.resolve(navigator.clipboard.writeText(code)).catch(fallbackCopy);
        return;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    fallbackCopy();
  }, [code]);
  const intl = useIntl();

  const toggleLocalLabel = intl.formatMessage(
    {
      defaultMessage: `Switch ''{label}'' to the local time`,
      id: 'tooc6v',
      description: 'label for switching time format to local time',
    },
    {
      label: ariaLabel,
    }
  );
  const toggleUTCLabel = intl.formatMessage(
    {
      defaultMessage: `Switch ''{label}'' to the UTC time format`,
      id: 'vO/I7P',
      description: 'label for switching time format to UTC',
    },
    {
      label: ariaLabel,
    }
  );
  const copyAria = intl.formatMessage(
    {
      defaultMessage: `Copy the value of ''{label}'' to the clipboard`,
      id: 'lA/sHA',
      description: 'Accessibility label for a button to copy all text in a value box',
    },
    {
      label: ariaLabel,
    }
  );

  return (
    <div
      aria-label={ariaLabel}
      aria-readonly={'true'}
      className={mergeClasses('msla-colorizer-wrapper', utcProps && 'date-time')}
      role="textbox"
      tabIndex={0}
    >
      <div className="buttons">
        {utcProps ? (
          <Tooltip content={utcProps?.showUTC ? toggleLocalLabel : toggleUTCLabel} relationship="label">
            <Button
              aria-label={utcProps?.showUTC ? toggleLocalLabel : toggleUTCLabel}
              icon={<ClockIcon />}
              appearance={'subtle'}
              onClick={() => utcProps?.toggleUTC((prevState) => !prevState)}
            />
          </Tooltip>
        ) : null}
        <Tooltip content={copyAria} relationship="label">
          <Button aria-label={copyAria} icon={<CopyIcon />} appearance={'subtle'} onClick={copyText} />
        </Tooltip>
      </div>
      <Suspense fallback={<pre ref={elementRef}>{code}</pre>}>
        <LazyColorizerHighlight code={code} language={language} isInverted={isInverted} elementRef={elementRef} />
      </Suspense>
    </div>
  );
};

export type { Language };
