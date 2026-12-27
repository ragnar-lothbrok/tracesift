// Made-up logs for the sample button, the tests and the benchmark. The same
// seed always gives the same lines.

export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ROUTES = ['GET /products', 'GET /products/:id', 'POST /cart', 'POST /checkout', 'GET /orders'];
const CALLS = [['catalogue', 'db.query products'], ['cart', 'cache.get cart'], ['payment', 'charge card'], ['inventory', 'reserve stock'], ['orders', 'db.insert order']];
const CITIES = ['Jaipur', 'München', 'São Paulo', '東京', 'Pune'];

// Yields lines without newlines. `gapMs` is the average time between requests.
export function* syntheticLines({ seed = 1, start = Date.UTC(2026, 0, 15, 9, 0, 0), requests = Infinity, gapMs = 3000, badEvery = 400, burst = [0.6, 0.7] } = {}) {
  const r = random(seed);
  const hex = (n) => { let s = ''; while (s.length < n) s += Math.floor(r() * 16 ** 8).toString(16).padStart(8, '0'); return s.slice(0, n); };
  const skewed = (median) => median * Math.exp((r() + r() + r() - 1.5) * 1.6); // long right tail
  const round = (n) => Math.round(n * 1000) / 1000;
  let now = start, bad = 0;
  for (let i = 0; i < requests; i++) {
    now += r() * 2 * gapMs;
    const pos = Number.isFinite(requests) ? i / requests : (i % 50000) / 50000;
    const trouble = pos >= burst[0] && pos < burst[1];
    const traceId = hex(32), rootId = hex(16), route = ROUTES[Math.floor(r() * ROUTES.length)];
    const line = (at, level, service, msg, spanId, extra) => JSON.stringify({ time: new Date(at).toISOString(), level, service, msg, traceId, spanId, ...extra });
    yield line(now, 'info', 'gateway', `${route} received`, rootId, { city: CITIES[Math.floor(r() * CITIES.length)] });
    let t = now + 1 + r() * 3, failed = false;
    const calls = 1 + Math.floor(r() * 4);
    for (let c = 0; c < calls; c++) {
      const [service, msg] = CALLS[Math.floor(r() * CALLS.length)];
      const ms = skewed(trouble && service === 'payment' ? 900 : 18), spanId = hex(16);
      if (r() < 0.4) yield line(t + ms * 0.3, 'debug', service, `${msg} started`, spanId, { parentSpanId: rootId });
      const fail = r() < (trouble && service === 'payment' ? 0.35 : 0.004);
      failed ||= fail;
      t += ms;
      yield line(t, fail ? 'error' : ms > 200 ? 'warn' : 'info', service, fail ? `${msg} failed: upstream timeout` : msg, spanId, { parentSpanId: rootId, durationMs: round(ms) });
      t += r() * 4;
    }
    yield line(t, failed ? 'error' : 'info', 'gateway', `${route} ${failed ? 502 : 200}`, rootId, { status: failed ? 502 : 200, durationMs: round(t - now) });
    if (badEvery && i % badEvery === badEvery - 1) yield bad++ % 2 ? 'panic: worker restarted, stack trace follows' : `{"time":"${new Date(t).toISOString()}","level":"info","msg":"cut off mid-wri`;
  }
}

// Yields made-up OTLP lines: each holds one batch of spans from one service,
// the way an OpenTelemetry file exporter writes them.
export function* syntheticOtlp({ seed = 3, start = Date.UTC(2026, 0, 15, 9, 0, 0), traces = 300 } = {}) {
  const r = random(seed);
  const hex = (n) => { let s = ''; while (s.length < n) s += Math.floor(r() * 16 ** 8).toString(16).padStart(8, '0'); return s.slice(0, n); };
  const nano = (ms) => `${Math.round(ms * 1000)}000`;
  const attrs = (o) => Object.entries(o).map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : { intValue: String(v) } }));
  const waiting = new Map(); // service -> spans not yet written
  const flush = (service) => {
    const spans = waiting.get(service);
    waiting.delete(service);
    return JSON.stringify({ resourceSpans: [{ resource: { attributes: attrs({ 'service.name': service, 'service.version': '1.4.2' }) }, scopeSpans: [{ scope: { name: 'shop.tracing' }, spans }] }] });
  };
  let now = start;
  for (let i = 0; i < traces; i++) {
    now += r() * 4000;
    const traceId = hex(32), rootId = hex(16), route = ROUTES[Math.floor(r() * ROUTES.length)];
    const add = (service, span) => {
      if (!waiting.has(service)) waiting.set(service, []);
      waiting.get(service).push(span);
    };
    let at = now + 2, failed = false;
    for (const [service, name] of CALLS.filter(() => r() < 0.5)) {
      const took = 3 + r() * r() * 400, bad = r() < 0.04;
      failed ||= bad;
      add(service, { traceId, spanId: hex(16), parentSpanId: rootId, name, kind: 3, startTimeUnixNano: nano(at), endTimeUnixNano: nano(at + took), attributes: attrs({ 'peer.city': CITIES[Math.floor(r() * CITIES.length)] }), status: bad ? { code: 2, message: 'upstream timed out' } : {} });
      at += took + 1;
    }
    add('gateway', { traceId, spanId: rootId, name: route, kind: 2, startTimeUnixNano: nano(now), endTimeUnixNano: nano(at + 2), attributes: attrs({ 'http.route': route.split(' ')[1], 'http.status_code': failed ? 502 : 200 }), status: failed ? { code: 2 } : {} });
    for (const [service, spans] of [...waiting]) if (spans.length >= 8) yield flush(service);
  }
  for (const service of [...waiting.keys()]) yield flush(service);
}
