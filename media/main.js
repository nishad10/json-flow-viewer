// JSON Flow Viewer — webview renderer (plain JS, no dependencies).
// Dumb renderer by design: the extension host owns the index, the view
// state, the display model and the layout. This file draws the cards it is
// sent on a Canvas 2D surface and posts interaction requests back.
//
// v0.3 phase 1 adds the interaction layer on top of the v0.2 renderer:
// search + jump, a card context menu (copy / reveal / bookmark / focus),
// the long-string inspector, selection history + breadcrumbs, keyboard
// navigation, center-on-expand anchoring, a minimap, zoom controls, PNG
// export, heatmap tooltip + legend, and the file-changed banner. All of it
// is generic — nothing here knows anything about the data's shape.
'use strict';

const vscode = acquireVsCodeApi();

// Must match src/model.ts.
const HEADER_H = 36;
const ROW_H = 26;

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const statusEl = $('status');
const tbFile = $('tb-file');
const tbCounts = $('tb-counts');
const btnFit = $('btn-fit');
const btnOrder = $('btn-order');
const btnDepth = $('btn-depth');
const btnCollapse = $('btn-collapse');
const btnBack = $('btn-back');
const btnFwd = $('btn-fwd');
const btnBookmarks = $('btn-bookmarks');
const btnPng = $('btn-png');
const searchInput = $('search-input');
const searchCount = $('search-count');
const btnSearchPrev = $('btn-search-prev');
const btnSearchNext = $('btn-search-next');
const btnSearchScope = $('btn-search-scope');
const focusChip = $('focus-chip');
const focusLabel = $('focus-label');
const btnExitFocus = $('btn-exit-focus');
const gotolineEl = $('gotoline');
const lineInput = $('line-input');
const btnGoto = $('btn-goto');
const crumbsEl = $('crumbs');
const bannerEl = $('file-banner');
const btnReload = $('btn-reload');
const btnBannerDismiss = $('btn-banner-dismiss');
const minimap = $('minimap');
const btnZoomOut = $('btn-zoom-out');
const btnZoomIn = $('btn-zoom-in');
const zoomLabel = $('zoom-label');
const tooltipEl = $('tooltip');
const legendEl = $('legend');
const ctxMenu = $('ctx-menu');
const bmMenu = $('bm-menu');
const inspectorEl = $('inspector');
const inspectorTitle = $('inspector-title');
const inspectorFind = $('inspector-find');
const inspectorFindCount = $('inspector-find-count');
const inspectorBody = $('inspector-body');
const btnInspectorCopy = $('btn-inspector-copy');
const btnInspectorClose = $('btn-inspector-close');
const btnProfile = $('btn-profile');
const btnWalk = $('btn-walk');
const filterChip = $('filter-chip');
const filterChipLabel = $('filter-chip-label');
const btnFilterChipX = $('btn-filter-chip-x');
const profileStrip = $('profilestrip');
const profileTitle = $('profile-title');
const profileNote = $('profile-note');
const profileBody = $('profile-body');
const btnProfileClose = $('btn-profile-close');
const filterBar = $('filterbar');
const filterField = $('filter-field');
const filterOp = $('filter-op');
const filterValue = $('filter-value');
const btnFilterApply = $('btn-filter-apply');
const btnFilterClear = $('btn-filter-clear');
const walkBar = $('walkbar');
const walkLabel = $('walk-label');
const walkPos = $('walk-pos');
const btnWalkPrev = $('btn-walk-prev');
const btnWalkPlay = $('btn-walk-play');
const btnWalkNext = $('btn-walk-next');
const walkSpeed = $('walk-speed');
const btnWalkExit = $('btn-walk-exit');
const ctx = canvas.getContext('2d');
const mmCtx = minimap.getContext('2d');

let nodes = [];
let edges = [];
let nodeById = new Map();
let fanout = new Map(); // display parent id -> child card count
let childMap = new Map(); // display parent id -> [child display ids in edge order]
let totalNodes = 0;
let fileName = '';
let graphWidth = 0;
let graphHeight = 0;
let orderMode = 'source';
let fitPending = true;
let selectedId = null;
let errorCount = 0;
let isJsonl = false;

// Search state.
let matchIds = [];
let matchCardSet = new Set();
let matchTotal = 0;
let matchIdx = -1;
let searchScope = false;
let searchTimer = undefined;

// Bookmarks / focus / transient UI state.
let bookmarkIds = new Set();
let bookmarksList = [];
let focusedId = null; // card highlighted by a reveal/search jump
let noteText = '';
let noteTimer = undefined;
let nextDepth = 2;

// Center-on-expand anchor: the clicked card's screen centre, recorded
// before the host resends the graph.
let anchorPending = null;

// Selection history (back/forward).
let hist = [];
let histIdx = -1;

// Inspector state.
let inspectorRaw = '';

// Phase 2: profile / filter / walk state.
let profileArrayId = -1; // array the current profile belongs to
let currentProfile = null;
let profileHiddenFor = -1; // array id the user closed the strip for
let activeFilterInfo = null; // last filterInfo from the host
let walk = null; // { arrayId, childIds, total, truncated, ordinal, playing, timer }

// Minimap geometry from the last minimap draw.
let mmScale = 1;
let mmOx = 0;
let mmOy = 0;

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
    warn: light ? '#bf8803' : '#e2c541',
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
      ? {
          string: '#a31515',
          number: '#098658',
          bool: '#0451a5',
          null: '#767676',
          error: '#cd3131',
          object: '#0e7a5f',
          array: '#8a6d00',
        }
      : {
          string: '#ce9178',
          number: '#b5cea8',
          bool: '#569cd6',
          null: '#9d9d9d',
          error: '#f44747',
          object: '#4ec9b0',
          array: '#dcdcaa',
        },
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

