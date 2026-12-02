const {test}=require('node:test');
const assert=require('node:assert/strict');

function matrix(a,b,c,d,e,f) {
  return {a,b,c,d,e,f,inverse(){const determinant=a*d-b*c;return matrix(d/determinant,-b/determinant,-c/determinant,a/determinant,(c*f-d*e)/determinant,(b*e-a*f)/determinant);}};
}
const transform=(point,m)=>({x:m.a*point.x+m.c*point.y+m.e,y:m.b*point.x+m.d*point.y+m.f});
function element() {
  const attributes={},node={attributes,children:[],style:{},clientWidth:1000,events:{},textContent:'',classList:{add(){},remove(){}},
    setAttribute(key,value){attributes[key]=String(value);},getAttribute:key=>attributes[key],removeAttribute(key){delete attributes[key];},
    append(...children){for(const child of children){if(typeof child==='object')child.parentElement=this;this.children.push(child);}},
    replaceChildren(...children){this.children=[];this.append(...children);},
    querySelector(selector){return this.children.find(child=>child.attributes?.class===selector.slice(1));},
    remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(child=>child!==this);},
    addEventListener(name,handler){this.events[name]=handler;}};
  return node;
}
async function chart(run) {
  const {createElevationChart}=await import('../tools/route-review/profile.mjs');
  const original={document:global.document,ResizeObserver:global.ResizeObserver},svg=element(),legend=element(),note=element(),readout=element(),located=[];
  let resize,screen=matrix(1,0,0,1,0,0);
  global.document={createElement:element,createElementNS:element};
  global.ResizeObserver=class {constructor(callback){resize=callback;}observe(){}};
  svg.parentElement=element();svg.getScreenCTM=()=>screen;
  svg.createSVGPoint=()=>({x:0,y:0,matrixTransform(m){return transform(this,m);}});
  // Deliberately use a viewport whose aspect ratio differs from the viewBox.
  svg.getBoundingClientRect=()=>({left:100,top:300,width:svg.clientWidth,height:165});
  const component=createElevationChart({svg,legend,note,readout,onHover:points=>located.push(points)});
  const stats={length:1000,profile:[{distance:0,elevation:100,coordinate:[0,0]},{distance:1000,elevation:200,coordinate:[1,1]}]};
  component.update([{id:'route',label:'Route',color:'#7550b3',stats}],'Ready');
  try{await run({svg,legend,note,readout,located,component,stats,resize:()=>resize(),screen:next=>{screen=next;},cursor:()=>svg.querySelector('.profile-cursor')?.children[0]});}
  finally{for(const [key,value]of Object.entries(original)){if(value===undefined)delete global[key];else global[key]=value;}}
}

test('profile hover follows the pointer across SVG letterboxing rather than the full viewport width',async()=>{
  await chart(({svg,screen,cursor,located})=>{
    const scale=165/173,offset=100+(1000-1000*scale)/2,m=matrix(scale,0,0,scale,offset,300);screen(m);
    for(const fraction of [.05,.25,.5,.75,.95]) {
      const userX=48+fraction*(1000-48-18),pointer=transform({x:userX,y:90},m);
      svg.events.pointermove({clientX:pointer.x,clientY:pointer.y});
      const line=cursor(),actualScreen=transform({x:Number(line.attributes.x1),y:90},m);
      assert.ok(Math.abs(actualScreen.x-pointer.x)<1e-9,`cursor remains below the pointer at ${fraction*100}%`);
      assert.ok(Math.abs(located.at(-1)[0].point.distance-fraction*1000)<1e-9);
    }
  });
});

test('hover conversion follows resized charts and transformed or zoomed SVG viewports',async()=>{
  await chart(({svg,screen,resize,cursor,located})=>{
    svg.clientWidth=360;resize();
    // Nonuniform scaling plus a skew exercises both clientX and clientY in the
    // inverse transform, beyond the ordinary fixed-height letterbox case.
    const m=matrix(1.5,.1,.2,1.2,245,81);screen(m);
    const userX=48+.8*(360-48-18),pointer=transform({x:userX,y:85},m);
    svg.events.pointermove({clientX:pointer.x,clientY:pointer.y});
    assert.ok(Math.abs(Number(cursor().attributes.x1)-userX)<1e-9);
    assert.ok(Math.abs(located.at(-1)[0].point.distance-800)<1e-9);
  });
});

