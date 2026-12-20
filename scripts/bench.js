// Benchmark: synthetic teacher-shaped episode file (2,500 steps, each with a
// 7x9 numeric `view` grid + status object + scalars), through the v0.2
// pipeline: index -> display model -> layout. Reports best-of-3 timings.
// Run after `npm run compile`:  node scripts/bench.js
'use strict';

const { buildJsonIndex } = require('../out/indexer');
const {
  buildDisplayTree,
  createViewState,
  initialExpanded,
} = require('../out/model');
const { layoutDisplayTree } = require('../out/layout');

function makeTeacherText(steps) {
  const stepList = [];
  for (let s = 0; s < steps; s++) {
    const view = [];
    for (let r = 0; r < 7; r++) {
      const row = [];
      for (let c = 0; c < 9; c++) {
        row.push((s + r * 9 + c) % 21);
      }
      view.push(row);
    }
    stepList.push({
      view,
      status: { hp: 9, food: 5, drink: 4, energy: 7 },
      action: s % 12,
      reward: (s % 7) * 0.5,
      done: false,
    });
  }
  return JSON.stringify({
    model: 'qwen3-1.7b',
    seed: 1095,
    config: { lr: 0.001, gamma: 0.99, epochs: 3 },
    steps: stepList,
  });
}

function bestOf3(fn) {
  let best = Infinity;
  let result;
  for (let i = 0; i < 3; i++) {
    const t0 = process.hrtime.bigint();
    result = fn();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms < best) best = ms;
  }
  return { ms: best, result };
}

function countNodes(root) {
  let n = 0;
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    n++;
    for (const c of d.children) stack.push(c);
  }
  return n;
}

const text = makeTeacherText(2500);
console.log(`synthetic file: ${(text.length / 1024).toFixed(0)} KiB, 2,500 steps`);

const idxRun = bestOf3(() => buildJsonIndex(text));
const index = idxRun.result;
console.log(`index:          ${idxRun.ms.toFixed(1)} ms  (${index.count.toLocaleString()} index nodes)`);

// Initial view (root + depth-1 objects/small arrays; steps array collapsed).
const state = createViewState();
state.expanded = initialExpanded(index);
const initialRun = bestOf3(() => {
  const tree = buildDisplayTree(index, state);
  return layoutDisplayTree(tree);
});
console.log(
  `initial view:   ${initialRun.ms.toFixed(1)} ms  model+layout, ${initialRun.result.nodes.length} display cards`,
);

// Steps-expanded view: open the 2,500-step array -> chunk 1 (50 step cards + pager).
const stepsId = index.children(0).find((id) => index.key[id] === 'steps');
state.expanded = new Set(state.expanded);
state.expanded.add(stepsId);
const chunkRun = bestOf3(() => {
  const tree = buildDisplayTree(index, state);
  return layoutDisplayTree(tree);
});
console.log(
  `steps chunk 1:  ${chunkRun.ms.toFixed(1)} ms  model+layout, ${chunkRun.result.nodes.length} display cards`,
);

// One step expanded: its `view` grid becomes a heatmap card.
const tree2 = buildDisplayTree(index, state);
const stepsNode = tree2.children.find((c) => c.indexId === stepsId);
const firstStepId = stepsNode.children[0].indexId;
state.expanded.add(firstStepId);
const stepRun = bestOf3(() => {
  const tree = buildDisplayTree(index, state);
  return layoutDisplayTree(tree);
});
console.log(
  `+1 step open:   ${stepRun.ms.toFixed(1)} ms  model+layout, ${stepRun.result.nodes.length} display cards (view renders as 1 heatmap card, not 71 nodes)`,
);
console.log(`display tree nodes (steps chunk view): ${countNodes(tree2)}`);
