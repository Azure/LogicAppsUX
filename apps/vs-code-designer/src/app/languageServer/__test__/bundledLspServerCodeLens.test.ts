import AdmZip from 'adm-zip';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { fileURLToPath, pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodefulSdk, CodefulSdkVersion } from '../../../constants';

const lspServerAssetsDirectory = fileURLToPath(new URL('../../../assets/LSPServer/', import.meta.url));
const processShutdownTimeoutMs = 5_000;
const sdkPackageIdLower = CodefulSdk.WorkflowsSDK.toLowerCase();
const nugetCacheRoot =
  process.env.NUGET_PACKAGES ||
  (process.env.USERPROFILE || process.env.HOME
    ? path.join((process.env.USERPROFILE || process.env.HOME) as string, '.nuget', 'packages')
    : undefined);
const sdkPackagePath =
  process.env.SDK_NUPKG_PATH ??
  (nugetCacheRoot
    ? path.join(
        nugetCacheRoot,
        sdkPackageIdLower,
        CodefulSdkVersion.WorkflowsSDK,
        `${sdkPackageIdLower}.${CodefulSdkVersion.WorkflowsSDK}.nupkg`
      )
    : undefined);

interface JsonRpcMessage {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

interface CodeLensResult {
  command?: {
    title?: string;
    command?: string;
    arguments?: unknown[];
  };
}

class LspProcess {
  private nextId = 1;
  private stdoutBuffer = Buffer.alloc(0);
  private readonly pending = new Map<
    number,
    {
      resolve: (message: JsonRpcMessage) => void;
      reject: (error: Error) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  private readonly stderrChunks: string[] = [];
  private readonly closed: Promise<void>;
  private disposed = false;

  public constructor(private readonly child: ChildProcessWithoutNullStreams) {
    // Observe close from construction so disposal also works after the event has fired.
    this.closed = new Promise((resolve) => child.once('close', () => resolve()));
    child.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk));
    child.stderr.on('data', (chunk: Buffer) => this.stderrChunks.push(chunk.toString('utf8')));
    child.on('exit', (code, signal) => {
      if (this.disposed) {
        return;
      }

      const error = new Error(`LSP server exited unexpectedly with code ${code ?? 'null'} signal ${signal ?? 'null'}.\n${this.stderr}`);
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timeout);
        pending.reject(error);
      }
      this.pending.clear();
    });
  }

  public get stderr(): string {
    return this.stderrChunks.join('');
  }

  public async request<T>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    const responsePromise = new Promise<JsonRpcMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method} response.\n${this.stderr}`));
      }, 30_000);

      this.pending.set(id, { resolve, reject, timeout });
    });

    this.write({ jsonrpc: '2.0', id, method, params });
    const response = await responsePromise;
    if (response.error) {
      throw new Error(`LSP ${method} failed: ${JSON.stringify(response.error)}\n${this.stderr}`);
    }

    return response.result as T;
  }

  public notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  public async dispose(): Promise<void> {
    this.disposed = true;

    if (this.child.exitCode === null && this.child.signalCode === null && !this.child.killed) {
      try {
        await this.request('shutdown', undefined);
        this.notify('exit', undefined);
      } catch {
        // The process is being torn down; a failed shutdown request should not hide the test assertion.
      }
    }

    if (this.child.exitCode === null && this.child.signalCode === null && !this.child.killed) {
      this.child.kill();
    }

    if (!(await this.waitForClose(processShutdownTimeoutMs))) {
      throw new Error(`Timed out waiting for the LSP server process to exit.\n${this.stderr}`);
    }
  }

  private async waitForClose(timeoutMs: number): Promise<boolean> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.closed.then(() => true),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  private write(message: JsonRpcMessage & { jsonrpc: '2.0' }): void {
    const body = JSON.stringify(message);
    const header = `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n`;
    this.child.stdin.write(header + body, 'utf8');
  }

  private handleStdout(chunk: Buffer): void {
    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, chunk]);

    while (true) {
      const headerEnd = this.stdoutBuffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) {
        return;
      }

      const header = this.stdoutBuffer.subarray(0, headerEnd).toString('ascii');
      const lengthMatch = /Content-Length:\s*(\d+)/i.exec(header);
      if (!lengthMatch) {
        throw new Error(`Invalid LSP header: ${header}`);
      }

      const contentLength = Number(lengthMatch[1]);
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + contentLength;
      if (this.stdoutBuffer.length < bodyEnd) {
        return;
      }

      const body = this.stdoutBuffer.subarray(bodyStart, bodyEnd).toString('utf8');
      this.stdoutBuffer = this.stdoutBuffer.subarray(bodyEnd);
      const message = JSON.parse(body) as JsonRpcMessage;
      if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id);
        if (pending) {
          clearTimeout(pending.timeout);
          this.pending.delete(message.id);
          pending.resolve(message);
        }
      }
    }
  }
}

describe('LspProcess disposal', () => {
  let child: ChildProcessWithoutNullStreams;
  let server: LspProcess;

  beforeEach(async () => {
    const { ChildProcess } = await vi.importActual<typeof import('child_process')>('child_process');
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdio: ChildProcessWithoutNullStreams['stdio'] = [stdin, stdout, stderr, null, null];
    child = Object.assign(new ChildProcess(), { stdin, stdout, stderr, stdio });
    vi.spyOn(child, 'kill').mockImplementation(() => {
      Object.assign(child, { killed: true });
      return true;
    });
    server = new LspProcess(child);
    vi.spyOn(server, 'request').mockResolvedValue(undefined);
    vi.spyOn(server, 'notify').mockImplementation(() => {});
  });

  it.each([false, true])('waits for close after exact-child fallback (shutdown fails: %s)', async (shutdownFails) => {
    if (shutdownFails) {
      vi.mocked(server.request).mockRejectedValue(new Error('Shutdown failed'));
    }
    const onDisposed = vi.fn();
    const disposal = server.dispose().then(onDisposed);

    // Drain promise continuations without advancing the fake child's lifecycle.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(server.request).toHaveBeenCalledWith('shutdown', undefined);
    if (shutdownFails) {
      expect(server.notify).not.toHaveBeenCalled();
    } else {
      expect(server.notify).toHaveBeenCalledWith('exit', undefined);
      expect(server.notify).toHaveBeenCalledBefore(vi.mocked(child.kill));
    }
    expect(child.kill).toHaveBeenCalledOnce();
    expect(onDisposed).not.toHaveBeenCalled();

    Object.assign(child, { signalCode: 'SIGTERM' });
    child.emit('exit', null, 'SIGTERM');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onDisposed).not.toHaveBeenCalled();

    child.emit('close', null, 'SIGTERM');
    await disposal;
    expect(onDisposed).toHaveBeenCalledOnce();
  });

  it('waits for close when already killed without sending shutdown or another signal', async () => {
    Object.assign(child, { killed: true });
    const onDisposed = vi.fn();
    const disposal = server.dispose().then(onDisposed);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(server.request).not.toHaveBeenCalled();
    expect(server.notify).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    expect(onDisposed).not.toHaveBeenCalled();

    child.emit('close', null, 'SIGTERM');
    await disposal;
    expect(onDisposed).toHaveBeenCalledOnce();
  });

  it.each([
    { exitCode: 0, signalCode: null },
    { exitCode: null, signalCode: 'SIGTERM' },
  ] satisfies Pick<ChildProcessWithoutNullStreams, 'exitCode' | 'signalCode'>[])(
    'waits for close after an earlier exit: %j',
    async ({ exitCode, signalCode }) => {
      Object.assign(child, { exitCode, signalCode });
      child.emit('exit', exitCode, signalCode);
      const onDisposed = vi.fn();
      const disposal = server.dispose().then(onDisposed);

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(server.request).not.toHaveBeenCalled();
      expect(server.notify).not.toHaveBeenCalled();
      expect(child.kill).not.toHaveBeenCalled();
      expect(onDisposed).not.toHaveBeenCalled();

      child.emit('close', exitCode, signalCode);
      await disposal;
      expect(onDisposed).toHaveBeenCalledOnce();
    }
  );

  it('does not hang when the child already exited and closed before disposal', async () => {
    Object.assign(child, { exitCode: 0 });
    child.emit('exit', 0, null);
    child.emit('close', 0, null);

    await server.dispose();

    expect(server.request).not.toHaveBeenCalled();
    expect(server.notify).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });
});

describe.skipIf(!sdkPackagePath || (!process.env.SDK_NUPKG_PATH && !existsSync(sdkPackagePath)))('bundled LSP server CodeLens', () => {
  let tempDirectories: string[] = [];
  let lspProcess: LspProcess | undefined;

  afterEach(async () => {
    await lspProcess?.dispose();
    lspProcess = undefined;

    await Promise.all(tempDirectories.map((directory) => rm(directory, { recursive: true, force: true })));
    tempDirectories = [];
  });

  it('returns create agent connection CodeLens for current built-in Agent source', async () => {
    const agentCodeLens = await getAgentCodeLens();

    expect(agentCodeLens.command?.title).toBe('Agent - Create agent connection');
    expect(JSON.stringify(agentCodeLens.command?.arguments)).toContain('AgentConnection');
    expect(JSON.stringify(agentCodeLens.command?.arguments)).toContain('agent');
  }, 60_000);

  it('returns manage agent connection CodeLens when the agent connection already exists', async () => {
    const agentCodeLens = await getAgentCodeLens({
      connections: {
        managedApiConnections: {
          agent: {
            api: { id: '/providers/Microsoft.Web/locations/westus/apis/agent' },
            connection: { id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Web/connections/agent' },
            connectionRuntimeUrl: '',
          },
        },
      },
    });

    expect(agentCodeLens.command?.title).toBe('Agent - Manage agent connection');
    expect(JSON.stringify(agentCodeLens.command?.arguments)).toContain('AgentConnection');
    expect(JSON.stringify(agentCodeLens.command?.arguments)).toContain('agent');
  }, 60_000);

  it('returns the ApiManagement connector type for managed connector source', async () => {
    lspProcess = await startBundledLspServer();
    const documentUri = pathToFileURL(path.join(await createTempDirectory(), 'WeatherWorkflow.cs')).toString();
    lspProcess.notify('textDocument/didOpen', {
      textDocument: {
        uri: documentUri,
        languageId: 'csharp',
        version: 1,
        text: managedWorkflowSource,
      },
    });

    const codeLenses = await lspProcess.request<CodeLensResult[]>('textDocument/codeLens', {
      textDocument: { uri: documentUri },
    });
    const managedConnectorLens = codeLenses.find((lens) => lens.command?.title?.includes('Create connection'));

    expect(managedConnectorLens).toBeDefined();
    expect(managedConnectorLens?.command?.arguments?.[3]).toBe('ApiManagement');
  }, 60_000);

  it('returns the rendered workflows CodeLens for IWorkflowProvider', async () => {
    lspProcess = await startBundledLspServer();
    const documentUri = pathToFileURL(path.join(await createTempDirectory(), 'WeatherWorkflow.cs')).toString();
    lspProcess.notify('textDocument/didOpen', {
      textDocument: {
        uri: documentUri,
        languageId: 'csharp',
        version: 1,
        text: managedWorkflowSource,
      },
    });

    const codeLenses = await lspProcess.request<CodeLensResult[]>('textDocument/codeLens', {
      textDocument: { uri: documentUri },
    });
    const renderedWorkflowsLens = codeLenses.find((lens) => lens.command?.title === 'View rendered workflows');

    expect(renderedWorkflowsLens, JSON.stringify(codeLenses)).toBeDefined();
    expect(renderedWorkflowsLens?.command?.command).toBe('azureLogicAppsStandard.viewRenderedWorkflows');
    expect(renderedWorkflowsLens?.command?.arguments?.[1]).toBe('WeatherWorkflow');
  }, 60_000);

  it('returns symbol metadata for repeated hover requests', async () => {
    lspProcess = await startBundledLspServer();
    const documentUri = pathToFileURL(path.join(await createTempDirectory(), 'AgentWorkflow.cs')).toString();
    lspProcess.notify('textDocument/didOpen', {
      textDocument: {
        uri: documentUri,
        languageId: 'csharp',
        version: 1,
        text: agentWorkflowSource,
      },
    });

    const lines = agentWorkflowSource.split('\n');
    const line = lines.findIndex((value) => value.includes('CreateConversationalAgentTrigger'));
    const character = lines[line].indexOf('CreateConversationalAgentTrigger') + 5;
    const hoverParams = {
      textDocument: { uri: documentUri },
      position: { line, character },
    };

    const firstHover = await lspProcess.request('textDocument/hover', hoverParams);
    const secondHover = await lspProcess.request('textDocument/hover', hoverParams);

    expect(JSON.stringify(firstHover)).toContain('CreateConversationalAgentTrigger');
    expect(JSON.stringify(secondHover)).toContain('CreateConversationalAgentTrigger');
  }, 60_000);

  async function getAgentCodeLens(initializationOptions?: Record<string, unknown>): Promise<CodeLensResult> {
    lspProcess = await startBundledLspServer(initializationOptions);

    const documentUri = pathToFileURL(path.join(await createTempDirectory(), 'AgentWorkflow.cs')).toString();
    lspProcess.notify('textDocument/didOpen', {
      textDocument: {
        uri: documentUri,
        languageId: 'csharp',
        version: 1,
        text: agentWorkflowSource,
      },
    });

    const codeLenses = await lspProcess.request<CodeLensResult[]>('textDocument/codeLens', {
      textDocument: { uri: documentUri },
    });

    await lspProcess.dispose();
    lspProcess = undefined;

    const agentCodeLens = codeLenses.find((lens) => lens.command?.title?.includes('agent connection'));
    expect(agentCodeLens).toBeDefined();

    return agentCodeLens as CodeLensResult;
  }

  async function startBundledLspServer(initializationOptions?: Record<string, unknown>): Promise<LspProcess> {
    const extractDirectory = await createTempDirectory();
    const assetManifest = JSON.parse(await readFile(path.join(lspServerAssetsDirectory, 'lsp-assets.json'), 'utf8')) as {
      serverArchive: string;
    };
    const zipPath = path.join(lspServerAssetsDirectory, assetManifest.serverArchive);
    new AdmZip(zipPath).extractAllTo(extractDirectory, true, true);

    const serverDllPath = path.join(extractDirectory, 'LSPServer', 'LogicAppsLanguageServer.dll');
    const { spawn: realSpawn } = await vi.importActual<typeof import('child_process')>('child_process');
    const child = realSpawn('dotnet', [serverDllPath, '--sdk', sdkPackagePath as string], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const server = new LspProcess(child);

    await server.request('initialize', {
      processId: process.pid,
      rootUri: null,
      capabilities: {
        textDocument: {
          codeLens: {
            dynamicRegistration: false,
          },
          hover: {
            contentFormat: ['markdown'],
          },
        },
      },
      initializationOptions,
    });
    server.notify('initialized', {});

    return server;
  }

  async function createTempDirectory(): Promise<string> {
    const directory = await mkdtemp(path.join(tmpdir(), 'logicapps-lsp-codelens-'));
    tempDirectories.push(directory);
    return directory;
  }
});

const agentWorkflowSource = `
using Microsoft.Azure.Workflows.Sdk;

