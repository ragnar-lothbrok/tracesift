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
  constructor(file) {
    this.file = file;
    this.size = file.size;
  }
  async read(from, to) {
    return new Uint8Array(await this.file.slice(from, to).arrayBuffer());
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
    // Progress is measured on compressed bytes; the final size is not known.
    let done = 0;
    const counted = this.file.stream().pipeThrough(new TransformStream({ transform: (c, ctl) => { done += c.length; ctl.enqueue(c); } }));
    const reader = counted.pipeThrough(new DecompressionStream('gzip')).getReader();
    this.ready = true; // whatever happens next, what was stored can be read again
    try {
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) return;
        this.#store(value);
        yield { bytes: value, done, total: this.file.size };
      }
    } catch (e) {
      if (e instanceof TypeError) throw new Error('The gzip data is damaged, cut short, or made of several gzip parts joined together, so some of it could not be read. Decompress it another way and open the result.');
      throw e;
    } finally {
      reader.cancel().catch(() => {});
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
