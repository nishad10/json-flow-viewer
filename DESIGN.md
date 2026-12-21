# Design — JSON Flow Viewer v0.2

Why v0.2 exists: v1 drew one card per JSON node. On a real LLM episode file
(245 steps × ~80 values) that meant thousands of tiny cards, a root floating
in the middle of a 245-card column, and no way to read a step without
expanding it. User verdict: "messy, not nice looking." v0.2 keeps the v1
architecture (streaming index, host owns state, dumb Canvas renderer) and
replaces the display model, layout, and renderer.

## The card model (copied from JSON Crack, adapted)

- **One card per container.** An object's/array's primitive children are
  text rows inside the card (`action: "up"`, `reward: 0.5`); only nested
  containers become child cards. A 6-key step is 1 card with 6 rows.
- **Metrics** follow JSON Crack's: 36px header, ~26–30px rows, card width
  sized to content (host estimates from the longest header/row text,
  clamped 170–340px; the renderer ellipsizes with real `measureText`).
- **Row cap:** more than 10 rows → first 9 + a `+N fields` row that expands
  in place. Long values truncate so a row stays ≤ 48 chars.
- **Empty containers** (`{}`, `[]`) are rows, never cards.
- Container rows show a summary (`{6}`, `[245]`, `[7×9]` for heatmaps);
  edges anchor to the child's own row inside the parent card, and fan-outs
  of ≤ 8 children get smooth beziers while wide fan-outs keep elbows.

## Ordering

Default is **source order** — every competitor preserves document order,
and the graph should mirror the file. A toolbar toggle switches to
**small-first**: children sorted by *total* descendant count, ascending,
stable. The key never changes on toggle, so the order is fixed within a
mode and cards never jump around mid-session.

## Chunking (no competitor does this — our files need it)

Expanding a container with > 50 child cards shows the first 50 plus a
`+N more` pager card; each click reveals the next 50. Big arrays start
collapsed, so chunking is a deliberate drill-down tool, not a first-paint
problem. First paint: root + depth-1 objects + depth-1 arrays with ≤ 50
children. On the synthetic 2,500-step teacher file the initial view is
3 cards (v1 showed ~2,511 nodes).

## Heatmaps

LLM episode logs are full of numeric grids (a 7×9 `view` per step). An
array qualifies as a heatmap when it is a flat strip of 4–256 numbers, or a
uniform 2–32 × 2–32 grid of numbers (≤ 1024 cells). It renders as one card
with a colored grid — tile ids 0–31 get a categorical palette, anything
else a continuous teal ramp — instead of 63+ number nodes. Clicking opens
it into a normal card (click again once collapsed to return to heatmap).

## Layout

Variable-size block layout over the display tree: each subtree owns a
vertical block of `max(own height, children blocks + 14px gaps)`; x is a
per-depth column wide enough for its widest card, plus a 64px gap. A
parent's centre is the midpoint of its children's span, **clamped** to at
most 480px below the span top when the span exceeds 1000px — no more
root-floating-in-a-void.

## What deliberately differs from JSON Crack

- **No ~1,500-node cap.** That ceiling is an artifact of SVG/DOM + ELK
  layout. Here the file is indexed (never `JSON.parse`d whole), the model
  only builds cards for the expanded region, layout is O(visible cards),
  and the Canvas renderer culls to the viewport. The budget is collapse +
  chunking, not refusal.
- **State lives in the host**, never in the webview; the renderer receives
  finished geometry (x, y, w, h per card) and draws exactly those boxes.
- **Colors come from the VS Code theme** (CSS variables for surfaces and
  text, semantic tints for value types), so light/dark/high-contrast all
  work; edges on the selected node's ancestor path highlight in the focus
  color, and a status bar shows the selected node's path
  (`steps > 122 > view`).

## v0.3 phase 1 — the QoL layer

Everything here is **data-agnostic**: no feature assumes a key name or a
document shape beyond generic JSON conventions (an array of objects, a
numeric grid, a time-ish key). If an idea only made sense for one user's
files, it was simplified to its generic form or dropped.

- **Search** runs host-side over the index (keys + primitive value
  previews, case-insensitive substring; array indices are keys, so they
  match too). Results are capped at 5,000 ids with an exact total.
  Jumping to a match reveals it: ancestors expand, heatmap ancestors open
  into cards, and `chunkShown` is raised on chunked ancestors so the
  chunk containing the match is on screen. A toolbar toggle scopes the
  search to the selected subtree.
- **Editor bridge, both directions.** The indexer stored byte offsets
  from day one, so *Reveal in Editor* is `positionAt(start/end)` and the
  reverse command (*Show Node at Cursor*) is a deepest-containing-node
  scan over the same spans. Gzipped files are the one exception — there
  is no meaningful text position inside a `.gz`, so reveal declines with
  a message instead of opening binary.
- **Copy + inspector.** Cards have a right-click menu: JSONPath
  (`steps[122].view`, built from the index parent chain), value, pretty
  subtree JSON — all from exact source slices, never a re-serialization
  of a parsed graph. String rows whose full text exceeds the row preview
  open a side sheet with the complete string, find-highlighting and copy.
- **Persistence.** Per-file view state (expansion, chunks, order, focus,
  bookmarks, camera, selection) is stored in `workspaceState` keyed by
  uri, guarded by the file's size: if the size changed while the panel
  was closed, saved node ids may not line up, so the file starts fresh.
  Bookmarks are `{id, label}` pairs; back/forward walks a selection
  history in the webview.
