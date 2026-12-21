// Stress harness: how far does the index -> model -> layout pipeline go?
//
// Generates four document shapes at escalating node-count targets and, for
// each, measures: index time, sampled RSS after indexing and after the
// initial view's model+layout, model+layout time, and one full search
// pass. Every (shape, target) run executes in a CHILD PROCESS
// (`node --expose-gc scripts/stress.js --run <shape> <target>`) so an OOM
// kills only that run; escalation for a shape stops at its first failure.
//
// Parent mode writes STRESS.md (tables + machine info + JSON summary).
// Run after `npm run compile`:  node scripts/stress.js
'use strict';

const { execFileSync } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');

const TARGETS = [100_000, 500_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000];
const CHILD_TIMEOUT_MS = 1_200_000;

// ---------------------------------------------------------------------------
// Generators (generic shapes — no domain key names beyond plain data words)
// ---------------------------------------------------------------------------

function genWide(target) {
  // One array of 6-key objects, each holding a 7x9 numeric grid.
  // Nodes per item: object 1 + 5 scalars + grid array 1 + 7 row arrays + 63 cells = 77.
  const items = Math.max(1, Math.round(target / 77));
  const parts = new Array(items);
  for (let i = 0; i < items; i++) {
    const rows = new Array(7);
    for (let r = 0; r < 7; r++) {
      const cells = new Array(9);
      for (let c = 0; c < 9; c++) {
        cells[c] = (i + r * 9 + c) % 21;
      }
      rows[r] = `[${cells.join(',')}]`;
    }
    parts[i] =
      `{"id":${i},"label":"item-${i}","score":${i % 100},` +
      `"flag":${i % 2 === 0},"stamp":${1700000000 + i},"grid":[${rows.join(',')}]}`;
  }
  return `{"items":[${parts.join(',')}]}`;
}

function genDeep() {
  // 2,000 levels of {"a": ...} around a number: 2,001 nodes, fixed size.
  const depth = 2000;
  return '{"a":'.repeat(depth) + '1' + '}'.repeat(depth);
}

function genFlat(target) {
  // One top-level array of consecutive integers: target+1 nodes.
  const chunks = [];
  const CHUNK = 100_000;
  for (let start = 0; start < target; start += CHUNK) {
    const n = Math.min(CHUNK, target - start);
    const nums = new Array(n);
    for (let i = 0; i < n; i++) {
      nums[i] = start + i;
    }
    chunks.push(nums.join(','));
  }
  return `[${chunks.join(',')}]`;
}

function genJsonl(target) {
  // Small records, 5 nodes per line (+1 synthetic root).
  const lines = Math.max(1, Math.round(target / 5));
  const parts = new Array(lines);
  for (let i = 0; i < lines; i++) {
    parts[i] = `{"id":${i},"name":"rec-${i}","ok":${i % 2 === 0},"score":${(i % 97) / 10}}`;
  }
  return parts.join('\n');
}

const GENERATORS = { wide: genWide, deep: genDeep, flat: genFlat, jsonl: genJsonl };
const SEARCH_TERMS = { wide: 'label', deep: 'a', flat: '999999', jsonl: 'rec-' };

// ---------------------------------------------------------------------------
// Child mode: one shape at one target; prints ONE JSON line.
// ---------------------------------------------------------------------------

