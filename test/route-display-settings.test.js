const {test}=require('node:test');
const assert=require('node:assert/strict');

test('routing defaults select study contours and hillshade without replacing saved display choices',async()=>{
  const {routingDisplaySettings}=await import('../tools/route-review/display-settings.mjs');
  assert.deepEqual(routingDisplaySettings(),{contours:{source:'dem',intervals:{}},overlays:{hillshade:'mapterhorn',hillshadeOpacity:.6}});
  const saved={contours:{source:'base',intervals:{ape:200,barney:5}},overlays:{hillshade:'off',hillshadeOpacity:.25,satellite:'copernicus'}};
  assert.deepEqual(routingDisplaySettings(saved),saved);
  assert.deepEqual(routingDisplaySettings({contours:{source:'invalid',intervals:{a:0,b:-1,c:'20',d:20}},overlays:[]}),{
    contours:{source:'dem',intervals:{d:20}},overlays:{hillshade:'mapterhorn',hillshadeOpacity:.6}});
});

test('automatic contour detail follows actual source tiers and manual intervals remain coarser',async()=>{
  const {visibleContourInterval}=await import('../tools/route-review/core.mjs');
  const c={contourIntervalMetres:20,contourMinZoom:10,contourLevels:[{minZoom:10,intervalMetres:100},{minZoom:12,intervalMetres:20}]};
  assert.equal(visibleContourInterval(c,9,'auto'),null);
  assert.equal(visibleContourInterval(c,11.99,'auto'),100);
  assert.equal(visibleContourInterval(c,12,'auto'),20);
  assert.equal(visibleContourInterval(c,18,'auto'),20,'overzoom cannot invent finer contour data');
  assert.equal(visibleContourInterval(c,11,20),100,'a manual 20 m choice cannot reveal missing low-zoom lines');
  assert.equal(visibleContourInterval(c,12,100),100);
  assert.equal(visibleContourInterval(c,18,200),200);
  assert.equal(visibleContourInterval({},14,'auto'),10);
  assert.equal(visibleContourInterval({},15,'auto'),1);
});
