// Opens real files in a real browser and reports time and memory.
//   node tools/bench.mjs file.jsonl [more files]
// Starts its own Chrome with an empty profile. Set CHROME to use another path.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from './serve.mjs';

const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = await serve(0);
const url = `http://localhost:${server.address().port}/`;

async function run(file) {
  const profile = mkdtempSync(join(tmpdir(), 'tracesift-bench-'));
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1360,850', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((r) => chrome.on('exit', r));
  try {
    const port = await new Promise((ok) => {
      let text = '';
      chrome.stderr.on('data', (d) => { text += d; const m = /ws:\/\/[^:]+:(\d+)\//.exec(text); if (m) ok(m[1]); });
    });
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let id = 0;
    const waiting = new Map(), problems = [];
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { waiting.get(m.id)(m); waiting.delete(m.id); }
      else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.text);
    };
    const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result))); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    // The renderer is the browser child process that runs the page and its worker.
    const rss = () => {
      const all = execFileSync('ps', ['-axo', 'pid=,rss=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
      return Math.max(0, ...all.filter((l) => l.includes(profile) && l.includes('--type=renderer')).map((l) => Number(l.trim().split(/\s+/)[1]) * 1024));
    };
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url });
    await sleep(800);
    const before = rss();
    let peak = before;
    const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 250);

    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' });
    await evaluate(`window.idle = (since) => new Promise((ok) => {
      const s = document.getElementById('status'), look = () => {
        const app = !document.getElementById('app').hidden, alert = document.getElementById('notice');
        if ((app || !alert.hidden) && document.getElementById('stop').hidden && window.changed > since) ok(performance.now() - since); else setTimeout(look, 5);
      };
      look();
    });
    new MutationObserver(() => { if (document.getElementById('stop').hidden && document.getElementById('loading').hidden) window.changed = performance.now(); }).observe(document.getElementById('status'), { childList: true });
    window.t0 = performance.now(); 0`);
    await send('DOM.setFileInputFiles', { nodeId, files: [resolve(file)] });
    const load = await evaluate('idle(t0)');
    await sleep(500);
    const loadPeak = peak;
    const says = await evaluate(`document.getElementById('fileinfo').textContent + ' | ' + document.getElementById('fileinfo').title + ' | ' + document.getElementById('notice').textContent`);
    const latency = await evaluate(`document.getElementById('latinfo').textContent`);
    const afterLoad = rss();
    const search = async (q) => evaluate(`(() => { const q = document.getElementById('q'); q.value = ${JSON.stringify(q)}; const t = performance.now(); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); return idle(t); })()`);
    const text = await search('upstream timeout'), textStatus = await evaluate(`document.getElementById('status').textContent`);
    const field = await search('status>=500'), fieldStatus = await evaluate(`document.getElementById('status').textContent`);
    const clear = await search('');
    const level = await evaluate(`(() => { const t = performance.now(); document.querySelector('[data-level="3"]').click(); return idle(t); })()`);
    await search('');
    await evaluate(`(() => { const t = performance.now(); document.querySelector('[data-level="3"]').click(); return idle(t); })()`);
    const jump = await evaluate(`(async () => { const s = document.getElementById('scroller'), t = performance.now(); s.scrollTop = s.scrollHeight / 2; for (;;) { await new Promise((r) => setTimeout(r, 4)); const row = document.querySelector('#window .row'); if (Number(row.dataset.i) > 100 && row.children.length) return performance.now() - t; } })()`);
    await search('status>=500');
    const exported = await evaluate(`(async () => { const t = performance.now(); const blob = await new Promise((ok) => { URL.createObjectURL = (b) => { ok(b); return '#'; }; document.getElementById('export').click(); }); const ms = performance.now() - t, lines = (await blob.text()).trimEnd().split('\\n'); return { ms, n: lines.length, ok: lines.every((l) => JSON.parse(l).status >= 500) }; })()`);
    // Open the file again and cancel part of the way through.
    const cancelled = await evaluate(`window.t0 = performance.now(); 0`) || await (async () => {
      await send('DOM.setFileInputFiles', { nodeId, files: [resolve(file)] });
      await sleep(250);
      await evaluate(`window.t1 = performance.now(); document.getElementById('cancel').click()`);
      const ms = await evaluate('idle(t0).then(() => window.changed - t1)');
      return `${Math.round(ms)} ms, then: ${await evaluate(`document.getElementById('fileinfo').textContent + '. ' + document.getElementById('notice').textContent`)}`;
    })();
    clearInterval(timer);
    const s = (ms) => `${(ms / 1000).toFixed(2)} s`, mb = (b) => `${Math.round(b / 1e6)} MB`;
    console.log(`\n${file} (${statSync(file).size} bytes)`);
    console.table({
      'page says': says,
      latency,
      'open until charts are drawn': s(load),
      'renderer RSS: empty page / peak while loading / after': `${mb(before)} / ${mb(loadPeak)} / ${mb(afterLoad)}`,
      'renderer RSS: peak overall': mb(peak),
      [`text search (${textStatus})`]: s(text),
      [`field search (${fieldStatus})`]: s(field),
      'clear the search': s(clear),
      'hide one level': s(level),
      'jump to the middle': `${Math.round(jump)} ms`,
      'export status>=500': `${s(exported.ms)}, ${exported.n} lines, all match: ${exported.ok}`,
      'cancel while loading': cancelled,
      'uncaught page errors': problems.length ? problems.join('; ') : 'none',
    });
    ws.close();
  } finally {
    chrome.kill();
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

console.log(execFileSync(chromePath, ['--version'], { encoding: 'utf8' }).trim());
try { for (const f of process.argv.slice(2)) await run(f); } finally { server.close(); server.closeAllConnections(); }
