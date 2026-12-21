/**
 * The "Try a sample file" document (Phase W1): a deterministic, generic
 * JSON document built in-page — nested objects, a wide array of records,
 * a numeric grid (renders as a heatmap), long strings, booleans, nulls.
 * Nothing about it is shaped like any particular user's data; it exists
 * to show the card model, chunking and heatmaps at a few thousand nodes.
 * A seeded PRNG keeps it identical on every load (and in tests).
 */
/** Small deterministic PRNG (LCG) — stable across runs and platforms. */
export function seededRandom(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}
const CATEGORIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
const STATUSES = ['ok', 'warn', 'error', 'idle'];
export function generateSample() {
    const rand = seededRandom(20261220);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const records = [];
    for (let i = 0; i < 240; i++) {
        records.push({
            id: i + 1,
            name: `record-${String(i + 1).padStart(3, '0')}`,
            category: pick(CATEGORIES),
            status: pick(STATUSES),
            value: Math.round(rand() * 10000) / 100,
            active: rand() > 0.35,
            tags: ['sample', pick(CATEGORIES), `batch-${Math.floor(i / 40)}`],
            metrics: {
                score: Math.round(rand() * 100),
                latencyMs: Math.round(rand() * 900) + 12,
                retries: Math.floor(rand() * 4),
            },
            note: i % 37 === 0 ? null : `entry ${i + 1} of the sample export`,
        });
    }
    const grid = [];
    for (let r = 0; r < 16; r++) {
        const row = [];
        for (let c = 0; c < 24; c++) {
            row.push(Math.floor(rand() * 20));
        }
        grid.push(row);
    }
    const doc = {
        dataset: 'json-flow-viewer sample',
        generated: '2026-12-20T00:00:00.000Z',
        description: 'A synthetic document with a bit of everything: nested configuration, a wide ' +
            'array of near-identical records (expand it and watch the chunking pager), a ' +
            'numeric grid that renders as a heatmap, long strings for the inspector, and a ' +
            'small ragged array that earns a shape warning. Generated locally in your ' +
            'browser — no file was uploaded anywhere, which is rather the point.',
        config: {
            version: 3,
            region: 'local',
            limits: { maxItems: 1000, timeoutMs: 30000, retries: { count: 3, backoff: 'exponential' } },
            features: { search: true, heatmaps: true, walkMode: true, experimental: false },
        },
        records,
        grid,
        ragged: [
            [1, 2, 3],
            [4, 5],
            [6, 7, 8, 9],
        ],
        tree: {
            name: 'root',
            children: [
                {
                    name: 'branch-a',
                    children: [
                        { name: 'leaf-a1', size: 12 },
                        { name: 'leaf-a2', size: 7 },
                    ],
                },
                { name: 'branch-b', children: [{ name: 'leaf-b1', size: 3 }] },
                { name: 'branch-c', children: [] },
            ],
        },
    };
    return { name: 'sample.json', text: JSON.stringify(doc, null, 2) };
}
