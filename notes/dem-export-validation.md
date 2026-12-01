# DEM export validation — local research, 1 December 2026

The main Hillshade preview uses explicit public ground-survey selection from the
QLD time-series service. The mixed-resolution QldDem mosaic remains a separate
experiment (`RELIEF_QLD_SOURCE=mosaic`), with a separate retained index.
No DEM crops or personal routes are included in this repository.

## Broken responses and recovery

Repeated **identical** survey 503 requests returned both correct numeric heights
and corrupted Float32 TIFFs dominated by the survey-wide extrema, approximately
8.454945 and 1370.666260 metres. Correct TIFF geometry, compression, CRS and data
type were insufficient to establish that the values were usable. Native-grid
exports and lossless LERC requests also exhibited this problem. Changing request
parameters, HTTP method, precision or cache directives did not reliably fix it.
The underlying publisher/server cause has not been established.

The first automatic downloader retained an invalid TIFF before testing values,
then reused that same TIFF on every retry. This made otherwise recoverable gaps
persistent. The initial corrected loader checks retained values before reuse, preserves
rejected bytes for diagnosis, and promotes only a validated response to the
reusable source pointer. It makes at most 16 fresh exports per job within the
same 8 MiB/time budgets. The queue still stops after three failed jobs; persistent
service failure leaves the normal map visible. Increasing retries alone cannot
be treated as a guarantee of upstream reliability.

## Continuous-area check

A six-by-eight grid of z17 relief tiles in the Scenic Rim covered approximately
3.47 km². All 48 survey exports eventually had 65,536 valid interior pixels.
The initial eight-export-per-job trial completed 38 tiles in 70.7 seconds; bounded
follow-up jobs recovered the other ten in 12.2 seconds of acquisition/preparation
work. Those figures exclude the application's queue/backoff waits. This motivated
the final sixteen-export cap. All 82 adjacent pairs had **zero difference** between
overlapping halo samples. Synthetic tests also compare shading across tile edges
against a single wide derivative, including nodata masking.

The separate mixed-resolution QldDem test completed all 48 tiles on the first job
attempt in 60.8 seconds, transferring 11.86 MiB. It did not produce collapsed
exports in this test. This is an observation for one area, not a statewide
resolution, availability or performance guarantee.

## Native sample-size trial

Survey 503's outward-aligned service grid has approximately 1.14 projected-metre
cells here, or about one ground metre. TIFFs used nearest-neighbour sampling,
explicit survey lock, no rendering function and lossless compression. A retained,
previously verified native-grid crop supplied an independent pixel comparison.

| Samples | Ground area | Valid TIFF | Total time including rejected responses | Result |
| --- | ---: | ---: | ---: | --- |
| 512 × 512 | 0.264 km² | 0.97 MiB | 0.54 s | One rejected response, then exact reference match |
| 1024 × 1024 | 1.056 km² | — | 2.74 s | All eight responses rejected in this run |
| 2048 × 2048 | 4.224 km² | 15.46 MiB | 3.62 s | Two rejected responses, then exact reference match |

The 2048 square had 2,049,012 overlapping reference samples, with zero RMSE and
zero maximum difference. Other trials obtained valid 1024 square exports too;
chunk dimensions do not determine whether the service returns correct values.
These one-off timings are not throughput benchmarks. At that stage large native chunks remained research; the per-tile downloader
retained 260 square display resamples. The follow-up below replaces that acquisition
mechanism at fine map scales.

## Checks

- 238 JavaScript tests; 30 Python/GDAL tests.
- QLD and NSW live native PNG checks: missing DEM returns the base map, publication
  produces shading, previous snapshots stay immutable, labels/contours retain
  their ordering, and existing Readable cache bytes remain unchanged.
- Browser refresh interval is one second. A changed relief revision replaces the
  relief source; avoiding redraw of unchanged relief tiles remains future work.
- Gaia first-download/preparation workflow remains deferred. There was no live
  server deployment.

