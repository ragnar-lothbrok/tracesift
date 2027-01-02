// Takes the pictures used in the docs from the real page with its sample data:
// node tools/screenshots.mjs (Node 22 or later, and Chrome)
import { mkdirSync, writeFileSync } from 'node:fs';
import { serve } from './serve.mjs';
import { openChrome, whyNoChrome, sleep } from './chrome.mjs';

const problem = whyNoChrome();
if (problem) { console.error(problem); process.exit(1); }
mkdirSync(new URL('../docs/screenshots/', import.meta.url), { recursive: true });
const server = await serve(0), chrome = await openChrome();
const shoot = async (name) => {
  await sleep(600);
  const { data } = await chrome.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(new URL(`../docs/${name}`, import.meta.url), Buffer.from(data, 'base64'));
};
try {
  const open = async (width, height, scheme, scale = 1) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: width < 760 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `http://localhost:${server.address().port}/` });
    while (!(await chrome.evaluate(`/^56 of/.test(document.getElementById('status')?.textContent)`))) await sleep(50);
  };
  await open(1200, 630, 'light');
  await shoot('preview.png'); // the picture shown when a link is shared
  await open(1440, 900, 'light');
  await shoot('screenshots/desktop-light.png');
  await open(1440, 900, 'dark');
  await shoot('screenshots/desktop-dark.png');
  await open(390, 844, 'light', 2);
  await shoot('screenshots/phone.png');
  await open(1280, 800, 'light', 1.5);
  await chrome.evaluate(`document.body.dataset.mode = 'file'; for (const id of ['welcome', 'about']) document.getElementById(id).hidden = true;
    document.getElementById('field').value = 'service'; document.getElementById('addcolumn').click(); 0`);
  await shoot('screenshot.png');
  await chrome.evaluate(`document.getElementById('field').value = 'service'; document.getElementById('topvalues').click()`);
  await shoot('top-values.png');
  await chrome.evaluate(`document.getElementById('closepanel').click(); document.getElementById('tab-traces').click()`);
  await sleep(600);
  await chrome.evaluate(`document.querySelector('#traces td button').click()`);
  await shoot('trace.png');
} finally {
  await chrome.close();
  server.close();
  server.closeAllConnections();
}
