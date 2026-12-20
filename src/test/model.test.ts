import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex, JsonIndex } from '../indexer';
import {
  buildDisplayTree,
  createViewState,
  detectHeatmap,
  initialExpanded,
  orderedChildren,
  CHUNK,
  DisplayNode,
  ViewState,
} from '../model';

function allNodes(root: DisplayNode): DisplayNode[] {
  const out: DisplayNode[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    out.push(n);
    for (const c of n.children) {
      stack.push(c);
    }
  }
  return out;
}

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

test('aggregation: a 6-key step object is ONE card with 6 rows; primitives are never cards', () => {
  const doc = {
    step: {
      view: [
        [1, 2],
        [3, 4],
      ],
      action: 'up',
      reward: 0.5,
      done: false,
      hp: 10,
      note: 'x',
    },
  };
  const idx = buildJsonIndex(JSON.stringify(doc));
  const tree = buildDisplayTree(idx, stateWith([0]));

  // Root card + step card only — the 5 primitives and the grid are not cards.
  assert.equal(allNodes(tree).length, 2);
  const step = tree.children[0];
  assert.equal(step.header, 'step {6}');
  assert.equal(step.rows.length, 6);
  assert.deepEqual(
    step.rows.map((r) => r.kind),
    ['container', 'value', 'value', 'value', 'value', 'value'],
  );
  assert.deepEqual(
    step.rows.map((r) => r.text),
    ['view [2×2]', 'action: "up"', 'reward: 0.5', 'done: false', 'hp: 10', 'note: "x"'],
  );
  // Value rows carry key/value/valueType separately for renderer tinting.
  const action = step.rows[1];
  assert.equal(action.key, 'action');
  assert.equal(action.value, '"up"');
  assert.equal(action.valueType, 'string');
});

test('row cap: >10 rows show 9 + a "+N fields" row; rowsExpanded shows all', () => {
  const doc: Record<string, number> = {};
  for (let i = 0; i < 15; i++) {
    doc[`k${i}`] = i;
  }
  const idx = buildJsonIndex(JSON.stringify(doc));

  const capped = buildDisplayTree(idx, stateWith([0]));
  assert.equal(capped.totalRows, 15);
  assert.equal(capped.rows.length, 10);
  const more = capped.rows[capped.rows.length - 1];
  assert.equal(more.kind, 'more');
  assert.equal(more.text, '+6 fields');

  const open = buildDisplayTree(
    idx,
    stateWith([0], { rowsExpanded: new Set([0]) }),
  );
  assert.equal(open.rows.length, 15);
  assert.ok(open.rows.every((r) => r.kind === 'value'));
});

test('empty containers are inline value rows, never cards', () => {
  const idx = buildJsonIndex('{"a":{},"b":[],"c":{"x":1}}');
  const tree = buildDisplayTree(idx, stateWith([0]));

  const a = tree.rows.find((r) => r.key === 'a')!;
  const b = tree.rows.find((r) => r.key === 'b')!;
  assert.equal(a.kind, 'value');
  assert.equal(a.text, 'a: {}');
  assert.equal(b.kind, 'value');
  assert.equal(b.text, 'b: []');

  // Only c gets a child card.
  assert.equal(tree.children.length, 1);
  assert.equal(tree.children[0].header, 'c {1}');
});

test('ordering: small-first sorts by total descendantCount, stable on ties; source keeps document order', () => {
  const idx = buildJsonIndex('{"big":{"a":{"b":1}},"small":{"x":1},"mid":[1,2,3]}');
  // descendantCounts: big=3 (a, b, 1), small=1, mid=3 — big/mid tie.
  assert.deepEqual(
    orderedChildren(idx, 0, 'source').map((id) => idx.key[id]),
    ['big', 'small', 'mid'],
  );
  assert.deepEqual(
    orderedChildren(idx, 0, 'small-first').map((id) => idx.key[id]),
    ['small', 'big', 'mid'], // tie big<mid keeps source order
  );

  // Rows and child cards use the same order.
  const tree = buildDisplayTree(
    idx,
    stateWith([0], { orderMode: 'small-first' }),
  );
  assert.deepEqual(
    tree.rows.map((r) => r.key),
    ['small', 'big', 'mid'],
  );
  assert.deepEqual(
    tree.children.map((c) => c.header.split(' ')[0]),
    ['small', 'big', 'mid'],
  );
});

