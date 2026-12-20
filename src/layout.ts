/**
 * Tidy-tree layout over the *visible* set (RESEARCH.md §5).
 *
 * JSON is a tree, so no Sugiyama/force layout: a leaf-count first walk gives
 * every visible leaf its own row, and an internal node's y is the midpoint of
 * its visible children. Left-to-right flowchart orientation: x grows with
 * depth, y is the row axis. Cost is O(visible), never O(file).
 */

import { JsonIndex } from './indexer';

/** Node card width in world units. */
export const NODE_W = 180;
/** Node card height in world units. */
export const NODE_H = 36;
/** Horizontal distance between depth levels (card + connector gap). */
export const LEVEL_W = NODE_W + 64;
/** Vertical distance between rows (card + gap). */
export const ROW_H = NODE_H + 14;

export interface LayoutNode {
  id: number;
  x: number;
  y: number;
}

export interface LayoutEdge {
  from: number;
  to: number;
}

export interface LayoutResult {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
}

/**
 * Lay out the nodes reachable from `rootId` through expanded nodes.
 * A node not in `expanded` (or with no children) is a visible leaf: it
 * occupies exactly one row and stands in for its whole collapsed subtree.
 */
export function layoutTree(
  index: JsonIndex,
  expanded: ReadonlySet<number>,
  rootId = 0,
): LayoutResult {
  const nodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  let rowCursor = 0;
  let maxDepth = 0;

  // Iterative post-order walk with an explicit stack (no recursion limit).
  interface Work {
    id: number;
    entered: boolean;
  }
  const stack: Work[] = [{ id: rootId, entered: false }];
  const yOf = new Map<number, number>();
  const firstChildY = new Map<number, number>();
  const lastChildY = new Map<number, number>();

  while (stack.length > 0) {
    const work = stack.pop()!;
    const id = work.id;

    if (!work.entered) {
      const d = index.depth[id];
      if (d > maxDepth) {
        maxDepth = d;
      }
      nodes.push({ id, x: d * LEVEL_W, y: 0 }); // y patched on exit
      stack.push({ id, entered: true });

      if (expanded.has(id) && index.hasChildren(id)) {
        const kids = index.children(id);
        for (const kid of kids) {
          edges.push({ from: id, to: kid });
        }
        // Push reversed so children are processed in document order.
        for (let i = kids.length - 1; i >= 0; i--) {
          stack.push({ id: kids[i], entered: false });
        }
      }
    } else {
      // Exit: all visible children (if any) already have y assigned.
      let y: number;
      if (expanded.has(id) && index.hasChildren(id)) {
        const kids = index.children(id);
        const first = yOf.get(kids[0])!;
        const last = yOf.get(kids[kids.length - 1])!;
        firstChildY.set(id, first);
        lastChildY.set(id, last);
        y = (first + last) / 2;
      } else {
        y = rowCursor;
        rowCursor += ROW_H;
      }
      yOf.set(id, y);
    }
  }

  for (const n of nodes) {
    n.y = yOf.get(n.id)!;
  }

  return {
    nodes,
    edges,
    width: (maxDepth + 1) * LEVEL_W,
    height: Math.max(rowCursor, ROW_H),
  };
}
