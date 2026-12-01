// Roads to the nearest hospital: map wiring.
import * as maplibregl from '../vendor/maplibre-gl/maplibre-gl.mjs';
import { loadCore, prepare, layoutTimeMap, ARRANGEMENTS, pxPerKmAt, reachedAt, routeFrom, catchmentOf, routeLengthKm, prepareJourneys, drawnCoords, travellerAt, passedAt, arc, toKm, fromKm } from './data.js?v=20261201k';
import { PASSED, PEOPLE_REF, widthExpr, colorExpr, colorAt, fmt, pct, mins, minRange } from './scales.js?v=20261201k';
import { el, greekSpan, showTip, hideTip, tipShown, nameNode, makeSpark, renderSwatches, renderWidthLegend, makeAreas, wireDialog, renderSources, renderTables, wireCsv } from './ui.js?v=20261201k';
import { createMorph } from './morph.js?v=20261201k';

const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
// phone layout: narrow screens, and any short screen (a phone held sideways)
const phone = window.matchMedia('(max-width: 720px), (max-height: 500px)');
const noHover = window.matchMedia('(hover: none)');
const portrait = window.matchMedia('(orientation: portrait)');

const INK = '#2b2420', LAND = '#f6f1e8', PAGE = '#ebe5d9', PAPER = '#fbf8f2', ISO_INK = '#8a7f73';
const REGION_BOUNDS = [[20.775, 39.83], [22.195, 40.943]];
const PLAY_SECONDS = 20;   // one constant speed from start to finish

const LAKES = [
  { text: 'Prespa lakes', at: [21.0, 40.925] },
  { text: 'Lake Kastoria', at: [21.296, 40.556], anchor: 'bottom' },
  { text: 'Lake Vegoritida', at: [21.86, 40.79] },
];
const LAKES_ALONG = [{ match: 'Polyfytos', text: 'Lake Polyfytos' }];
// quiet names of the four regional units: a few spots in open country inside each unit, the
// first one clear of everything else is used
const UNIT_LABELS = [
  { unit: 'Kozani', at: [[21.98, 40.45], [22.04, 40.17], [21.62, 40.33], [21.9, 40.6]] },
  { unit: 'Kastoria', at: [[21.2, 40.62], [21.1, 40.44], [21.36, 40.69], [21.0, 40.55]] },
  { unit: 'Florina', at: [[21.62, 40.85], [21.75, 40.68], [21.38, 40.84], [21.55, 40.72]] },
  { unit: 'Grevena', at: [[21.3, 39.93], [21.55, 39.96], [21.15, 40.08], [21.45, 40.15], [21.05, 40.04]] },
];
// the Grevena note: spots in the empty paper round the region; `place` says which corner or
// side of the note sits on the spot, `w` its width in px
const CALLOUT_SPOTS = [
  { at: [20.97, 39.94], place: 'tr', w: 190 },
  { at: [20.97, 39.97], place: 'tr', w: 150 },
  { at: [20.93, 39.88], place: 'tr', w: 250 },
  { at: [20.79, 40.12], place: 'r', w: 200 },
  { at: [20.76, 40.3], place: 'r', w: 230 },
  { at: [20.74, 40.47], place: 'r', w: 300 },
  { at: [20.74, 40.5], place: 'br', w: 300 },
  { at: [21.25, 39.84], place: 'tr', w: 300 },
  { at: [21.95, 39.88], place: 'tl', w: 200 },
  { at: [22.17, 40.08], place: 'tl', w: 180 },
  { at: [22.2, 40.55], place: 'tl', w: 170 },
];
const PLACE_SHIFT = { tl: '0,0', tr: '-100%,0', bl: '0,-100%', br: '-100%,-100%', l: '0,-50%', r: '-100%,-50%' };
// census "places" that are institutions, not villages: kept in the data and table, not named on the map
const NOT_A_VILLAGE = /^(Ιερά )?Μονή|Νοσοκομείο|Ξενοδοχείο|^Ζ\.Ε\.Π\./;

const state = {
  T: 102, max: 102, space: 'geo', playing: false, raf: 0, timer: 0, ready: false,
  sel: null, hoverFid: null, hoverSid: null, morphing: false, pendingSpace: null,
  untouched: true,        // the full network as loaded: the bars show 30 minutes until the visitor moves time
  returnView: null,       // the view to go back to when a found village is closed
  flyBack: null,          // the view the map is easing back to, while it does
  framed: true,           // the view is the standard framing of the region or the time map
  selOpener: null,        // what opened the selection, for focus when its card is closed
  ppk: 3,                 // screen pixels per km of the time map, at its fitted zoom
};
let map, D, spark, areasUI;
const empty = { type: 'FeatureCollection', features: [] };
const movers = [];        // DOM markers that move between the map and the time map
let timeMarkers = [];     // ring labels and dial captions (rebuilt when the dial layout changes)
let selLabel = null;      // the name of the selected village on the map

// ---------- panel rectangles, read once per layout change ----------
let panelCache = null;
const invalidatePanels = () => { panelCache = null; };
function panelRects() {
  if (!panelCache) {
    panelCache = ['titleblock', 'key', 'areas', 'timestrip', 'selection', 'find-pop']
      .map((id) => $(id)).concat([document.querySelector('.tools'), document.querySelector('.chips'), document.querySelector('.maplibregl-ctrl-top-right'), $('credit')])
      .filter((e) => e && e.getClientRects().length)
      .map((e) => e.getBoundingClientRect());
  }
  return panelCache;
}
const overlaps = (a, b, m = 0) => a.left < b.right + m && a.right > b.left - m && a.top < b.bottom + m && a.bottom > b.top - m;
const offScreen = (r) => r.left < 2 || r.top < 2 || r.right > window.innerWidth - 2 || r.bottom > window.innerHeight - 2;

// ---------- GeoJSON builders ----------
function flowsFC(space) {
  return {
    type: 'FeatureCollection',
    features: D.order.map((fid) => {
      const f = D.F[fid];
      return { type: 'Feature', id: fid, properties: { fid, people: f.people, t0: f.t0, t1: f.t1 },
        geometry: { type: 'LineString', coordinates: space === 'time' ? f.ts : f.coords } };
    }),
  };
}
// Roads part-way driven at time T: one front per drive ahead of the others.
function partialFC() {
  const T = state.T, feats = [];
  if (T < state.max) {
    for (const fid of D.order) {
      const f = D.F[fid];
      if (T <= f.startAt || T >= f.fullAt) continue;
      const c = drawnCoords(f, T, state.space);
      if (!c || c.length < 2) continue;
      feats.push({ type: 'Feature', id: fid, properties: { fid, people: Math.max(1, passedAt(f, T)), t0: f.t0, t1: f.t1 }, geometry: { type: 'LineString', coordinates: c } });
    }
  }
  return { type: 'FeatureCollection', features: feats };
}
// One dot per inhabited village, still on its way at time T.
function travellersFC() {
  const T = state.T, feats = [];
  if (T < state.max) {
    const selSid = state.sel?.type === 'settlement' ? state.sel.sid : -1;
    const dimOthers = !!state.sel;
    for (const s of D.travellers) {
      const p = travellerAt(D.F, s, T, state.space);
      if (!p) continue;
      const sel = s.sid === selSid ? 1 : 0;
      feats.push({ type: 'Feature', properties: { sid: s.sid, sel, dim: dimOthers && !sel ? 1 : 0 }, geometry: { type: 'Point', coordinates: p } });
    }
  }
  return { type: 'FeatureCollection', features: feats };
}
function settFC(space) {
  return {
    type: 'FeatureCollection',
    features: D.S.filter((s) => s.population > 0).map((s) => ({
      type: 'Feature', id: s.sid, properties: { sid: s.sid, minutes: s.minutes },
      geometry: { type: 'Point', coordinates: space === 'time' ? s.ts : s.geo },
    })),
  };
}
// Rings of the time map: 30 and 60 minutes on every dial, and a short dotted arc at the
// dial's longest drive, centred on the farthest village.
function ringsFC() {
  const feats = [];
  for (const d of D.dials.values()) {
    for (const m of d.rings) feats.push({ type: 'Feature', properties: { m, kind: 'ring' }, geometry: { type: 'LineString', coordinates: arc(d, m * D.kmPerMin) } });
    if (d.rimMin) feats.push({ type: 'Feature', properties: { m: d.rimMin, kind: 'rim' }, geometry: { type: 'LineString', coordinates: arc(d, d.rimMin * D.kmPerMin, d.rimAngle - 0.32, d.rimAngle + 0.32) } });
  }
  return { type: 'FeatureCollection', features: feats };
}
const leaderFC = (a, b) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [a, b] } });

