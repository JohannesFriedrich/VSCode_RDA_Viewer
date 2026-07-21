import * as vscode from 'vscode';
import { loadRdaFile } from './parser/index';
import { RNamedObject } from './parser/types';

export class RdaDocument implements vscode.CustomDocument {
  private constructor(
    public readonly uri: vscode.Uri,
    public readonly objects: RNamedObject[],
    public readonly formatVersion: number,
    public readonly error?: string
  ) {}

  static async create(uri: vscode.Uri): Promise<RdaDocument> {
    const raw = await vscode.workspace.fs.readFile(uri);
    try {
      const { objects, formatVersion } = await loadRdaFile(Buffer.from(raw));
      return new RdaDocument(uri, objects, formatVersion);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return new RdaDocument(uri, [], 0, message);
    }
  }

  dispose(): void {
    // Nothing to release: parsed data is plain JS objects.
  }
}
