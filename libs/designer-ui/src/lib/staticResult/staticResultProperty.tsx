import type { StaticResultRootSchemaType } from '..';
import { RequiredMarkerSide, Label } from '..';
import constants from '../constants';
import { DropdownEditor, type DropdownItem } from '../dropdown';
import { createLiteralValueSegment } from '../editor/base/utils/helper';
import { useId } from '../useId';
import { StaticResult } from './StaticResult';
import { PropertyEditor } from './propertyEditor';
import { initializePropertyValueInput } from './util';
import type { ITextFieldStyles } from '@fluentui/react';
import { TextField } from '@fluentui/react';
import { ExtensionProperties, type OpenAPIV2 } from '@microsoft/logic-apps-shared';
import { useMountEffect, useUpdateEffect } from '@react-hookz/web';
import React, { useState } from 'react';
import { useIntl } from 'react-intl';

export const textFieldStyles: Partial<ITextFieldStyles> = {
  fieldGroup: { width: '100%', fontSize: 14, minHeight: 30 },
  wrapper: { width: '100%', alignItems: 'center', paddingBottom: 14 },
};

interface StaticResultPropertyProps {
  title: string;
  isRoot?: boolean;
  required?: boolean;
  schema: StaticResultRootSchemaType | OpenAPIV2.SchemaObject;
  properties?: OpenAPIV2.SchemaObject;
  updateParentProperties: (newPropertyValue: any) => void;
}

const onRenderLabel = (text: string, required?: boolean, isRoot?: boolean, htmlFor?: string): JSX.Element => {
  return (
    <Label
      text={text}
      htmlFor={htmlFor}
      isRequiredField={required}
      requiredMarkerSide={RequiredMarkerSide.LEFT}
      className={isRoot ? 'msla-static-result-label' : undefined}
    />
  );
};

