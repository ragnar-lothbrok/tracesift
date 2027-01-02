// Cuts an input into records, whatever shape each file has: one JSON object on
// each line, or one JSON document (a big array, or indented objects one after
// another). The shape is decided from the start of each file.

import { LineSplitter, DEFAULT_MAX_LINE, lineText } from './lines.js';

const LOOK = 64 * 1024; // how much of a file is enough to see its shape
const QUOTE = 34, BACKSLASH = 92, COMMA = 44, OPEN = 123, CLOSE = 125, OPEN_LIST = 91, CLOSE_LIST = 93;
const isSpace = (b) => b === 32 || b === 10 || b === 13 || b === 9;

// True for a file that is one JSON document rather than a line for each record.
export function isDocument(start, whole) {
  let i = start[0] === 0xef && start[1] === 0xbb && start[2] === 0xbf ? 3 : 0;
  while (i < start.length && isSpace(start[i])) i++;
  const nl = start.indexOf(10, i), end = nl < 0 ? start.length : nl;
  if (start[i] === OPEN) return lineText(start.subarray(i, end)).trim() === '{';
  if (start[i] !== OPEN_LIST) return false;
  if (nl < 0) return true; // one line, or a first line too long to see the end of
  try { JSON.parse(lineText(start.subarray(i, end))); } catch { return true; }
  // A whole array on the first line: a document only if nothing follows it.
  for (let k = end; k < start.length; k++) if (!isSpace(start[k])) return false;
  return whole;
}

// Finds the records of a JSON document by counting brackets outside strings.
// Same callback as LineSplitter. What is not an object is passed on too, so it
// is counted as bad instead of vanishing.
export class DocumentSplitter {
  constructor(onRecord, { maxLine = DEFAULT_MAX_LINE, at = 0 } = {}) {
    Object.assign(this, { onRecord, maxLine, at, first: at });
    this.inList = false; // inside the outer array
    this.depth = 0; // brackets open inside the record
    this.string = this.escaped = false;
    this.start = -1; // file offset of the record being read, or -1
    this.scalar = false; // it is a bare number or word
    this.parts = [];
    this.held = 0;
  }

  push(chunk) {
    let from = 0; // where the current record begins in this chunk
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      if (this.string) {
        if (this.escaped) this.escaped = false;
        else if (b === BACKSLASH) this.escaped = true;
        else if (b === QUOTE) {
          this.string = false;
          if (this.depth === 0) this.#finish(chunk, from, i + 1);
        }
        continue;
      }
      if (this.start < 0) {
        if (isSpace(b) || b === COMMA) continue;
        if (this.at + i < this.first + 3 && b >= 0xbb) continue; // byte order mark
        if (b === OPEN_LIST && !this.inList) { this.inList = true; continue; }
        if (b === CLOSE_LIST && this.inList) { this.inList = false; continue; }
        this.start = this.at + i;
        from = i;
        this.scalar = b !== OPEN && b !== OPEN_LIST && b !== QUOTE;
      } else if (this.scalar) {
        if (isSpace(b) || b === COMMA || b === CLOSE_LIST) { this.#finish(chunk, from, i); i--; }
        continue;
      }
      if (b === QUOTE) this.string = true;
      else if (b === OPEN || b === OPEN_LIST) this.depth++;
      else if ((b === CLOSE || b === CLOSE_LIST) && --this.depth === 0) this.#finish(chunk, from, i + 1);
    }
    if (this.start >= 0) this.#hold(chunk.slice(from));
    this.at += chunk.length;
  }

  end() {
    if (this.start >= 0) this.#finish(new Uint8Array(0), 0, 0); // cut short
  }

  #hold(bytes) {
    this.held += bytes.length;
    if (this.held > this.maxLine) this.parts = [];
    else this.parts.push(bytes);
  }

  #finish(chunk, from, to) {
    let bytes = chunk.subarray(from, to);
    const length = this.held + bytes.length;
    if (length > this.maxLine) bytes = null;
    else if (this.held) {
      const whole = new Uint8Array(length);
      let at = 0;
      for (const p of [...this.parts, bytes]) { whole.set(p, at); at += p.length; }
      bytes = whole;
    }
    this.onRecord(this.start, length, bytes);
    this.start = -1;
    this.depth = this.held = 0;
    this.string = this.escaped = this.scalar = false;
    this.parts = [];
  }
}

// Takes the chunks of one file after another.
export class RecordSplitter {
  constructor(onRecord, { at = 0, lines = false } = {}) {
    Object.assign(this, { onRecord, at });
    this.documents = 0; // files that were JSON documents
    this.inner = lines ? this.#lines() : null;
    this.waiting = [];
    this.seen = 0;
  }
  #lines() {
    const s = new LineSplitter(this.onRecord);
    s.lineStart = this.at;
    return s;
  }
  // Call before the first chunk of another file.
  endFile() { this.end(); this.inner = null; }
  push({ bytes }) {
    if (this.inner) { this.inner.push(bytes); this.at += bytes.length; return; }
    if (this.seen === 0 && bytes.length >= LOOK) return this.#decide(bytes, false);
    this.waiting.push(bytes.slice());
    this.seen += bytes.length;
    if (this.seen >= LOOK) this.#decide(this.#joined(), false);
  }
  end() {
    if (!this.inner && this.seen) this.#decide(this.#joined(), true);
    this.inner?.end();
  }
  #joined() {
    const all = new Uint8Array(this.seen);
    let at = 0;
    for (const p of this.waiting) { all.set(p, at); at += p.length; }
    this.waiting = [];
    this.seen = 0;
    return all;
  }
  #decide(bytes, whole) {
    if (isDocument(bytes, whole)) { this.documents++; this.inner = new DocumentSplitter(this.onRecord, { at: this.at }); } else this.inner = this.#lines();
    this.inner.push(bytes);
    this.at += bytes.length;
  }
}
