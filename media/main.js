// JSON Flow Viewer — webview renderer (plain JS, no dependencies).
// Dumb renderer by design: the extension host owns the index, the view
// state, the display model and the layout. This file draws the cards it is
// sent on a Canvas 2D surface and posts interaction requests back.
'use strict';

const vscode = acquireVsCodeApi();

// Must match src/model.ts.
const HEADER_H = 36;
const ROW_H = 26;

const canvas = document.getElementById('canvas');
const statusEl = document.getElementById('status');
const tbFile = document.getElementById('tb-file');
const tbCounts = document.getElementById('tb-counts');
const btnFit = document.getElementById('btn-fit');
const btnOrder = document.getElementById('btn-order');
const ctx = canvas.getContext('2d');

let nodes = [];
let edges = [];
let nodeById = new Map();
let fanout = new Map(); // display parent id -> child card count
let totalNodes = 0;
let fileName = '';
let graphWidth = 0;
let graphHeight = 0;
let orderMode = 'source';
let fitPending = true;
let selectedId = null;

// Camera: screen = world * zoom + (camX, camY), in CSS pixels.
let camX = 24;
let camY = 24;
let zoom = 1;

// ---- Theme ---------------------------------------------------------------

let palette = null;

function refreshPalette() {
  const cs = getComputedStyle(document.body);
  const v = (name, fallback) => {
    const s = cs.getPropertyValue(name).trim();
    return s || fallback;
  };
  const light = document.body.classList.contains('vscode-light');
  const hc =
    document.body.classList.contains('vscode-high-contrast') ||
    document.body.classList.contains('vscode-high-contrast-light');
  palette = {
    light,
    hc,
    cardBg: v('--vscode-editorWidget-background', light ? '#f3f3f3' : '#252526'),
    border: v('--vscode-panel-border', light ? '#d4d4d4' : '#4a4a4a'),
    fg: v('--vscode-editor-foreground', light ? '#3b3b3b' : '#d4d4d4'),
    muted: v('--vscode-descriptionForeground', light ? '#717171' : '#9d9d9d'),
    link: v('--vscode-textLink-foreground', light ? '#006ab1' : '#3794ff'),
    focus: v('--vscode-focusBorder', '#007fd4'),
    fontUi: v('--vscode-font-family', 'sans-serif'),
    fontMono: v('--vscode-editor-font-family', 'monospace'),
    accent: {
      object: light ? '#0e7a5f' : '#4ec9b0',
      array: light ? '#8a6d00' : '#dcdcaa',
      heatmap: light ? '#0066b8' : '#569cd6',
      pager: light ? '#616161' : '#9d9d9d',
      error: '#e51400',
    },
    value: light
      ? { string: '#a31515', number: '#098658', bool: '#0451a5', null: '#767676', error: '#cd3131', object: '#0e7a5f', array: '#8a6d00' }
      : { string: '#ce9178', number: '#b5cea8', bool: '#569cd6', null: '#9d9d9d', error: '#f44747', object: '#4ec9b0', array: '#dcdcaa' },
    heatBase: light ? '14, 122, 95' : '78, 201, 176',
    heatZero: light ? '#dcdcdc' : '#3a3d41',
  };
}

function accentOf(n) {
  return palette.accent[n.type] || palette.muted;
}

function valueColor(type) {
  if (palette.hc) {
    return type === 'error' ? palette.accent.error : palette.fg;
  }
  return palette.value[type] || palette.fg;
}

// VS Code theme switches change the body class + CSS vars live.
new MutationObserver(() => {
  refreshPalette();
  draw();
}).observe(document.body, { attributes: true, attributeFilter: ['class'] });

// ---- Camera / status -------------------------------------------------------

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
  const sel = selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
  const path = sel && sel.path ? `${sel.path} — ` : '';
  statusEl.textContent =
    `${path}${fileName} · ${totalNodes.toLocaleString()} nodes in file · ` +
    `${nodes.length.toLocaleString()} cards · ${Math.round(zoom * 100)}%`;
}

// ---- Drawing helpers -------------------------------------------------------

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

