import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LineSplitter } from '../src/lines.js';
import { Store, BYTES_PER_LINE, BYTES_PER_RECORD } from '../src/store.js';
import { detectMapping, LEVELS } from '../src/fields.js';
import { otlpRecords, plainValue } from '../src/otlp.js';
import { RowReader } from '../src/rows.js';
import { ValueCounter, filterTerm, fieldTerm, MAX_DISTINCT } from '../src/values.js';
import { encodeView, decodeView, sameMapping, PREFIX } from '../src/view.js';
import { compileQuery, selectFromIndex } from '../src/query.js';
import { latency, topTraces } from '../src/stats.js';
import { buildTrace } from '../src/trace.js';
import { FileSource, ConcatSource, inNameOrder, readLines } from '../src/source.js';
import { syntheticOtlp } from '../src/synthetic.js';

const dec = new TextDecoder();
const T = 1767225600000; // 2026-01-01T00:00:00Z
const nano = (ms) => `${ms}000000`;

// Indexes the sources the way the worker does and returns everything needed to read rows back.
async function open(texts, mapping) {
  const sources = texts.map((t, k) => { const s = new FileSource(new Blob([t])); s.file.name ??= `f${k}`; return s; });
  const source = sources.length === 1 ? sources[0] : new ConcatSource(sources);
  let store = null, splitter = null;
  const sample = [];
  for (const t of texts) for (const l of t.split('\n')) { try { const o = JSON.parse(l); sample.push(...(otlpRecords(o) ?? [o])); } catch { /* bad line */ } }
  store = new Store(mapping ?? detectMapping(sample).mapping);
  splitter = new LineSplitter((o, l, b) => store.add(o, l, b));
  for await (const { bytes, newFile } of source.chunks()) {
    if (newFile) store.startFile();
    splitter.push(bytes);
  }
  splitter.end();
  const reader = new RowReader(store);
  const rows = async (sel = null, columns = []) => { const out = []; await readLines(source, store, sel, (i, b) => { out.push(reader.row(i, b, columns)); }); return out; };
  const texts2 = async (sel = null) => { const out = []; await readLines(source, store, sel, (i, b) => { out.push(reader.text(i, b)); }); return out; };
  const search = async (q) => { const test = compileQuery(q), out = []; await readLines(source, store, null, (i, b) => { if (test(reader.text(i, b))) out.push(i); }); return out; };
  return { source, store, reader, rows, texts: texts2, search };
}

// ---- extra columns ---------------------------------------------------------

test('extra columns: any field, nested or missing, and bad lines stay blank', async () => {
  const f = await open([[
    JSON.stringify({ time: T, level: 'info', msg: 'a', status: 200, http: { path: '/x' }, tags: ['p', 'q'] }),
    'not json',
    JSON.stringify({ time: T + 1, level: 'warn', msg: 'b', 'http.path': '/dotted', ok: false, note: 'n'.repeat(900) }),
  ].join('\n')]);
  const rows = await f.rows(null, ['status', 'http.path', 'tags', 'ok', 'note', 'absent']);
  assert.deepEqual(rows[0].extra, ['200', '/x', '["p","q"]', '', '', '']);
  assert.deepEqual(rows[1].extra, ['', '', '', '', '', '']);
  assert.equal(rows[1].bad, true);
  assert.deepEqual(rows[2].extra.slice(0, 4), ['', '/dotted', '', 'false']);
  assert.equal(rows[2].extra[4].length, 400); // long values are cut for the table
  assert.deepEqual((await f.rows())[0].extra, []);
  assert.deepEqual(rows.map((r) => [r.number, r.message.slice(0, 8)]), [[1, 'a'], [2, 'not json'], [3, 'b']]);
});

// ---- top values ------------------------------------------------------------

