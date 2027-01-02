import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LineSplitter } from '../src/lines.js';
import { Store, whyBad } from '../src/store.js';
import { detectMapping } from '../src/fields.js';
import { percentile, latency, errorsOverTime, topTraces, logBins } from '../src/stats.js';
import { compileQuery, parseQuery, selectFromIndex } from '../src/query.js';
import { buildTrace } from '../src/trace.js';
import { syntheticLines } from '../src/synthetic.js';

function index(lines, mapping) {
  const parsed = lines.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const store = new Store(mapping ?? detectMapping(parsed).mapping);
  const s = new LineSplitter((o, l, b) => store.add(o, l, b));
  s.push(new TextEncoder().encode(lines.join('\n')));
  s.end();
  return store;
}
const T = Date.UTC(2026, 0, 1);

test('bad lines are kept and counted, blank lines are counted apart', () => {
  const s = index(['{"time":1767225600000}', '{"time":', '42', '[1]', '', '   ', 'plain text', '{"msg":"no time"}']);
  assert.deepEqual([s.count, s.bad, s.blank, s.noTime], [6, 4, 2, 1]);
  assert.deepEqual([...selectFromIndex(s, { badOnly: true })], [1, 2, 3, 4]);
  // Numbers match a text editor even though blank lines are left out.
  assert.deepEqual([0, 3, 4, 5].map((i) => s.lineNumber(i)), [1, 4, 7, 8]);
  assert.match(whyBad('42'), /not an object/);
  assert.match(whyBad('{"time":'), /Not valid JSON/);
});

test('nearest-rank percentiles against known answers', () => {
  const v = Float64Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual([50, 95, 99, 100, 0].map((p) => percentile(v, p)), [50, 95, 99, 100, 1]);
  // The textbook example for nearest rank.
  assert.deepEqual([5, 30, 40, 50, 100].map((p) => percentile([15, 20, 35, 40, 50], p)), [15, 20, 20, 35, 50]);
  assert.equal(percentile(Float64Array.from({ length: 20 }, (_, i) => i + 1), 95), 19);
  assert.equal(percentile([7], 99), 7);
  assert.ok(Number.isNaN(percentile([], 50)));
});

test('latency over an index, whole and filtered', () => {
  const s = index(Array.from({ length: 1000 }, (_, i) => JSON.stringify({ time: T + i, durationMs: ((i * 7) % 1000) + 1 })));
  const l = latency(s, null);
  assert.deepEqual([l.count, l.min, l.p50, l.p95, l.p99, l.max], [1000, 1, 500, 950, 990, 1000]);
  assert.equal(l.bins.reduce((n, b) => n + b.count, 0), 1000);
  const sel = selectFromIndex(s, { duration: [1, 100, true] });
  assert.deepEqual([sel.length, latency(s, sel).p50], [100, 50]);
});

test('clicking a histogram bar selects exactly the lines it counted', () => {
  const s = index(Array.from({ length: 500 }, (_, i) => JSON.stringify({ time: T, durationMs: i % 97 })));
  const { bins } = latency(s, null, 12);
  bins.forEach((b, i) => assert.equal(selectFromIndex(s, { duration: [b.from, b.to, i === bins.length - 1] }).length, b.count, `bin ${i}`));
});

test('bins cope with zeros and a single value', () => {
  assert.equal(logBins([5, 5, 5], 10).length, 1);
  assert.equal(logBins([0, 0], 10)[0].count, 2);
  assert.equal(logBins([0, 0, 1, 10, 100], 4).reduce((n, b) => n + b.count, 0), 5);
});

test('errors over time', () => {
  const s = index([0, 1, 61, 62, 63].map((sec) => JSON.stringify({ time: T + sec * 1000, level: sec > 61 ? 'error' : 'info' })));
  const e = errorsOverTime(s, null, 2);
  assert.equal(e.errors, 2);
  assert.deepEqual(e.buckets.map((b) => [b.total, b.errors]), [[2, 0], [3, 2]]);
});

