// Turns the lines of one trace into spans for the waterfall.

import { getter, parseTime, parseLevel, parseDuration, levelScale, toText } from './fields.js';

// `lines` is [{ n, obj }] with parsed objects.
export function buildTrace(lines, mapping) {
  const get = {};
  for (const role of ['time', 'level', 'message', 'span', 'parent', 'duration', 'end', 'service']) get[role] = getter(mapping[role]);
  const scale = levelScale(mapping.level);
  const id = (v) => (v === undefined || v === null || v === '' ? '' : toText(v));

  const events = lines.map(({ n, obj }) => {
    const time = parseTime(get.time(obj));
    let duration = mapping.duration ? parseDuration(get.duration(obj), mapping.unit) : NaN;
    let start = time;
    if (mapping.end && Number.isNaN(duration)) duration = parseTime(get.end(obj)) - time;
    if (!(duration >= 0)) duration = NaN;
    if (!Number.isNaN(duration) && mapping.timeIs === 'end') start = time - duration;
    return { n, time, start, duration, level: parseLevel(get.level(obj), scale), message: toText(get.message(obj)), service: toText(get.service(obj)), span: id(get.span(obj)), parent: id(get.parent(obj)) };
  });

  const spans = new Map();
  for (const e of events) {
    // Without a span id, a line with a duration stands as a span of its own.
    if (!e.span && Number.isNaN(e.duration)) continue;
    const key = e.span || `line ${e.n}`;
    let s = spans.get(key);
    if (!s) spans.set(key, (s = { id: key, parent: '', name: '', service: '', start: NaN, end: NaN, measured: false, level: 0, lines: [], marks: [] }));
    s.lines.push(e.n);
    if (e.parent && e.parent !== key) s.parent = e.parent;
    if (e.service && !s.service) s.service = e.service;
    if (e.level > s.level) s.level = e.level;
    if (Number.isNaN(e.time)) continue;
    if (!Number.isNaN(e.duration) && (!s.measured || e.duration > s.end - s.start)) {
      s.start = e.start;
      s.end = e.start + e.duration;
      s.measured = true;
      s.name = e.message;
    } else if (!s.measured) {
      s.start = Number.isNaN(s.start) ? e.time : Math.min(s.start, e.time);
      s.end = Number.isNaN(s.end) ? e.time : Math.max(s.end, e.time);
      s.name ||= e.message;
    }
    s.marks.push({ time: e.time, level: e.level, n: e.n });
  }

  const timed = [...spans.values()].filter((s) => !Number.isNaN(s.start));
  const children = new Map();
  const roots = [];
  for (const s of timed) {
    s.missingParent = s.parent !== '' && !spans.has(s.parent);
    if (s.parent && spans.has(s.parent)) {
      if (!children.has(s.parent)) children.set(s.parent, []);
      children.get(s.parent).push(s);
    } else roots.push(s);
  }
  const byStart = (a, b) => a.start - b.start || b.end - a.end;
  const ordered = [], seen = new Set();
  const visit = (root) => {
    const stack = [[root, 0]];
    while (stack.length) {
      const [s, depth] = stack.pop();
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      s.depth = depth;
      ordered.push(s);
      for (const c of (children.get(s.id) ?? []).sort(byStart).reverse()) stack.push([c, depth + 1]);
    }
  };
  roots.sort(byStart).forEach(visit);
  timed.forEach((s) => { if (!seen.has(s.id)) visit(s); }); // parents that form a loop

  let start = Infinity, end = -Infinity;
  for (const s of ordered) {
    start = Math.min(start, s.start, ...s.marks.map((m) => m.time));
    end = Math.max(end, s.end, ...s.marks.map((m) => m.time));
  }
  return { events, spans: ordered, start, end };
}
