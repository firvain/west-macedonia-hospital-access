// Roads to the hospital: map wiring.
import * as maplibregl from '../vendor/maplibre-gl/maplibre-gl.mjs';
import { loadCore, prepare, reachedAt, routeFrom, catchmentOf, routeLengthKm, prepareJourneys, drawnCoords, travellerAt, passedAt } from './data.js';
import { PASSED, widthExpr, colorExpr, colorAt, fmt, pct, mins, minRange, roundNice } from './scales.js';
import { el, showTip, hideTip, nameNode, makeSpark, renderSwatches, renderWidthLegend, makeAreas, wireDialog, renderSources, renderTables, wireCsv } from './ui.js';
import { createMorph } from './morph.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const phone = window.matchMedia('(max-width: 720px)');
const noHover = window.matchMedia('(hover: none)');

const INK = '#2b2420', LAND = '#f6f1e8', PAGE = '#ebe5d9', PAPER = '#fbf8f2', ISO_INK = '#8a7f73';
const REGION_BOUNDS = [[20.775, 39.83], [22.195, 40.943]];

// Labels written for this map, in everyday English spellings.
const MOUNTAINS = [
];
// Long, narrow lakes get their name set along the water (name_en in lakes.geojson -> label).
const LAKES_ALONG = [{ match: 'Polyfytos', text: 'Polyfytos lake' }];
let lakesFC = null;
const LAKES = [
  { text: 'Prespa lakes', at: [21.0, 40.925] },
  { text: 'Lake Kastoria', at: [21.302, 40.538] },
  { text: 'Lake Vegoritida', at: [21.86, 40.79] },
];
const STORIES = [
  { gr: 'Γράμος', en: 'Gramos', phone: true, below: true, note: (s) => `furthest village, ${mins(s.minutes)} min` },
  { gr: 'Δεσκάτη', en: 'Deskati', note: (s) => `largest town far from a hospital: ${fmt(s.population)} people, ${mins(s.minutes)} min` },
];
const CALLOUT_AT = [20.97, 39.94];
const CALLOUT_FROM = [21.2, 40.02];

const state = {
  T: 102, max: 102, space: 'geo', playing: false, raf: 0, timer: 0,
  sel: null, hoverFid: null, hoverSid: null, morphing: false,
  untouched: true,   // full network as loaded: the counter shows the 30-minute fact
};
let map, D, spark, areasUI;
const empty = { type: 'FeatureCollection', features: [] };
const movers = [];   // DOM markers that move between the map and the time map (hospitals, story villages)

// ---------- GeoJSON builders ----------
function flowsFC(space) {
  return {
    type: 'FeatureCollection',
    features: D.order.map((fid) => {
      const f = D.F[fid];
      return { type: 'Feature', id: fid, properties: { fid, people: f.people, t0: f.t0, t1: f.t1, s: f.startAt, e: f.fullAt },
        geometry: { type: 'LineString', coordinates: space === 'time' ? f.ts : f.coords } };
    }),
  };
}
// Roads part-way driven at time T: one front per traveller ahead of the others.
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
    const dim = !!state.sel && state.sel.type !== 'settlement';
    for (const s of D.travellers) {
      const p = travellerAt(D.F, s, T, state.space);
      if (!p) continue;
      const sel = s.sid === selSid ? 1 : 0;
      feats.push({ type: 'Feature', properties: { sid: s.sid, sel, dim: selSid >= 0 ? (sel ? 0 : 1) : (dim ? 1 : 0) }, geometry: { type: 'Point', coordinates: p } });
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
// Rings of the time map: 30 and 60 minutes on every dial, and a faint rim at the dial's
// longest drive; plus the quiet threads between dials whose areas touch on the real map.
function ringsFC() {
  const feats = [];
  for (const d of D.dials.values()) {
    for (const m of d.rings) feats.push({ type: 'Feature', properties: { m, kind: 'ring' }, geometry: { type: 'LineString', coordinates: D.circle(d, m * D.kmPerMin) } });
    if (d.rimMin) feats.push({ type: 'Feature', properties: { m: d.rimMin, kind: 'rim' }, geometry: { type: 'LineString', coordinates: D.circle(d, d.rimMin * D.kmPerMin) } });
  }
  for (const l of D.links) feats.push({ type: 'Feature', properties: { m: 0, kind: 'link' }, geometry: { type: 'LineString', coordinates: l.coords } });
  return { type: 'FeatureCollection', features: feats };
}
// A road is drawn unless its feature-state says otherwise (so the full network needs no state).
const DRAWN = ['!=', ['feature-state', 'drawn'], false];
// ---------- style ----------
function buildStyle(raw) {
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' };
  const flowPaint = { 'line-color': colorExpr(), 'line-width': widthExpr(0, PASSED), 'line-opacity': ['case', DRAWN, 1, 0] };
  const partPaint = { 'line-color': colorExpr(), 'line-width': widthExpr(), 'line-opacity': 1 };
  const fade = { duration: 500 };
  return {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      region: { type: 'geojson', data: raw.region },
      units: { type: 'geojson', data: raw.units },
      lakes: { type: 'geojson', data: raw.lakes },
      leader: { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [CALLOUT_FROM, CALLOUT_AT] } } },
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
      { id: 'rings-30', type: 'line', source: 'rings', filter: ['all', ['==', ['get', 'kind'], 'ring'], ['==', ['get', 'm'], 30]], paint: {
        'line-color': ISO_INK, 'line-width': 0.9, 'line-opacity': 0, 'line-opacity-transition': fade } },
      { id: 'rings-60', type: 'line', source: 'rings', filter: ['all', ['==', ['get', 'kind'], 'ring'], ['==', ['get', 'm'], 60]], paint: {
        'line-color': ISO_INK, 'line-width': 0.9, 'line-dasharray': [3, 2.5], 'line-opacity': 0, 'line-opacity-transition': fade } },
      { id: 'rims', type: 'line', source: 'rings', filter: ['==', ['get', 'kind'], 'rim'], paint: {
        'line-color': '#b9ae9c', 'line-width': 0.8, 'line-dasharray': [1, 2.5], 'line-opacity': 0, 'line-opacity-transition': fade } },
      { id: 'links', type: 'line', source: 'rings', filter: ['==', ['get', 'kind'], 'link'], paint: {
        'line-color': '#cdc3b2', 'line-width': 0.8, 'line-opacity': 0, 'line-opacity-transition': fade } },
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
      // travellers: one uniform dot per village still on the road, ink with a paper ring
      { id: 'trav-dots', type: 'circle', source: 'trav', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], ...[[6, 2.2], [8, 2.9], [10, 3.7], [13, 5]].flatMap(([z, r]) => [z, ['case', ['==', ['get', 'sel'], 1], r * 1.9, r]])],
        'circle-color': INK, 'circle-stroke-color': PAPER, 'circle-stroke-width': ['case', ['==', ['get', 'sel'], 1], 2, 1],
        'circle-opacity': ['case', ['==', ['get', 'dim'], 1], 0.3, 0.95], 'circle-stroke-opacity': ['case', ['==', ['get', 'dim'], 1], 0.3, 1],
      } },
      { id: 'sel-ring', type: 'circle', source: 'selpt', paint: { 'circle-radius': 6.5, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': INK, 'circle-stroke-width': 1.6, 'circle-stroke-opacity': 1 } },
      { id: 'flows-hit', type: 'line', source: 'flows', layout: lineLayout, paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': widthExpr(12) } },
      { id: 'sett-hit', type: 'circle', source: 'sett', paint: { 'circle-radius': 10, 'circle-opacity': 0, 'circle-color': '#000' } },
    ],
  };
}

