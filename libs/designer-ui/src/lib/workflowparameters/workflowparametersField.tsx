import Constants from '../constants';
import type {
  WorkflowParameterCompareField,
  WorkflowParameterCompareLabels,
  WorkflowParameterDefinition,
  WorkflowParameterUpdateHandler,
} from './workflowparameter';
import { useWorkflowParameterStyles } from './styles';
import { equals, getRecordEntry } from '@microsoft/logic-apps-shared';
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import type { IntlShape } from 'react-intl';
import { useIntl } from 'react-intl';
import { Badge, Button, Text, Input, Dropdown, Option, Textarea } from '@fluentui/react-components';
import type { DropdownProps, InputProps, TextareaProps } from '@fluentui/react-components';
import { ArrowUndo16Regular, EditFilled } from '@fluentui/react-icons';
import { SmallText } from '../text';
import { Label } from '../label';

const textStyles: CSSProperties = {
  color: '#FF8C00', // Orange color for warnings
  fontWeight: 600,
};

const NAME_KEY = 'name';
const TYPE_KEY = 'type';
const DESCRIPTION_KEY = 'description';
const VALUE_KEY = 'value';
const DEFAULT_VALUE_KEY = 'defaultValue';

export interface ParameterFieldDetails {
  name: string;
  value: string;
  defaultValue?: string;
  type: string;
  description?: string;
}

export interface WorkflowparameterFieldProps {
  name?: string;
  definition: WorkflowParameterDefinition;
  validationErrors?: Record<string, string | undefined>;
  setName: (value: string | undefined | ((prevVar: string | undefined) => string)) => void;
  onChange?: WorkflowParameterUpdateHandler;
  onRevertField?: (field: WorkflowParameterCompareField) => void;
  useLegacy?: boolean;
  compareLabels?: WorkflowParameterCompareLabels;
  isReadOnly?: boolean;
  isEditable?: boolean | Record<string, boolean>;
  required?: boolean | Record<string, boolean>;
}

