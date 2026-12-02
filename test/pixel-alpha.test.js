const { test } = require('node:test');
const assert = require('node:assert/strict');
const { unpremultiplyPixels } = require('../lib/pixel-alpha');

test('native translucent colours retain their colour when exported as an overlay', () => {
  // Native output for a 50%-opaque white halo and orange fill, plus a solid
  // label centre and invisible RGB noise. White must stay white over any base.
  const pixels = new Uint8ClampedArray([128,128,128,128,100,50,25,128,18,25,31,255,12,34,56,0]);
  assert.equal(unpremultiplyPixels(pixels), pixels);
  assert.deepEqual([...pixels], [255,255,255,128,199,100,50,128,18,25,31,255,0,0,0,0]);
  const alpha = pixels[3] / 255;
  const overDark = Math.round(pixels[0] * alpha + 20 * (1 - alpha));
  assert.equal(overDark, 138, 'the white halo must not acquire a second darkening');
});
