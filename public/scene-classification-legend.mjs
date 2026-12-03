// Sentinel Hub's standard Sentinel-2 L2A scene-classification palette.
export const SCENE_CLASSES=Object.freeze([
  [0,'No data','#000000'],[1,'Saturated / defective','#ff0000'],
  [2,'Terrain shadow','#2f2f2f'],[3,'Cloud shadow','#643200'],
  [4,'Vegetation','#00a000'],[5,'Bare / not vegetated','#ffe65a'],
  [6,'Water','#0000ff'],[7,'Unclassified','#808080'],
  [8,'Cloud · medium probability','#c0c0c0'],[9,'Cloud · high probability','#ffffff'],
  [10,'Thin cirrus','#64c8ff'],[11,'Snow / ice','#ff96ff'],
]);
export function isSceneClassificationLayer(layer) {
  return !!layer&&/scene[\s_-]*classification|\bscl\b/i.test(`${layer.id||''} ${layer.label||''}`);
}
