# Changelog

## Unreleased

Added

- Files that are one big JSON array, or indented JSON, open without being converted.
- Follow file: new lines are read as they are written (browsers built on Chromium).
- Sorting by time or duration, across several files too, and a list to keep the lines of one file.
- In the search box: `OR`, regular expressions on the line with `re:` and on a field with `=~`.
- A typed time range, and a switch between UTC and local time.
- Export as CSV. Exports over 256 MB are written straight to disk in Chrome and Edge.
- OTLP metric batches are unpacked into one row per data point.
- A view link keeps the order of the table and says when another file was opened with it.
- The river, a strip showing where in the file the kept lines are.
- Gzip files made of several parts joined together.
- Browser tests, run for every push.

Changed

- New look, in light and dark. The page opens with its sample already being searched.
- A trace uses up to 50,000 lines instead of 5,000, and further spans and lines can be shown.

## 0.1.0, December 2026

First version: search, filters, charts of errors and latency, traces with a waterfall, columns, top values, several files, gzip, OTLP spans and logs, view links and export.
