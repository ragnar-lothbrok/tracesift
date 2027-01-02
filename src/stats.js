// Percentiles and chart buckets. Everything is computed from the durations
// and times kept for every line, so nothing here is an estimate.

// Nearest-rank percentile: the smallest value with at least p% of the values
// at or below it. The result is always a value that occurs in the data.
export function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  // Rounding first stops 0.95 * 20 = 19.000000000000004 from becoming 20.
  const rank = Math.ceil(Number(((p / 100) * sorted.length).toFixed(6)));
  return sorted[Math.max(1, rank) - 1];
}

const forEachLine = (store, sel, fn) => {
  if (sel) for (let k = 0; k < sel.length; k++) fn(sel[k]);
  else for (let i = 0; i < store.count; i++) fn(i);
};

export function latency(store, sel, bins = 40) {
  let n = 0;
  forEachLine(store, sel, (i) => { if (store.duration[i] >= 0) n++; });
  const values = new Float64Array(n);
  n = 0;
  forEachLine(store, sel, (i) => { if (store.duration[i] >= 0) values[n++] = store.duration[i]; });
  values.sort();
  if (n === 0) return { count: 0, bins: [] };
  return {
    count: n, min: values[0], max: values[n - 1],
    p50: percentile(values, 50), p95: percentile(values, 95), p99: percentile(values, 99),
    bins: logBins(values, bins),
  };
}

// Bins of equal width on a log scale. Latency usually has a long tail that a
// linear scale squashes into one bar. Each bin is [from, to); the last also
// includes its upper edge.
export function logBins(sorted, bins) {
  const max = sorted[sorted.length - 1];
  const lowest = sorted.find((v) => v > 0);
  if (lowest === undefined || lowest === max) return [{ from: sorted[0], to: max, count: sorted.length }];
  // Zeros and anything tiny go in the first bin; cap the range at 9 decades.
  const lo = Math.log10(Math.max(lowest, max / 1e9)), hi = Math.log10(max);
  const edge = (b) => (b <= 0 ? sorted[0] : b >= bins ? max : 10 ** (lo + ((hi - lo) * b) / bins));
  const out = [];
  let at = 0;
  for (let b = 0; b < bins; b++) {
    const from = edge(b), to = edge(b + 1), start = at;
    while (at < sorted.length && (sorted[at] < to || b === bins - 1)) at++;
    out.push({ from, to, count: at - start });
  }
  return out;
}

const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 15e3, 3e4, 6e4, 12e4, 3e5, 6e5, 9e5, 18e5, 36e5, 72e5, 108e5, 216e5, 432e5, 864e5];

export function timeStep(span, target = 60) {
  const want = span / target;
  return STEPS.find((s) => s >= want) ?? Math.ceil(want / 864e5) * 864e5;
}

export function errorsOverTime(store, sel, target = 60) {
  let min = Infinity, max = -Infinity;
  forEachLine(store, sel, (i) => {
    const t = store.time[i];
    if (t < min) min = t;
    if (t > max) max = t;
  });
  if (min > max) return { step: 0, buckets: [], errors: 0 };
  const step = timeStep(max - min, target);
  const start = Math.floor(min / step) * step;
  const n = Math.floor((max - start) / step) + 1;
  const total = new Uint32Array(n), errors = new Uint32Array(n);
  let all = 0;
  forEachLine(store, sel, (i) => {
    const t = store.time[i];
    if (Number.isNaN(t)) return;
    const b = Math.floor((t - start) / step);
    total[b]++;
    if (store.level[i] >= 5) { errors[b]++; all++; }
  });
  return { step, min, max, errors: all, buckets: Array.from(total, (c, b) => ({ from: start + b * step, to: start + (b + 1) * step, total: c, errors: errors[b] })) };
}

// The rows in another order: by time or duration, either way round. Rows without
// the value go last, and equal ones keep their order in the file.
export function inOrder(store, sel, { by, desc }) {
  if (by !== 'time' && by !== 'duration') return null;
  const key = store[by], rows = sel ? sel.slice() : Uint32Array.from({ length: store.count }, (_, i) => i);
  const way = desc ? -1 : 1;
  const compare = (a, b) => {
    const x = key[a], y = key[b], nx = x !== x, ny = y !== y;
    if (nx || ny) return nx - ny || a - b;
    return (x < y ? -way : x > y ? way : 0) || a - b;
  };
  // Most logs are in time order already; finding that out is much quicker.
  for (let k = 1; k < rows.length; k++) if (compare(rows[k - 1], rows[k]) > 0) return rows.sort(compare);
  return rows;
}

// How many selected lines fall in each of up to `bins` equal parts of the file.
export function positions(store, sel, bins = 240) {
  if (!sel) return null; // nothing is filtered out
  const n = Math.min(bins, store.count), out = new Array(n).fill(0);
  for (let k = 0; k < sel.length; k++) out[Math.floor((sel[k] * n) / store.count)]++;
  return out;
}

// Joins the worker's fine bins into one heap per drawn column and decides how
// many lines one grain stands for. A column with any line has at least a grain.
export function heaps(bins, columns, most = 8) {
  const n = Math.max(1, Math.min(columns, bins.length)), out = new Array(n).fill(0);
  bins.forEach((v, i) => { out[Math.floor((i * n) / bins.length)] += v; });
  const unit = Math.max(1, Math.ceil(Math.max(0, ...out) / most));
  return { unit, lines: out, grains: out.map((v) => Math.ceil(v / unit)) };
}

export function levelCounts(store) {
  const out = new Array(7).fill(0);
  for (let i = 0; i < store.count; i++) if (store.flag[i] === 0) out[store.level[i]]++;
  return out;
}

// One row per trace id in the selection, best first, at most `limit`.
export function topTraces(store, sel, by, limit = 200) {
  const n = store.traceNames.length;
  const lines = new Uint32Array(n), errors = new Uint32Array(n);
  const first = new Float64Array(n).fill(Infinity), longest = new Float64Array(n).fill(-1);
  forEachLine(store, sel, (i) => {
    const t = store.trace[i];
    if (t === 0) return;
    lines[t]++;
    if (store.level[i] >= 5) errors[t]++;
    if (store.time[i] < first[t]) first[t] = store.time[i];
    if (store.duration[i] > longest[t]) longest[t] = store.duration[i];
  });
  const key = { errors, longest, lines }[by];
  let total = 0;
  // Keep a short sorted list instead of sorting what may be millions of ids.
  const top = [];
  for (let t = 1; t < n; t++) {
    if (lines[t] === 0) continue;
    total++;
    if (top.length === limit && key[t] <= key[top[limit - 1]]) continue;
    let lo = 0, hi = top.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (key[top[mid]] >= key[t]) lo = mid + 1; else hi = mid;
    }
    top.splice(lo, 0, t);
    if (top.length > limit) top.pop();
  }
  return { total, rows: top.map((t) => ({ id: store.traceNames[t], lines: lines[t], errors: errors[t], first: first[t], longest: longest[t] })) };
}
