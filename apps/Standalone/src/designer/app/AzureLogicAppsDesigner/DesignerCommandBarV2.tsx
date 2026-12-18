import {
  Badge,
  Button,
  Card,
  Divider,
  makeStyles,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  Spinner,
  tokens,
  Toolbar,
  ToolbarButton,
  Tooltip,
} from '@fluentui/react-components';
import { isNullOrEmpty, ChatbotService, useThrottledEffect } from '@microsoft/logic-apps-shared';
import type { AppDispatch, CustomCodeFileNameMapping, RootState, Workflow } from '@microsoft/logic-apps-designer-v2';
import {
  store as DesignerStore,
  isActiveGraphMetadataReady,
  isNodeRemovedInCompare,
  serializeBJSWorkflow,
  updateCallbackUrl,
  useIsActiveGraphMetadataReady,
  useIsDesignerDirty,
  useAllSettingsValidationErrors,
  useWorkflowParameterValidationErrors,
  useAllConnectionErrors,
  useIsWorkflowEmpty,
  validateParameter,
  updateParameterValidation,
  openPanel,
  useNodesInitialized,
  getNodeOutputOperations,
  getCustomCodeFilesWithData,
  resetDesignerDirtyState,
  collapsePanel,
  onUndoClick,
  useCanUndo,
  useCanRedo,
  onRedoClick,
  serializeWorkflow,
  getDocumentationMetadata,
  resetDesignerView,
  downloadDocumentAsFile,
  useNodesAndDynamicDataInitialized,
  useChangeCount,
  flushPendingFoundryUpdates,
} from '@microsoft/logic-apps-designer-v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import { environment } from '../../../environments/environment';
import { isSuccessResponse } from './Services/HttpClient';

import {
  bundleIcon,
  ArrowUndoFilled,
  ArrowUndoRegular,
  ArrowRedoFilled,
  ArrowRedoRegular,
  MoreHorizontalFilled,
  MoreHorizontalRegular,
  MentionBracketsFilled,
  MentionBracketsRegular,
  LinkFilled,
  LinkRegular,
  ErrorCircleFilled,
  ErrorCircleRegular,
  DocumentOnePageAddFilled,
  DocumentOnePageAddRegular,
  DocumentOnePageColumnsFilled,
  DocumentOnePageColumnsRegular,
  ArrowSyncFilled,
  CheckmarkCircleRegular,
  ChatSparkleFilled,
  ChatSparkleRegular,
} from '@fluentui/react-icons';

const UndoIcon = bundleIcon(ArrowUndoFilled, ArrowUndoRegular);
const RedoIcon = bundleIcon(ArrowRedoFilled, ArrowRedoRegular);
const MoreHorizontalIcon = bundleIcon(MoreHorizontalFilled, MoreHorizontalRegular);
const ParametersIcon = bundleIcon(MentionBracketsFilled, MentionBracketsRegular);
const ConnectionsIcon = bundleIcon(LinkFilled, LinkRegular);
const ErrorsIcon = bundleIcon(ErrorCircleFilled, ErrorCircleRegular);
const DocumentOnePageAddIcon = bundleIcon(DocumentOnePageAddFilled, DocumentOnePageAddRegular);
const DocumentOnePageColumnsIcon = bundleIcon(DocumentOnePageColumnsFilled, DocumentOnePageColumnsRegular);
const ChatIcon = bundleIcon(ChatSparkleFilled, ChatSparkleRegular);

const useStyles = makeStyles({
  viewModeContainer: {
    display: 'flex',
    flexDirection: 'row',
    gap: '4px',
    padding: '4px',
    borderRadius: '6px',
    position: 'absolute',
    bottom: '-16px',
    left: '50%',
    transform: 'translate(-50%, 0)',
    zIndex: 10,
  },
  viewButton: {
    padding: '3px 16px',
    fontWeight: 600,
  },
  selectedButton: {
    background: `${tokens.colorNeutralForeground1} !important`,
    color: tokens.colorNeutralForegroundInverted,
  },
});