test('profile hover clamps outside plot edges and leaves keyboard and hidden chart behavior intact',async()=>{
  await chart(({svg,screen,cursor,located})=>{
    const m=matrix(.9,0,0,.9,50,70);screen(m);
    for(const [userX,distance]of [[0,0],[1000,1000]]) {
      const pointer=transform({x:userX,y:85},m);svg.events.pointermove({clientX:pointer.x,clientY:pointer.y});
      assert.equal(located.at(-1)[0].point.distance,distance);
    }
    svg.events.keydown({key:'Home',preventDefault(){}});assert.equal(located.at(-1)[0].point.distance,0);
    svg.events.keydown({key:'ArrowRight',preventDefault(){}});assert.equal(located.at(-1)[0].point.distance,10);
    screen(null);assert.doesNotThrow(()=>svg.events.pointermove({clientX:500,clientY:100}));
    screen(matrix(0,0,0,0,0,0));assert.doesNotThrow(()=>svg.events.pointermove({clientX:500,clientY:100}));
    assert.equal(located.at(-1)[0].point.distance,10,'missing/singular transforms cannot produce a bogus distance');
    svg.events.pointerleave();assert.equal(cursor(),undefined);assert.deepEqual(located.at(-1),[]);
  });
});

test('elevation guides keep endpoints orange and numbered stops purple, including unmatched waypoint outlines',async()=>{
  await chart(({svg,component,stats})=>{
    component.update([{id:'route',label:'Route',color:'#7550b3',stats}],'Ready',[
      {number:'A',name:'Start',distance:0},{number:1,name:'Saddle',distance:400},
      {number:2,name:'Free stop',distance:600,shared:false},{number:'B',name:'End',distance:1000},
    ]);
    const guides=svg.children.filter(child=>child.attributes?.['data-waypoint']);
    for(const guide of guides) {
      const key=guide.attributes['data-waypoint'],color=key==='A'||key==='B'?'#c26a31':'#7550b3';
      assert.equal(guide.children[1].attributes.stroke,color);assert.equal(guide.children[2].attributes.stroke,color);
      assert.equal(guide.children[2].attributes.fill,key==='2'?'#fcfdf8':color);
      assert.equal(guide.children[3].attributes.fill,key==='2'?color:'white');
    }
    assert.equal(svg.children.find(child=>child.attributes?.['data-profile']==='route').attributes.stroke,'#7550b3','endpoint identity never changes route line colours');
  });
});

test('elevation profile reserves only occupied guide rows and keeps the plotted height unchanged',async()=>{
  await chart(({svg,component,stats})=>{
    const series=[{id:'route',label:'Route',color:'#7550b3',stats}],height=()=>Number(svg.attributes.height);
    const plotHeight=()=>{
      const line=svg.children.find(child=>child.attributes?.['data-profile']==='route');
      const ys=line.attributes.points.split(' ').map(p=>Number(p.split(',')[1]));return Math.max(...ys)-Math.min(...ys);
    };
    const emptyHeight=height();assert.equal(plotHeight(),102);
    component.update(series,'Ready',[{number:'A',distance:0},{number:'B',distance:1000}]);
    const oneRowHeight=height();assert.ok(oneRowHeight>emptyHeight);assert.equal(plotHeight(),102);
    component.update(series,'Ready',[{number:'A',distance:0},{number:1,distance:5},{number:'B',distance:1000}]);
    assert.equal(height()-oneRowHeight,18);assert.equal(plotHeight(),102);
  });
});

test('one profile footer switches between hover help, recalculation state and inspected heights',async()=>{
  await chart(({svg,note,readout,component,stats})=>{
    assert.match(readout.textContent,/Hover or use/);assert.equal(note.textContent,'Ready');
    component.pending();assert.match(readout.textContent,/Recalculating.*Previous profile/);
    assert.equal(svg.attributes['aria-busy'],'true');
    svg.events.keydown({key:'Home',preventDefault(){}});
    assert.match(readout.textContent,/Recalculating.*Route: 100 m/);
    svg.events.pointerleave();assert.match(readout.textContent,/Recalculating/);
    component.update([{id:'route',label:'Route',color:'#7550b3',stats}],'Heights from the shared DEM.');
    assert.match(readout.textContent,/Hover or use/);assert.equal(note.textContent,'Heights from the shared DEM.');
    assert.equal(svg.attributes['aria-busy'],undefined);
  });
});

