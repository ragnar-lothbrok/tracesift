// The in-memory index: a few fixed-size numbers per line and no line text.
// 8 offset + 4 length + 8 time + 8 duration + 4 trace number + 1 level + 1 flag
// = 34 bytes a line, plus one copy of each distinct trace id.

import { extractor } from './fields.js';

export const OK = 0, BAD = 1;
export const BYTES_PER_LINE = 34;
const MAX_TRACES = 2 ** 24 - 1; // a JavaScript Map holds no more entries

const COLUMNS = { offset: Float64Array, length: Uint32Array, time: Float64Array, duration: Float64Array, trace: Uint32Array, level: Uint8Array, flag: Uint8Array };

export class Store {
  constructor(mapping) {
    this.mapping = mapping;
    this.count = 0;
    this.blank = 0;
    this.blankAt = []; // how many lines were indexed when each blank one came
    this.bad = 0;
    this.noTime = 0;
    this.untracked = 0; // lines whose trace id did not fit in the Map
    this.capacity = 0;
    this.traceNames = ['']; // number 0 means "no trace id"
    this.traceNumbers = new Map();
    this.extract = extractor(mapping);
    this.decoder = new TextDecoder();
    this.rec = { time: NaN, level: 0, trace: '', duration: NaN };
    this.reserve(4096);
  }

  reserve(n) {
    if (n <= this.capacity) return;
    for (const name in COLUMNS) {
      const bigger = new COLUMNS[name](n);
      if (this[name]) bigger.set(this[name].subarray(0, this.count));
      this[name] = bigger;
    }
    this.capacity = n;
  }

  add(offset, length, bytes) {
    if (length === 0) {
      this.#skipBlank();
      return;
    }
    const obj = bytes === null ? null : parseLine(this.decoder.decode(bytes));
    if (obj === BLANK) {
      this.#skipBlank();
      return;
    }
    if (this.count === this.capacity) this.reserve(Math.ceil(this.capacity * 1.6));
    const i = this.count++;
    this.offset[i] = offset;
    this.length[i] = length;
    if (obj === null) {
      this.bad++;
      this.flag[i] = BAD;
      this.time[i] = NaN;
      this.duration[i] = NaN;
      return;
    }
    const r = this.extract(obj, this.rec);
    this.time[i] = r.time;
    if (Number.isNaN(r.time)) this.noTime++;
    this.duration[i] = r.duration;
    this.level[i] = r.level;
    if (r.trace !== '') this.trace[i] = this.#traceNumber(r.trace);
  }

  #skipBlank() {
    this.blank++;
    this.blankAt.push(this.count);
  }

  // The line number a text editor would show, counting blank lines.
  lineNumber(i) {
    let lo = 0, hi = this.blankAt.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.blankAt[mid] <= i) lo = mid + 1; else hi = mid;
    }
    return i + 1 + lo;
  }

  #traceNumber(id) {
    let n = this.traceNumbers.get(id);
    if (n === undefined) {
      if (this.traceNumbers.size >= MAX_TRACES) {
        this.untracked++;
        return 0;
      }
      n = this.traceNames.push(id) - 1;
      this.traceNumbers.set(id, n);
    }
    return n;
  }
}

export const BLANK = Symbol('blank');

// The parsed object, null for a bad line, or BLANK. A line such as `42` is
// valid JSON but not a log record, so it counts as bad.
export function parseLine(text) {
  try {
    const v = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return text.trim() === '' ? BLANK : null;
  }
}

export function whyBad(text) {
  try {
    JSON.parse(text);
    return 'Valid JSON, but not an object';
  } catch (e) {
    return `Not valid JSON: ${e.message}`;
  }
}
