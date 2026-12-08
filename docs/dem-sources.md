# DEM sources

A distance like **5 m** is the horizontal (XY) spacing between DEM grid cells. It is not vertical accuracy or contour interval. Published footprints show where a survey is listed, not whether every pixel is usable.

| Source | Grid spacing | QTopo use |
| --- | --- | --- |
| [Mapterhorn](https://mapterhorn.com/data-access/) ([coverage](https://mapterhorn.com/coverage/)) | Varies by region; 30 m global baseline with finer regional data | Default for new studies. See [integration notes](mapterhorn-integration.md). |
| [Queensland elevation service](https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer) ([survey coverage](https://spatial.information.qld.gov.au/arcgis/home/item.html?id=8863f9b61f44461ab03f064b2006f5a7)) | 1 m public LiDAR where available | Regional-first baseline and supported corridor refinement. |
| [NSW 5 m DEM](https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer) | Nominal 5 m | Live baseline source. NSW's 2 m contours are a vertical interval, not a 2 m DEM. |
| [Canada MRDEM](https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da) / [HRDEM](https://open.canada.ca/data/en/dataset/957782bf-847c-4644-a757-e383c0057995) | 30 m MRDEM; HRDEM spacing varies by survey | MRDEM baseline where configured; HRDEM for supported corridor refinement. See [Canadian acquisition](canada-dem-acquisition.md). |
| [NSW Spatial Services LiDAR via ELVIS](https://elevation.fsdf.org.au/) ([published NSW survey coverage](https://portal.spatial.nsw.gov.au/server/rest/services/Hosted/ReSSE_Discoverability_GDA2020/MapServer/1)) | Native 1 m or 2 m where available | **Manual external download only.** Not offered in QTopo's baseline or refinement UI. |

## NSW ELVIS: manual access

[Geoscience Australia's ELVIS guide](https://www.ga.gov.au/scientific-topics/national-location-information/elvis-elevation-information-system#find-and-download-the-data-you-need) describes an area-based order, not an on-demand raster feed. Specify an area, choose the NSW bare-earth **DEM** (not point clouds), and wait for the emailed ZIP link. The portal displays a 15 GB per-request limit. The NSW footprint layer lists availability and grid spacing, not download URLs or package sizes. No documented public endpoint for fetching the native NSW 1 m or 2 m raster on demand was verified. A failed catalogue search is not evidence of no survey coverage.

For manual analysis, retain the original grid, NoData, CRS, survey metadata and attribution. Do not upsample NSW 5 m and pass it off as a native 1 m or 2 m survey.
