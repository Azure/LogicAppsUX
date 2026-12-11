import { Handle, Position } from '@xyflow/react';
import { useReadOnly } from '../../../../core/state/designerOptions/designerOptionsSelectors';
import { containedHandleStyle, useHandleStyles } from './handles.styles';
import { mergeClasses } from '@fluentui/react-components';
import { NodeHandle } from '@microsoft/designer-ui-v2';
import { useHandlePresentation } from './useHandlePresentation';

export const EdgeDrawSourceHandle = ({
  highlighted,
  contained = false,
  axis = 'vertical',
  readOnly: readOnlyOverride,
}: {
  highlighted?: boolean;
  contained?: boolean;
  axis?: 'vertical' | 'horizontal';
  readOnly?: boolean;
}) => {
  const styles = useHandleStyles();
  const storeReadOnly = useReadOnly();
  const readOnly = readOnlyOverride ?? storeReadOnly;
  const shared = useHandlePresentation();
  const horizontal = axis === 'horizontal';

  return (
    <Handle
      className={
        shared
          ? mergeClasses(
              styles.nodeHandle,
              styles.sharedPort,
              !contained && (horizontal ? styles.sharedSourceHorizontal : styles.sharedSource),
              !contained && !readOnly && styles.sharedSourceInteractive,
              !contained && highlighted && styles.sharedSourceHighlighted
            )
          : mergeClasses(
              styles.nodeHandle,
              horizontal ? styles.right : styles.bottom,
              styles.edgeDrawStart,
              highlighted && styles.edgeDrawStartHighlighted
            )
      }
      type="source"
      position={horizontal ? Position.Right : Position.Bottom}
      isConnectable={!readOnly}
      isConnectableStart={!readOnly}
      isConnectableEnd={false}
      data-port-contained={(shared && contained) || undefined}
      data-port-interactive={(shared && !contained && !readOnly) || undefined}
      style={
        shared
          ? { ...(contained ? containedHandleStyle : {}), ...(readOnly ? { visibility: 'hidden' } : {}) }
          : readOnly
            ? {
                visibility: 'hidden',
                transform: horizontal ? 'translate(0, -50%)' : 'translate(-50%, 0)',
              }
            : {}
      }
    >
      {shared && !contained ? <NodeHandle className={styles.dot} /> : null}
    </Handle>
  );
};
