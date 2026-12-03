# Working on QTopo

QTopo is a Node 24 tile server and browser map, with terrain routing at `/routing/`.
Read the relevant existing code and tests before changing behavior. Use the active
checkout/worktree; preserve unrelated changes and never replace a user's saved
studies, recordings, browser reviews, or container settings while testing.

## Where to work

- `server.js`, `lib/`: HTTP services, providers, raster rendering, caches, resource
  admission, and server status.
- `public/`: main map and shared navigation, search, overlays, and map controls.
- `tools/route-review/`: routing UI, browser workers, route costs, heatmap
  processing, waypoint editing, and elevation profiles.
- `scripts/`: terrain/study preparation, contour processing, maintenance, and
  smoke checks. Python preparation uses GDAL; native rendering needs the image's
  graphics libraries and Xvfb on Linux.
- `styles/`, `assets/`: cartography and generated map resources. Follow their
  README instructions when rebuilding assets.
- `test/`: JavaScript and Python regression tests.
- `.github/workflows/docker.yml`: authoritative release checks and publication.
- `README.md` and `tools/route-review/README.md`: setup, configuration, routing
  behavior, and data contracts. Update the relevant documentation with changes.

## Development and verification

Use Node 24, matching `.nvmrc` and `package.json`. Keep dependencies pinned and
update the lockfile with dependency changes.

```sh
npm ci --ignore-scripts
npm test
node --test test/route-smoothing.test.js test/terrain-routing.test.js
```

The install without scripts supports ordinary JavaScript tests. It does not
prepare native graphics modules. Use the Docker image for native PNG/rendering,
GDAL, and contour checks; see the workflow for exact commands. Do not report
skipped native tests as passed. Run targeted tests while developing and the full
JavaScript suite before releasing a code change. Add regression coverage for
algorithmic bugs; use browser inspection for small layout changes rather than
tests that merely repeat CSS or markup.

For a local server with native dependencies available:

```sh
NSW_CONTOURS_ENABLED=0 DATA_DIR=/tmp/qtopo-dev node server.js
```

For a prepared routing pack, follow `tools/route-review/README.md` and
`scripts/run-route-review.sh`. Keep packs, studies, and disposable map caches in
separate directories. Independent containers must not share a writable live
cache. Disable statewide contour preparation in ordinary smoke containers.

Verify UI changes in the browser at desktop and relevant narrow widths. Preserve
the user's active map and edits; use a separate test tab/session where possible.
For routing fixes, compare raw and processed geometry, metrics, and constraints
on a reproducer. Screenshots alone cannot establish routing correctness.

## Routing constraints

- Required anchors are exact. Respect explicit straight-line overrides and
  preserve the marked, bounded exits for blocked anchors.
- Validate changed edges against native DEM coverage, slope limits, water, and
  enabled costs. Smoothing must not draw an unchecked cosmetic shortcut or make
  the displayed route disagree with exported GPX and metrics.
- GPX recordings are comparison data, not hidden guidance for computed routes.
- Display opacity, color, and layer visibility must not alter route calculations.
- Keep raw heat evidence separate from processed travel preference, especially
  for slope exceptions. Test faint traces alongside haze, isolated noise,
  parallel traces, gaps, and crossings when changing recognition.
- Keep worker memory admission bounded. Investigate actual search/state costs
  before increasing concurrency or memory limits. Preserve cancellation and
  reject stale worker results after edits.
- Native nodata remains missing coverage; never invent terrain to fill it.

## UI direction

Keep the map prominent and controls compact. Prefer short labels, restrained
feedback, and useful defaults. Search is a simple translucent field. Put
operational hillshade details under Server activity and NSW contour preparation
on Status. Keep implementation diagnostics out of ordinary route-editing flows.
Waypoint addition chooses visit order by the least added straight-line distance
between consecutive anchors; manual reordering remains available.

## Releases and operations

Normal changes use `codex/` branches and a reviewable PR. Check the final head's
required tests before merging. PR builds do not publish images. Successful
`master` builds publish `latest` and `sha-<commit>` only. Stable promotion is a
separate explicit user decision; never move `stable` or `fallback` as part of a
Latest update. Follow existing session authorization for merging/deployment;
this file does not independently authorize either or require repeat approval.

When deployment is authorized, verify the published image revision, use the
installation's saved container template/settings, and check `/healthz`,
`/readyz`, and affected pages afterward. Preserve persistent data and confirm
Stable is unchanged. Check for active study preparation before restarting a
container. Keep secrets, raw GPXs, private logs, and machine-specific temporary
paths out of commits. Do not clear caches or run broad benchmarks without a
task-specific reason and authorization.
