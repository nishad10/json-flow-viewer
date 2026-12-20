import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex, buildJsonlIndex } from '../indexer';

test('indexes nested objects and arrays with correct counts', () => {
  const text = '{"a": 1, "b": [true, null, {"c": "x"}], "d": {}}';
  const idx = buildJsonIndex(text);

  // Keys live on their value nodes, so: root, 1, array, true, null,
  // inner object, "x", {} = 8 nodes.
  assert.equal(idx.count, 8);
  assert.equal(idx.type[0], 'object');
  assert.equal(idx.childCount[0], 3);
  assert.equal(idx.descendantCount[0], 7);

  const rootKids = idx.children(0);
  assert.deepEqual(
    rootKids.map((id) => idx.key[id]),
    ['a', 'b', 'd'],
  );
  assert.equal(idx.type[rootKids[0]], 'number');
  assert.equal(idx.valuePreview[rootKids[0]], '1');

  const arrId = rootKids[1];
  assert.equal(idx.type[arrId], 'array');
  assert.equal(idx.childCount[arrId], 3);
  const arrKids = idx.children(arrId);
  assert.deepEqual(
    arrKids.map((id) => idx.key[id]),
    ['0', '1', '2'],
  );
  assert.equal(idx.type[arrKids[0]], 'bool');
  assert.equal(idx.type[arrKids[1]], 'null');
  assert.equal(idx.type[arrKids[2]], 'object');
  assert.equal(idx.descendantCount[arrId], 4); // true, null, obj, "x"... plus key node c is the object child itself
});

test('offsets slice back to exact source and round-trip through JSON.parse', () => {
  const doc = {
    model: 'qwen',
    steps: [
      {
        view: [
          [0, 1],
          [2, 3],
        ],
        action: 'up',
        reward: 0.5,
      },
      { view: [[4]], action: 'do', reward: 1 },
    ],
    died: false,
    note: 'esc "aped" \\ string\nnext',
  };
  const text = JSON.stringify(doc);
  const idx = buildJsonIndex(text);

  // Every node's slice must be valid JSON for that node on its own when the
  // node is a container or string/primitive token, and the root slice is the
  // whole document.
  assert.equal(idx.slice(text, 0), text);
  assert.deepEqual(JSON.parse(idx.slice(text, 0)), doc);

  // Find the "steps" node and check its slice parses to the same value.
  const stepsId = idx.children(0).find((id) => idx.key[id] === 'steps')!;
  assert.ok(stepsId >= 0);
  assert.deepEqual(JSON.parse(idx.slice(text, stepsId)), doc.steps);

  // A nested string with escapes: slice is the quoted token, parses back.
  const noteId = idx.children(0).find((id) => idx.key[id] === 'note')!;
  assert.equal(idx.type[noteId], 'string');
  assert.equal(JSON.parse(idx.slice(text, noteId)), doc.note);
  assert.equal(idx.valuePreview[noteId], doc.note);

  // A number leaf.
  const firstStep = idx.children(stepsId)[0];
  const rewardId = idx.children(firstStep).find((id) => idx.key[id] === 'reward')!;
  assert.equal(idx.slice(text, rewardId), '0.5');
});

test('handles primitives at the root and empty containers', () => {
  assert.equal(buildJsonIndex('42').count, 1);
  assert.equal(buildJsonIndex('"hi"').valuePreview[0], 'hi');
  assert.equal(buildJsonIndex('true').type[0], 'bool');
  assert.equal(buildJsonIndex('null').type[0], 'null');
  const empty = buildJsonIndex('{"o":{},"a":[]}');
  assert.equal(empty.count, 3);
  assert.equal(empty.descendantCount[0], 2);
});

test('rejects malformed JSON with an offset error', () => {
  assert.throws(() => buildJsonIndex('{"a": }'), /JSON index error at offset/);
  assert.throws(() => buildJsonIndex('{"a":1} extra'), /trailing characters/);
});

test('JSONL: one subtree per line, blank lines skipped, bad line is an error leaf', () => {
  const text = [
    '{"type":"episode","seed":1}',
    '',
    '{"t":0,"action":"up"}',
    'this is not json',
    '  ',
    '[1,2]',
  ].join('\n');
  const idx = buildJsonlIndex(text);

  assert.equal(idx.type[0], 'array'); // synthetic root
  const lineRoots = idx.children(0);
  assert.equal(lineRoots.length, 4); // lines 1, 3, 4, 6 — blanks skipped
  assert.deepEqual(
    lineRoots.map((id) => idx.key[id]),
    ['1', '3', '4', '6'],
  );

  // Line 1 subtree: object with two primitive members (keys live on the
  // value nodes) = 3 nodes, so the line root has 2 descendants.
  assert.equal(idx.type[lineRoots[0]], 'object');
  assert.equal(idx.descendantCount[lineRoots[0]], 2);

  // Bad line: a single error leaf, no children.
  const bad = lineRoots[2];
  assert.equal(idx.type[bad], 'error');
  assert.equal(idx.childCount[bad], 0);
  assert.ok((idx.valuePreview[bad] ?? '').length > 0);

  // Offsets point into the original text: line 6 slice is the raw line.
  assert.equal(idx.slice(text, lineRoots[3]), '[1,2]');
  assert.equal(idx.descendantCount[0], idx.count - 1);
});
