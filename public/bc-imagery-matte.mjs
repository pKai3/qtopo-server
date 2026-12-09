import {simplifyBcCoverage} from './bc-imagery-stitch.mjs';

function longestMatteEdge(membership,edge) {
  let longest=0;
  for(let y=0;y<edge;y++){
    let run=0;
    for(let x=0;x<edge;x++){
      const k=y*edge+x;
      run=y>0&&membership[k]!==membership[k-edge]?run+1:0;
      longest=Math.max(longest,run);
    }
  }
  for(let x=0;x<edge;x++){
    let run=0;
    for(let y=0;y<edge;y++){
      const k=y*edge+x;
      run=x>0&&membership[k]!==membership[k-1]?run+1:0;
      longest=Math.max(longest,run);
    }
  }
  return longest;
}
// Several legacy BC orthophoto mosaics bake a near-white matte into the
// picture, including small RGB variations from resampling/compression. Do
// not colour-key individual highlights: require a large, neutral area with
// a dense nearly-white core. Work on the delivered pixels, not the raw cache.
function hasAngledMatteEdge(mask,edge,stairsOnly=false,fineSteps=false,broad=false,minSpan=broad ? .23 : .16) {
  // The outermost component pixel along each scan line is a contour
  // sample. Check both axes so steep and shallow edges get equal treatment.
  const span=Math.max(16,Math.ceil(edge*minSpan));
  const first=new Int16Array(edge),last=new Int16Array(edge);
  const straight=(samples)=>{
    for(let a=0,b=span-1;b<edge;a++,b++){
      if(samples[a]<0||samples[b]<0)continue;
      const slope=(samples[b]-samples[a])/(span-1);
      if((!broad&&Math.abs(slope)<.12)||Math.abs(slope)>1.08)continue;
      let misses=0;
      for(let i=a+1;i<b;i++)
        if(samples[i]<0||Math.abs(samples[i]-samples[a]-slope*(i-a))>(broad?4.5:2.25))misses++;
      if(misses<=Math.floor(span*(broad?.17:.10)))return true;
    }
    return false;
  };
  const stair=(samples)=>{
    // At some WMS zooms a diagonal cutline is upscaled into long square
    // steps. Look for repeatable jumps between level runs, not a looser
    // line tolerance that could also fit an ordinary curved snow edge.
    const runs=[];
    for(let i=0;i<edge;){
      const from=i,level=samples[i++];
      if(level<0)continue;
      while(i<edge&&samples[i]>=0&&Math.abs(samples[i]-level)<=2)i++;
      if(i-from>=5)runs.push({from,to:i,level});
    }
    for(let i=2;i<runs.length;i++){
      const [a,b,c]=[runs[i-2],runs[i-1],runs[i]];
      if(b.from-a.to>2||c.from-b.to>2)continue;
      const d1=b.level-a.level,d2=c.level-b.level,step=Math.min(Math.abs(d1),Math.abs(d2));
      if(step<(fineSteps?3:5)||d1*d2<=0||Math.abs(d1-d2)>Math.max(3,step*.25))continue;
      // First and last runs may be cut short by the tile boundary.
      const middle=b.to-b.from;
      if(middle<5||middle>step*7||middle*3<step)continue;
      if(c.to-a.from>=Math.max(28,Math.ceil(edge*.13)))return true;
    }
    return false;
  };
  for(const transposed of [false,true]){
    first.fill(-1);last.fill(-1);
    for(let i=0;i<edge;i++){
      for(let j=0;j<edge;j++){
        if(!mask[transposed?i*edge+j:j*edge+i])continue;
        if(j>0)first[i]=j;
        break;
      }
      for(let j=edge-1;j>=0;j--){
        if(!mask[transposed?i*edge+j:j*edge+i])continue;
        if(j<edge-1)last[i]=j;
        break;
      }
    }
    const matches=stairsOnly?stair:straight;
    if(matches(first)||matches(last))return true;
  }
  return false;
}
function repairBcMatte(rgba, edge, outline=false, neighbors, fit=true) {
  const size=edge*edge, seen=new Uint8Array(size), pixels=new Uint32Array(size), matte=new Uint8Array(size);
  const originalAlpha=edge>=128?Uint8Array.from({length:size},(_,i)=>rgba[i*4+3]):null;
  const pale=(i,minimum=239)=>{const j=i*4,r=rgba[j],g=rgba[j+1],b=rgba[j+2];return rgba[j+3]===255&&Math.min(r,g,b)>=minimum&&Math.max(r,g,b)-Math.min(r,g,b)<=12;};
  let changed=false;
  function clearWhite(minimum) {
    seen.fill(0);
    const candidate=i=>pale(i,minimum);
    for(let i=0;i<size;i++){
      if(seen[i]||!candidate(i))continue;
      let head=0, count=0, strong=0, near=0, total=0, squares=0;
      const add=k=>{if(!seen[k]&&candidate(k)){seen[k]=1;pixels[count++]=k;}};
      add(i);
      while(head<count){
        const k=pixels[head++],p=k*4,x=k%edge, min=Math.min(rgba[p],rgba[p+1],rgba[p+2]);
        total+=min;squares+=min*min;
        if(min>=248)strong++;if(min>=245)near++;
        if(x>0)add(k-1);if(x+1<edge)add(k+1);
        if(k>=edge)add(k-edge);if(k+edge<size)add(k+edge);
      }
      if(count<Math.max(128,size/(neighbors?200:40)))continue;
      let left=edge,right=-1,top=edge,bottom=-1,perimeter=0;
      for(let j=0;j<count;j++){
        const k=pixels[j],x=k%edge,y=Math.floor(k/edge);
        left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
        perimeter+=(x>0&&!candidate(k-1))+(x+1<edge&&!candidate(k+1))+(y>0&&!candidate(k-edge))+(y+1<edge&&!candidate(k+edge));
      }
      const w=right-left+1,h=bottom-top+1;
      const atEdge=left===0||top===0||right===edge-1||bottom===edge-1;

      const large=count>=size/16;
      const ordinaryShape=large&&count>=.72*w*h&&perimeter<=1.65*(w+h);
      const mean=total/count, variance=squares/count-mean*mean;
      // A stepped or L-shaped stitch can fail the compactness test. Require
      // exceptionally uniform padding and a much longer internal straight
      // edge before admitting it; tile borders alone do not count.
      const steppedShape=count>=size/5&&count>=.5*w*h&&perimeter<=2.1*(w+h)
        &&strong>=.97*count&&mean>=250&&variance<=5;
      // Resampling adds speckle along otherwise straight seams. Allow that
      // only for near-rectangular, very bright blocks. A smaller rectangle
      // must still pass the ordinary geometry check.
      const packed=count>=size/5&&count>=.92*w*h&&mean>=250&&variance<=10.5;
      // Zoomed-out mosaics group many perfectly flat no-data steps into
      // one shape. Permit shorter straight segments only for this much
      // more uniform matte, not for snow or other natural bright features.
      const crispSteps=large&&count>=.45*w*h&&perimeter<=1.85*(w+h)
        &&strong>=.98*count&&mean>=252&&variance<=4;
      // Smaller remnants must look virtually like a solid cutout; retain
      // textured highlights even when they share the same nominal colour.
      const crispStrip=count>=.82*w*h&&perimeter<=1.2*(w+h)
        &&strong>=.99*count&&mean>=253.2&&variance<=3;
      // A small step split by the grid may look unlike a standalone gap.
      // Only extend a confirmed same-zoom matte that meets this component
      // along a substantial part of its shared edge.
      let continuation=false,confirmedCorner=false;
      const smallCut=atEdge&&count>=size*.005&&count>=.40*w*h&&perimeter<=1.85*(w+h)
        &&((strong>=.96*count&&mean>=250.5&&variance<=5)||
          (count>=.85*w*h&&near>=.98*count&&mean>=249&&variance<=4));
      if(neighbors&&(smallCut||count>=.30*w*h&&((perimeter<=1.65*(w+h)&&strong>=.98*count&&variance<=4
          &&(mean>=252||(mean>=251.5&&variance<=2&&strong>=.99*count)))
          ||(count>=size*.07&&count>=.82*w*h&&perimeter<=1.8*(w+h)
            &&near>=.98*count&&mean>=250&&variance<=13)))){
        const contacts={north:[0,0],south:[0,0],east:[0,0],west:[0,0]};
        const touch=(side,index)=>{
          if(!neighbors[side])return;
          contacts[side][0]++;
          if(neighbors[side][index]===0)contacts[side][1]++;
        };
        for(let j=0;j<count;j++){
          const k=pixels[j],x=k%edge,y=Math.floor(k/edge);
          if(x===0)touch('west',y);
          if(x===edge-1)touch('east',y);
          if(y===0)touch('north',x);
          if(y===edge-1)touch('south',x);
        }
        continuation=count>=size/100&&Object.values(contacts).some(([total,match])=>match>=Math.ceil(edge*.035)&&match>=.65*total);
        confirmedCorner=smallCut&&Object.values(contacts).filter(([total,match])=>match>=Math.max(5,Math.ceil(edge*.025))&&match>=.80*total).length>=2;
      }
      // A true diagonal seam can have no long horizontal or vertical run.
      // Keep photometric and size checks separate from the line evidence.
      const angledShape=count>=size*.035&&count>=.48*w*h&&perimeter<=2.2*(w+h)
        &&strong>=.92*count&&mean>=250.5&&variance<=5;
      const stairShape=count>=size*.029&&count>=.36*w*h&&perimeter<=1.95*(w+h)
        &&strong>=.78*count&&mean>=250&&variance<=12;
      const straightShape=atEdge&&large&&count>=.43*w*h&&perimeter<=(variance<=3&&strong>=.98*count?1.9:1.8)*(w+h)
        &&near>=.96*count&&mean>=250&&variance<=13;
      const raggedShape=atEdge&&count>=size*.035&&count>=.29*w*h&&perimeter<=1.65*(w+h)
        &&strong>=.97*count&&mean>=250&&variance<=5;
      if(!atEdge&&!stairShape)continue;
      if(!raggedShape&&!straightShape&&!stairShape&&!angledShape&&!ordinaryShape&&!steppedShape&&!crispSteps&&!crispStrip&&!continuation&&!confirmedCorner&&!(packed&&perimeter<=2.1*(w+h)))continue;
      let stairEdge=false,cleanCut=false,cornerCut=false,raggedCut=false;
      if(count<.94*size||minimum===254){
        const membership=new Uint8Array(size);
        for(let j=0;j<count;j++)membership[pixels[j]]=1;
        const longest=longestMatteEdge(membership,edge);
        if(minimum===254&&longest<Math.ceil(edge*.24))continue;
        // Resampling can break an otherwise straight border into short
        // runs. For uniformly pale padding use its long contour instead.
        const ordinaryEdge=ordinaryShape&&(longest>=Math.max(5,Math.ceil(edge*.08))||
          (near>=.98*count&&mean>=249&&variance<=4&&
            hasAngledMatteEdge(membership,edge,false,false,true,.55)));
        const steppedEdge=(steppedShape||packed)&&longest>=Math.ceil(edge*.45);
        const crispEdge=(crispSteps||crispStrip)&&longest>=Math.ceil(edge*.11);
        const existingEdge=atEdge&&(ordinaryEdge||steppedEdge||crispEdge
          ||(continuation&&longest>=Math.ceil(edge*.04))||(angledShape&&hasAngledMatteEdge(membership,edge)));
        if(!existingEdge||strong<.85*count)
          stairEdge=stairShape&&hasAngledMatteEdge(membership,edge,true,variance<=3&&strong>=.98*count);
        cleanCut=straightShape&&longest>=Math.ceil(edge*.24);
        cornerCut=confirmedCorner&&(longest>=Math.max(9,Math.ceil(edge*.06))||
          hasAngledMatteEdge(membership,edge)||hasAngledMatteEdge(membership,edge,true,true));
        raggedCut=raggedShape&&hasAngledMatteEdge(membership,edge,false,false,true);
        if(!existingEdge&&!stairEdge&&!cleanCut&&!cornerCut&&!raggedCut)continue;
      }
      const clean=strong>=.85*count&&total>=249*count;
      // Some WMS zoom levels turn the identical padding slightly grey. Only
      // relax the threshold on a large and unusually flat, near-white block.
      const resampled=count>=size/4&&near>=.9*count&&mean>=245&&variance<=16;
      if(!stairEdge&&!cleanCut&&!cornerCut&&!raggedCut&&!continuation&&!clean&&!resampled&&!(packed&&ordinaryShape))continue;
      changed=true;
      for(let j=0;j<count;j++){const k=pixels[j];rgba[k*4+3]=0;matte[k]=1;}
    }
  }
  clearWhite(239);
  // Snow can join a flat white scan margin into one ragged component.
  // Retry its nearly solid white core, requiring a long internal straight
  // edge so brightness alone cannot turn a snow field into missing imagery.
  clearWhite(254);
  // Scanned photographs may retain a black film/print border, including
  // red fiducial marks. Treat it separately from the cleaner black matte.
  const filmMark=(i,ignoreAlpha=false)=>{
    const j=i*4,r=rgba[j],g=rgba[j+1],b=rgba[j+2];
    return (ignoreAlpha||rgba[j+3]===255)&&r>=30&&r-g>=22&&r-b>=22&&g<75&&b<75;
  };
  function clearFilmRim(membership,left,right,top,bottom){
    // Trim only a narrow connected rim around the confirmed black core.
    // Grow through dark scan-edge pixels or the red markings, not through
    // light/coloured photo pixels or detached dark objects.
    const distance=new Uint8Array(size),queue=new Uint32Array(size);
    let head=0,tail=0;
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
      const k=y*edge+x;if(membership[k]){distance[k]=1;queue[tail++]=k;}
    }
    const stride=edge+1,marks=new Uint32Array(stride*stride);
    for(let y=1;y<=edge;y++){
      let row=0;
      for(let x=1;x<=edge;x++){
        row+=filmMark((y-1)*edge+x-1);
        marks[y*stride+x]=marks[(y-1)*stride+x]+row;
      }
    }
    const joinsMark=i=>{
      const x=i%edge,y=Math.floor(i/edge),r=Math.ceil(edge*.065);
      const l=Math.max(0,x-r),t=Math.max(0,y-r),right1=Math.min(edge,x+r+1),b=Math.min(edge,y+r+1);
      return marks[b*stride+right1]-marks[t*stride+right1]-marks[b*stride+l]+marks[t*stride+l]>=6;
    };
    while(head<tail){
      const k=queue[head++],x=k%edge,y=Math.floor(k/edge),depth=distance[k],j=k*4;
      rgba[j+3]=0;
      const narrow=Math.ceil(edge*.06),limit=Math.ceil(edge*.19);
      if(depth>limit)continue;
      const next=i=>{
        if(distance[i]||(depth>narrow&&!joinsMark(i)))return;
        const p=i*4;
        if(rgba[p+3]!==255||(!filmMark(i)&&Math.max(rgba[p],rgba[p+1],rgba[p+2])>38))return;
        distance[i]=depth+1;queue[tail++]=i;
      };
      if(x)next(k-1);if(x+1<edge)next(k+1);
      if(y)next(k-edge);if(y+1<edge)next(k+edge);
    }
  }
  // Compression shifts the same flat black film centre between zooms.
  // A wholly dark, opaque tile is scan fill only if almost all of it
  // is still near black, and most of it is darker than RGB 9.
  let flatBlack=0,deepBlack=0;
  for(let i=0;i<size;i++){
    const j=i*4;
    if(rgba[j+3]!==255)continue;
    const max=Math.max(rgba[j],rgba[j+1],rgba[j+2]);
    if(max<=14)flatBlack++;
    if(max<=9)deepBlack++;
  }
  if(flatBlack>=.995*size&&deepBlack>=.75*size){
    for(let i=3;i<rgba.length;i+=4)rgba[i]=0;
    return true;
  }
  // Some BC layers fill no-data with opaque almost-black (RGB 0–4).
  // Require a solid, almost perfectly black region with a long cutline,
  // or an almost entirely black tile. Dark water does not qualify.
  let hasWhite=changed;
  for(const pass of hasWhite?[0,1,3,2]:[0,1,3]){
    const blocksOnly=pass===0,filmOnly=pass===1,flecksOnly=pass===2,clippedOnly=pass===3;
    seen.fill(0);
    const dark=i=>{const j=i*4;return rgba[j+3]===255&&Math.max(rgba[j],rgba[j+1],rgba[j+2])<=(blocksOnly||clippedOnly?7:filmOnly?13:17);};
    for(let i=0;i<size;i++){
      if(seen[i]||!dark(i))continue;
      let head=0,count=0,black=0,almost=0,flat=0,lowContrast=0,near=false;
      const add=k=>{if(!seen[k]&&dark(k)){seen[k]=1;pixels[count++]=k;}};
      add(i);
      while(head<count){
        const k=pixels[head++],j=k*4,x=k%edge,y=Math.floor(k/edge);
        const max=Math.max(rgba[j],rgba[j+1],rgba[j+2]);
        if(max<=5)black++;if(max<=4)almost++;if(max<=9)flat++;
        if(max-Math.min(rgba[j],rgba[j+1],rgba[j+2])<=5)lowContrast++;
        if(flecksOnly&&!near&&count<=512)for(let dy=-2;dy<=2&&!near;dy++)for(let dx=-2;dx<=2;dx++){
          if(Math.abs(dx)+Math.abs(dy)>2||x+dx<0||x+dx>=edge||y+dy<0||y+dy>=edge)continue;
          if(matte[k+dy*edge+dx])near=true;
        }
        if(x>0)add(k-1);if(x+1<edge)add(k+1);
        if(k>=edge)add(k-edge);if(k+edge<size)add(k+edge);
      }
      let block=false;
      if(filmOnly&&hasWhite&&count>=edge*2&&flat>=.78*count&&lowContrast>=.90*count){
        // Flat black film touching a confirmed white matte is a continuation
        // of the same gap, not a new boundary between two imagery sources.
        let contact=0;
        for(let j=0;j<count;j++){
          const k=pixels[j],x=k%edge;
          if((x&&matte[k-1])||(x+1<edge&&matte[k+1])||(k>=edge&&matte[k-edge])||(k+edge<size&&matte[k+edge]))contact++;
        }
        block=contact>=edge*.20;
      }
      if(clippedOnly&&neighbors&&count>=edge*2&&flat>=.97*count&&lowContrast>=.97*count){
        const contact=[0,0,0,0];
        for(let j=0;j<count;j++){
          const k=pixels[j],x=k%edge,y=Math.floor(k/edge);
          if(x===0&&neighbors.west?.[y]===0)contact[0]++;
          if(x===edge-1&&neighbors.east?.[y]===0)contact[1]++;
          if(y===0&&neighbors.north?.[x]===0)contact[2]++;
          if(y===edge-1&&neighbors.south?.[x]===0)contact[3]++;
        }
        block=contact.some(n=>n>=edge*.16);
      }
      // Rescue the deepest, effectively information-free remnants. A
      // smaller region still needs a clear cutline; a broad field clipped
      // by multiple tile edges has too little signal to justify keeping.
      if(clippedOnly&&count>=size*.014&&black>=.91*count&&lowContrast>=.99*count){
        const membership=new Uint8Array(size), contacts=[0,0,0,0];
        for(let j=0;j<count;j++){
          const k=pixels[j],x=k%edge,y=Math.floor(k/edge);
          membership[k]=1;
          if(x===0)contacts[0]++;
          if(x===edge-1)contacts[1]++;
          if(y===0)contacts[2]++;
          if(y===edge-1)contacts[3]++;
        }
        const reachesTileEdge=contacts.some(n=>n>=edge*.08);
        const continuousCut=black>=.96*count&&reachesTileEdge&&(
          longestMatteEdge(membership,edge)>=Math.ceil(edge*.14)||
          hasAngledMatteEdge(membership,edge,false,false,true)||
          hasAngledMatteEdge(membership,edge,true,true));
        const clippedField=count>=size*.34&&black>=.96*count&&contacts.filter(n=>n>=edge*.20).length>=2;
        // Some mosaics black out most of the lake interior but leave an
        // intact strip along the shoreline. There may be no straight edge
        // inside this tile even though the region has essentially no signal.
        const crushedField=count>=size*.25&&contacts.some(n=>n>=edge*.52);
        block||=continuousCut||clippedField||crushedField;
      }
      if((blocksOnly&&count>=size*.08)||(filmOnly&&count>=size*.02)){
        if(blocksOnly&&count>=.96*size&&black>=.86*count)block=true;
        else if(blocksOnly?almost>=.975*count:flat>=.90*count||count>=size*.045&&black>=.28*count){
          let left=edge,right=-1,top=edge,bottom=-1;
          const membership=new Uint8Array(size);
          for(let j=0;j<count;j++){
            const k=pixels[j],x=k%edge,y=Math.floor(k/edge);
            membership[k]=1;
            left=Math.min(left,x);right=Math.max(right,x);
            top=Math.min(top,y);bottom=Math.max(bottom,y);
          }
          const w=right-left+1,h=bottom-top+1;
          const onEdge=left===0||right===edge-1||top===0||bottom===edge-1;
          block||=blocksOnly&&almost>=.975*count&&onEdge&&count>=.70*w*h
            &&longestMatteEdge(membership,edge)>=Math.ceil(edge*.20);
          // A very thin resampled strip can fail the ordinary size or
          // RGB 9 test. Require a solid, nearly black strip and a straight
          // transition sustained over most of the tile instead.
          if(filmOnly&&onEdge&&flat>=.90*count&&count>=.80*w*h&&
            (lowContrast>=.97*count||flat>=.96*count&&lowContrast>=.80*count)&&
            Math.max(w,h)>=edge*.85&&Math.min(w,h)<=edge*.16){
            block||=hasAngledMatteEdge(membership,edge,false,false,true,.70);
          }
          if(filmOnly&&count>=size*.045&&(black>=.28*count||flat>=.96*count)&&onEdge&&
            count>=.50*w*h&&Math.max(w,h)>=edge*.40&&Math.min(w,h)>=edge*.06){
            // A nearly uniform, neutral strip with a long internal cutline
            // does not need surviving red registration marks.
            const flatCut=flat>=.95*count&&lowContrast>=.90*count&&
              (longestMatteEdge(membership,edge)>=Math.ceil(edge*.20)||hasAngledMatteEdge(membership,edge,false,false,true)||hasAngledMatteEdge(membership,edge,true,true));
            let marks=0;
            const inset=Math.ceil(edge*.04),columns=new Set(),rows=new Set();
            for(let y=Math.max(0,top-inset);y<=Math.min(edge-1,bottom+inset);y++)
              for(let x=Math.max(0,left-inset);x<=Math.min(edge-1,right+inset);x++){
                if(!filmMark(y*edge+x))continue;
                marks++;columns.add(Math.floor(x/(edge/8)));rows.add(Math.floor(y/(edge/8)));
              }
            let joinsFilm=false;
            if(neighbors&&count>=.92*size&&count>=.90*w*h){
              const sides=[['north',i=>i],['south',i=>size-edge+i],
                ['west',i=>i*edge],['east',i=>i*edge+edge-1]];
              joinsFilm=sides.some(([side,index])=>{
                let n=0;
                for(let i=0;i<edge;i++)if(neighbors[side]?.[i]===0&&membership[index(i)])n++;
                return n>=.80*edge;
              });
            }
            if(flatCut||joinsFilm||(marks>=Math.max(12,edge/16)&&Math.max(columns.size,rows.size)>=2)){
              changed=true;clearFilmRim(membership,left,right,top,bottom);continue;
            }
          }
        }
      }
      // Retain the small-fleck cleanup immediately beside the white matte.
      if(block||(near&&count>=8&&count<=512&&black>=.7*count)){
        changed=true;
        for(let j=0;j<count;j++)rgba[pixels[j]*4+3]=0;
      }
    }
  }
  // A confirmed cut can leave thin black slivers on the photo side,
  // separated from the matte by a few resampled edge pixels. Remove only
  // nearly black, flat components with seam evidence or strong adjacency.
  const stride=edge+1, gaps=new Uint32Array(stride*stride);
  for(let y=1;y<=edge;y++){
    let row=0;
    for(let x=1;x<=edge;x++){
      row+=rgba[((y-1)*edge+x-1)*4+3]===0;
      gaps[y*stride+x]=gaps[(y-1)*stride+x]+row;
    }
  }
  const range=Math.max(2,Math.round(edge*.025)),detachedMatte=new Uint8Array(size);
  const touchesGap=(x,y)=>{
    const l=Math.max(0,x-range),r=Math.min(edge,x+range+1);
    const t=Math.max(0,y-range),b=Math.min(edge,y+range+1);
    return gaps[b*stride+r]-gaps[t*stride+r]-gaps[b*stride+l]+gaps[t*stride+l]>0
      ||x<range&&neighbors?.west?.[y]===0||x>=edge-range&&neighbors?.east?.[y]===0
      ||y<range&&neighbors?.north?.[x]===0||y>=edge-range&&neighbors?.south?.[x]===0;
  };
  const eligible=i=>{
    const j=i*4;
    return rgba[j+3]===255&&Math.max(rgba[j],rgba[j+1],rgba[j+2])<=17;
  };
  seen.fill(0);
  for(let i=0;i<size;i++){
    if(seen[i]||!eligible(i))continue;
    let head=0,count=0,deep=0,nearGap=0,left=edge,right=-1,top=edge,bottom=-1;
    const add=k=>{if(!seen[k]&&eligible(k)){seen[k]=1;pixels[count++]=k;}};
    add(i);
    while(head<count){
      const k=pixels[head++],x=k%edge,y=Math.floor(k/edge),j=k*4;
      const max=Math.max(rgba[j],rgba[j+1],rgba[j+2]);
      if(max<=7&&max-Math.min(rgba[j],rgba[j+1],rgba[j+2])<=5)deep++;
      if(touchesGap(x,y))nearGap++;
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      if(x)add(k-1);if(x+1<edge)add(k+1);
      if(y)add(k-edge);if(y+1<edge)add(k+edge);
    }
    if(count<Math.max(20,size*.001)||deep<.93*count)continue;
    const w=right-left+1,h=bottom-top+1;
    let seam=false;
    if(Math.min(w,h)<=edge*.075&&Math.max(w,h)>=edge*.20&&count>=.24*w*h){
      const membership=new Uint8Array(size);
      for(let j=0;j<count;j++)membership[pixels[j]]=1;
      seam=longestMatteEdge(membership,edge)>=edge*.15||hasAngledMatteEdge(membership,edge,false,false,true);
    }
    const nearCorner=(left<range||right>=edge-range)&&(top<range||bottom>=edge-range);
    const cornerRemnant=nearCorner&&deep>=.98*count&&nearGap>=.20*count&&
      count>=size*.01&&Math.max(w,h)<=edge*.33;
    if(!seam&&!cornerRemnant&&!(nearGap>=.40*count&&Math.min(w,h)<=edge*.16))continue;
    changed=true;
    for(let j=0;j<count;j++){
      const k=pixels[j];rgba[k*4+3]=0;
      if(count<size*.005)detachedMatte[k]=1;
    }
  }
  const maxFringe=3;
  const neutralFringe=i=>{
    const j=4*i,r=rgba[j],g=rgba[j+1],b=rgba[j+2];
    return rgba[j+3]===255&&Math.max(r,g,b)-Math.min(r,g,b)<=16;
  };
  // A thin pale strip can be the other half of a confirmed black gap.
  // Require direct contact and almost no texture; brightness alone is not enough.
  if(changed&&originalAlpha){
    const blackGap=i=>originalAlpha[i]===255&&rgba[i*4+3]===0&&
      Math.max(rgba[i*4],rgba[i*4+1],rgba[i*4+2])<=13;
    const whiteStrip=i=>{
      const j=i*4,lo=Math.min(rgba[j],rgba[j+1],rgba[j+2]),hi=Math.max(rgba[j],rgba[j+1],rgba[j+2]);
      return rgba[j+3]===255&&lo>=245&&hi-lo<=5;
    };
    const reachesBlack=(i,step,room)=>{
      for(let d=1;d<=Math.min(room,maxFringe+1);d++){
        const j=i+d*step;
        if(blackGap(j))return true;
        if(!neutralFringe(j)||whiteStrip(j))break;
      }
      return false;
    };
    seen.fill(0);
    for(let i=0;i<size;i++){
      if(seen[i]||!whiteStrip(i))continue;
      let head=0,count=0,contact=0,sum=0,squares=0;
      const add=k=>{if(!seen[k]&&whiteStrip(k)){seen[k]=1;pixels[count++]=k;}};
      add(i);
      while(head<count){
        const k=pixels[head++],x=k%edge,j=k*4,v=Math.min(rgba[j],rgba[j+1],rgba[j+2]);
        sum+=v;squares+=v*v;
        const y=Math.floor(k/edge);
        if(reachesBlack(k,-1,x)||reachesBlack(k,1,edge-1-x)||
          reachesBlack(k,-edge,y)||reachesBlack(k,edge,edge-1-y))contact++;
        if(x)add(k-1);if(x+1<edge)add(k+1);
        if(k>=edge)add(k-edge);if(k+edge<size)add(k+edge);
      }
      if(count<edge*2||contact<edge*.20)continue;
      const mean=sum/count,variance=squares/count-mean*mean;
      // Resampled white padding has more brightness variation at some
      // zooms. Only trust it when the shared boundary spans most of a tile.
      if(variance>4&&!(contact>=edge*.70&&mean>=250&&variance<=12))continue;
      hasWhite=true;
      const clear=i=>{rgba[i*4+3]=0;matte[i]=1;};
      const clearRim=i=>{if(pale(i))clear(i);};
      for(let j=0;j<count;j++){
        const k=pixels[j],x=k%edge;
        clear(k);
        // Only one pixel inside the already recognized white material.
        if(x)clearRim(k-1);if(x+1<edge)clearRim(k+1);
        if(k>=edge)clearRim(k-edge);if(k+edge<size)clearRim(k+edge);
      }
    }
  }
  if(hasWhite&&originalAlpha){
    // Both sides are already confirmed missing coverage. A few neutral
    // resampling pixels between black and white are not a photo strip.
    const join=(i,step)=>{
      let j=i+step;
      for(let gap=1;gap<=maxFringe;gap++,j+=step){
        if(!neutralFringe(j))return;
        if(matte[j+step]){
          for(let a=i+step;a!==j+step;a+=step)detachedMatte[a]=1;
          return;
        }
      }
    };
    for(let i=0;i<size;i++){
      const p=i*4,x=i%edge;
      if(!originalAlpha[i]||rgba[p+3]!==0||Math.max(rgba[p],rgba[p+1],rgba[p+2])>17)continue;
      if(x>=4)join(i,-1);
      if(x+4<edge)join(i,1);
      if(i>=4*edge)join(i,-edge);
      if(i+4*edge<size)join(i,edge);
    }
    for(let i=0;i<size;i++)if(detachedMatte[i])rgba[i*4+3]=0;
  }
  if(changed&&originalAlpha){
    let remaining=0,removed=0,whiteMatte=0,blackMatte=0;
    for(let i=0;i<size;i++){
      if(rgba[i*4+3])remaining++;
      else if(originalAlpha[i]===255){
        removed++;
        if(matte[i])whiteMatte++;
        else if(Math.max(rgba[4*i],rgba[4*i+1],rgba[4*i+2])<=13)blackMatte++;
      }
    }
    // If almost the whole original opaque tile was recognized as matte,
    // there is no photo side to fit. A few remnants are not a new region.
    if(removed>=size*.98&&remaining<size*.01){
      for(let i=3;i<rgba.length;i+=4)rgba[i]=0;
      return true;
    }
    // Metatiles retain classification evidence until the one shared fit.
    if(!fit){
      discardIsolatedCutSeeds(rgba,originalAlpha,edge,neighbors??{});
      return changed;
    }
    const mixedBlank=whiteMatte>=size*.08&&blackMatte>=size*.08;
    const guide=Uint8Array.from({length:size},(_,i)=>rgba[i*4+3]===0?0:4);
    fitOutlineSections(guide,edge,(x,y)=>rgba[(y*edge+x)*4+3],neighbors??{},true);
    // The fitted line is the actual cut, not just a visual guide. Only
    // originally opaque pixels can move between the photo and matte sides.
    for(let i=0;i<size;i++)if(originalAlpha[i]===255){
      // Keep fiducials the film pass positively identified; don't
      // resurrect red registration marks on the surviving photo side.
      if(guide[i]&&rgba[i*4+3]===0&&(filmMark(i,true)||detachedMatte[i]||
        mixedBlank&&(matte[i]||Math.max(rgba[4*i],rgba[4*i+1],rgba[4*i+2])<=13)))continue;
      rgba[i*4+3]=guide[i]?255:0;
    }
  }
  if(changed&&originalAlpha)
    discardIsolatedCutSeeds(rgba,originalAlpha,edge,neighbors??{});
  return (outline&&outlineBcFallback(rgba,edge))||changed;
}

