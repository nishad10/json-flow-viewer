# Stress results

How far the index → display-model → layout pipeline goes, measured with
`scripts/stress.js` (each run in a child process; an OOM kills only that run).

## Test machine

- Date: 2026-12-20T21:40:18.328Z
- Node: v24.22.1 · linux x64
- CPU: AMD EPYC 9D25 126-Core Processor (4 cores visible)
- RAM: 7.8 GB total on a SHARED VM — a 16 GB desktop should
  reach further; treat these numbers as a floor, not the ceiling.

RSS is sampled after a forced GC at two points (after indexing, after the
initial view's model+layout); "peak RSS" is the larger sample. The whole
document is held in memory as source text plus flat index arrays.

## Wide — array of 6-key objects, each with a 7×9 numeric grid

| Target nodes | Actual nodes | File | Index | Model+layout (initial view) | Cards | Peak RSS | Search pass | Result |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 100,000 | 100,025 | 0.3 MB | 116 ms | 7 ms | 2 | 92 MB | 6 ms | ok |
| 500,000 | 500,040 | 1.6 MB | 1,051 ms | 18 ms | 2 | 157 MB | 23 ms | ok |
| 1,000,000 | 1,000,001 | 3.2 MB | 3,842 ms | 36 ms | 2 | 249 MB | 70 ms | ok |
| 2,500,000 | 2,500,038 | 8.0 MB | 25,281 ms | 97 ms | 2 | 437 MB | 162 ms | ok |
| 5,000,000 | 4,999,997 | 16.0 MB | 94,159 ms | 178 ms | 2 | 844 MB | 207 ms | ok |
| 10,000,000 | 9,999,992 | 32.0 MB | 483,564 ms | 477 ms | 2 | 1,745 MB | 336 ms | ok |

## JSONL — small records, 5 nodes per line under a synthetic root

| Target nodes | Actual nodes | File | Index | Model+layout (initial view) | Cards | Peak RSS | Search pass | Result |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 100,000 | 100,001 | 1.0 MB | 157 ms | 104 ms | 52 | 137 MB | 9 ms | ok |
| 500,000 | 500,001 | 5.2 MB | 590 ms | 182 ms | 52 | 285 MB | 54 ms | ok |
| 1,000,000 | 1,000,001 | 10.5 MB | 1,081 ms | 483 ms | 52 | 387 MB | 55 ms | ok |
| 2,500,000 | 2,500,001 | 26.6 MB | 3,101 ms | 1,325 ms | 52 | 688 MB | 193 ms | ok |
| 5,000,000 | 5,000,001 | 53.5 MB | 10,088 ms | 3,653 ms | 52 | 1,251 MB | 617 ms | ok |
| 10,000,000 | — | — | — | — | — | — | — | FAILED at process |

## Flat — one top-level array of integers

| Target nodes | Actual nodes | File | Index | Model+layout (initial view) | Cards | Peak RSS | Search pass | Result |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1,000,000 | 1,000,001 | 6.6 MB | 1,215 ms | 785 ms | 1 | 494 MB | 87 ms | ok |
| 2,500,000 | 2,500,001 | 18.0 MB | 1,961 ms | 2,168 ms | 1 | 962 MB | 426 ms | ok |
| 5,000,000 | 5,000,001 | 37.1 MB | 6,798 ms | 9,722 ms | 1 | 1,773 MB | 794 ms | ok |
| 10,000,000 | — | — | — | — | — | — | — | FAILED at process |

## Deep — 2,000 nested objects (fixed size)

| Target nodes | Actual nodes | File | Index | Model+layout (initial view) | Cards | Peak RSS | Search pass | Result |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 2,001 | 2,001 | 0.0 MB | 6 ms | 1 ms | 3 | 71 MB | 1 ms | ok |

## JSON summary

```json
{
  "machine": {
    "date": "2026-12-20T21:40:18.328Z",
    "node": "v24.22.1",
    "platform": "linux x64",
    "cpu": "AMD EPYC 9D25 126-Core Processor",
    "cores": 4,
    "totalRamGB": 7.8
  },
  "results": [
    {
      "shape": "wide",
      "target": 100000,
      "ok": true,
      "stage": "done",
      "nodes": 100025,
      "fileMB": 0.31552696228027344,
      "genMs": 18.096634,
      "indexMs": 116.320007,
      "rssAfterIndexMB": 91.4921875,
      "modelLayoutMs": 7.136911,
      "rssAfterModelMB": 91.6171875,
      "peakRssMB": 91.6171875,
      "searchMs": 5.846696,
      "searchTotal": 1299,
      "cards": 2,
      "error": null
    },
    {
      "shape": "wide",
      "target": 500000,
      "ok": true,
      "stage": "done",
      "nodes": 500040,
      "fileMB": 1.5858192443847656,
      "genMs": 32.058928,
      "indexMs": 1050.525765,
      "rssAfterIndexMB": 152.52734375,
      "modelLayoutMs": 18.485085,
      "rssAfterModelMB": 157.39453125,
      "peakRssMB": 157.39453125,
      "searchMs": 22.729671,
      "searchTotal": 6494,
      "cards": 2,
      "error": null
    },
    {
      "shape": "wide",
      "target": 1000000,
      "ok": true,
      "stage": "done",
      "nodes": 1000001,
      "fileMB": 3.179197311401367,
      "genMs": 78.734903,
      "indexMs": 3841.996257,
      "rssAfterIndexMB": 236.921875,
      "modelLayoutMs": 36.003913,
      "rssAfterModelMB": 249.453125,
      "peakRssMB": 249.453125,
      "searchMs": 70.439044,
      "searchTotal": 12987,
      "cards": 2,
      "error": null
    },
    {
      "shape": "wide",
      "target": 2500000,
      "ok": true,
      "stage": "done",
      "nodes": 2500038,
      "fileMB": 7.979887962341309,
      "genMs": 210.652265,
      "indexMs": 25280.951318,
      "rssAfterIndexMB": 402.17578125,
      "modelLayoutMs": 97.097435,
      "rssAfterModelMB": 436.7265625,
      "peakRssMB": 436.7265625,
      "searchMs": 161.516923,
      "searchTotal": 32468,
      "cards": 2,
      "error": null
    },
    {
      "shape": "wide",
      "target": 5000000,
      "ok": true,
      "stage": "done",
      "nodes": 4999997,
      "fileMB": 15.980709075927734,
      "genMs": 372.11018,
      "indexMs": 94159.230288,
      "rssAfterIndexMB": 818.60546875,
      "modelLayoutMs": 178.39519,
      "rssAfterModelMB": 844.42578125,
      "peakRssMB": 844.42578125,
      "searchMs": 207.175652,
      "searchTotal": 64935,
      "cards": 2,
      "error": null
    },
    {
      "shape": "wide",
      "target": 10000000,
      "ok": true,
      "stage": "done",
      "nodes": 9999992,
      "fileMB": 32.039581298828125,
      "genMs": 1284.629803,
      "indexMs": 483564.2472,
      "rssAfterIndexMB": 1700.203125,
      "modelLayoutMs": 477.214851,
      "rssAfterModelMB": 1744.62109375,
      "peakRssMB": 1744.62109375,
      "searchMs": 335.621871,
      "searchTotal": 129870,
      "cards": 2,
      "error": null
    },
    {
      "shape": "jsonl",
      "target": 100000,
      "ok": true,
      "stage": "done",
      "nodes": 100001,
      "fileMB": 1.0143804550170898,
      "genMs": 19.968831,
      "indexMs": 156.603246,
      "rssAfterIndexMB": 120.71484375,
      "modelLayoutMs": 103.75074,
      "rssAfterModelMB": 137.2734375,
      "peakRssMB": 137.2734375,
      "searchMs": 9.119623,
      "searchTotal": 20000,
      "cards": 52,
      "error": null
    },
    {
      "shape": "jsonl",
      "target": 500000,
      "ok": true,
      "stage": "done",
      "nodes": 500001,
      "fileMB": 5.156670570373535,
      "genMs": 95.982884,
      "indexMs": 589.648511,
      "rssAfterIndexMB": 273.62890625,
      "modelLayoutMs": 182.366565,
      "rssAfterModelMB": 284.78125,
      "peakRssMB": 284.78125,
      "searchMs": 54.172845,
      "searchTotal": 100000,
      "cards": 52,
      "error": null
    },
    {
      "shape": "jsonl",
      "target": 1000000,
      "ok": true,
      "stage": "done",
      "nodes": 1000001,
      "fileMB": 10.52526569366455,
      "genMs": 157.313251,
      "indexMs": 1080.905576,
      "rssAfterIndexMB": 373.1640625,
      "modelLayoutMs": 482.610231,
      "rssAfterModelMB": 386.5390625,
      "peakRssMB": 386.5390625,
      "searchMs": 54.702299,
      "searchTotal": 200000,
      "cards": 52,
      "error": null
    },
    {
      "shape": "jsonl",
      "target": 2500000,
      "ok": true,
      "stage": "done",
      "nodes": 2500001,
      "fileMB": 26.631054878234863,
      "genMs": 812.971013,
      "indexMs": 3101.143566,
      "rssAfterIndexMB": 676.90625,
      "modelLayoutMs": 1324.534395,
      "rssAfterModelMB": 687.77734375,
      "peakRssMB": 687.77734375,
      "searchMs": 193.072617,
      "searchTotal": 500000,
      "cards": 52,
      "error": null
    },
    {
      "shape": "jsonl",
      "target": 5000000,
      "ok": true,
      "stage": "done",
      "nodes": 5000001,
      "fileMB": 53.47403812408447,
      "genMs": 1977.90665,
      "indexMs": 10087.806458,
      "rssAfterIndexMB": 1199.9375,
      "modelLayoutMs": 3652.873502,
      "rssAfterModelMB": 1251.26171875,
      "peakRssMB": 1251.26171875,
      "searchMs": 617.062434,
      "searchTotal": 1000000,
      "cards": 52,
      "error": null
    },
    {
      "shape": "jsonl",
      "target": 10000000,
      "ok": false,
      "stage": "process",
      "nodes": 0,
      "fileMB": 0,
      "genMs": 0,
      "indexMs": 0,
      "rssAfterIndexMB": 0,
      "modelLayoutMs": 0,
      "rssAfterModelMB": 0,
      "peakRssMB": 0,
      "searchMs": 0,
      "searchTotal": 0,
      "cards": 0,
      "error": "child process failed (SIGABRT) — OOM or timeout"
    },
    {
      "shape": "flat",
      "target": 1000000,
      "ok": true,
      "stage": "done",
      "nodes": 1000001,
      "fileMB": 6.569758415222168,
      "genMs": 151.385242,
      "indexMs": 1214.881725,
      "rssAfterIndexMB": 270.48046875,
      "modelLayoutMs": 785.414576,
      "rssAfterModelMB": 494.06640625,
      "peakRssMB": 494.06640625,
      "searchMs": 87.261386,
      "searchTotal": 1,
      "cards": 1,
      "error": null
    },
    {
      "shape": "flat",
      "target": 2500000,
      "ok": true,
      "stage": "done",
      "nodes": 2500001,
      "fileMB": 18.013850212097168,
      "genMs": 255.175282,
      "indexMs": 1960.831409,
      "rssAfterIndexMB": 524.94140625,
      "modelLayoutMs": 2167.522625,
      "rssAfterModelMB": 961.5390625,
      "peakRssMB": 961.5390625,
      "searchMs": 425.645439,
      "searchTotal": 2,
      "cards": 1,
      "error": null
    },
    {
      "shape": "flat",
      "target": 5000000,
      "ok": true,
      "stage": "done",
      "nodes": 5000001,
      "fileMB": 37.08733654022217,
      "genMs": 1037.667857,
      "indexMs": 6798.236952,
      "rssAfterIndexMB": 1047.9765625,
      "modelLayoutMs": 9722.463064,
      "rssAfterModelMB": 1773.1171875,
      "peakRssMB": 1773.1171875,
      "searchMs": 793.890585,
      "searchTotal": 5,
      "cards": 1,
      "error": null
    },
    {
      "shape": "flat",
      "target": 10000000,
      "ok": false,
      "stage": "process",
      "nodes": 0,
      "fileMB": 0,
      "genMs": 0,
      "indexMs": 0,
      "rssAfterIndexMB": 0,
      "modelLayoutMs": 0,
      "rssAfterModelMB": 0,
      "peakRssMB": 0,
      "searchMs": 0,
      "searchTotal": 0,
      "cards": 0,
      "error": "child process failed (SIGABRT) — OOM or timeout"
    },
    {
      "shape": "deep",
      "target": 2001,
      "ok": true,
      "stage": "done",
      "nodes": 2001,
      "fileMB": 0.011445045471191406,
      "genMs": 0.054211,
      "indexMs": 5.527207,
      "rssAfterIndexMB": 68.00390625,
      "modelLayoutMs": 1.455433,
      "rssAfterModelMB": 71.12890625,
      "peakRssMB": 71.12890625,
      "searchMs": 0.812909,
      "searchTotal": 2000,
      "cards": 3,
      "error": null
    }
  ]
}
```
