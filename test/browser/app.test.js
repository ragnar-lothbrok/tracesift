// Drives the real page in a real Chrome: npm run test:browser
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { serve } from '../../tools/serve.mjs';
import { openChrome, whyNoChrome } from '../../tools/chrome.mjs';
import { syntheticLines } from '../../src/synthetic.js';

const missing = whyNoChrome();
if (missing) throw new Error(missing); // failing is better than quietly testing nothing

const dir = mkdtempSync(join(tmpdir(), 'tracesift-files-'));
const write = (name, data) => { writeFileSync(join(dir, name), data); return join(dir, name); };
let server, chrome, url;

before(async () => {
  server = await serve(0);
  url = `http://localhost:${server.address().port}/`;
  chrome = await openChrome();
});
after(async () => {
  await chrome?.close();
  server?.close();
  server?.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
});

const js = (code) => chrome.evaluate(code);
// Waits for an expression to hold; says which one did not.
async function until(expression, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await js(`!!(${expression})`)) return;
    if (Date.now() > end) throw new Error(`Gave up waiting for: ${expression}\nPage says: ${await js('document.body.innerText.slice(0, 600)')}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const HELPERS = `window.$ = (id) => document.getElementById(id);
  window.text = (id) => $(id).textContent;
  window.press = (label, within = document) => { const b = [...within.querySelectorAll('button')].find((x) => x.textContent === label || x.getAttribute('aria-label') === label); if (!b) throw new Error('no button ' + label); b.click(); };
  window.rows = () => [...document.querySelectorAll('#window .row')].map((r) => [...r.children].map((c) => c.textContent));
  window.search = (q) => { $('q').value = q; $('q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); };
  window.addColumn = (f) => { $('field').value = f; press('Add column'); };
  0`;
async function goto(path = '') {
  await chrome.send('Page.navigate', { url: 'about:blank' });
  await chrome.send('Page.navigate', { url: url + path });
  await until(`document.readyState === 'complete' && location.href.startsWith(${JSON.stringify(url)})`);
  await js(HELPERS);
  if (path === '') await until(`/^56 of 11,105 lines/.test(text('status'))`); // the sample opens by itself
}
const loaded = () => until(`!$('app').hidden && /lines/.test(text('status')) && (rows()[0]?.length > 1 || /^0 /.test(text('status')))`);
async function openFiles(...files) {
  await js(`window.oldInfo = text('fileinfo')`);
  await chrome.chooseFiles('#file', files);
  await until(`text('fileinfo') !== oldInfo`);
  await loaded();
}
async function sample(id = 'sample') { await js(`$('${id}').click()`); await loaded(); }

beforeEach(async () => { chrome.problems.length = 0; chrome.requests.length = 0; await goto(); });
const noProblems = () => assert.deepEqual(chrome.problems, [], 'errors in the browser console');

test('the sample opens, and nothing but the page itself is requested', async () => {
  await sample();
  assert.match(await js(`text('fileinfo')`), /^sample\.jsonl, 2\.34 MB, 11,105 lines/);
  assert.match(await js(`text('latinfo')`), /^p50 .*p95 .*p99 .*exact, from 7,051 durations$/);
  assert.match(await js(`text('errinfo')`), /^110 error or fatal/);
  await js(`search('timeout')`);
  await until(`/^56 of 11,105 lines/.test(text('status'))`);
  for (const r of chrome.requests) assert.ok(r.startsWith(url) || r === 'about:blank' || r.startsWith('data:'), `unexpected request: ${r}`);
  noProblems();
});

test('the page opens with the sample being searched, and steps aside for a real file', async () => {
  assert.equal(await js(`$('q').value`), 'timeout');
  assert.match(await js('document.title'), /^JSON log viewer/);
  assert.equal(await js(`$('about').hidden`), false);
  await openFiles(write('mine.jsonl', '{"msg":"a"}\n{"msg":"b"}'));
  assert.deepEqual(await js(`[$('welcome').hidden, $('about').hidden, document.title, $('q').value, text('status')]`), [true, true, 'mine.jsonl - tracesift', '', '2 lines']);
  noProblems();
});

test('the river shows where the kept lines are, and takes the table there', async () => {
  assert.match(await js(`text('rivernote')`), /^Each grain is (one line|up to)/);
  assert.equal(await js(`document.querySelectorAll('#river .gold').length`), 1);
  const number = `Number(rows()[0]?.[0]?.replace(',', ''))`;
  const first = await js(number);
  await js(`(() => { const r = $('river').getBoundingClientRect(); $('river').dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 0.6, clientY: r.top + 20, bubbles: true })); })()`);
  await until(`${number} > ${first}`);
  await js(`$('river').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }))`);
  await until(`${number} === ${first}`);
  await sample(); // nothing filtered: no gold, and a click goes straight to that part
  assert.equal(await js(`document.querySelectorAll('#river .gold').length`), 0);
  await js(`(() => { const r = $('river').getBoundingClientRect(); $('river').dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 0.5, clientY: r.top + 20, bubbles: true })); })()`);
  await until(`Math.abs(${number} - 5553) < 20`);
  assert.match(await js(`$('river').getAttribute('aria-valuetext')`), /^50%/);
  noProblems();
});

test('a search that finds nothing says so and can be cleared', async () => {
  await js(`search('no such words')`);
  await until(`/^0 of 11,105/.test(text('status')) && !$('nothing').hidden`);
  await js(`press('Clear search and filters')`);
  await until(`/^11,105 lines/.test(text('status')) && $('nothing').hidden`);
  noProblems();
});

test('the theme switch changes the page and is remembered', async () => {
  const look = () => js(`[document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]`);
  await js(`$('theme').click()`);
  const one = await look();
  await js(`$('theme').click()`);
  const two = await look();
  assert.deepEqual([one[0], two[0]].sort(), ['dark', 'light']);
  assert.notEqual(one[1], two[1]);
  await goto();
  assert.deepEqual(await look(), two);
  await js(`localStorage.removeItem('tracesift-theme')`);
  noProblems();
});

test('a connection is refused even if code tried to make one', async () => {
  assert.equal(await js(`fetch('/index.html').then(() => 'sent', () => 'refused')`), 'refused');
});

test('these tests notice an error in the page', async () => {
  await js(`window.matchMedia = () => { throw new Error('planted'); }; delete document.documentElement.dataset.theme; $('theme').click()`);
  await until('true');
  assert.match(chrome.problems.join(), /planted/);
});

test('levels, bad lines and the chart filters', async () => {
  await sample();
  await js(`document.querySelector('[data-level="3"]').click()`); // hide info; bad lines have no level, so they go too
  await until(`/^2,204 of/.test(text('status'))`);
  await js(`document.querySelector('[data-level="3"]').click()`);
  await until(`/^11,105 lines/.test(text('status'))`);
  await js(`$('badbutton').click()`);
  await until(`/^5 of/.test(text('status')) && rows()[0]?.includes('bad')`);
  await js(`document.querySelector('#window .row').click()`);
  await until(`$('panel').open`);
  assert.match(await js(`text('panelbody')`), /JSON/);
  await js(`press('Close'); $('badbutton').click()`);
  await until(`/^11,105 lines/.test(text('status'))`);
  const box = await js(`(() => { const r = $('errchart').getBoundingClientRect(); return [r.left + r.width * 0.3, r.left + r.width * 0.75, r.top + r.height / 2]; })()`);
  const mouse = (type, x) => chrome.send('Input.dispatchMouseEvent', { type, x, y: box[2], button: 'left', buttons: 1, clickCount: 1 });
  await mouse('mousePressed', box[0]); await mouse('mouseMoved', box[1]); await mouse('mouseReleased', box[1]);
  await until(`$('chips').children.length === 1 && / of 11,105/.test(text('status'))`);
  await js(`$('chips').children[0].click()`);
  await until(`/^11,105 lines/.test(text('status'))`);
  noProblems();
});

test('columns and top values', async () => {
  await sample();
  await js(`addColumn('status')`);
  await until(`rows()[3]?.[5] === '200'`);
  await js(`addColumn('status')`);
  assert.match(await js(`text('status')`), /already a column/);
  await js(`document.querySelector('#head .col button').click()`);
  await until(`document.querySelector('.values')`);
  assert.deepEqual(await js(`[...document.querySelectorAll('.values tbody tr')].map((r) => [r.children[0].textContent, r.children[1].textContent])`), [['200', '1,946'], ['502', '54']]);
  await js(`press('Only lines where status is 502')`);
  await until(`/^54 of/.test(text('status'))`);
  assert.equal(await js(`$('q').value`), 'status=="502"');
  await js(`press('Remove column status')`);
  await until(`rows()[0]?.length === 6`);
  noProblems();
});

test('a trace opens as a waterfall and can be filtered to', async () => {
  await sample();
  await js(`$('tab-traces').click()`);
  await until(`document.querySelector('#traces td button')`);
  await js(`document.querySelector('#traces td button').click()`);
  await until(`$('panel').open && document.querySelectorAll('#panelbody .lane i').length > 1`);
  await js(`press('Filter to this trace')`);
  await until(`!$('panel').open && /^trace /.test(text('chips')) && / of 11,105/.test(text('status'))`);
  noProblems();
});

test('OTLP batches become rows', async () => {
  await sample('otlpsample');
  assert.match(await js(`text('fileinfo')`), /1,068 lines .*from 135 OTLP batches/);
  await js(`search('service=payment status=ERROR')`);
  await until(`/^2 of 1,068/.test(text('status')) && rows().length === 2`);
  await js(`document.querySelector('#window .row').click()`);
  await until(`$('panel').open`);
  assert.match(await js(`text('paneltitle')`), /^Line 39, record 2 of 8$/);
  noProblems();
});

const at = (s, msg) => JSON.stringify({ time: `2026-01-15T09:00:0${s}.000Z`, level: 'info', msg, traceId: 't1', durationMs: s });
test('several files, two of them gzipped and one in joined parts, read as one', async () => {
  await openFiles(
    write('app.log.10.gz', Buffer.concat([gzipSync(`${at(3, 'c')}\n`), gzipSync(`\n${at(4, 'd')}`)])),
    write('app.log.11.gz', gzipSync(`${at(5, 'e')}\n`)),
    write('app.log.2', `${at(1, 'a')}\nnot json\n${at(2, 'b')}`));
  const shown = () => js(`rows().map((r) => [r[0], r.at(-1)])`);
  const expected = [['1:1', 'a'], ['1:2', 'not json'], ['1:3', 'b'], ['2:1', 'c'], ['2:3', 'd'], ['3:1', 'e']];
  assert.deepEqual(await shown(), expected);
  assert.equal(await js(`$('notice').hidden`), true);
  await js(`$('mapform').requestSubmit()`); // read everything again, from the temporary copies
  await loaded();
  assert.deepEqual(await shown(), expected);
  const saved = await js(`new Promise((ok) => { URL.createObjectURL = (b) => { b.text().then(ok); return '#'; }; press('Export lines'); })`);
  assert.equal(saved, `${[at(1, 'a'), 'not json', at(2, 'b'), at(3, 'c'), at(4, 'd'), at(5, 'e')].join('\n')}\n`);
  noProblems();
});

test('a gzip file that is cut short shows what it could read and says so', async () => {
  const whole = gzipSync([...syntheticLines({ requests: 5000 })].join('\n'));
  await openFiles(write('cut.jsonl.gz', whole.subarray(0, whole.length * 0.7)));
  assert.match(await js(`text('notice')`), /damaged or cut short/);
  assert.ok(Number((await js(`text('status')`)).split(' ')[0].replaceAll(',', '')) > 1000);
});

test('a view link restores the view, and a broken one is ignored', async () => {
  await sample();
  await js(`addColumn('service'); search('status==502'); window.copied = ''; navigator.clipboard.writeText = async (t) => { copied = t; }; $('mapform').elements.unit.value = 's'; 0`);
  await until(`/^54 of/.test(text('status'))`);
  await js(`press('Copy link to this view')`);
  await until('copied');
  const link = await js('copied');
  await goto(link.slice(url.length));
  assert.equal(await js(`$('viewnote').hidden`), false);
  await sample();
  await until(`/^54 of/.test(text('status'))`);
  await until(`rows()[0]?.[5] === 'gateway'`);
  assert.equal(await js(`$('q').value`), 'status==502');
  await js(`location.hash = '#view=broken'`);
  await until(`/ignored/.test(text('notice'))`);
  assert.match(await js(`text('status')`), /^54 of/);
  await goto('#view=broken'); // also when the page opens with it
  await until(`!$('app').hidden && /ignored/.test(text('notice'))`);
  noProblems();
});

test('loading can be cancelled, and the lines read so far are kept', async () => {
  const lines = [...syntheticLines({ requests: 10000 })].join('\n');
  const file = write('big.jsonl', `${lines}\n${lines}\n${lines}\n`); // about 35 MB
  await js(`new MutationObserver(() => { if (/ [1-9][\\d,]* lines/.test(text('loadtext'))) $('cancel').click(); }).observe($('loadtext'), { childList: true })`);
  await openFiles(file);
  assert.match(await js(`text('notice')`), /Loading was cancelled/);
  assert.ok(await js(`rows().length > 5`));
  noProblems();
});

test('the keyboard reaches the last of many lines', async () => {
  await sample();
  await js(`$('scroller').dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }))`);
  await until(`rows().at(-1)?.[0] === '11,105'`);
  await js(`$('scroller').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
  await until(`text('paneltitle') === 'Line 11,105'`);
  noProblems();
});

