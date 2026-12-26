import { ROLES, LEVELS, guessUnit, guessTimeIs } from './fields.js';
import { count, bytes, duration, dateTime } from './format.js';
import { errorChart, latencyChart, table, el, showTip, hideTip } from './charts.js';
import { VirtualList } from './virtual.js';
import { syntheticLines } from './synthetic.js';

const $ = (id) => document.getElementById(id);

// ---- talking to the worker ----------------------------------------------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const waiting = new Map();
let nextId = 1;
worker.onmessage = ({ data }) => {
  const w = waiting.get(data.id);
  if (!w) return;
  if (data.progress) return w.onProgress?.(data.progress);
  waiting.delete(data.id);
  if (data.error) w.reject(new Error(data.error));
  else w.resolve(data.result);
};
worker.onerror = (e) => notice(`The background worker failed: ${e.message || 'this browser may be too old'}`);
function ask(type, args = {}, onProgress) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, type, ...args });
  });
}

// ---- state ---------------------------------------------------------------

let info = null, fileName = '', result = null, tab = 'lines', traceOrder = 'errors', loadRun = 0, filterRun = 0;
let filters = noFilters();
function noFilters() {
  return { levels: LEVELS.map(() => true), badOnly: false, time: null, duration: null, trace: '' };
}

function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}
const fail = (e) => notice(/NotReadable|could not be read/i.test(e.name + e.message) ? 'The file can no longer be read. It may have been moved or changed; open it again.' : e.message);

// ---- opening and indexing -----------------------------------------------

async function open(file) {
  fileName = file.name;
  document.title = `${file.name} - tracesift`;
  filters = noFilters();
  $('q').value = '';
  $('mapping').open = false;
  await load(`Reading ${file.name}`, (p) => ask('open', { file }, p));
}

async function load(label, start) {
  const run = ++loadRun;
  filterRun++;
  notice('');
  closePanel();
  $('welcome').hidden = true;
  $('app').hidden = true;
  $('loading').hidden = false;
  $('loadtext').textContent = label;
  $('loadbar').value = 0;
  const began = performance.now();
  try {
    const got = await start(({ done, total, lines }) => {
      if (run !== loadRun) return;
      $('loadbar').value = done / total;
      $('loadtext').textContent = `${label}: ${bytes(done)} of ${bytes(total)}, ${count(lines)} lines`;
    });
    if (run !== loadRun || !got) return;
    info = got;
    info.wall = performance.now() - began;
    $('loading').hidden = true;
    $('app').hidden = false;
    showInfo();
    await applyFilters();
  } catch (e) {
    if (run !== loadRun) return;
    $('loading').hidden = true;
    $('welcome').hidden = false;
    fail(e);
  }
}

function showInfo() {
  $('fileinfo').textContent = `${fileName}, ${bytes(info.bytes)}, ${count(info.lines)} lines in ${(info.wall / 1000).toFixed(info.wall < 9950 ? 1 : 0)} s`;
  $('fileinfo').title = `Index: ${bytes(info.indexBytes)} plus ${count(info.traces)} trace ids`;
  const says = [];
  if (info.cancelled) says.push('Loading was cancelled. Only the lines read before that are shown.');
  else if (info.note) says.push(`Reading stopped early. ${info.note}`);
  if (info.lines === 0) says.push('No lines were found in this file.');
  else if (info.bad === info.lines) says.push('No line is a JSON object. This page needs one JSON object per line; a single JSON array or indented JSON will not work.');
  if (info.untracked) says.push(`${count(info.untracked)} lines have trace ids past the limit of 16.7 million and are not linked to a trace.`);
  notice(says.join(' '));

  $('levels').replaceChildren(...LEVELS.map((name, i) => [name, i]).filter(([, i]) => info.levels[i]).map(([name, i]) => el('button', {
    type: 'button', 'aria-pressed': 'true', 'data-level': i, title: 'Click to hide or show. Double-click to show only this level.',
    onclick: () => { filters.levels[i] = !filters.levels[i]; applyFilters(); },
    ondblclick: () => { filters.levels = LEVELS.map((_, k) => k === i); applyFilters(); },
  }, el('span', { class: `dot l${i}` }), i ? name : 'no level', el('small', {}, count(info.levels[i])))));
  $('badbutton').hidden = info.bad === 0;
  $('badbutton').textContent = `${count(info.bad)} bad ${info.bad === 1 ? 'line' : 'lines'}`;
  showMapping();
}

