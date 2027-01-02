import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { heaps, positions } from '../src/stats.js';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const SITE = 'https://ragnar-lothbrok.github.io/tracesift/';
const pages = ['index.html', ...readdirSync(new URL('../docs/', import.meta.url)).filter((f) => f.endsWith('.html')).map((f) => `docs/${f}`)];

test('each selected line is counted in its part of the file', () => {
  assert.equal(positions({ count: 100 }, null), null);
  assert.deepEqual(positions({ count: 100 }, new Uint32Array([0, 9, 10, 99]), 10), [2, 1, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(positions({ count: 3 }, new Uint32Array([0, 2])), [1, 0, 1]);
  assert.deepEqual(positions({ count: 0 }, new Uint32Array(0)), []);
});

test('heaps lose no line, and one line is never left without a grain', () => {
  assert.deepEqual(heaps([1, 0, 2, 0], 4), { unit: 1, lines: [1, 0, 2, 0], grains: [1, 0, 2, 0] });
  const h = heaps([1, 0, 500, 500, 0, 3], 3);
  assert.deepEqual(h.lines, [1, 1000, 3]);
  assert.equal(h.grains[0], 1);
  assert.ok(Math.max(...h.grains) <= 8 && h.grains[1] * h.unit >= 1000);
  assert.deepEqual(heaps([], 10).grains, [0]);
});

// Contrast as WCAG 2 defines it.
const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const vars = (css) => Object.fromEntries([...css.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));

test('text and marks stand out enough in both themes', () => {
  const [first, media, chosen] = read('theme.css').split(/@media \(prefers-color-scheme: dark\)|:root\[data-theme="dark"\]/).map(vars);
  assert.deepEqual(media, chosen, 'the system setting and the switch give the same dark theme');
  for (const [name, t] of [['light', first], ['dark', { ...first, ...chosen }]]) {
    const check = (a, b, least) => assert.ok(contrast(t[a], t[b]) >= least, `${name}: ${a} on ${b} is ${contrast(t[a], t[b]).toFixed(2)}`);
    for (const ground of ['bg', 'surface', 'hover']) for (const text of ['ink', 'quiet', 'accent']) check(text, ground, 4.5);
    for (const ground of ['river', 'river-deep']) for (const text of ['river-ink', 'river-quiet', 'gold']) check(text, ground, 4.5);
    check('on-gold', 'gold', 4.5);
    for (const ground of ['bg', 'surface']) for (const mark of ['water', 'garnet', 'copper', 'none']) check(mark, ground, 3);
  }
});

test('every public page describes itself to search engines and link previews', () => {
  const titles = new Set(), descriptions = new Set(), map = read('sitemap.xml');
  for (const page of pages) {
    const html = read(page), one = (re) => { const m = [...html.matchAll(re)]; assert.equal(m.length, 1, `${page}: ${re}`); return m[0][1]; };
    const title = one(/<title>(.*?)<\/title>/g), description = one(/<meta name="description" content="([^"]*)">/g);
    const plain = description.replaceAll('&gt;', '>');
    assert.ok(title.length < 60, `${page}: title is ${title.length} long`);
    assert.ok(plain.length >= 120 && plain.length <= 155, `${page}: description is ${plain.length} long`);
    titles.add(title); descriptions.add(description);
    const url = SITE + page.replace(/index\.html$/, '');
    assert.equal(one(/<link rel="canonical" href="([^"]*)">/g), url);
    assert.ok(map.includes(`<loc>${url}</loc>`), `${page} is not in the sitemap`);
    for (const [name, value] of [['property="og:title"', title], ['property="og:description"', description], ['property="og:url"', url], ['name="twitter:card"', 'summary_large_image'], ['name="twitter:title"', title], ['name="twitter:description"', description]]) assert.ok(html.includes(`<meta ${name} content="${value}">`), `${page}: ${name}`);
    assert.ok(html.includes(`<meta property="og:image" content="${SITE}docs/preview.png">`));
    assert.match(html, /<html lang="en">/);
    const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    assert.equal(levels.filter((l) => l === 1).length, 1, `${page}: one h1`);
    levels.forEach((l, i) => assert.ok(i === 0 || l <= levels[i - 1] + 1, `${page}: heading levels skip`));
    for (const [img] of html.matchAll(/<img\b[^>]*>/g)) assert.match(img, /\salt="/, page);
  }
  assert.equal(titles.size, pages.length);
  assert.equal(descriptions.size, pages.length);
  assert.equal(map.match(/<loc>/g).length, pages.length);
  assert.ok(read('robots.txt').includes(`Sitemap: ${SITE}sitemap.xml`));
  const png = readFileSync(new URL('../docs/preview.png', import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test('the structured data is valid, true and makes no claims about ratings', () => {
  const blocks = [...read('index.html').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(blocks.length, 1);
  const data = JSON.parse(blocks[0][1]);
  assert.equal(data['@type'], 'WebApplication');
  assert.equal(data.url, SITE);
  assert.doesNotMatch(blocks[0][1], /aggregateRating|ratingValue|"review/i);
});

test('every file the page needs is published', () => {
  const copied = /cp -r (.*) _site\//.exec(read('.github/workflows/ci.yml'))[1].split(' ');
  for (const f of copied) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
  for (const [, target] of read('index.html').matchAll(/\s(?:href|src)="([^":]*)"/g)) if (target !== './') assert.ok(copied.includes(target.split('/')[0]), target);
});
