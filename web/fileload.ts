/**
 * File loading for the web host (Phase W1). Pure helpers — no DOM access —
 * so they are unit-testable under Node: filename classification (mirrors
 * src/extension.ts readAndIndex), gzip decompression via the web-standard
 * DecompressionStream, UTF-8 decoding, and the size guard that keeps the
 * page honest about the in-page string limit instead of crashing the tab.
 */

/** Decompressed-text ceiling, in UTF-16 code units (JS string chars). */
export const MAX_TEXT_CHARS = 512 * 1024 * 1024;

/** Byte ceiling applied while streaming a gzip payload out. */
export const MAX_DECOMPRESSED_BYTES = 1024 * 1024 * 1024;

export class FileLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileLoadError';
  }
}

export interface FileKind {
  isGz: boolean;
  isJsonl: boolean;
}

/** Same classification rule as the extension host: strip .gz, then .jsonl. */
export function classifyFileName(name: string): FileKind {
  const lower = name.toLowerCase();
  const isGz = lower.endsWith('.gz');
  const inner = isGz ? lower.slice(0, -3) : lower;
  return { isGz, isJsonl: inner.endsWith('.jsonl') };
}

/** Extensions the picker / drop zone accept. */
export function acceptsFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.json') ||
    lower.endsWith('.jsonl') ||
    lower.endsWith('.json.gz') ||
    lower.endsWith('.jsonl.gz')
  );
}

export interface LoadedText {
  text: string;
  isJsonl: boolean;
  isGz: boolean;
  /** Size of the file as picked (compressed size for .gz), for state keys. */
  fileSize: number;
}

/**
 * Decompress gzip bytes with DecompressionStream, aborting as soon as the
 * output passes maxBytes so a zip bomb surfaces as a clean error rather
 * than an out-of-memory tab.
 */
export async function gunzipBytes(
  bytes: Uint8Array,
  maxBytes: number = MAX_DECOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new FileLoadError(
      'This browser does not support gzip decompression (DecompressionStream is missing). ' +
        'Try a current Chrome, Edge, Firefox or Safari, or decompress the file first.',
    );
  }
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FileLoadError(
        `That file decompresses to more than ${Math.round(maxBytes / (1024 * 1024))} MB. ` +
          'The web version holds the whole document in memory, so very large files belong in the VS Code extension.',
      );
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Turn picked-file bytes into document text, applying the .gz / .jsonl
 * classification and the string-size guard. Throws FileLoadError with a
 * user-facing message on every expected failure.
 */
export async function loadFileText(
  name: string,
  bytes: Uint8Array,
  fileSize: number = bytes.byteLength,
): Promise<LoadedText> {
  const { isGz, isJsonl } = classifyFileName(name);
  let raw = bytes;
  if (isGz) {
    try {
      raw = await gunzipBytes(bytes);
    } catch (err) {
      if (err instanceof FileLoadError) {
        throw err;
      }
      throw new FileLoadError(
        `Could not decompress "${name}" — it does not look like a valid gzip file.`,
      );
    }
  }
  const text = new TextDecoder('utf-8').decode(raw);
  if (text.length > MAX_TEXT_CHARS) {
    throw new FileLoadError(
      `That file is ${text.length.toLocaleString()} characters of text — over the ` +
        `${MAX_TEXT_CHARS.toLocaleString()}-character limit for holding a document in a browser tab. ` +
        'The VS Code extension streams from disk instead; open it there.',
    );
  }
  return { text, isJsonl, isGz, fileSize };
}
