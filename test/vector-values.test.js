const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVectorValues, fields, message, encode } = require('../lib/vector-values');
const { qldUntypedTile, features } = require('./fixtures/qld-untyped-tile');

async function fixture(empty = true) {
  const { PbfWriter, PbfReader } = await import('pbf');
  const { VectorTile } = await import('@mapbox/vector-tile');
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, 'contours');
    layer.writeVarintField(15, 2);
    layer.writeVarintField(5, 4096);
    for (const [id, tags] of [[27, [0, 0, 1, 1, 2, 2, 3, 0, 4, 0]], [28, [0, 2, 1, 1]]]) {
      layer.writeMessage(2, (_, feature) => {
        feature.writeVarintField(1, id);
        feature.writePackedVarint(2, tags);
        feature.writeVarintField(3, 2);
        feature.writePackedVarint(4, [9, 20, 40, 10, 4, 6]);
      });
    }
    for (const key of ['_symbol', '_name', 'index', 'note', '_label_class']) layer.writeStringField(3, key);
    layer.writeMessage(4, (_, value) => { if (!empty) value.writeVarintField(4, 0); });
    layer.writeMessage(4, (_, value) => value.writeStringField(1, '1203'));
    layer.writeMessage(4, (_, value) => value.writeVarintField(4, 1));
  });
  return { buffer: Buffer.from(writer.finish()), decode: buffer => new VectorTile(new PbfReader(buffer)) };
}
test('empty Esri values no longer make the browser reject an entire tile', async () => {
  const { buffer, decode } = await fixture();
  assert.throws(() => decode(buffer), /unknown feature value/);
  const repaired = normalizeVectorValues(buffer), tile = decode(repaired), layer = tile.layers.contours;
  assert.equal(layer.length, 2);
  assert.equal(layer.extent, 4096);
  assert.equal(layer.version, 2);
  assert.deepEqual({ ...layer.feature(0).properties }, { _symbol: 0, _name: '1203', index: 1, _label_class: 0 });
  assert.deepEqual({ ...layer.feature(1).properties }, { _symbol: 1, _name: '1203' });
  assert.equal(layer.feature(0).id, 27);
  assert.equal(layer.feature(1).id, 28);
  assert.equal(layer.feature(0).type, 2);
  assert.deepEqual(layer.feature(0).loadGeometry().map(line => line.map(p => [p.x, p.y])), [[[10, 20], [12, 23]]]);
  assert.strictEqual(normalizeVectorValues(repaired), repaired, 'normalization is idempotent');
});
test('valid zero values and already valid tiles remain byte-for-byte unchanged', async () => {
  const { buffer, decode } = await fixture(false);
  assert.strictEqual(normalizeVectorValues(buffer), buffer);
  assert.equal(decode(buffer).layers.contours.feature(0).properties._symbol, 0);
});
test('truncated tile data fails rather than returning a corrupted tile', async () => {
  const { buffer } = await fixture();
  assert.throws(() => normalizeVectorValues(buffer.subarray(0, -1)), /Truncated/);
  assert.throws(() => normalizeVectorValues(Buffer.from([26, 128])), /Truncated/);
});
test('UNKNOWN and absent QLD types are restored from complete point and line geometry', async () => {
  const { PbfWriter, PbfReader } = await import('pbf');
  const { VectorTile } = await import('@mapbox/vector-tile');
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, 'Mountain'); layer.writeVarintField(15, 2); layer.writeVarintField(5, 2048);
    for (const [id, geometry, type] of [[1, [9, 1322, 1152], 0], [2, [9, 20, 40], undefined], [3, [9, 20, 40, 10, 4, 6], 0]]) {
      layer.writeMessage(2, (_, f) => {
        f.writeVarintField(1, id);
        if (type !== undefined) f.writeVarintField(3, type);
        f.writePackedVarint(4, geometry);
      });
    }
  });
  const raw = Buffer.from(writer.finish()), repaired = normalizeVectorValues(raw);
  const layer = new VectorTile(new PbfReader(repaired)).layers.Mountain;
  assert.equal(layer.feature(0).type, 1);
  assert.equal(layer.feature(1).type, 1);
  assert.equal(layer.feature(2).type, 2);
  assert.deepEqual(layer.feature(0).loadGeometry().map(line => line.map(p => [p.x, p.y])), [[[661, 576]]]);
  assert.strictEqual(normalizeVectorValues(repaired), repaired);
});

test('actual QLD geometry missing types retains points, contour labels, waterways and filled areas', async () => {
  const { PbfReader } = await import('pbf'), { VectorTile } = await import('@mapbox/vector-tile');
  const raw = qldUntypedTile(), repaired = normalizeVectorValues(raw);
  const decoded = new VectorTile(new PbfReader(repaired));
  for (const [i, [name, type, geometry]] of features.entries()) {
    const layer = decoded.layers[name], feature = layer.feature(0);
    assert.equal(layer.extent, 2048); assert.equal(layer.version, 2);
    assert.equal(feature.type, type, name); assert.equal(feature.id, i + 1);
    assert.deepEqual({ ...feature.properties }, { _name: name });
    assert.ok(feature.loadGeometry().length);
    const layerFields = fields(fields(repaired)[i].body), featureFields = fields(layerFields.find(f => f.key === 18).body);
    assert.deepEqual(featureFields.find(f => f.key === 34).body, Buffer.from(geometry, 'base64'), `${name} geometry is untouched`);
  }
  assert.equal(decoded.layers['Watercourse (Large Scale)'].feature(0).loadGeometry().length, 3);
  assert.strictEqual(normalizeVectorValues(repaired), repaired);
});

