FROM node:24-bookworm-slim AS contour-tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl build-essential libsqlite3-dev zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*
# Compile against the same Debian runtime used below on both amd64 and arm64.
RUN curl --fail --location --retry 5 --retry-all-errors --connect-timeout 20 --max-time 600 \
      https://codeload.github.com/felt/tippecanoe/tar.gz/refs/tags/2.78.0 -o /tmp/tippecanoe.tar.gz \
    && echo 'da628c5fa1aec3aba318f6096d2f60d8b4cc78043e1c25e18a4d0975c8262f00  /tmp/tippecanoe.tar.gz' | sha256sum --check --status \
    && tar -xzf /tmp/tippecanoe.tar.gz -C /tmp \
    && make -C /tmp/tippecanoe-2.78.0 -j2 tippecanoe \
    && install -m755 /tmp/tippecanoe-2.78.0/tippecanoe /usr/local/bin/ \
    && install -D -m644 /tmp/tippecanoe-2.78.0/LICENSE.md /usr/local/share/doc/tippecanoe/LICENSE.md

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates python3 python3-gdal python3-numpy gdal-bin libsqlite3-0 zlib1g \
    && rm -rf /var/lib/apt/lists/*
COPY --from=contour-tools /usr/local/bin/tippecanoe /usr/local/bin/tippecanoe
COPY --from=contour-tools /usr/local/share/doc/tippecanoe/ /usr/local/share/doc/tippecanoe/
WORKDIR /app
COPY scripts/ scripts/
COPY tools/route-review/ tools/route-review/
COPY vendor/ node_modules/maplibre-gl/dist/
COPY assets/fonts/ assets/fonts/
ENV HOST=0.0.0.0 PORT=8789 REVIEW_DATA_DIR=/review-data \
    REVIEW_STUDIES_DIR=/review-studies TMPDIR=/review-studies/.tmp \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    GDAL_CACHEMAX=128 OPENBLAS_NUM_THREADS=1
RUN node -e "require('node:sqlite')" \
    && python3 -c "from osgeo import gdal; import numpy; print(gdal.VersionInfo())" \
    && gdalinfo --version && tippecanoe --version
USER node
EXPOSE 8789
LABEL org.qtopo.component="route-review"
CMD ["node", "scripts/route-review-server.js"]
