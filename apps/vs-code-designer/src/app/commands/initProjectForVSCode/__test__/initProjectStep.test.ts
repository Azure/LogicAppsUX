import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IProjectWizardContext } from '@microsoft/vscode-extension-logic-apps';
import * as fse from 'fs-extra';
import * as path from 'path';
import { InitProjectStep } from '../initProjectStep';
import { detectCustomCodeTargetFramework } from '../../../utils/customCodeUtils';
import { getOrCreateDesignTimeDirectory } from '../../../utils/codeless/startDesignTimeApi';
import { removeFromGitIgnore } from '../../../utils/git';
import { writeFormattedJson } from '../../../utils/fs';
import { DialogResponses } from '@microsoft/vscode-azext-utils';

vi.mock('@microsoft/vscode-azext-utils', () => ({
  AzureWizardExecuteStep: class {},
  DialogResponses: {
    yes: { title: 'Yes' },
  },
  nonNullProp: (value: Record<string, unknown>, key: string) => value[key],
}));

vi.mock('../../../utils/customCodeUtils', () => ({
  detectCustomCodeTargetFramework: vi.fn(),
}));

vi.mock('../../../utils/codeless/startDesignTimeApi', () => ({
  getOrCreateDesignTimeDirectory: vi.fn(),
}));

vi.mock('../../../utils/git', () => ({
  removeFromGitIgnore: vi.fn(),
}));

vi.mock('../../../utils/binaries', () => ({
  binariesExistSync: vi.fn(() => true),
}));

vi.mock('../../../projectConsistency/fileGenerators', () => ({
  generateTasksJson: vi.fn(),
  generateLaunchJson: vi.fn(),
  generateSettingsJson: vi.fn(),
  generateExtensionsJson: vi.fn(),
}));

vi.mock('../../../utils/fs', () => ({
  isSubpath: vi.fn(() => false),
  writeFormattedJson: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  default: {},
  ensureDir: vi.fn(),
  pathExists: vi.fn(),
}));

describe('InitProjectStep VS Code files', () => {
  const projectPath = path.join('D:\\workspace', 'logicapp');
  let context: IProjectWizardContext;
  let showWarningMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    showWarningMessage = vi.fn();
    context = {
      projectPath,
      workspacePath: 'D:\\workspace',
      version: '~4',
      language: 'JavaScript',
      telemetry: { properties: {} },
      errorHandling: {},
      ui: { showWarningMessage },
    } as unknown as IProjectWizardContext;
    vi.mocked(fse.pathExists).mockResolvedValue(true);
    vi.mocked(fse.ensureDir).mockResolvedValue(undefined);
    vi.mocked(detectCustomCodeTargetFramework).mockResolvedValue(undefined);
    vi.mocked(getOrCreateDesignTimeDirectory).mockResolvedValue('D:\\workspace\\logicapp\\workflow-designtime');
    vi.mocked(removeFromGitIgnore).mockResolvedValue(undefined);
  });

  it('overwrites all generated VS Code files after confirmation', async () => {
    showWarningMessage.mockResolvedValue(DialogResponses.yes);

    await new InitProjectStep().execute(context);

    expect(writeFormattedJson).toHaveBeenCalledTimes(4);
    expect(writeFormattedJson).toHaveBeenCalledWith(path.join(projectPath, '.vscode', 'tasks.json'), undefined);
    expect(writeFormattedJson).toHaveBeenCalledWith(path.join(projectPath, '.vscode', 'launch.json'), undefined);
    expect(writeFormattedJson).toHaveBeenCalledWith(path.join(projectPath, '.vscode', 'settings.json'), undefined);
    expect(writeFormattedJson).toHaveBeenCalledWith(path.join(projectPath, '.vscode', 'extensions.json'), undefined);
  });

  it('preserves existing VS Code files when overwrite is declined', async () => {
    showWarningMessage.mockResolvedValue(undefined);

    await new InitProjectStep().execute(context);

    expect(writeFormattedJson).not.toHaveBeenCalled();
  });
});
