import { TrafficLightDot } from '../card/images/dynamicsvgs/trafficlightsvgs';
import type { EventHandler } from '../eventhandler';
import { WorkflowparameterField } from './workflowparametersField';
import { useWorkflowParameterStyles } from './styles';
import { Badge, Button, mergeClasses, Tooltip } from '@fluentui/react-components';
import {
  AddFilled,
  bundleIcon,
  ChevronRight24Regular,
  ChevronRight24Filled,
  ChevronDown24Regular,
  ChevronDown24Filled,
  Delete24Filled,
  Delete24Regular,
  EditFilled,
  SubtractFilled,
} from '@fluentui/react-icons';
import { RUN_AFTER_COLORS } from '@microsoft/logic-apps-shared';
import { useState } from 'react';
import { useIntl } from 'react-intl';

const ExpandIcon = bundleIcon(ChevronRight24Filled, ChevronRight24Regular);
const CollapseIcon = bundleIcon(ChevronDown24Filled, ChevronDown24Regular);
const DeleteIcon = bundleIcon(Delete24Filled, Delete24Regular);

export type WorkflowParameterCompareStatus = 'added' | 'modified' | 'removed' | 'unchanged';

export interface WorkflowParameterCompareInfo {
  status: WorkflowParameterCompareStatus;
  before?: {
    type?: string;
    value?: string;
    defaultValue?: string;
    description?: string;
  };
}

export interface WorkflowParameterUpdateEvent {
  id: string;
  newDefinition: WorkflowParameterDefinition;
  useLegacy?: boolean;
}

export interface WorkflowParameterDeleteEvent {
  id: string;
}

export type WorkflowParameterUpdateHandler = EventHandler<WorkflowParameterUpdateEvent>;
export type WorkflowParameterDeleteHandler = EventHandler<WorkflowParameterDeleteEvent>;
export type RegisterLanguageHandler = () => void;

export interface WorkflowParameterDefinition {
  value?: string;
  id: string;
  isEditable?: boolean;
  name?: string;
  type: string;
  defaultValue?: string;
  required?: boolean;
  description?: string;
  compareDiff?: WorkflowParameterCompareInfo;
}

export interface WorkflowParameterProps {
  definition: WorkflowParameterDefinition;
  isReadOnly?: boolean;
  useLegacy?: boolean;
  validationErrors?: Record<string, string | undefined>;
  isInverted?: boolean;
  onChange?: WorkflowParameterUpdateHandler;
  onDelete?: WorkflowParameterDeleteHandler;
  onRegisterLanguageProvider?: RegisterLanguageHandler;
  disableDelete?: boolean;
  isNewlyAdded?: boolean;
}

