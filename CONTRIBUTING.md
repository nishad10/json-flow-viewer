# Contributing

Thanks for your interest in JSON Flow Viewer. This is a small project; the
flow below keeps it easy to review and release.

## Setup

Prerequisites: Node.js 22 (see `.nvmrc`; Node 20 also works) and VS Code for
manual testing.

```bash
git clone https://github.com/nishad10/json-flow-viewer
cd json-flow-viewer
npm ci
```

To try the extension, open the repo in VS Code and press `F5` (Extension
Development Host), then run **JSON Flow: Open as Flowchart** on any `.json`
or `.jsonl` file.

## Before you open a PR

Run the full local gate — the same one CI runs:

```bash
npm run check   # lint + format check + typecheck/compile + unit tests
```

Other useful scripts:

- `npm test` — unit tests only (indexer / model / layout / search / profile / diff)
- `npm run test:e2e` — VS Code smoke test (downloads a VS Code build; on Linux run under `xvfb-run -a`; in restricted root sandboxes where tar cannot chown, prefix `TAR_OPTIONS=--no-same-owner`)
- `npm run bench` / `npm run stress` — performance benchmarks (stress is slow; see STRESS.md)
- `npm run format` — apply Prettier formatting
- `npm run build:web` — build the web version into `web/dist/`; the GitHub Pages site is served from `docs/`, so after a web change copy the contents of `web/dist/` into `docs/` and commit both (the screenshots in `docs/images/` are kept by hand, not generated)

## Branch / PR flow

- Branch off `main` (`feat/…`, `fix/…`), keep PRs focused, and describe the
  user-visible change. CI must be green (Linux/Windows/macOS × Node 20/22,
  plus the e2e smoke job) before merge.
- Add or update unit tests for behaviour changes in the pure modules
  (`src/indexer.ts`, `src/model.ts`, `src/layout.ts`, `src/search.ts`,
  `src/profile.ts`, `src/diff.ts`, `src/state.ts`) — they are deliberately
  headless-testable.
- Add a `CHANGELOG.md` entry under **Unreleased**.

## Releasing (maintainers)

1. Move the Unreleased notes into a new `## [x.y.z]` section and bump
   `version` in `package.json`.
2. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The release workflow builds and tests the VSIX, creates a GitHub Release
   with notes from CHANGELOG.md, and publishes to the VS Code Marketplace
   (`VSCE_PAT` secret) and Open VSX (`OVSX_PAT` secret) — each publish step
   skips itself with a log notice if its secret is not configured.
