import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex, JsonIndex } from '../indexer';
import { buildDisplayTree, createViewState, ViewState } from '../model';
import {
  computeArrayProfile,
  matchesPredicate,
  filterArrayChildren,
  predicateLabel,
  clampWalkOrdinal,
  stepWalkOrdinal,
  Predicate,
} from '../profile';
import { diffIndexes } from '../diff';

function childByKey(idx: JsonIndex, parent: number, key: string): number {
  const id = idx.children(parent).find((c) => idx.key[c] === key);
  assert.ok(id !== undefined, `child ${key} not found`);
  return id;
}

// ---------------------------------------------------------------------------
// Array profile
// ---------------------------------------------------------------------------

test('profile: object items get per-key presence and typed stats', () => {
  const idx = buildJsonIndex(
    JSON.stringify({
      items: [
        { name: 'alpha', score: 10, flag: true },
        { name: 'beta', score: 20, flag: false },
        { name: 'alpha', score: 30, flag: true },
        { name: 'gamma', score: 40 },
      ],
    }),
  );
  const itemsId = childByKey(idx, 0, 'items');
  const prof = computeArrayProfile(idx, itemsId);

  assert.equal(prof.itemCount, 4);
  assert.equal(prof.sampled, false);
  assert.equal(prof.objectCount, 4);
  assert.deepEqual(prof.typeMix, [{ type: 'object', count: 4 }]);
  assert.ok(prof.keys);

  const byKey = new Map(prof.keys.map((k) => [k.key, k]));
  const score = byKey.get('score')!;
  assert.equal(score.present, 4);
  assert.equal(score.presencePct, 100);
  assert.equal(score.kind, 'number');
  assert.equal(score.numeric!.min, 10);
  assert.equal(score.numeric!.max, 40);
  assert.equal(score.numeric!.sum, 100);
  assert.equal(score.numeric!.avg, 25);

  const name = byKey.get('name')!;
  assert.equal(name.kind, 'string');
  assert.deepEqual(name.top![0], { value: 'alpha', count: 2 });
  assert.equal(name.top!.length, 3);

  const flag = byKey.get('flag')!;
  assert.equal(flag.present, 3);
  assert.equal(flag.presencePct, 75);
  assert.equal(flag.kind, 'bool');
  assert.deepEqual(flag.boolCounts, { true: 2, false: 1 });
});

test('profile: primitive items get value stats; sampling is reported', () => {
  const nums = Array.from({ length: 50 }, (_, i) => i + 1);
  const idx = buildJsonIndex(JSON.stringify({ nums }));
  const numsId = childByKey(idx, 0, 'nums');

  const prof = computeArrayProfile(idx, numsId);
  assert.equal(prof.keys, undefined);
  assert.equal(prof.primitive!.kind, 'number');
  assert.equal(prof.primitive!.numeric!.min, 1);
  assert.equal(prof.primitive!.numeric!.max, 50);
  assert.equal(prof.primitive!.numeric!.sum, (50 * 51) / 2);

  const capped = computeArrayProfile(idx, numsId, 10);
  assert.equal(capped.sampled, true);
  assert.equal(capped.sampledCount, 10);
  assert.equal(capped.itemCount, 50);
  assert.equal(capped.primitive!.numeric!.max, 10);
});

test('profile: mixed-type key is reported as mixed', () => {
  const idx = buildJsonIndex(
    JSON.stringify({ rows: [{ v: 1 }, { v: 'two' }, { v: 3 }, { v: 'four' }] }),
  );
  const rowsId = childByKey(idx, 0, 'rows');
  const prof = computeArrayProfile(idx, rowsId);
  const v = prof.keys!.find((k) => k.key === 'v')!;
  assert.equal(v.kind, 'mixed');
});

// ---------------------------------------------------------------------------
// Predicates
// ---------------------------------------------------------------------------

const predDoc = JSON.stringify({
  rows: [
    { name: 'alpha', score: 10, tag: 'red' },
    { name: 'beta', score: 9, tag: 'blue' },
    { name: 'gamma', score: 70 },
    { name: 'delta', score: 10, tag: 'dark red' },
  ],
});

function rowsOf(idx: JsonIndex): { rowsId: number; items: number[] } {
  const rowsId = childByKey(idx, 0, 'rows');
  return { rowsId, items: idx.children(rowsId) };
}