// ---------- time ----------
function counterHTML(T) {
  const c = $('counter');
  c.replaceChildren();
  if (T >= state.max && state.untouched) {
    const n30 = reachedAt(D, 30);
    c.append('All roads shown. ', el('b', null, `${pct(n30 / D.total)}`), ' of people live within ', el('b', null, '30 min'), '.');
    return `All roads shown. ${pct(n30 / D.total)} of people live within 30 minutes of a hospital.`;
  }
  const k = Math.floor(T), n = reachedAt(D, T);
  // the long tail: say plainly who is still on the road when it is one village
  const left = D.travellers.filter((s) => s.M > T);
  if (left.length === 0) {
    const last = Math.round(D.travellers.reduce((m, s) => Math.max(m, s.M), 0));
    c.append(el('b', null, 'Everyone has arrived'), ': ', el('b', null, fmt(D.total)), ` people, the last after ${last} min`);
    return `Everyone has arrived: ${fmt(D.total)} people, the last after ${last} minutes.`;
  }
  if (left.length === 1) {
    const s = left[0];
    c.append('Only the ', el('b', null, `${fmt(s.population)} people of ${s.name_latin}`), ' are still on the road');
    return `Only the ${fmt(s.population)} people of ${s.name_latin} are still on the road, ${k} minutes after setting off.`;
  }
  c.append(el('b', null, fmt(n)), ' people (', el('b', null, pct(n / D.total)), ') have reached a hospital after ', el('b', null, `${k} min`));
  return `${fmt(n)} people, ${pct(n / D.total)}, have reached a hospital after ${k} minutes.`;
}

let pending = false;
function setT(T, { fromSlider = false, keepDefault = false } = {}) {
  if (!keepDefault) state.untouched = false;
  state.T = Math.max(0, Math.min(state.max, T));
  if (!fromSlider) $('slider').value = String(Math.round(state.T));
  if (!pending) { pending = true; requestAnimationFrame(applyT); }
}
function applyT() {
  pending = false;
  const T = state.T;
  // roads already driven end to end by someone: shown through feature-state (cheap, no
  // re-tiling); the invisible hit layer is filtered, but only a few times a second while playing
  updatePassed(T);
  const now = performance.now();
  if (!state.playing || now - lastHitFilter > 250 || T >= state.max) {
    map.setFilter('flows-hit', ['<=', ['get', 'e'], T]);
    lastHitFilter = now;
  }
  map.getSource('part').setData(partialFC());
  map.getSource('trav').setData(travellersFC());
  const text = counterHTML(T);
  $('slider').setAttribute('aria-valuetext', text);
  spark.set(T);
  areasUI.set(T >= state.max ? 30 : T);
  updatePlayButton();
  if (state.sel?.type === 'settlement') {
    const note = $('sel-body').querySelector('.note');
    if (note) note.hidden = T >= D.S[state.sel.sid].minutes;
  }
}
// Each road swells as travellers pass: its width shows the people who have driven it so far,
// and it is shown once someone has driven it end to end (the part-way fronts are drawn separately).
let passedShown = null, drawnShown = null, lastHitFilter = 0;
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
function announce() {
  $('counter-live').textContent = counterHTML(state.T);
}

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
  if (state.morphing) return;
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
  // busy opening slowly, the middle briskly, the long tail without a wait:
  // 0-15 min in about 6 s, 15-60 in about 6 s, 60 to the end in about 4 s
  let last = performance.now();
  const tick = (now) => {
    if (!state.playing) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const speed = state.T < 15 ? 15 / 6 : state.T < 60 ? 45 / 6 : (state.max - 60) / 4;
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
  if (map) map.setFilter('flows-hit', ['<=', ['get', 'e'], state.T]);
  updatePlayButton();
  announce();
}

