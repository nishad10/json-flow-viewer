/**
 * Persistence shape + expansion-budget logic (v0.3 phase 1). Pure helpers
 * over JsonIndex / ViewState — headless-testable; extension.ts owns the
 * actual workspaceState reads/writes and the file watching.
 */
export function serializeState(state, extra) {
    return {
        version: 1,
        fileSize: extra.fileSize,
        expanded: [...state.expanded],
        rowsExpanded: [...state.rowsExpanded],
        chunkShown: [...state.chunkShown.entries()],
        heatOpen: [...state.heatOpen],
        orderMode: state.orderMode,
        focusRoot: state.focusRoot,
        bookmarks: extra.bookmarks.map((b) => ({ id: b.id, label: b.label })),
        camera: extra.camera ? { ...extra.camera } : null,
        selectedId: extra.selectedId,
    };
}
/** Loose structural validation — anything unexpected yields null. */
export function deserializeState(raw) {
    if (typeof raw !== 'object' || raw === null) {
        return null;
    }
    const r = raw;
    if (r.version !== 1 || typeof r.fileSize !== 'number') {
        return null;
    }
    const numArray = (v) => Array.isArray(v) ? v.filter((x) => typeof x === 'number') : [];
    const chunkShown = Array.isArray(r.chunkShown)
        ? r.chunkShown.filter((p) => Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number')
        : [];
    const bookmarks = Array.isArray(r.bookmarks)
        ? r.bookmarks
            .filter((b) => typeof b === 'object' &&
            b !== null &&
            typeof b.id === 'number' &&
            typeof b.label === 'string')
            .map((b) => ({ id: b.id, label: b.label }))
        : [];
    let camera = null;
    if (typeof r.camera === 'object' && r.camera !== null) {
        const c = r.camera;
        if (typeof c.x === 'number' && typeof c.y === 'number' && typeof c.zoom === 'number') {
            camera = { x: c.x, y: c.y, zoom: c.zoom };
        }
    }
    return {
        version: 1,
        fileSize: r.fileSize,
        expanded: numArray(r.expanded),
        rowsExpanded: numArray(r.rowsExpanded),
        chunkShown,
        heatOpen: numArray(r.heatOpen),
        orderMode: r.orderMode === 'small-first' ? 'small-first' : 'source',
        focusRoot: typeof r.focusRoot === 'number' ? r.focusRoot : -1,
        bookmarks,
        camera,
        selectedId: typeof r.selectedId === 'number' ? r.selectedId : null,
    };
}
/**
 * How many display cards a given expanded set produces under rootId.
 * A node is on screen when every ancestor is expanded; it becomes a card
 * when it is the root or a non-empty container. Node ids are pre-order, so
 * one pass in id order propagates visibility. (Pager cards are ignored —
 * they are a rounding error against any sane budget.)
 */
export function countDisplayCards(index, expanded, rootId = 0) {
    let count = 0;
    const onScreen = new Uint8Array(index.count);
    for (let id = 0; id < index.count; id++) {
        const parent = index.parentId[id];
        const visible = id === rootId || (parent >= 0 && onScreen[parent] === 1 && expanded.has(parent));
        onScreen[id] = visible ? 1 : 0;
        if (!visible) {
            continue;
        }
        const t = index.type[id];
        if (id === rootId || ((t === 'object' || t === 'array') && index.childCount[id] > 0)) {
            count++;
        }
    }
    return count;
}
function subtreeIds(index, rootId) {
    const out = new Set();
    const stack = [rootId];
    while (stack.length > 0) {
        const id = stack.pop();
        out.add(id);
        for (const c of index.children(id)) {
            stack.push(c);
        }
    }
    return out;
}
/**
 * "Expand to depth N": expanded = containers whose depth is within N
 * levels of rootId. If that would exceed the card budget, back off to the
 * largest depth that fits and report capped.
 */
export function expandToDepth(index, maxDepth, budget, rootId = 0) {
    const inScope = rootId === 0 ? null : subtreeIds(index, rootId);
    const baseDepth = index.depth[rootId];
    let best = {
        expanded: new Set(),
        depthUsed: 0,
        capped: true,
    };
    for (let d = 1; d <= maxDepth; d++) {
        const expanded = new Set();
        for (let id = 0; id < index.count; id++) {
            if (index.hasChildren(id) &&
                index.depth[id] < baseDepth + d &&
                (inScope === null || inScope.has(id))) {
                expanded.add(id);
            }
        }
        if (countDisplayCards(index, expanded, rootId) <= budget) {
            best = { expanded, depthUsed: d, capped: d < maxDepth };
        }
        else {
            break;
        }
    }
    return best;
}
/**
 * "Expand subtree": starting from the current expanded set, expand the
 * subtree rooted at subRootId one depth level at a time until the card
 * budget would be exceeded.
 */
export function expandSubtree(index, subRootId, budget, current, rootId = 0) {
    const expanded = new Set(current);
    if (!index.hasChildren(subRootId)) {
        return { expanded, capped: false };
    }
    // Subtree containers grouped by depth, shallowest first.
    const byDepth = new Map();
    for (const id of subtreeIds(index, subRootId)) {
        if (!index.hasChildren(id)) {
            continue;
        }
        const d = index.depth[id];
        const list = byDepth.get(d);
        if (list) {
            list.push(id);
        }
        else {
            byDepth.set(d, [id]);
        }
    }
    const depths = [...byDepth.keys()].sort((a, b) => a - b);
    let capped = false;
    for (const d of depths) {
        const trial = new Set(expanded);
        for (const id of byDepth.get(d)) {
            trial.add(id);
        }
        if (countDisplayCards(index, trial, rootId) <= budget) {
            for (const id of byDepth.get(d)) {
                expanded.add(id);
            }
        }
        else {
            capped = true;
            break;
        }
    }
    return { expanded, capped };
}