test('a JSON array opens like a log, and is exported one record to a line', async () => {
  const items = [{ time: '2026-01-15T09:00:02Z', level: 'error', msg: 'second', durationMs: 7 }, { time: '2026-01-15T09:00:01Z', level: 'info', msg: 'first, "quoted"', durationMs: 9 }];
  await openFiles(write('array.json', JSON.stringify(items, null, 2)), write('later.jsonl', JSON.stringify({ ...items[0], msg: 'third' })));
  assert.deepEqual(await js(`rows().map((r) => r.at(-1))`), ['second', 'first, "quoted"', 'third']);
  assert.equal(await js(`$('notice').hidden`), true);
  const save = (label) => js(`new Promise((ok) => { URL.createObjectURL = (b) => { b.text().then(ok); return '#'; }; press('${label}'); })`);
  assert.deepEqual((await save('Export lines')).trimEnd().split('\n').map((l) => JSON.parse(l)), [...items, { ...items[0], msg: 'third' }]);
  await until(`!$('exportcsv').disabled`);
  // Sorted by time, one file only: the table and the CSV agree.
  await js(`$('filepick').value = '0'; $('filepick').dispatchEvent(new Event('change'))`);
  await until(`/^2 of 3 lines/.test(text('status'))`);
  await js(`press('Time (UTC)')`);
  await until(`rows()[0]?.at(-1)?.startsWith('first')`);
  assert.equal(await js(`document.querySelector('#river .pan').style.display`), 'none');
  assert.match(await save('Export CSV'), /^file,line,time,level,duration_ms,trace,message\r\narray\.json,2,2026-01-15T09:00:01\.000Z,info,9,,"first, ""quoted"""\r\narray\.json,1,/);
  await js(`press('Time (UTC) ↑')`);
  await until(`rows()[0]?.at(-1) === 'second'`);
  await js(`press('Duration')`);
  await until(`rows()[0]?.at(-1)?.startsWith('first')`);
  await js(`$('river').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }))`); // the river brings back the order of the file
  await until(`rows()[0]?.at(-1) === 'second' && document.querySelector('#river .pan').style.display === ''`);
  noProblems();
});

