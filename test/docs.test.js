import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { tables, readBlock } from '../tools/docs-tables.mjs';
import { BYTES_PER_LINE, BYTES_PER_RECORD } from '../src/store.js';
import { pages as diagrams, svg, drawio } from '../tools/diagrams.mjs';
import { MAX_DISTINCT } from '../src/values.js';
import { MAX_COLUMNS } from '../src/view.js';
import { MAX_CELL } from '../src/rows.js';
import { DEFAULT_MAX_LINE } from '../src/lines.js';
import { compileQuery } from '../src/query.js';

const docs = new URL('../docs/', import.meta.url);
const read = (name) => readFileSync(new URL(name, docs), 'utf8');
const pages = readdirSync(docs).filter((f) => f.endsWith('.html'));

test('the field and level tables in the docs match the code', () => {
  const html = read('formats.html');
  for (const [name, text] of Object.entries(tables())) assert.equal(readBlock(html, name), text, `${name}: run node tools/docs-tables.mjs`);
});

test('numbers quoted in the docs match the code', () => {
  const html = read('how-it-works.html');
  assert.ok(html.includes(`${BYTES_PER_LINE} bytes`));
  assert.ok(html.includes(`${DEFAULT_MAX_LINE / 2 ** 20} MB`));
});

test('limits of the newer features are quoted correctly', () => {
  const how = read('how-it-works.html'), search = read('search.html'), readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(how.includes(`${BYTES_PER_RECORD} bytes`) && readme.includes(`${BYTES_PER_RECORD} bytes`));
  const distinct = MAX_DISTINCT.toLocaleString('en');
  for (const [name, text] of [['how-it-works', how], ['search', search], ['README', readme]]) {
    assert.ok(text.includes(`${distinct} different values`), `${name}: distinct value limit`);
    assert.match(text, new RegExp(`[Uu]p to ${MAX_COLUMNS} extra columns`), `${name}: column limit`);
  }
  assert.ok(search.includes(`at ${MAX_CELL} characters`));
  assert.ok(readme.includes('## Decisions made for the owner to confirm'));
  assert.ok(readme.includes('`==`') && search.includes('<code>==</code>'));
});

test('the page has the controls the docs name', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const label of ['Add column', 'Top values', 'Copy link to this view', 'Try the OTLP sample']) assert.ok(page.includes(`>${label}<`), label);
  assert.match(page, /<input type="file"[^>]*\bmultiple\b/);
});

test('the diagrams are up to date and only name files that exist', () => {
  assert.equal(read('tracesift.drawio'), drawio(), 'run npm run diagrams');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const p of diagrams) {
    assert.equal(read(p.file), svg(p), 'run npm run diagrams');
    assert.ok(readme.includes(`docs/${p.file}`) && read('how-it-works.html').includes(`src="${p.file}"`), p.file);
    for (const [path] of JSON.stringify(p.boxes).matchAll(/(src|tools)\/[\w.]+/g)) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path);
  }
});

test('the guide and the README only name controls the page has', () => {
  const source = ['index.html', 'src/main.js'].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const steps = readme.slice(readme.indexOf('## How to use it'), readme.indexOf('## Architecture and design'));
  const named = [...[...read('guide.html').matchAll(/<b>(.*?)<\/b>/g)].map((m) => m[1]), ...[...steps.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]).filter((t) => !t.endsWith('.'))];
  assert.ok(named.length > 25);
  for (const name of named) assert.ok(source.includes(name), name);
});

test('every search example in the docs does what the page says', () => {
  const line = JSON.stringify({ time: '2026-01-15T10:07:26.840Z', level: 'error', service: 'payment', msg: 'charge card failed: upstream timeout', status: 502, path: '/api/checkout', user: { id: 42 }, durationMs: 1140.5 });
  const rows = [...read('search.html').matchAll(/<tr data-matches="(yes|no)"><td><code>(.*?)<\/code>/g)];
  assert.ok(rows.length >= 10);
  const plain = (s) => s.replaceAll('&quot;', '"').replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&');
  for (const [, matches, query] of rows) assert.equal(compileQuery(plain(query))(line), matches === 'yes', plain(query));
  assert.ok(read('search.html').includes(line.replaceAll('"', '&quot;')), 'the sample line shown on the page is the one tested');
});

test('docs pages load nothing from outside and every local link exists', () => {
  assert.ok(pages.length >= 4);
  for (const page of pages) {
    const html = read(page);
    assert.doesNotMatch(html, /<script|<iframe|@import|url\(\s*['"]?http/i, page);
    for (const [, , target] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
      if (target.startsWith('https://')) {
        assert.match(target, /^https:\/\/(github\.com\/(ragnar-lothbrok\/tracesift|hancengiz\/jsonlviz|rukpet\/log2trace)|ragnar-lothbrok\.github\.io\/tracesift\/|app\.diagrams\.net\/)/, `${page}: ${target}`);
        assert.doesNotMatch(html.replace(/<link rel="canonical"[^>]*>/, ''), new RegExp(`<(link|img)[^>]*"${target}"`), `${page} loads ${target}`);
      } else if (target !== '../' && !target.startsWith('#')) {
        assert.ok(existsSync(new URL(target.split('#')[0], docs)), `${page}: ${target} is missing`);
      }
    }
  }
  for (const f of ['docs.css', '../theme.css', '../style.css']) assert.doesNotMatch(read(f), /@import|url\(/, f);
});

test('the README and the docs site give the same steps to run it locally', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const inReadme = /\n## Run it locally\n([\s\S]*?)\n## /.exec(readme)[1];
  const onSite = /<h2 id="run-it-locally">([\s\S]*?)<h2/.exec(read('index.html'))[1];
  const lines = (blocks) => blocks.flatMap((m) => m[1].split('\n')).map((l) => l.trim()).filter(Boolean);
  const fromReadme = lines([...inReadme.matchAll(/```bash\n([\s\S]*?)```/g)]);
  const fromSite = lines([...onSite.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)]);
  assert.deepEqual(fromSite, fromReadme);
  assert.deepEqual(fromReadme, ['node --version', 'git clone https://github.com/ragnar-lothbrok/tracesift', 'cd tracesift', 'npm start', 'npm start -- 4780', 'npm test']);
  // What the reader is told to expect must be the same in both.
  for (const said of ['tracesift is at http://localhost:4725/', '11,105 lines', 'fail 0', 'Ctrl+C', 'Node 20 or later']) {
    assert.ok(inReadme.includes(said), `README: ${said}`);
    assert.ok(onSite.includes(said), `docs: ${said}`);
  }
});
