// Splits a stream of byte chunks into lines.
//
// Splitting happens on bytes, not text. In UTF-8 the byte 0x0A never appears
// inside a multi-byte character, so a character cut in half by a chunk
// boundary is whole again by the time its line is decoded.

export const DEFAULT_MAX_LINE = 32 * 1024 * 1024;

export class LineSplitter {
  // onLine(offset, length, bytes). `length` leaves out the line ending.
  // `bytes` is null when the line is longer than maxLine: it is still
  // reported, but its content is not held in memory.
  constructor(onLine, maxLine = DEFAULT_MAX_LINE) {
    this.onLine = onLine;
    this.maxLine = maxLine;
    this.parts = [];
    this.carried = 0; // bytes of the unfinished line seen so far
    this.tooLong = false;
    this.lineStart = 0; // file offset of the unfinished line
    this.lastByte = -1; // last byte of the unfinished line
  }

  push(chunk) {
    let pos = 0;
    for (;;) {
      const nl = chunk.indexOf(10, pos);
      if (nl === -1) break;
      if (this.carried === 0) {
        this.#emit(chunk, pos, nl);
        this.lineStart += nl - pos + 1;
      } else {
        this.#carry(chunk.subarray(pos, nl));
        this.lineStart += this.#flushCarried() + 1;
      }
      pos = nl + 1;
    }
    if (pos < chunk.length) this.#carry(chunk.slice(pos));
  }

  // Call once at the end of input. Reports a last line with no newline.
  end() {
    if (this.carried > 0) this.#flushCarried();
  }

  #emit(buf, from, to) {
    if (to > from && buf[to - 1] === 13) to--;
    const len = to - from;
    this.onLine(this.lineStart, len, len > this.maxLine ? null : buf.subarray(from, to));
  }

  #carry(bytes) {
    if (bytes.length === 0) return;
    this.carried += bytes.length;
    this.lastByte = bytes[bytes.length - 1];
    if (this.carried > this.maxLine + 1) {
      this.tooLong = true;
      this.parts = [];
    } else this.parts.push(bytes);
  }

  #flushCarried() {
    const total = this.carried;
    if (this.tooLong) {
      this.onLine(this.lineStart, this.lastByte === 13 ? total - 1 : total, null);
    } else {
      let whole = this.parts[0];
      if (this.parts.length > 1) {
        whole = new Uint8Array(total);
        let at = 0;
        for (const p of this.parts) {
          whole.set(p, at);
          at += p.length;
        }
      }
      this.#emit(whole, 0, total);
    }
    this.parts = [];
    this.carried = 0;
    this.tooLong = false;
    return total;
  }
}

const decoder = new TextDecoder();

// Bytes of one line to text. Chrome keeps the result of TextDecoder outside
// the JavaScript heap, where the strings of millions of short lines pile up
// before they are collected: more than 1 GB while searching a 1 GB file. Plain
// ASCII lines of ordinary length are built directly instead.
export function lineText(bytes) {
  const n = bytes.length;
  if (n > 2048) return decoder.decode(bytes);
  for (let i = 0; i < n; i++) if (bytes[i] > 127) return decoder.decode(bytes);
  return String.fromCharCode.apply(null, bytes);
}
