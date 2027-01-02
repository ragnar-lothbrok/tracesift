// The search box: words match the raw line, name=value tests a field.
//   timeout service=checkout status>=500 -"health check" path~/api
// = ignores case; == must match exactly.

import { getter, toText } from './fields.js';

// =~ and re: take a regular expression; OR separates alternatives.

const TOKEN = /(-?)(?:([A-Za-z_@$][^\s"=<>!~]*)(!=|>=|<=|=~|==|=|>|<|~))?(?:"((?:[^"\\]|\\.)*)"|(\S+))/y;
const PATTERN = /(-?)re:(?:"((?:[^"\\]|\\.)*)"|(\S+))/y;
const plain = (quoted) => quoted.replace(/\\(["\\])/g, '$1');

// Every term in order, with where it ends; { kind: 'or' } between alternatives.
function tokens(input) {
  const out = [];
  let at = 0;
  while (at < input.length) {
    if (/\s/.test(input[at])) { at++; continue; }
    const start = at;
    const or = /OR(?=\s|$)/y;
    or.lastIndex = PATTERN.lastIndex = TOKEN.lastIndex = at;
    if (or.test(input)) { at += 2; out.push({ kind: 'or', start, end: at }); continue; }
    const p = PATTERN.exec(input);
    if (p) {
      at = PATTERN.lastIndex;
      // Backslashes belong to the pattern; only \" is undone.
      out.push({ kind: 'pattern', not: p[1] === '-', value: p[2] !== undefined ? p[2].replaceAll('\\"', '"') : p[3], start, end: at });
      continue;
    }
    const m = TOKEN.exec(input);
    if (!m) { // for example "status=" with nothing after it
      const word = /\S+/y;
      word.lastIndex = at;
      const w = word.exec(input)[0];
      at += w.length;
      out.push({ kind: 'text', not: false, value: w.toLowerCase(), start, end: at });
      continue;
    }
    at = TOKEN.lastIndex;
    const not = m[1] === '-';
    const value = m[4] === undefined ? m[5] : m[3] === '=~' ? m[4].replaceAll('\\"', '"') : plain(m[4]);
    if (m[2]) out.push({ kind: 'field', not, path: m[2], op: m[3], value, start, end: at });
    else out.push({ kind: 'text', not, value: value.toLowerCase(), start, end: at });
  }
  return out.filter((t) => t.value !== '' || t.kind === 'field');
}

// The alternatives of a search, each a list of terms that must all hold.
function alternatives(input) {
  const groups = [[]];
  for (const t of tokens(input)) if (t.kind === 'or') groups.push([]); else groups.at(-1).push(t);
  return groups.filter((g) => g.length);
}
export function parseQuery(input) {
  return alternatives(input).map((g) => g.map(({ start, end, ...t }) => t));
}

// The search with one more term that every alternative must meet.
export function addTerm(input, term) {
  const groups = alternatives(input);
  return groups.length ? groups.map((g) => `${input.slice(g[0].start, g.at(-1).end)} ${term}`).join(' OR ') : term;
}

function pattern(text) {
  try { return new RegExp(text, 'i'); } catch { throw new Error(`"${text}" is not a complete pattern. Put plain text in quotes instead.`); }
}

function fieldTest({ path, op, value }) {
  const get = getter(path), num = Number(value), numeric = value.trim() !== '' && !Number.isNaN(num);
  const lower = value.toLowerCase();
  const same = (v) => v !== undefined && (toText(v).toLowerCase() === lower || (numeric && typeof v === 'number' && v === num) || (v === null && lower === 'null'));
  if (op === '=') return (o) => same(get(o));
  if (op === '==') return (o) => { const v = get(o); return v !== undefined && (v === null ? value === 'null' : toText(v) === value); };
  if (op === '!=') return (o) => !same(get(o));
  if (op === '=~') { const re = pattern(value); return (o) => { const v = get(o); return v !== undefined && re.test(toText(v)); }; }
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
  const groups = parseQuery(input).map((terms) => ({
    texts: terms.filter((t) => t.kind === 'text'),
    patterns: terms.filter((t) => t.kind === 'pattern').map((t) => ({ not: t.not, re: pattern(t.value) })),
    fields: terms.filter((t) => t.kind === 'field').map((t) => ({ not: t.not, test: fieldTest(t) })),
  }));
  if (groups.length === 0) return null;
  const anyText = groups.some((g) => g.texts.length);
  return (raw) => {
    const low = anyText ? raw.toLowerCase() : '';
    let obj; // parsed at most once
    return groups.some(({ texts, patterns, fields }) => {
      for (const t of texts) if (low.includes(t.value) === t.not) return false;
      for (const p of patterns) if (p.re.test(raw) === p.not) return false;
      if (fields.length) {
        if (obj === undefined) { try { obj = JSON.parse(raw); } catch { obj = null; } }
        if (obj === null || typeof obj !== 'object') return false;
        for (const f of fields) if (f.test(obj) === f.not) return false;
      }
      return true;
    });
  };
}

// Filters that need only the index. Returns a sorted Uint32Array of line
// numbers, or null for "every line". Rows before `from` are not looked at.
export function selectFromIndex(store, f, from = 0) {
  const allLevels = !f.levels || f.levels.every(Boolean);
  if (allLevels && !f.badOnly && !f.time && !f.duration && !f.trace && f.file === undefined) return null;
  const trace = f.trace ? store.traceNumbers.get(f.trace) ?? -1 : 0;
  let out = new Uint32Array(1024), n = 0;
  const one = f.file !== undefined, start = one ? store.files[f.file]?.row ?? store.count : 0, end = one ? store.files[f.file + 1]?.row ?? store.count : store.count;
  for (let i = Math.max(from, start); i < end; i++) {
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
