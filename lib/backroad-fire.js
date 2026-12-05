'use strict';

const { httpError } = require('./utils');

const BASE = 'https://services6.arcgis.com/ubm4tcTYICKBpist/arcgis/rest/services/';
const BCWS = 'https://www2.gov.bc.ca/gov/content/safety/wildfire-status';
const TILE_Z = 8;
const MIN_Z = 8;
const MAX_Z = 14;
const BC_BOUNDS = [-139.2, 48.1, -113.7, 60.1];
const ACTIVE_FIRE = "FIRE_STATUS NOT IN ('Out', 'Under Control')";
const RECORD_CAP = 256;
const LAYER_BYTE_CAP = 2 * 1024 * 1024;
const CACHE_BYTE_CAP = 8 * 1024 * 1024;
const CACHE_TTL = 15 * 60 * 1000;
const MAX_CACHE_TILES = 64;
const MAX_PENDING_TILES = 6;

const sources = [
  {
    layer: 'BCWS_ActiveFires_PublicView/FeatureServer/0', kind: 'fire-point', where: ACTIVE_FIRE,
    fields: 'OBJECTID,INCIDENT_NAME,GEOGRAPHIC_DESCRIPTION,FIRE_NUMBER,FIRE_STATUS,CURRENT_SIZE,IGNITION_DATE,FIRE_URL',
    fallback: BCWS,
  },
  {
    layer: 'BCWS_FirePerimeters_PublicView/FeatureServer/0', kind: 'fire-perimeter', where: ACTIVE_FIRE,
    fields: 'OBJECTID,FIRE_NUMBER,FIRE_STATUS,FIRE_SIZE_HECTARES,TRACK_DATE,FIRE_URL', fallback: BCWS,
  },
  {
    layer: 'British_Columbia_Area_Restrictions_-_View/FeatureServer/13',
    kind: 'fire-restriction', where: '1=1', fields: 'OBJECTID,NAME,ACCESS_STATUS_EFFECTIVE_DATE,BULLETIN_URL',
    fallback: `${BCWS}/prevention/fire-bans-and-restrictions`,
  },
];

function collection(features = []) {
  return { type: 'FeatureCollection', features };
}

function canonicalTile(input) {
  const { z, x, y } = input || {};
  if (!Number.isInteger(z) || z < MIN_Z || z > MAX_Z ||
      !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    throw httpError('Invalid BC Wildfire tile coordinates', 400);
  }
  const factor = 2 ** (z - TILE_Z);
  return [Math.floor(x / factor), Math.floor(y / factor)];
}

function tileBounds(x, y) {
  const edge = 2 ** TILE_Z;
  const lng = col => (col / edge) * 360 - 180;
  const lat = row => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / edge))) * 180 / Math.PI;
  return [
    Math.max(lng(x), BC_BOUNDS[0]), Math.max(lat(y + 1), BC_BOUNDS[1]),
    Math.min(lng(x + 1), BC_BOUNDS[2]), Math.min(lat(y), BC_BOUNDS[3]),
  ];
}

function queryUrl(source, bounds) {
  const url = new URL(`${source.layer}/query`, BASE);
  url.search = new URLSearchParams({
    f: 'geojson', where: source.where, outFields: source.fields, returnGeometry: 'true',
    geometry: bounds.join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', outSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', geometryPrecision: '5', resultRecordCount: String(RECORD_CAP),
  });
  if (source.kind !== 'fire-point') url.searchParams.set('maxAllowableOffset', '0.0002');
  return url;
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().slice(0, 256) : '';
}

function officialLink(value, fallback) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (url.hostname === 'gov.bc.ca' || url.hostname.endsWith('.gov.bc.ca'))) return url.href;
  } catch {}
  return fallback;
}

function position(value) {
  return Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

function polygon(value) {
  return Array.isArray(value) && value.length > 0 &&
    value.every(ring => Array.isArray(ring) && ring.length >= 4 && ring.every(position));
}

function geometryValid(geometry, isPoint) {
  if (!geometry) return false;
  if (isPoint) return geometry.type === 'Point' && position(geometry.coordinates);
  if (geometry.type === 'Polygon') return polygon(geometry.coordinates);
  return geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) &&
    geometry.coordinates.length > 0 && geometry.coordinates.every(polygon);
}

