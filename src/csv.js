// One CSV row. A cell a spreadsheet would run as a formula gets a leading
// apostrophe, because log text can come from anyone.
import { LEVELS } from './fields.js';

export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
export const csvLine = (cells) => `${cells.map(csvCell).join(',')}\r\n`;
export const csvHead = (columns, files) => csvLine([...(files ? ['file'] : []), 'line', 'time', 'level', 'duration_ms', 'trace', ...columns, 'message']);
export const csvRow = (r, files) => csvLine([...(files ? [files[r.file]] : []), r.number, Number.isFinite(r.time) && Math.abs(r.time) < 8.64e15 ? new Date(r.time).toISOString() : '', r.bad ? 'bad' : r.level ? LEVELS[r.level] : '', Number.isNaN(r.duration) ? '' : r.duration, r.trace, ...r.extra, r.message]);
