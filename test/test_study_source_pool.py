"""Shared immutable sources stay pinned by studies and survive their deletion."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).parents[1]/'scripts'))
from study_source_pool import SharedSourcePool, adopt_study, CBMT_URL, MRDEM_URL


class PoolTests(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory();self.addCleanup(temporary.cleanup)
        self.root=Path(temporary.name);self.pool=SharedSourcePool(self.root/'pool')
        self.identity={'kind':'fixture-tile','url':'https://example.invalid/tiles/4/5/6.pbf'}

    def source(self,name,content=b'verified tile bytes'):
        target=self.root/name/'tile.pbf';target.parent.mkdir();target.write_bytes(content)
        return target

    def test_two_studies_pin_one_object_then_orphan_reuse_survives_restart(self):
        first=self.source('study-a');record=self.pool.publish(self.identity,first)
        obj=self.pool.root/'objects'/(record['sha256']+'.blob')
        second=self.root/'study-b'/'tile.pbf'
        self.assertTrue(self.pool.checkout(self.identity,second))
        self.assertEqual({first.stat().st_ino,second.stat().st_ino,obj.stat().st_ino},{obj.stat().st_ino})
        self.assertEqual(obj.stat().st_nlink,3)
        shutil.rmtree(first.parent)
        self.assertEqual(obj.stat().st_nlink,2);self.assertEqual(second.read_bytes(),b'verified tile bytes')
        shutil.rmtree(second.parent)
        self.assertEqual(obj.stat().st_nlink,1,'Last study removal releases the cache pin without deleting its source')
        restarted=SharedSourcePool(self.pool.root);third=self.root/'study-c'/'tile.pbf'
        self.assertTrue(restarted.checkout(self.identity,third));self.assertEqual(obj.stat().st_nlink,2)

    def test_parallel_publication_deduplicates_sources_and_preserves_identity(self):
        sources=[self.source('study-'+str(i)) for i in range(4)]
        with ThreadPoolExecutor(max_workers=4) as workers:
            list(workers.map(lambda file:self.pool.publish(self.identity,file),sources))
        objects=list((self.pool.root/'objects').glob('*.blob'))
        self.assertEqual(len(objects),1);self.assertEqual(objects[0].stat().st_nlink,5)
        self.assertFalse(self.pool.checkout({**self.identity,'url':'https://example.invalid/other'},self.root/'wrong'))

    def test_rejects_mismatched_proofs_corrupt_bytes_and_forged_key_metadata(self):
        source=self.source('study-a')
        with self.assertRaisesRegex(ValueError,'proof'):
            self.pool.publish(self.identity,source,'0'*64)
        record=self.pool.publish(self.identity,source)
        file=self.pool.key_file(self.identity);value=json.loads(file.read_text());value['identity']={'kind':'other'}
        file.write_text(json.dumps(value));self.assertFalse(self.pool.checkout(self.identity,self.root/'bad'))
        value['identity']=self.identity;file.write_text(json.dumps(value))
        obj=self.pool.root/'objects'/(record['sha256']+'.blob');obj.write_bytes(b'corruption')
        self.assertFalse(self.pool.checkout(self.identity,self.root/'bad'))
        self.assertFalse((self.root/'bad').exists())

    def test_eviction_transaction_serializes_checkout_and_cannot_remove_new_study_link(self):
        source=self.source('study-a');record=self.pool.publish(self.identity,source);source.unlink()
        obj=self.pool.root/'objects'/(record['sha256']+'.blob');destination=self.root/'study-b'/'tile.pbf'
        started=threading.Event()
        def checkout():
            started.set();return SharedSourcePool(self.pool.root).checkout(self.identity,destination)
        with ThreadPoolExecutor(max_workers=1) as worker:
            with self.pool.transaction():
                pending=worker.submit(checkout);self.assertTrue(started.wait(1))
                time.sleep(.05);self.assertFalse(pending.done())
                self.assertEqual(obj.stat().st_nlink,1);obj.unlink()
            self.assertFalse(pending.result(timeout=2))
        self.assertFalse(destination.exists(),'Eviction wins cleanly; acquisition becomes a miss')

    def test_published_data_does_not_mutate_when_a_study_replaces_its_input(self):
        source=self.source('study-a');record=self.pool.publish(self.identity,source)
        replacement=source.with_suffix('.tmp');replacement.write_bytes(b'new version');os.replace(replacement,source)
        old=self.pool.root/'objects'/(record['sha256']+'.blob')
        self.assertEqual(old.read_bytes(),b'verified tile bytes');self.assertEqual(old.stat().st_nlink,1)
        self.assertEqual(hashlib.sha256(old.read_bytes()).hexdigest(),record['sha256'])

    def legacy_study(self):
        directory=self.root/'legacy';directory.mkdir()
        def raw(relative,content):
            target=directory/relative;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(content)
            return target,{'sha256':hashlib.sha256(content).hexdigest(),'bytes':len(content)}
        query=directory/'water'/'query-legacy'
        index,index_proof=raw('water/query-legacy/index.json',b'{"index":true}')
        tile,tile_proof=raw('water/query-legacy/tile-2-1-3.pbf',b'checked Canadian tile')
        url=CBMT_URL+'/tile/2/3/1.pbf'
        response,_=raw('water/query-legacy/response-0001.bin',tile.read_bytes())
        metadata={'provider':'canada-cbmt-water','completeQuery':True,'retrievedAt':'2001-09-09T01:46:40+00:00',
            'tileCoverage':{'complete':True,'index':index_proof,'plan':{'tiles':[{'z':2,'x':1,'y':3,'id':'2/1/3','url':url,'file':tile.name}]},
                            'tiles':[{'id':'2/1/3','complete':True,**tile_proof}]},
            'responses':[{'url':url,'complete':True,'file':response.name,'retrievedAt':'2001-09-09T01:46:40+00:00',**tile_proof}]}
        (query/'metadata.json').write_text(json.dumps(metadata))
        mapterhorn,proof=raw('terrain/tiles/3-2-4.webp',b'checked terrain RGB')
        mapterhorn_proof={**proof,'url':'https://tiles.mapterhorn.com/3/2/4.webp'}
        mapterhorn.with_suffix('.json').write_text(json.dumps(mapterhorn_proof))
        (directory/'terrain'/'metadata.json').write_text(json.dumps({'source':{'id':'mapterhorn'},'tiles':[mapterhorn_proof]}))
        chunk,proof=raw('terrain/chunks/1/elevation.tif',b'checked survey chunk')
        chunk.with_name('metadata.json').write_text(json.dumps({'source':{'id':'qld','native_spacing_metres':1,'survey':{'raster_id':123}},
            'request':{'bbox_epsg4326':[150,-28,150.1,-27.9]},'crop':{**proof,'nodata':-9999,'band_type':'Float32'}}))
        version={'url':MRDEM_URL,'etag':'"version-1"','bytes':1024,'last_modified':None}
        key=hashlib.sha256(json.dumps(version,sort_keys=True).encode()).hexdigest()
        byte_range,proof=raw(f'terrain/ranges/{key}/16-31.bin',b'0123456789abcdef')
        byte_range.with_suffix('.json').write_text(json.dumps(proof))
        (directory/'terrain'/'download-report.json').write_text(json.dumps({'version':version}))
        private,_=raw('original.gpx',b'private recording never cached')
        raw('output/case/route.geojson',b'private route never cached')
        raw('terrain/elevation.tif',b'generated mosaic never cached')
        return directory,[index,tile,response,mapterhorn,chunk,byte_range],private

    def test_legacy_adoption_retains_only_proved_raw_sources_and_releases_on_delete(self):
        directory,files,private=self.legacy_study()
        report=adopt_study(self.pool,directory)
        self.assertEqual(report,{'adopted':6,'skipped':0})
        self.assertEqual(private.stat().st_nlink,1)
        self.assertTrue(all(file.stat().st_nlink>1 for file in files))
        objects=list((self.pool.root/'objects').glob('*.blob'))
        self.assertEqual(len(objects),5,'Response snapshot and PBF share one object')
        contents={file.read_bytes() for file in objects}
        self.assertFalse(any(b'private' in value or b'mosaic' in value for value in contents))
        shutil.rmtree(directory)
        self.assertTrue(all(file.stat().st_nlink==1 for file in objects))
        restarted=SharedSourcePool(self.pool.root)
        self.assertTrue(restarted.checkout({'kind':'mapterhorn-tile','url':'https://tiles.mapterhorn.com/3/2/4.webp'},self.root/'restored.webp'))

    def test_legacy_adoption_preserves_original_acquisition_age(self):
        directory,_,_=self.legacy_study()
        adopt_study(self.pool,directory)
        identity={'kind':'basemap-source','url':CBMT_URL+'/tile/2/3/1.pbf'}
        self.assertEqual(self.pool.describe(identity)['createdAt'],1000000000)
        self.assertFalse(self.pool.checkout(identity,self.root/'expired.pbf',max_age_seconds=24*3600))
        self.assertTrue(self.pool.checkout(identity,self.root/'historic.pbf'))

    def test_adopting_old_study_does_not_replace_newer_shared_url_version(self):
        directory,_,_=self.legacy_study()
        identity={'kind':'basemap-source','url':CBMT_URL+'/tile/2/3/1.pbf'}
        fresh=self.source('fresh-study',b'new source version')
        record=self.pool.publish(identity,fresh,acquired_at=time.time())
        adopt_study(self.pool,directory)
        self.assertEqual(self.pool.describe(identity),record)
        self.assertTrue(self.pool.checkout(identity,self.root/'latest.pbf',max_age_seconds=3600))
        self.assertEqual((self.root/'latest.pbf').read_bytes(),b'new source version')
        self.assertTrue(any(file.read_bytes()==b'checked Canadian tile' for file in (self.pool.root/'objects').glob('*.blob')))

    def test_source_key_replacement_cannot_pair_old_metadata_with_new_bytes(self):
        first=self.source('old-version',b'old bytes');second=self.source('new-version',b'new bytes')
        old=self.pool.publish(self.identity,first,acquired_at=1)
        self.pool.publish(self.identity,second,acquired_at=2)
        target=self.root/'checkout.pbf'
        self.assertFalse(self.pool.checkout(self.identity,target,expected_record=old))
        self.assertFalse(target.exists())
        self.assertTrue(self.pool.checkout(self.identity,target))
        self.assertEqual(target.read_bytes(),b'new bytes')

    def test_invalid_legacy_proofs_are_skipped_but_storage_failure_blocks_removal(self):
        directory,files,_=self.legacy_study()
        files[3].write_bytes(b'corrupted source')
        report=adopt_study(self.pool,directory)
        self.assertEqual(report,{'adopted':5,'skipped':1})
        with patch.object(self.pool,'publish',side_effect=OSError('disk unavailable')):
            with self.assertRaisesRegex(OSError,'disk unavailable'):
                adopt_study(self.pool,directory)
        self.assertTrue(directory.exists())

    def test_empty_legacy_fixture_cli_and_oversize_provenance_do_not_mutate_inputs(self):
        directory=self.root/'empty';directory.mkdir();(directory/'request.json').write_text('{}')
        result=subprocess.run([sys.executable,str(Path(__file__).parents[1]/'scripts/study_source_pool.py'),
                              '--pool',str(self.pool.root),'--adopt-study',str(directory)],check=True,capture_output=True,text=True)
        self.assertEqual(json.loads(result.stdout),{'adopted':0,'skipped':0})
        source=self.source('large-metadata')
        with self.assertRaisesRegex(ValueError,'provenance'):
            self.pool.publish(self.identity,source,metadata={'description':'x'*65536})
        self.assertEqual(source.stat().st_nlink,1)
        self.assertEqual(list((self.pool.root/'objects').iterdir()),[])


if __name__=='__main__':unittest.main()
