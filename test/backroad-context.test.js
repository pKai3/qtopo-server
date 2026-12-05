const {test}=require('node:test');
const assert=require('node:assert/strict');

test('optional closure, logging and wildfire layers validate and use separate sources',async()=>{
  const {backroadContextStyle}=await import('../public/backroad-context.mjs');
  const {validateStyleMin}=await import('@maplibre/maplibre-gl-style-spec');
  for(const key of ['closures','cutblocks','fire']){
    const {source,layers}=backroadContextStyle(key);
    assert.deepEqual(validateStyleMin({version:8,sources:{[layers[0].source]:source},layers}).map(x=>x.message),[]);
    if(key!=='fire')assert.equal(source.tiles[0],'/overlays/backroad-status/'+key+'/{z}/{x}/{y}.mvt');
  }
});

test('closure popup shows status and period without implying legal access',async()=>{
  const {backroadContextDetails}=await import('../public/backroad-context.mjs');
  const p=backroadContextDetails('closures',{id:'test-123',name:'Example',reason:'WILDLIFE_ACT',status:'INACTIVE',closurePeriod:'Nov 1–May 31'});
  assert.equal(p.url,'https://backroadstatus.com/zone/test-123');
  assert.ok(p.lines.includes('Period: Nov 1–May 31'));
  assert.ok(p.lines.includes('Reported status: Inactive'));
  assert.match(p.lines.at(-1),/official restrictions/);
  assert.equal(backroadContextDetails('closures',{id:'//evil.example'}).url,'https://backroadstatus.com/faq');
  assert.match(backroadContextDetails('fire',{url:'https://gov.bc.ca.evil.example/'}).url,/^https:\/\/www2\.gov\.bc\.ca\//);
});

test('wildfire viewport requests intersecting canonical tiles and no tiles outside BC',async()=>{
  const {fireViewportTiles}=await import('../public/backroad-context.mjs');
  const bounds=(w,s,e,n)=>({getWest:()=>w,getSouth:()=>s,getEast:()=>e,getNorth:()=>n});
  const tiles=fireViewportTiles(bounds(-124,49,-122,50));
  assert.ok(tiles.length>=2&&tiles.length<=12);
  assert.ok(tiles.every(tile=>tile.startsWith('8/')));
  assert.deepEqual(fireViewportTiles(bounds(150,-30,153,-27)),[]);
  assert.deepEqual(fireViewportTiles(bounds(-180,-85,180,85)),[]);
});
