// Panel furniture: cumulative curve, legends, unit bars, tables, dialogs, tooltip.
import { fmt, fmt1, pct, widthAt, colorAt } from './scales.js';

const SVGNS = 'http://www.w3.org/2000/svg';
export function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function sv(tag, attrs = {}, text) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}

// ---------- tooltip ----------
const tip = document.getElementById('tip');
export function showTip(nodes, x, y) {
  tip.replaceChildren(...nodes);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = x + 14, top = y + 14;
  if (left + r.width > vw - 8) left = x - r.width - 14;
  if (left < 8) left = 8;
  if (top + r.height > vh - 8) top = y - r.height - 14;
  if (top < 8) top = 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}
export function hideTip() { tip.hidden = true; }

export function nameNode(latin, greek, cls = 't-title') {
  const d = el('div', cls, latin);
  if (greek && greek !== latin) { d.append(' '); d.append(el('span', 'gr', greek)); }
  return d;
}

// ---------- cumulative curve ----------
export function makeCurve(container, summary, onSeek) {
  const cum = summary.cumulative, total = summary.total_population, xmax = summary.slider_max;
  const W = 320, H = 118, L = 34, R = 8, T = 8, B = 22;
  const x = (m) => L + (m / xmax) * (W - L - R);
  const y = (share) => T + (1 - share) * (H - T - B);
  const at = (m) => cum[Math.max(0, Math.min(cum.length - 1, Math.floor(m)))] / total;

  // first minute at which the share reaches a threshold (for the text alternative)
  const reach = (s) => cum.findIndex((v) => v / total >= s);
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': `Cumulative share of residents who can reach a hospital, by driving time: half within ${reach(0.5)} minutes, 90% within ${reach(0.9)} minutes, 99% within ${reach(0.99)} minutes, everyone within ${Math.ceil(xmax)} minutes.` });

  const axis = sv('g', { class: 'axis' });
  for (const s of [0, 0.5, 1]) {
    axis.append(sv('line', { class: s === 0 ? 'base' : 'grid', x1: L, x2: W - R, y1: y(s), y2: y(s) }));
    axis.append(sv('text', { x: L - 6, y: y(s) + 3.5, 'text-anchor': 'end' }, `${s * 100}%`));
  }
  for (const m of [0, 15, 30, 45, 60, 75, 90]) {
    axis.append(sv('text', { x: x(m), y: H - 6, 'text-anchor': 'middle' }, m === 90 ? '90 min' : String(m)));
  }
  svg.append(axis);

  let d = '';
  cum.forEach((v, i) => { const mm = Math.min(i, xmax); d += `${i ? 'L' : 'M'}${x(mm).toFixed(1)},${y(v / total).toFixed(1)}`; });
  svg.append(sv('path', { class: 'area', d: `${d}L${x(xmax)},${y(0)}L${x(0)},${y(0)}Z` }));
  svg.append(sv('path', { class: 'ln', d }));

  const markLine = sv('line', { class: 'mark-line', y1: T, y2: y(0) });
  const markDot = sv('circle', { class: 'mark-dot', r: 4.5 });
  const hoverG = sv('g', { visibility: 'hidden' });
  const hoverLine = sv('line', { class: 'hover-line', y1: T, y2: y(0) });
  const rbg = sv('rect', { class: 'readout-bg', height: 15, rx: 3 });
  const rtxt = sv('text', { class: 'readout' });
  hoverG.append(hoverLine, rbg, rtxt);
  svg.append(markLine, hoverG, markDot);
  container.append(svg);

  const toMinutes = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    return Math.max(0, Math.min(xmax, ((px - L) / (W - L - R)) * xmax));
  };
  const hover = (m) => {
    hoverG.setAttribute('visibility', 'visible');
    hoverLine.setAttribute('x1', x(m)); hoverLine.setAttribute('x2', x(m));
    rtxt.textContent = `≤ ${Math.floor(m)} min: ${pct(at(m), 1)}`;
    const tw = rtxt.getComputedTextLength?.() || 80;
    const tx = Math.min(Math.max(x(m) - tw / 2, L), W - R - tw);
    rtxt.setAttribute('x', tx); rtxt.setAttribute('y', T + 22);
    rbg.setAttribute('x', tx - 3); rbg.setAttribute('y', T + 11); rbg.setAttribute('width', tw + 6);
  };
  let dragging = false;
  svg.addEventListener('pointerdown', (ev) => { dragging = true; svg.setPointerCapture(ev.pointerId); onSeek(toMinutes(ev)); });
  svg.addEventListener('pointermove', (ev) => { const m = toMinutes(ev); hover(m); if (dragging) onSeek(m); });
  svg.addEventListener('pointerup', () => { dragging = false; });
  svg.addEventListener('pointerleave', () => { if (!dragging) hoverG.setAttribute('visibility', 'hidden'); });

  return {
    set(Tm) {
      markLine.setAttribute('x1', x(Tm)); markLine.setAttribute('x2', x(Tm));
      markDot.setAttribute('cx', x(Tm)); markDot.setAttribute('cy', y(at(Tm)));
    },
  };
}

