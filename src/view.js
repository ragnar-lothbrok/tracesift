// A view is the search, the filters, the columns and the field choices,
// carried after the # of a link to this page. A browser never sends that part
// of an address to a server. Of the file itself only its size and number of
// lines are in it, to notice when another file is opened with the link.

import { ROLES, LEVELS } from './fields.js';

export const PREFIX = '#view=';
export const MAX_COLUMNS = 8;

const UNITS = ['ns', 'us', 'ms', 's'];
const text = (v, max) => typeof v === 'string' && v.length <= max;
const range = (v) => Array.isArray(v) && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && v[0] <= v[1];

export function encodeView({ query, filters, columns, mapping, sort, file }) {
  const view = { v: 1 };
  if (query) view.q = query;
  const hidden = LEVELS.filter((_, i) => !filters.levels[i]);
  if (hidden.length) view.hide = hidden;
  if (filters.badOnly) view.bad = true;
  if (filters.time) view.time = filters.time.slice(0, 2);
  if (filters.duration) view.duration = [filters.duration[0], filters.duration[1], !!filters.duration[2]];
  if (filters.trace) view.trace = filters.trace;
  if (columns.length) view.columns = columns;
  view.fields = Object.fromEntries(ROLES.filter((r) => mapping[r]).map((r) => [r, mapping[r]]));
  view.unit = mapping.unit;
  view.timeIs = mapping.timeIs;
  if (sort && sort.by !== 'line') view.sort = [sort.by, !!sort.desc];
  if (file) view.file = [file.bytes, file.lines];
  return PREFIX + encodeURIComponent(JSON.stringify(view));
}

// Takes a whole link or just the part from the # on.
// Returns { query, filters, columns, mapping } or throws an Error that says
// what is wrong. Anything unexpected is refused; nothing is guessed.
export function decodeView(input) {
  const s = input.trim(), at = s.indexOf(PREFIX);
  if (at < 0) throw new Error('That is not a copied view.');
  let view;
  try { view = JSON.parse(decodeURIComponent(s.slice(at + PREFIX.length))); } catch { throw new Error('The copied view is cut off or damaged.'); }
  if (view === null || typeof view !== 'object' || Array.isArray(view)) throw new Error('The copied view is damaged.');
  if (view.v !== 1) throw new Error('This view was made by a newer version of tracesift.');
  const bad = (what) => new Error(`The copied view has a bad ${what}.`);

  if (view.q !== undefined && !text(view.q, 2000)) throw bad('search');
  const hide = view.hide ?? [];
  if (!Array.isArray(hide) || hide.some((l) => !LEVELS.includes(l))) throw bad('level list');
  if (view.bad !== undefined && typeof view.bad !== 'boolean') throw bad('bad-lines switch');
  if (view.time !== undefined && !range(view.time)) throw bad('time range');
  if (view.duration !== undefined && !(range(view.duration) && view.duration[0] >= 0)) throw bad('duration range');
  if (view.trace !== undefined && !text(view.trace, 256)) throw bad('trace id');
  const columns = view.columns ?? [];
  if (!Array.isArray(columns) || columns.length > MAX_COLUMNS || columns.some((c) => !text(c, 200) || c === '') || new Set(columns).size !== columns.length) throw bad('column list');
  const fields = view.fields ?? {};
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).some((r) => !ROLES.includes(r) || !text(fields[r], 200))) throw bad('field list');
  if (!UNITS.includes(view.unit)) throw bad('duration unit');
  if (view.timeIs !== 'start' && view.timeIs !== 'end') throw bad('time setting');

  if (view.sort !== undefined && !(Array.isArray(view.sort) && ['time', 'duration'].includes(view.sort[0]) && typeof view.sort[1] === 'boolean')) throw bad('order');
  if (view.file !== undefined && !(Array.isArray(view.file) && view.file.length === 2 && view.file.every((n) => Number.isSafeInteger(n) && n >= 0))) throw bad('file size');

  return {
    sort: view.sort ? { by: view.sort[0], desc: view.sort[1] } : { by: 'line', desc: false },
    file: view.file ? { bytes: view.file[0], lines: view.file[1] } : null,
    query: view.q ?? '',
    filters: {
      levels: LEVELS.map((l) => !hide.includes(l)),
      badOnly: view.bad === true,
      time: view.time ? [view.time[0], view.time[1]] : null,
      duration: view.duration ? [view.duration[0], view.duration[1], view.duration[2] === true] : null,
      trace: view.trace ?? '',
    },
    columns: [...columns],
    mapping: { ...Object.fromEntries(ROLES.map((r) => [r, fields[r] ?? ''])), unit: view.unit, timeIs: view.timeIs, unitCertain: true },
  };
}

// True when two field choices would index a file the same way.
export function sameMapping(a, b) {
  return ROLES.every((r) => (a[r] ?? '') === (b[r] ?? '')) && a.unit === b.unit && a.timeIs === b.timeIs;
}
