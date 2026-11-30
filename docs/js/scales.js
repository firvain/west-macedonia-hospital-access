// Shared encodings: colour = minutes still to drive, width = residents (square root).
// The ramp is one hue (OKLCH h≈66, amber) stepped L 0.52 → 0.95; it was checked with the
// dataviz validator as an ordinal ramp against the land (#131920) and page (#0b0e12)
// surfaces: monotone lightness, adjacent ΔL ≥ 0.06, dark end ≥ 3:1, single hue.
// The far (remote) end is the bright end so thin mountain branches stay visible.

export const RAMP = [
  [0, '#915b18'],
  [15, '#b47223'],
  [30, '#d58c37'],
  [45, '#f0aa60'],
  [60, '#fdc996'],
  [75, '#ffe9cf'],
];

export const PEOPLE_MAX = 79236;

// Width stops by zoom: [zoom, width at 1 resident, width at PEOPLE_MAX].
// sqrt scale between them, so area-like perception of the trunks; the floor keeps
// single-family branches visible.
const WIDTH_STOPS = [
  [5, 0.45, 4.5],
  [7, 0.7, 8],
  [8, 0.85, 12],
  [9, 1.05, 18],
  [11, 1.5, 34],
  [14, 2.4, 76],
];

const sqrtShare = ['sqrt', ['/', ['get', 'people'], PEOPLE_MAX]];

export function widthExpr(extra = 0, mult = 1) {
  const out = ['interpolate', ['exponential', 1.6], ['zoom']];
  for (const [z, a, b] of WIDTH_STOPS) {
    out.push(z, ['+', a * mult + extra, ['*', (b - a) * mult, sqrtShare]]);
  }
  return out;
}

// Same width in JS (for the legend and the morph canvas).
export function widthAt(people, zoom, extra = 0) {
  const s = Math.sqrt(people / PEOPLE_MAX);
  const W = WIDTH_STOPS;
  if (zoom <= W[0][0]) return W[0][1] + (W[0][2] - W[0][1]) * s + extra;
  for (let i = 1; i < W.length; i++) {
    if (zoom <= W[i][0]) {
      const [z0, a0, b0] = W[i - 1], [z1, a1, b1] = W[i];
      const w0 = a0 + (b0 - a0) * s, w1 = a1 + (b1 - a1) * s;
      // exponential interpolation, base 1.6, as in the style expression
      const base = 1.6, d = z1 - z0, p = zoom - z0;
      const t = (Math.pow(base, p) - 1) / (Math.pow(base, d) - 1);
      return w0 + (w1 - w0) * t + extra;
    }
  }
  const L = W[W.length - 1];
  return L[1] + (L[2] - L[1]) * s + extra;
}

// Minutes "still to drive" for a feature: its midpoint.
export const midMinutes = ['/', ['+', ['get', 't0'], ['get', 't1']], 2];

export function colorExpr(input = midMinutes) {
  const out = ['interpolate', ['linear'], input];
  for (const [m, c] of RAMP) out.push(m, c);
  return out;
}

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const RAMP_RGB = RAMP.map(([m, c]) => [m, hex2rgb(c)]);
export function colorAt(min) {
  if (min <= RAMP_RGB[0][0]) return `rgb(${RAMP_RGB[0][1]})`;
  for (let i = 1; i < RAMP_RGB.length; i++) {
    const [m1, c1] = RAMP_RGB[i];
    if (min <= m1) {
      const [m0, c0] = RAMP_RGB[i - 1];
      const t = (min - m0) / (m1 - m0);
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * t)).join(',')})`;
    }
  }
  return `rgb(${RAMP_RGB[RAMP_RGB.length - 1][1]})`;
}

const nf = new Intl.NumberFormat('en-GB');
export const fmt = (n) => nf.format(Math.round(n));
export const fmt1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
export const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
