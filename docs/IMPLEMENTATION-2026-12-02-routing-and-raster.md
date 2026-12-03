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
