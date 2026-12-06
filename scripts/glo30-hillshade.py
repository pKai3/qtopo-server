"""Render one display-only hillshade tile from public Copernicus GLO-30 COGs."""
import io
import math
import struct
import sys
import urllib.error
import urllib.request
import zlib

import numpy as np
from osgeo import gdal

SIZE = 256
WORLD = math.pi * 6378137
NODATA = -32767
SOURCE = 'https://copernicus-dem-30m.s3.eu-central-1.amazonaws.com'
MIN_ZOOM, MAX_ZOOM = 8, 12


def cog_url(lon, lat):
    code = f"{'N' if lat >= 0 else 'S'}{abs(lat):02d}_00_{'E' if lon >= 0 else 'W'}{abs(lon):03d}_00"
    key = f'Copernicus_DSM_COG_10_{code}_DEM'
    return f'{SOURCE}/{key}/{key}.tif'


def geographic(x, y):
    return math.degrees(x / 6378137), math.degrees(math.atan(math.sinh(y / 6378137)))


def tile_bounds(z, x, y, halo=1):
    if not MIN_ZOOM <= z <= MAX_ZOOM or not (0 <= x < 2 ** z and 0 <= y < 2 ** z):
        raise ValueError('Invalid GLO-30 tile coordinates')
    span = 2 * WORLD / 2 ** z
    pad = halo * span / SIZE
    w, n = -WORLD + x * span, WORLD - y * span
    return (w-pad, n-span-pad, w+span+pad, n+pad), span / SIZE


def source_urls(bounds):
    w, s = geographic(*bounds[:2])
    e, n = geographic(*bounds[2:])
    return [cog_url(x, y) for y in range(max(-90, math.floor(s)), min(90, math.ceil(n)))
            for x in range(max(-180, math.floor(w)), min(180, math.ceil(e)))]


def shade(elevation, ground_step):
    valid = np.isfinite(elevation) & (elevation != NODATA)
    observed = valid[1:-1, 1:-1] & valid[1:-1, :-2] & valid[1:-1, 2:] & valid[:-2, 1:-1] & valid[2:, 1:-1]
    east = (elevation[1:-1, 2:] - elevation[1:-1, :-2]) / (2 * ground_step)
    north = (elevation[:-2, 1:-1] - elevation[2:, 1:-1]) / (2 * ground_step)
    altitude, azimuth = math.radians(45), math.radians(335)
    flat = math.sin(altitude)
    light = ((flat - math.cos(altitude) * (east * math.sin(azimuth) + north * math.cos(azimuth)))
             / np.sqrt(1 + east**2 + north**2))
    light = np.where(observed, np.clip(light, 0, 1), flat)
    intensity = light - flat
    alpha = np.where(intensity < 0, -intensity / flat, intensity / (1-flat))
    rgba = np.zeros((SIZE, SIZE, 4), dtype=np.uint8)
    rgba[:, :, :3] = (intensity[:, :, None] > 0) * 255
    rgba[:, :, 3] = np.rint(np.clip(alpha, 0, 1) * 146).astype(np.uint8)
    return rgba


def png(rgba):
    def chunk(tag, data):
        framed = tag + data
        return struct.pack('>I', len(data)) + framed + struct.pack('>I', zlib.crc32(framed))
    output = io.BytesIO()
    output.write(b'\x89PNG\r\n\x1a\n')
    output.write(chunk(b'IHDR', struct.pack('>2I5B', SIZE, SIZE, 8, 6, 0, 0, 0)))
    output.write(chunk(b'IDAT', zlib.compress(b''.join(b'\0' + row.tobytes() for row in rgba))))
    output.write(chunk(b'IEND', b''))
    return output.getvalue()


def open_source(url):
    # Only a confirmed missing object is transparent. Authentication,
    # throttling and transport errors are not silently treated as water.
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=5):
            pass
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    return gdal.Open('/vsicurl/' + url)


def render(z, x, y, load=open_source):
    bounds, spacing = tile_bounds(z, x, y)
    rasters = [r for url in source_urls(bounds) if (r := load(url)) is not None]
    if not rasters:
        return png(np.zeros((SIZE, SIZE, 4), dtype=np.uint8))
    dem = gdal.Warp('', rasters, format='MEM', dstSRS='EPSG:3857', outputBounds=bounds,
                    width=SIZE+2, height=SIZE+2, dstNodata=NODATA, outputType=gdal.GDT_Float32,
                    resampleAlg=gdal.GRA_Average)
    _, lat = geographic(0, (bounds[1]+bounds[3])/2)
    ground_step = spacing * math.cos(math.radians(lat))
    return png(shade(dem.ReadAsArray(), ground_step))


if __name__ == '__main__':
    gdal.UseExceptions()
    for key, value in {'GDAL_DISABLE_READDIR_ON_OPEN':'EMPTY_DIR', 'GDAL_PAM_ENABLED':'NO',
                       'GDAL_HTTP_TIMEOUT':'7', 'GDAL_HTTP_CONNECTTIMEOUT':'4',
                       'GDAL_HTTP_MAX_RETRY':'0', 'GDAL_HTTP_MULTIRANGE':'SERIAL',
                       'CPL_VSIL_CURL_CACHE_SIZE':'8388608'}.items():
        gdal.SetConfigOption(key, value)
    sys.stdout.buffer.write(render(*map(int, sys.argv[1:])))
