// Works out which JSON fields hold the time, level, trace id and so on, and
// turns their values into plain numbers and strings.

export const ROLES = ['time', 'level', 'message', 'trace', 'span', 'parent', 'duration', 'end', 'service'];

export const LEVELS = ['none', 'trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const WARN = 4, ERROR = 5, FATAL = 6;

// Names are compared in lower case with _ - . @ and spaces removed, so
// trace_id, traceId and trace.id are all "traceid". Earlier entries win.
export const NAMES = {
  time: ['timestamp', 'time', 'ts', 'starttimeunixnano', 'starttime', 'timeunixnano', 'datetime', 'eventtime', 'asctime', 'date', 'observedtimeunixnano', 'observedtimestamp', 't'],
  level: ['level', 'severitytext', 'severity', 'loglevel', 'levelname', 'lvl', 'severitynumber', 'levelno'],
  message: ['message', 'msg', 'event', 'body', 'bodystringvalue', 'text', 'log', 'name'],
  trace: ['traceid', 'contexttraceid', 'ddtraceid', 'logginggoogleapiscom/trace', 'correlationid', 'requestid', 'reqid', 'xrequestid'],
  span: ['spanid', 'contextspanid', 'ddspanid', 'logginggoogleapiscom/spanid'],
  parent: ['parentspanid', 'parentid', 'parentspan'],
  duration: ['durationms', 'duration', 'responsetimems', 'responsetime', 'elapsedms', 'latencyms', 'elapsed', 'latency', 'durationnano', 'durationns', 'durationus', 'durationseconds', 'durationsec', 'durations', 'eventduration', 'processtime', 'took'],
  end: ['endtimeunixnano', 'endtime'],
  service: ['servicename', 'service', 'resourceservicename', 'resourceattributesservicename', 'app', 'logger', 'component'],
};

export const normaliseName = (s) => s.toLowerCase().replace(/[_\-.@ ]/g, '');

// A path such as "http.status" may be a key with a dot in it or a nested
// object. The literal key is tried first, then plain nesting, then every
// other way of reading the dots, as in attributes["http.status"].
export function getter(path) {
  if (!path) return () => undefined;
  const keys = path.split('.');
  if (keys.length === 1) return (o) => o[path];
  const mixed = (o, from) => {
    for (let end = keys.length; end > from; end--) {
      const v = o[end - from === 1 ? keys[from] : keys.slice(from, end).join('.')];
      if (v === undefined) continue;
      if (end === keys.length) return v;
      if (v !== null && typeof v === 'object') {
        const deeper = mixed(v, end);
        if (deeper !== undefined) return deeper;
      }
    }
    return undefined;
  };
  return (o) => {
    if (o[path] !== undefined) return o[path];
    let v = o;
    for (const k of keys) {
      if (v === null || typeof v !== 'object') return keys.length > 2 ? mixed(o, 0) : undefined;
      v = v[k];
    }
    return v === undefined && keys.length > 2 ? mixed(o, 0) : v;
  };
}

// ---- time ----------------------------------------------------------------

const digits = (s, from, to) => {
  let n = 0;
  for (let i = from; i < to; i++) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return NaN;
    n = n * 10 + d;
  }
  return n;
};

let cachedDay = '', cachedDayMs = 0;

// Returns milliseconds since 1970 as a float (it may carry microseconds), or
// NaN. A date without a zone is read as UTC so that results do not depend on
// the reader's computer.
export function parseTime(v) {
  if (typeof v === 'number') return epochToMs(v);
  if (typeof v !== 'string' || v === '') return NaN;
  // Fast path for 2026-01-31T10:20:30.123Z and close relatives.
  if (v.length >= 19 && v.charCodeAt(4) === 45 && v.charCodeAt(7) === 45) {
    const day = v.slice(0, 10);
    if (day !== cachedDay) {
      const ms = Date.parse(day + 'T00:00:00Z');
      if (Number.isNaN(ms)) return NaN;
      cachedDay = day;
      cachedDayMs = ms;
    }
    const h = digits(v, 11, 13), m = digits(v, 14, 16), s = digits(v, 17, 19);
    if (!(h < 25 && m < 60 && s < 61)) return NaN;
    let ms = cachedDayMs + h * 3600000 + m * 60000 + s * 1000;
    let i = 19;
    const c = v.charCodeAt(i);
    if (c === 46 || c === 44) {
      let scale = 100;
      for (i++; i < v.length; i++) {
        const d = v.charCodeAt(i) - 48;
        if (d < 0 || d > 9) break;
        ms += d * scale;
        scale /= 10;
      }
    }
    if (i === v.length) return ms;
    const zone = v.slice(i).trim();
    if (zone === '' || zone === 'Z' || zone === 'z' || zone === 'UTC') return ms;
    const z = /^([+-])(\d\d):?(\d\d)?$/.exec(zone);
    if (!z) return NaN;
    const mins = Number(z[2]) * 60 + Number(z[3] ?? 0);
    return z[1] === '+' ? ms - mins * 60000 : ms + mins * 60000;
  }
  // Nanoseconds as text have more digits than a number can hold exactly.
  if (v.length >= 18 && v.charCodeAt(0) !== 48 && /^\d+$/.test(v)) return Number(v.slice(0, -6)) + Number(v.slice(-6)) / 1e6;
  if (/^\d+(\.\d+)?$/.test(v)) return epochToMs(Number(v));
  // Other formats need a year and a clock time, or Date.parse accepts nonsense.
  if (!/\d{4}/.test(v) || !/\d:\d\d/.test(v)) return NaN;
  return Date.parse(/(Z|UTC|GMT|[+-]\d\d:?\d\d)\s*(\(.*\))?$/i.test(v) ? v : v + ' UTC');
}