// A road is drawn unless its feature-state says otherwise (so the full network needs no state).
const DRAWN = ['!=', ['feature-state', 'drawn'], false];
// ---------- style ----------
function buildStyle(raw) {
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' };
  const flowPaint = { 'line-color': colorExpr(), 'line-width': widthExpr(0, PASSED), 'line-opacity': ['case', DRAWN, 1, 0] };
  const partPaint = { 'line-color': colorExpr(), 'line-width': widthExpr(), 'line-opacity': 1 };
  const fade = { duration: reduceMotion.matches ? 0 : 500 };
  return {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      region: { type: 'geojson', data: raw.region },
      units: { type: 'geojson', data: raw.units },
      lakes: { type: 'geojson', data: raw.lakes },
      leader: { type: 'geojson', data: empty },
      rings: { type: 'geojson', data: ringsFC() },
      flows: { type: 'geojson', data: flowsFC('geo') },
      part: { type: 'geojson', data: empty },
      trav: { type: 'geojson', data: empty },
      sett: { type: 'geojson', data: settFC('geo') },
      selpt: { type: 'geojson', data: empty },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': PAGE } },
      { id: 'region-fill', type: 'fill', source: 'region', paint: { 'fill-color': LAND, 'fill-opacity': 1, 'fill-opacity-transition': fade } },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#dde4e3', 'fill-opacity': 1, 'fill-opacity-transition': fade } },
      { id: 'lakes-line', type: 'line', source: 'lakes', paint: { 'line-color': '#b8c4c4', 'line-width': 0.6, 'line-opacity': 1, 'line-opacity-transition': fade } },
      { id: 'units-line', type: 'line', source: 'units', paint: { 'line-color': '#cfc5b4', 'line-width': 1, 'line-opacity': 1, 'line-opacity-transition': fade } },
      { id: 'region-line', type: 'line', source: 'region', paint: { 'line-color': '#9c9284', 'line-width': 1, 'line-opacity': 1, 'line-opacity-transition': fade } },
      { id: 'leader', type: 'line', source: 'leader', paint: { 'line-color': '#6f6458', 'line-width': 0.8, 'line-opacity': 1, 'line-opacity-transition': fade } },
      { id: 'rings-15', type: 'line', source: 'rings', filter: ['all', ['==', ['get', 'kind'], 'ring'], ['==', ['get', 'm'], 15]], paint: {
        'line-color': ISO_INK, 'line-width': 0.9, 'line-opacity': 0, 'line-opacity-transition': fade } },
      { id: 'rings-30', type: 'line', source: 'rings', filter: ['all', ['==', ['get', 'kind'], 'ring'], ['==', ['get', 'm'], 30]], paint: {
        'line-color': ISO_INK, 'line-width': 1, 'line-opacity': 0, 'line-opacity-transition': fade } },
      { id: 'rings-60', type: 'line', source: 'rings', filter: ['all', ['==', ['get', 'kind'], 'ring'], ['==', ['get', 'm'], 60]], paint: {
        'line-color': ISO_INK, 'line-width': 1, 'line-dasharray': [3, 2.5], 'line-opacity': 0, 'line-opacity-transition': fade } },
      { id: 'rims', type: 'line', source: 'rings', filter: ['==', ['get', 'kind'], 'rim'], layout: { 'line-cap': 'round' }, paint: {
        'line-color': ISO_INK, 'line-width': 1.2, 'line-dasharray': [0.1, 2.6], 'line-opacity': 0, 'line-opacity-transition': fade } },
      // ink casing under the hovered road
      { id: 'flows-hover', type: 'line', source: 'flows', layout: lineLayout, paint: {
        'line-color': INK, 'line-width': widthExpr(2.4, PASSED),
        'line-opacity': ['case', ['all', ['boolean', ['feature-state', 'hover'], false], DRAWN], 1, 0],
      } },
      { id: 'flows', type: 'line', source: 'flows', layout: lineLayout, paint: flowPaint },
      { id: 'flows-part', type: 'line', source: 'part', layout: lineLayout, paint: partPaint },
      { id: 'hl-ghost', type: 'line', source: 'flows', layout: { visibility: 'none' }, paint: { 'line-color': '#6f6458', 'line-width': 1.2, 'line-dasharray': [2, 2], 'line-opacity': ['case', DRAWN, 0, 1] } },
      { id: 'hl-case', type: 'line', source: 'flows', layout: { ...lineLayout, visibility: 'none' }, paint: { 'line-color': PAPER, 'line-width': widthExpr(2, PASSED), 'line-opacity': ['case', DRAWN, 1, 0] } },
      { id: 'hl', type: 'line', source: 'flows', layout: { ...lineLayout, visibility: 'none' }, paint: flowPaint },
      { id: 'sett-dots', type: 'circle', source: 'sett', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], ...[[7, 0.9], [8.3, 1.15], [10, 2], [13, 3.5]].flatMap(([z, r]) => [z, ['+', r, ['case', ['boolean', ['feature-state', 'hover'], false], 2, 0]]])],
        'circle-color': INK, 'circle-opacity': 0.9,
        'circle-stroke-color': LAND, 'circle-stroke-width': 0.6, 'circle-stroke-opacity': 0.9,
      } },
      // drivers: one uniform dot per village still on the road, ink with a paper ring
      { id: 'trav-dots', type: 'circle', source: 'trav', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], ...[[6, 2.2], [8, 2.9], [10, 3.7], [13, 5]].flatMap(([z, r]) => [z, ['case', ['==', ['get', 'sel'], 1], r * 1.9, r]])],
        'circle-color': INK, 'circle-stroke-color': PAPER, 'circle-stroke-width': ['case', ['==', ['get', 'sel'], 1], 2, 1],
        'circle-opacity': ['case', ['==', ['get', 'dim'], 1], 0.3, 0.95], 'circle-stroke-opacity': ['case', ['==', ['get', 'dim'], 1], 0.3, 1],
      } },
      { id: 'sel-ring', type: 'circle', source: 'selpt', paint: { 'circle-radius': 6.5, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': INK, 'circle-stroke-width': 1.6, 'circle-stroke-opacity': 1 } },
      // invisible, generous hit targets (roads not yet driven are skipped in pick())
      { id: 'flows-hit', type: 'line', source: 'flows', layout: lineLayout, paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': widthExpr(12) } },
      { id: 'sett-hit', type: 'circle', source: 'sett', paint: { 'circle-radius': 10, 'circle-opacity': 0, 'circle-color': '#000' } },
    ],
  };
}

// ---------- time ----------
// One rounding everywhere: whole minutes, rounded down, for the counter and the bars alike.
function counterParts(T) {
  if (T >= state.max && state.untouched) {
    return [['Every drive is drawn. Press ', ['Play'], ' to watch, or drag the slider to choose a time.'], 'Every drive is drawn. Press Play to watch, or drag the slider to choose a time.'];
  }
  const k = Math.floor(T);
  const n = reachedAt(D, k), left = D.travellers.filter((s) => s.M > k);
  if (!left.length) {
    const last = Math.round(D.travellers.reduce((m, s) => Math.max(m, s.M), 0));
    return [['After ', [`${last} min`], ', everyone would have arrived: ', [fmt(D.total)], ' people'], `After ${last} minutes of driving, everyone would have arrived: ${fmt(D.total)} people.`];
  }
  if (left.length === 1) {
    const s = left[0];
    return [['After ', [`${k} min`], ', only the ', [`${fmt(s.population)} people of ${s.name_latin}`], ' would still be driving'], `After ${k} ${k === 1 ? 'minute' : 'minutes'}, only the ${fmt(s.population)} people of ${s.name_latin} would still be driving.`];
  }
  const still = D.total - n;
  if (still / D.total < 0.005) {
    return [['After ', [`${k} min`], ', all but ', [fmt(still)], ' people would have arrived'], `After ${k} ${k === 1 ? 'minute' : 'minutes'}, all but ${fmt(still)} people would have arrived at a hospital.`];
  }
  if (n === 0) return [['At the start, nobody has reached a hospital yet'], 'At the start, nobody has reached a hospital yet.'];
  const share = n > 0 && n / D.total < 0.005 ? 'under 1%' : pct(n / D.total);
  const minutesWord = k === 1 ? 'minute' : 'minutes';
  return [['After ', [`${k} min`], ': ', [fmt(n)], ' people (', [share], ') would have reached a hospital'], `After ${k} ${minutesWord} of driving, ${fmt(n)} people, ${share}, would have reached a hospital.`];
}
function renderCounter(T) {
  const [parts, text] = counterParts(T);
  $('counter').replaceChildren(...parts.map((p) => (Array.isArray(p) ? el('b', null, p[0]) : p)));
  return text;
}

let pending = false;
function setT(T, { fromSlider = false } = {}) {
  state.untouched = false;
  state.T = Math.max(0, Math.min(state.max, T));
  if (!fromSlider) $('slider').value = String(Math.round(state.T));
  $('slider').setAttribute('aria-valuetext', counterParts(state.T)[1]);
  if (!pending) { pending = true; requestAnimationFrame(applyT); }
}
function applyT() {
  pending = false;
  if (!state.ready) return;
  const T = state.T;
  updatePassed(T);
  map.getSource('part').setData(partialFC());
  map.getSource('trav').setData(travellersFC());
  renderCounter(T);
  spark.set(T);
  // the bars follow the slider once the visitor has played or moved it, including at the end
  areasUI.set(state.untouched ? 30 : Math.floor(T), state.untouched);
  updatePlayButton();
  if (state.sel?.type === 'settlement') {
    const note = $('sel-body').querySelector('.note');
    if (note) note.hidden = T >= D.S[state.sel.sid].minutes;
  }
}
// Each road swells as drives pass: its width shows the people who have driven it so far, and it
// is shown once someone has driven it end to end (the part-way fronts are drawn separately).
let passedShown = null, drawnShown = null;
function updatePassed(T) {
  if (T >= state.max) {
    if (passedShown) {
      const hov = state.hoverFid;
      map.removeFeatureState({ source: 'flows' });
      if (hov != null) map.setFeatureState({ source: 'flows', id: hov }, { hover: true });
      passedShown = null; drawnShown = null;
    }
    return;
  }
  if (!passedShown) { passedShown = new Float64Array(D.F.length).fill(-1); drawnShown = new Int8Array(D.F.length).fill(-1); }
  for (const f of D.F) {
    const d = T >= f.fullAt ? 1 : 0;
    const n = d ? passedAt(f, T) : passedShown[f.fid];
    if (d !== drawnShown[f.fid] || n !== passedShown[f.fid]) {
      drawnShown[f.fid] = d; passedShown[f.fid] = n;
      map.setFeatureState({ source: 'flows', id: f.fid }, d ? { drawn: true, passed: Math.max(1, n) } : { drawn: false });
    }
  }
}
function announce() { $('counter-live').textContent = counterParts(state.T)[1]; }

