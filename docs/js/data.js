// Loading and preparing the exported data.
import { bandOf, BANDS } from './scales.js?v=20261201i';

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
export const MERC_PER_KM = 1 / (40075.017 * Math.cos((LAT0 * Math.PI) / 180));
// screen pixels per km of the time map at a given zoom (512 px tiles)
export const pxPerKmAt = (zoom) => 512 * 2 ** zoom * MERC_PER_KM;
const merc = ([lon, lat]) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
const unmerc = ([x, y]) => [x * 360 - 180, (Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) * 360) / Math.PI - 90];
// km frame (x east, y north) around the region centre
const ORIGIN = merc([21.48, LAT0]);
export const toKm = (ll) => { const [x, y] = merc(ll); return [(x - ORIGIN[0]) / MERC_PER_KM, -(y - ORIGIN[1]) / MERC_PER_KM]; };
export const fromKm = ([x, y]) => unmerc([ORIGIN[0] + x * MERC_PER_KM, ORIGIN[1] - y * MERC_PER_KM]);

// Five dials: each hospital's villages keep their direction from the hospital and sit as far
// out as the drive is long (kmPerMin km per minute, one scale for all five). Each dial is a
// circle with its caption box below it; the dial centres start at the hospitals' real positions
// and are pushed apart until no circle or caption touches another, then gently pulled together.
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
// A dial's extent by direction: 24 sectors, each as far out as the dial's roads (or its outer ring)
// reach that way; a direction counts its neighbouring sectors too, to be safe.
const SECTORS = 24, TAU = 2 * Math.PI;
function reach(sh, ang) {
  const n = SECTORS, i = Math.floor((((ang % TAU) + TAU) % TAU) / TAU * n) % n;
  return Math.max(sh.sec[(i + n - 1) % n], sh.sec[i], sh.sec[(i + 1) % n]);
}
function sectorsOf(off, ringKm) {
  const sec = new Array(SECTORS).fill(ringKm);
  for (let k = 0; k < off.length; k += 2) {
    const x = off[k], y = off[k + 1], r = Math.hypot(x, y);
    const i = Math.floor((((Math.atan2(x, y) % TAU) + TAU) % TAU) / TAU * SECTORS) % SECTORS;
    if (r > sec[i]) sec[i] = r;
  }
  return sec;
}
// Arrangements to try: start positions stretched [x, y] and the pull together [x, y]. The first is
// the real geography; the others stack the dials taller (for upright screens) or wider (for a
// phone held sideways). The caller keeps whichever lets the dials be drawn largest.
export const ARRANGEMENTS = [
  [1, 1, 0.04, 0.04],
  [0.6, 1.4, 0.06, 0.02],
  [0.3, 1.8, 0.04, 0.02],
  [1.6, 0.6, 0.02, 0.06],
  [2.4, 0.08, 0.015, 0.1],
  ['row', 0, 0.04, 0],      // one row, west to east (a phone held sideways)
  ['col', 0, 0, 0.04],      // one column, north to south
];
function layoutDials(hosp, shapes, { arrangement = 0, gapKm = 2 } = {}) {
  const labels = [...hosp.keys()];
  const real = labels.map((l) => toKm(hosp.get(l).node));
  const [kx, ky, px, py] = ARRANGEMENTS[arrangement];
  let C;
  if (kx === 'row' || kx === 'col') {
    const order = real.map((_, i) => i).sort((a, b) => (kx === 'row' ? real[a][0] - real[b][0] : real[b][1] - real[a][1]));
    C = real.map(() => [0, 0]);
    order.forEach((i, rank) => { C[i] = kx === 'row' ? [rank * 300, 0] : [0, -rank * 300]; });
  } else C = real.map(([x, y]) => [x * kx, y * ky]);
  const S = labels.map((l) => shapes.get(l));
  const box = (i) => { const [cx, cy] = C[i], sh = S[i]; return [cx - sh.w / 2, cy - sh.depth - sh.h, cx + sh.w / 2, cy - sh.depth]; };
  // does point (x, y) fall inside dial i's drawn extent (plus the gap)?
  const inside = (i, x, y) => { const dx = x - C[i][0], dy = y - C[i][1]; return Math.hypot(dx, dy) < reach(S[i], Math.atan2(dx, dy)) + gapKm; };
  const dialBox = (i, b) => {
    const [cx, cy] = C[i];
    if (inside(i, clampN(cx, b[0], b[2]), clampN(cy, b[1], b[3]))) return true;
    for (let k = 0; k <= 6; k++) {
      const fx = b[0] + ((b[2] - b[0]) * k) / 6, fy = b[1] + ((b[3] - b[1]) * k) / 6;
      if (inside(i, fx, b[1]) || inside(i, fx, b[3]) || inside(i, b[0], fy) || inside(i, b[2], fy)) return true;
    }
    return false;
  };
  const boxBox = (a, b) => a[0] < b[2] + gapKm && a[2] > b[0] - gapKm && a[1] < b[3] + gapKm && a[3] > b[1] - gapKm;
  // a circle round each dial and its caption, for a quick "too far apart to touch"
  const outer = S.map((sh) => Math.max(...sh.sec, Math.hypot(sh.w / 2, sh.depth + sh.h)));
  const clash = (i, j) => {
    const dx = C[j][0] - C[i][0], dy = C[j][1] - C[i][1], d = Math.hypot(dx, dy);
    if (d >= outer[i] + outer[j] + gapKm) return false;
    if (d < reach(S[i], Math.atan2(dx, dy)) + reach(S[j], Math.atan2(-dx, -dy)) + gapKm) return true;
    const A = box(i), B = box(j);
    return dialBox(i, B) || dialBox(j, A) || boxBox(A, B);
  };
  const step = Math.max(0.3, Math.min(...S.map((x) => x.ring)) * 0.05);
  const separate = () => {
    for (let it = 0; it < 1500; it++) {
      let moved = false;
      for (let i = 0; i < C.length; i++) {
        for (let j = i + 1; j < C.length; j++) {
          if (!clash(i, j)) continue;
          let dx = C[j][0] - C[i][0], dy = C[j][1] - C[i][1];
          const d = Math.hypot(dx, dy);
          if (d < 1e-9) { dx = 1; dy = 0; } else { dx /= d; dy /= d; }
          const wi = S[j].ring / (S[i].ring + S[j].ring), wj = S[i].ring / (S[i].ring + S[j].ring);   // the big dial moves less
          C[i][0] -= dx * step * wi; C[i][1] -= dy * step * wi;
          C[j][0] += dx * step * wj; C[j][1] += dy * step * wj;
          moved = true;
        }
      }
      if (!moved) break;
    }
  };
  separate();
  for (let round = 0; round < 20; round++) {
    const cx = C.reduce((a, c) => a + c[0], 0) / C.length, cy = C.reduce((a, c) => a + c[1], 0) / C.length;
    for (const c of C) { c[0] += (cx - c[0]) * px * 3; c[1] += (cy - c[1]) * py * 3; }
    separate();
  }
  const out = new Map();
  labels.forEach((l, i) => out.set(l, { centreKm: C[i], realKm: real[i], centre: fromKm(C[i]) }));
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
export function prepare(raw) {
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

  // inhabited villages and towns per hospital (empty census places are not counted), and how
  // long their people's drives are: half within, the share within 30 minutes, the longest
  for (const [l, h] of hosp) {
    const mine = S.filter((s) => s.population > 0 && s.hospital === l);
    h.inhabited = mine.length;
    Object.assign(h, spread(mine.map((s) => [s.minutes, s.population])));
  }

  // Thin under thick.
  const order = F.map((f) => f.fid).sort((a, b) => F[a].people - F[b].people || F[b].t0 - F[a].t0);
  const top = F.reduce((m, f) => (f.people > m.people ? f : m), F[0]);

  // People sorted by minutes, for "how many within T" (exact, from the villages).
  const pops = S.filter((s) => s.population > 0).sort((a, b) => a.minutes - b.minutes);
  let run = 0;
  const reach = { mins: pops.map((s) => s.minutes), cum: pops.map((s) => (run += s.population)) };

  const D = { F, S, hosp, order, kmPerMin, summary, reach, total: run, peopleMax: top.people, peopleMaxHospital: top.hospital, areas: areaStats(S), raw };
  D.regionSpread = spread(pops.map((s) => [s.minutes, s.population]));
  // every road vertex as an offset from its hospital on the time map (km), for placing captions
  D.offsets = new Map([...hosp.keys()].map((l) => [l, []]));
  for (const f of F) {
    const h = hosp.get(f.hospital); if (!h) continue;
    const [hx, hy] = toKm(h.node), list = D.offsets.get(f.hospital);
    f.coords.forEach((c, i) => {
      const [px, py] = toKm(c), d = Math.hypot(px - hx, py - hy), r = f.m[i] * kmPerMin;
      if (d > 1e-9 && r > 0) list.push((px - hx) / d * r, (py - hy) / d * r);
    });
  }
  layoutTimeMap(D);
  return D;
}

// (Re)builds the five-dial layout and every time-map position. Called again whenever the screen
// changes. opts: arrangement (see ARRANGEMENTS), pxPerKm (the scale the time map will be shown at), cap (caption sizes in px per hospital),
// boundsOnly (plan the dials and their bounds without moving every road).
export function layoutTimeMap(D, { arrangement = 0, pxPerKm = 3, cap = null, boundsOnly = false } = {}) {
  const { F, S, hosp, kmPerMin, raw } = D;
  const px = (n) => n / pxPerKm;
  const longest = new Map([...hosp.keys()].map((l) => [l, 0]));
  for (const f of F) longest.set(f.hospital, Math.max(longest.get(f.hospital), f.t1));
  // a 60-minute ring only where some drive comes near it; the dial is as big as the longest drive
  const ringsOf = (l) => [15, 30, 60].filter((x) => x <= 30 || longest.get(l) >= 45);
  const shapes = new Map();
  if (!D.extent) D.extent = new Map();
  for (const l of hosp.keys()) {
    const rings = ringsOf(l), rKm = Math.max(longest.get(l), rings.at(-1)) * kmPerMin;
    const w = px(cap?.get(l)?.w ?? 200), h = px(cap?.get(l)?.h ?? 34);
    const ringKm = rings.at(-1) * kmPerMin;
    // a dial's extent never changes: worked out once from its roads
    if (!D.extent.has(l)) {
      const off = D.offsets.get(l), below = [];
      for (let i = 0; i < off.length; i += 2) if (off[i + 1] < 0) below.push([Math.abs(off[i]), -off[i + 1]]);
      below.sort((a, b) => a[0] - b[0]);
      let m = 0;
      D.extent.set(l, { sec: sectorsOf(off, ringKm), absx: below.map((b) => b[0]), depthTo: below.map((b) => (m = Math.max(m, b[1]))) });
    }
    const ex = D.extent.get(l);
    // the caption goes just below the outer ring, or below the roads drawn under the hospital
    const half = w / 2 + px(4);
    let lo = 0, hi = ex.absx.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ex.absx[mid] < half) lo = mid + 1; else hi = mid; }
    const depth = Math.max(ringKm, lo ? ex.depthTo[lo - 1] : 0);
    const sec = ex.sec.map((r) => r + px(8));   // 8 px for the ring labels on top
    shapes.set(l, { sec, ring: ringKm, rKm, w, h, depth: depth + px(5), rings });
  }
  const dials = layoutDials(hosp, shapes, { arrangement, gapKm: px(10) });
  for (const [l, d] of dials) {
    const sh = shapes.get(l);
    d.rKm = sh.rKm; d.capDepth = sh.depth; d.capW = sh.w; d.capH = sh.h;
    d.longest = longest.get(l);
    d.rings = sh.rings;
    d.rimMin = d.longest > d.rings.at(-1) + 3 ? d.longest : null;
  }
  // bounds: each dial's drawn extent, its caption, and room for a village note beside the farthest roads
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [l, d] of dials) {
    const [cx, cy] = d.centreKm, sh = shapes.get(l);
    for (let i = 0; i < SECTORS; i++) {
      for (const a of [i / SECTORS * TAU, (i + 1) / SECTORS * TAU]) {
        const x = cx + Math.sin(a) * sh.sec[i], y = cy + Math.cos(a) * sh.sec[i];
        minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y);
      }
    }
    minx = Math.min(minx, cx - d.capW / 2 - px(4)); maxx = Math.max(maxx, cx + d.capW / 2 + px(4));
    miny = Math.min(miny, cy - d.capDepth - d.capH - px(4));
  }
  // room for the note under the farthest village ("Gramos / 102 min")
  const far = S.reduce((a, s) => (s.population > 0 && s.minutes > (a?.minutes ?? -1) ? s : a), null);
  const fd = far && dials.get(far.hospital);
  if (fd) {
    const [fx, fy] = toKm(far.geo), dx = fx - fd.realKm[0], dy = fy - fd.realKm[1], d = Math.hypot(dx, dy) || 1, r = far.minutes * kmPerMin;
    const gx = fd.centreKm[0] + (dx / d) * r, gy = fd.centreKm[1] + (dy / d) * r;
    minx = Math.min(minx, gx - px(42)); maxx = Math.max(maxx, gx + px(42)); miny = Math.min(miny, gy - px(38));
  }
  D.dials = dials;
  D.dialBounds = [fromKm([minx, miny]), fromKm([maxx, maxy])];
  if (boundsOnly) return;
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
    if (!dial || !dial.rings.includes(minutes)) continue;
    const parts = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
    for (const coords of parts) D.ISO.push({ hospital, minutes, coords, ts: coords.map((c) => dialPoint(c, dial, minutes, kmPerMin)) });
  }
}

