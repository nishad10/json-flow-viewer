import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as zlib from 'zlib';
import { buildJsonIndex, buildJsonlIndex, JsonIndex } from '../indexer';
import {
  buildDisplayTree,
  createViewState,
  detectHeatmap,
  displayPathOf,
  jsonPathOf,
  revealNode,
  timestampHint,
  ViewState,
} from '../model';
import { searchIndex, nodeAtOffset, jsonlLineRootId } from '../search';
import {
  serializeState,
  deserializeState,
  countDisplayCards,
  expandToDepth,
  expandSubtree,
} from '../state';

function childByKey(idx: JsonIndex, parent: number, key: string): number {
  const id = idx.children(parent).find((c) => idx.key[c] === key);
  assert.ok(id !== undefined, `child ${key} not found`);
  return id;
}

function stateWith(expanded: number[], extra?: Partial<ViewState>): ViewState {
  const s = createViewState();
  s.expanded = new Set(expanded);
  return Object.assign(s, extra);
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

test('search: matches keys and values, case-insensitive; array indices are keys', () => {
  const idx = buildJsonIndex(
    '{"users":[{"name":"Ada","age":36},{"name":"Grace","age":40}],"count":2}',
  );
  const byValue = searchIndex(idx, 'ada');
  assert.equal(byValue.total, 1);
  assert.equal(idx.valuePreview[byValue.ids[0]], 'Ada');

  const byKey = searchIndex(idx, 'NAME');
  assert.equal(byKey.total, 2);

  const usersId = childByKey(idx, 0, 'users');
  const firstUser = idx.children(usersId)[0];
  const byIndex = searchIndex(idx, '0');
  assert.ok(byIndex.ids.includes(firstUser), 'index key "0" should match');
});

test('search: scope restricts to a subtree; cap keeps the exact total', () => {
  const idx = buildJsonIndex(
    '{"users":[{"name":"Ada"},{"name":"Grace"}]}',
  );
  const usersId = childByKey(idx, 0, 'users');
  const second = idx.children(usersId)[1];
  const scoped = searchIndex(idx, 'name', { scopeRootId: second });
  assert.equal(scoped.total, 1);

  const doc: Record<string, number> = {};
  for (let i = 0; i < 20; i++) {
    doc[`match${i}`] = i;
  }
  const big = buildJsonIndex(JSON.stringify(doc));
  const capped = searchIndex(big, 'match', { limit: 5 });
  assert.equal(capped.ids.length, 5);
  assert.equal(capped.total, 20);
  assert.equal(capped.truncated, true);

  assert.deepEqual(searchIndex(idx, '   '), { ids: [], total: 0, truncated: false });
});

// ---------------------------------------------------------------------------
// Reveal (ancestor expansion + chunk fix-up)
// ---------------------------------------------------------------------------

test('revealNode: expands ancestors and raises chunkShown so the target chunk shows', () => {
  const steps = Array.from({ length: 120 }, () => ({ a: 1 }));
  const idx = buildJsonIndex(JSON.stringify({ steps }));
  const stepsId = childByKey(idx, 0, 'steps');
  const step75 = idx.children(stepsId)[75];
  const inner = childByKey(idx, step75, 'a');

  const state = stateWith([0]);
  revealNode(idx, state, inner);
  assert.ok(state.expanded.has(0));
  assert.ok(state.expanded.has(stepsId));
  assert.ok(state.expanded.has(step75));
  // Step 75 is in chunk 2 (chunks of 50): chunkShown must be at least 2.
  assert.ok((state.chunkShown.get(stepsId) ?? 1) >= 2);

  // And the display tree really contains the step-75 card now.
  const tree = buildDisplayTree(idx, state);
  const stepsNode = tree.children[0];
  assert.ok(stepsNode.children.some((c) => c.indexId === step75));
});

test('revealNode: a target inside a heatmap grid opens the heatmap ancestor', () => {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 9 }, () => 3));
  const idx = buildJsonIndex(JSON.stringify({ view: grid }));
  const viewId = childByKey(idx, 0, 'view');
  const rowId = idx.children(viewId)[2];
  const cellId = idx.children(rowId)[4];

  const state = stateWith([0]);
  revealNode(idx, state, cellId);
  assert.ok(state.heatOpen.has(viewId));
  assert.ok(state.expanded.has(viewId));
  assert.ok(state.expanded.has(rowId));
});

// ---------------------------------------------------------------------------
// Paths + offsets
// ---------------------------------------------------------------------------

test('jsonPathOf / displayPathOf: array indices, nested keys, quoted keys', () => {
  const steps = Array.from({ length: 130 }, () => ({ view: 1 }));
  const idx = buildJsonIndex(JSON.stringify({ steps, 'a b': { x: 1 } }));
  const stepsId = childByKey(idx, 0, 'steps');
  const step122 = idx.children(stepsId)[122];
  const viewId = childByKey(idx, step122, 'view');
  assert.equal(jsonPathOf(idx, viewId), 'steps[122].view');
  assert.equal(displayPathOf(idx, viewId), 'steps > 122 > view');

  const abId = childByKey(idx, 0, 'a b');
  const xId = childByKey(idx, abId, 'x');
  assert.equal(jsonPathOf(idx, xId), '["a b"].x');
  assert.equal(jsonPathOf(idx, 0), '');
});

