// Unpacks OTLP JSON batches. A line written by an OpenTelemetry file exporter
// holds a whole batch, {"resourceSpans":[...]}, {"resourceLogs":[...]} or
// {"resourceMetrics":[...]}. Each span, log record or metric data point in it
// becomes one flat record, so the rest of the app can treat it like an ordinary
// log line.

const pick = (o, ...names) => {
  for (const n of names) if (o[n] !== undefined && o[n] !== null) return o[n];
  return undefined;
};
const list = (v) => (Array.isArray(v) ? v : []);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// An OTLP AnyValue, such as {"stringValue":"x"}, as a plain value.
export function plainValue(v) {
  if (!isObject(v)) return v ?? null;
  const s = pick(v, 'stringValue', 'string_value');
  if (s !== undefined) return s;
  const i = pick(v, 'intValue', 'int_value');
  if (i !== undefined) return Number.isSafeInteger(Number(i)) ? Number(i) : String(i);
  const d = pick(v, 'doubleValue', 'double_value');
  if (d !== undefined) return d;
  const b = pick(v, 'boolValue', 'bool_value');
  if (b !== undefined) return b;
  const a = pick(v, 'arrayValue', 'array_value');
  if (a !== undefined) return list(a.values).map(plainValue);
  const k = pick(v, 'kvlistValue', 'kvlist_value');
  if (k !== undefined) return attributes(k.values);
  const bytes = pick(v, 'bytesValue', 'bytes_value');
  return bytes !== undefined ? bytes : null;
}

// [{key, value}] as an object, or undefined when there is nothing.
function attributes(items) {
  const out = {};
  let any = false;
  for (const kv of list(items)) {
    if (!isObject(kv) || typeof kv.key !== 'string') continue;
    out[kv.key] = plainValue(kv.value);
    any = true;
  }
  return any ? out : undefined;
}