function heatCellColor(v) {
  return v === 0 ? palette.heatZero : `hsl(${(v * 47) % 360}, 65%, ${palette.light ? 55 : 45}%)`;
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

function centerOn(n) {
  if (zoom < 0.6) {
    zoom = 0.85;
  }
  camX = canvas.clientWidth / 2 - (n.x + n.w / 2) * zoom;
  camY = canvas.clientHeight / 2 - (n.y + n.h / 2) * zoom;
}

function ensureVisible(n) {
  const sx = n.x * zoom + camX;
  const sy = n.y * zoom + camY;
  const ex = (n.x + n.w) * zoom + camX;
  const ey = (n.y + n.h) * zoom + camY;
  if (sx < 0 || sy < 0 || ex > canvas.clientWidth || ey > canvas.clientHeight) {
    centerOn(n);
  }
}

let cameraTimer = undefined;
function postCamera() {
  if (cameraTimer !== undefined) {
    clearTimeout(cameraTimer);
  }
  cameraTimer = setTimeout(() => {
    cameraTimer = undefined;
    vscode.postMessage({ type: 'camera', x: camX, y: camY, zoom });
  }, 250);
}

function showNote(text) {
  noteText = text;
  updateStatus();
  if (noteTimer !== undefined) {
    clearTimeout(noteTimer);
  }
  noteTimer = setTimeout(() => {
    noteText = '';
    noteTimer = undefined;
    updateStatus();
  }, 4500);
}

function updateStatus() {
  const sel =
    selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
  let s = '';
  if (noteText) {
    s += `${noteText} — `;
  }
  if (sel && sel.path) {
    s += `${sel.path} — `;
  }
  if (sel && sel.warnCount > 0) {
    s += `${sel.warnCount} unusual shape${sel.warnCount === 1 ? '' : 's'} · `;
  }
  s +=
    `${fileName} · ${totalNodes.toLocaleString()} nodes in file · ` +
    `${nodes.length.toLocaleString()} cards · ${Math.round(zoom * 100)}%`;
  statusEl.textContent = s;
}

// ---- Selection, history, breadcrumbs, legend --------------------------------

function selectNode(id, opts) {
  const o = opts || {};
  selectedId = id;
  if (o.post !== false && id !== null && id !== undefined) {
    vscode.postMessage({ type: 'select', id });
  }
  if (o.history !== false && id !== null && id !== undefined) {
    pushHist(id);
  }
  updateCrumbs();
  updateLegend();
  updateStatus();
  maybeRequestProfile();
  updateWalkButton();
  draw();
  if (searchScope && searchInput.value.trim() !== '') {
    runSearch();
  }
}

function clearSelection() {
  selectedId = null;
  focusedId = null;
  vscode.postMessage({ type: 'select', id: null });
  updateCrumbs();
  updateLegend();
  updateStatus();
  profileStrip.classList.add('hidden');
  filterBar.classList.add('hidden');
  updateWalkButton();
  draw();
}

function selectedNode() {
  return selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
}

/** Arrays with >= 3 children get a profile, fetched once per selection. */
function maybeRequestProfile() {
  const sel = selectedNode();
  if (!sel || sel.type !== 'array' || sel.id < 0 || sel.childCount < 3) {
    if (!sel || sel.type !== 'array') {
      profileStrip.classList.add('hidden');
      filterBar.classList.add('hidden');
    }
    return;
  }
  if (profileArrayId !== sel.id) {
    vscode.postMessage({ type: 'getProfile', id: sel.id });
  } else if (currentProfile) {
    renderProfile();
  }
}

function updateWalkButton() {
  const sel = selectedNode();
  btnWalk.disabled = !(sel && sel.type === 'array' && sel.childCount >= 2);
}

function pushHist(id) {
  if (histIdx >= 0 && hist[histIdx].id === id) {
    hist[histIdx] = { id, camX, camY, zoom };
    return;
  }
  hist = hist.slice(0, histIdx + 1);
  hist.push({ id, camX, camY, zoom });
  if (hist.length > 100) {
    hist.shift();
  }
  histIdx = hist.length - 1;
  updateHistButtons();
}

function histGo(dir) {
  const next = histIdx + dir;
  if (next < 0 || next >= hist.length) {
    return;
  }
  histIdx = next;
  const entry = hist[histIdx];
  selectedId = entry.id;
  camX = entry.camX;
  camY = entry.camY;
  zoom = entry.zoom;
  vscode.postMessage({ type: 'select', id: entry.id });
  updateCrumbs();
  updateLegend();
  updateHistButtons();
  postCamera();
  draw();
}

function updateHistButtons() {
  btnBack.disabled = histIdx <= 0;
  btnFwd.disabled = histIdx >= hist.length - 1;
}

function updateCrumbs() {
  crumbsEl.innerHTML = '';
  let cur = selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
  if (!cur) {
    crumbsEl.textContent = fileName;
    return;
  }
  const chain = [];
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentId >= 0 ? nodeById.get(cur.parentId) : undefined;
  }
  chain.forEach((n, i) => {
    if (i > 0) {
      const sep = document.createElement('span');
      sep.textContent = ' › ';
      crumbsEl.appendChild(sep);
    }
    const seg = document.createElement('span');
    seg.className = 'seg';
    seg.textContent = n.name || n.header;
    seg.addEventListener('click', () => {
      selectNode(n.id);
      ensureVisible(n);
      draw();
    });
    crumbsEl.appendChild(seg);
  });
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

function updateLegend() {
  const sel =
    selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
  legendEl.innerHTML = '';
  if (!sel || sel.type !== 'heatmap' || !sel.heat) {
    legendEl.classList.add('hidden');
    return;
  }
  const title = document.createElement('div');
  title.style.fontWeight = '600';
  title.textContent = sel.name || 'values';
  legendEl.appendChild(title);
  if (isCategorical(sel.heat.values) && sel.heat.valueCounts) {
    for (const [v, count] of sel.heat.valueCounts) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const sw = document.createElement('span');
      sw.className = 'sw';
      sw.style.background = heatCellColor(v);
      chip.appendChild(sw);
      chip.appendChild(document.createTextNode(`${v} ×${count}`));
      legendEl.appendChild(chip);
    }
  } else {
    let min = Infinity;
    let max = -Infinity;
    for (const v of sel.heat.values) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const grad = document.createElement('div');
    grad.className = 'grad';
    grad.style.background = `linear-gradient(90deg, rgba(${palette.heatBase}, 0.12), rgba(${palette.heatBase}, 1))`;
    legendEl.appendChild(grad);
    const labels = document.createElement('div');
    labels.textContent = `${min} … ${max}`;
    legendEl.appendChild(labels);
  }
  legendEl.classList.remove('hidden');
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
    e.fromRowIndex >= 0 ? a.y + HEADER_H + e.fromRowIndex * ROW_H + ROW_H / 2 : a.y + a.h - 10;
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
        ctx.fillText(
          truncateToWidth(row.value !== undefined ? row.value : row.text, avail),
          rx,
          cy,
        );
      } else if (ctx.measureText(row.text).width <= avail) {
        const keyText = `${row.key}: `;
        ctx.fillStyle = palette.fg;
        ctx.fillText(keyText, rx, cy);
        const kw = ctx.measureText(keyText).width;
        const valText = row.value !== undefined ? row.value : '';
        ctx.fillStyle = valueColor(row.valueType);
        ctx.fillText(valText, rx + kw, cy);
        if (row.hint) {
          const vw = ctx.measureText(valText).width;
          const hintW = ctx.measureText(row.hint).width;
          if (kw + vw + 6 + hintW <= avail) {
            ctx.fillStyle = palette.muted;
            ctx.fillText(row.hint, rx + kw + vw + 6, cy);
          }
        }
      } else {
        ctx.fillStyle = palette.fg;
        ctx.fillText(truncateToWidth(row.text, avail), rx, cy);
      }
    }
  }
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
        ctx.fillStyle = heatCellColor(v);
      } else {
        const t = max > min ? (v - min) / (max - min) : 0.5;
        ctx.fillStyle = `rgba(${palette.heatBase}, ${(0.12 + 0.88 * t).toFixed(3)})`;
      }
      ctx.fillRect(gx + c * cw + 0.5, gy + r * ch + 0.5, Math.max(1, cw - 1), Math.max(1, ch - 1));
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