// A tiny region can continue a nearby cut but should not start one.
// Keep upstream alpha intact and judge only changes made by the detector.
function discardIsolatedCutSeeds(rgba,originalAlpha,edge,neighbors) {
  const size=edge*edge,seen=new Uint8Array(size),supported=new Uint8Array(size);
  const queue=new Uint32Array(size),small=[],minArea=Math.ceil(size*.01);
  for(let i=0;i<size;i++){
    if(seen[i]||rgba[4*i+3]!==0)continue;
    let count=1,sourceGap=false,continues=false;
    queue[0]=i;seen[i]=1;
    const add=k=>{if(!seen[k]&&rgba[4*k+3]===0){seen[k]=1;queue[count++]=k;}};
    for(let head=0;head<count;head++){
      const k=queue[head],x=k%edge,y=Math.floor(k/edge);
      sourceGap||=originalAlpha[k]===0;
      if(x)add(k-1);else continues||=neighbors.west?.[y]===0;
      if(x<edge-1)add(k+1);else continues||=neighbors.east?.[y]===0;
      if(y)add(k-edge);else continues||=neighbors.north?.[x]===0;
      if(y<edge-1)add(k+edge);else continues||=neighbors.south?.[x]===0;
    }
    if(sourceGap||continues||count>=minArea){
      for(let j=0;j<count;j++)supported[queue[j]]=1;
    }else small.push(queue.slice(0,count));
  }
  const reach=Math.max(3,Math.round(edge*.025));
  for(const patch of small){
    const near=patch.some(k=>{
      const x=k%edge,y=Math.floor(k/edge);
      for(let yy=Math.max(0,y-reach);yy<=Math.min(edge-1,y+reach);yy++)
        for(let xx=Math.max(0,x-reach);xx<=Math.min(edge-1,x+reach);xx++)
          if(supported[yy*edge+xx])return true;
      return false;
    });
    if(!near)for(const k of patch)rgba[4*k+3]=originalAlpha[k];
  }
}

