import { lineText } from './lines.js';
import { RecordSplitter } from './records.js';
import { exporter } from './export.js';
import { Store, parseLine, whyBad, BLANK, BYTES_PER_LINE, BYTES_PER_RECORD } from './store.js';
import { detectMapping } from './fields.js';
import { otlpRecords } from './otlp.js';
import { compileQuery, selectFromIndex } from './query.js';
import { latency, errorsOverTime, positions, inOrder, levelCounts, topTraces } from './stats.js';
import { buildTrace } from './trace.js';
import { RowReader, MAX_CELL } from './rows.js';
import { ValueCounter } from './values.js';
import { FileSource, GzipSource, ConcatSource, inNameOrder, isGzip, readLines, readInOrder, release, pause } from './source.js';

const SAMPLE_BYTES = 1024 * 1024, SAMPLE_LINES = 500;
const MAX_DETAIL = 1024 * 1024, MAX_TRACE_LINES = 50000;

let source = null, store = null, reader = null, fields = [], sel = null, names = [];
let order = { by: 'line' }, shown = null; // the rows in the order of the table, or null for the order of the file
let follows = false; // the file can be read on as it grows
let indexRun = 0, queryRun = 0, exportRun = 0, valuesRun = 0; // a newer run makes an older one stop

const handlers = {
  async open({ files, handle }, id) {
    indexRun++; queryRun++; exportRun++; valuesRun++;
    source?.close();
    source = store = reader = sel = shown = null;
    order = { by: 'line' };
    const ordered = inNameOrder(files);
    names = ordered.map((f) => f.name);
    const sources = [];
    for (const f of ordered) sources.push((await isGzip(f)) ? new GzipSource(f) : new FileSource(f, files.length === 1 ? handle : null));
    source = sources.length === 1 ? sources[0] : new ConcatSource(sources);
    return buildIndex(null, id);
  },
  remap: ({ mapping }, id) => buildIndex(mapping, id),
  append,
  sort({ by }) { order = by; shown = inOrder(store, sel, order); },
  cancelIndex() { indexRun++; },
  cancelQuery() { queryRun++; },
  cancelExport() { exportRun++; },
  cancelValues() { valuesRun++; },
  query,
  rows,
  line,
  traces: ({ by }) => topTraces(store, sel, by),
  trace,
  values,
  export: exportLines,
};

self.onmessage = async ({ data: { id, type, ...args } }) => {
  try {
    const result = await handlers[type](args, id);
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: e.message || String(e) });
  }
};

const progress = (id, done, total, extra) => self.postMessage({ id, progress: { done, total, ...extra } });

// Reports progress at most ten times a second.
function reporter(id) {
  let reported = 0;
  return (done, total) => {
    const now = performance.now();
    if (now - reported < 100) return;
    reported = now;
    progress(id, done, total);
  };
}

async function buildIndex(mapping, id) {
  const run = ++indexRun, src = source, began = performance.now();
  queryRun++; valuesRun++;
  let next = null, splitter = null, waiting = [], waitingBytes = 0, note = '', cancelled = false, reported = 0;
  const hasGzip = src instanceof GzipSource || (src instanceof ConcatSource && src.sources.some((s) => s instanceof GzipSource));

  const push = (chunk) => {
    if (chunk.newFile) { splitter.endFile(); next.startFile(); }
    splitter.push(chunk);
  };
  const begin = () => {
    if (!mapping) {
      const found = detectMapping(sampleLines(waiting));
      mapping = found.mapping;
      fields = found.fields;
    }
    next = new Store(mapping);
    splitter = new RecordSplitter((offset, length, bytes) => next.add(offset, length, bytes));
    waiting.forEach(push);
    waiting = null;
  };

  try {
    for await (const chunk of src.chunks()) {
      const { bytes, done, total } = chunk;
      await pause();
      if (run !== indexRun) { cancelled = true; break; }
      if (splitter) {
        push(chunk);
        release(bytes);
      } else {
        waiting.push(chunk);
        waitingBytes += bytes.length;
        if (waitingBytes >= SAMPLE_BYTES || done === total) {
          begin();
          // Size the index from the lines seen so far, to avoid regrowing it.
          if (src instanceof FileSource) next.reserve(Math.min(2 ** 31, Math.ceil((next.count / waitingBytes) * src.size * 1.05)));
        }
      }
      const now = performance.now();
      if (now - reported > 100) {
        reported = now;
        progress(id, done, total, { lines: next?.count ?? 0 });
      }
    }
  } catch (e) {
    note = e.message;
  }
  if (src !== source) return null; // other files were opened meanwhile
  if (!splitter) begin();
  if (!cancelled && !note) splitter.end();
  else if (hasGzip) note ||= 'Loading was cancelled.';
  store = next;
  reader = new RowReader(store);
  sel = shown = null;
  follows = src instanceof FileSource && !!src.handle && !splitter.documents && !cancelled && !note;
  return { ...summary(), mapping, fields, note, cancelled, documents: splitter.documents, follows, names, filesRead: store.files.length, ms: performance.now() - began };
}

