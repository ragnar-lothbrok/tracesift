// Where line text is read from. Every source offers size, read(from, to) and
// chunks(), which walks the whole input once.

const CHUNK = 4 * 1024 * 1024;
const MEMORY_LIMIT = 512 * 1024 * 1024;

export async function isGzip(file) {
  const b = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  return b[0] === 0x1f && b[1] === 0x8b;
}

// A plain file. The browser reads slices of it from disk on demand.
export class FileSource {
  // With a handle, a file that has grown since it was opened can still be read.
  constructor(file, handle = null) {
    this.file = file;
    this.handle = handle;
    this.size = file.size;
  }
  async read(from, to) {
    const end = Math.min(to, this.size);
    try { return new Uint8Array(await this.file.slice(from, end).arrayBuffer()); } catch (e) {
      if (!this.handle) throw e;
      this.file = await this.handle.getFile();
      return new Uint8Array(await this.file.slice(from, end).arrayBuffer());
    }
  }
  // Looks at the file again. Returns how much longer it is, negative if it
  // became shorter, which means that it was replaced.
  async refresh() {
    const file = await this.handle.getFile(), more = file.size - this.size;
    if (more > 0) { this.file = file; this.size = file.size; }
    return more;
  }
  async *chunks() {
    // Ask for the next piece while the current one is being parsed.
    let next = this.read(0, CHUNK);
    for (let at = 0; at < this.size; at += CHUNK) {
      const now = await next;
      next = at + CHUNK < this.size ? this.read(at + CHUNK, at + 2 * CHUNK) : null;
      next?.catch(() => {}); // the failure surfaces when it is awaited
      yield { bytes: now, done: Math.min(at + CHUNK, this.size), total: this.size };
    }
  }
  close() {}
}

// Yields the places after the first byte where another gzip part could begin.
// The pattern is a gzip header: 1f 8b 08, no reserved flags, and plausible
// values for the two bytes that say how and where it was made. It can also
// turn up by chance inside compressed data.
export async function* gzipStarts(file, chunk = CHUNK) {
  const HEADER = 10;
  for (let at = 1; at + HEADER <= file.size; at += chunk) {
    const b = new Uint8Array(await file.slice(at, at + chunk + HEADER - 1).arrayBuffer());
    for (let i = b.indexOf(0x1f); i >= 0 && i < chunk && i + HEADER <= b.length; i = b.indexOf(0x1f, i + 1)) {
      if (b[i + 1] === 0x8b && b[i + 2] === 8 && b[i + 3] < 0x20 && (b[i + 8] === 0 || b[i + 8] === 2 || b[i + 8] === 4) && (b[i + 9] < 20 || b[i + 9] === 255)) yield at + i;
    }
    await pause();
  }
}

// Decompresses a gzip file, including one made of several parts joined
// together, which the browser's decompressor refuses. Each part is given to a
// decompressor of its own. If a place that looked like a new part was not one,
// the decompressor reports the part as cut short, because gzip ends with a
// checksum; the part is then read again up to the next such place, leaving out
// what was already passed on.
export async function* gunzip(file, chunk) {
  const starts = gzipStarts(file, chunk);
  let from = 0, to = 0, passed = 0;
  while (from < file.size) {
    const next = await starts.next();
    to = next.done ? file.size : next.value;
    let read = 0, skip = passed;
    const counted = file.slice(from, to).stream().pipeThrough(new TransformStream({ transform: (c, ctl) => { read += c.length; ctl.enqueue(c); } }));
    const reader = counted.pipeThrough(new DecompressionStream('gzip')).getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const bytes = value.subarray(Math.min(skip, value.length));
        skip -= value.length - bytes.length;
        if (bytes.length === 0) continue;
        passed += bytes.length;
        yield { bytes, done: from + read };
      }
      from = to;
      passed = 0;
    } catch (e) {
      if (e instanceof DOMException) throw e; // the file itself could not be read
      if (to === file.size) throw new Error('The gzip data is damaged or cut short, so some of it could not be read. The lines before that point are shown.');
    } finally {
      reader.cancel().catch(() => {});
    }
  }
}

// Gzip can only be read from the start, so the first pass writes the
// decompressed text to the browser's private file storage (OPFS) and later
// reads come from there. If that storage is missing or full, the text is kept
// in memory up to a fixed limit.
export class GzipSource {
  constructor(file) {
    this.file = file;
    this.size = 0;
    this.ready = false;
    this.handle = null;
    this.parts = [];
    this.where = 'disk';
  }

