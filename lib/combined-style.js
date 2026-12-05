const { httpError } = require('./utils');
const { automaticBoundaryStyle, BORDER_STYLE_VERSION } = require('./regional-boundary-style');

// One style has one glyph template. Namespace font requests so identical font
// names from different publishers never resolve to the wrong glyph service.
function combinedGlyphRequest(fontstack) {
  if (typeof fontstack !== 'string' || fontstack.length > 1200) throw httpError('Invalid combined font stack', 400);
  const fonts = fontstack.split(','), parsed = fonts.map(font => /^(local|qld|nsw|vic|world|canada)__(.+)$/u.exec(font));
  if (!fonts.length || parsed.some(font => !font) || parsed.some(font => font[1] !== parsed[0][1])) throw httpError('Invalid combined font namespace', 400);
  const original = parsed.map(font => font[2]).join(',');
  if (!/^[\p{L}\p{N} ,_-]{1,200}$/u.test(original)) throw httpError('Invalid combined font resource', 400);
  return { provider: parsed[0][1], fontstack: original };
}
function glyphNamespace(style) {
  const glyphs = style.glyphs || '/fonts/{fontstack}/{range}.pbf';
  if (glyphs === '/resources/auto/fonts/{fontstack}/{range}.pbf') return 'auto';
  const provider = /^\/resources\/(qld|nsw|vic|world|canada)\/fonts\//.exec(glyphs);
  if (provider) return provider[1];
  if (glyphs.startsWith('/fonts/')) return 'local';
  throw new Error(`Unsupported glyph template in combined style: ${glyphs}`);
}
function fontValue(value, prefix) {
  const stack = fonts => {
    // A standalone style can already mix explicitly routed publisher fonts.
    // Keep those routes when it is embedded in the combined map.
    if (prefix === 'auto') { combinedGlyphRequest(fonts.join(',')); return [...fonts]; }
    return fonts.map(font => `${prefix}__${font}`);
  };
  if (Array.isArray(value) && value.every(v => typeof v === 'string')) return stack(value);
  if (value && !Array.isArray(value) && Array.isArray(value.stops)) {
    return { ...value, ...(value.default ? { default: stack(value.default) } : {}), stops: value.stops.map(([input, output]) => [input, stack(output)]) };
  }
  if (!Array.isArray(value)) throw new Error('Unsupported combined text-font');
  const out = structuredClone(value), op = out[0];
  if (op === 'literal') return ['literal', stack(out[1])];
  const indexes = op === 'step' ? [2, ...out.map((_, i) => i).filter(i => i >= 4 && i % 2 === 0)]
    : op === 'match' ? [...out.map((_, i) => i).filter(i => i >= 3 && i % 2 === 1 && i < out.length - 1), out.length - 1]
      : op === 'case' ? [...out.map((_, i) => i).filter(i => i >= 2 && i % 2 === 0 && i < out.length - 1), out.length - 1]
        : op === 'coalesce' ? out.map((_, i) => i).slice(1) : [];
  if (!indexes.length) throw new Error(`Unsupported dynamic combined text-font: ${op}`);
  for (const i of indexes) out[i] = fontValue(out[i], prefix);
  return out;
}
function imageValue(value, namespace) {
  const prefix = name => name ? `${namespace}:${name}` : name;
  if (typeof value === 'string') return prefix(value);
  if (value && !Array.isArray(value) && Array.isArray(value.stops)) return { ...value,
    ...(Object.hasOwn(value, 'default') ? { default: imageValue(value.default, namespace) } : {}),
    stops: value.stops.map(([input, output]) => [input, imageValue(output, namespace)]) };
  if (!Array.isArray(value)) return value;
  const out = structuredClone(value), op = out[0];
  if (op === 'image') { out[1] = imageValue(out[1], namespace); return out; }
  if (op === 'literal') return ['literal', prefix(out[1])];
  const indexes = op === 'step' ? [2, ...out.map((_, i) => i).filter(i => i >= 4 && i % 2 === 0)]
    : op.startsWith('interpolate') ? out.map((_, i) => i).filter(i => i >= 4 && i % 2 === 0)
      : op === 'match' ? [...out.map((_, i) => i).filter(i => i >= 3 && i % 2 === 1 && i < out.length - 1), out.length - 1]
        : op === 'case' ? [...out.map((_, i) => i).filter(i => i >= 2 && i % 2 === 0 && i < out.length - 1), out.length - 1]
          : op === 'coalesce' ? out.map((_, i) => i).slice(1) : [];
  if (indexes.length) { for (const i of indexes) out[i] = imageValue(out[i], namespace); return out; }
  // A feature-property string expression can be prefixed without changing its
  // inputs. Image-returning expressions above must be rewritten at the leaves.
  return ['concat', `${namespace}:`, out];
}
function query(url, additions) {
  const [base, existing = ''] = url.split('?'), params = new URLSearchParams(existing);
  for (const [name, value] of Object.entries(additions)) params.set(name, value);
  return `${base}?${params}`;
}
function qldBackgroundColor(style) {
  const layers = (style?.layers || []).filter(layer => layer.layout?.visibility !== 'none');
  // QLD expresses its ground colour as a Mainland fill, not a background
  // layer. Preserve that colour instead of inventing a different NSW backdrop.
  const mainland = layers.find(layer => layer.type === 'fill' && (layer.id === 'mainland' || layer['source-layer'] === 'Mainland'));
  const background = layers.find(layer => layer.type === 'background');
  return structuredClone(mainland?.paint?.['fill-color'] ?? background?.paint?.['background-color'] ?? '#f2eadb');
}

