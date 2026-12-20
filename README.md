# JSON Flow Viewer

A fast, scalable JSON / JSONL flowchart viewer for VS Code — built for million-node log files.

Most JSON graph viewers stop at 1,000–3,000 nodes (hard caps) or fall over around 10,000 drawn elements (SVG/DOM). This project takes a different route:

- **Index, don't parse** — one streaming pass records byte offsets into typed arrays; the full object graph is never built
- **Tidy-tree layout, O(n)** — JSON is a tree, so no dagre/ELK/force layout bottleneck
- **Collapse by default + viewport culling** — only the expanded, on-screen region is ever drawn

See [RESEARCH.md](RESEARCH.md) for the full competitive and technical research behind the design.

Status: **v1 scaffold built** (architecture A — Canvas 2D + tidy tree, WebGL-ready interfaces). Working end-to-end: streaming indexer → host-side layout → Canvas webview with pan/zoom, collapse/expand on click, viewport + label culling.

## Run it

```sh
npm install
npm run compile   # tsc -> out/
npm test          # compile + node --test (indexer & layout tests)
```

Then open this folder in VS Code and press **F5** (Extension Development Host). In the dev host, open any `.json` / `.jsonl` file and run **JSON Flow: Open as Flowchart** from the Explorer right-click menu or the editor title bar. Click a container node to expand/collapse it; drag to pan, scroll to zoom.

## Layout of the code

- `src/indexer.ts` — index-don't-parse scanner: flat parallel-array node store with source offsets; `buildJsonlIndex` adds per-line subtrees under a synthetic root, bad lines become error leaves
- `src/layout.ts` — O(visible) tidy-tree layout over the expanded set only
- `src/extension.ts` — host owns all state; webview receives only the laid-out visible graph
- `media/main.js` — dumb Canvas 2D renderer (elbow connectors, type accents, `+N descendants` badges)
