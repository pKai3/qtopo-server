# Routing implementation plan

Status: implemented on the development branch, not deployed. Local Docker tests
cover the route/point model, bounded scheduling, scoring and GPX boundary
planning. A synthetic study was used to check two alternatives and the common
score table in the browser. Live-provider expansion still needs a production
check after deployment. The account Saved library holds private GPX snapshots
and standalone pins; it is separate from the editable study alternatives below.

## Current cost work

- Clickable information icons with a function plot for every cost control, including the intermediate flank score and gully strength.
- Grouped cost tables and an on-site cost comparison graphic. A session-only held result provides a first comparison while the full multi-route model below is developed.
- Quadratic sidehilling, equal to the former linear cost at 15% cross-slope grade.
- A 5 m free zone for Strava centre preference and 10 percentage points of free strength decrease after the selected curve and integration.

## Multiple routes in one study

Keep one study's terrain, bounds, source data and recordings, with multiple named route alternatives. Each route has its own ordered stops, routing settings, result, status and visibility. A route can be computed, hand drawn or imported GPS geometry. Imported/hand-drawn geometry is comparison data, never hidden guidance for computed routes.

When creating a route, offer these explicit choices for A and B (independently or together):

- **Link:** reuse another route's point. Moving the shared point updates all routes linked to it.
- **Copy:** take its current location as a new independent point.
- **New:** place a new independent location.

Offer the same link/copy choices for waypoints from another route. Let users choose which waypoints to bring across and inspect their visit order. New waypoint insertion uses the least added straight-line distance between consecutive anchors; manual reordering remains available.

At any time, **Break link** makes an independent copy at the current location without moving the point. Routes may add or remove waypoints independently. Removing a waypoint from one route removes that route's reference, not the shared point from other routes. Reordering stops is local to that route. Show which routes a linked-point edit will affect before the edit is committed. Do not silently relink points that happen to occupy the same coordinate.

Use stable route and point IDs, with route-local ordered references and explicitly shared point records. Migrate existing studies as a single route without changing coordinates, settings, recordings or results. Preserve exact anchors, straight-line overrides and bounded blocked-anchor exits. Shared-point edits invalidate only affected routes; cancellation, stale-result rejection and worker admission stay bounded.

## Comparison table and plots

Show every selected route in the same summary and grouped component-cost table. Provide matching plots using consistent component colours and a shared cost scale, with category subtotals and route totals. Include distance, ascent/descent, feasibility and missing/partial-cost status. Unknown or unverified costs must not appear as zero.

Hand-drawn alternatives and imported GPS routes must be scored using the same native terrain/heat/constraint evaluator as computed routes. Their map geometry, scored geometry, metrics and exported geometry must agree. Preserve the original GPS recording separately. Explicitly identify gaps, invalid geometry, missing DEM coverage, constraint violations and excluded straight overrides.

Make the comparison basis visible: either each route's own settings or a selected common scoring profile applied to all geometries. Never imply that totals calculated with different weights measure the same thing. Changing comparison weights rescoring a drawn/imported route must not reroute it. Route calculation settings and comparison scoring settings remain distinguishable.

## GPS import and study bounds

1. Parse and validate the GPS file, preserving track-segment gaps. Preview its geometry against the current study boundary before changing saved data.
2. Reject the import with a clear error if **no part of the route intersects the study bounds**. Test line-segment intersection, not just whether a recorded vertex is inside: a segment crossing the study qualifies even when both endpoints are outside. Do not count a connector across a recording gap as an intersection.
3. If the whole route is inside, import it as a comparison route and score it when the required terrain/source data are available.
4. If some of the route is outside, display the current and proposed expanded boundaries graphically, together with the route and the additional area. Explain the required preparation and any change in terrain source/resolution or availability. Ask the user to approve the concrete new boundary before expanding the study.
5. Cancellation leaves the saved study boundary and routes unchanged. Approval starts preparation for the union of the study and imported route (plus any explicitly shown preparation margin). Preserve existing data until replacement coverage is ready; a failed preparation must remain retryable without losing the original study.
6. Recalculate affected routes after successful expansion. Missing native terrain remains missing coverage; never invent elevations or report a complete cost for an unscored outside portion. Retain the full imported geometry rather than silently clipping it to the previous boundary.

## Delivery order and acceptance checks

1. Route/point data model and migration; independent alternatives; link, copy and break-link editing.
2. Multiple computed routes with bounded scheduling and clear independent settings/visibility.
3. Shared comparison table/plots; hand-drawn route scoring.
4. GPS import, intersection validation, approved boundary expansion and recovery.

Verify link propagation, independent copies, break-link preservation, local waypoint removal/reordering and migration of existing studies. Verify all geometries score consistently under one profile, costs distinguish unavailable/partial from zero, and edits cannot display stale results.

Import tests cover wholly inside/outside, crossing with no inside vertices, route segments separated by gaps, partial overlap, boundary touching, approval/cancellation, unavailable terrain and preparation failure/retry. Inspect desktop and narrow layouts. Never replace a user's saved studies or recordings during testing; private GPS fixtures stay out of commits.
