import { selectRenderedWorkflow } from '../../state/DesignerSlice';
import type { AppDispatch, RootState } from '../../state/store';
import { Badge, Dropdown, Option, Text, makeStyles, tokens } from '@fluentui/react-components';
import { LockClosedRegular } from '@fluentui/react-icons';
import { useDispatch, useSelector } from 'react-redux';
import { useIntl } from 'react-intl';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    alignItems: 'end',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalL,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalL}`,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  workflowPicker: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
    minWidth: '326px',
  },
  providerDetails: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalM,
  },
  providerName: {
    color: tokens.colorNeutralForeground2,
  },
  status: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalL}`,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    color: tokens.colorNeutralForeground2,
  },
  stale: {
    color: tokens.colorPaletteYellowForeground2,
  },
});

export const RenderedWorkflowHeader = () => {
  const styles = useStyles();
  const intl = useIntl();
  const dispatch: AppDispatch = useDispatch();
  const panelMetadata = useSelector((state: RootState) => state.designer.panelMetaData);
  const workflows = panelMetadata?.renderedWorkflows ?? [];
  const selectedWorkflowName = panelMetadata?.workflowName ?? workflows[0]?.name;
  const source = panelMetadata?.renderedWorkflowSource;
  const providerName = source?.providerTypeName.split('.').at(-1) ?? source?.providerTypeName ?? '';

  if (!source || workflows.length === 0) {
    return null;
  }

  return (
    <>
      <div className={styles.root}>
        <div className={styles.workflowPicker}>
          <Text size={200}>
            {intl.formatMessage({
              defaultMessage: 'Workflow',
              id: 'euRQPE',
              description: 'Label for the rendered workflow selector.',
            })}
          </Text>
          <Dropdown
            aria-label={intl.formatMessage({
              defaultMessage: 'Rendered workflow',
              id: 'PL85ml',
              description: 'Accessible label for the rendered workflow selector.',
            })}
            value={selectedWorkflowName}
            selectedOptions={selectedWorkflowName ? [selectedWorkflowName] : []}
            onOptionSelect={(_, data) => {
              if (data.optionValue) {
                dispatch(selectRenderedWorkflow(data.optionValue));
              }
            }}
          >
            {workflows.map((workflow) => (
              <Option key={workflow.name} value={workflow.name}>
                {workflow.name}
              </Option>
            ))}
          </Dropdown>
        </div>
        <div className={styles.providerDetails}>
          <Text className={styles.providerName}>{providerName}</Text>
          <Badge appearance="outline" icon={<LockClosedRegular />}>
            {intl.formatMessage({
              defaultMessage: 'Read-only',
              id: '7F6B5e',
              description: 'Badge indicating that rendered workflows cannot be edited.',
            })}
          </Badge>
        </div>
      </div>
      <div className={styles.status}>
        <Text className={source.sourceIsNewerThanBuild ? styles.stale : undefined}>
          {source.sourceIsNewerThanBuild
            ? intl.formatMessage({
                defaultMessage: 'The source has changed since the last successful build. Build the project to refresh this view.',
                id: 'T/F7zG',
                description: 'Warning shown when rendered workflow source is newer than the build.',
              })
            : intl.formatMessage({
                defaultMessage: 'Generated from the last successful build. Edit the source to make changes.',
                id: 'KflP4r',
                description: 'Status shown below a rendered read-only workflow.',
              })}
        </Text>
      </div>
    </>
  );
};
