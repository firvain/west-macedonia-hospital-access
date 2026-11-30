// Loading and preparing the exported data (see data/README.md for the contract).
import { bandOf, BANDS } from './scales.js';

const BASE = 'data/';

async function getJSON(name, onDone) {
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const json = await res.json();
  onDone?.();
  return json;
}

export async function loadCore(onProgress) {
  const names = ['flows.geojson', 'settlements.geojson', 'hospitals.geojson', 'region.geojson', 'units.geojson', 'lakes.geojson', 'summary.json'];
  let done = 0;
  const tick = () => onProgress?.(++done / names.length);
  const [flows, settlements, hospitals, region, units, lakes, summary] = await Promise.all(names.map((n) => getJSON(n, tick)));
  return { flows, settlements, hospitals, region, units, lakes, summary };
}

// ---------- geometry helpers ----------
const KM_LON = (lat) => 111.32 * Math.cos((lat * Math.PI) / 180);
const KM_LAT = 110.57;

export function haversineKm(a, b) {
  const R = 6371.0088, r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// Time map position: same direction from the hospital, distance = minutes * kmPerMin.
export function toTimeSpace(p, node, minutes, kmPerMin) {
  const kx = KM_LON(node[1]);
  const dx = (p[0] - node[0]) * kx, dy = (p[1] - node[1]) * KM_LAT;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || minutes <= 0) return [node[0], node[1]];
  const r = minutes * kmPerMin;
  return [node[0] + ((dx / d) * r) / kx, node[1] + ((dy / d) * r) / KM_LAT];
}

export function ringCoords(node, minutes, kmPerMin, n = 160) {
  const kx = KM_LON(node[1]), r = minutes * kmPerMin, out = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    out.push([node[0] + (Math.sin(a) * r) / kx, node[1] + (Math.cos(a) * r) / KM_LAT]);
  }
  return out;
}
export const ringTop = (node, minutes, kmPerMin) => [node[0], node[1] + (minutes * kmPerMin) / KM_LAT];

// ---------- preparation ----------
export function prepare(raw) {
  const { flows, settlements, hospitals, summary } = raw;

  const hosp = new Map();
  for (const f of hospitals.features) hosp.set(f.properties.label, { ...f.properties, point: f.geometry.coordinates });

  // Scale for the time map: population-weighted median of straight-line km per minute
  // between each village and its hospital, so a typical place stays roughly where it is.
  const ratios = [];
  for (const s of settlements.features) {
    const p = s.properties;
    if (!p.population || !(p.minutes > 0)) continue;
    const node = hosp.get(p.hospital)?.node;
    if (!node) continue;
    const c = s.geometry.coordinates;
    ratios.push([Math.hypot((c[0] - node[0]) * KM_LON(node[1]), (c[1] - node[1]) * KM_LAT) / p.minutes, p.population]);
  }
  ratios.sort((a, b) => a[0] - b[0]);
  const totW = ratios.reduce((s, r) => s + r[1], 0);
  let acc = 0, kmPerMin = 0.55;
  for (const [r, w] of ratios) { acc += w; if (acc >= totW / 2) { kmPerMin = r; break; } }
  kmPerMin = Math.round(kmPerMin * 100) / 100;

  const F = flows.features.map((f, fid) => {
    const p = f.properties, coords = f.geometry.coordinates, m = p.m;
    const node = hosp.get(p.hospital)?.node ?? coords[coords.length - 1];
    return {
      fid, coords, m, people: p.people, t0: p.t0, t1: p.t1, hospital: p.hospital, cls: p.cls, code: p.code ?? null,
      ts: coords.map((c, i) => toTimeSpace(c, node, m[i], kmPerMin)), down: -1, ups: [],
    };
  });

  // Connectivity: a road's last point is the first point of the next road towards the hospital.
  const key = (c) => `${c[0]},${c[1]}`;
  const starts = new Map();
  for (const f of F) {
    const k = key(f.coords[0]);
    if (!starts.has(k)) starts.set(k, []);
    starts.get(k).push(f.fid);
  }
  for (const f of F) {
    if (f.t0 <= 0) continue;
    const cands = (starts.get(key(f.coords[f.coords.length - 1])) || [])
      .map((i) => F[i]).filter((g) => g.fid !== f.fid && g.hospital === f.hospital && g.t1 <= f.t1);
    if (!cands.length) continue;
    cands.sort((a, b) => Math.abs(a.t1 - f.t0) - Math.abs(b.t1 - f.t0));
    f.down = cands[0].fid;
    F[f.down].ups.push(f.fid);
  }

  const startByCode = new Map();
  for (const f of F) {
    if (!f.code) continue;
    const cur = startByCode.get(f.code);
    if (cur == null || F[cur].t1 < f.t1) startByCode.set(f.code, f.fid);
  }

  const S = settlements.features.map((s, i) => {
    const p = s.properties, node = hosp.get(p.hospital)?.node, geo = s.geometry.coordinates;
    return { ...p, sid: i, geo, ts: node ? toTimeSpace(geo, node, p.minutes, kmPerMin) : geo, startFid: startByCode.get(p.code) ?? -1 };
  });

  // Thin under thick.
  const order = F.map((f) => f.fid).sort((a, b) => F[a].people - F[b].people || F[b].t0 - F[a].t0);
  const top = F.reduce((m, f) => (f.people > m.people ? f : m), F[0]);
  const peopleMax = top.people, peopleMaxHospital = top.hospital;

  // People sorted by minutes, for "how many within T" (exact, from the villages).
  const pops = S.filter((s) => s.population > 0).sort((a, b) => a.minutes - b.minutes);
  let run = 0;
  const reach = { mins: pops.map((s) => s.minutes), cum: pops.map((s) => (run += s.population)) };
  const total = run;

  return { F, S, hosp, order, kmPerMin, summary, reach, total, peopleMax, peopleMaxHospital, areas: areaStats(S) };
}

