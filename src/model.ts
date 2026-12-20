/**
 * Display model (v0.2): turns the flat JsonIndex + view state into a tree of
 * CARDS — one card per container, never one per node.
 *
 * This is the JSON Crack lesson (see DESIGN.md): primitives live as text
 * rows inside their parent container's card; only nested containers become
 * child cards. A 6-key step object is 1 card with 6 rows, not 7 cards.
 *
 * The host owns this state; the webview only renders what it is sent.
 */

import { JsonIndex, NodeType } from './indexer';

/** Card header height in world units. */
export const HEADER_H = 36;
/** Row height inside a card in world units. */
export const ROW_H = 26;
/** Max rows shown in a card before a "+N fields" expander row. */
export const ROW_CAP = 10;
/** Child cards shown per chunk for very wide containers. */
export const CHUNK = 50;
/** Row text (key + value) is truncated to at most this many characters. */
export const ROW_TEXT_MAX = 48;
/** Bottom padding inside a card. */
const CARD_PAD_V = 6;
/** Horizontal padding allowance used by the width estimate. */
const CARD_PAD_H = 28;
/** Estimated px per character at 13px font, for host-side width sizing. */
const CHAR_W = 7.4;

export type OrderMode = 'source' | 'small-first';

export interface ViewState {
  expanded: Set<number>;
  rowsExpanded: Set<number>;
  chunkShown: Map<number, number>;
  heatOpen: Set<number>;
  orderMode: OrderMode;
}

export function createViewState(): ViewState {
  return {
    expanded: new Set<number>(),
    rowsExpanded: new Set<number>(),
    chunkShown: new Map<number, number>(),
    heatOpen: new Set<number>(),
    orderMode: 'source',
  };
}

export interface DisplayRow {
  kind: 'value' | 'container' | 'more';
  /** Index id of the child this row describes; -1 for the 'more' row. */
  childId: number;
  /** Object key / array index / line key; null for a root primitive row. */
  key: string | null;
  /** Full preformatted row text ("key: value" or "key {n}"). */
  text: string;
  /** Value rows only: the formatted (possibly truncated) value. */
  value?: string;
  /** Value rows only: the primitive type, for renderer tinting. */
  valueType?: NodeType;
  /** Container rows only: "{n}" / "[n]" / "[r×c]" summary. */
  summary?: string;
}

export interface HeatInfo {
  rows: number;
  cols: number;
  /** Row-major cell values, length rows*cols (<= 1024). */
  values: number[];
}

export type DisplayKind = 'card' | 'pager' | 'heatmap';

export interface DisplayNode {
  /** Index id for cards/heatmaps; synthetic negative id for pagers. */
  id: number;
  kind: DisplayKind;
  /** Underlying index id; -1 for pagers. */
  indexId: number;
  /** Display-parent id; -1 for the root. */
  parentId: number;
  /** Index id of the display parent; for pagers, the chunked parent. */
  parentIndexId: number;
  depth: number;
  header: string;
  /** Pager only: the "click to show next 50" hint line. */
  sublabel?: string;
  /** Rows actually shown (after the row cap). */
  rows: DisplayRow[];
  /** Rows before the cap. */
  totalRows: number;
  w: number;
  h: number;
  /** Assigned by layout. */
  x: number;
  y: number;
  childCount: number;
  descendantCount: number;
  expanded: boolean;
  /** True when expanding this card yields child cards. */
  hasChildren: boolean;
  /** True when this card is a heatmap-eligible array shown as a normal card. */
  heatEligible: boolean;
  /** "steps > 122 > view" — root omitted. */
  path: string;
  heat?: HeatInfo;
  /** Visible child cards (chunk-limited), in display order. */
  children: DisplayNode[];
}

// ---------------------------------------------------------------------------
// Values and rows
// ---------------------------------------------------------------------------

/** Format a primitive's value the way it should appear in a row. */
export function formatValue(index: JsonIndex, id: number): string {
  const type = index.type[id];
  const preview = index.valuePreview[id] ?? '';
  return type === 'string' ? `"${preview}"` : preview;
}

