export const count = (n) => n.toLocaleString('en-US');

export function bytes(n) {
  for (const [unit, size] of [['GB', 1e9], ['MB', 1e6], ['KB', 1e3]]) if (n >= size) return `${(n / size).toFixed(n / size < 10 ? 2 : 1)} ${unit}`;
  return `${n} bytes`;
}

export function duration(ms) {
  if (Number.isNaN(ms) || ms === null || ms < 0) return '';
  if (ms === 0) return '0 ms';
  const sig = (x) => String(Number(x.toPrecision(3)));
  if (ms < 1) return `${sig(ms * 1000)} µs`;
  if (ms < 1000) return `${sig(ms)} ms`;
  if (ms < 60000) return `${sig(ms / 1000)} s`;
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000), h = Math.floor(m / 60);
  if (m < 60) return s ? `${m} min ${s} s` : `${m} min`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

const iso = (t) => (Math.abs(t) < 8.64e15 ? new Date(t).toISOString() : '');
export const dateTime = (t) => (Number.isFinite(t) ? iso(t).replace('T', ' ').replace('Z', '') : '');

// Axis labels: a clock time, with the day added when the range needs it.
export function tick(t, step, span) {
  const s = iso(t);
  const clock = step < 1000 ? s.slice(11, 23) : step < 60000 ? s.slice(11, 19) : s.slice(11, 16);
  if (step >= 864e5) return s.slice(0, 10);
  return span > 864e5 ? `${s.slice(5, 10)} ${clock}` : clock;
}
