// JSON Flow Viewer — webview renderer (plain JS, no dependencies).
// Dumb renderer by design: the extension host owns the index, the expanded
// set and the layout. This file only draws the visible graph it is sent on a
// Canvas 2D surface and posts toggle requests back on click.
'use strict';

const vscode = acquireVsCodeApi();

// Must match src/layout.ts.
const NODE_W = 180;
const NODE_H = 36;

const TYPE_COLORS = {
  object: '#4ec9b0',
  array: '#dcdcaa',
  string: '#ce9178',
  number: '#b5cea8',
  bool: '#569cd6',
  null: '#9d9d9d',
  error: '#f44747',
};

const canvas = document.getElementById('canvas');
const statusEl = document.getElementById('status');
const ctx = canvas.getContext('2d');

let nodes = [];
let edges = [];
let nodeById = new Map();
let totalNodes = 0;
let fileName = '';
let graphWidth = 0;
let graphHeight = 0;
let fitPending = true;

// Camera: screen = world * zoom + (camX, camY), in CSS pixels.
let camX = 24;
let camY = 24;
let zoom = 1;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

function fitView() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!graphWidth || !graphHeight || !w || !h) {
    return;
  }
  const PAD = 40;
  zoom = Math.min(1, (w - PAD * 2) / graphWidth, (h - PAD * 2) / graphHeight);
  zoom = Math.max(zoom, 0.02);
  camX = (w - graphWidth * zoom) / 2;
  camY = (h - graphHeight * zoom) / 2;
}

function updateStatus() {
  statusEl.textContent =
    `${fileName} — ${totalNodes.toLocaleString()} nodes in file · ` +
    `${nodes.length.toLocaleString()} visible · ${Math.round(zoom * 100)}%`;
}

function roundRectPath(c, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + w - rr, y);
  c.arcTo(x + w, y, x + w, y + rr, rr);
  c.lineTo(x + w, y + h - rr);
  c.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  c.lineTo(x + rr, y + h);
  c.arcTo(x, y + h, x, y + h - rr, rr);
  c.lineTo(x, y + rr);
  c.arcTo(x, y, x + rr, y, rr);
  c.closePath();
}

function truncateToWidth(text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) {
    return text;
  }
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo) + '…';
}

function draw() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);

  // Visible rect in world coordinates (for culling).
  const vx0 = -camX / zoom;
  const vy0 = -camY / zoom;
  const vx1 = vx0 + w / zoom;
  const vy1 = vy0 + h / zoom;

  ctx.save();
  ctx.translate(camX, camY);
  ctx.scale(zoom, zoom);

  // Edges: orthogonal (elbow) connectors, culled by edge bounding box.
  ctx.strokeStyle = 'rgba(150, 150, 150, 0.55)';
  ctx.lineWidth = 1.4 / zoom;
  ctx.beginPath();
  for (const e of edges) {
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    if (!a || !b) {
      continue;
    }
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const x2 = b.x;
    const y2 = b.y + NODE_H / 2;
    if (x2 < vx0 || x1 > vx1 || Math.max(y1, y2) < vy0 || Math.min(y1, y2) > vy1) {
      continue;
    }
    const midX = (x1 + x2) / 2;
    ctx.moveTo(x1, y1);
    ctx.lineTo(midX, y1);
    ctx.lineTo(midX, y2);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();

  const showLabels = zoom >= 0.35; // label culling when zoomed far out
  ctx.font = '12px sans-serif';
  ctx.textBaseline = 'middle';

  for (const n of nodes) {
    // Viewport culling: skip anything outside the visible rect.
    if (n.x + NODE_W < vx0 || n.x > vx1 || n.y + NODE_H < vy0 || n.y > vy1) {
      continue;
    }
    const accent = TYPE_COLORS[n.type] || '#9d9d9d';

    roundRectPath(ctx, n.x, n.y, NODE_W, NODE_H, 6);
    ctx.fillStyle = '#252526';
    ctx.fill();
    ctx.strokeStyle = '#4a4a4a';
    ctx.lineWidth = 1 / zoom;
    ctx.stroke();

    // Type accent bar.
    ctx.fillStyle = accent;
    ctx.fillRect(n.x + 1, n.y + 5, 4, NODE_H - 10);

    if (showLabels) {
      const collapsed = n.hasChildren && !n.expanded;
      const badge = collapsed ? `+${n.descendantCount.toLocaleString()}` : '';
      const badgeW = badge ? ctx.measureText(badge).width + 10 : 0;
      const label = truncateToWidth(n.label, NODE_W - 18 - badgeW);
      ctx.fillStyle = '#d4d4d4';
      ctx.fillText(label, n.x + 11, n.y + NODE_H / 2 + 0.5);

      if (badge) {
        ctx.fillStyle = accent;
        ctx.fillText(badge, n.x + NODE_W - badgeW + 2, n.y + NODE_H / 2 + 0.5);
      } else if (n.hasChildren) {
        ctx.fillStyle = '#9d9d9d';
        ctx.fillText('−', n.x + NODE_W - 14, n.y + NODE_H / 2 + 0.5);
      }
    }
  }

  ctx.restore();
  updateStatus();
}

