# Handover: phone layout and regional map styling

**Status: partial checkpoint, not ready for release.** The user asked to stop workers because usage was running low, collect unfinished tasks, and commit even if partial. All implementation workers were interrupted; do not assume their last running tests finished successfully. No changes from this checkpoint have been deployed.

## Where the work is

- Worktree: `/private/tmp/qtopo-phone-view`
- Branch: `codex/phone-view`
- Base / last deployed release: `8b58d26cb483ff2d53837c1d51c0bb0c288bb280`
- User checkout: `/Users/bcsinger/Documents/GitHub/qtopo-server`, clean `master` at that deployed release when handing over. It was deliberately not advanced to unfinished code.
- The checkpoint commit contains this document, all partial implementation, tests, generated boundary asset, and Canada research. Continue in the existing worktree or check out the remote checkpoint branch in a separate checkout.
- A temporary `node_modules` symlink was used for tests; it is not part of the commit. Installed dependencies exist at `/private/tmp/qtopo-contour-interval-review/node_modules`. Use Node 24 (`PATH=/opt/homebrew/bin:$PATH`).

## Latest user requirements

1. Phone website for both Map and Routing: map fills the screen; fullscreen control; panels slide fully offscreen with a small edge bar to reopen them. Keep desktop useful too.
2. Fix zoomed-out automatic-map boundary artifacts: QLD sea polygon shows a conspicuous cyan patch; border becomes broken/oversized around zoom 2.5.
3. QLD should match NSW's overview layer visibility at zoom 6 and below, and its city-label font hierarchy. Keep items available at zoom 2 and below.
4. Harmonize Victoria's palette with QLD/NSW. Fix NSW/QLD road colour and width changes at borders. Preserve QLD's detailed cartography as the reference.
5. Remove duplicate QLD/NSW common-border strokes. User specifically prefers the **darker, short-dashed red** stroke (QLD `State Border`, `#8b0000`, dash `[4,2]`).
6. Research the best vector topo basemaps and DEM sources for **British Columbia and Alberta**. Research only was performed; no Canadian providers were added.

User preferences: discuss meaningful design decisions before expensive work; use delegated workers; keep local checkout in sync with releases; preserve the local preview's small NSW catalogue. Do not publish the unfinished checkpoint just to make main match it.

## Implemented / partial pieces

### Shared phone controls and main map — mostly implemented

Files: `public/map-shell.mjs`, `public/map-shell.css`, `public/index.html`, `public/viewer.css`, `public/viewer.js`, `test/map-shell.test.js`.

- `attachMapShell()` controls the drawer, focus/inert state, separate phone/desktop saved preferences, fullscreen entry/exit and Escape handling.
- Native Fullscreen API is used when available; a CSS full-map mode remains usable when unsupported or denied. Exit restores prior drawer state. Dialog Escape is left to the dialog.
- Compact query is exported as `COMPACT_MAP_QUERY`: `(max-width:760px), (max-width:1000px) and (max-height:500px)` so landscape phones also use the drawer.
- Body classes: `map-panel-closed`, `map-fullscreen`, `map-shell-ready`. IDs: `map-panel`, `map-panel-toggle`, `map-fullscreen-toggle`. CSS `--map-panel-edge` positions the open drawer handle.
- Main map is `100dvh`, supports safe areas, keeps inputs at 16 px on phones, hides the drawer completely, and closes it when a place-search result is selected.
- Four functional unit tests passed: responsive preferences/focus, fallback fullscreen, native fullscreen exit, and a delayed fullscreen-request race. A later small ready-class/attribution change has not had a full suite run.
- Browser checked at 390×844, 844×390 and 320×568. Map rendered, edge handle reopened controls, fullscreen exited correctly, no horizontal page overflow, hidden drawer ended outside the viewport. Testing was in the in-app browser, not a physical iPhone or Android device.
- Remaining polish: MapLibre 6 starts compact attribution expanded until user interaction; it can cover the bottom of the phone map. `compact:true` alone does not start it minimized. Check supported behavior without hiding required attribution or depending on private MapLibre internals.

### Routing phone layout — **unfinished blocker**

Files edited: `tools/route-review/index.html`, `review.mjs`, new `routing-layout.mjs`; aliases added in `scripts/route-review-server.js` for the new module and shared shell files.