test('top values: counts, order, missing fields, bad lines and null', () => {
  const c = new ValueCounter('service');
  for (const o of [{ service: 'cart' }, { service: 'pay' }, { service: 'pay' }, { other: 1 }, null, { service: null }, { service: 'Pay' }, { service: 5 }, { service: { a: 1 } }]) c.add(o);
  const r = c.result();
  assert.deepEqual([r.lines, r.missing, r.bad, r.distinct, r.uncounted], [9, 1, 1, 6, 0]);
  assert.deepEqual(r.top.map((t) => [t.value, t.count]), [['pay', 2], ['cart', 1], ['null', 1], ['Pay', 1], ['5', 1], ['{"a":1}', 1]]);
  assert.equal(r.top.reduce((n, t) => n + t.count, 0) + r.missing + r.bad, r.lines);
  assert.equal(c.result(2).top.length, 2);
});

test('top values: nested fields and a limit on distinct values', () => {
  const nested = new ValueCounter('http.status');
  [{ http: { status: 200 } }, { 'http.status': 200 }, { http: 'x' }].forEach((o) => nested.add(o));
  assert.deepEqual([nested.result().top[0], nested.result().missing].flat().length, 2);
  assert.deepEqual([nested.result().top[0].count, nested.result().missing], [2, 1]);
  const many = new ValueCounter('id');
  for (let i = 0; i < MAX_DISTINCT + 10; i++) many.add({ id: i });
  many.add({ id: 0 });
  const r = many.result(1);
  assert.deepEqual([r.distinct, r.uncounted, r.top[0]], [MAX_DISTINCT, 10, { value: '0', count: 2, term: '"0"' }]);
});

test('clicking a value filters to exactly the lines that were counted', async () => {
  const values = ['pay', 'Pay', 'say "hi"', 'back\\slash', '', 'a b', '5', 'null', '{"a":1}'];
  const objs = [...values.map((v) => ({ k: v })), { k: 5 }, { k: null }, { k: { a: 1 } }, { other: 1 }];
  const f = await open([objs.map((o) => JSON.stringify(o)).join('\n')]);
  const c = new ValueCounter('k');
  objs.forEach((o) => c.add(o));
  for (const { value, count, term } of c.result().top) assert.equal((await f.search(`k==${term}`)).length, count, value);
  assert.equal((await f.search('k=pay')).length, 2); // the old operator still ignores case
  assert.equal((await f.search('-k=="pay"')).length, objs.length - 1);
  assert.equal(filterTerm('two\nlines'), null);
  assert.equal(new ValueCounter('k').result().top.length, 0);
  assert.deepEqual(['a.b', '@timestamp', 'has space', 'a=b', ''].map(fieldTerm), ['a.b', '@timestamp', null, null, null]);
  const long = new ValueCounter('k');
  long.add({ k: 'x'.repeat(500) });
  assert.deepEqual([long.result().top[0].term, long.result().top[0].value.length], [null, 301]);
});

// ---- copied views ----------------------------------------------------------

const mapping = { time: 'ts', level: 'level', message: 'msg', trace: '', span: '', parent: '', duration: 'took', end: '', service: '', unit: 's', timeIs: 'start', unitCertain: false };
const filters = { levels: LEVELS.map((l) => l !== 'debug' && l !== 'trace'), badOnly: false, time: [T, T + 60000], duration: [0.5, 20, true], trace: 'abc' };

