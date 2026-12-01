// Keep source identities and existing textures while a replacement image loads.
// transformRequest resolves the latest snapshot only when MapLibre needs a tile.
export function reliefTileURL(url, datasets, origin) {
  const parsed=new URL(url,origin);
  if(parsed.origin!==origin)return url;
  const match=/^\/relief(?:-auto(?:-mosaic)?)?\/(qld|nsw)\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(parsed.pathname);
  if(!match || !datasets?.[match[1]])return url;
  return new URL(datasets[match[1]].tiles.replace('{z}',match[2]).replace('{x}',match[3]).replace('{y}',match[4]),origin).href;
}

export async function refreshReliefTiles({map,provider,before,after,isCurrent=()=>true,fetchImpl=fetch}) {
  let tiles;
  const old=/^\/(relief-auto(?:-mosaic)?)\/[^/]+\/([^/]+)\//.exec(before?.tiles||'');
  const next=/^\/(relief-auto(?:-mosaic)?)\/[^/]+\/([^/]+)\//.exec(after?.tiles||'');
  if(old && next && old[1]===next[1] && before.tiles.split('?')[1]===after.tiles.split('?')[1]) {
    try {
      const response=await fetchImpl(`/api/relief${next[1]==='relief-auto-mosaic'?'/mosaic':''}/changes/${provider}/${old[2]}/${next[2]}`,{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(response.ok){const data=await response.json();if(Array.isArray(data.tiles))tiles=data.tiles;}
    }catch{/* A restart or missed change history just refreshes this source. */}
  }
  if(isCurrent() && map.getSource('qtopo-relief') && (!tiles || tiles.length))map.refreshTiles('qtopo-relief',tiles);
}