export const WorkflowparameterField = ({
  name,
  definition,
  validationErrors,
  setName,
  onChange,
  onRevertField,
  isEditable,
  required = true,
  isReadOnly,
  useLegacy,
  compareLabels,
}: WorkflowparameterFieldProps): JSX.Element => {
  const [type, setType] = useState(definition.type);
  const [value, setValue] = useState<string | undefined>(stringifyValue(definition.value));
  const [defaultValue, setDefaultValue] = useState<string | undefined>(stringifyValue(definition.defaultValue));
  const styles = useWorkflowParameterStyles();

  useEffect(() => {
    setType(definition.type);
    setValue(stringifyValue(definition.value));
    setDefaultValue(stringifyValue(definition.defaultValue));
  }, [definition.type, definition.value, definition.defaultValue]);

  const intl = useIntl();

  const parameterDetails: ParameterFieldDetails = {
    name: `${definition.id}-${NAME_KEY}`,
    value: `${definition.id}-${VALUE_KEY}`,
    description: `${definition.id}-${DESCRIPTION_KEY}`,
    defaultValue: `${definition.id}-default-${VALUE_KEY}`,
    type: `${definition.id}-type`,
  };

  const errors = validationErrors ? validationErrors : {};
  const typeTexts = getWorkflowParameterTypeDisplayNames(intl);

  const typeOptions = [
    Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.ARRAY,
    Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.BOOL,
    Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.FLOAT,
    Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.INT,
    Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.OBJECT,
    Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.STRING,
    ...(useLegacy
      ? [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.SECURE_STRING, Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.SECURE_OBJECT]
      : []),
  ];
  const nameTitle = intl.formatMessage({
    defaultMessage: 'Name',
    id: 'm8Q61y',
    description: 'Parameter Field Name Title',
  });
  const nameDescription = intl.formatMessage({
    defaultMessage: 'Enter parameter name.',
    id: 'GreYWQ',
    description: 'Parameter Field Name Description',
  });
  const typeTitle = intl.formatMessage({
    defaultMessage: 'Type',
    id: 'tNoZx2',
    description: 'Parameter Field Type Title',
  });
  const descriptionTitle = intl.formatMessage({
    defaultMessage: 'Description',
    id: 'UXDOiw',
    description: 'Parameter Field Description Title',
  });
  const valueTitle = intl.formatMessage({
    defaultMessage: 'Value',
    id: 'ClZW2r',
    description: 'Parameter Field Value Title',
  });
  const valueDescription = intl.formatMessage({
    defaultMessage: 'Enter value for parameter.',
    id: 'rSIBjh',
    description: 'Parameter Field Value Placeholder Text',
  });
  const actualValueTitle = intl.formatMessage({
    defaultMessage: 'Actual value',
    id: 'mb1XDD',
    description: 'Parameter Field Actual Value Title',
  });
  const defaultValueTitle = intl.formatMessage({
    defaultMessage: 'Default value',
    id: 'dVFyPb',
    description: 'Parameter Field Default Value Title',
  });
  const defaultValueDescription = intl.formatMessage({
    defaultMessage: 'Enter default value for parameter.',
    id: 'ny75Ly',
    description: 'Parameter Field Value Placeholder Text',
  });
  const defaultCompareBeforeLabel = intl.formatMessage({
    defaultMessage: 'Production',
    id: 'w1Zlwh',
    description: 'Default label for the baseline (production) workflow in compare view',
  });
  const defaultCompareAfterLabel = intl.formatMessage({
    defaultMessage: 'Draft',
    id: 'qpjV4A',
    description: 'Default label for the target (draft) workflow in compare view',
  });
  const compareBeforeLabel = compareLabels?.beforeLabel?.trim() || defaultCompareBeforeLabel;
  const compareAfterLabel = compareLabels?.afterLabel?.trim() || defaultCompareAfterLabel;
  const beforeLabel = intl.formatMessage(
    {
      defaultMessage: 'Before ({beforeLabel})',
      id: 'f+m5hH',
      description: 'Label for the baseline parameter field value in compare view',
    },
    { beforeLabel: compareBeforeLabel }
  );
  const afterLabel = intl.formatMessage(
    {
      defaultMessage: 'After ({afterLabel})',
      id: 'CU3/bG',
      description: 'Label for the target parameter field value in compare view',
    },
    { afterLabel: compareAfterLabel }
  );
  const modifiedBadgeLabel = intl.formatMessage({
    defaultMessage: 'Modified',
    id: 'Dv+L7F',
    description: 'Badge indicating a parameter field was modified in compare view',
  });
  const revertFieldLabel = intl.formatMessage({
    defaultMessage: 'Revert',
    id: 'EeKFvf',
    description: 'Button label to revert a modified workflow parameter field in compare view',
  });
  const emptyValueText = intl.formatMessage({
    defaultMessage: '(empty)',
    id: 'kk6VBh',
    description: 'Placeholder shown when a parameter field value is empty in compare diff',
  });

  const isCompareModified = definition.compareDiff?.status === 'modified' && Boolean(definition.compareDiff.before);
  const compareBefore = definition.compareDiff?.before;
  const beforeTypeText = compareBefore?.type ? typeTexts[compareBefore.type] || compareBefore.type : undefined;
  const afterTypeText = typeTexts[type] || type;
  const isTypeModified = isCompareModified && (compareBefore?.type ?? '').toLowerCase() !== (type ?? '').toLowerCase();
  const isDescriptionModified = isCompareModified && (compareBefore?.description ?? '') !== (definition.description ?? '');
  const isValueModified = isCompareModified && (compareBefore?.value ?? '') !== (value ?? '');
  const isDefaultValueModified = isCompareModified && (compareBefore?.defaultValue ?? '') !== (defaultValue ?? '');

  const MASKED_SECURE_VALUE = '••••••••';
  const maskIfSecure = (val: string | undefined, paramType: string | undefined): string | undefined =>
    isSecureParameter(paramType) && val ? MASKED_SECURE_VALUE : val;

  const renderCompareFieldDiff = (
    fieldKey: string,
    beforeVal: string | undefined,
    afterVal: string | undefined,
    afterControl?: ReactNode
  ) => (
    <div className={styles.compareFieldStack} data-testid={`workflow-parameter-diff-${definition.id}-${fieldKey}`}>
      <div className={styles.compareBeforeBox} data-testid={`workflow-parameter-before-${definition.id}-${fieldKey}`}>
        <span className={styles.compareBeforeLabel}>{beforeLabel}</span>
        <Text className={styles.compareReadOnlyValue}>{beforeVal || emptyValueText}</Text>
      </div>
      <div className={styles.compareAfterBox} data-testid={`workflow-parameter-after-${definition.id}-${fieldKey}`}>
        <span className={styles.compareAfterLabel}>{afterLabel}</span>
        {!isReadOnly && afterControl ? afterControl : <Text className={styles.compareReadOnlyValue}>{afterVal || emptyValueText}</Text>}
      </div>
    </div>
  );

  const renderEditableCompareField = (
    fieldKey: WorkflowParameterCompareField,
    isModified: boolean,
    beforeVal: string | undefined,
    afterVal: string | undefined,
    canEdit: boolean,
    editorContent: JSX.Element,
    readOnlyFallback: JSX.Element
  ) => {
    const showEditable = canEdit && !isReadOnly;
    if (showEditable) {
      return (
        <div className={isModified ? styles.compareFieldStack : undefined}>
          {isModified ? (
            <div className={styles.compareBeforeBox} data-testid={`workflow-parameter-before-${definition.id}-${fieldKey}`}>
              <span className={styles.compareBeforeLabel}>{beforeLabel}</span>
              <Text className={styles.compareReadOnlyValue}>{beforeVal || emptyValueText}</Text>
            </div>
          ) : null}
          <div
            className={isModified ? styles.compareAfterBox : undefined}
            data-testid={isModified ? `workflow-parameter-after-${definition.id}-${fieldKey}` : undefined}
          >
            {isModified ? <span className={styles.compareAfterLabel}>{afterLabel}</span> : null}
            {editorContent}
          </div>
        </div>
      );
    }

    return isModified ? renderCompareFieldDiff(fieldKey, beforeVal, afterVal) : readOnlyFallback;
  };

  const renderModifiedPill = (fieldKey: WorkflowParameterCompareField) => (
    <div className={styles.compareBadgeGroup}>
      <Badge appearance="tint" color="brand" size="medium" icon={<EditFilled fontSize={12} />}>
        {modifiedBadgeLabel}
      </Badge>
      {!isReadOnly && onRevertField ? (
        <Button
          appearance="subtle"
          size="small"
          icon={<ArrowUndo16Regular fontSize={12} />}
          className={styles.compareRevertButton}
          aria-label={revertFieldLabel}
          title={revertFieldLabel}
          data-testid={`workflow-parameter-revert-${definition.id}-${fieldKey}`}
          onClick={() => onRevertField(fieldKey)}
        >
          {revertFieldLabel}
        </Button>
      ) : null}
    </div>
  );

  const handleNameChange: InputProps['onChange'] = (event, data) => {
    const newValue = data.value;
    setName(newValue);
    onChange?.({
      id: definition.id,
      newDefinition: {
        ...definition,
        name: newValue,
        type,
        value,
        defaultValue,
      },
      useLegacy,
    });
  };

  const getDefaultValueWarningMessage = (value?: string, type?: string) => {
    const secureParameterWarningMessage = intl.formatMessage(
      {
        defaultMessage: `It is not recommended to set a default value for type ''{type}'' because it will be stored as plain text.`,
        id: 'bC2LBK',
        description: 'Warning message for secure string parameter default value',
      },
      { type }
    );
    return isSecureParameter(type) && !!value ? secureParameterWarningMessage : undefined;
  };

  const [defaultValueWarningMessage, setDefaultValueWarningMessage] = useState(
    getDefaultValueWarningMessage(definition.defaultValue, definition.type)
  );

  const handleTypeChange: DropdownProps['onOptionSelect'] = (event, data) => {
    const newType = data.optionValue as string;

    onChange?.({
      id: definition.id,
      newDefinition: {
        ...definition,
        name,
        type: newType,
        value,
        defaultValue,
      },
      useLegacy,
    });

    setType(newType);
    setDefaultValueWarningMessage(getDefaultValueWarningMessage(defaultValue, newType));
  };

  const handleValueChange: InputProps['onChange'] = (event, data) => {
    const newValue = data.value;
    setValue(newValue);

    onChange?.({
      id: definition.id,
      newDefinition: {
        ...definition,
        name,
        type,
        value: newValue,
        defaultValue,
      },
      useLegacy,
    });
  };

  const handleValueTextareaChange: TextareaProps['onChange'] = (event, data) => {
    const newValue = data.value;
    setValue(newValue);

    onChange?.({
      id: definition.id,
      newDefinition: {
        ...definition,
        name,
        type,
        value: newValue,
        defaultValue,
      },
      useLegacy,
    });
  };

  const handleDefaultValueChange: InputProps['onChange'] = (event, data) => {
    const newValue = data.value;
    setDefaultValue(newValue);
    setDefaultValueWarningMessage(getDefaultValueWarningMessage(newValue, type));

    onChange?.({
      id: definition.id,
      newDefinition: {
        ...definition,
        name,
        type,
        value,
        defaultValue: newValue,
      },
      useLegacy,
    });
  };

  const handleDefaultValueTextareaChange: TextareaProps['onChange'] = (event, data) => {
    const newValue = data.value;
    setDefaultValue(newValue);
    setDefaultValueWarningMessage(getDefaultValueWarningMessage(newValue, type));

    onChange?.({
      id: definition.id,
      newDefinition: {
        ...definition,
        name,
        type,
        value,
        defaultValue: newValue,
      },
      useLegacy,
    });
  };

  const renderWarning = (description: string): JSX.Element => {
    return <SmallText style={textStyles} text={description} />;
  };

  // Render value input based on type
  const renderValueInput = (fieldValue: string, isDefault = false, fieldId: string) => {
    const placeholder = isDefault ? defaultValueDescription : valueDescription;
    const fieldLabel = isDefault ? defaultValueTitle : valueTitle;
    const handleInputChange = isDefault ? handleDefaultValueChange : handleValueChange;
    const handleTextareaChange = isDefault ? handleDefaultValueTextareaChange : handleValueTextareaChange;

    switch (type?.toLowerCase()) {
      case 'object':
        return (
          <Textarea
            data-testid={fieldId}
            data-automation-id={fieldId}
            id={fieldId}
            aria-label={fieldLabel}
            placeholder={placeholder}
            value={fieldValue || ''}
            onChange={handleTextareaChange}
            disabled={isReadOnly}
            resize="vertical"
            rows={4}
            style={{ width: '100%' }}
          />
        );

      case 'array':
      case 'string':
        return (
          <Textarea
            data-testid={fieldId}
            data-automation-id={fieldId}
            id={fieldId}
            aria-label={fieldLabel}
            placeholder={placeholder}
            value={fieldValue || ''}
            onChange={handleTextareaChange}
            disabled={isReadOnly}
            resize="vertical"
            rows={4}
            style={{ width: '100%' }}
          />
        );

      default: {
        // bool, int, float, securestring, secureobject, etc.
        if (isReadOnly && isSecureParameter(type)) {
          return <Text className="msla-workflow-parameter-read-only">{maskIfSecure(fieldValue, type)}</Text>;
        }
        return (
          <Input
            data-testid={fieldId}
            data-automation-id={fieldId}
            id={fieldId}
            aria-label={fieldLabel}
            placeholder={placeholder}
            value={fieldValue || ''}
            onChange={handleInputChange}
            disabled={isReadOnly}
            type={!isDefault && isSecureParameter(type) ? 'password' : 'text'}
            size="medium"
            style={{ width: '100%' }}
          />
        );
      }
    }
  };

  return (
    <>
      <div className={styles.field}>
        <Label
          className={styles.fieldLabel}
          text={nameTitle}
          isRequiredField={getFieldBooleanValue(required, NAME_KEY)}
          htmlFor={parameterDetails.name}
        />
        <div className={styles.fieldEditor}>
          {getFieldBooleanValue(isEditable, NAME_KEY) ? (
            <>
              <Input
                data-testid={parameterDetails.name}
                data-automation-id={parameterDetails.name}
                id={parameterDetails.name}
                aria-label={nameTitle}
                placeholder={nameDescription}
                value={name || ''}
                onChange={handleNameChange}
                disabled={isReadOnly}
                size="medium"
                style={{ width: '100%' }}
              />
              {errors[NAME_KEY] && <div className={styles.fieldError}>{errors[NAME_KEY]}</div>}
            </>
          ) : (
            <Text className="msla-workflow-parameter-read-only">{name}</Text>
          )}
        </div>
      </div>
      <div className={styles.field}>
        {isTypeModified ? (
          <div className={styles.compareFieldHeader}>
            <Label
              className={styles.fieldLabel}
              text={typeTitle}
              isRequiredField={getFieldBooleanValue(required, TYPE_KEY)}
              htmlFor={parameterDetails.type}
            />
            {renderModifiedPill(TYPE_KEY)}
          </div>
        ) : (
          <Label
            className={styles.fieldLabel}
            text={typeTitle}
            isRequiredField={getFieldBooleanValue(required, TYPE_KEY)}
            htmlFor={parameterDetails.type}
          />
        )}
        <div className={styles.fieldEditor}>
          {renderEditableCompareField(
            TYPE_KEY,
            isTypeModified,
            beforeTypeText,
            afterTypeText,
            getFieldBooleanValue(isEditable, TYPE_KEY),
            <>
              <Dropdown
                data-testid={parameterDetails.type}
                data-automation-id={parameterDetails.type}
                aria-label={typeTitle}
                placeholder={typeTitle}
                value={typeTexts[type] || type}
                selectedOptions={[type]}
                onOptionSelect={handleTypeChange}
                disabled={isReadOnly}
                style={{ width: '100%' }}
              >
                {typeOptions.map((option) => (
                  <Option key={option} value={option}>
                    {typeTexts[option]}
                  </Option>
                ))}
              </Dropdown>
              {errors[TYPE_KEY] && <div className={styles.fieldError}>{errors[TYPE_KEY]}</div>}
            </>,
            getFieldBooleanValue(isEditable, TYPE_KEY) ? (
              <>
                <Dropdown
                  data-testid={parameterDetails.type}
                  data-automation-id={parameterDetails.type}
                  aria-label={typeTitle}
                  placeholder={typeTitle}
                  value={typeTexts[type] || type}
                  selectedOptions={[type]}
                  onOptionSelect={handleTypeChange}
                  disabled={isReadOnly}
                  style={{ width: '100%' }}
                >
                  {typeOptions.map((option) => (
                    <Option key={option} value={option}>
                      {typeTexts[option]}
                    </Option>
                  ))}
                </Dropdown>
                {errors[TYPE_KEY] && <div className={styles.fieldError}>{errors[TYPE_KEY]}</div>}
              </>
            ) : (
              <Text className="msla-workflow-parameter-read-only">{type}</Text>
            )
          )}
        </div>
      </div>
      {(definition?.description || isDescriptionModified) && (
        <div className={styles.field}>
          {isDescriptionModified ? (
            <div className={styles.compareFieldHeader}>
              <Label className={styles.fieldLabel} text={descriptionTitle} isRequiredField={false} htmlFor={parameterDetails.description} />
              {renderModifiedPill(DESCRIPTION_KEY)}
            </div>
          ) : (
            <Label className={styles.fieldLabel} text={descriptionTitle} isRequiredField={false} htmlFor={parameterDetails.description} />
          )}
          <div className={styles.fieldEditor}>
            {isDescriptionModified ? (
              renderCompareFieldDiff(DESCRIPTION_KEY, compareBefore?.description, definition.description)
            ) : (
              <Text className="msla-workflow-parameter-read-only">{definition.description}</Text>
            )}
          </div>
        </div>
      )}
      {useLegacy ? (
        <>
          <div className={styles.field}>
            {isDefaultValueModified ? (
              <div className={styles.compareFieldHeader}>
                <Label
                  className={styles.fieldLabel}
                  text={defaultValueTitle}
                  isRequiredField={getFieldBooleanValue(required, DEFAULT_VALUE_KEY)}
                  htmlFor={parameterDetails.defaultValue}
                />
                {renderModifiedPill(DEFAULT_VALUE_KEY)}
              </div>
            ) : (
              <Label
                className={styles.fieldLabel}
                text={defaultValueTitle}
                isRequiredField={getFieldBooleanValue(required, DEFAULT_VALUE_KEY)}
                htmlFor={parameterDetails.defaultValue}
              />
            )}
            <div className={styles.fieldEditor}>
              {renderEditableCompareField(
                DEFAULT_VALUE_KEY,
                isDefaultValueModified,
                maskIfSecure(compareBefore?.defaultValue, compareBefore?.type),
                maskIfSecure(defaultValue, type),
                Boolean(isEditable),
                <>
                  {renderValueInput(defaultValue || '', true, parameterDetails.value)}
                  {errors[DEFAULT_VALUE_KEY] && <div className={styles.fieldError}>{errors[DEFAULT_VALUE_KEY]}</div>}
                  {defaultValueWarningMessage && renderWarning(defaultValueWarningMessage)}
                </>,
                isEditable && !isSecureParameter(type) ? (
                  <>
                    {renderValueInput(defaultValue || '', true, parameterDetails.value)}
                    {errors[DEFAULT_VALUE_KEY] && <div className={styles.fieldError}>{errors[DEFAULT_VALUE_KEY]}</div>}
                    {defaultValueWarningMessage && renderWarning(defaultValueWarningMessage)}
                  </>
                ) : (
                  <Text className="msla-workflow-parameter-read-only">{maskIfSecure(defaultValue, type)}</Text>
                )
              )}
            </div>
          </div>
          <div className={styles.field}>
            {isValueModified ? (
              <div className={styles.compareFieldHeader}>
                <Label className={styles.fieldLabel} text={actualValueTitle} htmlFor={parameterDetails.value} />
                {renderModifiedPill(VALUE_KEY)}
              </div>
            ) : (
              <Label className={styles.fieldLabel} text={actualValueTitle} htmlFor={parameterDetails.value} />
            )}
            <div className={styles.fieldEditor}>
              {isValueModified ? (
                renderCompareFieldDiff(VALUE_KEY, maskIfSecure(compareBefore?.value, compareBefore?.type), maskIfSecure(value, type))
              ) : getFieldBooleanValue(isEditable, VALUE_KEY) && !isSecureParameter(type) ? (
                <Input
                  data-testid={parameterDetails.value}
                  id={parameterDetails.value}
                  aria-label={valueTitle}
                  value={value || ''}
                  disabled={true}
                  type="text"
                  size="medium"
                  style={{ width: '100%' }}
                />
              ) : (
                <Text className="msla-workflow-parameter-read-only">{maskIfSecure(value, type)}</Text>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className={styles.field}>
          {isValueModified ? (
            <div className={styles.compareFieldHeader}>
              <Label
                className={styles.fieldLabel}
                text={valueTitle}
                isRequiredField={getFieldBooleanValue(required, VALUE_KEY)}
                htmlFor={parameterDetails.value}
              />
              {renderModifiedPill(VALUE_KEY)}
            </div>
          ) : (
            <Label
              className={styles.fieldLabel}
              text={valueTitle}
              isRequiredField={getFieldBooleanValue(required, VALUE_KEY)}
              htmlFor={parameterDetails.value}
            />
          )}
          <div className={styles.fieldEditor}>
            {renderEditableCompareField(
              VALUE_KEY,
              isValueModified,
              maskIfSecure(compareBefore?.value, compareBefore?.type),
              maskIfSecure(value, type),
              getFieldBooleanValue(isEditable, VALUE_KEY),
              <>
                {renderValueInput(value || '', false, parameterDetails.value)}
                {errors[VALUE_KEY] && <div className={styles.fieldError}>{errors[VALUE_KEY]}</div>}
              </>,
              getFieldBooleanValue(isEditable, VALUE_KEY) && !isSecureParameter(type) ? (
                <>
                  {renderValueInput(value || '', false, parameterDetails.value)}
                  {errors[VALUE_KEY] && <div className={styles.fieldError}>{errors[VALUE_KEY]}</div>}
                </>
              ) : (
                <Text className="msla-workflow-parameter-read-only">{maskIfSecure(value, type)}</Text>
              )
            )}
          </div>
        </div>
      )}
    </>
  );
};

export const getWorkflowParameterTypeDisplayNames = (intl: IntlShape): Record<string, string> => {
  return {
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.ARRAY]: intl.formatMessage({
      defaultMessage: 'Array',
      id: 'GzQQqH',
      description: 'This is an option in a dropdown where users can select type Array for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.BOOL]: intl.formatMessage({
      defaultMessage: 'Boolean',
      id: 'J8lR2l',
      description: 'This is an option in a dropdown where users can select type Boolean for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.FLOAT]: intl.formatMessage({
      defaultMessage: 'Float',
      id: 'zjDJwP',
      description: 'This is an option in a dropdown where users can select type Float for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.INT]: intl.formatMessage({
      defaultMessage: 'Integer',
      id: 'bZtnLw',
      description: 'This is an option in a dropdown where users can select type Integer for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.OBJECT]: intl.formatMessage({
      defaultMessage: 'Object',
      id: 'Q/7unA',
      description: 'This is an option in a dropdown where users can select type Object for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.STRING]: intl.formatMessage({
      defaultMessage: 'String',
      id: 'YJJ+gQ',
      description: 'This is an option in a dropdown where users can select type String for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.SECURE_STRING]: intl.formatMessage({
      defaultMessage: 'Secure string',
      id: 'lK+Vzo',
      description: 'This is an option in a dropdown where users can select type Secure String for their parameter.',
    }),
    [Constants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.SECURE_OBJECT]: intl.formatMessage({
      defaultMessage: 'Secure object',
      id: 'udnt8c',
      description: 'This is an option in a dropdown where users can select type Secure Object for their parameter.',
    }),
  };
};

function isSecureParameter(type?: string): boolean {
  return equals(type, Constants.WORKFLOW_PARAMETER_TYPE.SECURE_STRING) || equals(type, Constants.WORKFLOW_PARAMETER_TYPE.SECURE_OBJECT);
}

function stringifyValue(value: any): string {
  return typeof value !== 'string' ? JSON.stringify(value) : value;
}

function getFieldBooleanValue(value: boolean | Record<string, boolean> | undefined, fieldKey: string): boolean {
  return typeof value === 'boolean' ? value : (getRecordEntry(value, fieldKey) ?? false);
}
