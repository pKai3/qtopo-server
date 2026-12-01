#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: bash scripts/run-route-review.sh /absolute/path/to/private/review-pack" >&2
  exit 1
fi
repo_dir=$(cd "$(dirname "$0")/.." && pwd)
data_dir=$(cd "$1" && pwd)
vendor_dir=${REVIEW_VENDOR_DIR:-"$repo_dir/node_modules/maplibre-gl/dist"}
test -f "$data_dir/manifest.json"
test -f "$vendor_dir/maplibre-gl.mjs"
test -f "$vendor_dir/maplibre-gl-worker.mjs"
test -f "$vendor_dir/maplibre-gl.css"

# Only code, the installed MapLibre bundle and local glyphs enter the image.
# GPXs, DEMs, notes, repository metadata and production caches never do.
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/qtopo-review-build.XXXXXX")
trap 'rm -rf "$build_dir"' EXIT
mkdir -p "$build_dir/scripts" "$build_dir/tools/route-review" "$build_dir/vendor" "$build_dir/assets/fonts/Open Sans Regular,Arial Unicode MS Regular"
cp "$repo_dir/scripts/route-review-server.js" "$build_dir/scripts/"
cp "$repo_dir/tools/route-review/"*.{html,css,mjs} "$build_dir/tools/route-review/"
cp "$repo_dir/tools/route-review/Dockerfile" "$build_dir/Dockerfile"
cp "$vendor_dir/maplibre-gl.mjs" "$vendor_dir/maplibre-gl-worker.mjs" "$vendor_dir/maplibre-gl.css" "$build_dir/vendor/"
cp "$repo_dir/assets/fonts/Open Sans Regular,Arial Unicode MS Regular/0-255.pbf" "$build_dir/assets/fonts/Open Sans Regular,Arial Unicode MS Regular/"
cp "$repo_dir/assets/fonts/LICENSE-maplibre-demotiles.txt" "$repo_dir/assets/fonts/README.md" "$build_dir/assets/fonts/"
docker build -t qtopo-route-review:local "$build_dir"
if docker container inspect qtopo-route-review >/dev/null 2>&1; then
  component=$(docker inspect -f '{{index .Config.Labels "org.qtopo.component"}}' qtopo-route-review)
  if [ "$component" != route-review ]; then
    echo 'A different container already uses the name qtopo-route-review. It has been left alone.' >&2
    exit 1
  fi
  docker rm -f qtopo-route-review
fi
docker run -d --name qtopo-route-review --label org.qtopo.component=route-review \
  --restart unless-stopped --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 256m --pids-limit 128 \
  --publish 127.0.0.1:8789:8789 \
  --mount "type=bind,source=$data_dir,target=/review-data,readonly" \
  qtopo-route-review:local
echo 'Open http://127.0.0.1:8789 — container: qtopo-route-review'