const ROLE_LABEL = { time: 'Time', level: 'Level', message: 'Message', trace: 'Trace id', span: 'Span id', parent: 'Parent span id', duration: 'Duration', end: 'End time', service: 'Service' };

function showMapping() {
  const m = info.mapping;
  $('mapsummary').textContent = ROLES.filter((r) => m[r]).map((r) => `${ROLE_LABEL[r].toLowerCase()}: ${m[r]}${r === 'duration' ? ` (${m.unit}${m.unitCertain ? '' : ', assumed'})` : ''}`).join(', ') || 'none recognised';
  const pick = (name, label, options, value) => el('label', {}, label, el('select', { name }, ...options.map(([v, text]) => el('option', { value: v, selected: v === value }, text))));
  const paths = info.fields.slice(0, 500).map((f) => [f.path, f.path]);
  $('mapform').replaceChildren(
    ...ROLES.map((r) => pick(r, ROLE_LABEL[r], [['', 'not used'], ...paths, ...(m[r] && !paths.some(([p]) => p === m[r]) ? [[m[r], m[r]]] : [])], m[r])),
    pick('unit', 'Duration unit', [['ns', 'nanoseconds'], ['us', 'microseconds'], ['ms', 'milliseconds'], ['s', 'seconds']], m.unit),
    pick('timeIs', 'Time is when work', [['start', 'started'], ['end', 'finished']], m.timeIs),
    el('label', {}, 'Field not listed?', el('input', { id: 'extrafield', placeholder: 'type its name', autocomplete: 'off', spellcheck: 'false' })),
    el('button', { class: 'primary' }, 'Read again with these fields'));
}
// The lists hold the fields seen at the start of the file. A field that first
// appears later can be typed in, which adds it to every list.
function addField() {
  const input = $('extrafield'), path = input.value.trim();
  if (!path) return;
  for (const r of ROLES) {
    const list = $('mapform').elements[r];
    if (![...list.options].some((o) => o.value === path)) list.append(el('option', { value: path }, path));
  }
  input.value = '';
  input.placeholder = 'added, choose it above';
}
$('mapform').addEventListener('keydown', (e) => {
  if (e.target.id === 'extrafield' && e.key === 'Enter') { e.preventDefault(); addField(); }
});
$('mapform').addEventListener('change', (e) => {
  const f = $('mapform');
  if (e.target.id === 'extrafield') return addField();
  if (e.target.name === 'duration') f.elements.unit.value = guessUnit(e.target.value).unit;
  if (e.target.name === 'time' || e.target.name === 'end') f.elements.timeIs.value = guessTimeIs({ time: f.elements.time.value, end: f.elements.end.value });
});
$('mapform').addEventListener('submit', (e) => {
  e.preventDefault();
  const mapping = { ...Object.fromEntries(new FormData(e.target)), unitCertain: true };
  const old = filters;
  filters = { ...noFilters(), badOnly: old.badOnly };
  load(`Reading ${fileName} again`, (p) => ask('remap', { mapping }, p));
});
$('cancel').addEventListener('click', () => ask('cancelIndex'));

// ---- filters -------------------------------------------------------------

async function applyFilters() {
  const run = ++filterRun, text = $('q').value;
  for (const b of $('levels').children) b.setAttribute('aria-pressed', filters.levels[b.dataset.level]);
  $('badbutton').setAttribute('aria-pressed', filters.badOnly);
  showChips();
  $('stop').hidden = true;
  let slow = false;
  try {
    const got = await ask('query', { text, filters }, ({ done, total }) => {
      if (run !== filterRun) return;
      slow = true;
      $('stop').hidden = false;
      $('status').textContent = `Searching: ${Math.floor((done / total) * 100)}%`;
    });
    if (run !== filterRun) return;
    $('stop').hidden = true;
    if (!got) { $('status').textContent = 'Search stopped. The previous result is still shown.'; return; }
    result = got;
    showResult(slow);
  } catch (e) {
    if (run === filterRun) { $('stop').hidden = true; fail(e); }
  }
}

