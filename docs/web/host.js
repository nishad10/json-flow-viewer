/**
 * Browser bootstrap for the web port (Phase W1). Thin DOM layer over
 * WebFlowSession (session.ts):
 *
 *   - owns the page chrome (header, drop zone, file picker, sample button,
 *     error banner) — everything outside the renderer's own #wrap;
 *   - reads picked/dropped Files, runs them through fileload.ts + the
 *     shared indexer, and hands the session its effects (clipboard,
 *     localStorage persistence, PNG download, reload);
 *   - routes the shim bus: renderer messages -> session.handleMessage,
 *     session posts -> bus.postToRenderer.
 *
 * The renderer (media/main.js, copied verbatim into dist/) never knows it
 * is not inside a VS Code webview.
 */
import { buildJsonIndex, buildJsonlIndex } from '../src/indexer.js';
import { acceptsFileName, loadFileText, FileLoadError } from './fileload.js';
import { WebFlowSession } from './session.js';
import { generateSample } from './sample.js';
const $ = (id) => {
    const el = document.getElementById(id);
    if (!el) {
        throw new Error(`missing element #${id}`);
    }
    return el;
};
function storageFor(key) {
    return {
        read() {
            try {
                const raw = window.localStorage.getItem(key);
                return raw === null ? undefined : JSON.parse(raw);
            }
            catch {
                return undefined;
            }
        },
        write(value) {
            try {
                window.localStorage.setItem(key, JSON.stringify(value));
            }
            catch {
                // Private mode / quota: persistence is best-effort in the browser.
            }
        },
    };
}
async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    }
    catch {
        // Fallback for non-secure contexts / older browsers.
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        }
        catch {
            return false;
        }
    }
}
function downloadPng(dataUrl, fileName) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
}
function main() {
    const bus = window.__jfvBus;
    if (!bus) {
        throw new Error('vscode-shim.js did not load — window.__jfvBus is missing');
    }
    const wrap = $('wrap');
    const welcome = $('welcome');
    const overlay = $('drop-overlay');
    const errorEl = $('load-error');
    const errorText = errorEl.querySelector('span');
    const fileInput = $('file-input');
    const currentFileEl = $('current-file');
    let session = null;
    let rendererReady = false;
    const showError = (message) => {
        errorText.textContent = message;
        errorEl.classList.remove('hidden');
    };
    const clearError = () => {
        errorEl.classList.add('hidden');
        errorText.textContent = '';
    };
    const showViewer = () => {
        welcome.classList.add('hidden');
        wrap.classList.remove('hidden');
        // The renderer sizes its canvas from clientWidth; while #wrap was
        // hidden that was 0, so nudge it now that the layout is real.
        window.dispatchEvent(new Event('resize'));
    };
    const startSession = (fileName, loaded, reloader) => {
        if (session) {
            try {
                session.persistNow();
            }
            catch {
                // best-effort flush of the outgoing session
            }
        }
        clearError();
        const next = new WebFlowSession(loaded, fileName, {
            post: (msg) => bus.postToRenderer(msg),
            copyText,
            downloadPng,
            storage: storageFor(`jsonFlowViewer.web.${fileName}:${loaded.fileSize}`),
            reload: reloader,
        });
        session = next;
        currentFileEl.textContent = fileName;
        showViewer();
        if (rendererReady) {
            next.onReady();
        }
    };
    const indexText = (name, text, isJsonl, fileSize) => ({
        text,
        index: isJsonl ? buildJsonlIndex(text) : buildJsonIndex(text),
        isJsonl,
        isGz: name.toLowerCase().endsWith('.gz'),
        fileSize,
    });
    const loadFile = async (file) => {
        if (!acceptsFileName(file.name)) {
            showError(`"${file.name}" is not a .json, .jsonl, .json.gz or .jsonl.gz file.`);
            return;
        }
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const loadedText = await loadFileText(file.name, bytes, file.size);
            const build = () => indexText(file.name, loadedText.text, loadedText.isJsonl, file.size);
            startSession(file.name, build(), async () => {
                // A File is a snapshot; re-reading it is the closest a browser tab
                // gets to the extension's reload-from-disk.
                const again = new Uint8Array(await file.arrayBuffer());
                const reloaded = await loadFileText(file.name, again, file.size);
                return indexText(file.name, reloaded.text, reloaded.isJsonl, file.size);
            });
        }
        catch (err) {
            showError(err instanceof FileLoadError
                ? err.message
                : `Could not load "${file.name}": ${err instanceof Error ? err.message : String(err)}`);
        }
    };
    const loadSample = () => {
        const sample = generateSample();
        const build = () => indexText(sample.name, sample.text, false, sample.text.length);
        startSession(sample.name, build(), async () => build());
    };
    // Renderer -> host routing. The renderer posts { type: 'ready' } once at
    // startup, before any file exists; remember it and replay onReady into
    // each new session.
    bus.onRendererMessage((msg) => {
        if (msg.type === 'ready') {
            rendererReady = true;
            session?.onReady();
            return;
        }
        session?.handleMessage(msg);
    });
    // Page chrome wiring.
    $('btn-open').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (file) {
            void loadFile(file);
        }
    });
    $('btn-sample').addEventListener('click', () => loadSample());
    $('btn-sample-2').addEventListener('click', () => loadSample());
    $('btn-open-2').addEventListener('click', () => fileInput.click());
    $('load-error-close').addEventListener('click', () => clearError());
    // Drag & drop anywhere on the page.
    let dragDepth = 0;
    window.addEventListener('dragenter', (ev) => {
        ev.preventDefault();
        dragDepth++;
        overlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (ev) => {
        ev.preventDefault();
    });
    window.addEventListener('dragleave', (ev) => {
        ev.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) {
            overlay.classList.add('hidden');
        }
    });
    window.addEventListener('drop', (ev) => {
        ev.preventDefault();
        dragDepth = 0;
        overlay.classList.add('hidden');
        const file = ev.dataTransfer?.files?.[0];
        if (file) {
            void loadFile(file);
        }
    });
    // Theme: the renderer keys its palette off the vscode-light body class
    // and the --vscode-* variables defined in index.html; mirror the OS
    // colour scheme onto that class, live.
    const scheme = window.matchMedia('(prefers-color-scheme: light)');
    const applyScheme = () => {
        document.body.classList.toggle('vscode-light', scheme.matches);
    };
    applyScheme();
    scheme.addEventListener('change', applyScheme);
}
if (typeof document !== 'undefined') {
    main();
}
