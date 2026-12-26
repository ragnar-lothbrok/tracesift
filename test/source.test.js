import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSource, readLines } from '../src/source.js';
import { LineSplitter } from '../src/lines.js';
import { Store } from '../src/store.js';
import { detectMapping } from '../src/fields.js';
import { syntheticLines } from '../src/synthetic.js';

const lines = [...syntheticLines({ requests: 9000, badEvery: 50 })]; // over 10 MB, so more than one read
const source = new FileSource(new Blob([lines.join('\n')]));
const store = new Store(detectMapping([JSON.parse(lines[0])]).mapping);
const splitter = new LineSplitter((o, l, b) => store.add(o, l, b));
for await (const { bytes } of source.chunks()) splitter.push(bytes);
splitter.end();
const dec = new TextDecoder();

test('every line can be read back exactly from its index entry', async () => {
  assert.ok(source.size > 8 * 1024 * 1024);
  const back = [];
  await readLines(source, store, null, (_, b) => { back.push(dec.decode(b)); });
  assert.deepEqual(back, lines);
});

test('scattered lines, a slice of a selection, and lines kept for export', async () => {
  const sel = Uint32Array.from({ length: Math.floor(lines.length / 977) }, (_, i) => i * 977);
  const kept = [];
  await readLines(source, store, sel, (n, b) => { kept.push([n, b]); }, { from: 2, to: 9, keep: true });
  assert.deepEqual(kept.map(([n, b]) => [n, dec.decode(b)]), [...sel.slice(2, 9)].map((n) => [n, lines[n]]));
});

test('a read can be stopped', async () => {
  let seen = 0;
  assert.equal(await readLines(source, store, null, () => { seen++; }, { stop: () => seen > 0 }), false);
  assert.ok(seen > 0 && seen < lines.length);
});