## Follow-up: four workers and shared native blocks

The next implementation groups neighbouring demand into fixed blocks and runs
up to four workers. Fine QLD blocks use the native survey service grid and supply
three zoom levels (16 detail tiles, four intermediate tiles and one parent).
The mosaic remains a separate, explicitly resampled experiment.

A cold-cache run requesting the same 48 z17 tiles completed in 8.14 seconds,
with the first block published after 3.62 seconds. Six native blocks generated
126 tiles across zooms 15–17, covering 6.94 km²; all 48 requested tiles were ready.
Total transfer was 29.09 MiB, including metadata and rejected responses. Four
workers were active. The fixed blocks deliberately cover more than the requested
3.47 km²; neighbouring and lower-zoom tiles can then be served without another
download. These are observed local runs, not guaranteed latency or a controlled
network benchmark.

Resource reservations now account for concurrent workers. Each block remains
bounded to 32 MiB/120 seconds, and publication is atomic per completed block.
New timing fields separate upstream service/transfer time, retry delay, local
preparation and worker overhead. Browser drawing is not part of those timings.

Instrumented follow-up QLD blocks spent approximately 0.59–0.88 seconds in local
validation/resampling/shading and 1.34–3.40 seconds in upstream service/transfer.
Worker startup/IPC added about 0.10–0.17 seconds. Shared metadata-lock wait and
intentional retry delays are recorded separately, so they are not mistaken for
local CPU work. A second cold run filled the same requested area in 11.18 seconds;
a later pan encountered a bounded retry for one block, so these fast runs do not
eliminate the publisher's intermittent bad-export tail latency.

NSW's block encountered upstream timeouts before succeeding on its bounded retry
(9.2 seconds for the successful job). Its original four-minute smoke-test wait
expired just before recovery; post-recovery checks confirmed shaded PNG output,
immutable earlier snapshots and stable caches. The smoke wait now accommodates
the configured three-job timeout/backoff ceiling rather than pretending service
latency is always short.

A pan trial filled five new blocks promptly but one rejected-value job entered
the older 60-second backoff, taking 72.5 seconds to finish all 48 requested tiles.
The final scheduler distinguishes this known numeric-validation failure from
network failures: it retries invalid values after 5 then 15 seconds, while
network failures retain 60/120-second delays. The three-job cap remains intact.


### Shared cache and matched comparison (2026-12-01)

Both local previews now use four DEM workers, at most four simultaneous service
requests, and a one-block ring of lower-priority prefetch. The daily transfer
quota was removed at the user's request. Automatic source TIFFs, shaded tiles,
vector tiles and rendered PNGs share the normal 10 GiB cache budget. Eviction
removes terrain areas and index entries together, protects active workers, and
permits fresh demand afterward. Explicit manual/routing datasets remain retained.
The shared cleaner can make room before a bounded DEM download starts.

246 JavaScript tests and 34 Python/GDAL checks passed for the block/cache work.
The subsequent redundant-scan optimization passed the 24 affected JS checks and
14 fetch checks (one new test). Managed workers no longer scan the whole terrain
cache before and after every job; the shared cleaner owns this accounting.

An opportunistic comparison of 30 recent completed blocks in each live preview,
with different user-selected areas, measured survey/mosaic median total times of
4.61/5.71 s, service/export times of 1.72/4.29 s, and local preparation times of
2.56/1.36 s. These precede removal of per-worker directory scans and are not a
controlled source benchmark. Both previews continued publishing normal shaded
blocks after the survey preview passed its former daily quota. One survey block
remains exhausted after invalid numeric exports; its base-map fallback remains
visible, rather than retrying without limit or inventing relief.


### Independent acquisition/processing and progressive refresh

The subsequent implementation separates 16 acquisition slots from four shading
slots. A validated download manifest survives between processes; the render stage
performs no service requests. Requested tiles are shaded first and small atomic
batches can publish while the rest of the block continues. Browser publication
uses MapLibre 6.19's public `refreshTiles` API with a bounded changed-tile feed,
rather than `setStyle`. Existing imagery remains renderable during reload.

