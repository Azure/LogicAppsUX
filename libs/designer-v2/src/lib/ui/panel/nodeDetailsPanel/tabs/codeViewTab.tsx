import constants from '../../../../common/constants';
import { serializeOperation } from '../../../../core/actions/bjsworkflow/serializer';
import { updateNodeFromCodeView } from '../../../../core/actions/bjsworkflow/updateNodeFromCodeView';
import { useIsCompareView, useNodeCompareData } from '../../../../core/state/compare';
import { useReadOnly, useEditableCodeViewEnabled } from '../../../../core/state/designerOptions/designerOptionsSelectors';
import { useActionMetadata } from '../../../../core/state/workflow/workflowSelectors';
import type { AppDispatch, RootState } from '../../../../core/store';
import { computeLineDiff } from '../../../../core/utils/compare';
import { CompareStatusIcon } from '../../../CustomNodes/components/card/cardCompareStatusBadge';
import { useCodeViewCompareStyles } from './codeViewTab.styles';
import { mergeClasses } from '@fluentui/react-components';
import type { PanelTabFn, PanelTabProps } from '@microsoft/designer-ui';
import { EditableCodeView, Peek } from '@microsoft/designer-ui';
import { isNullOrEmpty } from '@microsoft/logic-apps-shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useStore } from 'react-redux';

export const CodeViewTab: React.FC<PanelTabProps> = (props) => {
  const { nodeId } = props;
  const intl = useIntl();
  const dispatch = useDispatch<AppDispatch>();
  const compareStyles = useCodeViewCompareStyles();
  const readOnly = useReadOnly();
  const editableCodeViewEnabled = useEditableCodeViewEnabled();
  const isCompareView = useIsCompareView();
  const nodeCompareData = useNodeCompareData(nodeId);
  const showCompareDiff = Boolean(isCompareView && nodeCompareData && nodeCompareData.status !== 'unchanged');
  const nodeMetaData = useActionMetadata(nodeId) as any;
  // Read the store directly so that each (re)serialization—including the refetch after a
  // save—reflects the latest state rather than a snapshot captured at render time.
  const store = useStore<RootState>();
  const queryData = useQuery(['serialization', { nodeId }], () => serializeOperation(store.getState(), nodeId), {
    enabled: !showCompareDiff,
    retry: false,
    cacheTime: 0,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const serializedContent = useMemo(
    () => JSON.stringify(isNullOrEmpty(queryData.data) ? { inputs: nodeMetaData?.inputs ?? {} } : queryData.data, null, 2),
    [queryData.data, nodeMetaData?.inputs]
  );

  const compareDiffLines = useMemo(() => {
    if (!showCompareDiff || !nodeCompareData) {
      return [];
    }
    const beforeText = nodeCompareData.before ? JSON.stringify(nodeCompareData.before, null, 2) : '';
    const afterText = nodeCompareData.after ? JSON.stringify(nodeCompareData.after, null, 2) : '';
    return computeLineDiff(beforeText, afterText);
  }, [nodeCompareData, showCompareDiff]);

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
        ? intl.formatMessage({
            defaultMessage: 'Added in draft',
            id: 'f0uIKZ',
            description: 'Compare code preview banner label for an added node',
          })
        : status === 'removed'
          ? intl.formatMessage({
              defaultMessage: 'Removed from draft',
              id: 'ETbRAv',
              description: 'Compare code preview banner label for a removed node',
            })
          : intl.formatMessage({
              defaultMessage: 'Modified in draft',
              id: 'PFAyuI',
              description: 'Compare code preview banner label for a modified node',
            });

    const beforeLegend = intl.formatMessage({
      defaultMessage: '- Production',
      id: 'DHVAUR',
      description: 'Legend label indicating removed/before lines from production',
    });

    const afterLegend = intl.formatMessage({
      defaultMessage: '+ Draft',
      id: 'Rw52fy',
      description: 'Legend label indicating added/after lines from draft',
    });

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
        <div className={compareStyles.diffContainer} data-testid="msla-compare-code-diff">
          {compareDiffLines.map((line, index) => (
            <div
              key={index}
              className={mergeClasses(
                compareStyles.diffLine,
                line.kind === 'added'
                  ? compareStyles.diffLineAdded
                  : line.kind === 'removed'
                    ? compareStyles.diffLineRemoved
                    : compareStyles.diffLineUnchanged
              )}
            >
              <span
                className={mergeClasses(
                  compareStyles.diffPrefix,
                  line.kind === 'added'
                    ? compareStyles.diffPrefixAdded
                    : line.kind === 'removed'
                      ? compareStyles.diffPrefixRemoved
                      : undefined
                )}
              >
                {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
              </span>
              <span>{line.text}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (queryData.isLoading) {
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
