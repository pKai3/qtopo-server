"""Official HRDEM assets, honest fallback and bounded numeric terrain windows."""
import copy
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).parents[1]/'scripts'))
import dem_canada_hrdem as hrdem

BOUNDS = [-123.1300, 49.3200, -123.1299, 49.3201]


def item(spacing=1):
    collection = f'hrdem-mosaic-{spacing}m'
    identifier = f'2_3-mosaic-{spacing}m'
    return {'id':identifier,'collection':collection,'properties':{'proj:epsg':3979,'updated':'2026-12-04'},
            'assets':{'dtm':{'href':f'{hrdem.ASSET_HOST}/{collection}/{identifier}-dtm.tif',
                             'data_type':'float32','nodata':hrdem.NODATA}}}


def result(*items, **other):
    return {'type':'FeatureCollection','features':list(items),'numberMatched':len(items),**other}


class ContractTests(unittest.TestCase):
    def test_catalogue_assets_are_only_verified_official_bare_earth(self):
        official = item(1)
        self.assertEqual(hrdem._assets(result(official),1)[0]['url'],official['assets']['dtm']['href'])
        for wrong in ('https://elsewhere.example/2_3-mosaic-1m-dtm.tif',
                      official['assets']['dtm']['href'].replace('-dtm.tif','-dsm.tif')):
            alternate = copy.deepcopy(official)
            alternate['assets']['dtm']['href'] = wrong
            with self.assertRaises(hrdem.HrdemError): hrdem._assets(result(alternate),1)
        with self.assertRaises(hrdem.HrdemError): hrdem._assets(result(item(2)),1)

    def test_catalogue_pagination_is_not_silently_ignored(self):
        with self.assertRaises(hrdem.HrdemError):
            hrdem._assets(result(item(),links=[{'rel':'next'}]),1)
        self.assertEqual(hrdem._assets(result(),1),[])

    def test_native_grid_bounds_and_aligned_overlap(self):
        self.assertEqual(hrdem._grid([-9.7,2.1,5.6,15.1],2),[-12,0,8,18])
        tiff={'bands':[{'type':'Float32','noDataValue':hrdem.NODATA}],
              'geoTransform':[0,2,0,20,0,-2],'size':[10,10],
              'coordinateSystem':{'wkt':'PROJCRS["NAD83(CSRS) / Canada Atlas Lambert",ID["EPSG",3979]]'}}
        self.assertEqual(hrdem._window([-2,4,6,8],tiff,2),[0,6,3,2])
        self.assertIsNone(hrdem._window([-10,4,-2,8],tiff,2))
        with self.assertRaises(hrdem.HrdemError): hrdem._window([0,2,6,8],tiff,1)

    def test_no_fallback_on_catalogue_or_validation_error(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(hrdem,'_extent',return_value=(0,0,2,2)), \
                patch.object(hrdem,'_crop',side_effect=hrdem.HrdemError('upstream failed')) as crop, \
                patch.object(hrdem.shutil,'which',return_value='/gdal'):
            with self.assertRaisesRegex(hrdem.HrdemError,'upstream failed'):
                hrdem.fetch_hrdem_region(BOUNDS,tmp)
            self.assertEqual(crop.call_count,1)
            self.assertFalse((Path(tmp)/'metadata.json').exists())

    def test_no_coverage_reports_both_native_collections(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(hrdem,'_extent',return_value=(0,0,2,2)), \
                patch.object(hrdem,'_crop',side_effect=hrdem.HrdemNoCoverage('all nodata')) as crop, \
                patch.object(hrdem.shutil,'which',return_value='/gdal'):
            with self.assertRaises(hrdem.HrdemNoCoverage): hrdem.fetch_hrdem_region(BOUNDS,tmp)
            self.assertEqual([call.args[3] for call in crop.call_args_list],[1,2])
            report=json.loads((Path(tmp)/'download-report.json').read_text())
            self.assertEqual(report['attempts'][0]['reason'],'all nodata')


class Response(io.BytesIO):
    def __init__(self, body, status, headers, url):
        super().__init__(body)
        self.status,self.headers,self.url=status,headers,url

    def geturl(self):
        return self.url


@unittest.skipUnless(shutil.which('gdal_translate'),'GDAL command-line tools required')
class NumericFixtureTests(unittest.TestCase):
    def test_real_gdal_windows_use_exact_pinned_ranges_and_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            ext=hrdem._extent(BOUNDS,lambda:None)
            rasters={}
            for spacing in (1,2):
                left,bottom,right,top=hrdem._grid(ext,spacing)
                src=root/f'native-{spacing}.tif'
                hrdem._run(['gdal_create','-of','GTiff','-ot','Float32','-a_srs','EPSG:3979',
                            '-outsize',str((right-left)//spacing),str((top-bottom)//spacing),
                            '-a_ullr',str(left),str(top),str(right),str(bottom),'-a_nodata',str(hrdem.NODATA),
                            '-burn',str(hrdem.NODATA if spacing==1 else 321.25),str(src)])
                cog=root/f'cog-{spacing}.tif'
                hrdem._run(['gdal_translate','-q','-of','COG',str(src),str(cog)])
                rasters[spacing]=cog.read_bytes()

            requests=[]
            def opener(request, **_kw):
                url=request.full_url
                spacing=1 if 'mosaic-1m' in url else 2
                if url.startswith(hrdem.STAC_URL):
                    raw=json.dumps(result(item(spacing))).encode()
                    return Response(raw,200,{'Content-Length':str(len(raw))},url)
                self.assertEqual(url,item(spacing)['assets']['dtm']['href'])
                raw=rasters[spacing]
                etag=f'"fixture-{spacing}"'
                headers={'Accept-Ranges':'bytes','ETag':etag,'Content-Length':str(len(raw))}
                if request.get_method()=='HEAD':
                    return Response(b'',200,headers,url)
                range_header=request.get_header('Range')
                self.assertTrue(range_header.startswith('bytes='))
                self.assertEqual(request.get_header('If-match'),etag)
                first,last=map(int,range_header[6:].split('-'))
                requests.append((spacing,first,last))
                self.assertLess(last,len(raw))
                headers.update({'Content-Range':f'bytes {first}-{last}/{len(raw)}',
                                'Content-Length':str(last-first+1)})
                return Response(raw[first:last+1],206,headers,url)
            meta=hrdem.fetch_hrdem_region(BOUNDS,root/'output',opener=opener,max_pixels=1000)
            self.assertEqual(meta['source']['native_spacing_metres'],2)
            self.assertEqual(meta['crop']['minimum'],321.25)
            self.assertEqual(meta['crop']['valid_fraction'],1)
            self.assertEqual([a['result'] for a in meta['download']['attempts']],['no coverage','available'])
            self.assertEqual({spacing for spacing,*_ in requests},{1,2})
            self.assertEqual(meta['crop']['sha256'],hrdem._sha(root/'output/elevation.tif'))

    def test_cell_limit_blocks_before_pinning_any_raster(self):
        class Reader:
            def discover(self,*_):
                return [{'id':'never accessed','url':'never accessed'}]
        with self.assertRaisesRegex(hrdem.HrdemError,'cell budget'):
            hrdem._crop(Reader(),BOUNDS,[0,0,1000,1000],1,Path('/not-written'),100)


if __name__=='__main__': unittest.main()