function headerBandPath(c, n) {
  const r = 8;
  const hh = HEADER_H;
  c.beginPath();
  c.moveTo(n.x, n.y + r);
  c.arcTo(n.x, n.y, n.x + r, n.y, r);
  c.lineTo(n.x + n.w - r, n.y);
  c.arcTo(n.x + n.w, n.y, n.x + n.w, n.y + r, r);
  c.lineTo(n.x + n.w, n.y + hh);
  c.lineTo(n.x, n.y + hh);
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

function ancestorChain() {
  if (selectedId === null || selectedId === undefined) {
    return null;
  }
  const chain = new Set();
  let cur = nodeById.get(selectedId);
  while (cur) {
    chain.add(cur.id);
    cur = cur.parentId >= 0 ? nodeById.get(cur.parentId) : undefined;
  }
  return chain;
}

// ---- Edges -----------------------------------------------------------------

function edgeGeom(e) {
  const a = nodeById.get(e.fromId);
  const b = nodeById.get(e.toId);
  if (!a || !b) {
    return null;
  }
  const x1 = a.x + a.w;
  const y1 =
    e.fromRowIndex >= 0
      ? a.y + HEADER_H + e.fromRowIndex * ROW_H + ROW_H / 2
      : a.y + a.h - 10;
  return { x1, y1, x2: b.x, y2: b.y + b.h / 2 };
}

function traceEdge(p, smooth) {
  if (smooth) {
    const dx = Math.max(24, (p.x2 - p.x1) / 2);
    ctx.moveTo(p.x1, p.y1);
    ctx.bezierCurveTo(p.x1 + dx, p.y1, p.x2 - dx, p.y2, p.x2, p.y2);
  } else {
    const midX = (p.x1 + p.x2) / 2;
    ctx.moveTo(p.x1, p.y1);
    ctx.lineTo(midX, p.y1);
    ctx.lineTo(midX, p.y2);
    ctx.lineTo(p.x2, p.y2);
  }
}

function drawEdges(vx0, vy0, vx1, vy1) {
  const chain = ancestorChain();
  for (const highlightPass of [false, true]) {
    ctx.beginPath();
    for (const e of edges) {
      const onPath = chain !== null && chain.has(e.fromId) && chain.has(e.toId);
      if (onPath !== highlightPass) {
        continue;
      }
      const p = edgeGeom(e);
      if (!p) {
        continue;
      }
      if (p.x2 < vx0 || p.x1 > vx1 || Math.max(p.y1, p.y2) < vy0 || Math.min(p.y1, p.y2) > vy1) {
        continue;
      }
      traceEdge(p, (fanout.get(e.fromId) || 0) <= 8);
    }
    if (highlightPass) {
      ctx.strokeStyle = palette.focus;
      ctx.lineWidth = 2.2 / zoom;
      ctx.globalAlpha = 1;
    } else {
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.2 / zoom;
      ctx.globalAlpha = 0.8;
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

// ---- Cards -----------------------------------------------------------------

function drawRows(n) {
  ctx.font = `12.5px ${palette.fontMono}`;
  ctx.textBaseline = 'middle';
  const avail = n.w - 22;
  for (let i = 0; i < n.rows.length; i++) {
    const row = n.rows[i];
    const cy = n.y + HEADER_H + i * ROW_H + ROW_H / 2 + 0.5;
    const rx = n.x + 12;
    if (row.kind === 'more') {
      ctx.fillStyle = palette.link;
      ctx.fillText(truncateToWidth(row.text, avail), rx, cy);
    } else if (row.kind === 'container') {
      if (ctx.measureText(row.text).width <= avail) {
        ctx.fillStyle = palette.fg;
        ctx.fillText(row.key === null ? '' : row.key, rx, cy);
        const kw = ctx.measureText(`${row.key} `).width;
        ctx.fillStyle = palette.muted;
        ctx.fillText(row.summary || '', rx + kw, cy);
      } else {
        ctx.fillStyle = palette.fg;
        ctx.fillText(truncateToWidth(row.text, avail), rx, cy);
      }
    } else {
      // value row
      if (row.key === null || row.key === undefined) {
        ctx.fillStyle = valueColor(row.valueType);
        ctx.fillText(truncateToWidth(row.value !== undefined ? row.value : row.text, avail), rx, cy);
      } else if (ctx.measureText(row.text).width <= avail) {
        const keyText = `${row.key}: `;
        ctx.fillStyle = palette.fg;
        ctx.fillText(keyText, rx, cy);
        const kw = ctx.measureText(keyText).width;
        ctx.fillStyle = valueColor(row.valueType);
        ctx.fillText(row.value !== undefined ? row.value : '', rx + kw, cy);
      } else {
        ctx.fillStyle = palette.fg;
        ctx.fillText(truncateToWidth(row.text, avail), rx, cy);
      }
    }
  }
}

function isCategorical(values) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (!Number.isInteger(v)) {
      return false;
    }
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min >= 0 && max <= 31;
}

function drawHeat(n) {
  const heat = n.heat;
  const gx = n.x + 8;
  const gy = n.y + HEADER_H + 3;
  const gw = n.w - 16;
  const gh = n.h - HEADER_H - 9;
  const cw = gw / heat.cols;
  const ch = gh / heat.rows;
  const cat = isCategorical(heat.values);
  let min = Infinity;
  let max = -Infinity;
  for (const v of heat.values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  for (let r = 0; r < heat.rows; r++) {
    for (let c = 0; c < heat.cols; c++) {
      const v = heat.values[r * heat.cols + c];
      if (cat) {
        ctx.fillStyle =
          v === 0
            ? palette.heatZero
            : `hsl(${(v * 47) % 360}, 65%, ${palette.light ? 55 : 45}%)`;
      } else {
        const t = max > min ? (v - min) / (max - min) : 0.5;
        ctx.fillStyle = `rgba(${palette.heatBase}, ${(0.12 + 0.88 * t).toFixed(3)})`;
      }
      ctx.fillRect(
        gx + c * cw + 0.5,
        gy + r * ch + 0.5,
        Math.max(1, cw - 1),
        Math.max(1, ch - 1),
      );
    }
  }
  // Cell values only when they are actually legible.
  if (zoom >= 0.9 && cw * zoom >= 18 && ch * zoom >= 12) {
    ctx.font = `${Math.min(11, ch * 0.62)}px ${palette.fontMono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let r = 0; r < heat.rows; r++) {
      for (let c = 0; c < heat.cols; c++) {
        const v = heat.values[r * heat.cols + c];
        ctx.fillStyle = cat ? (v === 0 ? palette.muted : '#ffffff') : palette.fg;
        ctx.fillText(String(v), gx + (c + 0.5) * cw, gy + (r + 0.5) * ch + 0.5);
      }
    }
    ctx.textAlign = 'left';
  }
}

function drawCard(n) {
  const accent = accentOf(n);
  const selected = selectedId === n.id;

  if (zoom >= 0.4) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
  }
  roundRectPath(ctx, n.x, n.y, n.w, n.h, 8);
  ctx.fillStyle = palette.cardBg;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = selected ? palette.focus : palette.border;
  ctx.lineWidth = (selected ? 1.8 : 1) / zoom;
  ctx.stroke();

  // Header band: accent wash + left accent stripe.
  headerBandPath(ctx, n);
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.16;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillRect(n.x + 1, n.y + 6, 3.5, n.h - 12);

  // Header text + right-side affordance.
  ctx.font = `600 13px ${palette.fontUi}`;
  ctx.textBaseline = 'middle';
  const hy = n.y + HEADER_H / 2 + 0.5;
  let right = '';
  let rightColor = palette.muted;
  if (n.type === 'heatmap') {
    right = '▦';
    rightColor = accent;
  } else if (n.hasChildren && !n.expanded) {
    right = `+${n.descendantCount.toLocaleString()}`;
    rightColor = accent;
  } else if (n.heatEligible) {
    right = '▦';
  } else if (n.hasChildren && n.expanded) {
    right = '−';
  }
  const rightW = right ? ctx.measureText(right).width + 10 : 0;
  ctx.fillStyle = palette.fg;
  ctx.fillText(truncateToWidth(n.header, n.w - 18 - rightW), n.x + 11, hy);
  if (right) {
    ctx.fillStyle = rightColor;
    ctx.fillText(right, n.x + n.w - rightW + 2, hy);
  }

  if (n.type === 'heatmap' && n.heat) {
    drawHeat(n);
  } else if (n.type === 'pager') {
    ctx.font = `12px ${palette.fontUi}`;
    ctx.fillStyle = palette.muted;
    ctx.fillText(n.sublabel || '', n.x + 12, n.y + HEADER_H + ROW_H / 2 + 0.5);
  } else if (zoom >= 0.35) {
    drawRows(n);
  }
}

function draw() {
  if (!palette) {
    refreshPalette();
  }
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);

  const vx0 = -camX / zoom;
  const vy0 = -camY / zoom;
  const vx1 = vx0 + w / zoom;
  const vy1 = vy0 + h / zoom;

  ctx.save();
  ctx.translate(camX, camY);
  ctx.scale(zoom, zoom);

  drawEdges(vx0, vy0, vx1, vy1);

  for (const n of nodes) {
    if (n.x + n.w < vx0 || n.x > vx1 || n.y + n.h < vy0 || n.y > vy1) {
      continue;
    }
    drawCard(n);
  }

  ctx.restore();
  updateStatus();
}

// ---- Interaction -----------------------------------------------------------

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

function handleClick(wx, wy) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (wx < n.x || wx > n.x + n.w || wy < n.y || wy > n.y + n.h) {
      continue;
    }
    selectedId = n.id;
    if (n.type === 'pager') {
      vscode.postMessage({ type: 'more', id: n.id });
    } else if (n.type === 'heatmap') {
      vscode.postMessage({ type: 'toggleHeat', id: n.id });
    } else {
      let posted = false;
      if (wy >= n.y + HEADER_H) {
        const ri = Math.floor((wy - n.y - HEADER_H) / ROW_H);
        if (ri >= 0 && ri < n.rows.length) {
          const row = n.rows[ri];
          if (row.kind === 'more') {
            vscode.postMessage({ type: 'toggleRows', id: n.id });
            posted = true;
          } else if (row.kind === 'container' && typeof row.childId === 'number' && row.childId >= 0) {
            if (n.expanded) {
              // Toggle the child card itself (heatmaps open via toggleHeat).
              const child = nodeById.get(row.childId);
              if (child && child.type === 'heatmap') {
                vscode.postMessage({ type: 'toggleHeat', id: row.childId });
              } else {
                vscode.postMessage({ type: 'toggle', id: row.childId });
              }
            } else {
              // Parent collapsed: expand it so the child card appears.
              vscode.postMessage({ type: 'toggle', id: n.id });
            }
            posted = true;
          }
        }
      }
      if (!posted && (n.hasChildren || n.heatEligible)) {
        vscode.postMessage({ type: 'toggle', id: n.id });
      }
    }
    draw();
    return;
  }
  selectedId = null;
  draw();
}

window.addEventListener('mouseup', (ev) => {
  if (!dragging) {
    return;
  }
  dragging = false;
  canvas.classList.remove('dragging');
  if (dragMoved < 4 && ev.target === canvas) {
    const rect = canvas.getBoundingClientRect();
    const wx = (ev.clientX - rect.left - camX) / zoom;
    const wy = (ev.clientY - rect.top - camY) / zoom;
    handleClick(wx, wy);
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
  // Double-click on empty canvas space refits the whole graph. On a card,
  // the click-toggle gesture owns the interaction, so do nothing.
  const rect = canvas.getBoundingClientRect();
  const wx = (ev.clientX - rect.left - camX) / zoom;
  const wy = (ev.clientY - rect.top - camY) / zoom;
  for (const n of nodes) {
    if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) {
      return;
    }
  }
  fitView();
  draw();
});

// ---- Toolbar -----------------------------------------------------------------

btnFit.addEventListener('click', () => {
  fitView();
  draw();
});

btnOrder.addEventListener('click', () => {
  vscode.postMessage({
    type: 'order',
    mode: orderMode === 'source' ? 'small-first' : 'source',
  });
});

// ---- Host protocol -----------------------------------------------------------

window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || msg.type !== 'graph') {
    return;
  }
  nodes = msg.nodes || [];
  edges = msg.edges || [];
  nodeById = new Map(nodes.map((n) => [n.id, n]));
  fanout = new Map();
  for (const e of edges) {
    fanout.set(e.fromId, (fanout.get(e.fromId) || 0) + 1);
  }
  totalNodes = msg.totalNodes || 0;
  fileName = msg.fileName || '';
  graphWidth = msg.width || 0;
  graphHeight = msg.height || 0;
  orderMode = msg.orderMode || 'source';
  if (selectedId !== null && !nodeById.has(selectedId)) {
    selectedId = null;
  }
  tbFile.textContent = fileName;
  tbCounts.textContent =
    `${totalNodes.toLocaleString()} nodes · ${nodes.length.toLocaleString()} cards`;
  btnOrder.textContent = `Order: ${orderMode === 'source' ? 'Source' : 'Small first'}`;
  refreshPalette();
  if (fitPending) {
    fitPending = false;
    fitView();
  }
  draw();
});

window.addEventListener('resize', resize);
refreshPalette();
resize();
vscode.postMessage({ type: 'ready' });