export function WorkflowParameter({
  definition,
  isReadOnly,
  useLegacy,
  isInverted,
  disableDelete,
  isNewlyAdded,
  ...props
}: WorkflowParameterProps): JSX.Element {
  const compareStatus = definition.compareDiff?.status;
  const isCompareChanged = compareStatus !== undefined && compareStatus !== 'unchanged';
  const [expanded, setExpanded] = useState(Boolean(isNewlyAdded || definition.isEditable || isCompareChanged));
  const [name, setName] = useState(definition.name);
  const styles = useWorkflowParameterStyles();

  const intl = useIntl();
  const themeName = isInverted ? 'dark' : 'light';

  const handleToggleExpand = (): void => {
    setExpanded(!expanded);
  };

  const headingTitle = intl.formatMessage({
    defaultMessage: 'New parameter',
    id: 'ss5JPH',
    description: 'Heading Title for a Parameter Without Name',
  });

  const deleteButtonTitle = intl.formatMessage({
    defaultMessage: 'Delete parameter',
    id: 'qsL/fE',
    description: 'Delete Button Tooltip Text',
  });

  const deleteButtonDisabledTitle = intl.formatMessage({
    defaultMessage: 'Cannot delete the last parameter',
    id: 'tEqgJQ',
    description: 'Delete button disabled tooltip text',
  });

  const compareStatusBadge = (() => {
    if (!isCompareChanged) {
      return null;
    }
    if (compareStatus === 'added') {
      const label = intl.formatMessage({
        defaultMessage: 'Added',
        id: 'pq5qXf',
        description: 'Badge label for an added workflow parameter in compare view',
      });
      return (
        <Badge
          appearance="tint"
          color="success"
          size="large"
          icon={<AddFilled fontSize={13} />}
          data-testid={`workflow-parameter-compare-badge-${definition.id}`}
          data-compare-status="added"
        >
          {label}
        </Badge>
      );
    }
    if (compareStatus === 'modified') {
      const label = intl.formatMessage({
        defaultMessage: 'Modified',
        id: 'AMPSSD',
        description: 'Badge label for a modified workflow parameter in compare view',
      });
      return (
        <Badge
          appearance="tint"
          color="brand"
          size="large"
          icon={<EditFilled fontSize={13} />}
          data-testid={`workflow-parameter-compare-badge-${definition.id}`}
          data-compare-status="modified"
        >
          {label}
        </Badge>
      );
    }
    const label = intl.formatMessage({
      defaultMessage: 'Removed',
      id: 'LcTRwR',
      description: 'Badge label for a removed workflow parameter in compare view',
    });
    return (
      <Badge
        appearance="tint"
        color="danger"
        size="large"
        icon={<SubtractFilled fontSize={13} />}
        data-testid={`workflow-parameter-compare-badge-${definition.id}`}
        data-compare-status="removed"
      >
        {label}
      </Badge>
    );
  })();

  // Get the display name for the parameter type
  const getTypeDisplayName = (type: string): string => {
    switch (type?.toLowerCase()) {
      case 'string':
        return 'String';
      case 'int':
      case 'integer':
        return 'Integer';
      case 'bool':
      case 'boolean':
        return 'Boolean';
      case 'array':
        return 'Array';
      case 'object':
        return 'Object';
      case 'float':
      case 'number':
        return 'Float';
      default:
        return type || '';
    }
  };

  const typeDisplayName = getTypeDisplayName(definition.type);

  const handleDelete = () => {
    if (props.onDelete) {
      props.onDelete({ id: definition.id });
    }
  };

  return (
    <div
      className={compareStatus === 'unchanged' ? mergeClasses(styles.container, styles.compareUnchanged) : styles.container}
      {...(compareStatus ? { 'data-compare-status': compareStatus } : {})}
    >
      <div className={styles.heading}>
        <Button
          id={definition.id}
          data-automation-id={`${definition.name || definition.id}-parameter-heading-button`}
          data-testid={`${definition.name || definition.id}-parameter-heading-button`}
          appearance="subtle"
          className={styles.headingButton}
          onClick={handleToggleExpand}
          icon={expanded ? <CollapseIcon /> : <ExpandIcon />}
          aria-expanded={expanded}
          style={{ justifyContent: 'flex-start', width: '90%' }}
        >
          {name ? name : headingTitle}
          {Object.values(props.validationErrors ?? {}).filter((x) => !!x).length > 0 ? (
            <span className={styles.errorDot}>
              <TrafficLightDot fill={RUN_AFTER_COLORS[themeName]['FAILED']} />
            </span>
          ) : null}
        </Button>
        {compareStatusBadge ? <div className={styles.compareBadge}>{compareStatusBadge}</div> : null}
        {!isReadOnly && (
          <>
            {typeDisplayName && (
              <div
                className={styles.typeBadge}
                data-testid="parameter-type-badge"
                aria-label={`Parameter type: ${typeDisplayName}`}
                role="status"
              >
                <Badge appearance="filled" size="medium" color="brand">
                  {typeDisplayName}
                </Badge>
              </div>
            )}
            <div className={styles.editOrDeleteButton}>
              <Tooltip relationship="label" content={disableDelete ? deleteButtonDisabledTitle : deleteButtonTitle}>
                <Button
                  appearance="subtle"
                  aria-label={deleteButtonTitle}
                  onClick={handleDelete}
                  icon={<DeleteIcon />}
                  disabled={disableDelete || isReadOnly}
                  style={{ color: 'var(--colorBrandForeground1)' }}
                />
              </Tooltip>
            </div>
          </>
        )}
      </div>
      {expanded ? (
        <div className={styles.content}>
          <WorkflowparameterField
            name={name}
            definition={definition}
            validationErrors={props.validationErrors}
            setName={setName}
            onChange={props.onChange}
            isEditable={true}
            isReadOnly={isReadOnly}
            useLegacy={useLegacy}
          />
        </div>
      ) : null}
    </div>
  );
}
