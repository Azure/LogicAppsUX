import type { RootState } from '../../store';
import { isNodeRemovedInCompare } from '../../utils/compare';
import { getRecordEntry } from '@microsoft/logic-apps-shared';
import { createSelector } from '@reduxjs/toolkit';
import { useSelector } from 'react-redux';

const getSettingsState = (state: RootState) => state.settings;
const getCompareState = (state: RootState) => state.compare;

export const useExpandedSections = () => {
  return useSelector(createSelector(getSettingsState, (settings) => settings.expandedSections));
};

const selectAllSettingsValidationErrors = createSelector([getSettingsState, getCompareState], (settings, compare) => {
  if (!compare?.isCompareView) {
    return settings.validationErrors;
  }
  const filtered: typeof settings.validationErrors = {};
  for (const [nodeId, errors] of Object.entries(settings.validationErrors ?? {})) {
    if (!isNodeRemovedInCompare(compare, nodeId)) {
      filtered[nodeId] = errors;
    }
  }
  return filtered;
});

export const useAllSettingsValidationErrors = () => {
  return useSelector(selectAllSettingsValidationErrors);
};

export const useSettingValidationErrors = (nodeId: string) => {
  return useSelector(createSelector(getSettingsState, (settings) => getRecordEntry(settings.validationErrors, nodeId) ?? []));
};
