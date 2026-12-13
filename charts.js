// Graphiques SVG sans dépendance externe, avec réticule + infobulle au toucher.
import { toUTC, fmt, frDate, DAY_MS } from './calc.js';

const NS = 'http://www.w3.org/2000/svg';

function el(name, attrs = {}, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

function niceTicks(min, max, count = 5) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const norm = step0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks, step };
}

function markerPath(shape, x, y, r) {
  switch (shape) {
    case 'square': return `M${x - r},${y - r}h${2 * r}v${2 * r}h${-2 * r}z`;
    case 'diamond': return `M${x},${y - r * 1.3}L${x + r * 1.3},${y}L${x},${y + r * 1.3}L${x - r * 1.3},${y}z`;
    case 'triangle': return `M${x},${y - r * 1.3}L${x + r * 1.2},${y + r}L${x - r * 1.2},${y + r}z`;
    case 'cross': return `M${x - r},${y - r}L${x + r},${y + r}M${x + r},${y - r}L${x - r},${y + r}`;
    default: return `M${x - r},${y}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
  }
}

/**
 * series: [{ id, name, color, points:[{date, value, meta?}], kind:'line'|'dots'|'linedots',
 *            dash?:'4 4', shape?, width?, opacity? }]
 */
export function lineChart(container, { series, unit = '', decimals = 1, height = 230, from, to, emptyText = 'Pas assez de données pour cette période.', note }) {
  container.textContent = '';
  container.classList.add('chart');
  const visible = series.map((s) => ({ ...s, points: s.points.filter((p) => (!from || p.date >= from) && (!to || p.date <= to) && Number.isFinite(p.value)) }));
  const all = visible.flatMap((s) => s.points);

  // Légende (identité jamais portée par la couleur seule : forme + trait)
  const legend = document.createElement('div');
  legend.className = 'legend';
  for (const s of series) {
    const item = document.createElement('span');
    item.className = 'legend-item';
    const sw = el('svg', { width: 22, height: 12, viewBox: '0 0 22 12', 'aria-hidden': 'true' });
    if (s.kind !== 'dots') el('line', { x1: 1, y1: 6, x2: 21, y2: 6, stroke: s.color, 'stroke-width': 2, 'stroke-dasharray': s.dash || null, 'stroke-linecap': 'round' }, sw);
    if (s.kind === 'dots' || s.kind === 'linedots') el('path', { d: markerPath(s.shape, 11, 6, 4), fill: s.shape === 'cross' ? 'none' : s.color, stroke: s.shape === 'cross' ? s.color : 'var(--surface)', 'stroke-width': s.shape === 'cross' ? 2 : 1.5 }, sw);
    item.appendChild(sw);
    item.appendChild(document.createTextNode(s.name));
    legend.appendChild(item);
  }
  container.appendChild(legend);

  if (all.length < 1) {
    const p = document.createElement('p'); p.className = 'chart-empty'; p.textContent = emptyText;
    container.appendChild(p);
    return;
  }

  const width = Math.max(280, container.clientWidth || 340);
  const m = { t: 10, r: 12, b: 26, l: 44 };
  const W = width - m.l - m.r;
  const H = height - m.t - m.b;
  let xmin = Math.min(...all.map((p) => toUTC(p.date)));
  let xmax = Math.max(...all.map((p) => toUTC(p.date)));
  if (from) xmin = Math.min(xmin, toUTC(from));
  if (xmax === xmin) { xmin -= 3 * DAY_MS; xmax += 3 * DAY_MS; }
  const vals = all.map((p) => p.value);
  const pad = (Math.max(...vals) - Math.min(...vals)) * 0.08 || 1;
  const yt = niceTicks(Math.min(...vals) - pad, Math.max(...vals) + pad, 4);
  const X = (d) => m.l + ((toUTC(d) - xmin) / (xmax - xmin)) * W;
  const Y = (v) => m.t + (1 - (v - yt.lo) / (yt.hi - yt.lo)) * H;

  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', class: 'chart-svg' });
  const grid = el('g', { class: 'grid' }, svg);
  for (const v of yt.ticks) {
    el('line', { x1: m.l, x2: m.l + W, y1: Y(v), y2: Y(v) }, grid);
    const t = el('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'axis-label' }, grid);
    t.textContent = fmt(v, yt.step < 1 ? 1 : 0);
  }
  // Ticks temporels
  const spanDays = (xmax - xmin) / DAY_MS;
  const nT = width < 400 ? 3 : 5;
  for (let i = 0; i <= nT; i++) {
    const ms = xmin + ((xmax - xmin) * i) / nT;
    const d = new Date(ms);
    const iso = d.toISOString().slice(0, 10);
    const x = X(iso);
    const t = el('text', { x, y: height - 8, 'text-anchor': i === 0 ? 'start' : i === nT ? 'end' : 'middle', class: 'axis-label' }, grid);
    t.textContent = spanDays > 300
      ? frDate(iso, { month: 'short', year: '2-digit', timeZone: 'UTC' })
      : frDate(iso, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  }
  el('line', { x1: m.l, x2: m.l + W, y1: m.t + H, y2: m.t + H, class: 'baseline' }, svg);

  // Séries
  for (const s of visible) {
    if (!s.points.length) continue;
    const g = el('g', { class: 'series', opacity: s.opacity ?? 1 }, svg);
    if (s.kind !== 'dots' && s.points.length > 1) {
      const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${X(p.date).toFixed(1)},${Y(p.value).toFixed(1)}`).join('');
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2, 'stroke-dasharray': s.dash || null, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, g);
    }
    if (s.kind === 'dots' || s.kind === 'linedots') {
      for (const p of s.points) {
        const shape = (p.meta && p.meta.shape) || s.shape;
        const color = (p.meta && p.meta.color) || s.color;
        el('path', { d: markerPath(shape, X(p.date), Y(p.value), 4.5), fill: shape === 'cross' ? 'none' : color, stroke: shape === 'cross' ? color : 'var(--surface)', 'stroke-width': shape === 'cross' ? 2.2 : 2 }, g);
      }
    }
  }

  // Couche d'interaction
  const cross = el('line', { y1: m.t, y2: m.t + H, class: 'crosshair', visibility: 'hidden' }, svg);
  const hit = el('rect', { x: m.l, y: 0, width: W, height, fill: 'transparent' }, svg);
  const wrap = document.createElement('div');
  wrap.className = 'chart-wrap';
  wrap.appendChild(svg);
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.hidden = true;
  wrap.appendChild(tip);
  container.appendChild(wrap);
  if (note) { const p = document.createElement('p'); p.className = 'chart-note'; p.textContent = note; container.appendChild(p); }

  const dates = [...new Set(all.map((p) => p.date))].sort();
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = clientX - r.left;
    const ms = xmin + ((px - m.l) / W) * (xmax - xmin);
    let best = dates[0]; let bd = Infinity;
    for (const d of dates) { const g = Math.abs(toUTC(d) - ms); if (g < bd) { bd = g; best = d; } }
    const x = X(best);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    tip.textContent = '';
    const h = document.createElement('div'); h.className = 'tt-date'; h.textContent = frDate(best, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
    tip.appendChild(h);
    for (const s of visible) {
      const p = s.points.find((q) => q.date === best);
      if (!p) continue;
      const row = document.createElement('div'); row.className = 'tt-row';
      const sw = document.createElement('span'); sw.className = 'tt-sw'; sw.style.background = (p.meta && p.meta.color) || s.color;
      const name = document.createElement('span'); name.textContent = s.name + ((p.meta && p.meta.label) ? ` (${p.meta.label})` : '');
      const val = document.createElement('b'); val.textContent = `${fmt(p.value, decimals)}${unit}`;
      row.append(sw, name, val);
      tip.appendChild(row);
    }
    tip.hidden = false;
    const tw = tip.offsetWidth;
    let left = x + 10;
    if (left + tw > width) left = x - tw - 10;
    tip.style.left = Math.max(0, left) + 'px';
    tip.style.top = '4px';
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
  hit.addEventListener('pointermove', (e) => show(e.clientX));
  hit.addEventListener('pointerdown', (e) => show(e.clientX));
  hit.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
}
