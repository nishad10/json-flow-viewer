/**
 * Search + source-location helpers (v0.3 phase 1). Pure functions over the
 * JsonIndex so they are headless-testable; the host (extension.ts) wires
 * them to webview messages and editor commands.
 */

import { JsonIndex } from './indexer';

export interface SearchOptions {
  /** Restrict matches to this node's subtree (inclusive). */
  scopeRootId?: number;
  /** Max ids returned (the total is always counted in full). */
  limit?: number;
}

export interface SearchOutcome {
  ids: number[];
  total: number;
  truncated: boolean;
}

/**
 * Case-insensitive substring match against node keys (object keys, array
 * indices and JSONL line numbers are all keys) and primitive value
 * previews. One O(n) pass; the result list is capped but the total is
 * exact.
 */
export function searchIndex(
  index: JsonIndex,
  query: string,
  opts: SearchOptions = {},
): SearchOutcome {
  const q = query.trim().toLowerCase();
  const limit = opts.limit ?? 5000;
  if (q === '') {
    return { ids: [], total: 0, truncated: false };
  }

  let scope: Set<number> | null = null;
  if (opts.scopeRootId !== undefined && opts.scopeRootId >= 0) {
    scope = new Set<number>();
    const stack = [opts.scopeRootId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      scope.add(id);
      for (const c of index.children(id)) {
        stack.push(c);
      }
    }
  }

  const ids: number[] = [];
  let total = 0;
  for (let id = 0; id < index.count; id++) {
    if (scope !== null && !scope.has(id)) {
      continue;
    }
    const key = index.key[id];
    const val = index.valuePreview[id];
    const hit =
      (key !== null && key.toLowerCase().includes(q)) ||
      (val !== null && val.toLowerCase().includes(q));
    if (hit) {
      total++;
      if (ids.length < limit) {
        ids.push(id);
      }
    }
  }
  return { ids, total, truncated: total > ids.length };
}

/**
 * The deepest node whose [start, end) span contains the offset — the
 * reverse of reveal-in-editor. Node ids are pre-order (parents first), so
 * a single pass keeping the greatest depth wins. -1 when nothing contains
 * the offset (e.g. trailing whitespace past the root).
 */
export function nodeAtOffset(index: JsonIndex, offset: number): number {
  let best = -1;
  let bestDepth = -1;
  for (let id = 0; id < index.count; id++) {
    if (
      index.start[id] <= offset &&
      offset < index.end[id] &&
      index.depth[id] > bestDepth
    ) {
      best = id;
      bestDepth = index.depth[id];
    }
  }
  return best;
}

/**
 * JSONL: map a 1-based source line number to the index id of that line's
 * subtree root. buildJsonlIndex keys each line root by its line number and
 * skips blank lines entirely, so a blank (or out-of-range) line maps to -1.
 */
export function jsonlLineRootId(
  index: JsonIndex,
  lineNo: number,
  rootId = 0,
): number {
  const wanted = String(lineNo);
  for (const child of index.children(rootId)) {
    if (index.key[child] === wanted) {
      return child;
    }
  }
  return -1;
}