// ---------- selection ----------
function updateHlFilter() {
  if (!state.sel) return;
  // the selected roads; whether each is driven yet comes from its feature-state
  const ids = ['in', ['get', 'fid'], ['literal', [...state.sel.fids]]];
  for (const id of ['hl', 'hl-case', 'hl-ghost']) map.setFilter(id, ids);
}
function setDim(on) {
  map.setPaintProperty('flows', 'line-opacity', ['case', DRAWN, on ? 0.25 : 1, 0]);
  map.setPaintProperty('flows-part', 'line-opacity', on ? 0.25 : 1);
  map.setPaintProperty('sett-dots', 'circle-opacity', on ? 0.35 : 0.9);
  for (const id of ['hl', 'hl-case', 'hl-ghost']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}
function setSelPoint(s) {
  map.getSource('selpt').setData(s ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: state.space === 'time' ? s.ts : s.geo } } : empty);
}
function refreshTravellers() { if (map.getSource('trav')) map.getSource('trav').setData(travellersFC()); }
function showCard(nodes) {
  $('sel-body').replaceChildren(...nodes);
  $('selection').hidden = false;
}

function selectSettlement(sid, { fly = false } = {}) {
  const s = D.S[sid];
  if (!s || s.startFid < 0) return;
  const fids = routeFrom(D.F, s.startFid);
  state.sel = { type: 'settlement', sid, fids: new Set(fids) };
  updateHlFilter(); setDim(true); setSelPoint(s); refreshTravellers();
  const km = routeLengthKm(D.F, fids);
  const p1 = el('p');
  p1.append(el('strong', null, `${mins(s.minutes)} minutes' drive`), ` (${Math.round(km)} km) to ${s.hospital} hospital.`);
  const p2 = el('p', null, `${fmt(s.population)} ${s.population === 1 ? 'person' : 'people'} · ${s.municipality_latin} municipality, ${s.unit} regional unit`);
  const note = el('p', 'note', `Its drive is dashed until its driver has covered it; the driver arrives after ${mins(s.minutes)} minutes.`);
  note.hidden = state.T >= s.minutes;
  showCard([nameNode(s.name_latin, s.name, 's-name'), p1, p2, note]);
  if (fly) {
    const pts = fids.flatMap((fid) => (state.space === 'time' ? D.F[fid].ts : D.F[fid].coords));
    const b = pts.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(pts[0], pts[0]));
    map.fitBounds(b, { padding: fitPadding(60), maxZoom: 11, duration: reduceMotion.matches ? 0 : 900 });
  }
}
function selectLine(fid) {
  const f = D.F[fid];
  const fids = catchmentOf(D.F, fid);
  const set = new Set(fids);
  state.sel = { type: 'line', fid, fids: set };
  updateHlFilter(); setDim(true); setSelPoint(null); refreshTravellers();
  const n = D.S.filter((s) => s.population > 0 && s.startFid >= 0 && set.has(s.startFid)).length;
  const ppl = `${fmt(f.people)} ${f.people === 1 ? 'person' : 'people'}`;
  const p1 = el('p');
  p1.append(el('strong', null, `${minRange(f.t0, f.t1)} minutes`), ` from ${f.hospital} hospital. `);
  if (f.cls === 'access') {
    const s = D.S.find((x) => x.code === f.code);
    p1.append(`This is the short stretch from ${s ? s.name_latin : 'the village'} to the nearest road, counted at walking pace.`);
  } else {
    p1.append(n === 1 ? 'They live in 1 village or town further out.' : `They live in ${n} villages and towns further out.`);
  }
  showCard([el('div', 's-name', `This road is on the way to ${f.hospital} hospital for ${ppl}`), p1]);
}
function selectHospital(label) {
  const h = D.hosp.get(label);
  const fids = D.F.filter((f) => f.hospital === label).map((f) => f.fid);
  state.sel = { type: 'hospital', label, fids: new Set(fids) };
  updateHlFilter(); setDim(true); setSelPoint(null); refreshTravellers();
  const p1 = el('p');
  p1.append('Nearest hospital for ', el('strong', null, `${fmt(h.residents)} people`), ` in ${h.settlements} villages and towns. Average drive: `, el('strong', null, `${mins(h.mean_minutes)} minutes`), '.');
  showCard([nameNode(`${label} hospital`, h.name, 's-name'), p1]);
}
function clearSelection() {
  if (!state.sel) return;
  state.sel = null;
  setDim(false); setSelPoint(null); refreshTravellers();
  $('selection').hidden = true;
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
  for (const f of fs) {
    const fid = f.properties.fid;
    if (seen.has(fid)) continue;
    seen.add(fid);
    const F = D.F[fid];
    const c = state.space === 'time' ? F.ts : F.coords;
    let d = Infinity, prev = map.project(c[0]);
    for (let i = 1; i < c.length; i++) {
      const cur = map.project(c[i]);
      d = Math.min(d, distToSeg(point.x, point.y, prev.x, prev.y, cur.x, cur.y));
      prev = cur;
    }
    const score = d - Math.min(6, Math.sqrt(F.people / 80000) * 5 * Math.pow(1.6, map.getZoom() - 8));
    if (score < bd) { bd = score; best = fid; }
  }
  return best == null ? null : { kind: 'flow', id: best };
}

