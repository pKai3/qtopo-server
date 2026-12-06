# Release checks

Pull requests continue to run the full Node and Docker suites. Successful
same-repository PR runs record the tested base and Git tree in a workflow job.
For a single two-parent merge pushed to master, the workflow reuses that result
only when the previous master commit and exact Git tree match and GitHub reports
both test jobs passed. If any evidence is missing, mismatched or unavailable,
the full checks run. Direct pushes, squash/rebase merges and manual runs also
run the full checks.

Regardless of reuse, the release starts the built Unraid image as a non-root
user with a writable data volume, checks readiness and renders a fixture with
the native renderer. It then publishes that same image as latest and sha-* and
verifies those tags have the same digest. Stable and fallback are unchanged.

The synthetic PNG size matrix runs once per full run while real size samples
are still checked. Metatile seams, clipping and pixel comparisons remain
required. The timing-only metatile benchmark can be run in the ready full-smoke
container with `node scripts/smoke-metatile.js --benchmark`; it does not gate publication.
