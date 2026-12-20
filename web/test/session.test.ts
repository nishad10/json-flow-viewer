import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJsonIndex } from '../../src/indexer';
import { WebFlowSession, WebLoadedFile, parsePredicate } from '../session';

const DOC = JSON.stringify({
  name: 'demo',
  items: [
    { id: 1, kind: 'a' },
    { id: 2, kind: 'b' },
    { id: 3, kind: 'a' },
  ],
  nested: { deep: { value: 42 } },
});

interface Harness {
  session: WebFlowSession;
  posted: Record<string, unknown>[];
  copied: string[];
  downloads: { dataUrl: string; fileName: string }[];
  store: { value: unknown };
  graphs(): Record<string, unknown>[];
  lastGraph(): Record<string, unknown>;
  notes(): string[];
}

function makeSession(copyOk = true): Harness {
  const posted: Record<string, unknown>[] = [];
  const copied: string[] = [];
  const downloads: { dataUrl: string; fileName: string }[] = [];
  const store: { value: unknown } = { value: undefined };
  const loaded: WebLoadedFile = {
    text: DOC,
    index: buildJsonIndex(DOC),
    isJsonl: false,
    isGz: false,
    fileSize: DOC.length,
  };
  const session = new WebFlowSession(loaded, 'demo.json', {
    post: (msg) => posted.push(msg),
    copyText: async (text) => {
      copied.push(text);
      return copyOk;
    },
    downloadPng: (dataUrl, fileName) => downloads.push({ dataUrl, fileName }),
    storage: {
      read: () => store.value,
      write: (v) => {
        store.value = v;
      },
    },
    reload: async () => loaded,
  });
  const graphs = () => posted.filter((m) => m.type === 'graph');
  return {
    session,
    posted,
    copied,
    downloads,
    store,
    graphs,
    lastGraph: () => graphs().at(-1)!,
    notes: () => posted.filter((m) => m.type === 'note').map((m) => String(m.text)),
  };
}

function childByKey(h: Harness, parent: number, key: string): number {
  const id = h.session.index.children(parent).find((c) => h.session.index.key[c] === key);
  assert.ok(id !== undefined, `child ${key} not found`);
  return id;
}

test('no graph is posted before the renderer says ready', () => {
  const h = makeSession();
  h.session.toggle(0);
  assert.equal(h.graphs().length, 0);
  h.session.handleMessage({ type: 'ready' });
  assert.equal(h.graphs().length, 1);
  const g = h.lastGraph();
  assert.equal(g.fileName, 'demo.json');
  assert.equal(g.totalNodes, h.session.index.count);
  assert.equal(g.isJsonl, false);
});

test('toggle collapses and re-expands a container card', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  // initialExpanded pre-expands depth-1 objects, so 'deep' starts visible.
  const before = h.lastGraph().nodes as { name: string }[];
  assert.ok(before.some((n) => n.name === 'deep'));
  const nested = childByKey(h, 0, 'nested');
  h.session.handleMessage({ type: 'toggle', id: nested });
  const collapsed = h.lastGraph().nodes as { name: string }[];
  assert.ok(collapsed.length < before.length);
  assert.ok(!collapsed.some((n) => n.name === 'deep'));
  h.session.handleMessage({ type: 'toggle', id: nested });
  const reopened = h.lastGraph().nodes as { name: string }[];
  assert.equal(reopened.length, before.length);
  assert.ok(reopened.some((n) => n.name === 'deep'));
});

test('search posts exact totals and card ids', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  h.session.handleMessage({ type: 'search', query: 'deep', scopeId: null });
  const sr = h.posted.find((m) => m.type === 'searchResults');
  assert.ok(sr);
  assert.equal(sr.total, 1);
  assert.equal((sr.cardIds as unknown[]).length, 1);
});

test('reveal expands ancestors and focuses the card', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  const deep = childByKey(h, childByKey(h, 0, 'nested'), 'deep');
  h.session.handleMessage({ type: 'reveal', id: deep });
  const g = h.lastGraph();
  assert.equal(g.focusId, deep);
  assert.ok(h.session.state.expanded.has(childByKey(h, 0, 'nested')));
});

