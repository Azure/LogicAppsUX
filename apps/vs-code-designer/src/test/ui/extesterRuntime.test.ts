import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as vm from 'vm';
import { getExTesterCliEnvironment, resolveCachedExTesterRuntime } from './extesterRuntime';

describe('ExTester cached runtime controls (no downloads or native launch)', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-extester-runtime-controls-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function write(relative: string): string {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
  }

  for (const arch of ['x64', 'arm64']) {
    it(`resolves the owned Windows ${arch} cache and legacy CLI`, () => {
      const folder = `VSCode-win32-${arch}-archive`;
      const executable = write(`${folder}/Code.exe`);
      const cli = write(`${folder}/resources/app/out/cli.js`);
      const runtime = resolveCachedExTesterRuntime(root, 'win32', arch);
      assert.strictEqual(runtime.codeFolder, path.join(root, folder));
      assert.strictEqual(runtime.executablePath, executable);
      assert.strictEqual(runtime.cliPath, cli);
      assert.strictEqual(runtime.cliBase, `set "ELECTRON_RUN_AS_NODE=1" && "${executable}" "${cli}"`);
    });
  }

  it('resolves one nested Windows archive CLI', () => {
    write('VSCode-win32-x64-archive/Code.exe');
    const cli = write('VSCode-win32-x64-archive/0123456789/resources/app/out/cli.js');
    assert.strictEqual(resolveCachedExTesterRuntime(root, 'win32', 'x64').cliPath, cli);
  });

  it('rejects ambiguous nested Windows CLIs instead of choosing a random runtime', () => {
    write('VSCode-win32-x64-archive/Code.exe');
    write('VSCode-win32-x64-archive/0123456789/resources/app/out/cli.js');
    write('VSCode-win32-x64-archive/abcdef0123/resources/app/out/cli.js');
    assert.throws(() => resolveCachedExTesterRuntime(root, 'win32', 'x64'), /ambiguous.*2 nested candidates/);
  });

  it('prefers the legacy Windows CLI when a nested cache is also present', () => {
    write('VSCode-win32-x64-archive/Code.exe');
    const cli = write('VSCode-win32-x64-archive/resources/app/out/cli.js');
    write('VSCode-win32-x64-archive/0123456789/resources/app/out/cli.js');
    assert.strictEqual(resolveCachedExTesterRuntime(root, 'win32', 'x64').cliPath, cli);
  });

  for (const arch of ['x64', 'arm64']) {
    it(`resolves the owned Linux ${arch} cache`, () => {
      const executable = write(`VSCode-linux-${arch}/code`);
      const cli = write(`VSCode-linux-${arch}/resources/app/out/cli.js`);
      const runtime = resolveCachedExTesterRuntime(root, 'linux', arch);
      assert.strictEqual(runtime.executablePath, executable);
      assert.strictEqual(runtime.cliPath, cli);
      assert.strictEqual(runtime.cliBase, `ELECTRON_RUN_AS_NODE=1 "${executable}" "${cli}"`);
    });
  }

  it('resolves the universal macOS cache independently of host architecture', () => {
    const executable = write('Visual Studio Code.app/Contents/MacOS/Electron');
    const cli = write('Visual Studio Code.app/Contents/Resources/app/out/cli.js');
    const runtime = resolveCachedExTesterRuntime(root, 'darwin', 'arm64');
    assert.strictEqual(runtime.executablePath, executable);
    assert.strictEqual(runtime.cliPath, cli);
  });

  it('rejects a missing executable without invoking a downloader', () => {
    assert.throws(() => resolveCachedExTesterRuntime(root, 'linux', 'x64'), /executable not found/);
  });

  it('rejects a missing CLI without substituting another cache', () => {
    write('VSCode-linux-x64/code');
    assert.throws(() => resolveCachedExTesterRuntime(root, 'linux', 'x64'), /CLI not found/);
  });

  it('rejects a missing nested Windows CLI', () => {
    write('VSCode-win32-x64-archive/Code.exe');
    assert.throws(() => resolveCachedExTesterRuntime(root, 'win32', 'x64'), /0 nested candidates/);
  });

  it('rejects unsupported platforms and Windows architectures', () => {
    assert.throws(() => resolveCachedExTesterRuntime(root, 'freebsd', 'x64'), /Unsupported ExTester platform/);
    assert.throws(() => resolveCachedExTesterRuntime(root, 'win32', 'ia32'), /Unsupported ExTester Windows architecture/);
  });

  it('sanitizes the CLI environment without mutating the owner environment', () => {
    const env = { NODE_OPTIONS: '--inspect', NODE_EXTRA_CA_CERTS: 'private-ca', PATH: 'owned-path', HTTPS_PROXY: 'proxy' };
    assert.deepStrictEqual(getExTesterCliEnvironment(env), { PATH: 'owned-path', HTTPS_PROXY: 'proxy' });
    assert.strictEqual(env.NODE_OPTIONS, '--inspect');
  });

  it('seeded consumers retain normal Code and ChromeDriver asset setup without cache preparation', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/test/ui/run-e2e.ts'), 'utf8');
    const assetStep = source.slice(source.indexOf('// Step 1: Download'), source.indexOf('// Step 2: Install'));
    assert.ok(assetStep.includes('await downloadExTesterAssets();'));
    assert.ok(!assetStep.includes('if (explicitPreparedSeed)'), 'A supplied seed must not skip ChromeDriver setup');
    const assetSetup = source.slice(
      source.indexOf('async function downloadExTesterAssets'),
      source.indexOf('function rebuildExtensionsJson')
    );
    assert.ok(assetSetup.includes('downloadTester.downloadCode(VSCODE_VERSION)'));
    assert.ok(assetSetup.includes('createExTester().downloadChromeDriver(VSCODE_VERSION)'));
    assert.ok(!source.includes('vscode-dependency-preparation'));
    assert.ok(!source.includes('prepareInstallation'));
    assert.ok(!source.includes('.code.getCodeFolder'), 'No private ExTester CodeUtil access');
  });

  it('stages and proves the owned SDK before every ExTester phase instead of accepting installer wrappers', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/test/ui/run-e2e.ts'), 'utf8');
    assert.ok(source.includes("require(path.join(projectDir, 'scripts', 'vscode-staged-dotnet.js'))"));
    assert.ok(source.includes('stagedDotnet.resolveRuntimeDependenciesRoot(process.env).root'));
    assert.ok(source.includes('stagedDotnet.ensureStagedDotnetSdk(depsRoot'));
    assert.ok(source.includes('LA_E2E_RUNTIME_DEPS_ROOT'));
    assert.ok(
      source.indexOf('Object.assign(process.env, stageEnvironment)') <
        source.indexOf('stagedDotnet.ensureStagedDotnetSdk(depsRoot, stageEnvironment)')
    );
    assert.ok(source.includes('normalizeProvisionedEnvironment('));
    assert.ok(source.includes('stagedDotnet.stagedDotnetSettings(dotnetAdmission)'));
    assert.ok(source.includes('stagedDotnet.stagedDotnetEnvironment(dotnetAdmission, process.env)'));
    assert.ok(!source.includes('DOTNET_RUNTIME_EXTENSION_VERSION'));
  });

  it('runs modern and legacy codeful creation in separate retained-lifecycle sessions', () => {
    const runner = fs.readFileSync(path.resolve(__dirname, '../../src/test/ui/run-e2e.ts'), 'utf8');
    const behavior = fs.readFileSync(path.resolve(__dirname, '../../src/test/ui/createWorkspace.behavior.test.ts'), 'utf8');
    const modernPrep = runner.indexOf('phase10a-modern-create');
    const modernRun = runner.indexOf('Phase 4.10A-modern: create codeful workspace');
    const legacyPrep = runner.indexOf('phase10a-legacy-create');
    const legacyRun = runner.indexOf('Phase 4.10A-legacy: create codeful workspace');
    assert.ok(modernPrep >= 0 && modernPrep < modernRun);
    assert.ok(modernRun < legacyPrep && legacyPrep < legacyRun);
    assert.ok(behavior.includes("process.env.LA_E2E_CODEFUL_CREATE_VARIANT === 'modern' && fs.existsSync(WORKSPACE_MANIFEST_PATH)"));
    assert.ok(behavior.includes("process.env.LA_E2E_CODEFUL_CREATE_VARIANT !== 'modern'"));
    assert.ok(behavior.includes("process.env.LA_E2E_CODEFUL_CREATE_VARIANT !== 'legacy'"));
  });

  it('passes compiler isolation through the contained phase environment inherited by Code descendants', () => {
    const runner = fs.readFileSync(path.resolve(__dirname, '../../src/test/ui/run-e2e.ts'), 'utf8');
    const spawn = runner.slice(runner.indexOf('const launch = runner._test.spawnContainedProcess'), runner.indexOf('launch.child.stdout'));
    assert.ok(spawn.includes('...process.env'));
    assert.ok(spawn.includes('...lifecycleCompilerIsolationEnvironment'));
    assert.ok(
      spawn.indexOf('...lifecycleCompilerIsolationEnvironment') > spawn.indexOf('...process.env'),
      'Compiler isolation must override ambient ExTester/Code environment values'
    );
    assert.ok(
      !runner.includes('patchCodefulTasksFileForSharedCompilation(tasksFile)'),
      'Compiler isolation must not mutate generated tasks.json and trigger project consistency regeneration'
    );
  });

  it('proves the real ExTester phase worker observes the exact compiler-isolation environment at runtime', () => {
    const proofRoot = fs.mkdtempSync(path.join(root, 'compiler-isolation-proof-'));
    const inputPath = path.join(proofRoot, 'input.json');
    const resultPath = path.join(proofRoot, 'result.json');
    fs.writeFileSync(inputPath, JSON.stringify({ resultPath }));
    execFileSync(process.execPath, [path.resolve(__dirname, '../../scripts/vscode-extester-phase.js'), inputPath], {
      env: {
        ...process.env,
        LA_E2E_COMPILER_ISOLATION_PROOF_ONLY: '1',
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      },
    });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(resultPath, 'utf8')), {
      compilerIsolationEnvironment: {
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      },
      compilerIsolationVerified: true,
    });
  });

  it('writes compiler-isolation failure evidence before exiting the phase worker', () => {
    const proofRoot = fs.mkdtempSync(path.join(root, 'compiler-isolation-failure-'));
    const inputPath = path.join(proofRoot, 'input.json');
    const resultPath = path.join(proofRoot, 'result.json');
    fs.writeFileSync(inputPath, JSON.stringify({ resultPath }));
    assert.throws(() =>
      execFileSync(process.execPath, [path.resolve(__dirname, '../../scripts/vscode-extester-phase.js'), inputPath], {
        env: {
          ...process.env,
          LA_E2E_COMPILER_ISOLATION_PROOF_ONLY: '1',
          UseSharedCompilation: 'true',
          DOTNET_CLI_USE_MSBUILD_SERVER: '1',
          MSBUILDDISABLENODEREUSE: '0',
        },
      })
    );
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(resultPath, 'utf8')), {
      compilerIsolationEnvironment: {
        UseSharedCompilation: 'true',
        DOTNET_CLI_USE_MSBUILD_SERVER: '1',
        MSBUILDDISABLENODEREUSE: '0',
      },
      compilerIsolationVerified: false,
    });
  });

  it('preserves worker-crash and isolation diagnostics in the phase result path', async () => {
    const inputPath = path.join(root, 'failure-input.json');
    const resultPath = path.join(root, 'failure-result.json');
    fs.writeFileSync(
      inputPath,
      JSON.stringify({
        storageFolder: path.join(root, 'owned cache'),
        extensionsDir: path.join(root, 'extensions'),
        files: ['suite-owned-test.js'],
        options: {},
        resultPath,
      })
    );
    class FailingExTester {
      runTests(): Promise<number> {
        throw new Error('synthetic-worker-crash');
      }
    }
    const workerProcess: { argv: string[]; env: NodeJS.ProcessEnv; exitCode?: number } = {
      argv: ['node', 'worker', inputPath],
      env: {
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      },
    };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../scripts/vscode-extester-phase.js'), 'utf8'), {
      process: workerProcess,
      console: { error() {} },
      require(id: string): unknown {
        if (id === 'node:fs') {
          return fs;
        }
        return { ExTester: FailingExTester };
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(workerProcess.exitCode, 1);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(resultPath, 'utf8')), {
      functionalExitCode: null,
      error: 'extester-phase-execution-failed',
      compilerIsolationEnvironment: {
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      },
      compilerIsolationVerified: true,
    });
    const runner = fs.readFileSync(path.resolve(__dirname, '../../src/test/ui/run-e2e.ts'), 'utf8');
    const phase = runner.slice(runner.indexOf('const functional:'), runner.indexOf('console.log(`  ${phaseName} exit code: ${code}`)'));
    assert.ok(phase.includes('compilerIsolationError'));
    assert.ok(phase.includes('workerError'));
    assert.ok(phase.indexOf('fs.writeFileSync') > phase.indexOf('compilerIsolationError'));
    assert.ok(!phase.includes('assert.deepStrictEqual(functional.compilerIsolationEnvironment'));
    assert.ok(runner.includes('const accepted = results.every(isLifecyclePhaseRollupAccepted);'));
  });

  it('passes the owned cache to the phase worker using only public ExTester methods', async () => {
    const inputPath = path.join(root, 'input.json');
    const input = {
      storageFolder: path.join(root, 'owned cache'),
      extensionsDir: path.join(root, 'extensions'),
      files: ['suite-owned-test.js'],
      options: { vscodeVersion: '1.108.0', offline: true },
      resultPath: path.join(root, 'result.json'),
    };
    fs.writeFileSync(inputPath, JSON.stringify(input));
    const calls: unknown[][] = [];
    class PublicExTester {
      // Deliberately no `code` member: private runtime introspection must fail.
      constructor(storageFolder: string, releaseType: undefined, extensionsDir: string) {
        calls.push([storageFolder, releaseType, extensionsDir]);
      }
      async runTests(files: string[], options: unknown): Promise<number> {
        calls.push([files, options]);
        return 0;
      }
    }
    const workerProcess: { argv: string[]; env: NodeJS.ProcessEnv; exitCode?: number } = {
      argv: ['node', 'worker', inputPath],
      env: {
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      },
    };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../scripts/vscode-extester-phase.js'), 'utf8'), {
      process: workerProcess,
      console,
      require(id: string): unknown {
        if (id === 'node:fs') {
          return fs;
        }
        assert.strictEqual(id, 'vscode-extension-tester');
        return { ExTester: PublicExTester };
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(calls[0], [input.storageFolder, undefined, input.extensionsDir]);
    // Worker JSON is parsed in another VM realm; compare its serialized value,
    // not the prototypes of otherwise identical arrays and option objects.
    assert.strictEqual(JSON.stringify(calls[1]), JSON.stringify([input.files, input.options]));
    assert.strictEqual(workerProcess.exitCode, 0);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(input.resultPath, 'utf8')), {
      functionalExitCode: 0,
      compilerIsolationEnvironment: {
        UseSharedCompilation: 'false',
        DOTNET_CLI_USE_MSBUILD_SERVER: '0',
        MSBUILDDISABLENODEREUSE: '1',
      },
      compilerIsolationVerified: true,
    });
  });
});
