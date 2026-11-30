// Canvas overlay used only during the Geography <-> Travel time transition.
// Every vertex is interpolated between its geographic and its time-space position;
// the vertex count is identical in both spaces, so the tree keeps its topology.
// Positions are precomputed in Web Mercator units and mapped to the screen with two
// reference points per frame (the map has no rotation or pitch), which keeps
// ~21,000 vertices at full frame rate.
import { widthAt } from './scales.js';

const mx = (lon) => (lon + 180) / 360;
const my = (lat) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - (0.25 * Math.log((1 + s) / (1 - s))) / Math.PI;
};

function packMerc(coords) {
  const a = new Float64Array(coords.length * 2);
  coords.forEach((c, i) => { a[2 * i] = mx(c[0]); a[2 * i + 1] = my(c[1]); });
  return a;
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function createMorph(map, canvas) {
  const ctx = canvas.getContext('2d');
  let raf = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // items: [{ from: [[lon,lat]], to: [[lon,lat]], people, color, alpha }]
  // dots:  [{ from: [lon,lat], to: [lon,lat] }]
  function run({ items, dots, duration = 1300, onFrame, onDone }) {
    cancelAnimationFrame(raf);
    canvas.style.display = 'block';
    resize();
    const P = items.map((it) => ({ a: packMerc(it.from), b: packMerc(it.to), people: it.people, color: it.color, alpha: it.alpha ?? 1 }));
    const Dt = dots.map((d) => ({ a: [mx(d.from[0]), my(d.from[1])], b: [mx(d.to[0]), my(d.to[1])] }));
    const ref0 = [20, 41.5], ref1 = [23, 39];
    const m0 = [mx(ref0[0]), my(ref0[1])], m1 = [mx(ref1[0]), my(ref1[1])];
    const t0 = performance.now();

    const frame = (now) => {
      const raw = Math.min(1, (now - t0) / duration);
      const t = ease(raw);
      const p0 = map.project(ref0), p1 = map.project(ref1);
      const sx = (p1.x - p0.x) / (m1[0] - m0[0]), sy = (p1.y - p0.y) / (m1[1] - m0[1]);
      const X = (m) => p0.x + (m - m0[0]) * sx, Y = (m) => p0.y + (m - m0[1]) * sy;
      const z = map.getZoom();
      ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const it of P) {
        const { a, b } = it;
        ctx.globalAlpha = it.alpha;
        ctx.strokeStyle = it.color;
        ctx.lineWidth = widthAt(it.people, z);
        ctx.beginPath();
        for (let i = 0; i < a.length; i += 2) {
          const x = X(a[i] + (b[i] - a[i]) * t), y = Y(a[i + 1] + (b[i + 1] - a[i + 1]) * t);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = '#d6dce3';
      const r = Math.max(1.4, Math.min(4, 1.6 + (z - 7) * 0.35));
      for (const d of Dt) {
        ctx.beginPath();
        ctx.arc(X(d.a[0] + (d.b[0] - d.a[0]) * t), Y(d.a[1] + (d.b[1] - d.a[1]) * t), r, 0, 2 * Math.PI);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      onFrame?.(t);
      if (raw < 1) raf = requestAnimationFrame(frame);
      else onDone?.();
    };
    raf = requestAnimationFrame(frame);
  }

  function hide() {
    cancelAnimationFrame(raf);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.style.display = 'none';
  }

  return { run, hide };
}
