# JSON Flow Viewer for VS Code — Research Report
Date: 2026-12-20. Status: research phase only, no extension code built yet.
Rule used throughout: numbers from primary sources (Marketplace listings, repos, official docs) are marked verified; vendor claims and single-source benchmarks are marked as such; anything else is marked unverified.

## 1. The problem, in his actual data (inspected live on CT 703 agentlab, read-only)

- Typical LLM episode JSON: 127 KB, 245 steps, ~22,000 nodes counting keys+values — a *small* file already exceeds the pain point he hit.
- Teacher episode (seed-1095): 1.2 MB, 2,953 steps. Each step = a 7x9 `view` grid (63 numbers) + status + action + reward + model_output. Roughly 200k+ nodes in one file.
- T2 harvest JSONL: `main-t1.0.jsonl.gz` = 20 MB gzipped, 129,097 lines; each step line carries a full prompt string. Parsed as one tree: millions of nodes.
- Shape insight: the worst case is not deep, it's *wide and repetitive* — thousands of near-identical step objects. Collapse-by-default and streaming matter more than raw drawing speed. JSONL is an advantage: it can be indexed line-by-line instead of parsed whole.

## 2. The "~10K node limit" — verdict: UNVERIFIED

No primary README, docs page, changelog, or issue states a 10,000-node limit for any JSON graph extension. Documented hard caps are much lower:

