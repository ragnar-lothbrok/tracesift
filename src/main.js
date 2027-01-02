import { ROLES, LEVELS, guessUnit, guessTimeIs } from './fields.js';
import { count, bytes, duration, dateTime, setLocal, zoneName, fromInput, toInput } from './format.js';
import { errorChart, latencyChart, table, el, showTip, hideTip } from './charts.js';
import { River } from './river.js';
import { VirtualList } from './virtual.js';
import { syntheticLines, syntheticOtlp } from './synthetic.js';
import { encodeView, decodeView, sameMapping, MAX_COLUMNS } from './view.js';
import { fieldTerm } from './values.js';
import { addTerm } from './query.js';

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
let columns = []; // extra fields shown in the table
let order = { by: 'line', desc: false }; // how the table is sorted
let applied = null; // the search whose result is shown, or null while one runs
let pendingView = null; // a view from a link, waiting for its file
function noFilters() {
  return { levels: LEVELS.map(() => true), badOnly: false, time: null, duration: null, trace: '' };
}

function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}
const fail = (e) => notice(/NotReadable|could not be read/i.test(e.name + e.message) ? 'The file can no longer be read. It may have been moved or changed; open it again.' : e.message);

// ---- opening and indexing -----------------------------------------------

// `sample` keeps the introduction on the page; `query` is searched for at once.
async function open(files, { sample = false, query = '', handle } = {}) {
  files = [...files];
  if (!files.length) return;
  fileName = files.length === 1 ? files[0].name : `${files.length} files`;
  mode(sample ? 'sample' : 'file');
  document.title = sample ? pageTitle : `${fileName} - tracesift`;
  filters = noFilters();
  columns = [];
  order = { by: 'line', desc: false };
  $('q').value = '';
  $('mapping').open = false;
  const view = pendingView;
  pendingView = null;
  $('viewnote').hidden = true;
  await load(`Reading ${fileName}`, (p) => ask('open', { files, handle }, p), view, query);
}
const pageTitle = document.title;
function mode(name) {
  document.body.dataset.mode = name;
  $('welcome').hidden = $('about').hidden = name === 'file';
}

async function load(label, start, view, query = '') {
  const run = ++loadRun;
  follow(false);
  applied = null;
  filterRun++;
  valuesRun = 0;
  notice('');
  closePanel();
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
    // A view that names other fields needs the file read once more with them.
    if (view && !info.cancelled && !sameMapping(view.mapping, info.mapping)) return load(label, (p) => ask('remap', { mapping: view.mapping }, p), view);
    if (query) $('q').value = query;
    if (view) {
      filters = view.filters;
      columns = view.columns;
      order = view.sort;
      $('q').value = view.query;
    }
    info.wall = performance.now() - began;
    $('loading').hidden = true;
    $('app').hidden = false;
    showInfo(view?.file);
    await applyFilters();
  } catch (e) {
    if (run !== loadRun) return;
    $('loading').hidden = true;
    mode('start');
    fail(e);
  }
}

function showFile() {
  $('fileinfo').textContent = `${fileName}, ${bytes(info.bytes)}, ${count(info.lines)} lines in ${(info.wall / 1000).toFixed(info.wall < 9950 ? 1 : 0)} s${info.batches ? `, from ${count(info.batches)} OTLP ${info.batches === 1 ? 'batch' : 'batches'}` : ''}`;
  $('fileinfo').title = `${info.names.length > 1 ? `Read in this order: ${info.names.join(', ')}. ` : ''}Index: ${bytes(info.indexBytes)} plus ${count(info.traces)} trace ids`;
  $('levels').replaceChildren(...LEVELS.map((name, i) => [name, i]).filter(([, i]) => info.levels[i]).map(([name, i]) => el('button', {
    type: 'button', 'aria-pressed': filters.levels[i], 'data-level': i, title: 'Click to hide or show. Double-click to show only this level.',
    onclick: () => { filters.levels[i] = !filters.levels[i]; applyFilters(); },
    ondblclick: () => { filters.levels = LEVELS.map((_, k) => k === i); applyFilters(); },
  }, el('span', { class: `dot l${i}` }), i ? name : 'no level', el('small', {}, count(info.levels[i])))));
  $('badbutton').hidden = info.bad === 0;
  $('badbutton').textContent = `${count(info.bad)} bad ${info.bad === 1 ? 'line' : 'lines'}`;
}