function updatePlayButton() {
  const btn = $('play');
  const st = state.playing ? 'pause' : (state.T >= state.max - 0.05 && !state.untouched ? 'replay' : 'play');
  if (btn.dataset.state === st) return;
  btn.dataset.state = st;
  $('play-label').textContent = st === 'pause' ? 'Pause' : st === 'replay' ? 'Replay' : 'Play';
  btn.setAttribute('aria-label', st === 'pause' ? 'Pause' : st === 'replay' ? 'Replay: watch everyone drive to the hospital again' : 'Play: watch everyone drive to the hospital');
}
function stopLoops() {
  cancelAnimationFrame(state.raf); clearTimeout(state.timer);
  state.raf = 0; state.timer = 0;
}
function play() {
  if (!state.ready || state.morphing) return;
  if (state.playing) { pause(); return; }
  stopLoops();
  $('play').classList.remove('pulse');
  if (state.T >= state.max - 0.05) setT(0);   // rewind only from the end
  state.playing = true;
  updatePlayButton();
  if (reduceMotion.matches) {
    const step = () => {
      if (!state.playing) return;
      const next = Math.min(state.max, Math.floor(state.T / 10) * 10 + 10);
      setT(next);
      if (next >= state.max) { pause(); return; }
      state.timer = setTimeout(step, 900);
    };
    state.timer = setTimeout(step, 900);
    return;
  }
  const speed = state.max / PLAY_SECONDS;   // minutes per second, the same all the way
  let last = performance.now();
  const tick = (now) => {
    if (!state.playing) return;
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
    last = now;
    const next = state.T + dt * speed;
    if (next >= state.max) { setT(state.max); pause(); return; }
    setT(next);
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}
function pause() {
  state.playing = false;
  stopLoops();
  updatePlayButton();
  announce();
}

// ---------- selection ----------
function updateHlFilter() {
  if (!state.sel) return;
  const ids = ['in', ['get', 'fid'], ['literal', [...state.sel.fids]]];
  for (const id of ['hl', 'hl-case', 'hl-ghost']) map.setFilter(id, ids);
}
function setDim(on) {
  if (state.morphing) return;   // the end of the morph applies the current selection
  map.setPaintProperty('flows', 'line-opacity', ['case', DRAWN, on ? 0.25 : 1, 0]);
  map.setPaintProperty('flows-part', 'line-opacity', on ? 0.25 : 1);
  map.setPaintProperty('sett-dots', 'circle-opacity', on ? 0.35 : 0.9);
  map.setPaintProperty('sett-dots', 'circle-stroke-opacity', on ? 0.35 : 0.9);
  for (const id of ['hl', 'hl-case', 'hl-ghost']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}
function setSelPoint(s) {
  map.getSource('selpt').setData(s ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: state.space === 'time' ? s.ts : s.geo } } : empty);
  if (selLabel) { selLabel.m.remove(); const i = movers.indexOf(selLabel); if (i >= 0) movers.splice(i, 1); selLabel = null; }
  if (s) {
    const e = el('div', 'lbl lbl-sel', s.name_latin);
    const w = el('div'); w.setAttribute('aria-hidden', 'true'); w.append(e);
    const m = new maplibregl.Marker({ element: w, anchor: 'bottom', offset: [0, -9] }).setLngLat(state.space === 'time' ? s.ts : s.geo).addTo(map);
    m.getElement().classList.add('marker-story');
    selLabel = { m, geo: s.geo, ts: () => s.ts };
    movers.push(selLabel);
  }
}
function refreshTravellers() { if (state.ready) map.getSource('trav').setData(travellersFC()); }
function showCard(nodes) {
  $('sel-body').replaceChildren(...nodes);
  $('selection').hidden = false;
  invalidatePanels();
}
// what had focus when something was selected (inside the card itself does not count)
function noteOpener() {
  const a = document.activeElement;
  state.selOpener = a && a !== document.body && !a.closest('#selection') ? a : null;
}
function selectSettlement(sid, { fly = false } = {}) {
  const s = D.S[sid];
  if (!s || s.startFid < 0) return;
  closePopovers();
  noteOpener();
  const fids = routeFrom(D.F, s.startFid);
  state.sel = { type: 'settlement', sid, fids: new Set(fids) };
  updateHlFilter(); setDim(true); setSelPoint(s); refreshTravellers();
  const km = routeLengthKm(D.F, fids);
  const p1 = el('p');
  p1.append(el('strong', null, `${mins(s.minutes)} minutes' drive`), ` (${Math.round(km)} km) to ${s.hospital} hospital.`);
  const p2 = el('p', null, `${fmt(s.population)} ${s.population === 1 ? 'person' : 'people'} · ${s.municipality_latin} municipality, ${s.unit} regional unit`);
  const note = el('p', 'note', 'Press Play to watch its drive: the dashed part is the route its driver has not yet covered.');
  note.hidden = state.T >= s.minutes;
  showCard([nameNode(s.name_latin, s.name, 's-name'), p1, p2, note]);
  if (fly) {
    // while the map is still easing back from an earlier card, the view to return to is where it is going
    if (!state.returnView) state.returnView = state.flyBack && map.isMoving() ? state.flyBack : { center: map.getCenter(), zoom: map.getZoom(), framed: state.framed };
    frameSelection(reduceMotion.matches ? 0 : 900);
  }
}
// fit the selected drive (or area) into the free part of the screen
function frameSelection(duration) {
  const sel = state.sel;
  if (!sel) return;
  const pts = [...sel.fids].flatMap((fid) => (state.space === 'time' ? D.F[fid].ts : D.F[fid].coords));
  if (!pts.length) return;
  const b = pts.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(pts[0], pts[0]));
  state.framed = false;
  map.fitBounds(b, { padding: fitPadding(phone.matches ? 110 : 48, { label: sel.type === 'settlement' }), maxZoom: 11, duration });
}
function selectLine(fid) {
  const f = D.F[fid];
  noteOpener();
  const set = new Set(catchmentOf(D.F, fid));
  state.sel = { type: 'line', fid, fids: set };
  updateHlFilter(); setDim(true); setSelPoint(null); refreshTravellers();
  const n = D.S.filter((s) => s.population > 0 && s.startFid >= 0 && set.has(s.startFid)).length;
  const ppl = `${fmt(f.people)} ${f.people === 1 ? 'person' : 'people'}`;
  const p1 = el('p');
  const range = minRange(f.t0, f.t1);
  p1.append(el('strong', null, range[0].toUpperCase() + range.slice(1)), ' from the hospital. ');
  if (f.cls === 'access') {
    const s = D.S.find((x) => x.code === f.code);
    p1.append(`It runs from ${s ? s.name_latin : 'the village'} to the nearest road and is counted at walking pace.`);
  } else {
    p1.append(n === 1 ? 'They live in 1 village or town further out.' : `They live in ${n} villages and towns further out.`);
  }
  showCard([el('div', 's-name', `${f.cls === 'access' ? 'This stretch' : 'This road'} is on the way to ${f.hospital} hospital for ${ppl}`), p1]);
}
// "Half of its people are within 2 minutes, and 92% within 30. Longest drive: 81 minutes."
const spreadText = (h) => `Half of its people are within ${h.half} ${h.half === 1 ? 'minute' : 'minutes'}; ${h.w15}% within 15 and ${h.w30}% within 30. Longest drive: ${h.longestDrive} minutes.`;
function selectHospital(label) {
  const h = D.hosp.get(label);
  noteOpener();
  const fids = D.F.filter((f) => f.hospital === label).map((f) => f.fid);
  state.sel = { type: 'hospital', label, fids: new Set(fids) };
  updateHlFilter(); setDim(true); setSelPoint(null); refreshTravellers();
  const p1 = el('p');
  p1.append('Nearest hospital for ', el('strong', null, `${fmt(h.residents)} people`), ` in ${h.inhabited} inhabited villages and towns.`);
  showCard([nameNode(`${label} hospital`, h.name, 's-name'), p1, el('p', null, spreadText(h))]);
}
function clearSelection() {
  if (!state.sel) return;
  state.sel = null;
  setDim(false); setSelPoint(null); refreshTravellers();
  $('selection').hidden = true;
  invalidatePanels();
  if (state.returnView) {
    const rv = state.returnView;
    state.returnView = null;
    state.flyBack = rv;
    state.framed = rv.framed;
    map.easeTo({ center: rv.center, zoom: rv.zoom, duration: reduceMotion.matches ? 0 : 700 });
    map.once('moveend', () => { if (state.flyBack === rv) state.flyBack = null; });
  }
}
// closing the card with its button: focus goes back to what opened the selection, or to the map
function closeCard() {
  const back = state.selOpener;
  state.selOpener = null;
  clearSelection();
  hideTip();
  if (back && document.contains(back) && back.getClientRects().length && !back.disabled) back.focus();
  else map.getCanvas().focus();
}

// ---------- hover ----------
function setHover(kind, id) {
  if (kind === 'flow' && state.hoverFid === id) return;
  if (kind === 'sett' && state.hoverSid === id) return;
  if (state.hoverFid != null) { map.setFeatureState({ source: 'flows', id: state.hoverFid }, { hover: false }); state.hoverFid = null; }
  if (state.hoverSid != null) { map.setFeatureState({ source: 'sett', id: state.hoverSid }, { hover: false }); state.hoverSid = null; }
  if (kind === 'flow') { state.hoverFid = id; map.setFeatureState({ source: 'flows', id }, { hover: true }); }
  if (kind === 'sett') { state.hoverSid = id; map.setFeatureState({ source: 'sett', id }, { hover: true }); }
}
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = Math.max(0, Math.min(1, l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function pick(point) {
  const box = [[point.x - 12, point.y - 12], [point.x + 12, point.y + 12]];
  const ss = map.queryRenderedFeatures(box, { layers: ['sett-hit'] });
  if (ss.length) {
    let best = null, bd = Infinity;
    for (const f of ss) {
      const s = D.S[f.properties.sid];
      const p = map.project(state.space === 'time' ? s.ts : s.geo);
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bd) { bd = d; best = s.sid; }
    }
    if (bd <= 11) return { kind: 'sett', id: best };
  }
  const fs = map.queryRenderedFeatures(box, { layers: ['flows-hit'] });
  let best = null, bd = Infinity;
  const seen = new Set();
  const full = state.T >= state.max;
  for (const f of fs) {
    const fid = f.properties.fid;
    if (seen.has(fid)) continue;
    seen.add(fid);
    const F = D.F[fid];
    if (!full && state.T < F.fullAt) continue;   // not driven yet at this time
    const c = state.space === 'time' ? F.ts : F.coords;
    let d = Infinity, prev = map.project(c[0]);
    for (let i = 1; i < c.length; i++) {
      const cur = map.project(c[i]);
      d = Math.min(d, distToSeg(point.x, point.y, prev.x, prev.y, cur.x, cur.y));
      prev = cur;
    }
    const score = d - Math.min(6, Math.sqrt(F.people / PEOPLE_REF) * 5 * Math.pow(1.6, map.getZoom() - 8));
    if (score < bd) { bd = score; best = fid; }
  }
  return best == null ? null : { kind: 'flow', id: best };
}
const isSelected = (hit) => (hit.kind === 'sett' && state.sel?.type === 'settlement' && state.sel.sid === hit.id)
  || (hit.kind === 'flow' && state.sel?.type === 'line' && state.sel.fid === hit.id);

function tipForFlow(fid) {
  const f = D.F[fid];
  const head = el('div');
  const key = el('span', 't-key'); key.style.background = colorAt((f.t0 + f.t1) / 2);
  const ppl = `${fmt(f.people)} ${f.people === 1 ? 'person' : 'people'}`;
  head.append(key, `${f.cls === 'access' ? 'This stretch' : 'This road'} is on the way to ${f.hospital} hospital for `, el('span', 't-big', ppl), `, ${minRange(f.t0, f.t1)} away.`);
  if (f.cls === 'access') {
    const s = D.S.find((x) => x.code === f.code);
    head.append(` It runs from ${s ? s.name_latin : 'the village'} to the nearest road and is counted at walking pace.`);
  }
  return [head, el('div', 't-hint', 'Click to show where they live.')];
}
function tipForSett(sid) {
  const s = D.S[sid];
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', null, k), el('dd', null, v));
  row('People', fmt(s.population));
  row('Drive', `${mins(s.minutes)} min to ${s.hospital} hospital`);
  row('Municipality', s.municipality_latin);
  row('Regional unit', s.unit);
  return [nameNode(s.name_latin, s.name), dl, el('div', 't-hint', 'Click to see its drive.')];
}
function tipForHospital(h) {
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', null, k), el('dd', null, v));
  row('Nearest hospital for', `${fmt(h.residents)} people (${pct(h.residents / D.total)})`);
  row('Inhabited villages and towns', String(h.inhabited));
  const g = greekSpan(h.name);
  return [nameNode(`${h.label} hospital`, null), g, dl, el('p', 't-spread', spreadText(h)), el('div', 't-hint', 'Click to show the area it serves.')];
}

function wireMapEvents() {
  const canvas = map.getCanvas();
  const onMarker = (ev) => ev?.target?.closest?.('.maplibregl-marker');
  let queued = null;
  map.on('mousemove', (e) => {
    if (state.morphing || onMarker(e.originalEvent)) return;
    queued = e;
    requestAnimationFrame(() => {
      if (!queued) return;
      const ev = queued; queued = null;
      const hit = pick(ev.point);
      if (!hit) { setHover(null); hideTip(); canvas.style.cursor = ''; return; }
      setHover(hit.kind, hit.id);
      canvas.style.cursor = 'pointer';
      // the open card already says everything about the selected item
      if (isSelected(hit)) { hideTip(); return; }
      showTip(hit.kind === 'sett' ? tipForSett(hit.id) : tipForFlow(hit.id), ev.originalEvent.clientX, ev.originalEvent.clientY);
    });
  });
  canvas.addEventListener('mouseleave', () => { queued = null; setHover(null); hideTip(); canvas.style.cursor = ''; });
  // A drag that starts on the map and ends over a panel: MapLibre only hears a release inside the
  // map, so its pan would stay on. The release is passed on to the map.
  let downOnMap = false;
  canvas.addEventListener('mousedown', () => { downOnMap = true; });
  window.addEventListener('mouseup', (ev) => {
    if (!downOnMap) return;
    downOnMap = false;
    if (map.getContainer().contains(ev.target)) return;
    canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: ev.clientX, clientY: ev.clientY, button: ev.button, view: window }));
  }, true);
  map.on('click', (e) => {
    if (state.morphing || onMarker(e.originalEvent)) return;
    closePopovers();
    hideTip();
    const hit = pick(e.point);
    if (!hit) { clearSelection(); setHover(null); return; }
    if (hit.kind === 'sett') selectSettlement(hit.id); else selectLine(hit.id);
    if (noHover.matches) setHover(null);
  });
  map.on('movestart', (e) => {
    if (noHover.matches) hideTip();
    if (e.originalEvent) state.framed = false;   // the visitor moved the map: no longer the standard framing
  });
  map.on('zoomend', () => {
    renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital);
    requestAnimationFrame(declutter);
  });
  map.on('moveend', () => requestAnimationFrame(declutter));
}

