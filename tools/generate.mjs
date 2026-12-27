// Writes a made-up log file: node tools/generate.mjs 100MB out.jsonl
// Add "otlp" for a file of OTLP span batches: node tools/generate.mjs 10MB out.jsonl otlp
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { syntheticLines, syntheticOtlp } from '../src/synthetic.js';

const [size, path, kind] = process.argv.slice(2);
const m = /^(\d+(?:\.\d+)?)(KB|MB|GB)$/i.exec(size ?? '');
if (!m || !path || (kind && kind !== 'otlp')) {
  console.error('Usage: node tools/generate.mjs 100MB out.jsonl [otlp]');
  process.exit(1);
}
const target = Number(m[1]) * { KB: 1e3, MB: 1e6, GB: 1e9 }[m[2].toUpperCase()];
const out = createWriteStream(path);
let written = 0, lines = 0, batch = [], held = 0;
for (const line of kind === 'otlp' ? syntheticOtlp({ traces: Infinity }) : syntheticLines({ gapMs: 40 })) {
  batch.push(line);
  held += Buffer.byteLength(line) + 1;
  lines++;
  if (held > 1 << 20 || written + held >= target) {
    if (!out.write(batch.join('\n') + '\n')) await once(out, 'drain');
    written += held;
    batch = [];
    held = 0;
    if (written >= target) break;
  }
}
out.end();
await once(out, 'finish');
console.log(`${path}: ${written} bytes, ${lines} lines`);
