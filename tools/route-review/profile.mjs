import { distance, recordingDistances, routeStats } from './core.mjs';
import { ROUTE_COLORS, OVERRIDE_COLOR, ENDPOINT_COLOR } from './route-display.mjs';

// Sample both compared geometries from the same DEM. Explicit recording gaps
// and missing cells stay blank; recorded sensor heights never replace the DEM.
export function recordedProfile(recording, sample, start=0, end=recording.points.length-1, distances=recordingDistances(recording.points)) {
  const breaks=recording.gaps.filter(g=>g.afterIndex>=start&&g.afterIndex<end).map(g=>g.afterIndex);
  const profile=[];let first=start,ascent=0,descent=0,supported=0,total=0;
  for(const last of [...breaks,end]) {
    const part=routeStats(recording.points.slice(first,last+1),sample),offset=distances[first]-distances[start];
    for(const p of part.profile){profile.push({...p,distance:offset+p.distance});total++;if(Number.isFinite(p.elevation))supported++;}
    ascent+=part.ascent??0;descent+=part.descent??0;
    if(last!==end)profile.push({distance:distances[last]-distances[start],elevation:null,gap:true});
    first=last+1;
  }
  const coverage=total?supported/total:0,complete=coverage===1&&!breaks.length;
  return {length:distances[end]-distances[start],profile,ascent:complete?ascent:null,descent:complete?descent:null,complete,source:'dem',coverage,gaps:breaks.length};
}

// Assemble only geometry already published by the routing queue. Straight
// joins reserve horizontal space for unfinished legs, but are never sampled
// or drawn. This also lets independently completed legs appear out of order.
// Even before geometry arrives, reserve the stops and their guide positions.
// The synthetic result is for profile alignment only, never routing/export.
export function routeAttemptProfile(attempt, anchors, statsForLeg) {
  if(attempt?.status==='ok'||anchors.length<2)return null;
  attempt=attempt||{};
  const points=[anchors[0]],waypointIndices=[0],profile=[],travelSegments=[];
  let length=0;
  for(let i=0;i<anchors.length-1;i++) {
    const completed=attempt.completedLegs?.[i]?.status==='ok'?attempt.completedLegs[i]:null;
    const leg=completed||(attempt.status==='running'?attempt.provisionalLegs?.[i]:null);
    let end=anchors[i];
    if(leg?.points?.length>=2) {
      const stats=statsForLeg(leg),offset=length;
      for(const point of leg.points.slice(1))points.push(point);
      for(const p of stats.profile)profile.push({...p,distance:offset+p.distance,travelDistance:offset+p.distance});
      for(const range of stats.travelSegments||[{startDistance:0,endDistance:stats.length,mode:'bushbash'}]) {
        travelSegments.push({...range,startDistance:offset+range.startDistance,endDistance:offset+range.endDistance,
          ...(!completed?{mode:'bushbash',provisional:true}:{})});
      }
      length+=stats.length;end=leg.points.at(-1);
    }
    if(!completed) {
      profile.push({distance:length,elevation:null,gap:true});
      length+=distance(end,anchors[i+1]);
      profile.push({distance:length,elevation:null,gap:true});
      points.push(anchors[i+1]);
    }
    waypointIndices.push(points.length-1);
  }
  return {stats:{length,profile,travelSegments,partial:true,complete:false,ascent:null,descent:null},result:{points,waypointIndices}};
}

export function profileSegments(profile) {
  const segments=[];let part=[];
  for(const p of profile) {
    if(Number.isFinite(p.elevation))part.push(p);
    else if(part.length){segments.push(part);part=[];}
  }
  if(part.length)segments.push(part);
  return segments;
}

