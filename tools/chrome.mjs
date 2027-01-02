// Starts a real Chrome with an empty profile and drives it over its debugging
// port, without any library. Used by the benchmark and the browser tests.
// Needs Node 22 or later; set CHROME to use another browser path.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const USUAL = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
export const chromePath = process.env.CHROME ?? USUAL.find(existsSync) ?? USUAL[0];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A sentence saying what is missing, or an empty string when all is well.
export function whyNoChrome() {
  if (typeof WebSocket === 'undefined') return `This needs Node 22 or later; this is ${process.version}.`;
  if (!existsSync(chromePath)) return `Chrome was not found at ${chromePath}. Set CHROME=/path/to/chrome.`;
  return '';
}

// An organisation can install extensions in every Chrome profile, and those
// run code of their own in the page. The page's own scripts are all .js files
// served over http, so an error that touches none of them is not the page's.
const fromPage = (d) => [d.url, ...(d.stackTrace?.callFrames ?? []).map((f) => f.url)].some((u) => /^http.*\.js$/.test(u ?? ''));

export async function openChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'tracesift-chrome-'));
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1360,850', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
  const exited = new Promise((r) => chrome.on('exit', r));
  // Chrome's helper processes can outlive it on a busy machine, and would then
  // keep this script waiting, so the whole group is ended.
  const killAll = () => { try { if (process.platform === 'win32') chrome.kill(); else process.kill(-chrome.pid, 'SIGKILL'); } catch { /* all gone */ } };
  process.once('exit', killAll);
  const cleanUp = async () => {
    await Promise.race([exited, sleep(3000)]);
    killAll();
    await exited;
    chrome.stderr.destroy();
    process.off('exit', killAll);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    const port = await new Promise((ok, no) => {
      let text = '';
      chrome.stderr.on('data', (d) => { text += d; const m = /ws:\/\/[^:]+:(\d+)\//.exec(text); if (m) ok(m[1]); });
      exited.then(() => no(new Error(`Chrome stopped while starting. It said: ${text.slice(-500)}`)));
    });
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let id = 0;
    const waiting = new Map(), problems = [], requests = [];
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { waiting.get(m.id)(m); waiting.delete(m.id); }
      else if (m.method === 'Runtime.exceptionThrown' && fromPage(m.params.exceptionDetails)) problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !m.params.entry.url?.startsWith('chrome-extension:')) problems.push(m.params.entry.text);
      else if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    };
    const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const chooseFiles = async (selector, files) => {
      const { root } = await send('DOM.getDocument');
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
      await send('DOM.setFileInputFiles', { nodeId, files });
    };
    // Memory of the browser child process that runs the page and its worker.
    const rss = () => {
      const all = execFileSync('ps', ['-axo', 'pid=,rss=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
      return Math.max(0, ...all.filter((l) => l.includes(profile) && l.includes('--type=renderer')).map((l) => Number(l.trim().split(/\s+/)[1]) * 1024));
    };
    for (const domain of ['Runtime', 'Page', 'Log', 'Network']) await send(`${domain}.enable`);
    return { send, evaluate, chooseFiles, rss, problems, requests, close: async () => { send('Browser.close').catch(() => {}); await cleanUp(); ws.close(); } };
  } catch (e) {
    killAll();
    await cleanUp();
    throw e;
  }
}
