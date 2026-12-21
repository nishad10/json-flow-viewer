// Build the web port (Phase W1) into web/dist/ — a self-contained static
// site with no bundler and no new dependencies:
//
//   1. tsc compiles web/*.ts plus the shared src/ core to ES modules
//      (web/tsconfig.json, rootDir = repo root, so dist gets web/ + src/).
//   2. The emitted relative import specifiers are extensionless (the src/
//      sources are shared with the CommonJS extension build, which does
//      not want extensions); browsers require explicit .js, so they are
//      rewritten here — static `import/export ... from './x'` and bare
//      side-effect `import './x'` at line starts only.
//   3. web/index.html, web/vscode-shim.js and media/main.js (the renderer,
//      copied verbatim — never forked) are placed alongside.
//
// Run: npm run build:web   (then serve web/dist/ with any static server)
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const webDir = path.join(root, 'web');
const distDir = path.join(webDir, 'dist');

function rewriteSpecifiers(file) {
  const src = fs.readFileSync(file, 'utf8');
  const fix = (match, prefix, spec, quote) =>
    spec.endsWith('.js') || spec.endsWith('.json') || spec.endsWith('.mjs')
      ? match
      : `${prefix}${spec}.js${quote}`;
  const out = src
    .replace(/^(\s*(?:import|export)\s[^'"]*?\sfrom\s*['"])(\.[^'"]+)(['"])/gm, fix)
    .replace(/^(\s*import\s*['"])(\.[^'"]+)(['"])/gm, fix);
  if (out !== src) {
    fs.writeFileSync(file, out);
  }
}

function walkJs(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJs(full, out);
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

fs.rmSync(distDir, { recursive: true, force: true });

const tsc = spawnSync(
  process.execPath,
  [require.resolve('typescript/bin/tsc'), '-p', path.join('web', 'tsconfig.json')],
  { cwd: root, stdio: 'inherit' },
);
if (tsc.status !== 0) {
  console.error('build-web: tsc failed');
  process.exit(tsc.status === null ? 1 : tsc.status);
}

for (const file of walkJs(distDir, [])) {
  rewriteSpecifiers(file);
}

for (const [from, to] of [
  [path.join(webDir, 'index.html'), path.join(distDir, 'index.html')],
  [path.join(webDir, 'vscode-shim.js'), path.join(distDir, 'vscode-shim.js')],
  [path.join(root, 'media', 'main.js'), path.join(distDir, 'main.js')],
]) {
  fs.copyFileSync(from, to);
}

const listing = [];
(function list(dir, prefix) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      list(full, `${prefix}${entry.name}/`);
    } else {
      listing.push(`${prefix}${entry.name} (${fs.statSync(full).size} bytes)`);
    }
  }
})(distDir, '');
console.log(`build-web: web/dist/ ready — ${listing.length} files`);
for (const line of listing.sort()) {
  console.log(`  ${line}`);
}
