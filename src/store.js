// The in-memory index: a few fixed-size numbers per line and no line text.
// 8 offset + 4 length + 8 time + 8 duration + 4 trace number + 1 level + 1 flag
// = 34 bytes a line, plus one copy of each distinct trace id. A file with
// OTLP batches needs 4 more, to say which record of its line a row is.

import { extractor } from './fields.js';
import { lineText } from './lines.js';
import { otlpRecords } from './otlp.js';

export const OK = 0, BAD = 1;
export const BYTES_PER_LINE = 34, BYTES_PER_RECORD = 38;
const MAX_TRACES = 2 ** 24 - 1; // a JavaScript Map holds no more entries

const COLUMNS = { offset: Float64Array, length: Uint32Array, time: Float64Array, duration: Float64Array, trace: Uint32Array, level: Uint8Array, flag: Uint8Array };

export class Store {
  constructor(mapping) {
    this.mapping = mapping;
    this.count = 0;
    this.blank = 0;
    this.blankAt = []; // how many rows were indexed when each blank line came
    // Rows are lines, except that a line holding an OTLP batch gives one row
    // for each record in it. `part` is then 1 for its first record, 2 for the
    // next and so on; it stays null until the first batch is seen.
    this.part = null;
    this.batchRow = []; // first row of each batch
    this.batchExtra = []; // rows beyond one per line, up to and including that batch
    this.files = [{ row: 0, lines: 0 }]; // where each file starts
    this.bad = 0;
    this.noTime = 0;
    this.untracked = 0; // lines whose trace id did not fit in the Map
    this.capacity = 0;
    this.traceNames = ['']; // number 0 means "no trace id"
    this.traceNumbers = new Map();
    this.extract = extractor(mapping);
    this.rec = { time: NaN, level: 0, trace: '', duration: NaN };
    this.reserve(4096);
  }

  reserve(n) {
    if (n <= this.capacity) return;
    for (const name in COLUMNS) this[name] = grown(COLUMNS[name], this[name], this.count, n);
    if (this.part) this.part = grown(Uint32Array, this.part, this.count, n);
    this.capacity = n;
  }

  add(offset, length, bytes) {
    if (length === 0) {
      this.#skipBlank();
      return;
    }
    const obj = bytes === null ? null : parseLine(lineText(bytes));
    if (obj === BLANK) {
      this.#skipBlank();
      return;
    }
    const records = obj === null ? null : otlpRecords(obj);
    if (records === null) return this.#addRow(offset, length, obj, 0);
    this.part ??= new Uint32Array(this.capacity);
    this.batchRow.push(this.count);
    this.batchExtra.push(this.extraRows + records.length - 1);
    for (let k = 0; k < records.length; k++) this.#addRow(offset, length, records[k], k + 1);
  }

  // Forgets the last line, which may have been read before it was complete.
  dropLastLine() {
    const at = this.offset[this.count - 1];
    if (this.part?.[this.count - 1]) { this.batchRow.pop(); this.batchExtra.pop(); }
    while (this.count && this.offset[this.count - 1] === at) {
      const i = --this.count;
      if (this.flag[i]) this.bad--; else if (Number.isNaN(this.time[i])) this.noTime--;
      this.flag[i] = this.level[i] = this.trace[i] = 0;
      if (this.part) this.part[i] = 0;
    }
  }

  get extraRows() {
    return this.batchExtra.length ? this.batchExtra[this.batchExtra.length - 1] : 0;
  }

  #addRow(offset, length, obj, part) {
    if (this.count === this.capacity) this.reserve(Math.ceil(this.capacity * 1.6));
    const i = this.count++;
    this.offset[i] = offset;
    this.length[i] = length;
    if (part) this.part[i] = part;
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

  // Call when the bytes of the next file begin.
  startFile() {
    this.files.push({ row: this.count, lines: this.count + this.blank - this.extraRows });
  }

  // Which file a row came from, counting from 0.
  fileOf(i) {
    return last(this.files, (f) => f.row <= i);
  }

  // The line number a text editor would show for a row: blank lines count,
  // every record of a batch shares its line, and each file starts again at 1.
  lineNumber(i) {
    const blanks = last(this.blankAt, (at) => at <= i) + 1;
    const b = last(this.batchRow, (row) => row <= i);
    const extra = b < 0 ? 0 : (b ? this.batchExtra[b - 1] : 0) + Math.min(i - this.batchRow[b], this.batchExtra[b] - (b ? this.batchExtra[b - 1] : 0));
    return i + 1 + blanks - extra - this.files[this.fileOf(i)].lines;
  }

  // For a row that is one record of a batch: its place and the batch size.
  batchOf(i) {
    if (!this.part || !this.part[i]) return null;
    const b = last(this.batchRow, (row) => row <= i);
    return { record: this.part[i], of: this.batchExtra[b] - (b ? this.batchExtra[b - 1] : 0) + 1 };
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

function grown(Type, old, used, n) {
  const bigger = new Type(n);
  if (old) bigger.set(old.subarray(0, used));
  return bigger;
}

// Index of the last item of a sorted list for which test is true, or -1.
function last(items, test) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (test(items[mid])) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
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