- Markup includes body/aside IDs, edge/fullscreen controls, and a drawer destination for the existing map tools.
- `attachRoutingLayout()` moves the *same* legend/search DOM into the drawer on compact screens, restores it on desktop, collapses the phone elevation profile by default, and preserves desktop profile state.
- Review hooks close the drawer for endpoint/waypoint picking and drawing, open it for routing-settings jumps, and dispose handlers with the map.
- **`review.css` is not yet changed.** It still uses the old <=620 px vertically stacked map/sidebar layout. Thus routing is not phone-ready even though markup/JS is present.
- Finish CSS: 100dvh compact shell, overlay drawer, full offscreen transform, handle position, no document scrolling, safe areas, accessible scrollable sidebar. Preserve desktop columns while letting them collapse. Fullscreen should hide header, route status, map tools, elevation panel and coordinate/coverage readouts; retain edge/exit controls and attribution. Check dialogs above the drawer.
- Check draft/new-study flow: the header and editor must remain reachable; map-picking controls should close the drawer only when appropriate. Check collapsed profile, tab scroll, route-settings jump and search after orientation changes.
- Routing layout tests and browser verification were not completed.

### Regional boundaries/ocean — implemented, not fully verified

Files: `lib/regional-boundary-style.js`, `lib/combined-style.js`, `lib/vector-regions.js`, `assets/nsw-other-state-borders.geojson`, generator `scripts/build-nsw-border-lines.js`, `test/regional-boundary-style.test.js`.

- QLD's native dark dashed State Border owns the common border. It is placed above both states' fills, with reduced low-zoom width.
- NSW Border features lack classification attributes, so the shared border cannot be removed by a simple style filter. The automatic map instead uses a static ~365 KB asset derived from existing ABS vertices for NSW's SA/Victoria and ACT boundaries, omitting the QLD duplicate.
- Only the exact QLD `State Border` line is exempted from regional geometric clipping, because native survey geometry differs slightly from the ABS ownership polygon and clipping broke the stroke into pieces. All land/water/road/contour masks remain in force.
- Automatic marine fills are normalized to a common QLD sea colour; World supplies ocean below zoom 3. Explicit QLD views should retain their own ocean. Reef geometry and PNG exclusion masks were intended to remain unchanged.
- Agent reported implementation complete and focused tests running when stopped; final test result was not collected. **No visual verification of the new style yet.** Check zoom 2.5, both sides of zoom 3, zoom 5, PNG/Torres Strait, reefs, and NSW southern/ACT boundaries. Inspect source/cache revision handling and border seam continuity.

### Roads / Victoria / low-zoom QLD — implemented with a **known regression blocker**

Files: `lib/style-harmony.js`, `lib/styles.js`, `lib/low-zoom-style.js`, `test/style-harmony.test.js`, `test/low-zoom-style.test.js`.

- NSW roads were approximately twice the width of equivalent selected QLD roads (z13 primary: 5.6/7.5 px versus 2.8/3.75 px fill/casing). Semantic road classes now copy QLD paint curves, preserving bridge/tunnel distinctions and offsets.
- VIC land, water, park and road palette is mapped toward QLD's maintained styles.
- Actual QLD z5 source tiles contain major roads but **no river or vegetation geometry**; z6 adds small-scale watercourses. Merely reducing minzoom cannot make missing data appear.
- User was told and root approved a bounded z<=6 World vector water/vegetation supplement clipped to QLD, with no World roads/labels and no extra detailed QLD tile pyramid. Existing World cache contains the needed geography. Generated context fills are inserted after opaque base fills and before detail. QLD detail at z7+ is intended to remain unchanged.
- Initial focused run was 8/9; the ninth assertion incorrectly assumed every river layer lasted to z6 while one World source layer ends at z5. That assertion was fixed, but subsequent profile integration tests exposed a real issue.
- **Known unresolved issue:** editable profile export includes the generated World overview source; reimport normalizes all vector sources to QLD upstream. Last proposed fix: restrict generated overview context to maintained profiles, and strip its generated source/layers from editable exports, as is already done for generated relief. This needs a scoped `scripts/profiles.js` change plus regression tests. At stop, this proposed fix was not in the working diff. Verify rather than assuming it was completed.
- Recheck matching roads around longitude 149.54216, latitude -28.57622, zoom 12.4; low-zoom screenshot was around -25.18017,151.57624 at z5. Check Victoria explicitly; do not broaden automatic providers while fixing style.

### BC and Alberta research — complete

See `docs/western-canada-topo-dem-sources.md` for verified endpoints, licences, dates and caveats.

