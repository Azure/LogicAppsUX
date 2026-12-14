import type { WorkflowParameter } from '../../../common/models/workflow';
import { validateParameterValueWithSwaggerType } from '../../utils/validation';
import { resetWorkflowState, setStateAfterUndoRedo } from '../global';
import type { WorkflowParameterUpdateEvent } from '@microsoft/designer-ui';
import { UIConstants } from '@microsoft/designer-ui';
import { getIntl, equals, getRecordEntry, guid } from '@microsoft/logic-apps-shared';
import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { UndoRedoPartialRootState } from '../undoRedo/undoRedoTypes';

export interface WorkflowParameterDefinition extends WorkflowParameter {
  name: string;
  isEditable: boolean;
}

export interface WorkflowParametersState {
  definitions: Record<string, WorkflowParameterDefinition>;
  validationErrors: Record<string, Record<string, string | undefined>>;
  isDirty: boolean;
  changeCount: number;
}

export const initialState: WorkflowParametersState = {
  definitions: {},
  validationErrors: {},
  isDirty: false,
  changeCount: 0,
};

export const validateParameter = (
  id: string,
  data: { name?: string; type?: string; value?: string; defaultValue?: string },
  keyToValidate: string,
  allDefinitions: Record<string, WorkflowParameterDefinition>,
  required = true
): string | undefined => {
  const intl = getIntl();

  switch (keyToValidate?.toLowerCase()) {
    case 'name': {
      const { name } = data;
      if (!name) {
        return intl.formatMessage({
          defaultMessage: 'Must provide the parameter name.',
          id: 'Cj3/LJ',
          description: 'Error message when the workflow parameter name is empty.',
        });
      }

      const duplicateParameters = Object.keys(allDefinitions).filter(
        (parameterId) => parameterId !== id && equals(allDefinitions[parameterId].name, name)
      );

      return duplicateParameters.length > 0
        ? intl.formatMessage({
            defaultMessage: 'Parameter name already exists.',
            id: '8+0teU',
            description: 'Error message when the workflow parameter name already exists.',
          })
        : undefined;
    }

    case 'value':
    case 'defaultvalue': {
      const valueToValidate = equals(keyToValidate, 'value') ? data.value : data.defaultValue;
      const { type } = data;
      if (valueToValidate === '' || valueToValidate === undefined) {
        if (!required) {
          return undefined;
        }
        return intl.formatMessage({
          defaultMessage: 'Must provide value for parameter.',
          id: 'VL9wOu',
          description: 'Error message when the workflow parameter value is empty.',
        });
      }

      return validateParameterValueWithSwaggerType(type, valueToValidate, required, intl);
    }

    default:
      return undefined;
  }
};

const normalizeParameterFieldValue = (val: unknown): string | undefined => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val === 'string') {
    return val;
  }
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
};