test('the exact high-zoom QLD tile retains all contour geometry including collapsed line parts', async () => {
  const { PbfReader } = await import('pbf'), { VectorTile } = await import('@mapbox/vector-tile');
  const raw = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/qld-highzoom-collapsed.pbf'));
  assert.equal(require('node:crypto').createHash('sha256').update(raw).digest('hex'), 'd63d3b1afc07cf0d123793bb5137ca4437a78021fbd0d33d4a798bdd5f4368d1');
  const repaired = normalizeVectorValues(raw), decoded = new VectorTile(new PbfReader(repaired));
  const before = fields(raw).filter(f => f.key === 26), after = fields(repaired).filter(f => f.key === 26);
  assert.equal(after.length, before.length);
  let count = 0, vertices = 0;
  for (let i = 0; i < before.length; i++) {
    const a = fields(before[i].body), b = fields(after[i].body), name = a.find(f => f.key === 10).body.toString();
    const original = a.filter(f => f.key === 18), normalized = b.filter(f => f.key === 18);
    assert.equal(normalized.length, original.length, `${name}: no discarded features`);
    for (let j = 0; j < original.length; j++) {
      const source = fields(original[j].body), target = fields(normalized[j].body), feature = decoded.layers[name].feature(j);
      assert.deepEqual(target.find(f => f.key === 34).body, source.find(f => f.key === 34).body, `${name}/${j}: every geometry byte is retained`);
      assert.deepEqual(target.find(f => f.key === 8)?.raw, source.find(f => f.key === 8)?.raw, `${name}/${j}: feature identity is retained`);
      assert.ok([1, 2, 3].includes(feature.type), `${name}/${j}: complete geometry has a usable type`);
      count++; vertices += feature.loadGeometry().flat().length;
    }
  }
  const collapsed = decoded.layers['Contour (Large Scale)/label'].feature(72), multipart = decoded.layers['Contour (Large Scale)'].feature(0);
  assert.equal(collapsed.type, 2); assert.equal(multipart.type, 2);
  const coordinates = collapsed.loadGeometry()[0];
  assert.equal(coordinates.length, 2); assert.deepEqual(coordinates[0], coordinates[1]);
  assert.ok(multipart.loadGeometry().length > 200, 'the collapsed first part cannot hide the remaining high-resolution contours');
  assert.equal(count, 303); assert.equal(vertices, 27859);
  assert.strictEqual(normalizeVectorValues(repaired), repaired);
});

function geometryTile(commands, type, extra = Buffer.alloc(0)) {
  const geometry = Buffer.concat(commands.map(encode));
  return message(26, Buffer.concat([
    message(10, Buffer.from('test')), Buffer.from([120, 2, 40, 16]),
    message(18, Buffer.concat([type === undefined ? Buffer.alloc(0) : Buffer.from([24, type]), message(34, geometry), extra])),
  ]));
}

test('type inference accepts multipoints, multipart lines and polygon rings only as complete command sequences', async () => {
  const { PbfReader } = await import('pbf'), { VectorTile } = await import('@mapbox/vector-tile');
  const line = [9, 2, 4, 10, 6, 8], ring = [9, 2, 4, 18, 6, 8, 2, 4, 15];
  for (const [commands, expected] of [[[17, 2, 4, 6, 8], 1], [[...line, ...line], 2], [[...ring, ...ring], 3],
    [[9, 2, 4, 10, 0, 0], 2], [[9, 2, 4, 10, 0, 0, ...line], 2]]) {
    const repaired = normalizeVectorValues(geometryTile(commands));
    assert.equal(new VectorTile(new PbfReader(repaired)).layers.test.feature(0).type, expected);
    assert.strictEqual(normalizeVectorValues(repaired), repaired);
  }
  for (const commands of [[], [1], [9, 2], [9, 2, 4, 2],
    [9, 2, 4, 10, 6, 8, 15], [9, 2, 4, 18, 6, 8, 2, 4, 23],
    [...ring, ...line], [...line, ...ring], [...line, 9, 2, 4], [17, 2, 4, 6, 8, 10, 2, 4],
    [9, 2, 4, 11, 2, 4], [9, 2, 4, 0xffffffff]]) {
    const raw = geometryTile(commands, 0);
    assert.strictEqual(normalizeVectorValues(raw), raw, `ambiguous or incomplete commands ${commands}`);
  }
  for (const type of [1, 2, 3, 4]) {
    const raw = geometryTile(line, type);
    assert.strictEqual(normalizeVectorValues(raw), raw, 'an explicit nonzero type is never overwritten');
  }
  for (const extra of [Buffer.from([24, 0]), message(34, Buffer.from([9, 2, 4]))]) {
    const raw = geometryTile(line, 0, extra);
    assert.strictEqual(normalizeVectorValues(raw), raw, 'duplicate type or geometry fields are not guessed');
  }
  assert.throws(() => normalizeVectorValues(geometryTile([9, 2 ** 32, 0])), /geometry integer/);
});
