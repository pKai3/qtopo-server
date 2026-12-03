"""Immutable downloaded study inputs shared through restart-safe hardlinks.

Only verified source bytes belong here, never GPX, routes or mutable study
metadata. The pool owns one link; every study owns another. The server's cache
adapter uses the same SQLite write transaction before testing link counts and
evicting unreferenced objects.
"""
from contextlib import contextmanager
import argparse
import copy
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import time
import uuid


HEX = re.compile(r'^[a-f0-9]{64}$')


def canonical_identity(identity):
    if not isinstance(identity, dict) or not identity:
        raise ValueError('A shared source requires an exact identity')
    value = json.dumps(identity, sort_keys=True, separators=(',', ':'), allow_nan=False)
    if len(value.encode()) > 16384:
        raise ValueError('Shared source identity is too large')
    return value


def fingerprint(file):
    info = file.lstat()
    if not file.is_file() or file.is_symlink():
        raise ValueError('Shared study sources must be regular files')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def digest(file):
    before = fingerprint(file)
    value = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    if fingerprint(file) != before:
        raise ValueError('Shared study source changed during verification')
    return value.hexdigest(), before


class SharedSourcePool:
    def __init__(self, root):
        self.root = Path(root).absolute()
        for directory in (self.root, self.root/'objects', self.root/'keys'):
            directory.mkdir(parents=True, exist_ok=True)
            if directory.is_symlink() or not directory.is_dir():
                raise ValueError('Shared study cache must use real directories')
        self.database = self.root/'pool.sqlite'
        if self.database.is_symlink():
            raise ValueError('Shared study cache lock must not be a link')

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.database, timeout=30, isolation_level=None)
        try:
            db.execute('CREATE TABLE IF NOT EXISTS pool_metadata (version INTEGER NOT NULL)')
            db.execute('BEGIN IMMEDIATE')
            yield
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
        finally:
            db.close()

    def key_file(self, identity):
        return self.root/'keys'/(hashlib.sha256(canonical_identity(identity).encode()).hexdigest()+'.json')

    def _record(self, identity):
        file = self.key_file(identity)
        try:
            if file.is_symlink() or file.stat().st_size > 65536:
                return None
            value = json.loads(file.read_text())
        except (FileNotFoundError, ValueError):
            return None
        if (not isinstance(value, dict) or value.get('version') != 1 or value.get('identity') != identity or
                not isinstance(value.get('sha256'), str) or not HEX.fullmatch(value['sha256']) or type(value.get('bytes')) is not int or
                value['bytes'] <= 0 or type(value.get('createdAt')) not in (int, float) or
                not math.isfinite(value['createdAt']) or value['createdAt'] < 0):
            return None
        return value

    def describe(self, identity):
        """Return source provenance only; checkout still validates the bytes."""
        return self._record(identity)

    def _link(self, source, target):
        target = Path(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_symlink() or target.parent.stat().st_dev != self.root.stat().st_dev:
            raise ValueError('Study inputs and shared cache must be on the same filesystem')
        temporary = target.with_name('.'+target.name+'.'+uuid.uuid4().hex+'.link')
        try:
            os.link(source, temporary)
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)

    def checkout(self, identity, target, max_age_seconds=None, expected_record=None):
        """Link a verified existing source into a study, or return a cache miss."""
        record = self._record(identity)
        if (record is None or (expected_record is not None and record != expected_record) or
                (max_age_seconds and time.time()-record['createdAt'] > max_age_seconds)):
            return False
        source = self.root/'objects'/(record['sha256']+'.blob')
        try:
            checksum, stamp = digest(source)
            if checksum != record['sha256'] or stamp[2] != record['bytes']:
                return False
            with self.transaction():
                # An eviction may have won before BEGIN IMMEDIATE. Recheck the
                # exact inode we verified before adding the persistent reference.
                if self._record(identity) != record or fingerprint(source) != stamp:
                    return False
                self._link(source, target)
            return True
        except FileNotFoundError:
            return False

    def publish(self, identity, source, expected_sha256=None, metadata=None, acquired_at=None):
        """Publish verified bytes and replace the study copy with its hardlink."""
        source = Path(source)
        checksum, stamp = digest(source)
        if stamp[2] <= 0 or (expected_sha256 is not None and checksum != expected_sha256):
            raise ValueError('Shared study source checksum does not match its proof')
        if stamp[0] != self.root.stat().st_dev:
            raise ValueError('Study inputs and shared cache must be on the same filesystem')
        key = self.key_file(identity)
        created_at = time.time() if acquired_at is None else acquired_at
        if type(created_at) not in (int,float) or not math.isfinite(created_at) or created_at < 0:
            raise ValueError('Shared source acquisition time must be finite')
        record = {'version': 1, 'identity': identity, 'sha256': checksum, 'bytes': stamp[2], 'createdAt': min(created_at,time.time())}
        if metadata is not None:
            record['metadata'] = metadata
        encoded = json.dumps(record, sort_keys=True, separators=(',', ':'), allow_nan=False)+'\n'
        if len(encoded.encode()) > 65536:
            raise ValueError('Shared source provenance is too large')
        target = self.root/'objects'/(checksum+'.blob')
        # Large checksums never hold the cross-process write lock.
        try:
            existing_hash, existing_stamp = digest(target)
            if existing_hash != checksum:
                raise ValueError('Shared study cache object checksum mismatch')
        except FileNotFoundError:
            existing_stamp = None
        with self.transaction():
            if fingerprint(source) != stamp:
                raise ValueError('Study source changed before sharing')
            if target.exists():
                current = fingerprint(target)
                if current[2] != stamp[2] or (existing_stamp is not None and current != existing_stamp):
                    raise ValueError('Shared study cache object changed before linking')
            else:
                os.link(source, target)
            self._link(target, source)
            current_record = self._record(identity)
            if current_record is not None and current_record['createdAt'] > record['createdAt']:
                # Adopting/deleting an older study must not roll the shared
                # URL lookup back from a more recently acquired source version.
                return record
            temporary = key.with_suffix('.'+uuid.uuid4().hex+'.tmp')
            try:
                temporary.write_text(encoded)
                os.replace(temporary, key)
            finally:
                temporary.unlink(missing_ok=True)
        return record