// Seconds, milliseconds, microseconds or nanoseconds, told apart by size.
function epochToMs(n) {
  if (!(n > 0) || n === Infinity) return NaN;
  if (n < 1e11) return n * 1000;
  if (n < 1e14) return n;
  if (n < 1e17) return n / 1000;
  return n / 1e6;
}

// ---- level ---------------------------------------------------------------

export const LEVEL_WORDS = {
  trace: 1, verbose: 1, silly: 1, finest: 1, finer: 1,
  debug: 2, dbg: 2, fine: 2,
  info: 3, information: 3, notice: 3, inf: 3, http: 3, log: 3, default: 3, config: 3,
  warn: WARN, warning: WARN, wrn: WARN,
  error: ERROR, err: ERROR, severe: ERROR, exception: ERROR,
  fatal: FATAL, critical: FATAL, crit: FATAL, alert: FATAL, emergency: FATAL, emerg: FATAL, panic: FATAL, dpanic: FATAL,
};

// Numeric levels mean different things in different libraries, so the scale
// is picked from the field name.
export function levelScale(path) {
  const n = normaliseName(path ?? '');
  if (n.endsWith('severitynumber')) return 'otel';
  if (n.endsWith('levelno')) return 'python';
  return 'pino';
}

export function parseLevel(v, scale = 'pino') {
  if (typeof v === 'string') {
    const known = LEVEL_WORDS[v] ?? LEVEL_WORDS[v.trim().toLowerCase()];
    if (known) return known;
    if (v === '' || Number.isNaN(Number(v))) {
      const otel = /^(trace|debug|info|warn|error|fatal)[234]$/i.exec(v);
      return otel ? LEVEL_WORDS[otel[1].toLowerCase()] : 0;
    }
    v = Number(v);
  }
  if (typeof v !== 'number' || !(v > 0)) return 0;
  if (scale === 'otel') return Math.min(6, Math.ceil(v / 4));
  if (scale === 'python') return v < 10 ? 1 : v < 20 ? 2 : v < 30 ? 3 : v < 40 ? WARN : v < 50 ? ERROR : FATAL;
  return v < 10 ? 0 : v < 20 ? 1 : v < 30 ? 2 : v < 40 ? 3 : v < 50 ? WARN : v < 60 ? ERROR : FATAL;
}

// ---- duration ------------------------------------------------------------

export const UNIT_MS = { ns: 1e-6, us: 1e-3, ms: 1, s: 1000 };
const DURATION_TEXT = /^\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(ns|us|µs|μs|ms|s|m|h)?\s*$/i;
const GO_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/g;
const TEXT_UNIT_MS = { ns: 1e-6, us: 1e-3, 'µs': 1e-3, 'μs': 1e-3, ms: 1, s: 1000, m: 60000, h: 3600000 };

// Milliseconds, or NaN. A unit written in the value ("1.5s") beats `unit`.
export function parseDuration(v, unit = 'ms') {
  if (typeof v === 'number') return v >= 0 && v !== Infinity ? v * UNIT_MS[unit] : NaN;
  if (typeof v !== 'string') return NaN;
  const m = DURATION_TEXT.exec(v);
  if (m) return Number(m[1]) * (m[2] ? TEXT_UNIT_MS[m[2].toLowerCase()] : UNIT_MS[unit]);
  // Go writes compound durations: 1m2.5s
  if (!/^((\d+(\.\d+)?)(ns|us|µs|μs|ms|s|m|h))+$/.test(v)) return NaN;
  let total = 0;
  for (const [, n, u] of v.matchAll(GO_PART)) total += Number(n) * TEXT_UNIT_MS[u];
  return total;
}

