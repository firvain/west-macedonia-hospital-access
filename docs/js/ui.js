// Page furniture: tooltip, slider curve, keys, the by-regional-unit block, tables, CSV, dialogs.
import { BANDS, fmt, pct, mins, widthAt, roundNice } from './scales.js?v=20261201j';
import { AREA_ORDER, reachedAt } from './data.js?v=20261201j';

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
// Greek text is marked as Greek so screen readers pronounce it properly.
export function greekSpan(text, cls = 'gr') {
  const s = el('span', cls, text);
  s.lang = 'el';
  return s;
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
export const tipShown = () => !tip.hidden;
export function nameNode(latin, greek, cls = 't-title') {
  const d = el('div', cls, latin);
  if (greek && greek !== latin) d.append(' ', greekSpan(greek));
  return d;
}

// ---------- slider: the share of people who have arrived, drawn as the track ----------
export function makeSpark(container, D, max) {
  const W = 1000, H = 100;
  const x = (m) => (Math.min(m, max) / max) * W;
  const y = (n) => H - (n / D.total) * H;
  const pts = [];
  for (let m = 0; m <= max + 1e-9; m += 0.5) pts.push([x(m), y(reachedAt(D, m))]);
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
      knob.style.top = `${4 + (y(reachedAt(D, T)) / H) * 26 - 5}px`;
    },
  };
}

// ---------- keys ----------
export function renderSwatches(...containers) {
  for (const c of containers) c.replaceChildren(...BANDS.map((b) => { const i = el('i'); i.style.background = b.color; return i; }));
}

let legendZoom = null;
export function renderWidthLegend(container, zoom, peopleMax, hospital, force = false) {
  if (!force && legendZoom != null && Math.abs(zoom - legendZoom) < 0.1) return;
  legendZoom = zoom;
  const samples = [100, 1000, 10000, peopleMax];
  const W = Math.max(220, Math.round(container.clientWidth || 250)), x0 = 2, x1 = 70;
  // zoomed far in, the widest road would become a blob in the key: it is drawn at most 14 px wide
  const CAP = 14;
  let yy = 0, capped = false;
  const rows = samples.map((p) => {
    let w = widthAt(p, zoom);
    if (w > CAP) { w = CAP; capped = true; }
    const h = Math.max(16, w + 5);
    const row = { p, w, cy: yy + h / 2 };
    yy += h;
    return row;
  });
  const svg = sv('svg', { viewBox: `0 0 ${W} ${yy}`, role: 'img',
    'aria-label': `Road width shows how many people depend on the road to reach a hospital: from a thin line for 100 people to ${fmt(peopleMax)} people.` });
  for (const r of rows) {
    svg.append(sv('line', { x1: x0 + r.w / 2, x2: x1 - r.w / 2, y1: r.cy, y2: r.cy, stroke: '#5f554c', 'stroke-width': r.w.toFixed(2), 'stroke-linecap': 'round' }));
    const label = `${fmt(r.p === peopleMax ? roundNice(peopleMax) : r.p)} people`;   // a legend entry like the others, no place note
    svg.append(sv('text', { x: x1 + 12, y: r.cy + 4 }, label));
  }
  container.replaceChildren(svg);
}

// ---------- by regional unit ----------
// How many people are more than T minutes from a hospital, for the whole region and for each
// regional unit. T is the slider time in whole minutes (30 while the full network is shown).
// Each bar is the share of that row's own people: a full bar is everyone.
export function makeAreas(containers, D) {
  const regionList = D.areas.flatMap((a) => a.list);
  const rowsData = [
    { area: 'Whole region', people: D.total, beyond: (T) => regionList.reduce((n, [m, p]) => (m > T ? n + p : n), 0), total: true },
    ...AREA_ORDER.map((a) => D.areas.find((x) => x.area === a)),
  ];
  const instances = containers.map((root) => {
    const body = root.querySelector('.areas-body');
    const title = root.querySelector('h2, h3');
    const tTxt = el('span', 'a-title');
    const tag = el('span', 'a-tag');
    title.replaceChildren(tTxt, ' ', tag);
    const rows = rowsData.map((a) => {
      const row = el('div', a.total ? 'area-row total' : 'area-row');
      const name = el('div', 'a-name', a.area);
      const bar = el('div', 'a-bar'); const fill = el('i'); bar.append(fill);
      const nEl = el('span', 'a-n'), pEl = el('span', 'a-p');
      const val = el('div', 'a-val'); val.append(nEl, ' people · ', pEl);
      row.append(name, bar, val);
      return { a, row, fill, nEl, pEl };
    });
    const sub = el('p', 'a-sub', 'Below the whole region are its four regional units (the former prefectures). Each bar shows the share of the people living there; a full bar means everyone. Move the time slider to change the minutes.');
    body.replaceChildren(...rows.map((r) => r.row), sub);
    return { rows, tTxt, tag };
  });

  let lastKey = null;
  return {
    // k: whole minutes; atEnd: the slider is at its end, so the block shows 30 minutes
    set(k, atEnd) {
      const key = `${k}|${atEnd}`;
      if (key === lastKey) return;
      lastKey = key;
      const vals = rowsData.map((a) => a.beyond(k));
      for (const inst of instances) {
        inst.tTxt.textContent = `People more than ${k} ${k === 1 ? 'minute' : 'minutes'} from a hospital`;
        inst.tag.textContent = atEnd ? 'Showing: 30 minutes' : '';
        inst.tag.hidden = !atEnd;
        inst.rows.forEach((r, i) => {
          const share = vals[i] / r.a.people;
          r.fill.style.width = `${(share * 100).toFixed(1)}%`;
          r.nEl.textContent = fmt(vals[i]);
          // a few hundred people out of tens of thousands must not read as "0%"
          r.pEl.textContent = vals[i] > 0 && share < 0.005 ? 'under 1%' : pct(share);
        });
      }
    },
  };
}