test('nodeAtOffset: deepest containing node; key text belongs to the parent object', () => {
  const text = '{"a":{"b":42}}';
  const idx = buildJsonIndex(text);
  const aId = childByKey(idx, 0, 'a');
  const bId = childByKey(idx, aId, 'b');

  assert.equal(nodeAtOffset(idx, text.indexOf('42')), bId);
  assert.equal(nodeAtOffset(idx, 0), 0);
  // The offset of the "b" KEY is inside a's span (b's node starts at its value).
  assert.equal(nodeAtOffset(idx, text.indexOf('"b"')), aId);
  assert.equal(nodeAtOffset(idx, text.length + 10), -1);
});

// ---------------------------------------------------------------------------
// JSONL line mapping
// ---------------------------------------------------------------------------

test('jsonlLineRootId: line numbers map by key; blank lines have no subtree', () => {
  const text = '{"a":1}\n\n{"b":2}\n{oops';
  const idx = buildJsonlIndex(text);
  assert.deepEqual(
    idx.children(0).map((c) => idx.key[c]),
    ['1', '3', '4'],
  );
  assert.equal(jsonlLineRootId(idx, 2), -1);
  const line3 = jsonlLineRootId(idx, 3);
  assert.ok(line3 > 0);
  assert.equal(idx.type[line3], 'object');
  const line4 = jsonlLineRootId(idx, 4);
  assert.equal(idx.type[line4], 'error');
  assert.equal(jsonlLineRootId(idx, 99), -1);
});

// ---------------------------------------------------------------------------
// Timestamp hints + long strings
// ---------------------------------------------------------------------------

test('timestampHint: epoch seconds and ms under time-ish keys only', () => {
  const secs = 1766332800;
  const expected = `→ ${new Date(secs * 1000).toISOString().slice(0, 16).replace('T', ' ')}`;
  assert.equal(timestampHint('created_ts', 'number', String(secs)), expected);
  assert.equal(timestampHint('updated_at', 'number', String(secs * 1000)), expected);
  assert.equal(timestampHint('timestamp', 'number', String(secs)), expected);
  // Same value, non-time key -> no hint.
  assert.equal(timestampHint('count', 'number', String(secs)), undefined);
  // Time key, implausible value -> no hint.
  assert.equal(timestampHint('ts', 'number', '5'), undefined);
  assert.equal(timestampHint('time', 'string', String(secs)), undefined);
  assert.equal(timestampHint(null, 'number', String(secs)), undefined);
});

test('rows: timestamp hint lands on the row; long strings are flagged for the inspector', () => {
  const idx = buildJsonIndex(
    JSON.stringify({
      created_ts: 1766332800,
      msg: 'x'.repeat(200),
      short: 'hi',
    }),
  );
  const tree = buildDisplayTree(idx, stateWith([0]));
  const tsRow = tree.rows.find((r) => r.key === 'created_ts')!;
  assert.ok(tsRow.hint && tsRow.hint.startsWith('→ '));
  const msgRow = tree.rows.find((r) => r.key === 'msg')!;
  assert.equal(msgRow.longString, true);
  const shortRow = tree.rows.find((r) => r.key === 'short')!;
  assert.equal(shortRow.longString, undefined);
});

// ---------------------------------------------------------------------------
// Shape warnings
// ---------------------------------------------------------------------------

test('shape warnings: deviant object in an array is flagged; parent counts deviants', () => {
  const steps = [
    { a: 1, b: 2 },
    { a: 1, b: 2 },
    { a: 1, b: 2 },
    { a: 1, b: 2 },
    { a: 1, b: 2 },
    { a: 1 },
  ];
  const idx = buildJsonIndex(JSON.stringify({ steps }));
  const stepsId = childByKey(idx, 0, 'steps');
  const tree = buildDisplayTree(idx, stateWith([0, stepsId]));
  const stepsNode = tree.children[0];
  assert.equal(stepsNode.warnCount, 1);
  const warned = stepsNode.children.filter((c) => c.warn);
  assert.equal(warned.length, 1);
  assert.equal(warned[0].indexId, idx.children(stepsId)[5]);
});

test('shape warnings: uniform arrays stay quiet; ragged arrays-of-arrays warn', () => {
  const idx = buildJsonIndex(
    JSON.stringify({
      uniform: [{ a: 1 }, { a: 2 }, { a: 3 }],
      ragged: [
        [1, 2],
        [3],
      ],
    }),
  );
  const tree = buildDisplayTree(idx, stateWith([0]));
  const uniform = tree.children.find((c) => c.header.startsWith('uniform'))!;
  assert.equal(uniform.warnCount, 0);
  assert.equal(uniform.warn, false);
  const ragged = tree.children.find((c) => c.header.startsWith('ragged'))!;
  assert.equal(ragged.warn, true);
});