// People living within T minutes (minutes <= T).
export function reachedAt(D, T) {
  const { mins: m, cum } = D.reach;
  let lo = 0, hi = m.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid] <= T + 1e-9) lo = mid + 1; else hi = mid; }
  return lo ? cum[lo - 1] : 0;
}

// Per area: total people, people per minutes band, and a sorted list for "beyond T".
export const AREA_ORDER = ['Kozani', 'Grevena', 'Kastoria', 'Florina'];
function areaStats(S) {
  const out = new Map(AREA_ORDER.map((a) => [a, { area: a, people: 0, bands: BANDS.map(() => 0), list: [] }]));
  for (const s of S) {
    const a = out.get(s.unit);
    if (!a || !s.population) continue;
    a.people += s.population;
    a.bands[bandOf(s.minutes)] += s.population;
    a.list.push([s.minutes, s.population]);
  }
  for (const a of out.values()) {
    a.list.sort((x, y) => x[0] - y[0]);
    a.beyond = (T) => a.list.reduce((n, [m, p]) => (m > T ? n + p : n), 0);
  }
  return [...out.values()];
}

export function routeFrom(F, fid) {
  const out = [];
  let guard = 0;
  while (fid >= 0 && guard++ < 5000) { out.push(fid); fid = F[fid].down; }
  return out;
}

export function catchmentOf(F, fid) {
  const out = new Set(routeFrom(F, fid));
  const stack = [...F[fid].ups];
  while (stack.length) {
    const g = stack.pop();
    if (out.has(g)) continue;
    out.add(g);
    stack.push(...F[g].ups);
  }
  return [...out];
}

export function routeLengthKm(F, fids) {
  let km = 0;
  for (const fid of fids) {
    const c = F[fid].coords;
    for (let i = 1; i < c.length; i++) km += haversineKm(c[i - 1], c[i]);
  }
  return km;
}

// Geometry of a road shown at slider time T in the chosen space: null if hidden, the
// full line if complete, or a copy cut at the point where m == T.
export function partialCoords(f, T, space) {
  const c = space === 'time' ? f.ts : f.coords;
  if (T < f.t0) return null;
  if (T >= f.t1) return c;
  const m = f.m;
  let i = 0;
  while (i < m.length && m[i] > T) i++;
  if (i >= m.length) return null;
  if (i === 0) return c;
  const span = m[i - 1] - m[i];
  const t = span > 0 ? (T - m[i]) / span : 0;
  const a = c[i], b = c[i - 1];
  return [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], ...c.slice(i)];
}
