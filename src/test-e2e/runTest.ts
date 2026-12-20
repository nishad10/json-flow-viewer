/**
 * E2E smoke-test launcher: downloads (or reuses) a VS Code build and runs
 * the mocha suite in src/test-e2e/suite inside it, with this extension
 * loaded from the repo root. Invoked via `npm run test:e2e`.
 */
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './suite/index');
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: ['--disable-extensions', '--disable-crash-reporter'],
    });
  } catch (err) {
    console.error('E2E smoke test failed:', err);
    process.exit(1);
  }
}

void main();