test('revealInEditor is a graceful note in the web version', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  h.session.handleMessage({ type: 'revealInEditor', id: 0 });
  assert.deepEqual(h.notes(), ['Reveal in Editor is not available in the web version']);
});

test('copy path goes through the clipboard effect and notes the result', async () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  const items = childByKey(h, 0, 'items');
  h.session.handleMessage({ type: 'copy', what: 'path', id: items });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.copied, ['items']);
  assert.ok(h.notes().includes('Copied path'));
});

test('copy reports failure when the clipboard effect refuses', async () => {
  const h = makeSession(false);
  h.session.handleMessage({ type: 'ready' });
  h.session.handleMessage({ type: 'copyRaw', text: 'x' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(h.notes().some((n) => n.startsWith('Copy failed')));
});

test('bookmarks round-trip through the graph message', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  const nested = childByKey(h, 0, 'nested');
  h.session.handleMessage({ type: 'bookmark', id: nested });
  assert.deepEqual(h.lastGraph().bookmarkIds, [nested]);
  h.session.handleMessage({ type: 'bookmark', id: nested });
  assert.deepEqual(h.lastGraph().bookmarkIds, []);
});

test('profile + filter flow: predicate narrows the array', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  const items = childByKey(h, 0, 'items');
  h.session.handleMessage({ type: 'getProfile', id: items });
  const prof = h.posted.find((m) => m.type === 'profile');
  assert.ok(prof);
  assert.equal(prof.arrayId, items);
  h.session.handleMessage({
    type: 'setFilter',
    id: items,
    predicate: { field: 'kind', op: '=', value: 'a' },
  });
  const info = h.lastGraph().filterInfo as { matched: number; total: number } | null;
  assert.ok(info);
  assert.equal(info.matched, 2);
  assert.equal(info.total, 3);
});

test('exportPng downloads with the derived file name', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  h.session.handleMessage({ type: 'exportPng', data: 'data:image/png;base64,AAAA' });
  assert.deepEqual(h.downloads, [
    { dataUrl: 'data:image/png;base64,AAAA', fileName: 'demo-flow.png' },
  ]);
  assert.ok(h.notes().includes('Downloaded demo-flow.png'));
});

test('view state persists and restores across sessions', () => {
  const h = makeSession();
  h.session.handleMessage({ type: 'ready' });
  const nested = childByKey(h, 0, 'nested');
  h.session.handleMessage({ type: 'bookmark', id: nested });
  h.session.handleMessage({ type: 'camera', x: 10, y: 20, zoom: 1.5 });
  h.session.persistNow();
  assert.ok(h.store.value);

  // A fresh session over the same storage + file size restores state.
  const posted2: Record<string, unknown>[] = [];
  const loaded: WebLoadedFile = {
    text: DOC,
    index: buildJsonIndex(DOC),
    isJsonl: false,
    isGz: false,
    fileSize: DOC.length,
  };
  const s2 = new WebFlowSession(loaded, 'demo.json', {
    post: (msg) => posted2.push(msg),
    copyText: async () => true,
    downloadPng: () => undefined,
    storage: { read: () => h.store.value, write: () => undefined },
    reload: async () => loaded,
  });
  assert.deepEqual(
    s2.bookmarks.map((b) => b.id),
    [nested],
  );
  assert.deepEqual(s2.camera, { x: 10, y: 20, zoom: 1.5 });
  s2.handleMessage({ type: 'ready' });
  const g = posted2.find((m) => m.type === 'graph');
  assert.ok(g);
  const restore = g.restore as { camera: unknown } | null;
  assert.ok(restore);
  assert.deepEqual(restore.camera, { x: 10, y: 20, zoom: 1.5 });
});

test('parsePredicate validates loosely like the extension', () => {
  assert.deepEqual(parsePredicate({ field: 'a', op: '>', value: '3' }), {
    field: 'a',
    op: '>',
    value: '3',
  });
  assert.deepEqual(parsePredicate({ field: null, op: 'exists' }), {
    field: null,
    op: 'exists',
    value: '',
  });
  assert.equal(parsePredicate({ field: 'a', op: 'bogus', value: '' }), null);
  assert.equal(parsePredicate(null), null);
  assert.equal(parsePredicate('nope'), null);
  assert.equal(parsePredicate({ field: 5, op: '=', value: '' }), null);
});
