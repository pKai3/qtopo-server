// Keep source identities and existing textures while a replacement image loads.
// transformRequest resolves the latest snapshot only when MapLibre needs a tile.
const compositeSource=tiles=>/^\/overlays\/hillshade\/compute-v1\//.test(tiles||'');
const supportedSource=tiles=>/^\/relief(?:-auto)?\/(qld|nsw)\//.test(tiles||'')||compositeSource(tiles);
export function reliefTileURL(url, datasets, origin) {
  const parsed=new URL(url,origin);
  if(parsed.origin!==origin)return url;
  const match=/^\/relief(?:-auto)?\/(qld|nsw)\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(parsed.pathname)
    ||/^\/overlays\/hillshade\/compute-v1\/([a-z0-9-]+)\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(parsed.pathname);
  if(!match || !supportedSource(datasets?.[match[1]]?.tiles))return url;
  return new URL(datasets[match[1]].tiles.replace('{z}',match[2]).replace('{x}',match[3]).replace('{y}',match[4]),origin).href;
}

async function changedTiles(provider,before,after,fetchImpl) {
  if(before?.tiles===after?.tiles)return [];
  // Retired/unknown sources from an older tab must not start fresh downloads
  // or be redirected onto the current survey source.
  if((before?.tiles&&!supportedSource(before.tiles))||(after?.tiles&&!supportedSource(after.tiles)))return [];
  if(compositeSource(before?.tiles)||compositeSource(after?.tiles)) {
    const ids=[...new Set([...Object.keys(before?.sources||{}),...Object.keys(after?.sources||{})])];
    if(!ids.length)return undefined;
    const changes=await Promise.all(ids.map(id=>changedTiles(id,before?.sources?.[id],after?.sources?.[id],fetchImpl)));
    if(changes.some(value=>value===undefined))return undefined;
    return [...new Map(changes.flat().map(tile=>[`${tile.z}/${tile.x}/${tile.y}`,tile])).values()];
  }
  let tiles;
  const old=/^\/relief-auto\/[^/]+\/([^/]+)\//.exec(before?.tiles||'');
  const next=/^\/relief-auto\/[^/]+\/([^/]+)\//.exec(after?.tiles||'');
  if(old && next && before.tiles.split('?')[1]===after.tiles.split('?')[1]) {
    try {
      const response=await fetchImpl(`/api/relief/changes/${provider}/${old[1]}/${next[1]}`,{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(response.ok){const data=await response.json();if(Array.isArray(data.tiles))tiles=data.tiles;}
    }catch{/* A restart or missed change history just refreshes this source. */}
  }
  return tiles;
}

export async function refreshReliefTiles({map,provider,before,after,requested=[],isCurrent=()=>true,fetchImpl=fetch}) {
  let tiles=await changedTiles(provider,before,after,fetchImpl);
  // A global composite can be displayed above NSW's native z15. Refresh the
  // requested child tiles, not merely an absent z15 tile ID in MapLibre.
  if(compositeSource(after?.tiles)&&tiles?.length)tiles=requested.length?affectedRasterTiles(tiles,requested,{metatileSize:1,bufferPx:0}):undefined;
  if(isCurrent() && map.getSource('qtopo-relief') && (!tiles || tiles.length))map.refreshTiles('qtopo-relief',tiles);
}

// Match the native metatile footprint, including its render buffer. A terrain
// change can affect a neighbouring map tile through that shared viewport.
export function affectedRasterTiles(changes,requested,{metatileSize=2,bufferPx=64}={}) {
  return [...requested].filter(tile=>{
    const n=2**tile.z,side=Math.min(metatileSize,n),x=Math.floor(tile.x/side)*side,y=Math.floor(tile.y/side)*side,b=bufferPx/512;
    return changes.some(t=>{
      const scale=2**t.z;
      return t.x/scale<Math.min(n,x+side+b)/n && (t.x+1)/scale>Math.max(0,x-b)/n
        && t.y/scale<Math.min(n,y+side+b)/n && (t.y+1)/scale>Math.max(0,y-b)/n;
    });
  });
}

export async function refreshRasterTiles({map,provider,before={},after={},requested=[],grid,isCurrent=()=>true,fetchImpl=fetch}) {
  const providers=provider==='auto'?['qld','nsw']:[provider];
  const changes=await Promise.all(providers.map(id=>changedTiles(id,before[id],after[id],fetchImpl)));
  if(!isCurrent() || !map.getSource('topo'))return;
  if(changes.some(tiles=>!tiles)){map.refreshTiles('topo');return;}
  const tiles=affectedRasterTiles(changes.flat(),requested,grid);
  if(tiles.length)map.refreshTiles('topo',tiles);
}
