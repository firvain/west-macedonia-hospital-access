// Loading and preparing the exported data (see data/README.md for the contract).

const BASE = 'data/';

async function getJSON(name) {
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.json();
}

export async function loadCore() {
  const [flows, settlements, hospitals, region, units, lakes, summary] = await Promise.all([
    getJSON('flows.geojson'),
    getJSON('settlements.geojson'),
    getJSON('hospitals.geojson'),
    getJSON('region.geojson'),
    getJSON('units.geojson'),
    getJSON('lakes.geojson'),
    getJSON('summary.json'),
  ]);
  return { flows, settlements, hospitals, region, units, lakes, summary };
}

let isoPromise = null;
export function loadIsochrones() {
  isoPromise ??= getJSON('isochrones.geojson');
  return isoPromise;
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

// Time-space position: same bearing from the hospital node, distance = minutes * kmPerMin.
function toTimeSpace(p, node, minutes, kmPerMin) {
  const kx = KM_LON(node[1]);
  const dx = (p[0] - node[0]) * kx, dy = (p[1] - node[1]) * KM_LAT;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || minutes <= 0) return [node[0], node[1]];
  const r = minutes * kmPerMin;
  return [node[0] + (dx / d) * r / kx, node[1] + (dy / d) * r / KM_LAT];
}

export function ringCoords(node, minutes, kmPerMin, n = 128) {
  const kx = KM_LON(node[1]), r = minutes * kmPerMin, out = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    out.push([node[0] + (Math.sin(a) * r) / kx, node[1] + (Math.cos(a) * r) / KM_LAT]);
  }
  return out;
}
export function ringTop(node, minutes, kmPerMin) {
  return [node[0], node[1] + (minutes * kmPerMin) / KM_LAT];
}

// ---------- preparation ----------
export function prepare(raw) {
  const { flows, settlements, hospitals, summary } = raw;

  const hosp = new Map();
  for (const f of hospitals.features) hosp.set(f.properties.label, { ...f.properties, point: f.geometry.coordinates });

  // Scale for the time-space view: population-weighted median of straight-line km per
  // minute between each settlement and its hospital node, so that a "typical" place
  // stays roughly where it is and slow places are pushed outward.
  const ratios = [];
  for (const s of settlements.features) {
    const p = s.properties;
    if (!p.population || !(p.minutes > 0)) continue;
    const node = hosp.get(p.hospital)?.node;
    if (!node) continue;
    const c = s.geometry.coordinates;
    const d = Math.hypot((c[0] - node[0]) * KM_LON(node[1]), (c[1] - node[1]) * KM_LAT);
    ratios.push([d / p.minutes, p.population]);
  }
  ratios.sort((a, b) => a[0] - b[0]);
  const totW = ratios.reduce((s, r) => s + r[1], 0);
  let acc = 0, kmPerMin = 0.55;
  for (const [r, w] of ratios) { acc += w; if (acc >= totW / 2) { kmPerMin = r; break; } }
  kmPerMin = Math.round(kmPerMin * 100) / 100;

  // Flow features
  const F = flows.features.map((f, fid) => {
    const p = f.properties;
    const coords = f.geometry.coordinates;
    const m = p.m;
    const node = hosp.get(p.hospital)?.node ?? coords[coords.length - 1];
    const ts = coords.map((c, i) => toTimeSpace(c, node, m[i], kmPerMin));
    return {
      fid, coords, ts, m, people: p.people, t0: p.t0, t1: p.t1, hospital: p.hospital,
      cls: p.cls, code: p.code ?? null, down: -1, ups: [],
    };
  });

  // Connectivity: the last coordinate of a feature is the first coordinate of the next
  // one downstream (same hospital tree).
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

  // Settlements -> first feature of their route (the access leg starting at the point)
  const startByCode = new Map();
  for (const f of F) {
    if (!f.code) continue;
    const cur = startByCode.get(f.code);
    if (cur == null || F[cur].t1 < f.t1) startByCode.set(f.code, f.fid);
  }

  const S = settlements.features.map((s, i) => {
    const p = s.properties;
    const node = hosp.get(p.hospital)?.node;
    const geo = s.geometry.coordinates;
    return {
      ...p, sid: i, geo,
      ts: node ? toTimeSpace(geo, node, p.minutes, kmPerMin) : geo,
      startFid: startByCode.get(p.code) ?? -1,
    };
  });

  // Residents beyond 30 minutes per unit, counted from the settlements so the numbers
  // agree exactly with the slider counter (summary.json gives rounded shares).
  const over30 = new Map();
  for (const s of S) {
    if (s.minutes > 30) over30.set(s.unit, (over30.get(s.unit) || 0) + s.population);
  }
  summary.units.forEach((u) => { u.over_30 = over30.get(u.unit) || 0; });
  summary.region.over_30 = [...over30.values()].reduce((a, b) => a + b, 0);

  // Rendering order: thin under thick.
  const order = F.map((f) => f.fid).sort((a, b) => F[a].people - F[b].people || F[b].t0 - F[a].t0);

  return { F, S, hosp, order, kmPerMin, summary };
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

// Geometry of a feature visible at slider time T, in the chosen space.
// Returns null if hidden, the full coordinates if complete, or a truncated copy
// running from the point where m == T to the downstream end.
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
  const head = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return [head, ...c.slice(i)];
}
