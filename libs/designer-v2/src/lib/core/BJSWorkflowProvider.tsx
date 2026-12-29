import type { Workflow } from '../common/models/workflow';
import { ProviderWrappedContext } from './ProviderWrappedContext';
import { recomputeCompareDiff } from './actions/bjsworkflow/compareRevert';
import { initializeDynamicDataInNodes } from './actions/bjsworkflow/operationdeserializer';
import { initializeGraphState, invalidateGraphLoadGeneration, useIsActiveGraphMetadataReady } from './parsers/ParseReduxAction';
import { useIsCompareEditable } from './state/compare/compareSelectors';
import type { CompareLabels } from './state/compare/compareSlice';
import type { CustomCodeState } from './state/customcode/customcodeInterfaces';
import { initCustomCode, restoreCustomCodeState } from './state/customcode/customcodeSlice';
import {
  useAreDesignerOptionsInitialized,
  useAreServicesInitialized,
  useHostReadOnly,
  useMonitoringView,
} from './state/designerOptions/designerOptionsSelectors';
import { initializeServices } from './state/designerOptions/designerOptionsSlice';
import { resetNodesLoadStatus, resetWorkflowState } from './state/global';
import { useNodesInitialized } from './state/operation/operationSelector';
import { setWorkflowKind, setRunInstance, setHasUnsupportedMultipleTriggers, initWorkflowSpec } from './state/workflow/workflowSlice';
import type { AppDispatch, RootState } from './store';
import { parseWorkflowKind } from './utils/workflow';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { hasMultipleTriggers, LoggerService, LogEntryLevel } from '@microsoft/logic-apps-shared';
import { useCustomCompareEffect } from '@react-hookz/web';
import isEqual from 'lodash.isequal';
import type React from 'react';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { isCancelledError, useQuery } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import { clearPanel, initRunInPanel, setIsPanelLoading } from './state/panel/panelSlice';
import { initializeDiscoveryPanelFavoriteOperations } from './actions/bjsworkflow/initialize';
import { clearAllErrors } from './state/operation/operationMetadataSlice';

// Read synchronously (during render) rather than via a Redux selector so a multi-trigger workflow
// is known to Designer on the very same render pass in which BJSWorkflowProvider receives it --
// before any child (e.g. DesignerReactFlow) can mount. The equivalent Redux field
// (hasUnsupportedMultipleTriggers, set in the effect below) only updates one render/effect cycle
// later, which is late enough for the canvas to mount-then-unmount, or -- on a workflow switch
// within the same DesignerProvider instance -- to briefly render the previous workflow's graph.
const MultiTriggerContext = createContext(false);

/** True as soon as BJSWorkflowProvider receives a workflow definition with more than one trigger. */
export const useIsUnsupportedMultipleTriggers = (): boolean => useContext(MultiTriggerContext);

export interface BJSWorkflowProviderProps {
  // used to force a workflow rerender when switching from code view
  workflowId?: string;
  workflow: Workflow;
  /** Optional baseline (e.g., production) workflow to compare against the current draft workflow. */
  compareWorkflow?: Workflow;
  /** Enables combined draft-vs-prod compare view when `compareWorkflow` is provided. Defaults to `Boolean(compareWorkflow)`. */
  isCompareView?: boolean;
  /** Optional display labels for the baseline (`beforeLabel`, default "Production") and target (`afterLabel`, default "Draft") versions in compare view. */
  compareLabels?: CompareLabels;
  customCode?: Record<string, string>;
  /** Consumes a staged custom-code snapshot before reloading the Draft graph. */
  takeRestoredCustomCode?: (definition: Workflow['definition']) => CustomCodeState | undefined;
  runInstance?: LogicAppsV2.RunInstanceDefinition | null;
  children?: React.ReactNode;
  appSettings?: Record<string, any>;
  isMultiVariableEnabled?: boolean;
  /** A host acknowledgement of a workflow already hydrated and applied to this editor. */
  externallyAppliedWorkflow?: Workflow;
}

