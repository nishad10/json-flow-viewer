/**
 * Smoke test: the extension activates, `jsonFlowViewer.open` runs against
 * a small JSON document, and a flowchart webview panel appears. This is a
 * load-and-open check only — rendering behaviour is covered by the unit
 * tests over the indexer/model/layout modules.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const SAMPLE = {
  name: 'sample',
  steps: [
    { action: 'look', reward: 0 },
    { action: 'move', reward: 1 },
  ],
  view: [
    [0, 1],
    [2, 3],
  ],
};

function flowPanelOpen(): boolean {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (input instanceof vscode.TabInputWebview && input.viewType.includes('jsonFlowViewer')) {
        return true;
      }
    }
  }
  return false;
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return predicate();
}

suite('json-flow-viewer smoke', () => {
  test('extension activates and opens a flowchart panel', async () => {
    const ext = vscode.extensions.getExtension('nishad10.json-flow-viewer');
    assert.ok(ext, 'extension nishad10.json-flow-viewer not found');
    await ext.activate();
    assert.ok(ext.isActive, 'extension did not activate');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jfv-e2e-'));
    const file = path.join(dir, 'sample.json');
    fs.writeFileSync(file, JSON.stringify(SAMPLE, null, 2));
    const uri = vscode.Uri.file(file);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);

    await vscode.commands.executeCommand('jsonFlowViewer.open', uri);
    const opened = await waitFor(flowPanelOpen, 15_000);
    assert.ok(opened, 'no jsonFlowViewer webview tab appeared after running the command');
  });
});
