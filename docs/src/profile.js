/**
 * Array profiling, predicate filtering and walk-mode helpers
 * (v0.3 phase 2). Pure functions over the JsonIndex — headless-testable;
 * extension.ts wires them to webview messages.
 *
 * Everything here is data-agnostic: a profile is computed from whatever
 * keys and values an array's items happen to have, and a predicate is
 * evaluated from the index structure (child links + value previews) —
 * never by JSON.parse-ing whole subtrees.
 */
/** Max children sampled for profile statistics. */
export const PROFILE_SAMPLE = 2000;
/** A value type must cover at least this share of a key's values before
 * the key is treated as that kind (below it the key is 'mixed'). */
const DOMINANT_SHARE = 0.8;
function numericStats(values) {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (const v of values) {
        if (v < min)
            min = v;
        if (v > max)
            max = v;
        sum += v;
    }
    return {
        min,
        max,
        avg: values.length > 0 ? sum / values.length : 0,
        sum,
        count: values.length,
    };
}
function topValues(values, cap = 5) {
    const counts = new Map();
    for (const v of values) {
        counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return [...counts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1))
        .slice(0, cap);
}
/** Summarize the values found at one key (or at primitive items). */
function summarizeValues(index, valueIds) {
    const byType = new Map();
    for (const id of valueIds) {
        const t = index.type[id];
        const list = byType.get(t);
        if (list) {
            list.push(id);
        }
        else {
            byType.set(t, [id]);
        }
    }
    let dominant = null;
    let dominantCount = 0;
    for (const [t, ids] of byType) {
        if (ids.length > dominantCount) {
            dominant = t;
            dominantCount = ids.length;
        }
    }
    if (dominant === null || dominantCount < valueIds.length * DOMINANT_SHARE) {
        return { kind: 'mixed' };
    }
    const ids = byType.get(dominant);
    if (dominant === 'number') {
        const nums = ids.map((id) => Number(index.valuePreview[id])).filter((v) => Number.isFinite(v));
        return nums.length > 0 ? { kind: 'number', numeric: numericStats(nums) } : { kind: 'mixed' };
    }
    if (dominant === 'string') {
        return {
            kind: 'string',
            top: topValues(ids.map((id) => index.valuePreview[id] ?? '')),
        };
    }
    if (dominant === 'bool') {
        let t = 0;
        let f = 0;
        for (const id of ids) {
            if (index.valuePreview[id] === 'true') {
                t++;
            }
            else {
                f++;
            }
        }
        return { kind: 'bool', boolCounts: { true: t, false: f } };
    }
    return { kind: 'other' };
}
/**
 * Profile an array's children: type mix, and either per-key statistics
 * (when the sampled children are mostly objects) or value statistics
 * (when they are mostly primitives). Statistics are computed over at most
 * `sampleCap` leading children; `sampled` reports when that cap kicked in.
 */
