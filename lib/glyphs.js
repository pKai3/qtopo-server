const fs=require('node:fs/promises');
const path=require('node:path');
const {fields,message,varint}=require('./vector-values');
const {atomicWrite,cachedFile,httpError}=require('./utils');
const {hash}=require('./providers');

function stackFonts(fontstack) {
  const fonts=typeof fontstack==='string'?fontstack.split(',').map(font=>font.trim()):[];
  if(!fonts.length||fonts.length>8||fontstack.length>200||fonts.some(font=>!font||!/^[\p{L}\p{N} _-]+$/u.test(font)))throw httpError('Invalid font stack',400);
  return [...new Set(fonts)];
}

// Glyph PBF: Glyphs.stacks(1) -> Fontstack{name(1),range(2),glyphs(3)}.
// Copy each complete glyph message unchanged, choosing the first font that
// supplies its codepoint. This retains both the selected face and Unicode
// fallback; merely choosing the first font would lose non-Latin labels.
function glyphRange(range) {
  const match=/^(\d+)-(\d+)$/.exec(range),start=Number(match?.[1]),end=Number(match?.[2]);
  if(!match||start%256||end!==start+255||end>65535)throw httpError('Invalid glyph range',400);
  return {start,end};
}
function mergeGlyphs(parts,fontstack,range) {
  const {start,end}=glyphRange(range);
  const selected=new Map();
  try {
    for(const {font,data}of parts) {
      if(!Buffer.isBuffer(data)||!data.length||data.length>32*1024*1024)throw new Error('Invalid glyph buffer');
      const stacks=fields(data).filter(field=>field.key===10);
      if(stacks.length!==1)throw new Error('Expected one font resource');
      const entries=fields(stacks[0].body);
      if(entries.find(field=>field.key===10)?.body.toString()!==font||entries.find(field=>field.key===18)?.body.toString()!==range)throw new Error('Mismatched font resource');
      for(const field of entries)if(field.key===26) {
        const ids=fields(field.body).filter(value=>value.key===8);
        if(ids.length!==1)throw new Error('Missing glyph codepoint');
        const id=varint(ids[0].body,{pos:0});
        if(!Number.isInteger(id)||id<start||id>end)throw new Error('Glyph outside requested range');
        if(!selected.has(id))selected.set(id,field.raw);
      }
    }
    const output=message(10,Buffer.concat([message(10,Buffer.from(fontstack)),message(18,Buffer.from(range)),
      ...[...selected].sort((a,b)=>a[0]-b[0]).map(([,glyph])=>glyph)]));
    if(output.length>32*1024*1024)throw new Error('Combined glyph resource too large');
    return output;
  } catch(error) {throw httpError(`Invalid upstream font glyphs: ${error.message}`);}
}

// Esri's World service exposes individual font resources, but returns a JSON
// 404 for the comma-separated stacks in its style. Build those stacks from
// the same official resources; transport/error documents are never swallowed.
// https://developers.arcgis.com/rest/services-reference/enterprise/vector-tile-font/
async function composedGlyphResource({fontstack,range,provider,cache,resourceDir,ttl,priority,holdFile=async()=>{},written=()=>{}}) {
  glyphRange(range);
  const fonts=stackFonts(fontstack),urls=fonts.map(font=>`${provider.resourceBase}/fonts/${encodeURIComponent(font)}/${range}.pbf`);
  const file=path.join(resourceDir,'v2',provider.id,hash(JSON.stringify({glyphStackVersion:1,fontstack,urls})),`${range}.pbf`);
  await holdFile(file);
  if((await cachedFile(file,ttl))?.size)return {path:file,empty:false};
  const parts=await Promise.all(fonts.map(async(font,index)=>{
    const url=urls[index],sourceFile=path.join(resourceDir,'v2',provider.id,hash(url),`${range}.pbf`);
    await holdFile(sourceFile);
    const source=await cache.get({file:sourceFile,provider:provider.id,url,ttl,allowEmpty:false,priority});
    return {font,data:await fs.readFile(source.path)};
  }));
  const data=mergeGlyphs(parts,fontstack,range);
  await atomicWrite(file,data);written(data.length);
  return {path:file,empty:false};
}

module.exports={stackFonts,mergeGlyphs,composedGlyphResource};