251 JS tests and 37 Python/GDAL checks passed, including stage separation,
16 acquisitions with four occupied processing slots, progressive first-tile
publication, negative-cache renewal, selective refresh and unchanged base URLs.
A matched live 4-by-4 block acquisition (four requested blocks plus neighbouring
prefetch) reached 16 simultaneous acquisition processes and four processing
processes in both 3 GiB / four-CPU preview containers. It crossed partial source
coverage: both gained 48 nonempty tiles, with empty portions remaining transparent.
First nonempty publication was 9.09 s for survey and 6.78 s for mosaic; both queues
drained by 13.11 s. These are not first-visible-tile measurements because some
requested tiles had no elevation. Full native source resolution was retained
where the survey path supplied valid elevations. No new failed blocks were added.

Acquisition chunk geography is still the shared fixed block scheme. Small visible
requests versus larger surrounding-area download windows remain a separate
benchmarking/design step; the independent priority pools now support that work.

Both updated browser tabs were reloaded in place and showed no console errors
after the live publication test. A covered survey-area native Hillshade PNG and
its Readable counterpart both returned valid 1024-by-1024 PNGs (HTTP 200).
Visual inspection confirmed contours, elevation labels, waterways and relief;
neither local container reported an OOM or failed health check.

### Finished PNG delivery for external clients

The live viewer keeps its immediate map and one-second incremental refresh.
The separate `/ready/hillshade/{z}/{x}/{y}.png` endpoint waits for every eligible
DEM tile in the requested footprint, then captures that completed revision and
renders. Confirmed empty coverage remains transparent. Errors/deadlines return
uncached 503/504 responses with Retry-After, never successful temporary base-only
tiles. Waiters occupy no PNG worker slots and hold cache leases through delivery.
One disconnected waiter does not cancel shared preparation for another client.

258 JS tests and 37 Python/GDAL checks passed. Added cases cover incomplete
footprints, cache leases, shared waiters, missing coverage, exhausted jobs,
HTTP deadlines/disconnects, border failure cleanup and revision capture after
waiting. Native smoke checks cover both QLD and NSW, confirming finished URLs
reuse prepared PNGs and uncovered areas retain their usual map.

A real first request with no prepared DEM at z15/30265/19035 returned a finished
1024-pixel PNG in 8.33 s (survey) and 5.87 s (mosaic). Both returned HTTP 200 and
X-QTopo-Terrain: complete. Neighbouring prefetch also ran, acquiring 23.30 MiB and
19.76 MiB respectively during the probes. Existing surrounding coverage differed,
so this is a delivery-path check, not a controlled source-speed benchmark.
Browser inspection confirmed the new finished-link button, separate live link,
unchanged camera, preserved map detail and no console errors. An actual Gaia
offline download has not been tested; client/proxy timeouts and retries can vary.

### Finished-delivery queue contention on the deployed server

The first deployed request reproduced an OpenResty 504 after 90.79 seconds,
before QTopo's 120-second deadline. The DEM queue was full and all 16 acquisition
and four processing slots were observed active. Completed blocks also showed
substantial queue/worker overhead. This exposed a costly waiting path: every
100 ms, every waiting HTTP request resubmitted its footprint and surrounding
prefetch ring through individually committed SQLite updates.

A controlled local two-second probe with 16 waiting requests counted 11,120
redundant block-queue updates before the fix and zero afterward. Maximum 25 ms
timer delay was 92 ms before and 4 ms afterward on the same two-CPU configuration.
This isolates queue overhead; it does not predict remote source latency or server
disk performance. Demand mutations are now batched in one durable transaction,
unchanged demand/focus is coalesced, and waiting polls only read unless work needs
requeuing. Active external waiters are protected from queue displacement and
take precedence in both pools. Downloads no longer wait on PNG rendering;
shading yields to actual foreground PNG work, not speculative prefetch.