function summary() {
  return {
    lines: store.count, bad: store.bad, blank: store.blank, noTime: store.noTime, untracked: store.untracked,
    traces: store.traceNames.length - 1, levels: levelCounts(store),
    bytes: source.size, batches: store.batchRow.length, indexBytes: store.count * (store.part ? BYTES_PER_RECORD : BYTES_PER_LINE),
  };
}

// Reads what was added to the file since it was last read. Returns null when
// there is nothing new.
async function append() {
  if (!follows) return null;
  const src = source, before = src.size, more = await src.refresh();
  if (src !== source || more === 0) return null;
  if (more < 0) { follows = false; return { replaced: true }; }
  // A last line without its line break may have been half written: read it again.
  let from = before;
  if (store.count && before > 0 && (await src.read(before - 1, before))[0] !== 10) {
    const last = store.count - 1;
    if (store.offset[last] + store.length[last] >= before - 1) { from = store.offset[last]; store.dropLastLine(); }
  }
  const first = store.count, splitter = new RecordSplitter((o, l, b) => store.add(o, l, b), { at: from, lines: true });
  for (let at = from; at < src.size; at += 4 * SAMPLE_BYTES) splitter.push({ bytes: await src.read(at, at + 4 * SAMPLE_BYTES) });
  splitter.end();
  return { ...summary(), first };
}

// Parsed lines from the start of the input, for guessing the fields. Records
// inside OTLP batches count as lines here, as they do everywhere else.
function sampleLines(chunks) {
  const out = [];
  const s = new RecordSplitter((_, length, bytes) => {
    if (out.length >= SAMPLE_LINES || !bytes || length === 0) return;
    const obj = parseLine(lineText(bytes));
    if (!obj || obj === BLANK) return;
    const records = otlpRecords(obj);
    if (!records) out.push(obj);
    else for (const r of records) if (out.length < SAMPLE_LINES) out.push(r);
  });
  for (const c of chunks) {
    if (c.newFile) s.endFile();
    s.push(c);
    if (out.length >= SAMPLE_LINES) return out;
  }
  s.end();
  return out;
}

// With `from`, only rows from there on are looked at and the rest of the last
// result is kept: the same search on a file that has grown.
async function query({ text, filters, from = 0, by = order }, id) {
  const run = ++queryRun, began = performance.now(), rd = reader;
  valuesRun++;
  const kept = from ? (sel ?? Uint32Array.from({ length: from }, (_, i) => i)) : null;
  let found = selectFromIndex(store, filters, from);
  const test = compileQuery(text);
  if (test) {
    if (from && !found) found = Uint32Array.from({ length: store.count - from }, (_, i) => from + i);
    let hits = new Uint32Array(1024), n = 0;
    const finished = await readLines(source, store, found, (i, bytes) => {
      if (!test(rd.text(i, bytes))) return;
      if (n === hits.length) {
        const bigger = new Uint32Array(n * 2);
        bigger.set(hits);
        hits = bigger;
      }
      hits[n++] = i;
    }, { stop: () => run !== queryRun, progress: reporter(id) });
    if (!finished) return null;
    found = hits.slice(0, n);
  }
  if (from && found) {
    let old = kept.length;
    while (old && kept[old - 1] >= from) old--;
    const all = new Uint32Array(old + found.length);
    all.set(kept.subarray(0, old));
    all.set(found, old);
    found = all;
  }
  sel = found;
  order = by;
  shown = inOrder(store, sel, order);
  let bytes = 0;
  if (sel) for (const i of sel) bytes += store.length[i] + 1;
  return { bytes: sel ? bytes : source.size, count: sel ? sel.length : store.count, latency: latency(store, sel), errors: errorsOverTime(store, sel), positions: positions(store, sel), ms: performance.now() - began };
}

