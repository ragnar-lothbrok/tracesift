// Draws docs/tracesift.drawio (open it in draw.io to edit by hand) and the SVG
// picture of each of its pages: node tools/diagrams.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const COLOURS = { page: ['#dbe9ec', '#2b7187'], worker: ['#e3e9e8', '#43545c'], store: ['#f8e9c0', '#a87400'], outside: ['#ffffff', '#748287'] };
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// Boxes are [kind, x, y, w, h, title, ...lines], groups [x, y, w, h, title],
// arrows [points, both ways], labels [x, y, lines]: x, y is the middle.
const architecture = {
  name: 'Architecture', file: 'architecture.svg', w: 1520, h: 720,
  alt: 'Parts of tracesift. A static host sends the page files once. Inside the browser the page talks to a background worker, which reads log files from disk, keeps an index in memory and a temporary copy of gzipped text. Nothing is sent back to the host.',
  groups: [[20, 50, 280, 640, 'Outside the browser'], [440, 50, 1060, 640, 'Your browser: log data never leaves it'], [470, 95, 330, 455, 'Page'], [920, 95, 560, 575, 'Background worker: src/worker.js']],
  boxes: [
    ['outside', 50, 130, 220, 80, 'Static host', 'GitHub Pages, or', 'tools/serve.mjs'],
    ['outside', 50, 560, 220, 80, 'Your log files', '.jsonl, .ndjson, .gz'],
    ['page', 505, 130, 265, 80, 'Controls and filters', 'index.html, src/main.js'],
    ['page', 505, 250, 265, 90, 'River, charts, table, panels', 'src/river.js, src/charts.js', 'src/virtual.js'],
    ['page', 505, 365, 265, 70, 'View link, after the #', 'src/view.js'],
    ['store', 505, 465, 265, 60, 'Theme choice', 'localStorage'],
    ['worker', 950, 130, 240, 90, 'Search and statistics', 'src/query.js, src/stats.js', 'src/trace.js'],
    ['store', 950, 320, 240, 80, 'Index, in memory', '34 bytes a row, no text', 'src/store.js'],
    ['worker', 950, 550, 240, 100, 'Read, split, understand', 'src/source.js, src/records.js', 'src/fields.js, src/otlp.js'],
    ['worker', 1250, 130, 205, 90, 'Rows, values, export', 'src/rows.js', 'src/values.js'],
    ['store', 1250, 560, 205, 80, 'Gzip: temporary copy', 'private browser storage', '(OPFS)'],
  ],
  arrows: [
    [[[270, 170], [505, 170]]], [[[270, 600], [950, 600]]], [[[470, 480], [160, 480], [160, 560]]],
    [[[770, 155], [950, 155]]], [[[950, 190], [770, 190]]], [[[637, 210], [637, 250]]],
    [[[505, 190], [487, 190], [487, 400], [505, 400]]], [[[487, 400], [487, 495], [505, 495]]],
    [[[1070, 320], [1070, 220]], true], [[[1070, 550], [1070, 400]]],
    [[[1190, 600], [1250, 600]], true], [[[1190, 570], [1220, 570], [1220, 175], [1250, 175]]], [[[1220, 175], [1190, 175]]],
  ],
  labels: [[370, 158, ['page files, once']], [610, 588, ['bytes, read when needed']], [370, 468, ['saved export']], [860, 143, ['questions']], [860, 206, ['answers']], [1110, 272, ['filter']], [1012, 480, ['numbers', 'for each row']], [1330, 380, ['text of the lines', 'asked for, read', 'again by position']], [160, 300, ['No arrow returns', 'to the host: the page', 'may not connect', 'to anything.']]],
};
const line = {
  name: 'One line of a file', file: 'one-line.svg', w: 1340, h: 430,
  alt: 'What happens to one line of a file. First pass: bytes are read, split into lines, parsed once, and a few numbers are kept in the index while the text is dropped. Later: filters use the index, and the text is read again only for search, rows on screen and export.',
  groups: [[20, 50, 1300, 160, 'Once, when the file is opened'], [20, 240, 1300, 165, 'Every time you filter, search, scroll or export']],
  boxes: [
    ['outside', 45, 95, 220, 85, 'Bytes', '4 MB at a time;', 'gzip is unpacked first'],
    ['worker', 305, 95, 220, 85, 'Split into records', 'by byte, so no letter', 'is cut in half'],
    ['worker', 565, 95, 220, 85, 'Parse once', 'an OTLP batch gives', 'one row per record'],
    ['worker', 825, 95, 220, 85, 'Take out values', 'time, level, duration,', 'trace id'],
    ['store', 1085, 95, 210, 85, 'Index entry', 'numbers stay,', 'the text is dropped'],
    ['store', 1085, 290, 210, 85, 'Filter by index', 'levels, time, duration,', 'trace: no file reading'],
    ['worker', 825, 290, 220, 85, 'Read text again', 'by position, only for', 'the rows that are left'],
    ['worker', 565, 290, 220, 85, 'Search text', 'words and field tests,', 'if you typed any'],
    ['page', 45, 290, 480, 85, 'Result', 'charts and exact percentiles, rows on screen,', 'top values, or an exported file'],
  ],
  arrows: [[[[265, 137], [305, 137]]], [[[525, 137], [565, 137]]], [[[785, 137], [825, 137]]], [[[1045, 137], [1085, 137]]], [[[1190, 180], [1190, 290]]], [[[1085, 332], [1045, 332]]], [[[825, 332], [785, 332]]], [[[565, 332], [525, 332]]]],
  labels: [],
};
export const pages = [architecture, line];

