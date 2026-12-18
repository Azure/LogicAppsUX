import { equals, getRecordEntry, splitFileName } from '@microsoft/logic-apps-shared';
import constants from '../../common/constants';
import type { CustomCodeFileNameMapping } from '../../common/models/customcode';
import type { CustomCodeState } from '../state/customcode/customcodeInterfaces';

export const getOperationScriptFileName = (operation?: { type?: string; inputs?: unknown }): string | undefined => {
  const inputs = operation?.inputs;
  if (inputs && typeof inputs === 'object' && (equals(operation?.type, 'PowershellCode') || equals(operation?.type, 'CSharpScriptCode'))) {
    const fileName: unknown = Object.getOwnPropertyDescriptor(inputs, constants.DEFAULT_CUSTOM_CODE_INPUT)?.value;
    if (typeof fileName === 'string' && fileName) {
      return fileName;
    }
  }
  return undefined;
};

export const getCustomCodeFilesWithData = (state: CustomCodeState): CustomCodeFileNameMapping => {
  const { files, fileData } = state;
  const customCodeFilesWithData: CustomCodeFileNameMapping = {};
  Object.entries(files).forEach(([fileName, fileInfo]) => {
    const fileDataInfo = getRecordEntry(fileData, fileName);
    if (fileDataInfo !== undefined || fileInfo.isDeleted) {
      customCodeFilesWithData[fileName] = {
        ...fileInfo,
        fileData: fileDataInfo ?? '',
      };
    }
  });
  return customCodeFilesWithData;
};

export const getLoadedCustomCodeFilesWithData = (state: CustomCodeState): CustomCodeFileNameMapping =>
  Object.fromEntries(
    Object.entries(state.loadedFileData).map(([fileName, fileData]) => {
      const [nodeId, fileExtension] = splitFileName(fileName);
      return [fileName, { nodeId, fileExtension, fileData, isModified: false, isDeleted: false }];
    })
  );
