# Routing, phone layout and raster implementation — 2 December 2026

Continued from checkpoint `20b49ec` on `codex/phone-view`, based on deployed revision `8b58d26`. Changes are implemented in the existing `/private/tmp/qtopo-phone-view` worktree. The local preview has been refreshed; the public `latest` and `stable` QTopo containers have not been updated by this work.

## Completed behavior

- Map and Routing use full-height phone layouts with a fully retractable drawer and accessible edge handle. Desktop retains the drawer and its own remembered open/closed state. Fullscreen restores the previous layout, releases only fullscreen owned by this control, and leaves dialogs usable.
- The elevation chart uses compact legend/controls, a single short status line and an expandable Details note. Phone charts start collapsed. Profile inspection and shared-waypoint scaling remain available.
- Moving an anchor reuses verified directed route legs and recalculates only affected joins. Settings, terrain, water, trail data, heatmap source and source revision invalidate retained work. Explicit Recalculate refreshes the route. Reuse observes the same search and memory bounds as new calculations.
- Multiple named Strava sources are configurable with `STRAVA_HEATMAP_SOURCES`. Display and routing select independently. **Global + personal heatmaps** includes global and every enabled personal source; overlapping opacity accumulates as `1 - product(1 - alpha)`, so two 156-alpha traces become 217. Additional personal owners join automatically. Each source/combination has separate cache/provenance identity; upstream credentials and URLs are not published in the catalog. Personal empty black PNGs become transparent, and a failed component never becomes a successful partial combined tile.
- Faint, thin traces accumulate evidence along up to 16 raw-connected pixel steps in each direction, requiring transverse contrast and support on both sides. Strength increases with supported length and opacity; uniform haze and isolated speckles are not promoted. Thin traces receive limited sampling support, and short aligned breaks may be recovered using measured evidence on both sides. Inferred pixels cannot grow further bridges or grant a steep-slope exception. Processing and routing share the same sampler.
- Automatic raster always uses the automatic vector cartography instead of switching to standalone regional styles at large rendering boundaries. World basemaps have an opaque background. True hillshade/label overlays retain transparency. Cache revisions invalidate the previous automatic renders.
- QLD/NSW common borders use the single dark short-dashed QLD stroke; other NSW and ACT borders remain. Overview ocean, label hierarchy, NSW road widths/colours and Victoria colours are harmonized. Generated overview context is excluded from editable profile exports.

## Validation

The final integrated Node 24 suite passed: **809 passing, 8 conditional native/environment skips, 817 total**. Separate native heatmap checks passed 13/13 plus endpoint checks; the CI container workflow now runs the native source, composition and server tests explicitly.

Native rendering checks passed for five basemap presets at three locations (WA/Gaia overview, Queensland and World), with every pixel fully opaque in all 15 tiles. Standalone World opacity, transparent hillshade/labels and split-layer recomposition also passed. Automatic native layers match browser layer ordering and visibility. The isolated Docker smoke suite passed.

Browser checks covered Map and Routing at 390×844, 844×390 and 320×568, drawer hiding/reopening, fullscreen entry/exit, search, draft creation/cancellation, import dialog access, orientation changes and desktop collapse. Subsequent checks verified the personal source selectors and compact recorded-profile display. These are browser viewport checks, not physical-device testing.

Actual personal Strava responses were verified at zooms 9 and 15, including distinct all/foot results, source/revision headers and opaque-black empty-tile normalization. A real combined tile had 41 reinforced overlap pixels and zero mismatches against the accumulation formula. The existing proxy session was reused without copying credentials into the repository.

Independent routing review exercised 64 rotated parallel-trace cases and 16 dead ends; inferred bridges kept separate traces apart. Actual crossing-score probes correctly charged one departure. Faint-curve routing, with and without smoothing, stayed on a one-pixel trace through its supported short break. Raw heat data and the measured-only slope exception remained unchanged.

## Preview and operation

- Preview: `http://127.0.0.1:8794/`, Routing at `/routing/`.
- Preview source snapshot: `/private/tmp/qtopo-preview-active-border-v2`.
- All three study jobs and their asset revisions were preserved. The Mount Lindesay one-sheet contour override remains unchanged; statewide release defaults remain unchanged.
- Preview backup: `/private/tmp/qtopo-preview-before-personal`, with the earlier container retained stopped as `qtopo-local-preview-before-personal`.
- A separate personal proxy, `qtopo-strava-personal`, runs on the server using the existing cookie-file mount. It has an internal Docker address and server-loopback port 9881, with no public port binding. The local preview reaches it through an SSH forward on local port 18881. That forward must be running for preview personal tiles to load.
- No friend account/ACL interface or GPX collection service was added. Those were deferred while prioritizing live Strava. The current upstream proxy uses one session and target per instance, so additional owners currently need separate proxies configured as named sources. A future multi-account proxy can retain the same tile interface and consolidate those proxies into one container.

## Remaining source limitations