function normalized(source, feature) {
  const props = feature?.properties;
  if (feature?.type !== 'Feature' || !props || typeof props !== 'object') {
    throw httpError('BC Wildfire returned an invalid feature');
  }
  const isRestriction = source.kind === 'fire-restriction';
  const isPoint = source.kind === 'fire-point';
  const status = cleanText(props.FIRE_STATUS);
  if (!isRestriction && /^(out|under control)$/i.test(status)) return null;
  if (!isRestriction && !status) throw httpError('BC Wildfire returned a fire without a status');

  const objectId = props.OBJECTID ?? feature.id;
  if (!(Number.isSafeInteger(objectId) || (typeof objectId === 'string' && /^[0-9]{1,24}$/.test(objectId))) ||
      !geometryValid(feature.geometry, isPoint)) {
    throw httpError('BC Wildfire returned an invalid ID or geometry');
  }

  const id = `${source.kind}:${objectId}`;
  const fireNumber = cleanText(props.FIRE_NUMBER);
  const name = isRestriction ? cleanText(props.NAME) || 'BC wildfire area restriction' :
    cleanText(props.INCIDENT_NAME) || cleanText(props.GEOGRAPHIC_DESCRIPTION) || fireNumber || 'BC wildfire';
  const sizeHa = isPoint ? props.CURRENT_SIZE : props.FIRE_SIZE_HECTARES;
  const observedAt = isRestriction ? props.ACCESS_STATUS_EFFECTIVE_DATE :
    isPoint ? props.IGNITION_DATE : props.TRACK_DATE;
  return {
    type: 'Feature',
    id,
    geometry: { type: feature.geometry.type, coordinates: feature.geometry.coordinates },
    properties: {
      kind: source.kind, id, name,
      status: isRestriction ? 'See official bulletin for status' : status,
      url: officialLink(isRestriction ? props.BULLETIN_URL : props.FIRE_URL, source.fallback),
      ...(fireNumber && !isRestriction ? { fireNumber } : {}),
      ...(Number.isFinite(sizeHa) && sizeHa >= 0 && !isRestriction ? { sizeHa } : {}),
      ...(Number.isSafeInteger(observedAt) && Math.abs(observedAt) <= 8.64e15 ? { observedAt } : {}),
    },
  };
}

async function readLimitedJson(response) {
  if (!response.body) throw httpError('BC Wildfire returned an empty response');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LAYER_BYTE_CAP) throw httpError('BC Wildfire response exceeded its size limit', 503);
      chunks.push(Buffer.from(value));
    }
    try {
      return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    } catch {
      throw httpError('BC Wildfire returned invalid JSON');
    }
  } finally {
    try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
}

async function querySource(source, bounds, fetchImpl, signal) {
  const response = await fetchImpl(queryUrl(source, bounds), { redirect: 'error', signal });
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw httpError(`BC Wildfire source returned HTTP ${response.status}`, response.status === 429 ? 503 : 502);
  }
  const data = await readLimitedJson(response);
  if (data?.error) {
    throw httpError('BC Wildfire reported an upstream query error', data.error.code === 429 ? 503 : 502);
  }
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
    throw httpError('BC Wildfire returned invalid GeoJSON');
  }
  if (data.exceededTransferLimit || data.properties?.exceededTransferLimit || data.features.length >= RECORD_CAP) {
    throw httpError('BC Wildfire query exceeded its record limit', 503);
  }
  return data.features.map(feature => normalized(source, feature)).filter(Boolean);
}

function createBackroadFire({ fetchImpl = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  let bytes = 0;
  function forget(key) {
    bytes -= cache.get(key).size;
    cache.delete(key);
  }
  function remember(key, value) {
    const size = Buffer.byteLength(JSON.stringify(value));
    if (size > CACHE_BYTE_CAP) return;
    while (cache.size >= MAX_CACHE_TILES || bytes + size > CACHE_BYTE_CAP) {
      forget(cache.keys().next().value);
    }
    cache.set(key, { value, size, expires: now() + CACHE_TTL });
    bytes += size;
  }
  return {
    async readTile(tile) {
      const [x, y] = canonicalTile(tile);
      const bounds = tileBounds(x, y);
      if (bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) return collection();
      const key = `${x}/${y}`;
      const cached = cache.get(key);
      if (cached) {
        if (now() < cached.expires) {
          cache.delete(key);
          cache.set(key, cached);
          return cached.value;
        }
        forget(key);
      }
      if (pending.has(key)) return pending.get(key);
      if (pending.size >= MAX_PENDING_TILES) throw httpError('BC Wildfire tile queue is busy', 503);
      const controller = new AbortController();
      const timeout = AbortSignal.timeout(7000);
      const signal = AbortSignal.any([timeout, controller.signal]);
      const task = (async () => {
        try {
          const layers = await Promise.all(sources.map(source => querySource(source, bounds, fetchImpl, signal)));
          const unique = new Map(layers.flat().map(feature => [feature.id, feature]));
          const value = collection([...unique.values()]);
          remember(key, value);
          return value;
        } catch (error) {
          const code = timeout.aborted ? 504 : error?.status || 502;
          throw httpError(timeout.aborted ? 'BC Wildfire request timed out' :
            error?.status ? error.message : 'BC Wildfire source could not be reached', code);
        } finally {
          controller.abort();
          pending.delete(key);
        }
      })();
      pending.set(key, task);
      return task;
    },
  };
}

module.exports = { createBackroadFire };