// ---------- a lake name that follows the water body ----------
function lakeCentreLine(ring, slices = 9) {
  const P = ring.map(([lon, lat]) => { const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat]); return [m.x, m.y]; });
  const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cy = P.reduce((a, p) => a + p[1], 0) / P.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of P) { sxx += (x - cx) ** 2; sxy += (x - cx) * (y - cy); syy += (y - cy) ** 2; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
  const uv = P.map(([x, y]) => [(x - cx) * ux + (y - cy) * uy, -(x - cx) * uy + (y - cy) * ux]);
  const lo = Math.min(...uv.map((p) => p[0])), hi = Math.max(...uv.map((p) => p[0]));
  const a = lo + (hi - lo) * 0.14, b = hi - (hi - lo) * 0.14, step = (b - a) / slices;
  const pts = [];
  for (let i = 0; i <= slices; i++) {
    const u = a + i * step, vs = [];
    for (let k = 0; k < uv.length; k++) {
      const p = uv[k], q = uv[(k + 1) % uv.length];
      if ((p[0] - u) * (q[0] - u) <= 0 && p[0] !== q[0]) vs.push(p[1] + ((u - p[0]) / (q[0] - p[0])) * (q[1] - p[1]));
    }
    if (vs.length < 2) continue;
    const v = (Math.min(...vs) + Math.max(...vs)) / 2;
    pts.push([cx + u * ux - v * uy, cy + u * uy + v * ux]);
  }
  const sm = pts.map((p, i) => { const q = pts[Math.max(0, i - 1)], r = pts[Math.min(pts.length - 1, i + 1)]; return [(q[0] + 2 * p[0] + r[0]) / 4, (q[1] + 2 * p[1] + r[1]) / 4]; });
  return sm.map(([x, y]) => new maplibregl.MercatorCoordinate(x, y).toLngLat());
}
function lakeNameAlong({ match, text }) {
  const f = D.raw.lakes.features.find((x) => (x.properties.name_en || '').includes(match));
  if (!f) return;
  const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates.reduce((a, p) => (p[0].length > a.length ? p[0] : a), []);
  const line = lakeCentreLine(ring);
  if (line.length < 3) return;
  const mid = line[Math.floor(line.length / 2)];
  const NS = 'http://www.w3.org/2000/svg', id = `lake-path-${match.toLowerCase()}`;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'lake-along'); svg.setAttribute('width', '1'); svg.setAttribute('height', '1');
  const path = document.createElementNS(NS, 'path'); path.setAttribute('id', id); path.setAttribute('fill', 'none');
  const t = document.createElementNS(NS, 'text'); t.setAttribute('dy', '0.32em');
  const tp = document.createElementNS(NS, 'textPath'); tp.setAttribute('href', `#${id}`); tp.setAttribute('startOffset', '50%'); tp.setAttribute('text-anchor', 'middle'); tp.textContent = text;
  t.append(tp); svg.append(path, t);
  marker(wrap(svg, 'geo-only phone-hide'), mid);
  const draw = () => {
    const o = map.project(mid);
    let px = line.map((ll) => { const p = map.project(ll); return [p.x - o.x, p.y - o.y]; });
    if (px[0][0] > px[px.length - 1][0]) px = px.reverse();            // always read left to right
    let d = `M${px[0][0].toFixed(1)},${px[0][1].toFixed(1)}`;
    for (let i = 1; i < px.length - 1; i++) {
      const mx = (px[i][0] + px[i + 1][0]) / 2, my = (px[i][1] + px[i + 1][1]) / 2;
      d += `Q${px[i][0].toFixed(1)},${px[i][1].toFixed(1)} ${mx.toFixed(1)},${my.toFixed(1)}`;
    }
    const e = px[px.length - 1]; d += `L${e[0].toFixed(1)},${e[1].toFixed(1)}`;
    path.setAttribute('d', d);
    svg.style.visibility = Math.hypot(e[0] - px[0][0], e[1] - px[0][1]) < 95 ? 'hidden' : '';
  };
  draw();
  map.on('zoomend', draw);
  map.on('zoom', () => { if (!reduceMotion.matches) draw(); });
}
function marker(elm, at, anchor = 'center', offset = [0, 0], cls = '') {
  const m = new maplibregl.Marker({ element: elm, anchor, offset }).setLngLat(at).addTo(map);
  if (cls) m.getElement().classList.add(cls);
  return m;
}
function wrap(child, cls) { const w = el('div', cls); w.setAttribute('aria-hidden', 'true'); w.append(child); return w; }

// Hospital names go on the side of the symbol with the least road ink: the roads converge on
// the hospital, so the side that matters is the one they do not come from. Chosen once.
function labelSide(h) {
  const [hx, hy] = toKm(h.node);
  const boxes = { e: [1.2, 9, -1.4, 1.4], w: [-9, -1.2, -1.4, 1.4], n: [-4.5, 4.5, 1.2, 3.4], s: [-4.5, 4.5, -3.4, -1.2] };
  const score = { e: 0, w: 0, n: 0, s: 0 };
  for (const f of D.F) {
    if (f.hospital !== h.label) continue;
    const wgt = Math.sqrt(f.people);
    for (let i = 1; i < f.coords.length; i++) {
      const [ax, ay] = toKm(f.coords[i - 1]), [bx, by] = toKm(f.coords[i]);
      const mx = (ax + bx) / 2 - hx, my = (ay + by) / 2 - hy, len = Math.hypot(bx - ax, by - ay);
      for (const [k, [x0, x1, y0, y1]] of Object.entries(boxes)) if (mx >= x0 && mx <= x1 && my >= y0 && my <= y1) score[k] += len * wgt;
    }
  }
  const order = ['e', 'w', 'n', 's'];
  return order.reduce((best, k) => (score[k] < score[best] * 0.85 ? k : best), 'e');
}

const stories = [];   // { b, m, s, below }
function addMarkers() {
  for (const h of [...D.hosp.values()].sort((a, b) => b.residents - a.residents)) {
    const side = labelSide(h);
    const b = el('button', `hosp pos-${side}`);
    b.dataset.side = side;
    b.type = 'button';
    b.setAttribute('aria-label', `${h.label} hospital: nearest hospital for ${fmt(h.residents)} people. ${spreadText(h)} Select to show the area it serves.`);
    const sym = el('span', 'sym'); sym.setAttribute('aria-hidden', 'true');
    const nm = el('span', 'name', h.label); nm.setAttribute('aria-hidden', 'true');
    b.append(sym, nm);
    const show = () => {
      if (state.sel?.type === 'hospital' && state.sel.label === h.label) return;
      const r = sym.getBoundingClientRect(); setHover(null); showTip(tipForHospital(h), r.right + 4, r.bottom + 2);
    };
    b.addEventListener('mouseenter', show);
    b.addEventListener('focus', show);
    b.addEventListener('mouseleave', hideTip);
    b.addEventListener('blur', hideTip);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); closePopovers(); hideTip(); selectHospital(h.label); });
    const hm = marker(b, h.node, 'center', [0, 0], 'marker-hosp');
    movers.push({ m: hm, geo: h.node, ts: () => D.dials.get(h.label).centre });
  }
  for (const l of LAKES) marker(wrap(el('div', 'lbl lbl-lake', l.text), 'geo-only phone-hide'), l.at, l.anchor || 'center');
  for (const l of LAKES_ALONG) lakeNameAlong(l);
  for (const u of UNIT_LABELS) {
    const e = el('div', 'lbl lbl-unit', `${u.unit} unit`);
    unitLabels.push({ u, e, m: marker(wrap(e, 'geo-only phone-hide unit-wrap'), u.at[0]), spot: 0 });
  }

  // two villages that carry the story: the furthest, and the largest place over 30 minutes
  const pop = D.S.filter((s) => s.population > 0);
  const gramos = pop.reduce((a, s) => (s.minutes > a.minutes ? s : a), pop[0]);
  const deskati = pop.filter((s) => s.minutes > 30).reduce((a, s) => (s.population > a.population ? s : a));
  const storyDefs = [
    { s: gramos, keep: true, places: ['s', 's-start', 's-end', 'w', 'n', 'e'], note: `furthest village, ${mins(gramos.minutes)} min` },
    { s: deskati, keep: false, places: ['e', 'w', 'n', 's', 's-start', 's-end'], note: `largest town more than 30 min away: ${fmt(deskati.population)} people, ${mins(deskati.minutes)} min` },
  ];
  for (const st of storyDefs) {
    const s = st.s;
    // the button is the dot; its name and note are placed round it on whichever side is clear
    const b = el('button', `story pos-${st.places[0]}`);
    b.type = 'button';
    b.setAttribute('aria-label', `${s.name_latin}: ${mins(s.minutes)} minutes' drive to ${s.hospital} hospital, ${fmt(s.population)} people. Show its drive.`);
    const t = el('span', 't', s.name_latin);
    t.append(el('span', 'n', st.note), el('span', 'n2', `${mins(s.minutes)} min`));
    const dot = el('span', 'dot');
    b.append(dot, t);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); hideTip(); selectSettlement(s.sid); });
    b.addEventListener('mouseenter', () => { const r = dot.getBoundingClientRect(); showTip(tipForSett(s.sid), r.right, r.bottom); });
    b.addEventListener('mouseleave', hideTip);
    if (st.keep) b.classList.add('keep-note');
    const m = marker(b, s.geo, 'center', [0, 0], 'marker-story');
    if (!st.keep) b.classList.add('phone-hide');
    stories.push({ b, m, s, places: st.places, keep: st.keep });
    movers.push({ m, geo: s.geo, ts: () => s.ts });
  }

  // Grevena note, set in the empty paper round the region, with a thin line to the unit's name
  const g = D.areas.find((a) => a.area === 'Grevena');
  const c = el('div', 'callout');
  c.append(el('b', null, 'Grevena regional unit: '), `about ${Math.round((g.beyond(30) / g.people) * 10)} in 10 people live more than 30 minutes from a hospital.`);
  callout = { c, m: marker(wrap(c, 'geo-only phone-hide callout-wrap'), CALLOUT_SPOTS[0].at, 'top-left'), spot: -1 };
  const c2 = c.cloneNode(true);
  marker(wrap(c2, 'geo-only phone-only-callout'), [21.45, 39.8], 'top', [0, 4]);
  buildTimeMarkers();
  map.on('move', queueTidy);
  map.on('moveend', () => { lastTidy = 0; queueTidy(); });
  queueTidy();
}

