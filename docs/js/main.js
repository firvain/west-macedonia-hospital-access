// Roads to the hospital: map wiring.
import * as maplibregl from '../vendor/maplibre-gl/maplibre-gl.mjs';
import { loadCore, loadIsochrones, prepare, routeFrom, catchmentOf, routeLengthKm, partialCoords, ringCoords, ringTop } from './data.js';
import { widthExpr, colorExpr, colorAt, fmt, fmt1, pct } from './scales.js';
import { el, showTip, hideTip, nameNode, makeCurve, renderWidthLegend, renderUnitBars, wireDialog, renderSources, renderTables } from './ui.js';
import { createMorph } from './morph.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const phone = window.matchMedia('(max-width: 720px)');
const RING_MINUTES = [15, 30, 45, 60];
const ANNOTATIONS = [
  { text: 'Grammos', at: [20.92, 40.53] },
  { text: 'Pindus', at: [21.00, 40.02] },
  { text: 'Prespa', at: [21.05, 40.90] },
];

const state = {
  T: 0, max: 0, space: 'geo', playing: false, raf: 0,
  sel: null,           // { type, fids:Set, ... }
  hoverFid: null, hoverSid: null,
  morphing: false,
};

let map, D, curve;
const empty = { type: 'FeatureCollection', features: [] };

// ---------- GeoJSON builders ----------
function flowsFC(space) {
  return {
    type: 'FeatureCollection',
    features: D.order.map((fid) => {
      const f = D.F[fid];
      return {
        type: 'Feature', id: fid,
        properties: { fid, people: f.people, t0: f.t0, t1: f.t1 },
        geometry: { type: 'LineString', coordinates: space === 'time' ? f.ts : f.coords },
      };
    }),
  };
}
function partialFC() {
  const T = state.T, feats = [];
  if (T < state.max) {
    for (const fid of D.order) {
      const f = D.F[fid];
      if (T < f.t0 || T >= f.t1) continue;
      const c = partialCoords(f, T, state.space);
      if (!c || c.length < 2) continue;
      feats.push({ type: 'Feature', id: fid, properties: { fid, people: f.people, t0: f.t0, t1: f.t1, part: 1 },
        geometry: { type: 'LineString', coordinates: c } });
    }
  }
  return { type: 'FeatureCollection', features: feats };
}
function settFC(space) {
  return {
    type: 'FeatureCollection',
    features: D.S.filter((s) => s.population > 0).map((s) => ({
      type: 'Feature', id: s.sid,
      properties: { sid: s.sid, minutes: s.minutes },
      geometry: { type: 'Point', coordinates: space === 'time' ? s.ts : s.geo },
    })),
  };
}
function ringsFC() {
  const feats = [];
  for (const h of D.hosp.values()) {
    if (!h.in_region) continue;
    for (const m of RING_MINUTES) {
      feats.push({ type: 'Feature', properties: { m }, geometry: { type: 'LineString', coordinates: ringCoords(h.node, m, D.kmPerMin) } });
    }
  }
  return { type: 'FeatureCollection', features: feats };
}

