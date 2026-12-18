import { isCustomCodeParameter } from '@microsoft/designer-ui';
import { equals, getRecordEntry } from '@microsoft/logic-apps-shared';
import constants from '../../../common/constants';
import { renameCustomCodeFile } from '../../state/customcode/customcodeSlice';
import type { AppDispatch, RootState } from '../../store';
import { getOperationScriptFileName } from '../../utils/compare/revertPatch';
import { getParameterFromName } from '../../utils/parameters/helper';

export const isCustomCodeFileReferencedByAnotherNode = (state: RootState, nodeId: string, fileName: string): boolean =>
  Object.entries(state.workflow.operations).some(([id, operation]) => {
    if (id === nodeId) {
      return false;
    }
    const nodeInputs = getRecordEntry(state.operations.inputParameters, id);
    const parameter = nodeInputs && getParameterFromName(nodeInputs, constants.DEFAULT_CUSTOM_CODE_INPUT);
    const reference = parameter && isCustomCodeParameter(parameter) ? parameter.value?.[0]?.value : getOperationScriptFileName(operation);
    return equals(reference, fileName, true);
  });

export const renameWorkflowCustomCode =
  (nodeId: string, oldFileName: string, newFileName: string) => (dispatch: AppDispatch, getState: () => RootState) =>
    dispatch(
      renameCustomCodeFile({
        oldFileName,
        newFileName,
        keepOldFile: isCustomCodeFileReferencedByAnotherNode(getState(), nodeId, oldFileName),
      })
    );
