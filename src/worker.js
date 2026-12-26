import { LineSplitter, lineText } from './lines.js';
import { Store, parseLine, whyBad, BLANK, BYTES_PER_LINE } from './store.js';
import { detectMapping, getter, toText } from './fields.js';
import { compileQuery, selectFromIndex } from './query.js';
import { latency, errorsOverTime, levelCounts, topTraces } from './stats.js';
import { buildTrace } from './trace.js';
import { FileSource, GzipSource, isGzip, readLines, release, pause } from './source.js';

const SAMPLE_BYTES = 1024 * 1024, SAMPLE_LINES = 500;
const MAX_CELL = 400, MAX_DETAIL = 1024 * 1024, MAX_TRACE_LINES = 5000;

let source = null, store = null, fields = [], sel = null;
let indexRun = 0, queryRun = 0, exportRun = 0; // a newer run makes an older one stop

const handlers = {
  async open({ file }, id) {
    indexRun++; queryRun++; exportRun++;
    source?.close();
    source = store = sel = null;
    source = (await isGzip(file)) ? new GzipSource(file) : new FileSource(file);
    return buildIndex(null, id);
  },
  remap: ({ mapping }, id) => buildIndex(mapping, id),
  cancelIndex() { indexRun++; },
  cancelQuery() { queryRun++; },
  cancelExport() { exportRun++; },
  query,
  rows,
  line,
  traces: ({ by }) => topTraces(store, sel, by),
  trace,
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

async function buildIndex(mapping, id) {
  const run = ++indexRun, src = source, began = performance.now();
  queryRun++;
  let next = null, splitter = null, waiting = [], waitingBytes = 0, note = '', cancelled = false, reported = 0;

  const begin = () => {
    if (!mapping) {
      const found = detectMapping(sampleLines(waiting));
      mapping = found.mapping;
      fields = found.fields;
    }
    next = new Store(mapping);
    splitter = new LineSplitter((offset, length, bytes) => next.add(offset, length, bytes));
    waiting.forEach((b) => splitter.push(b));
    waiting = null;
  };

  try {
    for await (const { bytes, done, total } of src.chunks()) {
      await pause();
      if (run !== indexRun) { cancelled = true; break; }
      if (splitter) {
        splitter.push(bytes);
        release(bytes);
      } else {
        waiting.push(bytes);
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
  if (src !== source) return null; // another file was opened meanwhile
  if (!splitter) begin();
  if (!cancelled && !note) splitter.end();
  else if (src instanceof GzipSource) note ||= 'Loading was cancelled.';
  store = next;
  sel = null;
  return {
    lines: store.count, bad: store.bad, blank: store.blank, noTime: store.noTime, untracked: store.untracked,
    traces: store.traceNames.length - 1, levels: levelCounts(store), mapping, fields, note, cancelled,
    bytes: src.size, gzip: src instanceof GzipSource, spool: src.where, ms: performance.now() - began,
    indexBytes: store.count * BYTES_PER_LINE,
  };
}

function sampleLines(chunks) {
  const out = [];
  const s = new LineSplitter((_, length, bytes) => {
    if (out.length >= SAMPLE_LINES || !bytes || length === 0) return;
    const obj = parseLine(lineText(bytes));
    if (obj && obj !== BLANK) out.push(obj);
  });
  for (const c of chunks) {
    s.push(c);
    if (out.length >= SAMPLE_LINES) return out;
  }
  s.end();
  return out;
}

async function query({ text, filters }, id) {
  const run = ++queryRun, began = performance.now();
  let found = selectFromIndex(store, filters);
  const test = compileQuery(text);
  if (test) {
    let hits = new Uint32Array(1024), n = 0, reported = 0;
    const finished = await readLines(source, store, found, (i, bytes) => {
      if (!test(lineText(bytes))) return;
      if (n === hits.length) {
        const bigger = new Uint32Array(n * 2);
        bigger.set(hits);
        hits = bigger;
      }
      hits[n++] = i;
    }, {
      stop: () => run !== queryRun,
      progress: (done, total) => {
        const now = performance.now();
        if (now - reported < 100) return;
        reported = now;
        progress(id, done, total);
      },
    });
    if (!finished) return null;
    found = hits.slice(0, n);
  }
  sel = found;
  return { count: sel ? sel.length : store.count, latency: latency(store, sel), errors: errorsOverTime(store, sel), ms: performance.now() - began };
}

async function rows({ from, to }) {
  const out = [], message = getter(store.mapping.message);
  await readLines(source, store, sel, (i, bytes) => {
    const text = lineText(bytes.length > 65536 && store.flag[i] ? bytes.subarray(0, 65536) : bytes);
    const obj = store.flag[i] ? null : parseLine(text);
    out.push({
      n: i, number: store.lineNumber(i), bad: !obj, time: store.time[i], level: store.level[i], duration: store.duration[i],
      trace: store.traceNames[store.trace[i]],
      message: (obj ? toText(message(obj)) || text : text).slice(0, MAX_CELL),
    });
  }, { from, to: Math.min(to, sel ? sel.length : store.count) });
  return out;
}

async function line({ n }) {
  const length = store.length[n];
  const bytes = await source.read(store.offset[n], store.offset[n] + Math.min(length, MAX_DETAIL));
  const cut = length > MAX_DETAIL, text = lineText(bytes);
  return { n, number: store.lineNumber(n), length, cut, text, bad: store.flag[n] !== 0, why: store.flag[n] ? (cut ? 'Longer than 1 MB; only the start is shown.' : whyBad(text)) : '', trace: store.traceNames[store.trace[n]] };
}

async function trace({ name }) {
  const all = selectFromIndex(store, { trace: name }), lines = [];
  await readLines(source, store, all.subarray(0, MAX_TRACE_LINES), (n, bytes) => { lines.push({ n, obj: parseLine(lineText(bytes)) }); });
  const t = buildTrace(lines, store.mapping);
  t.events.forEach((e) => { e.message = e.message.slice(0, MAX_CELL); });
  return { name, total: all.length, ...t };
}

async function exportLines(_, id) {
  const run = ++exportRun, blobs = [];
  let parts = [], held = 0, reported = 0;
  const flush = () => { blobs.push(new Blob(parts)); parts = []; held = 0; };
  const finished = await readLines(source, store, sel, (_i, bytes) => {
    parts.push(bytes, '\n');
    held += bytes.length + 1;
    if (held > 8 * 1024 * 1024) flush();
  }, {
    keep: true,
    stop: () => run !== exportRun,
    progress: (done, total) => {
      const now = performance.now();
      if (now - reported < 100) return;
      reported = now;
      progress(id, done, total);
    },
  });
  if (!finished) return null;
  flush();
  return { blob: new Blob(blobs, { type: 'application/x-ndjson' }) };
}
