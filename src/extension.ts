import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { buildJsonIndex, buildJsonlIndex, JsonIndex } from './indexer';
import {
  buildDisplayTree,
  createViewState,
  initialExpanded,
  DisplayNode,
  DisplayRow,
  OrderMode,
  ViewState,
} from './model';
import { layoutDisplayTree } from './layout';

/**
 * Extension host side (RESEARCH.md §6): all graph state lives here.
 * The webview is a dumb Canvas renderer — it receives the laid-out visible
 * display tree (model.ts) and posts interaction requests back; it never
 * sees the raw file.
 */

interface GraphRowMessage {
  kind: DisplayRow['kind'];
  text: string;
  key: string | null;
  value?: string;
  valueType?: string;
  summary?: string;
  childId?: number;
}

interface GraphNodeMessage {
  id: number;
  parentId: number;
  x: number;
  y: number;
  w: number;
  h: number;
  header: string;
  sublabel?: string;
  type: string;
  rows: GraphRowMessage[];
  descendantCount: number;
  childCount: number;
  expanded: boolean;
  hasChildren: boolean;
  heatEligible: boolean;
  path: string;
  heat?: { rows: number; cols: number; values: number[] };
}

class FlowSession {
  readonly state: ViewState = createViewState();
  /** Pager display id -> index id of the chunked parent; rebuilt per send. */
  private pagerParents = new Map<number, number>();

  constructor(
    readonly index: JsonIndex,
    readonly fileName: string,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.state.expanded = initialExpanded(index);
  }

  sendGraph(): void {
    const tree = buildDisplayTree(this.index, this.state);
    const layout = layoutDisplayTree(tree);

    this.pagerParents = new Map<number, number>();
    const nodes: GraphNodeMessage[] = layout.nodes.map((n) => {
      if (n.kind === 'pager') {
        this.pagerParents.set(n.id, n.parentIndexId);
      }
      return this.toMessage(n);
    });

    void this.panel.webview.postMessage({
      type: 'graph',
      nodes,
      edges: layout.edges,
      width: layout.width,
      height: layout.height,
      totalNodes: this.index.count,
      fileName: this.fileName,
      orderMode: this.state.orderMode,
    });
  }

  private toMessage(n: DisplayNode): GraphNodeMessage {
    const type =
      n.kind === 'pager'
        ? 'pager'
        : n.kind === 'heatmap'
          ? 'heatmap'
          : this.index.type[n.indexId];
    return {
      id: n.id,
      parentId: n.parentId,
      x: n.x,
      y: n.y,
      w: n.w,
      h: n.h,
      header: n.header,
      sublabel: n.sublabel,
      type,
      rows: n.rows.map((r) => ({
        kind: r.kind,
        text: r.text,
        key: r.key,
        value: r.value,
        valueType: r.valueType,
        summary: r.summary,
        childId: r.childId,
      })),
      descendantCount: n.descendantCount,
      childCount: n.childCount,
      expanded: n.expanded,
      hasChildren: n.hasChildren,
      heatEligible: n.heatEligible,
      path: n.path,
      heat: n.heat
        ? { rows: n.heat.rows, cols: n.heat.cols, values: n.heat.values }
        : undefined,
    };
  }

  toggle(id: number): void {
    if (id < 0 || !this.index.hasChildren(id)) {
      return;
    }
    const st = this.state;
    if (st.heatOpen.has(id) && !st.expanded.has(id)) {
      // A heat-opened card that was collapsed again: next click returns it
      // to heatmap form. (heatmap -> open+expanded -> collapsed -> heatmap)
      st.heatOpen.delete(id);
    } else if (st.expanded.has(id)) {
      st.expanded.delete(id);
    } else {
      st.expanded.add(id);
    }
    this.sendGraph();
  }

  toggleRows(id: number): void {
    if (id < 0) {
      return;
    }
    if (this.state.rowsExpanded.has(id)) {
      this.state.rowsExpanded.delete(id);
    } else {
      this.state.rowsExpanded.add(id);
    }
    this.sendGraph();
  }

  more(pagerId: number): void {
    const parent = this.pagerParents.get(pagerId);
    if (parent === undefined) {
      return;
    }
    const st = this.state;
    st.chunkShown.set(parent, (st.chunkShown.get(parent) ?? 1) + 1);
    this.sendGraph();
  }

  toggleHeat(id: number): void {
    if (id < 0) {
      return;
    }
    // Open the heatmap into a normal card, already expanded so one click
    // drills straight into its child cards.
    this.state.heatOpen.add(id);
    this.state.expanded.add(id);
    this.sendGraph();
  }

  setOrder(mode: OrderMode): void {
    this.state.orderMode = mode;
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
  #toolbar { display: flex; align-items: center; gap: 8px; padding: 4px 8px;
    border-bottom: 1px solid var(--vscode-panel-border); font-size: 12px;
    background: var(--vscode-editor-background); flex: none; }
  #tb-file { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #toolbar button { background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px;
    padding: 2px 10px; font-size: 12px; font-family: inherit; cursor: pointer; white-space: nowrap; }
  #toolbar button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  #tb-counts { margin-left: auto; color: var(--vscode-descriptionForeground); white-space: nowrap; }
  #canvas { flex: 1; display: block; cursor: grab; min-height: 0; }
  #canvas.dragging { cursor: grabbing; }
  #status { padding: 4px 10px; font-size: 12px; border-top: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; }
</style>
</head>
<body>
<div id="wrap">
  <div id="toolbar">
    <span id="tb-file"></span>
    <button id="btn-fit" type="button">Fit</button>
    <button id="btn-order" type="button">Order: Source</button>
    <span id="tb-counts"></span>
  </div>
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
    (msg: { type?: string; id?: number; mode?: string }) => {
      if (msg.type === 'ready') {
        session.sendGraph();
      } else if (msg.type === 'toggle' && typeof msg.id === 'number') {
        session.toggle(msg.id);
      } else if (msg.type === 'toggleRows' && typeof msg.id === 'number') {
        session.toggleRows(msg.id);
      } else if (msg.type === 'more' && typeof msg.id === 'number') {
        session.more(msg.id);
      } else if (msg.type === 'toggleHeat' && typeof msg.id === 'number') {
        session.toggleHeat(msg.id);
      } else if (msg.type === 'order' && (msg.mode === 'source' || msg.mode === 'small-first')) {
        session.setOrder(msg.mode);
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
