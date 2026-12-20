import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as zlib from 'zlib';
import { buildJsonIndex, buildJsonlIndex, JsonIndex } from './indexer';
import {
  buildDisplayTree,
  createViewState,
  initialExpanded,
  revealNode,
  walkChildIds,
  ancestorsOf,
  displayPathOf,
  jsonPathOf,
  DisplayNode,
  DisplayRow,
  OrderMode,
  ViewState,
} from './model';
import { layoutDisplayTree } from './layout';
import { searchIndex, nodeAtOffset, jsonlLineRootId } from './search';
import {
  computeArrayProfile,
  filterArrayChildren,
  predicateLabel,
  PREDICATE_OPS,
  Predicate,
  PredicateOp,
} from './profile';
import { diffIndexes, DiffResult } from './diff';
import {
  serializeState,
  deserializeState,
  expandToDepth,
  expandSubtree,
  BookmarkState,
  CameraState,
} from './state';

/**
 * Extension host side (RESEARCH.md §6): all graph state lives here.
 * The webview is a dumb Canvas renderer — it receives the laid-out visible
 * display tree (model.ts) and posts interaction requests back; it never
 * sees the raw file.
 *
 * v0.3 phase 1 adds the QoL layer on top: search + reveal, reveal-in-editor
 * (the indexer's byte offsets make both directions cheap), copy helpers, a
 * long-string inspector feed, per-file persisted view state with bookmarks,
 * budgeted expansion controls, focus/isolate, a file-change banner, gzip
 * input, and JSONL record navigation. Everything is data-agnostic — no
 * feature assumes anything about the shape of the user's JSON.
 */

/** Display-card budget for bulk expansion actions. */
const CARD_BUDGET = 3000;

/** Walk mode hands at most this many child ids to the webview. */
const WALK_CAP = 5000;

interface GraphRowMessage {
  kind: DisplayRow['kind'];
  text: string;
  key: string | null;
  value?: string;
  valueType?: string;
  summary?: string;
  childId?: number;
  longString?: boolean;
  hint?: string;
}

interface GraphNodeMessage {
  id: number;
  parentId: number;
  /** Raw key (or '(root)') — tooltips, breadcrumbs, legends. */
  name: string;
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
  warn: boolean;
  warnCount: number;
  heat?: {
    rows: number;
    cols: number;
    values: number[];
    valueCounts: [number, number][];
  };
}

interface LoadedFile {
  text: string;
  index: JsonIndex;
  isJsonl: boolean;
  isGz: boolean;
  fileSize: number;
}

async function readAndIndex(uri: vscode.Uri): Promise<LoadedFile> {
  const lower = uri.fsPath.toLowerCase();
  const isGz = lower.endsWith('.gz');
  const inner = isGz ? lower.slice(0, -3) : lower;
  const isJsonl = inner.endsWith('.jsonl');
  const stat = await fs.stat(uri.fsPath);
  let text: string;
  if (isGz) {
    const buf = await fs.readFile(uri.fsPath);
    text = zlib.gunzipSync(buf).toString('utf8');
  } else {
    text = await fs.readFile(uri.fsPath, 'utf8');
  }
  const index = isJsonl ? buildJsonlIndex(text) : buildJsonIndex(text);
  return { text, index, isJsonl, isGz, fileSize: stat.size };
}

function countErrors(index: JsonIndex): number {
  let n = 0;
  for (let id = 0; id < index.count; id++) {
    if (index.type[id] === 'error') {
      n++;
    }
  }
  return n;
}

/** Loose validation of a predicate arriving from the webview. */
function parsePredicate(raw: unknown): Predicate | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (
    typeof r.op !== 'string' ||
    !(PREDICATE_OPS as readonly string[]).includes(r.op)
  ) {
    return null;
  }
  if (r.field !== null && typeof r.field !== 'string') {
    return null;
  }
  return {
    field: r.field as string | null,
    op: r.op as PredicateOp,
    value: typeof r.value === 'string' ? r.value : '',
  };
}

class FlowSession {
  readonly state: ViewState = createViewState();
  index: JsonIndex;
  text: string;
  isJsonl: boolean;
  isGz: boolean;
  fileSize: number;
  errorCount: number;
  bookmarks: BookmarkState[] = [];
  selectedId: number | null = null;
  camera: CameraState | null = null;

  /** Pager display id -> index id of the chunked parent; rebuilt per send. */
  private pagerParents = new Map<number, number>();
  private webviewReady = false;
  private focusOnNextSend: number | null = null;
  private noteOnNextSend: string | null = null;
  private restorePending = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    loaded: LoadedFile,
    readonly uri: vscode.Uri,
    readonly fileName: string,
    private readonly panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.index = loaded.index;
    this.text = loaded.text;
    this.isJsonl = loaded.isJsonl;
    this.isGz = loaded.isGz;
    this.fileSize = loaded.fileSize;
    this.errorCount = countErrors(this.index);

