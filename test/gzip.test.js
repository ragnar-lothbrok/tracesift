import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, constants } from 'node:zlib';
import { GzipSource, gunzip, gzipStarts, isGzip } from '../src/source.js';
import { random } from '../src/synthetic.js';

const collect = async (bytes, chunk) => {
  const out = [], done = [];
  for await (const p of gunzip(new Blob([bytes]), chunk)) { out.push(p.bytes.slice()); done.push(p.done); }
  return { bytes: Buffer.concat(out), done };
};
const starts = async (bytes, chunk) => { const out = []; for await (const at of gzipStarts(new Blob([bytes]), chunk)) out.push(at); return out; };
const text = (from, n) => Array.from({ length: n }, (_, i) => `{"n":${from + i},"msg":"line ${from + i} München"}\n`).join('');

test('an ordinary gzip file decompresses to the same bytes', async () => {
  const plain = Buffer.from(text(0, 5000)), packed = gzipSync(plain);
  assert.equal(await isGzip(new Blob([packed])), true);
  assert.equal(await isGzip(new Blob([plain])), false);
  const got = await collect(packed);
  assert.ok(got.bytes.equals(plain));
  assert.equal(got.done.at(-1), packed.length);
});

test('a gzip file made of several parts is read to the end', async () => {
  const parts = [text(0, 900), '', text(900, 1), text(901, 4000)];
  const packed = parts.map((p, i) => gzipSync(p, { level: [1, 6, 9, 6][i] }));
  const whole = Buffer.concat(packed);
  assert.deepEqual(await starts(whole), [packed[0].length, packed[0].length + packed[1].length, packed[0].length + packed[1].length + packed[2].length]);
  const got = await collect(whole);
  assert.equal(got.bytes.toString(), parts.join(''));
  assert.equal(got.done.at(-1), whole.length);
  assert.deepEqual(got.done, [...got.done].sort((a, b) => a - b), 'progress never goes back');
});

test('a part is found wherever the pieces that are scanned happen to end', async () => {
  const a = gzipSync(text(0, 3)), b = gzipSync(text(3, 3)), whole = Buffer.concat([a, b]);
  for (let chunk = 10; chunk <= a.length + 12; chunk++) assert.deepEqual(await starts(whole, chunk), [a.length], `pieces of ${chunk}`);
});

test('bytes that only look like a new part do not disturb the result', async () => {
  // Stored without compression, so the false headers appear in the file as they are.
  const fake = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
  const r = random(5), noise = (n) => Buffer.from(Array.from({ length: n }, () => Math.floor(r() * 256)));
  const plain = Buffer.concat([noise(70000), fake, noise(50000), fake, fake, noise(300)]);
  const first = gzipSync(plain, { level: constants.Z_NO_COMPRESSION }), second = gzipSync('the end\n');
  const whole = Buffer.concat([first, second]);
  assert.ok((await starts(whole)).length >= 4, 'the false headers are seen as candidates');
  assert.ok((await collect(whole)).bytes.equals(Buffer.concat([plain, Buffer.from('the end\n')])));
});

test('many small parts, as block-wise gzip tools write them', async () => {
  const parts = Array.from({ length: 300 }, (_, i) => text(i * 5, 5));
  assert.equal((await collect(Buffer.concat(parts.map((p) => gzipSync(p))))).bytes.toString(), parts.join(''));
});

test('a file that is cut short or damaged says so, and keeps the parts before it', async () => {
  const good = gzipSync(text(0, 50)), cut = gzipSync(text(50, 5000)).subarray(0, 300);
  const got = [];
  await assert.rejects(async () => { for await (const p of gunzip(new Blob([good, cut]))) got.push(p.bytes.slice()); }, /damaged or cut short/);
  assert.ok(Buffer.concat(got).toString().startsWith(text(0, 50)));
  const broken = Buffer.from(good);
  broken[broken.length - 6] ^= 0xff; // the checksum
  await assert.rejects(collect(broken), /damaged or cut short/);
});

test('a gzip source can be read by position afterwards, and walked again', async () => {
  const src = new GzipSource(new Blob([gzipSync(text(0, 200)), gzipSync(text(200, 200))]));
  const walk = async () => { const out = []; for await (const c of src.chunks()) out.push(c.bytes.slice()); return Buffer.concat(out).toString(); };
  assert.equal(await walk(), text(0, 400));
  const all = Buffer.from(text(0, 400));
  assert.equal(src.size, all.length);
  assert.ok(Buffer.from(await src.read(9000, 9500)).equals(all.subarray(9000, 9500))); // across the join
  assert.equal(await walk(), text(0, 400));
  src.close();
});