function drawWarnBadge(x, y) {
  // Small triangle + "!" — a drawn marker, no emoji.
  ctx.beginPath();
  ctx.moveTo(x + 5.5, y);
  ctx.lineTo(x + 11, y + 10);
  ctx.lineTo(x, y + 10);
  ctx.closePath();
  ctx.fillStyle = palette.warn;
  ctx.fill();
  ctx.fillStyle = '#1e1e1e';
  ctx.font = 'bold 8px ' + palette.fontUi;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', x + 5.5, y + 6.5);
  ctx.textAlign = 'left';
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
  const warnW = n.warn ? 16 : 0;
  ctx.fillStyle = palette.fg;
  ctx.fillText(truncateToWidth(n.header, n.w - 18 - rightW - warnW), n.x + 11, hy);
  if (n.warn) {
    drawWarnBadge(n.x + n.w - rightW - warnW + 2, n.y + HEADER_H / 2 - 6);
  }
  if (right) {
    ctx.fillStyle = rightColor;
    ctx.fillText(right, n.x + n.w - rightW + 2, hy);
  }
  if (bookmarkIds.has(n.id)) {
    ctx.beginPath();
    ctx.arc(n.x + n.w - 9, n.y + 9, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = palette.focus;
    ctx.fill();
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

// ---- Minimap -----------------------------------------------------------------

function drawMinimap() {
  const W = 180;
  const H = 120;
  mmCtx.clearRect(0, 0, W, H);
  if (!graphWidth || !graphHeight || !palette) {
    return;
  }
  mmScale = Math.min(W / graphWidth, H / graphHeight);
  mmOx = (W - graphWidth * mmScale) / 2;
  mmOy = (H - graphHeight * mmScale) / 2;
  if (nodes.length <= 8000) {
    mmCtx.fillStyle = palette.muted;
    mmCtx.globalAlpha = 0.55;
    for (const n of nodes) {
      mmCtx.fillRect(
        mmOx + n.x * mmScale,
        mmOy + n.y * mmScale,
        Math.max(1, n.w * mmScale),
        Math.max(1, n.h * mmScale),
      );
    }
    mmCtx.globalAlpha = 1;
  }
  const vx = mmOx + (-camX / zoom) * mmScale;
  const vy = mmOy + (-camY / zoom) * mmScale;
  const vw = (canvas.clientWidth / zoom) * mmScale;
  const vh = (canvas.clientHeight / zoom) * mmScale;
  mmCtx.strokeStyle = palette.focus;
  mmCtx.lineWidth = 1.5;
  mmCtx.strokeRect(vx, vy, vw, vh);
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

  // Search-match and reveal-focus outlines.
  for (const n of nodes) {
    if (n.x + n.w < vx0 || n.x > vx1 || n.y + n.h < vy0 || n.y > vy1) {
      continue;
    }
    if (n.id === focusedId) {
      roundRectPath(ctx, n.x - 3, n.y - 3, n.w + 6, n.h + 6, 10);
      ctx.strokeStyle = palette.focus;
      ctx.lineWidth = 2.6 / zoom;
      ctx.stroke();
    } else if (matchCardSet.has(n.id)) {
      roundRectPath(ctx, n.x - 2, n.y - 2, n.w + 4, n.h + 4, 9);
      ctx.strokeStyle = palette.link;
      ctx.lineWidth = 1.8 / zoom;
      ctx.stroke();
    }
  }

  ctx.restore();
  zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  drawMinimap();
  updateStatus();
}

// ---- Interaction -----------------------------------------------------------

let dragging = false;
let dragStartX = 0;
let dragStartY = 0;
let dragCamX = 0;
let dragCamY = 0;
let dragMoved = 0;

function recordAnchor(n) {
  anchorPending = {
    id: n.id,
    sx: (n.x + n.w / 2) * zoom + camX,
    sy: (n.y + n.h / 2) * zoom + camY,
  };
}

function hitNode(wx, wy) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) {
      return n;
    }
  }
  return null;
}

function toWorld(ev) {
  const rect = canvas.getBoundingClientRect();
  return {
    wx: (ev.clientX - rect.left - camX) / zoom,
    wy: (ev.clientY - rect.top - camY) / zoom,
    sx: ev.clientX - rect.left,
    sy: ev.clientY - rect.top,
  };
}

function toggleNode(n) {
  recordAnchor(n);
  if (n.type === 'pager') {
    vscode.postMessage({ type: 'more', id: n.id });
  } else if (n.type === 'heatmap') {
    vscode.postMessage({ type: 'toggleHeat', id: n.id });
  } else if (n.hasChildren || n.heatEligible) {
    vscode.postMessage({ type: 'toggle', id: n.id });
  }
}