test('a copied view comes back the same', () => {
  const text = encodeView({ query: 'status>=500 -"health check"', filters, columns: ['status', 'http.path'], mapping });
  assert.ok(text.startsWith(PREFIX) && /^#view=[A-Za-z0-9%.~_!'()*-]+$/.test(text), 'safe to put in a link');
  const v = decodeView(`  https://example.test/tracesift/${text}\n`);
  assert.deepEqual(decodeView(text), v);
  assert.deepEqual(v.query, 'status>=500 -"health check"');
  assert.deepEqual(v.filters, filters);
  assert.deepEqual(v.columns, ['status', 'http.path']);
  assert.ok(sameMapping(v.mapping, mapping));
  assert.equal(sameMapping(v.mapping, { ...mapping, unit: 'ms' }), false);
  assert.equal(sameMapping(v.mapping, { ...mapping, trace: 'traceId' }), false);
  const plain = decodeView(encodeView({ query: '', filters: { levels: LEVELS.map(() => true), badOnly: false, time: null, duration: null, trace: '' }, columns: [], mapping }));
  assert.deepEqual([plain.query, plain.filters.time, plain.filters.duration, plain.filters.trace, plain.columns, plain.filters.levels.every(Boolean)], ['', null, null, '', [], true]);
});

test('a damaged or unexpected view is refused, never half applied', () => {
  const good = JSON.parse(decodeURIComponent(encodeView({ query: 'x', filters, columns: ['a'], mapping }).slice(PREFIX.length)));
  const refuse = (change, why) => assert.throws(() => decodeView(PREFIX + encodeURIComponent(JSON.stringify({ ...good, ...change }))), why);
  assert.throws(() => decodeView('status>=500'), /not a copied view/);
  assert.throws(() => decodeView(`${PREFIX}{"v":1,"q":"cut o`), /cut off or damaged/);
  assert.throws(() => decodeView(`${PREFIX}%7B%22v%22%3A1%2`), /cut off or damaged/);
  assert.throws(() => decodeView(`${PREFIX}[1]`), /damaged/);
  refuse({ v: 2 }, /newer version/);
  refuse({ q: 5 }, /bad search/);
  refuse({ q: 'x'.repeat(2001) }, /bad search/);
  refuse({ hide: ['loud'] }, /bad level list/);
  refuse({ bad: 'yes' }, /bad bad-lines switch/);
  refuse({ time: [5, 1] }, /bad time range/);
  refuse({ time: ['a', 'b'] }, /bad time range/);
  refuse({ duration: [-1, 5] }, /bad duration range/);
  refuse({ trace: { id: 1 } }, /bad trace id/);
  refuse({ columns: ['a', 'a'] }, /bad column list/);
  refuse({ columns: Array.from({ length: 9 }, (_, i) => `c${i}`) }, /bad column list/);
  refuse({ columns: [''] }, /bad column list/);
  refuse({ fields: { time: 'ts', owner: 'x' } }, /bad field list/);
  refuse({ fields: { time: 7 } }, /bad field list/);
  refuse({ unit: 'hours' }, /bad duration unit/);
  refuse({ timeIs: 'later' }, /bad time setting/);
  assert.doesNotThrow(() => decodeView(PREFIX + encodeURIComponent(JSON.stringify(good))));
});

// ---- several files ---------------------------------------------------------

test('files are read in the order of their names, numbers as numbers', () => {
  const order = (...n) => inNameOrder(n.map((name) => ({ name }))).map((f) => f.name);
  assert.deepEqual(order('app.log.10', 'app.log.2', 'app.log', 'App.log.1'), ['app.log', 'App.log.1', 'app.log.2', 'app.log.10']);
  assert.deepEqual(order('b.jsonl', 'a.jsonl.gz', 'a.jsonl'), ['a.jsonl', 'a.jsonl.gz', 'b.jsonl']);
  const given = [{ name: 'b' }, { name: 'a' }];
  inNameOrder(given);
  assert.equal(given[0].name, 'b'); // the list passed in is left alone
});

test('several files become one set of lines, whatever their endings', async () => {
  const line = (n, extra) => JSON.stringify({ time: T + n * 1000, level: n === 4 ? 'error' : 'info', msg: `m${n}`, traceId: 'shared', ...extra });
  const texts = [
    `${line(1)}\n\n${line(2)}`, // a blank line, and no newline at the end
    '', // an empty file
    `${line(3)}\r\nbroken {\r\n`, // CRLF and a bad line
    `\n${line(4)}\n`, // starts with a blank line
    line(5, { city: '東京' }), // the last file has no newline either
  ];
  const f = await open(texts);
  const s = f.store;
  assert.deepEqual([s.count, s.bad, s.blank, s.files.length], [6, 1, 2, 5]);
  const rows = await f.rows();
  assert.deepEqual(rows.map((r) => [r.file, r.number, r.message]), [[0, 1, 'm1'], [0, 3, 'm2'], [2, 1, 'm3'], [2, 2, 'broken {'], [3, 2, 'm4'], [4, 1, 'm5']]);
  // Every row reads back as the text it had in its own file.
  assert.deepEqual(await f.texts(), [line(1), line(2), line(3), 'broken {', line(4), line(5, { city: '東京' })]);
  assert.deepEqual(await f.texts(Uint32Array.of(1, 5)), [line(2), line(5, { city: '東京' })]);
  // One trace and one timeline across the files.
  assert.equal(topTraces(s, null, 'lines').rows[0].lines, 5);
  assert.deepEqual([...selectFromIndex(s, { time: [T + 2000, T + 4001] })], [1, 2, 4]);
  assert.deepEqual(await f.search('m5 city=東京'), [5]);
  assert.equal(f.source.size, Buffer.byteLength(texts.join('')) + 1); // one line break was added, after the first file
});

test('several files: every way of cutting the pieces gives the same index', async () => {
  const texts = ['{"time":1767225600000,"msg":"a"}', '{"time":1767225601000,"msg":"b"}\n{"time":1767225602000,"msg":"c"}'];
  const whole = await open(texts);
  const sources = texts.map((t) => new FileSource(new Blob([t])));
  const source = new ConcatSource(sources);
  const all = [];
  for await (const c of source.chunks()) all.push({ bytes: c.bytes.slice(), newFile: c.newFile });
  const joined = Buffer.concat(all.map((c) => c.bytes));
  assert.equal(dec.decode(joined), texts.join('\n'));
  assert.equal(dec.decode(await source.read(0, joined.length)), texts.join('\n'));
  for (let a = 0; a < joined.length; a += 7) for (const n of [1, 5, 40]) assert.deepEqual([...(await source.read(a, a + n))], [...joined.subarray(a, a + n)], `read ${a}+${n}`);
  assert.deepEqual(all.map((c) => c.newFile), [false, false, true]);
  assert.deepEqual([whole.store.count, whole.store.files.map((x) => x.row)], [3, [0, 1]]);
});

// ---- OTLP batches ----------------------------------------------------------

const any = (v) => (typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v });
const attrs = (o) => Object.entries(o).map(([key, v]) => ({ key, value: any(v) }));
const spanBatch = (service, spans) => ({ resourceSpans: [{ resource: { attributes: attrs({ 'service.name': service, 'host.name': 'box-1' }) }, scopeSpans: [{ scope: { name: 'shop.http' }, spans }] }] });
const otlpSpan = (id, parent, name, start, ms, extra = {}) => ({ traceId: 'aaaa0000aaaa0000aaaa0000aaaa0000', spanId: id, parentSpanId: parent, name, kind: 2, startTimeUnixNano: nano(T + start), endTimeUnixNano: nano(T + start + ms), attributes: attrs({ 'http.status_code': 200 }), status: {}, ...extra });

