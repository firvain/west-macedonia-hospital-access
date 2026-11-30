// Page furniture: tooltip, slider sparkline, keys, the by-area block, tables, CSV, dialogs.
import { BANDS, fmt, pct, mins, widthAt, roundNice } from './scales.js';
import { AREA_ORDER } from './data.js';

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

// ---------- slider: cumulative sparkline as the track ----------
export function makeSpark(container, D, max) {
  const W = 1000, H = 100;
  const total = D.total;
  const x = (m) => (Math.min(m, max) / max) * W;
  const y = (n) => H - (n / total) * H;
  // share of people reached at each minute, sampled every 0.5 min
  const pts = [];
  for (let m = 0; m <= max + 1e-9; m += 0.5) pts.push([x(m), y(reachAt(D, m))]);
  const line = pts.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('');
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
  svg.append(sv('path', { class: 'area', d: `${line}L${W},${H}L0,${H}Z` }));
  const clip = sv('clipPath', { id: 'spark-clip' });
  const clipRect = sv('rect', { x: 0, y: 0, width: W, height: H });
  clip.append(clipRect);
  svg.append(clip);
  svg.append(sv('path', { class: 'reached', d: `${line}L${W},${H}L0,${H}Z`, 'clip-path': 'url(#spark-clip)' }));
  svg.append(sv('line', { class: 'g30', x1: x(30), x2: x(30), y1: 0, y2: H }));
  svg.append(sv('path', { class: 'ln', d: line }));
  svg.append(sv('line', { class: 'base', x1: 0, x2: W, y1: H, y2: H }));
  container.append(svg);
  const knob = el('div', 'knob');
  container.parentElement.append(knob);
  return {
    set(T) {
      clipRect.setAttribute('width', x(T));
      knob.style.left = `${(Math.min(T, max) / max) * 100}%`;
      knob.style.top = `${4 + (y(reachAt(D, T)) / H) * 26 - 5}px`;
    },
  };
}
function reachAt(D, T) {
  const { mins: m, cum } = D.reach;
  let lo = 0, hi = m.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid] <= T + 1e-9) lo = mid + 1; else hi = mid; }
  return lo ? cum[lo - 1] : 0;
}

// ---------- keys ----------
export function renderSwatches(...containers) {
  for (const c of containers) {
    c.replaceChildren(...BANDS.map((b) => { const i = el('i'); i.style.background = b.color; return i; }));
  }
}

export function renderWidthLegend(container, zoom, peopleMax, hospital) {
  const top = roundNice(peopleMax);
  const samples = [100, 1000, 10000, peopleMax];
  const W = Math.max(220, Math.round(container.clientWidth || 250)), x0 = 2, x1 = 70;
  let yy = 0;
  const rows = samples.map((p) => {
    const w = widthAt(p, zoom);
    const h = Math.max(16, w + 5);
    const row = { p, w, cy: yy + h / 2 };
    yy += h;
    return row;
  });
  const svg = sv('svg', { viewBox: `0 0 ${W} ${yy}`, role: 'img',
    'aria-label': `Road width shows how many people depend on the road to reach a hospital: from a thin line for 100 people to ${fmt(peopleMax)} people on the main road into ${hospital} (everyone whose nearest hospital is ${hospital}).` });
  for (const r of rows) {
    svg.append(sv('line', { x1: x0 + r.w / 2, x2: x1 - r.w / 2, y1: r.cy, y2: r.cy, stroke: '#5f554c', 'stroke-width': r.w.toFixed(2), 'stroke-linecap': 'round' }));
    const label = r.p === peopleMax ? `${fmt(top)} (main road into ${hospital})` : `${fmt(r.p)} people`;
    svg.append(sv('text', { x: x1 + 12, y: r.cy + 4 }, label));
  }
  container.replaceChildren(svg);
}