function handleClick(wx, wy) {
  const n = hitNode(wx, wy);
  if (!n) {
    clearSelection();
    return;
  }
  focusedId = null;
  selectNode(n.id);
  if (n.type === 'pager' || n.type === 'heatmap') {
    toggleNode(n);
    draw();
    return;
  }
  let posted = false;
  if (wy >= n.y + HEADER_H) {
    const ri = Math.floor((wy - n.y - HEADER_H) / ROW_H);
    if (ri >= 0 && ri < n.rows.length) {
      const row = n.rows[ri];
      if (row.kind === 'more') {
        recordAnchor(n);
        vscode.postMessage({ type: 'toggleRows', id: n.id });
        posted = true;
      } else if (row.kind === 'value' && row.longString && typeof row.childId === 'number') {
        vscode.postMessage({ type: 'getText', id: row.childId });
        posted = true;
      } else if (row.kind === 'container' && typeof row.childId === 'number' && row.childId >= 0) {
        if (n.expanded) {
          // Toggle the child card itself (heatmaps open via toggleHeat).
          const child = nodeById.get(row.childId);
          recordAnchor(n);
          if (child && child.type === 'heatmap') {
            vscode.postMessage({ type: 'toggleHeat', id: row.childId });
          } else {
            vscode.postMessage({ type: 'toggle', id: row.childId });
          }
        } else {
          // Parent collapsed: expand it so the child card appears.
          recordAnchor(n);
          vscode.postMessage({ type: 'toggle', id: n.id });
        }
        posted = true;
      }
    }
  }
  if (!posted && (n.hasChildren || n.heatEligible)) {
    recordAnchor(n);
    vscode.postMessage({ type: 'toggle', id: n.id });
  }
  draw();
}

canvas.addEventListener('mousedown', (ev) => {
  hideMenus();
  if (ev.button !== 0) {
    return;
  }
  canvas.focus();
  dragging = true;
  dragMoved = 0;
  dragStartX = ev.clientX;
  dragStartY = ev.clientY;
  dragCamX = camX;
  dragCamY = camY;
  canvas.classList.add('dragging');
  tooltipEl.classList.add('hidden');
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
  if (dragMoved >= 4) {
    postCamera();
  } else if (ev.button === 0 && ev.target === canvas) {
    const { wx, wy } = toWorld(ev);
    handleClick(wx, wy);
  }
});

// Heatmap cell tooltip (hover only, never while dragging).
canvas.addEventListener('mousemove', (ev) => {
  if (dragging) {
    tooltipEl.classList.add('hidden');
    return;
  }
  const { wx, wy, sx, sy } = toWorld(ev);
  const n = hitNode(wx, wy);
  if (!n || n.type !== 'heatmap' || !n.heat) {
    tooltipEl.classList.add('hidden');
    return;
  }
  const gx = n.x + 8;
  const gy = n.y + HEADER_H + 3;
  const gw = n.w - 16;
  const gh = n.h - HEADER_H - 9;
  const c = Math.floor(((wx - gx) / gw) * n.heat.cols);
  const r = Math.floor(((wy - gy) / gh) * n.heat.rows);
  if (c < 0 || c >= n.heat.cols || r < 0 || r >= n.heat.rows) {
    tooltipEl.classList.add('hidden');
    return;
  }
  const v = n.heat.values[r * n.heat.cols + c];
  const name = n.name || n.header;
  tooltipEl.textContent = n.heat.rows > 1 ? `${name}[${r}][${c}] = ${v}` : `${name}[${c}] = ${v}`;
  tooltipEl.style.left = `${sx + 14}px`;
  tooltipEl.style.top = `${sy + 14}px`;
  tooltipEl.classList.remove('hidden');
});
canvas.addEventListener('mouseleave', () => tooltipEl.classList.add('hidden'));

canvas.addEventListener(
  'wheel',
  (ev) => {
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
    tooltipEl.classList.add('hidden');
    postCamera();
    draw();
  },
  { passive: false },
);

canvas.addEventListener('dblclick', (ev) => {
  // Double-click on empty canvas space refits the whole graph. On a card,
  // the click-toggle gesture owns the interaction, so do nothing.
  const { wx, wy } = toWorld(ev);
  if (hitNode(wx, wy)) {
    return;
  }
  fitView();
  postCamera();
  draw();
});

// ---- Context menu + bookmarks menu ------------------------------------------

function hideMenus() {
  ctxMenu.classList.add('hidden');
  bmMenu.classList.add('hidden');
}

function showMenu(menu, x, y, items) {
  menu.innerHTML = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Nothing here';
    menu.appendChild(empty);
  }
  for (const item of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = item.label;
    b.addEventListener('click', () => {
      hideMenus();
      item.action();
    });
    menu.appendChild(b);
  }
  menu.classList.remove('hidden');
  const mw = 200;
  menu.style.left = `${Math.min(x, window.innerWidth - mw - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - items.length * 30 - 16)}px`;
}

canvas.addEventListener('contextmenu', (ev) => {
  ev.preventDefault();
  const { wx, wy } = toWorld(ev);
  const n = hitNode(wx, wy);
  if (!n || n.type === 'pager') {
    hideMenus();
    return;
  }
  selectNode(n.id);
  const items = [
    {
      label: 'Reveal in Editor',
      action: () => vscode.postMessage({ type: 'revealInEditor', id: n.id }),
    },
    {
      label: 'Copy JSONPath',
      action: () => vscode.postMessage({ type: 'copy', what: 'path', id: n.id }),
    },
    {
      label: 'Copy Value',
      action: () => vscode.postMessage({ type: 'copy', what: 'value', id: n.id }),
    },
    {
      label: 'Copy Subtree JSON',
      action: () => vscode.postMessage({ type: 'copy', what: 'subtree', id: n.id }),
    },
    {
      label: bookmarkIds.has(n.id) ? 'Remove Bookmark' : 'Bookmark',
      action: () => vscode.postMessage({ type: 'bookmark', id: n.id }),
    },
    { label: 'Focus Subtree', action: () => vscode.postMessage({ type: 'focus', id: n.id }) },
    {
      label: 'Expand Subtree',
      action: () => {
        recordAnchor(n);
        vscode.postMessage({ type: 'expandSubtree', id: n.id });
      },
    },
  ];
  if (n.type === 'heatmap') {
    items.push({
      label: 'Open as Cards',
      action: () => {
        recordAnchor(n);
        vscode.postMessage({ type: 'toggleHeat', id: n.id });
      },
    });
  }
  if (n.type === 'array' && n.childCount >= 2) {
    items.push({
      label: 'Walk Items',
      action: () => vscode.postMessage({ type: 'walkInfo', id: n.id }),
    });
    items.push({
      label: 'Profile Array',
      action: () => {
        profileHiddenFor = -1;
        profileArrayId = -1;
        vscode.postMessage({ type: 'getProfile', id: n.id });
      },
    });
  }
  showMenu(ctxMenu, ev.clientX, ev.clientY, items);
});

