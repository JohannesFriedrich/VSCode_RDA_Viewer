import * as vscode from 'vscode';
import { RdaEditorProvider } from './rdaEditorProvider';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(RdaEditorProvider.register(context));
}

export function deactivate(): void {
  // Nothing to clean up.
}
