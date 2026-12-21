# Changelog

All notable changes to JSON Flow Viewer are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.2] - 2026-12-20

Release pipeline — no engine changes.

- The core engine package (`@nishad10/json-flow-viewer-core`) now
  publishes to npm from the release workflow via Trusted Publishing
  (OIDC, no stored token), alongside the existing GitHub Release and
  Open VSX jobs.

## [1.0.1] - 2026-12-20

Listing polish — no engine changes.

- Extension icon (the Marketplace listing previously showed the generic
  placeholder).
- README: screenshots section — the viewer in VS Code (flowchart,
  right-click menu, Command Palette, editor title buttons) and the web
  version — plus the live web demo link.
- Repository: the web version's built site is staged in `docs/` for
  GitHub Pages.

## [1.0.0] - 2026-12-20

First public release (development versions 0.1.0-0.3.0 were pre-release
builds from the same day). Everything in the 0.3.0 development build, plus
the engineering protocol below. The repository also hosts a web version of
the viewer (`web/`) — the same engine running entirely in the browser:
drag and drop a JSON/JSONL file, nothing leaves your machine.

### Added

- Engineering protocol: ESLint + Prettier gate (`npm run check`), GitHub
  Actions CI (lint/typecheck/unit tests + VSIX package on Linux, Windows and
  macOS), a VS Code e2e smoke test, tag-driven release workflow publishing to
  GitHub Releases, the VS Code Marketplace and Open VSX, and a manual stress
  workflow.

- Search across keys and values with match counts, next/previous jump
  (reveals and centers the match), and search-within-subtree scoping.
- Reveal any card's exact location in the text editor, and the reverse:
  *Show Node at Cursor in Flowchart*.
- Card context menu: copy JSONPath / value / subtree JSON, bookmark, focus
  subtree, expand subtree.
- Long-string inspector side sheet with find + copy.
- Per-file memory: expansion state, bookmarks, camera and selection restored
  on reopen; banner offers reload when the file changes on disk.
- Navigation QoL: breadcrumb path bar, back/forward history, full keyboard
  navigation, minimap, zoom controls, PNG export of the current view.
- Reading aids: timestamp hints for epoch values, heatmap cell tooltips +
  value legend, shape warnings for objects deviating from an array's modal
  key-set, malformed-line count + go-to-line for JSONL.
- Budgeted bulk expansion (expand to depth / expand subtree, 3,000-card
  budget).
- Settings: `jsonFlowViewer.chunkSize`, `jsonFlowViewer.rowCap`,
  `jsonFlowViewer.defaultOrder`.
- Array profile: per-key presence and stats for any selected array, sampled
  from the first 2,000 items when huge.
- Predicate filter: narrow an array by `field op value`, evaluated from the
  index without a full re-parse.
- Walk mode: step or auto-play through an array's items at 1x/2x/4x.
- Compare: summary diff of two files by path (only-in-A, only-in-B, changed
  values, type changes) with click-to-reveal.
- Stress suite (`npm run stress`) with results in STRESS.md.

## [0.2.0] - 2026-12-20

### Added

- Aggregated cards: one card per container with primitives as rows inside it
  (the JSON Crack card model).
- Chunking: very wide containers open a bounded number of cards at a time
  behind a "+N more" pager.
- Heatmaps: numeric grids render as heatmaps instead of hundreds of number
  nodes.
- Themed Canvas renderer (VS Code theme-derived colors), content-measured
  card widths, hybrid bezier/elbow edges, path readout.

## [0.1.1] - 2026-12-20

### Added

- Editor title icon button for JSON/JSONL files.
- Right-click entries on the editor tab, inside the editor, and in Explorer.

### Fixed

- Fit-to-view on open now centers correctly on both axes; double-click on
  empty canvas refits.

## [0.1.0] - 2026-12-20

### Added

- Initial release: streaming indexer (byte offsets into typed arrays, no
  full object graph), tidy-tree layout over the visible set, Canvas 2D
  webview renderer with pan/zoom and viewport culling.
- Flowchart view for `.json` and `.jsonl` files via editor title, Explorer
  context menu, and the Command Palette.
- `repository` field so `vsce package` works.