document.addEventListener('mousedown', (ev) => {
  if (!ctxMenu.classList.contains('hidden') && !ctxMenu.contains(ev.target)) {
    ctxMenu.classList.add('hidden');
  }
  if (
    !bmMenu.classList.contains('hidden') &&
    !bmMenu.contains(ev.target) &&
    ev.target !== btnBookmarks
  ) {
    bmMenu.classList.add('hidden');
  }
});

btnBookmarks.addEventListener('click', () => {
  if (!bmMenu.classList.contains('hidden')) {
    bmMenu.classList.add('hidden');
    return;
  }
  const rect = btnBookmarks.getBoundingClientRect();
  const items = bookmarksList.map((b) => ({
    label: b.label,
    action: () => vscode.postMessage({ type: 'reveal', id: b.id }),
  }));
  if (items.length === 0) {
    bmMenu.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No bookmarks — right-click a card';
    bmMenu.appendChild(empty);
    bmMenu.classList.remove('hidden');
    bmMenu.style.left = `${rect.left}px`;
    bmMenu.style.top = `${rect.bottom + 4}px`;
    return;
  }
  showMenu(bmMenu, rect.left, rect.bottom + 4, items);
});

// ---- Inspector ---------------------------------------------------------------

function renderInspector() {
  const q = inspectorFind.value;
  inspectorBody.innerHTML = '';
  if (!q) {
    inspectorBody.textContent = inspectorRaw;
    inspectorFindCount.textContent = '';
    return;
  }
  const lower = inspectorRaw.toLowerCase();
  const needle = q.toLowerCase();
  let count = 0;
  let at = 0;
  for (;;) {
    const hit = lower.indexOf(needle, at);
    if (hit < 0) {
      inspectorBody.appendChild(document.createTextNode(inspectorRaw.slice(at)));
      break;
    }
    if (hit > at) {
      inspectorBody.appendChild(document.createTextNode(inspectorRaw.slice(at, hit)));
    }
    const mark = document.createElement('mark');
    mark.textContent = inspectorRaw.slice(hit, hit + q.length);
    inspectorBody.appendChild(mark);
    count++;
    at = hit + q.length;
  }
  inspectorFindCount.textContent = count > 0 ? `${count} found` : '0 found';
}

inspectorFind.addEventListener('input', renderInspector);
btnInspectorCopy.addEventListener('click', () => {
  vscode.postMessage({ type: 'copyRaw', text: inspectorRaw });
});
btnInspectorClose.addEventListener('click', () => {
  inspectorEl.classList.add('hidden');
});

// ---- Search --------------------------------------------------------------------

function runSearch() {
  const q = searchInput.value.trim();
  if (!q) {
    matchIds = [];
    matchCardSet = new Set();
    matchTotal = 0;
    matchIdx = -1;
    searchCount.textContent = '';
    draw();
    return;
  }
  vscode.postMessage({
    type: 'search',
    query: q,
    scopeId: searchScope && selectedId !== null && selectedId !== undefined ? selectedId : null,
  });
}

function jumpMatch(dir) {
  if (matchIds.length === 0) {
    return;
  }
  matchIdx = (matchIdx + dir + matchIds.length) % matchIds.length;
  searchCount.textContent = `${matchIdx + 1} / ${matchTotal.toLocaleString()}`;
  vscode.postMessage({ type: 'reveal', id: matchIds[matchIdx] });
}

searchInput.addEventListener('input', () => {
  if (searchTimer !== undefined) {
    clearTimeout(searchTimer);
  }
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    runSearch();
  }, 250);
});
searchInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    jumpMatch(ev.shiftKey ? -1 : 1);
  }
});
btnSearchNext.addEventListener('click', () => jumpMatch(1));
btnSearchPrev.addEventListener('click', () => jumpMatch(-1));
btnSearchScope.addEventListener('click', () => {
  searchScope = !searchScope;
  btnSearchScope.setAttribute('aria-pressed', String(searchScope));
  runSearch();
});

// ---- Array profile -------------------------------------------------------------

function fmtNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    return String(v);
  }
  const rounded = Math.round(v * 100) / 100;
  return Number.isInteger(rounded) ? rounded.toLocaleString() : String(rounded);
}

function statDetail(stat) {
  // One-line human summary of a KeyStat / PrimitiveStat.
  if (!stat) {
    return '';
  }
  if (stat.kind === 'number' && stat.numeric) {
    const n = stat.numeric;
    return `min ${fmtNum(n.min)} · max ${fmtNum(n.max)} · avg ${fmtNum(n.avg)} · Σ ${fmtNum(n.sum)}`;
  }
  if (stat.kind === 'string' && stat.top) {
    return stat.top.map((t) => `${t.value} ×${t.count}`).join(', ');
  }
  if (stat.kind === 'bool' && stat.boolCounts) {
    return `true ×${stat.boolCounts.true} · false ×${stat.boolCounts.false}`;
  }
  if (stat.kind === 'mixed') {
    return 'mixed types';
  }
  return 'containers / null';
}

