const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateStyleMin,featureFilter}=require('@maplibre/maplibre-gl-style-spec');
const {withQldPlaceMarkers}=require('../lib/qld-place-markers');

test('QLD city and town labels regain NSW dots at their existing map positions and zooms',()=>{
  for(const filename of ['readable','mobile-2x','mobile-3x','readable-light']){
    const original=require(`../styles/${filename}.json`).styles.qld,before=structuredClone(original);
    const style=withQldPlaceMarkers(original),markers=style.layers.filter(l=>l.metadata?.['qtopo:place-marker']);
    assert.deepEqual(validateStyleMin(style),[]);
    assert.ok(markers.length>=5,filename);
    for(const marker of markers){
      const label=style.layers.find(l=>`${l.id}/marker`===marker.id);
      assert.deepEqual([marker.source,marker['source-layer'],marker.minzoom,marker.maxzoom],
        [label.source,label['source-layer'],label.minzoom,label.maxzoom]);
      const filter=featureFilter(marker.filter,'layers[0].filter'),labelFilter=featureFilter(label.filter,'layers[1].filter');
      for(let value=0;value<17;value++){
        const properties=Object.fromEntries(['',...Array.from({length:16},(_,i)=>i+1)].map(s=>['_label_class'+s,value]));
        assert.equal(filter.filter({zoom:8},{type:1,properties}),labelFilter.filter({zoom:8},{type:1,properties}));
      }
      assert.equal(marker.paint['circle-color'],'#686868');
      assert.ok(marker.paint['circle-radius']>=2.33333&&marker.paint['circle-radius']<=3);
    }
    assert.deepEqual(withQldPlaceMarkers(style),style,'repeated style preparation must not duplicate dots');
    assert.deepEqual(original,before,'retained profile remains editable and unchanged');
  }
});