test('OTLP values and shapes', () => {
  assert.deepEqual([{ stringValue: 'x' }, { intValue: '42' }, { intValue: '9007199254740993' }, { doubleValue: 1.5 }, { boolValue: false }, { arrayValue: { values: [{ intValue: 1 }, { stringValue: 'a' }] } }, { kvlistValue: { values: [{ key: 'k', value: { boolValue: true } }] } }, {}, undefined, 'bare'].map(plainValue),
    ['x', 42, '9007199254740993', 1.5, false, [1, 'a'], { k: true }, null, null, 'bare']);
  for (const notBatch of [{ msg: 'x' }, { resourceSpans: 'no' }, { resourceSpans: [] }, { resourceLogs: [{ scopeLogs: [{ logRecords: [] }] }] }, { resourceMetrics: [{}] }, { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'x', gauge: 7 }, { name: 'y', sum: { dataPoints: [null] } }] }] }] }, { resourceSpans: [null, { scopeSpans: [7, { spans: [null] }] }] }]) assert.equal(otlpRecords(notBatch), null);
  const [s] = otlpRecords(spanBatch('gateway', [otlpSpan('a1', '', 'GET /', 0, 100, { status: { code: 2, message: 'boom' }, events: [{ timeUnixNano: nano(T + 5), name: 'exception', attributes: attrs({ 'exception.type': 'Timeout' }) }] })]));
  assert.deepEqual(s, {
    startTimeUnixNano: nano(T), endTimeUnixNano: nano(T + 100), level: 'error', service: 'gateway', name: 'GET /', traceId: 'aaaa0000aaaa0000aaaa0000aaaa0000', spanId: 'a1', kind: 'SERVER', status: 'ERROR', statusMessage: 'boom', scope: 'shop.http',
    attributes: { 'http.status_code': 200 }, events: [{ timeUnixNano: nano(T + 5), name: 'exception', attributes: { 'exception.type': 'Timeout' } }], resource: { 'service.name': 'gateway', 'host.name': 'box-1' },
  });
  // Older and snake_case spellings, and status written as text.
  const [old] = otlpRecords({ resource_spans: [{ resource: { attributes: [{ key: 'service.name', value: { string_value: 'cart' } }] }, instrumentation_library_spans: [{ instrumentation_library: { name: 'lib' }, spans: [{ trace_id: 't', span_id: 's', parent_span_id: 'p', name: 'n', kind: 'SPAN_KIND_CLIENT', start_time_unix_nano: 1, end_time_unix_nano: 2, status: { code: 'STATUS_CODE_ERROR' } }] }] }] });
  assert.deepEqual([old.service, old.scope, old.traceId, old.spanId, old.parentSpanId, old.kind, old.status, old.level, old.startTimeUnixNano], ['cart', 'lib', 't', 's', 'p', 'CLIENT', 'ERROR', 'error', 1]);
  const logs = otlpRecords({ resourceLogs: [{ resource: { attributes: attrs({ 'service.name': 'pay' }) }, scopeLogs: [{ scope: { name: 'app' }, logRecords: [
    { timeUnixNano: nano(T), severityNumber: 17, severityText: 'ERROR', body: { stringValue: 'card declined' }, traceId: 'tt', spanId: 'ss', attributes: attrs({ amount: 12.5 }) },
    { timeUnixNano: '0', observedTimeUnixNano: nano(T + 1), severityNumber: 'SEVERITY_NUMBER_WARN2', body: { kvlistValue: { values: [{ key: 'event', value: { stringValue: 'retry' } }] } } },
  ] }] }] });
  assert.deepEqual(logs[0], { timeUnixNano: nano(T), severityText: 'ERROR', severityNumber: 17, service: 'pay', body: 'card declined', traceId: 'tt', spanId: 'ss', scope: 'app', attributes: { amount: 12.5 }, resource: { 'service.name': 'pay' } });
  assert.deepEqual([logs[1].timeUnixNano, logs[1].severityNumber, logs[1].body], [nano(T + 1), 14, '{"event":"retry"}']);
});

