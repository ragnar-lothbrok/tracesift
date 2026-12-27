// Counts the values of one field over a set of lines.

import { getter, toText } from './fields.js';

export const MAX_DISTINCT = 50000;

export class ValueCounter {
  constructor(path) {
    this.get = getter(path);
    this.counts = new Map();
    this.lines = 0;
    this.missing = 0; // lines without the field
    this.bad = 0; // lines that are not JSON objects
    this.uncounted = 0; // lines whose value came after the limit on distinct values
  }

  add(obj) {
    this.lines++;
    if (obj === null) { this.bad++; return; }
    const v = this.get(obj);
    if (v === undefined) { this.missing++; return; }
    const key = v === null ? 'null' : toText(v);
    const n = this.counts.get(key);
    if (n !== undefined) this.counts.set(key, n + 1);
    else if (this.counts.size < MAX_DISTINCT) this.counts.set(key, 1);
    else this.uncounted++;
  }

  // The most common values first; ties in the order they were first seen.
  result(limit = 50) {
    const top = [...this.counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([value, count]) => ({ value: value.length > 300 ? `${value.slice(0, 300)}…` : value, count, term: value.length > 300 ? null : filterTerm(value) }));
    return { lines: this.lines, missing: this.missing, bad: this.bad, uncounted: this.uncounted, distinct: this.counts.size, top };
  }
}

// What to put after "field==" to find exactly this value, or null when the
// one-line search box cannot hold it.
export function filterTerm(value) {
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(value)) return null;
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

// A field name as the search box needs it, or null when it cannot be typed
// there. The search language has no way to quote a name.
export function fieldTerm(path) {
  return /^[A-Za-z_@$][^\s"=<>!~]*$/.test(path) ? path : null;
}
