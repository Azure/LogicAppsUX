import { resetWorkflowState, setStateAfterUndoRedo } from '../global';
import type { AddCustomCodePayload, CustomCodeState, DeleteCustomCodePayload, RenameCustomCodePayload } from './customcodeInterfaces';
import { getRecordEntry, splitFileName } from '@microsoft/logic-apps-shared';
import type { PayloadAction } from '@reduxjs/toolkit';
import { createSlice } from '@reduxjs/toolkit';
import type { UndoRedoPartialRootState } from '../undoRedo/undoRedoTypes';

export const initialState: CustomCodeState = {
  files: {},
  fileData: {},
  loadedFileData: {},
};

export const customCodeSlice = createSlice({
  name: 'customCode',
  initialState,
  reducers: {
    restoreCustomCodeState: (_state, action: PayloadAction<CustomCodeState>) => action.payload,
    initCustomCode: (state, action: PayloadAction<Record<string, string> | undefined>) => {
      const customCodeData = action.payload;
      if (!customCodeData) {
        return;
      }
      state.loadedFileData = customCodeData;
      Object.entries(customCodeData).forEach(([fileName, fileData]) => {
        const [nodeId, fileExtension] = splitFileName(fileName);
        state.files[fileName] = {
          nodeId,
          fileExtension,
          isModified: false,
          isDeleted: false,
        };
        state.fileData[nodeId] = fileData;
      });
    },
    addOrUpdateCustomCode: (state, action: PayloadAction<AddCustomCodePayload>) => {
      const { nodeId, fileData, fileExtension, fileName } = action.payload;
      const currentFile = getRecordEntry(state.files, fileName);
      if (
        currentFile &&
        !currentFile.isDeleted &&
        (currentFile.restoredFileData ?? getRecordEntry(state.fileData, currentFile.nodeId)) === fileData
      ) {
        return;
      }
      state.files[fileName] = { nodeId, fileExtension, isModified: true, isDeleted: false };
      // cycle through the old files, and mark as deleted to all that share the same nodeId
      Object.entries(state.files).forEach(([existingFileName, file]) => {
        if (file.nodeId === nodeId && existingFileName !== fileName) {
          state.files[existingFileName] = { ...file, isDeleted: true };
        }
      });
      state.fileData[nodeId] = fileData;
    },
    restoreCustomCodeFiles: (
      state,
      action: PayloadAction<{
        files: Pick<AddCustomCodePayload, 'nodeId' | 'fileName' | 'fileData'>[];
        supersededFile?: { name: string; discardOnly: boolean };
        unreferencedWrites?: string[];
      }>
    ) => {
      const { files, supersededFile, unreferencedWrites } = action.payload;
      if (supersededFile) {
        const { name, discardOnly } = supersededFile;
        const stagedFile = getRecordEntry(state.files, name);
        if (discardOnly) {
          // A case-only alias can point at the same file on the host. Cancel the staged write, not the file.
          delete state.files[name];
        } else if (stagedFile) {
          state.files[name] = { ...stagedFile, isDeleted: true };
        }
      }
      for (const fileName of unreferencedWrites ?? []) {
        const file = getRecordEntry(state.files, fileName);
        const loadedContents = getRecordEntry(state.loadedFileData, fileName);
        if (file && loadedContents !== undefined) {
          state.files[fileName] = { ...file, restoredFileData: loadedContents, isModified: false };
        } else {
          delete state.files[fileName];
        }
      }
      for (const { nodeId, fileName, fileData } of files) {
        const [, fileExtension] = splitFileName(fileName);
        state.files[fileName] = {
          nodeId,
          fileExtension,
          restoredFileData: fileData,
          isModified: true,
          isDeleted: false,
        };
      }
    },
    deleteCustomCode: (state, action: PayloadAction<DeleteCustomCodePayload>) => {
      const { nodeId, fileName } = action.payload;
      if (fileName) {
        state.files[fileName] = { nodeId, fileExtension: '', isDeleted: true };
      }
      delete state.fileData[nodeId];
    },
    renameCustomCodeFile: (state, action: PayloadAction<RenameCustomCodePayload>) => {
      const { oldFileName, newFileName } = action.payload;

      const originalFile = state.files[oldFileName];
      if (!originalFile) {
        return;
      }

      state.files[newFileName] = {
        ...originalFile,
        isModified: true,
        isDeleted: false,
      };

      // Mark old file as deleted
      state.files[oldFileName] = { ...originalFile, isDeleted: true };
    },
    // on save we want to remove all deleted files and reset the modified flag
    resetCustomCode: (state) => {
      Object.entries(state.files).forEach(([fileName, file]) => {
        if (file.isDeleted) {
          delete state.files[fileName];
        } else {
          state.files[fileName] = { ...file, isModified: false };
        }
      });
    },
  },
  extraReducers: (builder) => {
    builder.addCase(resetWorkflowState, () => initialState);
    builder.addCase(setStateAfterUndoRedo, (_, action: PayloadAction<UndoRedoPartialRootState>) => action.payload.customCode);
  },
});

export const {
  initCustomCode,
  addOrUpdateCustomCode,
  restoreCustomCodeFiles,
  restoreCustomCodeState,
  deleteCustomCode,
  renameCustomCodeFile,
  resetCustomCode,
} = customCodeSlice.actions;

export default customCodeSlice.reducer;
