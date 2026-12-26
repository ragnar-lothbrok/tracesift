import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

test('the app has no code that could send data anywhere', () => {
  for (const f of readdirSync(new URL('../src/', import.meta.url))) {
    const text = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /fetch\(['"`]|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeer|importScripts|innerHTML/, f);
  }
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /default-src 'none'/);
});