function renderProfile() {
  const p = currentProfile;
  if (!p || profileArrayId < 0) {
    return;
  }
  const arrNode = nodeById.get(profileArrayId);
  profileTitle.textContent = `Array profile — ${arrNode ? arrNode.name || arrNode.header : ''} [${p.itemCount.toLocaleString()}]`;
  profileNote.textContent = p.sampled
    ? `stats from the first ${p.sampledCount.toLocaleString()} items`
    : '';
  profileBody.innerHTML = '';

  const mix = document.createElement('div');
  mix.className = 'mix';
  mix.textContent =
    `${p.itemCount.toLocaleString()} items · ` +
    p.typeMix.map((t) => `${t.type} ×${t.count.toLocaleString()}`).join(' · ');
  profileBody.appendChild(mix);

  if (p.keys && p.keys.length > 0) {
    const table = document.createElement('table');
    const head = document.createElement('tr');
    for (const h of ['key', 'present', 'values']) {
      const th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    }
    table.appendChild(head);
    for (const k of p.keys) {
      const tr = document.createElement('tr');
      tr.className = 'keyrow';
      tr.title = 'Filter by this key';
      const tdKey = document.createElement('td');
      tdKey.textContent = k.key;
      const tdPresent = document.createElement('td');
      tdPresent.textContent = `${k.presencePct}%`;
      const tdDetail = document.createElement('td');
      tdDetail.className = 'detail';
      tdDetail.textContent = statDetail(k);
      tr.appendChild(tdKey);
      tr.appendChild(tdPresent);
      tr.appendChild(tdDetail);
      tr.addEventListener('click', () => openFilterForKey(k.key));
      table.appendChild(tr);
    }
    profileBody.appendChild(table);
  } else if (p.primitive) {
    const div = document.createElement('div');
    div.className = 'detail';
    div.textContent = statDetail(p.primitive);
    profileBody.appendChild(div);
  }

  if (profileHiddenFor !== profileArrayId) {
    profileStrip.classList.remove('hidden');
  }
  populateFilterFields();
}

function populateFilterFields() {
  const p = currentProfile;
  if (!p || profileArrayId < 0 || selectedId !== profileArrayId) {
    return;
  }
  const previous = filterField.value;
  filterField.innerHTML = '';
  const fields = p.keys && p.keys.length > 0 ? p.keys.map((k) => k.key) : ['(value)'];
  for (const f of fields) {
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = f;
    filterField.appendChild(opt);
  }
  if (fields.includes(previous)) {
    filterField.value = previous;
  }
  filterBar.classList.remove('hidden');
  updateFilterValueVisibility();
}

function updateFilterValueVisibility() {
  const bare = filterOp.value === 'exists' || filterOp.value === 'missing';
  filterValue.disabled = bare;
}

function openFilterForKey(key) {
  filterBar.classList.remove('hidden');
  if ([...filterField.options].some((o) => o.value === key)) {
    filterField.value = key;
  }
  filterValue.focus();
}

btnProfile.addEventListener('click', () => {
  if (!profileStrip.classList.contains('hidden')) {
    profileStrip.classList.add('hidden');
    profileHiddenFor = profileArrayId;
    return;
  }
  profileHiddenFor = -1;
  const sel = selectedNode();
  if (sel && sel.type === 'array' && sel.id >= 0 && sel.childCount >= 3) {
    if (profileArrayId === sel.id && currentProfile) {
      renderProfile();
    } else {
      profileArrayId = -1; // force a fresh fetch
      maybeRequestProfile();
    }
  }
});
btnProfileClose.addEventListener('click', () => {
  profileStrip.classList.add('hidden');
  profileHiddenFor = profileArrayId;
});

// ---- Predicate filter -----------------------------------------------------------

function currentFilterArrayId() {
  if (activeFilterInfo) {
    return activeFilterInfo.arrayId;
  }
  const sel = selectedNode();
  return sel && sel.type === 'array' ? sel.id : -1;
}

btnFilterApply.addEventListener('click', () => {
  const arrayId = currentFilterArrayId();
  if (arrayId < 0) {
    return;
  }
  const field = filterField.value === '(value)' ? null : filterField.value;
  vscode.postMessage({
    type: 'setFilter',
    id: arrayId,
    predicate: { field, op: filterOp.value, value: filterValue.value },
  });
});
filterValue.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    btnFilterApply.click();
  }
});
filterOp.addEventListener('change', updateFilterValueVisibility);
btnFilterClear.addEventListener('click', () => {
  const arrayId = currentFilterArrayId();
  if (arrayId >= 0) {
    vscode.postMessage({ type: 'setFilter', id: arrayId, predicate: null });
  }
});
btnFilterChipX.addEventListener('click', () => {
  if (activeFilterInfo) {
    vscode.postMessage({
      type: 'setFilter',
      id: activeFilterInfo.arrayId,
      predicate: null,
    });
  }
});

function renderFilterChip() {
  if (activeFilterInfo) {
    filterChipLabel.textContent = `Filtered: ${activeFilterInfo.label} — ${activeFilterInfo.matched.toLocaleString()} of ${activeFilterInfo.total.toLocaleString()}`;
    filterChip.classList.remove('hidden');
  } else {
    filterChip.classList.add('hidden');
  }
}

// ---- Walk mode ------------------------------------------------------------------

function walkStepTo(ordinal) {
  if (!walk || walk.childIds.length === 0) {
    return;
  }
  walk.ordinal = Math.min(Math.max(0, ordinal), walk.childIds.length - 1);
  walkPos.textContent =
    `item ${walk.ordinal + 1} / ${walk.total.toLocaleString()}` +
    (walk.truncated ? ` (first ${walk.childIds.length.toLocaleString()})` : '');
  vscode.postMessage({ type: 'reveal', id: walk.childIds[walk.ordinal] });
}

function walkPause() {
  if (!walk) {
    return;
  }
  walk.playing = false;
  if (walk.timer !== undefined) {
    clearInterval(walk.timer);
    walk.timer = undefined;
  }
  btnWalkPlay.textContent = '▶';
}

function walkPlay() {
  if (!walk || walk.childIds.length === 0) {
    return;
  }
  if (walk.ordinal >= walk.childIds.length - 1) {
    walkStepTo(0);
  }
  walk.playing = true;
  btnWalkPlay.textContent = '⏸';
  const ms = Number(walkSpeed.value) || 1000;
  walk.timer = setInterval(() => {
    if (!walk) {
      return;
    }
    if (walk.ordinal >= walk.childIds.length - 1) {
      walkPause();
      return;
    }
    walkStepTo(walk.ordinal + 1);
  }, ms);
}

function exitWalk() {
  if (!walk) {
    return;
  }
  walkPause();
  walk = null;
  walkBar.classList.add('hidden');
}

