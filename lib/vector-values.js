// Esri sometimes encodes a null attribute as an empty MVT Value message.
// Strict browser decoders reject the whole tile. QLD's empty symbol/label
// classifiers represent class zero (the same features use explicit zero in
// parent tiles). Restore that default; omit other null attributes. QLD also
// omits feature geometry types: restore them only when the complete command
// sequence matches an MVT point, line or polygon. Geometry commands, IDs and
// every valid value are copied unchanged.
function varint(buffer, cursor) {
  let value = 0, scale = 1;
  for (let i = 0; i < 10; i++) {
    if (cursor.pos >= buffer.length) throw new Error('Truncated vector tile');
    const byte = buffer[cursor.pos++];
    value += (byte & 127) * scale;
    if (!(byte & 128)) return value;
    scale *= 128;
  }
  throw new Error('Invalid vector tile varint');
}
function encode(value) {
  const bytes = [];
  do { const low = value % 128; value = Math.floor(value / 128); bytes.push(low | (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}
function fields(buffer) {
  const result = [], cursor = { pos: 0 };
  while (cursor.pos < buffer.length) {
    const start = cursor.pos, key = varint(buffer, cursor), wire = key % 8;
    let bodyStart = cursor.pos, end;
    if (!Number.isSafeInteger(key) || key < 8) throw new Error('Invalid vector tile field');
    if (wire === 0) { varint(buffer, cursor); end = cursor.pos; }
    else if (wire === 1) end = cursor.pos + 8;
    else if (wire === 5) end = cursor.pos + 4;
    else if (wire === 2) { const length = varint(buffer, cursor); bodyStart = cursor.pos; end = bodyStart + length; }
    else throw new Error('Unsupported vector tile wire type');
    if (!Number.isSafeInteger(end) || end > buffer.length) throw new Error('Truncated vector tile field');
    result.push({ key, body: buffer.subarray(bodyStart, end), raw: buffer.subarray(start, end) });
    cursor.pos = end;
  }
  return result;
}
const message = (key, body) => Buffer.concat([encode(key), encode(body.length), body]);
function geometryType(body) {
  const cursor = { pos: 0 };
  let type = 0;
  const integer = () => {
    const value = varint(body, cursor);
    if (!Number.isInteger(value) || value > 0xffffffff) throw new Error('Invalid MVT geometry integer');
    return value;
  };
  const coordinates = count => {
    if (!count || count > (body.length - cursor.pos) / 2) return false;
    for (let i = 0; i < count; i++) {
      integer(); integer();
    }
    return true;
  };
  // MVT 2.1 has distinct complete command grammars: one MoveTo for points;
  // MoveTo(1), LineTo for each line; and MoveTo(1), LineTo(>=2), ClosePath(1)
  // for every polygon ring. Mixed, incomplete or malformed paths stay UNKNOWN
  // and are rejected by regional clipping, rather than guessed from a prefix.
  // QLD also emits coincident vertices, including entire collapsed line parts.
  // Their complete command grammar still identifies the type unambiguously;
  // retain every coordinate byte, just as for an explicitly typed feature.
  while (cursor.pos < body.length) {
    const move = integer(), moved = Math.floor(move / 8);
    if (move % 8 !== 1 || !coordinates(moved)) return 0;
    if (!type && cursor.pos === body.length) return 1;
    if (moved !== 1 || cursor.pos === body.length) return 0;
    const line = integer(), count = Math.floor(line / 8);
    if (line % 8 !== 2 || !coordinates(count)) return 0;
    let partType = 2;
    if (cursor.pos < body.length) {
      const next = cursor.pos, command = integer();
      if (command % 8 === 7) {
        if (command !== 15 || count < 2) return 0;
        partType = 3;
      } else cursor.pos = next;
    }
    if (type && type !== partType) return 0;
    type = partType;
  }
  return type;
}
function feature(buffer, indexes, keys, zeroIndex, repairValues) {
  const entries = fields(buffer), types = entries.filter(field => field.key === 24), type = types[0], geometry = entries.filter(field => field.key === 34);
  const inferredType = types.length <= 1 && (!type || varint(type.body, { pos: 0 }) === 0)
    && geometry.length === 1 && geometryType(geometry[0].body);
  let changed = !!inferredType;
  const output = entries.map(field => {
    if (field.key === 24 && inferredType) return Buffer.from([24, inferredType]);
    if (field.key !== 18 || !repairValues) return field.raw; // packed dictionary pairs
    changed = true;
    const cursor = { pos: 0 }, tags = [];
    while (cursor.pos < field.body.length) {
      const key = varint(field.body, cursor), value = varint(field.body, cursor);
      if (!Number.isSafeInteger(value) || value >= indexes.length) throw new Error('Invalid vector tile value index');
      const mapped = indexes[value] === -1 && /^_(symbol|label_class\d*)$/.test(keys[key]) ? zeroIndex : indexes[value];
      if (mapped !== -1) tags.push(encode(key), encode(mapped));
    }
    return message(field.key, Buffer.concat(tags));
  });
  if (inferredType && !type) output.push(Buffer.from([24, inferredType]));
  return changed ? Buffer.concat(output) : buffer;
}
function layer(buffer) {
  const entries = fields(buffer), indexes = [], keys = entries.filter(field => field.key === 26).map(field => field.body.toString('utf8'));
  let kept = 0;
  for (const field of entries) if (field.key === 34) indexes.push(field.body.length ? kept++ : -1);
  const repairValues = kept !== indexes.length;
  let changed = repairValues;
  const output = entries.map(field => {
    if (field.key === 34 && !field.body.length) return Buffer.alloc(0);
    if (field.key === 18) {
      const normalized = feature(field.body, indexes, keys, kept, repairValues);
      if (normalized === field.body) return field.raw;
      changed = true;
      return message(field.key, normalized);
    }
    return field.raw;
  });
  if (repairValues) output.push(message(34, Buffer.from([32, 0]))); // valid int_value zero
  return changed ? Buffer.concat(output) : buffer;
}
function normalizeVectorValues(buffer) {
  let changed = false;
  const output = fields(buffer).map(field => {
    if (field.key !== 26) return field.raw;
    const normalized = layer(field.body);
    if (normalized === field.body) return field.raw;
    changed = true;
    return message(field.key, normalized);
  });
  return changed ? Buffer.concat(output) : buffer;
}
module.exports = { normalizeVectorValues, fields, message, varint, encode };