export function computeArrayProfile(index, arrayId, sampleCap = PROFILE_SAMPLE) {
    const itemCount = index.childCount[arrayId];
    const allKids = index.children(arrayId);
    const kids = allKids.slice(0, Math.max(0, sampleCap));
    const sampled = itemCount > kids.length;
    const typeMix = [];
    const mixPos = new Map();
    const objectIds = [];
    const primitiveIds = [];
    for (const kid of kids) {
        const t = index.type[kid];
        const pos = mixPos.get(t);
        if (pos === undefined) {
            mixPos.set(t, typeMix.length);
            typeMix.push({ type: t, count: 1 });
        }
        else {
            typeMix[pos].count++;
        }
        if (t === 'object') {
            objectIds.push(kid);
        }
        else if (t !== 'array') {
            primitiveIds.push(kid);
        }
    }
    const profile = {
        arrayId,
        itemCount,
        sampledCount: kids.length,
        sampled,
        typeMix,
        objectCount: objectIds.length,
    };
    if (objectIds.length > 0 && objectIds.length >= kids.length / 2) {
        // Union of keys in first-seen order, with the value ids per key.
        const keyOrder = [];
        const perKey = new Map();
        for (const objId of objectIds) {
            for (const childId of index.children(objId)) {
                const key = index.key[childId] ?? '';
                let list = perKey.get(key);
                if (list === undefined) {
                    list = [];
                    perKey.set(key, list);
                    keyOrder.push(key);
                }
                list.push(childId);
            }
        }
        profile.keys = keyOrder.map((key) => {
            const valueIds = perKey.get(key);
            const summary = summarizeValues(index, valueIds);
            return {
                key,
                present: valueIds.length,
                presencePct: objectIds.length > 0 ? Math.round((valueIds.length / objectIds.length) * 1000) / 10 : 0,
                kind: summary.kind,
                numeric: summary.numeric,
                top: summary.top,
                boolCounts: summary.boolCounts,
            };
        });
    }
    else if (primitiveIds.length > 0) {
        const summary = summarizeValues(index, primitiveIds);
        profile.primitive = {
            kind: summary.kind === 'other' ? 'mixed' : summary.kind,
            numeric: summary.numeric,
            top: summary.top,
            boolCounts: summary.boolCounts,
        };
    }
    return profile;
}
export const PREDICATE_OPS = [
    '=',
    '!=',
    '>',
    '<',
    '>=',
    '<=',
    'contains',
    'exists',
    'missing',
];
export function predicateLabel(pred) {
    const field = pred.field === null ? '(value)' : pred.field;
    if (pred.op === 'exists' || pred.op === 'missing') {
        return `${field} ${pred.op}`;
    }
    return `${field} ${pred.op} ${pred.value}`;
}
/** The child of `itemId` carrying `field`, or -1. Primitives have no fields. */
export function fieldNodeId(index, itemId, field) {
    if (index.type[itemId] !== 'object') {
        return -1;
    }
    for (const childId of index.children(itemId)) {
        if (index.key[childId] === field) {
            return childId;
        }
    }
    return -1;
}
/**
 * Compare a stored value preview against the predicate's input text.
 * Numeric comparison when BOTH sides parse as numbers; otherwise a plain
 * string comparison. Returns <0, 0 or >0.
 */
function comparePreview(preview, input) {
    const a = Number(preview);
    const b = Number(input);
    if (preview.trim() !== '' && input.trim() !== '' && Number.isFinite(a) && Number.isFinite(b)) {
        return a < b ? -1 : a > b ? 1 : 0;
    }
    return preview < input ? -1 : preview > input ? 1 : 0;
}
/**
 * Does one array item satisfy the predicate? The target is the item itself
 * (field null) or the item's child with that key. Containers only support
 * exists/missing — value comparisons against them are false. Note string
 * values are matched against their (80-char) index preview, so `contains`
 * cannot see past a long string's preview.
 */
export function matchesPredicate(index, itemId, pred) {
    const target = pred.field === null ? itemId : fieldNodeId(index, itemId, pred.field);
    if (pred.op === 'exists') {
        return target >= 0;
    }
    if (pred.op === 'missing') {
        return target < 0;
    }
    if (target < 0) {
        return false;
    }
    const t = index.type[target];
    if (t === 'object' || t === 'array') {
        return false;
    }
    const preview = index.valuePreview[target] ?? '';
    switch (pred.op) {
        case 'contains':
            return preview.toLowerCase().includes(pred.value.toLowerCase());
        case '=':
            return comparePreview(preview, pred.value) === 0;
        case '!=':
            return comparePreview(preview, pred.value) !== 0;
        case '>':
            return comparePreview(preview, pred.value) > 0;
        case '<':
            return comparePreview(preview, pred.value) < 0;
        case '>=':
            return comparePreview(preview, pred.value) >= 0;
        case '<=':
            return comparePreview(preview, pred.value) <= 0;
        default:
            return false;
    }
}
/** Child ids of an array that satisfy the predicate, in document order. */
export function filterArrayChildren(index, arrayId, pred) {
    return index.children(arrayId).filter((kid) => matchesPredicate(index, kid, pred));
}
// ---------------------------------------------------------------------------
// Walk mode (stepping through an array's items)
// ---------------------------------------------------------------------------
/** Step interval per speed label, in milliseconds. */
export const WALK_SPEED_MS = {
    '1x': 1000,
    '2x': 500,
    '4x': 250,
};
/** Clamp a walk ordinal into [0, count-1]; 0 for an empty list. */
export function clampWalkOrdinal(ordinal, count) {
    if (count <= 0 || !Number.isFinite(ordinal)) {
        return 0;
    }
    return Math.min(Math.max(0, Math.trunc(ordinal)), count - 1);
}
/** Move a walk ordinal by delta, clamped at both ends (no wrap). */
export function stepWalkOrdinal(ordinal, delta, count) {
    return clampWalkOrdinal(ordinal + delta, count);
}