export function profileTravelColor(stats,distance,fallback) {
  const mode=stats.travelSegments?.find(s=>distance>=s.startDistance&&distance<=s.endDistance)?.mode;
  return mode==='override'?OVERRIDE_COLOR:ROUTE_COLORS[mode]||fallback;
}
// Boundaries are inserted before waypoint alignment. Classification uses actual
// travel distance, so equal-width and length-scaled alignment keep the colours.
export function profileTravelParts(stats,color) {
  const output=[];
  for(const part of profileSegments(stats.profile)) {
    let current;
    for(let i=1;i<part.length;i++) {
      const a=part[i-1],b=part[i],d=((a.travelDistance??a.distance)+(b.travelDistance??b.distance))/2;
      if(b.distance<=a.distance)continue;
      const next=profileTravelColor(stats,d,color),provisional=stats.travelSegments?.some(s=>s.provisional&&d>=s.startDistance&&d<=s.endDistance)===true;
      if(!current||current.color!==next||current.provisional!==provisional){current={color:next,provisional,points:[a]};output.push(current);}
      current.points.push(b);
    }
  }
  return output;
}

// Binary search retains each path's own distance scale, and never bridges
// missing elevations or extends the shorter path to the longer path's end.
export function profileAt(profile, distance) {
  if(!profile.length||distance<profile[0].distance||distance>profile.at(-1).distance)return null;
  let lo=0,hi=profile.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(profile[mid].distance<distance)lo=mid+1;else hi=mid;}
  const b=profile[lo];
  if(b.distance===distance){for(let i=lo;i<profile.length&&profile[i].distance===distance;i++)if(Number.isFinite(profile[i].elevation))return profile[i];return null;}
  const a=profile[lo-1];
  if(!a||!Number.isFinite(a.elevation)||!Number.isFinite(b.elevation))return null;
  const t=(distance-a.distance)/(b.distance-a.distance);
  return {distance,elevation:a.elevation+t*(b.elevation-a.elevation),travelDistance:(a.travelDistance??a.distance)+t*((b.travelDistance??b.distance)-(a.travelDistance??a.distance)),coordinate:a.coordinate&&b.coordinate?a.coordinate.map((v,i)=>v+t*(b.coordinate[i]-v)):null};
}

export function profileBounds(series) {
  let min=Infinity,max=-Infinity,length=0;
  for(const s of series) {
    length=Math.max(length,s.stats.length);
    for(const p of s.stats.profile)if(Number.isFinite(p.elevation)){min=Math.min(min,p.elevation);max=Math.max(max,p.elevation);}
  }
  if(!Number.isFinite(min)||length<=0)return null;
  const span=Math.max(20,max-min),scale=10**Math.floor(Math.log10(span/4));
  const step=[1,2,5,10].map(n=>n*scale).find(n=>n>=span/4);
  min=Math.floor(min/step)*step;max=Math.ceil(max/step)*step;
  if(max===min)max+=step;
  return {min,max,length,step};
}