btnWalk.addEventListener('click', () => {
  const sel = selectedNode();
  if (sel && sel.type === 'array' && sel.id >= 0) {
    vscode.postMessage({ type: 'walkInfo', id: sel.id });
  }
});
btnWalkPrev.addEventListener('click', () => {
  walkPause();
  if (walk) walkStepTo(walk.ordinal - 1);
});
btnWalkNext.addEventListener('click', () => {
  walkPause();
  if (walk) walkStepTo(walk.ordinal + 1);
});
btnWalkPlay.addEventListener('click', () => {
  if (!walk) {
    return;
  }
  if (walk.playing) {
    walkPause();
  } else {
    walkPlay();
  }
});
walkSpeed.addEventListener('change', () => {
  if (walk && walk.playing) {
    walkPause();
    walkPlay();
  }
});
btnWalkExit.addEventListener('click', exitWalk);

// ---- Toolbar -----------------------------------------------------------------

btnFit.addEventListener('click', () => {
  fitView();
  postCamera();
  draw();
});

btnOrder.addEventListener('click', () => {
  vscode.postMessage({
    type: 'order',
    mode: orderMode === 'source' ? 'small-first' : 'source',
  });
});

btnDepth.addEventListener('click', () => {
  const d = nextDepth;
  nextDepth = nextDepth >= 4 ? 2 : nextDepth + 1;
  btnDepth.textContent = `Depth: ${nextDepth}`;
  vscode.postMessage({ type: 'expandDepth', depth: d });
});

btnCollapse.addEventListener('click', () => {
  fitPending = true;
  vscode.postMessage({ type: 'collapseAll' });
});

btnBack.addEventListener('click', () => histGo(-1));
btnFwd.addEventListener('click', () => histGo(1));

btnPng.addEventListener('click', () => {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) {
    return;
  }
  const out = document.createElement('canvas');
  out.width = w * 2;
  out.height = h * 2;
  const octx = out.getContext('2d');
  const bg =
    getComputedStyle(document.body).getPropertyValue('--vscode-editor-background').trim() ||
    '#1e1e1e';
  octx.fillStyle = bg;
  octx.fillRect(0, 0, out.width, out.height);
  octx.drawImage(canvas, 0, 0, out.width, out.height);
  vscode.postMessage({ type: 'exportPng', data: out.toDataURL('image/png') });
});

btnExitFocus.addEventListener('click', () => {
  vscode.postMessage({ type: 'exitFocus' });
});

function goToLine() {
  const line = parseInt(lineInput.value, 10);
  if (Number.isFinite(line) && line >= 1) {
    vscode.postMessage({ type: 'goToLine', line });
  }
}
btnGoto.addEventListener('click', goToLine);
lineInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    goToLine();
  }
});

btnReload.addEventListener('click', () => {
  bannerEl.classList.add('hidden');
  vscode.postMessage({ type: 'reload' });
});
btnBannerDismiss.addEventListener('click', () => {
  bannerEl.classList.add('hidden');
});

// ---- Zoom controls + minimap navigation -----------------------------------------

function zoomAtCenter(factor) {
  const cx = canvas.clientWidth / 2;
  const cy = canvas.clientHeight / 2;
  const wx = (cx - camX) / zoom;
  const wy = (cy - camY) / zoom;
  zoom = Math.min(3, Math.max(0.02, zoom * factor));
  camX = cx - wx * zoom;
  camY = cy - wy * zoom;
  postCamera();
  draw();
}
btnZoomIn.addEventListener('click', () => zoomAtCenter(1.2));
btnZoomOut.addEventListener('click', () => zoomAtCenter(1 / 1.2));
zoomLabel.addEventListener('click', () => {
  fitView();
  postCamera();
  draw();
});

let mmDragging = false;
function minimapNav(ev) {
  const rect = minimap.getBoundingClientRect();
  const px = ev.clientX - rect.left;
  const py = ev.clientY - rect.top;
  if (mmScale <= 0) {
    return;
  }
  const wx = (px - mmOx) / mmScale;
  const wy = (py - mmOy) / mmScale;
  camX = canvas.clientWidth / 2 - wx * zoom;
  camY = canvas.clientHeight / 2 - wy * zoom;
  postCamera();
  draw();
}
minimap.addEventListener('mousedown', (ev) => {
  mmDragging = true;
  minimapNav(ev);
});
window.addEventListener('mousemove', (ev) => {
  if (mmDragging) {
    minimapNav(ev);
  }
});
window.addEventListener('mouseup', () => {
  mmDragging = false;
});

// ---- Keyboard -----------------------------------------------------------------

function moveSelection(dir) {
  const cur =
    selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
  if (!cur) {
    const root = nodes.find((n) => n.parentId === -1) || nodes[0];
    if (root) {
      selectNode(root.id);
    }
    return;
  }
  let target = null;
  if (dir === 'right') {
    const kids = childMap.get(cur.id) || [];
    target = kids.length > 0 ? nodeById.get(kids[0]) : null;
  } else if (dir === 'left') {
    target = cur.parentId >= 0 ? nodeById.get(cur.parentId) : null;
  } else {
    const sibs = nodes
      .filter((n) => n.parentId === cur.parentId)
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const i = sibs.findIndex((n) => n.id === cur.id);
    const j = dir === 'down' ? i + 1 : i - 1;
    target = j >= 0 && j < sibs.length ? sibs[j] : null;
  }
  if (target) {
    selectNode(target.id);
    ensureVisible(target);
    draw();
  }
}

canvas.addEventListener('keydown', (ev) => {
  const k = ev.key;
  if (k === '/') {
    ev.preventDefault();
    searchInput.focus();
    searchInput.select();
  } else if (k === 'ArrowRight') {
    ev.preventDefault();
    moveSelection('right');
  } else if (k === 'ArrowLeft') {
    ev.preventDefault();
    moveSelection('left');
  } else if (k === 'ArrowDown') {
    ev.preventDefault();
    moveSelection('down');
  } else if (k === 'ArrowUp') {
    ev.preventDefault();
    moveSelection('up');
  } else if (k === 'Enter' || k === ' ') {
    ev.preventDefault();
    const cur =
      selectedId !== null && selectedId !== undefined ? nodeById.get(selectedId) : undefined;
    if (cur) {
      focusedId = null;
      toggleNode(cur);
    }
  } else if (k === '+' || k === '=') {
    ev.preventDefault();
    zoomAtCenter(1.15);
  } else if (k === '-') {
    ev.preventDefault();
    zoomAtCenter(1 / 1.15);
  } else if (k === '0') {
    ev.preventDefault();
    fitView();
    postCamera();
    draw();
  } else if (k === 'b') {
    if (selectedId !== null && selectedId !== undefined && selectedId >= 0) {
      vscode.postMessage({ type: 'bookmark', id: selectedId });
    }
  }
});

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (walk) {
      exitWalk();
      return;
    }
    if (!inspectorEl.classList.contains('hidden')) {
      inspectorEl.classList.add('hidden');
    }
    hideMenus();
    return;
  }
  if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
    const tag = (ev.target && ev.target.tagName) || '';
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
      ev.preventDefault();
      histGo(ev.key === 'ArrowLeft' ? -1 : 1);
    }
  }
});

