# Routing future work

## Preprocess Strava into a trail network

Investigate extracting connected centre lines, junctions and endpoints from retained heatmap evidence, then simplifying them into an explicit graph. The current preprocessing produces a raster cost surface, so each search still rediscovers connectivity on the terrain lattice. Compare an inferred network against the actual Barney heatmap before changing production routing. Preserve raw heat for measured-only slope exceptions, distinguish uncertain gaps from observed connections, and test faint strands, parallel traces, crossings, junctions and dead ends. Off-trail routing must remain available.

The objective is faster routing with a useful model of the network. Reverse search is only one possible implementation, not a requirement. Profile preprocessing, graph traversal and off-trail transitions separately. The current implementation remains in use until topology and route behavior are checked.

## Parallel search options

Independent waypoint legs already run concurrently when memory admission permits. Maximum Strava-history reservations can reduce this to one worker even when a measured leg uses far fewer states. Growable history storage with explicit memory accounting is preferable to lowering the logical cap and making hard legs fail. A single-leg forward search could distribute batches, but would require authoritative state updates, reopening and termination bounds that include in-flight work. Measure against preprocessing into a graph before committing to that rewrite.

## Bidirectional search with unchanged results

Investigate searching from both ends of each A–B leg, potentially with one worker per direction. This is deferred; the current one-direction solver remains in use.

Acceptance requirements:

- Preserve the current graph, routing settings, exclusions, costs and required stops.
- The reverse search must traverse incoming edges at their forward-travel cost, including asymmetric ascent/descent and mapped-trail/Strava arrival history.
- A first meeting is only a candidate. Stop only when the search bounds prove no cheaper connection remains.
- Preserve the selected route as well as its total cost, using deterministic tie handling and the same smoothing. Compare coordinates and cost against the existing solver, including equal-cost alternatives, water margins, glaciers, heatmap departures and straight-line overrides.
- Benchmark elapsed time and peak memory on real studies. Keep the existing solver where the additional coordination or memory costs outweigh any benefit.
- Do not replace the current implementation until equivalence checks pass. Node-budget exhaustion must still produce an explicit incomplete result.

Reference: [Bidirectional Search That Is Guaranteed to Meet in the Middle](https://webdocs.cs.ualberta.ca/~holte/Publications/MM-AAAI2016.pdf).