/** Truncate "key: value" so the whole row text stays within ROW_TEXT_MAX. */
function truncateRow(
  key: string | null,
  value: string,
): { text: string; value: string } {
  const prefix = key === null ? '' : `${key}: `;
  const full = prefix + value;
  if (full.length <= ROW_TEXT_MAX) {
    return { text: full, value };
  }
  const keep = Math.max(0, ROW_TEXT_MAX - prefix.length - 1);
  const truncatedValue = value.slice(0, keep) + '…';
  const text = prefix + truncatedValue;
  return {
    text: text.length > ROW_TEXT_MAX ? text.slice(0, ROW_TEXT_MAX - 1) + '…' : text,
    value: truncatedValue,
  };
}

function bracketSummary(index: JsonIndex, id: number): string {
  return index.type[id] === 'object'
    ? `{${index.childCount[id]}}`
    : `[${index.childCount[id]}]`;
}

function heatSummary(heat: HeatInfo): string {
  return heat.rows > 1 ? `[${heat.rows}×${heat.cols}]` : `[${heat.cols}]`;
}

// ---------------------------------------------------------------------------
// Heatmap detection
// ---------------------------------------------------------------------------

/**
 * Does this array render better as a heatmap than as rows/cards?
 *  (a) flat: every child a number, 4..256 of them -> 1xN strip
 *  (b) grid: 2..32 rows, each an array of the same 2..32 length, every cell
 *      a number, total cells <= 1024
 * Numbers come from valuePreview (raw JSON number literals). Any parse
 * failure disqualifies the array.
 */