const CompareEditWatcher: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const isGraphMetadataReady = useIsActiveGraphMetadataReady();
  const workflowChangeCount = useSelector((state: RootState) => state.workflow.changeCount);
  const workflowOperations = useSelector((state: RootState) => state.workflow.operations);
  const workflowIdReplacements = useSelector((state: RootState) => state.workflow.idReplacements);
  const operationsInputParameters = useSelector((state: RootState) => state.operations.inputParameters);
  const operationsSettings = useSelector((state: RootState) => state.operations.settings);
  const operationsStaticResults = useSelector((state: RootState) => state.operations.staticResults);
  const workflowParametersChangeCount = useSelector((state: RootState) => state.workflowParameters.changeCount);
  const notesState = useSelector((state: RootState) => state.notes.notes);
  const connectionsMapping = useSelector((state: RootState) => state.connections.connectionsMapping);
  const connectionReferences = useSelector((state: RootState) => state.connections.connectionReferences);
  const customCodeFiles = useSelector((state: RootState) => state.customCode.files);
  const lastSnapshotRef = useRef<{
    workflowChangeCount: number;
    workflowOperations: RootState['workflow']['operations'];
    workflowIdReplacements: RootState['workflow']['idReplacements'];
    operationsInputParameters: RootState['operations']['inputParameters'];
    operationsSettings: RootState['operations']['settings'];
    operationsStaticResults: RootState['operations']['staticResults'];
    workflowParametersChangeCount: number;
    notesState: RootState['notes']['notes'];
    connectionsMapping: RootState['connections']['connectionsMapping'];
    connectionReferences: RootState['connections']['connectionReferences'];
    customCodeFiles: RootState['customCode']['files'];
  } | null>(null);

  useEffect(() => {
    const currentSnapshot = {
      workflowChangeCount,
      workflowOperations,
      workflowIdReplacements,
      operationsInputParameters,
      operationsSettings,
      operationsStaticResults,
      workflowParametersChangeCount,
      notesState,
      connectionsMapping,
      connectionReferences,
      customCodeFiles,
    };

    if (!lastSnapshotRef.current) {
      lastSnapshotRef.current = currentSnapshot;
      return;
    }

    const prev = lastSnapshotRef.current;
    const hasChanged =
      prev.workflowChangeCount !== currentSnapshot.workflowChangeCount ||
      prev.workflowOperations !== currentSnapshot.workflowOperations ||
      prev.workflowIdReplacements !== currentSnapshot.workflowIdReplacements ||
      prev.operationsInputParameters !== currentSnapshot.operationsInputParameters ||
      prev.operationsSettings !== currentSnapshot.operationsSettings ||
      prev.operationsStaticResults !== currentSnapshot.operationsStaticResults ||
      prev.workflowParametersChangeCount !== currentSnapshot.workflowParametersChangeCount ||
      prev.notesState !== currentSnapshot.notesState ||
      prev.connectionsMapping !== currentSnapshot.connectionsMapping ||
      prev.connectionReferences !== currentSnapshot.connectionReferences ||
      prev.customCodeFiles !== currentSnapshot.customCodeFiles;

    if (!hasChanged || !isGraphMetadataReady) {
      return;
    }

    const timer = window.setTimeout(() => {
      lastSnapshotRef.current = currentSnapshot;
      dispatch(recomputeCompareDiff());
    }, 100);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    dispatch,
    isGraphMetadataReady,
    workflowChangeCount,
    workflowOperations,
    workflowIdReplacements,
    operationsInputParameters,
    operationsSettings,
    operationsStaticResults,
    workflowParametersChangeCount,
    notesState,
    connectionsMapping,
    connectionReferences,
    customCodeFiles,
  ]);

  return null;
};