function WrappedStaticResultProperty({
  isRoot = false,
  required = false,
  schema,
  properties,
  title,
  updateParentProperties,
}: StaticResultPropertyProps): JSX.Element {
  const intl = useIntl();
  const [inputValue, setInputValue] = useState(() => initializePropertyValueInput(properties ?? {}, schema));
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [currProperties, setCurrProperties] = useState<OpenAPIV2.SchemaObject>(properties ?? {});
  const enumDropdownId = useId('msla-static-result-enum');

  // only done on initialization - when a dropdown is selected and a component is rendered, to update
  // the parent with required/default value
  useMountEffect(() => {
    if (schema.type !== constants.SWAGGER.TYPE.ARRAY && schema.type !== constants.SWAGGER.TYPE.OBJECT) {
      const inputVal = initializePropertyValueInput(currProperties, schema);
      setInputValue(inputVal);
      updateParentProperties(inputVal);
    }
  });
  // only done when the properties are updated (ignore mount)
  useUpdateEffect(() => {
    updateParentProperties(currProperties);
  }, [currProperties]);

  const getEnumValues = (): DropdownItem[] => {
    if (!schema.enum) {
      return [];
    }
    return [...schema.enum]
      .map((value, index) => ({
        key: `${index}`,
        value,
        displayName: String(value),
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  };

  const dropdownPlaceHolder = intl.formatMessage({
    defaultMessage: 'Select a value',
    id: 'DJW8RE',
    description: 'Placeholder for dropdown',
  });

  const textFieldPlaceHolder = intl.formatMessage({
    defaultMessage: 'Enter a value',
    id: 'r/n6/9',
    description: 'Placeholder for text field',
  });
  const integerTextFieldPlaceHolder = intl.formatMessage({
    defaultMessage: 'Enter an integer',
    id: 'ehIBkh',
    description: 'Placeholder for integer text field',
  });

  const validateInteger = (_event: React.FormEvent<HTMLInputElement | HTMLTextAreaElement>, newValue?: any) => {
    if (Number.isNaN(newValue)) {
      setInputValue(inputValue ?? '');
      setErrorMessage(
        intl.formatMessage({
          defaultMessage: 'Invalid integer value',
          id: 'oR2x4N',
          description: 'Error message for invalid integer value',
        })
      );
    } else {
      setInputValue(newValue);
      setErrorMessage('');
    }
  };

  const updateParentProps = () => {
    if (!errorMessage) {
      try {
        updateParentProperties(JSON.parse(inputValue));
      } catch {
        updateParentProperties(inputValue);
      }
    }
  };

  const renderItems = (): JSX.Element => {
    switch (schema.type) {
      case constants.SWAGGER.TYPE.STRING: {
        if (schema.enum) {
          return (
            <>
              {onRenderLabel(schema.title ?? title, required, isRoot, enumDropdownId)}
              <DropdownEditor
                className="msla-static-result-property-dropdown"
                id={enumDropdownId}
                options={getEnumValues()}
                initialValue={[createLiteralValueSegment(String(inputValue))]}
                onChange={({ value }) => {
                  const selectedValue = value[0]?.value;
                  if (selectedValue !== undefined) {
                    setInputValue(String(selectedValue));
                    updateParentProperties(selectedValue);
                  }
                }}
                label={schema.title ?? title}
                placeholder={dropdownPlaceHolder}
                isCaseSensitive
                required={required}
                height={30}
                fontSize={14}
              />
            </>
          );
        }
        return (
          <TextField
            className="msla-static-result-property-textField"
            styles={textFieldStyles}
            onRenderLabel={() => onRenderLabel(schema.title ?? title, required, isRoot)}
            value={inputValue}
            placeholder={textFieldPlaceHolder}
            onChange={(_e, newVal) => {
              setInputValue(newVal ?? '');
            }}
            onBlur={updateParentProps}
            multiline
            autoAdjustHeight
            rows={1}
          />
        );
      }
      case constants.SWAGGER.TYPE.INTEGER:
        return (
          <TextField
            className="msla-static-result-property-textField"
            styles={textFieldStyles}
            onRenderLabel={() => onRenderLabel(schema.title ?? title, required, isRoot)}
            value={inputValue}
            placeholder={integerTextFieldPlaceHolder}
            onChange={validateInteger}
            errorMessage={errorMessage}
            onBlur={updateParentProps}
          />
        );
      case constants.SWAGGER.TYPE.ARRAY:
      case constants.SWAGGER.TYPE.OBJECT: {
        const propertyEditorTitle = schema.title ?? title;
        if (schema.items || schema.additionalProperties) {
          return (
            <>
              <Label text={propertyEditorTitle} isRequiredField={required} />
              <PropertyEditor
                title={propertyEditorTitle}
                // do not use dynamic schema in Static Results
                schema={schema?.items?.[ExtensionProperties.DynamicSchema] ? undefined : schema?.items}
                properties={currProperties}
                updateProperties={setCurrProperties}
              />
            </>
          );
        }
        return (
          <div className="msla-static-result-property-inner">
            <StaticResult
              propertiesSchema={schema.properties}
              title={schema?.title ?? title}
              required={schema.required}
              propertyValues={currProperties}
              setPropertyValues={setCurrProperties}
            />
          </div>
        );
      }
      default:
        return (
          <TextField
            className="msla-static-result-property-textField"
            styles={textFieldStyles}
            onRenderLabel={() => onRenderLabel(schema.title ?? title, required, isRoot)}
            value={inputValue}
            placeholder={textFieldPlaceHolder}
            onChange={(_e, newVal) => {
              setInputValue(newVal ?? '');
            }}
            onBlur={updateParentProps}
            multiline
            autoAdjustHeight
            rows={1}
          />
        );
    }
  };

  return <div className="msla-static-result-property-container">{renderItems()}</div>;
}

export const StaticResultProperty = React.memo(WrappedStaticResultProperty);