// Neighbor strips contain the actual alpha at this tile's source zoom.
// An absent strip is unknown, not a reason to outline the tile grid.
// Fit sustained sections of a cutline, rather than averaging each pixel
// with its immediate neighbours. Keep the source alpha and sharp turns.
function fitOutlineSections(distance,edge,alpha,neighbors,commitCut=false,evidence=null) {
  if(edge<128)return;
  const metatile=evidence!==null,initial=evidence??distance.slice(),minSpan=Math.ceil(edge*(metatile ? .29 : .49));
  for(const transpose of [false,true]){
    const index=(s,t)=>transpose?s*edge+t:t*edge+s;
    for(const enter of [true,false]){
      const sections=[];
      let points=[];
      for(let i=0;i<edge;i++){
        let value=-1,best=0;
        // Use the extreme crossing for each side. This avoids tracking
        // little holes as a second line inside a broad mask.
        const forward=commitCut?!enter:enter;
        for(let j=forward?1:edge-1;forward?j<edge:j>0;j+=forward?1:-1){
          if((initial[index(i,j-1)]===0)!==!enter||(initial[index(i,j)]===0)!==enter)continue;
          if(metatile){
            // The survey edge separates two sustained runs. A crossing
            // into an isolated fleck is not stronger evidence just because
            // it happens to be the first or last transition on this row.
            let left=1,right=1;
            while(left<32&&j-left>0&&(initial[index(i,j-left-1)]===0)===!enter)left++;
            while(right<32&&j+right<edge&&(initial[index(i,j+right)]===0)===enter)right++;
            const score=Math.min(left,right)*64+left+right;
            if(Math.min(left,right)>=6&&score>best){value=j;best=score;}
            continue;
          }
          value=j;break;
        }
        if(value<0||points.length&&Math.abs(points.at(-1)[1]-value)>24){
          if(points.length>=minSpan)sections.push(points);
          points=[];
        }
        if(value>=0)points.push([i,value]);
      }
      if(points.length>=minSpan)sections.push(points);
      for(const section of sections){
        const fit=(a,b)=>{
          if(metatile&&![edge/4,edge*3/4].some(seam=>section[a][0]<=seam-4&&section[b-1][0]>=seam+3))return;
          const n=b-a,third=Math.floor(n/3);
          const median=(start,end)=>{
            const ys=section.slice(start,end).map(p=>p[1]).sort((p,q)=>p-q);
            return ys[Math.floor(ys.length/2)];
          };
          // Estimate direction from separated medians so a small fringe
          // won't move the model. Refit using only supporting scan lines.
          const center=median(a,b);
          let axisVotes=0,axisPeak=0;
          for(let j=a;j<b;j++){
            const error=Math.abs(section[j][1]-center);
            if(error<=2)axisVotes++;
            axisPeak=Math.max(axisPeak,error);
          }
          // Try one horizontal or vertical edge before fitting a slope.
          // A localized dark object must not pull the scan line into it.
          if(axisVotes>=n*.72&&axisPeak<=24)return {slope:0,offset:center,peak:axisPeak};
          const firstX=section[a+Math.floor(third/2)][0],lastX=section[b-third+Math.floor(third/2)][0];
          const firstY=median(a,a+third),lastY=median(b-third,b);
          const priorSlope=(lastY-firstY)/(lastX-firstX),priorOffset=firstY-priorSlope*firstX;
          let sx=0,sy=0,xx=0,xy=0,used=0;
          for(let j=a;j<b;j++){
            const [x,y]=section[j];
            if(Math.abs(y-(priorOffset+priorSlope*x))>5)continue;
            sx+=x;sy+=y;xx+=x*x;xy+=x*y;used++;
          }
          if(used<n*.76)return;
          const slope=(used*xy-sx*sy)/(used*xx-sx*sx),offset=(sy-slope*sx)/used;
          if(Math.abs(slope)>1.02)return;
          let agreeing=0,peak=0;
          for(let j=a;j<b;j++){
            const [x,y]=section[j],delta=Math.abs(y-(offset+slope*x));
            if(delta<=3.5)agreeing++;
            peak=Math.max(peak,delta);
          }
          if(peak<=23&&agreeing>=n*.78)return {slope,offset,peak};
        };
        for(let a=0;a+minSpan<=section.length;){
          let b=section.length,model=fit(a,b);
          if(!model){b=a+minSpan;model=fit(a,b);}
          if(!model){a+=Math.max(1,Math.round(edge/48));continue;}
          // Grow the model over the whole coherent section; don't bake
          // visible joints into a straight edge at fixed window intervals.
          while(b<section.length){
            const next=Math.min(section.length,b+8),candidate=fit(a,next);
            if(!candidate)break;
            model=candidate;b=next;
          }
          // A fit may only become reliable after a spike near a tile
          // margin. Extend it backward/forward when the margin continues
          // the same broad trend instead of restarting the outline there.
          let from=a,to=b;
          const margin=Math.round(edge*.28),within=([x,y])=>Math.abs(y-model.offset-model.slope*x)<=18;
          if(a>0&&a<=margin&&section[0][0]<=2&&section.slice(0,a).every(within))from=0;
          if(b<section.length&&section.length-b<=margin&&section.at(-1)[0]>=edge-3&&section.slice(b).every(within))to=section.length;
          if(metatile){
            // Do not extend a straight leg past a real corner just because
            // its longer interior fits. Require support at either endpoint.
            const near=([x,y])=>Math.abs(y-model.offset-model.slope*x)<=5;
            while(from+1<to&&!near(section[from]))from++;
            while(to>from+1&&!near(section[to-1]))to--;
          }
          const seamAnchor=(start)=>{
            const at=start?0:edge-1;
            const strip=neighbors[transpose?(start?'north':'south'):(start?'west':'east')];
            if(!strip||(start?section[from][0]>2:section[to-1][0]<edge-3))return 0;
            const expected=model.offset+model.slope*at;
            const pick=pixel=>{
              let best;
              for(let v=Math.max(1,Math.round(expected)-16);v<=Math.min(edge-1,Math.round(expected)+16);v++){
                if((pixel(v-1)===0)!==!enter||(pixel(v)===0)!==enter)continue;
                // A one-pixel hole or fleck is not an edge crossing.
                if(v>1&&(pixel(v-2)===0)!==!enter||v<edge-1&&(pixel(v+1)===0)!==enter)continue;
                if(best===undefined||Math.abs(v-expected)<Math.abs(best-expected))best=v;
              }
              return best;
            };
            const ours=pick(v=>transpose?alpha(v,at):alpha(at,v)),theirs=pick(v=>strip[v]);
            if(ours===undefined||theirs===undefined||Math.abs(ours-theirs)>15)return 0;
            // Both sides choose the same outer crossing, trimming only the
            // noisy inward fringe rather than inventing a tile-grid step.
            return (enter?Math.max(ours,theirs):Math.min(ours,theirs))-expected;
          };
          const startAdjust=seamAnchor(true),endAdjust=seamAnchor(false);
          if(commitCut||model.peak>=1||from!==a||to!==b||Math.abs(startAdjust)>=.5||Math.abs(endAdjust)>=.5){
            for(let j=from;j<to;j++){
              const [x,y]=section[j],reach=edge*.36;
              const target=Math.round(model.offset+model.slope*x
                +startAdjust*Math.max(0,1-x/reach)+endAdjust*Math.max(0,1-(edge-1-x)/reach));
              // Do not move genuine endpoints, including an interrupted
              // segment near a corner. A full span may reach a tile edge.
              const weight=metatile?1:Math.min(1,section[from][0]<=2?1:(j-from)/5, section[to-1][0]>=edge-3?1:(to-1-j)/5);
              const end=Math.round(y+(target-y)*weight),step=Math.sign(end-y);
              if(commitCut){
                // Use one clean threshold throughout the narrow fringe.
                // Detached holes and flecks inside it are noise, not a
                // second cutline. The rest of the tile is untouched.
                const band=Math.round((metatile?24:28)*weight);
                for(let v=Math.max(0,end-band);v<Math.min(edge,end+band);v++)
                  distance[index(x,v)]=(v>=end)===enter?0:4;
                continue;
              }
              for(let v=y;v!==end;v+=step){
                const p=index(x,step>0?v:v-1);
                const original=initial[p]===0;
                if(original===(step>0?enter:!enter))distance[p]=original?4:0;
              }
            }
          }
          a=to;
        }
      }
    }
  }
}