    const cfg = vscode.workspace.getConfiguration('jsonFlowViewer');
    this.state.chunkSize = Math.max(
      5,
      cfg.get<number>('chunkSize', 50) || 50,
    );
    this.state.rowCap = Math.max(2, cfg.get<number>('rowCap', 10) || 10);
    this.state.orderMode =
      cfg.get<string>('defaultOrder', 'source') === 'small-first'
        ? 'small-first'
        : 'source';
    this.state.expanded = initialExpanded(
      this.index,
      0,
      this.state.chunkSize,
    );
    this.restore();
  }

  private get storageKey(): string {
    return `jsonFlowViewer.state.${this.uri.toString()}`;
  }

  private restore(): void {
    const saved = deserializeState(
      this.context.workspaceState.get(this.storageKey),
    );
    if (!saved || saved.fileSize !== this.fileSize) {
      return;
    }
    const valid = (id: number): boolean => id >= 0 && id < this.index.count;
    this.state.expanded = new Set(
      saved.expanded.filter((id) => valid(id) && this.index.hasChildren(id)),
    );
    if (this.state.expanded.size === 0) {
      this.state.expanded = initialExpanded(
        this.index,
        0,
        this.state.chunkSize,
      );
    }
    this.state.rowsExpanded = new Set(saved.rowsExpanded.filter(valid));
    this.state.chunkShown = new Map(
      saved.chunkShown.filter(([id]) => valid(id)),
    );
    this.state.heatOpen = new Set(saved.heatOpen.filter(valid));
    this.state.orderMode = saved.orderMode;
    this.state.focusRoot =
      saved.focusRoot >= 0 && valid(saved.focusRoot) ? saved.focusRoot : -1;
    if (this.state.focusRoot >= 0) {
      this.state.expanded.add(this.state.focusRoot);
    }
    this.bookmarks = saved.bookmarks.filter((b) => valid(b.id));
    this.camera = saved.camera;
    this.selectedId =
      saved.selectedId !== null && valid(saved.selectedId)
        ? saved.selectedId
        : null;
    this.restorePending = true;
  }

  private scheduleSave(): void {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => this.persistNow(), 400);
  }

  persistNow(): void {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    void this.context.workspaceState.update(
      this.storageKey,
      serializeState(this.state, {
        fileSize: this.fileSize,
        bookmarks: this.bookmarks,
        camera: this.camera,
        selectedId: this.selectedId,
      }),
    );
  }

  /** Called by the message router when the webview (re)loads. */
  onReady(): void {
    this.webviewReady = true;
    if (this.camera !== null || this.selectedId !== null) {
      this.restorePending = true;
    }
    this.sendGraph();
  }

  sendGraph(): void {
    if (!this.webviewReady) {
      return; // one-shot fields stay queued until the webview is listening
    }
    const rootId = this.state.focusRoot >= 0 ? this.state.focusRoot : 0;
    const tree = buildDisplayTree(this.index, this.state, rootId);
    const layout = layoutDisplayTree(tree);

    this.pagerParents = new Map<number, number>();
    const nodes: GraphNodeMessage[] = layout.nodes.map((n) => {
      if (n.kind === 'pager') {
        this.pagerParents.set(n.id, n.parentIndexId);
      }
      return this.toMessage(n);
    });

    const focusId = this.focusOnNextSend;
    const note = this.noteOnNextSend;
    const restore = this.restorePending
      ? { selectedId: this.selectedId, camera: this.camera }
      : null;
    this.focusOnNextSend = null;
    this.noteOnNextSend = null;
    this.restorePending = false;

    let filterInfo: {
      arrayId: number;
      label: string;
      matched: number;
      total: number;
    } | null = null;
    if (this.state.filter !== null && this.state.filterArrayId >= 0) {
      const arrayId = this.state.filterArrayId;
      filterInfo = {
        arrayId,
        label: predicateLabel(this.state.filter),
        matched: filterArrayChildren(this.index, arrayId, this.state.filter)
          .length,
        total: this.index.childCount[arrayId],
      };
    }

    void this.panel.webview.postMessage({
      type: 'graph',
      nodes,
      edges: layout.edges,
      width: layout.width,
      height: layout.height,
      totalNodes: this.index.count,
      fileName: this.fileName,
      orderMode: this.state.orderMode,
      errorCount: this.errorCount,
      isJsonl: this.isJsonl,
      bookmarks: this.bookmarks,
      bookmarkIds: this.bookmarks.map((b) => b.id),
      focusPath:
        this.state.focusRoot >= 0
          ? displayPathOf(this.index, this.state.focusRoot) || '(root)'
          : null,
      focusId,
      note,
      restore,
      filterInfo,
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
      name:
        n.indexId >= 0 ? (this.index.key[n.indexId] ?? '(root)') : n.header,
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
        longString: r.longString,
        hint: r.hint,
      })),
      descendantCount: n.descendantCount,
      childCount: n.childCount,
      expanded: n.expanded,
      hasChildren: n.hasChildren,
      heatEligible: n.heatEligible,
      path: n.path,
      warn: n.warn,
      warnCount: n.warnCount,
      heat: n.heat
        ? {
            rows: n.heat.rows,
            cols: n.heat.cols,
            values: n.heat.values,
            valueCounts: n.heat.valueCounts,
          }
        : undefined,
    };
  }

  private postNote(text: string): void {
    if (this.webviewReady) {
      void this.panel.webview.postMessage({ type: 'note', text });
    }
  }

  // -- existing interactions -------------------------------------------------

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
    this.scheduleSave();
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
    this.scheduleSave();
  }

  more(pagerId: number): void {
    const parent = this.pagerParents.get(pagerId);
    if (parent === undefined) {
      return;
    }
    const st = this.state;
    st.chunkShown.set(parent, (st.chunkShown.get(parent) ?? 1) + 1);
    this.sendGraph();
    this.scheduleSave();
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
    this.scheduleSave();
  }

  setOrder(mode: OrderMode): void {
    this.state.orderMode = mode;
    this.sendGraph();
    this.scheduleSave();
  }

  // -- search + reveal ---------------------------------------------------------

  search(query: string, scopeId: number | null): void {
    const outcome = searchIndex(this.index, query, {
      scopeRootId: scopeId === null ? undefined : scopeId,
    });
    const cardIds = outcome.ids.map((id) => this.focusCardFor(id));
    void this.panel.webview.postMessage({
      type: 'searchResults',
      query,
      ids: outcome.ids,
      cardIds,
      total: outcome.total,
      truncated: outcome.truncated,
    });
  }

  /** Deepest card (non-empty container, or the root) at or above a node. */
  private focusCardFor(id: number): number {
    let cur = id;
    for (;;) {
      const t = this.index.type[cur];
      if (
        (t === 'object' || t === 'array') &&
        (this.index.childCount[cur] > 0 || cur === 0)
      ) {
        return cur;
      }
      const parent = this.index.parentId[cur];
      if (parent < 0) {
        return cur;
      }
      cur = parent;
    }
  }

  /** Expand ancestors + fix chunks so the node is visible, then focus it. */
  reveal(id: number): void {
    if (id < 0 || id >= this.index.count) {
      return;
    }
    const st = this.state;
    if (
      st.focusRoot >= 0 &&
      id !== st.focusRoot &&
      !ancestorsOf(this.index, id).includes(st.focusRoot)
    ) {
      st.focusRoot = -1; // the target lives outside the isolated subtree
    }
    revealNode(this.index, st, id);
    const cardId = this.focusCardFor(id);
    this.selectedId = cardId;
    this.focusOnNextSend = cardId;
    this.sendGraph();
    this.scheduleSave();
  }

  goToLine(line: number): void {
    const id = jsonlLineRootId(this.index, line);
    if (id < 0) {
      this.postNote(`Line ${line} is blank or out of range`);
      return;
    }
    this.reveal(id);
  }

  // -- profile / filter / walk (phase 2) -------------------------------------

  getProfile(id: number): void {
    if (id < 0 || id >= this.index.count || this.index.type[id] !== 'array') {
      return;
    }
    void this.panel.webview.postMessage({
      type: 'profile',
      arrayId: id,
      profile: computeArrayProfile(this.index, id),
    });
  }

  setFilter(id: number, pred: Predicate | null): void {
    if (pred === null) {
      this.state.filter = null;
      this.state.filterArrayId = -1;
    } else {
      if (id < 0 || id >= this.index.count || this.index.type[id] !== 'array') {
        return;
      }
      this.state.filter = pred;
      this.state.filterArrayId = id;
      // The narrowing is only visible with the array open.
      this.state.expanded.add(id);
    }
    this.sendGraph();
    this.scheduleSave();
  }

  walkInfo(id: number): void {
    if (id < 0 || id >= this.index.count || this.index.type[id] !== 'array') {
      return;
    }
    const ids = walkChildIds(this.index, this.state, id);
    void this.panel.webview.postMessage({
      type: 'walkInfo',
      arrayId: id,
      childIds: ids.slice(0, WALK_CAP),
      total: ids.length,
      truncated: ids.length > WALK_CAP,
    });
  }

  // -- editor bridge -----------------------------------------------------------

  async revealInEditor(id: number): Promise<void> {
    if (id < 0 || id >= this.index.count) {
      return;
    }
    if (this.isGz) {
      void vscode.window.showInformationMessage(
        'JSON Flow: Reveal in Editor is not available for gzipped files.',
      );
      return;
    }
    const doc = await vscode.workspace.openTextDocument(this.uri);
    const start = doc.positionAt(this.index.start[id]);
    const end = doc.positionAt(this.index.end[id]);
    const editor = await vscode.window.showTextDocument(doc, {
      preview: false,
    });
    const range = new vscode.Range(start, end);
    editor.selection = new vscode.Selection(start, end);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  }

  // -- copy + inspector feed -----------------------------------------------------

  private prettySlice(id: number): string {
    const slice = this.index.slice(this.text, id);
    try {
      return JSON.stringify(JSON.parse(slice), null, 2);
    } catch {
      return slice;
    }
  }

  async copy(what: string, id: number): Promise<void> {
    if (id < 0 || id >= this.index.count) {
      return;
    }
    let text: string;
    let label: string;
    if (what === 'path') {
      text = jsonPathOf(this.index, id);
      label = 'path';
    } else if (what === 'value') {
      const slice = this.index.slice(this.text, id);
      if (this.index.type[id] === 'string') {
        try {
          text = String(JSON.parse(slice));
        } catch {
          text = slice;
        }
      } else if (
        this.index.type[id] === 'object' ||
        this.index.type[id] === 'array'
      ) {
        text = this.prettySlice(id);
      } else {
        text = slice;
      }
      label = 'value';
    } else {
      text = this.prettySlice(id);
      label = 'subtree JSON';
    }
    await vscode.env.clipboard.writeText(text);
    this.postNote(`Copied ${label}`);
  }

  async copyRaw(text: string): Promise<void> {
    await vscode.env.clipboard.writeText(text);
    this.postNote('Copied text');
  }

  getText(id: number): void {
    if (id < 0 || id >= this.index.count) {
      return;
    }
    const slice = this.index.slice(this.text, id);
    let text = slice;
    if (this.index.type[id] === 'string') {
      try {
        text = String(JSON.parse(slice));
      } catch {
        // keep the raw slice
      }
    }
    void this.panel.webview.postMessage({
      type: 'text',
      id,
      text,
      label: displayPathOf(this.index, id) || '(root)',
    });
  }

  // -- bookmarks / focus / expansion controls -------------------------------------

  toggleBookmark(id: number): void {
    if (id < 0 || id >= this.index.count) {
      return;
    }
    const at = this.bookmarks.findIndex((b) => b.id === id);
    if (at >= 0) {
      this.bookmarks.splice(at, 1);
      this.postNote('Bookmark removed');
    } else {
      this.bookmarks.push({
        id,
        label: displayPathOf(this.index, id) || '(root)',
      });
      this.postNote('Bookmarked');
    }
    this.sendGraph();
    this.scheduleSave();
  }

  setFocus(id: number): void {
    if (id < 0 || id >= this.index.count) {
      return;
    }
    this.state.focusRoot = id;
    this.state.expanded.add(id);
    this.selectedId = id;
    this.sendGraph();
    this.scheduleSave();
  }

  exitFocus(): void {
    this.state.focusRoot = -1;
    this.sendGraph();
    this.scheduleSave();
  }

  collapseAll(): void {
    const base = this.state.focusRoot >= 0 ? this.state.focusRoot : 0;
    this.state.expanded = new Set([base]);
    this.sendGraph();
    this.scheduleSave();
  }

  expandDepth(depth: number): void {
    const base = this.state.focusRoot >= 0 ? this.state.focusRoot : 0;
    const res = expandToDepth(this.index, depth, CARD_BUDGET, base);
    this.state.expanded = res.expanded;
    if (res.capped) {
      this.noteOnNextSend =
        res.depthUsed > 0
          ? `Expansion stopped at depth ${res.depthUsed} (${CARD_BUDGET.toLocaleString()}-card budget)`
          : `Even depth 1 exceeds the ${CARD_BUDGET.toLocaleString()}-card budget`;
    }
    this.sendGraph();
    this.scheduleSave();
  }

  expandSubtree(id: number): void {
    const base = this.state.focusRoot >= 0 ? this.state.focusRoot : 0;
    const res = expandSubtree(this.index, id, CARD_BUDGET, this.state.expanded, base);
    this.state.expanded = res.expanded;
    if (res.capped) {
      this.noteOnNextSend = `Subtree expansion stopped (${CARD_BUDGET.toLocaleString()}-card budget)`;
    }
    this.sendGraph();
    this.scheduleSave();
  }

  // -- webview state reports --------------------------------------------------------

  setSelected(id: number | null): void {
    this.selectedId = id;
    this.scheduleSave();
  }

  setCamera(camera: CameraState): void {
    this.camera = camera;
    this.scheduleSave();
  }

  // -- file watching / export ---------------------------------------------------------

  notifyFileChanged(): void {
    if (this.webviewReady) {
      void this.panel.webview.postMessage({ type: 'fileChanged' });
    }
  }

  async reload(): Promise<void> {
    try {
      const loaded = await readAndIndex(this.uri);
      this.index = loaded.index;
      this.text = loaded.text;
      this.isJsonl = loaded.isJsonl;
      this.isGz = loaded.isGz;
      this.fileSize = loaded.fileSize;
      this.errorCount = countErrors(this.index);
      const valid = (id: number): boolean => id >= 0 && id < this.index.count;
      const st = this.state;
      st.expanded = new Set(
        [...st.expanded].filter((id) => valid(id) && this.index.hasChildren(id)),
      );
      if (st.expanded.size === 0) {
        st.expanded = initialExpanded(this.index, 0, st.chunkSize);
      }
      st.rowsExpanded = new Set([...st.rowsExpanded].filter(valid));
      st.chunkShown = new Map(
        [...st.chunkShown.entries()].filter(([id]) => valid(id)),
      );
      st.heatOpen = new Set([...st.heatOpen].filter(valid));
      if (st.focusRoot >= 0 && !valid(st.focusRoot)) {
        st.focusRoot = -1;
      }
      if (st.filterArrayId >= 0 && !valid(st.filterArrayId)) {
        st.filterArrayId = -1;
        st.filter = null;
      }
      this.bookmarks = this.bookmarks.filter((b) => valid(b.id));
      if (this.selectedId !== null && !valid(this.selectedId)) {
        this.selectedId = null;
      }
      this.sendGraph();
      this.scheduleSave();
    } catch (err) {
      void vscode.window.showErrorMessage(
        `JSON Flow: could not reload file: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async exportPng(dataUrl: string): Promise<void> {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) {
      return;
    }
    const base = this.fileName.replace(/\.(jsonl?|jsonl?\.gz|gz)$/i, '');
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(this.uri, '..', `${base}-flow.png`),
      filters: { 'PNG image': ['png'] },
    });
    if (!target) {
      return;
    }
    await fs.writeFile(
      target.fsPath,
      Buffer.from(dataUrl.slice(comma + 1), 'base64'),
    );
    this.postNote(`Saved ${path.basename(target.fsPath)}`);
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; img-src data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden;
    background: var(--vscode-editor-background); color: var(--vscode-editor-foreground);
    font-family: var(--vscode-font-family); }
  #wrap { display: flex; flex-direction: column; height: 100%; }
  .hidden { display: none !important; }
  #toolbar { display: flex; align-items: center; gap: 6px; padding: 4px 8px;
    border-bottom: 1px solid var(--vscode-panel-border); font-size: 12px;
    background: var(--vscode-editor-background); flex: none; flex-wrap: wrap; }
  #tb-file { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
  #toolbar button, .menu button { background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px;
    padding: 2px 8px; font-size: 12px; font-family: inherit; cursor: pointer; white-space: nowrap; }
  #toolbar button:hover, .menu button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  #toolbar button[aria-pressed="true"] { background: var(--vscode-button-background);
    color: var(--vscode-button-foreground); }
  #toolbar button:disabled { opacity: 0.4; cursor: default; }
  #toolbar input[type="text"], #toolbar input[type="number"] {
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px;
    padding: 2px 6px; font-size: 12px; font-family: inherit; }
  #search-input { width: 150px; }
  #line-input { width: 64px; }
  #search-count { color: var(--vscode-descriptionForeground); white-space: nowrap; min-width: 74px; }
  #focus-chip { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground);
    border-radius: 8px; padding: 1px 4px 1px 8px; display: inline-flex; align-items: center; gap: 4px; }
  #focus-chip button { padding: 0 5px; }
  #filter-chip { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground);
    border-radius: 8px; padding: 1px 4px 1px 8px; display: inline-flex; align-items: center; gap: 4px; }
  #filter-chip button { padding: 0 5px; }
  .strip { padding: 5px 10px; font-size: 12px; border-bottom: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editor-background); flex: none; }
  #filterbar, #walkbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .strip button, .strip select { background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px;
    padding: 2px 8px; font-size: 12px; font-family: inherit; cursor: pointer; white-space: nowrap; }
  .strip select { background: var(--vscode-dropdown-background, var(--vscode-input-background));
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
    border-color: var(--vscode-dropdown-border, var(--vscode-input-border, transparent)); cursor: pointer; }
  .strip button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .strip input[type="text"] { background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px;
    padding: 2px 6px; font-size: 12px; font-family: inherit; }
  #filter-value { width: 130px; }
  .strip-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
  #profile-title { font-weight: 600; }
  #profile-note, #walk-pos { color: var(--vscode-descriptionForeground); }
  .strip-head button { margin-left: auto; padding: 0 6px; }
  #profile-body { max-height: 190px; overflow: auto; }
  #profile-body .mix { color: var(--vscode-descriptionForeground); margin-bottom: 4px; }
  #profile-body table { border-collapse: collapse; }
  #profile-body th { text-align: left; font-weight: 600; padding: 1px 14px 3px 0;
    color: var(--vscode-descriptionForeground); }
  #profile-body td { padding: 1px 14px 1px 0; vertical-align: top;
    font-family: var(--vscode-editor-font-family); font-size: 12px; }
  #profile-body tr.keyrow { cursor: pointer; }
  #profile-body tr.keyrow:hover td { color: var(--vscode-textLink-foreground); }
  #profile-body .detail { font-family: var(--vscode-font-family); color: var(--vscode-foreground); }
  #tb-counts { margin-left: auto; color: var(--vscode-descriptionForeground); white-space: nowrap; }
  #crumbs { padding: 2px 10px; font-size: 12px; border-bottom: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis; flex: none; }
  #crumbs .seg { cursor: pointer; }
  #crumbs .seg:hover { color: var(--vscode-textLink-foreground); text-decoration: underline; }
  #file-banner { display: flex; align-items: center; gap: 8px; padding: 4px 10px; font-size: 12px;
    background: var(--vscode-editorWidget-background); border-bottom: 1px solid var(--vscode-panel-border); flex: none; }
  #canvas-wrap { position: relative; flex: 1; min-height: 0; display: flex; }
  #canvas { flex: 1; display: block; min-height: 0; width: 100%; cursor: grab; outline: none; }
  #canvas.dragging { cursor: grabbing; }
  #minimap { position: absolute; left: 10px; bottom: 10px; width: 180px; height: 120px;
    border: 1px solid var(--vscode-panel-border); border-radius: 4px;
    background: var(--vscode-editor-background); opacity: 0.92; cursor: pointer; }
  #zoomctl { position: absolute; right: 10px; bottom: 10px; display: flex; gap: 4px; align-items: center; }
  #zoomctl button { background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px;
    min-width: 26px; padding: 2px 6px; font-size: 12px; font-family: inherit; cursor: pointer; }
  #zoom-label { min-width: 44px; }
  #tooltip { position: absolute; pointer-events: none; z-index: 30; padding: 2px 7px; font-size: 12px;
    background: var(--vscode-editorHoverWidget-background); color: var(--vscode-editorHoverWidget-foreground);
    border: 1px solid var(--vscode-editorHoverWidget-border); border-radius: 4px; white-space: nowrap; }
  #legend { position: absolute; top: 10px; right: 10px; z-index: 20; max-width: 300px;
    padding: 6px 8px; font-size: 11px; border-radius: 4px;
    background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border); }
  #legend .chip { display: inline-flex; align-items: center; gap: 4px; margin: 2px 4px 2px 0; }
  #legend .sw { width: 11px; height: 11px; border-radius: 2px; display: inline-block; }
  #legend .grad { height: 10px; border-radius: 2px; margin: 3px 0; }
  .menu { position: fixed; z-index: 50; min-width: 180px; padding: 4px;
    background: var(--vscode-menu-background, var(--vscode-editorWidget-background));
    color: var(--vscode-menu-foreground, var(--vscode-editor-foreground));
    border: 1px solid var(--vscode-menu-border, var(--vscode-panel-border));
    border-radius: 5px; box-shadow: 0 4px 14px rgba(0,0,0,0.35); display: flex; flex-direction: column; gap: 2px; }
  .menu button { text-align: left; background: transparent; border: none; color: inherit; padding: 4px 8px; }
  .menu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); }
  .menu .empty { padding: 4px 8px; color: var(--vscode-descriptionForeground); }
  #inspector { position: absolute; top: 0; right: 0; bottom: 0; width: min(460px, 60%); z-index: 40;
    display: flex; flex-direction: column; background: var(--vscode-sideBar-background);
    border-left: 1px solid var(--vscode-panel-border); box-shadow: -4px 0 14px rgba(0,0,0,0.3); }
  #inspector header { display: flex; align-items: center; gap: 6px; padding: 6px 8px;
    border-bottom: 1px solid var(--vscode-panel-border); font-size: 12px; }
  #inspector-title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #inspector-find { flex: 1; min-width: 60px; background: var(--vscode-input-background);
    color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 4px; padding: 2px 6px; font-size: 12px; font-family: inherit; }
  #inspector header button { background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground); border: 1px solid var(--vscode-button-border, transparent);
    border-radius: 4px; padding: 2px 8px; font-size: 12px; font-family: inherit; cursor: pointer; }
  #inspector-body { flex: 1; overflow: auto; padding: 10px; font-family: var(--vscode-editor-font-family);
    font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
  #inspector-body mark { background: var(--vscode-editor-findMatchHighlightBackground, #ea5c0055);
    color: inherit; border-radius: 2px; }
  #status { padding: 4px 10px; font-size: 12px; border-top: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; }
</style>
</head>
<body>
<div id="wrap">
  <div id="toolbar">
    <span id="tb-file"></span>
    <input id="search-input" type="text" placeholder="Search keys / values  ( / )">
    <span id="search-count"></span>
    <button id="btn-search-prev" type="button" title="Previous match">↑</button>
    <button id="btn-search-next" type="button" title="Next match">↓</button>
    <button id="btn-search-scope" type="button" aria-pressed="false" title="Scope search to the selected subtree">In selection</button>
    <button id="btn-fit" type="button">Fit</button>
    <button id="btn-order" type="button">Order: Source</button>
    <button id="btn-profile" type="button" title="Show or hide the array profile">Profile</button>
    <button id="btn-walk" type="button" title="Walk through the selected array's items">Walk</button>
    <span id="filter-chip" class="hidden"><span id="filter-chip-label"></span><button id="btn-filter-chip-x" type="button" title="Clear filter">✕</button></span>
    <button id="btn-depth" type="button" title="Expand to depth (card-budgeted)">Depth: 2</button>
    <button id="btn-collapse" type="button">Collapse all</button>
    <button id="btn-back" type="button" title="Back (Alt+←)">◀</button>
    <button id="btn-fwd" type="button" title="Forward (Alt+→)">▶</button>
    <button id="btn-bookmarks" type="button">Bookmarks</button>
    <button id="btn-png" type="button" title="Export current view as PNG">PNG</button>
    <span id="focus-chip" class="hidden"><span id="focus-label"></span><button id="btn-exit-focus" type="button" title="Exit focus">✕</button></span>
    <span id="gotoline" class="hidden"><input id="line-input" type="number" min="1" placeholder="Line"><button id="btn-goto" type="button">Go</button></span>
    <span id="tb-counts"></span>
  </div>
  <div id="profilestrip" class="strip hidden">
    <div class="strip-head">
      <span id="profile-title">Array profile</span>
      <span id="profile-note"></span>
      <button id="btn-profile-close" type="button" title="Hide profile">✕</button>
    </div>
    <div id="profile-body"></div>
  </div>
  <div id="filterbar" class="strip hidden">
    <span>Filter:</span>
    <select id="filter-field"></select>
    <select id="filter-op">
      <option value="=">=</option>
      <option value="!=">≠</option>
      <option value=">">&gt;</option>
      <option value="<">&lt;</option>
      <option value=">=">≥</option>
      <option value="<=">≤</option>
      <option value="contains">contains</option>
      <option value="exists">exists</option>
      <option value="missing">missing</option>
    </select>
    <input id="filter-value" type="text" placeholder="value">
    <button id="btn-filter-apply" type="button">Apply</button>
    <button id="btn-filter-clear" type="button">Clear</button>
  </div>
  <div id="walkbar" class="strip hidden">
    <span id="walk-label">Walk</span>
    <button id="btn-walk-prev" type="button" title="Previous item">⏮</button>
    <button id="btn-walk-play" type="button" title="Play / pause">▶</button>
    <button id="btn-walk-next" type="button" title="Next item">⏭</button>
    <span id="walk-pos"></span>
    <select id="walk-speed">
      <option value="1000">1x</option>
      <option value="500">2x</option>
      <option value="250">4x</option>
    </select>
    <button id="btn-walk-exit" type="button" title="Exit walk mode (Esc)">✕</button>
  </div>
  <div id="crumbs"></div>
  <div id="file-banner" class="hidden">
    <span>File changed on disk.</span>
    <button id="btn-reload" type="button">Reload</button>
    <button id="btn-banner-dismiss" type="button">Dismiss</button>
  </div>
  <div id="canvas-wrap">
    <canvas id="canvas" tabindex="0"></canvas>
    <canvas id="minimap" width="180" height="120"></canvas>
    <div id="zoomctl">
      <button id="btn-zoom-out" type="button">−</button>
      <button id="zoom-label" type="button" title="Fit view">100%</button>
      <button id="btn-zoom-in" type="button">+</button>
    </div>
    <div id="tooltip" class="hidden"></div>
    <div id="legend" class="hidden"></div>
    <aside id="inspector" class="hidden">
      <header>
        <span id="inspector-title"></span>
        <input id="inspector-find" type="text" placeholder="Find">
        <span id="inspector-find-count"></span>
        <button id="btn-inspector-copy" type="button">Copy</button>
        <button id="btn-inspector-close" type="button">✕</button>
      </header>
      <div id="inspector-body"></div>
    </aside>
  </div>
  <div id="status">Loading…</div>
</div>
<div id="ctx-menu" class="menu hidden"></div>
<div id="bm-menu" class="menu hidden"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

interface PanelEntry {
  panel: vscode.WebviewPanel;
  session: FlowSession;
}

async function openFlowchart(
  context: vscode.ExtensionContext,
  panels: Map<string, PanelEntry>,
  target: vscode.Uri | undefined,
): Promise<FlowSession | undefined> {
  const uri = target ?? vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== 'file') {
    void vscode.window.showErrorMessage(
      'JSON Flow: open a .json or .jsonl file first.',
    );
    return undefined;
  }

  const key = uri.toString();
  const existing = panels.get(key);
  if (existing) {
    existing.panel.reveal();
    return existing.session;
  }

  let loaded: LoadedFile;
  try {
    loaded = await readAndIndex(uri);
  } catch (err) {
    void vscode.window.showErrorMessage(
      `JSON Flow: could not read/index file: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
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

  const session = new FlowSession(loaded, uri, fileName, panel, context);
  panels.set(key, { panel, session });

  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(path.dirname(uri.fsPath), path.basename(uri.fsPath)),
  );
  watcher.onDidChange(() => session.notifyFileChanged());
  watcher.onDidCreate(() => session.notifyFileChanged());
  panel.onDidDispose(() => {
    watcher.dispose();
    session.persistNow();
    panels.delete(key);
  });

  panel.webview.html = getHtml(panel.webview, context.extensionUri);
  panel.webview.onDidReceiveMessage(
    (msg: {
      type?: string;
      id?: number;
      mode?: string;
      query?: string;
      scopeId?: number | null;
      what?: string;
      text?: string;
      line?: number;
      depth?: number;
      data?: string;
      x?: number;
      y?: number;
      zoom?: number;
      predicate?: unknown;
    }) => {
      const id = typeof msg.id === 'number' ? msg.id : -1;
      switch (msg.type) {
        case 'ready':
          session.onReady();
          break;
        case 'toggle':
          session.toggle(id);
          break;
        case 'toggleRows':
          session.toggleRows(id);
          break;
        case 'more':
          session.more(id);
          break;
        case 'toggleHeat':
          session.toggleHeat(id);
          break;
        case 'order':
          if (msg.mode === 'source' || msg.mode === 'small-first') {
            session.setOrder(msg.mode);
          }
          break;
        case 'search':
          if (typeof msg.query === 'string') {
            session.search(msg.query, msg.scopeId ?? null);
          }
          break;
        case 'reveal':
          session.reveal(id);
          break;
        case 'revealInEditor':
          void session.revealInEditor(id);
          break;
        case 'copy':
          if (typeof msg.what === 'string') {
            void session.copy(msg.what, id);
          }
          break;
        case 'copyRaw':
          if (typeof msg.text === 'string') {
            void session.copyRaw(msg.text);
          }
          break;
        case 'getText':
          session.getText(id);
          break;
        case 'bookmark':
          session.toggleBookmark(id);
          break;
        case 'focus':
          session.setFocus(id);
          break;
        case 'exitFocus':
          session.exitFocus();
          break;
        case 'collapseAll':
          session.collapseAll();
          break;
        case 'expandDepth':
          if (typeof msg.depth === 'number') {
            session.expandDepth(msg.depth);
          }
          break;
        case 'expandSubtree':
          session.expandSubtree(id);
          break;
        case 'goToLine':
          if (typeof msg.line === 'number') {
            session.goToLine(msg.line);
          }
          break;
        case 'getProfile':
          session.getProfile(id);
          break;
        case 'setFilter':
          session.setFilter(id, parsePredicate(msg.predicate));
          break;
        case 'walkInfo':
          session.walkInfo(id);
          break;
        case 'reload':
          void session.reload();
          break;
        case 'exportPng':
          if (typeof msg.data === 'string') {
            void session.exportPng(msg.data);
          }
          break;
        case 'select':
          session.setSelected(typeof msg.id === 'number' ? msg.id : null);
          break;
        case 'camera':
          if (
            typeof msg.x === 'number' &&
            typeof msg.y === 'number' &&
            typeof msg.zoom === 'number'
          ) {
            session.setCamera({ x: msg.x, y: msg.y, zoom: msg.zoom });
          }
          break;
      }
    },
    undefined,
    context.subscriptions,
  );
  return session;
}

/**
 * Reverse reveal: from the cursor position in a JSON text editor, show the
 * deepest node containing that offset in the flowchart (opening the panel
 * first if needed).
 */
async function revealFromEditor(
  context: vscode.ExtensionContext,
  panels: Map<string, PanelEntry>,
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    void vscode.window.showErrorMessage(
      'JSON Flow: put the cursor in a .json or .jsonl editor first.',
    );
    return;
  }
  const uri = editor.document.uri;
  if (uri.fsPath.toLowerCase().endsWith('.gz')) {
    void vscode.window.showInformationMessage(
      'JSON Flow: cursor reveal is not available for gzipped files; opening the flowchart instead.',
    );
    await openFlowchart(context, panels, uri);
    return;
  }
  const offset = editor.document.offsetAt(editor.selection.active);
  const session = await openFlowchart(context, panels, uri);
  if (!session) {
    return;
  }
  const id = nodeAtOffset(session.index, offset);
  session.reveal(id >= 0 ? id : 0);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getDiffHtml(
  webview: vscode.Webview,
  result: DiffResult,
  nameA: string,
  nameB: string,
): string {
  const nonce = Math.random().toString(36).slice(2, 18);
  const sections: { kind: string; title: string; count: number }[] = [
    { kind: 'only-a', title: `Only in ${nameA}`, count: result.onlyA },
    { kind: 'only-b', title: `Only in ${nameB}`, count: result.onlyB },
    { kind: 'value', title: 'Values differ', count: result.valueDiffs },
    { kind: 'type', title: 'Type changed', count: result.typeChanges },
  ];
  const byKind = new Map<string, typeof result.diffs>();
  for (const d of result.diffs) {
    const list = byKind.get(d.kind);
    if (list) {
      list.push(d);
    } else {
      byKind.set(d.kind, [d]);
    }
  }
  const rowsFor = (kind: string): string =>
    (byKind.get(kind) ?? [])
      .map((d) => {
        const click =
          d.aId >= 0
            ? ` class="row click" data-aid="${d.aId}" title="Show in ${escapeHtml(nameA)}"`
            : ' class="row"';
        const a =
          d.aPreview === null
            ? '<span class="missing">—</span>'
            : escapeHtml(d.aPreview);
        const b =
          d.bPreview === null
            ? '<span class="missing">—</span>'
            : escapeHtml(d.bPreview);
        return `<div${click}><span class="path">${escapeHtml(d.path || '(root)')}</span><span class="vals"><span class="va">${a}</span><span class="arrow">→</span><span class="vb">${b}</span></span></div>`;
      })
      .join('\n');
  const body =
    result.total === 0
      ? '<p class="same">The two documents are structurally identical — no differences found.</p>'
      : sections
          .filter((s) => s.count > 0)
          .map(
            (s) =>
              `<h2>${escapeHtml(s.title)} (${s.count.toLocaleString()})</h2>\n${rowsFor(s.kind)}`,
          )
          .join('\n');
  const capNote = result.truncated
    ? `<p class="note">Showing the first ${result.diffs.length.toLocaleString()} of ${result.total.toLocaleString()} differences.</p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { margin: 0; padding: 14px 18px; font-family: var(--vscode-font-family);
    font-size: 13px; background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground); }
  h1 { font-size: 15px; margin: 0 0 4px; }
  h2 { font-size: 13px; margin: 18px 0 6px; color: var(--vscode-descriptionForeground);
    text-transform: uppercase; letter-spacing: 0.04em; }
  .summary { color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
  .row { display: flex; gap: 14px; padding: 3px 8px; border-radius: 4px;
    font-family: var(--vscode-editor-font-family); font-size: 12.5px; }
  .row.click { cursor: pointer; }
  .row.click:hover { background: var(--vscode-list-hoverBackground); }
  .path { font-weight: 600; white-space: nowrap; }
  .vals { display: inline-flex; gap: 8px; overflow: hidden; }
  .va, .vb { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 340px; }
  .va { color: var(--vscode-charts-red, #f44747); }
  .vb { color: var(--vscode-charts-green, #89d185); }
  .arrow, .missing { color: var(--vscode-descriptionForeground); }
  .note, footer { color: var(--vscode-descriptionForeground); margin-top: 14px; }
  .same { font-size: 14px; }
</style>
</head>
<body>
<h1>${escapeHtml(nameA)} ↔ ${escapeHtml(nameB)}</h1>
<div class="summary">${result.total.toLocaleString()} difference${result.total === 1 ? '' : 's'} — ${result.onlyA.toLocaleString()} only in A · ${result.onlyB.toLocaleString()} only in B · ${result.valueDiffs.toLocaleString()} values · ${result.typeChanges.toLocaleString()} type changes</div>
${capNote}
${body}
<footer>This is a summary diff by path — not a synced dual view. Rows with a value on the left can be clicked to reveal that path in ${escapeHtml(nameA)}'s flowchart.</footer>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (ev) => {
    const row = ev.target.closest('[data-aid]');
    if (row) {
      vscode.postMessage({ type: 'reveal', aId: Number(row.getAttribute('data-aid')) });
    }
  });
</script>
</body>
</html>`;
}

/**
 * Compare command: the target file (A) opens as a flowchart; a second
 * file (B) is picked, both are indexed, and a summary diff panel shows
 * the paths that exist on only one side, changed values and type changes.
 */
async function compareFiles(
  context: vscode.ExtensionContext,
  panels: Map<string, PanelEntry>,
  target: vscode.Uri | undefined,
): Promise<void> {
  const uri = target ?? vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== 'file') {
    void vscode.window.showErrorMessage(
      'JSON Flow: open a .json or .jsonl file first.',
    );
    return;
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Compare',
    title: 'Compare with another file',
    filters: { 'JSON files': ['json', 'jsonl', 'gz'] },
  });
  if (!picked || picked.length === 0) {
    return;
  }
  const otherUri = picked[0];
  if (otherUri.toString() === uri.toString()) {
    void vscode.window.showInformationMessage(
      'JSON Flow: pick a different file to compare against.',
    );
    return;
  }

  const sessionA = await openFlowchart(context, panels, uri);
  if (!sessionA) {
    return;
  }
  let loadedB: LoadedFile;
  try {
    loadedB = await readAndIndex(otherUri);
  } catch (err) {
    void vscode.window.showErrorMessage(
      `JSON Flow: could not read/index the comparison file: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }

  const result = diffIndexes(sessionA.index, loadedB.index);
  const nameA = path.basename(uri.fsPath);
  const nameB = path.basename(otherUri.fsPath);
  const panel = vscode.window.createWebviewPanel(
    'jsonFlowDiff',
    `Diff: ${nameA} ↔ ${nameB}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: false },
  );
  panel.webview.html = getDiffHtml(panel.webview, result, nameA, nameB);
  panel.webview.onDidReceiveMessage(
    (msg: { type?: string; aId?: number }) => {
      if (msg.type === 'reveal' && typeof msg.aId === 'number') {
        const entry = panels.get(uri.toString());
        if (entry) {
          entry.panel.reveal();
        }
        sessionA.reveal(msg.aId);
      }
    },
    undefined,
    context.subscriptions,
  );
}

export function activate(context: vscode.ExtensionContext): void {
  const panels = new Map<string, PanelEntry>();
  context.subscriptions.push(
    vscode.commands.registerCommand('jsonFlowViewer.open', (uri?: vscode.Uri) =>
      openFlowchart(context, panels, uri),
    ),
    vscode.commands.registerCommand('jsonFlowViewer.revealFromEditor', () =>
      revealFromEditor(context, panels),
    ),
    vscode.commands.registerCommand(
      'jsonFlowViewer.compare',
      (uri?: vscode.Uri) => compareFiles(context, panels, uri),
    ),
  );
}

export function deactivate(): void {
  // Nothing to dispose beyond the command/panels VS Code owns.
}
