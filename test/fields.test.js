import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectMapping, getter, parseTime, parseLevel, parseDuration, extractor, LEVELS } from '../src/fields.js';

const T = Date.UTC(2026, 0, 15, 10, 20, 30, 123);
const pick = (m, ...roles) => Object.fromEntries(roles.map((r) => [r, m[r]]));
const read = (samples) => {
  const { mapping } = detectMapping(samples);
  const r = extractor(mapping)(samples[0], {});
  return { mapping, ...r, level: LEVELS[r.level] };
};

test('pino with pino-http', () => {
  const r = read([{ level: 50, time: T, pid: 1, hostname: 'h', req: { id: 7, method: 'GET' }, responseTime: 12.5, msg: 'request errored' }]);
  assert.deepEqual(pick(r.mapping, 'time', 'level', 'message', 'trace', 'duration', 'unit', 'timeIs'), { time: 'time', level: 'level', message: 'msg', trace: 'req.id', duration: 'responseTime', unit: 'ms', timeIs: 'end' });
  assert.deepEqual([r.time, r.level, r.trace, r.duration], [T, 'error', '7', 12.5]);
});

test('winston', () => {
  const r = read([{ level: 'warn', message: 'slow', timestamp: '2026-01-15 10:20:30.123', service: 'api', trace_id: 'abc', elapsedMs: 3 }]);
  assert.deepEqual([r.time, r.level, r.trace, r.duration, r.mapping.message, r.mapping.service], [T, 'warn', 'abc', 3, 'message', 'service']);
});

test('structlog', () => {
  const r = read([{ event: 'user signed in', level: 'info', timestamp: '2026-01-15T10:20:30.123000Z', logger: 'auth', trace_id: 't1', span_id: 's1', duration_s: 0.25 }]);
  assert.deepEqual([r.mapping.message, r.mapping.span, r.mapping.unit, r.time, r.duration], ['event', 'span_id', 's', T, 250]);
});

test('OpenTelemetry log record', () => {
  const r = read([{ timeUnixNano: `${T}000000`, severityNumber: 17, body: { stringValue: 'boom' }, traceId: 'aa', spanId: 'bb' }]);
  assert.deepEqual([r.time, r.level, r.trace, r.mapping.message], [T, 'error', 'aa', 'body.stringValue']);
});

test('OpenTelemetry span with start and end but no duration field', () => {
  const r = read([{ name: 'GET /', context: { trace_id: 'aa', span_id: 'bb' }, parent_id: 'cc', start_time: '2026-01-15T10:20:30.123000Z', end_time: '2026-01-15T10:20:30.623500Z' }]);
  assert.deepEqual(pick(r.mapping, 'message', 'trace', 'span', 'parent', 'end', 'timeIs'), { message: 'name', trace: 'context.trace_id', span: 'context.span_id', parent: 'parent_id', end: 'end_time', timeIs: 'start' });
  assert.ok(Math.abs(r.duration - 500.5) < 0.001);
});

test('dotted keys and nested objects both work', () => {
  assert.equal(read([{ '@timestamp': T, 'log.level': 'ERROR', 'trace.id': 'x' }]).trace, 'x');
  assert.equal(read([{ '@timestamp': T, log: { level: 'ERROR' }, trace: { id: 'x' } }]).level, 'error');
});

test('paths with dots are read every way the dots allow', () => {
  const o = { a: { 'b.c': 1, b: { d: 2 } }, 'x.y': { z: 3 }, attributes: { 'http.status_code': 200, 'k8s.pod.name': 'p' }, n: null, deep: { 'p.q': { 'r.s': 4 } } };
  const get = (p) => getter(p)(o);
  assert.deepEqual(['a.b.c', 'a.b.d', 'x.y.z', 'attributes.http.status_code', 'attributes.k8s.pod.name', 'deep.p.q.r.s'].map(get), [1, 2, 3, 200, 'p', 4]);
  assert.deepEqual(['a.b.e', 'n.x.y', 'attributes.http', 'nope.a.b', 'a.b.c.d'].map(get), [undefined, undefined, undefined, undefined, undefined]);
});

test('a well-named field with the wrong kind of value is not used', () => {
  assert.equal(detectMapping([{ time: 'yesterday', ts: T, duration: 'long' }]).mapping.time, 'ts');
  assert.equal(detectMapping([{ duration: 'long' }]).mapping.duration, '');
});

test('a name found in only a few lines does not win over a common one', () => {
  const common = Array.from({ length: 9 }, (_, i) => ({ ts: 1767225600000 + i, msg: 'm' }));
  assert.equal(detectMapping([...common, { time: 1767225600000, msg: 'odd one out' }]).mapping.time, 'ts');
  // With comparable counts the better name still wins.
  assert.equal(detectMapping([...common.slice(0, 3), { time: 1767225600000 }, { time: 1767225600001 }]).mapping.time, 'time');
});

test('times', () => {
  for (const v of [T, T / 1000, T * 1000, `${T}000000`, '2026-01-15T10:20:30.123Z', '2026-01-15T15:50:30.123+05:30', '2026-01-15T05:20:30.123-0500', '2026-01-15 10:20:30,123']) assert.ok(Math.abs(parseTime(v) - T) < 0.001, String(v));
  for (const v of ['', 'soon', null, undefined, {}, true, -1, 0, '2026-13-45T00:00:00Z', '2026-01-15T10:20:30 Mars']) assert.ok(Number.isNaN(parseTime(v)), String(v));
  assert.ok(Math.abs(parseTime('2026-01-15T10:20:30.123456Z') - T - 0.456) < 0.001);
  assert.equal(parseTime(`${T}000000`), T);
  assert.equal(parseTime(`${T}500000`), T + 0.5);
  assert.equal(parseTime('17682996301230000'), 17682996301230); // 17 digits are microseconds
});

test('levels on each numeric scale', () => {
  const l = (v, s) => LEVELS[parseLevel(v, s)];
  assert.deepEqual([10, 20, 30, 40, 50, 60].map((v) => l(v)), ['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
  assert.deepEqual([10, 20, 30, 40, 50].map((v) => l(v, 'python')), ['debug', 'info', 'warn', 'error', 'fatal']);
  assert.deepEqual([1, 5, 9, 13, 17, 21, 24].map((v) => l(v, 'otel')), ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'fatal']);
  assert.deepEqual(['WARNING', 'Critical', 'INFO2', 'nope', '', null].map((v) => l(v)), ['warn', 'fatal', 'info', 'none', 'none', 'none']);
});

test('durations', () => {
  assert.equal(parseDuration(2, 's'), 2000);
  assert.equal(parseDuration('1.5s'), 1500);
  assert.equal(parseDuration('250', 'us'), 0.25);
  assert.equal(parseDuration('1m2.5s'), 62500);
  for (const v of [-1, 'fast', null, undefined, '']) assert.ok(Number.isNaN(parseDuration(v)), String(v));
});