### Survey and mosaic appearances in one server

`hillshade-mosaic` now provides its own live and finished PNG URLs alongside
`hillshade`. It uses the QLD mosaic index and source URL namespace; NSW uses the
existing shared preparation. The two QLD sources retain separate snapshots and
cache identities, but share one acquisition/processing admission pool and cache
budget. External waiters take priority across both sources. The existing source
environment setting remains compatible without opening the mosaic index twice.

265 JavaScript tests passed, covering source selection, NSW reuse, shared pool
limits, priority across sources, cache identity isolation and selective browser
refresh. Native smoke checks passed for both appearances in covered and uncovered
QLD/NSW areas. A first finished mosaic request on the combined local server
returned a 1024-pixel PNG in 7.91 s with X-QTopo-Terrain: complete. Browser
inspection confirmed the Mosaic Hillshade selector, its finished-link button,
automatic publication updates, preserved contours/labels and no console errors.

### NSW hillshade grid artefacts

At 152.6086, -28.2957, the isolated deployed NSW relief tiles showed a fine
rectangular lattice. Shading the downloaded 995 × 995 Float32 DEM directly
reproduced it before QTopo's local warping or tile boundaries. An otherwise
identical lossless export with `RSP_BilinearInterpolation` removed the lattice.
Adjacent identical elevation samples fell from 11.90% horizontally / 12.35%
vertically with nearest-neighbour export to 0.00134% / 0.00238% with bilinear.
The comparison used the same bounds, 5 projected-metre grid and shading settings.

NSW's published Web Mercator grid must not be treated as unchanged original
survey pixels. NSW detail exports now use bilinear interpolation on that same
aligned service grid and explicitly record their resampling in provenance.
QLD survey sampling and retained routing inputs are unchanged. See the publisher's
[export interpolation parameter](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/).

The one-time NSW recipe migration changes its published revision, defers old
work for reacquisition on demand, and excludes the old shading from new snapshots.
Old immutable snapshots and source files remain available until normal cache
eviction. QLD revisions and ordinary map caches remain unchanged. A synthetic
reprojected sloping-plane regression reproduces the lattice with nearest sampling
and checks uniform corrected shading, masked nodata, provenance and source reuse.
Migration tests cover old snapshots, fresh fallback, finished delivery and restart
reuse. All 266 JavaScript tests and 17 acquisition/GDAL tests passed locally.
Both local previews use the correction. Browser vector and native raster views
at the reported location showed continuous relief without the lattice or console
errors. The completed 1024-pixel PNG returned HTTP 200 in 0.61 s. Its successful
DEM attempt spent 21.87 s in export and 0.59 s in local preparation. An earlier
45-second upstream read timeout plus the bounded retry delay pushed the first
finished request past its 120-second deadline; the fix removes the grid, but does
not claim to solve source latency or external-client timeout behaviour.

### Transparent hillshade overlays

`hillshade-overlay` and `hillshade-mosaic-overlay` expose live and finished PNG
URLs plus standalone browser styles. They contain only the existing alpha-masked
relief, use the same acquisition services and snapshots as their full-map
counterparts, and omit vector coverage lookups, vector sources, glyphs, sprites,
contours and backgrounds. Missing coverage is transparent. The finished path
retains its bounded wait and completed-terrain guarantee. Live style edits and
ordinary map caches remain separate.

267 JavaScript tests passed. Native checks cover both overlay profiles in covered
and uncovered QLD/NSW tiles: 1024-pixel dimensions, black-only RGB, translucent
alpha, completely transparent missing coverage, and matching live/finished
pixels. An isolated native border-compositor check preserved alpha 60 on one
side and 90 on the other, without stacking shadows. Local browser vector and
raster previews showed only shading, the new selectors and finished-link button,
with no console errors. Both local preview containers use this implementation.