export const DesignerCommandBar = ({
  id: _id,
  discard,
  saveWorkflow,
  saveWorkflowFromCode,
  isDesignerView,
  isMonitoringView,
  isCodeView,
  isCompareView,
  isDarkMode,
  isDraftMode,
  prodWorkflow,
  enableCopilot,
  showMonitoringView,
  showDesignerView,
  showCodeView,
  showCompareView,
  switchWorkflowMode,
}: {
  id: string;
  location: string;
  isReadOnly: boolean;
  discard: () => unknown;
  saveWorkflow: (
    workflow: Workflow,
    customCodeData: CustomCodeFileNameMapping | undefined,
    clearDirtyState: () => void,
    autoSave?: boolean
  ) => Promise<void>;
  saveWorkflowFromCode: (clearDirtyState: () => void, beforePublish: () => Promise<boolean>) => Promise<void>;
  isDesignerView?: boolean;
  isMonitoringView?: boolean;
  isCodeView?: boolean;
  isCompareView?: boolean;
  isDarkMode: boolean;
  isDraftMode?: boolean;
  prodWorkflow?: Workflow;
  enableCopilot?: () => void;
  showMonitoringView: () => void;
  showDesignerView: () => void;
  showCodeView: () => void;
  showCompareView?: () => void;
  switchWorkflowMode: (draftMode: boolean) => void;
}) => {
  const styles = useStyles();
  const [lastSavedTime, setLastSavedTime] = useState<Date>();
  const [autoSaving, setAutoSaving] = useState<boolean>(false);
  const [autosaveError, setAutosaveError] = useState<string>();
  const [needsSaved, setNeedsSaved] = useState(false);
  const [autosaveRetry, setAutosaveRetry] = useState(0);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const discardingRef = useRef(false);

  const designerIsDirty = useIsDesignerDirty();
  const isWorkflowEmpty = useIsWorkflowEmpty();
  const isInitialized = useNodesAndDynamicDataInitialized();
  const isGraphMetadataReady = useIsActiveGraphMetadataReady();
  const hasActiveHistoryTransaction = useSelector((state: RootState) => (state.undoRedo?.activeHistoryTransactions ?? 0) > 0);
  const canPersistGraph = isGraphMetadataReady && !hasActiveHistoryTransaction;

  const dispatch = useDispatch<AppDispatch>();
  const isCopilotReady = useNodesInitialized();
  const queryClient = useQueryClient();

  const flushStagedFoundryUpdates = useCallback(async (): Promise<string | undefined> => {
    try {
      await flushPendingFoundryUpdates(() => {
        queryClient.invalidateQueries({ queryKey: ['foundryAgentVersions'] });
      });
      return undefined;
    } catch (error) {
      console.error(error);
      return error instanceof Error ? error.message : String(error);
    }
  }, [queryClient]);

  const { isLoading: isSavingWorkflow, mutate: saveWorkflowMutate } = useMutation(async (autoSave?: boolean) => {
    if (discardingRef.current) {
      return;
    }
    let draftSaved = false;
    const designerState = DesignerStore.getState();
    try {
      if (!isActiveGraphMetadataReady(designerState) || (designerState.undoRedo?.activeHistoryTransactions ?? 0) > 0) {
        return;
      }
      setAutoSaving(autoSave ?? false);
      const serializedWorkflow = await serializeBJSWorkflow(designerState, {
        skipValidation: false,
        ignoreNonCriticalErrors: true,
      });

      const validationErrorsList = Object.entries(designerState.operations.inputParameters).reduce((acc: any, [id, nodeInputs]) => {
        if (isNodeRemovedInCompare(designerState.compare, id)) {
          return acc;
        }
        const hasValidationErrors = Object.values(nodeInputs.parameterGroups).some((parameterGroup) => {
          return parameterGroup.parameters.some((parameter) => {
            const validationErrors = validateParameter(parameter, parameter.value);
            if (validationErrors.length > 0) {
              dispatch(
                updateParameterValidation({
                  nodeId: id,
                  groupId: parameterGroup.id,
                  parameterId: parameter.id,
                  validationErrors,
                })
              );
            }
            return validationErrors.length;
          });
        });
        if (hasValidationErrors) {
          acc[id] = hasValidationErrors;
        }
        return acc;
      }, {});

      const hasParametersErrors = !isNullOrEmpty(validationErrorsList);

      const customCodeFilesWithData = getCustomCodeFilesWithData(designerState.customCode);

      if (!hasParametersErrors || autoSave) {
        const foundryError = await flushStagedFoundryUpdates();
        if (discardingRef.current) {
          return;
        }
        await saveWorkflow(
          serializedWorkflow,
          customCodeFilesWithData,
          () => {
            if (foundryError === undefined) {
              dispatch(resetDesignerDirtyState(undefined));
            }
          },
          autoSave
        );
        // Only refresh callback URL on explicit saves, not auto-saves.
        // The callback URL doesn't change on draft saves, so calling it on every
        // auto-save cycle just generates unnecessary network requests.
        if (!autoSave && Object.keys(serializedWorkflow?.definition?.triggers ?? {}).length > 0) {
          updateCallbackUrl(designerState, dispatch);
        }
        // Invalidate the production workflow cache after a non-draft save (Publish)
        // so that switching to published view shows the latest saved workflow
        if (!autoSave && !isDraftMode) {
          queryClient.invalidateQueries({ queryKey: ['workflowArtifactsConsumption'] });
        }
        if (autoSave) {
          draftSaved = foundryError === undefined;
          setAutosaveError(foundryError);
          if (draftSaved) {
            setLastSavedTime(new Date());
          }
        }
      }
    } catch (error) {
      console.error('Error saving workflow:', error);
      if (autoSave) {
        setAutosaveError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (autoSave && !draftSaved && !discardingRef.current) {
        setNeedsSaved(true);
        // A fast failure can batch both pending-state updates into a single render.
        setAutosaveRetry((retry) => retry + 1);
      }
      setAutoSaving(false);
    }
  });

  const { isLoading: isSavingCode, mutate: saveWorkflowFromCodeMutate } = useMutation(async () => {
    if (discardingRef.current) {
      return;
    }
    try {
      setAutoSaving(false);
      let foundryError: string | undefined;
      await saveWorkflowFromCode(
        () => {
          if (foundryError === undefined) {
            dispatch(resetDesignerDirtyState(undefined));
          }
        },
        async () => {
          if (discardingRef.current) {
            return false;
          }
          foundryError = await flushStagedFoundryUpdates();
          return !discardingRef.current;
        }
      );
    } catch (error) {
      console.error('Error saving workflow from code:', error);
    }
  });

  const isSaving = isSavingWorkflow || isSavingCode;

  // When any change is made, set needsSaved to true
  const changeCount = useChangeCount();
  useEffect(() => {
    if (changeCount === 0) {
      return;
    }
    setNeedsSaved(true);
  }, [changeCount]);

  // Auto-save every 5 seconds if needed
  useThrottledEffect(
    () => {
      if (discardingRef.current || !needsSaved || !isDraftMode || isSaving || isMonitoringView || isCompareView || !canPersistGraph) {
        return;
      }
      setNeedsSaved(false);
      saveWorkflowMutate(true);
    },
    [
      isDraftMode,
      isSaving,
      isMonitoringView,
      isCompareView,
      canPersistGraph,
      needsSaved,
      autosaveRetry,
      saveWorkflowMutate,
      isCodeView,
      isDiscarding,
    ],
    5000
  );

  const { isLoading: isCreatingUnitTest, mutate: createUnitTestMutate } = useMutation(async () => {
    const designerState = DesignerStore.getState();
    const operationContents = await getNodeOutputOperations(designerState);

    console.log(operationContents);
    alert('Check console for unit test operationContents');
  });

  const { isLoading: isDownloadingDocument, mutate: downloadDocument } = useMutation(async () => {
    const designerState = DesignerStore.getState();
    const workflow = await serializeWorkflow(designerState);
    const docMetaData = getDocumentationMetadata(designerState.operations.operationInfo, designerState.tokens.outputTokens);
    const response = await ChatbotService().getCopilotDocumentation(
      docMetaData,
      workflow,
      environment?.armToken ? `Bearer ${environment.armToken}` : ''
    );
    if (!isSuccessResponse(response.status)) {
      alert('Failed to download document');
      return;
    }
    const queryResponse: string = response.data.properties.response;
    downloadDocumentAsFile(queryResponse);
  });

  const allInputErrors = useSelector((state: RootState) => {
    return (Object.entries(state.operations.inputParameters) ?? []).filter(
      ([id, nodeInputs]) =>
        !isNodeRemovedInCompare(state.compare, id) &&
        Object.values(nodeInputs.parameterGroups).some((parameterGroup) =>
          parameterGroup.parameters.some((parameter) => (parameter?.validationErrors?.length ?? 0) > 0)
        )
    );
  });
  const allWorkflowParameterErrors = useWorkflowParameterValidationErrors();
  const haveWorkflowParameterErrors = Object.keys(allWorkflowParameterErrors ?? {}).length > 0;
  const allSettingsErrors = useAllSettingsValidationErrors();
  const haveSettingsErrors = Object.keys(allSettingsErrors ?? {}).length > 0;
  const allConnectionErrors = useAllConnectionErrors();
  const haveConnectionErrors = Object.keys(allConnectionErrors ?? {}).length > 0;

  const haveErrors = useMemo(
    () => allInputErrors.length > 0 || haveWorkflowParameterErrors || haveSettingsErrors || haveConnectionErrors,
    [allInputErrors, haveWorkflowParameterErrors, haveSettingsErrors, haveConnectionErrors]
  );

  const saveIsDisabled =
    isDiscarding ||
    isSaving ||
    allInputErrors.length > 0 ||
    haveWorkflowParameterErrors ||
    haveSettingsErrors ||
    !designerIsDirty ||
    isMonitoringView ||
    isWorkflowEmpty ||
    ((isDesignerView || isCompareView) && !canPersistGraph);

  const isUndoDisabled = !useCanUndo();
  const isRedoDisabled = !useCanRedo();

  const ViewModeSelect = () => (
    <Card className={styles.viewModeContainer}>
      <Button
        appearance={isDesignerView ? 'primary' : 'subtle'}
        className={mergeClasses(styles.viewButton, isDesignerView ? styles.selectedButton : '')}
        size="small"
        onClick={() => {
          showDesignerView();
          dispatch(collapsePanel());
          dispatch(resetDesignerView());
        }}
      >
        Workflow
      </Button>
      <Button
        appearance={isCodeView ? 'primary' : 'subtle'}
        className={mergeClasses(styles.viewButton, isCodeView ? styles.selectedButton : '')}
        size="small"
        onClick={() => {
          showCodeView();
          dispatch(collapsePanel());
          dispatch(resetDesignerView());
        }}
      >
        Code
      </Button>
      {isDraftMode && prodWorkflow && showCompareView ? (
        <Button
          appearance={isCompareView ? 'primary' : 'subtle'}
          className={mergeClasses(styles.viewButton, isCompareView ? styles.selectedButton : '')}
          size="small"
          onClick={() => {
            showCompareView();
            dispatch(collapsePanel());
            dispatch(resetDesignerView());
          }}
        >
          Compare
        </Button>
      ) : null}
      <Button
        appearance={isMonitoringView ? 'primary' : 'subtle'}
        className={mergeClasses(styles.viewButton, isMonitoringView ? styles.selectedButton : '')}
        size="small"
        onClick={() => {
          showMonitoringView();
          dispatch(collapsePanel());
          dispatch(resetDesignerView());
        }}
      >
        Run history
      </Button>
    </Card>
  );

  const SaveButton = () => {
    const publishLoading = !autoSaving && isSaving;
    return (
      <ToolbarButton
        appearance="primary"
        disabled={saveIsDisabled}
        onClick={() => {
          if (isDesignerView || isCompareView) {
            saveWorkflowMutate(false);
          } else {
            saveWorkflowFromCodeMutate();
          }
        }}
        icon={publishLoading ? <Spinner size={'extra-tiny'} /> : undefined}
      >
        {publishLoading ? 'Publishing....' : 'Publish'}
      </ToolbarButton>
    );
  };

  const DiscardButton = () => (
    <ToolbarButton
      aria-label="Discard changes"
      icon={<UndoIcon />}
      onClick={async () => {
        discardingRef.current = true;
        setIsDiscarding(true);
        setNeedsSaved(false);
        try {
          await discard();
          setAutosaveError(undefined);
        } catch (error) {
          setNeedsSaved(needsSaved || designerIsDirty);
          console.error('Error discarding workflow:', error);
          alert('Error discarding workflow, check console for error object');
        } finally {
          discardingRef.current = false;
          setIsDiscarding(false);
        }
      }}
      disabled={isDiscarding || isSaving || isMonitoringView || isCompareView || !designerIsDirty}
    />
  );

  const DraftSaveNotification = () => {
    const [, setTick] = useState(0);

    useEffect(() => {
      if (isDraftMode && lastSavedTime) {
        const interval = setInterval(() => {
          setTick((prev) => prev + 1);
        }, 2000); // Update every 2 seconds

        return () => clearInterval(interval);
      }
    }, [lastSavedTime, isDraftMode]);

    if (isDraftMode && (isDesignerView || isCodeView)) {
      const style = { fontStyle: 'italic', fontSize: '12px' };
      const iconStyle = { fontSize: '16px' };

      if (isSaving || (needsSaved && autosaveError === undefined)) {
        return (
          <Badge appearance="ghost" color="informative" size="small" style={style} icon={<ArrowSyncFilled style={iconStyle} />}>
            {'Saving...'}
          </Badge>
        );
      }

      if (autosaveError !== undefined) {
        return (
          <Tooltip content={autosaveError} relationship="label" withArrow>
            <Badge appearance="ghost" color="danger" size="small" style={style} icon={<ErrorCircleFilled style={iconStyle} />}>
              {'Error autosaving draft'}
            </Badge>
          </Tooltip>
        );
      }

      return lastSavedTime ? (
        <Tooltip content={`Draft autosaved at: ${lastSavedTime.toLocaleTimeString()}`} relationship="label" withArrow>
          <Badge appearance="ghost" color="informative" size="small" style={style} icon={<CheckmarkCircleRegular style={iconStyle} />}>
            {getRelativeTimeString(lastSavedTime)}
          </Badge>
        </Tooltip>
      ) : null;
    }
    return null;
  };

  const OverflowMenu = () => (
    <Menu>
      <MenuTrigger>
        <ToolbarButton aria-label="More" icon={<MoreHorizontalIcon />} />
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {isDraftMode ? (
            <MenuItem disabled={!isDesignerView} onClick={() => switchWorkflowMode(false)} icon={<DocumentOnePageAddIcon />}>
              Switch to published version
            </MenuItem>
          ) : (
            <MenuItem disabled={!isDesignerView} onClick={() => switchWorkflowMode(true)} icon={<DocumentOnePageColumnsIcon />}>
              Switch to draft version
            </MenuItem>
          )}
          <MenuDivider />
          <MenuItem
            disabled={isCreatingUnitTest}
            onClick={() => createUnitTestMutate()}
            icon={isCreatingUnitTest ? <Spinner size={'extra-tiny'} /> : undefined}
          >
            Create unit test
          </MenuItem>
          <MenuDivider />
          <MenuItem
            disabled={!isDesignerView}
            onClick={() => dispatch(openPanel({ panelMode: 'WorkflowParameters' }))}
            icon={<ParametersIcon />}
          >
            Parameters
          </MenuItem>
          <MenuItem disabled={!isDesignerView} onClick={() => dispatch(openPanel({ panelMode: 'Connection' }))} icon={<ConnectionsIcon />}>
            Connections
          </MenuItem>
          <MenuItem
            disabled={!isDesignerView || !haveErrors}
            onClick={() => dispatch(openPanel({ panelMode: 'Error' }))}
            icon={<ErrorsIcon />}
          >
            Errors
          </MenuItem>
          <MenuDivider />
          <MenuItem
            disabled={haveErrors || isDownloadingDocument}
            onClick={() => downloadDocument()}
            icon={isDownloadingDocument ? <Spinner size={'extra-tiny'} /> : undefined}
          >
            Download
          </MenuItem>
          <MenuDivider />
          <MenuItem disabled={!isDesignerView || isUndoDisabled} onClick={() => dispatch(onUndoClick())} icon={<UndoIcon />}>
            Undo
          </MenuItem>
          <MenuItem disabled={!isDesignerView || isRedoDisabled} onClick={() => dispatch(onRedoClick())} icon={<RedoIcon />}>
            Redo
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );

  return (
    <>
      <Toolbar
        style={{
          borderBottom: `1px solid ${isDarkMode ? '#333333' : '#d6d6d6'}`,
          position: 'relative',
          padding: '4px 8px',
          gap: '8px',
        }}
      >
        <ViewModeSelect />
        <ToolbarButton aria-label="Assistant" icon={<ChatIcon />} disabled={!isCopilotReady} onClick={() => enableCopilot?.()}>
          Assistant
        </ToolbarButton>
        <div style={{ flexGrow: 1 }} />
        <DraftSaveNotification />
        <SaveButton />
        <DiscardButton />
        <Divider vertical style={{ flexGrow: 0 }} />
        <OverflowMenu />
      </Toolbar>
      <div
        style={{
          position: 'relative',
          top: '60px',
          left: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          height: '0px',
        }}
      >
        {!isInitialized && <Spinner size={'extra-small'} label={'Loading dynamic data...'} />}
      </div>
    </>
  );
};

const getRelativeTimeString = (savedTime: Date) => {
  const now = new Date();
  const diffMs = now.getTime() - savedTime.getTime();
  const diffSeconds = Math.floor(diffMs / 1000);
  const diffMinutes = Math.floor(diffSeconds / 60);
  const diffHours = Math.floor(diffMinutes / 60);

  if (diffHours > 0) {
    const unit = diffHours === 1 ? Common_TimeFormat.hour : Common_TimeFormat.hours;
    return Common_TimeFormat.autoSavedHours.replace('{0}', diffHours.toString()).replace('{1}', unit);
  }
  if (diffMinutes > 0) {
    return Common_TimeFormat.autoSavedMinutes.replace('{0}', Common_TimeFormat.aFew).replace('{1}', Common_TimeFormat.minutes);
  }
  return Common_TimeFormat.autoSavedSeconds.replace('{0}', Common_TimeFormat.aFew).replace('{1}', Common_TimeFormat.seconds);
};

const Common_TimeFormat = {
  /** 0 = number of seconds */
  autoSavedSeconds: 'Autosaved {0} {1} ago',
  /** 0 = number of minutes */
  autoSavedMinutes: 'Autosaved {0} {1} ago',
  /** 0 = number of hours */
  autoSavedHours: 'Autosaved {0} {1} ago',
  aFew: 'a few',
  second: 'second',
  seconds: 'seconds',
  minute: 'minute',
  minutes: 'minutes',
  hour: 'hour',
  hours: 'hours',
};
