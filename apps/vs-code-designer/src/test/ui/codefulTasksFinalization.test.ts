import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertCodefulTasksSharedCompilation,
  lifecycleFinalizationConstants,
  patchCodefulTasksFileForSharedCompilation,
} from './lifecycleFinalizationShared';

const generatedTasks = () => ({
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
      args: ['build', '/property:GenerateFullPaths=true', '/consoleloggerparameters:NoSummary'],
    },
    {
      label: 'clean release',
      command: lifecycleFinalizationConstants.dotnetTaskCommand,
      args: ['clean', '--configuration', 'Release'],
    },
    {
      label: 'publish',
      command: lifecycleFinalizationConstants.dotnetTaskCommand,
      args: ['publish', '--configuration', 'Release', '/property:GenerateFullPaths=true'],
    },
    {
      label: 'func: host start',
      command: '${config:azureLogicAppsStandard.funcCoreToolsBinaryPath}',
      args: ['host', 'start'],
    },
  ],
});

describe('Phase 4.10 generated tasks.json finalization', () => {
  it('writes exactly one shared-compilation opt-out on every F5 compilation path', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-codeful-tasks-'));
    const tasksFile = path.join(root, '.vscode', 'tasks.json');
    fs.mkdirSync(path.dirname(tasksFile));
    try {
      fs.writeFileSync(tasksFile, JSON.stringify(generatedTasks(), null, 2));
      assert.deepStrictEqual(patchCodefulTasksFileForSharedCompilation(tasksFile), ['build', 'publish']);

      const patched = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
      assert.deepStrictEqual(assertCodefulTasksSharedCompilation(patched), ['build', 'publish']);
      for (const task of patched.tasks) {
        const command = task.args?.[0];
        const count = task.args?.filter((argument: string) => argument === lifecycleFinalizationConstants.sharedCompilationArgument).length;
        if (command === 'build' || command === 'publish') {
          assert.strictEqual(count, 1, `${task.label} must contain exactly one shared-compilation opt-out`);
        } else {
          assert.strictEqual(count, 0, `${task.label} must not receive the compilation-only flag`);
        }
      }

      patched.tasks.push({
        label: 'secondary build path',
        command: lifecycleFinalizationConstants.dotnetTaskCommand,
        args: ['build'],
      });
      fs.writeFileSync(tasksFile, JSON.stringify(patched, null, 2));
      assert.deepStrictEqual(patchCodefulTasksFileForSharedCompilation(tasksFile), ['build', 'publish', 'secondary build path']);
      assert.strictEqual(
        JSON.parse(fs.readFileSync(tasksFile, 'utf8'))
          .tasks.find((task: { label?: string }) => task.label === 'secondary build path')
          .args.filter((argument: string) => argument === lifecycleFinalizationConstants.sharedCompilationArgument).length,
        1
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails missing and duplicate compilation flags without rewriting the generated file', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-codeful-tasks-negative-'));
    const tasksFile = path.join(root, '.vscode', 'tasks.json');
    fs.mkdirSync(path.dirname(tasksFile));
    try {
      const missing = generatedTasks();
      missing.tasks = missing.tasks.filter((task) => task.args?.[0] !== 'publish');
      fs.writeFileSync(tasksFile, JSON.stringify(missing, null, 2));
      const missingBytes = fs.readFileSync(tasksFile);
      assert.throws(() => patchCodefulTasksFileForSharedCompilation(tasksFile), /missing dotnet task\(s\): publish/);
      assert.deepStrictEqual(fs.readFileSync(tasksFile), missingBytes);

      const duplicate = generatedTasks();
      const build = duplicate.tasks.find((task) => task.args?.[0] === 'build');
      build?.args?.push(lifecycleFinalizationConstants.sharedCompilationArgument, lifecycleFinalizationConstants.sharedCompilationArgument);
      fs.writeFileSync(tasksFile, JSON.stringify(duplicate, null, 2));
      const duplicateBytes = fs.readFileSync(tasksFile);
      assert.throws(() => patchCodefulTasksFileForSharedCompilation(tasksFile), /duplicate shared-compilation opt-out/);
      assert.deepStrictEqual(fs.readFileSync(tasksFile), duplicateBytes);

      const oneMissingFlag = generatedTasks();
      oneMissingFlag.tasks.find((task) => task.args?.[0] === 'build')?.args?.push(lifecycleFinalizationConstants.sharedCompilationArgument);
      assert.throws(() => assertCodefulTasksSharedCompilation(oneMissingFlag), /publish is missing shared-compilation opt-out/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
