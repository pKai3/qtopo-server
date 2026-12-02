const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCache } = require('../lib/cache');
const { createMapterhornTiles, validateTile } = require('../lib/mapterhorn');

function webpHeader(width=512, height=512) {
  const bytes=Buffer.alloc(26);
  bytes.write('RIFF');bytes.writeUInt32LE(18,4);bytes.write('WEBPVP8L',8);bytes.writeUInt32LE(5,16);
  bytes[20]=0x2f;bytes.writeUInt32LE((width-1)|((height-1)<<14),21);
  return bytes;
}

test('DEM transport retains lossless bytes, bounds requests and caches only confirmed absence', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-mapterhorn-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let calls=0,status=200,body=webpHeader();const seen=[];
  const cache=createCache({fetchImpl:async url=>{calls++;seen.push(url);return new Response(body,{status});}});
  t.after(()=>cache.close());
  const source=createMapterhornTiles({resourceDir:root},cache),tile={z:16,x:1222,y:2700};
  const result=await source.readTile(tile);assert.deepEqual(await fs.readFile(result.path),body);
  await source.readTile(tile);assert.equal(calls,1);assert.equal(seen[0],'https://tiles.mapterhorn.com/16/1222/2700.webp');
  await assert.rejects(source.readTile({...tile,z:17}),/coordinates/);
  await assert.rejects(source.readTile({...tile,x:65536}),/coordinates/);assert.equal(calls,1);
  status=404;body=null;assert.equal((await source.readTile({...tile,x:1223})).empty,true);
  await source.readTile({...tile,x:1223});assert.equal(calls,2);
  status=503;await assert.rejects(source.readTile({...tile,x:1224}),/503/);
  status=200;body=Buffer.from('<html>Error</html>');await assert.rejects(source.readTile({...tile,x:1224}),/Invalid Mapterhorn/);
  body=Buffer.alloc(0);await assert.rejects(source.readTile({...tile,x:1224}),/Empty upstream/);
  body=Buffer.alloc(2*1024**2+1);await assert.rejects(source.readTile({...tile,x:1224}),/exceeds 2 MiB/);
  body=webpHeader();assert.equal((await source.readTile({...tile,x:1224})).empty,false);
});

test('DEM validation refuses wrong dimensions and lossy image channels',()=>{
  assert.throws(()=>validateTile(webpHeader(256,256)),/dimensions/);
  const lossy=webpHeader();lossy.write('VP8 ',12);assert.throws(()=>validateTile(lossy),/Invalid/);
  const truncated=webpHeader().subarray(0,24);assert.throws(()=>validateTile(truncated),/Invalid/);
});
