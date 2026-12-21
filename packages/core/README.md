# @nishad10/json-flow-viewer-core

[![npm](https://img.shields.io/npm/v/@nishad10/json-flow-viewer-core)](https://www.npmjs.com/package/@nishad10/json-flow-viewer-core)
[![npm downloads](https://img.shields.io/npm/dm/@nishad10/json-flow-viewer-core)](https://www.npmjs.com/package/@nishad10/json-flow-viewer-core)
[![CI](https://github.com/nishad10/json-flow-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/nishad10/json-flow-viewer/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/nishad10/json-flow-viewer)](https://github.com/nishad10/json-flow-viewer/blob/main/LICENSE)

The pure engine behind [JSON Flow Viewer](https://github.com/nishad10/json-flow-viewer)
(the VS Code extension and web viewer) as a standalone npm package: no VS Code
and no DOM dependencies, just TypeScript compiled to ES modules.

Instead of `JSON.parse`, the indexer makes one streaming pass over the source
text and records every node's byte offset, type, depth and child links into
flat parallel arrays. Values are materialized lazily from the source text only
when something actually looks at them, so files with millions of nodes stay
navigable: layout and rendering only ever touch the expanded region.

## Install

```sh
npm install @nishad10/json-flow-viewer-core
```

## Usage

```ts
import {
  buildJsonIndex,
  buildDisplayTree,
  createViewState,
  initialExpanded,
  layoutDisplayTree,
} from '@nishad10/json-flow-viewer-core';

const text = '{"name":"run-1","steps":[{"reward":0},{"reward":1.5}],"done":true}';

// Index-don't-parse: one pass over the text; nothing is materialized yet.
const index = buildJsonIndex(text);
console.log(index.count); // 8 nodes

// Build the display model for the initial expansion and lay it out.
const state = createViewState();
state.expanded = initialExpanded(index, 0, state.chunkSize);
const layout = layoutDisplayTree(buildDisplayTree(index, state));
console.log(layout.nodes.length, layout.edges.length, layout.width, layout.height);
```

JSONL gets the same treatment with `buildJsonlIndex(text)` — one subtree per
line under a synthetic root, with malformed lines kept as error leaves.

## What's in the package

- **indexer** — `buildJsonIndex` / `buildJsonlIndex` and the `JsonIndex` flat-array index.
- **model** — the display model: cards, rows, heatmap detection, chunking, JSONPath, shape info.
- **layout** — tidy-tree layout over the visible display tree.
- **search** — key/value search over the index, offset → node lookup, JSONL line → root lookup.
- **profile** — array profiles (key presence, numeric stats) and predicate filtering.
- **diff** — structural diff between two indexes (summary counts + first differences).
- **state** — view-state persistence plus budgeted expand-to-depth / expand-subtree helpers.

## How this package is built

The canonical sources live in the repository's `src/` directory and are shared
with the extension. `npm run build:core` (repo root) copies the pure modules
into `packages/core/src/` — a **generated** directory, gitignored, never edit
the copies — writes the `index.ts` barrel, and compiles everything to
`packages/core/dist/` with declarations.

## License

MIT © 2026 Nishad Aherrao
