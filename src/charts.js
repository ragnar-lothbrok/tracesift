import { count, duration, dateTime, tick } from './format.js';

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  e.append(...kids);
  return e;
}
export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]);
    else if (k === 'class') e.className = attrs[k];
    else if (attrs[k] !== false && attrs[k] !== undefined) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
  }
  e.append(...kids);
  return e;
}

const tip = el('div', { class: 'tip', hidden: true });
document.body.append(tip);
export function showTip(ev, rows) {
  tip.replaceChildren(...rows.map((r) => el('div', {}, r)));
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, ev.clientX + 12))}px`;
  tip.style.top = `${ev.clientY + h + 20 > innerHeight ? Math.max(4, ev.clientY - h - 12) : ev.clientY + 16}px`;
}
export const hideTip = () => { tip.hidden = true; };

const H = 168, TOP = 22, BOTTOM = 24, LEFT = 44, RIGHT = 8;

function niceMax(n) {
  if (n <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(n / 4));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s * 4 >= n && Number.isInteger(s)) ?? 10 * p;
  return step * 4;
}
const compact = (n, max) => (max >= 10000 ? Intl.NumberFormat('en-US', { notation: 'compact' }).format(n) : count(n));

// Columns with a hover band and a click for each. Dragging selects a range
// when onRange is given.
function columns(box, { label, bars, value, tipFor, onPick, onRange, xTicks, lines = [], cls }) {
  const W = Math.max(260, box.clientWidth), max = niceMax(Math.max(...bars.map(value)));
  const slot = (W - LEFT - RIGHT) / bars.length, y = (v) => H - BOTTOM - (v / max) * (H - TOP - BOTTOM);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': label });
  for (let i = 0; i <= 4; i += 2) {
    const v = (max / 4) * i;
    root.append(svg('line', { class: 'grid', x1: LEFT, x2: W - RIGHT, y1: y(v), y2: y(v) }), svg('text', { class: 'axis', x: LEFT - 6, y: y(v) + 4, 'text-anchor': 'end' }, compact(v, max)));
  }
  const band = svg('rect', { class: 'band', y: TOP, height: H - TOP - BOTTOM, width: 0 });
  root.append(band);
  const w = Math.min(24, Math.max(1, slot - 2));
  bars.forEach((b, i) => {
    const v = value(b);
    if (v === 0) return;
    const h = Math.max(2, y(0) - y(v)), x = LEFT + i * slot + (slot - w) / 2, r = Math.min(4, w / 2, h);
    root.append(svg('path', { class: `bar ${cls}`, d: `M${x} ${y(0)}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z` }));
  });
  for (const [pos, text] of xTicks(W - LEFT - RIGHT)) {
    const x = LEFT + pos * (W - LEFT - RIGHT);
    root.append(svg('text', { class: 'axis', x, y: H - 6, 'text-anchor': pos < 0.05 ? 'start' : pos > 0.95 ? 'end' : 'middle' }, text));
  }
  // Reference lines carry their names; close neighbours step down a row.
  let lastEnd = -Infinity, row = 0;
  for (const { pos, name } of lines) {
    const x = LEFT + pos * (W - LEFT - RIGHT), flip = x > W - 40;
    row = x < lastEnd ? row + 1 : 0;
    lastEnd = x + 30;
    root.append(svg('line', { class: 'ref', x1: x, x2: x, y1: 4 + row * 12, y2: y(0) }), svg('text', { class: 'reflabel', x: flip ? x - 4 : x + 4, y: 13 + row * 12, 'text-anchor': flip ? 'end' : 'start' }, name));
  }
  const at = (ev) => Math.max(0, Math.min(bars.length - 1, Math.floor(((ev.clientX - root.getBoundingClientRect().left) * (W / root.getBoundingClientRect().width) - LEFT) / slot)));
  let down = -1;
  const mark = (a, b) => { band.setAttribute('x', LEFT + Math.min(a, b) * slot); band.setAttribute('width', (Math.abs(a - b) + 1) * slot); };
  root.addEventListener('pointerdown', (ev) => { down = at(ev); });
  root.addEventListener('pointermove', (ev) => { const i = at(ev); mark(down >= 0 && onRange ? down : i, i); showTip(ev, tipFor(bars[i])); });
  root.addEventListener('pointerleave', () => { down = -1; band.setAttribute('width', 0); hideTip(); });
  root.addEventListener('pointerup', (ev) => {
    const i = at(ev), a = down;
    down = -1;
    hideTip();
    if (a < 0) return;
    if (onRange && a !== i) onRange(bars[Math.min(a, i)], bars[Math.max(a, i)]);
    else onPick(bars[i], i === bars.length - 1);
  });
  box.replaceChildren(root);
}

export function errorChart(box, data, onRange) {
  const b = data.buckets;
  if (!b.length) return empty(box, 'No line in this selection has a time that could be read.');
  const from = b[0].from, to = b[b.length - 1].to, span = to - from;
  columns(box, {
    label: `Error lines over time: ${count(data.errors)} in ${b.length} buckets`, bars: b, value: (x) => x.errors, cls: 'err',
    tipFor: (x) => [`${dateTime(x.from)} UTC`, `${count(x.errors)} error or fatal`, `${count(x.total)} lines in all`],
    onPick: (x) => onRange(x.from, x.to), onRange: (x, y) => onRange(x.from, y.to),
    xTicks: (w) => {
      const n = Math.max(2, Math.min(6, Math.floor(w / 95))), every = Math.max(1, Math.ceil(b.length / n));
      return b.flatMap((x, i) => (i % every === 0 && i / b.length < 0.92 ? [[i / b.length, tick(x.from, data.step, span)]] : []));
    },
  });
}

export function latencyChart(box, data, onRange) {
  if (!data.count) return empty(box, 'No line in this selection has a duration.');
  const b = data.bins, lo = Math.log10(b[0].to), hi = Math.log10(b[b.length - 1].from), n = b.length;
  // Place a value by its bin edges, which are evenly spaced on a log scale.
  const pos = (v) => {
    if (n < 3) return 0.5;
    const unit = (hi - lo) / (n - 2);
    return Math.max(0, Math.min(1, ((v > 0 ? Math.log10(v) : -Infinity) - lo + unit) / unit / n));
  };
  columns(box, {
    label: `Latency histogram of ${count(data.count)} durations`, bars: b, value: (x) => x.count, cls: 'lat',
    tipFor: (x) => [`${duration(x.from)} to ${duration(x.to)}`, `${count(x.count)} lines`],
    onPick: (x, last) => onRange(x.from, x.to, last), onRange: (x, y) => onRange(x.from, y.to, y === b[n - 1]),
    lines: [['p50', data.p50], ['p95', data.p95], ['p99', data.p99]].map(([name, v]) => ({ name, pos: pos(v) })),
    xTicks: (w) => {
      if (n < 3) return [[0.5, duration(data.max)]];
      const all = [];
      for (let e = Math.floor(lo) - 1; e <= hi + 1; e++) {
        const v = 10 ** e, p = pos(v);
        if (p > 0 && p < 1) all.push([p, duration(v)]);
      }
      const every = Math.max(1, Math.ceil(all.length / (w / 60)));
      const some = all.filter((_, i) => i % every === 0);
      return some.length ? some : [[0, duration(data.min)], [1, duration(data.max)]];
    },
  });
}

function empty(box, text) {
  box.replaceChildren(el('p', { class: 'empty' }, text));
}

export function table(head, rows) {
  return el('div', { class: 'tablewrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c)))))));
}