QLD's actual zoom-2 vector tile contains border, sand, urban polygons and sea, but no settlement or road features. Zoom 3 adds settlements; no style-only change can display features absent from those source tiles. The bounded World overview supplement adds water/vegetation only, as previously agreed. Canadian source research remains in `western-canada-topo-dem-sources.md`; no Canadian provider was implemented.

### December 3 interface follow-up

- Add waypoint chooses the insertion leg with the least added straight-line ground distance, including A and B. Free placement, GPX snapping, automatic names and undo remain available. Placement prompts are concise; confirmation fits its text and clears after 2.2 seconds.
- Search is a single 80% opaque white field with floating results, Enter submission and an inline clear control.
- Hillshade details sit inside Server activity. NSW contour preparation is shown on Status; publication watchers still refresh map data.
- Start and End share a two-column row when space permits. Double-clicking prepared terrain in Routing adds a smart waypoint using the current placement mode; Map retains double-click zoom. A double-click during explicit placement adds only one stop.
- Strava smoothing now checks following history per proposed vertex move, propagating until the accepted downstream state rejoins. A newly charged departure rejects that move instead of discarding all valid rounding in the waypoint leg. Final full-leg departure and stream-crossing checks remain. Replayed the reported Barney trace area with actual DEM and heat pixels: the previous smoother moved 0 of 88 vertices after its all-leg rollback; the corrected path moved 39 (maximum 2.26 m), retained zero departures, and reduced weighted cost. The separate off-trail crop retained its existing 68 checked moves. Added delayed-departure and incremental/full-repricing regression tests and repository development instructions in `AGENTS.md`.

- Follow-up refinement jointly straightens bounded 8/4/2-edge spans before averaging. This removes grid direction bias without a finer search or unchecked splines. Removed hidden local grade/gully-difference vetoes; selected limits and weighted costs still govern changed segments. Numbered map waypoints support right-click removal through the existing removal/undo path. Search grid spacing is editable (1–200 m) with Auto reset; one shared grid planner supplies actual dimensions to UI, search and memory admission.

- Manual search spacing now bypasses the Auto area cap. Large manual grids use lazily allocated 256-cell pages under an explicit numeric-memory budget; failures never silently coarsen the requested resolution. The UI reports actual spacing and the DEM minimum. A 1 m replay over the full 70,402,944-cell Barney dataset solved a 428 m route in 0.73 s after 0.16 s initialization, with a paged search and unchanged 1-cell stride.
- Profiled the same roughly 2.7 km Barney leg at 6 m: terrain-only took 1.38 s / 62,702 expansions; Strava with exit cost disabled took 3.46 s / 85,094; full Strava took 6.56 s / 214,499. A fixed 4 MiB directed switchback-edge memo reduced the full-Strava replay to 5.40 s with a deeply identical result. Edge evaluation dominated the profile; this is a measured local replay, not a universal speed guarantee.
- No visibility-based solver pause was found: searches run synchronously in workers and leg dispatch uses messages. Plain-HTTP asset hashing now yields through scheduler/message tasks instead of chained timers. This does not bypass Chrome page freezing. A true hidden-tab solver pause remains unconfirmed.
- Validation: 1,169 JavaScript tests passed, 8 skipped, no failures. Browser checks covered right-click removal with undo, manual 1 m and 8 m spacing, and Auto reset. Native/container checks remain part of release CI.

## Planned: Backroad Status / Service Road Atlas (BC)

- [ ] **Road conditions overlay.** Add an opt-in layer to QTopo Map and Routing for British Columbia, independent of the base map and route costs. Fetch tiles on demand through QTopo’s cache, then let MapLibre render the unchanged vectors. Keep commercial provider approval separate from noncommercial testing. Use the provider's [vector tiles](https://backroadstatus.com/developer/docs/tiles.html) for condition-coloured road segments and markers for gates, bridges and impasses. Use each tile's stable path ID to link to the source road page and show the reported condition and last update, including explicit unknown and stale states. Tiles can lag the site by up to 24 hours; no report is not evidence of passability or legal access.
- [ ] **Road details on click.** Keep the overlay and source links usable without account linking. For in-app details, use the [user-delegated REST API](https://backroadstatus.com/developer/docs/rest-api.html) on demand: `GET /paths/{id}` for road geometry/features and paginated `GET /bulletins?pathId=…` for dated reports. Register QTopo and use per-user OAuth with PKCE and `bulletins:read` only. Keep tokens out of URLs, logs and shared caches. Bound requests and handle rate limits, expiry and upstream outages without blocking the map or routing. The separate [Data API](https://backroadstatus.com/developer/docs/data-api.html) only lists reports created by the integrating app; it is not a regional feed.
- [ ] **Verify before enabling.** Check a BC road with recent reports and a road with no reports, including path matching, freshness labels and source links, on desktop and phone. Test signed-out, expired/revoked, offline and rate-limited cases. Confirm unchanged basemaps and route results. No report submission, automatic detours, bulk data replication or Gaia raster-overlay work in this first pass.