const STATUS = { 0: 'UNSET', 1: 'OK', 2: 'ERROR', STATUS_CODE_UNSET: 'UNSET', STATUS_CODE_OK: 'OK', STATUS_CODE_ERROR: 'ERROR' };
const KIND = ['UNSPECIFIED', 'INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];

// Leaves out what is missing, so records stay small and field guessing is not
// misled by empty values.
function compact(o) {
  for (const k in o) if (o[k] === undefined || o[k] === null || o[k] === '') delete o[k];
  return o;
}

function span(s, service, scope, resource) {
  const status = isObject(s.status) ? s.status : {};
  const code = STATUS[status.code] ?? 'UNSET';
  const kind = typeof s.kind === 'number' ? KIND[s.kind] : typeof s.kind === 'string' ? s.kind.replace(/^SPAN_KIND_/, '') : undefined;
  const events = list(s.events).filter(isObject).map((e) => compact({ timeUnixNano: pick(e, 'timeUnixNano', 'time_unix_nano'), name: e.name, attributes: attributes(e.attributes) }));
  return compact({
    startTimeUnixNano: pick(s, 'startTimeUnixNano', 'start_time_unix_nano'),
    endTimeUnixNano: pick(s, 'endTimeUnixNano', 'end_time_unix_nano'),
    // Spans have no level. A failed span is shown as an error, the rest as info.
    level: code === 'ERROR' ? 'error' : 'info',
    service,
    name: s.name,
    traceId: pick(s, 'traceId', 'trace_id'),
    spanId: pick(s, 'spanId', 'span_id'),
    parentSpanId: pick(s, 'parentSpanId', 'parent_span_id'),
    kind,
    status: code,
    statusMessage: status.message,
    scope,
    attributes: attributes(s.attributes),
    events: events.length ? events : undefined,
    resource,
  });
}

function logRecord(r, service, scope, resource) {
  const body = plainValue(r.body);
  return compact({
    timeUnixNano: nonZero(pick(r, 'timeUnixNano', 'time_unix_nano')) ?? pick(r, 'observedTimeUnixNano', 'observed_time_unix_nano'),
    severityText: pick(r, 'severityText', 'severity_text'),
    severityNumber: severity(pick(r, 'severityNumber', 'severity_number')),
    service,
    body: body !== null && typeof body === 'object' ? JSON.stringify(body) : body,
    traceId: pick(r, 'traceId', 'trace_id'),
    spanId: pick(r, 'spanId', 'span_id'),
    scope,
    attributes: attributes(r.attributes),
    resource,
  });
}

// One record for each data point of a metric. A gauge or a sum has a value; the
// other kinds have a count, a sum and their buckets or quantiles.
const METRICS = { gauge: 'gauge', sum: 'sum', histogram: 'histogram', exponentialHistogram: 'exponential histogram', exponential_histogram: 'exponential histogram', summary: 'summary' };
const number = (v) => (v === undefined ? undefined : plainValue({ intValue: v }));
const counts = (v) => (Array.isArray(v) && v.length ? v.map(Number) : undefined);
function* metricPoints(m, service, scope, resource) {
  for (const key in METRICS) {
    for (const p of list(pick(isObject(m[key]) ? m[key] : {}, 'dataPoints', 'data_points'))) {
      if (!isObject(p)) continue;
      const quantiles = list(pick(p, 'quantileValues', 'quantile_values')).filter(isObject).map((q) => ({ quantile: q.quantile ?? 0, value: q.value ?? 0 }));
      yield compact({
        timeUnixNano: pick(p, 'timeUnixNano', 'time_unix_nano'),
        service,
        name: m.name,
        metric: METRICS[key],
        value: pick(p, 'asDouble', 'as_double') ?? number(pick(p, 'asInt', 'as_int')),
        unit: m.unit,
        count: number(p.count),
        sum: p.sum,
        min: p.min,
        max: p.max,
        bounds: counts(pick(p, 'explicitBounds', 'explicit_bounds')),
        buckets: counts(pick(p, 'bucketCounts', 'bucket_counts')),
        scale: p.scale,
        zeroCount: number(pick(p, 'zeroCount', 'zero_count')),
        positive: p.positive,
        negative: p.negative,
        quantiles: quantiles.length ? quantiles : undefined,
        scope,
        attributes: attributes(p.attributes),
        resource,
      });
    }
  }
}

const nonZero = (t) => (t === undefined || Number(t) === 0 ? undefined : t);
// The number, whether it was written as 17 or as "SEVERITY_NUMBER_ERROR".
const SEVERITY = { TRACE: 1, DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17, FATAL: 21 };
function severity(v) {
  if (typeof v !== 'string') return v || undefined;
  const m = /^SEVERITY_NUMBER_(TRACE|DEBUG|INFO|WARN|ERROR|FATAL)([234])?$/.exec(v);
  return m ? SEVERITY[m[1]] + Number(m[2] ?? 1) - 1 : Number(v) || undefined;
}

// The records in one parsed line, or null when the line is not an OTLP batch
// of spans, logs or metrics. An empty batch is null too, so it stays a visible line.
export function otlpRecords(obj) {
  const spans = pick(obj, 'resourceSpans', 'resource_spans'), logs = pick(obj, 'resourceLogs', 'resource_logs'), metrics = pick(obj, 'resourceMetrics', 'resource_metrics');
  if (![spans, logs, metrics].some(Array.isArray)) return null;
  const out = [];
  const walk = (groups, scopeKeys, itemKeys, make) => {
    for (const group of list(groups)) {
      if (!isObject(group)) continue;
      const resource = attributes(group.resource?.attributes);
      const service = resource?.['service.name'];
      for (const scoped of list(pick(group, ...scopeKeys))) {
        if (!isObject(scoped)) continue;
        const scope = pick(scoped, 'scope', 'instrumentationLibrary', 'instrumentation_library')?.name;
        for (const item of list(pick(scoped, ...itemKeys))) if (isObject(item)) for (const r of make(item, service, scope, resource)) out.push(r);
      }
    }
  };
  walk(spans, ['scopeSpans', 'scope_spans', 'instrumentationLibrarySpans', 'instrumentation_library_spans'], ['spans'], (...of) => [span(...of)]);
  walk(logs, ['scopeLogs', 'scope_logs', 'instrumentationLibraryLogs', 'instrumentation_library_logs'], ['logRecords', 'log_records', 'logs'], (...of) => [logRecord(...of)]);
  walk(metrics, ['scopeMetrics', 'scope_metrics', 'instrumentationLibraryMetrics', 'instrumentation_library_metrics'], ['metrics'], metricPoints);
  return out.length ? out : null;
}
