// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import * as assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { classifyCreateWorkspaceCommandEvent } from './createWorkspaceShared';

describe('Create Workspace command trigger', () => {
  const requestId = 'create-workspace-current';
  const command = 'azureLogicAppsStandard.createWorkspace';

  it('waits for completed invocation instead of treating command registration polling as success', () => {
    assert.equal(
      classifyCreateWorkspaceCommandEvent(
        {
          phase: 'commandInvoke',
          taskName: command,
          requestId,
          exitCode: null,
        },
        requestId
      ),
      'pending'
    );
    assert.equal(
      classifyCreateWorkspaceCommandEvent(
        {
          phase: 'commandInvoked',
          taskName: command,
          requestId,
          exitCode: 0,
        },
        requestId
      ),
      'invoked'
    );
  });

  it('rejects recorder failure and ignores stale invocation events', () => {
    assert.equal(
      classifyCreateWorkspaceCommandEvent(
        {
          phase: 'commandInvokeFailed',
          taskName: command,
          requestId,
          exitCode: 1,
        },
        requestId
      ),
      'failed'
    );
    assert.equal(
      classifyCreateWorkspaceCommandEvent(
        {
          phase: 'commandInvoked',
          taskName: command,
          requestId: 'create-workspace-stale',
          exitCode: 0,
        },
        requestId
      ),
      'unrelated'
    );
  });
});
