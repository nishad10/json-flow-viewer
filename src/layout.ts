/**
 * Block layout over the DISPLAY tree (v0.2, see model.ts / DESIGN.md).
 *
 * Cards have variable sizes now, so the v1 fixed-row tidy tree is replaced
 * by a block layout: every display node's subtree owns a vertical block of
 * height max(own height, children blocks + gaps). Children stack in display
 * order inside the block; x is assigned per display-depth column, wide
 * enough for the widest card in that column. Cost is O(visible cards).
 *
 * Parent placement: card centre = midpoint of the children's span, CLAMPED
 * so a parent of a huge span (a 245-card chunk) never floats more than
 * PARENT_CLAMP_OFFSET below the span top — the v1 midpoint put the root in
 * the middle of a void.
 */

import { DisplayNode, HEADER_H, ROW_H } from './model';

/** Horizontal gap between depth columns. */
export const LEVEL_GAP = 64;
/** Vertical gap between sibling blocks. */
export const SIBLING_GAP = 14;
/** Spans taller than this trigger the parent clamp. */
export const PARENT_CLAMP_SPAN = 1000;
/** A clamped parent centre sits at most this far below the span top. */
export const PARENT_CLAMP_OFFSET = 480;

export interface DisplayLayoutEdge {
  fromId: number;
  toId: number;
  /** Row index in the parent's SHOWN rows to anchor the edge to; -1 = pager. */
  fromRowIndex: number;
}

export interface DisplayLayoutResult {
  /** All visible display nodes, with x/y assigned. */
  nodes: DisplayNode[];
  edges: DisplayLayoutEdge[];
  width: number;
  height: number;
}

function rowIndexFor(parent: DisplayNode, child: DisplayNode): number {
  if (child.kind === 'pager') {
    return -1;
  }
  const i = parent.rows.findIndex(
    (r) => r.kind === 'container' && r.childId === child.indexId,
  );
  if (i >= 0) {
    return i;
  }
  // The child's row is hidden behind the row cap: anchor at the "+N fields"
  // row (or the last shown row as a fallback).
  const more = parent.rows.findIndex((r) => r.kind === 'more');
  if (more >= 0) {
    return more;
  }
  return parent.rows.length > 0 ? parent.rows.length - 1 : -1;
}

export function layoutDisplayTree(root: DisplayNode): DisplayLayoutResult {
  // Collect nodes + per-depth max card width.
  const all: DisplayNode[] = [];
  const maxW = new Map<number, number>();
  const collect: DisplayNode[] = [root];
  while (collect.length > 0) {
    const n = collect.pop()!;
    all.push(n);
    maxW.set(n.depth, Math.max(maxW.get(n.depth) ?? 0, n.w));
    for (const c of n.children) {
      collect.push(c);
    }
  }

  // Column x positions: prefix sums of (max width + gap) over sorted depths.
  const colX = new Map<number, number>();
  let xCursor = 0;
  const depths = [...maxW.keys()].sort((a, b) => a - b);
  for (const d of depths) {
    colX.set(d, xCursor);
    xCursor += maxW.get(d)! + LEVEL_GAP;
  }
  const width = xCursor - LEVEL_GAP;
  for (const n of all) {
    n.x = colX.get(n.depth)!;
  }

  // Block heights, bottom-up (reverse of a pre-order listing).
  const blockH = new Map<number, number>();
  const preOrder: DisplayNode[] = [];
  const walk: DisplayNode[] = [root];
  while (walk.length > 0) {
    const n = walk.pop()!;
    preOrder.push(n);
    for (const c of n.children) {
      walk.push(c);
    }
  }
  for (let i = preOrder.length - 1; i >= 0; i--) {
    const n = preOrder[i];
    if (n.children.length === 0) {
      blockH.set(n.id, n.h);
    } else {
      let span = 0;
      n.children.forEach((c, j) => {
        span += blockH.get(c.id)! + (j > 0 ? SIBLING_GAP : 0);
      });
      blockH.set(n.id, Math.max(n.h, span));
    }
  }

  // Assign y top-down: children stack from the block top; the parent card
  // centres on the children span, clamped for very tall spans.
  const edges: DisplayLayoutEdge[] = [];
  const assign: Array<{ node: DisplayNode; blockTop: number }> = [
    { node: root, blockTop: 0 },
  ];
  while (assign.length > 0) {
    const { node: n, blockTop } = assign.pop()!;
    const bh = blockH.get(n.id)!;
    if (n.children.length === 0) {
      n.y = blockTop;
      continue;
    }
    let span = 0;
    n.children.forEach((c, j) => {
      span += blockH.get(c.id)! + (j > 0 ? SIBLING_GAP : 0);
    });
    const areaTop = blockTop + Math.max(0, (bh - span) / 2);

    let cy = areaTop;
    for (const c of n.children) {
      assign.push({ node: c, blockTop: cy });
      cy += blockH.get(c.id)! + SIBLING_GAP;
      edges.push({ fromId: n.id, toId: c.id, fromRowIndex: rowIndexFor(n, c) });
    }

    let center = areaTop + span / 2;
    if (span > PARENT_CLAMP_SPAN) {
      center = Math.min(center, areaTop + PARENT_CLAMP_OFFSET);
    }
    center = Math.max(center, areaTop + n.h / 2);
    n.y = Math.min(Math.max(center - n.h / 2, blockTop), blockTop + bh - n.h);
  }

  return { nodes: all, edges, width, height: blockH.get(root.id)! };
}

/** World-y of a row's centre inside a card — shared with the renderer. */
export function rowCenterY(node: DisplayNode, rowIndex: number): number {
  return node.y + HEADER_H + rowIndex * ROW_H + ROW_H / 2;
}
