# Extend the released application, including its DEM handlers and native tools.
# The runner resolves :latest to a digest and checks the matching source revision.
ARG QTOPO_BASE=pkai3/qtopo-server:latest
FROM ${QTOPO_BASE}
ARG QTOPO_BASE_REVISION
ARG REVIEW_REVISION=development
WORKDIR /usr/src/app
COPY server.js ./server.js
COPY lib/config.js lib/satellite.js lib/routing-trails.js ./lib/
COPY public/ ./public/
COPY admin/status.html ./admin/status.html
# Deliberately do not copy dem_arcgis.py, fetch-relief.py or lib/relief*.js:
# the image supplies those, independently maintained by the DEM project.
COPY scripts/route-review-server.js scripts/route-study-jobs.js scripts/prepare-route-study.py scripts/route_display.py scripts/fetch-route-water.py scripts/canada-water-tiles.js scripts/dem_mapterhorn.py scripts/dem_canada.py scripts/add-review-water.py scripts/add-endpoint-review.py scripts/add-recording-review.py scripts/prepare-qld-review.py ./scripts/
COPY tools/route-review/ ./tools/route-review/
ENV REVIEW_DATA_DIR=/review-data REVIEW_STUDIES_DIR=/review-studies \
    REVIEW_DEM_FETCHER_DIR=/usr/src/app/scripts TMPDIR=/review-studies/.tmp \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    GDAL_CACHEMAX=128 OPENBLAS_NUM_THREADS=1 BUILD_REVISION=${REVIEW_REVISION}
RUN node -e "require('node:sqlite')" \
    && python3 -c "from osgeo import gdal; import numpy; print(gdal.VersionInfo())" \
    && gdalinfo --version && tippecanoe --version
LABEL org.qtopo.component="route-review" \
    org.qtopo.base.revision=${QTOPO_BASE_REVISION} \
    org.opencontainers.image.revision=${REVIEW_REVISION}
# Inherit QTopo's entrypoint, Xvfb supervisor, healthcheck and port 8080.