// ---------- the time map's labels ----------
// Each dial has its rings' labels and a two-line caption directly under it. The layout keeps room
// for the captions: it is planned at the scale the time map will be shown at, which depends on the
// layout, so plan, fit, and plan again until the scale settles.
let capEls = new Map(), ringEls = [];
function buildTimeMarkers() {
  for (const m of timeMarkers) m.remove();
  timeMarkers = []; capEls = new Map(); ringEls = [];
  for (const [label, d] of D.dials) {
    for (const m of d.rings) {
      const e = el('div', 'lbl lbl-ring', `${m} min`);
      const mk = marker(wrap(e, 'time-only'), d.centre, 'center');
      timeMarkers.push(mk); ringEls.push({ label, m, e, mk });
    }
    const cap = el('div', 'lbl lbl-dial');
    cap.dataset.dial = label;
    const st = el('span', 'stats');
    cap.append(el('b', null, `${label} hospital`), st);
    const mk = marker(wrap(cap, 'time-only'), d.centre, 'top');
    timeMarkers.push(mk); capEls.set(label, { cap, st, mk });
  }
  captionTexts();
}
// the second line: "79,748 people · 76% within 15 min", or on small screens "76% within 15 min"
function captionTexts(short = phone.matches) {
  for (const [l, c] of capEls) {
    const h = D.hosp.get(l);
    c.st.textContent = short ? `${h.w15}% within 15 min` : `${fmt(h.residents)} people · ${h.w15}% within 15 min`;
  }
}
function placeTimeMarkers(ppk) {
  for (const [l, c] of capEls) {
    const d = D.dials.get(l);
    c.mk.setLngLat(fromKm([d.centreKm[0], d.centreKm[1] - d.capDepth]));
  }
  for (const r of ringEls) {
    const d = D.dials.get(r.label), rKm = r.m * D.kmPerMin, rpx = rKm * ppk;
    r.e.textContent = rpx >= 34 ? `${r.m} min` : String(r.m);
    // the 15-minute circle carries a bare "15" at its foot, clear of the 30 and 60 on top
    if (r.m === 15) { r.e.textContent = '15'; r.e.classList.add('lbl-ring-15'); r.e.style.display = rpx >= 12 ? '' : 'none'; r.mk.setLngLat(fromKm([d.centreKm[0], d.centreKm[1] - rKm])); r.e.style.transform = ''; continue; }
    // a 30-minute circle too small to carry its label (with the 60 above it) gets it just outside, on the right
    if (r.m === 30 && d.rings.includes(60) && rpx < 18) {
      r.mk.setLngLat(fromKm([d.centreKm[0] + rKm, d.centreKm[1]]));
      r.e.style.transform = 'translateX(calc(50% + 3px))';
    } else {
      r.mk.setLngLat(fromKm([d.centreKm[0], d.centreKm[1] + rKm]));
      r.e.style.transform = '';
    }
  }
}
const layoutChoice = new Map();   // screen size -> the arrangement and caption length chosen for it
function relayoutTimeMap() {
  const pad = fitPadding(24, { ignoreCard: true });
  const measure = (short) => { captionTexts(short); return new Map([...capEls].map(([l, c]) => [l, { w: c.cap.offsetWidth || 200, h: c.cap.offsetHeight || 34 }])); };
  // plan, fit and plan again until the scale settles
  const settle = (arrangement, cap, ppk, steps = 6) => {
    for (let i = 0; i < steps; i++) {
      layoutTimeMap(D, { arrangement, pxPerKm: ppk, cap, boundsOnly: true });
      const cam = map.cameraForBounds(D.dialBounds, { padding: pad, maxZoom: 11 });
      if (!cam) break;
      const next = pxPerKmAt(cam.zoom), done = Math.abs(next - ppk) / ppk < 0.01;
      ppk = next;
      if (done) break;
    }
    return ppk;
  };
  const key = `${innerWidth}x${innerHeight}|${phone.matches}`;
  let choice = layoutChoice.get(key);
  if (!choice) {
    // the arrangement that lets the dials be drawn largest (a quick estimate for each, the real
    // geography winning near-ties); full captions unless short ones make the dials clearly larger
    const pick = (short) => {
      // each estimate starts from the scale at which the whole region would fill the screen
      const cap = measure(short), z = map.cameraForBounds(REGION_BOUNDS, { padding: pad })?.zoom ?? 8, start = pxPerKmAt(z) * 0.8;
      let best = 0, bestPpk = settle(0, cap, start, 6);
      for (let a = 1; a < ARRANGEMENTS.length; a++) { const v = settle(a, cap, start, 6); if (v > bestPpk * 1.06) { best = a; bestPpk = v; } }
      return { short, best, ppk: bestPpk };
    };
    choice = pick(true);
    if (!phone.matches) { const full = pick(false); if (choice.ppk <= full.ppk * 1.15) choice = full; }
    layoutChoice.set(key, choice);
  }
  const cap = measure(choice.short);
  const ppk = settle(choice.best, cap, choice.ppk);
  state.ppk = ppk; state.arrangement = choice.best; state.shortCaptions = choice.short;
  // planned with slightly bigger captions than needed, so the room is still there after the last fit
  layoutTimeMap(D, { arrangement: choice.best, pxPerKm: ppk * 0.97, cap });
  map.getSource('rings').setData(ringsFC());
  placeTimeMarkers(ppk);
}

// Notes and names must never sit under a panel, off the screen or on each other. Each tries its
// places in order and takes the first clear one; it is hidden only when none is clear. Runs at most
// every 100 ms while the map moves, and once more when it stops.
let tidyQueued = false, leaderShown = null, leaderKey = '', lastTidy = 0, callout = null;
const unitLabels = [];
function queueTidy() {
  if (tidyQueued) return;
  tidyQueued = true;
  const wait = Math.max(0, 100 - (performance.now() - lastTidy));
  setTimeout(() => requestAnimationFrame(tidyLabels), wait);
}
const setPlace = (e, prefix, all, p) => { for (const x of all) e.classList.remove(`${prefix}${x}`); e.classList.add(`${prefix}${p}`); };
function tidyLabels() {
  tidyQueued = false;
  lastTidy = performance.now();
  if (!state.ready) return;
  const panels = panelRects();
  const geo = state.space === 'geo';
  const bad = (r) => !r.width || offScreen(r) || panels.some((p) => overlaps(r, p, 3));
  const taken = [];
  const free = (r, m = 2) => !bad(r) && !taken.some((t) => overlaps(r, t, m));
  // hospital symbols (and, on the time map, the captions and ring labels) are fixed
  for (const e of document.querySelectorAll('#map .hosp .sym')) taken.push(e.getBoundingClientRect());
  if (!geo) for (const e of document.querySelectorAll('.lbl-dial:not(.clash), body.rings-on .lbl-ring:not(.clash)')) taken.push(e.getBoundingClientRect());
  // hospital names: the emptiest side first, then the others
  if (geo) {
    for (const h of document.querySelectorAll('#map .hosp')) {
      const nm = h.querySelector('.name');
      h.classList.remove('nm-hidden');
      const first = h.dataset.side;
      let chosen = null;
      for (const side of [first, ...['e', 'w', 'n', 's'].filter((x) => x !== first)]) {
        setPlace(h, 'pos-', ['e', 'w', 'n', 's'], side);
        const r = nm.getBoundingClientRect();
        if (free(r)) { chosen = side; taken.push(r); break; }
      }
      if (!chosen) { setPlace(h, 'pos-', ['e', 'w', 'n', 's'], first); h.classList.add('nm-hidden'); }
    }
  }
  // village notes
  const PLACES = ['e', 'w', 'n', 's', 's-start', 's-end'];
  for (const st of stories) {
    st.b.classList.remove('tucked');
    if (!st.b.getClientRects().length) continue;
    const t = st.b.querySelector('.t');
    let ok = false;
    for (const p of st.places) {
      setPlace(st.b, 'pos-', PLACES, p);
      const r = t.getBoundingClientRect();
      if (free(r)) { ok = true; taken.push(r); break; }
    }
    if (!ok) {
      // on the map the furthest village keeps its note unless it would sit under a panel
      setPlace(st.b, 'pos-', PLACES, st.places[0]);
      if (!st.keep || !geo || bad(t.getBoundingClientRect())) st.b.classList.add('tucked');
    }
  }
  // the Grevena note: the first clear spot round the region
  let showLeader = false;
  if (callout) {
    callout.c.classList.remove('tucked');
    let found = -1;
    if (geo && !phone.matches) {
      for (let i = 0; i < CALLOUT_SPOTS.length; i++) {
        const sp = CALLOUT_SPOTS[i];
        callout.m.setLngLat(sp.at);
        callout.c.style.width = `${sp.w}px`;
        callout.c.style.transform = `translate(${PLACE_SHIFT[sp.place]})`;
        callout.c.classList.toggle('right', sp.place.includes('r'));
        const r = callout.c.getBoundingClientRect();
        if (free(r, 4)) { found = i; taken.push(r); break; }
      }
    }
    callout.spot = found;
    callout.c.classList.toggle('tucked', found < 0);
    showLeader = found >= 0;
  }
  const phoneCallout = document.querySelector('.phone-only-callout .callout');
  if (phoneCallout) {
    phoneCallout.classList.remove('tucked');
    if (phone.matches && geo) phoneCallout.classList.toggle('tucked', !free(phoneCallout.getBoundingClientRect()));
  }
  // regional unit names give way to everything else
  for (const e of document.querySelectorAll('.lbl-lake, .lake-along')) if (e.getClientRects().length) taken.push(e.getBoundingClientRect());
  for (const ul of unitLabels) {
    ul.e.classList.remove('clash');
    if (!geo || !ul.e.getClientRects().length) continue;
    let ok = false;
    // the Grevena name goes to its clear spot nearest the note, so the line between them stays short
    let order = ul.u.at.map((_, i) => i);
    if (ul.u.unit === 'Grevena' && callout?.spot >= 0) {
      const c = map.project(CALLOUT_SPOTS[callout.spot].at), d = (i) => { const q = map.project(ul.u.at[i]); return Math.hypot(q.x - c.x, q.y - c.y); };
      order = order.sort((a, b) => d(a) - d(b));
    }
    for (const i of order) {
      ul.m.setLngLat(ul.u.at[i]);
      const r = ul.e.getBoundingClientRect();
      if (free(r, 4)) { ok = true; ul.spot = i; taken.push(r); break; }
    }
    if (!ok) { ul.m.setLngLat(ul.u.at[0]); ul.spot = 0; ul.e.classList.add('clash'); }
  }
  // the line from the note to the Grevena unit's name, ending at the edge of the name
  if (showLeader) {
    const gl = unitLabels.find((x) => x.u.unit === 'Grevena');
    const nr = gl.e.getBoundingClientRect(), base = map.getContainer().getBoundingClientRect();
    const a = map.project(CALLOUT_SPOTS[callout.spot].at);
    const ax = a.x + base.left, ay = a.y + base.top;
    const ex = Math.max(nr.left - 3, Math.min(ax, nr.right + 3)), ey = Math.max(nr.top - 3, Math.min(ay, nr.bottom + 3));
    const end = map.unproject([ex - base.left, ey - base.top]);
    const key = `${callout.spot}|${Math.round(ex)}|${Math.round(ey)}|${map.getZoom().toFixed(2)}`;
    if (key !== leaderKey) { leaderKey = key; map.getSource('leader').setData(leaderFC(CALLOUT_SPOTS[callout.spot].at, end.toArray())); }
    if (gl.e.classList.contains('clash')) showLeader = false;
  }
  if (showLeader !== leaderShown) { leaderShown = showLeader; map.setLayoutProperty('leader', 'visibility', showLeader ? 'visible' : 'none'); }
  scheduleNames();
}

