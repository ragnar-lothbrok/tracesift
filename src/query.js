// The search box: words match the raw line, name=value tests a field.
//   timeout service=checkout status>=500 -"health check" path~/api
// = ignores case; == must match exactly.

import { getter, toText } from './fields.js';

const TOKEN = /(-?)(?:([A-Za-z_@$][^\s"=<>!~]*)(!=|>=|<=|==|=|>|<|~))?(?:"((?:[^"\\]|\\.)*)"|(\S+))/y;

export function parseQuery(input) {
  const terms = [];
  let at = 0;
  while (at < input.length) {
    if (/\s/.test(input[at])) { at++; continue; }
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(input);
    if (!m) { // for example "status=" with nothing after it
      const word = /\S+/y;
      word.lastIndex = at;
      const w = word.exec(input)[0];
      terms.push({ kind: 'text', not: false, value: w.toLowerCase() });
      at += w.length;
      continue;
    }
    at = TOKEN.lastIndex;
    const value = m[4] !== undefined ? m[4].replace(/\\(["\\])/g, '$1') : m[5];
    const not = m[1] === '-';
    if (m[2]) terms.push({ kind: 'field', not, path: m[2], op: m[3], value });
    else terms.push({ kind: 'text', not, value: value.toLowerCase() });
  }
  return terms.filter((t) => t.value !== '' || t.kind === 'field');
}

function fieldTest({ path, op, value }) {
  const get = getter(path), num = Number(value), numeric = value.trim() !== '' && !Number.isNaN(num);
  const lower = value.toLowerCase();
  const same = (v) => v !== undefined && (toText(v).toLowerCase() === lower || (numeric && typeof v === 'number' && v === num) || (v === null && lower === 'null'));
  if (op === '=') return (o) => same(get(o));
  if (op === '==') return (o) => { const v = get(o); return v !== undefined && (v === null ? value === 'null' : toText(v) === value); };
  if (op === '!=') return (o) => !same(get(o));
  if (op === '~') return (o) => toText(get(o)).toLowerCase().includes(lower);
  const compare = { '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b }[op];
  return (o) => {
    const v = get(o);
    if (v === undefined || v === null || v === '') return false;
    // Numbers compare as numbers; anything else as text, which suits ISO dates.
    return numeric ? compare(Number(v), num) : compare(String(v), value);
  };
}

// Returns test(rawText) or null when there is nothing to test.
export function compileQuery(input) {
  const terms = parseQuery(input);
  if (terms.length === 0) return null;
  const texts = terms.filter((t) => t.kind === 'text');
  const fields = terms.filter((t) => t.kind === 'field').map((t) => ({ not: t.not, test: fieldTest(t) }));
  return (raw) => {
    if (texts.length) {
      const low = raw.toLowerCase();
      for (const t of texts) if (low.includes(t.value) === t.not) return false;
    }
    if (fields.length) {
      let obj;
      try { obj = JSON.parse(raw); } catch { return false; }
      if (obj === null || typeof obj !== 'object') return false;
      for (const f of fields) if (f.test(obj) === f.not) return false;
    }
    return true;
  };
}

// Filters that need only the index. Returns a sorted Uint32Array of line
// numbers, or null for "every line".
export function selectFromIndex(store, f) {
  const allLevels = !f.levels || f.levels.every(Boolean);
  if (allLevels && !f.badOnly && !f.time && !f.duration && !f.trace) return null;
  const trace = f.trace ? store.traceNumbers.get(f.trace) ?? -1 : 0;
  let out = new Uint32Array(1024), n = 0;
  for (let i = 0; i < store.count; i++) {
    const bad = store.flag[i] !== 0;
    if (f.badOnly ? !bad : bad && !allLevels) continue;
    if (!allLevels && !f.levels[store.level[i]]) continue;
    if (trace !== 0 && store.trace[i] !== trace) continue;
    if (f.time && !(store.time[i] >= f.time[0] && store.time[i] < f.time[1])) continue;
    if (f.duration && !(store.duration[i] >= f.duration[0] && (store.duration[i] < f.duration[1] || (f.duration[2] && store.duration[i] === f.duration[1])))) continue;
    if (n === out.length) {
      const bigger = new Uint32Array(n * 2);
      bigger.set(out);
      out = bigger;
    }
    out[n++] = i;
  }
  return out.slice(0, n);
}