def pool_for_environment(environment=None):
    environment = os.environ if environment is None else environment
    root = environment.get('QTOPO_STUDY_CACHE_DIR', '').strip()
    return SharedSourcePool(root) if root else None


def chunk_provenance(metadata):
    """Keep reusable terrain proof/attribution, without a second request log."""
    result = copy.deepcopy(metadata)
    if isinstance(result.get('download'), dict):
        result['download'].pop('requests', None)
    source = result.get('source', {})
    if isinstance(source.get('service_raster_info'), dict):
        info = source['service_raster_info']
        source['service_raster_info'] = {key: info[key] for key in ('statistics', 'pixelType', 'bandCount') if key in info}
    return result


def source_acquired_at(proof, fallback=None):
    """Republishing/adoption never gives old URL-keyed bytes a new TTL."""
    modified = proof.get('sourceModifiedAt') if isinstance(proof,dict) else None
    if type(modified) in (int,float) and math.isfinite(modified) and modified >= 0:
        return modified
    retrieved = proof.get('retrievedAt',proof.get('created_at')) if isinstance(proof,dict) else None
    if isinstance(retrieved,str):
        try:
            parsed = dt.datetime.fromisoformat(retrieved.replace('Z','+00:00'))
            if parsed.tzinfo is not None:
                return max(0,parsed.timestamp())
        except ValueError:
            pass
    return fallback if fallback is not None else 0


CBMT_URL = 'https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer'
MRDEM_URL = 'https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif'