const readShown = (fn, options) => (shown ? readInOrder(source, store, shown, fn, options) : readLines(source, store, sel, fn, options));

async function rows({ from, to, columns }) {
  const out = [], rd = reader;
  await readShown((i, bytes) => { out.push(rd.row(i, bytes, columns)); }, { from, to: Math.min(to, sel ? sel.length : store.count) });
  return out;
}

async function line({ n }) {
  const length = store.length[n], batch = store.batchOf(n);
  const common = { n, number: store.lineNumber(n), file: names[store.fileOf(n)], files: names.length, trace: store.traceNames[store.trace[n]], batch };
  if (batch) {
    const bytes = await source.read(store.offset[n], store.offset[n] + length);
    return { ...common, length, cut: false, text: reader.text(n, bytes), bad: false, why: '' };
  }
  const bytes = await source.read(store.offset[n], store.offset[n] + Math.min(length, MAX_DETAIL));
  const cut = length > MAX_DETAIL, text = lineText(bytes);
  return { ...common, length, cut, text, bad: store.flag[n] !== 0, why: store.flag[n] ? (cut ? 'Longer than 1 MB; only the start is shown.' : whyBad(text)) : '' };
}

async function trace({ name }) {
  const all = selectFromIndex(store, { trace: name }), lines = [], rd = reader;
  await readLines(source, store, all.subarray(0, MAX_TRACE_LINES), (n, bytes) => { lines.push({ n, obj: rd.object(n, bytes) }); });
  const t = buildTrace(lines, store.mapping);
  t.events.forEach((e) => { e.message = e.message.slice(0, MAX_CELL); });
  return { name, total: all.length, ...t };
}

// The most common values of one field in the current selection.
async function values({ path }, id) {
  const run = ++valuesRun, counter = new ValueCounter(path), rd = reader, began = performance.now();
  const finished = await readLines(source, store, sel, (i, bytes) => { counter.add(rd.object(i, bytes)); }, { stop: () => run !== valuesRun, progress: reporter(id) });
  return finished ? { path, ...counter.result(), ms: performance.now() - began } : null;
}

// Saves the lines in the order of the table. With a file handle they are
// written straight to disk; otherwise they are gathered in a Blob.
const EXPORT_ROWS = 16384;
async function exportLines({ format = 'jsonl', columns = [], handle }, id) {
  const run = ++exportRun, rd = reader, total = sel ? sel.length : store.count, report = reporter(id);
  const blobs = [], out = handle ? await handle.createWritable() : null;
  const e = exporter({ reader: rd, format, columns, files: names.length > 1 ? names : null, put: (b) => (out ? out.write(b) : blobs.push(b)) });
  const stop = () => run !== exportRun;
  try {
    for (let k = 0; k < total; k += EXPORT_ROWS) {
      if (stop() || !(await readShown((i, bytes) => e.row(i, bytes), { from: k, to: Math.min(total, k + EXPORT_ROWS), keep: true, stop }))) { await out?.abort(); return null; }
      if (e.full) await e.flush();
      report(k, total);
    }
    await e.flush();
    await out?.close();
  } catch (err) {
    await out?.abort().catch(() => {});
    throw err;
  }
  return out ? { saved: true } : { blob: new Blob(blobs, { type: format === 'csv' ? 'text/csv' : 'application/x-ndjson' }) };
}
