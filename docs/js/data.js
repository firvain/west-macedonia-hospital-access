// Loading and preparing the exported data.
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
  const names = ['flows.geojson', 'settlements.geojson', 'hospitals.geojson', 'region.geojson', 'units.geojson', 'lakes.geojson', 'isolines.geojson', 'summary.json'];
  let done = 0;
  const tick = () => onProgress?.(++done / names.length);
  const [flows, settlements, hospitals, region, units, lakes, isolines, summary] = await Promise.all(names.map((n) => getJSON(n, tick)));
  return { flows, settlements, hospitals, region, units, lakes, isolines, summary };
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

// The time map is laid out in Web Mercator units so that rings are true circles on
// screen, with a kilometre scale taken at the region's centre latitude.
const LAT0 = 40.38;
const MERC_PER_KM = 1 / (40075.017 * Math.cos((LAT0 * Math.PI) / 180));
const merc = ([lon, lat]) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
const unmerc = ([x, y]) => [x * 360 - 180, (Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) * 360) / Math.PI - 90];
// km frame (x east, y north) around the region centre
const ORIGIN = merc([21.48, LAT0]);
export const toKm = (ll) => { const [x, y] = merc(ll); return [(x - ORIGIN[0]) / MERC_PER_KM, -(y - ORIGIN[1]) / MERC_PER_KM]; };
export const fromKm = ([x, y]) => unmerc([ORIGIN[0] + x * MERC_PER_KM, ORIGIN[1] - y * MERC_PER_KM]);

// Room kept under each dial for its caption, in km of the time map.
const CAPTION_KM = 14;

// Five dials: each hospital's villages keep their direction from the hospital and sit as far
// out as the drive is long (kmPerMin km per minute, one scale for all five). The dial centres
// start at the hospitals' real positions and are pushed apart until no two dials (with their
// captions and a gap) overlap; a deterministic pairwise separation, then a gentle pull together.
function layoutDials(hosp, radiusMin, kmPerMin, { tall = false, gapKm = 7 } = {}) {
  const labels = [...hosp.keys()];
  const R = labels.map((l) => radiusMin.get(l) * kmPerMin + CAPTION_KM / 2);
  const real = labels.map((l) => toKm(hosp.get(l).node));
  // on an upright phone the start positions are squeezed sideways so the dials stack into a
  // column; on a phone held sideways (tall === 'wide') they are spread into a row instead
  const wide = tall === 'wide';
  if (wide) tall = false;
  const C = real.map(([x, y]) => (tall ? [x * 0.3, y * 1.8] : wide ? [x * 2.4, y * 0.25] : [x, y]));
  const separate = () => {
    for (let it = 0; it < 800; it++) {
      let moved = false;
      for (let i = 0; i < C.length; i++) {
        for (let j = i + 1; j < C.length; j++) {
          const dx = C[j][0] - C[i][0], dy = C[j][1] - C[i][1];
          const d = Math.hypot(dx, dy) || 1e-6;
          const need = R[i] + R[j] + gapKm;
          if (d >= need - 1e-6) continue;
          const push = need - d, ux = dx / d, uy = dy / d;
          const wi = R[j] / (R[i] + R[j]), wj = R[i] / (R[i] + R[j]);   // the big dial moves less
          C[i][0] -= ux * push * wi; C[i][1] -= uy * push * wi;
          C[j][0] += ux * push * wj; C[j][1] += uy * push * wj;
          moved = true;
        }
      }
      if (!moved) break;
    }
  };
  separate();
  for (let round = 0; round < 60; round++) {
    const cx = C.reduce((a, c) => a + c[0], 0) / C.length, cy = C.reduce((a, c) => a + c[1], 0) / C.length;
    for (const c of C) { c[0] += (cx - c[0]) * (wide ? 0.015 : 0.04); c[1] += (cy - c[1]) * (tall ? 0.02 : 0.04); }
    separate();
  }
  const out = new Map();
  labels.forEach((l, i) => out.set(l, { centreKm: C[i], realKm: real[i], rKm: radiusMin.get(l) * kmPerMin, centre: fromKm(C[i]) }));
  return out;
}