// ---------- map <-> time map ----------
const morph = { api: null };
function setRings(on) {
  for (const id of ['rings-15', 'rings-30', 'rings-60', 'rims']) map.setPaintProperty(id, 'line-opacity', on ? 1 : 0);
  document.body.classList.toggle('rings-on', on);
}
const moverTs = (v) => (typeof v.ts === 'function' ? v.ts() : v.ts);
function setContextForSpace(space, { ringsLater = false, keepMarkers = false } = {}) {
  const t = space === 'time';
  map.setPaintProperty('region-fill', 'fill-opacity', t ? 0 : 1);
  map.setPaintProperty('lakes', 'fill-opacity', t ? 0 : 1);
  map.setPaintProperty('lakes-line', 'line-opacity', t ? 0 : 1);
  map.setPaintProperty('units-line', 'line-opacity', t ? 0 : 1);
  map.setPaintProperty('region-line', 'line-opacity', t ? 0 : 1);
  map.setPaintProperty('leader', 'line-opacity', t ? 0 : 1);
  if (!ringsLater) setRings(t);
  map.setPaintProperty('bg', 'background-color', t ? LAND : PAGE);
  document.body.classList.toggle('space-time', t);
  document.querySelector(`input[name="space"][value="${space}"]`).checked = true;
  // the phone's button names the view it switches to
  $('chip-space').textContent = t ? 'Map' : 'Time map';
  $('chip-space').setAttribute('aria-label', t ? 'Switch to the map' : 'Switch to the time map');
  invalidatePanels();
  if (!keepMarkers) for (const v of movers) v.m.setLngLat(t ? moverTs(v) : v.geo);
}
function swapSources(space) {
  map.getSource('flows').setData(flowsFC(space));
  map.getSource('sett').setData(settFC(space));
  map.getSource('part').setData(partialFC());
  map.getSource('trav').setData(travellersFC());
  if (state.sel?.type === 'settlement') setSelPoint(D.S[state.sel.sid]);
}
// On the time map a caption or ring label that the visitor has moved under a panel or off the screen
// is hidden; ring labels also give way to captions. Village notes are placed by tidyLabels.
function declutter() {
  for (const e of document.querySelectorAll('.lbl-ring.clash, .lbl-dial.clash')) e.classList.remove('clash');
  invalidatePanels();
  if (state.space === 'time') {
    const panels = panelRects();
    const hidden = (r) => panels.some((p) => overlaps(r, p)) || offScreen(r);
    const caps = [...document.querySelectorAll('.lbl-dial')];
    for (const c of caps) if (hidden(c.getBoundingClientRect())) c.classList.add('clash');
    const capR = caps.filter((c) => !c.classList.contains('clash')).map((c) => c.getBoundingClientRect());
    for (const l of document.querySelectorAll('.lbl-ring')) {
      const r = l.getBoundingClientRect();
      if (hidden(r) || capR.some((c) => overlaps(r, c))) l.classList.add('clash');
    }
  }
  queueTidy();
}
function fitSpace(space, duration) {
  state.framed = true;
  map.fitBounds(space === 'time' ? D.dialBounds : REGION_BOUNDS, { padding: fitPadding(24, { ignoreCard: true }), duration, maxZoom: 11 });
}
function switchSpace(space) {
  if (!state.ready) return;
  if (state.morphing) { state.pendingSpace = space; return; }   // finish the current switch first
  if (space === state.space) { setContextForSpace(state.space); return; }
  const from = state.space;
  hideTip(); setHover(null);
  if (state.playing) pause();
  state.returnView = null;
  if (reduceMotion.matches) {
    state.space = space;
    swapSources(space); setContextForSpace(space);
    fitSpace(space, 0);
    requestAnimationFrame(declutter);
    return;
  }
  state.morphing = true;
  const T = state.T, sel = state.sel?.fids, items = [];
  for (const fid of D.order) {
    const f = D.F[fid];
    if (T < f.startAt) continue;
    const a = drawnCoords(f, T, from), b = drawnCoords(f, T, space);
    if (!a || !b || a.length !== b.length) continue;
    items.push({ from: a, to: b, people: T >= state.max ? f.people : Math.max(1, passedAt(f, T)), color: colorAt((f.t0 + f.t1) / 2), alpha: sel && !sel.has(fid) ? 0.25 : 1 });
  }
  // The real 30- and 60-minute lines exist only in the move: on the way to the time map they
  // fade in and settle onto the rings; on the way back they leave the rings and fade out.
  for (const l of D.ISO) {
    items.unshift({ from: from === 'time' ? l.ts : l.coords, to: space === 'time' ? l.ts : l.coords, people: 0, color: ISO_INK,
      alpha: 0.9, width: 1, dash: l.minutes === 60 ? [3, 2.5] : null, fade: space === 'time' ? 'in' : 'out' });
  }
  const dots = D.S.filter((s) => s.population > 0).map((s) => ({ from: from === 'time' ? s.ts : s.geo, to: space === 'time' ? s.ts : s.geo }));
  if (T < state.max) {
    for (const s of D.travellers) {
      const a = travellerAt(D.F, s, T, from), b = travellerAt(D.F, s, T, space);
      if (a && b) dots.push({ from: a, to: b, big: true });
    }
  }
  // layers whose opacity depends on feature-state are hidden by visibility (swapping their
  // expression for a constant mid-flight confuses MapLibre's paint buffers); the others fade to 0
  const fadeOut = [['flows-part', 'line-opacity'], ['sett-dots', 'circle-opacity'], ['sett-dots', 'circle-stroke-opacity'], ['sel-ring', 'circle-stroke-opacity']];
  fadeOut.forEach(([l, p]) => map.setPaintProperty(l, p, 0));
  const hideVis = ['flows', 'hl', 'hl-case', 'hl-ghost', 'trav-dots'];
  hideVis.forEach((l) => map.setLayoutProperty(l, 'visibility', 'none'));
  state.space = space;
  let animDone = false;
  const finish = () => {
    if (!animDone) return;
    map.setPaintProperty('sel-ring', 'circle-stroke-opacity', 1);
    map.setLayoutProperty('flows', 'visibility', 'visible');
    map.setLayoutProperty('trav-dots', 'visibility', 'visible');
    state.morphing = false;
    setDim(!!state.sel);   // the selection as it is now, whatever changed during the move
    for (const v of movers) v.m.setLngLat(space === 'time' ? moverTs(v) : v.geo);
    requestAnimationFrame(declutter);
    map.once('render', () => requestAnimationFrame(() => {
      morph.api.hide();
      const next = state.pendingSpace; state.pendingSpace = null;
      if (next && next !== state.space) switchSpace(next);
      else document.querySelector(`input[name="space"][value="${state.space}"]`).checked = true;
    }));
    map.triggerRepaint();
  };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const DURATION = 1300;
  swapSources(space);
  // the context fades, the markers ride along with the morph, the camera reframes at the same pace
  setContextForSpace(space, { ringsLater: space === 'time', keepMarkers: true });
  if (space === 'time') setTimeout(() => { if (state.space === 'time') setRings(true); }, DURATION * 0.7);
  fitSpace(space, DURATION);
  morph.api.run({
    items, dots, duration: DURATION,
    onFrame: (t) => { for (const v of movers) v.m.setLngLat(space === 'time' ? lerp(v.geo, moverTs(v), t) : lerp(moverTs(v), v.geo, t)); },
    onDone: () => { animDone = true; map.once('idle', finish); map.triggerRepaint(); },
  });
}

// ---------- layout ----------
// The free part of the screen, as map padding. label: keep room above the top for a village's
// name; ignoreCard: frame as if the selection card were closed (whole-view framings).
function fitPadding(extra = 24, { label = false, ignoreCard = false } = {}) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const rect = (id) => $(id).getBoundingClientRect();
  if (phone.matches) {
    const titleB = rect('titleblock').bottom;
    const minTop = titleB + (label ? 30 : 6);
    const top = Math.max(titleB + 8 + Math.min(extra / 2, 28), label ? titleB + 34 : 0);
    let bottomEdge = rect('timestrip').top;
    const side = Math.min(70, 10 + extra / 2);
    let left = side, right = side;
    if (vw > vh) {   // held sideways: the map keeps clear of the zoom buttons and the credits button
      const z = document.querySelector('.maplibregl-ctrl-top-right')?.getBoundingClientRect();
      if (z?.width) right = Math.max(right, vw - z.left + 16);
      left = Math.max(left, rect('credit-toggle').right + 6);
    }
    if (!ignoreCard && !$('selection').hidden) {
      const c = rect('selection');
      // sideways the card is a column on the left; upright it is a band above the time strip
      if (c.width && c.width < vw * 0.6) left = Math.max(left, c.right + 8);
      else if (c.height) bottomEdge = Math.min(bottomEdge, c.top);
    }
    // a found village's name is centred on it: keep half a name's width free at the sides too
    if (label) { left += 40; right += 40; }
    return roomy({ top, bottom: vh - bottomEdge + 8 + Math.min(extra / 2, 20), left, right }, minTop);
  }
  const strip = rect('timestrip');
  let left = Math.max(rect('titleblock').right, rect('key').right) + 16;
  let right = vw - rect('areas').left + 12;
  let bottom = vh - strip.top + 12;
  if (vw - left - right < 420) {   // middle widths: let the panels overlap the map edge
    left = Math.max(rect('key').right, rect('titleblock').right) + 8;
    right = 24;
    bottom = vh - Math.min(strip.top, rect('areas').top) + 8;
  }
  const top = Math.max(extra, $('find-btn').getBoundingClientRect().bottom + 10);
  return roomy({ top, bottom, left: left + extra / 3, right: right + extra / 3 }, top);
}
// never ask the map to fit into less than 120 px each way; when short of room, give up bottom
// padding before top padding (the top must stay clear of the title)
function roomy(p, minTop = 4) {
  // measure the map's own canvas: during a resize it can lag behind the window
  const c = map ? map.getCanvas() : null;
  const vw = Math.min(window.innerWidth, c?.clientWidth || Infinity), vh = Math.min(window.innerHeight, c?.clientHeight || Infinity);
  const over = p.left + p.right + 120 - vw;
  if (over > 0) { p.left = Math.max(4, p.left - over / 2); p.right = Math.max(4, p.right - over / 2); }
  let v = p.top + p.bottom + 120 - vh;
  if (v > 0) { const nb = Math.max(4, p.bottom - v); v -= p.bottom - nb; p.bottom = nb; }
  if (v > 0) p.top = Math.max(Math.min(minTop, p.top), p.top - v);
  return p;
}
// The map cannot be zoomed out to a stamp or panned away from the region: its centre is kept
// inside a box round the region and the time map (and their own framings), at every zoom.
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function setCameraLimits() {
  if (!state.ready) return;
  const pad = fitPadding(24, { ignoreCard: true });
  const camR = map.cameraForBounds(REGION_BOUNDS, { padding: pad });
  const camD = map.cameraForBounds(D.dialBounds, { padding: pad });
  const minZ = Math.max(4, Math.min(camR?.zoom ?? 7, camD?.zoom ?? 7) - 0.7), maxZ = map.getMaxZoom();
  map.setMaxBounds(null);
  map.setMinZoom(minZ);
  // one box per view: the region (or the time map) and the centre of its own framing, plus a margin
  const boxOf = (B, cam) => {
    let w = Math.min(B[0][0], cam?.center?.lng ?? Infinity), e = Math.max(B[1][0], cam?.center?.lng ?? -Infinity);
    let s = Math.min(B[0][1], cam?.center?.lat ?? Infinity), n = Math.max(B[1][1], cam?.center?.lat ?? -Infinity);
    const mx = (e - w) * 0.08, my = (n - s) * 0.08;
    return [w - mx, s - my, e + mx, n + my];
  };
  const boxes = { geo: boxOf(REGION_BOUNDS, camR), time: boxOf(D.dialBounds, camD) };
  const both = [Math.min(boxes.geo[0], boxes.time[0]), Math.min(boxes.geo[1], boxes.time[1]), Math.max(boxes.geo[2], boxes.time[2]), Math.max(boxes.geo[3], boxes.time[3])];
  state.centreBoxes = boxes;
  // Zoomed in, a box is not enough (its corners are empty paper): the centre must also stay near
  // something drawn, close enough that a road is always on screen. Drawn places are kept as the
  // centres of 0.02-degree cells holding a village or a road point, for each view.
  const cellsOf = (pts) => {
    const seen = new Map();
    for (const [x, y] of pts) { const k = `${Math.round(x / 0.02)},${Math.round(y / 0.02)}`; if (!seen.has(k)) seen.set(k, [Math.round(x / 0.02) * 0.02, Math.round(y / 0.02) * 0.02]); }
    return [...seen.values()];
  };
  const pts = (space) => D.S.filter((x) => x.population > 0).map((x) => (space === 'time' ? x.ts : x.geo))
    .concat(D.F.flatMap((f) => (space === 'time' ? f.ts : f.coords).filter((_, i) => i % 4 === 0)));
  const cells = { geo: cellsOf(pts('geo')), time: cellsOf(pts('time')) };
  const canvas = map.getCanvas();
  // while the map changes between the views either framing is allowed
  const keep = (c, z) => {
    z = clamp(z, minZ, maxZ);
    const [w, s, e, n] = state.morphing ? both : boxes[state.space];
    let x = clamp(c.lng, w, e), y = clamp(c.lat, s, n);
    if (!state.morphing) {
      const cosLat = Math.cos((y * Math.PI) / 180);
      const halfDeg = (0.45 * Math.min(canvas.clientWidth, canvas.clientHeight) / (512 * 2 ** z)) * 360;   // in degrees of longitude
      let best = null, bd = Infinity;
      for (const [cx, cy] of cells[state.space]) { const d = Math.hypot(cx - x, (cy - y) / cosLat); if (d < bd) { bd = d; best = [cx, cy]; } }
      if (best && bd > halfDeg) { const t = halfDeg / bd; x = best[0] + (x - best[0]) * t; y = best[1] + (y - best[1]) * t; }
    }
    return { center: new maplibregl.LngLat(x, y), zoom: z };
  };
  if (typeof map.setTransformConstrain === 'function') map.setTransformConstrain(keep);
  else map.setMaxBounds([[both[0] - (both[2] - both[0]), both[1] - (both[3] - both[1])], [both[2] + (both[2] - both[0]), both[3] + (both[3] - both[1])]]);
}
class HomeControl {
  onAdd() {
    const div = el('div', 'maplibregl-ctrl maplibregl-ctrl-group ctrl-home');
    const b = el('button');
    b.type = 'button'; b.title = 'Show the whole region'; b.setAttribute('aria-label', 'Show the whole region');
    b.innerHTML = '<span class="maplibregl-ctrl-icon" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M3 8V3h5M17 8V3h-5M3 12v5h5M17 12v5h-5" fill="none" stroke="#2b2420" stroke-width="1.8"/></svg></span>';
    b.addEventListener('click', () => {
      state.returnView = null;
      // back to the page as it opened: at the end of time the bars show 30 minutes again
      if (!state.playing && state.T >= state.max && !state.untouched) { state.untouched = true; applyT(); }
      fitSpace(state.space, reduceMotion.matches ? 0 : 700);
    });
    div.append(b);
    return div;
  }
  onRemove() {}
}