// ---------- style ----------
function buildStyle(raw) {
  const flowPaint = {
    'line-color': colorExpr(),
    'line-width': widthExpr(),
    'line-opacity': 1,
    'line-opacity-transition': { duration: 0 },
  };
  const hoverColor = ['case', ['boolean', ['feature-state', 'hover'], false], '#ffffff', colorExpr()];
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' };
  return {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      region: { type: 'geojson', data: raw.region },
      units: { type: 'geojson', data: raw.units },
      lakes: { type: 'geojson', data: raw.lakes },
      iso: { type: 'geojson', data: empty },
      rings: { type: 'geojson', data: ringsFC() },
      flows: { type: 'geojson', data: flowsFC('geo') },
      part: { type: 'geojson', data: empty },
      sett: { type: 'geojson', data: settFC('geo') },
      selpt: { type: 'geojson', data: empty },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#0b0e12' } },
      { id: 'region-fill', type: 'fill', source: 'region', paint: { 'fill-color': '#131920', 'fill-opacity': 1, 'fill-opacity-transition': { duration: 700 } } },
      { id: 'iso-fill', type: 'fill', source: 'iso', layout: { visibility: 'none' }, paint: {
        'fill-color': '#c9d3de',
        'fill-opacity': ['match', ['get', 'band'], 0, 0.0, 1, 0.025, 2, 0.05, 3, 0.075, 4, 0.1, 0.13],
        'fill-opacity-transition': { duration: 400 },
      } },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#0d2230', 'fill-outline-color': '#1c3a4c', 'fill-opacity': 1, 'fill-opacity-transition': { duration: 700 } } },
      { id: 'units-line', type: 'line', source: 'units', paint: { 'line-color': '#323d4a', 'line-width': 1, 'line-opacity': 1, 'line-opacity-transition': { duration: 700 } } },
      { id: 'region-line', type: 'line', source: 'region', paint: { 'line-color': '#56626f', 'line-width': 1.3, 'line-opacity': 1, 'line-opacity-transition': { duration: 700 } } },
      { id: 'rings', type: 'line', source: 'rings', paint: {
        'line-color': '#4a5563', 'line-width': ['match', ['get', 'm'], 30, 1.1, 60, 1.1, 0.7],
        'line-dasharray': [2, 3], 'line-opacity': 0, 'line-opacity-transition': { duration: 700 },
      } },
      { id: 'flows-glow', type: 'line', source: 'flows', layout: lineLayout, paint: {
        'line-color': colorExpr(), 'line-width': widthExpr(4, 1.4), 'line-blur': 5, 'line-opacity': 0.13,
        'line-opacity-transition': { duration: 0 },
      } },
      { id: 'flows', type: 'line', source: 'flows', layout: lineLayout, paint: { ...flowPaint, 'line-color': hoverColor } },
      { id: 'flows-part', type: 'line', source: 'part', layout: lineLayout, paint: flowPaint },
      { id: 'flows-hl-halo', type: 'line', source: 'flows', layout: { ...lineLayout, visibility: 'none' }, paint: {
        'line-color': '#fff6ea', 'line-width': widthExpr(5), 'line-blur': 4, 'line-opacity': 0.28,
      } },
      { id: 'flows-hl', type: 'line', source: 'flows', layout: { ...lineLayout, visibility: 'none' }, paint: { ...flowPaint, 'line-color': hoverColor } },
      { id: 'sett-dots', type: 'circle', source: 'sett', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 1.2, 8, 1.8, 10, 2.8, 13, 4.2],
        'circle-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ffffff', '#d6dce3'],
        'circle-stroke-color': '#0b0e12', 'circle-stroke-width': ['case', ['boolean', ['feature-state', 'hover'], false], 2, 0.6],
        'circle-opacity': 0.85, 'circle-stroke-opacity': 0.85,
        'circle-opacity-transition': { duration: 0 }, 'circle-stroke-opacity-transition': { duration: 0 },
      } },
      { id: 'sel-ring', type: 'circle', source: 'selpt', paint: {
        'circle-radius': 7, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2,
      } },
      // invisible, generous hit targets
      { id: 'flows-hit', type: 'line', source: 'flows', layout: lineLayout, paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': widthExpr(12) } },
      { id: 'sett-hit', type: 'circle', source: 'sett', paint: { 'circle-radius': 10, 'circle-opacity': 0, 'circle-color': '#000' } },
    ],
  };
}

// ---------- slider / time ----------
let popSorted = null; // [minutes[], cumulative population[]]
function reachedAt(T) {
  const [mins, cum] = popSorted;
  let lo = 0, hi = mins.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (mins[mid] <= T + 1e-9) lo = mid + 1; else hi = mid; }
  return lo ? cum[lo - 1] : 0;
}
const minutesText = (T) => (Math.abs(T - Math.round(T)) < 0.05 ? String(Math.round(T)) : fmt1(T));

function counterText(T) {
  const n = reachedAt(T), total = D.summary.total_population;
  const share = n / total;
  return { n, share, shareText: share >= 0.9995 && n < total ? '>99.9%' : pct(share, share < 0.995 || n === total ? 1 : 2).replace('100.0%', '100%') };
}

