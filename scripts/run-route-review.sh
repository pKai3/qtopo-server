#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  cat >&2 <<'USAGE'
Usage: bash scripts/run-route-review.sh /absolute/path/to/private/review-pack

Environment:
  REVIEW_BASE_IMAGE       Released QTopo base (default: pkai3/qtopo-server:latest)
  REVIEW_STUDIES_DIR      Private studies (default: route-studies beside the pack)
  REVIEW_QTOPO_DATA_DIR   Main app cache (default: route-qtopo-data beside the pack)
  REVIEW_STUDIES_MAX_BYTES / REVIEW_STUDIES_MIN_FREE_BYTES  Limits (20 GiB / 5 GiB)
  REVIEW_BUILD_ONLY=1     Build without replacing the live container
USAGE
  exit 1
fi
repo_dir=$(cd "$(dirname "$0")/.." && pwd)
data_dir=$(cd "$1" && pwd -P)
build_only=${REVIEW_BUILD_ONLY:-0}
if [ "$build_only" != 0 ] && [ "$build_only" != 1 ]; then
  echo 'REVIEW_BUILD_ONLY must be 0 or 1.' >&2
  exit 1
fi
test -f "$data_dir/manifest.json"
base_image=${REVIEW_BASE_IMAGE:-pkai3/qtopo-server:latest}
docker pull "$base_image"
base_digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$base_image")
base_revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$base_image")
base_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$base_image")
# Never overlay an older server on a newer image. Merge the released source
# first; ongoing DEM work in another checkout is never copied into this build.
if ! git -C "$repo_dir" merge-base --is-ancestor "$base_revision" HEAD; then
  echo "Merge released QTopo revision $base_revision into this branch before building." >&2
  exit 1
fi
review_revision=$(git -C "$repo_dir" rev-parse --short HEAD)
if [ -n "$(git -C "$repo_dir" status --porcelain --untracked-files=no)" ]; then review_revision="$review_revision-working"; fi
docker build --platform "$base_platform" --build-arg "QTOPO_BASE=$base_digest" \
  --build-arg "QTOPO_BASE_REVISION=$base_revision" --build-arg "REVIEW_REVISION=$review_revision" \
  -f "$repo_dir/tools/route-review/Dockerfile" -t qtopo-route-review:local "$repo_dir"
if [ "$build_only" = 1 ]; then
  echo 'Built qtopo-route-review:local; the live container has not been changed.'
  exit 0
fi

studies_dir=${REVIEW_STUDIES_DIR:-"$(dirname "$data_dir")/route-studies"}
cache_dir=${REVIEW_QTOPO_DATA_DIR:-"$(dirname "$data_dir")/route-qtopo-data"}
mkdir -p "$studies_dir" "$cache_dir"
studies_dir=$(cd "$studies_dir" && pwd -P)
cache_dir=$(cd "$cache_dir" && pwd -P)
for left in "$data_dir" "$studies_dir" "$cache_dir"; do
  for right in "$data_dir" "$studies_dir" "$cache_dir"; do
    [ "$left" = "$right" ] && continue
    case "$left/" in "$right/"*) echo 'Pack, studies and QTopo cache must use separate directories.' >&2; exit 1;; esac
  done
done
if [ "$data_dir" = "$studies_dir" ] || [ "$data_dir" = "$cache_dir" ] || [ "$studies_dir" = "$cache_dir" ]; then
  echo 'Pack, studies and QTopo cache must use separate directories.' >&2; exit 1
fi
mkdir -p "$studies_dir/.tmp"
runtime_user="$(id -u):$(id -g)"
docker run --platform "$base_platform" --rm --read-only --user "$runtime_user" --cap-drop ALL --security-opt no-new-privileges \
  --mount "type=bind,source=$studies_dir,target=/review-studies" \
  --mount "type=bind,source=$cache_dir,target=/data" --entrypoint node qtopo-route-review:local \
  -e "for(const p of ['/review-studies/.tmp','/data'])require('node:fs').accessSync(p,require('node:fs').constants.W_OK)"
if docker container inspect qtopo-route-review >/dev/null 2>&1; then
  component=$(docker inspect -f '{{index .Config.Labels "org.qtopo.component"}}' qtopo-route-review)
  if [ "$component" != route-review ]; then
    echo 'A different container already uses the name qtopo-route-review. It has been left alone.' >&2
    exit 1
  fi
  docker stop --timeout 20 qtopo-route-review
  docker rm qtopo-route-review
fi
docker run --platform "$base_platform" -d --name qtopo-route-review --label org.qtopo.component=route-review \
  --restart unless-stopped --read-only --user "$runtime_user" --cap-drop ALL --security-opt no-new-privileges \
  --cpus 4 --memory 3g --pids-limit 256 \
  --tmpfs /tmp:rw,nosuid,size=128m,mode=1777 \
  --publish 127.0.0.1:8789:8080 \
  --mount "type=bind,source=$data_dir,target=/review-data,readonly" \
  --mount "type=bind,source=$studies_dir,target=/review-studies" \
  --mount "type=bind,source=$cache_dir,target=/data" \
  --env DATA_DIR=/data --env NSW_CONTOURS_ENABLED=0 \
  --env ADMIN_ALLOWED_NETWORKS=127.0.0.1/32,::1/128,172.17.0.1/32,192.168.65.0/24 \
  --env 'ADMIN_ALLOWED_HOSTS=localhost,127.0.0.1,[::1]' \
  --env "REVIEW_STUDIES_MAX_BYTES=${REVIEW_STUDIES_MAX_BYTES:-21474836480}" \
  --env "REVIEW_STUDIES_MIN_FREE_BYTES=${REVIEW_STUDIES_MIN_FREE_BYTES:-5368709120}" \
  qtopo-route-review:local
echo 'QTopo: http://127.0.0.1:8789 — routing: http://127.0.0.1:8789/routing/'
echo "Released base: $base_revision ($base_digest)"
echo "Private studies: $studies_dir"
echo "Shared QTopo map/routing tile cache: $cache_dir"
