import * as vscode from 'vscode';
import { RdaDocument } from './rdaDocument';
import { classifyAndBuild } from './render/classify';

export class RdaEditorProvider implements vscode.CustomReadonlyEditorProvider<RdaDocument> {
  public static readonly viewType = 'rdaViewer.editor';

  constructor(private readonly context: vscode.ExtensionContext) {}

  static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      RdaEditorProvider.viewType,
      new RdaEditorProvider(context),
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      }
    );
  }

  async openCustomDocument(uri: vscode.Uri): Promise<RdaDocument> {
    return RdaDocument.create(uri);
  }

  async resolveCustomEditor(document: RdaDocument, webviewPanel: vscode.WebviewPanel): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };

    webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

    webviewPanel.webview.onDidReceiveMessage((message) => {
      if (message?.type === 'ready') {
        this.postState(webviewPanel, document);
      } else if (message?.type === 'selectObject') {
        this.postSelection(webviewPanel, document, message.index);
      }
    });
  }

  private postState(panel: vscode.WebviewPanel, document: RdaDocument): void {
    if (document.error) {
      panel.webview.postMessage({ type: 'error', message: document.error });
      return;
    }
    panel.webview.postMessage({
      type: 'init',
      objectNames: document.objects.map((o, i) => o.name ?? `[[${i + 1}]]`),
      formatVersion: document.formatVersion,
    });
    if (document.objects.length > 0) {
      this.postSelection(panel, document, 0);
    }
  }

  private postSelection(panel: vscode.WebviewPanel, document: RdaDocument, index: number): void {
    const obj = document.objects[index];
    if (!obj) return;
    try {
      const model = classifyAndBuild(obj.value);
      panel.webview.postMessage({ type: 'object', index, model });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      panel.webview.postMessage({ type: 'objectError', index, message });
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.css')
    );
    const nonce = getNonce();
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
  <link href="${styleUri}" rel="stylesheet" />
  <title>RDA/RDS Viewer</title>
</head>
<body>
  <div id="toolbar">
    <label for="objectSelect" id="objectSelectLabel" style="display:none;">Object:</label>
    <select id="objectSelect" style="display:none;"></select>
    <span id="formatInfo"></span>
  </div>
  <div id="content">Loading...</div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
