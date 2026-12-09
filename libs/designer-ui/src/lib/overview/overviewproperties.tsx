import { Label, Link, Pivot, PivotItem } from '@fluentui/react';
import { Text } from '@fluentui/react-components';
import { getCallbackUrl, getIsCallbackUrlSupported } from '@microsoft/logic-apps-shared';
import type { CallbackInfo, LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { useOverviewStyles } from './styles';

export interface OverviewPropertiesProps {
  callbackInfo?: CallbackInfo;
  name: string;
  operationOptions?: string;
  statelessRunMode?: string;
  stateType: string;
  kind?: string;
  triggerName?: string;
  definition?: LogicAppsV2.WorkflowDefinition;
  isCallbackUrlSupported?: boolean;
  agentUrl?: string;
  agentApiKey?: string;
  isWorkflowRuntimeRunning?: boolean;
}

export const OverviewProperties: React.FC<OverviewPropertiesProps> = ({
  callbackInfo,
  name,
  operationOptions,
  statelessRunMode,
  stateType,
  definition,
  isCallbackUrlSupported,
  agentUrl,
  agentApiKey,
  isWorkflowRuntimeRunning,
}) => {
  const intl = useIntl();
  const styles = useOverviewStyles();
  const callbackUrl = useMemo(() => {
    const callbackSupported = isCallbackUrlSupported ?? (definition ? getIsCallbackUrlSupported(definition).isCallbackUrlSupported : false);
    return callbackSupported ? getCallbackUrl(callbackInfo) : undefined;
  }, [callbackInfo, definition, isCallbackUrlSupported]);

  const Resources = {
    CALLBACK_URL: intl.formatMessage({
      defaultMessage: 'Callback URL:',
      id: 'woJQhv',
      description: 'Label text for callback URL',
    }),
    AGENT_URL: intl.formatMessage({
      defaultMessage: 'Agent URL:',
      id: 'h4Uo8Z',
      description: 'Label text for agent URL',
    }),
    AGENT_API_KEY: intl.formatMessage({
      defaultMessage: 'Agent Key:',
      id: 'w0pNyJ',
      description: 'Label text for agent key',
    }),
    FLOW_STATE_TYPE: intl.formatMessage({
      defaultMessage: 'State type:',
      id: 'Bn8iTS',
      description: 'Label text for workflow state type (Stateless or Stateful)',
    }),
    STATELESS_RUN_MODE: intl.formatMessage({
      defaultMessage: 'Stateless run mode:',
      id: 'lgs5sf',
      description: 'label text for stateless run mode',
    }),
    WORKFLOW_NAME: intl.formatMessage({
      defaultMessage: 'Name:',
      id: 'JnlcZQ',
      description: 'Label text for workflow name',
    }),
    WORKFLOW_OPERATION_OPTIONS: intl.formatMessage({
      defaultMessage: 'Operation options:',
      id: 'OFKZzQ',
      description: 'Label text for workflow operation options',
    }),
    WORKFLOW_PROPERTIES: intl.formatMessage({
      defaultMessage: 'Workflow properties',
      id: 'OMuMCI',
      description: 'Header text for workflow properties',
    }),
  };

  return (
    <Pivot>
      <PivotItem headerText={Resources.WORKFLOW_PROPERTIES}>
        <div className={styles.workflowProperties}>
          <Label>
            <Text>{Resources.WORKFLOW_NAME}</Text>
            <Text>{name}</Text>
          </Label>
          <Label>
            <Text>{Resources.FLOW_STATE_TYPE}</Text>
            <Text>{stateType}</Text>
          </Label>
          {operationOptions ? (
            <Label>
              <Text>{Resources.WORKFLOW_OPERATION_OPTIONS}</Text>
              <Text>{operationOptions}</Text>
            </Label>
          ) : null}
          {statelessRunMode ? (
            <Label>
              <Text>{Resources.STATELESS_RUN_MODE}</Text>
              <Text>{statelessRunMode}</Text>
            </Label>
          ) : null}
          {callbackUrl ? (
            <Label>
              <Text>{Resources.CALLBACK_URL}</Text>
              <div>
                <Link as="a" href={callbackUrl} rel="noopener" target="_blank">
                  {callbackUrl}
                </Link>
              </div>
            </Label>
          ) : null}
          {isWorkflowRuntimeRunning && agentUrl ? (
            <>
              <Label>
                <Text>{Resources.AGENT_URL}</Text>
                <div>
                  <Link as="a" href={agentUrl} rel="noopener" target="_blank">
                    {agentUrl}
                  </Link>
                </div>
              </Label>
              <Label>
                <Text>{Resources.AGENT_API_KEY}</Text>
                <Text style={{ overflow: 'auto' }}>{agentApiKey ?? '--'}</Text>
              </Label>
            </>
          ) : null}
        </div>
      </PivotItem>
    </Pivot>
  );
};