// ---- Camera interaction -------------------------------------------------

let dragging = false;
let dragStartX = 0;
let dragStartY = 0;
let dragCamX = 0;
let dragCamY = 0;
let dragMoved = 0;

canvas.addEventListener('mousedown', (ev) => {
  dragging = true;
  dragMoved = 0;
  dragStartX = ev.clientX;
  dragStartY = ev.clientY;
  dragCamX = camX;
  dragCamY = camY;
  canvas.classList.add('dragging');
});

window.addEventListener('mousemove', (ev) => {
  if (!dragging) {
    return;
  }
  const dx = ev.clientX - dragStartX;
  const dy = ev.clientY - dragStartY;
  dragMoved = Math.max(dragMoved, Math.abs(dx) + Math.abs(dy));
  camX = dragCamX + dx;
  camY = dragCamY + dy;
  draw();
});

window.addEventListener('mouseup', (ev) => {
  if (!dragging) {
    return;
  }
  dragging = false;
  canvas.classList.remove('dragging');
  if (dragMoved < 4) {
    // A click, not a drag: hit-test topmost (last drawn) node.
    const rect = canvas.getBoundingClientRect();
    const wx = (ev.clientX - rect.left - camX) / zoom;
    const wy = (ev.clientY - rect.top - camY) / zoom;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (wx >= n.x && wx <= n.x + NODE_W && wy >= n.y && wy <= n.y + NODE_H) {
        if (n.hasChildren) {
          vscode.postMessage({ type: 'toggle', id: n.id });
        }
        break;
      }
    }
  }
});

canvas.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mx = ev.clientX - rect.left;
  const my = ev.clientY - rect.top;
  const wx = (mx - camX) / zoom;
  const wy = (my - camY) / zoom;
  const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
  zoom = Math.min(3, Math.max(0.02, zoom * factor));
  camX = mx - wx * zoom;
  camY = my - wy * zoom;
  draw();
}, { passive: false });

canvas.addEventListener('dblclick', (ev) => {
  // Double-click on empty canvas space refits the whole graph — an escape
  // hatch after getting lost in a big file. On a node, the click-toggle
  // gesture owns the interaction, so do nothing.
  const rect = canvas.getBoundingClientRect();
  const wx = (ev.clientX - rect.left - camX) / zoom;
  const wy = (ev.clientY - rect.top - camY) / zoom;
  for (const n of nodes) {
    if (wx >= n.x && wx <= n.x + NODE_W && wy >= n.y && wy <= n.y + NODE_H) {
      return;
    }
  }
  fitView();
  draw();
});

// ---- Host protocol --------------------------------------------------------

window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || msg.type !== 'graph') {
    return;
  }
  nodes = msg.nodes || [];
  edges = msg.edges || [];
  nodeById = new Map(nodes.map((n) => [n.id, n]));
  totalNodes = msg.totalNodes || 0;
  fileName = msg.fileName || '';
  graphWidth = msg.width || 0;
  graphHeight = msg.height || 0;
  if (fitPending) {
    fitPending = false;
    fitView();
  }
  draw();
});

window.addEventListener('resize', resize);
resize();
vscode.postMessage({ type: 'ready' });