function tipForFlow(fid) {
  const f = D.F[fid];
  const head = el('div');
  const key = el('span', 't-key'); key.style.background = colorAt((f.t0 + f.t1) / 2);
  const ppl = `${fmt(f.people)} ${f.people === 1 ? 'person' : 'people'}`;
  head.append(key, `This road is on the way to ${f.hospital} hospital for `, el('span', 't-big', ppl), `, ${minRange(f.t0, f.t1)} minutes away.`);
  if (f.cls === 'access') {
    const s = D.S.find((x) => x.code === f.code);
    head.append(` It is the short stretch from ${s ? s.name_latin : 'the village'} to the nearest road, counted at walking pace.`);
  }
  const shown = state.sel?.type === 'line' && state.sel.fid === fid;
  return [head, el('div', 't-hint', shown ? 'Their drives are shown. Click elsewhere to clear.' : 'Click to show where they live.')];
}
function tipForSett(sid) {
  const s = D.S[sid];
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', null, k), el('dd', null, v));
  row('People', fmt(s.population));
  row('Drive', `${mins(s.minutes)} min to ${s.hospital} hospital`);
  row('Municipality', s.municipality_latin);
  row('Regional unit', s.unit);
  const shown = state.sel?.type === 'settlement' && state.sel.sid === sid;
  return [nameNode(s.name_latin, s.name), dl, el('div', 't-hint', shown ? 'Click anywhere else to clear.' : 'Click to see its drive.')];
}
function tipForHospital(h) {
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', null, k), el('dd', null, v));
  row('Nearest hospital for', `${fmt(h.residents)} people (${pct(h.residents / D.total)})`);
  row('Villages and towns', String(h.settlements));
  row('Average drive', `${mins(h.mean_minutes)} min`);
  const g = el('div', 'gr', h.name);
  return [nameNode(`${h.label} hospital`, null), g, dl, el('div', 't-hint', 'Click to show the area it serves.')];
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
      showTip(hit.kind === 'sett' ? tipForSett(hit.id) : tipForFlow(hit.id), ev.originalEvent.clientX, ev.originalEvent.clientY);
    });
  });
  canvas.addEventListener('mouseleave', () => { queued = null; setHover(null); hideTip(); canvas.style.cursor = ''; });
  map.on('click', (e) => {
    if (state.morphing || onMarker(e.originalEvent)) return;
    closePopovers();
    const hit = pick(e.point);
    if (!hit) { clearSelection(); hideTip(); setHover(null); return; }
    if (hit.kind === 'sett') selectSettlement(hit.id); else selectLine(hit.id);
    if (noHover.matches) { hideTip(); setHover(null); }
    else showTip(hit.kind === 'sett' ? tipForSett(hit.id) : tipForFlow(hit.id), e.originalEvent.clientX, e.originalEvent.clientY);
  });
  map.on('movestart', () => { if (noHover.matches) hideTip(); });
  map.on('zoomend', () => requestAnimationFrame(declutter));
  map.on('zoom', () => {
    renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital);
    document.body.classList.toggle('z9', map.getZoom() >= 9);
  });
}

// ---------- DOM markers ----------
// ---------- a lake name that follows the water body ----------
// Finds the lake's centre line (the midpoints across its long axis) and sets the name on it
// as curved SVG text. The curve is recomputed in screen pixels whenever the zoom changes.
function lakeCentreLine(ring, slices = 9) {
  const P = ring.map(([lon, lat]) => { const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat]); return [m.x, m.y]; });
  const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cy = P.reduce((a, p) => a + p[1], 0) / P.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of P) { sxx += (x - cx) ** 2; sxy += (x - cx) * (y - cy); syy += (y - cy) ** 2; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
  const uv = P.map(([x, y]) => [(x - cx) * ux + (y - cy) * uy, -(x - cx) * uy + (y - cy) * ux]);
  const lo = Math.min(...uv.map((p) => p[0])), hi = Math.max(...uv.map((p) => p[0]));
  const a = lo + (hi - lo) * 0.14, b = hi - (hi - lo) * 0.14, step = (b - a) / slices;
  // walk the shoreline and record where it crosses each slice; the mid of the crossings is the centre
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
  // light smoothing, then back to lon/lat
  const sm = pts.map((p, i) => { const q = pts[Math.max(0, i - 1)], r = pts[Math.min(pts.length - 1, i + 1)]; return [(q[0] + 2 * p[0] + r[0]) / 4, (q[1] + 2 * p[1] + r[1]) / 4]; });
  return sm.map(([x, y]) => new maplibregl.MercatorCoordinate(x, y).toLngLat());
}
function lakeNameAlong({ match, text }) {
  const f = lakesFC && lakesFC.features.find((x) => (x.properties.name_en || '').includes(match));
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
    // quadratic smoothing through the mid-points gives a gentle curve
    let d = `M${px[0][0].toFixed(1)},${px[0][1].toFixed(1)}`;
    for (let i = 1; i < px.length - 1; i++) {
      const mx = (px[i][0] + px[i + 1][0]) / 2, my = (px[i][1] + px[i + 1][1]) / 2;
      d += `Q${px[i][0].toFixed(1)},${px[i][1].toFixed(1)} ${mx.toFixed(1)},${my.toFixed(1)}`;
    }
    const e = px[px.length - 1]; d += `L${e[0].toFixed(1)},${e[1].toFixed(1)}`;
    path.setAttribute('d', d);
    // hide the name when the lake is too short on screen to carry it
    const len = Math.hypot(e[0] - px[0][0], e[1] - px[0][1]);
    svg.style.visibility = len < 95 ? 'hidden' : '';
  };
  draw();
  map.on('zoom', draw);
}
function marker(elm, at, anchor = 'center', offset = [0, 0], cls = '') {
  const m = new maplibregl.Marker({ element: elm, anchor, offset }).setLngLat(at).addTo(map);
  if (cls) m.getElement().classList.add(cls);
  return m;
}
function wrap(child, cls) { const w = el('div', cls); w.setAttribute('aria-hidden', 'true'); w.append(child); return w; }
function findPlace(gr) {
  const c = D.S.filter((s) => s.name === gr && s.population > 0);
  return c.sort((a, b) => b.population - a.population)[0];
}