test('query parsing and matching', () => {
  assert.deepEqual(parseQuery('Time-out status>=500 -"health check" a.b!="x y"')[0].map((t) => [t.kind, t.not, t.path, t.op, t.value]), [
    ['text', false, undefined, undefined, 'time-out'], ['field', false, 'status', '>=', '500'], ['text', true, undefined, undefined, 'health check'], ['field', false, 'a.b', '!=', 'x y']]);
  const raw = JSON.stringify({ status: 502, service: 'Checkout', msg: 'Upstream TIMEOUT', user: { id: 'u1' }, ok: false });
  const hit = (q) => compileQuery(q)(raw);
  for (const q of ['timeout', 'status>=500', 'status=502', 'service=checkout timeout', 'user.id=u1', 'msg~time', '-info', '-status<500', 'service!=cart', 'ok=false']) assert.equal(hit(q), true, q);
  for (const q of ['timeouts', 'status>502', 'service=cart', '-timeout', 'missing>1', 'missing=1', 'user.id=u2']) assert.equal(hit(q), false, q);
  assert.equal(compileQuery('   '), null);
  assert.equal(compileQuery('status=5')('not json status=5'), false);
  assert.doesNotThrow(() => compileQuery('status= "open -'));
});

test('index filters combine', () => {
  const s = index(['info', 'error', 'error'].map((level, i) => JSON.stringify({ time: T + i, level, traceId: i ? 'b' : 'a' })));
  const only = (l) => [0, 1, 2, 3, 4, 5, 6].map((x) => x === l);
  assert.equal(selectFromIndex(s, {}), null);
  assert.deepEqual([...selectFromIndex(s, { levels: only(5), time: [T, T + 2] })], [1]);
  assert.deepEqual([...selectFromIndex(s, { trace: 'b' })], [1, 2]);
  assert.equal(selectFromIndex(s, { trace: 'unknown' }).length, 0);
});

const M = { time: 't', level: 'l', message: 'm', trace: 'tr', span: 's', parent: 'p', duration: 'd', end: '', service: 'sv', unit: 'ms', timeIs: 'end' };
const build = (objs, m = M) => buildTrace(objs.map((obj, n) => ({ n, obj })), m);

test('waterfall: nesting, start times and lines without a duration', () => {
  const { spans, start, end } = build([
    { t: T + 10, s: 'child', p: 'root', m: 'started' },
    { t: T + 50, s: 'child', p: 'root', d: 45, m: 'query' },
    { t: T + 100, s: 'root', d: 100, m: 'request' },
    { t: T + 60, s: 'loose', p: 'gone', m: 'only a log line' }]);
  assert.deepEqual(spans.map((s) => [s.name, s.depth, s.start - T, s.end - T, s.measured]), [['request', 0, 0, 100, true], ['query', 1, 5, 50, true], ['only a log line', 0, 60, 60, false]]);
  assert.equal(spans[2].missingParent, true);
  assert.deepEqual([start, end], [T, T + 100]);
  assert.equal(build([{ t: T + 50, s: 'x', d: 45 }], { ...M, timeIs: 'start' }).spans[0].end, T + 95);
});

test('waterfall: parents in a loop, and no span ids at all', () => {
  assert.equal(build([{ t: T, s: 'a', p: 'b', d: 1 }, { t: T, s: 'b', p: 'a', d: 1 }]).spans.length, 2);
  assert.equal(build([{ t: T, d: 5 }, { t: T }]).spans.length, 1);
});

test('synthetic sample goes through the whole pipeline', () => {
  const lines = [...syntheticLines({ requests: 1000, badEvery: 100 })];
  const s = index(lines);
  assert.deepEqual([s.count, s.bad, s.noTime], [lines.length, 10, 0]);
  assert.equal(s.traceNames.length - 1, 1000);
  assert.deepEqual([s.mapping.trace, s.mapping.span, s.mapping.parent, s.mapping.duration], ['traceId', 'spanId', 'parentSpanId', 'durationMs']);
  const top = topTraces(s, null, 'longest', 5);
  assert.equal(top.total, 1000);
  assert.equal(top.rows[0].longest, latency(s, null).max);
  assert.ok(top.rows[0].longest >= top.rows[4].longest);
});