test('chunking: 245-child array shows 50 cards + pager, grows by chunk, ends without pager', () => {
  const steps = Array.from({ length: 245 }, () => ({ a: 1 }));
  const idx = buildJsonIndex(JSON.stringify({ steps }));
  const stepsId = childByKey(idx, 0, 'steps');

  const first = buildDisplayTree(idx, stateWith([0, stepsId]));
  const stepsNode = first.children[0];
  assert.equal(stepsNode.children.length, CHUNK + 1);
  const pager = stepsNode.children[stepsNode.children.length - 1];
  assert.equal(pager.kind, 'pager');
  assert.equal(pager.header, '+195 more');
  assert.equal(pager.parentIndexId, stepsId);
  assert.ok(pager.id < 0);

  const second = buildDisplayTree(
    idx,
    stateWith([0, stepsId], { chunkShown: new Map([[stepsId, 2]]) }),
  );
  const stepsNode2 = second.children[0];
  assert.equal(stepsNode2.children.length, 2 * CHUNK + 1);
  assert.equal(
    stepsNode2.children[stepsNode2.children.length - 1].header,
    '+145 more',
  );

  const all = buildDisplayTree(
    idx,
    stateWith([0, stepsId], { chunkShown: new Map([[stepsId, 5]]) }),
  );
  const stepsNode3 = all.children[0];
  assert.equal(stepsNode3.children.length, 245);
  assert.ok(stepsNode3.children.every((c) => c.kind === 'card'));
});

test('heatmap detection: 7x9 numeric grid qualifies with row-major values', () => {
  const grid = Array.from({ length: 7 }, (_, r) =>
    Array.from({ length: 9 }, (_, c) => r * 9 + c),
  );
  const idx = buildJsonIndex(JSON.stringify({ view: grid }));
  const viewId = childByKey(idx, 0, 'view');
  const heat = detectHeatmap(idx, viewId);
  assert.ok(heat);
  assert.equal(heat.rows, 7);
  assert.equal(heat.cols, 9);
  assert.equal(heat.values.length, 63);
  assert.equal(heat.values[10], 10);
  assert.equal(heat.values[62], 62);
});

test('heatmap detection: flat numeric strip qualifies; short arrays do not', () => {
  const idx = buildJsonIndex('{"s":[1,2,3,4,5,6,7,8,9,10],"t":[1,2,3]}');
  const strip = detectHeatmap(idx, childByKey(idx, 0, 's'));
  assert.ok(strip);
  assert.equal(strip.rows, 1);
  assert.equal(strip.cols, 10);
  assert.equal(detectHeatmap(idx, childByKey(idx, 0, 't')), null);
});

test('heatmap detection: mixed content and ragged rows are rejected', () => {
  const idx = buildJsonIndex(
    '{"mixed":[[1,2],[3,"x"]],"ragged":[[1,2],[3]],"obj":{"a":1}}',
  );
  assert.equal(detectHeatmap(idx, childByKey(idx, 0, 'mixed')), null);
  assert.equal(detectHeatmap(idx, childByKey(idx, 0, 'ragged')), null);
  assert.equal(detectHeatmap(idx, childByKey(idx, 0, 'obj')), null);
});

test('heatmap card: qualifying array is a heatmap card until heatOpen, then a normal card', () => {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 9 }, () => 3));
  const idx = buildJsonIndex(JSON.stringify({ view: grid }));
  const viewId = childByKey(idx, 0, 'view');

  const closed = buildDisplayTree(idx, stateWith([0]));
  const heatCard = closed.children[0];
  assert.equal(heatCard.kind, 'heatmap');
  assert.equal(heatCard.header, 'view [7×9]');
  assert.equal(heatCard.heat?.values.length, 63);
  assert.equal(heatCard.children.length, 0);
  assert.equal(heatCard.rows.length, 0);

  const opened = buildDisplayTree(
    idx,
    stateWith([0, viewId], { heatOpen: new Set([viewId]) }),
  );
  const normal = opened.children[0];
  assert.equal(normal.kind, 'card');
  assert.equal(normal.header, 'view [7]');
  assert.equal(normal.children.length, 7); // the 7 row arrays become cards
  assert.ok(normal.heatEligible);
});

test('initial expansion: root + depth-1 objects + small depth-1 arrays; big arrays stay shut', () => {
  const steps = Array.from({ length: 245 }, () => ({ a: 1 }));
  const idx = buildJsonIndex(
    JSON.stringify({ config: { lr: 1 }, steps, small: [1, 2], name: 'x' }),
  );
  const expanded = initialExpanded(idx);
  assert.ok(expanded.has(0));
  assert.ok(expanded.has(childByKey(idx, 0, 'config')));
  assert.ok(expanded.has(childByKey(idx, 0, 'small')));
  assert.ok(!expanded.has(childByKey(idx, 0, 'steps')));
});

test('long string rows truncate to <= 48 chars with the key preserved', () => {
  const idx = buildJsonIndex(
    JSON.stringify({ prompt: 'a'.repeat(200), n: 1 }),
  );
  const tree = buildDisplayTree(idx, stateWith([0]));
  const row = tree.rows.find((r) => r.key === 'prompt')!;
  assert.ok(row.text.length <= 48, `row text was ${row.text.length}`);
  assert.ok(row.text.startsWith('prompt: "'));
  assert.ok(row.text.endsWith('…'));
});