test('OTLP metrics give one record for each data point', () => {
  const batch = (metrics) => otlpRecords({ resourceMetrics: [{ resource: { attributes: attrs({ 'service.name': 'cart' }) }, scopeMetrics: [{ scope: { name: 'm' }, metrics }] }] });
  const base = { timeUnixNano: nano(T), service: 'cart', scope: 'm', resource: { 'service.name': 'cart' } }, time = { timeUnixNano: nano(T) };
  assert.deepEqual(batch([
    { name: 'queue', unit: '1', gauge: { dataPoints: [{ ...time, asInt: '0', attributes: attrs({ q: 'a' }) }, { ...time, asDouble: 2.5 }] } },
    { name: 'wait', unit: 'ms', histogram: { dataPoints: [{ ...time, count: '3', sum: 30.5, min: 1, max: 20, bucketCounts: ['1', '2'], explicitBounds: [5] }] } },
  ]), [
    { ...base, name: 'queue', unit: '1', metric: 'gauge', value: 0, attributes: { q: 'a' } },
    { ...base, name: 'queue', unit: '1', metric: 'gauge', value: 2.5 },
    { ...base, name: 'wait', unit: 'ms', metric: 'histogram', count: 3, sum: 30.5, min: 1, max: 20, bounds: [5], buckets: [1, 2] },
  ]);
  const [total, size, summary] = otlpRecords({ resource_metrics: [{ scope_metrics: [{ metrics: [
    { name: 'total', sum: { data_points: [{ time_unix_nano: 1, as_int: 7 }] } },
    { name: 'size', exponential_histogram: { data_points: [{ count: 2, scale: 1, zero_count: '0', positive: { offset: 1, bucketCounts: ['2'] } }] } },
    { name: 'old', summary: { data_points: [{ count: 1, sum: 4, quantile_values: [{ value: 3 }, { quantile: 1, value: 4 }] }] } },
  ] }] }] });
  assert.deepEqual([total.timeUnixNano, total.metric, total.value], [1, 'sum', 7]);
  assert.deepEqual([size.metric, size.scale, size.zeroCount, size.positive.offset], ['exponential histogram', 1, 0, 1]);
  assert.deepEqual(summary.quantiles, [{ quantile: 0, value: 3 }, { quantile: 1, value: 4 }]);
});