export function createElevationChart({svg,legend,note,readout,onHover}) {
  const ns='http://www.w3.org/2000/svg';
  let series=[],guides=[],axis={},bounds=null,cursor=null,width=640,status='';
  let top=12,bottom=114,height=136;
  const left=48,right=18;
  const el=(tag,attrs,text)=>{const n=document.createElementNS(ns,tag);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,v);if(text!==undefined)n.textContent=text;return n;};
  const x=d=>left+d/bounds.length*(width-left-right),y=z=>bottom-(z-bounds.min)/(bounds.max-bounds.min)*(bottom-top);
  function hover(distance) {
    cursor=distance;
    svg.querySelector('.profile-cursor')?.remove();
    if(!bounds||distance===null){readout.textContent=status||(bounds?'Hover or use ←/→ to inspect heights.':'No elevation profile available.');onHover([]);return;}
    const group=el('g',{class:'profile-cursor','pointer-events':'none'});
    group.append(el('line',{x1:x(distance),x2:x(distance),y1:top,y2:bottom,stroke:'#8a9584','stroke-dasharray':'3 3'}));
    const located=series.map(s=>{const point=profileAt(s.stats.profile,distance);return {...s,point,color:point?profileTravelColor(s.stats,point.travelDistance??point.distance,s.color):s.color};});
    for(const s of located)if(s.point)group.append(el('circle',{cx:x(distance),cy:y(s.point.elevation),r:3.5,fill:s.color,stroke:'white','stroke-width':1.5}));
    svg.append(group);
    readout.textContent=(status?`${status} · `:'')+(axis.aligned?'':`${axis.provisional?'≈ ':''}${(distance/1000).toFixed(2)} km · `)+located.map(s=>`${s.label}: ${s.point?Math.round(s.point.elevation)+' m'+(axis.aligned&&!s.stats.partial?` · ${((s.point.travelDistance??s.point.distance)/1000).toFixed(2)} km`:''):'—'}`).join(' / ');
    onHover(located.filter(s=>s.point?.coordinate));
  }
  function draw() {
    width=Math.max(260,svg.clientWidth||640);
    const elevationBounds=profileBounds(series);
    const guideLength=Math.max(0,...guides.map(guide=>Number.isFinite(guide.distance)?guide.distance:0));
    bounds=elevationBounds||(guideLength>0?{length:guideLength}:null);
    const lastLabel=[-Infinity,-Infinity],positionedGuides=[];
    if(bounds)for(const guide of guides) {
      if(!Number.isFinite(guide.distance)||guide.distance<0||guide.distance>bounds.length)continue;
      const row=x(guide.distance)-lastLabel[0]>=21?0:1;
      lastLabel[row]=x(guide.distance);positionedGuides.push({...guide,row});
    }
    // Reserve only the guide rows actually used. Keep the plotted elevation
    // range at 102 px, rather than reducing the chart to reclaim empty space.
    top=positionedGuides.length?(positionedGuides.some(g=>g.row===1)?37:19):12;
    bottom=top+102;height=bottom+22;
    svg.setAttribute('height',height);svg.setAttribute('viewBox',`0 0 ${width} ${height}`);svg.replaceChildren();
    svg.removeAttribute('hidden');
    if(!bounds){svg.setAttribute('aria-label','Elevation profile unavailable');hover(null);return;}
    if(elevationBounds)for(let z=bounds.min;z<=bounds.max+1e-6;z+=bounds.step) {
      svg.append(el('line',{x1:left,x2:width-right,y1:y(z),y2:y(z),stroke:'#e0e5da'}),el('text',{x:left-7,y:y(z)+3,'text-anchor':'end',class:'profile-axis'},Math.round(z)));
    }
    if(elevationBounds)svg.append(el('text',{x:2,y:12,class:'profile-axis'},'m'));
    const ticks=axis.aligned?axis.anchors.map(a=>({distance:a.position,label:a.label})):Array.from({length:5},(_,i)=>({distance:bounds.length*i/4,label:`${(bounds.length*i/4000).toFixed(1)}${i===4?axis.provisional?' est. km':' km':''}`}));
    let lastTick=-Infinity;
    for(let i=0;i<ticks.length;i++) {
      const tick=ticks[i];
      if(axis.aligned&&i>0&&i<ticks.length-1&&(x(tick.distance)-lastTick<22||x(ticks.at(-1).distance)-x(tick.distance)<22))continue;
      lastTick=x(tick.distance);
      svg.append(el('text',{x:x(tick.distance),y:height-8,'text-anchor':i===0?'start':i===ticks.length-1?'end':'middle',class:'profile-axis'},tick.label));
    }
    for(const s of series)for(const part of profileTravelParts(s.stats,s.color)) {
      const path=el('polyline',{points:part.points.map(p=>`${x(p.distance).toFixed(2)},${y(p.elevation).toFixed(2)}`).join(' '),fill:'none',stroke:part.color,'stroke-width':2,'stroke-linejoin':'round','stroke-linecap':'round','data-profile':s.id});
      if(s.id==='gpx'||part.color===OVERRIDE_COLOR||part.provisional)path.setAttribute('stroke-dasharray',part.provisional?'4 4':'5 2');
      if(part.provisional)path.setAttribute('data-provisional','true');
      svg.append(path);
    }
    for(const guide of positionedGuides) {
      const cy=10+guide.row*18;
      const group=el('g',{'data-waypoint':guide.number});
      const color=guide.number==='A'||guide.number==='B'?ENDPOINT_COLOR:ROUTE_COLORS.bushbash;
      group.append(el('title',{},`${guide.number} · ${guide.name}${guide.partial?'':` · ${((guide.travelDistance??guide.distance)/1000).toFixed(2)} km along proposed route`}${guide.shared===false?' · not matched as a shared GPX anchor':''}`),
        el('line',{x1:x(guide.distance),x2:x(guide.distance),y1:cy+10,y2:bottom,stroke:color,'stroke-opacity':0.55,'stroke-dasharray':'4 4'}),
        el('circle',{cx:x(guide.distance),cy,r:8,fill:guide.shared===false?'#fcfdf8':color,stroke:color,'stroke-width':1.5}),
        el('text',{x:x(guide.distance),y:cy+3.5,'text-anchor':'middle',fill:guide.shared===false?color:'white','font-size':10},guide.number));
      svg.append(group);
    }
    const description=series.map(s=>s.stats.partial?`${s.label}, partial route`:`${s.label}, ${((s.stats.actualLength??s.stats.length)/1000).toFixed(2)} kilometres`).join('; ');
    svg.setAttribute('aria-label',`${description?`${description}. `:''}${axis.aligned?'Aligned at shared waypoints. ':''}${elevationBounds?`Elevation ${Math.round(bounds.min)} to ${Math.round(bounds.max)} metres. Use left and right arrows to inspect.`:'Waypoint guides shown; waiting for route elevations.'}`);
    hover(cursor===null?null:Math.min(cursor,bounds.length));
  }
  svg.addEventListener('pointermove',event=>{
    if(!bounds)return;
    // The viewBox can be letterboxed by preserveAspectRatio, and CSS/page zoom
    // can scale its viewport. Bounding-rectangle ratios miss those transforms.
    const matrix=svg.getScreenCTM();if(!matrix)return;
    const pointer=svg.createSVGPoint();pointer.x=event.clientX;pointer.y=event.clientY;
    const local=pointer.matrixTransform(matrix.inverse());
    if(Number.isFinite(local.x))hover(Math.max(0,Math.min(bounds.length,(local.x-left)/(width-left-right)*bounds.length)));
  });
  svg.addEventListener('pointerleave',()=>hover(null));
  svg.addEventListener('blur',()=>hover(null));
  svg.addEventListener('keydown',event=>{
    if(!bounds||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const d=event.key==='Home'?0:event.key==='End'?bounds.length:(cursor??0)+(event.key==='ArrowLeft'?-1:1)*bounds.length/100;
    hover(Math.max(0,Math.min(bounds.length,d)));
  });
  new ResizeObserver(draw).observe(svg.parentElement);
  return {pending(message='Recalculating…') {
    svg.setAttribute('aria-busy','true');svg.classList.add('recalculating');
    status=message+(series.length?' Previous profile shown.':'');
    note.textContent=message+(series.length?' Previous profile shown until the new route is ready.':'');
    hover(cursor);
  },update(next,message,nextGuides=[],nextAxis={},nextStatus='') {
    if(nextStatus)svg.setAttribute('aria-busy','true');else svg.removeAttribute('aria-busy');
    svg.classList.remove('recalculating');
    if(series.length===next.length&&series.every((s,i)=>s.stats===next[i].stats&&s.label===next[i].label)&&status===nextStatus&&note.textContent===message&&JSON.stringify(guides)===JSON.stringify(nextGuides)&&JSON.stringify(axis)===JSON.stringify(nextAxis))return;
    series=next;guides=nextGuides;axis=nextAxis;cursor=null;status=nextStatus;note.textContent=message;
    legend.replaceChildren(...series.map(s=>{const label=document.createElement('span'),swatch=document.createElement('i');swatch.style.background=s.stats.travelSegments?`linear-gradient(to right,${ROUTE_COLORS.trail} 33%,${ROUTE_COLORS.heatmap} 33% 67%,${ROUTE_COLORS.bushbash} 67%)`:s.color;swatch.className='swatch';label.append(swatch,`${s.label} · ${s.stats.partial?status?'forming':'partial':`${((s.stats.actualLength??s.stats.length)/1000).toFixed(2)} km`}`);return label;}));
    draw();
  }};
}