- JSON Crack (web): `NEXT_PUBLIC_NODE_LIMIT` = 1,200 current default (raised 600 -> 800 in PR #490, then to 1,200). Its React component defaults `maxRenderableNodes` 1,500 and *recommends 300–500 nodes for smooth interaction*.
- Syncfusion JSON Visualizer: primary docs verbatim — files with more than 3,000 nodes "cannot be rendered".
- JSON Graph Explorer (VS Code): `maxNodes` default 1,000, file guidance up to 10 MB; claims WebGL (README claim only, not verified in source).
- A 10,000–15,000 figure for JSON Crack appears only in a secondary article (Starlog), contradicted by the repo history above.

Most likely identities for "the flowchart viewer he found": JSON Crack VS Code (802K installs, biggest graph viewer), or JSON Flow Visualizer — the only Marketplace listing that literally calls itself a "visual flowchart" (Dagre layout, no limit stated).

## 3. Competition — how they're built, where they fall over

### Graph / flowchart viewers (VS Code)
| Tool | Installs | Rendering | Layout | Scale control |
|---|---|---|---|---|
| JSON Crack | 802K | Reaflow = SVG + foreignObject | ELK (elkjs) | Hard node cap (see above); branch collapse; no virtualization documented |
| JSON Flow (Manuel Gil) | 78.6K | React Flow = DOM/SVG | entitree-flex <=2,000 nodes, O(N) linear layout above that, in a Web Worker | Its own README: "Not intended for very large datasets. DOM/SVG-based rendering limits scalability" — no artificial limit, physics does it |
| Syncfusion JSON Visualizer | — | Syncfusion Diagram (SVG) | — | Hard refuse >3,000 nodes |
| JSON Graph Explorer | — | Claims WebGL (unverified) | D3-inspired | maxNodes default 1,000 |
| JSON Flow Visualizer | small | undisclosed | Dagre | No limit stated (v0.0.1) |
| JSON Visualiser Pro / JSON Tree Visualizer Pro | small | React Flow-style / Canvas mind-map | — | No limit stated |

Pattern: **every graph tool is DOM/SVG except two unverified/small claims, layout is dagre/ELK/entitree, and scale control is collapse + a hard cap — never viewport virtualization.** That gap is the opening for this project.

### Tree viewers (what he settled on)
- Json Editor (384K): jsoneditor DOM tree in a webview; its own listing notes editing files >1 MB can lose edits.
- JSON Viewer by Mr.Che (284K): tree preview, later versions on JSONEditor.
- JSON Tree View (66.2K): native VS Code TreeView.
- Newer scale-focused *tree* viewers exist — Prism JSON (vendor claim: virtual-scroll tree, 100k nodes at 60fps; graph view is SVG capped at 3 levels), Fast JSON & JSONL Viewer (lazy chunks of 200), JSON Scope (vendor claim: ~240k nodes / 20 MB in under a second; "Expand all stops after 1,000,000 rows"). Vendor claims, not independently verified. Lesson: virtualized *trees* have been pushed far; virtualized *graphs/flowcharts* have not. That's the unoccupied niche.

### Web
- JSON Crack web = same Reaflow/ELK stack, same cap.
- JSON Editor Online claims documents up to 512 MB — tree mode, DOM-based, no graph.

## 4. Rendering at a million nodes — what the sources say

- Controlled comparison (Horak et al., same tree viz built 3 ways): SVG and Canvas both degrade starting around 10,000 graphical elements; WebGL *without text* ran 400,000 nodes (~8M elements) at ~50 FPS. Text is what kills WebGL.
- Sigma.js (WebGL): own docs claim smooth performance with hundreds of thousands of nodes/edges; GPU picking via a hidden ID framebuffer = O(1) hit-testing.
- deck.gl: 60 FPS pan/zoom up to ~1M items with instanced typed arrays; 10–20 FPS approaching 10M; Chrome's ~1 GB per-allocation cap crashes layers somewhere between 10M–100M items.
- cosmos.gl: claims >1M points/links via GPU force simulation in shaders — the only 1M force-layout story, and force layout is not needed here (see §5).
- Cytoscape.js (Canvas 2D): ~3,200 nodes / 68,000 styled edges = ~3 FPS Canvas vs 10 FPS in its WebGL preview. Edge styling dominates cost, not node count.

Working thresholds (unverified estimates, hardware/style dependent): SVG/DOM comfortable to ~1–5k elements, pain by 10k. Canvas 2D fine to ~10k simple shapes per redraw, more with culling + cached-bitmap panning. WebGL instancing: 100k–1M simple points/edges realistic *if* data is already in GPU buffers as typed arrays.

## 5. Layout is the bottleneck — and JSON gives us a cheat

- Dagre / ELK layered (Sugiyama): superlinear. One benchmark: at 1,000 items ELK ~1.8 s, dagre ~5.9 s; at 3,000 items ELK ~8.4 s, dagre didn't finish in 60 s (single-source, indicative).
- Graphviz: a production wrapper budgets dot at 1,500 nodes because "at 10,000 nodes dot runs for more than five minutes"; a forum case has dot still running after 5 hours on 37,569 nodes.
- Force-directed: naive O(n^2) per iteration — dead at 1M on CPU, no exceptions.
- **The cheat: JSON is a tree, not a general graph.** A flowchart view of JSON does not need Sugiyama or force layout at all. Tidy-tree layout (Reingold–Tilford, Buchheim linear-time version in d3-hierarchy; d3-flextree for variable-size nodes) is O(n), simple, and deterministic. Combined with collapse: lay out only the *visible* collapsed graph, cache each subtree's layout + bounding box once, splice on expand. Never lay out the whole file.

## 6. Parsing and the VS Code webview

- `JSON.parse` is all-or-nothing and hits a hard wall: V8 max string ~512 MiB — a 1 GB file cannot even be read into a string. Peak memory ~3–5.6x file size (single-laptop benchmark, indicative). Rule of thumb from the same source: JSON.parse fine to ~200 MB, streaming mandatory beyond.
- Streaming parsers: `stream-json` (Node, mature), `@streamparser/json` (browser/worker-safe, path selection), clarinet (SAX). Oboe.js is unmaintained — avoid.
- **Index-don't-parse** (the design that fits this project): one streaming pass in the extension host records per node its byte offset, length, type, depth, child count into typed arrays. The full object graph is never built. Nodes are materialised only when expanded. For JSONL: per-line offsets, even simpler, with per-line error isolation.
- Webview specifics: all host<->webview traffic is `postMessage`. A real instrumented bug report: a ~35 MB postMessage payload cost ~1 second total per interaction. Never send the parsed tree across. Send ArrayBuffers (transferred efficiently since VS Code 1.57) and small delta messages on expand/collapse/search. `retainContextWhenHidden: true` has high memory overhead per official docs — persist camera/expansion state via getState/setState and rebuild instead. Parse + index in the extension host (or its worker), not in the webview.

## 7. What "millions of nodes" can honestly mean

Millions *in the file, indexed and navigable* — yes. Millions *drawn at once* — no tool does that usefully, and a screen only has ~2–4M pixels. Every system that credibly claims 1M does the same four things: GPU/typed-array rendering with no per-node objects in the render loop, precomputed or O(n) layout, aggregation/collapse + viewport culling so most nodes are never drawn, and streamed/binary data transfer. Our version of that recipe is easier than the general graph case because of the tree cheat in §5 and the repetitive shape in §1.

## 8. Architecture shortlist

### A. Canvas 2D + tidy tree + collapse/culling (recommended v1, WebGL-ready)
- Data: streaming indexer in extension host -> typed arrays (parent, depth, offset, child count, label ref).
- Layout: incremental tidy-tree over the visible collapsed graph, in a worker, subtree layouts cached.
- Render: Canvas 2D, viewport culling via the layout's spatial order, label culling when zoomed out, cached-bitmap pan. Visible nodes are capped by design (collapse) to the ~10k Canvas can do at 60fps.
- Pros: text is free on Canvas (WebGL text needs an SDF atlas — Sigma's hardest part), ships fast, one renderer. Cons: ceiling if a user expands >~50k visible nodes; mitigated by the B upgrade path.
- The interfaces (index / layout / render) are kept separate so the renderer can be swapped without touching the rest.

### B. WebGL first (Sigma-style custom instanced renderer, or PixiJS)
- Same data + layout layers as A; renderer draws instanced quads, GPU picking.
- Pros: visible-node ceiling 10–100x higher. Cons: text/labels become a project of their own, hit-testing and styling are more code, longer to a usable v1. Only worth it if benchmarks of A on his real files miss — and his files' bottleneck is total nodes (solved by collapse/indexing), not visible nodes.

### C. Dual mode: SVG pretty view for small files + Canvas for large
- Pros: small files look as polished as JSON Crack. Cons: two renderers, two layout paths, double the maintenance — against his "build it, publish, move on" brief for a side project.

### D. Virtualized tree first, flowchart later
- Proven territory (Prism / JSON Scope already claim it), but it's the view he explicitly said he didn't want to settle for. Rejected as the main direction; a tree fallback for search results may still be useful inside A.

## Recommendation
Build **A**, designed so B is a renderer swap, not a rewrite. Be honest in the README/marketing: "indexes and navigates million-node JSON/JSONL; renders the expanded region at 60fps" — not "draws a million boxes at once". First benchmark target: his 1.2 MB / ~200k-node teacher episode opens instantly and pans smoothly, and a 129k-line harvest JSONL indexes without freezing the editor.

## Sources (primary first)
- JSON Crack repo / PR #490 / node-limit commits: github.com/AykutSarac/jsoncrack.com
- Syncfusion limit: help.syncfusion.com/extension/json-visualizer-extension
- JSON Flow README + ARCHITECTURE: github.com/ManuelGil/vscode-json-flow
- Marketplace listings: JSON Crack, Json Editor, JSON Viewer (ccimage), JSON Tree View, JSON Flow Visualizer, JSON Graph Explorer, Prism JSON, JSON Scope, Fast JSON & JSONL Viewer
- Horak et al. graph performance study: imld.de (SVG/Canvas ~10k elements; WebGL 400k nodes)
- Sigma.js rendering/performance docs: sigmajs.org
- deck.gl performance guide: deck.gl/docs/developer-guide/performance
- Cytoscape.js WebGL preview benchmarks: blog.js.cytoscape.org/2025/01/13/webgl-preview
- cosmos.gl / Cosmograph: cosmograph.app/library
- d3-hierarchy (linear-time tidy tree): github.com/d3/d3-hierarchy
- V8 string limit / large-JSON benchmarks: cstsolution.com/blog/parsing-huge-json (indicative)
- VS Code webview API + postMessage cost: code.visualstudio.com/api/extension-guides/webview; Roo Code postMessage instrumentation (github issue, single source)
