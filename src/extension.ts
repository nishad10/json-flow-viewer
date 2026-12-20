import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { buildJsonIndex, buildJsonlIndex, JsonIndex } from './indexer';
import { layoutTree } from './layout';

/**
 * Extension host side (RESEARCH.md §6): all graph state lives here.
 * The webview is a dumb Canvas renderer — it receives the laid-out visible
 * graph and posts back toggle requests; it never sees the raw file.
 */

interface GraphNodeMessage {
  id: number;
  x: number;
  y: number;
  label: string;
  type: string;
  childCount: number;
  descendantCount: number;
  expanded: boolean;
  hasChildren: boolean;
}

function labelFor(index: JsonIndex, id: number): string {
  const key = index.key[id];
  const name = key === null ? '(root)' : key;
  const type = index.type[id];
  if (type === 'object') {
    return `${name} {${index.childCount[id]}}`;
  }
  if (type === 'array') {
    return `${name} [${index.childCount[id]}]`;
  }
  const preview = index.valuePreview[id] ?? '';
  const value = type === 'string' ? `"${preview}"` : preview;
  const label = key === null ? value : `${name}: ${value}`;
  return label.length > 60 ? label.slice(0, 60) + '…' : label;
}

class FlowSession {
  readonly expanded = new Set<number>();

  constructor(
    readonly index: JsonIndex,
    readonly fileName: string,
    private readonly panel: vscode.WebviewPanel,
  ) {
    // Initial expansion: root + depth <= 1, so the first paint is bounded —
    // top-level containers open one level, everything below stays collapsed.
    for (let id = 0; id < index.count; id++) {
      if (index.depth[id] <= 1 && index.hasChildren(id)) {
        this.expanded.add(id);
      }
    }
  }

  sendGraph(): void {
    const layout = layoutTree(this.index, this.expanded);
    const nodes: GraphNodeMessage[] = layout.nodes.map((n) => ({
      id: n.id,
      x: n.x,
      y: n.y,
      label: labelFor(this.index, n.id),
      type: this.index.type[n.id],
      childCount: this.index.childCount[n.id],
      descendantCount: this.index.descendantCount[n.id],
      expanded: this.expanded.has(n.id),
      hasChildren: this.index.hasChildren(n.id),
    }));
    void this.panel.webview.postMessage({
      type: 'graph',
      nodes,
      edges: layout.edges,
      width: layout.width,
      height: layout.height,
      totalNodes: this.index.count,
      fileName: this.fileName,
    });
  }

  toggle(id: number): void {
    if (!this.index.hasChildren(id)) {
      return;
    }
    if (this.expanded.has(id)) {
      this.expanded.delete(id);
    } else {
      this.expanded.add(id);
    }
    this.sendGraph();
  }
}

function getHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'main.js'),
  );
  const nonce = Math.random().toString(36).slice(2, 18);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden;
    background: var(--vscode-editor-background); color: var(--vscode-editor-foreground);
    font-family: var(--vscode-font-family); }
  #wrap { display: flex; flex-direction: column; height: 100%; }
  #canvas { flex: 1; display: block; cursor: grab; }
  #canvas.dragging { cursor: grabbing; }
  #status { padding: 4px 10px; font-size: 12px; border-top: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
</head>
<body>
<div id="wrap">
  <canvas id="canvas"></canvas>
  <div id="status">Loading…</div>
</div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

async function openFlowchart(
  context: vscode.ExtensionContext,
  target: vscode.Uri | undefined,
): Promise<void> {
  const uri =
    target ?? vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== 'file') {
    void vscode.window.showErrorMessage(
      'JSON Flow: open a .json or .jsonl file first.',
    );
    return;
  }

  let text: string;
  try {
    text = await fs.readFile(uri.fsPath, 'utf8');
  } catch (err) {
    void vscode.window.showErrorMessage(
      `JSON Flow: could not read file: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }

  const isJsonl = uri.fsPath.toLowerCase().endsWith('.jsonl');
  let index: JsonIndex;
  try {
    index = isJsonl ? buildJsonlIndex(text) : buildJsonIndex(text);
  } catch (err) {
    void vscode.window.showErrorMessage(
      `JSON Flow: could not index file: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }

  const fileName = path.basename(uri.fsPath);
  const panel = vscode.window.createWebviewPanel(
    'jsonFlowViewer',
    `Flow: ${fileName}`,
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: false,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    },
  );

  const session = new FlowSession(index, fileName, panel);
  panel.webview.html = getHtml(panel.webview, context.extensionUri);
  panel.webview.onDidReceiveMessage(
    (msg: { type?: string; id?: number }) => {
      if (msg.type === 'ready') {
        session.sendGraph();
      } else if (msg.type === 'toggle' && typeof msg.id === 'number') {
        session.toggle(msg.id);
      }
    },
    undefined,
    context.subscriptions,
  );
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'jsonFlowViewer.open',
      (uri?: vscode.Uri) => openFlowchart(context, uri),
    ),
  );
}

export function deactivate(): void {
  // Nothing to dispose beyond the command/panels VS Code owns.
}