test('an OTLP span file: one row per span, shared line numbers, a working waterfall', async () => {
  const lines = [
    JSON.stringify(spanBatch('gateway', [otlpSpan('a1', '', 'GET /checkout', 0, 300), otlpSpan('b2', 'a1', 'auth', 5, 20)])),
    '',
    '{"resourceSpans": broken',
    JSON.stringify({ time: new Date(T + 50).toISOString(), msg: 'an ordinary line in between' }),
    JSON.stringify(spanBatch('payment', [otlpSpan('c3', 'a1', 'charge card', 40, 250, { status: { code: 2 } })])),
    JSON.stringify({ resourceSpans: [] }),
  ];
  const f = await open([lines.join('\n')]);
  const s = f.store;
  assert.deepEqual([s.count, s.bad, s.blank, s.batchRow.length, s.traceNames.length - 1], [6, 1, 1, 2, 1]);
  assert.deepEqual([s.mapping.time, s.mapping.end, s.mapping.trace, s.mapping.span, s.mapping.parent, s.mapping.message, s.mapping.service, s.mapping.level, s.mapping.timeIs], ['startTimeUnixNano', 'endTimeUnixNano', 'traceId', 'spanId', 'parentSpanId', 'name', 'service', 'level', 'start']);
  const rows = await f.rows(null, ['attributes.http.status_code', 'resource.host.name', 'kind']);
  assert.deepEqual(rows.map((r) => [r.number, r.bad, r.message.slice(0, 13), r.duration]), [[1, false, 'GET /checkout', 300], [1, false, 'auth', 20], [3, true, '{"resourceSpa', NaN], [4, false, '{"time":"2026', NaN], [5, false, 'charge card', 250], [6, false, '{"resourceSpa', NaN]]);
  assert.deepEqual(rows[1].extra, ['200', 'box-1', 'SERVER']);
  assert.deepEqual([s.batchOf(0), s.batchOf(1), s.batchOf(3), s.batchOf(4)], [{ record: 1, of: 2 }, { record: 2, of: 2 }, null, { record: 1, of: 1 }]);
  assert.deepEqual([LEVELS[s.level[0]], LEVELS[s.level[4]]], ['info', 'error']);
  assert.deepEqual([latency(s, null).count, latency(s, null).max], [3, 300]);
  // Search, and what an export would write, work on single records.
  assert.deepEqual(await f.search('service=payment'), [4]);
  assert.deepEqual(await f.search('auth'), [1]);
  assert.deepEqual(await f.search('attributes.http.status_code=200 -name~checkout'), [1, 4]);
  const texts = await f.texts();
  assert.deepEqual(JSON.parse(texts[1]).name, 'auth');
  assert.equal(texts[2], '{"resourceSpans": broken');
  // Read out of order, as scrolling does.
  assert.deepEqual((await f.rows(Uint32Array.of(1, 4))).map((r) => r.message), ['auth', 'charge card']);
  const all = selectFromIndex(s, { trace: 'aaaa0000aaaa0000aaaa0000aaaa0000' }), parsed = [];
  await readLines(f.source, s, all, (n, b) => { parsed.push({ n, obj: f.reader.object(n, b) }); });
  const t = buildTrace(parsed, s.mapping);
  assert.deepEqual(t.spans.map((x) => [x.name, x.depth, x.start - T, x.end - T, x.service]), [['GET /checkout', 0, 0, 300, 'gateway'], ['auth', 1, 5, 25, 'gateway'], ['charge card', 1, 40, 290, 'payment']]);
});