public class AgentWorkflow
{
    public static FlowDefinition[] GetWorkflows()
    {
        var trigger = WorkflowTriggers.BuiltIn.CreateConversationalAgentTrigger();

        var agent = WorkflowActions.BuiltIn.Agent(
            agentModelType: AgentModelType.AzureOpenAI,
            deploymentId: "gpt-4.1",
            agentModelSettings: new AgentModelSettings(),
            connectionName: "agent",
            messages: () => new AgentPromptMessage[]
            {
                new AgentPromptMessage
                {
                    Role = MessageRole.System,
                    Content = "You are a weather agent"
                }
            }).WithName("WeatherAgent");

        return new[] { WorkflowFactory.CreateAgentWorkflow("AgentWorkflow", trigger.Then(agent)) };
    }
}`;

const managedWorkflowSource = `
using Microsoft.Azure.Workflows.Sdk;
using Microsoft.Azure.Workflows.Sdk.Connectors.Msnweather;

public class WeatherWorkflow : IWorkflowProvider
{
    public FlowDefinition[] GetWorkflows()
    {
        var trigger = WorkflowTriggers.BuiltIn.CreateHttpTrigger();
        var weather = WorkflowActions.Managed.Msnweather("msnweather").CurrentWeather(
            location: () => "98058",
            units: () => UnitsInput.Imperial);

        return new[] { WorkflowFactory.CreateStatefulWorkflow("WeatherWorkflow", trigger.Then(weather)) };
    }
}`;