// ---------- finder & popovers ----------
let findOpener = null;
function closePopovers({ returnFocus = false } = {}) {
  const findWasOpen = !$('find-pop').hidden;
  $('find-pop').hidden = true;
  document.body.classList.remove('find-open', 'key-open');
  $('find-btn').setAttribute('aria-expanded', 'false');
  $('chip-find').setAttribute('aria-expanded', 'false');
  $('key').classList.remove('open');
  $('chip-key').setAttribute('aria-expanded', 'false');
  $('credit').classList.remove('open');
  document.body.classList.remove('credit-open');
  $('credit-toggle').setAttribute('aria-expanded', 'false');
  invalidatePanels();
  if (returnFocus && findWasOpen && findOpener) findOpener.focus();
}
function toggleFind(btn) {
  const open = $('find-pop').hidden;
  closePopovers();
  if (open) {
    findOpener = btn;
    $('find-pop').hidden = false;
    document.body.classList.add('find-open');
    btn.setAttribute('aria-expanded', 'true');
    invalidatePanels();
    $('find').focus();
  }
}

// Matching place names the way people type them. Each place gets keys from its census name in
// English letters and in Greek: accents stripped, formal endings also in their everyday form
// (Ptolemais -> Ptolemaida, Nymfaion -> Nymfaio), and common spelling slips folded together
// (y/i, ai/e, ou/u, ph/f, ch/h, double letters). A typo of one or two letters still finds it.
const COMBINING = /[\u0300-\u036f]/g;
const strip = (x) => x.normalize('NFD').replace(COMBINING, '').toLowerCase().replace(/ς/g, 'σ').replace(/[^a-zα-ω0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const isGreek = (x) => /[α-ω]/.test(x);
// the same sound written two ways is folded to one: nd/nt, mb/mp, ng/gk/gg, ks/x and so on
function foldLatin(x) {
  return x.replace(/ph/g, 'f').replace(/kh|ch/g, 'h').replace(/ou/g, 'u').replace(/ai/g, 'e').replace(/ei|oi|y/g, 'i')
    .replace(/mp|mb/g, 'b').replace(/nt|nd/g, 'd').replace(/gk|gg|ng|nk/g, 'g').replace(/ks|cs/g, 'x').replace(/w/g, 'o').replace(/(.)\1+/g, '$1');
}
function foldGreek(x) {
  return x.replace(/ου/g, 'υ').replace(/αι/g, 'ε').replace(/ει|οι|η|υ/g, 'ι').replace(/ω/g, 'ο').replace(/μπ/g, 'β').replace(/ντ/g, 'δ').replace(/γκ|γγ/g, 'γ').replace(/κσ/g, 'ξ').replace(/(.)\1+/g, '$1');
}
function endingVariants(x) {
  const out = new Set([x]);
  if (isGreek(x)) {
    const rules = [[/ιον$/, ['ι', 'ιο']], [/ον$/, ['ο']], [/ων$/, ['ωνασ', 'ωνα']], [/ις$|ισ$/, ['η', 'ιδα', 'ι']], [/αι$/, ['ες']], [/ος$|οσ$/, ['ο']], [/ας$|ασ$/, ['α']], [/ης$|ησ$/, ['η']]];
    for (const [re, subs] of rules) if (re.test(x)) for (const s of subs) out.add(x.replace(re, s));
  } else {
    const rules = [[/ion$/, ['i', 'io']], [/on$/, ['o', 'onas', 'ona']], [/is$/, ['i', 'ida']], [/ai$/, ['es']], [/os$/, ['o']], [/as$/, ['a']], [/es$/, ['e']]];
    for (const [re, subs] of rules) if (re.test(x)) for (const s of subs) out.add(x.replace(re, s));
  }
  return [...out];
}
// "Ag." / "Αγ." / "St." stand for Agios, Agia, Agioi
const ABBR = { ag: ['agios', 'agia', 'agioi', 'agiou'], agh: ['agios', 'agia', 'agioi'], st: ['agios', 'agia', 'agioi'], αγ: ['αγιοσ', 'αγια', 'αγιοι', 'αγιου'] };
// every word may carry its own ending change ("Xino Nero" for "Xynon Neron")
const keysFor = (name) => {
  const s = strip(name);
  if (!s) return [];
  let combos = [''];
  for (const w of s.split(' ')) {
    const vs = ABBR[w] ? ABBR[w].flatMap(endingVariants) : endingVariants(w);
    combos = combos.flatMap((c) => vs.map((v) => (c ? `${c} ${v}` : v))).slice(0, 300);
  }
  return [...new Set(combos.map((v) => (isGreek(v) ? foldGreek(v) : foldLatin(v))))];
};
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function wireFinder() {
  const list = $('settlement-list');
  const frag = document.createDocumentFragment();
  const byLabel = new Map();
  const pool = D.S.filter((x) => x.population > 0);
  const index = pool.map((s) => ({ s, keys: [...new Set([...keysFor(s.name_latin), ...keysFor(s.name)])] }));
  for (const s of [...pool].sort((a, b) => a.name_latin.localeCompare(b.name_latin))) {
    let label = `${s.name_latin}, ${s.municipality_latin} (${s.unit})`;
    if (byLabel.has(label)) label += ` #${s.code}`;
    byLabel.set(label, s.sid);
    const o = document.createElement('option'); o.value = label; frag.append(o);
  }
  list.append(frag);
  const msg = $('find-msg'), results = $('find-results');
  const where = (s) => `${s.municipality_latin} municipality, ${s.unit} regional unit · ${mins(s.minutes)} min`;
  const showChoices = (text, places) => {
    msg.textContent = text;
    results.replaceChildren(...places.slice(0, 8).map((s) => {
      const li = el('li'), b = el('button');
      b.type = 'button';
      b.append(s.name_latin, ' ', greekSpan(s.name), el('span', 'where', where(s)));
      b.addEventListener('click', () => go(s.sid));
      li.append(b);
      return li;
    }));
    results.hidden = !places.length;
  };
  const go = (sid) => {
    results.hidden = true;
    msg.textContent = 'Greek or English letters; everyday spellings work too.';
    closePopovers({ returnFocus: true });
    selectSettlement(sid, { fly: true });
  };
  $('find-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = $('find').value.trim();
    if (byLabel.has(q)) { go(byLabel.get(q)); return; }
    const qkeys = keysFor(q);
    const core = strip(q);
    if (!core || core.replace(/ /g, '').length < 2) {
      clearSelection();
      showChoices('Type at least two letters of the name.', []);
      return;
    }
    const exact = index.filter((e) => e.keys.some((k) => qkeys.includes(k))).map((e) => e.s);
    if (exact.length === 1) { go(exact[0].sid); return; }
    clearSelection();
    if (exact.length > 1) {
      showChoices(`${exact.length} places are called “${q}”. Choose one:`, exact.sort((a, b) => b.population - a.population));
      return;
    }
    // the start of a name, then near misses: only genuinely close names that begin with the same letter
    const qk = qkeys[0], L = qk.replace(/ /g, '').length;
    const prefix = L >= 3 ? index.filter((e) => e.keys.some((k) => k.startsWith(qk))).map((e) => e.s) : [];
    const max = L <= 4 ? 0 : L <= 8 ? 1 : 2;
    const near = max ? index.map((e) => ({ s: e.s, d: Math.min(...e.keys.filter((k) => k[0] === qk[0]).map((k) => editDistance(qk, k, max)), max + 1) })).filter((x) => x.d <= max)
      .sort((a, b) => a.d - b.d || b.s.population - a.s.population).map((x) => x.s) : [];
    const sugg = [...new Set([...prefix.sort((a, b) => b.population - a.population), ...near])].slice(0, 5);
    if (sugg.length) showChoices('Did you mean:', sugg);
    else showChoices(`No inhabited village or town matches “${q}”. Check the spelling, or type the first few letters.`, []);
  });
}

// ---------- village and town names, appearing as the map zooms in ----------
let scheduleNames = () => {};
function setupVillageNames() {
  const skip = new Set(stories.map((st) => st.s.sid));
  const hospTowns = new Set(D.hosp.keys());
  const places = D.S.filter((s) => s.population > 0 && !skip.has(s.sid) && !NOT_A_VILLAGE.test(s.name))
    .filter((s) => !hospTowns.has(s.name_latin) && s.name_latin !== 'Ptolemais')   // the hospital label already names these towns
    .map((s) => ({ s, text: s.name_latin }))
    .sort((a, b) => b.s.population - a.s.population);
  const layer = el('div', 'vnames geo-only');
  layer.setAttribute('aria-hidden', 'true');
  map.getContainer().append(layer);
  const spans = new Map();
  const minPop = (z) => (z < 9 ? Infinity : z < 9.6 ? 1500 : z < 10.1 ? 400 : z < 10.6 ? 100 : 1);
  let queued = false, anyShown = false;
  const draw = () => {
    queued = false;
    const need = minPop(map.getZoom());
    if (need === Infinity || state.space !== 'geo') {
      if (anyShown) { for (const sp of spans.values()) sp.hidden = true; anyShown = false; }
      return;
    }
    const W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
    const base = map.getContainer().getBoundingClientRect();
    const box = (r) => [r.left - base.left - 2, r.top - base.top - 2, r.right - base.left + 2, r.bottom - base.top + 2];
    // boxes already taken: panels, hospital names, notes, lake and unit names, the selected village
    const taken = panelRects().map(box).concat([...document.querySelectorAll('#map .hosp, #map .hosp .name, #map .story, .callout:not(.tucked), .lbl-lake, .lake-along, .lbl-unit:not(.clash), .lbl-sel')]
      .filter((e) => e.getClientRects().length).map((e) => box(e.getBoundingClientRect())));
    const shown = new Set();
    for (const p of places) {
      if (p.s.population < need) break;
      const pt = map.project(p.s.geo);
      const w = p.text.length * 6.6 + 4, b = [pt.x + 4, pt.y - 8, pt.x + 6 + w, pt.y + 7];
      if (pt.x < 4 || b[1] < 2 || b[2] > W - 2 || b[3] > H - 2) continue;   // only names that fit on screen
      if (taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) continue;
      taken.push(b);
      let sp = spans.get(p.s.sid);
      if (!sp) { sp = el('span', p.s.population >= 1500 ? 'vname town' : 'vname', p.text); spans.set(p.s.sid, sp); layer.append(sp); }
      sp.style.transform = `translate(${(pt.x + 6).toFixed(1)}px, ${(pt.y - 8).toFixed(1)}px)`;
      sp.hidden = false;
      shown.add(p.s.sid);
      if (shown.size >= 160) break;
    }
    for (const [sid, sp] of spans) if (!shown.has(sid)) sp.hidden = true;
    anyShown = shown.size > 0;
  };
  scheduleNames = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  map.on('move', scheduleNames);
}

// slider tick labels that would touch their neighbour are left out (the end label always stays)
function tidyTicks() {
  const spans = [...$('ticks').children];
  if (!spans.length) return;
  spans.forEach((t) => { t.style.visibility = ''; });
  const last = spans.at(-1).getBoundingClientRect();
  let prev = null;
  for (const t of spans.slice(0, -1)) {
    const r = t.getBoundingClientRect();
    if ((prev && r.left < prev.right + 4) || r.right > last.left - 4) { t.style.visibility = 'hidden'; continue; }
    prev = r;
  }
}

// ---------- phone <-> desktop, resizing, turning a phone ----------
// The time map is planned again for the new screen, then the map shows what it showed before:
// the selection if there is one, the standard framing if that was on screen, or the same place.
let relayoutTimer = 0;
function scheduleRelayout() { clearTimeout(relayoutTimer); relayoutTimer = setTimeout(onLayoutChange, 180); }
function onLayoutChange() {
  tidyTicks();
  if (!state.ready) return;
  if (state.morphing) { scheduleRelayout(); return; }
  const prev = { center: map.getCenter(), zoom: map.getZoom() }, framed = state.framed;
  map.resize();
  invalidatePanels();
  relayoutTimeMap();
  if (state.space === 'time') {
    swapSources('time');
    for (const v of movers) v.m.setLngLat(moverTs(v));
  }
  setCameraLimits();
  if (state.sel) frameSelection(0);
  else if (framed) fitSpace(state.space, 0);
  else map.jumpTo(prev);
  renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital, true);
  requestAnimationFrame(declutter);
}