// ---------------------------------------------------------------------------
// Expansion budgets
// ---------------------------------------------------------------------------

test('countDisplayCards: only expanded regions produce cards', () => {
  const idx = buildJsonIndex('{"a":{"x":1},"b":{"y":2}}');
  assert.equal(countDisplayCards(idx, new Set()), 1);
  assert.equal(countDisplayCards(idx, new Set([0])), 3);
});

test('expandToDepth: applies full depth when it fits; backs off under budget', () => {
  const deep = buildJsonIndex('{"a":{"b":{"c":{"d":1}}}}');
  const full = expandToDepth(deep, 2, 3000);
  assert.equal(full.depthUsed, 2);
  assert.equal(full.capped, false);
  assert.equal(countDisplayCards(deep, full.expanded), 3); // root, a, b

  const wide: Record<string, { v: number }> = {};
  for (let i = 0; i < 100; i++) {
    wide[`k${i}`] = { v: i };
  }
  const wideIdx = buildJsonIndex(JSON.stringify(wide));
  const squeezed = expandToDepth(wideIdx, 2, 50);
  assert.equal(squeezed.capped, true);
  assert.equal(squeezed.depthUsed, 0); // even depth 1 (101 cards) busts 50

  const fits = expandToDepth(wideIdx, 2, 200);
  assert.equal(fits.depthUsed, 2);
  assert.equal(fits.capped, false);
});

test('expandSubtree: expands level by level until the budget would break', () => {
  const idx = buildJsonIndex(
    '{"big":{"s1":{"x":1},"s2":{"y":2}},"other":{"z":3}}',
  );
  const bigId = childByKey(idx, 0, 'big');

  const roomy = expandSubtree(idx, bigId, 3000, new Set([0]));
  assert.equal(roomy.capped, false);
  assert.ok(roomy.expanded.has(bigId));
  for (const kid of idx.children(bigId)) {
    assert.ok(roomy.expanded.has(kid));
  }

  // Budget 3 = exactly the cards already visible (root, big, other):
  // expanding big would add s1+s2 cards, so it must stop before big.
  const tight = expandSubtree(idx, bigId, 3, new Set([0]));
  assert.equal(tight.capped, true);
  assert.ok(!tight.expanded.has(bigId));
});

// ---------------------------------------------------------------------------
// Persistence shape + gzip
// ---------------------------------------------------------------------------

test('persistence: serialize/deserialize round-trips; junk is rejected', () => {
  const state = stateWith([0, 5], {
    rowsExpanded: new Set([5]),
    chunkShown: new Map([[5, 3]]),
    heatOpen: new Set([9]),
    orderMode: 'small-first',
    focusRoot: 5,
  });
  const saved = serializeState(state, {
    fileSize: 1234,
    bookmarks: [{ id: 5, label: 'a > b' }],
    camera: { x: 10, y: 20, zoom: 0.5 },
    selectedId: 5,
  });
  const back = deserializeState(JSON.parse(JSON.stringify(saved)));
  assert.ok(back);
  assert.deepEqual(back, saved);

  assert.equal(deserializeState(null), null);
  assert.equal(deserializeState('nope'), null);
  assert.equal(deserializeState({ version: 99, fileSize: 1 }), null);
  assert.equal(deserializeState({ version: 1 }), null);
});

test('gzip: gunzipped text indexes identically to the plain text', () => {
  const doc = JSON.stringify({ steps: [{ a: 1 }, { a: 2 }], ok: true });
  const roundTripped = zlib.gunzipSync(zlib.gzipSync(doc)).toString('utf8');
  const plain = buildJsonIndex(doc);
  const fromGz = buildJsonIndex(roundTripped);
  assert.equal(fromGz.count, plain.count);
  assert.deepEqual(
    fromGz.children(0).map((c) => fromGz.key[c]),
    plain.children(0).map((c) => plain.key[c]),
  );
});

test('heatmap valueCounts: most frequent first, capped pairs are [value, count]', () => {
  const grid = [
    [7, 7, 7, 1],
    [7, 2, 2, 1],
    [7, 7, 0, 1],
    [3, 3, 3, 3],
  ];
  const idx = buildJsonIndex(JSON.stringify({ view: grid }));
  const viewId = childByKey(idx, 0, 'view');
  const heat = detectHeatmap(idx, viewId);
  assert.ok(heat);
  assert.deepEqual(heat.valueCounts[0], [7, 6]);
  assert.deepEqual(heat.valueCounts[1], [3, 4]);
  const total = heat.valueCounts.reduce((sum, [, n]) => sum + n, 0);
  assert.equal(total, 16);
});
