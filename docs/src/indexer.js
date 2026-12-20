/**
 * Index-don't-parse JSON indexer (RESEARCH.md §6).
 *
 * A hand-written scanner walks the source text once and records, per node,
 * its byte offsets, type, depth and tree links in parallel arrays. It never
 * calls JSON.parse on the whole document and never builds an object graph,
 * so memory stays proportional to node count (a few dozen bytes per node in
 * flat arrays) instead of the 3–5x blow-up of a parsed object tree.
 *
 * Node ids are assigned in document (pre-order) order: a parent always has a
 * smaller id than any of its children, which the JSONL merger relies on.
 */
const PREVIEW_MAX = 80;
export class JsonIndex {
    /** Number of nodes in the index. */
    count = 0;
    parentId = [];
    depth = [];
    type = [];
    /** Object key, array index (as string), line key for JSONL roots, or null for the root. */
    key = [];
    /** Truncated decoded value for primitives; null for containers. */
    valuePreview = [];
    /** Inclusive start offset into the source text. */
    start = [];
    /** Exclusive end offset into the source text. */
    end = [];
    childCount = [];
    descendantCount = [];
    firstChildId = [];
    nextSiblingId = [];
    /** Internal: last child per node, for O(1) sibling linking while building. */
    lastChildId = [];
    /** Append a node, link it to its parent/siblings, and return its id. */
    addNode(parent, key, depth, type, start) {
        const id = this.count++;
        this.parentId.push(parent);
        this.depth.push(depth);
        this.type.push(type);
        this.key.push(key);
        this.valuePreview.push(null);
        this.start.push(start);
        this.end.push(start);
        this.childCount.push(0);
        this.descendantCount.push(0);
        this.firstChildId.push(-1);
        this.nextSiblingId.push(-1);
        this.lastChildId.push(-1);
        if (parent >= 0) {
            if (this.firstChildId[parent] === -1) {
                this.firstChildId[parent] = id;
            }
            else {
                this.nextSiblingId[this.lastChildId[parent]] = id;
            }
            this.lastChildId[parent] = id;
            this.childCount[parent]++;
        }
        return id;
    }
    /** Child ids of a node, in document order. */
    children(id) {
        const out = [];
        for (let c = this.firstChildId[id]; c !== -1; c = this.nextSiblingId[c]) {
            out.push(c);
        }
        return out;
    }
    hasChildren(id) {
        return this.childCount[id] > 0;
    }
    /** The exact source substring for a node. */
    slice(text, id) {
        return text.slice(this.start[id], this.end[id]);
    }
}
class Scanner {
    text;
    pos = 0;
    len;
    index = new JsonIndex();
    constructor(text) {
        this.text = text;
        this.len = text.length;
        if (this.len > 0 && text.charCodeAt(0) === 0xfeff) {
            this.pos = 1; // BOM: offsets stay relative to the original text
        }
    }
    fail(msg) {
        return new Error(`JSON index error at offset ${this.pos}: ${msg}`);
    }
    skipWs() {
        const t = this.text;
        let p = this.pos;
        while (p < this.len) {
            const c = t.charCodeAt(p);
            if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
                p++;
            }
            else {
                break;
            }
        }
        this.pos = p;
    }
    /** Read a string starting at the opening quote. Returns the decoded value. */
    readString() {
        const t = this.text;
        const start = this.pos; // at '"'
        // Fast path: find the closing quote, skipping escaped quotes.
        let j = start + 1;
        for (;;) {
            j = t.indexOf('"', j);
            if (j === -1) {
                this.pos = this.len;
                throw this.fail('unterminated string');
            }
            let backslashes = 0;
            let k = j - 1;
            while (k > start && t.charCodeAt(k) === 0x5c) {
                backslashes++;
                k--;
            }
            if (backslashes % 2 === 0) {
                break;
            }
            j++;
        }
        const rawEnd = j; // index of closing quote
        this.pos = j + 1;
        const backslashAt = t.indexOf('\\', start + 1);
        if (backslashAt === -1 || backslashAt > rawEnd) {
            return t.slice(start + 1, rawEnd);
        }
        // Slow path: decode escapes.
        let out = '';
        let p = start + 1;
        while (p < rawEnd) {
            const c = t.charCodeAt(p);
            if (c !== 0x5c) {
                out += t[p];
                p++;
                continue;
            }
            const esc = t.charCodeAt(p + 1);
            switch (esc) {
                case 0x22:
                    out += '"';
                    p += 2;
                    break;
                case 0x5c:
                    out += '\\';
                    p += 2;
                    break;
                case 0x2f:
                    out += '/';
                    p += 2;
                    break;
                case 0x62:
                    out += '\b';
                    p += 2;
                    break;
                case 0x66:
                    out += '\f';
                    p += 2;
                    break;
                case 0x6e:
                    out += '\n';
                    p += 2;
                    break;
                case 0x72:
                    out += '\r';
                    p += 2;
                    break;
                case 0x74:
                    out += '\t';
                    p += 2;
                    break;
                case 0x75: {
                    const hex = t.slice(p + 2, p + 6);
                    const code = parseInt(hex, 16);
                    out += Number.isNaN(code) ? '�' : String.fromCharCode(code);
                    p += 6;
                    break;
                }
                default:
                    out += t[p + 1] ?? '';
                    p += 2;
            }
        }
        return out;
    }
    /** Read a number / true / false / null token. Returns [tokenText, type]. */
    readPrimitiveToken() {
        const t = this.text;
        const start = this.pos;
        let p = start;
        while (p < this.len) {
            const c = t.charCodeAt(p);
            if (c === 0x2c ||
                c === 0x5d ||
                c === 0x7d || // , ] }
                c === 0x20 ||
                c === 0x09 ||
                c === 0x0a ||
                c === 0x0d) {
                break;
            }
            p++;
        }
        if (p === start) {
            throw this.fail(`unexpected character ${JSON.stringify(t[start])}`);
        }
        this.pos = p;
        const token = t.slice(start, p);
        const first = token.charCodeAt(0);
        let type = 'number';
        if (first === 0x74 || first === 0x66) {
            type = 'bool'; // true / false
        }
        else if (first === 0x6e) {
            type = 'null'; // null
        }
        return [token, type];
    }
    parse() {
        const stack = [];
        const idx = this.index;
        let rootDone = false;
        const finishValue = (id) => {
            // A node (primitive or just-closed container) has completed.
            if (stack.length === 0) {
                rootDone = true;
                return;
            }
            const top = stack[stack.length - 1];
            top.descSum += 1 + idx.descendantCount[id];
            top.phase = 'after';
        };
        const closeContainer = () => {
            const frame = stack.pop();
            this.pos++; // consume } or ]
            idx.end[frame.id] = this.pos;
            idx.descendantCount[frame.id] = frame.descSum;
            finishValue(frame.id);
        };
        /** Parse one value at the cursor and create its node. */
        const beginValue = (key) => {
            this.skipWs();
            if (this.pos >= this.len) {
                throw this.fail('unexpected end of input');
            }
            const parent = stack.length ? stack[stack.length - 1].id : -1;
            const depth = stack.length;
            const start = this.pos;
            const c = this.text.charCodeAt(this.pos);
            if (c === 0x7b) {
                // {
                const id = idx.addNode(parent, key, depth, 'object', start);
                this.pos++;
                stack.push({ id, kind: 'object', phase: 'key', pendingKey: null, descSum: 0 });
            }
            else if (c === 0x5b) {
                // [
                const id = idx.addNode(parent, key, depth, 'array', start);
                this.pos++;
                stack.push({ id, kind: 'array', phase: 'value', pendingKey: null, descSum: 0 });
            }
            else if (c === 0x22) {
                // "
                const value = this.readString();
                const id = idx.addNode(parent, key, depth, 'string', start);
                idx.end[id] = this.pos;
                idx.valuePreview[id] =
                    value.length > PREVIEW_MAX ? value.slice(0, PREVIEW_MAX) + '…' : value;
                finishValue(id);
            }
            else {
                const [token, type] = this.readPrimitiveToken();
                const id = idx.addNode(parent, key, depth, type, start);
                idx.end[id] = this.pos;
                idx.valuePreview[id] = token;
                finishValue(id);
            }
        };
        this.skipWs();
        if (this.pos >= this.len) {
            throw this.fail('empty document');
        }
        beginValue(null);
        while (!rootDone) {
            const top = stack[stack.length - 1];
            if (!top) {
                break;
            }
            if (top.kind === 'object') {
                if (top.phase === 'key') {
                    this.skipWs();
                    if (this.text.charCodeAt(this.pos) === 0x7d) {
                        closeContainer();
                    }
                    else {
                        if (this.text.charCodeAt(this.pos) !== 0x22) {
                            throw this.fail('expected object key');
                        }
                        top.pendingKey = this.readString();
                        this.skipWs();
                        if (this.text.charCodeAt(this.pos) !== 0x3a) {
                            throw this.fail('expected ":" after object key');
                        }
                        this.pos++;
                        top.phase = 'value';
                    }
                }
                else if (top.phase === 'value') {
                    beginValue(top.pendingKey);
                    top.pendingKey = null;
                }
                else {
                    // after
                    this.skipWs();
                    const c = this.text.charCodeAt(this.pos);
                    if (c === 0x2c) {
                        this.pos++;
                        top.phase = 'key';
                    }
                    else if (c === 0x7d) {
                        closeContainer();
                    }
                    else {
                        throw this.fail('expected "," or "}" in object');
                    }
                }
            }
            else {
                // array
                if (top.phase === 'value') {
                    this.skipWs();
                    if (this.text.charCodeAt(this.pos) === 0x5d) {
                        closeContainer();
                    }
                    else {
                        // Array element key = its index within the parent.
                        beginValue(String(idx.childCount[top.id]));
                    }
                }
                else {
                    // after
                    this.skipWs();
                    const c = this.text.charCodeAt(this.pos);
                    if (c === 0x2c) {
                        this.pos++;
                        top.phase = 'value';
                    }
                    else if (c === 0x5d) {
                        closeContainer();
                    }
                    else {
                        throw this.fail('expected "," or "]" in array');
                    }
                }
            }
        }
        this.skipWs();
        if (this.pos < this.len) {
            throw this.fail('trailing characters after document');
        }
        return idx;
    }
}
/** Build an index for a whole JSON document, without JSON.parse on it. */
export function buildJsonIndex(text) {
    return new Scanner(text).parse();
}
/**
 * Build an index for a JSONL document: a synthetic root whose children are
 * one subtree per line. Each line is parsed independently; blank lines are
 * skipped and a bad line becomes a single `error` leaf instead of failing
 * the whole file (per-line error isolation).
 */