let pending = false;
function setT(T, { fromSlider = false } = {}) {
  state.T = Math.max(0, Math.min(state.max, T));
  if (!fromSlider) $('slider').value = state.T;
  if (!pending) { pending = true; requestAnimationFrame(applyT); }
}
function applyT() {
  pending = false;
  const T = state.T;
  const full = ['<=', ['get', 't1'], T];
  map.setFilter('flows', full);
  map.setFilter('flows-glow', full);
  map.setFilter('flows-hit', full);
  map.setFilter('sett-dots', ['<=', ['get', 'minutes'], T]);
  map.setFilter('sett-hit', ['<=', ['get', 'minutes'], T]);
  updateHlFilter();
  map.getSource('part').setData(partialFC());
  const c = counterText(T);
  $('c-people').textContent = fmt(c.n);
  $('c-share').textContent = c.shareText;
  $('c-min').textContent = minutesText(T);
  $('slider').setAttribute('aria-valuetext', `${minutesText(T)} minutes: ${fmt(c.n)} residents, ${c.shareText}, can reach a hospital`);
  curve.set(T);
}
function announce() {
  const c = counterText(state.T);
  $('counter-live').textContent = `${fmt(c.n)} residents (${c.shareText}) can reach a hospital within ${minutesText(state.T)} minutes.`;
}

function play() {
  if (state.playing) { pause(); return; }
  state.playing = true;
  const btn = $('play');
  btn.setAttribute('aria-pressed', 'true');
  btn.setAttribute('aria-label', 'Pause');
  setT(0);
  if (reduceMotion.matches) {
    // Discrete steps instead of continuous motion.
    const step = () => {
      if (!state.playing) return;
      const next = Math.min(state.max, Math.floor(state.T / 10) * 10 + 10);
      setT(next);
      if (next >= state.max) { stop(); return; }
      state.raf = setTimeout(step, 900);
    };
    state.raf = setTimeout(step, 900);
    return;
  }
  const minPerSec = state.max / 14;
  let last = performance.now();
  const tick = (now) => {
    if (!state.playing) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const next = state.T + dt * minPerSec;
    if (next >= state.max) { setT(state.max); stop(); return; }
    setT(next);
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}
function pause() {
  state.playing = false;
  cancelAnimationFrame(state.raf); clearTimeout(state.raf);
  const btn = $('play');
  btn.setAttribute('aria-pressed', 'false');
  btn.setAttribute('aria-label', 'Play: grow the network outward from the hospitals');
  announce();
}
const stop = pause;

// ---------- selection ----------
function updateHlFilter() {
  if (!state.sel) return;
  const f = ['all', ['in', ['get', 'fid'], ['literal', [...state.sel.fids]]], ['<=', ['get', 't1'], state.T]];
  map.setFilter('flows-hl', f);
  map.setFilter('flows-hl-halo', f);
}
function setDim(on) {
  const o = on ? 0.2 : 1;
  map.setPaintProperty('flows', 'line-opacity', o);
  map.setPaintProperty('flows-part', 'line-opacity', o);
  map.setPaintProperty('flows-glow', 'line-opacity', on ? 0.03 : 0.13);
  map.setPaintProperty('sett-dots', 'circle-opacity', on ? 0.3 : 0.85);
  map.setPaintProperty('sett-dots', 'circle-stroke-opacity', on ? 0.3 : 0.85);
  map.setLayoutProperty('flows-hl', 'visibility', on ? 'visible' : 'none');
  map.setLayoutProperty('flows-hl-halo', 'visibility', on ? 'visible' : 'none');
}
function setSelPoint(s) {
  map.getSource('selpt').setData(s ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: state.space === 'time' ? s.ts : s.geo } }] } : empty);
}

