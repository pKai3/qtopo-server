#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  cat >&2 <<'USAGE'
Usage: bash scripts/run-route-review.sh /absolute/path/to/private/review-pack

Environment:
  REVIEW_STUDIES_DIR      Writable private studies (default: route-studies beside the pack)
  REVIEW_DEM_FETCHER_DIR  Optional shared scripts directory containing dem_arcgis.py; mounted read-only
  REVIEW_STUDIES_MAX_BYTES / REVIEW_STUDIES_MIN_FREE_BYTES  Storage limits (20 GiB / 5 GiB)
  REVIEW_VENDOR_DIR      Installed MapLibre dist directory (default: this checkout's node_modules)
  REVIEW_BUILD_ONLY=1     Build the image without replacing or starting the live viewer
USAGE
  exit 1
fi
repo_dir=$(cd "$(dirname "$0")/.." && pwd)
data_dir=$(cd "$1" && pwd -P)
vendor_dir=${REVIEW_VENDOR_DIR:-"$repo_dir/node_modules/maplibre-gl/dist"}
build_only=${REVIEW_BUILD_ONLY:-0}
if [ "$build_only" != 0 ] && [ "$build_only" != 1 ]; then
  echo 'REVIEW_BUILD_ONLY must be 0 or 1.' >&2
  exit 1
fi
test -f "$data_dir/manifest.json"
test -f "$vendor_dir/maplibre-gl.mjs"
test -f "$vendor_dir/maplibre-gl-worker.mjs"
test -f "$vendor_dir/maplibre-gl.css"

# Keep this array nonempty for macOS Bash 3.2 with `set -u`.
fetcher_args=(--env REVIEW_DEM_FETCHER_DIR=)
if [ -n "${REVIEW_DEM_FETCHER_DIR:-}" ]; then
  fetcher_dir=$(cd "$REVIEW_DEM_FETCHER_DIR" && pwd -P)
  test -f "$fetcher_dir/dem_arcgis.py"
  fetcher_args=(--mount "type=bind,source=$fetcher_dir,target=/dem-fetcher,readonly" --env REVIEW_DEM_FETCHER_DIR=/dem-fetcher)
fi

# Only code, the installed MapLibre bundle and local glyphs enter the image.
# GPXs, DEMs, notes, repository metadata and production caches never do.
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/qtopo-review-build.XXXXXX")
trap 'rm -rf "$build_dir"' EXIT
mkdir -p "$build_dir/scripts" "$build_dir/tools/route-review" "$build_dir/vendor" "$build_dir/assets/fonts/Open Sans Regular,Arial Unicode MS Regular"
for script in route-review-server.js route-study-jobs.js prepare-route-study.py fetch-route-water.py add-review-water.py add-endpoint-review.py add-recording-review.py prepare-qld-review.py; do
  cp "$repo_dir/scripts/$script" "$build_dir/scripts/"
done
cp "$repo_dir/tools/route-review/"*.{html,css,mjs} "$build_dir/tools/route-review/"
cp "$repo_dir/tools/route-review/Dockerfile" "$build_dir/Dockerfile"
cp "$vendor_dir/maplibre-gl.mjs" "$vendor_dir/maplibre-gl-worker.mjs" "$vendor_dir/maplibre-gl.css" "$build_dir/vendor/"
cp "$repo_dir/assets/fonts/Open Sans Regular,Arial Unicode MS Regular/0-255.pbf" "$build_dir/assets/fonts/Open Sans Regular,Arial Unicode MS Regular/"
cp "$repo_dir/assets/fonts/LICENSE-maplibre-demotiles.txt" "$repo_dir/assets/fonts/README.md" "$build_dir/assets/fonts/"
docker build -t qtopo-route-review:local "$build_dir"
if [ "$build_only" = 1 ]; then
  echo 'Built qtopo-route-review:local; the live container has not been changed.'
  exit 0
fi

studies_dir=${REVIEW_STUDIES_DIR:-"$(dirname "$data_dir")/route-studies"}
mkdir -p "$studies_dir"
studies_dir=$(cd "$studies_dir" && pwd -P)
case "$studies_dir/" in "$data_dir/"*) echo 'Study storage must be separate from the read-only terrain pack.' >&2; exit 1;; esac
case "$data_dir/" in "$studies_dir/"*) echo 'Study storage must be separate from the read-only terrain pack.' >&2; exit 1;; esac
mkdir -p "$studies_dir/.tmp"
# Match the host account so private jobs remain writable and host-owned on
# Docker Desktop bind mounts as well as native Linux. No recursive chmod/chown.
runtime_user="$(id -u):$(id -g)"
docker run --rm --read-only --user "$runtime_user" --cap-drop ALL --security-opt no-new-privileges \
  --mount "type=bind,source=$studies_dir,target=/review-studies" \
  --entrypoint node qtopo-route-review:local \
  -e "require('node:fs').accessSync('/review-studies/.tmp', require('node:fs').constants.W_OK)"
if docker container inspect qtopo-route-review >/dev/null 2>&1; then
  component=$(docker inspect -f '{{index .Config.Labels "org.qtopo.component"}}' qtopo-route-review)
  if [ "$component" != route-review ]; then
    echo 'A different container already uses the name qtopo-route-review. It has been left alone.' >&2
    exit 1
  fi
  docker rm -f qtopo-route-review
fi
docker run -d --name qtopo-route-review --label org.qtopo.component=route-review \
  --restart unless-stopped --init --read-only --user "$runtime_user" --cap-drop ALL --security-opt no-new-privileges \
  --cpus 4 --memory 3g --pids-limit 256 \
  --publish 127.0.0.1:8789:8789 \
  --mount "type=bind,source=$data_dir,target=/review-data,readonly" \
  --mount "type=bind,source=$studies_dir,target=/review-studies" \
  --env REVIEW_STUDIES_DIR=/review-studies --env TMPDIR=/review-studies/.tmp \
  --env "REVIEW_STUDIES_MAX_BYTES=${REVIEW_STUDIES_MAX_BYTES:-21474836480}" \
  --env "REVIEW_STUDIES_MIN_FREE_BYTES=${REVIEW_STUDIES_MIN_FREE_BYTES:-5368709120}" \
  "${fetcher_args[@]}" \
  qtopo-route-review:local
echo 'Open http://127.0.0.1:8789 — container: qtopo-route-review'
echo "Private studies: $studies_dir"
