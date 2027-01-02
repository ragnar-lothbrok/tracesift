// Turns the bytes of a line into what a row shows. A row is normally a whole
// line; in a file of OTLP batches it is one record of its line.

import { lineText } from './lines.js';
import { parseLine } from './store.js';
import { otlpRecords } from './otlp.js';
import { getter, toText } from './fields.js';

export const MAX_CELL = 400;

export class RowReader {
  constructor(store) {
    this.store = store;
    this.message = getter(store.mapping.message);
    this.cachedAt = -1; // offset of the batch line parsed last
    this.cached = null;
  }

  #record(i, bytes) {
    const at = this.store.offset[i];
    if (at !== this.cachedAt) {
      this.cached = otlpRecords(parseLine(lineText(bytes))) ?? [];
      this.cachedAt = at;
    }
    return this.cached[this.store.part[i] - 1] ?? null;
  }

  isRecord(i) {
    return this.store.part !== null && this.store.part[i] !== 0;
  }

  // The text that is searched and exported.
  text(i, bytes) {
    return this.isRecord(i) ? JSON.stringify(this.#record(i, bytes)) : lineText(bytes);
  }

  // The parsed object, or null for a bad line.
  object(i, bytes) {
    if (this.isRecord(i)) return this.#record(i, bytes);
    if (this.store.flag[i]) return null;
    const obj = parseLine(lineText(bytes));
    return typeof obj === 'object' ? obj : null;
  }

  // One row of the table. `columns` are extra field paths chosen by the user.
  row(i, bytes, columns = [], max = MAX_CELL) {
    const s = this.store, bad = s.flag[i] !== 0;
    const obj = bad ? null : this.object(i, bytes);
    const text = obj ? '' : lineText(max <= 65536 && bytes.length > 65536 ? bytes.subarray(0, 65536) : bytes);
    return {
      n: i, number: s.lineNumber(i), file: s.fileOf(i), bad: !obj,
      time: s.time[i], level: s.level[i], duration: s.duration[i], trace: s.traceNames[s.trace[i]],
      message: (obj ? toText(this.message(obj)) || this.text(i, bytes) : text).slice(0, max),
      extra: columns.map((path) => (obj ? toText(getter(path)(obj)).slice(0, max) : '')),
    };
  }
}
