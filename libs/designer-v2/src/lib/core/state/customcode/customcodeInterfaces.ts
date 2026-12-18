import type { CustomCode } from '../../../common/models/customcode';

export interface CustomCodeState {
  // where we store the metadata for the custom code files
  files: Record<string, CustomCode>;
  // Bytes are keyed by file name, not node ID: the same node can have staged writes to different files.
  fileData: Record<string, string>;
  loadedFileData: Record<string, string>;
}

export interface AddCustomCodePayload {
  nodeId: string;
  fileData: string;
  fileExtension: string;
  fileName: string;
  oleFileName?: string;
}

export interface DeleteCustomCodePayload {
  nodeId: string;
  fileName: string;
}

export interface RenameCustomCodePayload {
  oldFileName: string;
  newFileName: string;
  keepOldFile?: boolean;
}
