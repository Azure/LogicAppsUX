import { installDesignTimeDiagnostics } from './test/e2e/designTimeDiagnostics';
import { activate as activateExtension, deactivate } from './main';
import { subscribeDesignTimeProcessEvents } from './app/utils/codeless/designTimeProcessEvents';
import type * as vscode from 'vscode';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(installDesignTimeDiagnostics(subscribeDesignTimeProcessEvents));
  await activateExtension(context);
}

export { deactivate };