- Recommended shared topo: NRCan CBMT vector, including actual contours, trails, glaciers and woodland, under OGL-Canada.
- Provincial BC and Alberta vector basemaps exist; inspected provincial styles lack contours. BC has real vector hillshade but Access Only terms and a URL migration to resolve before rehosting. Alberta Basemap C has open provincial/federal terms.
- DEM: BC LidarBC plus federal HRDEM bare-earth DTM at 1–2 m where actually covered; MRDEM 30 m national fallback. AB open 25 m provincial DEM is another option; Altalis LiDAR15 is commercial.
- Do not download the 83.85 GB MRDEM national COG whole: use range/window extraction. HRDEM bbox matches may include large NoData areas; check actual coverage.
- Only metadata/style reads and lightweight HEAD checks were made; no providers, downloads or rendering integration were added.

## Validation and environment at stop

- `git diff --check` passed immediately before this handover.
- No full test suite, container/native smoke, final routing browser test or CI build has passed for this checkpoint. Do not represent this as a validated release.
- Workers `qld_terrain_router`, `route_overrides`, `study_jobs` were interrupted. BC research worker finished. No further implementation was requested from them.
- Temporary phone preview script: `/private/tmp/qtopo-phone-preview.cjs`, served port **18874**, now stopped. It served WIP frontend files and proxied the existing backend at 8794. It can be restarted with Node 24. A discarded port 8796 attempt failed because that port was already occupied; do not kill whatever owns it.
- The existing local container `qtopo-local-preview` on **8794** was not refreshed for this work. Its one-sheet Mount Lindesay override remains `/private/tmp/qtopo-preview-active-border-v2/nsw-contours-catalog.json`.
- Prior refresh helper `/private/tmp/qtopo-refresh-current.py` still points to the **old** worktree. Before reusing it, change its source deliberately, include the new NSW border asset in its asset-copy list, and retain its one-sheet assertion. Never copy the full release catalogue over the preview override.
- In-app browser was used for testing. Temporary viewport override was reset. No browser manual takeover is pending.

## Resume order

1. Inspect this checkpoint and complete routing CSS / integration.
2. Fix generated overview source export/import; verify maintained versus custom profile behavior.
3. Run focused shell/routing-layout, boundary/clipping, style/profile tests. Then full `npm test` with Node 24. Add meaningful missing regressions; avoid tests that only mirror CSS text.
4. Refresh the local preview only after those checks; preserve all study data and the one-sheet contour override. Verify actual map/routing phone views, fullscreen, search, form access, portrait/landscape, desktop collapse, and the user-reported map locations/zooms.
5. Once ready, commit the completed changes, push release/master per the user's continuing authorization, wait for Test/build/publish success, sync the clean user checkout. Do not force-push or discard local edits.
6. If updating Unraid again, use its saved `qtopo-server-latest` template and supported updater, verify image revision/health and config preservation, and leave stable untouched.

## Last known good deployment (preserve)

- Unraid SSH: `root@tower.local`, trusted existing host key, BatchMode works. Do not read private keys or print full container environment/template (they can contain credentials).
- `qtopo-server-latest`: `docker.io/pkai3/qtopo-server:latest`, port **9877 -> 8080**, network `homelab-proxy`, 6 GiB RAM, 12 CPU limit, `/mnt/user/appdata/qtopo-server-latest:/data`, restart unless-stopped.
- Deployed revision `8b58d26cb483ff2d53837c1d51c0bb0c288bb280`, digest `sha256:8061fa7f1120c7084fab93e85265c9589dc2fae6ce9d9aaef497e506e9a24ee9`, healthy. API confirmed **343/343 NSW sheets ready**.
- The full statewide release default was restored in that release. Keep it; only local preview is bounded.
- Stable remains unchanged on 9878.
- Native updater: `/usr/local/emhttp/plugins/dynamix.docker.manager/scripts/update_container qtopo-server-latest`. It pulls then recreates from `/boot/config/plugins/dockerMan/templates-user/my-qtopo-server-latest.xml`.
- Prior private config backup: `/mnt/user/appdata/qtopo-deployment-backups/20261202-8b58d26` (mode 600 files). Save another before a future update; compare settings without exposing secrets.
- Last successful release CI: https://github.com/pKai3/qtopo-server/actions/runs/46845791267

The user's final instruction for this checkpoint is to **stop and hand over**, not to finish or deploy it in this turn.