const REGIONAL_MIN_ZOOM=6;
// Keep the overview paint buckets eligible at native tile z6: the
// globe can request them even at display z5.958. A tiny offset permits
// native z6 without either doubling the layers or moving the flat-map
// transition itself. Raster export keeps the integer z6 cutover.
const BROWSER_REGIONAL_MIN_ZOOM=REGIONAL_MIN_ZOOM+.01;
const WORLD_HANDOFF_MAXZOOM=7.25;
const isWorldHandoffFill=layer=>layer.type==='fill'
  &&['Land','Marine area','Bathymetry'].includes(layer['source-layer']);
function combineStyles(styles, { browser = false } = {}) {
  const result = { version: 8, name: 'Automatic regional maps', metadata: { 'qtopo:combined': true, 'qtopo:combined-version': 3 },
    glyphs: '/resources/auto/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [], sprite: [] };
  const geometry = [], labels = [];
  // NSW and combined raster borders use the same ground colour as QLD; land,
  // water and vegetation fills remain in their original drawing order.
  result.layers.push({ id: 'auto-background', type: 'background', paint: { 'background-color': qldBackgroundColor(styles.qld) } });
  for (const provider of ['world', 'qld', 'nsw', 'vic', 'canada']) {
    const style = styles[provider];
    if (!style) continue;
    const fontPrefix = glyphNamespace(style), sourceIds = new Map(), sprite = style.sprite;
    let spritePrefix = provider;
    if (typeof sprite === 'string') result.sprite.push({ id: spritePrefix, url: sprite });
    else if (Array.isArray(sprite)) {
      // Source styles normally have one sprite; preserve explicit multi-sprite
      // IDs too, including the special unprefixed `default` namespace.
      for (const item of sprite) result.sprite.push({ id: item.id === 'default' ? provider : `${provider}:${item.id}`, url: item.url });
    }
    for (const [id, original] of Object.entries(style.sources || {})) {
      const name = `${provider}:${id}`, source = structuredClone(original);
      sourceIds.set(id, name);
      if (provider === 'canada' && source.type === 'vector') source.bounds = [-141.25, 41.5, -52, 85.051129];
      if (provider === 'vic' && source.type === 'vector') source.bounds = [140.94, -39.3, 150.05, -33.95];
      if (source.type === 'vector') {
        if (!source.tiles?.length || source.url) throw new Error('Combined vector sources require explicit local tile templates');
        source.tiles = source.tiles.map(url => {
          const options = { region: provider };
          if (browser && /^\/vector\/(?:nsw|vic)\//.test(url)) { options.sparse = '1'; source.sparse = true; }
          // QLD's missing point-type/null classifier repair is required before
          // geometric clipping in Native as well as in the browser decoder.
          if (/^\/vector\/qld\//.test(url)) { options.values = '2'; options.boundaryStyle = String(BORDER_STYLE_VERSION); }
          return query(url, options);
        });
      }
      result.sources[name] = source;
    }
    for (const original of style.layers || []) {
      if (original.type === 'background') continue;
      // The World stroke owns the international line in Automatic. Keep
      // CBMT's province/territory lines and its standalone style intact.
      if (provider === 'canada' && original.type === 'line'
          && /\/International Boundary or Exclusive Economic Zone(?:\/|$)/.test(original.id)) continue;
      const layer = structuredClone(original);
      layer.id = `${provider}:${layer.id}`;
      if (layer.ref) layer.ref = `${provider}:${layer.ref}`;
      if (layer.source) layer.source = sourceIds.get(layer.source);
      if (layer.layout?.['text-field'] !== undefined) layer.layout['text-font'] = fontValue(layer.layout['text-font'] || ['Open Sans Regular', 'Arial Unicode MS Regular'], fontPrefix);
      if (layer.layout?.['icon-image'] !== undefined) layer.layout['icon-image'] = imageValue(layer.layout['icon-image'], spritePrefix);
      for (const key of ['fill-pattern', 'line-pattern', 'background-pattern', 'fill-extrusion-pattern']) if (layer.paint?.[key] !== undefined) layer.paint[key] = imageValue(layer.paint[key], spritePrefix);
      (layer.type === 'symbol' ? labels : geometry).push(layer);
    }
  }
  result.layers.push(...geometry, ...labels);
  if(styles.canada || styles.vic){
    // Globe overviews use uncut world geometry. Use a distinct source cache
    // on both renderers: a shared browser source can reuse clipped parents at
    // z5.9 while regional layers are hidden, leaving beige holes over Canada.
    // Changing zoom still does not change or reload the style.
    const overviewSources=new Map(),overviews=[];
    const cutover=browser?BROWSER_REGIONAL_MIN_ZOOM:REGIONAL_MIN_ZOOM;
    for(const layer of result.layers){
      if(!layer.source)continue;
      if(layer.id.startsWith('world:')&&(layer.minzoom??0)<REGIONAL_MIN_ZOOM){
        if(!overviewSources.has(layer.source)){
          const key='overview:'+layer.source,original=styles.world.sources[layer.source.slice('world:'.length)];
          overviewSources.set(layer.source,key);
          result.sources[key]=structuredClone(original);
        }
        // Keep only the foundational fills below the incoming regional
        // cartography for a short overlap; labels and strokes never double.
        const ceiling=browser&&isWorldHandoffFill(layer)?WORLD_HANDOFF_MAXZOOM:cutover;
        overviews.push({...structuredClone(layer),id:'overview:'+layer.id,source:overviewSources.get(layer.source),maxzoom:Math.min(layer.maxzoom??24,ceiling)});
      }
      layer.minzoom=Math.max(layer.minzoom??0,cutover);
    }
    result.layers=result.layers.filter(layer=>layer.minzoom===undefined||layer.minzoom<(layer.maxzoom??24));
    const firstLabel=result.layers.findIndex(layer=>layer.type==='symbol');
    // Overview fill coverage is a backdrop, not a second regional map.
    result.layers.splice(browser?1:firstLabel<0?result.layers.length:firstLabel,0,...overviews.filter(layer=>layer.type!=='symbol'));
    result.layers.push(...overviews.filter(layer=>layer.type==='symbol'));
    if (styles.canada) {
      // A World border may sit slightly on the Canadian side of the mask.
      // Draw the one international stroke above both basemaps' fills.
      const isWorldCountryBorder = layer => layer.type === 'line'
        && /^(?:overview:)?world:Boundary line\/(?:Admin0|Disputed admin0)(?:\/|$)/.test(layer.id);
      const borders = result.layers.filter(isWorldCountryBorder);
      result.layers = result.layers.filter(layer => !isWorldCountryBorder(layer));
      const label = result.layers.findIndex(layer => layer.type === 'symbol');
      result.layers.splice(label < 0 ? result.layers.length : label, 0, ...borders);
    }
  }
  if (!result.sprite.length) delete result.sprite;
  return automaticBoundaryStyle(result, styles);
}

module.exports = { REGIONAL_MIN_ZOOM, BROWSER_REGIONAL_MIN_ZOOM, combineStyles, combinedGlyphRequest, qldBackgroundColor, glyphNamespace, fontValue };