function chip(text, clear) {
  return el('button', { type: 'button', 'aria-label': `Remove filter: ${text}`, onclick: () => { clear(); applyFilters(); } }, `${text} ✕`);
}
function showChips() {
  const c = [];
  if (filters.time) c.push(chip(`${dateTime(filters.time[0])} to ${dateTime(filters.time[1])}`, () => { filters.time = null; }));
  if (filters.duration) c.push(chip(`${duration(filters.duration[0])} to ${duration(filters.duration[1])}`, () => { filters.duration = null; }));
  if (filters.trace) c.push(chip(`trace ${filters.trace}`, () => { filters.trace = ''; }));
  $('chips').replaceChildren(...c);
}

function showResult(slow) {
  const { count: n, latency: l, errors: e } = result;
  $('status').textContent = `${n === info.lines ? `${count(n)} lines` : `${count(n)} of ${count(info.lines)} lines`}${info.blank ? `, ${count(info.blank)} blank skipped` : ''}${slow ? ` (${(result.ms / 1000).toFixed(1)} s)` : ''}`;
  $('export').disabled = n === 0;
  $('errinfo').textContent = e.buckets.length ? `${count(e.errors)} error or fatal, ${duration(e.step)} per bar, UTC${info.noTime ? `; ${count(info.noTime)} lines in the file have no readable time` : ''}` : '';
  $('latinfo').textContent = l.count ? `p50 ${duration(l.p50)}, p95 ${duration(l.p95)}, p99 ${duration(l.p99)}, max ${duration(l.max)}; exact, from ${count(l.count)} durations` : '';
  drawCharts();
  $('errtable').replaceChildren(table(['From (UTC)', 'Errors', 'All lines'], e.buckets.map((b) => [dateTime(b.from), count(b.errors), count(b.total)])));
  $('lattable').replaceChildren(table(['From', 'To', 'Lines'], l.bins.map((b) => [duration(b.from), duration(b.to), count(b.count)])));
  list.reset(n);
  if (tab === 'traces') showTraces();
}
function drawCharts() {
  if (!result || $('app').hidden) return;
  errorChart($('errchart'), result.errors, (from, to) => { filters.time = [from, to]; applyFilters(); });
  latencyChart($('latchart'), result.latency, (from, to, last) => { filters.duration = [from, to, last]; applyFilters(); });
}
let lastWidth = 0;
new ResizeObserver(() => {
  if ($('errchart').clientWidth !== lastWidth) { lastWidth = $('errchart').clientWidth; drawCharts(); }
}).observe($('errchart'));

let typing = 0;
$('q').addEventListener('input', () => {
  clearTimeout(typing);
  // Text search reads the file again, so a big file waits for Enter.
  if (info.bytes < 50e6) typing = setTimeout(applyFilters, 250);
  else $('status').textContent = 'Press Enter to search';
});
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(typing); applyFilters(); } });
$('badbutton').addEventListener('click', () => { filters = { ...noFilters(), badOnly: !filters.badOnly }; applyFilters(); });
$('stop').addEventListener('click', () => ask('cancelQuery'));

// ---- lines table ---------------------------------------------------------

const levelCell = (level, bad) => el('span', {}, el('span', { class: `dot ${bad ? 'bad' : `l${level}`}` }), bad ? 'bad' : level ? LEVELS[level] : '');
const list = new VirtualList($('scroller'), $('spacer'), $('window'), {
  rowHeight: 26,
  fetch: (from, to) => ask('rows', { from, to }),
  onError: fail,
  render: (r) => {
    const time = dateTime(r.time);
    return [el('span', { class: 'quiet' }, count(r.number)), el('span', { title: time }, matchMedia('(max-width: 760px)').matches ? time.slice(11) : time), levelCell(r.level, r.bad), el('span', { class: 'num' }, duration(r.duration)), el('span', { class: 'mono', title: r.trace }, r.trace), el('span', { class: 'mono' }, r.message)];
  },
  onOpen: (r) => showLine(r.n),
});

// ---- traces table --------------------------------------------------------

