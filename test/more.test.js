import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecordSplitter, isDocument } from '../src/records.js';
import { LineSplitter } from '../src/lines.js';
import { Store } from '../src/store.js';
import { detectMapping } from '../src/fields.js';
import { addTerm, compileQuery, selectFromIndex } from '../src/query.js';
import { inOrder } from '../src/stats.js';
import { FileSource, readInOrder } from '../src/source.js';
import { RowReader } from '../src/rows.js';
import { exporter, oneLine } from '../src/export.js';
import { csvCell } from '../src/csv.js';
import { dateTime, fromInput, setLocal, toInput, tick } from '../src/format.js';
import { decodeView, encodeView } from '../src/view.js';

const enc = (s) => new TextEncoder().encode(s), dec = (b) => new TextDecoder().decode(b);
function split(text, size) {
  const all = enc(text), out = [];
  const s = new RecordSplitter((at, len, bytes) => { assert.equal(dec(all.subarray(at, at + len)), dec(bytes)); out.push(dec(bytes)); });
  for (let i = 0; i < all.length; i += size) s.push({ bytes: all.slice(i, i + size) });
  s.end();
  return [out, s.documents];
}

test('a JSON array or indented JSON is cut into its records, wherever the pieces are cut', () => {
  const objects = [{ msg: 'a ] } , "x" \\ é', n: [1, { b: 2 }] }, { msg: 'one " quote ] }' }, { msg: 'b', deep: { list: [[], {}] } }, {}];
  for (const text of [JSON.stringify(objects), `${JSON.stringify(objects, null, 2)}\n`, objects.map((o) => JSON.stringify(o, null, 2)).join('\n').replace('{}', '{\n}'), `\ufeff${JSON.stringify(objects, null, 1)}`, JSON.stringify(objects).replaceAll('},{', '},\r\n{')]) {
    for (const size of [1, 2, 3, 7, 64, 1e6]) {
      const [got, documents] = split(text, size);
      assert.deepEqual(got.map((t) => JSON.parse(t)), objects, `${size}: ${text}`);
      assert.equal(documents, 1);
    }
  }
});

test('odd items of an array are kept as bad records, and a cut-off one too', () => {
  for (const size of [1, 4, 100]) assert.deepEqual(split('[1, "a,]b" ,null,[2,[3]],{"a":1},{"b":', size)[0], ['1', '"a,]b"', 'null', '[2,[3]]', '{"a":1}', '{"b":']);
  assert.deepEqual(split('[]', 1)[0], []);
  assert.deepEqual(split('[7]', 1)[0], ['7']);
});

test('ordinary line files are never taken for a document', () => {
  for (const text of ['{"a":1}\n{"a":2}\n', '{"a":1}', '[1,2]\n{"a":1}\n', 'plain text\n{\n', '{"a":\n{"b":1}\n', '']) {
    assert.equal(isDocument(enc(text), true), false, text);
    const lines = [], s = new LineSplitter((_, __, b) => lines.push(dec(b)));
    s.push(enc(text)); s.end();
    assert.deepEqual(split(text, 3)[0], lines);
  }
  assert.ok(isDocument(enc('[{"a":1},{"a":2}]\n'), true));
});

const index = (text) => {
  const store = new Store(detectMapping(text.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })).mapping);
  const s = new RecordSplitter((o, l, b) => store.add(o, l, b));
  s.push({ bytes: enc(text) }); s.end();
  return store;
};

test('OR and patterns in the search box', () => {
  const line = '{"status":502,"path":"/api/v2/pay","msg":"upstream timeout after 30s"}';
  for (const [q, want] of [
    ['refund OR timeout', true], ['refund OR status=200', false], ['refund x OR timeout status=502', true], ['refund OR timeout status=200', false],
    ['OR timeout', true], ['timeout OR', true], ['"OR" timeout', false], ['ORDER', false],
    ['re:time.?out', true], ['re:"after \\d+s"', true], ['-re:"after \\d+s"', false], ['re:^timeout', false], ['re:UPSTREAM', true], ['re:a=b', false],
    ['path=~^/api/v\\d/', true], ['path=~"pay$"', true], ['path=~^/web', false], ['-path=~^/web', true], ['none=~.', false],
  ]) assert.equal(compileQuery(q)(line), want, q);
  assert.equal(compileQuery(' OR '), null);
  assert.throws(() => compileQuery('re:(half'), /not a complete pattern/);
  assert.throws(() => compileQuery('path=~['), /not a complete pattern/);
});

test('a term added to a search holds for every alternative', () => {
  assert.equal(addTerm('', 'a==1'), 'a==1');
  assert.equal(addTerm(' x  "y z" ', 'a==1'), 'x  "y z" a==1');
  const q = addTerm('pay OR "OR" OR status=200 x', '-status==502');
  assert.equal(q, 'pay -status==502 OR "OR" -status==502 OR status=200 x -status==502');
  assert.equal(compileQuery(addTerm('pay OR cart', 'status==502'))('{"m":"pay","status":200}'), false);
});

test('rows sort by time and duration, gaps last, and come back in that order', async () => {
  const rows = [['b', 30, 5], ['a', 10, 9], ['x', null, 1], ['c', 30, null], ['d', 20, 5]];
  const text = rows.map(([msg, s, durationMs]) => JSON.stringify({ time: s === null ? undefined : `2026-01-15T10:00:${s}Z`, msg, durationMs: durationMs ?? undefined })).join('\n');
  const store = index(text), names = (o) => [...o].map((i) => rows[i][0]).join('');
  assert.equal(names(inOrder(store, null, { by: 'time' })), 'adbcx');
  assert.equal(names(inOrder(store, null, { by: 'time', desc: true })), 'bcdax');
  assert.equal(names(inOrder(store, null, { by: 'duration', desc: true })), 'abdxc');
  assert.equal(names(inOrder(store, new Uint32Array([0, 2, 4]), { by: 'duration' })), 'xbd');
  assert.equal(inOrder(store, null, { by: 'line' }), null);
  const got = [];
  await readInOrder(new FileSource(new Blob([text])), store, inOrder(store, null, { by: 'time' }), (i, b) => got.push(JSON.parse(dec(b)).msg), { from: 1, batch: 2 });
  assert.deepEqual(got, ['d', 'b', 'c', 'x']);
});