// ---------- dialogs ----------
// Focus goes back to whatever opened a dialog. If that was a button inside another dialog that
// has since closed (About opened from the phone's More sheet), it goes to that dialog's opener.
const openerOf = new WeakMap();
function focusBack(elm) {
  let e = elm;
  for (let i = 0; i < 3 && e; i++) {
    const host = e.closest?.('dialog');
    if (!host || host.open) break;
    e = openerOf.get(host);
  }
  if (e && document.contains(e) && e.getClientRects().length) e.focus();
}
export function wireDialog(dialog, openers, onOpen) {
  for (const o of openers) {
    o.addEventListener('click', (ev) => {
      ev.preventDefault();
      const from = document.activeElement;
      const fromDialog = from?.closest?.('dialog');
      openerOf.set(dialog, fromDialog && fromDialog !== dialog ? (openerOf.get(fromDialog) || from) : from);
      document.querySelectorAll('dialog[open]').forEach((d) => { if (d !== dialog) d.close(); });
      onOpen?.();
      dialog.showModal();
    });
  }
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (ev) => { if (ev.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => focusBack(openerOf.get(dialog)));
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
    if (/^https:\/\//.test(s.url)) {
      const a = el('a', null, s.name);
      a.href = s.url; a.rel = 'noopener';
      li.append(a);
    } else li.append(s.name);
    li.append('. ', el('span', 'lic', s.licence));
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
    if (sortKey) data = [...rows].sort((a, b) => { const A = a[sortKey], B = b[sortKey]; return (typeof A === 'string' ? A.localeCompare(B, 'el') : A - B) * sortDir; });
    if (sortable) ths.forEach((th, i) => th.setAttribute('aria-sort', cols[i].key === sortKey ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'));
    const frag = document.createDocumentFragment();
    for (const r of data) {
      const row = el('tr', r.total ? 'total' : null);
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

function unitRows(D) {
  const fig = (a) => ({ half: a.half, longestDrive: a.longestDrive, mean: a.mean });
  const rows = D.areas.map((a) => ({ area: a.area, people: a.people, within15: a.bands[0], b: a.bands.slice(1), over30: a.beyond(30), ...fig(a) }));
  const all = { area: 'Western Macedonia (whole region)', people: D.total, within15: 0, b: [0, 0, 0, 0], over30: 0, total: true, ...fig(D.regionSpread) };
  rows.forEach((r) => { all.within15 += r.within15; r.b.forEach((v, i) => { all.b[i] += v; }); all.over30 += r.over30; });
  rows.push(all);
  for (const r of rows) r.share30 = r.over30 / r.people;
  return rows;
}

// how long the drives are, instead of an average: half within, the share within 30 minutes, the longest
const HALF_COL = { key: 'half', label: 'Half of its people within (min)', num: true };
const W15_COL = { key: 'w15', label: 'People within 15 min', num: true, render: (r) => `${r.w15}%` };
const W30_COL = { key: 'w30', label: 'People within 30 min', num: true, render: (r) => `${r.w30}%` };
const LONGEST_COL = { key: 'longestDrive', label: 'Longest drive (min)', num: true };
export function renderTables(D) {
  const hospRows = [...D.hosp.values()].sort((a, b) => b.residents - a.residents);
  buildTable(document.getElementById('t-hosp'), [
    { key: 'label', label: 'Hospital' },
    { key: 'name', label: 'Name (Greek)', render: (r) => greekSpan(r.name, null) },
    { key: 'residents', label: 'People for whom it is nearest', num: true, render: (r) => fmt(r.residents) },
    { key: 'inhabited', label: 'Inhabited villages and towns', num: true },
    HALF_COL, W15_COL, W30_COL, LONGEST_COL,
  ], hospRows);

  buildTable(document.getElementById('t-units'), [
    { key: 'area', label: 'Regional unit' },
    { key: 'people', label: 'People', num: true, render: (r) => fmt(r.people) },
    { key: 'within15', label: 'Up to 15 min', num: true, render: (r) => fmt(r.within15) },
    { key: 'b0', label: '15–30 min', num: true, render: (r) => fmt(r.b[0]) },
    { key: 'b1', label: '30–45 min', num: true, render: (r) => fmt(r.b[1]) },
    { key: 'b2', label: '45–60 min', num: true, render: (r) => fmt(r.b[2]) },
    { key: 'b3', label: 'Over 60 min', num: true, render: (r) => fmt(r.b[3]) },
    { key: 'over30', label: 'More than 30 min away', num: true, render: (r) => `${fmt(r.over30)} (${pct(r.share30)})` },
    HALF_COL, LONGEST_COL,
  ], unitRows(D));

  // village first, then the two things people look for: minutes and hospital
  const name = (r) => { const s = el('span'); s.append(r.name_latin, ' ', greekSpan(r.name)); return s; };
  buildTable(document.getElementById('t-sett'), [
    { key: 'name_latin', label: 'Village or town', render: name },
    { key: 'minutes', label: 'Drive (min)', num: true, render: (r) => mins(r.minutes) },
    { key: 'hospital', label: 'Nearest hospital' },
    { key: 'population', label: 'People', num: true, render: (r) => fmt(r.population) },
    { key: 'municipality_latin', label: 'Municipality' },
    { key: 'unit', label: 'Regional unit' },
  ], D.S, { sortable: true, initial: { key: 'minutes', dir: -1 } });
  const empty = D.S.filter((s) => !s.population).length;
  document.getElementById('t-sett-note').textContent = `All ${D.S.length} villages and towns (${empty} have no permanent residents). Click a heading to sort.`;
}

// ---------- CSV (generated here, so nothing is fetched) ----------
// Two flavours: standard (comma-separated, decimal point) and one for Excel with Greek regional
// settings (semicolon-separated, decimal comma). Both are UTF-8 with a byte-order mark so Excel
// shows Greek letters correctly.
function csvText(rows, greekExcel) {
  const sep = greekExcel ? ';' : ',';
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (greekExcel && typeof v === 'number' && !Number.isInteger(v)) s = s.replace('.', ',');
    return s.includes(sep) || /["\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + rows.map((r) => r.map(cell).join(sep)).join('\r\n') + '\r\n';
}
function download(name, rows, greekExcel) {
  const url = URL.createObjectURL(new Blob([csvText(rows, greekExcel)], { type: 'text/csv;charset=utf-8' }));
  const a = el('a');
  a.href = url; a.download = greekExcel ? name.replace('.csv', '-excel-greek.csv') : name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export function villageRows(D) {
  const rows = [['code', 'name_greek', 'name_latin', 'municipality_greek', 'municipality_latin', 'regional_unit', 'people_2021', 'drive_minutes', 'nearest_hospital']];
  for (const s of [...D.S].sort((a, b) => b.minutes - a.minutes)) {
    rows.push([s.code, s.name, s.name_latin, s.municipality, s.municipality_latin, s.unit, s.population, Math.round(s.minutes * 10) / 10, s.hospital]);
  }
  return rows;
}
const SPREAD_CSV = ['half_of_people_within_min', 'longest_drive_min', 'average_minutes_per_person'];
const spreadCells = (r) => [r.half, r.longestDrive, r.mean];
export function areaCsvRows(D) {
  const rows = [['regional_unit', 'people_2021', 'up_to_15_min', '15_to_30_min', '30_to_45_min', '45_to_60_min', 'over_60_min', 'more_than_30_min', 'percent_more_than_30_min', ...SPREAD_CSV]];
  for (const r of unitRows(D)) {
    rows.push([r.total ? 'Western Macedonia (whole region)' : r.area, r.people, r.within15, ...r.b, r.over30, Math.round(r.share30 * 1000) / 10, ...spreadCells(r)]);
  }
  return rows;
}
export function hospitalCsvRows(D) {
  const rows = [['hospital', 'name_greek', 'people_2021', 'inhabited_villages_and_towns', 'percent_within_15_min', 'percent_within_30_min', ...SPREAD_CSV]];
  for (const h of [...D.hosp.values()].sort((a, b) => b.residents - a.residents)) rows.push([h.label, h.name, h.residents, h.inhabited, h.w15, h.w30, ...spreadCells(h)]);
  return rows;
}
export function wireCsv(getD) {
  const on = (id, fn) => document.getElementById(id).addEventListener('click', () => { const D = getD(); if (D) fn(D); });
  on('csv-villages', (D) => download('villages-drive-to-hospital.csv', villageRows(D), false));
  on('csv-villages-gr', (D) => download('villages-drive-to-hospital.csv', villageRows(D), true));
  on('csv-areas', (D) => download('regional-units-drive-to-hospital.csv', areaCsvRows(D), false));
  on('csv-areas-gr', (D) => download('regional-units-drive-to-hospital.csv', areaCsvRows(D), true));
  on('csv-hosp', (D) => download('hospitals-drive-times.csv', hospitalCsvRows(D), false));
  on('csv-hosp-gr', (D) => download('hospitals-drive-times.csv', hospitalCsvRows(D), true));
}
