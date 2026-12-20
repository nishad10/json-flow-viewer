import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex } from '../indexer';
import { layoutTree, LEVEL_W } from '../layout';

const TEXT = '{"a":{"x":1,"y":2},"b":[10,20],"c":"leaf"}';

test('collapsed root only = exactly 1 visible node, no edges', () => {
  const idx = buildJsonIndex(TEXT);
  const layout = layoutTree(idx, new Set());
  assert.equal(layout.nodes.length, 1);
  assert.equal(layout.nodes[0].id, 0);
  assert.equal(layout.edges.length, 0);
});

test('expanding levels increases visible count monotonically', () => {
  const idx = buildJsonIndex(TEXT);
  const counts: number[] = [];
  const expanded = new Set<number>();

  counts.push(layoutTree(idx, expanded).nodes.length); // root only
  expanded.add(0);
  counts.push(layoutTree(idx, expanded).nodes.length); // + a, b, c
  for (const kid of idx.children(0)) {
    expanded.add(kid);
  }
  counts.push(layoutTree(idx, expanded).nodes.length); // + all grandchildren

  assert.deepEqual(counts, [1, 4, 8]);
  for (let i = 1; i < counts.length; i++) {
    assert.ok(counts[i] > counts[i - 1]);
  }
  // Fully expanded = every node in the index is visible.
  assert.equal(counts[counts.length - 1], idx.count);
});

test('no two visible nodes share the same (x, y); x follows depth', () => {
  const idx = buildJsonIndex(TEXT);
  const expanded = new Set<number>();
  for (let id = 0; id < idx.count; id++) {
    expanded.add(id);
  }
  const layout = layoutTree(idx, expanded);
  const seen = new Set<string>();
  for (const n of layout.nodes) {
    const key = `${n.x},${n.y}`;
    assert.ok(!seen.has(key), `duplicate position ${key}`);
    seen.add(key);
    assert.equal(n.x, idx.depth[n.id] * LEVEL_W);
  }
  assert.equal(seen.size, idx.count);
});

test('parent y is within the y range of its visible children', () => {
  const idx = buildJsonIndex(TEXT);
  const expanded = new Set<number>([0]);
  for (const kid of idx.children(0)) {
    expanded.add(kid);
  }
  const layout = layoutTree(idx, expanded);
  const yOf = new Map(layout.nodes.map((n) => [n.id, n.y]));

  for (const parent of layout.nodes) {
    const kids = idx
      .children(parent.id)
      .filter((k) => yOf.has(k) && expanded.has(parent.id));
    if (kids.length === 0) {
      continue;
    }
    const ys = kids.map((k) => yOf.get(k)!);
    const py = yOf.get(parent.id)!;
    assert.ok(py >= Math.min(...ys) && py <= Math.max(...ys),
      `parent ${parent.id} y=${py} outside children ${ys}`);
    // Internal node y is the midpoint of first/last child.
    assert.equal(py, (ys[0] + ys[ys.length - 1]) / 2);
  }
});

test('edges only connect visible parent->child pairs', () => {
  const idx = buildJsonIndex(TEXT);
  const layout = layoutTree(idx, new Set([0]));
  const visible = new Set(layout.nodes.map((n) => n.id));
  assert.equal(layout.edges.length, 3);
  for (const e of layout.edges) {
    assert.ok(visible.has(e.from) && visible.has(e.to));
    assert.equal(idx.parentId[e.to], e.from);
  }
});