// Fit a 512px window centered on the 256px output tile. Neighboring
// windows overlap by one full tile; even the outside of a window is never
// baked into the edge of a returned tile. Keep detection thresholds native.
function repairBcMetatile(tiles,edge=256,{prepare,keys}={}) {
  const width=2*edge,size=width*width,halo=edge/2;
  const full=new Uint8ClampedArray(size*4),original=new Uint8Array(size);
  const parts=tiles.map((pixels,tile)=>{
    const dx=(tile%3-1)*edge+halo,dy=(Math.floor(tile/3)-1)*edge+halo;
    return {pixels,dx,dy,x0:Math.max(0,-dx),y0:Math.max(0,-dy),x1:Math.min(edge,width-dx),y1:Math.min(edge,width-dy)};
  });
  for(const [tile,{pixels,dx,dy,x0,y0,x1,y1}] of parts.entries()){
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)original[(y+dy)*width+x+dx]=pixels[(y*edge+x)*4+3];
    if(prepare)prepare(pixels,edge,keys?.[tile]);
    else repairBcMatte(pixels,edge,false,undefined,false);
  }
  const strip=(tile,index)=>Uint8Array.from({length:edge},(_,i)=>tiles[tile][4*index(i)+3]);
  const neighbors=tiles.map((_,tile)=>({
    north:tile>=3?strip(tile-3,i=>(edge-1)*edge+i):undefined,
    south:tile<6?strip(tile+3,i=>i):undefined,
    west:tile%3?strip(tile-1,i=>i*edge+edge-1):undefined,
    east:tile%3!==2?strip(tile+1,i=>i*edge):undefined
  }));
  for(const [tile,{pixels,dx,dy,x0,y0,x1,y1}] of parts.entries()){
    if(Object.values(neighbors[tile]).some(side=>side?.includes(0)))repairBcMatte(pixels,edge,false,neighbors[tile],false);
    for(let y=y0;y<y1;y++)full.set(pixels.subarray((y*edge+x0)*4,(y*edge+x1)*4),((y+dy)*width+dx+x0)*4);
  }
  let gaps=0;
  const alpha=Uint8Array.from({length:size},(_,i)=>{
    const value=full[4*i+3];if(!value)gaps++;return value;
  });
  if(!gaps||gaps===size)return {pixels:tiles[4]};
  const coverage=simplifyBcCoverage(alpha,width);
  for(let i=0;i<size;i++)if(original[i]===255)full[4*i+3]=coverage[i];
  const outline=new Uint8ClampedArray(full.length);
  outlineBcFallback(full,width,{},outline,true);
  const pixels=tiles[4],stroke=new Uint8ClampedArray(pixels.length);
  for(let y=0;y<edge;y++){
    const start=((y+halo)*width+halo)*4,end=start+edge*4;
    pixels.set(full.subarray(start,end),y*edge*4);
    stroke.set(outline.subarray(start,end),y*edge*4);
  }
  return {pixels,stroke:stroke.some(v=>v!==0)?stroke:undefined};
}