async function showTraces() {
  const box = $('traces');
  if (!info.mapping.trace) return box.replaceChildren(el('p', { class: 'empty' }, 'No trace id field was found. You can choose one under Fields.'));
  const run = filterRun, { total, rows } = await ask('traces', { by: traceOrder });
  if (run !== filterRun) return;
  const order = el('select', { 'aria-label': 'Order', onchange: (e) => { traceOrder = e.target.value; showTraces().catch(fail); } }, ...[['errors', 'most errors'], ['longest', 'longest duration'], ['lines', 'most lines']].map(([v, t]) => el('option', { value: v, selected: v === traceOrder }, t)));
  box.replaceChildren(
    el('p', {}, `${count(total)} traces in this selection. Showing ${count(rows.length)} with the `, order),
    table(['Trace id', 'Errors', 'Longest duration', 'Lines', 'First seen (UTC)'], rows.map((r) => [el('button', { type: 'button', onclick: () => showTrace(r.id) }, r.id), count(r.errors), duration(r.longest), count(r.lines), dateTime(r.first)])));
}
function setTab(name) {
  tab = name;
  for (const t of ['lines', 'traces']) {
    $(t).hidden = t !== name;
    $(`tab-${t}`).setAttribute('aria-selected', t === name);
  }
  if (name === 'traces') showTraces().catch(fail);
  else list.draw();
}
$('tab-lines').addEventListener('click', () => setTab('lines'));
$('tab-traces').addEventListener('click', () => setTab('traces'));

// ---- side panel ----------------------------------------------------------

function closePanel() { if ($('panel').open) $('panel').close(); hideTip(); }
function panel(title, ...body) {
  $('paneltitle').textContent = title;
  $('panelbody').replaceChildren(...body);
  if (!$('panel').open) $('panel').showModal();
  $('panel').scrollTop = 0;
}
$('closepanel').addEventListener('click', closePanel);
$('panel').addEventListener('click', (e) => { if (e.target === $('panel')) closePanel(); });

async function showLine(n, back) {
  try {
    const l = await ask('line', { n });
    let text = l.text;
    if (!l.bad && !l.cut) text = JSON.stringify(JSON.parse(l.text), null, 2);
    panel(`Line ${count(l.number)}`,
      el('div', { class: 'actions' },
        ...(back ? [el('button', { type: 'button', onclick: () => showTrace(back) }, 'Back to trace')] : l.trace ? [el('button', { type: 'button', class: 'primary', onclick: () => showTrace(l.trace) }, 'Show whole trace')] : []),
        el('button', { type: 'button', onclick: async (e) => { const b = e.target; try { await navigator.clipboard.writeText(l.text); b.textContent = 'Copied'; } catch { b.textContent = 'Copy was blocked'; } } }, 'Copy raw line')),
      ...(l.why ? [el('p', {}, l.why)] : l.cut ? [el('p', {}, `This line is ${bytes(l.length)}. Only the first 1 MB is shown, unformatted.`)] : []),
      el('pre', {}, text));
  } catch (e) { closePanel(); fail(e); }
}

