// Shared encodings: colour = minutes left to drive (five bands), width = people (square root).
//
// The five band colours are one warm hue family (OKLCH h 60° → 26°, L 0.70 → 0.27), darkest
// for the furthest places, so thin remote roads carry the strongest ink. Checked with the
// dataviz validator as an ordinal ramp on the three paper surfaces used (#f6f1e8 land,
// #ebe5d9 page, #fbf8f2 cards): monotone lightness, adjacent ΔL ≥ 0.06, hue spread 33°,
// lightest step 2.45 / 2.20 / 2.60 : 1 (floor 2:1). Contrast of the darker steps on land:
// 3.8, 6.0, 9.4 and 13.7 : 1.

// Bands are (0, 15], (15, 30], (30, 45], (45, 60] and over 60 minutes, so "more than 30
// minutes" everywhere on the page means the last three bands.
export const BANDS = [
  { min: 0, color: '#d28c50' },
  { min: 15, color: '#ba632d' },
  { min: 30, color: '#9a3f1c' },
  { min: 45, color: '#6d291d' },
  { min: 60, color: '#431613' },
];

export const bandOf = (minutes) => {
  for (let i = BANDS.length - 1; i >= 0; i--) if (minutes > BANDS[i].min) return i;
  return 0;
};
export const colorAt = (minutes) => BANDS[bandOf(minutes)].color;

// Minutes left for a road: its midpoint.
export const midMinutes = ['/', ['+', ['get', 't0'], ['get', 't1']], 2];

// MapLibre's step switches at >= its stop; nudging each stop up keeps a road whose midpoint is
// exactly 15, 30, 45 or 60 minutes in the same band as bandOf() puts it (the lower one).
export function colorExpr() {
  const out = ['step', midMinutes, BANDS[0].color];
  for (let i = 1; i < BANDS.length; i++) out.push(BANDS[i].min + 1e-6, BANDS[i].color);
  return out;
}

// Width grows with the square root of people.
export const PEOPLE_REF = 80000;
// [zoom, width for 1 person, width for PEOPLE_REF people]
// the thinnest road is at least 1 px from the default zoom up, so the dark bands stay apart
const WIDTH_STOPS = [
  [5, 0.6, 4],
  [7, 0.9, 7],
  [8, 1.05, 10],
  [9, 1.2, 15],
  [11, 1.5, 26],
  [14, 2.2, 56],
];
const BASE = 1.6;
// people on a road: by default its final number; the journeys animation can pass the number
// of people who have already driven it (feature-state 'passed')
export const PASSED = ['coalesce', ['feature-state', 'passed'], ['get', 'people']];

export function widthExpr(extra = 0, people = ['get', 'people']) {
  const share = ['sqrt', ['/', people, PEOPLE_REF]];
  const out = ['interpolate', ['exponential', BASE], ['zoom']];
  for (const [z, a, b] of WIDTH_STOPS) out.push(z, ['+', a + extra, ['*', b - a, share]]);
  return out;
}

export function widthAt(people, zoom, extra = 0) {
  const s = Math.sqrt(people / PEOPLE_REF);
  const W = WIDTH_STOPS;
  const at = (i) => W[i][1] + (W[i][2] - W[i][1]) * s;
  if (zoom <= W[0][0]) return at(0) + extra;
  for (let i = 1; i < W.length; i++) {
    if (zoom <= W[i][0]) {
      const d = W[i][0] - W[i - 1][0], p = zoom - W[i - 1][0];
      const t = (Math.pow(BASE, p) - 1) / (Math.pow(BASE, d) - 1);
      return at(i - 1) + (at(i) - at(i - 1)) * t + extra;
    }
  }
  return at(W.length - 1) + extra;
}

const nf = new Intl.NumberFormat('en-GB');
export const fmt = (n) => nf.format(Math.round(n));
export const pct = (x) => `${Math.round(x * 100)}%`;
export const mins = (m) => String(Math.round(m));
// "14–16 minutes", "15 minutes", or "under a minute" for the last stretch into a hospital town
export function minRange(a, b) {
  const x = Math.round(a), y = Math.round(b);
  if (y === 0) return 'under a minute';
  return x === y ? `${x} ${x === 1 ? 'minute' : 'minutes'}` : `${x}–${y} minutes`;
}
// Round for prose: nearest 1,000 above 10,000; nearest 100 above 1,000.
export function roundNice(n) {
  if (n >= 10000) return Math.round(n / 1000) * 1000;
  if (n >= 1000) return Math.round(n / 100) * 100;
  if (n >= 100) return Math.round(n / 10) * 10;
  return Math.round(n);
}
