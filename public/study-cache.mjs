const ID = /^[a-z0-9-]{1,100}$/;
const OWNED = /^\/(?:vector|raster|ready|terrain\/mapterhorn|overlays\/(?:hillshade|strava)|satellite|resources)\//;
const INPUT = /^\/api\/routing\/(?:trails|streams|vegetation|intermittent-water|polygons)\//;
function ownedTile(url, origin) {
  let target;
  try { target = new URL(url, origin); } catch { return null; }
  if (target.origin !== origin || !OWNED.test(target.pathname)) return null;
  const match = /\/(\d{1,2})\/(\d+)\/(\d+)\.(?:pbf|png|jpg|webp|image|json)$/.exec(target.pathname);
  if (!match) return null;
  const [z,x,y] = match.slice(1).map(Number), n = 2 ** z;
  if (z > 24 || x < 0 || y < 0 || x >= n || y >= n) return null;
  const latitude = row => Math.atan(Math.sinh(Math.PI * (1-2*row/n))) * 180/Math.PI;
  return [x/n*360-180, latitude(y+1), (x+1)/n*360-180, latitude(y)];
}
const intersects = (a,b) => Array.isArray(b) && b.length===4 && b.every(Number.isFinite)
  && a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

// Tag only our cache-backed read routes. In particular, never disclose the
// study identifier to external imagery, search, or copied third-party URLs.
export function studyCacheRequest(url, studyId, { origin = globalThis.location?.origin, headers, bounds } = {}) {
  const result = { url };
  if (headers) {
    const safe = new Headers(headers); safe.delete('X-QTopo-Study');
    result.headers = Object.fromEntries(safe);
  }
  if (typeof studyId !== 'string' || !ID.test(studyId) || !origin) return result;
  let target;
  try { target = new URL(url, origin); } catch { return result; }
  if (target.origin !== origin || (!OWNED.test(target.pathname) && !INPUT.test(target.pathname))) return result;
  const tile = ownedTile(url, origin);
  if (bounds && tile && !intersects(tile, bounds)) return result;
  result.headers ||= {};
  result.headers['X-QTopo-Study'] = studyId;
  return result;
}

// A shared MapLibre map retains loaded tiles across mode/study changes. HEAD
// requests register those existing server files without replacing map sources,
// downloading tile bodies, or disclosing arbitrary URLs to the server.
export function createStudyCacheTracker({ getStudy, fetchImpl=globalThis.fetch, origin=globalThis.location?.origin,
  maxEntries=256, concurrency=4 }={}) {
  const recent = new Map();
  let signature='', generation=0, controller, queue=[], active=0, disposed=false;
  function pump() {
    while (!disposed && queue.length && active<concurrency) {
      const job=queue.shift(), study=getStudy?.();
      if(job.generation!==generation || study?.id!==job.study.id)continue;
      const request=studyCacheRequest(job.url,study.id,{origin,bounds:study.bounds});
      if(!request.headers?.['X-QTopo-Study'])continue;
      active++;
      Promise.resolve().then(()=>{
        if(disposed||job.generation!==generation||job.signal.aborted)throw new DOMException('Aborted','AbortError');
        return fetchImpl(job.url,{method:'HEAD',headers:request.headers,cache:'reload',signal:job.signal});
      })
        .then(response=>{if(response.ok&&generation===job.generation)recent.get(job.url)?.owners.add(study.id);})
        .catch(()=>{}).finally(()=>{active--;pump();});
    }
  }
  function sync() {
    if(disposed)return;
    const study=getStudy?.(), next=study?JSON.stringify([study.id,study.bounds]):'';
    if(next===signature)return;
    signature=next;generation++;controller?.abort();queue=[];controller=new AbortController();
    if(!study || !ID.test(study.id))return;
    for(const [url,entry]of [...recent].reverse())if(!entry.owners.has(study.id)&&intersects(entry.bounds,study.bounds))
      queue.push({url,study,generation,signal:controller.signal});
    pump();
  }
  return {
    sync,
    request(url,type) {
      sync();
      const study=getStudy?.(), request=studyCacheRequest(url,study?.id,{origin,bounds:study?.bounds});
      const bounds=type==='Tile'&&ownedTile(url,origin);
      if(bounds&&!disposed) {
        const entry=recent.get(url)||{bounds,owners:new Set()};recent.delete(url);recent.set(url,entry);
        if(request.headers?.['X-QTopo-Study'])entry.owners.add(study.id);
        while(recent.size>maxEntries)recent.delete(recent.keys().next().value);
      }
      return request;
    },
    dispose(){disposed=true;generation++;controller?.abort();queue=[];recent.clear();},
  };
}

export function studyCacheFetch(studyId, { fetchImpl = globalThis.fetch, origin = globalThis.location?.origin } = {}) {
  return (url, options = {}) => {
    const request = studyCacheRequest(url, studyId, { origin, headers: options.headers });
    return fetchImpl(url, { ...options, ...(request.headers ? { headers: request.headers } : {}) });
  };
}
