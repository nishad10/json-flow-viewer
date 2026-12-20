/**
 * Structural diff of two JsonIndexes (v0.3 phase 2). Pure function —
 * headless-testable; extension.ts wires it to the compare command and a
 * results panel.
 *
 * The walk pairs nodes by PATH: object children match by key, array
 * children by index. A subtree that exists on only one side is reported
 * once, at its root path (its descendants are not enumerated). A type
 * change is reported at the node where the types diverge and the walk
 * does not descend past it. Counts are always exact; only the entry list
 * is capped.
 */

import { JsonIndex } from './indexer';

export type DiffKind = 'only-a' | 'only-b' | 'value' | 'type';

export interface DiffEntry {
  /** JSONPath-style path ('' for the document root). */
  path: string;
  kind: DiffKind;
  aPreview: string | null;
  bPreview: string | null;
  /** Node id in index A (-1 when the path does not exist in A). */
  aId: number;
  /** Node id in index B (-1 when the path does not exist in B). */
  bId: number;
}

export interface DiffResult {
  onlyA: number;
  onlyB: number;
  valueDiffs: number;
  typeChanges: number;
  /** Total difference entries (exact, even when the list is capped). */
  total: number;
  truncated: boolean;
  diffs: DiffEntry[];
}

/** Max entries kept in the result list (counts stay exact). */
export const DIFF_LIMIT = 500;

function previewOf(index: JsonIndex, id: number): string {
  const t = index.type[id];
  if (t === 'object') {
    return `{${index.childCount[id]}}`;
  }
  if (t === 'array') {
    return `[${index.childCount[id]}]`;
  }
  const p = index.valuePreview[id] ?? '';
  return t === 'string' ? `"${p}"` : p;
}

function valuesEqual(a: JsonIndex, aId: number, b: JsonIndex, bId: number): boolean {
  if (a.type[aId] === 'number') {
    // Numeric comparison, so 1 and 1.0 are the same value.
    return Number(a.valuePreview[aId]) === Number(b.valuePreview[bId]);
  }
  return a.valuePreview[aId] === b.valuePreview[bId];
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function childPath(parentPath: string, parentType: string, key: string): string {
  if (parentType === 'array') {
    return `${parentPath}[${key}]`;
  }
  if (IDENT.test(key)) {
    return parentPath === '' ? key : `${parentPath}.${key}`;
  }
  return `${parentPath}[${JSON.stringify(key)}]`;
}

/**
 * Diff index A against index B. `limit` caps the entry list only.
 * Iterative (explicit stack), so deep documents cannot blow the call stack.
 */
export function diffIndexes(
  a: JsonIndex,
  b: JsonIndex,
  limit: number = DIFF_LIMIT,
): DiffResult {
  const result: DiffResult = {
    onlyA: 0,
    onlyB: 0,
    valueDiffs: 0,
    typeChanges: 0,
    total: 0,
    truncated: false,
    diffs: [],
  };

  const record = (
    kind: DiffKind,
    path: string,
    aId: number,
    bId: number,
  ): void => {
    result.total++;
    if (kind === 'only-a') {
      result.onlyA++;
    } else if (kind === 'only-b') {
      result.onlyB++;
    } else if (kind === 'value') {
      result.valueDiffs++;
    } else {
      result.typeChanges++;
    }
    if (result.diffs.length < limit) {
      result.diffs.push({
        path,
        kind,
        aPreview: aId >= 0 ? previewOf(a, aId) : null,
        bPreview: bId >= 0 ? previewOf(b, bId) : null,
        aId,
        bId,
      });
    } else {
      result.truncated = true;
    }
  };

  interface Pair {
    aId: number;
    bId: number;
    path: string;
  }
  const stack: Pair[] = [{ aId: 0, bId: 0, path: '' }];

  while (stack.length > 0) {
    const { aId, bId, path } = stack.pop()!;
    const ta = a.type[aId];
    const tb = b.type[bId];

    if (ta !== tb) {
      record('type', path, aId, bId);
      continue;
    }

    if (ta === 'object') {
      const bByKey = new Map<string, number>();
      for (const cb of b.children(bId)) {
        bByKey.set(b.key[cb] ?? '', cb);
      }
      const aKeys = new Set<string>();
      const pairs: Pair[] = [];
      for (const ca of a.children(aId)) {
        const key = a.key[ca] ?? '';
        aKeys.add(key);
        const cb = bByKey.get(key);
        const p = childPath(path, 'object', key);
        if (cb === undefined) {
          record('only-a', p, ca, -1);
        } else {
          pairs.push({ aId: ca, bId: cb, path: p });
        }
      }
      for (const cb of b.children(bId)) {
        const key = b.key[cb] ?? '';
        if (!aKeys.has(key)) {
          record('only-b', childPath(path, 'object', key), -1, cb);
        }
      }
      // Push reversed so entries pop in document order.
      for (let i = pairs.length - 1; i >= 0; i--) {
        stack.push(pairs[i]);
      }
    } else if (ta === 'array') {
      const aKids = a.children(aId);
      const bKids = b.children(bId);
      const pairs: Pair[] = [];
      const shared = Math.min(aKids.length, bKids.length);
      for (let i = 0; i < shared; i++) {
        pairs.push({
          aId: aKids[i],
          bId: bKids[i],
          path: childPath(path, 'array', String(i)),
        });
      }
      for (let i = shared; i < aKids.length; i++) {
        record('only-a', childPath(path, 'array', String(i)), aKids[i], -1);
      }
      for (let i = shared; i < bKids.length; i++) {
        record('only-b', childPath(path, 'array', String(i)), -1, bKids[i]);
      }
      for (let i = pairs.length - 1; i >= 0; i--) {
        stack.push(pairs[i]);
      }
    } else if (!valuesEqual(a, aId, b, bId)) {
      record('value', path, aId, bId);
    }
  }

  return result;
}
