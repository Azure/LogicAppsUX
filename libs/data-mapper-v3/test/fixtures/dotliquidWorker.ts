import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Json, JsonSchema } from './dotliquidCases';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workerProject = path.join(packageRoot, 'tools', 'compiler-worker', 'BizTalk.DataMapper.Worker', 'BizTalk.DataMapper.Worker.csproj');
const platformNames: Partial<Record<NodeJS.Platform, string>> = { win32: 'win', linux: 'linux', darwin: 'osx' };
const architectureNames: Partial<Record<NodeJS.Architecture, string>> = { x64: 'x64', arm64: 'arm64' };
const platform = platformNames[process.platform];
const architecture = architectureNames[process.arch];
const runtime = platform && architecture ? `${platform}-${architecture}` : undefined;
const workerOutput = runtime
  ? path.join(packageRoot, 'tools', 'compiler-worker', 'BizTalk.DataMapper.Worker', 'bin', 'Release', 'net8.0', runtime)
  : '';
const workerSetup = runtime
  ? `dotnet build "${workerProject}" --configuration Release --runtime ${runtime} --self-contained false`
  : 'a supported .NET worker runtime';

interface WorkerResponse {
  id: number;
  result?: unknown;
  error?: { code: string; message: string; details?: string };
}

interface RenderResult {
  success: boolean;
  outputJson?: string;
  error?: string;
  diagnostics: string[];
}

export interface SchemaDocumentOptions {
  sourceSchemaBaseUri?: string;
  sourceSchemaDocuments?: Record<string, string>;
  targetSchemaBaseUri?: string;
  targetSchemaDocuments?: Record<string, string>;
}

/**
 * Real JSONL worker, not a JS Liquid substitute or mocked renderer.
 * Build the worker before Vitest; avoiding builds inside the tests also avoids
 * two concurrent suites racing over the same MSBuild output directory.
 */
export class LiquidWorker {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: Interface;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private stderr = '';

  constructor() {
    if (!runtime) {
      throw new Error(`Unsupported platform for the real DotLiquid worker: ${process.platform}/${process.arch}`);
    }
    const executable = path.join(workerOutput, 'BizTalk.DataMapper.Worker.exe');
    const dll = path.join(workerOutput, 'BizTalk.DataMapper.Worker.dll');
    const depsPath = path.join(workerOutput, 'BizTalk.DataMapper.Worker.deps.json');
    const useExecutable = process.platform === 'win32' && existsSync(executable);
    if ((!useExecutable && !existsSync(dll)) || !existsSync(depsPath)) {
      throw new Error(`The real DotLiquid worker is not built. Run ${workerSetup}`);
    }
    const deps = JSON.parse(readFileSync(depsPath, 'utf8')) as { libraries?: Record<string, unknown> };
    if (!deps.libraries?.['DotLiquid/2.0.361']) {
      throw new Error(`Worker output is stale or does not use DotLiquid 2.0.361. Run ${workerSetup}`);
    }
    this.child = spawn(useExecutable ? executable : 'dotnet', useExecutable ? ['--worker'] : [dll, '--worker'], {
      cwd: packageRoot,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', (line) => this.onLine(line));
    this.child.stderr.on('data', (data: Buffer) => {
      this.stderr = (this.stderr + data.toString('utf8')).slice(-16_384);
    });
    this.child.stdin.on('error', (error) => this.failPending(error));
    this.child.on('error', (error) => this.failPending(error));
    this.child.on('exit', (code, signal) => {
      this.failPending(new Error(`DotLiquid worker exited (code=${code}, signal=${signal}). ${this.stderr}`));
      this.lines.close();
    });
  }

  private onLine(line: string): void {
    let response: WorkerResponse;
    try {
      response = JSON.parse(line) as WorkerResponse;
    } catch {
      this.failPending(new Error(`Invalid worker JSONL response: ${line}`));
      return;
    }
    const pending = this.pending.get(response.id);
    if (!pending) {
      this.failPending(new Error(`Unexpected worker response id ${response.id}`));
      return;
    }
    this.pending.delete(response.id);
    if (response.error) {
      pending.reject(new Error(`${response.error.code}: ${response.error.message} ${response.error.details ?? ''}`));
    } else {
      pending.resolve(response.result);
    }
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }

  private async request<T>(method: string, params: object): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Worker ${method} timed out. ${this.stderr}`));
      }, 45_000);
      this.pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (error) {
          const pending = this.pending.get(id);
          this.pending.delete(id);
          pending?.reject(error);
        }
      });
    });
  }

  public async start(): Promise<void> {
    const response = await this.request<{ protocolVersion: number }>('ping', {});
    if (response.protocolVersion !== 1) {
      throw new Error(`Unexpected DotLiquid worker protocol ${response.protocolVersion}`);
    }
  }

  public async render(
    template: string,
    input: Json,
    sourceSchema?: JsonSchema,
    targetSchema?: JsonSchema,
    schemaDocuments?: SchemaDocumentOptions
  ): Promise<Json> {
    const response = await this.request<RenderResult>('liquidTestMap', {
      template,
      inputJson: JSON.stringify(input),
      ...(sourceSchema ? { sourceSchema: JSON.stringify(sourceSchema) } : {}),
      ...(targetSchema ? { targetSchema: JSON.stringify(targetSchema) } : {}),
      ...schemaDocuments,
    });
    if (!response.success || typeof response.outputJson !== 'string') {
      throw new Error(`DotLiquid render failed: ${response.error}; ${JSON.stringify(response.diagnostics)}\nTemplate:\n${template}`);
    }
    try {
      return JSON.parse(response.outputJson) as Json;
    } catch (error) {
      throw new Error(
        `Generated template did not produce JSON: ${String(error)}\nRendered: ${response.outputJson}\nTemplate:\n${template}`
      );
    }
  }

  public async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      return;
    }
    const exited = new Promise<void>((resolve) => this.child.once('exit', () => resolve()));
    const fallback = setTimeout(() => {
      if (process.platform === 'win32' && this.child.pid) {
        spawnSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', `Stop-Process -Id ${this.child.pid} -Force -ErrorAction SilentlyContinue`],
          {
            windowsHide: true,
            stdio: 'ignore',
          }
        );
      } else {
        this.child.kill();
      }
    }, 5_000);
    try {
      await this.request('shutdown', {});
    } finally {
      this.child.stdin.end();
      await exited;
      clearTimeout(fallback);
    }
  }
}