function addMarkers() {
  for (const h of [...D.hosp.values()].sort((a, b) => b.residents - a.residents)) {
    const b = el('button', 'hosp');
    b.type = 'button';
    b.setAttribute('aria-label', `${h.label} hospital: nearest hospital for ${fmt(h.residents)} people, average drive ${mins(h.mean_minutes)} minutes. Select to show the area it serves.`);
    const sym = el('span', 'sym'); sym.setAttribute('aria-hidden', 'true');
    const nm = el('span', 'name', h.label); nm.setAttribute('aria-hidden', 'true');
    // on the time map the name carries a short caption for its dial
    const d = D.dials.get(h.label);
    nm.append(el('span', 'dial-cap', `${fmt(h.residents)} people`), el('span', 'dial-cap', `longest drive ${mins(d.longest)} min`));
    b.append(sym, nm);
    const show = () => { const r = sym.getBoundingClientRect(); setHover(null); showTip(tipForHospital(h), r.right + 4, r.bottom + 2); };
    b.addEventListener('mouseenter', show);
    b.addEventListener('focus', show);
    b.addEventListener('mouseleave', hideTip);
    b.addEventListener('blur', hideTip);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); closePopovers(); selectHospital(h.label); if (!noHover.matches) show(); });
    const hm = marker(b, h.node, 'center', [0, 0], 'marker-hosp');
    movers.push({ m: hm, geo: h.node, ts: D.dials.get(h.label).centre });
  }
  for (const m of MOUNTAINS) marker(wrap(el('div', 'lbl lbl-mtn', m.text), 'geo-only phone-hide'), m.at);
  for (const l of LAKES) marker(wrap(el('div', 'lbl lbl-lake', l.text), 'geo-only phone-hide'), l.at);
  for (const l of LAKES_ALONG) lakeNameAlong(l);
  setupVillageNames();
  for (const st of STORIES) {
    const s = findPlace(st.gr);
    if (!s) continue;
    const b = el('button', 'story');
    b.type = 'button';
    const note = st.note ? st.note(s) : `${mins(s.minutes)} min · ${fmt(s.population)} people`;
    b.setAttribute('aria-label', `${st.en}: ${mins(s.minutes)} minutes' drive to ${s.hospital} hospital, ${fmt(s.population)} people. Show its drive.`);
    const t = el('span', 't', st.en);
    t.append(el('span', 'n', note));
    if (st.phone) t.append(el('span', 'n2', `${mins(s.minutes)} min`));   // short form on the time map
    const dot = el('span', 'dot');
    b.append(dot, t);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); closePopovers(); selectSettlement(s.sid); });
    b.addEventListener('mouseenter', () => { const r = dot.getBoundingClientRect(); showTip(tipForSett(s.sid), r.right, r.bottom); });
    b.addEventListener('mouseleave', hideTip);
    if (st.left) b.classList.add('left');
    if (st.below) b.classList.add('below');
    // on a phone the village is near the screen edge, so the label starts at the dot instead of centring under it
    const startAligned = st.below && phone.matches;
    if (startAligned) b.classList.add('start');
    if (st.phone) b.classList.add('keep-note');
    // Labels sit on the outer side of the village, on empty paper, so they never cover roads.
    const m = st.below ? (startAligned ? marker(b, s.geo, 'top-left', [-4, -4], 'marker-story') : marker(b, s.geo, 'top', [3, -4], 'marker-story'))
      : marker(b, s.geo, st.left ? 'top-right' : 'top-left', st.left ? [6, -8] : [-6, -8], 'marker-story');
    if (!st.phone) m.getElement().classList.add('phone-hide');
    movers.push({ m, geo: s.geo, ts: s.ts });
  }
  // Grevena callout, set in the empty paper south-west of the region
  const g = D.areas.find((a) => a.area === 'Grevena');
  const share = g.beyond(30) / g.people;
  const c = el('div', 'callout');
  c.append(el('b', null, 'Grevena regional unit: '), `about ${Math.round(share * 10)} in 10 people live more than 30 minutes from a hospital.`);
  marker(wrap(c, 'geo-only phone-hide'), CALLOUT_AT, 'top-right', [4, -2]);
  // on a phone the region fills the width, so the note sits under it instead
  marker(wrap(c.cloneNode(true), 'geo-only phone-only'), [21.45, 39.8], 'top', [0, 4]);
  if (phone.matches) map.setLayoutProperty('leader', 'visibility', 'none');
  // The note must never sit under a panel. At window sizes where it would (for example around
  // 1200 px wide, where the key reaches up into that corner), hide the note and its pointer line.
  let tucked = false, tidyQueued = false;
  const tidyCallout = () => {
    tidyQueued = false;
    if (phone.matches) return;
    const r = c.getBoundingClientRect();
    const hit = ['titleblock', 'key', 'areas', 'timestrip'].some((id) => {
      const e = $(id);
      if (!e || !e.getClientRects().length) return false;
      const q = e.getBoundingClientRect();
      return r.left < q.right + 8 && r.right > q.left - 8 && r.top < q.bottom + 8 && r.bottom > q.top - 8;
    });
    if (hit === tucked) return;
    tucked = hit;
    c.classList.toggle('tucked', hit);
    map.setLayoutProperty('leader', 'visibility', hit ? 'none' : 'visible');
  };
  const queueTidy = () => { if (!tidyQueued) { tidyQueued = true; requestAnimationFrame(tidyCallout); } };
  map.on('move', queueTidy);
  map.on('moveend', queueTidy);
  map.on('resize', queueTidy);
  window.addEventListener('resize', queueTidy);
  queueTidy();
  // time map: ring labels once per dial at 12 o'clock, and a caption under each dial
  for (const [label, d] of D.dials) {
    const h = D.hosp.get(label);
    for (const m of d.rings) {
      marker(wrap(el('div', 'lbl lbl-ring', `${m} min`), 'time-only'), D.fromKm([d.centreKm[0], d.centreKm[1] + m * D.kmPerMin]), 'bottom', [0, -2]);
    }
  }
}