function runOne(shape, target) {
  const result = {
    shape,
    target,
    ok: false,
    stage: 'generate',
    nodes: 0,
    fileMB: 0,
    genMs: 0,
    indexMs: 0,
    rssAfterIndexMB: 0,
    modelLayoutMs: 0,
    rssAfterModelMB: 0,
    peakRssMB: 0,
    searchMs: 0,
    searchTotal: 0,
    cards: 0,
    error: null,
  };
  const rssMB = () => process.memoryUsage().rss / 1048576;
  const gc = () => {
    if (typeof global.gc === 'function') {
      global.gc();
    }
  };
  try {
    const { buildJsonIndex, buildJsonlIndex } = require('../out/indexer');
    const { buildDisplayTree, createViewState, initialExpanded } = require('../out/model');
    const { layoutDisplayTree } = require('../out/layout');
    const { searchIndex } = require('../out/search');

    let t0 = process.hrtime.bigint();
    const text = GENERATORS[shape](target);
    result.genMs = Number(process.hrtime.bigint() - t0) / 1e6;
    result.fileMB = Buffer.byteLength(text, 'utf8') / 1048576;

    result.stage = 'index';
    t0 = process.hrtime.bigint();
    const index = shape === 'jsonl' ? buildJsonlIndex(text) : buildJsonIndex(text);
    result.indexMs = Number(process.hrtime.bigint() - t0) / 1e6;
    result.nodes = index.count;
    gc();
    result.rssAfterIndexMB = rssMB();

    result.stage = 'model';
    const state = createViewState();
    state.expanded = initialExpanded(index);
    t0 = process.hrtime.bigint();
    const tree = buildDisplayTree(index, state);
    const layout = layoutDisplayTree(tree);
    result.modelLayoutMs = Number(process.hrtime.bigint() - t0) / 1e6;
    result.cards = layout.nodes.length;
    gc();
    result.rssAfterModelMB = rssMB();
    result.peakRssMB = Math.max(result.rssAfterIndexMB, result.rssAfterModelMB);

    result.stage = 'search';
    t0 = process.hrtime.bigint();
    const found = searchIndex(index, SEARCH_TERMS[shape]);
    result.searchMs = Number(process.hrtime.bigint() - t0) / 1e6;
    result.searchTotal = found.total;

    result.stage = 'done';
    result.ok = true;
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  console.log(JSON.stringify(result));
}

// ---------------------------------------------------------------------------
// Parent mode: escalate per shape, collect, write STRESS.md.
// ---------------------------------------------------------------------------

function machineInfo() {
  const cpus = os.cpus();
  return {
    date: new Date().toISOString(),
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpu: cpus.length > 0 ? cpus[0].model : 'unknown',
    cores: cpus.length,
    totalRamGB: Math.round((os.totalmem() / 1073741824) * 10) / 10,
  };
}

function runChild(shape, target) {
  try {
    const out = execFileSync(
      process.execPath,
      ['--expose-gc', __filename, '--run', shape, String(target)],
      { timeout: CHILD_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
    );
    const lines = out.trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  } catch (err) {
    // Non-zero exit / kill: an OOM abort lands here, as does a timeout.
    return {
      shape,
      target,
      ok: false,
      stage: 'process',
      nodes: 0,
      fileMB: 0,
      genMs: 0,
      indexMs: 0,
      rssAfterIndexMB: 0,
      modelLayoutMs: 0,
      rssAfterModelMB: 0,
      peakRssMB: 0,
      searchMs: 0,
      searchTotal: 0,
      cards: 0,
      error: `child process failed (${err.code || err.signal || 'unknown'}) — OOM or timeout`,
    };
  }
}

function fmt(n, digits = 1) {
  return typeof n === 'number' && Number.isFinite(n)
    ? n.toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
    : '—';
}

function fmtInt(n) {
  return typeof n === 'number' ? n.toLocaleString('en-US') : '—';
}

function main() {
  const plan = [
    { shape: 'wide', targets: TARGETS },
    { shape: 'jsonl', targets: TARGETS },
    { shape: 'flat', targets: TARGETS.filter((t) => t >= 1_000_000) },
    { shape: 'deep', targets: [2001] },
  ];
  const info = machineInfo();
  const all = [];
  for (const { shape, targets } of plan) {
    for (const target of targets) {
      process.stdout.write(`running ${shape} @ ${target.toLocaleString()} … `);
      const r = runChild(shape, target);
      all.push(r);
      console.log(
        r.ok
          ? `ok — ${fmtInt(r.nodes)} nodes, index ${fmt(r.indexMs, 0)} ms, peak RSS ${fmt(r.peakRssMB, 0)} MB`
          : `FAILED at ${r.stage}: ${r.error}`,
      );
      if (!r.ok) {
        console.log(`  (stopping escalation for ${shape})`);
        break;
      }
    }
  }

  const shapeTitles = {
    wide: 'Wide — array of 6-key objects, each with a 7×9 numeric grid',
    jsonl: 'JSONL — small records, 5 nodes per line under a synthetic root',
    flat: 'Flat — one top-level array of integers',
    deep: 'Deep — 2,000 nested objects (fixed size)',
  };
  let md = `# Stress results\n\n`;
  md += `How far the index → display-model → layout pipeline goes, measured with\n`;
  md += `\`scripts/stress.js\` (each run in a child process; an OOM kills only that run).\n\n`;
  md += `## Test machine\n\n`;
  md += `- Date: ${info.date}\n`;
  md += `- Node: ${info.node} · ${info.platform}\n`;
  md += `- CPU: ${info.cpu} (${info.cores} cores visible)\n`;
  md += `- RAM: ${info.totalRamGB} GB total on a SHARED VM — a 16 GB desktop should\n`;
  md += `  reach further; treat these numbers as a floor, not the ceiling.\n\n`;
  md += `RSS is sampled after a forced GC at two points (after indexing, after the\n`;
  md += `initial view's model+layout); "peak RSS" is the larger sample. The whole\n`;
  md += `document is held in memory as source text plus flat index arrays.\n\n`;
  for (const { shape } of plan) {
    const rows = all.filter((r) => r.shape === shape);
    if (rows.length === 0) {
      continue;
    }
    md += `## ${shapeTitles[shape]}\n\n`;
    md += `| Target nodes | Actual nodes | File | Index | Model+layout (initial view) | Cards | Peak RSS | Search pass | Result |\n`;
    md += `|---:|---:|---:|---:|---:|---:|---:|---:|---|\n`;
    for (const r of rows) {
      md +=
        `| ${fmtInt(r.target)} | ${r.ok || r.nodes ? fmtInt(r.nodes) : '—'} | ${r.fileMB ? fmt(r.fileMB) + ' MB' : '—'} ` +
        `| ${r.indexMs ? fmt(r.indexMs, 0) + ' ms' : '—'} | ${r.modelLayoutMs ? fmt(r.modelLayoutMs, 0) + ' ms' : '—'} ` +
        `| ${r.cards ? fmtInt(r.cards) : '—'} | ${r.peakRssMB ? fmt(r.peakRssMB, 0) + ' MB' : '—'} ` +
        `| ${r.searchMs ? fmt(r.searchMs, 0) + ' ms' : '—'} ` +
        `| ${r.ok ? 'ok' : `FAILED at ${r.stage}`} |\n`;
    }
    md += `\n`;
  }
  md += `## JSON summary\n\n\`\`\`json\n${JSON.stringify({ machine: info, results: all }, null, 2)}\n\`\`\`\n`;

  const outPath = path.join(__dirname, '..', 'STRESS.md');
  fs.writeFileSync(outPath, md);
  console.log(`\nwrote ${outPath}`);
}

if (process.argv[2] === '--run') {
  runOne(process.argv[3], Number(process.argv[4]));
} else {
  main();
}
