/**
 * Browser host session (Phase W1) — a port of the extension's FlowSession
 * (src/extension.ts) with every VS Code dependency replaced by an injected
 * effect, so the class stays DOM-free and unit-testable:
 *
 *   panel.webview.postMessage  -> effects.post
 *   vscode.env.clipboard       -> effects.copyText
 *   workspaceState             -> effects.storage (localStorage in host.ts)
 *   showSaveDialog + fs write  -> effects.downloadPng (browser download)
 *   fs read + zlib gunzip      -> effects.reload (host re-reads the File)
 *   getConfiguration           -> constructor options (extension defaults)
 *
 * Deliberate web differences, all surfaced as notes rather than silence:
 *   - revealInEditor posts "not available in the web version" (there is
 *     no text editor beside the canvas here).
 *   - No file watcher exists for a picked File, so the fileChanged banner
 *     never fires; Reload re-reads the same File object.
 *   - The compare command and reveal-from-editor command are extension
 *     commands, not renderer messages, so they simply do not exist here.
 */

import { JsonIndex } from '../src/indexer';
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
} from '../src/model';
import { layoutDisplayTree } from '../src/layout';
import { searchIndex, jsonlLineRootId } from '../src/search';
import {
  computeArrayProfile,
  filterArrayChildren,
  predicateLabel,
  PREDICATE_OPS,
  Predicate,
  PredicateOp,
} from '../src/profile';
import {
  serializeState,
  deserializeState,
  expandToDepth,
  expandSubtree,
  BookmarkState,
  CameraState,
} from '../src/state';

/** Display-card budget for bulk expansion actions. */
const CARD_BUDGET = 3000;

/** Walk mode hands at most this many child ids to the webview. */
const WALK_CAP = 5000;

export interface WebLoadedFile {
  text: string;
  index: JsonIndex;
  isJsonl: boolean;
  isGz: boolean;
  fileSize: number;
}

export interface SessionStorage {
  read(): unknown;
  write(value: unknown): void;
}

export interface SessionEffects {
  /** Deliver a host -> renderer message (the webview postMessage slot). */
  post(msg: Record<string, unknown>): void;
  /** Write text to the clipboard; resolves false when unavailable. */
  copyText(text: string): Promise<boolean>;
  /** Save a PNG data URL as a browser download. */
  downloadPng(dataUrl: string, fileName: string): void;
  /** Per-file persisted view state (serializeState output). */
  storage: SessionStorage;
  /** Re-read + re-index the current file (Reload button). */
  reload(): Promise<WebLoadedFile>;
}

export interface SessionOptions {
  chunkSize?: number;
  rowCap?: number;
  defaultOrder?: OrderMode;
}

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

function countErrors(index: JsonIndex): number {
  let n = 0;
  for (let id = 0; id < index.count; id++) {
    if (index.type[id] === 'error') {
      n++;
    }
  }
  return n;
}

