import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LineSplitter, lineText } from '../src/lines.js';

const enc = new TextEncoder(), dec = new TextDecoder();
function split(bytes, size, max) {
  const out = [];
  const s = new LineSplitter((offset, length, b) => out.push([offset, length, b && dec.decode(b)]), max);
  for (let i = 0; i < bytes.length; i += size) s.push(bytes.subarray(i, i + size));
  s.end();
  return out;
}

test('every chunk size gives the same lines and offsets', () => {
  const bytes = enc.encode('{"a":1}\n{"b":"München 東京 🙂"}\r\n\n{"c":3}\r\nlast, no newline é');
  const whole = split(bytes, bytes.length);
  assert.deepEqual(whole.map((l) => l[2]), ['{"a":1}', '{"b":"München 東京 🙂"}', '', '{"c":3}', 'last, no newline é']);
  for (const [offset, length, text] of whole) assert.equal(dec.decode(bytes.subarray(offset, offset + length)), text);
  for (let size = 1; size < bytes.length; size++) assert.deepEqual(split(bytes, size), whole, `chunk size ${size}`);
});

test('CRLF split between \\r and \\n', () => {
  assert.deepEqual(split(enc.encode('ab\r\ncd\r\n'), 3), [[0, 2, 'ab'], [4, 2, 'cd']]);
});

test('a final newline does not add an empty line; empty input has no lines', () => {
  assert.equal(split(enc.encode('a\nb\n'), 2).length, 2);
  assert.deepEqual(split(new Uint8Array(0), 1), []);
});

test('a line over the limit is reported without its bytes, and the next is fine', () => {
  const bytes = enc.encode('x'.repeat(50) + '\r\nok\n' + 'y'.repeat(30));
  for (const size of [1, 7, 52, 100]) assert.deepEqual(split(bytes, size, 10), [[0, 50, null], [52, 2, 'ok'], [55, 30, null]], `chunk size ${size}`);
});

test('a line exactly at the limit is kept', () => {
  for (const size of [1, 4, 100]) assert.equal(split(enc.encode('0123456789\r\n'), size, 10)[0][2], '0123456789');
});

test('line text matches TextDecoder, short or long, ASCII or not', () => {
  for (const t of ['', 'plain', 'é', '東京 🙂', 'x'.repeat(2048), 'x'.repeat(5000) + 'é', '\u0000\u007f\u0080']) assert.equal(lineText(enc.encode(t)), t);
  const broken = Uint8Array.of(97, 0xff, 98);
  assert.equal(lineText(broken), dec.decode(broken));
});