function selectSettlement(sid, { fly = false } = {}) {
  const s = D.S[sid];
  if (!s || s.startFid < 0) return;
  const fids = routeFrom(D.F, s.startFid);
  state.sel = { type: 'settlement', sid, fids: new Set(fids) };
  if (state.T < s.minutes) { pause(); setT(state.max); }
  updateHlFilter(); setDim(true); setSelPoint(s);
  const km = routeLengthKm(D.F, fids);
  const h = D.hosp.get(s.hospital);
  const body = $('sel-body');
  const n = el('div', 's-name', s.name_latin);
  n.append(' ', el('span', 'gr', s.name));
  const p1 = el('p');
  p1.append(el('strong', null, `${fmt1(s.minutes)} min`), ` to ${s.hospital} hospital, about `, el('strong', null, `${Math.round(km)} km`), ' by road.');
  const p2 = el('p', null, `${fmt(s.population)} residents · ${s.municipality_latin} (${s.municipality}), ${s.unit} regional unit${h && !h.in_region ? ' · the hospital is outside the region' : ''}.`);
  body.replaceChildren(n, p1, p2);
  $('selection').hidden = false;
  if (fly) {
    const pts = fids.flatMap((fid) => (state.space === 'time' ? D.F[fid].ts : D.F[fid].coords));
    const b = pts.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(pts[0], pts[0]));
    map.fitBounds(b, { padding: mapPadding(60), maxZoom: 11, duration: reduceMotion.matches ? 0 : 900 });
  }
}
function selectLine(fid) {
  const f = D.F[fid];
  const fids = catchmentOf(D.F, fid);
  state.sel = { type: 'line', fid, fids: new Set(fids) };
  updateHlFilter(); setDim(true); setSelPoint(null);
  const upstream = new Set(fids);
  const nSett = D.S.filter((s) => s.startFid >= 0 && upstream.has(s.startFid)).length;
  const n = el('div', 's-name', `${fmt(f.people)} residents use this stretch`);
  const p1 = el('p');
  p1.append(`They come from ${nSett} settlement${nSett === 1 ? '' : 's'} upstream and are `, el('strong', null, `${fmt1(f.t0)}–${fmt1(f.t1)} min`), ` from ${f.hospital} hospital.`);
  $('sel-body').replaceChildren(n, p1);
  $('selection').hidden = false;
}
function selectHospital(label) {
  const h = D.hosp.get(label);
  const fids = D.F.filter((f) => f.hospital === label).map((f) => f.fid);
  state.sel = { type: 'hospital', label, fids: new Set(fids) };
  updateHlFilter(); setDim(true); setSelPoint(null);
  const n = el('div', 's-name', `${label} hospital`);
  n.append(' ', el('span', 'gr', h.name));
  const p1 = el('p');
  p1.append(el('strong', null, fmt(h.residents)), ` residents in ${h.settlements} settlements have it as their nearest hospital; their population-weighted mean drive is `, el('strong', null, `${fmt1(h.mean_minutes)} min`), '.');
  $('sel-body').replaceChildren(n, p1);
  $('selection').hidden = false;
}
function clearSelection() {
  if (!state.sel) return;
  state.sel = null;
  setDim(false); setSelPoint(null);
  $('selection').hidden = true;
}

// ---------- hover / tap ----------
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
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pick(point) {
  const box = [[point.x - 12, point.y - 12], [point.x + 12, point.y + 12]];
  const ss = map.queryRenderedFeatures(box, { layers: ['sett-hit'] });
  if (ss.length) {
    // nearest settlement to the pointer
    let best = null, bd = Infinity;
    for (const f of ss) {
      const p = map.project(f.geometry.coordinates);
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bd) { bd = d; best = f; }
    }
    if (bd <= 11) return { kind: 'sett', id: best.properties.sid };
  }
  const fs = map.queryRenderedFeatures(box, { layers: ['flows-hit'] });
  if (!fs.length) return null;
  const z = map.getZoom();
  let best = null, bd = Infinity;
  const seen = new Set();
  for (const f of fs) {
    const fid = f.properties.fid;
    if (seen.has(fid)) continue;
    seen.add(fid);
    const F = D.F[fid];
    const c = state.space === 'time' ? F.ts : F.coords;
    let d = Infinity;
    let prev = map.project(c[0]);
    for (let i = 1; i < c.length; i++) {
      const cur = map.project(c[i]);
      d = Math.min(d, distToSeg(point.x, point.y, prev.x, prev.y, cur.x, cur.y));
      prev = cur;
    }
    // prefer the line whose edge is nearest; thin lines win ties over thick ones
    const half = Math.min(8, (F.people > 0 ? Math.sqrt(F.people / 79236) * 6 * Math.pow(1.6, z - 8) : 0) / 2);
    const score = d - half;
    if (score < bd) { bd = score; best = fid; }
  }
  return best == null ? null : { kind: 'flow', id: best };
}