// ---- Host protocol -----------------------------------------------------------

window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg) {
    return;
  }
  if (msg.type === 'note') {
    showNote(msg.text || '');
    return;
  }
  if (msg.type === 'fileChanged') {
    bannerEl.classList.remove('hidden');
    return;
  }
  if (msg.type === 'searchResults') {
    if (msg.query !== searchInput.value.trim()) {
      return; // stale response for an older query
    }
    matchIds = msg.ids || [];
    matchCardSet = new Set(msg.cardIds || []);
    matchTotal = msg.total || 0;
    matchIdx = -1;
    searchCount.textContent =
      matchTotal === 0
        ? '0 matches'
        : `${matchTotal.toLocaleString()} match${matchTotal === 1 ? '' : 'es'}${msg.truncated ? ' (capped)' : ''}`;
    draw();
    return;
  }
  if (msg.type === 'text') {
    inspectorRaw = msg.text || '';
    inspectorTitle.textContent = msg.label || 'Text';
    inspectorFind.value = '';
    renderInspector();
    inspectorEl.classList.remove('hidden');
    return;
  }
  if (msg.type === 'profile') {
    if (msg.arrayId !== selectedId) {
      return; // stale: the selection moved on
    }
    profileArrayId = msg.arrayId;
    currentProfile = msg.profile || null;
    if (profileHiddenFor !== profileArrayId) {
      renderProfile();
    } else {
      populateFilterFields();
    }
    return;
  }
  if (msg.type === 'walkInfo') {
    if (!msg.childIds || msg.childIds.length === 0) {
      return;
    }
    exitWalk();
    walk = {
      arrayId: msg.arrayId,
      childIds: msg.childIds,
      total: msg.total || msg.childIds.length,
      truncated: !!msg.truncated,
      ordinal: 0,
      playing: false,
      timer: undefined,
    };
    const arrNode = nodeById.get(msg.arrayId);
    walkLabel.textContent = `Walk — ${arrNode ? arrNode.name || arrNode.header : 'array'}`;
    walkBar.classList.remove('hidden');
    const at = walk.childIds.indexOf(selectedId);
    walkStepTo(at >= 0 ? at : 0);
    return;
  }
  if (msg.type !== 'graph') {
    return;
  }
  nodes = msg.nodes || [];
  edges = msg.edges || [];
  nodeById = new Map(nodes.map((n) => [n.id, n]));
  fanout = new Map();
  childMap = new Map();
  for (const e of edges) {
    fanout.set(e.fromId, (fanout.get(e.fromId) || 0) + 1);
    if (!childMap.has(e.fromId)) {
      childMap.set(e.fromId, []);
    }
    childMap.get(e.fromId).push(e.toId);
  }
  totalNodes = msg.totalNodes || 0;
  fileName = msg.fileName || '';
  graphWidth = msg.width || 0;
  graphHeight = msg.height || 0;
  orderMode = msg.orderMode || 'source';
  errorCount = msg.errorCount || 0;
  isJsonl = !!msg.isJsonl;
  bookmarkIds = new Set(msg.bookmarkIds || []);
  bookmarksList = msg.bookmarks || [];
  activeFilterInfo = msg.filterInfo || null;
  renderFilterChip();
  if (selectedId !== null && !nodeById.has(selectedId)) {
    selectedId = null;
  }
  tbFile.textContent = fileName;
  tbCounts.textContent =
    `${totalNodes.toLocaleString()} nodes · ${nodes.length.toLocaleString()} cards` +
    (errorCount > 0
      ? ` · ${errorCount.toLocaleString()} bad line${errorCount === 1 ? '' : 's'}`
      : '');
  btnOrder.textContent = `Order: ${orderMode === 'source' ? 'Source' : 'Small first'}`;
  gotolineEl.classList.toggle('hidden', !isJsonl);
  if (msg.focusPath) {
    focusLabel.textContent = `Focused: ${msg.focusPath}`;
    focusChip.classList.remove('hidden');
  } else {
    focusChip.classList.add('hidden');
  }
  if (msg.note) {
    showNote(msg.note);
  }
  refreshPalette();

  if (msg.restore && (msg.restore.camera || msg.restore.selectedId !== null)) {
    fitPending = false;
    if (msg.restore.camera) {
      camX = msg.restore.camera.x;
      camY = msg.restore.camera.y;
      zoom = msg.restore.camera.zoom;
    }
    if (msg.restore.selectedId !== null && nodeById.has(msg.restore.selectedId)) {
      selectedId = msg.restore.selectedId;
    }
    anchorPending = null;
  } else if (msg.focusId !== null && msg.focusId !== undefined && nodeById.has(msg.focusId)) {
    fitPending = false;
    const target = nodeById.get(msg.focusId);
    focusedId = msg.focusId;
    selectNode(msg.focusId, { post: false });
    centerOn(target);
    anchorPending = null;
    postCamera();
  } else if (fitPending) {
    fitPending = false;
    fitView();
  } else if (anchorPending && nodeById.has(anchorPending.id)) {
    const n = nodeById.get(anchorPending.id);
    const nsx = (n.x + n.w / 2) * zoom + camX;
    const nsy = (n.y + n.h / 2) * zoom + camY;
    camX += anchorPending.sx - nsx;
    camY += anchorPending.sy - nsy;
    anchorPending = null;
    postCamera();
  }
  updateCrumbs();
  updateLegend();
  updateHistButtons();
  maybeRequestProfile();
  updateWalkButton();
  draw();
});

window.addEventListener('resize', resize);
refreshPalette();
updateHistButtons();
resize();
vscode.postMessage({ type: 'ready' });