export const workflowParametersSlice = createSlice({
  name: 'workflowParameters',
  initialState,
  reducers: {
    initializeParameters: (state, action: PayloadAction<Record<string, WorkflowParameterDefinition>>) => {
      const prevDefinitions = state.definitions;
      const prevValidationErrors = state.validationErrors;
      const nextDefinitions = action.payload;
      const nextValidationErrors: Record<string, Record<string, string | undefined>> = {};

      for (const [oldId, oldErrors] of Object.entries(prevValidationErrors)) {
        if (!oldErrors || Object.keys(oldErrors).length === 0) {
          continue;
        }

        const oldDef = prevDefinitions[oldId];
        let targetId: string | undefined;
        if (oldId in nextDefinitions) {
          targetId = oldId;
        } else if (oldDef?.name) {
          targetId = Object.keys(nextDefinitions).find((candidateId) => equals(nextDefinitions[candidateId].name, oldDef.name));
        }

        if (!targetId) {
          continue;
        }

        const targetDef = nextDefinitions[targetId];
        const normalizedTarget = {
          name: targetDef.name,
          type: targetDef.type,
          value: normalizeParameterFieldValue(targetDef.value),
          defaultValue: normalizeParameterFieldValue(targetDef.defaultValue),
        };
        const carriedErrors: Record<string, string | undefined> = {};

        if (oldErrors.name) {
          const nameError = validateParameter(targetId, normalizedTarget, 'name', nextDefinitions);
          if (nameError) {
            carriedErrors.name = nameError;
          }
        }
        if (oldErrors.value) {
          const valueError = validateParameter(targetId, normalizedTarget, 'value', nextDefinitions);
          if (valueError) {
            carriedErrors.value = valueError;
          }
        }
        if (oldErrors.defaultValue) {
          const defaultValueError = validateParameter(targetId, normalizedTarget, 'defaultValue', nextDefinitions);
          if (defaultValueError) {
            carriedErrors.defaultValue = defaultValueError;
          }
        }

        if (Object.keys(carriedErrors).length > 0) {
          nextValidationErrors[targetId] = carriedErrors;
        }
      }

      state.definitions = nextDefinitions;
      state.validationErrors = nextValidationErrors;
    },
    addParameter: (state) => {
      const parameterId = guid();
      state.definitions[parameterId] = {
        isEditable: true,
        type: UIConstants.WORKFLOW_PARAMETER_SERIALIZED_TYPE.ARRAY,
        name: '',
      };
      state.isDirty = true;
      state.changeCount += 1;
    },
    deleteParameter: (state, action: PayloadAction<string>) => {
      const parameterId = action.payload;
      delete state.validationErrors[parameterId];
      delete state.definitions[parameterId];
      state.isDirty = true;
      state.changeCount += 1;
    },
    updateParameter: (state, action: PayloadAction<WorkflowParameterUpdateEvent>) => {
      const {
        id,
        newDefinition: { name, type, value, defaultValue },
        useLegacy = false,
      } = action.payload;
      const validationErrors = {
        name: validateParameter(id, { name }, 'name', state.definitions),
        value: validateParameter(id, { name, type, value, defaultValue }, 'value', state.definitions, !useLegacy),
        ...(useLegacy
          ? {
              defaultValue: validateParameter(id, { name, type, value, defaultValue }, 'defaultValue', state.definitions),
            }
          : {}),
      };

      state.definitions[id] = {
        ...(getRecordEntry(state.definitions, id) ?? ({} as any)),
        type,
        value,
        name: name ?? '',
        ...(useLegacy ? { defaultValue } : {}),
      };
      const newErrorObj = {
        ...(getRecordEntry(state.validationErrors, id) ?? {}),
        ...validationErrors,
      };
      if (!newErrorObj.name) {
        delete newErrorObj.name;
      }
      if (!newErrorObj.value) {
        delete newErrorObj.value;
      }
      if (!newErrorObj.defaultValue) {
        delete newErrorObj.defaultValue;
      }
      if (Object.keys(newErrorObj).length === 0) {
        delete state.validationErrors[id];
      } else {
        state.validationErrors[id] = newErrorObj;
      }
      state.isDirty = true;
      state.changeCount += 1;
    },
    replaceParameter: (state, action: PayloadAction<{ id: string; definition: WorkflowParameterDefinition; useLegacy?: boolean }>) => {
      const { id, definition, useLegacy = false } = action.payload;
      const { name, type, value, defaultValue } = definition;
      state.definitions[id] = definition;
      const validationErrors: Record<string, string | undefined> = {
        name: validateParameter(id, { name }, 'name', state.definitions),
        value: validateParameter(id, { name, type, value, defaultValue }, 'value', state.definitions, !useLegacy),
        ...(useLegacy
          ? {
              defaultValue: validateParameter(id, { name, type, value, defaultValue }, 'defaultValue', state.definitions),
            }
          : {}),
      };
      if (!validationErrors.name) {
        delete validationErrors.name;
      }
      if (!validationErrors.value) {
        delete validationErrors.value;
      }
      if (!validationErrors.defaultValue) {
        delete validationErrors.defaultValue;
      }
      if (Object.keys(validationErrors).length === 0) {
        delete state.validationErrors[id];
      } else {
        state.validationErrors[id] = validationErrors;
      }
      state.isDirty = true;
      state.changeCount += 1;
    },
    setIsWorkflowParametersDirty: (state, action: PayloadAction<boolean>) => {
      state.isDirty = action.payload;
      if (action.payload) {
        state.changeCount += 1;
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase(resetWorkflowState, () => initialState);
    builder.addCase(setStateAfterUndoRedo, (_, action: PayloadAction<UndoRedoPartialRootState>) => action.payload.workflowParameters);
  },
});

export const { initializeParameters, addParameter, deleteParameter, updateParameter, replaceParameter, setIsWorkflowParametersDirty } =
  workflowParametersSlice.actions;

export default workflowParametersSlice.reducer;