function tipForFlow(fid) {
  const f = D.F[fid];
  const nodes = [];
  if (f.cls === 'access') {
    const s = D.S.find((x) => x.code === f.code);
    nodes.push(el('div', 't-big', `${fmt(f.people)} resident${f.people === 1 ? '' : 's'}`));
    nodes.push(el('div', null, `walk from ${s ? s.name_latin : 'the settlement'} to the nearest road, on the way to ${f.hospital} hospital; ${fmt1(f.t0)}–${fmt1(f.t1)} minutes away.`));
  } else {
    const head = el('div');
    const key = el('span', 't-key'); key.style.background = colorAt((f.t0 + f.t1) / 2);
    head.append(key, el('span', 't-big', fmt(f.people)), ` resident${f.people === 1 ? ' uses' : 's use'} this road to reach ${f.hospital} hospital; ${fmt1(f.t0)}–${fmt1(f.t1)} minutes away.`);
    nodes.push(head);
  }
  const traced = state.sel?.type === 'line' && state.sel.fid === fid;
  nodes.push(el('div', 't-hint', traced ? 'Their routes are highlighted. Tap or click elsewhere to clear.' : 'Click to show where they come from.'));
  return nodes;
}
function tipForSett(sid) {
  const s = D.S[sid];
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', null, k), el('dd', null, v));
  row('Residents', fmt(s.population));
  row('Drive', `${fmt1(s.minutes)} min to ${s.hospital} hospital`);
  row('Municipality', `${s.municipality_latin} (${s.municipality})`);
  row('Unit', s.unit);
  const traced = state.sel?.type === 'settlement' && state.sel.sid === sid;
  return [nameNode(s.name_latin, s.name), dl, el('div', 't-hint', traced ? 'Route highlighted. Tap or click elsewhere to clear.' : 'Click to trace its route.')];
}
function tipForHospital(h) {
  const nodes = [nameNode(`${h.label} hospital`, null), el('div', 'gr', h.name)];
  nodes[1].style.marginBottom = '4px';
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', null, k), el('dd', null, v));
  row('Residents served', `${fmt(h.residents)} (${pct(h.residents / D.summary.total_population)} of the region)`);
  row('Settlements', String(h.settlements));
  row('Mean drive', `${fmt1(h.mean_minutes)} min (population-weighted)`);
  if (!h.in_region) row('Location', 'outside Western Macedonia');
  return [...nodes, dl];
}

function wireMapEvents() {
  const canvas = map.getCanvas();
  let hoverQueued = null;
  map.on('mousemove', (e) => {
    if (state.morphing) return;
    hoverQueued = e;
    requestAnimationFrame(() => {
      if (!hoverQueued) return;
      const ev = hoverQueued; hoverQueued = null;
      const hit = pick(ev.point);
      if (!hit) { setHover(null); hideTip(); canvas.style.cursor = ''; return; }
      setHover(hit.kind, hit.id);
      canvas.style.cursor = 'pointer';
      const { clientX, clientY } = ev.originalEvent;
      showTip(hit.kind === 'sett' ? tipForSett(hit.id) : tipForFlow(hit.id), clientX, clientY);
    });
  });
  map.getContainer().addEventListener('mouseleave', () => { hoverQueued = null; setHover(null); hideTip(); });
  map.on('click', (e) => {
    if (state.morphing) return;
    const hit = pick(e.point);
    if (!hit) { clearSelection(); hideTip(); setHover(null); return; }
    if (hit.kind === 'sett') selectSettlement(hit.id); else selectLine(hit.id);
    // On touch screens the selection card in the panel carries the details, so no
    // tooltip is left floating over the map.
    if (matchMedia('(hover: none)').matches) { hideTip(); setHover(null); }
    else showTip(hit.kind === 'sett' ? tipForSett(hit.id) : tipForFlow(hit.id), e.originalEvent.clientX, e.originalEvent.clientY);
  });
  map.on('movestart', () => { if (matchMedia('(hover: none)').matches) hideTip(); });
  map.on('zoom', () => renderWidthLegend($('width-legend'), map.getZoom()));
}

