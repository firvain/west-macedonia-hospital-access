// Shared encodings: colour = minutes left to drive (five bands), width = people (square root).
//
// The five band colours are one warm hue family (OKLCH h 60° → 26°, L 0.70 → 0.27), darkest
// for the furthest places, so thin remote roads carry the strongest ink. Checked with the
// dataviz validator as an ordinal ramp on the three paper surfaces used (#f6f1e8 land,
// #ebe5d9 page, #fbf8f2 cards): monotone lightness, adjacent ΔL ≥ 0.06, hue spread 33°,
// lightest step 2.45 / 2.20 / 2.60 : 1 (floor 2:1). Contrast of the darker steps on land:
// 3.8, 6.0, 9.4 and 13.7 : 1.

export const BANDS = [
  { min: 0, max: 15, color: '#d28c50', label: 'up to 15' },
  { min: 15, max: 30, color: '#ba632d', label: '15–30' },
  { min: 30, max: 45, color: '#9a3f1c', label: '30–45' },
  { min: 45, max: 60, color: '#6d291d', label: '45–60' },
  { min: 60, max: Infinity, color: '#431613', label: 'over 60' },
];

export const bandOf = (minutes) => {
  for (let i = BANDS.length - 1; i >= 0; i--) if (minutes > BANDS[i].min) return i;
  return 0;
};
export const colorAt = (minutes) => BANDS[bandOf(minutes)].color;

// Minutes left for a road: its midpoint.
export const midMinutes = ['/', ['+', ['get', 't0'], ['get', 't1']], 2];

export function colorExpr(input = midMinutes) {
  const out = ['step', input, BANDS[0].color];
  for (let i = 1; i < BANDS.length; i++) out.push(BANDS[i].min, BANDS[i].color);
  return out;
}

// Width: square root of people, so a road's area grows with the people on it.
export const PEOPLE_REF = 80000;
// [zoom, width for 1 person, width for PEOPLE_REF people]
const WIDTH_STOPS = [
  [5, 0.4, 4],
  [7, 0.6, 7],
  [8, 0.7, 10],
  [9, 0.9, 15],
  [11, 1.3, 26],
  [14, 2, 56],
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
// "14–16 minutes" or "15 minutes"
export function minRange(a, b) {
  const x = Math.round(a), y = Math.round(b);
  return x === y ? `${x}` : `${x}–${y}`;
}
// Round for prose: nearest 1,000 above 10,000; nearest 100 above 1,000.
export function roundNice(n) {
  if (n >= 10000) return Math.round(n / 1000) * 1000;
  if (n >= 1000) return Math.round(n / 100) * 100;
  if (n >= 100) return Math.round(n / 10) * 10;
  return Math.round(n);
}