// `certain` is false when the name says nothing about the unit.
export function guessUnit(path) {
  const n = normaliseName(path ?? '');
  // First, because "duration_s" would otherwise look like it ends in "ns".
  if (/(durations|elapseds|latencys|(?<!milli|micro|nano)seconds|secs?)$/.test(n)) return { unit: 's', certain: true };
  if (/(ms|millis|milliseconds)$/.test(n)) return { unit: 'ms', certain: true };
  if (/(ns|nano|nanos|nanoseconds)$/.test(n) || n === 'eventduration') return { unit: 'ns', certain: true };
  if (/(us|micros|microseconds)$/.test(n)) return { unit: 'us', certain: true };
  return { unit: 'ms', certain: /responsetime$/.test(n) };
}

// ---- detection -----------------------------------------------------------

const isId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 256) || typeof v === 'number';
const PLAUSIBLE = {
  time: (v) => !Number.isNaN(parseTime(v)),
  level: (v, path) => parseLevel(v, levelScale(path)) > 0,
  message: (v) => typeof v === 'string',
  trace: isId,
  span: isId,
  parent: isId,
  duration: (v) => !Number.isNaN(parseDuration(v)),
  end: (v) => !Number.isNaN(parseTime(v)),
  service: (v) => typeof v === 'string',
};

// Every scalar field in the samples, with how often it appears.
export function listFields(samples, maxDepth = 4) {
  const found = new Map();
  const walk = (o, prefix, depth) => {
    for (const k in o) {
      const v = o[k], path = prefix ? `${prefix}.${k}` : k;
      if (v !== null && typeof v === 'object') {
        if (!Array.isArray(v) && depth < maxDepth) walk(v, path, depth + 1);
      } else if (v !== null) {
        let f = found.get(path);
        if (!f) found.set(path, (f = { path, count: 0, values: [] }));
        f.count++;
        if (f.values.length < 200) f.values.push(v);
      }
    }
  };
  for (const s of samples) walk(s, '', 1);
  return [...found.values()];
}

export function detectMapping(samples) {
  const fields = listFields(samples);
  const mapping = {};
  for (const role of ROLES) {
    const candidates = [];
    for (const f of fields) {
      const full = NAMES[role].indexOf(normaliseName(f.path));
      const leaf = NAMES[role].indexOf(normaliseName(f.path.slice(f.path.lastIndexOf('.') + 1)));
      // A field deep in an object only counts when nothing better is on top.
      const rank = full !== -1 ? full : leaf !== -1 ? 100 + leaf : -1;
      if (rank === -1) continue;
      const ok = f.values.filter((v) => PLAUSIBLE[role](v, f.path)).length / f.values.length;
      if (ok < 0.8) continue;
      candidates.push({ rank, count: f.count, path: f.path });
    }
    // A better name loses to one found in more than twice as many lines, so
    // a few odd lines do not decide for the whole file.
    const most = Math.max(0, ...candidates.map((c) => c.count));
    let best = null;
    for (const c of candidates) {
      if (c.count * 2 < most) continue;
      if (!best || c.rank < best.rank || (c.rank === best.rank && c.count > best.count)) best = c;
    }
    mapping[role] = best ? best.path : '';
  }
  mapping.unit = guessUnit(mapping.duration).unit;
  mapping.unitCertain = !mapping.duration || guessUnit(mapping.duration).certain || samples.some((s) => typeof getter(mapping.duration)(s) === 'string');
  mapping.timeIs = guessTimeIs(mapping);
  return { mapping, fields: fields.map(({ path, count }) => ({ path, count })).sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : 1)) };
}

// A log line that reports a duration is normally written when the work
// finishes. A field called start time says otherwise.
export function guessTimeIs(mapping) {
  return /start/.test(normaliseName(mapping.time ?? '')) || mapping.end ? 'start' : 'end';
}

// Compiles a mapping into a function that fills `out` from one parsed line.
export function extractor(mapping) {
  const time = getter(mapping.time), level = getter(mapping.level), trace = getter(mapping.trace);
  const duration = getter(mapping.duration), end = getter(mapping.end);
  const scale = levelScale(mapping.level), unit = mapping.unit ?? 'ms';
  const hasDuration = !!mapping.duration, hasEnd = !!mapping.end;
  return (obj, out) => {
    out.time = parseTime(time(obj));
    out.level = parseLevel(level(obj), scale);
    const t = trace(obj);
    out.trace = t === undefined || t === null || t === '' || typeof t === 'object' ? '' : String(t);
    out.duration = hasDuration ? parseDuration(duration(obj), unit) : NaN;
    if (hasEnd && Number.isNaN(out.duration)) {
      const d = parseTime(end(obj)) - out.time;
      out.duration = d >= 0 ? d : NaN;
    }
    return out;
  };
}

export function toText(v) {
  if (v === undefined || v === null) return '';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}
