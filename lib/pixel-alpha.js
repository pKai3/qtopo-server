// MapLibre Native returns premultiplied RGBA. Canvas ImageData expects straight
// RGBA; without this conversion it applies alpha a second time to soft edges.
function unpremultiplyPixels(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha === 255) continue;
    if (!alpha) {
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
      continue;
    }
    for (let channel = 0; channel < 3; channel++) {
      pixels[i + channel] = Math.min(255, Math.round(pixels[i + channel] * 255 / alpha));
    }
  }
  return pixels;
}

module.exports = { unpremultiplyPixels };