const DataProviderInner: React.FC<BJSWorkflowProviderProps> = ({
  workflowId,
  workflow,
  compareWorkflow,
  isCompareView,
  compareLabels,
  children,
  runInstance,
  customCode,
  takeRestoredCustomCode,
  appSettings,
  isMultiVariableEnabled,
  externallyAppliedWorkflow,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const connectionService = useContext(ProviderWrappedContext)?.connectionService;

  const isHostReadOnly = useHostReadOnly();
  const isMonitoringView = useMonitoringView();
  const initialized = useRef(false);
  const acknowledgedWorkflow = useRef<Workflow>();
  const lastValidatedConnectionService = useRef(connectionService);

  const effectiveCompareWorkflow = useMemo(() => (isCompareView === false ? undefined : compareWorkflow), [compareWorkflow, isCompareView]);
  const isCompareActive = Boolean(effectiveCompareWorkflow);
  const prevCompareActive = useRef(isCompareActive);
  const prevWorkflowId = useRef(workflowId);
  const lastInitializedCustomCode = useRef(customCode);

  // Computed synchronously during render (not in the effect below) and exposed via context so
  // Designer can pick the fallback on its very first render for this workflow -- see
  // useIsUnsupportedMultipleTriggers's doc comment for why the Redux-effect-derived flag is too late.
  const isUnsupportedMultipleTriggers = useMemo(
    () => hasMultipleTriggers(workflow?.definition) || (isCompareActive && hasMultipleTriggers(effectiveCompareWorkflow?.definition)),
    [workflow, isCompareActive, effectiveCompareWorkflow]
  );

  // Workflow schemas may define a non-callable property named toString, which breaks the default deep comparator.
  useCustomCompareEffect(
    () => {
      const compareToggled = prevCompareActive.current !== isCompareActive;
      const isSameWorkflow = prevWorkflowId.current === workflowId;
      const shouldPreserveCustomCodeEdits =
        initialized.current && compareToggled && isSameWorkflow && isEqual(lastInitializedCustomCode.current, customCode);
      prevCompareActive.current = isCompareActive;
      prevWorkflowId.current = workflowId;

      const alreadyApplied =
        initialized.current &&
        !compareToggled &&
        !isCompareActive &&
        !isUnsupportedMultipleTriggers &&
        externallyAppliedWorkflow &&
        acknowledgedWorkflow.current !== externallyAppliedWorkflow &&
        workflow.definition === externallyAppliedWorkflow.definition;
      initialized.current = true;
      acknowledgedWorkflow.current = externallyAppliedWorkflow;
      if (alreadyApplied) {
        return;
      }
      // Graph initialization already validates this service; do not repeat it in the service-only effect.
      lastValidatedConnectionService.current = connectionService;

      // Neither the Consumption nor Standard designer/monitoring experiences support workflow definitions
      // with more than one trigger. Detect this before initializing any graph/designer state so the
      // canvas is never rendered against unsupported data (see BJSDeserializer's RENDER_MULTIPLE_TRIGGERS
      // guard, which this pre-check is intended to make unreachable in the normal designer flow).
      if (isUnsupportedMultipleTriggers) {
        invalidateGraphLoadGeneration();
        // Clear any graph/operation/panel-selection state left over from a previously-loaded workflow in
        // this same DesignerProvider instance (e.g. switching from code view back to designer view after
        // editing in a second trigger, without the id/workflowId changing). Without this, the canvas
        // itself is correctly replaced by the unsupported-designer message, but shell components that stay
        // mounted (PanelRoot, CanvasFinder, KindChangeDialog) would keep operating on stale data from the
        // prior workflow instead of a clean/empty baseline, since initializeGraphState -- which normally
        // overwrites that state -- is never dispatched for multi-trigger workflows.
        dispatch(resetWorkflowState());
      }

      if (compareToggled) {
        invalidateGraphLoadGeneration();
        dispatch(clearPanel());
        dispatch(resetNodesLoadStatus());
      }

      dispatch(setIsPanelLoading(false));
      dispatch(clearAllErrors());
      dispatch(initWorkflowSpec('BJS'));
      dispatch(setWorkflowKind(parseWorkflowKind(workflow?.kind)));
      dispatch(setRunInstance(runInstance ?? null));
      dispatch(initRunInPanel(runInstance ?? null));
      const restoredCustomCode = isMonitoringView ? undefined : takeRestoredCustomCode?.(workflow.definition);
      if (restoredCustomCode) {
        lastInitializedCustomCode.current = customCode;
        dispatch(restoreCustomCodeState(restoredCustomCode));
      } else if (!shouldPreserveCustomCodeEdits) {
        lastInitializedCustomCode.current = customCode;
        dispatch(initCustomCode(customCode));
      }
      dispatch(setHasUnsupportedMultipleTriggers(isUnsupportedMultipleTriggers));

      if (!isUnsupportedMultipleTriggers) {
        dispatch(
          initializeGraphState({
            workflowDefinition: workflow,
            runInstance,
            isMultiVariableEnabled,
            compareWorkflow: effectiveCompareWorkflow,
            compareLabels,
          })
        );
      }
    },
    [
      workflowId,
      runInstance,
      workflow,
      effectiveCompareWorkflow,
      isCompareActive,
      compareLabels,
      customCode,
      takeRestoredCustomCode,
      isHostReadOnly,
      isMonitoringView,
      isUnsupportedMultipleTriggers,
      externallyAppliedWorkflow,
    ],
    isEqual
  );

  useEffect(
    () => () => {
      invalidateGraphLoadGeneration();
    },
    []
  );

  useEffect(() => {
    if (lastValidatedConnectionService.current === connectionService) {
      return;
    }
    lastValidatedConnectionService.current = connectionService;
    if (isUnsupportedMultipleTriggers) {
      return;
    }

    // Revalidate current nodes without rebuilding the graph or discarding unsaved inputs.
    dispatch(async (innerDispatch, getState) => {
      try {
        await initializeDynamicDataInNodes(getState as () => RootState, innerDispatch);
      } catch (error) {
        if (!isCancelledError(error)) {
          LoggerService().log({
            level: LogEntryLevel.Error,
            area: 'BJSWorkflowProvider:ConnectionValidation',
            message: `Failed to refresh connection validation: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    });
  }, [dispatch, connectionService, isUnsupportedMultipleTriggers]);

  const isCompareEditable = useIsCompareEditable();
  const nodesInitialized = useNodesInitialized();

  // Store app settings in query to access outside of functional components
  useQuery({
    queryKey: ['appSettings'],
    initialData: appSettings,
    queryFn: () => {
      return appSettings ?? null;
    },
  });

  return (
    <MultiTriggerContext.Provider value={isUnsupportedMultipleTriggers}>
      {isCompareEditable && nodesInitialized ? <CompareEditWatcher /> : null}
      {children}
    </MultiTriggerContext.Provider>
  );
};

export const BJSWorkflowProvider: React.FC<BJSWorkflowProviderProps> = (props) => {
  const wrapped = useContext(ProviderWrappedContext);
  const dispatch = useDispatch<AppDispatch>();
  const servicesInitialized = useAreServicesInitialized();
  const designerOptionsInitialized = useAreDesignerOptionsInitialized();

  if (!wrapped) {
    throw new Error('BJSWorkflowProvider must be used inside of a DesignerProvider');
  }

  // Register services in a layout effect so replacement happens before child passive graph initialization effects run.
  useLayoutEffect(() => {
    dispatch(initializeServices(wrapped));
  }, [dispatch, wrapped]);

  useEffect(() => {
    initializeDiscoveryPanelFavoriteOperations(dispatch);
  }, [dispatch]);

  if (!designerOptionsInitialized || !servicesInitialized) {
    return null;
  }

  return <DataProviderInner {...props} />;
};