// ---------- width legend (true widths at the current zoom) ----------
const WIDTH_SAMPLES = [10, 100, 1000, 10000, 79236];
export function renderWidthLegend(container, zoom) {
  const W = 320, lineX0 = 4, lineX1 = 112;
  let yy = 0;
  const rows = WIDTH_SAMPLES.map((p) => {
    const w = widthAt(p, zoom);
    const h = Math.max(15, w + 6);
    const row = { p, w, cy: yy + h / 2 };
    yy += h;
    return row;
  });
  const svg = sv('svg', { viewBox: `0 0 ${W} ${yy}`, role: 'img',
    'aria-label': `Line width shows residents using the road: from a hairline for 10 people to the widest trunk for ${fmt(79236)} people (all of Kozani hospital's catchment).` });
  for (const r of rows) {
    svg.append(sv('line', { x1: lineX0 + r.w / 2, x2: lineX1 - r.w / 2, y1: r.cy, y2: r.cy, stroke: colorAt(r.p > 5000 ? 8 : 40), 'stroke-width': r.w.toFixed(2), 'stroke-linecap': 'round' }));
    svg.append(sv('text', { x: lineX1 + 12, y: r.cy + 4 }, r.p === 79236 ? `${fmt(r.p)} (largest)` : `${fmt(r.p)} residents`));
  }
  container.replaceChildren(svg);
}

// ---------- unit bars ----------
export function renderUnitBars(container, summary) {
  const units = [...summary.units].sort((a, b) => b.share_over_30 - a.share_over_30);
  const max = Math.max(...units.map((u) => u.share_over_30));
  const nodes = [];
  for (const u of units) {
    const bar = el('div', 'bar');
    bar.setAttribute('aria-hidden', 'true');
    const fill = el('i');
    fill.style.width = `${(u.share_over_30 / max) * 100}%`;
    bar.append(fill);
    const v = el('div', 'val', pct(u.share_over_30));
    v.append(' ', el('small', null, `(${fmt(u.over_30)})`));
    nodes.push(el('div', 'u', u.unit), bar, v);
  }
  container.replaceChildren(...nodes);
}