test('predicate: numeric comparisons parse both sides as numbers', () => {
  const idx = buildJsonIndex(predDoc);
  const { items } = rowsOf(idx);
  // 10 > 9 numerically (a string compare would say "10" < "9").
  const gt: Predicate = { field: 'score', op: '>', value: '9' };
  assert.deepEqual(
    items.filter((id) => matchesPredicate(idx, id, gt)),
    [items[0], items[2], items[3]],
  );
  const eq: Predicate = { field: 'score', op: '=', value: '10' };
  assert.deepEqual(
    items.filter((id) => matchesPredicate(idx, id, eq)),
    [items[0], items[3]],
  );
  const ne: Predicate = { field: 'score', op: '!=', value: '10' };
  assert.deepEqual(
    items.filter((id) => matchesPredicate(idx, id, ne)),
    [items[1], items[2]],
  );
});

test('predicate: string equality, contains, exists and missing', () => {
  const idx = buildJsonIndex(predDoc);
  const { rowsId, items } = rowsOf(idx);

  const eq: Predicate = { field: 'name', op: '=', value: 'beta' };
  assert.deepEqual(filterArrayChildren(idx, rowsId, eq), [items[1]]);

  const contains: Predicate = { field: 'tag', op: 'contains', value: 'RED' };
  assert.deepEqual(filterArrayChildren(idx, rowsId, contains), [
    items[0],
    items[3],
  ]);

  const exists: Predicate = { field: 'tag', op: 'exists', value: '' };
  assert.deepEqual(filterArrayChildren(idx, rowsId, exists), [
    items[0],
    items[1],
    items[3],
  ]);

  const missing: Predicate = { field: 'tag', op: 'missing', value: '' };
  assert.deepEqual(filterArrayChildren(idx, rowsId, missing), [items[2]]);

  // Value ops against a missing field are false, not errors.
  const ghost: Predicate = { field: 'tag', op: '=', value: 'red' };
  assert.equal(matchesPredicate(idx, items[2], ghost), false);

  assert.equal(predicateLabel(contains), 'tag contains RED');
  assert.equal(predicateLabel(exists), 'tag exists');
});

test('predicate: (value) targets primitive items; containers reject value ops', () => {
  const idx = buildJsonIndex(JSON.stringify({ vals: [3, 12, 7, 20] }));
  const valsId = childByKey(idx, 0, 'vals');
  const big: Predicate = { field: null, op: '>=', value: '10' };
  assert.deepEqual(
    filterArrayChildren(idx, valsId, big),
    idx.children(valsId).filter((_, i) => i === 1 || i === 3),
  );
  assert.equal(predicateLabel(big), '(value) >= 10');

  const doc = buildJsonIndex(predDoc);
  const { items } = rowsOf(doc);
  const onObject: Predicate = { field: null, op: '=', value: 'x' };
  assert.equal(matchesPredicate(doc, items[0], onObject), false);
});

// ---------------------------------------------------------------------------
// Model: filter integration
// ---------------------------------------------------------------------------

test('model: an active filter narrows rows and child cards of the target array', () => {
  const idx = buildJsonIndex(
    JSON.stringify({
      rows: [
        { name: 'a', sub: { x: 1 } },
        { name: 'b', sub: { x: 2 } },
        { name: 'c', sub: { x: 3 } },
      ],
    }),
  );
  const rowsId = childByKey(idx, 0, 'rows');

  const plain = createViewState();
  plain.expanded = new Set([0, rowsId]);
  const plainTree = buildDisplayTree(idx, plain);
  const plainRows = plainTree.children[0];
  assert.equal(plainRows.children.length, 3);
  assert.equal(plainRows.totalRows, 3);

  const filtered: ViewState = createViewState();
  filtered.expanded = new Set([0, rowsId]);
  filtered.filterArrayId = rowsId;
  filtered.filter = { field: 'name', op: '=', value: 'b' };
  const tree = buildDisplayTree(idx, filtered);
  const rowsNode = tree.children[0];
  assert.equal(rowsNode.totalRows, 1);
  assert.equal(rowsNode.children.length, 1);
  assert.equal(
    idx.key[rowsNode.children[0].indexId],
    '1',
    'only the matching item card remains',
  );

  // Clearing restores the full set.
  filtered.filter = null;
  filtered.filterArrayId = -1;
  const restored = buildDisplayTree(idx, filtered);
  assert.equal(restored.children[0].children.length, 3);
});

