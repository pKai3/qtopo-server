// Exact Web Mercator World Topo vector classes, checked against the shipped
// style and native tiles. Do not infer a means of travel from labels or other
// cartography. Road inclusion still requires the study's Include roads toggle.
const waterLayers=Object.freeze(['Water area']);
const glacierLayers=Object.freeze(['Water area']);
const wetlandLayers=Object.freeze(['Water area']);
const trailLayer=(name,p)=>name==='Trail or path'||name==='Road'&&p?._symbol===9&&p.Viz!==2;
const roadLayer=(name,p)=>name==='Road'&&[7,8,10].includes(p?._symbol)&&p.Viz!==2;
const streamLayer=(name,p)=>name==='Water line'&&[0,4].includes(p?._symbol);
const waterLayer=(name,p)=>name==='Water area'&&p?._symbol===7;
const glacierLayer=(name,p)=>name==='Water area'&&p?._symbol===2;
const wetlandKind=(name,p)=>name==='Water area'?(p?._symbol===3?'wetland':p?._symbol===6?'intermittent-water':null):null;
module.exports={waterLayers,glacierLayers,wetlandLayers,trailLayer,roadLayer,streamLayer,waterLayer,glacierLayer,wetlandKind};