test('live chart draws search paths dashed, keeps gaps blank and replaces them with the finished profile',async()=>{
  await chart(({svg,legend,readout,located,component,stats})=>{
    const live={...stats,partial:true,profile:[stats.profile[0],{distance:400,elevation:140,coordinate:[.4,.4]},
      {distance:400,elevation:null,gap:true},{distance:1000,elevation:null,gap:true}],
      travelSegments:[{startDistance:0,endDistance:400,mode:'bushbash',provisional:true}]};
    component.update([{id:'attempt',label:'Proposed Route',color:'#7550b3',stats:live}],
      'Live route',[],{provisional:true},'Calculating route…');
    let line=svg.children.find(child=>child.attributes?.['data-profile']==='attempt');
    assert.equal(line.attributes['data-provisional'],'true');assert.equal(line.attributes['stroke-dasharray'],'4 4');
    assert.equal(svg.attributes['aria-busy'],'true');assert.match(svg.attributes['aria-label'],/partial route/);
    assert.match(legend.children[0].children[1],/forming/);assert.doesNotMatch(legend.children[0].children[1],/km/);
    assert.equal(readout.textContent,'Calculating route…');assert.doesNotMatch(readout.textContent,/Previous profile/);
    svg.events.keydown({key:'Home',preventDefault(){}});assert.equal(located.at(-1)[0].point.elevation,100);
    svg.events.keydown({key:'End',preventDefault(){}});assert.deepEqual(located.at(-1),[]);
    component.update([{id:'attempt',label:'Proposed Route',color:'#7550b3',stats}],'Finished route');
    line=svg.children.find(child=>child.attributes?.['data-profile']==='attempt');
    assert.equal(line.attributes['data-provisional'],undefined);assert.equal(line.attributes['stroke-dasharray'],undefined);
    assert.equal(svg.attributes['aria-busy'],undefined);assert.match(legend.children[0].children[1],/1.00 km/);
    svg.events.keydown({key:'End',preventDefault(){}});assert.equal(located.at(-1)[0].point.elevation,200);
  });
});

test('waypoint guides appear before the first route elevation without inventing a curve or height axis',async()=>{
  await chart(({svg,readout,located,component,resize,stats})=>{
    const guides=[{number:'A',name:'Start',distance:0},{number:1,name:'Saddle',distance:300},
      {number:2,name:'Summit',distance:700},{number:'B',name:'End',distance:1000}].map(g=>({...g,partial:true}));
    const waiting={length:1000,partial:true,profile:[{distance:0,elevation:null},{distance:1000,elevation:null}],travelSegments:[]};
    component.update([{id:'attempt',label:'Proposed Route',color:'#7550b3',stats:waiting}],'Waiting',guides,{provisional:true},'Calculating route…');
    for(const width of [1000,300]) {
      svg.clientWidth=width;resize();
      const markers=svg.children.filter(n=>n.attributes?.['data-waypoint']);
      assert.deepEqual(markers.map(n=>n.attributes['data-waypoint']),['A','1','2','B']);
      for(const marker of markers) {
        const line=marker.children[1].attributes;
        assert.ok(Number(line.y2)>Number(line.y1));assert.ok(Number(line.x1)>=48&&Number(line.x1)<=width-18);
      }
      assert.ok(!svg.children.some(n=>n.attributes?.['data-profile']));
      assert.ok(!svg.children.some(n=>n.textContent==='m'),'height scale waits for sampled elevations');
      assert.match(svg.attributes['aria-label'],/Waypoint guides shown/);assert.doesNotMatch(svg.attributes['aria-label'],/NaN/);
      svg.events.keydown({key:'End',preventDefault(){}});assert.deepEqual(located.at(-1),[]);
    }
    assert.match(readout.textContent,/Calculating route/);
    component.update([{id:'attempt',label:'Proposed Route',color:'#7550b3',stats}],'Ready',guides);
    assert.ok(svg.children.some(n=>n.attributes?.['data-profile']==='attempt'));
    assert.equal(svg.children.filter(n=>n.attributes?.['data-waypoint']).length,4);
  });
});