- **Budgeted expansion.** *Expand to depth* and *Expand subtree* share a
  3,000-card budget, enforced by a pure card counter over the index
  (`countDisplayCards`): bulk expansion backs off level by level instead
  of ever blowing up the canvas, and the status bar says when it stopped.
- **Focus/isolate** re-roots the display tree at one node (the model
  already took a root id); a chip in the toolbar shows the focus path
  and exits. Revealing a node outside the focus clears it.
- **File watching** is deliberately *not* live tailing: a change on disk
  raises a banner, and Reload re-indexes while keeping every expanded id
  that still exists.
- **Small polish, same rules:** center-on-expand anchors the clicked
  card's screen position across the re-layout; a minimap + zoom controls
  mirror the main camera; PNG export snapshots the viewport; epoch
  numbers under time/date/ts keys get a muted date hint (key-pattern
  only — no value guessing); heatmap cells tooltip `name[r][c] = v` and
  a legend lists the values present with counts (purely numeric);
  arrays of objects get a generic shape check — children whose key-set
  deviates from the modal key-set are badged, and ragged
  arrays-of-arrays warn on the array card; JSONL files surface their
  malformed-line count and a go-to-line box (line roots are keyed by
  line number, so navigation is exact, blank lines included).
- **Settings** (`jsonFlowViewer.chunkSize` / `rowCap` / `defaultOrder`)
  feed the view state at session start; the model keeps its constants as
  defaults so tests and the bench run without a VS Code host.

## v0.3 phase 2 — profile, walk, filter, compare

Same data-agnostic rule as phase 1: these features are computed from
whatever an array's items happen to contain. Nothing knows a key name.

- **Array profile** (`src/profile.ts`). Selecting an array with ≥ 3
  children profiles it host-side: item count, type mix, and — when the
  items are mostly objects — a per-key table (presence %, plus min/max/
  avg/sum for numeric keys, top-5 values for string keys, true/false
  counts for booleans). Statistics sample at most the first 2,000
  children and say so when they do; the item count is always exact.
- **Predicate filter.** One active filter, on one array: field (or the
  item itself), operator, value. It is evaluated from the index — child
  links and value previews, never a subtree `JSON.parse` — with numeric
  comparison when both sides parse as numbers. The display model applies
  it inside the target array only (rows and child cards; chunking then
  pages the filtered set), and shape warnings deliberately ignore it:
  they describe the full set. A filtered array also stops rendering as a
  heatmap, since the heatmap summarises the full set too. Known limit:
  string matching sees the 80-character index preview, so `contains`
  cannot find text deeper inside a long string.
- **Walk mode** steps a selection through an array's card-children in
  display order (the filtered set, when a filter is active), reusing the
  phase-1 reveal machinery so chunks and ancestors follow the cursor.
  Play is a webview timer at 1x/2x/4x (1000/500/250 ms); the ordinal math
  is a pure, clamped, non-wrapping helper. The host caps the handed-out
  child list at 5,000 ids and flags the cap.
- **Compare** (`src/diff.ts`) is a *summary* diff, not a synced dual
  view: two indexes walked in parallel by path — object children by key,
  array children by index. A one-sided subtree is reported once at its
  root, a type change stops the descent at that node, and numbers compare
  numerically (1 and 1.0 are equal). Counts are exact; the entry list
  caps at 500. Clicking an entry reveals that path in file A's flowchart.
- **Stress numbers** live in `STRESS.md`, produced by
  `scripts/stress.js`: four generic shapes escalated to 10M nodes, each
  run isolated in a child process so an OOM ends only that run. The
  tested envelope is a shared-VM floor, not a desktop ceiling — the whole
  document is held in memory (source text + flat index arrays), so the
  practical limit scales with RAM.

## Web port (Phase W1) — the renderer, unmodified, in a browser tab

The web app (`web/`) is a monorepo sibling of the extension, not a fork:
`web/index.html` reproduces the webview document (same element ids, same
stylesheet, with the `--vscode-*` variables given concrete Dark+/Light+
values that follow `prefers-color-scheme`), and `media/main.js` is copied
into `web/dist/` verbatim at build time by `scripts/build-web.js`.

The seam is `web/vscode-shim.js`, loaded before the renderer: it defines
`window.acquireVsCodeApi()` over a tiny in-page bus. Renderer
`postMessage` calls land in the host (messages posted before the host
module registers — the renderer posts `ready` on load — are buffered);
host posts are dispatched as `MessageEvent('message')`, exactly what a
real webview delivers. `setState`/`getState` are API-parity no-ops; the
host owns persistence, as in the extension.

`web/session.ts` is the extension's `FlowSession` with each VS Code
dependency swapped for an injected effect (post, clipboard, storage,
PNG download, reload), which keeps it DOM-free and unit-tested under
Node (`web/test/`, run by `npm run test:web`). `web/host.ts` is the thin
DOM layer: page chrome, drag & drop, the file picker, the sample
generator (`web/sample.ts`), `localStorage` persistence keyed by
file name + size, and the theme-class mirror.

Build shape: `web/tsconfig.json` compiles the web sources plus the
shared `src/` core to ES modules with `rootDir` at the repo root; the
build script then rewrites the extensionless relative specifiers the
shared sources use (fine for the CommonJS extension build) into the
explicit `.js` form browsers require. No bundler, no new dependencies.

Deliberate web differences: Reveal in Editor answers with a note (there
is no editor), the file-changed banner never fires (a picked `File` has
no watcher; Reload re-reads it), the compare and reveal-from-editor
commands do not exist, and oversized documents fail with a clear
`FileLoadError` from `web/fileload.ts` instead of taking the tab down.