// ---------- errors ----------
// Find, Play, the slider and the view switch work only once the map is ready; until then (or if it
// fails) they are shown disabled, with the reason as their tooltip.
const CONTROLS = () => [$('find-btn'), $('chip-find'), $('play'), $('slider'), $('chip-space'), ...document.querySelectorAll('input[name="space"]')];
function setControls(on, reason = '') {
  for (const c of CONTROLS()) {
    if (c.dataset.title == null) c.dataset.title = c.getAttribute('title') || '';
    c.disabled = !on;
    if (on) { if (c.dataset.title) c.title = c.dataset.title; else c.removeAttribute('title'); } else c.title = reason;
  }
  document.body.classList.toggle('controls-off', !on);
}
function showError(text) {
  setControls(false, 'Not available: the map could not be loaded.');
  const s = $('status');
  s.textContent = text;
  s.hidden = false;
  const bar = $('progress');
  bar.querySelector('i').style.width = '0';
  bar.classList.add('done');
  $('counter').textContent = 'The map could not be shown.';
  state.failed = true;
  for (const b of document.querySelectorAll('.areas-body')) if (!D) b.replaceChildren(el('p', 'a-sub', 'The figures could not be loaded.'));
}

// ---------- boot ----------
function wireEarly() {
  // dialogs and keys work while the data loads, and even if loading fails
  wireDialog($('about'), [$('open-about'), ...document.querySelectorAll('[data-open-about]')]);
  let tablesDone = false;
  wireDialog($('data'), [$('open-data'), ...document.querySelectorAll('[data-open-data]')], () => {
    if (D && !tablesDone) { renderTables(D); tablesDone = true; }
    if (!D) $('t-sett-note').textContent = state.failed ? 'The data could not be loaded. Please reload the page.' : 'The data is still loading.';
  });
  wireDialog($('more'), [$('chip-more')], () => closePopovers());
  wireCsv(() => D);
  $('more-counts').textContent = $('counts').textContent;
  // the credits count as a panel: opening them closes the others, and the others close them
  $('credit-toggle').addEventListener('click', () => {
    const open = !$('credit').classList.contains('open');
    closePopovers();
    $('credit').classList.toggle('open', open);
    document.body.classList.toggle('credit-open', open);
    $('credit-toggle').setAttribute('aria-expanded', String(open));
    invalidatePanels();
  });
  document.addEventListener('keydown', (ev) => {
    if (document.querySelector('dialog[open]')) return;
    if (ev.key === 'Escape') {
      if (tipShown()) { hideTip(); return; }
      if ($('credit').classList.contains('open')) { $('credit').classList.remove('open'); document.body.classList.remove('credit-open'); $('credit-toggle').setAttribute('aria-expanded', 'false'); $('credit-toggle').focus(); return; }
      if (!$('find-pop').hidden || $('key').classList.contains('open')) { closePopovers({ returnFocus: true }); return; }
      if (state.sel) clearSelection();
      return;
    }
    if ((ev.key === ' ' || ev.key === 'k' || ev.key === 'K') && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (ev.repeat) { ev.preventDefault(); return; }
      const t = ev.target;
      const tag = t?.tagName;
      const control = tag === 'INPUT' && t.type !== 'range';   // text boxes and radio buttons keep their own keys
      if (control || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') return;
      ev.preventDefault();
      play();
    }
  });
  // coming back to the page from the browser's back/forward cache: never resume by itself
  window.addEventListener('pageshow', (ev) => { if (ev.persisted && state.playing) pause(); });
}

async function boot() {
  wireEarly();
  setControls(false, 'Loading the map…');
  const bar = $('progress').querySelector('i');
  let raw;
  try {
    raw = await loadCore((f) => { bar.style.width = `${Math.round(f * 85)}%`; });
  } catch (err) {
    const local = location.protocol === 'file:';
    showError(`The data could not be loaded (${err.message}). ${local ? 'This page has to be opened through a web server, not straight from a file.' : 'Please reload the page.'}`);
    return;
  }
  D = prepare(raw);
  prepareJourneys(D);
  state.max = Math.ceil(D.summary.slider_max);
  state.T = state.max;

  document.querySelector('[data-k="populated"]').textContent = String(D.S.filter((s) => s.population > 0).length);
  const kmpm = document.querySelector('[data-k="kmpm"]');
  if (kmpm) kmpm.textContent = D.kmPerMin.toFixed(2);
  if (D.summary.generated) { document.querySelector('[data-k="generated"]').textContent = D.summary.generated; $('prepared').hidden = false; }
  if (D.summary.sources?.length) renderSources($('sources'), D.summary.sources);
  renderSwatches($('swatches'), document.querySelector('.phone-ramp'));
  areasUI = makeAreas([$('areas'), document.querySelector('.areas.in-sheet')], D);
  areasUI.set(30, true);
  renderCounter(state.T);

  const slider = $('slider');
  slider.max = String(state.max);
  slider.value = String(state.max);
  slider.setAttribute('aria-valuetext', counterParts(state.T)[1]);
  $('ticks').replaceChildren(...[0, 15, 30, 45, 60, 75, state.max].map((m) => {
    const t = el('span', null, m === state.max ? `${m} min` : String(m));
    t.style.left = `${(m / state.max) * 100}%`;
    return t;
  }));
  spark = makeSpark($('spark'), D, state.max);
  tidyTicks();
  const half = D.reach.mins[D.reach.cum.findIndex((c) => c >= D.total / 2)];
  $('spark').setAttribute('aria-label', `Curve: the share of people who would have reached a hospital after each number of minutes. Half within ${mins(half)} minutes, ${pct(reachedAt(D, 30) / D.total)} within 30, everyone within ${state.max}.`);

  try {
    map = new maplibregl.Map({
      container: 'map',
      style: buildStyle(raw),
      bounds: REGION_BOUNDS,
      fitBoundsOptions: { padding: fitPadding(24) },
      minZoom: 4, maxZoom: 13.5,
      attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
      renderWorldCopies: false, fadeDuration: 0,
    });
  } catch (err) {
    showError(`The map could not be drawn in this browser (${err.message}). The Data dialog still has every village's drive time.`);
    return;
  }
  map.on('error', (e) => { if (!state.ready) showError(`The map could not be drawn (${e.error?.message || 'unknown error'}). The Data dialog still has every village's drive time.`); });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new HomeControl(), 'top-right');
  // keyboard order: the zoom and reset buttons come before the hundreds of map markers
  const ctrls = map.getContainer().querySelector('.maplibregl-control-container');
  if (ctrls) map.getContainer().prepend(ctrls);
  const morphCanvas = $('morph');
  map.getCanvasContainer().insertBefore(morphCanvas, map.getCanvas().nextSibling);
  morph.api = createMorph(map, morphCanvas);

  map.on('load', () => {
    bar.style.width = '100%';
    $('progress').classList.add('done');
    state.ready = true;
    addMarkers();
    relayoutTimeMap();
    setupVillageNames();
    wireMapEvents();
    setCameraLimits();
    setControls(true);
    applyT();
    renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital, true);
    if (!reduceMotion.matches) $('play').classList.add('pulse');
    requestAnimationFrame(declutter);
  });

  // controls
  slider.addEventListener('input', () => { if (state.playing) pause(); setT(parseFloat(slider.value), { fromSlider: true }); });
  slider.addEventListener('pointerup', announce);
  slider.addEventListener('keydown', (ev) => {
    if (!ev.shiftKey || !['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown'].includes(ev.key)) return;
    ev.preventDefault();
    if (state.playing) pause();
    setT(Math.round(state.T) + (ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 5 : -5));
  });
  $('play').addEventListener('click', play);
  $('sel-clear').addEventListener('click', closeCard);
  // browsers may restore a radio's state on reload; the page always starts on the map
  document.querySelectorAll('input[name="space"]').forEach((r) => {
    r.checked = r.value === 'geo';
    r.addEventListener('change', () => { if (r.checked) switchSpace(r.value); });
  });
  $('chip-space').addEventListener('click', () => switchSpace((state.pendingSpace || state.space) === 'time' ? 'geo' : 'time'));
  $('find-btn').addEventListener('click', () => toggleFind($('find-btn')));
  $('chip-find').addEventListener('click', () => toggleFind($('chip-find')));
  $('chip-key').addEventListener('click', () => {
    const open = !$('key').classList.contains('open');
    closePopovers();
    $('key').classList.toggle('open', open);
    document.body.classList.toggle('key-open', open);
    $('chip-key').setAttribute('aria-expanded', String(open));
    invalidatePanels();
    if (open && state.ready) renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital, true);
  });
  phone.addEventListener('change', () => { closePopovers(); scheduleRelayout(); });
  portrait.addEventListener('change', scheduleRelayout);
  window.addEventListener('resize', () => { invalidatePanels(); scheduleRelayout(); });
  wireFinder();
  // test hook, only with ?debug in the address
  if (new URLSearchParams(location.search).has('debug')) window.__roads = { map, D, state, setT, switchSpace, selectSettlement, selectHospital, selectLine, play, pause, fitPadding, relayoutTimeMap };
}

boot().catch((err) => showError(`Something went wrong while starting the map (${err.message}). Please reload the page.`));