function showInfo(expected) {
  showFile();
  $('filepick').hidden = info.names.length < 2;
  $('filepick').replaceChildren(el('option', { value: '' }, 'all files'), ...info.names.slice(0, info.filesRead).map((n, i) => el('option', { value: i }, n)));
  $('follow').hidden = !info.follows;
  $('fieldlist').replaceChildren(...info.fields.slice(0, 500).map((f) => el('option', { value: f.path })));
  showHead();
  const says = [];
  if (info.cancelled) says.push('Loading was cancelled. Only the lines read before that are shown.');
  if (info.cancelled && info.names.length > 1) says.push(`${info.filesRead} of ${info.names.length} files were started.`);
  else if (info.note) says.push(`Reading stopped early. ${info.note}`);
  if (info.lines === 0) says.push('No lines were found in this file.');
  else if (info.bad === info.lines) says.push('No line is a JSON object. This page needs JSON objects: one on each line, or in one JSON array.');
  if (expected && !info.cancelled && (expected.bytes !== info.bytes || expected.lines !== info.lines)) says.push(`This may be another file: the link was made for one of ${bytes(expected.bytes)} with ${count(expected.lines)} lines.`);
  if (info.untracked) says.push(`${count(info.untracked)} lines have trace ids past the limit of 16.7 million and are not linked to a trace.`);
  notice(says.join(' '));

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
  applied = null;
  for (const b of $('levels').children) b.setAttribute('aria-pressed', filters.levels[b.dataset.level]);
  $('badbutton').setAttribute('aria-pressed', filters.badOnly);
  $('filepick').value = filters.file ?? '';
  showChips();
  $('stop').hidden = true;
  let slow = false;
  try {
    const got = await ask('query', { text, filters, by: order }, ({ done, total }) => {
      if (run !== filterRun) return;
      slow = true;
      $('stop').hidden = false;
      $('status').textContent = `Searching: ${Math.floor((done / total) * 100)}%`;
    });
    if (run !== filterRun) return;
    $('stop').hidden = true;
    if (!got) { $('status').textContent = 'Search stopped. The previous result is still shown.'; return; }
    result = got;
    applied = { text, filters: structuredClone(filters) };
    showResult(slow);
  } catch (e) {
    if (run !== filterRun) return;
    $('stop').hidden = true;
    if (/complete pattern/.test(e.message)) $('status').textContent = e.message; else fail(e);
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

function showResult(slow, grew = false) {
  const { count: n, latency: l, errors: e } = result;
  $('status').replaceChildren(el('b', {}, count(n)), `${n === info.lines ? ' lines' : ` of ${count(info.lines)} lines`}${info.blank ? `, ${count(info.blank)} blank skipped` : ''}${slow ? ` (${(result.ms / 1000).toFixed(1)} s)` : ''}`);
  river.show({ total: info.lines, kept: n, bins: result.positions, sorted: order.by !== 'line' });
  $('rivernote').textContent = river.note;
  $('lastline').textContent = `line ${count(info.lines)}`;
  $('nothing').hidden = n > 0 || info.lines === 0;
  $('export').disabled = $('exportcsv').disabled = n === 0;
  $('errinfo').textContent = e.buckets.length ? `${count(e.errors)} error or fatal, ${duration(e.step)} per bar, ${zoneName()} time${info.noTime ? `; ${count(info.noTime)} lines in the file have no readable time` : ''}` : '';
  $('latinfo').textContent = l.count ? `p50 ${duration(l.p50)}, p95 ${duration(l.p95)}, p99 ${duration(l.p99)}, max ${duration(l.max)}; exact, from ${count(l.count)} durations` : '';
  drawCharts();
  $('errtable').replaceChildren(table([`From (${zoneName()})`, 'Errors', 'All lines'], e.buckets.map((b) => [dateTime(b.from), count(b.errors), count(b.total)])));
  $('lattable').replaceChildren(table(['From', 'To', 'Lines'], l.bins.map((b) => [duration(b.from), duration(b.to), count(b.count)])));
  if (grew) list.grow(n); else list.reset(n);
  if (tab === 'traces') showTraces();
}
function drawCharts() {
  if (!result || $('app').hidden) return;
  errorChart($('errchart'), result.errors, (from, to) => { filters.time = [from, to]; applyFilters(); });
  river.draw();
  $('rivernote').textContent = river.note;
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
$('clearall').addEventListener('click', () => { filters = noFilters(); $('q').value = ''; applyFilters(); });
$('stop').addEventListener('click', () => ask('cancelQuery'));

// ---- lines table ---------------------------------------------------------

const river = new River($('river'), async (i) => {
  setTab('lines');
  if (order.by !== 'line') await setOrder({ by: 'line', desc: false }); // places in the file need its order
  list.jump(i);
});
const levelCell = (level, bad) => el('span', {}, el('span', { class: `dot ${bad ? 'bad' : `l${level}`}` }), bad ? 'bad' : level ? LEVELS[level] : '');
const list = new VirtualList($('scroller'), $('spacer'), $('window'), {
  rowHeight: 26,
  fetch: (from, to) => ask('rows', { from, to, columns }),
  onError: fail,
  render: (r) => {
    const time = dateTime(r.time);
    return [el('span', { class: 'quiet', title: info.names.length > 1 ? `${info.names[r.file]}, line ${count(r.number)}` : '' }, info.names.length > 1 ? `${r.file + 1}:${count(r.number)}` : count(r.number)), el('span', { title: time }, matchMedia('(max-width: 760px)').matches ? time.slice(11) : time), levelCell(r.level, r.bad), el('span', { class: 'num' }, duration(r.duration)), el('span', { class: 'mono', title: r.trace }, r.trace), ...r.extra.map((v) => el('span', { class: 'mono', title: v }, v)), el('span', { class: 'mono' }, r.message)];
  },
  onOpen: (r) => showLine(r.n),
  onView: (first, n) => river.view(first, n),
});

// ---- order of the table --------------------------------------------------

// A heading that sorts: first the useful way round, then the other.
function sorter(by, label, desc) {
  const on = order.by === by;
  return el('span', { class: `sort${by === 'duration' ? ' num' : ''}` }, el('button', {
    type: 'button', 'aria-pressed': on, title: by === 'line' ? 'Order of the file' : `Sort by ${by}`,
    onclick: () => setOrder({ by, desc: on && by !== 'line' ? !order.desc : desc }).catch(fail),
  }, `${label}${on && by !== 'line' ? (order.desc ? ' ↓' : ' ↑') : ''}`));
}
async function setOrder(next) {
  order = next;
  $('status').title = 'Sorting';
  await ask('sort', { by: order });
  $('status').title = '';
  showHead();
  river.show({ total: info.lines, kept: result.count, bins: result.positions, sorted: order.by !== 'line' });
  $('rivernote').textContent = river.note;
  list.reset(result.count);
}

// ---- following a file that grows -----------------------------------------

let following = 0;
function follow(on) {
  clearTimeout(following);
  following = on ? setTimeout(readOn, 1000) : 0;
  $('follow').setAttribute('aria-pressed', on);
  $('river').classList.toggle('flows', on);
}
$('follow').addEventListener('click', () => follow(!following));
async function readOn() {
  const mine = following;
  try {
    if (applied && !exporting && !valuesRun) {
      const got = await ask('append');
      if (following !== mine) return;
      if (got?.replaced) { follow(false); $('follow').hidden = true; return notice('The file became shorter, so it was probably replaced by a new one. Open it again to read the new one.'); }
      if (got) {
        info = { ...info, ...got };
        showFile();
        if (applied) {
          const run = ++filterRun, more = await ask('query', { ...applied, from: got.first, by: order });
          if (run === filterRun && more) { result = more; showResult(false, true); }
        } else applyFilters(); // a search began meanwhile: run it on all lines
      }
    }
  } catch (e) { follow(false); return fail(e); }
  if (following === mine) following = setTimeout(readOn, 1000);
}

// ---- extra columns -------------------------------------------------------

function showHead() {
  $('lines').style.setProperty('--extra', columns.map(() => 'minmax(48px, 1fr)').join(' '));
  $('head').replaceChildren(
    sorter('line', info.names.length > 1 ? 'File:line' : 'Line', false), sorter('time', `Time (${zoneName()})`, false), el('span', {}, 'Level'), sorter('duration', 'Duration', true), el('span', {}, 'Trace'),
    ...columns.map((path) => el('span', { class: 'col' },
      el('button', { type: 'button', title: `Top values of ${path}`, onclick: () => showValues(path) }, path),
      el('button', { type: 'button', 'aria-label': `Remove column ${path}`, title: 'Remove this column', onclick: () => setColumns(columns.filter((c) => c !== path)) }, '✕'))),
    el('span', {}, 'Message'));
}
function setColumns(next) {
  columns = next;
  showHead();
  list.reset(result.count);
}
const typedField = () => $('field').value.trim();
function addColumn() {
  const path = typedField();
  if (!path) return $('field').focus();
  if (columns.includes(path)) $('status').textContent = `${path} is already a column`;
  else if (columns.length >= MAX_COLUMNS) $('status').textContent = `No more than ${MAX_COLUMNS} extra columns fit`;
  else { setColumns([...columns, path]); $('field').value = ''; }
}
$('addcolumn').addEventListener('click', addColumn);
$('field').addEventListener('keydown', (e) => { if (e.key === 'Enter') addColumn(); });
$('topvalues').addEventListener('click', () => { const path = typedField(); if (path) showValues(path); else $('field').focus(); });

// ---- top values ----------------------------------------------------------

let valuesRun = 0;
function closeValues() {
  if (!valuesRun) return;
  valuesRun = 0;
  ask('cancelValues');
}
async function showValues(path) {
  const run = valuesRun = nextId; // any number that changes each time
  const progress = el('p', { 'aria-live': 'polite' }, 'Counting…');
  panel(`Top values of ${path}`, progress, el('div', { class: 'actions' }, el('button', { type: 'button', onclick: closePanel }, 'Stop')));
  try {
    const v = await ask('values', { path }, ({ done, total }) => { if (run === valuesRun) progress.textContent = `Counting: ${Math.floor((done / total) * 100)}%`; });
    if (run !== valuesRun) return;
    valuesRun = 0;
    if (!v) return;
    const name = fieldTerm(path), has = v.lines - v.missing - v.bad;
    const filter = (term, not) => {
      const q = $('q').value.trim();
      $('q').value = addTerm(q, `${not ? '-' : ''}${name}==${term}`);
      closePanel();
      setTab('lines');
      applyFilters();
    };
    const says = [`${count(v.lines)} lines in this selection. ${count(has)} have this field, with ${count(v.distinct)}${v.uncounted ? ' or more' : ''} different values.`];
    if (v.missing) says.push(`${count(v.missing)} lines do not have it.`);
    if (v.bad) says.push(`${count(v.bad)} bad lines were skipped.`);
    if (v.uncounted) says.push(`Only the first ${count(v.distinct)} different values were counted; ${count(v.uncounted)} lines had others.`);
    if (v.top.length < v.distinct) says.push(`The ${count(v.top.length)} most common are shown.`);
    if (!name && v.top.length) says.push('This field name cannot be typed in the search box, so the values cannot be clicked.');
    const rows = v.top.map((t) => {
      const bar = el('i');
      bar.style.width = `${(t.count / v.top[0].count) * 100}%`;
      const can = name && t.term;
      return el('tr', {},
        el('td', {}, t.value === '' ? el('em', {}, 'empty text') : t.value),
        el('td', { class: 'num' }, count(t.count)),
        el('td', { class: 'num' }, `${((t.count / v.lines) * 100).toFixed(t.count / v.lines < 0.1 ? 1 : 0)}%`),
        el('td', { class: 'share' }, bar),
        el('td', { class: 'num' }, ...(can ? [el('button', { type: 'button', 'aria-label': `Only lines where ${path} is ${t.value}`, onclick: () => filter(t.term, false) }, 'Only'), ' ', el('button', { type: 'button', 'aria-label': `Hide lines where ${path} is ${t.value}`, onclick: () => filter(t.term, true) }, 'Hide')] : [])));
    });
    panel(`Top values of ${path}`, el('p', {}, says.join(' ')),
      ...(v.top.length ? [el('table', { class: 'values' }, el('thead', {}, el('tr', {}, el('th', {}, 'Value'), el('th', { class: 'num' }, 'Lines'), el('th', { class: 'num' }, 'Share'), el('th', {}, ''), el('th', {}, ''))), el('tbody', {}, ...rows))] : [el('p', { class: 'quiet' }, 'No line in this selection has this field. Names are case-sensitive; nested fields are written with dots, such as http.status.')]));
  } catch (e) { if (run === valuesRun) { valuesRun = 0; closePanel(); fail(e); } }
}

// ---- link to this view ---------------------------------------------------

$('copyview').addEventListener('click', async () => {
  const b = $('copyview');
  const link = location.href.split('#')[0] + encodeView({ query: $('q').value, filters, columns, mapping: info.mapping, sort: order, file: { bytes: info.bytes, lines: info.lines } });
  try { await navigator.clipboard.writeText(link); b.textContent = 'Link copied'; } catch { b.textContent = 'Copy was blocked'; }
  setTimeout(() => { b.textContent = 'Copy link to this view'; }, 2000);
});
function readViewFromAddress() {
  if (!location.hash.startsWith('#view=')) return;
  let view;
  try { view = decodeView(location.hash); } catch (e) { notice(`${e.message} The link was ignored.`); return $('notice').textContent; }
  if (!info || $('app').hidden) {
    pendingView = view;
    $('viewnote').hidden = false;
    return;
  }
  // A file is already open: show it this way.
  if (sameMapping(view.mapping, info.mapping)) {
    filters = view.filters;
    $('q').value = view.query;
    order = view.sort;
    setColumns(view.columns);
    showInfo(view.file);
    applyFilters();
  } else load(`Reading ${fileName} again`, (p) => ask('remap', { mapping: view.mapping }, p), view);
}
addEventListener('hashchange', readViewFromAddress);

// ---- traces table --------------------------------------------------------

// A button that adds the next thousand items each time, or nothing when the
// first thousand were all.
function rest(items, draw, label) {
  let drawn = 1000;
  if (items.length <= drawn) return [];
  const says = () => `${label} (${count(items.length - drawn)} left)`;
  const more = el('button', { type: 'button', onclick: () => {
    more.before(...items.slice(drawn, drawn + 1000).map(draw));
    drawn += 1000;
    if (drawn < items.length) more.textContent = says(); else more.remove();
  } }, says());
  return [more];
}

async function showTraces() {
  const box = $('traces');
  if (!info.mapping.trace) return box.replaceChildren(el('p', { class: 'empty' }, 'No trace id field was found. You can choose one under Fields.'));
  const run = filterRun, { total, rows } = await ask('traces', { by: traceOrder });
  if (run !== filterRun) return;
  const order = el('select', { 'aria-label': 'Order', onchange: (e) => { traceOrder = e.target.value; showTraces().catch(fail); } }, ...[['errors', 'most errors'], ['longest', 'longest duration'], ['lines', 'most lines']].map(([v, t]) => el('option', { value: v, selected: v === traceOrder }, t)));
  box.replaceChildren(
    el('p', {}, `${count(total)} traces in this selection. Showing ${count(rows.length)} with the `, order),
    table(['Trace id', 'Errors', 'Longest duration', 'Lines', `First seen (${zoneName()})`], rows.map((r) => [el('button', { type: 'button', onclick: () => showTrace(r.id) }, r.id), count(r.errors), duration(r.longest), count(r.lines), dateTime(r.first)])));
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

function closePanel() { closeValues(); if ($('panel').open) $('panel').close(); hideTip(); }
$('panel').addEventListener('close', closeValues); // the Escape key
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
    panel(`${l.files > 1 ? `${l.file}, line` : 'Line'} ${count(l.number)}${l.batch ? `, record ${count(l.batch.record)} of ${count(l.batch.of)}` : ''}`,
      el('div', { class: 'actions' },
        ...(back ? [el('button', { type: 'button', onclick: () => showTrace(back) }, 'Back to trace')] : l.trace ? [el('button', { type: 'button', class: 'primary', onclick: () => showTrace(l.trace) }, 'Show whole trace')] : []),
        el('button', { type: 'button', onclick: async (e) => { const b = e.target; try { await navigator.clipboard.writeText(l.text); b.textContent = 'Copied'; } catch { b.textContent = 'Copy was blocked'; } } }, l.batch ? 'Copy this record' : 'Copy raw line')),
      ...(l.batch ? [el('p', { class: 'quiet' }, 'This line of the file holds an OTLP batch. One record of it is shown, unpacked into plain fields.')] : []),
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
      el('p', {}, `${count(t.total)} lines${timed ? `, ${count(t.spans.length)} spans over ${duration(total)}, starting ${dateTime(t.start)} ${zoneName()} time` : ''}.${t.total > t.events.length ? ` Only the first ${count(t.events.length)} lines are used here.` : ''}`)];
    if (timed) {
      const shown = t.spans.slice(0, 1000);
      body.push(el('div', { class: 'key' }, el('span', {}, el('i'), 'measured'), el('span', {}, el('i', { class: 'failed' }), 'has an error'), ...(shown.some((s) => !s.measured) ? [el('span', {}, el('i', { class: 'guess' }), 'no duration logged, first to last line')] : [])),
        el('div', { class: 'span scale' }, el('span', { class: 'name' }, 'Span'), el('div', { class: 'lane' }, el('span', {}, '0'), el('span', {}, duration(total / 2)), el('span', {}, duration(total)))), ...shown.map(row));
      body.push(...rest(t.spans, row, 'Draw more spans'));
    } else body.push(el('p', { class: 'quiet' }, 'These lines carry no span ids or durations with a time, so there is no waterfall.'));
    const line = (e) => el('button', { type: 'button', class: 'logline', onclick: () => showLine(e.n, id) }, el('time', {}, Number.isNaN(e.time) ? '' : `${e.time < t.start ? '-' : '+'}${duration(Math.abs(e.time - t.start)) || '0 ms'}`), levelCell(e.level), el('span', {}, `${e.service ? `${e.service}: ` : ''}${e.message}`));
    body.push(el('h3', {}, 'Lines in file order'), ...t.events.slice(0, 1000).map(line), ...rest(t.events, line, 'Show more lines'));
    hideTip();
    panel(`Trace ${id}`, ...body);
  } catch (e) { closePanel(); fail(e); }
}

// ---- export --------------------------------------------------------------

let exporting = false;
const BIG = 256e6; // above this, write straight to disk where the browser can
async function exportAs(format, button) {
  if (exporting) { ask('cancelExport'); return; }
  const name = `${fileName.replace(/(\.(jsonl|ndjson|json|log|txt))?(\.gz)?$/i, '')}-filtered.${format}`;
  let handle;
  if (window.showSaveFilePicker && result.bytes > BIG) {
    try { handle = await showSaveFilePicker({ suggestedName: name }); } catch { return; } // the dialog was closed
  }
  exporting = true;
  const label = button.textContent, other = format === 'csv' ? $('export') : $('exportcsv');
  other.disabled = true;
  button.textContent = 'Cancel export';
  try {
    const got = await ask('export', { format, columns, handle }, ({ done, total }) => { button.textContent = `Cancel export (${Math.floor((done / total) * 100)}%)`; });
    if (got?.blob) {
      const a = el('a', { href: URL.createObjectURL(got.blob), download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  } catch (e) { fail(e); }
  exporting = false;
  button.textContent = label;
  other.disabled = result.count === 0;
}
$('export').addEventListener('click', () => exportAs('jsonl', $('export')));
$('exportcsv').addEventListener('click', () => exportAs('csv', $('exportcsv')));

// ---- time zone and typed time range --------------------------------------

let localTime = false;
$('zone').addEventListener('click', () => {
  localTime = !localTime;
  setLocal(localTime);
  $('zone').textContent = localTime ? 'Show UTC' : 'Show local time';
  if (!result) return;
  showHead();
  showChips();
  showResult(false, true);
});
$('times').addEventListener('toggle', () => {
  const e = result?.errors;
  if (!$('times').open || !e?.buckets.length) return;
  const [from, to] = filters.time ?? [e.min, Math.floor(e.max / 1000) * 1000 + 1000];
  $('timefrom').value = toInput(from);
  $('timeto').value = toInput(to);
});
$('timeform').addEventListener('submit', (e) => {
  e.preventDefault();
  const from = fromInput($('timefrom').value), to = fromInput($('timeto').value);
  const wrong = Number.isNaN(from) || Number.isNaN(to) ? 'Fill in both times.' : from >= to ? 'The first time must be before the second.' : '';
  $('timesays').textContent = wrong;
  if (wrong) return;
  filters.time = [from, to];
  applyFilters();
});
$('filepick').addEventListener('change', () => { filters.file = $('filepick').value === '' ? undefined : Number($('filepick').value); applyFilters(); });

// ---- page controls -------------------------------------------------------

$('file').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; open(f); });
// Browsers that offer it get the picker that lets a growing file be read again.
async function choose(e) {
  if (!window.showOpenFilePicker) { if (e.currentTarget === $('choose')) $('file').click(); return; }
  e.preventDefault();
  let handles;
  try { handles = await showOpenFilePicker({ multiple: true }); } catch (err) { if (err.name !== 'AbortError') $('file').click(); return; }
  open(await Promise.all(handles.map((h) => h.getFile())), { handle: handles.length === 1 ? handles[0] : undefined });
}
$('choose').addEventListener('click', choose);
$('openlabel').addEventListener('click', (e) => { if (e.target !== $('file')) choose(e); });
$('file').addEventListener('click', (e) => { if (e.isTrusted && e.detail === 0 && window.showOpenFilePicker) choose(e); }); // the keyboard
const sampleFile = () => {
  const lines = [...syntheticLines({ seed: 7, requests: 2000 })];
  return new File([lines.join('\n') + '\n'], 'sample.jsonl');
};
$('sample').addEventListener('click', () => open([sampleFile()], { sample: true }));
$('otlpsample').addEventListener('click', () => open([new File([[...syntheticOtlp()].join('\n') + '\n'], 'otlp-sample.jsonl')], { sample: true }));
let over = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { over++; $('drop').hidden = false; } });
addEventListener('dragleave', () => { if (--over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); over = 0; $('drop').hidden = true;
  const files = [...e.dataTransfer.files], item = files.length === 1 && [...e.dataTransfer.items].find((i) => i.kind === 'file');
  Promise.resolve(item && item.getAsFileSystemHandle?.()).catch(() => null).then((h) => open(files, { handle: h?.kind === 'file' ? h : undefined }));
});

const root = document.documentElement;
try { const saved = localStorage.getItem('tracesift-theme'); if (saved === 'light' || saved === 'dark') root.dataset.theme = saved; } catch { /* storage blocked */ }
$('theme').addEventListener('click', () => {
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('tracesift-theme', root.dataset.theme); } catch { /* storage blocked */ }
});

// The page opens with the sample already being searched, so there is something
// to look at. A link with a view waits for the reader's own file instead.
const problem = readViewFromAddress();
if (!pendingView) open([sampleFile()], { sample: true, query: 'timeout' }).then(() => { if (problem && document.body.dataset.mode === 'sample') notice(problem); });
