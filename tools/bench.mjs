// Opens real files in a real browser and reports time and memory.
//   node tools/bench.mjs file.jsonl [more files]
// Needs Node 22 or later. Starts its own Chrome with an empty profile; set
// CHROME to use another path.
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from './serve.mjs';
import { chromePath, whyNoChrome, openChrome, sleep } from './chrome.mjs';

const problem = process.argv.length < 3 ? 'Usage: node tools/bench.mjs file.jsonl [more files]' : whyNoChrome();
if (problem) {
  console.error(problem);
  process.exit(1);
}
const server = await serve(0);
const url = `http://localhost:${server.address().port}/`;

async function run(file) {
  const chrome = await openChrome();
  const { send, evaluate, rss, problems } = chrome;
  try {
    await send('Page.navigate', { url });
    while (!(await evaluate(`/lines/.test(document.getElementById('status').textContent)`))) await sleep(50); // the sample opens first
    await sleep(500);
    const before = rss();
    let peak = before;
    const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 250);

    await evaluate(`window.idle = (since) => new Promise((ok) => {
      const s = document.getElementById('status'), look = () => {
        const app = !document.getElementById('app').hidden, alert = document.getElementById('notice');
        if ((app || !alert.hidden) && document.getElementById('stop').hidden && window.changed > since) ok(performance.now() - since); else setTimeout(look, 5);
      };
      look();
    });
    new MutationObserver(() => { if (document.getElementById('stop').hidden && document.getElementById('loading').hidden) window.changed = performance.now(); }).observe(document.getElementById('status'), { childList: true });
    window.t0 = performance.now(); 0`);
    await chrome.chooseFiles('#file', [resolve(file)]);
    const load = await evaluate('idle(t0)');
    await sleep(500);
    const loadPeak = peak;
    const says = await evaluate(`document.getElementById('fileinfo').textContent + ' | ' + document.getElementById('fileinfo').title + ' | ' + document.getElementById('notice').textContent`);
    const latency = await evaluate(`document.getElementById('latinfo').textContent`);
    const afterLoad = rss();
    const search = async (q) => evaluate(`(() => { const q = document.getElementById('q'); q.value = ${JSON.stringify(q)}; const t = performance.now(); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); return idle(t); })()`);
    // Your own file may have no info lines, no status field or few lines.
    const toggleLevel = `(() => { const b = document.querySelector('[data-level="3"]') ?? document.querySelector('[data-level]'), t = performance.now(); if (!b) return null; b.click(); return idle(t); })()`;
    const text = await search('upstream timeout'), textStatus = await evaluate(`document.getElementById('status').textContent`);
    const field = await search('status>=500'), fieldStatus = await evaluate(`document.getElementById('status').textContent`);
    const clear = await search('');
    const level = await evaluate(toggleLevel);
    await search('');
    await evaluate(toggleLevel);
    const jump = await evaluate(`(async () => { const s = document.getElementById('scroller'), t = performance.now(); if (s.scrollHeight < 10 * s.clientHeight) return null; s.scrollTop = s.scrollHeight / 2; for (;;) { await new Promise((r) => setTimeout(r, 4)); const row = document.querySelector('#window .row'); if (Number(row.dataset.i) > 100 && row.children.length) return performance.now() - t; } })()`);
    await search('status>=500');
    const exported = await evaluate(`(async () => { if (document.getElementById('export').disabled) return null; const t = performance.now(); const blob = await new Promise((ok) => { URL.createObjectURL = (b) => { ok(b); return '#'; }; document.getElementById('export').click(); }); const ms = performance.now() - t, lines = (await blob.text()).trimEnd().split('\\n'); return { ms, n: lines.length, ok: lines.every((l) => JSON.parse(l).status >= 500) }; })()`);
    // Open the file again and cancel part of the way through.
    const cancelled = await evaluate(`window.t0 = performance.now(); 0`) || await (async () => {
      await chrome.chooseFiles('#file', [resolve(file)]);
      await sleep(250);
      await evaluate(`window.t1 = performance.now(); document.getElementById('cancel').click()`);
      const ms = await evaluate('idle(t0).then(() => window.changed - t1)');
      if (ms < 0) return 'skipped, loaded too quickly to cancel';
      return `${Math.round(ms)} ms, then: ${await evaluate(`document.getElementById('fileinfo').textContent + '. ' + document.getElementById('notice').textContent`)}`;
    })();
    clearInterval(timer);
    const s = (ms) => `${(ms / 1000).toFixed(2)} s`, mb = (b) => `${Math.round(b / 1e6)} MB`;
    console.log(`\n${file} (${statSync(file).size} bytes)`);
    console.table({
      'page says': says,
      latency,
      'open until charts are drawn': s(load),
      'renderer RSS: with the sample open / peak while loading / after': `${mb(before)} / ${mb(loadPeak)} / ${mb(afterLoad)}`,
      'renderer RSS: peak overall': mb(peak),
      [`text search (${textStatus})`]: s(text),
      [`field search (${fieldStatus})`]: s(field),
      'clear the search': s(clear),
      'hide one level': level === null ? 'skipped, no levels' : s(level),
      'jump to the middle': jump === null ? 'skipped, too few lines' : `${Math.round(jump)} ms`,
      'export status>=500': exported ? `${s(exported.ms)}, ${exported.n} lines, all match: ${exported.ok}` : 'skipped, no such lines',
      'cancel while loading': cancelled,
      'uncaught page errors': problems.length ? problems.join('; ') : 'none',
    });
  } finally {
    await chrome.close();
  }
}

console.log(execFileSync(chromePath, ['--version'], { encoding: 'utf8' }).trim());
try { for (const f of process.argv.slice(2)) await run(f); } finally { server.close(); server.closeAllConnections(); }
