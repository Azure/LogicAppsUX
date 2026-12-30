import { DialogResponses } from '@microsoft/vscode-azext-utils';
import type { IProjectWizardContext } from '@microsoft/vscode-extension-logic-apps';
import * as fse from 'fs-extra';
import * as path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  generateExtensionsJson,
  generateLaunchJson,
  generateSettingsJson,
  generateTasksJson,
} from '../../../projectConsistency/fileGenerators';
import { detectCustomCodeTargetFramework } from '../../../utils/customCodeUtils';
import { getOrCreateDesignTimeDirectory } from '../../../utils/codeless/startDesignTimeApi';
import { writeFormattedJson } from '../../../utils/fs';
import { removeFromGitIgnore } from '../../../utils/git';
import { InitProjectStep } from '../initProjectStep';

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

describe('InitProjectStep', () => {
  const projectPath = path.join('D:\\workspace', 'logicapp');
  let context: IProjectWizardContext;
  let showWarningMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    showWarningMessage = vi.fn().mockResolvedValue(DialogResponses.yes);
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
    vi.mocked(getOrCreateDesignTimeDirectory).mockResolvedValue(undefined);
    vi.mocked(removeFromGitIgnore).mockResolvedValue(undefined);
    vi.mocked(generateTasksJson).mockReturnValue({ version: '2.0.0', tasks: [] });
    vi.mocked(generateLaunchJson).mockReturnValue({ version: '0.2.0', configurations: [] });
    vi.mocked(generateSettingsJson).mockReturnValue({ 'azureFunctions.suppressProject': true });
    vi.mocked(generateExtensionsJson).mockReturnValue({ recommendations: [] });
  });

  it('writes only the missing VS Code artifact after overwrite confirmation', async () => {
    vi.mocked(fse.pathExists).mockImplementation(async (filePath) => !String(filePath).endsWith('tasks.json'));

    await new InitProjectStep().execute(context);

    expect(showWarningMessage).toHaveBeenCalledOnce();
    expect(writeFormattedJson).toHaveBeenCalledTimes(1);
    expect(writeFormattedJson).toHaveBeenCalledWith(path.join(projectPath, '.vscode', 'tasks.json'), {
      version: '2.0.0',
      tasks: [],
    });
  });

  it('does not rewrite any existing VS Code artifact', async () => {
    await new InitProjectStep().execute(context);

    expect(showWarningMessage).toHaveBeenCalledOnce();
    expect(writeFormattedJson).not.toHaveBeenCalled();
  });
});
