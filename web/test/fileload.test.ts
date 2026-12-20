import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as zlib from 'node:zlib';
import {
  acceptsFileName,
  classifyFileName,
  gunzipBytes,
  loadFileText,
  FileLoadError,
} from '../fileload';

test('classifyFileName mirrors the extension rule (strip .gz, then .jsonl)', () => {
  assert.deepEqual(classifyFileName('a.json'), { isGz: false, isJsonl: false });
  assert.deepEqual(classifyFileName('a.JSONL'), { isGz: false, isJsonl: true });
  assert.deepEqual(classifyFileName('a.json.gz'), { isGz: true, isJsonl: false });
  assert.deepEqual(classifyFileName('a.jsonl.gz'), { isGz: true, isJsonl: true });
  assert.deepEqual(classifyFileName('a.gz'), { isGz: true, isJsonl: false });
});

test('acceptsFileName takes exactly the four supported extensions', () => {
  for (const ok of ['a.json', 'a.jsonl', 'a.json.gz', 'a.jsonl.gz', 'A.JSON']) {
    assert.equal(acceptsFileName(ok), true, ok);
  }
  for (const no of ['a.txt', 'a.json.zip', 'a', 'a.jsonl.bak', 'json']) {
    assert.equal(acceptsFileName(no), false, no);
  }
});

test('gunzipBytes round-trips zlib output', async (t) => {
  if (typeof DecompressionStream === 'undefined') {
    t.skip('DecompressionStream unavailable in this Node');
    return;
  }
  const original = new TextEncoder().encode('{"hello":[1,2,3],"repeat":"aaaaaaaaaaaaaaaa"}');
  const gz = new Uint8Array(zlib.gzipSync(original));
  const out = await gunzipBytes(gz);
  assert.deepEqual(out, original);
});

test('gunzipBytes enforces the decompressed-size ceiling', async (t) => {
  if (typeof DecompressionStream === 'undefined') {
    t.skip('DecompressionStream unavailable in this Node');
    return;
  }
  const gz = new Uint8Array(zlib.gzipSync(Buffer.alloc(100_000, 65)));
  await assert.rejects(() => gunzipBytes(gz, 1024), FileLoadError);
});

test('loadFileText: plain JSON passes through with classification', async () => {
  const bytes = new TextEncoder().encode('{"a":1}');
  const loaded = await loadFileText('doc.json', bytes, 1234);
  assert.equal(loaded.text, '{"a":1}');
  assert.equal(loaded.isJsonl, false);
  assert.equal(loaded.isGz, false);
  assert.equal(loaded.fileSize, 1234);
});

test('loadFileText: .jsonl.gz is decompressed and classified as JSONL', async (t) => {
  if (typeof DecompressionStream === 'undefined') {
    t.skip('DecompressionStream unavailable in this Node');
    return;
  }
  const gz = new Uint8Array(zlib.gzipSync(Buffer.from('{"a":1}\n{"b":2}\n')));
  const loaded = await loadFileText('doc.jsonl.gz', gz, gz.length);
  assert.equal(loaded.text, '{"a":1}\n{"b":2}\n');
  assert.equal(loaded.isJsonl, true);
  assert.equal(loaded.isGz, true);
});

test('loadFileText: a .gz name over non-gzip bytes is a clean FileLoadError', async (t) => {
  if (typeof DecompressionStream === 'undefined') {
    t.skip('DecompressionStream unavailable in this Node');
    return;
  }
  const bytes = new TextEncoder().encode('this is not gzip data at all');
  await assert.rejects(() => loadFileText('doc.json.gz', bytes, bytes.length), FileLoadError);
});
