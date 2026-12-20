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