/** Loose validation of a predicate arriving from the renderer. */
export function parsePredicate(raw: unknown): Predicate | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.op !== 'string' || !(PREDICATE_OPS as readonly string[]).includes(r.op)) {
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

export interface IncomingMessage {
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
}

export class WebFlowSession {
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
  private rendererReady = false;
  private focusOnNextSend: number | null = null;
  private noteOnNextSend: string | null = null;
  private restorePending = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    loaded: WebLoadedFile,
    readonly fileName: string,
    private readonly effects: SessionEffects,
    options: SessionOptions = {},
  ) {
    this.index = loaded.index;
    this.text = loaded.text;
    this.isJsonl = loaded.isJsonl;
    this.isGz = loaded.isGz;
    this.fileSize = loaded.fileSize;
    this.errorCount = countErrors(this.index);

    this.state.chunkSize = Math.max(5, options.chunkSize ?? 50);
    this.state.rowCap = Math.max(2, options.rowCap ?? 10);
    this.state.orderMode = options.defaultOrder ?? 'source';
    this.state.expanded = initialExpanded(this.index, 0, this.state.chunkSize);
    this.restore();
  }

  private restore(): void {
    const saved = deserializeState(this.effects.storage.read());
    if (!saved || saved.fileSize !== this.fileSize) {
      return;
    }
    const valid = (id: number): boolean => id >= 0 && id < this.index.count;
    this.state.expanded = new Set(
      saved.expanded.filter((id) => valid(id) && this.index.hasChildren(id)),
    );
    if (this.state.expanded.size === 0) {
      this.state.expanded = initialExpanded(this.index, 0, this.state.chunkSize);
    }
    this.state.rowsExpanded = new Set(saved.rowsExpanded.filter(valid));
    this.state.chunkShown = new Map(saved.chunkShown.filter(([id]) => valid(id)));
    this.state.heatOpen = new Set(saved.heatOpen.filter(valid));
    this.state.orderMode = saved.orderMode;
    this.state.focusRoot = saved.focusRoot >= 0 && valid(saved.focusRoot) ? saved.focusRoot : -1;
    if (this.state.focusRoot >= 0) {
      this.state.expanded.add(this.state.focusRoot);
    }
    this.bookmarks = saved.bookmarks.filter((b) => valid(b.id));
    this.camera = saved.camera;
    this.selectedId =
      saved.selectedId !== null && valid(saved.selectedId) ? saved.selectedId : null;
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
    this.effects.storage.write(
      serializeState(this.state, {
        fileSize: this.fileSize,
        bookmarks: this.bookmarks,
        camera: this.camera,
        selectedId: this.selectedId,
      }),
    );
  }

  /** Called by the message router when the renderer (re)loads. */
  onReady(): void {
    this.rendererReady = true;
    if (this.camera !== null || this.selectedId !== null) {
      this.restorePending = true;
    }
    this.sendGraph();
  }

  sendGraph(): void {
    if (!this.rendererReady) {
      return; // one-shot fields stay queued until the renderer is listening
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
        matched: filterArrayChildren(this.index, arrayId, this.state.filter).length,
        total: this.index.childCount[arrayId],
      };
    }

    this.effects.post({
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
      n.kind === 'pager' ? 'pager' : n.kind === 'heatmap' ? 'heatmap' : this.index.type[n.indexId];
    return {
      id: n.id,
      parentId: n.parentId,
      name: n.indexId >= 0 ? (this.index.key[n.indexId] ?? '(root)') : n.header,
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
    if (this.rendererReady) {
      this.effects.post({ type: 'note', text });
    }
  }

  // -- message router (mirrors the extension's onDidReceiveMessage) -----------

  handleMessage(msg: IncomingMessage): void {
    const id = typeof msg.id === 'number' ? msg.id : -1;
    switch (msg.type) {
      case 'ready':
        this.onReady();
        break;
      case 'toggle':
        this.toggle(id);
        break;
      case 'toggleRows':
        this.toggleRows(id);
        break;
      case 'more':
        this.more(id);
        break;
      case 'toggleHeat':
        this.toggleHeat(id);
        break;
      case 'order':
        if (msg.mode === 'source' || msg.mode === 'small-first') {
          this.setOrder(msg.mode);
        }
        break;
      case 'search':
        if (typeof msg.query === 'string') {
          this.search(msg.query, msg.scopeId ?? null);
        }
        break;
      case 'reveal':
        this.reveal(id);
        break;
      case 'revealInEditor':
        // No text editor exists beside the canvas in the browser.
        this.postNote('Reveal in Editor is not available in the web version');
        break;
      case 'copy':
        if (typeof msg.what === 'string') {
          void this.copy(msg.what, id);
        }
        break;
      case 'copyRaw':
        if (typeof msg.text === 'string') {
          void this.copyRaw(msg.text);
        }
        break;
      case 'getText':
        this.getText(id);
        break;
      case 'bookmark':
        this.toggleBookmark(id);
        break;
      case 'focus':
        this.setFocus(id);
        break;
      case 'exitFocus':
        this.exitFocus();
        break;
      case 'collapseAll':
        this.collapseAll();
        break;
      case 'expandDepth':
        if (typeof msg.depth === 'number') {
          this.expandDepth(msg.depth);
        }
        break;
      case 'expandSubtree':
        this.expandSubtree(id);
        break;
      case 'goToLine':
        if (typeof msg.line === 'number') {
          this.goToLine(msg.line);
        }
        break;
      case 'getProfile':
        this.getProfile(id);
        break;
      case 'setFilter':
        this.setFilter(id, parsePredicate(msg.predicate));
        break;
      case 'walkInfo':
        this.walkInfo(id);
        break;
      case 'reload':
        void this.reload();
        break;
      case 'exportPng':
        if (typeof msg.data === 'string') {
          this.exportPng(msg.data);
        }
        break;
      case 'select':
        this.setSelected(typeof msg.id === 'number' ? msg.id : null);
        break;
      case 'camera':
        if (
          typeof msg.x === 'number' &&
          typeof msg.y === 'number' &&
          typeof msg.zoom === 'number'
        ) {
          this.setCamera({ x: msg.x, y: msg.y, zoom: msg.zoom });
        }
        break;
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
    this.effects.post({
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
      if ((t === 'object' || t === 'array') && (this.index.childCount[cur] > 0 || cur === 0)) {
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
    this.effects.post({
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
    this.effects.post({
      type: 'walkInfo',
      arrayId: id,
      childIds: ids.slice(0, WALK_CAP),
      total: ids.length,
      truncated: ids.length > WALK_CAP,
    });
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
      } else if (this.index.type[id] === 'object' || this.index.type[id] === 'array') {
        text = this.prettySlice(id);
      } else {
        text = slice;
      }
      label = 'value';
    } else {
      text = this.prettySlice(id);
      label = 'subtree JSON';
    }
    if (await this.effects.copyText(text)) {
      this.postNote(`Copied ${label}`);
    } else {
      this.postNote('Copy failed — the clipboard is unavailable in this context');
    }
  }

  async copyRaw(text: string): Promise<void> {
    if (await this.effects.copyText(text)) {
      this.postNote('Copied text');
    } else {
      this.postNote('Copy failed — the clipboard is unavailable in this context');
    }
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
    this.effects.post({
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

  // -- renderer state reports --------------------------------------------------------

  setSelected(id: number | null): void {
    this.selectedId = id;
    this.scheduleSave();
  }

  setCamera(camera: CameraState): void {
    this.camera = camera;
    this.scheduleSave();
  }

  // -- reload / export ---------------------------------------------------------

  async reload(): Promise<void> {
    try {
      const loaded = await this.effects.reload();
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
      st.chunkShown = new Map([...st.chunkShown.entries()].filter(([id]) => valid(id)));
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
      this.postNote(`Could not reload file: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  exportPng(dataUrl: string): void {
    if (!dataUrl.includes(',')) {
      return;
    }
    const base = this.fileName.replace(/\.(jsonl?|jsonl?\.gz|gz)$/i, '');
    const name = `${base}-flow.png`;
    this.effects.downloadPng(dataUrl, name);
    this.postNote(`Downloaded ${name}`);
  }
}