// ---------- map <-> time map ----------
const morph = { api: null };
function setRings(on) {
  for (const id of ['rings-30', 'rings-60', 'rims', 'links']) map.setPaintProperty(id, 'line-opacity', on ? 1 : 0);
  document.body.classList.toggle('rings-on', on);
}
function setContextForSpace(space, { ringsLater = false } = {}) {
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
  $('chip-space').setAttribute('aria-pressed', String(t));
  $('chip-space').textContent = t ? 'Map' : 'Time map';
  for (const v of movers) v.m.setLngLat(t ? v.ts : v.geo);
}
function swapSources(space) {
  map.getSource('flows').setData(flowsFC(space));
  map.getSource('sett').setData(settFC(space));
  map.getSource('part').setData(partialFC());
  map.getSource('trav').setData(travellersFC());
  if (state.sel?.type === 'settlement') setSelPoint(D.S[state.sel.sid]);
}
// On the time map, labels that land on a hospital's name give way to it: story villages
// first (Gramos always stays, it explains the outer rim), then ring labels.
function declutter() {
  const all = [...document.querySelectorAll('.story, .lbl-ring')];
  all.forEach((e) => e.classList.remove('clash'));
  document.querySelectorAll('.hosp.flip').forEach((e) => e.classList.remove('flip'));
  if (state.space !== 'time') return;
  // a hospital name that would run under a panel or off the screen goes to the left of its symbol
  const panels = ['areas', 'timestrip', 'key'].map((id) => $(id).getBoundingClientRect()).filter((r) => r.width > 0);
  panels.push(document.querySelector('.tools').getBoundingClientRect());
  for (const h of document.querySelectorAll('.hosp')) {
    const r = h.querySelector('.name').getBoundingClientRect();
    const over = r.right > window.innerWidth - 6 || panels.some((b) => r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom);
    if (over) h.classList.add('flip');
  }
  const boxes = (sel) => [...document.querySelectorAll(sel)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
  const hit = (a, list) => list.some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);
  const names = boxes('.hosp .name');
  const rings = [...document.querySelectorAll('.lbl-ring')];
  for (const r of rings) if (hit(r.getBoundingClientRect(), names)) r.classList.add('clash');
  const ringBoxes = rings.filter((r) => !r.classList.contains('clash')).map((r) => r.getBoundingClientRect());
  const kept = [];
  for (const s of document.querySelectorAll('.story')) {
    if (s.classList.contains('keep-note')) { kept.push(s.querySelector('.t').getBoundingClientRect()); continue; }
    const b = s.querySelector('.t').getBoundingClientRect();
    if (hit(b, names) || hit(b, ringBoxes) || hit(b, kept)) s.classList.add('clash'); else kept.push(b);
  }
}
function fitSpace(space, duration) {
  map.fitBounds(space === 'time' ? D.dialBounds : REGION_BOUNDS, { padding: fitPadding(), duration, maxZoom: 11 });
}
function switchSpace(space) {
  if (space === state.space || state.morphing) { setContextForSpace(state.space); return; }
  const from = state.space;
  hideTip(); setHover(null);
  if (state.playing) pause();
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
  // The 30- and 60-minute lines exist only in the move: on the way to the time map they
  // fade in as irregular outlines and settle onto the rings; on the way back they leave
  // the rings, take their real shape and fade out, so the ordinary map ends clean.
  for (const l of D.ISO) {
    items.unshift({ from: from === 'time' ? l.ts : l.coords, to: space === 'time' ? l.ts : l.coords, people: 0, color: ISO_INK,
      alpha: 0.9, width: 1, dash: l.minutes === 60 ? [3, 2.5] : null, fade: space === 'time' ? 'in' : 'out' });
  }
  const dots = D.S.filter((s) => s.population > 0).map((s) => ({ from: from === 'time' ? s.ts : s.geo, to: space === 'time' ? s.ts : s.geo }));
  // travellers still on the road ride along, slightly larger
  if (T < state.max) {
    for (const s of D.travellers) {
      const a = travellerAt(D.F, s, T, from), b = travellerAt(D.F, s, T, space);
      if (a && b) dots.push({ from: a, to: b, big: true });
    }
  }
  // layers with plain opacities are faded to 0; layers whose opacity depends on feature-state
  // are hidden by visibility instead (swapping their expression for a constant mid-flight
  // confuses MapLibre's paint buffers)
  const hide = [['flows-part', 'line-opacity'], ['sett-dots', 'circle-opacity'], ['sett-dots', 'circle-stroke-opacity'], ['sel-ring', 'circle-stroke-opacity']];
  const saved = hide.map(([l, p]) => map.getPaintProperty(l, p));
  hide.forEach(([l, p]) => map.setPaintProperty(l, p, 0));
  const hideVis = ['flows', 'hl', 'hl-case', 'hl-ghost', 'trav-dots'];
  const savedVis = hideVis.map((l) => map.getLayoutProperty(l, 'visibility') ?? 'visible');
  hideVis.forEach((l) => map.setLayoutProperty(l, 'visibility', 'none'));
  state.space = space;
  let dataReady = false, animDone = false;
  const finish = () => {
    if (!dataReady || !animDone) return;
    hide.forEach(([l, p], i) => map.setPaintProperty(l, p, saved[i] ?? 1));
    hideVis.forEach((l, i) => map.setLayoutProperty(l, 'visibility', l.startsWith('hl') ? (state.sel ? 'visible' : 'none') : savedVis[i]));
    for (const v of movers) v.m.setLngLat(space === 'time' ? v.ts : v.geo);
    requestAnimationFrame(declutter);
    map.once('render', () => requestAnimationFrame(() => { morph.api.hide(); state.morphing = false; }));
    map.triggerRepaint();
  };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const DURATION = 1300;
  swapSources(space);
  // context fades, the markers ride along with the morph, the camera reframes at the same pace
  const keep = movers.map((v) => v.m.getLngLat());
  // rings appear as the lines arrive on them
  setContextForSpace(space, { ringsLater: space === 'time' });
  if (space === 'time') setTimeout(() => { if (state.space === 'time') setRings(true); }, DURATION * 0.7);
  movers.forEach((v, i) => v.m.setLngLat(keep[i]));
  fitSpace(space, DURATION);
  morph.api.run({
    items, dots, duration: DURATION,
    onFrame: (t) => { for (const v of movers) v.m.setLngLat(space === 'time' ? lerp(v.geo, v.ts, t) : lerp(v.ts, v.geo, t)); },
    onDone: () => { animDone = true; map.once('idle', () => { dataReady = true; finish(); }); map.triggerRepaint(); },
  });
  dataReady = false;
}