async function showTrace(id) {
  try {
    const t = await ask('trace', { name: id });
    const total = t.end - t.start, timed = t.spans.length > 0;
    const pct = (x) => (total > 0 ? ((x - t.start) / total) * 100 : 0);
    const row = (s) => {
      const failed = s.level >= 5, a = pct(s.start), w = total > 0 ? ((s.end - s.start) / total) * 100 : 100;
      const barEl = el('i', { class: `${s.measured ? '' : 'guess'}${failed ? ' failed' : ''}` });
      barEl.style.left = `${Math.min(a, 99.5)}%`;
      barEl.style.width = `${w}%`;
      const text = el('em', {}, s.measured ? duration(s.end - s.start) : '');
      if (a + w < 75) text.style.left = `calc(${a + w}% + 6px)`;
      else if (a > 25) text.style.right = `calc(${100 - a}% + 6px)`;
      else { text.style.left = `calc(${a}% + 6px)`; text.className = 'inside'; }
      const name = el('span', { class: 'name' }, `${failed ? '⚠ ' : ''}${s.name || s.id} `, el('small', {}, s.service));
      name.style.paddingLeft = `${Math.min(s.depth, 12) * 14}px`;
      const r = el('div', { class: 'span', tabindex: '0', role: 'button', onclick: () => showLine(s.lines[s.lines.length - 1], id), onkeydown: (e) => { if (e.key === 'Enter') showLine(s.lines[s.lines.length - 1], id); } }, name, el('div', { class: 'lane' }, barEl, text));
      r.addEventListener('pointermove', (e) => showTip(e, [s.name || s.id, s.service, `starts at +${duration(s.start - t.start)}`, s.measured ? `takes ${duration(s.end - s.start)}` : 'no duration logged; spans its first to last line', `${count(s.lines.length)} ${s.lines.length === 1 ? 'line' : 'lines'}`, s.missingParent ? 'its parent span is not in this file' : ''].filter(Boolean)));
      r.addEventListener('pointerleave', hideTip);
      return r;
    };
    const body = [el('div', { class: 'actions' }, el('button', { type: 'button', onclick: () => { filters = { ...noFilters(), trace: id }; $('q').value = ''; closePanel(); setTab('lines'); applyFilters(); } }, 'Filter to this trace')),
      el('p', {}, `${count(t.total)} lines${timed ? `, ${count(t.spans.length)} spans over ${duration(total)}, starting ${dateTime(t.start)} UTC` : ''}.${t.total > t.events.length ? ` Only the first ${count(t.events.length)} lines are used here.` : ''}`)];
    if (timed) {
      const shown = t.spans.slice(0, 1000);
      body.push(el('div', { class: 'key' }, el('span', {}, el('i'), 'measured'), el('span', {}, el('i', { class: 'failed' }), 'has an error'), ...(shown.some((s) => !s.measured) ? [el('span', {}, el('i', { class: 'guess' }), 'no duration logged, first to last line')] : [])),
        el('div', { class: 'span scale' }, el('span', { class: 'name' }, 'Span'), el('div', { class: 'lane' }, el('span', {}, '0'), el('span', {}, duration(total / 2)), el('span', {}, duration(total)))), ...shown.map(row));
      if (t.spans.length > 1000) body.push(el('p', { class: 'quiet' }, `${count(t.spans.length - 1000)} more spans are not drawn.`));
    } else body.push(el('p', { class: 'quiet' }, 'These lines carry no span ids or durations with a time, so there is no waterfall.'));
    body.push(el('h3', {}, 'Lines in file order'), ...t.events.map((e) => el('button', { type: 'button', class: 'logline', onclick: () => showLine(e.n, id) }, el('time', {}, Number.isNaN(e.time) ? '' : `${e.time < t.start ? '-' : '+'}${duration(Math.abs(e.time - t.start)) || '0 ms'}`), levelCell(e.level), el('span', {}, `${e.service ? `${e.service}: ` : ''}${e.message}`))));
    hideTip();
    panel(`Trace ${id}`, ...body);
  } catch (e) { closePanel(); fail(e); }
}

// ---- export --------------------------------------------------------------

let exporting = false;
$('export').addEventListener('click', async () => {
  if (exporting) { ask('cancelExport'); return; }
  exporting = true;
  const button = $('export');
  button.textContent = 'Cancel export';
  try {
    const got = await ask('export', {}, ({ done, total }) => { button.textContent = `Cancel export (${Math.floor((done / total) * 100)}%)`; });
    if (got) {
      const a = el('a', { href: URL.createObjectURL(got.blob), download: `${fileName.replace(/(\.(jsonl|ndjson|json|log|txt))?(\.gz)?$/i, '')}-filtered.jsonl` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  } catch (e) { fail(e); }
  exporting = false;
  button.textContent = 'Export lines';
});

// ---- page controls -------------------------------------------------------

$('file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) open(f); });
$('choose').addEventListener('click', () => $('file').click());
$('sample').addEventListener('click', () => {
  const lines = [...syntheticLines({ seed: 7, requests: 2000 })];
  open(new File([lines.join('\n') + '\n'], 'sample.jsonl'));
});
let over = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { over++; $('drop').hidden = false; } });
addEventListener('dragleave', () => { if (--over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); over = 0; $('drop').hidden = true; if (e.dataTransfer.files[0]) open(e.dataTransfer.files[0]); });

const root = document.documentElement;
try { const saved = localStorage.getItem('tracesift-theme'); if (saved === 'light' || saved === 'dark') root.dataset.theme = saved; } catch { /* storage blocked */ }
$('theme').addEventListener('click', () => {
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('tracesift-theme', root.dataset.theme); } catch { /* storage blocked */ }
});