// position of a point on its hospital's dial
function dialPoint(p, dial, minutes, kmPerMin) {
  const [px, py] = toKm(p);
  const dx = px - dial.realKm[0], dy = py - dial.realKm[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || minutes <= 0) return dial.centre;
  const r = minutes * kmPerMin;
  return fromKm([dial.centreKm[0] + (dx / d) * r, dial.centreKm[1] + (dy / d) * r]);
}
// a circle (or an arc from a0 to a1, radians clockwise from north) round a dial centre
export function arc(dial, rKm, a0 = 0, a1 = 2 * Math.PI, n = 180) {
  const out = [], steps = Math.max(8, Math.round((n * (a1 - a0)) / (2 * Math.PI)));
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    out.push(fromKm([dial.centreKm[0] + Math.sin(a) * rKm, dial.centreKm[1] + Math.cos(a) * rKm]));
  }
  return out;
}

// ---------- preparation ----------
export function prepare(raw, { tall = false } = {}) {
  const { flows, settlements, hospitals, summary } = raw;

  const hosp = new Map();
  for (const f of hospitals.features) hosp.set(f.properties.label, { ...f.properties });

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
    const p = f.properties;
    return { fid, coords: f.geometry.coordinates, m: p.m, people: p.people, t0: p.t0, t1: p.t1, hospital: p.hospital, cls: p.cls, code: p.code ?? null, ts: null, down: -1, ups: [] };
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

  const S = settlements.features.map((s, i) => ({ ...s.properties, sid: i, geo: s.geometry.coordinates, ts: null, startFid: startByCode.get(s.properties.code) ?? -1 }));

  // inhabited villages and towns per hospital (empty census places are not counted)
  const inhabited = new Map([...hosp.keys()].map((l) => [l, 0]));
  for (const s of S) if (s.population > 0 && inhabited.has(s.hospital)) inhabited.set(s.hospital, inhabited.get(s.hospital) + 1);
  for (const [l, h] of hosp) h.inhabited = inhabited.get(l);

  // Thin under thick.
  const order = F.map((f) => f.fid).sort((a, b) => F[a].people - F[b].people || F[b].t0 - F[a].t0);
  const top = F.reduce((m, f) => (f.people > m.people ? f : m), F[0]);

  // People sorted by minutes, for "how many within T" (exact, from the villages).
  const pops = S.filter((s) => s.population > 0).sort((a, b) => a.minutes - b.minutes);
  let run = 0;
  const reach = { mins: pops.map((s) => s.minutes), cum: pops.map((s) => (run += s.population)) };

  const D = { F, S, hosp, order, kmPerMin, summary, reach, total: run, peopleMax: top.people, peopleMaxHospital: top.hospital, areas: areaStats(S), raw };
  layoutTimeMap(D, tall);
  return D;
}

// (Re)builds the five-dial layout and every time-map position. Called again when a phone is
// turned between portrait and landscape.
export function layoutTimeMap(D, tall) {
  const { F, S, hosp, kmPerMin, raw } = D;
  const longest = new Map([...hosp.keys()].map((l) => [l, 0]));
  for (const f of F) longest.set(f.hospital, Math.max(longest.get(f.hospital), f.t1));
  const hasLine = new Set(raw.isolines.features.map((f) => `${f.properties.hospital}|${f.properties.minutes}`));
  const radiusMin = new Map();
  for (const [l, m] of longest) radiusMin.set(l, Math.max(m, ...[30, 60].filter((x) => hasLine.has(`${l}|${x}`))));
  const dials = layoutDials(hosp, radiusMin, kmPerMin, { tall });
  for (const [l, d] of dials) {
    d.longest = longest.get(l);
    d.rings = [30, 60].filter((x) => x <= radiusMin.get(l) + 0.01);
    d.rimMin = d.longest > (d.rings.at(-1) ?? 0) + 3 ? d.longest : null;
  }
  for (const f of F) { const dial = dials.get(f.hospital); f.ts = f.coords.map((c, i) => dialPoint(c, dial, f.m[i], kmPerMin)); }
  for (const s of S) { const dial = dials.get(s.hospital); s.ts = dial ? dialPoint(s.geo, dial, s.minutes, kmPerMin) : s.geo; }
  // the longest-drive rim is drawn only as a short arc around the farthest village
  for (const [l, d] of dials) {
    if (!d.rimMin) continue;
    const far = S.filter((s) => s.hospital === l && s.population > 0).sort((a, b) => b.minutes - a.minutes)[0];
    const [x, y] = toKm(far.ts);
    d.rimAngle = Math.atan2(x - d.centreKm[0], y - d.centreKm[1]);
  }
  // 30- and 60-minute lines: every vertex goes to its hospital's ring on the time map
  D.ISO = [];
  for (const f of raw.isolines.features) {
    const { hospital, minutes } = f.properties, dial = dials.get(hospital);
    if (!dial) continue;
    const parts = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
    for (const coords of parts) D.ISO.push({ hospital, minutes, coords, ts: coords.map((c) => dialPoint(c, dial, minutes, kmPerMin)) });
  }
  // bounds of the layout, with room for each caption below its dial and for village notes beside it
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const d of dials.values()) {
    minx = Math.min(minx, d.centreKm[0] - d.rKm - 20); maxx = Math.max(maxx, d.centreKm[0] + d.rKm + 20);
    miny = Math.min(miny, d.centreKm[1] - d.rKm - CAPTION_KM * 1.5); maxy = Math.max(maxy, d.centreKm[1] + d.rKm + 2);
  }
  D.dials = dials;
  D.dialBounds = [fromKm([minx, miny]), fromKm([maxx, maxy])];
}