test('an OTLP log file, and line numbers across several batch files', async () => {
  const logBatch = (...records) => JSON.stringify({ resourceLogs: [{ resource: { attributes: attrs({ 'service.name': 'pay' }) }, scopeLogs: [{ logRecords: records }] }] });
  const rec = (n, sev) => ({ timeUnixNano: nano(T + n), severityNumber: sev, body: { stringValue: `r${n}` }, traceId: 'tt' });
  const f = await open([`${logBatch(rec(1, 9), rec(2, 17), rec(3, 9))}\n${logBatch(rec(4, 21))}`, `\n${logBatch(rec(5, 9), rec(6, 13))}\n`]);
  const s = f.store;
  assert.deepEqual([s.mapping.time, s.mapping.level, s.mapping.message], ['timeUnixNano', 'severityNumber', 'body']);
  assert.deepEqual((await f.rows()).map((r) => [r.file, r.number, r.message, LEVELS[r.level]]), [[0, 1, 'r1', 'info'], [0, 1, 'r2', 'error'], [0, 1, 'r3', 'info'], [0, 2, 'r4', 'fatal'], [1, 2, 'r5', 'info'], [1, 2, 'r6', 'warn']]);
  assert.deepEqual([s.time[0], s.time[5]], [T + 1, T + 6]); // nanosecond text is read exactly
  assert.ok(BYTES_PER_RECORD > BYTES_PER_LINE);
});

test('ordinary files pay nothing for batch support', async () => {
  const f = await open(['{"time":1767225600000,"msg":"a"}\n{"time":1767225601000,"msg":"b"}']);
  assert.equal(f.store.part, null);
  assert.equal(f.store.batchOf(0), null);
  assert.equal(f.reader.isRecord(1), false);
});

test('the index keeps its batch column when it grows', async () => {
  const spans = Array.from({ length: 6000 }, (_, i) => otlpSpan(`s${i}`, '', `op ${i}`, i, 1));
  const f = await open([`${JSON.stringify(spanBatch('big', spans))}\n${JSON.stringify(spanBatch('big', [otlpSpan('z', '', 'last', 0, 1)]))}`]);
  assert.equal(f.store.count, 6001);
  assert.ok(f.store.capacity >= 6001 && f.store.part.length === f.store.capacity);
  assert.deepEqual([f.store.batchOf(5999), f.store.batchOf(6000), f.store.lineNumber(5999), f.store.lineNumber(6000)], [{ record: 6000, of: 6000 }, { record: 1, of: 1 }, 1, 2]);
  assert.deepEqual((await f.rows(Uint32Array.of(4321, 6000))).map((r) => r.message), ['op 4321', 'last']);
});

test('the OTLP sample is the same every time and opens as spans with traces', async () => {
  const lines = [...syntheticOtlp()];
  assert.deepEqual(lines, [...syntheticOtlp()]);
  assert.ok(lines.every((l) => Array.isArray(JSON.parse(l).resourceSpans)));
  const f = await open([lines.join('\n')]);
  const s = f.store;
  assert.equal(s.batchRow.length, lines.length);
  assert.ok(s.count > lines.length * 3, 'several spans a batch');
  assert.deepEqual([s.bad, s.noTime, s.traceNames.length - 1], [0, 0, 300]);
  const l = latency(s, null);
  assert.equal(l.count, s.count);
  assert.ok(l.p50 > 1 && l.max < 5000);
  const errors = s.level.subarray(0, s.count).filter((x) => LEVELS[x] === 'error').length;
  assert.ok(errors > 0 && errors < s.count / 5);
  assert.deepEqual((await f.search('status=ERROR')).length, errors);
});
