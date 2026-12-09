const ENDPOINT='https://openmaps.gov.bc.ca/erdas-iws/ogc/wms/';
// Snapshot of the official EPSG:3857 catalogue extents (2026-12-08),
// snapped outwards to full metres. Includes the regional and BC-wide
// orthophoto mosaics; not hillshade, scans, satellite or geophysics.
// Lower-priority mosaics draw first (coarser, then older at equal spacing).
const MOSAICS=[
  ["bc_bc_bc_xc100m_bcalb_20070115",[-15484435,6018380,-12258154,8564861]],
  ["regional_mosaics_bc_greatervancouver_xb10m_bcalb_1991",[-13759943,6266359,-13573987,6401981]],
  ["regional_mosaics_bc_greatervancouver_xc10m_bcalb_1991",[-13759943,6266359,-13573987,6401981]],
  ["bc_bc_overview_xc10m_bcalb_1996",[-14091679,6266265,-13940750,6382230]],
  ["bc_bc_bc_xc10m_bcalb_20070115",[-15655893,5985491,-12279008,8558658]],
  ["regional_mosaics_bc_beach_xc5m_bcalb_1996",[-14037860,6267165,-13970068,6313696]],
  ["regional_mosaics_bc_uppkenn_xc4m_bcalb_1996",[-13983612,6293357,-13945130,6333546]],
  ["regional_mosaics_bc_tofino_xc4m_bcalb_1996",[-13994208,6309652,-13968871,6331291]],
  ["regional_mosaics_bc_sydney_xc4m_bcalb_1996",[-14069363,6333545,-14036205,6379130]],
  ["regional_mosaics_bc_moyeha_xc4m_bcalb_1996",[-14020126,6343549,-13983968,6369867]],
  ["regional_mosaics_bc_megin_xc4m_bcalb_1996",[-14055496,6346687,-14010097,6376046]],
  ["regional_mosaics_bc_meares_xc4m_bcalb_1996",[-14019402,6294492,-13999525,6316762]],
  ["regional_mosaics_bc_kennedy_xc4m_bcalb_1996",[-13996629,6274365,-13958358,6308272]],
  ["regional_mosaics_bc_hesquiat_xc4m_bcalb_1996",[-14091023,6333705,-14055340,6373366]],
  ["regional_mosaics_bc_fortune_xc4m_bcalb_1996",[-14004185,6289020,-13975826,6320572]],
  ["regional_mosaics_bc_flores_xc4m_bcalb_1996",[-14054609,6315946,-14030837,6343200]],
  ["regional_mosaics_bc_cypre_xc4m_bcalb_1996",[-14030857,6312863,-13994048,6349052]],
  ["regional_mosaics_bc_clayriv_xc4m_bcalb_1996",[-13980526,6300394,-13960959,6325844]],
  ["regional_mosaics_bc_bulson_xc4m_bcalb_1996",[-14007927,6316590,-13973715,6362440]],
  ["regional_mosaics_bc_bfield_xc4m_bcalb_1996",[-14040831,6325964,-14016283,6351363]],
  ["bc_bc_bc_xc2m_bcalb_20070115",[-15503157,6035330,-12283275,8538978]],
  ["regional_mosaics_bc_chilliwack_xb1m_bcalb_1995",[-13760938,6263242,-13387987,6487326]],
  ["regional_mosaics_bc_fraserhope_xc1m_bcalb_1995",[-13635284,6280842,-13511848,6355176]],
  ["regional_mosaics_bc_sunshinecoast_xb1m_albers_1996",[-13917878,6344234,-13641373,6552609]],
  ["bc_bc_bc_xb1m_bcalb_1995_2003",[-15087619,6171144,-12342381,8428371]],
  ["regional_mosaics_bc_093L093m_xc1m_bcalb_2003",[-14278779,7242719,-14068641,7560055]],
  ["regional_mosaics_bc_arrowlakes_xc1m_bcalb_1995_2004",[-13219948,6258594,-12975517,6672267]],
  ["bc_bc_bc_xc1m_bcalb_1995_2004",[-14965747,6146221,-12306184,8428466]],
  ["bc_bc_barkbeetle_xc1m_bcalb_2004",[-13852567,6185846,-12491335,7503605]],
  ["regional_mosaics_bc_kootenay_lakes_district_xc1m_utm11_1995_2005",[-13116676,6273268,-12861589,6639281]],
  ["regional_mosaics_bc_haida_gwaii_xb500mm_bcalb_1937",[-14713359,6773328,-14568660,6965293]],
  ["regional_mosaics_bc_howesound_xc500mm_bcalb_1994",[-13723561,6345267,-13711427,6388859]],
  ["regional_mosaics_bc_sunshinecoast_xc500mm_bcalb_1999",[-13930787,6337035,-13717319,6492377]],
  ["regional_mosaics_bc_squamishpemberton_xc500mm_bcalb_1999",[-13724746,6379752,-13640139,6541760]],
  ["regional_mosaics_bc_lowermainlandsection3_xc500mm_bcalb_1999",[-13618868,6269232,-13514048,6351062]],
  ["regional_mosaics_bc_lowermainlandsection2_xc500mm_bcalb_1999",[-13679707,6271845,-13606233,6344806]],
  ["regional_mosaics_bc_lowermainlandsection1_xc500mm_bcalb_1999",[-13749928,6272916,-13665116,6355340]],
  ["regional_mosaics_bc_lowermainland_xc500mm_bcalb_1999",[-13749928,6264662,-13514048,6356880]],
  ["regional_mosaics_bc_fraserriver_xb500mm_bcalb_2001",[-13619105,6282393,-13515041,6347573]],
  ["regional_mosaics_bc_sea_2sky_xc500mm_utm10_2009",[-13743629,6330000,-13641933,6520385]],
  ["regional_mosaics_bc_squamish_xc200mm_utm10_2009",[-13725934,6381448,-13692212,6424774]],
  ["regional_mosaics_bc_gvrd_east_xc200mm_utm10_2009",[-13698000,6272679,-13502492,6353545]],
  ["regional_mosaics_bc_bowen_xc200mm_utm10_2009",[-13742604,6330000,-13719972,6351723]],
  ["regional_mosaics_bc_okanagan_lake_xc200mm_2013_bcalb",[-13340441,6353009,-13274039,6515760]],
  ["regional_mosaics_Fire20214_2011_utm09_mosaic",[-14161949,7205251,-14152640,7210176]],
  ["regional_mosaics_Fire20148_2011_utm09_mosaic",[-14220195,7188518,-14199626,7206858]],
  ["regional_mosaics_Fire20242_2011_utm09_mosaic",[-14105611,7192274,-14091215,7202185]],
  ["regional_mosaics_fire20165_2011_utm09_mosaic",[-14120856,7164119,-14088966,7175185]],
  ["regional_mosaics_binta_mosaic_150mm_utm10_2011",[-13979071,7120612,-13890671,7152786]],
  ["regional_mosaics_nc_northcowichan_c10cm_utm10_2002_2007",[-13798466,6223629,-13747728,6283643]],
  ["regional_mosaics_bc_whistler_xc100mm_utm10_2009",[-13709083,6450552,-13675512,6476695]],
  ["regional_mosaics_bc_springerfire_mosaic_dfc_2008",[-13073473,6412854,-13066783,6421862]],
];
const BC_MOSAIC_REVISION=require('node:crypto').createHash('sha256').update(JSON.stringify(MOSAICS)).digest('hex').slice(0,12);
// The catalogue's rectangular extents can reach well past BC into Alberta.
const BC_EXTENT=[-15495000, 6020000, -12690000, 8405000];

function bcMosaicTile(bounds) {
  const [w,s,e,n]=bounds;
  if(w>=BC_EXTENT[2]||s>=BC_EXTENT[3]||e<=BC_EXTENT[0]||n<=BC_EXTENT[1])return null;
  const layers=MOSAICS.filter(([, [left,bottom,right,top]])=>left<e&&right>w&&bottom<n&&top>s).map(([id])=>id);
  if(!layers.length)return null;
  const size=256;
  return ENDPOINT+'?'+new URLSearchParams({SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetMap',
    LAYERS:layers.join(','),STYLES:layers.map(()=> '').join(','),CRS:'EPSG:3857',
    BBOX:bounds.join(','),WIDTH:size,HEIGHT:size,FORMAT:'image/png',TRANSPARENT:'TRUE'});
}

module.exports={bcMosaicTile,BC_MOSAIC_REVISION};
