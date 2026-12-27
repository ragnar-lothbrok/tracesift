// Keeps the tables in docs/formats.html in step with the code.
//   node tools/docs-tables.mjs    rewrites the tables
// The tests fail when the page and the code disagree.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NAMES, LEVEL_WORDS, LEVELS, ROLES } from '../src/fields.js';

const LABEL = { time: 'Time', level: 'Level', message: 'Message', trace: 'Trace id', span: 'Span id', parent: 'Parent span id', duration: 'Duration', end: 'End time', service: 'Service' };
const code = (list) => list.map((n) => `<code>${n}</code>`).join(' ');

export function tables() {
  const words = (level) => Object.keys(LEVEL_WORDS).filter((w) => LEVEL_WORDS[w] === level);
  return {
    fields: ['<table>', '<thead><tr><th>Role</th><th>Names tried, best first</th></tr></thead>', '<tbody>',
      ...ROLES.map((r) => `<tr><th>${LABEL[r]}</th><td>${code(NAMES[r])}</td></tr>`), '</tbody>', '</table>'].join('\n'),
    levels: ['<table>', '<thead><tr><th>Shown as</th><th>Words that mean it</th></tr></thead>', '<tbody>',
      ...LEVELS.slice(1).map((name, i) => `<tr><th>${name}</th><td>${code(words(i + 1))}</td></tr>`), '</tbody>', '</table>'].join('\n'),
  };
}

// The text between a block's two marker lines, which may be empty.
const block = (name) => new RegExp(`(<!-- generated:${name} -->\\n)(?:[\\s\\S]*?\\n)??(<!-- /generated -->)`);

export function readBlock(html, name) {
  const m = new RegExp(`<!-- generated:${name} -->\\n([\\s\\S]*?)\\n<!-- /generated -->`).exec(html);
  return m ? m[1] : null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = new URL('../docs/formats.html', import.meta.url);
  let html = readFileSync(path, 'utf8');
  for (const [name, text] of Object.entries(tables())) {
    if (!block(name).test(html)) throw new Error(`docs/formats.html has no block called ${name}`);
    html = html.replace(block(name), (_, a, b) => `${a}${text}\n${b}`);
  }
  writeFileSync(path, html);
  console.log('docs/formats.html updated');
}
