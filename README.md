# JSON Flow Viewer

A fast, scalable JSON / JSONL flowchart viewer for VS Code — built for million-node log files.

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/nishad10.json-flow-viewer)](https://marketplace.visualstudio.com/items?itemName=nishad10.json-flow-viewer)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/nishad10.json-flow-viewer)](https://marketplace.visualstudio.com/items?itemName=nishad10.json-flow-viewer)
[![npm core](https://img.shields.io/npm/v/@nishad10/json-flow-viewer-core)](https://www.npmjs.com/package/@nishad10/json-flow-viewer-core)
[![npm downloads](https://img.shields.io/npm/dm/@nishad10/json-flow-viewer-core)](https://www.npmjs.com/package/@nishad10/json-flow-viewer-core)
[![CI](https://github.com/nishad10/json-flow-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/nishad10/json-flow-viewer/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nishad10/json-flow-viewer)](https://github.com/nishad10/json-flow-viewer/releases)
[![License](https://img.shields.io/github/license/nishad10/json-flow-viewer)](LICENSE)

**[▶ Live demo](https://nishad10.github.io/json-flow-viewer/)** · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=nishad10.json-flow-viewer) · [Open VSX](https://open-vsx.org/extension/nishad10/json-flow-viewer) · [npm core package](https://www.npmjs.com/package/@nishad10/json-flow-viewer-core) · [Releases](https://github.com/nishad10/json-flow-viewer/releases)

Most JSON graph viewers stop at 1,000–3,000 nodes (hard caps) or fall over around 10,000 drawn elements (SVG/DOM). This project takes a different route:

- **Index, don't parse** — one streaming pass records byte offsets into typed arrays; the full object graph is never built
- **Aggregated cards** — one card per container, primitives as rows inside it (the JSON Crack card model), so a 6-key object is 1 card, not 7
- **Collapse + chunking, not refusal** — big arrays open 50 cards at a time behind a pager; numeric grids render as heatmaps instead of hundreds of number nodes
- **Canvas 2D + viewport culling** — only the expanded, on-screen region is ever drawn

See [RESEARCH.md](RESEARCH.md) for the competitive/technical research and [DESIGN.md](DESIGN.md) for the design decisions.

## Features

- Flowchart view for `.json`, `.jsonl`, and gzipped `.json.gz` / `.jsonl.gz` files — editor title button, Explorer / editor-tab / in-editor right-click, or the Command Palette
- Search across keys and values with match counts, next/previous jump (reveals and centers the match), and search-within-subtree scoping
- Reveal any card's exact location in the text editor — and the reverse: *Show Node at Cursor in Flowchart*
- Right-click a card: copy JSONPath / value / subtree JSON, bookmark, focus subtree, expand subtree
- Long-string inspector: full text of truncated strings in a side sheet with find + copy
- Per-file memory: expansion state, bookmarks, camera and selection are restored when you reopen a file; a banner offers reload when the file changes on disk
- Navigation QoL: breadcrumb path bar, back/forward history, full keyboard navigation, minimap, zoom controls, fit-to-view, PNG export of the current view
- Reading aids: timestamp hints for epoch values under time-ish keys, heatmap cell tooltips + value legend, shape warnings for objects that deviate from an array's modal key-set, malformed-line count + go-to-line for JSONL
- Budgeted bulk expansion (expand to depth / expand subtree stop at a 3,000-card budget instead of melting the canvas)
- Settings: `jsonFlowViewer.chunkSize`, `jsonFlowViewer.rowCap`, `jsonFlowViewer.defaultOrder`
- Array profile: select any array to see item count, type mix, per-key presence and stats (min/max/avg/sum for numbers, top values for strings, true/false counts) — sampled from the first 2,000 items when huge
- Predicate filter: narrow an array to items matching `field op value` (`=`, `≠`, `>`, `<`, `≥`, `≤`, `contains`, `exists`, `missing`), evaluated from the index — no full re-parse
- Walk mode: step or auto-play through an array's items at 1x/2x/4x, each item revealed and centered in turn
- Compare: **JSON Flow: Compare with Another File…** produces a summary diff by path (only-in-A, only-in-B, changed values, type changes) with click-to-reveal in the first file

Everything is data-agnostic — no feature assumes anything about your JSON's shape or key names.

## Screenshots

### In VS Code

![The flowchart panel inside VS Code](docs/images/vscode-flowchart.png)
*The flowchart inside VS Code: a 19,857-node episode file shown as 54 cards — the root card, the `steps [245]` array chunk card, and step cards with their fields as rows.*

Open any `.json` / `.jsonl` file three ways:

![Explorer right-click menu with JSON Flow: Open as Flowchart](docs/images/vscode-right-click.png)
*Right-click a file in the Explorer and choose **JSON Flow: Open as Flowchart**.*

![Command Palette showing the three JSON Flow commands](docs/images/vscode-command-palette.png)
*Or open the Command Palette, type `json flow`, and pick a command.*

![Editor title bar with the two JSON Flow buttons](docs/images/vscode-editor-title.png)
*Or use the JSON Flow buttons in the editor title bar — Compare with Another File, and Show Node at Cursor in Flowchart.*

### Web version

Taken from the [web version](https://nishad10.github.io/json-flow-viewer/) running its built-in sample file — the extension looks and behaves the same.

![The sample document as a flowchart of cards](docs/images/overview.png)
*The whole document as cards: containers aggregate their primitives as rows, and the 16×24 numeric `grid` renders as a heatmap instead of 384 separate number nodes.*

![An expanded array chunk next to the grid heatmap](docs/images/expanded-heatmap.png)
*`records` expanded one 50-card chunk at a time behind a pager ("+190 more"), with the `grid` heatmap and its value-count legend below.*

![Search jumping to a match](docs/images/search.png)
*Searching for `record-042`: one match, revealed and centered, with its `tags` and `metrics` cards opened beside it.*

## Performance & limits

Stress-tested with `scripts/stress.js` (full tables in [STRESS.md](STRESS.md)) on a shared VM (7.8 GB RAM, 4 visible cores, Node 24):

- **Wide JSON** (objects with numeric grids): **10M nodes / 32 MB** indexed and opened; peak RSS ~1.75 GB
- **JSONL** (small records): **5M nodes / 53 MB** (1M lines); peak RSS ~1.25 GB — 10M nodes ran into V8's ~2 GB heap limit
- **Flat arrays** and other shapes: 5M nodes; the initial view of a giant flat array is its most expensive step
- Indexing is the slow part on a throttled shared CPU (1M nodes ≈ 4 s there; the 200k-node bench file indexes in ~0.2 s). Model + layout of the initial view stays under ~0.5 s even at 10M nodes — collapse and chunking keep the drawn region small

The whole file is held in memory (source text + flat index arrays), so your ceiling scales with RAM; beyond the tested range is unverified. Hard cap: a single file can't exceed V8's ~1B-character string limit in this version; a disk-backed index is on the roadmap.

## Run it

```sh
npm install
npm run compile   # tsc -> out/
npm test          # compile + node --test (indexer, model, layout, QoL suites)
npm run bench     # synthetic 200k-node file: index + model/layout timings
```

Then open this folder in VS Code and press **F5** (Extension Development Host). In the dev host, open any `.json` / `.jsonl` file and run **JSON Flow: Open as Flowchart** from the Explorer right-click menu or the editor title bar. Click a container card to expand/collapse it; drag to pan, scroll to zoom, `/` to search.

## Web version

**Try it live: [nishad10.github.io/json-flow-viewer](https://nishad10.github.io/json-flow-viewer/)** — the same viewer as a standalone web page. Drag a `.json` / `.jsonl` / `.json.gz` / `.jsonl.gz` file onto the page (or use the built-in sample) and explore it in your browser. **Your file never leaves your machine**: everything runs locally in the tab, with no uploads and no external resources. It reuses the extension's renderer (`media/main.js`) and core (`src/`) unmodified, behind a tiny `acquireVsCodeApi` shim and an in-page host (`web/`).

```sh
npm run build:web   # tsc + asset copy -> web/dist/ (self-contained static site)
npx serve web/dist  # or any static server, e.g. python3 -m http.server -d web/dist
```

<!-- docs/ is generated: it is the GitHub Pages source for the live demo above.
     Regenerate with `npm run build:web`, then copy the contents of web/dist/
     into docs/ (docs/images/ holds the screenshots and is not generated). -->

Differences from the extension: no text editor to reveal into, no file watcher (Reload re-reads the picked file), state persists in `localStorage`, PNG export downloads instead of using a save dialog, and the whole document lives in tab memory — the ~512M-character guard in `web/fileload.ts` turns oversized files into a clear error rather than a crashed tab.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and the PR flow. The short version:

- `npm run check` — lint + format check + typecheck + unit tests (the same gate CI runs on Linux/Windows/macOS × Node 20/22, plus an e2e smoke job)
- `npm run test:e2e` — headless VS Code smoke test (activation + open a flowchart panel)
- Releases are tag-driven (`vX.Y.Z`): the release workflow packages the VSIX, creates a GitHub Release from the CHANGELOG notes, and publishes to the VS Code Marketplace and Open VSX. The stress suite runs manually via its own workflow.

## Layout of the code

- `src/indexer.ts` — index-don't-parse scanner: flat parallel-array node store with source offsets; `buildJsonlIndex` adds per-line subtrees under a synthetic root, bad lines become error leaves
- `src/model.ts` — display model: aggregated cards/rows, ordering, chunking, heatmap detection, shape warnings, reveal + path helpers
- `src/layout.ts` — O(visible) variable-size block layout over the display tree
- `src/search.ts` — host-side search, offset→node lookup, JSONL line mapping (pure, tested)
- `src/profile.ts` — array profiles, predicate evaluation, walk ordinal helpers (pure, tested)
- `src/diff.ts` — path-wise structural diff of two indexes (pure, tested)
- `src/state.ts` — persisted view-state shape + card-budget expansion logic (pure, tested)
- `src/extension.ts` — host owns all state: sessions per file, file watching, editor bridge, clipboard, settings
- `media/main.js` — Canvas 2D renderer + interaction layer (search UI, context menu, inspector, minimap, keyboard)
