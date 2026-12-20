# JSON Flow Viewer

A fast, scalable JSON / JSONL flowchart viewer for VS Code — built for million-node log files.

Most JSON graph viewers stop at 1,000–3,000 nodes (hard caps) or fall over around 10,000 drawn elements (SVG/DOM). This project takes a different route:

- **Index, don't parse** — one streaming pass records byte offsets into typed arrays; the full object graph is never built
- **Tidy-tree layout, O(n)** — JSON is a tree, so no dagre/ELK/force layout bottleneck
- **Collapse by default + viewport culling** — only the expanded, on-screen region is ever drawn

See [RESEARCH.md](RESEARCH.md) for the full competitive and technical research behind the design.

Status: research phase. Architecture decision pending.