export function detectHeatmap(index: JsonIndex, id: number): HeatInfo | null {
  if (index.type[id] !== 'array') {
    return null;
  }
  const kids = index.children(id);
  if (kids.length === 0) {
    return null;
  }

  if (
    kids.length >= 4 &&
    kids.length <= 256 &&
    kids.every((k) => index.type[k] === 'number')
  ) {
    const values = kids.map((k) => Number(index.valuePreview[k]));
    if (values.some((v) => Number.isNaN(v))) {
      return null;
    }
    return { rows: 1, cols: kids.length, values };
  }

  if (kids.length >= 2 && kids.length <= 32) {
    const cols = index.childCount[kids[0]];
    if (cols >= 2 && cols <= 32 && kids.length * cols <= 1024) {
      const values: number[] = [];
      for (const rowId of kids) {
        if (index.type[rowId] !== 'array' || index.childCount[rowId] !== cols) {
          return null;
        }
        for (const cellId of index.children(rowId)) {
          if (index.type[cellId] !== 'number') {
            return null;
          }
          const v = Number(index.valuePreview[cellId]);
          if (Number.isNaN(v)) {
            return null;
          }
          values.push(v);
        }
      }
      return { rows: kids.length, cols, values };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/**
 * Child index ids in display order. 'source' = document order.
 * 'small-first' = stable sort by TOTAL descendantCount ascending — the key
 * never changes when nodes are toggled, so the order is stable in a mode.
 */
export function orderedChildren(
  index: JsonIndex,
  id: number,
  mode: OrderMode,
): number[] {
  const kids = index.children(id);
  if (mode === 'small-first') {
    kids.sort((a, b) => index.descendantCount[a] - index.descendantCount[b]);
  }
  return kids;
}

// ---------------------------------------------------------------------------
// Display tree construction
// ---------------------------------------------------------------------------

interface BuildCtx {
  index: JsonIndex;
  state: ViewState;
  heatCache: Map<number, HeatInfo | null>;
  nextPagerId: number;
}

function heatOf(ctx: BuildCtx, id: number): HeatInfo | null {
  let heat = ctx.heatCache.get(id);
  if (heat === undefined) {
    heat = detectHeatmap(ctx.index, id);
    ctx.heatCache.set(id, heat);
  }
  return heat;
}

function buildRows(ctx: BuildCtx, id: number): DisplayRow[] {
  const { index, state } = ctx;
  const kids = orderedChildren(index, id, state.orderMode);
  const rows: DisplayRow[] = [];

  for (const kid of kids) {
    const type = index.type[kid];
    const key = index.key[kid];
    if (type === 'object' || type === 'array') {
      if (index.childCount[kid] === 0) {
        // Empty containers never get a card — they read fine as a row.
        const value = type === 'object' ? '{}' : '[]';
        rows.push({
          kind: 'value',
          childId: kid,
          key,
          text: `${key}: ${value}`,
          value,
          valueType: type,
        });
      } else {
        const heat = heatOf(ctx, kid);
        const summary =
          heat && !state.heatOpen.has(kid)
            ? heatSummary(heat)
            : bracketSummary(index, kid);
        rows.push({
          kind: 'container',
          childId: kid,
          key,
          text: `${key} ${summary}`,
          summary,
        });
      }
    } else {
      const value = formatValue(index, kid);
      const truncated = truncateRow(key, value);
      rows.push({
        kind: 'value',
        childId: kid,
        key,
        text: truncated.text,
        value: truncated.value,
        valueType: type,
      });
    }
  }
  return rows;
}

function capRows(
  rows: DisplayRow[],
  rowsExpanded: boolean,
): { shown: DisplayRow[]; total: number } {
  if (rowsExpanded || rows.length <= ROW_CAP) {
    return { shown: rows, total: rows.length };
  }
  const shown = rows.slice(0, ROW_CAP - 1);
  shown.push({
    kind: 'more',
    childId: -1,
    key: null,
    text: `+${rows.length - (ROW_CAP - 1)} fields`,
  });
  return { shown, total: rows.length };
}

function estimateWidth(header: string, rows: DisplayRow[], hasKids: boolean): number {
  let maxLen = header.length + (hasKids ? 5 : 0); // room for the +N badge
  for (const r of rows) {
    maxLen = Math.max(maxLen, r.text.length);
  }
  const w = Math.ceil(maxLen * CHAR_W) + CARD_PAD_H;
  return Math.min(340, Math.max(170, w));
}

function heatSize(heat: HeatInfo): { w: number; h: number } {
  const w = Math.min(340, Math.max(170, heat.cols * 22 + CARD_PAD_H));
  let cell = (w - CARD_PAD_H) / heat.cols;
  let gridH = heat.rows * cell;
  if (gridH > 240) {
    cell = 240 / heat.rows;
    gridH = 240;
  }
  return { w, h: HEADER_H + Math.ceil(gridH) + CARD_PAD_V };
}

function nodeName(index: JsonIndex, id: number): string {
  const key = index.key[id];
  return key === null ? '(root)' : key;
}

function makeCard(
  ctx: BuildCtx,
  id: number,
  parentDisplayId: number,
  depth: number,
  path: string,
): DisplayNode {
  const { index, state } = ctx;
  const type = index.type[id];
  const name = nodeName(index, id);
  const base: DisplayNode = {
    id,
    kind: 'card',
    indexId: id,
    parentId: parentDisplayId,
    parentIndexId: index.parentId[id],
    depth,
    header: name,
    rows: [],
    totalRows: 0,
    w: 170,
    h: HEADER_H + CARD_PAD_V,
    x: 0,
    y: 0,
    childCount: index.childCount[id],
    descendantCount: index.descendantCount[id],
    expanded: false,
    hasChildren: false,
    heatEligible: false,
    path,
    children: [],
  };

  if (type !== 'object' && type !== 'array') {
    // Only reachable for a primitive document root: a one-row card.
    const value = formatValue(index, id);
    const truncated = truncateRow(null, value);
    base.rows = [
      {
        kind: 'value',
        childId: id,
        key: null,
        text: truncated.text,
        value: truncated.value,
        valueType: type,
      },
    ];
    base.totalRows = 1;
    base.w = estimateWidth(base.header, base.rows, false);
    base.h = HEADER_H + ROW_H + CARD_PAD_V;
    return base;
  }

  const heat = type === 'array' ? heatOf(ctx, id) : null;
  base.heatEligible = heat !== null;

  if (heat && !state.heatOpen.has(id)) {
    // Heatmap card: a grid instead of rows, and no child cards in this state.
    base.kind = 'heatmap';
    base.header =
      index.key[id] === null
        ? `(root) ${heatSummary(heat)}`
        : `${name} ${heatSummary(heat)}`;
    base.heat = heat;
    const size = heatSize(heat);
    base.w = size.w;
    base.h = size.h;
    base.hasChildren = containerChildIds(ctx, id).length > 0;
    return base;
  }

  const allRows = buildRows(ctx, id);
  const capped = capRows(allRows, state.rowsExpanded.has(id));
  base.rows = capped.shown;
  base.totalRows = capped.total;
  base.header = `${name} ${bracketSummary(index, id)}`;
  base.hasChildren = containerChildIds(ctx, id).length > 0;
  base.w = estimateWidth(base.header, base.rows, base.hasChildren);
  base.h = HEADER_H + base.rows.length * ROW_H + CARD_PAD_V;
  base.expanded = state.expanded.has(id);
  return base;
}

/** Index ids of children that become cards (non-empty containers). */
function containerChildIds(ctx: BuildCtx, id: number): number[] {
  const { index } = ctx;
  return orderedChildren(index, id, ctx.state.orderMode).filter((kid) => {
    const t = index.type[kid];
    return (t === 'object' || t === 'array') && index.childCount[kid] > 0;
  });
}

function makePager(
  ctx: BuildCtx,
  parent: DisplayNode,
  remaining: number,
): DisplayNode {
  return {
    id: ctx.nextPagerId--,
    kind: 'pager',
    indexId: -1,
    parentId: parent.id,
    parentIndexId: parent.indexId,
    depth: parent.depth + 1,
    header: `+${remaining} more`,
    sublabel: `click to show next ${CHUNK}`,
    rows: [],
    totalRows: 0,
    w: 200,
    h: HEADER_H + ROW_H,
    x: 0,
    y: 0,
    childCount: 0,
    descendantCount: remaining,
    expanded: false,
    hasChildren: false,
    heatEligible: false,
    path: parent.path,
    children: [],
  };
}

function makeChildren(ctx: BuildCtx, dn: DisplayNode): DisplayNode[] {
  if (dn.kind !== 'card' || !dn.expanded) {
    return [];
  }
  const cardIds = containerChildIds(ctx, dn.indexId);
  let shownCount = cardIds.length;
  let pager: DisplayNode | null = null;
  if (cardIds.length > CHUNK) {
    const chunks = ctx.state.chunkShown.get(dn.indexId) ?? 1;
    shownCount = Math.min(cardIds.length, chunks * CHUNK);
    if (shownCount < cardIds.length) {
      pager = makePager(ctx, dn, cardIds.length - shownCount);
    }
  }
  const out: DisplayNode[] = [];
  for (let i = 0; i < shownCount; i++) {
    const kid = cardIds[i];
    const key = ctx.index.key[kid] ?? '';
    const childPath = dn.path ? `${dn.path} > ${key}` : key;
    out.push(makeCard(ctx, kid, dn.id, dn.depth + 1, childPath));
  }
  if (pager) {
    out.push(pager);
  }
  return out;
}

/**
 * Build the full display tree for the current view state. Iterative DFS —
 * visible depth is user-driven and a deep chain must not blow the stack.
 */
export function buildDisplayTree(
  index: JsonIndex,
  state: ViewState,
  rootId = 0,
): DisplayNode {
  const ctx: BuildCtx = {
    index,
    state,
    heatCache: new Map<number, HeatInfo | null>(),
    nextPagerId: -2,
  };
  const root = makeCard(ctx, rootId, -1, 0, '');
  const stack: DisplayNode[] = [root];
  while (stack.length > 0) {
    const dn = stack.pop()!;
    dn.children = makeChildren(ctx, dn);
    for (const child of dn.children) {
      stack.push(child);
    }
  }
  return root;
}

/**
 * First-paint expansion: the root, its depth-1 objects, and its depth-1
 * arrays with at most CHUNK children. Big arrays (the 245-step list) start
 * collapsed, so the first paint stays compact; one click opens chunk 1.
 */
export function initialExpanded(index: JsonIndex, rootId = 0): Set<number> {
  const out = new Set<number>();
  if (!index.hasChildren(rootId)) {
    return out;
  }
  out.add(rootId);
  for (const kid of index.children(rootId)) {
    if (!index.hasChildren(kid)) {
      continue;
    }
    const type = index.type[kid];
    if (type === 'object') {
      out.add(kid);
    } else if (type === 'array' && index.childCount[kid] <= CHUNK) {
      out.add(kid);
    }
  }
  return out;
}
