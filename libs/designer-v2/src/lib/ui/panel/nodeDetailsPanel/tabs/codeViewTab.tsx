import constants from '../../../../common/constants';
import { serializeOperation } from '../../../../core/actions/bjsworkflow/serializer';
import { updateNodeFromCodeView } from '../../../../core/actions/bjsworkflow/updateNodeFromCodeView';
import { useCompareLabels, useIsCompareView, useNodeCompareData } from '../../../../core/state/compare';
import { useReadOnly, useEditableCodeViewEnabled } from '../../../../core/state/designerOptions/designerOptionsSelectors';
import { useActionMetadata } from '../../../../core/state/workflow/workflowSelectors';
import type { AppDispatch, RootState } from '../../../../core/store';
import { findOperationInDefinition } from '../../../../core/utils/compare';
import { CompareStatusIcon } from '../../../CustomNodes/components/card/cardCompareStatusBadge';
import { useCodeViewCompareStyles } from './codeViewTab.styles';
import { mergeClasses } from '@fluentui/react-components';
import type { PanelTabFn, PanelTabProps } from '@microsoft/designer-ui';
import { EditableCodeView, Peek } from '@microsoft/designer-ui';
import { isNullOrEmpty } from '@microsoft/logic-apps-shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useSelector, useStore } from 'react-redux';

