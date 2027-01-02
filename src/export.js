// What is saved: the lines as they are (JSONL), or the table as CSV.
import { csvHead, csvRow } from './csv.js';

const encoder = new TextEncoder(), BREAK = Uint8Array.of(10), PART = 8 * 1024 * 1024;

// A record of an indented file spans several lines. A line break can only be
// space between values there, since JSON text cannot hold a raw one, so each
// becomes a blank and the record is one line with nothing else changed.
export function oneLine(bytes) {
  if (bytes.indexOf(10) < 0) return bytes;
  const out = bytes.slice();
  for (let i = 0; i < out.length; i++) if (out[i] === 10 || out[i] === 13) out[i] = 32;
  return out;
}

// Gathers pieces and passes them on in parts of a few megabytes.
export function exporter({ reader, format, columns, files, put }) {
  let parts = [], held = 0;
  const add = (piece) => { parts.push(piece); held += piece.length; };
  if (format === 'csv') add(encoder.encode(`\ufeff${csvHead(columns, files)}`));
  return {
    row(i, bytes) {
      if (format === 'csv') add(encoder.encode(csvRow(reader.row(i, bytes, columns, Infinity), files)));
      else {
        // A record from a batch is written out as a line of its own.
        add(reader.isRecord(i) ? encoder.encode(reader.text(i, bytes)) : oneLine(bytes));
        add(BREAK);
      }
    },
    get full() { return held > PART; },
    async flush() { const now = parts; parts = []; held = 0; if (now.length) await put(new Blob(now)); },
  };
}
