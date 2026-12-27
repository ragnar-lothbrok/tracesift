import { LineSplitter, lineText } from './lines.js';
import { Store, parseLine, whyBad, BLANK, BYTES_PER_LINE, BYTES_PER_RECORD } from './store.js';
import { detectMapping } from './fields.js';
import { otlpRecords } from './otlp.js';
import { compileQuery, selectFromIndex } from './query.js';
import { latency, errorsOverTime, levelCounts, topTraces } from './stats.js';
import { buildTrace } from './trace.js';
import { RowReader, MAX_CELL } from './rows.js';
import { ValueCounter } from './values.js';
import { FileSource, GzipSource, ConcatSource, inNameOrder, isGzip, readLines, release, pause } from './source.js';

const SAMPLE_BYTES = 1024 * 1024, SAMPLE_LINES = 500;
const MAX_DETAIL = 1024 * 1024, MAX_TRACE_LINES = 5000;

let source = null, store = null, reader = null, fields = [], sel = null, names = [];
let indexRun = 0, queryRun = 0, exportRun = 0, valuesRun = 0; // a newer run makes an older one stop

const handlers = {
  async open({ files }, id) {
    indexRun++; queryRun++; exportRun++; valuesRun++;
    source?.close();
    source = store = reader = sel = null;
    const ordered = inNameOrder(files);
    names = ordered.map((f) => f.name);
    const sources = [];
    for (const f of ordered) sources.push((await isGzip(f)) ? new GzipSource(f) : new FileSource(f));
    source = sources.length === 1 ? sources[0] : new ConcatSource(sources);
    return buildIndex(null, id);
  },
  remap: ({ mapping }, id) => buildIndex(mapping, id),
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

  const push = ({ bytes, newFile }) => {
    if (newFile) next.startFile();
    splitter.push(bytes);
  };
  const begin = () => {
    if (!mapping) {
      const found = detectMapping(sampleLines(waiting.map((w) => w.bytes)));
      mapping = found.mapping;
      fields = found.fields;
    }
    next = new Store(mapping);
    splitter = new LineSplitter((offset, length, bytes) => next.add(offset, length, bytes));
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
  sel = null;
  return {
    lines: store.count, bad: store.bad, blank: store.blank, noTime: store.noTime, untracked: store.untracked,
    traces: store.traceNames.length - 1, levels: levelCounts(store), mapping, fields, note, cancelled,
    bytes: src.size, names, filesRead: store.files.length, batches: store.batchRow.length,
    ms: performance.now() - began, indexBytes: store.count * (store.part ? BYTES_PER_RECORD : BYTES_PER_LINE),
  };
}

// Parsed lines from the start of the input, for guessing the fields. Records
// inside OTLP batches count as lines here, as they do everywhere else.
function sampleLines(chunks) {
  const out = [];
  const s = new LineSplitter((_, length, bytes) => {
    if (out.length >= SAMPLE_LINES || !bytes || length === 0) return;
    const obj = parseLine(lineText(bytes));
    if (!obj || obj === BLANK) return;
    const records = otlpRecords(obj);
    if (!records) out.push(obj);
    else for (const r of records) if (out.length < SAMPLE_LINES) out.push(r);
  });
  for (const c of chunks) {
    s.push(c);
    if (out.length >= SAMPLE_LINES) return out;
  }
  s.end();
  return out;
}

async function query({ text, filters }, id) {
  const run = ++queryRun, began = performance.now(), rd = reader;
  valuesRun++;
  let found = selectFromIndex(store, filters);
  const test = compileQuery(text);
  if (test) {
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
  sel = found;
  return { count: sel ? sel.length : store.count, latency: latency(store, sel), errors: errorsOverTime(store, sel), ms: performance.now() - began };
}

async function rows({ from, to, columns }) {
  const out = [], rd = reader;
  await readLines(source, store, sel, (i, bytes) => { out.push(rd.row(i, bytes, columns)); }, { from, to: Math.min(to, sel ? sel.length : store.count) });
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

async function exportLines(_, id) {
  const run = ++exportRun, blobs = [], rd = reader;
  let parts = [], held = 0;
  const flush = () => { blobs.push(new Blob(parts)); parts = []; held = 0; };
  const finished = await readLines(source, store, sel, (i, bytes) => {
    // A record from a batch is written out as a line of its own.
    const piece = rd.isRecord(i) ? rd.text(i, bytes) : bytes;
    parts.push(piece, '\n');
    held += piece.length + 1;
    if (held > 8 * 1024 * 1024) flush();
  }, { keep: true, stop: () => run !== exportRun, progress: reporter(id) });
  if (!finished) return null;
  flush();
  return { blob: new Blob(blobs, { type: 'application/x-ndjson' }) };
}
