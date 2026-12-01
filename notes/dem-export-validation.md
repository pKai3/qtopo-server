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
persistent. The corrected loader checks retained values before reuse, preserves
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
These one-off timings are not throughput benchmarks. Large native chunks remain
research: the main live downloader still retains 260 square **display resamples**,
not routing-ready native-resolution blocks. Reusing larger retained native blocks
across map zooms needs a separate bounded acquisition/cache integration.

## Checks

- 238 JavaScript tests; 30 Python/GDAL tests.
- QLD and NSW live native PNG checks: missing DEM returns the base map, publication
  produces shading, previous snapshots stay immutable, labels/contours retain
  their ordering, and existing Readable cache bytes remain unchanged.
- Browser refresh interval is one second. A changed relief revision replaces the
  relief source; avoiding redraw of unchanged relief tiles remains future work.
- Gaia first-download/preparation workflow remains deferred. There was no live
  server deployment.