// People living within T minutes (minutes <= T).
export function reachedAt(D, T) {
  const { mins: m, cum } = D.reach;
  let lo = 0, hi = m.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid] <= T + 1e-9) lo = mid + 1; else hi = mid; }
  return lo ? cum[lo - 1] : 0;
}

// How long a group of people's drives are, from [minutes, people] pairs: the drive within which
// half of them live (whole minutes), the shares who live within 15 and within 30 minutes, the longest, and the
// population-weighted average (kept only for the downloads).
export function spread(pairs) {
  const p = [...pairs].sort((a, b) => a[0] - b[0]);
  const tot = p.reduce((n, x) => n + x[1], 0);
  let acc = 0, half = null, in15 = 0, in30 = 0, sum = 0;
  for (const [m, n] of p) {
    acc += n; sum += m * n;
    if (half == null && acc >= tot * 0.5) half = m;
    if (m <= 15) in15 += n;
    if (m <= 30) in30 += n;
  }
  // a whole percentage, but never "100%" while somebody is still further than 30 minutes
  const share = (n) => (n === tot ? 100 : Math.min(99, Math.round((n / tot) * 100)));
  const w15 = share(in15), w30 = share(in30);
  return { half: Math.round(half), w15, w30, longestDrive: Math.round(p.at(-1)[0]), mean: Math.round((sum / tot) * 10) / 10 };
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
    Object.assign(a, spread(a.list));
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