  async #openSpool() {
    await removeOldSpools();
    try {
      const root = await navigator.storage.getDirectory();
      this.name = `tracesift-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
      const f = await root.getFileHandle(this.name, { create: true });
      this.handle = await f.createSyncAccessHandle();
    } catch {
      this.handle = null;
      this.where = 'memory';
    }
  }

  #store(bytes) {
    if (this.handle) {
      let n = 0;
      try { n = this.handle.write(bytes, { at: this.size }); } catch { /* out of space */ }
      if (n !== bytes.length) throw new Error('The browser has no room left for the decompressed text. Decompress the file first and open the result.');
    } else {
      if (this.size + bytes.length > MEMORY_LIMIT) throw new Error('This browser offers no temporary storage, and the decompressed text is over 512 MB. Decompress the file first and open the result.');
      this.parts.push({ at: this.size, bytes });
    }
    this.size += bytes.length;
  }

  async read(from, to) {
    to = Math.min(to, this.size);
    const out = new Uint8Array(Math.max(0, to - from));
    if (this.handle) {
      this.handle.read(out, { at: from });
      return out;
    }
    for (const p of this.parts) {
      const a = Math.max(from, p.at), b = Math.min(to, p.at + p.bytes.length);
      if (a < b) out.set(p.bytes.subarray(a - p.at, b - p.at), a - from);
    }
    return out;
  }

  async *chunks() {
    if (this.ready) {
      for (let at = 0; at < this.size; at += CHUNK) yield { bytes: await this.read(at, at + CHUNK), done: Math.min(at + CHUNK, this.size), total: this.size };
      return;
    }
    await this.#openSpool();
    this.ready = true; // whatever happens next, what was stored can be read again
    // Progress is measured on compressed bytes; the final size is not known.
    for await (const { bytes, done } of gunzip(this.file)) {
      this.#store(bytes);
      yield { bytes, done, total: this.file.size };
    }
  }

  close() {
    this.parts = [];
    if (!this.handle) return;
    this.handle.close();
    this.handle = null;
    navigator.storage.getDirectory().then((d) => d.removeEntry(this.name)).catch(() => {});
  }
}

// Several files read as one, in the order given. Where a file does not end
// with a line break, one is put between it and the next, so the last line of
// one file and the first of the next never run together.
export class ConcatSource {
  constructor(sources) {
    this.sources = sources;
    this.starts = []; // where each file begins in the joined text
    this.size = 0;
    this.where = sources.some((s) => s.where === 'memory') ? 'memory' : 'disk';
  }

  async *chunks() {
    const total = this.sources.reduce((n, s) => n + s.file.size, 0);
    let at = 0, before = 0;
    for (let k = 0; k < this.sources.length; k++) {
      const src = this.sources[k];
      this.starts[k] = at;
      this.size = Math.max(this.size, at);
      let lastByte = 10, first = true;
      for await (const { bytes, done, total: ofFile } of src.chunks()) {
        if (bytes.length) lastByte = bytes[bytes.length - 1];
        at += bytes.length;
        this.size = Math.max(this.size, at);
        // A file's own progress may be counted in other units, so scale it.
        yield { bytes, done: before + (ofFile ? (done / ofFile) * src.file.size : 0), total, newFile: first && k > 0 };
        first = false;
      }
      if (first && k > 0) yield { bytes: new Uint8Array(0), done: before, total, newFile: true };
      before += src.file.size;
      if (lastByte !== 10 && k < this.sources.length - 1) {
        at += 1;
        this.size = at;
        yield { bytes: Uint8Array.of(10), done: before, total, newFile: false };
      }
    }
  }

  async read(from, to) {
    to = Math.min(to, this.size);
    const out = new Uint8Array(Math.max(0, to - from)).fill(10); // gaps are the added line breaks
    for (let k = 0; k < this.starts.length; k++) {
      const start = this.starts[k], end = start + this.sources[k].size;
      const a = Math.max(from, start), b = Math.min(to, end);
      if (a < b) out.set(await this.sources[k].read(a - start, b - start), a - from);
    }
    return out;
  }

  close() {
    for (const s of this.sources) s.close();
  }
}

// Files are read in the order of their names, with numbers compared as
// numbers: app.log.2 comes before app.log.10.
const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function inNameOrder(files) {
  return [...files].sort((a, b) => byName.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// Clears files left by a tab that was closed. A file still open in another
// tab is locked, so removing it fails and it is left alone.
export async function removeOldSpools() {
  try {
    const root = await navigator.storage.getDirectory();
    const names = [];
    for await (const name of root.keys()) if (name.startsWith('tracesift-')) names.push(name);
    for (const name of names) await root.removeEntry(name).catch(() => {});
  } catch { /* no private storage in this browser */ }
}

// Frees a used read buffer now instead of at the next garbage collection.
export function release(bytes) {
  if (bytes.byteLength === bytes.buffer.byteLength) bytes.buffer.transfer?.(0);
}

// Lets waiting messages, such as Cancel, be handled. Reads from private
// storage and from the decompressor can finish without ever doing so.
let lastPause = 0;
export async function pause() {
  if (performance.now() - lastPause < 30) return;
  await new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(0);
  });
  lastPause = performance.now();
}

const GAP = 64 * 1024, BLOCK = 8 * 1024 * 1024;

// Like readLines, for rows in any order: reads them in the order of the file, a
// batch at a time, and hands them over in the order asked for.
export async function readInOrder(source, store, order, fn, { from = 0, to = order.length, batch = 4096, stop = () => false, progress } = {}) {
  for (let k = from; k < to; k += batch) {
    const part = order.subarray(k, Math.min(to, k + batch)), held = new Map();
    if (!(await readLines(source, store, part.slice().sort(), (i, bytes) => { held.set(i, bytes.slice()); }, { stop }))) return false;
    for (const i of part) fn(i, held.get(i));
    progress?.(k + part.length - from, to - from);
  }
  return true;
}

// Reads the given lines (ascending line numbers; null for all) and calls
// fn(line, bytes). Lines that sit close together share one read. The bytes are
// only valid during the call unless `keep` is set.
export async function readLines(source, store, sel, fn, { from = 0, to = sel ? sel.length : store.count, stop = () => false, progress, keep = false } = {}) {
  const at = sel ? (k) => sel[k] : (k) => k;
  let k = from;
  while (k < to) {
    const start = store.offset[at(k)];
    let end = start + store.length[at(k)], last = k + 1;
    while (last < to) {
      const i = at(last), lineEnd = store.offset[i] + store.length[i];
      if (store.offset[i] - end > GAP || lineEnd - start > BLOCK) break;
      end = lineEnd;
      last++;
    }
    const block = await source.read(start, end);
    await pause();
    if (stop()) return false;
    for (; k < last; k++) {
      const i = at(k), o = store.offset[i] - start;
      if (fn(i, block.subarray(o, o + store.length[i])) === false) return true;
    }
    if (!keep) release(block);
    progress?.(k - from, to - from);
  }
  return true;
}
