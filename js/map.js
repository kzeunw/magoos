// The globe: MapLibre GL with local vector data only (no tile server, no API key).
import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';
import { feature, mesh, merge, geoOrthographic, geoPath } from '../vendor/geo.mjs';

// Several workers cut the big layers in parallel; the default is one.
maplibregl.setWorkerCount(Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)));
// Handing workers a blob URL skips an expensive structured copy of every coordinate.
const blob = (d) => URL.createObjectURL(new Blob([JSON.stringify(d)], { type: 'application/json' }));

const EMPTY = { type: 'FeatureCollection', features: [] };
const EARTH = 40075;
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const px = (km, z, lat) => km * 512 * 2 ** z / (EARTH * Math.cos(lat * Math.PI / 180));
const zoomFor = (pixels, km, lat) => Math.log2(pixels * EARTH * Math.cos(lat * Math.PI / 180) / (512 * km));
const wrap = (lon) => ((lon + 540) % 360) - 180;
const pt = (c, p = {}) => ({ type: 'Feature', properties: p, geometry: { type: 'Point', coordinates: c } });

// Drop the artificial edges where shapes are cut at the 180° meridian and the south pole.
function cleanLines(coords) {
  const out = [];
  const seam = (a, b) => (Math.abs(a[0]) > 179.99 && Math.abs(b[0]) > 179.99) || (a[1] < -89 && b[1] < -89);
  for (const line of coords) {
    let cur = [];
    for (let i = 0; i < line.length; i++) {
      if (i && seam(line[i - 1], line[i])) { if (cur.length > 1) out.push(cur); cur = []; }
      cur.push(line[i]);
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}

export class Atlas {
  constructor(el, data) {
    this.data = data; // {world, us, lakes, land110, entries, halos}
    this.pad = { top: 0, bottom: 0, left: 0, right: 0 };
    this.deck = 'world';
    this.tints = new Map();
    this.shapes = new Map(); // id -> {polygon, outline}
    this.#prepare();
    this.map = new maplibregl.Map({
      container: el, style: this.#style(), center: [15, 25], zoom: 1.6, minZoom: 0.6, maxZoom: 13,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false, fadeDuration: 150,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    this.map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · <a href="https://www.geoboundaries.org/" target="_blank" rel="noopener">geoBoundaries</a>' }), 'bottom-right');
    this.ready = new Promise((r) => this.map.once('style.load', r));
    this.map.on('move', () => this.#drawLocator());
    this.map.on('click', (e) => this.#click(e));
    this.map.on('mousemove', (e) => { if (this.onPick) this.map.getCanvas().style.cursor = this.pick(e.point) ? 'pointer' : ''; });
  }

  // ---------- data ----------
  #prepare() {
    const { world, us } = this.data;
    const g = world.objects.land;
    const byId = new Map();
    this.rawLand = new Map(); // id or extra id -> topology geometries
    for (const f of g.geometries) {
      const { id, x } = f.properties;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(f);
      if (x) this.rawLand.set(x, { topo: world, parts: [f] });
    }
    for (const [id, parts] of byId) this.rawLand.set(id, { topo: world, parts });
    for (const f of us.objects.states.geometries) this.rawLand.set('US-' + f.properties.id, { topo: us, parts: [f] });
    this.landFC = { type: 'FeatureCollection', features: [...byId].map(([id, parts]) => ({ type: 'Feature', properties: { id }, geometry: parts.length > 1 ? merge(world, parts) : feature(world, parts[0]).geometry })) };
    this.usFC = { type: 'FeatureCollection', features: us.objects.states.geometries.map((f) => ({ type: 'Feature', properties: { id: 'US-' + f.properties.id }, geometry: feature(us, f).geometry })) };
    const lines = (t, o, fn) => ({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: cleanLines(mesh(t, o, fn).coordinates) } });
    this.borderF = lines(world, g, (a, b) => a !== b && a.properties.id !== b.properties.id);
    this.coastF = lines(world, g, (a, b) => a === b);
    this.usBorderF = lines(us, us.objects.states, (a, b) => a !== b);
  }

  shape(key) {
    if (!this.shapes.has(key)) {
      const r = this.rawLand.get(key);
      const set = new Set(r.parts);
      const geometry = r.parts.length > 1 ? merge(r.topo, r.parts) : feature(r.topo, r.parts[0]).geometry;
      const obj = { type: 'GeometryCollection', geometries: r.parts };
      const outline = cleanLines(mesh(r.topo, obj, (a, b) => a === b || !(set.has(a) && set.has(b))).coordinates);
      this.shapes.set(key, { polygon: { type: 'Feature', properties: {}, geometry }, outline: { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: outline } } });
    }
    return this.shapes.get(key);
  }

  key(e) { return this.deck === 'us' ? 'US-' + e.id : e.id; }

  // ---------- style ----------
  #style() {
    const fc = (f) => ({ type: 'FeatureCollection', features: Array.isArray(f) ? f : [f] });
    const geo = (data, o = {}) => ({ type: 'geojson', data, maxzoom: 12, tolerance: 0.45, buffer: 16, ...o });
    return {
      version: 8,
      projection: { type: 'globe' },
      sources: {
        land: geo(blob(this.landFC), { promoteId: 'id' }), states: geo(blob(this.usFC), { promoteId: 'id' }), lakes: geo(blob(this.data.lakes)),
        borders: geo(blob(fc(this.borderF))), coast: geo(blob(fc(this.coastF))), stateLines: geo(blob(fc(this.usBorderF))),
        dots: geo(EMPTY, { promoteId: 'id' }), halo: geo(EMPTY), target: geo(EMPTY, { tolerance: 0.3 }), guess: geo(EMPTY, { tolerance: 0.3 }),
        spots: geo(EMPTY), star: geo(EMPTY), labels: geo(EMPTY),
      },
      layers: this.#layers(),
    };
  }

  #layers() {
    const width = (a, b, c) => ['interpolate', ['exponential', 1.4], ['zoom'], 1, a, 5, b, 11, c];
    return [
        { id: 'sea', type: 'background', paint: { 'background-color': css('--sea') } },
        { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': ['to-color', ['coalesce', ['feature-state', 'c'], css('--land')]], 'fill-antialias': false } },
        { id: 'states', type: 'fill', source: 'states', layout: { visibility: 'none' }, paint: { 'fill-color': ['to-color', ['coalesce', ['feature-state', 'c'], css('--land')]], 'fill-antialias': false } },
        { id: 'guess', type: 'fill', source: 'guess', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': css('--wrong') } },
        { id: 'target', type: 'fill', source: 'target', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': css('--target') } },
        { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': css('--sea') } },
        { id: 'coast', type: 'line', source: 'coast', layout: { 'line-join': 'round' }, paint: { 'line-color': css('--coast'), 'line-width': width(0.4, 0.8, 1.4) } },
        { id: 'borders', type: 'line', source: 'borders', layout: { 'line-join': 'round' }, paint: { 'line-color': css('--border'), 'line-width': width(0.6, 1.2, 2.2) } },
        { id: 'stateLines', type: 'line', source: 'stateLines', layout: { visibility: 'none', 'line-join': 'round' }, paint: { 'line-color': css('--border'), 'line-width': width(0.6, 1.2, 2.2) } },
        { id: 'guessLine', type: 'line', source: 'guess', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': css('--outline'), 'line-width': 1.4 } },
        { id: 'targetLine', type: 'line', source: 'target', layout: { 'line-join': 'round' }, filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': css('--outline'), 'line-width': width(1, 1.8, 2.4) } },
        { id: 'halo', type: 'line', source: 'halo', paint: { 'line-color': css('--ring'), 'line-width': 2, 'line-dasharray': [2.5, 2] } },
        { id: 'dots', type: 'circle', source: 'dots', filter: ['<', ['zoom'], ['get', 'until']], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 1.8, 5, 4], 'circle-color': ['to-color', ['coalesce', ['feature-state', 'c'], css('--land')]], 'circle-stroke-color': css('--dot'), 'circle-stroke-width': 1 } },
        { id: 'spots', type: 'circle', source: 'spots', filter: ['<', ['zoom'], ['get', 'until']], paint: { 'circle-radius': 5, 'circle-color': ['get', 'color'], 'circle-stroke-color': css('--outline'), 'circle-stroke-width': 1.5 } },
        { id: 'ring', type: 'circle', source: 'spots', filter: ['<', ['zoom'], ['get', 'ringUntil']], paint: { 'circle-radius': 17, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 3 } },
        { id: 'star', type: 'symbol', source: 'star', layout: { 'text-field': '★', 'text-font': ['Map Label'], 'text-size': 20, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': css('--star'), 'text-halo-color': css('--label-halo'), 'text-halo-width': 1.6 } },
        ...[false, true].map((tiny) => ({ id: tiny ? 'labelsTiny' : 'labels', type: 'symbol', source: 'labels', filter: ['==', ['get', 'tiny'], tiny], layout: {
          'text-field': ['get', 't'], 'text-font': ['Map Label'], 'text-size': ['interpolate', ['linear'], ['zoom'], 1, ['case', ['get', 'main'], 15, 11], 6, ['case', ['get', 'main'], 19, 14]],
          'text-max-width': 8, 'symbol-sort-key': ['get', 'rank'], 'text-padding': 3,
          // tiny places: the name goes beside the spot, never on top of it
          'text-variable-anchor': tiny ? ['top', 'bottom', 'left', 'right'] : ['center', 'top', 'bottom'], 'text-radial-offset': tiny ? ['case', ['get', 'main'], 1.3, 0.6] : 0.3,
        }, paint: { 'text-color': ['case', ['==', ['get', 'kind'], 'target'], css('--label-target'), ['==', ['get', 'kind'], 'guess'], css('--label-guess'), css('--label')], 'text-halo-color': css('--label-halo'), 'text-halo-width': 1.8, 'text-opacity': ['case', ['==', ['get', 'kind'], 'warm'], 0, 1] } })),
    ];
  }

  retheme() {
    for (const l of this.#layers()) for (const [k, v] of Object.entries(l.paint || {})) this.map.setPaintProperty(l.id, k, v);
    this.#drawLocator();
  }

  setPadding(p) { this.pad = { ...this.pad, ...p }; }

  // ---------- content ----------
  setDeck(deck, entries) {
    this.deck = deck;
    this.entries = new Map(entries.map((e) => [e.id, e]));
    for (const id of ['states', 'stateLines']) this.map.setLayoutProperty(id, 'visibility', deck === 'us' ? 'visible' : 'none');
    this.clear();
    this.tint(new Map());
  }

  /** Tiny places get a dot until their real shape is big enough to see. */
  setPool(list) {
    const src = this.map.getSource('dots');
    src.setData({ type: 'FeatureCollection', features: list.filter((e) => e.km2 < 6000).map((e) => pt(e.at, { id: this.key(e), until: zoomFor(9, Math.sqrt(e.km2), e.at[1]) })).filter((f) => f.properties.until > 1) });
  }

  /** colours: Map id -> css colour. Anything absent keeps the base land colour. */
  tint(colours) {
    const src = this.deck === 'us' ? 'states' : 'land';
    for (const s of ['land', 'states', 'dots']) this.map.removeFeatureState({ source: s });
    if (this.deck === 'us') for (const f of this.landFC.features) if (f.properties.id !== 'USA') this.map.setFeatureState({ source: 'land', id: f.properties.id }, { c: css('--land-off') });
    for (const [id, c] of colours) {
      const key = this.deck === 'us' ? 'US-' + id : id;
      this.map.setFeatureState({ source: src, id: key }, { c });
      this.map.setFeatureState({ source: 'dots', id: key }, { c });
    }
  }
  tintOne(id, c) {
    const key = this.deck === 'us' ? 'US-' + id : id;
    this.map.setFeatureState({ source: this.deck === 'us' ? 'states' : 'land', id: key }, { c });
    this.map.setFeatureState({ source: 'dots', id: key }, { c });
  }

  clear() {
    for (const s of ['target', 'guess', 'halo', 'spots', 'star', 'labels']) this.map.getSource(s).setData(EMPTY);
    this.marked = null;
  }

  #spot(e, color) {
    const km = Math.max(Math.sqrt(e.km2), 0.3);
    const wide = Math.max((e.box[2] - e.box[0]) * Math.cos(e.at[1] * Math.PI / 180), e.box[3] - e.box[1]) * 111;
    return pt(e.at, { color, until: zoomFor(10, km, e.at[1]), ringUntil: zoomFor(24, Math.max(wide, km), e.at[1]) });
  }

  /** Highlight the asked entry, and optionally the territory the player named instead. */
  show(e, { guess = null, star = false, labels = [], pulse = false } = {}) {
    const t = this.shape(this.key(e));
    this.map.getSource('target').setData({ type: 'FeatureCollection', features: [t.polygon, t.outline] });
    // Islets smaller than a pixel would vanish under a dark outline: give tiny places a bright one.
    this.map.setPaintProperty('targetLine', 'line-color', css(e.km2 < 6000 && !e.nb.length ? '--ring' : '--outline'));
    const g = guess && this.shape(this.key(guess));
    this.map.getSource('guess').setData(g ? { type: 'FeatureCollection', features: [g.polygon, g.outline] } : EMPTY);
    this.map.getSource('spots').setData({ type: 'FeatureCollection', features: [...(guess ? [this.#spot(guess, css('--wrong'))] : []), this.#spot(e, css('--ring'))] });
    const halo = this.deck === 'world' && this.data.halos[e.id];
    this.map.getSource('halo').setData(halo ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: halo } } : EMPTY);
    this.map.getSource('star').setData(star && e.cap ? pt(e.cap) : EMPTY);
    this.setLabels(labels);
    this.marked = e;
    this.#drawLocator();
    if (pulse && !reduced()) this.#pulse();
  }

  /** labels: [{e, text, kind, rank, at}]; at overrides the position (capitals) */
  setLabels(labels) {
    this.map.getSource('labels').setData({ type: 'FeatureCollection', features: labels.map(({ e, text, kind = 'near', rank = 5, at = null }) => pt(at || e.at, { t: text, kind, rank, main: kind !== 'near', tiny: !!at || e.km2 < 6000 })) });
  }

  /** Draws every letter once, invisibly, so the first real labels appear at once. */
  warmLabels(entries) {
    const chars = [...new Set(entries.flatMap((e) => [...e.name, ...(e.capital || '')]))].filter((c) => c.trim());
    const c = this.map.getCenter(), rows = [];
    while (chars.length) rows.push(chars.splice(0, 8).join(''));
    this.map.getSource('labels').setData({ type: 'FeatureCollection', features: [true, false].map((tiny) => pt([c.lng, c.lat], { t: rows.join(' ') + ' ★', kind: 'warm', rank: 0, main: true, tiny })) });
  }

  #pulse() {
    cancelAnimationFrame(this.raf);
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 1100);
      this.map.setPaintProperty('ring', 'circle-radius', 17 + 26 * (1 - k) ** 2);
      if (k < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  // ---------- camera ----------
  #room() {
    const c = this.map.getContainer();
    return [Math.max(160, c.clientWidth - this.pad.left - this.pad.right), Math.max(160, c.clientHeight - this.pad.top - this.pad.bottom)];
  }

  #fit(b, fill = 0.8) {
    const [w, h] = this.#room();
    const lat = (b[1] + b[3]) / 2, cos = Math.cos(lat * Math.PI / 180);
    const dx = Math.max((b[2] - b[0]) * cos, 0.0005) * 111.32, dy = Math.max(b[3] - b[1], 0.0005) * 111.32;
    return Math.min(zoomFor(w * fill, dx, lat), zoomFor(h * fill, dy, lat));
  }

  /** Context view: the territory plus enough surroundings to anchor it in memory. */
  frame(e) {
    const lat = e.at[1], fit = this.#fit(e.box), [w, h] = this.#room();
    let z = Math.min(fit - 0.8, 5.2);
    z = Math.max(z, Math.min(zoomFor(56, e.near, lat), fit - 0.5, 9)); // pull tiny neighbours apart
    if (e.km2 < 30000 && !e.nb.length) z = Math.min(z, Math.max(2.4, zoomFor(Math.min(w, h) * 0.42, e.near, lat))); // lone island: keep something recognisable in view
    return { center: [wrap((e.box[0] + e.box[2]) / 2), Math.max(-75, Math.min(75, (e.box[1] + e.box[3]) / 2))], zoom: Math.max(1.3, z) };
  }

  go(cam, instant = false) {
    const o = { ...cam, padding: this.pad, bearing: 0, pitch: 0 };
    if (instant || reduced()) this.map.jumpTo(o); else this.map.flyTo({ ...o, speed: 1.5, curve: 1.3, maxDuration: 1900, essential: true });
  }
  context(e, instant) { this.go(this.frame(e), instant); }
  closeUp(e) {
    const b = e.full && e.km2 < 6000 ? e.full : e.box;
    this.go({ center: [wrap((b[0] + b[2]) / 2), (b[1] + b[3]) / 2], zoom: Math.min(12, this.#fit(b, 0.75)) });
  }
  both(a, b) {
    let x = b.at[0]; if (x - a.at[0] > 180) x -= 360; if (x - a.at[0] < -180) x += 360;
    const box = [Math.min(a.at[0], x), Math.min(a.at[1], b.at[1]), Math.max(a.at[0], x), Math.max(a.at[1], b.at[1])];
    const deg = Math.hypot((box[2] - box[0]) * Math.cos(a.at[1] * Math.PI / 180), box[3] - box[1]);
    if (deg > 45) return this.context(a); // too far apart to compare in one view
    this.go({ center: [wrap((box[0] + box[2]) / 2), (box[1] + box[3]) / 2], zoom: Math.max(1.3, Math.min(this.#fit(box, 0.55), this.frame(a).zoom, this.frame(b).zoom + 1)) });
  }
  /** Whole globe (or the contiguous US), turned towards the given entries. */
  overview(instant, focus = null) {
    if (this.deck === 'us') return this.go({ center: [-97, 39], zoom: Math.min(4, this.#fit([-125, 24, -66, 50], 0.95)) }, instant);
    let center = [15, 22];
    if (focus?.length) {
      const v = focus.reduce((s, e) => { const [a, b] = e.at.map((d) => d * Math.PI / 180); return [s[0] + Math.cos(b) * Math.cos(a), s[1] + Math.cos(b) * Math.sin(a), s[2] + Math.sin(b)]; }, [0, 0, 0]);
      const len = Math.hypot(...v);
      if (len / focus.length > 0.55) center = [Math.atan2(v[1], v[0]) * 180 / Math.PI, Math.max(-40, Math.min(45, Math.asin(v[2] / len) * 180 / Math.PI))];
    }
    // the globe's size on screen depends on the latitude it is centred on
    this.go({ center, zoom: Math.max(0.5, Math.log2(Math.min(...this.#room()) * 0.86 * Math.PI * Math.cos(center[1] * Math.PI / 180) / 512)) }, instant);
  }

  zoomBy(d) { this.map.easeTo({ zoom: this.map.getZoom() + d, duration: reduced() ? 0 : 200 }); }
  resize() { this.map.resize(); }

  // ---------- picking ----------
  pick(point) {
    const box = [[point.x - 7, point.y - 7], [point.x + 7, point.y + 7]];
    const src = this.deck === 'us' ? 'states' : 'land';
    const f = this.map.queryRenderedFeatures(box, { layers: ['dots'] })[0] || this.map.queryRenderedFeatures(point, { layers: [src] })[0];
    if (!f) return null;
    const id = String(f.properties.id).replace(/^US-/, '');
    return this.entries.get(id) || null;
  }
  #click(e) { if (this.onPick) this.onPick(this.pick(e.point)); }

  // ---------- locator: a little globe that appears when zoomed in ----------
  setLocator(canvas) { this.loc = canvas; this.#drawLocator(); }
  #drawLocator() {
    const cv = this.loc;
    if (!cv) return;
    const on = this.locatorOn && this.map.getZoom() > 3.4;
    cv.classList.toggle('on', on);
    if (!on) return;
    const dpr = Math.min(2, devicePixelRatio || 1), S = cv.clientWidth || 112;
    if (cv.width !== S * dpr) cv.width = cv.height = S * dpr;
    const g = cv.getContext('2d');
    const c = this.map.getCenter(), R = S / 2 - 3;
    const proj = geoOrthographic().scale(R).translate([S / 2, S / 2]).rotate([-c.lng, -c.lat * 0.6]); // tilt less than the main view, so the equator stays readable
    const path = geoPath(proj, g);
    const fill = (o, color) => { g.beginPath(); path(o); g.fillStyle = color; g.fill(); };
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, S, S);
    fill({ type: 'Sphere' }, css('--sea'));
    fill(this.data.land110, css('--land-loc'));
    g.beginPath(); path({ type: 'Sphere' }); g.strokeStyle = css('--coast'); g.lineWidth = 1.5; g.stroke();
    const [x, y] = proj([c.lng, c.lat]);
    g.beginPath(); g.arc(x, y, 5, 0, 7); g.lineWidth = 2.5; g.strokeStyle = css('--ring'); g.stroke();
  }
}