// ---------- DOM markers ----------
function addMarkers() {
  const hs = [...D.hosp.values()].filter((h) => h.in_region || h.residents > 0)
    .sort((a, b) => (b.in_region - a.in_region) || (b.residents - a.residents));
  for (const h of hs) {
    const b = el('button', h.in_region ? 'hosp' : 'hosp out');
    b.type = 'button';
    b.setAttribute('aria-label', `${h.label} hospital: ${fmt(h.residents)} residents served, mean drive ${fmt1(h.mean_minutes)} minutes. Activate to highlight its catchment.`);
    const sym = el('span', 'sym'); sym.setAttribute('aria-hidden', 'true');
    b.append(sym);
    if (h.in_region) { const nm = el('span', 'name', h.label); nm.setAttribute('aria-hidden', 'true'); b.append(nm); }
    const show = () => { const r = sym.getBoundingClientRect(); showTip(tipForHospital(h), r.right + 4, r.top + r.height / 2 - 10); };
    b.addEventListener('mouseenter', show);
    b.addEventListener('focus', show);
    b.addEventListener('mouseleave', hideTip);
    b.addEventListener('blur', hideTip);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); selectHospital(h.label); show(); });
    new maplibregl.Marker({ element: b, anchor: h.in_region ? 'left' : 'center', offset: h.in_region ? [-9, 0] : [0, 0] })
      .setLngLat(h.node).addTo(map);
  }
  for (const a of ANNOTATIONS) {
    const w = el('div'); w.setAttribute('aria-hidden', 'true'); w.append(el('div', 'annot', a.text));
    new maplibregl.Marker({ element: w, anchor: 'center' }).setLngLat(a.at).addTo(map);
  }
  // ring labels south of Grevena, where the time-space view has open space
  const g = D.hosp.get('Grevena');
  for (const m of RING_MINUTES) {
    const w = el('div'); w.setAttribute('aria-hidden', 'true'); w.append(el('div', 'ring-label', m === 60 ? '60 min' : String(m)));
    const top = ringTop(g.node, m, D.kmPerMin);
    new maplibregl.Marker({ element: w, anchor: 'center' }).setLngLat([g.node[0], 2 * g.node[1] - top[1]]).addTo(map);
  }
}

// ---------- geography <-> time-space ----------
const morph = { api: null };
function setContextForSpace(space) {
  const t = space === 'time';
  map.setPaintProperty('region-fill', 'fill-opacity', t ? 0.35 : 1);
  map.setPaintProperty('lakes', 'fill-opacity', t ? 0 : 1);
  map.setPaintProperty('units-line', 'line-opacity', t ? 0 : 1);
  map.setPaintProperty('region-line', 'line-opacity', t ? 0.25 : 1);
  map.setPaintProperty('rings', 'line-opacity', t ? 1 : 0);
  map.setLayoutProperty('iso-fill', 'visibility', !t && $('iso-toggle').checked ? 'visible' : 'none');
  document.body.classList.toggle('space-time', t);
  $('iso-toggle').disabled = t;
}
function swapSources(space) {
  map.getSource('flows').setData(flowsFC(space));
  map.getSource('sett').setData(settFC(space));
  map.getSource('part').setData(partialFC());
  if (state.sel?.type === 'settlement') setSelPoint(D.S[state.sel.sid]);
}
function switchSpace(space) {
  if (space === state.space || state.morphing) return;
  const from = state.space;
  hideTip(); setHover(null);
  if (state.playing) pause();
  if (reduceMotion.matches) {
    state.space = space;
    swapSources(space); setContextForSpace(space);
    return;
  }
  state.morphing = true;
  const T = state.T;
  const sel = state.sel?.fids;
  const items = [];
  for (const fid of D.order) {
    const f = D.F[fid];
    if (T < f.t0) continue;
    const a = partialCoords(f, T, from), b = partialCoords(f, T, space);
    if (!a || !b || a.length !== b.length) continue;
    items.push({ from: a, to: b, people: f.people, color: colorAt((f.t0 + f.t1) / 2), alpha: sel && !sel.has(fid) ? 0.2 : 1 });
  }
  const dots = D.S.filter((s) => s.population > 0 && s.minutes <= T).map((s) => ({ from: from === 'time' ? s.ts : s.geo, to: space === 'time' ? s.ts : s.geo }));
  // hide the GL flows instantly, draw the morph on the canvas, swap data underneath
  const hideIds = [['flows', 'line-opacity'], ['flows-part', 'line-opacity'], ['flows-glow', 'line-opacity'], ['flows-hl', 'line-opacity'], ['flows-hl-halo', 'line-opacity'], ['sett-dots', 'circle-opacity'], ['sett-dots', 'circle-stroke-opacity'], ['sel-ring', 'circle-stroke-opacity']];
  const saved = hideIds.map(([l, p]) => map.getPaintProperty(l, p));
  hideIds.forEach(([l, p]) => map.setPaintProperty(l, p, 0));
  state.space = space;
  let dataReady = false, animDone = false;
  const finish = () => {
    if (!dataReady || !animDone) return;
    hideIds.forEach(([l, p], i) => map.setPaintProperty(l, p, saved[i] ?? 1));
    map.once('render', () => requestAnimationFrame(() => { morph.api.hide(); state.morphing = false; }));
    map.triggerRepaint();
  };
  morph.api.run({
    items, dots, duration: 1400,
    onDone: () => { animDone = true; finish(); },
  });
  swapSources(space);
  setContextForSpace(space);
  map.once('idle', () => { dataReady = true; finish(); });
}