test('a file that grows is followed, with the search kept', async () => {
  const entry = (n, level = 'info') => `${JSON.stringify({ time: `2026-01-15T09:00:${n}Z`, level, msg: `line ${n}` })}\n`;
  // The picker gives a file in the browser's own storage, which the test can write to.
  await js(`(async () => {
    const dir = await navigator.storage.getDirectory();
    window.handle = await dir.getFileHandle('growing.jsonl', { create: true });
    window.put = async (text, keep = true) => { const w = await handle.createWritable({ keepExistingData: keep }); await w.seek(keep ? (await handle.getFile()).size : 0); await w.write(text); await w.close(); };
    await put(${JSON.stringify(entry(10) + entry(11, 'error') + '{"time":"2026-01-15T09:00:12Z","lev')}, false);
    window.showOpenFilePicker = async () => [handle];
    $('choose').click();
  })()`);
  await until(`/^growing/.test(text('fileinfo')) && /^3 lines/.test(text('status')) && !$('follow').hidden`);
  await js(`document.querySelector('[data-level="3"]').click()`);
  await until(`/^1 of 3 lines/.test(text('status'))`); // the error; info and the broken line are out
  await js(`$('follow').click()`);
  await js(`put(${JSON.stringify(`el":"error","msg":"line 12"}\n${entry(13)}${entry(14, 'error')}`)})`);
  await until(`/^3 of 5 lines/.test(text('status')) && rows().length === 3`);
  assert.deepEqual(await js(`rows().map((r) => r.at(-1))`), ['line 11', 'line 12', 'line 14']);
  assert.equal(await js(`$('badbutton').hidden`), true);
  assert.equal(await js(`$('river').classList.contains('flows')`), true);
  await js(`put(${JSON.stringify(entry(15, 'error'))})`);
  await until(`/^4 of 6 lines/.test(text('status'))`);
  await js(`put('{}', false)`); // replaced by a shorter one
  await until(`/Open it again/.test(text('notice'))`);
  assert.equal(await js(`$('follow').getAttribute('aria-pressed')`), 'false');
  await js(`navigator.storage.getDirectory().then((d) => d.removeEntry('growing.jsonl'))`);
  noProblems();
});

test('patterns, alternatives, a typed time range and local time', async () => {
  await sample();
  await js(`search('re:"(timeout|nothing)$"')`);
  await until(`/^0 of/.test(text('status'))`); // the raw line ends with a bracket
  await js(`search('msg=~"timeout$" OR status==502')`);
  await until(`/^110 of 11,105/.test(text('status'))`);
  await js(`search('re:(')`);
  await until(`/not a complete pattern/.test(text('status'))`);
  await js(`search(''); $('times').open = true`);
  await until(`/^11,105 lines/.test(text('status')) && $('timefrom').value`);
  await js(`$('timefrom').value = '2026-01-15T10:00:00'; $('timeto').value = '2026-01-15T09:00:00'; press('Keep this range')`);
  assert.match(await js(`text('timesays')`), /must be before/);
  await js(`$('timeto').value = '2026-01-15T10:10:00'; press('Keep this range')`);
  await until(`/^2026-01-15 10:00:00.000 to 2026-01-15 10:10:00.000/.test(text('chips')) && / of 11,105/.test(text('status'))`);
  await js(`press('Show local time')`);
  const said = await js(`(() => { const d = new Date(Date.UTC(2026, 0, 15, 10)); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); })()`);
  assert.equal(await js(`text('chips').slice(11, 16)`), said);
  assert.match(await js(`text('head')`), /Time \(local\)/);
  noProblems();
});

test('a view link keeps the order and notices another file', async () => {
  await sample();
  await js(`press('Duration')`);
  await until(`/↓/.test(text('head'))`);
  await js(`window.copied = ''; navigator.clipboard.writeText = async (t) => { copied = t; }; press('Copy link to this view')`);
  await until('copied');
  await goto((await js('copied')).slice(url.length));
  await openFiles(write('other.jsonl', `${at(1, 'short')}\n${at(5, 'long')}`));
  assert.match(await js(`text('notice')`), /may be another file: the link was made for one of 2\.34 MB with 11,105 lines/);
  assert.equal(await js(`rows()[0].at(-1)`), 'long');
  noProblems();
});

test('a trace with very many spans draws them in steps', async () => {
  await openFiles(write('wide.jsonl', Array.from({ length: 1500 }, (_, i) => JSON.stringify({ time: '2026-01-15T09:00:00Z', msg: `step ${i}`, traceId: 't', spanId: `s${i}`, durationMs: 1 })).join('\n')));
  await js(`$('tab-traces').click()`);
  await until(`document.querySelector('#traces td button')`);
  await js(`document.querySelector('#traces td button').click()`);
  await until(`$('panel').open && document.querySelectorAll('#panelbody .lane i').length === 1000`);
  assert.equal(await js(`document.querySelectorAll('#panelbody .logline').length`), 1000);
  await js(`press('Show more lines (500 left)')`);
  assert.equal(await js(`document.querySelectorAll('#panelbody .logline').length`), 1500);
  await js(`press('Draw more spans (500 left)')`);
  assert.equal(await js(`document.querySelectorAll('#panelbody .lane i').length`), 1500);
  noProblems();
});

test('an export can be written straight to a file', async () => {
  const got = await js(`(async () => {
    const dir = await navigator.storage.getDirectory(), handle = await dir.getFileHandle('out.jsonl', { create: true });
    const w = new Worker('src/worker.js', { type: 'module' });
    const ask = (type, args) => new Promise((ok, no) => { w.onmessage = ({ data }) => { if (data.progress) return; data.error ? no(new Error(data.error)) : ok(data.result); }; w.postMessage({ id: 1, type, ...args }); });
    await ask('open', { files: [new File(['{"msg":"a"}\\n{"msg":"b"}'], 'x.jsonl')] });
    await ask('query', { text: 'b', filters: {} });
    const said = await ask('export', { handle });
    const text = await (await handle.getFile()).text();
    w.terminate();
    await dir.removeEntry('out.jsonl');
    return [said, text];
  })()`);
  assert.deepEqual(got, [{ saved: true }, '{"msg":"b"}\n']);
  noProblems();
});

test('no page is wider than a phone', async () => {
  await chrome.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 812, deviceScaleFactor: 1, mobile: true });
  try {
    await goto();
    await sample();
    await js(`addColumn('status')`);
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'), 'the app');
    for (const f of readdirSync(new URL('../../docs/', import.meta.url)).filter((x) => x.endsWith('.html'))) {
      await goto(`docs/${f}`);
      assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'), f);
    }
    noProblems();
  } finally { await chrome.send('Emulation.clearDeviceMetricsOverride'); }
});