// ---------- by area ----------
// Bars: people more than 15 minutes away, on one scale for all four areas, split into the
// minutes bands. The people within 15 minutes are given as a number at the left, because
// Kozani's near band would otherwise dwarf everything else.
export function makeAreas(containers, D) {
  const areas = AREA_ORDER.map((a) => D.areas.find((x) => x.area === a));
  const far = (a) => a.people - a.bands[0];
  const scaleMax = Math.max(...areas.map(far));
  const instances = containers.map((root) => {
    const body = root.querySelector('.areas-body');
    const sub = el('p', 'a-sub', 'Western Macedonia has four regional units, the former prefectures (νομοί): Kozani, Grevena, Kastoria and Florina. Bars show people more than 15 minutes from a hospital, coloured by minutes, on one scale. The tick and the line under each bar follow the time slider; the faded part is already within reach.');
    const head = el('div', 'area-head');
    head.setAttribute('aria-hidden', 'true');
    head.append(el('span'), el('span', 'num', 'up to 15 min'), el('span', null, 'more than 15 min →'));
    const rows = areas.map((a) => {
      const row = el('div', a.area === 'Grevena' ? 'area-row hl' : 'area-row');
      const name = el('div', 'a-name', a.area);
      name.append(el('small', null, `${fmt(a.people)} people`));
      const near = el('div', 'a-near', fmt(a.bands[0]));
      const svg = sv('svg', { viewBox: '0 0 200 12', preserveAspectRatio: 'none', role: 'img',
        'aria-label': `${a.area}: ${fmt(a.people)} people. ${fmt(a.bands[0])} within 15 minutes; ${BANDS.slice(1).map((b, i) => `${fmt(a.bands[i + 1])} ${b.label} minutes`).join(', ')}.` });
      let x = 0;
      const segs = [];
      a.bands.slice(1).forEach((n, i) => {
        const w = (n / scaleMax) * 200;
        if (w > 0) {
          const r = sv('rect', { x: x.toFixed(2), y: 0, width: Math.max(0.4, w - 0.8).toFixed(2), height: 12, fill: BANDS[i + 1].color });
          svg.append(r);
          segs.push({ r, x0: x, x1: x + w });
        }
        x += w;
      });
      const shade = sv('rect', { x: 0, y: 0, width: 0, height: 12, fill: '#fbf8f2', opacity: 0.62 });
      const mark = sv('line', { x1: 0, x2: 0, y1: -3, y2: 15, stroke: '#2b2420', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' });
      svg.append(shade, mark);
      // follows the slider: "More than T min: N people, x%"
      const farTxt = el('div', 'a-far');
      const tEl = el('span', 'a-t', '30'), nEl = el('span', 'a-n'), pEl = el('span', 'a-p');
      const b = el('b');
      b.append(nEl, ' people, ', pEl);
      farTxt.append('More than ', tEl, ' min: ', b);
      row.append(name, near, svg, farTxt);
      return { a, row, shade, mark, width: x, tEl, nEl, pEl };
    });
    const legend = el('div', 'a-legend');
    legend.setAttribute('aria-hidden', 'true');
    BANDS.slice(1).forEach((b) => { const s = el('span'); const i = el('i'); i.style.background = b.color; s.append(i, `${b.label}`); legend.append(s); });
    legend.append(el('span', null, 'min'));
    body.replaceChildren(sub, head, ...rows.map((r) => r.row), legend);
    return { rows };
  });

  let lastKey = '';
  return {
    // Tref: the minute mark shown on the bars (the slider time, or 30 when the full network is shown)
    set(Tref) {
      const k = Math.floor(Tref);
      if (k === lastKey) return;
      lastKey = k;
      for (const inst of instances) {
        for (const r of inst.rows) {
          // people between 15 minutes and Tref sit left of the mark
          const reached = Math.max(0, (r.a.people - r.a.bands[0]) - r.a.beyond(Math.max(15, k)));
          const xm = (reached / scaleMax) * 200;
          r.shade.setAttribute('width', xm.toFixed(2));
          r.mark.setAttribute('x1', xm.toFixed(2)); r.mark.setAttribute('x2', xm.toFixed(2));
          const n = r.a.beyond(k);
          r.tEl.textContent = String(k);
          r.nEl.textContent = fmt(n);
          r.pEl.textContent = pct(n / r.a.people);
        }
      }
    },
  };
}

// ---------- dialogs ----------
export function wireDialog(dialog, openers, onOpen) {
  let last = null;
  for (const o of openers) {
    o.addEventListener('click', (ev) => {
      ev.preventDefault();
      last = document.activeElement;
      document.querySelectorAll('dialog[open]').forEach((d) => { if (d !== dialog) d.close(); });
      onOpen?.();
      dialog.showModal();
    });
  }
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (ev) => { if (ev.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { if (last && document.contains(last)) last.focus?.(); });
}

const SOURCE_LABELS = [
  [/OpenStreetMap/i, 'Roads, hospitals, borders and lakes'],
  [/ELSTAT|Statistical/i, 'Villages, towns and the number of people living in each'],
  [/Copernicus/i, 'Heights, used for slopes in the road speeds'],
];
export function renderSources(ul, sources) {
  ul.replaceChildren(...sources.map((s) => {
    const li = el('li');
    const what = SOURCE_LABELS.find(([re]) => re.test(s.name))?.[1];
    if (what) li.append(`${what}: `);
    const a = el('a', null, s.name);
    a.href = s.url; a.rel = 'noopener';
    li.append(a, '. ', el('span', 'lic', s.licence));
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
      b.addEventListener('click', () => { sortDir = sortKey === c.key ? -sortDir : (c.num ? -1 : 1); sortKey = c.key; draw(); });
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
      const v = cols.find((k) => k.key === sortKey).sort ?? ((r) => r[sortKey]);
      data = [...rows].sort((a, b) => { const A = v(a), B = v(b); return (typeof A === 'string' ? A.localeCompare(B, 'el') : A - B) * sortDir; });
    }
    if (sortable) ths.forEach((th, i) => th.setAttribute('aria-sort', cols[i].key === sortKey ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'));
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
  const hospRows = [...D.hosp.values()].sort((a, b) => b.residents - a.residents);
  buildTable(document.getElementById('t-hosp'), [
    { key: 'label', label: 'Hospital' },
    { key: 'name', label: 'Name (Greek)' },
    { key: 'residents', label: 'People for whom it is nearest', num: true, render: (r) => fmt(r.residents) },
    { key: 'settlements', label: 'Villages and towns', num: true },
    { key: 'mean_minutes', label: 'Average drive (min)', num: true, render: (r) => (r.mean_minutes == null ? '–' : mins(r.mean_minutes)) },
  ], hospRows);

  const unitRows = D.areas.map((a) => areaRow(a, D));
  const all = { area: 'Western Macedonia', people: D.total, within15: 0, b: [0, 0, 0, 0], over30: 0 };
  unitRows.forEach((r) => { all.within15 += r.within15; r.b.forEach((v, i) => { all.b[i] += v; }); all.over30 += r.over30; });
  all.share30 = all.over30 / all.people;
  unitRows.push(all);
  buildTable(document.getElementById('t-units'), [
    { key: 'area', label: 'Regional unit' },
    { key: 'people', label: 'People', num: true, render: (r) => fmt(r.people) },
    { key: 'within15', label: 'Up to 15 min', num: true, render: (r) => fmt(r.within15) },
    { key: 'b0', label: '15–30 min', num: true, render: (r) => fmt(r.b[0]) },
    { key: 'b1', label: '30–45 min', num: true, render: (r) => fmt(r.b[1]) },
    { key: 'b2', label: '45–60 min', num: true, render: (r) => fmt(r.b[2]) },
    { key: 'b3', label: 'Over 60 min', num: true, render: (r) => fmt(r.b[3]) },
    { key: 'over30', label: 'More than 30 min away', num: true, render: (r) => `${fmt(r.over30)} (${pct(r.share30)})` },
  ], unitRows);

  const greek = (r) => { const s = el('span'); s.append(r.name_latin, ' '); s.append(el('span', 'gr', r.name)); return s; };
  buildTable(document.getElementById('t-sett'), [
    { key: 'name_latin', label: 'Village or town', render: greek },
    { key: 'municipality_latin', label: 'Municipality' },
    { key: 'unit', label: 'Regional unit' },
    { key: 'population', label: 'People', num: true, render: (r) => fmt(r.population) },
    { key: 'minutes', label: 'Drive (min)', num: true, render: (r) => mins(r.minutes) },
    { key: 'hospital', label: 'Nearest hospital' },
  ], D.S, { sortable: true, initial: { key: 'minutes', dir: -1 } });
  const empty = D.S.filter((s) => !s.population).length;
  document.getElementById('t-sett-note').textContent = `All ${D.S.length} villages and towns (${empty} have no permanent residents). Click a heading to sort.`;
}

function areaRow(a) {
  const over30 = a.beyond(30);
  return { area: a.area, people: a.people, within15: a.bands[0], b: a.bands.slice(1), over30, share30: over30 / a.people };
}

// ---------- CSV (generated here, so nothing is fetched) ----------
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function download(name, rows) {
  const text = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = el('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export function wireCsv(D) {
  document.getElementById('csv-villages').addEventListener('click', () => {
    const rows = [['code', 'name_greek', 'name_latin', 'municipality_greek', 'municipality_latin', 'regional_unit', 'people_2021', 'drive_minutes', 'nearest_hospital']];
    for (const s of [...D.S].sort((a, b) => b.minutes - a.minutes)) {
      rows.push([s.code, s.name, s.name_latin, s.municipality, s.municipality_latin, s.unit, s.population, s.minutes.toFixed(1), s.hospital]);
    }
    download('villages-drive-to-hospital.csv', rows);
  });
  document.getElementById('csv-areas').addEventListener('click', () => {
    const rows = [['regional_unit', 'people_2021', 'up_to_15_min', '15_30_min', '30_45_min', '45_60_min', 'over_60_min', 'more_than_25_min', 'more_than_30_min', 'more_than_35_min', 'share_more_than_30_min']];
    for (const a of D.areas) {
      rows.push([a.area, a.people, ...a.bands, a.beyond(25), a.beyond(30), a.beyond(35), (a.beyond(30) / a.people).toFixed(3)]);
    }
    download('areas-drive-to-hospital.csv', rows);
  });
}