// ---------- isochrones ----------
let isoLoaded = false;
async function toggleIso(on) {
  if (on) {
    if (!isoLoaded) {
      map.getSource('iso').setData(await loadIsochrones());
      isoLoaded = true;
    }
  }
  map.setLayoutProperty('iso-fill', 'visibility', on && state.space === 'geo' ? 'visible' : 'none');
  $('iso-key').hidden = !on;
}

// ---------- layout helpers ----------
function mapPadding(extra = 40) {
  if (phone.matches) {
    const h = $('panel').getBoundingClientRect().height;
    return { top: extra + 24, right: 10, left: 10, bottom: Math.min(h, window.innerHeight * 0.5) + 10 };
  }
  const w = $('panel').getBoundingClientRect().width + 16;
  return { top: extra, right: extra + 30, bottom: extra, left: w + extra };
}

// ---------- finder ----------
function wireFinder() {
  const list = $('settlement-list');
  const opts = document.createDocumentFragment();
  const byLabel = new Map();
  for (const s of [...D.S].filter((s) => s.population > 0).sort((a, b) => a.name_latin.localeCompare(b.name_latin))) {
    let label = `${s.name_latin} (${s.name}), ${s.municipality_latin}`;
    if (byLabel.has(label)) label += ` #${s.code}`;
    byLabel.set(label, s.sid);
    const o = document.createElement('option'); o.value = label; opts.append(o);
  }
  list.append(opts);
  const norm = (x) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  $('find-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = $('find').value.trim();
    let sid = byLabel.get(q);
    if (sid == null && q) {
      const nq = norm(q);
      const cands = D.S.filter((s) => s.population > 0 && (norm(s.name_latin) === nq || norm(s.name) === nq));
      const loose = cands.length ? cands : D.S.filter((s) => s.population > 0 && (norm(s.name_latin).startsWith(nq) || norm(s.name).startsWith(nq)));
      if (loose.length) sid = loose.sort((a, b) => b.population - a.population)[0].sid;
    }
    const msg = $('find-msg');
    if (sid == null) { msg.textContent = q ? `No inhabited settlement called “${q}”.` : 'Type a settlement name.'; return; }
    msg.textContent = 'Or click any settlement dot on the map.';
    selectSettlement(sid, { fly: true });
    if (phone.matches) setSheet(false);
  });
}

function setSheet(open) {
  $('panel').dataset.open = String(open);
  $('sheet-toggle').setAttribute('aria-expanded', String(open));
  $('sheet-toggle').querySelector('.visually-hidden').textContent = open ? 'Show less' : 'Show more';
}