test('model: shape warnings are computed on the full set, ignoring the filter', () => {
  const idx = buildJsonIndex(
    JSON.stringify({
      rows: [
        { a: 1, b: 2 },
        { a: 1, b: 2 },
        { a: 1, b: 2 },
        { a: 1 },
      ],
    }),
  );
  const rowsId = childByKey(idx, 0, 'rows');
  const state = createViewState();
  state.expanded = new Set([0, rowsId]);
  state.filterArrayId = rowsId;
  state.filter = { field: 'a', op: '=', value: '1' }; // matches all four
  const tree = buildDisplayTree(idx, state);
  const rowsNode = tree.children[0];
  assert.equal(rowsNode.warnCount, 1, 'the deviant item still counts');
  const deviant = rowsNode.children.find((c) => c.warn);
  assert.ok(deviant, 'deviant card is badged even with a filter active');
});

// ---------------------------------------------------------------------------
// Walk helpers
// ---------------------------------------------------------------------------

test('walk: ordinal clamping and stepping never wrap', () => {
  assert.equal(clampWalkOrdinal(-3, 10), 0);
  assert.equal(clampWalkOrdinal(99, 10), 9);
  assert.equal(clampWalkOrdinal(4, 10), 4);
  assert.equal(clampWalkOrdinal(4, 0), 0);
  assert.equal(stepWalkOrdinal(0, -1, 10), 0);
  assert.equal(stepWalkOrdinal(9, 1, 10), 9);
  assert.equal(stepWalkOrdinal(3, 2, 10), 5);
});

// ---------------------------------------------------------------------------
// Diff
// ---------------------------------------------------------------------------

test('diff: value, only-a, only-b and type changes with exact counts', () => {
  const a = buildJsonIndex(
    JSON.stringify({ keep: 1, changed: 'x', gone: [1, 2], shape: { n: 1 } }),
  );
  const b = buildJsonIndex(
    JSON.stringify({ keep: 1, changed: 'y', shape: 'flat', added: true }),
  );
  const res = diffIndexes(a, b);
  assert.equal(res.onlyA, 1);
  assert.equal(res.onlyB, 1);
  assert.equal(res.valueDiffs, 1);
  assert.equal(res.typeChanges, 1);
  assert.equal(res.total, 4);
  assert.equal(res.truncated, false);

  const byPath = new Map(res.diffs.map((d) => [d.path, d]));
  assert.equal(byPath.get('gone')!.kind, 'only-a');
  assert.equal(byPath.get('gone')!.aPreview, '[2]');
  assert.equal(byPath.get('gone')!.bPreview, null);
  assert.equal(byPath.get('gone')!.bId, -1);
  assert.equal(byPath.get('added')!.kind, 'only-b');
  assert.equal(byPath.get('changed')!.kind, 'value');
  assert.equal(byPath.get('changed')!.aPreview, '"x"');
  assert.equal(byPath.get('changed')!.bPreview, '"y"');
  assert.equal(byPath.get('shape')!.kind, 'type');
  // A type change does not enumerate the old subtree's children.
  assert.equal(byPath.has('shape.n'), false);
});

test('diff: arrays compare by index; numeric formatting is not a diff', () => {
  const a = buildJsonIndex(JSON.stringify({ list: [1, 2, 3], n: 1 }));
  const b = buildJsonIndex(JSON.stringify({ list: [1, 9], n: 1.0 }));
  const res = diffIndexes(a, b);
  assert.equal(res.total, 2);
  const byPath = new Map(res.diffs.map((d) => [d.path, d]));
  assert.equal(byPath.get('list[1]')!.kind, 'value');
  assert.equal(byPath.get('list[2]')!.kind, 'only-a');
  assert.equal(byPath.has('n'), false, '1 and 1.0 are the same number');
});

test('diff: identical documents diff clean; the entry cap keeps exact totals', () => {
  const text = JSON.stringify({ a: [1, 2, { b: 'c' }], d: null });
  const clean = diffIndexes(buildJsonIndex(text), buildJsonIndex(text));
  assert.equal(clean.total, 0);
  assert.deepEqual(clean.diffs, []);

  const many = (n: number): string =>
    JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i])));
  const res = diffIndexes(buildJsonIndex(many(10)), buildJsonIndex(many(0)), 3);
  assert.equal(res.total, 10);
  assert.equal(res.onlyA, 10);
  assert.equal(res.diffs.length, 3);
  assert.equal(res.truncated, true);
});