// People living within T minutes (minutes <= T).
export function reachedAt(D, T) {
  const { mins: m, cum } = D.reach;
  let lo = 0, hi = m.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid] <= T + 1e-9) lo = mid + 1; else hi = mid; }
  return lo ? cum[lo - 1] : 0;
}

// Per regional unit: total people, people per minutes band, and "more than T minutes".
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

// ---------- journeys ----------
// Everyone sets off from home at the same moment. At time T a village whose drive is M
// minutes is at the point of its route where M - T minutes remain. A stretch of road is
// drawn once the first traveller from upstream has driven it.
export function prepareJourneys(D) {
  const { F, S } = D;
  // smallest drive time among the villages whose route uses each road
  const minM = new Float64Array(F.length).fill(NaN);
  const calc = (fid) => {
    if (!Number.isNaN(minM[fid])) return minM[fid];
    const f = F[fid];
    let v = f.ups.length ? Infinity : f.t1;          // a village's own first walking leg starts at its drive time
    for (const u of f.ups) v = Math.min(v, calc(u));
    minM[fid] = v;
    return v;
  };
  for (const f of F) {
    f.minM = calc(f.fid);
    f.startAt = Math.max(0, f.minM - f.t1);   // first traveller reaches the upstream end
    f.fullAt = Math.max(0, f.minM - f.t0);    // ... and the downstream end
  }
  // each inhabited village's route, and the moments its traveller passes each road
  const ev = F.map(() => []);
  D.travellers = [];
  for (const s of S) {
    if (!s.population || s.startFid < 0) continue;
    const route = routeFrom(F, s.startFid);
    s.route = route;
    s.M = F[route[0]].t1;                         // drive time on the route (s.minutes to 0.1)
    D.travellers.push(s);
    for (const fid of route) ev[fid].push([s.M - F[fid].t1, s.population]);
  }
  for (const f of F) {
    const e = ev[f.fid].sort((a, b) => a[0] - b[0]);
    let c = 0;
    f.evT = Float64Array.from(e, (x) => x[0]);
    f.evCum = Float64Array.from(e, (x) => (c += x[1]));
  }
}

// people whose traveller has passed the upstream end of road f by time T
export function passedAt(f, T) {
  const t = f.evT;
  let lo = 0, hi = t.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (t[mid] <= T + 1e-9) lo = mid + 1; else hi = mid; }
  return lo ? f.evCum[lo - 1] : 0;
}

// the part of road f driven by time T (from its upstream end), in either space
export function drawnCoords(f, T, space) {
  const c = space === 'time' ? f.ts : f.coords;
  if (T < f.startAt - 1e-9) return null;
  if (T >= f.fullAt) return c;
  const R = f.minM - T, m = f.m;
  let j = 0;
  while (j + 1 < m.length && m[j + 1] >= R) j++;
  if (j >= m.length - 1) return c;
  const span = m[j] - m[j + 1];
  const t = span > 0 ? (m[j] - R) / span : 0;
  const a = c[j], b = c[j + 1];
  return [...c.slice(0, j + 1), [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]];
}

// where village s's traveller is at time T (null once arrived)
export function travellerAt(F, s, T, space) {
  if (T >= s.M) return null;
  const r = s.M - T;
  const route = s.route;
  let k = 0;
  while (k < route.length - 1 && F[route[k]].t0 > r) k++;
  const f = F[route[k]], c = space === 'time' ? f.ts : f.coords, m = f.m;
  if (r >= m[0]) return c[0];
  let i = 0;
  while (i + 1 < m.length && m[i + 1] > r) i++;
  if (i + 1 >= m.length) return c[c.length - 1];
  const span = m[i] - m[i + 1];
  const t = span > 0 ? (m[i] - r) / span : 0;
  const a = c[i], b = c[i + 1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
