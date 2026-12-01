# Queensland terrain review

A private local map for three Queensland bushbash examples. It shows verified **1 m LiDAR** terrain, full original GPXs, editable sections, required waypoints, manually drawn alternatives and a provisional automated terrain attempt for every selected section.

The tool has its own Docker image and loopback server. Personal GPXs, DEMs and reviews stay outside Git and outside the image. Production QTopo and its release workflows are unchanged. Once the pack is prepared, the viewer makes no external map requests.

## Prepare the private pack

Requirements: Python 3, GDAL command-line tools and [Tippecanoe](https://github.com/felt/tippecanoe). The source folder must contain `{lizard-point,middle-ridge,barney-gwayala}-terrain/{elevation.tif,metadata.json}` and `trimmed/{id}-example.{gpx,json}`. Full originals are supplied separately or in `SOURCE/originals`. Inputs are deliberately not distributed with this repository.

```sh
python3 scripts/prepare-qld-review.py \
  --source /absolute/path/to/review-inputs \
  --originals /absolute/path/to/originals \
  --selections /absolute/path/to/selections.json \
  --output /absolute/path/to/qld-review-v2
```

The optional selections file maps each case ID to an array of `{ "id": "ridge", "name": "Ridge section", "start": 160, "end": 988 }`. Indices are inclusive, zero-based original GPX point indices. Without it, the earlier trim supplies the initial selection. To preserve reviews when expanding the same terrain crops, pass `--previous-pack /absolute/path/to/prior-pack`; preparation verifies original GPX identity and that the new bounds contain the old bounds before allowing migration.

Preparation verifies SHA-256, dimensions, affine transform, numeric export, survey lock and native 1 m source spacing. It rejects coarse/non-QLD data, missing/non-finite cells and mismatched full GPXs. Single exports and adjacent, aligned export mosaics are supported. It does not download terrain, modify inputs or overwrite an existing pack. All three cases must succeed before the output is published.

The pack contains numeric Float32 elevations, relief PNGs, full recorded coordinates/elevations, initial section ranges and 1 m interval contour tiles in MBTiles. Original segment breaks and gaps over 50 m are retained. GPX timestamps and local paths are excluded from served files. Source credits, licence, survey identity and checksums are retained. The EPSG:3857 exports have approximately 1.14 projected-metre cells, corresponding to about 1 ground metre in these areas; they are service exports rather than original survey grids.

Contours use `gdal_contour`. Tippecanoe simplifies only below maximum zoom; 1 m lines at z17–18 are unsmoothed. Tiles progressively show 50 m at z12–13, 10 m at z14, 5 m at z15–16 and 1 m at z17–18. The interval buttons can further reduce line density. Zoom is capped at 18. Relief uses [GDAL hillshade](https://gdal.org/en/stable/programs/gdaldem.html#hillshade) with local Mercator scale compensation; elevation values stay unchanged. Browser loading verifies asset sizes/checksums, and the server verifies the MBTiles checksum before opening it read-only.

## Run locally

With Docker running and the project's pinned MapLibre dependency installed:

```sh
bash scripts/run-route-review.sh /absolute/path/to/qld-review-v2
```

Open **http://127.0.0.1:8789**. The **`qtopo-route-review`** container binds only to loopback, mounts the pack read-only and restarts with Docker. Re-running the script rebuilds and replaces only this labelled container. Code is copied into the image, so it does not depend on a temporary development checkout. `REVIEW_VENDOR_DIR` may point to another checkout's `node_modules/maplibre-gl/dist`. Stop with `docker stop qtopo-route-review`.

Alternatively, run `REVIEW_DATA_DIR=/absolute/path/to/qld-review-v2 node scripts/route-review-server.js` with Node 24 and the installed MapLibre dependency. The server exposes an explicit asset list, accepts local hostnames and GET/HEAD only, and does not expose the research folder or full MBTiles files.

## Select sections and required stops

The **full recording** is grey, selected sections are orange, automatic attempts are purple and drawn alternatives are teal. Dashed connectors mark recording gaps, not known paths. Terrain coverage is limited to the prepared crop even though the full recording is visible.

Select a section to edit its start/end distances, pick new endpoints on the recording or drag A/B. **Add section** takes two clicks on the full recording; multiple sections can overlap and are routed separately. Distance fields disambiguate overlapping out-and-back lines. **Remove** and **Undo last edit** allow revision. The supplied selections are suggestions, not definitive classifications of off-trail travel.

Within a section, **Add waypoint** then click a required stop anywhere on the map, such as a summit. Name it, drag its numbered marker, reorder it with the arrows or remove it. The attempt must visit A, each numbered stop in order, then B. A stop outside the available 1 m terrain is retained, but the attempt reports missing coverage. Editing endpoints or stops cancels obsolete work and recalculates; changing names/notes does not.

**Draw alternative** adds a manual route: click for vertices, drag to adjust and finish when ready. Reverse changes its travel direction. Explain each selected section, full recording or alternative under **Why this route?**

## Preliminary routing model

This is a fixed-weight terrain baseline for discussion, not a model trained on the recorded hikes. It receives only endpoints and required waypoints; the recorded line does not attract the search. Each waypoint leg uses A* on an eight-neighbour lattice approximately 4 ground metres apart, derived from the 1 m DEM. Every edge and endpoint connector is checked at at most half-native-pixel spacing, including interpolation support around nodata. Exact anchors remain in the returned geometry. There is no straight-line fallback, smoothing or coarse elevation fill.

Cost is ground distance plus 14 times cumulative ascent, 3 times descent, and additional penalties for grades above 35%, cross-slope travel and local gully shape. Cross-slope comes from the terrain gradient perpendicular to travel. Gully strength measures a depression relative to opposing banks over an 8 m radius; it is a local shape proxy, not mapped hydrology. Precise weights and assumptions are returned with every calculation in `routing.mjs`. They are provisional; DEM noise can inflate the native-sampled ascent cost.

Search runs in a browser worker, sequentially for selected sections. It has a shared 400,000-node expansion limit across all waypoint legs of a section. A coarse lattice may miss narrow passages, and the best path within this crop may differ from one using a wider region. Missing coverage, disconnected paths and exhausted budgets are explicit failures, with no partial route drawn. There is no vegetation, track, water-flow, land-access or cliff/passability model and no hard slope cutoff. A plotted attempt is an experiment, not a validated hiking route.

The comparison table samples both paths every 5 m using bilinear DEM interpolation and spherical ground distances. These displayed gain/loss estimates differ from the finer samples used by the routing cost. No vertical-noise correction is applied. For a recorded section with gaps or missing DEM coverage, gain/loss is withheld and its profile uses available GPX heights with breaks.

## Save and export

Sections, ordered waypoints, names, notes and drawings autosave in this browser's local storage. Use the same browser and address. **Export review** gives JSON for backup or sharing. Import merges data, retaining conflicting edits separately; importing identical data again does not duplicate it. Known earlier packs migrate without changing their old saved reviews. Unrelated packs are rejected. Automatic attempts are recalculated, not stored as authoritative tracks in the review JSON.

**Export sections GPX** retains original coordinates/elevations, separate tracks for each selected section and track segments at recording gaps. Required stops are separate GPX waypoints; they do not alter the original recording. **Export attempt GPX** exports the selected calculated path with a provisional-model description. **Export GPX** under alternatives exports the chosen drawing. Exports offer download and copy options.

Browser edits are not written to the server or automatically sent to an agent. Share the review JSON when ready to discuss your choices, and keep a backup before clearing browser data or changing machines.

## Validation

```sh
node --test test/route-review.test.js test/terrain-routing.test.js
python3 -m unittest discover -s test -p test_prepare_qld_review.py
```

Tests cover terrain registration/nodata, ground distance and profile sampling, original sections/gaps, review migration and merging, ordered waypoint persistence, exports, worker cancellation/cache behaviour, routing constraints and the server asset boundary. Private crops are verified during preparation and loading; real case routing and browser interactions are also checked during development.