function createBcMatteProcessor({maxEntries=64,ttlMs=30_000,now=Date.now}={}) {
  maxEntries=Math.max(0,Math.min(64,Math.floor(maxEntries)));
  const cache=new Map();let hits=0,misses=0;
  function prepare(pixels,edge,key){
    const reusable=typeof key==='string'&&edge===256&&maxEntries>0;
    const cached=reusable&&cache.get(key);
    if(cached&&cached.until>now()){
      cache.delete(key);cache.set(key,cached);hits++;
      for(let i=0;i<cached.alpha.length;i++)pixels[4*i+3]=cached.alpha[i];
      return;
    }
    if(cached)cache.delete(key);
    misses++;repairBcMatte(pixels,edge,false,undefined,false);
    if(reusable){
      while(cache.size>=maxEntries)cache.delete(cache.keys().next().value);
      cache.set(key,{alpha:Uint8Array.from({length:edge*edge},(_,i)=>pixels[4*i+3]),until:now()+ttlMs});
    }
  }
  return {
    process:(tiles,edge=256,keys)=>repairBcMetatile(tiles,edge,{prepare,keys}),
    get stats(){return {hits,misses,entries:cache.size,bytes:cache.size*256*256};},
    clear(){cache.clear();}
  };
}

function outlineBcFallback(rgba,edge,neighbors={},stroke,canonical=false) {
  let hasFallback=Object.values(neighbors).some(strip=>strip?.includes(0));
  for(let i=3;!hasFallback&&i<rgba.length;i+=4)hasFallback=rgba[i]===0;
  if(!hasFallback)return false;
  const size=edge*edge,distance=new Uint8Array(size);distance.fill(4);
  const radius=!canonical&&edge>=128?Math.round(edge/128):0,side=edge+2*radius,stride=side+1,span=2*radius+1;
  const integral=new Uint32Array(stride*stride);
  const alpha=(x,y)=>{
    const xx=Math.max(0,Math.min(edge-1,x)),yy=Math.max(0,Math.min(edge-1,y));
    const strip=y<0?neighbors.north:y>=edge?neighbors.south:x<0?neighbors.west:x>=edge?neighbors.east:null;
    const i=y<0||y>=edge?xx:yy;
    return strip?.[i]??rgba[(yy*edge+xx)*4+3];
  };
  // Generalize only the display line. Real coverage and label anchors still
  // use the original alpha, so rounding a step cannot cut away the photo.
  for(let y=0;y<side;y++){
    let row=0;
    for(let x=0;x<side;x++){
      row+=alpha(x-radius,y-radius)===0;
      integral[(y+1)*stride+x+1]=integral[y*stride+x+1]+row;
    }
  }
  for(let y=0;y<edge;y++)for(let x=0;x<edge;x++){
    const sum=integral[(y+span)*stride+x+span]-integral[y*stride+x+span]-integral[(y+span)*stride+x]+integral[y*stride+x];
    if(sum>span*span/2)distance[y*edge+x]=0;
  }
  // Reject short wiggles along the outline instead of blurring the
  // whole mask. A median along each axis preserves square corners.
  const tangentRadius=canonical?0:Math.floor(edge/16);
  if(!canonical&&tangentRadius>=8){
    for(const transpose of [false,true]){
      const source=distance.slice();
      const id=(i,j)=>transpose?j*edge+i:i*edge+j;
      const near=neighbors[transpose?'north':'west'],far=neighbors[transpose?'south':'east'];
      for(let i=0;i<edge;i++){
        const gap=j=>j<0?(near?near[i]===0:source[id(i,0)]===0)
          :j>=edge?(far?far[i]===0:source[id(i,edge-1)]===0):source[id(i,j)]===0;
        let count=0;
        for(let j=-tangentRadius;j<=tangentRadius;j++)count+=gap(j);
        for(let j=0;j<edge;j++){
          distance[id(i,j)]=count>tangentRadius?0:4;
          count+=Number(gap(j+tangentRadius+1))-Number(gap(j-tangentRadius));
        }
      }
    }
  }
  if(!canonical)fitOutlineSections(distance,edge,alpha,neighbors);
  const broad=(strip,i)=>{
    if(!strip)return false;
    let total=0,empty=0;
    for(let j=Math.max(0,i-tangentRadius);j<=Math.min(edge-1,i+tangentRadius);j++){
      total++;empty+=strip[j]===0;
    }
    return empty>total/2;
  };
  for(let i=0;i<edge;i++){
    if(broad(neighbors.north,i))distance[i]=Math.min(distance[i],1);
    if(broad(neighbors.south,i)){const k=size-edge+i;distance[k]=Math.min(distance[k],1);}
    if(broad(neighbors.west,i)){const k=i*edge;distance[k]=Math.min(distance[k],1);}
    if(broad(neighbors.east,i)){const k=i*edge+edge-1;distance[k]=Math.min(distance[k],1);}
  }
  for(let i=0;i<size;i++){
    if(i%edge>0)distance[i]=Math.min(distance[i],distance[i-1]+1);
    if(i>=edge)distance[i]=Math.min(distance[i],distance[i-edge]+1);
  }
  let changed=false;
  for(let i=size-1;i>=0;i--){
    if(i%edge+1<edge)distance[i]=Math.min(distance[i],distance[i+1]+1);
    if(i+edge<size)distance[i]=Math.min(distance[i],distance[i+edge]+1);
    const p=i*4;
    if((!stroke&&rgba[p+3]!==255)||distance[i]<1||distance[i]>3)continue;
    const strength=distance[i]===3?.65:.9;
    if(stroke){
      stroke.set([255,190,72,Math.round(255*strength)],p);
      changed=true;
      continue;
    }
    rgba[p]=Math.round(rgba[p]*(1-strength)+255*strength);
    rgba[p+1]=Math.round(rgba[p+1]*(1-strength)+190*strength);
    rgba[p+2]=Math.round(rgba[p+2]*(1-strength)+72*strength);
    changed=true;
  }
  return changed;
}
// A label belongs wholly inside World Imagery, not merely at a
// transparent centre pixel with the caption hanging over the local photo.
function worldFallbackAnchor(rgba,edge) {
  if(!rgba)return [edge/2,edge/2];
  const width=140,height=20,stride=edge+1,opaque=new Uint32Array(stride*stride);
  for(let y=1;y<=edge;y++){
    let row=0;
    for(let x=1;x<=edge;x++){
      row+=rgba[((y-1)*edge+x-1)*4+3]>0;
      opaque[y*stride+x]=opaque[(y-1)*stride+x]+row;
    }
  }
  let best=null,score=Infinity;
  for(let y=5;y+height<=edge-5;y+=6)for(let x=5;x+width<=edge-5;x+=6){
    const inside=opaque[(y+height)*stride+x+width]-opaque[y*stride+x+width]-opaque[(y+height)*stride+x]+opaque[y*stride+x];
    if(inside)continue;
    const px=x+width/2,py=y+height/2,d=(px-edge/2)**2+(py-edge/2)**2;
    if(d<score){score=d;best=[px,py];}
  }
  return best;
}
export {repairBcMatte,repairBcMetatile,createBcMatteProcessor,outlineBcFallback,worldFallbackAnchor};