// ---------- boot ----------
async function boot() {
  let raw;
  try {
    raw = await loadCore();
  } catch (err) {
    const l = $('loading'); l.classList.add('error');
    l.textContent = `The data could not be loaded (${err.message}). If you opened the file directly, serve the folder over HTTP instead.`;
    return;
  }
  D = prepare(raw);
  state.max = D.summary.slider_max;
  state.T = state.max;
  const pops = D.S.filter((s) => s.population > 0).sort((a, b) => a.minutes - b.minutes);
  let acc = 0;
  popSorted = [pops.map((s) => s.minutes), pops.map((s) => (acc += s.population))];

  // static text from the data
  const sum = D.summary, total = sum.total_population;
  const c30 = reachedAt(30), c60 = reachedAt(60);
  $('s-30').textContent = pct(c30 / total);
  $('s-beyond30').textContent = fmt(total - c30);
  $('s-beyond60').textContent = fmt(total - c60);
  document.querySelector('[data-k="populated"]').textContent = String(sum.settlements_populated);
  document.querySelector('[data-k="kmpm"]').textContent = D.kmPerMin.toFixed(2);
  document.querySelector('[data-k="generated"]').textContent = sum.generated;
  renderSources($('sources'), sum.sources);
  renderUnitBars($('unit-bars'), sum);
  const slider = $('slider');
  slider.max = String(state.max);
  // tick labels aligned with the thumb centre (thumb is 22px wide)
  $('ticks').replaceChildren(...[0, 30, 60, 90].map((m) => {
    const t = el('span', null, m === 90 ? '90 min' : String(m));
    t.style.left = `calc(11px + (100% - 22px) * ${m / state.max})`;
    return t;
  }));
  slider.value = String(state.max);
  curve = makeCurve($('curve'), sum, (m) => { if (state.playing) pause(); setT(m); });

  const bounds = [[20.76, 39.80], [22.22, 40.95]];
  map = new maplibregl.Map({
    container: 'map',
    style: buildStyle(raw),
    bounds,
    fitBoundsOptions: { padding: mapPadding(30) },
    minZoom: 6, maxZoom: 13.5,
    maxBounds: [[18.5, 38.6], [24.5, 42.2]],
    attributionControl: false,
    dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
    renderWorldCopies: false,
    fadeDuration: 0,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  // short-form credits always visible on the map; on a phone they sit at the top,
  // clear of the bottom sheet
  map.addControl(new maplibregl.AttributionControl({
    compact: false,
    customAttribution: phone.matches
      ? '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · ELSTAT 2021 census · Copernicus DEM'
      : '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · Population: ELSTAT 2021 census (processed; ELSTAT bears no responsibility) · Copernicus DEM',
  }), phone.matches ? 'top-left' : 'bottom-right');
  // the morph canvas sits inside the map's canvas container, above the GL canvas and
  // below the DOM markers
  const morphCanvas = $('morph');
  map.getCanvasContainer().insertBefore(morphCanvas, map.getCanvas().nextSibling);
  morph.api = createMorph(map, morphCanvas);

  map.on('load', () => {
    $('loading').hidden = true;
    addMarkers();
    wireMapEvents();
    applyT();
    renderWidthLegend($('width-legend'), map.getZoom());
  });

  // controls
  slider.addEventListener('input', () => { if (state.playing) pause(); setT(parseFloat(slider.value), { fromSlider: true }); });
  slider.addEventListener('change', announce);
  slider.addEventListener('keydown', (ev) => {
    const big = ev.shiftKey ? 5 : 1;
    const map_ = { ArrowRight: big, ArrowUp: big, ArrowLeft: -big, ArrowDown: -big, PageUp: 10, PageDown: -10 };
    let v = null;
    if (ev.key in map_) {
      const d = map_[ev.key];
      v = d > 0 ? Math.floor(state.T + 1e-6) + d : Math.ceil(state.T - 1e-6) + d;
    } else if (ev.key === 'Home') v = 0;
    else if (ev.key === 'End') v = state.max;
    if (v == null) return;
    ev.preventDefault();
    if (state.playing) pause();
    setT(v);
    announce();
  });
  $('play').addEventListener('click', play);
  $('sel-clear').addEventListener('click', clearSelection);
  document.querySelectorAll('input[name="space"]').forEach((r) => r.addEventListener('change', () => { if (r.checked) switchSpace(r.value); }));
  $('iso-toggle').addEventListener('change', (e) => toggleIso(e.target.checked));
  $('sheet-toggle').addEventListener('click', () => setSheet($('panel').dataset.open !== 'true'));
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && state.sel && !document.querySelector('dialog[open]')) clearSelection(); });
  wireDialog($('about'), [$('open-about'), $('about-link')]);
  let tablesDone = false;
  wireDialog($('data'), [$('open-data')], () => { if (!tablesDone) { renderTables(D); tablesDone = true; } });
  wireFinder();
  // expose for debugging in the console
}

boot();
