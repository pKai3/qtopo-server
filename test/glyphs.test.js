const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {fields,message,varint,encode}=require('../lib/vector-values');
const {mergeGlyphs,composedGlyphResource,stackFonts}=require('../lib/glyphs');
const {createCache}=require('../lib/cache');
const glyph=(id,bitmap)=>message(26,Buffer.concat([encode(8),encode(id),message(18,Buffer.from(bitmap)),Buffer.from([24,1,32,1,40,0,48,0,56,5])]));
const font=(name,range,glyphs)=>message(10,Buffer.concat([message(10,Buffer.from(name)),message(18,Buffer.from(range)),...glyphs]));
const read=data=>fields(fields(data)[0].body).filter(f=>f.key===26).map(f=>({id:varint(fields(f.body).find(v=>v.key===8).body,{pos:0}),raw:f.raw}));

test('font stacks preserve the first face per codepoint and fill Unicode gaps without changing glyph bytes',()=>{
  const a=glyph(65,'primary A'),b=glyph(66,'fallback B');
  const result=mergeGlyphs([{font:'Noto Sans Italic',data:font('Noto Sans Italic','0-255',[a])},
    {font:'Arial Unicode MS Regular',data:font('Arial Unicode MS Regular','0-255',[glyph(65,'wrong A'),b])}],
  'Noto Sans Italic,Arial Unicode MS Regular','0-255');
  assert.deepEqual(read(result),[{id:65,raw:a},{id:66,raw:b}]);
  const cjk=glyph(19968,'Chinese glyph'),unicode=mergeGlyphs([{font:'Noto',data:font('Noto','19968-20223',[])},
    {font:'Arial',data:font('Arial','19968-20223',[cjk])}],'Noto,Arial','19968-20223');
  assert.deepEqual(read(unicode),[{id:19968,raw:cjk}]);
  assert.deepEqual(read(mergeGlyphs([{font:'Noto',data:font('Noto','0-255',[])}],'Noto','0-255')),[],'a valid empty glyph range stays valid');
});

test('font composition rejects malformed or mismatched resources and bounds stack fan-out',()=>{
  for(const data of [Buffer.from('{"error":404}'),Buffer.from([10,90,0]),font('Other','0-255',[]),font('A','256-511',[]),font('A','0-255',[glyph(256,'wrong range')])])
    assert.throws(()=>mergeGlyphs([{font:'A',data}],'A','0-255'),{status:502});
  for(const value of ['',',Arial','Arial,,Noto','../Arial',Array(9).fill('A').join(',')])assert.throws(()=>stackFonts(value),{status:400});
  assert.deepEqual(stackFonts('A,A,B'),['A','B']);
});

test('composed glyphs reuse cached resources and never cache a partial stack on an upstream error',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-glyphs-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let fail=true,calls=0;const holds=[];
  const cache=createCache({fetchImpl:async url=>{calls++;const name=decodeURIComponent(new URL(url).pathname.split('/').at(-2));
    if(name==='B'&&fail)return new Response('{"error":{"code":404}}',{headers:{'content-type':'application/json'}});
    return new Response(font(name,'0-255',[glyph(name==='A'?65:66,name)]),{headers:{'content-type':'application/x-protobuf'}});
  }});t.after(()=>cache.close());
  const options={fontstack:'A,B',range:'0-255',provider:{id:'world',resourceBase:'https://example.test/resources'},cache,resourceDir:dir,ttl:10000,priority:0,holdFile:async file=>holds.push(file)};
  await assert.rejects(composedGlyphResource(options),/error document/);
  await assert.rejects(fs.stat(holds[0]),{code:'ENOENT'},'an incomplete fallback stack is not published');
  fail=false;const result=await composedGlyphResource(options);assert.deepEqual(read(await fs.readFile(result.path)).map(g=>g.id),[65,66]);
  const count=calls;assert.equal((await composedGlyphResource(options)).path,result.path);assert.equal(calls,count);
  assert.ok(holds.includes(result.path),'generated and source resources participate in cache eviction leases');
  await fs.utimes(result.path,new Date(0),new Date(0));
  const regenerated=await composedGlyphResource(options);assert.equal(regenerated.path,result.path);assert.equal(calls,count,'expired combined files reuse still-current individual resources');
});
