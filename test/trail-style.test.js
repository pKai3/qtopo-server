const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {improveTrailVisibility}=require('../lib/trail-style');
const {scaleValue}=require('../lib/styles');
test('maintained trail styles gain contrast without altering trail geometry, filters or bridge casings',()=>{
  const profiles=['readable','readable-light','mobile-2x','mobile-3x','mobile-light'];
  for(const id of profiles)for(const [provider,style] of Object.entries(require(`../styles/${id}.json`).styles)){
    const copy=structuredClone(style),next=improveTrailVisibility(style,{id:provider},scaleValue);
    assert.deepEqual(style,copy,'installed profile is not overwritten');
    assert.deepEqual(validateStyleMin(next),[],`${id}/${provider}`);
    const halos=next.layers.filter(l=>l.metadata?.['qtopo:trail-original']);assert.ok(halos.length);
    for(const halo of halos){
      const line=next.layers.find(l=>l.id===halo.metadata['qtopo:trail-original']),before=style.layers.find(l=>l.id===line.id);
      assert.equal(line.paint['line-color'],'#31574d');assert.equal(halo.paint['line-color'],'#fff9ed');
      assert.deepEqual([line.source,line['source-layer'],line.filter,line.minzoom],[before.source,before['source-layer'],before.filter,before.minzoom]);
      assert.deepEqual(line.paint['line-dasharray'],before.paint['line-dasharray']);
      assert.ok(halo.paint['line-width']>line.paint['line-width']);
      assert.ok(next.layers.indexOf(halo)<next.layers.indexOf(line));
    }
    const bridge=style.layers.find(l=>/\/Path\/1$/.test(l.id));if(bridge)assert.deepEqual(next.layers.find(l=>l.id===bridge.id),bridge);
  }
});
