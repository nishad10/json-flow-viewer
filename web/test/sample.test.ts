import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex } from '../../src/indexer';
import { generateSample, seededRandom } from '../sample';

test('seededRandom is deterministic', () => {
  const a = seededRandom(42);
  const b = seededRandom(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test('generateSample is deterministic and decently sized', () => {
  const one = generateSample();
  const two = generateSample();
  assert.equal(one.name, 'sample.json');
  assert.equal(one.text, two.text);
  const index = buildJsonIndex(one.text);
  assert.ok(index.count > 3000, `expected >3000 nodes, got ${index.count}`);
});

test('generateSample has the shapes the tour promises', () => {
  const doc = JSON.parse(generateSample().text) as {
    records: unknown[];
    grid: number[][];
    ragged: number[][];
    config: { limits: { retries: { backoff: string } } };
  };
  assert.equal(doc.records.length, 240);
  assert.equal(doc.grid.length, 16);
  assert.equal(doc.grid[0].length, 24);
  assert.deepEqual(
    doc.ragged.map((r) => r.length),
    [3, 2, 4],
  );
  assert.equal(doc.config.limits.retries.backoff, 'exponential');
});