export function buildJsonlIndex(text) {
    const out = new JsonIndex();
    const rootId = out.addNode(-1, null, 0, 'array', 0);
    out.end[rootId] = text.length;
    out.valuePreview[rootId] = null;
    let lineStart = 0;
    let lineNo = 0;
    const len = text.length;
    const handleLine = (lineText, start, end, no) => {
        if (lineText.trim() === '') {
            return;
        }
        const key = String(no);
        let sub;
        try {
            sub = buildJsonIndex(lineText);
        }
        catch (err) {
            const id = out.addNode(rootId, key, 1, 'error', start);
            out.end[id] = end;
            const msg = err instanceof Error ? err.message : String(err);
            out.valuePreview[id] = msg.length > PREVIEW_MAX ? msg.slice(0, PREVIEW_MAX) + '…' : msg;
            return;
        }
        // Merge the line's subtree. Sub-index ids are pre-order, so parents are
        // always merged before their children.
        const idMap = new Array(sub.count);
        for (let oldId = 0; oldId < sub.count; oldId++) {
            const oldParent = sub.parentId[oldId];
            const parent = oldParent === -1 ? rootId : idMap[oldParent];
            const nodeKey = oldParent === -1 ? key : sub.key[oldId];
            const newId = out.addNode(parent, nodeKey, sub.depth[oldId] + 1, sub.type[oldId], start + sub.start[oldId]);
            out.end[newId] = start + sub.end[oldId];
            out.valuePreview[newId] = sub.valuePreview[oldId];
            out.descendantCount[newId] = sub.descendantCount[oldId];
            idMap[oldId] = newId;
        }
    };
    while (lineStart <= len) {
        const nl = text.indexOf('\n', lineStart);
        const lineEnd = nl === -1 ? len : nl;
        lineNo++;
        handleLine(text.slice(lineStart, lineEnd), lineStart, lineEnd, lineNo);
        if (nl === -1) {
            break;
        }
        lineStart = nl + 1;
    }
    out.descendantCount[rootId] = out.count - 1;
    return out;
}
