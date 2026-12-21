// Test launcher: enumerate *.test.js files under the given directories and
// hand them to `node --test` as explicit file arguments.
//
// Why not `node --test "out/test/*.test.js"` or `node --test out/test/`?
// - Node 20's test runner does not expand glob patterns in its arguments
//   (that arrived in Node 21+), so a quoted glob is treated as a literal
//   path and fails — this is what broke the Node 20 CI legs.
// - Node 23+ removed directory scanning from the test runner, so a
//   directory argument is treated as a module to execute and fails with
//   MODULE_NOT_FOUND (verified locally on Node 24).
// - An unquoted glob would be expanded by POSIX shells but not by cmd.exe
//   on Windows.
// Explicit file arguments work on every supported Node version and OS.
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function collectTests(dir, out) {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTests(full, out);
    } else if (entry.name.endsWith('.test.js')) {
      out.push(full);
    }
  }
  return out;
}

const files = [];
for (const dir of process.argv.slice(2)) {
  collectTests(dir, files);
}
files.sort();

if (files.length === 0) {
  console.error('run-tests: no *.test.js files found under: ' + process.argv.slice(2).join(', '));
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
if (result.error) {
  console.error('run-tests: failed to launch node --test: ' + result.error.message);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
