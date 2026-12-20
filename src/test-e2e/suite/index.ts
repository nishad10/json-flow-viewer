/**
 * Mocha bootstrap for the e2e suite, following the standard
 * @vscode/test-electron layout: every *.test.js file next to this module
 * is loaded and run.
 */
import * as path from 'path';
import * as fs from 'fs';
import Mocha from 'mocha';

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', color: true, timeout: 60_000 });
  const suiteDir = __dirname;
  for (const file of fs.readdirSync(suiteDir)) {
    if (file.endsWith('.test.js')) {
      mocha.addFile(path.join(suiteDir, file));
    }
  }
  return new Promise((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} e2e test(s) failed`));
      } else {
        resolve();
      }
    });
  });
}