export const CodeViewTab: React.FC<PanelTabProps> = (props) => {
  const { nodeId } = props;
  const intl = useIntl();
  const dispatch = useDispatch<AppDispatch>();
  const compareStyles = useCodeViewCompareStyles();
  const readOnly = useReadOnly();
  const editableCodeViewEnabled = useEditableCodeViewEnabled();
  const isCompareView = useIsCompareView();
  const { beforeLabel, afterLabel } = useCompareLabels();
  const nodeCompareData = useNodeCompareData(nodeId);
  const baselineWorkflow = useSelector((state: RootState) => state.compare?.baselineWorkflow);
  const originalDefinition = useSelector((state: RootState) => state.workflow?.originalDefinition);
  const compareDiffRevision = useSelector((state: RootState) => state.compare?.diffRevision ?? 0);
  const workflowChangeCount = useSelector((state: RootState) => state.workflow?.changeCount ?? 0);
  const showCompareDiff = Boolean(isCompareView && nodeCompareData && nodeCompareData.status !== 'unchanged');
  const isRemovedInCompare = showCompareDiff && nodeCompareData?.status === 'removed';
  const cleanDraftOperation = useMemo(
    () =>
      isCompareView && !isRemovedInCompare && originalDefinition
        ? findOperationInDefinition(originalDefinition, nodeId)?.operation
        : undefined,
    [isCompareView, isRemovedInCompare, nodeId, originalDefinition]
  );
  const nodeMetaData = useActionMetadata(nodeId) as any;
  // Read the store directly so that each (re)serialization—including the refetch after a
  // save—reflects the latest state rather than a snapshot captured at render time.
  const store = useStore<RootState>();
  const queryData = useQuery(
    [
      'serialization',
      {
        nodeId,
        compareAfter: showCompareDiff ? nodeCompareData?.after : undefined,
        compareDiffRevision: showCompareDiff ? compareDiffRevision : undefined,
        workflowChangeCount: showCompareDiff ? workflowChangeCount : undefined,
      },
    ],
    () => serializeOperation(store.getState(), nodeId),
    {
      enabled: !isRemovedInCompare && !cleanDraftOperation,
      retry: false,
      cacheTime: 0,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );

  const serializedContent = useMemo(() => {
    const resolvedOperation = cleanDraftOperation ?? queryData.data;
    return JSON.stringify(isNullOrEmpty(resolvedOperation) ? { inputs: nodeMetaData?.inputs ?? {} } : resolvedOperation, null, 2);
  }, [cleanDraftOperation, queryData.data, nodeMetaData?.inputs]);

  const { compareBeforeText, compareAfterText } = useMemo(() => {
    if (!showCompareDiff || !nodeCompareData) {
      return { compareBeforeText: '', compareAfterText: '' };
    }
    // Resolve complete definitions (preserving nested scope actions/cases/else/tools)
    // instead of the stripped comparison summaries stored on nodeCompareData.
    // For After, read from the clean Draft originalDefinition so removed ghost children
    // merged into the Compare display graph are never serialized as still present.
    const fullBefore =
      baselineWorkflow?.definition && nodeCompareData.before
        ? (findOperationInDefinition(baselineWorkflow.definition, nodeId)?.operation ?? nodeCompareData.before)
        : nodeCompareData.before;
    const fullAfter = isRemovedInCompare
      ? undefined
      : (cleanDraftOperation ?? (isNullOrEmpty(queryData.data) ? nodeCompareData.after : queryData.data));
    return {
      compareBeforeText: fullBefore ? JSON.stringify(fullBefore, null, 2) : '',
      compareAfterText: fullAfter ? JSON.stringify(fullAfter, null, 2) : '',
    };
  }, [baselineWorkflow?.definition, cleanDraftOperation, isRemovedInCompare, nodeCompareData, nodeId, queryData.data, showCompareDiff]);

  const [editedContent, setEditedContent] = useState<string>(serializedContent);
  const [isSaving, setIsSaving] = useState(false);

  // Re-sync the editor when the underlying serialization changes (e.g. node switch, external edits).
  useEffect(() => {
    setEditedContent(serializedContent);
  }, [serializedContent]);

  const isDirty = editedContent !== serializedContent;

  const validationError = useMemo(() => {
    if (!isDirty) {
      return undefined;
    }
    try {
      JSON.parse(editedContent);
      return undefined;
    } catch {
      return intl.formatMessage({
        defaultMessage: 'Invalid JSON. Fix the errors before saving.',
        id: 'eaI2mF',
        description: 'Validation error shown when the edited action code is not valid JSON',
      });
    }
  }, [editedContent, isDirty, intl]);

  const labels = useMemo(
    () => ({
      save: intl.formatMessage({ defaultMessage: 'Save', id: 'SUqh1Y', description: 'Button to save the edited action code' }),
      saving: intl.formatMessage({
        defaultMessage: 'Saving…',
        id: 'OMW+Rg',
        description: 'Label shown while saving the edited action code',
      }),
      discard: intl.formatMessage({
        defaultMessage: 'Discard',
        id: 'kWpQvf',
        description: 'Button to discard edits made to the action code',
      }),
    }),
    [intl]
  );

  const handleDiscard = useCallback(() => {
    setEditedContent(serializedContent);
  }, [serializedContent]);

  const handleSave = useCallback(async () => {
    if (validationError) {
      return;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(editedContent);
    } catch {
      return;
    }
    setIsSaving(true);
    try {
      await dispatch(updateNodeFromCodeView({ nodeId, serializedOperation: parsed })).unwrap();
      await queryData.refetch();
    } finally {
      setIsSaving(false);
    }
  }, [dispatch, editedContent, nodeId, queryData, validationError]);

  if (showCompareDiff && nodeCompareData && nodeCompareData.status !== 'unchanged') {
    const status = nodeCompareData.status;
    const statusText =
      status === 'added'
        ? intl.formatMessage(
            {
              defaultMessage: 'Added in {afterLabel}',
              id: 'fKMxBi',
              description: 'Compare code preview banner label for an added node',
            },
            { afterLabel }
          )
        : status === 'removed'
          ? intl.formatMessage(
              {
                defaultMessage: 'Removed from {afterLabel}',
                id: 'mCJLgJ',
                description: 'Compare code preview banner label for a removed node',
              },
              { afterLabel }
            )
          : intl.formatMessage(
              {
                defaultMessage: 'Modified in {afterLabel}',
                id: 'haf6rW',
                description: 'Compare code preview banner label for a modified node',
              },
              { afterLabel }
            );

    const beforeLegend = intl.formatMessage(
      {
        defaultMessage: '- {beforeLabel}',
        id: 'OKWnda',
        description: 'Legend label indicating removed/before lines from the baseline version',
      },
      { beforeLabel }
    );

    const afterLegend = intl.formatMessage(
      {
        defaultMessage: '+ {afterLabel}',
        id: '5dNg73',
        description: 'Legend label indicating added/after lines from the target version',
      },
      { afterLabel }
    );

    const headerStatusClass =
      status === 'added' ? compareStyles.headerAdded : status === 'removed' ? compareStyles.headerRemoved : compareStyles.headerModified;

    const badgeStatusClass =
      status === 'added' ? compareStyles.badgeAdded : status === 'removed' ? compareStyles.badgeRemoved : compareStyles.badgeModified;

    return (
      <div className={compareStyles.root} data-testid="msla-code-view-compare-diff">
        <div className={mergeClasses(compareStyles.header, headerStatusClass)}>
          <div className={compareStyles.headerStatus}>
            <span className={mergeClasses(compareStyles.statusBadge, badgeStatusClass)} aria-hidden="true">
              <CompareStatusIcon status={status} size={11} />
            </span>
            <span className={compareStyles.statusLabel}>{statusText}</span>
          </div>
          <div className={compareStyles.legend}>
            {status !== 'added' ? <span className={compareStyles.legendBefore}>{beforeLegend}</span> : null}
            {status !== 'removed' ? <span className={compareStyles.legendAfter}>{afterLegend}</span> : null}
          </div>
        </div>
        <div className={compareStyles.peekContainer} data-testid="msla-compare-code-diff">
          <Peek input={compareAfterText} originalValue={compareBeforeText} showDiff />
        </div>
      </div>
    );
  }

  if (!cleanDraftOperation && queryData.isLoading) {
    return <Peek input={'Loading ...'} />;
  }

  if (isCompareView || readOnly || !editableCodeViewEnabled) {
    return <Peek input={serializedContent} />;
  }

  return (
    <EditableCodeView
      value={editedContent}
      onChange={setEditedContent}
      onSave={handleSave}
      onDiscard={handleDiscard}
      isDirty={isDirty}
      isSaving={isSaving}
      errorMessage={validationError}
      labels={labels}
    />
  );
};

export const codeViewTab: PanelTabFn = (intl, props) => ({
  id: constants.PANEL_TAB_NAMES.CODE_VIEW,
  title: intl.formatMessage({
    defaultMessage: 'Code preview',
    id: 'fAty0o',
    description: 'The tab label for the code view tab on the operation panel',
  }),
  description: intl.formatMessage({
    defaultMessage: 'Code view tab',
    id: '2On4Xu',
    description: 'An accessibility label that describes the code view tab',
  }),
  visible: true,
  content: <CodeViewTab {...props} />,
  order: 3,
  icon: 'Info',
});