// ---------- layout ----------
function fitPadding(extra = 24) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const rect = (id) => $(id).getBoundingClientRect();
  if (phone.matches) {
    const top = rect('titleblock').bottom + 8;
    const bottom = vh - rect('timestrip').top + 16;
    return { top, bottom, left: 10, right: 10 };
  }
  const strip = rect('timestrip');
  let left = Math.max(rect('titleblock').right, rect('key').right) + 16;
  let right = vw - rect('areas').left + 12;
  let bottom = vh - strip.top + 12;
  if (vw - left - right < 420) {   // middle widths: let the panels overlap the map edge
    left = rect('key').right + 8;
    right = 24;
    bottom = vh - Math.min(strip.top, rect('areas').top) + 8;
  }
  const top = Math.max(extra, $('find-btn').getBoundingClientRect().bottom + 10);
  return { top, bottom, left, right };
}

// ---------- finder & popovers ----------
function closePopovers() {
  $('find-pop').hidden = true;
  document.body.classList.remove('find-open');
  $('find-btn').setAttribute('aria-expanded', 'false');
  $('chip-find').setAttribute('aria-expanded', 'false');
  $('key').classList.remove('open');
  $('chip-key').setAttribute('aria-expanded', 'false');
  $('credit').classList.remove('open');
  $('credit-toggle').setAttribute('aria-expanded', 'false');
}
function toggleFind(btn) {
  const open = $('find-pop').hidden;
  closePopovers();
  if (open) {
    $('find-pop').hidden = false;
    document.body.classList.add('find-open');
    btn.setAttribute('aria-expanded', 'true');
    $('find').focus();
  }
}
function wireFinder() {
  const list = $('settlement-list');
  const frag = document.createDocumentFragment();
  const byLabel = new Map();
  for (const s of D.S.filter((x) => x.population > 0).sort((a, b) => a.name_latin.localeCompare(b.name_latin))) {
    let label = `${s.name_latin} (${s.name}), ${s.municipality_latin}`;
    if (byLabel.has(label)) label += ` #${s.code}`;
    byLabel.set(label, s.sid);
    const o = document.createElement('option'); o.value = label; frag.append(o);
  }
  list.append(frag);
  const norm = (x) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ς/g, 'σ').trim();
  $('find-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = $('find').value.trim();
    let sid = byLabel.get(q);
    if (sid == null && q) {
      const nq = norm(q);
      const pool = D.S.filter((s) => s.population > 0);
      // everyday spellings often drop the formal final -n / -s (Amyntaio, Argos Orestiko)
      const loose = (x) => norm(x).replace(/[νςσns]$/, '');
      const lq = loose(q);
      let c = pool.filter((s) => norm(s.name_latin) === nq || norm(s.name) === nq);
      if (!c.length) c = pool.filter((s) => loose(s.name_latin) === lq || loose(s.name) === lq);
      if (!c.length) c = pool.filter((s) => loose(s.name_latin).startsWith(lq) || loose(s.name).startsWith(lq));
      if (c.length) sid = c.sort((a, b) => b.population - a.population)[0].sid;
    }
    const msg = $('find-msg');
    if (sid == null) { msg.textContent = q ? `Can't find “${q}”. Try the Greek spelling.` : 'Type a name in Greek or English letters.'; return; }
    msg.textContent = 'Type a name in Greek or English letters.';
    closePopovers();
    selectSettlement(sid, { fly: true });
  });
}