export function svg(p) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${p.w} ${p.h}" width="${p.w}" height="${p.h}" role="img" font-family="Helvetica, Arial, sans-serif" fill="#1f2937">`, `<title>${esc(p.alt)}</title>`,
    '<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#374151"/></marker></defs>', `<rect width="${p.w}" height="${p.h}" fill="#ffffff"/>`, `<text x="20" y="32" font-size="20" font-weight="bold">${esc(`tracesift: ${p.name.toLowerCase()}`)}</text>`];
  for (const [x, y, w, h, title] of p.groups) out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="none" stroke="#9ca3af" stroke-dasharray="6 4"/>`, `<text x="${x + 14}" y="${y + 23}" font-size="15" font-weight="bold" fill="#4b5563">${esc(title)}</text>`);
  for (const [points, both] of p.arrows) out.push(`<polyline points="${points.map((q) => q.join(',')).join(' ')}" fill="none" stroke="#374151" stroke-width="1.6" marker-end="url(#a)"${both ? ' marker-start="url(#a)"' : ''}/>`);
  for (const [kind, x, y, w, h, title, ...lines] of p.boxes) {
    const top = y + h / 2 - (lines.length * 18) / 2;
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${COLOURS[kind][0]}" stroke="${COLOURS[kind][1]}" stroke-width="1.5"/>`, `<text x="${x + w / 2}" y="${top + 5}" font-size="16" font-weight="bold" text-anchor="middle">${esc(title)}</text>`);
    lines.forEach((t, i) => out.push(`<text x="${x + w / 2}" y="${top + 23 + i * 18}" font-size="14" text-anchor="middle">${esc(t)}</text>`));
  }
  for (const [x, y, lines] of p.labels) lines.forEach((t, i) => out.push(`<text x="${x}" y="${y + 5 + (i - (lines.length - 1) / 2) * 18}" font-size="14" text-anchor="middle" fill="#374151">${esc(t)}</text>`));
  return `${[...out, '</svg>'].join('\n')}\n`;
}

export function drawio() {
  const page = (p, k) => {
    let id = 2;
    const cell = (value, style, x, y, w, h) => `<mxCell id="p${k}-${id++}" value="${esc(value)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
    const font = 'html=1;whiteSpace=wrap;fontColor=#1f2937;';
    const cells = [cell(`tracesift: ${p.name.toLowerCase()}`, `text;${font}align=left;verticalAlign=middle;fontSize=20;fontStyle=1;`, 20, 10, 500, 32),
      ...p.groups.map(([x, y, w, h, title]) => cell(title, 'rounded=1;arcSize=2;html=1;whiteSpace=wrap;fillColor=none;strokeColor=#9ca3af;dashed=1;verticalAlign=top;align=left;spacingLeft=10;spacingTop=4;fontStyle=1;fontSize=15;fontColor=#4b5563;', x, y, w, h)),
      ...p.arrows.map(([points, both]) => {
        const at = ([x, y], as) => `<mxPoint x="${x}" y="${y}"${as ? ` as="${as}"` : ''}/>`;
        const middle = points.slice(1, -1);
        return `<mxCell id="p${k}-${id++}" style="endArrow=block;endFill=1;${both ? 'startArrow=block;startFill=1;' : ''}html=1;rounded=0;strokeColor=#374151;strokeWidth=1.6;" edge="1" parent="1"><mxGeometry relative="1" as="geometry">${at(points[0], 'sourcePoint')}${at(points.at(-1), 'targetPoint')}${middle.length ? `<Array as="points">${middle.map((q) => at(q)).join('')}</Array>` : ''}</mxGeometry></mxCell>`;
      }),
      ...p.boxes.map(([kind, x, y, w, h, title, ...lines]) => cell([`<b style="font-size:16px">${esc(title)}</b>`, ...lines.map(esc)].join('<br>'), `rounded=1;${font}fontSize=14;fillColor=${COLOURS[kind][0]};strokeColor=${COLOURS[kind][1]};`, x, y, w, h)),
      ...p.labels.map(([x, y, lines]) => cell(lines.map(esc).join('<br>'), `text;${font}align=center;verticalAlign=middle;fontSize=14;`, x - 90, y - lines.length * 9 - 2, 180, lines.length * 18 + 4))];
    return `<diagram id="page${k}" name="${esc(p.name)}"><mxGraphModel grid="1" gridSize="10" page="1" pageWidth="${p.w}" pageHeight="${p.h}" background="#ffffff"><root><mxCell id="0"/><mxCell id="1" parent="0"/>\n${cells.join('\n')}\n</root></mxGraphModel></diagram>`;
  };
  return `<mxfile host="app.diagrams.net">\n${pages.map(page).join('\n')}\n</mxfile>\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const docs = new URL('../docs/', import.meta.url);
  writeFileSync(new URL('tracesift.drawio', docs), drawio());
  for (const p of pages) writeFileSync(new URL(p.file, docs), svg(p));
}