// ---------- dialogs ----------
export function wireDialog(dialog, openers, onOpen) {
  let last = null;
  for (const o of openers) {
    o.addEventListener('click', (ev) => {
      ev.preventDefault();
      last = document.activeElement;
      onOpen?.();
      dialog.showModal();
    });
  }
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (ev) => { if (ev.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { last?.focus?.(); });
}

export function renderSources(ul, sources) {
  ul.replaceChildren(...sources.map((s) => {
    const li = el('li');
    const a = el('a', null, s.name);
    a.href = s.url; a.rel = 'noopener';
    li.append(a, ` — ${s.use}. `, el('span', 'lic', s.licence));
    return li;
  }));
}

// ---------- tables ----------
function buildTable(table, cols, rows, { sortable = false, initial = null } = {}) {
  const thead = el('thead'), tr = el('tr'), tbody = el('tbody');
  let sortKey = initial?.key, sortDir = initial?.dir ?? 1;
  const ths = cols.map((c) => {
    const th = el('th', c.num ? 'num' : null);
    th.scope = 'col';
    if (sortable) {
      const b = el('button', null, c.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        sortDir = sortKey === c.key ? -sortDir : (c.num ? -1 : 1);
        sortKey = c.key;
        draw();
      });
      th.append(b);
    } else th.textContent = c.label;
    tr.append(th);
    return th;
  });
  thead.append(tr);
  table.replaceChildren(thead, tbody);
  const draw = () => {
    let data = rows;
    if (sortKey) {
      const c = cols.find((k) => k.key === sortKey);
      const v = c.sort ?? ((r) => r[c.key]);
      data = [...rows].sort((a, b) => {
        const A = v(a), B = v(b);
        return (typeof A === 'string' ? A.localeCompare(B, 'el') : A - B) * sortDir;
      });
    }
    ths.forEach((th, i) => {
      if (!sortable) return;
      th.setAttribute('aria-sort', cols[i].key === sortKey ? (sortDir > 0 ? 'ascending' : 'descending') : 'none');
    });
    const frag = document.createDocumentFragment();
    for (const r of data) {
      const row = el('tr');
      for (const c of cols) {
        const td = el('td', c.num ? 'num' : null);
        const out = c.render ? c.render(r) : r[c.key];
        if (out instanceof Node) td.append(out); else td.textContent = out ?? '–';
        row.append(td);
      }
      frag.append(row);
    }
    tbody.replaceChildren(frag);
  };
  draw();
}

export function renderTables(D) {
  const hospRows = [...D.hosp.values()].filter((h) => h.in_region || h.residents > 0)
    .sort((a, b) => b.residents - a.residents);
  buildTable(document.getElementById('t-hosp'), [
    { key: 'label', label: 'Hospital' },
    { key: 'name', label: 'Name (Greek)' },
    { key: 'in_region', label: 'In region', render: (r) => (r.in_region ? 'yes' : 'no') },
    { key: 'residents', label: 'Residents served', num: true, render: (r) => fmt(r.residents) },
    { key: 'settlements', label: 'Settlements', num: true },
    { key: 'mean_minutes', label: 'Mean minutes', num: true, render: (r) => (r.mean_minutes == null ? '–' : fmt1(r.mean_minutes)) },
  ], hospRows);

  const unitRows = [...D.summary.units].sort((a, b) => b.share_over_30 - a.share_over_30);
  unitRows.push({ unit: 'Western Macedonia (all)', ...D.summary.region });
  buildTable(document.getElementById('t-units'), [
    { key: 'unit', label: 'Regional unit' },
    { key: 'population', label: 'Residents', num: true, render: (r) => fmt(r.population) },
    { key: 'over_30', label: 'Beyond 30 min', num: true, render: (r) => fmt(r.over_30) },
    { key: 'share_over_30', label: 'Share beyond 30 min', num: true, render: (r) => pct(r.share_over_30, 1) },
    { key: 'mean_minutes', label: 'Mean minutes (population-weighted)', num: true, render: (r) => fmt1(r.mean_minutes) },
  ], unitRows);

  const greek = (r) => { const s = el('span'); s.append(r.name_latin, ' '); s.append(el('span', 'gr', r.name)); return s; };
  buildTable(document.getElementById('t-sett'), [
    { key: 'name_latin', label: 'Settlement', render: greek },
    { key: 'municipality_latin', label: 'Municipality' },
    { key: 'unit', label: 'Regional unit' },
    { key: 'population', label: 'Residents', num: true, render: (r) => fmt(r.population) },
    { key: 'minutes', label: 'Minutes', num: true, render: (r) => fmt1(r.minutes) },
    { key: 'hospital', label: 'Nearest hospital' },
  ], D.S, { sortable: true, initial: { key: 'minutes', dir: -1 } });
  document.getElementById('t-sett-note').textContent = `(all ${D.S.length}, including ${D.S.filter((s) => !s.population).length} with no residents; click a column heading to sort)`;
}
