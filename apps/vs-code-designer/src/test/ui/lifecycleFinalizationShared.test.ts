import * as assert from 'assert';
import {
  disableSharedCompilationForCodefulTasks,
  isLifecyclePhaseRollupAccepted,
  lifecycleCompilerIsolationEnvironment,
  lifecycleFinalizationConstants,
  summarizeLifecycleShutdownCoverage,
  type LifecycleBoundaryRecord,
} from './lifecycleFinalizationShared';

describe('lifecycle finalization shared controls', () => {
  it('disables the compiler server on both generated compilation paths without changing clean tasks', () => {
    const input = {
      version: '2.0.0',
      tasks: [
        {
          label: 'clean',
          command: lifecycleFinalizationConstants.dotnetTaskCommand,
          args: ['clean', '/property:GenerateFullPaths=true'],
        },
        {
          label: 'build',
          command: lifecycleFinalizationConstants.dotnetTaskCommand,
          args: ['build', '/property:GenerateFullPaths=true'],
        },
        {
          label: 'publish',
          command: lifecycleFinalizationConstants.dotnetTaskCommand,
          args: ['publish', '--configuration', 'Release'],
        },
      ],
    };

    const first = disableSharedCompilationForCodefulTasks(input);
    assert.deepStrictEqual(first.patchedLabels, ['build', 'publish']);
    assert.ok(!input.tasks[1].args.includes(lifecycleFinalizationConstants.sharedCompilationArgument), 'input must not be mutated');
    assert.ok(!first.tasksJson.tasks?.[0].args.includes(lifecycleFinalizationConstants.sharedCompilationArgument));
    assert.ok(first.tasksJson.tasks?.[1].args.includes(lifecycleFinalizationConstants.sharedCompilationArgument));
    assert.ok(first.tasksJson.tasks?.[2].args.includes(lifecycleFinalizationConstants.sharedCompilationArgument));

    const second = disableSharedCompilationForCodefulTasks(first.tasksJson);
    for (const task of second.tasksJson.tasks ?? []) {
      if (task.args?.[0] === 'build' || task.args?.[0] === 'publish') {
        assert.strictEqual(
          task.args.filter((argument: string) => argument === lifecycleFinalizationConstants.sharedCompilationArgument).length,
          1
        );
      }
    }
  });

  it('fails closed when either generated compilation path is unavailable', () => {
    assert.throws(
      () =>
        disableSharedCompilationForCodefulTasks({
          tasks: [
            {
              label: 'build',
              command: lifecycleFinalizationConstants.dotnetTaskCommand,
              args: ['build'],
            },
          ],
        }),
      /missing dotnet task\(s\): publish/
    );
    assert.throws(() => disableSharedCompilationForCodefulTasks({ tasks: {} }), /tasks array/);
  });

  it('requires a terminal lifecycle record from every retained extension-host identity', () => {
    const nativeIdentity = (pid: number, ticks: string) => ({
      processes: [{ pid, startTimeTicks: ticks, identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: ticks } }],
    });
    const records: LifecycleBoundaryRecord[] = [
      { kind: 'startup', extensionHostPid: 101, nativeIdentity: nativeIdentity(101, '1001') },
      { kind: 'startup', extensionHostPid: 202, nativeIdentity: nativeIdentity(202, '2002') },
      { kind: 'shutdown', extensionHostPid: 101, nativeIdentity: nativeIdentity(101, '1001') },
    ];

    assert.deepStrictEqual(summarizeLifecycleShutdownCoverage(records), {
      startedHostKeys: ['101:1001', '202:2002'],
      terminalHostKeys: ['101:1001'],
      pendingHostKeys: ['202:2002'],
    });

    records.push({ kind: 'error', extensionHostPid: 202, nativeIdentity: nativeIdentity(202, '2002') });
    assert.deepStrictEqual(summarizeLifecycleShutdownCoverage(records), {
      startedHostKeys: ['101:1001', '202:2002'],
      terminalHostKeys: ['101:1001', '202:2002'],
      pendingHostKeys: [],
    });
  });

  it('does not let PID reuse satisfy a prior extension-host shutdown', () => {
    const records: LifecycleBoundaryRecord[] = [
      {
        kind: 'startup',
        extensionHostPid: 101,
        nativeIdentity: {
          processes: [
            {
              pid: 101,
              startTimeTicks: 'original',
              identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: 'original' },
            },
          ],
        },
      },
      {
        kind: 'shutdown',
        extensionHostPid: 101,
        nativeIdentity: {
          processes: [
            {
              pid: 101,
              startTimeTicks: 'reused',
              identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: 'reused' },
            },
          ],
        },
      },
    ];

    assert.deepStrictEqual(summarizeLifecycleShutdownCoverage(records).pendingHostKeys, ['101:original']);
  });

  it('disables shared compiler and MSBuild servers for every contained ExTester process', () => {
    assert.deepStrictEqual(lifecycleCompilerIsolationEnvironment, {
      UseSharedCompilation: 'false',
      DOTNET_CLI_USE_MSBUILD_SERVER: '0',
      MSBUILDDISABLENODEREUSE: '1',
    });
  });

  it('blocks lifecycle rollup for every preserved phase diagnostic error', () => {
    const accepted = {
      functionalExitCode: 0,
      acceptanceVerified: true,
      compilerIsolationVerified: true,
      startupVerificationError: '',
      workerError: '',
    };
    assert.strictEqual(isLifecyclePhaseRollupAccepted(accepted), true);
    for (const change of [
      { functionalExitCode: 1 },
      { acceptanceVerified: false },
      { compilerIsolationVerified: false },
      { startupVerificationError: 'startup-unavailable' },
      { workerError: 'phase-worker-result-unavailable' },
    ]) {
      assert.strictEqual(isLifecyclePhaseRollupAccepted({ ...accepted, ...change }), false);
    }
  });
});
