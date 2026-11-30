import { makeStyles, mergeClasses, shorthands, tokens } from '@fluentui/react-components';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';

const KEYBOARD_RESIZE_STEP = 20;
const KEYBOARD_RESIZE_LARGE_STEP = 100;
// The resizer sits on the panel's left edge, so moving it left widens the panel.
const KEYBOARD_RESIZE_DIRECTION = new Map([
  ['ArrowLeft', 1],
  ['ArrowRight', -1],
]);

const useStyles = makeStyles({
  resizer: {
    ...shorthands.borderLeft('1px', 'solid', tokens.colorNeutralBackground5),

    width: '8px',
    position: 'absolute',
    top: 0,
    left: 0,
    bottom: 0,
    cursor: 'col-resize',
    resize: 'horizontal',

    ':hover': {
      borderLeftWidth: '4px',
    },

    ':focus-visible': {
      borderLeftWidth: '4px',
      borderLeftColor: tokens.colorStrokeFocus2,
      outlineStyle: 'none',
    },
  },

  resizerActive: {
    borderLeftWidth: '4px',
    borderLeftColor: tokens.colorNeutralBackground5Pressed,
  },
});

interface PanelResizerProps {
  minWidth?: number;
  updatePanelWidth: (width: string) => void;
  panelRef?: React.RefObject<HTMLDivElement>;
}

export const PanelResizer = (props: PanelResizerProps): JSX.Element => {
  const { minWidth = 400, updatePanelWidth, panelRef } = props;
  const styles = useStyles();
  const intl = useIntl();
  const resizerRef = useRef<HTMLDivElement>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [currentWidth, setCurrentWidth] = useState<number>();
  const startResizing = useCallback(() => setIsResizing(true), []);
  const stopResizing = useCallback(() => setIsResizing(false), []);
  const animationFrame = useRef<number>(0);

  const resize = useCallback(
    (e: MouseEvent) => {
      if (!isResizing) {
        return;
      }
      e.preventDefault();
      const { clientX } = e;

      if (panelRef?.current) {
        const panelRefRect = panelRef.current.getBoundingClientRect();
        // Calculate width as the distance from the mouse to the container's right edge
        const newWidth = Math.max(panelRefRect.right - clientX, minWidth);
        setCurrentWidth(Math.round(newWidth));
        updatePanelWidth(`${newWidth}px`);
      } else {
        animationFrame.current = requestAnimationFrame(() => {
          const newWidth = Math.max(window.innerWidth - clientX, minWidth);
          setCurrentWidth(Math.round(newWidth));
          updatePanelWidth(`${newWidth.toString()}px`);
        });
      }
    },
    [isResizing, minWidth, panelRef, updatePanelWidth]
  );

  useEffect(() => {
    window.addEventListener('mousemove', resize);
    window.addEventListener('mouseup', stopResizing);

    return () => {
      cancelAnimationFrame(animationFrame.current);
      window.removeEventListener('mousemove', resize);
      window.removeEventListener('mouseup', stopResizing);
    };
  }, [resize, stopResizing]);
  const getPanelWidth = useCallback(
    () => Math.max(Math.round((panelRef?.current ?? resizerRef.current?.parentElement)?.getBoundingClientRect().width ?? 0), minWidth),
    [panelRef, minWidth]
  );

  useEffect(() => {
    setCurrentWidth(getPanelWidth());
  }, [getPanelWidth]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const direction = KEYBOARD_RESIZE_DIRECTION.get(e.key);
      if (!direction) {
        return;
      }
      e.preventDefault();
      const step = e.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
      const newWidth = Math.min(Math.max(getPanelWidth() + direction * step, minWidth), window.innerWidth);
      setCurrentWidth(newWidth);
      updatePanelWidth(`${newWidth}px`);
    },
    [getPanelWidth, minWidth, updatePanelWidth]
  );

  const resizeLabel = intl.formatMessage({
    defaultMessage: 'Resize panel',
    id: 'dl6Xzr',
    description: 'Accessible label for the handle that resizes the side panel',
  });

  return (
    <div
      ref={resizerRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={resizeLabel}
      aria-valuemin={minWidth}
      aria-valuemax={Math.max(window.innerWidth, minWidth)}
      aria-valuenow={currentWidth ?? minWidth}
      tabIndex={0}
      className={mergeClasses(styles.resizer, isResizing && styles.resizerActive)}
      onFocus={() => setCurrentWidth(getPanelWidth())}
      onKeyDown={handleKeyDown}
      onMouseDown={(e: React.MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        startResizing();
      }}
    />
  );
};