test('one file of several can be picked', () => {
  const store = new Store(detectMapping([{ msg: 'a' }]).mapping), add = () => store.add(0, 9, enc('{"msg":1}'));
  add(); add(); store.startFile(); store.startFile(); add();
  assert.deepEqual([0, 1, 2].map((file) => [...selectFromIndex(store, { file })]), [[0, 1], [], [2]]);
  assert.deepEqual([...selectFromIndex(store, { file: 0 }, 1)], [1]);
});

test('a half-written last line can be taken back', () => {
  const store = index('{"msg":"a","level":"info"}\n{"msg":"b","lev');
  assert.deepEqual([store.count, store.bad], [2, 1]);
  store.dropLastLine();
  store.add(27, 9, enc('{"msg":1}'));
  assert.deepEqual([store.count, store.bad, store.flag[1], store.lineNumber(1)], [2, 0, 0, 2]);
  const batch = `{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"a","spanId":"1"},{"name":"b","spanId":"2"}]}]}]}`;
  const otlp = index(`{"msg":"x"}\n${batch}`);
  assert.equal(otlp.count, 3);
  otlp.dropLastLine();
  assert.deepEqual([otlp.count, otlp.extraRows, otlp.batchRow.length], [1, 0, 0]);
});

test('exports: indented records become lines, CSV is quoted and cannot hold a formula', async () => {
  assert.equal(dec(oneLine(enc('{\r\n "id": 12345678901234567890\n}'))), '{   "id": 12345678901234567890 }');
  assert.deepEqual(['a,b', 'say "x"', '=1+1', '-5', '-5+x', '@a', 'x\ny', undefined, 0].map(csvCell), ['"a,b"', '"say ""x"""', "'=1+1", '-5', "'-5+x", "'@a", '"x\ny"', '', '0']);
  const text = '{"time":"2026-01-15T10:00:00Z","level":"error","msg":"no, really","durationMs":1.5,"traceId":"t1","region":"eu"}\nbroken';
  const store = index(text), src = new FileSource(new Blob([text])), out = [];
  const e = exporter({ reader: new RowReader(store), format: 'csv', columns: ['region'], files: ['app.log'], put: async (b) => out.push(Buffer.from(await b.arrayBuffer()).toString()) });
  for (let i = 0; i < 2; i++) e.row(i, await src.read(store.offset[i], store.offset[i] + store.length[i]));
  await e.flush();
  assert.equal(out.join(''), '\ufefffile,line,time,level,duration_ms,trace,region,message\r\napp.log,1,2026-01-15T10:00:00.000Z,error,1.5,t1,eu,"no, really"\r\napp.log,2,,bad,,,,broken\r\n');
});

test('times can be shown and typed in the clock of this computer', () => {
  const t = Date.UTC(2026, 0, 15, 10, 0, 5), d = new Date(t), two = (n) => String(n).padStart(2, '0');
  assert.equal(dateTime(t), '2026-01-15 10:00:05.000');
  assert.equal(fromInput('2026-01-15T10:00:05'), t);
  try {
    setLocal(true);
    assert.equal(dateTime(t), `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:05.000`);
    assert.equal(fromInput(toInput(t)), t);
    assert.equal(tick(t, 1000, 60000), `${two(d.getHours())}:${two(d.getMinutes())}:05`);
  } finally { setLocal(false); }
  assert.ok(Number.isNaN(fromInput('')));
});

test('a view link carries the order and the size of its file, and old links still work', () => {
  const view = { query: '', filters: { levels: Array(7).fill(true) }, columns: [], mapping: { time: 'time', unit: 'ms', timeIs: 'start' } };
  const full = decodeView(encodeView({ ...view, sort: { by: 'duration', desc: true }, file: { bytes: 10, lines: 2 } }));
  assert.deepEqual([full.sort, full.file], [{ by: 'duration', desc: true }, { bytes: 10, lines: 2 }]);
  const old = decodeView(encodeView(view));
  assert.deepEqual([old.sort, old.file], [{ by: 'line', desc: false }, null]);
  const broken = (key, value) => `#view=${encodeURIComponent(JSON.stringify({ v: 1, unit: 'ms', timeIs: 'start', [key]: value }))}`;
  for (const [k, v] of [['sort', ['name', true]], ['sort', 'time'], ['file', [1]], ['file', [1.5, 2]], ['file', '9']]) assert.throws(() => decodeView(broken(k, v)), /bad/);
});

test('a file that grew is read on, also after its old copy became unreadable', async () => {
  const gone = { size: 3, slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('x', 'NotReadableError')) }) };
  const src = new FileSource(gone, { getFile: async () => new Blob(['abcdef']) });
  assert.equal(dec(await src.read(0, 99)), 'abc');
  assert.equal(await src.refresh(), 3);
  assert.equal(dec(await src.read(2, 99)), 'cdef');
  src.handle = { getFile: async () => new Blob(['a']) };
  assert.ok((await src.refresh()) < 0);
  assert.equal(src.size, 6);
  await assert.rejects(new FileSource(gone).read(0, 1));
});