def _json_object(file, limit=2*1024**2):
    try:
        if file.is_symlink() or file.stat().st_size > limit:
            return {}
        result = json.loads(file.read_text())
        return result if isinstance(result, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def _children(directory):
    if directory.is_symlink() or not directory.is_dir():
        return ()
    return directory.iterdir()


def adopt_study(pool, directory):
    """Share legacy, checksummed raw inputs before deleting a study directory.

    Restrict discovery to the downloader's fixed source layouts. Never retain
    user GPX, case JSON, generated routes, raster mosaics or display products.
    An absent/malformed source proof is skipped; a storage failure propagates so
    the caller can leave its deletion journal and study directory retryable.
    """
    directory = Path(directory)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError('Study source adoption requires a real study directory')
    result = {'adopted': 0, 'skipped': 0}

    def adopt(identity, file, proof, metadata=None, acquired_at=None):
        checksum = proof.get('sha256') if isinstance(proof, dict) else None
        size = proof.get('bytes', proof.get('file_bytes')) if isinstance(proof, dict) else None
        if not isinstance(checksum, str) or not HEX.fullmatch(checksum) or file.is_symlink() or not file.is_file():
            result['skipped'] += 1
            return
        if size is not None and (type(size) is not int or size != file.stat().st_size):
            result['skipped'] += 1
            return
        actual, _ = digest(file)
        if actual != checksum:
            result['skipped'] += 1
            return
        pool.publish(identity, file, checksum, metadata=metadata, acquired_at=acquired_at)
        result['adopted'] += 1

    # The native tile plan and coverage proof identify the exact official PBFs.
    for query in _children(directory/'water'):
        if not query.name.startswith('query-') or query.is_symlink() or not query.is_dir():
            continue
        meta = _json_object(query/'metadata.json', 64*1024**2)
        coverage = meta.get('tileCoverage', {})
        if (meta.get('provider') != 'canada-cbmt-water' or meta.get('completeQuery') is not True or
                not isinstance(coverage, dict) or coverage.get('complete') is not True):
            continue
        plan = coverage.get('plan', {})
        tiles = plan.get('tiles', []) if isinstance(plan, dict) else []
        proofs = coverage.get('tiles', [])
        if not isinstance(tiles, list) or not isinstance(proofs, list):
            continue
        by_id = {proof.get('id'): proof for proof in proofs if isinstance(proof, dict) and isinstance(proof.get('id'), str)}
        responses = meta.get('responses', [])
        responses = responses if isinstance(responses,list) else []
        acquired = {item.get('url'):source_acquired_at(item,source_acquired_at(meta)) for item in responses
                    if isinstance(item,dict) and isinstance(item.get('url'),str) and item.get('complete') is True}
        known = {CBMT_URL+'/tilemap?f=json'}
        adopt({'kind': 'basemap-source', 'url': CBMT_URL+'/tilemap?f=json'}, query/'index.json', coverage.get('index'),
              acquired_at=acquired.get(CBMT_URL+'/tilemap?f=json',source_acquired_at(meta)))
        for tile in tiles:
            if not isinstance(tile, dict):
                continue
            z, x, y = (tile.get(key) for key in ('z', 'x', 'y'))
            if not (all(type(v) is int for v in (z,x,y)) and 0 <= z <= 16 and 0 <= x < 2**z and 0 <= y < 2**z):
                continue
            url = f'{CBMT_URL}/tile/{z}/{y}/{x}.pbf'
            name = f'tile-{z}-{x}-{y}.pbf'
            proof = by_id.get(f'{z}/{x}/{y}', {})
            if tile.get('url') != url or tile.get('file') != name or proof.get('complete') is not True:
                continue
            known.add(url)
            adopt({'kind':'basemap-source', 'url':url}, query/name, proof,
                  acquired_at=acquired.get(url,source_acquired_at(meta)))
        for response in responses:
            if (isinstance(response, dict) and response.get('complete') is True and isinstance(response.get('url'),str) and response['url'] in known and
                    isinstance(response.get('file'), str) and re.fullmatch(r'response-\d+\.bin', response['file'])):
                adopt({'kind':'basemap-source', 'url':response['url']}, query/response['file'], response,
                      acquired_at=source_acquired_at(response,source_acquired_at(meta)))

    terrain = directory/'terrain'
    if terrain.is_symlink():
        return result
    terrain_meta = _json_object(terrain/'metadata.json',16*1024**2)
    terrain_source = terrain_meta.get('source',{})
    completed_tiles = terrain_meta.get('tiles',[]) if isinstance(terrain_source,dict) and terrain_source.get('id')=='mapterhorn' else []
    completed_tiles = {item['url']:item for item in completed_tiles if isinstance(item,dict) and isinstance(item.get('url'),str)} if isinstance(completed_tiles,list) else {}
    for tile in _children(terrain/'tiles'):
        match = re.fullmatch(r'(\d+)-(\d+)-(\d+)\.webp', tile.name)
        if not match:
            continue
        z, x, y = map(int, match.groups())
        if not (0 <= z <= 15 and 0 <= x < 2**z and 0 <= y < 2**z):
            continue
        proof = _json_object(tile.with_suffix('.json'))
        url = f'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'
        completed = completed_tiles.get(url,{})
        if proof.get('url') == url and completed.get('sha256') == proof.get('sha256') and completed.get('bytes') == proof.get('bytes'):
            adopt({'kind':'mapterhorn-tile','url':url}, tile, proof,acquired_at=source_acquired_at(proof))

    for chunk in _children(terrain/'chunks'):
        if chunk.is_symlink() or not chunk.is_dir() or not re.fullmatch(r'(?:\d+|probe(?:-[a-z0-9-]+)?)', chunk.name):
            continue
        meta = _json_object(chunk/'metadata.json')
        source, crop, request = (meta.get(key, {}) for key in ('source','crop','request'))
        if not all(isinstance(value, dict) for value in (source,crop,request)):
            continue
        bbox = request.get('bbox_epsg4326')
        spacing = source.get('native_spacing_metres')
        survey = source.get('survey', {})
        raster_id = survey.get('raster_id') if isinstance(survey, dict) else None
        if (source.get('id') not in ('qld','nsw') or not isinstance(bbox, list) or len(bbox) != 4 or
                not all(type(v) in (float,int) and math.isfinite(v) for v in bbox) or
                type(spacing) not in (float,int) or not math.isfinite(spacing) or spacing <= 0 or
                (source['id'] == 'qld' and (type(raster_id) is not int or raster_id <= 0)) or
                crop.get('band_type') != 'Float32' or crop.get('nodata') != -9999):
            continue
        identity = {'kind':'arcgis-survey-chunk-v1', 'grid':[source['id'],raster_id,spacing,*(round(v,9) for v in bbox)]}
        adopt(identity, chunk/'elevation.tif', crop, chunk_provenance(meta),source_acquired_at(meta))

    report = _json_object(terrain/'download-report.json', 16*1024**2)
    version = report.get('version')
    if not isinstance(version, dict):
        metadata = _json_object(terrain/'metadata.json')
        source = metadata.get('source', {})
        version = source.get('version') if isinstance(source, dict) else None
    if (isinstance(version, dict) and version.get('url') == MRDEM_URL and type(version.get('bytes')) is int and
            version['bytes'] > 0 and isinstance(version.get('etag'), str) and re.fullmatch(r'"[^"\r\n]+"', version['etag'])):
        key = hashlib.sha256(json.dumps(version, sort_keys=True).encode()).hexdigest()
        ranges = terrain/'ranges'
        if not ranges.is_symlink():
            for file in _children(ranges/key):
                match = re.fullmatch(r'(\d+)-(\d+)\.bin', file.name)
                if not match:
                    continue
                start, end = map(int, match.groups())
                if not 0 <= start <= end < version['bytes'] or end-start+1 > 10*1024**2:
                    continue
                proof = _json_object(file.with_suffix('.json'))
                if proof.get('bytes') == end-start+1:
                    adopt({'kind':'mrdem-range-v1','version':version,'start':start,'end':end}, file, proof)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Retain verified source inputs independently of a deleted study.')
    parser.add_argument('--pool', type=Path, required=True)
    parser.add_argument('--adopt-study', type=Path, required=True)
    arguments = parser.parse_args()
    print(json.dumps(adopt_study(SharedSourcePool(arguments.pool), arguments.adopt_study)))