// ---------- village and town names, appearing as the map zooms in ----------
// Larger places first: towns from zoom 9, villages progressively, every inhabited place from
// about zoom 10.6. Names are plain DOM text (no map fonts are loaded), placed to the right of the
// dot and dropped where they would run into another name, a hospital label, a village note
// or one of the panels.
function setupVillageNames() {
  const skip = new Set([...STORIES.map((st) => st.gr)]);
  const hospNames = new Set(D.hosp.keys());
  const places = D.S.filter((s) => s.population > 0 && !skip.has(s.name))
    .filter((s) => !hospNames.has(s.name_latin) && s.name_latin !== 'Ptolemais')   // the hospital label already names these towns
    .map((s) => ({ s, text: s.name_latin }))   // English letters: the census name, transliterated
    .sort((a, b) => b.s.population - a.s.population);
  const layer = el('div', 'vnames geo-only');
  layer.setAttribute('aria-hidden', 'true');
  map.getContainer().append(layer);
  const spans = new Map();
  const minPop = (z) => (z < 9 ? Infinity : z < 9.6 ? 1500 : z < 10.1 ? 400 : z < 10.6 ? 100 : 1);
  let queued = false;
  const draw = () => {
    queued = false;
    const z = map.getZoom(), need = minPop(z);
    const W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
    const base = map.getContainer().getBoundingClientRect();
    // boxes already taken by hospital labels and village notes
    const taken = [...document.querySelectorAll('#map .hosp, #map .story, #titleblock, .tools, #key, #areas, #timestrip, .chips')].filter((e) => e.getClientRects().length).map((e) => {
      const r = e.getBoundingClientRect(); return [r.left - base.left - 2, r.top - base.top - 2, r.right - base.left + 2, r.bottom - base.top + 2];
    });
    const shown = new Set();
    if (need !== Infinity && !document.body.classList.contains('space-time')) {
      for (const p of places) {
        if (p.s.population < need) break;
        const pt = map.project(p.s.geo);
        if (pt.x < -20 || pt.y < -10 || pt.x > W + 20 || pt.y > H + 10) continue;
        const w = p.text.length * 6.1 + 4, box = [pt.x + 4, pt.y - 8, pt.x + 6 + w, pt.y + 7];
        if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
        taken.push(box);
        let sp = spans.get(p.s.sid);
        if (!sp) { sp = el('span', p.s.population >= 1500 ? 'vname town' : 'vname', p.text); spans.set(p.s.sid, sp); layer.append(sp); }
        sp.style.transform = `translate(${(pt.x + 6).toFixed(1)}px, ${(pt.y - 8).toFixed(1)}px)`;
        sp.hidden = false;
        shown.add(p.s.sid);
        if (shown.size >= 160) break;
      }
    }
    for (const [sid, sp] of spans) if (!shown.has(sid)) sp.hidden = true;
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  map.on('move', schedule);
  map.on('moveend', schedule);
  new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  schedule();
}

// ---------- headline ----------
// The headline paragraph was removed at the owner's request; only the short
// 'what this counts' note is copied into the phone sheet.
function writeHeadline() {
  $('more-counts').textContent = $('counts').textContent;
}

// ---------- boot ----------
async function boot() {
  const bar = $('progress').querySelector('i');
  let raw;
  try {
    raw = await loadCore((f) => { bar.style.width = `${Math.round(f * 85)}%`; });
  } catch (err) {
    $('counter').textContent = `The data could not be loaded (${err.message}). If you opened the file directly, serve the folder over HTTP instead.`;
    return;
  }
  D = prepare(raw, { tall: phone.matches });
  prepareJourneys(D);
  lakesFC = raw.lakes;
  state.max = Math.ceil(D.summary.slider_max);
  state.T = state.max;

  document.querySelector('[data-k="populated"]').textContent = String(D.S.filter((s) => s.population > 0).length);
  document.querySelector('[data-k="kmpm"]').textContent = D.kmPerMin.toFixed(2);
  document.querySelector('[data-k="generated"]').textContent = D.summary.generated;
  renderSources($('sources'), D.summary.sources);
  writeHeadline();
  renderSwatches($('swatches'), document.querySelector('.phone-ramp'));
  areasUI = makeAreas([$('areas'), document.querySelector('.areas.in-sheet')], D);

  const slider = $('slider');
  slider.max = String(state.max);
  slider.value = String(state.max);
  $('ticks').replaceChildren(...[0, 15, 30, 45, 60, 90].map((m) => {
    const t = el('span', null, m === 90 ? '90 min' : String(m));
    t.style.left = `${(m / state.max) * 100}%`;
    return t;
  }));
  spark = makeSpark($('spark'), D, state.max);

  map = new maplibregl.Map({
    container: 'map',
    style: buildStyle(raw),
    bounds: REGION_BOUNDS,
    fitBoundsOptions: { padding: fitPadding(24) },
    minZoom: 5.5, maxZoom: 13.5,
    maxBounds: [[16.5, 37], [26.5, 44]],
    attributionControl: false,
    dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
    renderWorldCopies: false, fadeDuration: 0,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  const morphCanvas = $('morph');
  map.getCanvasContainer().insertBefore(morphCanvas, map.getCanvas().nextSibling);
  morph.api = createMorph(map, morphCanvas);

  map.on('load', () => {
    bar.style.width = '100%';
    $('progress').classList.add('done');
    addMarkers();
    wireMapEvents();
    applyT();
    renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital);
    document.body.classList.toggle('z9', map.getZoom() >= 9);
    if (!reduceMotion.matches) $('play').classList.add('pulse');
  });

  // controls
  slider.addEventListener('input', () => { if (state.playing) pause(); setT(parseFloat(slider.value), { fromSlider: true }); });
  slider.addEventListener('change', announce);
  slider.addEventListener('keydown', (ev) => {
    if (!ev.shiftKey || !['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown'].includes(ev.key)) return;
    ev.preventDefault();
    if (state.playing) pause();
    setT(Math.round(state.T) + (ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 5 : -5));
    announce();
  });
  $('play').addEventListener('click', play);
  $('sel-clear').addEventListener('click', clearSelection);
  // browsers may restore a radio's state on reload; the page always starts on the map
  document.querySelectorAll('input[name="space"]').forEach((r) => {
    r.checked = r.value === 'geo';
    r.addEventListener('change', () => { if (r.checked) switchSpace(r.value); });
  });
  $('chip-space').addEventListener('click', () => switchSpace(state.space === 'time' ? 'geo' : 'time'));
  $('find-btn').addEventListener('click', () => toggleFind($('find-btn')));
  $('chip-find').addEventListener('click', () => toggleFind($('chip-find')));
  $('chip-key').addEventListener('click', () => {
    const open = !$('key').classList.contains('open');
    closePopovers();
    $('key').classList.toggle('open', open);
    $('chip-key').setAttribute('aria-expanded', String(open));
    if (open) renderWidthLegend($('width-legend'), map.getZoom(), D.peopleMax, D.peopleMaxHospital);
  });
  $('credit-toggle').addEventListener('click', () => {
    const open = !$('credit').classList.contains('open');
    $('credit').classList.toggle('open', open);
    $('credit-toggle').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('keydown', (ev) => {
    if (document.querySelector('dialog[open]')) return;
    if (ev.key === 'Escape') {
      if (!$('find-pop').hidden || $('key').classList.contains('open')) { closePopovers(); return; }
      if (state.sel) clearSelection();
      return;
    }
    if ((ev.key === ' ' || ev.key === 'k' || ev.key === 'K') && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const t = ev.target;
      const tag = t?.tagName;
      const typing = (tag === 'INPUT' && t.type !== 'range' && t.type !== 'radio') || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable;
      if (typing || tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') return;
      ev.preventDefault();
      play();
    }
  });
  wireDialog($('about'), [$('open-about'), ...document.querySelectorAll('[data-open-about]')]);
  let tablesDone = false;
  wireDialog($('data'), [$('open-data'), ...document.querySelectorAll('[data-open-data]')], () => { if (!tablesDone) { renderTables(D); tablesDone = true; } });
  wireDialog($('more'), [$('chip-more')], closePopovers);
  wireCsv(D);
  wireFinder();
  // test hook, only with ?debug in the address
  if (new URLSearchParams(location.search).has('debug')) window.__roads = { map, D, state, setT, switchSpace, selectSettlement, selectHospital, selectLine, play, pause };
}

boot();
