import compareReducer from './state/compare/compareSlice';
import connectionsReducer from './state/connection/connectionSlice';
import customCodeReducer from './state/customcode/customcodeSlice';
import designerOptionsReducer from './state/designerOptions/designerOptionsSlice';
import designerViewReducer from './state/designerView/designerViewSlice';
import devReducer from './state/dev/devSlice';
import operationMetadataReducer from './state/operation/operationMetadataSlice';
import panelReducer from './state/panel/panelSlice';
import settingsReducer from './state/setting/settingSlice';
import staticResultsSchemasReducer from './state/staticresultschema/staticresultsSlice';
import tokens from './state/tokens/tokensSlice';
import undoRedoReducer from './state/undoRedo/undoRedoSlice';
import workflowReducer from './state/workflow/workflowSlice';
import workflowParametersReducer from './state/workflowparameters/workflowparametersSlice';
import modalReducer from './state/modal/modalSlice';
import notesReducer from './state/notes/notesSlice';
import knowledgeHubOptionsReducer from './state/knowledge/optionsSlice';

import { combineReducers, configureStore } from '@reduxjs/toolkit';
import type {} from 'redux-thunk';
import {
  extractionMutationGuardMiddleware,
  historyTransactionGuardMiddleware,
  monitoringDirtyGuardMiddleware,
  storeStateHistoryMiddleware,
} from './utils/middleware';

declare global {
  interface Window {
    __REDUX_ACTION_LOG__?: string[];
  }
}

export const designerReducer = combineReducers({
  workflow: workflowReducer,
  operations: operationMetadataReducer,
  panel: panelReducer,
  connections: connectionsReducer,
  settings: settingsReducer,
  designerOptions: designerOptionsReducer,
  designerView: designerViewReducer,
  tokens: tokens,
  workflowParameters: workflowParametersReducer,
  staticResults: staticResultsSchemasReducer,
  customCode: customCodeReducer,
  undoRedo: undoRedoReducer,
  modal: modalReducer,
  notes: notesReducer,
  knowledgeHubOptions: knowledgeHubOptionsReducer,
  compare: compareReducer,
  // if is in dev environment, add devSlice to store
  ...(process.env.NODE_ENV === 'development' ? { dev: devReducer } : {}),
});

export const createDesignerStore = (preloadedState?: ReturnType<typeof designerReducer>) =>
  configureStore({
    reducer: designerReducer,
    preloadedState,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
      })
        .prepend(historyTransactionGuardMiddleware, extractionMutationGuardMiddleware)
        .concat(storeStateHistoryMiddleware, monitoringDirtyGuardMiddleware),
  });

export const store = createDesignerStore();
if (process.env.NODE_ENV === 'development') {
  (window as any).DesignerStoreV2 = store;
}

// Log actions for testing purposes
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  window.__REDUX_ACTION_LOG__ = [];
  const originalDispatch = store.dispatch;
  store.dispatch = (action: any) => {
    window.__REDUX_ACTION_LOG__?.push(action.type);
    return originalDispatch(action);
  };
}

export default store;

// Infer the `AppStore` from the store itself
export type AppStore = typeof store;
// Infer the `RootState` and `AppDispatch` types from the store itself
export type RootState = ReturnType<typeof store.getState>;
// Inferred type: {posts: PostsState, comments: CommentsState, users: UsersState}
export type AppDispatch = typeof store.dispatch;
