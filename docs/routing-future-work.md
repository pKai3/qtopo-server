# Routing future work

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
