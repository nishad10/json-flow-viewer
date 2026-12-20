import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex } from '../indexer';
import {
  buildDisplayTree,
  createViewState,
  DisplayNode,
  ViewState,
} from '../model';
import { layoutDisplayTree, SIBLING_GAP } from '../layout';

function stateWith(expanded: number[], extra?: Partial<ViewState>): ViewState {
  const s = createViewState();
  s.expanded = new Set(expanded);
  return Object.assign(s, extra);
}

function expandAll(idx: ReturnType<typeof buildJsonIndex>): Set<number> {
  const out = new Set<number>();
  for (let id = 0; id < idx.count; id++) {
    if (idx.hasChildren(id)) {
      out.add(id);
    }
  }
  return out;
}

function rectsOverlap(a: DisplayNode, b: DisplayNode): boolean {
  return (
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  );
}

test('no two laid-out cards overlap on a fully expanded tree', () => {
  const doc = {
    a: { x: 1, y: 2 },
    b: [{ p: 1 }, { q: 2 }],
    c: { z: [1, 2, 3], w: { deep: true } },
  };
  const idx = buildJsonIndex(JSON.stringify(doc));
  const tree = buildDisplayTree(idx, stateWith([...expandAll(idx)]));
  const layout = layoutDisplayTree(tree);
  assert.ok(layout.nodes.length >= 8);
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      assert.ok(
        !rectsOverlap(layout.nodes[i], layout.nodes[j]),
        `cards ${layout.nodes[i].id} and ${layout.nodes[j].id} overlap`,
      );
    }
  }
});

test('x increases with display depth; same-depth cards share a column x', () => {
  const idx = buildJsonIndex('{"a":{"x":1},"b":{"y":2}}');
  const tree = buildDisplayTree(idx, stateWith([0]));
  const layout = layoutDisplayTree(tree);
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const root = byId.get(0)!;
  for (const child of tree.children) {
    const laid = byId.get(child.id)!;
    assert.ok(laid.x > root.x);
  }
  const xs = new Set(tree.children.map((c) => byId.get(c.id)!.x));
  assert.equal(xs.size, 1);
});

test('variable card heights: a tall sibling pushes the next sibling down by its full height + gap', () => {
  const idx = buildJsonIndex(
    '{"tall":{"a":1,"b":2,"c":3,"d":4,"e":5},"small":{"x":1}}',
  );
  const tree = buildDisplayTree(idx, stateWith([0]));
  const layout = layoutDisplayTree(tree);
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const tall = byId.get(tree.children[0].id)!;
  const small = byId.get(tree.children[1].id)!;
  assert.ok(tall.h > small.h, 'tall card (5 rows) should be taller');
  assert.ok(
    small.y - (tall.y + tall.h) >= SIBLING_GAP - 0.01,
    `gap was ${small.y - (tall.y + tall.h)}`,
  );
});

test('parent clamp: parent of a >1000px span sits within 480px of the span top', () => {
  const steps = Array.from({ length: 100 }, () => ({ a: 1 }));
  const idx = buildJsonIndex(JSON.stringify({ steps }));
  const stepsId = idx.children(0)[0];
  const tree = buildDisplayTree(idx, stateWith([0, stepsId]));
  const layout = layoutDisplayTree(tree);
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));

  const stepsNode = byId.get(stepsId)!;
  const firstStep = byId.get(stepsNode.children[0].id)!;
  const stepsCenter = stepsNode.y + stepsNode.h / 2;
  assert.ok(
    stepsCenter - firstStep.y <= 480 + 0.01,
    `steps centre ${stepsCenter} vs span top ${firstStep.y}`,
  );
  assert.ok(stepsCenter >= firstStep.y);

  // The root (whose only child is the tall steps block) is clamped too.
  const root = byId.get(0)!;
  const rootCenter = root.y + root.h / 2;
  assert.ok(rootCenter <= 480 + 0.01, `root centre was ${rootCenter}`);
  assert.ok(root.y >= 0);
});

test('edges anchor to the row of their child; pagers anchor at -1', () => {
  const idx = buildJsonIndex('{"obj":{"a":1,"sub":{"x":1},"b":2}}');
  const objId = idx.children(0)[0];
  const tree = buildDisplayTree(idx, stateWith([0, objId]));
  const layout = layoutDisplayTree(tree);

  const rootEdge = layout.edges.find((e) => e.fromId === 0)!;
  assert.equal(rootEdge.fromRowIndex, 0); // obj is root's only row

  const objNode = tree.children[0];
  const subRowIndex = objNode.rows.findIndex((r) => r.key === 'sub');
  assert.equal(subRowIndex, 1);
  const subEdge = layout.edges.find((e) => e.fromId === objId)!;
  assert.equal(subEdge.fromRowIndex, subRowIndex);
  assert.equal(subEdge.toId, objNode.children[0].id);
});

test('chunked array: pager edge uses fromRowIndex -1', () => {
  const steps = Array.from({ length: 120 }, () => ({ a: 1 }));
  const idx = buildJsonIndex(JSON.stringify({ steps }));
  const stepsId = idx.children(0)[0];
  const tree = buildDisplayTree(idx, stateWith([0, stepsId]));
  const layout = layoutDisplayTree(tree);
  const pagerEdge = layout.edges.find((e) => e.toId < 0);
  assert.ok(pagerEdge);
  assert.equal(pagerEdge.fromRowIndex, -1);
  assert.equal(pagerEdge.fromId, stepsId);
});
