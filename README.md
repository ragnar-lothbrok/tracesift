# tracesift

tracesift is a free JSON log viewer for large files that runs in the browser. Open a JSONL or NDJSON log, search and filter it, see when errors happened and how slow things were, and follow one trace id through a waterfall.

It is for developers and people on call who have been handed a log file and a question. It suits files too big for a text editor, and logs you may not paste into an online tool.

**Use it: https://ragnar-lothbrok.github.io/tracesift/** (it opens with a made-up log to look around in)

The file is read on your own computer. Nothing is uploaded, and there is no server behind the page.

Contents: [Features](#features) · [How to use it](#how-to-use-it) · [Run it locally](#run-it-locally) · [Searching](#searching) · [Supported formats](#supported-formats) · [Architecture and design](#architecture-and-design) · [Performance](#measured-performance) · [Limits](#limits) · [Development](#development) · [Contributing](#contributing)

**Documentation: https://ragnar-lothbrok.github.io/tracesift/docs/** (the same pages are in the [`docs`](docs) folder)

![The sample file open in tracesift, with matching lines as gold grains on a strip that stands for the whole file, an error chart, a latency histogram and the table of lines](docs/screenshot.png)

## Features

- Opens `.jsonl` and `.ndjson` files, plain or gzipped, as a stream. A 1 GB file was the largest tested.
- Also opens a file that is one big JSON array, or indented JSON, without converting it first.
- Opens several files at once, such as rotated logs, as one set of lines. Pick one of them, or sort all by time.
- **Follow file** reads new lines as they are written to the file (Chrome and Edge).
- Unpacks OTLP JSON files, where one line holds a batch of spans, log records or metrics, into one row each.
- Guesses the time, level, message, trace id, span id, parent span id and duration fields from common loggers, and lets you correct them.
- A table that scrolls through millions of lines, with a panel showing any line as formatted JSON.
- Text search, patterns, `OR`, and field tests such as `status>=500`, level buttons, and filters by clicking or dragging on the charts.
- Any JSON field can be added to the table as a column.
- Top values: the most common values of any field in the current selection, each one a click away from a filter.
- A link to the current view (search, filters, columns and field choices) for a colleague who has the same file.
- The river: a strip that stands for the whole file, where the lines you keep settle as gold grains. It shows whether matches come in a burst or all the way through, and clicking it takes the table there.
- A chart of errors over time.
- A latency histogram with exact p50, p95 and p99 for the lines the filters left.
- A trace view with every line of one trace id, and a waterfall when the lines carry timings. A list ranks traces by errors, duration or number of lines.
- Bad lines are counted and can be listed with the reason for each.
- Progress and a Cancel button while loading and searching.
- Sorting by time or duration, a typed time range, and times in UTC or local time.
- Export of the filtered lines as JSONL or CSV. Large exports go straight to disk where the browser allows it.
- Light and dark themes, and a layout that works on a phone.

## How to use it

1. **Open a file.** Drop it on the page or press **Open files**. Plain or gzipped, one or several. It needs one JSON object per line, or one JSON array of objects.
2. **Check the fields.** The **Fields** line says what was taken as time, level, message, trace id and duration. Click it to correct a wrong guess.
3. **See when it went wrong.** Click or drag on **Errors over time** to keep a time range, or on **Latency** to keep the slow lines.
4. **Narrow it down.** Type `timeout`, `status>=500` or `service=payment` in the search box, and click levels on and off. Files over 50 MB search when you press Enter.
5. **Find what the failures share.** Type a field name under the charts and press **Top values**, then **Only** or **Hide** beside a value.
6. **Follow one request.** Click a line, then **Show whole trace**, to see which step was slow or failed first.
7. **Share it.** **Export lines** saves what is left and **Export CSV** saves the table for a spreadsheet; **Copy link to this view** gives a colleague with the same file the same view.

![The trace panel: a waterfall of five spans, two of them failed payment calls, and the lines of the trace below](docs/trace.png)

The [step-by-step guide](https://ragnar-lothbrok.github.io/tracesift/docs/guide.html) has more pictures, the keyboard keys and a table of what to do when something looks wrong.

## Architecture and design

tracesift is a static web page. It has no server of its own and no database. Everything in the diagram below, apart from the first download of the page, happens inside the browser on your computer.

### Architecture diagram

![Parts of tracesift: a static host sends the page files once; in the browser the page asks a background worker, which reads the log files, keeps an index in memory and a temporary copy of gzipped text](docs/architecture.svg)

What happens to one line of a file:

![When a file is opened each line is split off, parsed once and reduced to numbers in the index; later the index does the filtering and text is read again only for the rows that are left](docs/one-line.svg)

Both pictures are pages of [`docs/tracesift.drawio`](docs/tracesift.drawio), which opens in draw.io. They are drawn by `npm run diagrams`; if you edit the draw.io file by hand, export the pictures again and retire the script, because running it overwrites both.

There is no arrow from the browser back to a host: the page's content security policy is `default-src 'none'`, which forbids every connection, and a test fails if code that could send data is added.

| Part | What it does | Code |
| --- | --- | --- |
| Page | Controls, filters, the view link, and messages to and from the worker | `index.html`, `theme.css`, `style.css`, `src/main.js` |
| River, charts, table and panels | The strip showing where the kept lines are, error chart, latency histogram, the scrolling table, line and trace panels | `src/river.js`, `src/charts.js`, `src/virtual.js`, `src/format.js` |
| Background worker | Reads files, builds the index, runs searches, counts values, builds traces, exports | `src/worker.js` |
| File reading | Plain files in 4 MB pieces, gzip through a temporary copy, several files as one text, cutting into lines or the records of a JSON document | `src/source.js`, `src/records.js`, `src/lines.js` |
| Index | A few numbers per row, no text | `src/store.js` |
| Field handling | Guesses fields and reads times, levels and durations | `src/fields.js` |
| OTLP unpacking | Turns a batch line into one record per span, log record or metric data point | `src/otlp.js`, `src/rows.js` |
| Search and statistics | The search language, index filters, percentiles, chart buckets, top values | `src/query.js`, `src/stats.js`, `src/values.js` |
| Traces | Builds spans for the waterfall | `src/trace.js` |
| Export | JSONL lines or CSV rows | `src/export.js`, `src/csv.js` |
| View links | Writes and checks the text after the `#` | `src/view.js` |
| Made-up data | The two samples, test inputs and benchmark files | `src/synthetic.js` |
| Static host | Serves the files and nothing else; locally a small Node server | GitHub Pages, `tools/serve.mjs` |
| Build and release | Tests on Node 20, 22 and 24, then copies the page and docs to GitHub Pages | `.github/workflows/ci.yml` |
| Command line tools | Log generator, benchmark, docs tables, diagrams and screenshots | `tools/` |

### Main flows

Opening a file:

```mermaid
sequenceDiagram
  actor User
  participant Page as Page (main.js)
  participant Worker as Worker (worker.js)
  participant File as File on disk
  participant Index as Index (store.js)
  User->>Page: Choose or drop files
  Page->>Worker: open (the file handles)
  loop each 4 MB piece
    Worker->>File: read bytes
    File-->>Worker: bytes
    Worker->>Worker: split into lines, parse each once
    Worker->>Index: add position, length, time, duration, level, trace
    Worker-->>Page: progress
  end
  Note over Worker: Fields are guessed from the first 500 valid lines
  Worker-->>Page: counts, field choices, level totals
  Page->>Worker: query (no search text yet)
  Worker->>Index: filter and compute percentiles and chart buckets
  Worker-->>Page: count, latency, errors over time
  Page->>Worker: rows 0 to 100
  Worker->>File: read those lines again by position
  Worker-->>Page: rows to draw
  Page-->>User: charts and table
```

Searching and exporting:

```mermaid
sequenceDiagram
  actor User
  participant Page as Page (main.js)
  participant Worker as Worker (worker.js)
  participant Index as Index (store.js)
  participant File as File on disk
  User->>Page: Type a search and hide a level
  Page->>Worker: query (text and filters)
  Worker->>Index: keep rows that pass level, time, duration and trace filters
  Worker->>File: read the remaining lines again
  Worker->>Worker: test each line against the search
  Worker-->>Page: progress, then count and chart data
  Page-->>User: charts and table for the selection
  User->>Page: Export lines
  Page->>Worker: export
  Worker->>File: read the selected lines again
  Worker-->>Page: one blob of lines (or written straight to disk)
  Page-->>User: saved as a .jsonl or .csv file
```

### Data model

There is no database. The structures below live in the worker's memory while a file is open and are gone when the tab closes.

```mermaid
classDiagram
  class Store {
    mapping
    count
    bad
    blank
    noTime
    files
    traceNames
    add(offset, length, bytes)
    lineNumber(row)
    fileOf(row)
    batchOf(row)
  }
  class Row {
    offset float64
    length uint32
    time float64
    duration float64
    trace uint32
    level uint8
    flag uint8
    part uint32
  }
  class Mapping {
    roles time, level, message, trace, span, parent, duration, end, service
    unit
    timeIs
  }
  class Selection {
    rows Uint32Array
  }
  class Filters {
    levels
    badOnly
    time
    duration
    trace
    file
  }
  class View {
    query
    filters
    columns
    mapping
    sort
    file size and lines
  }
  class Trace {
    events
    spans
    start and end
  }
  class Span {
    id
    parent
    name
    service
    start and end
    measured
    level
    lines
    missingParent
  }
  Store "1" *-- "many" Row : one per line or record
  Store "1" --> "1" Mapping : indexed with
  Row "many" --> "0..1" Trace : trace number
  Selection "1" --> "many" Row : row numbers
  Filters ..> Selection : produces
  View "1" --> "1" Filters
  View "1" --> "1" Mapping
  Trace "1" *-- "many" Span
  Span "0..1" --> "many" Span : children
```

- **Store and Row.** The index is a set of typed arrays, one entry per row: 34 bytes, or 38 in a file with OTLP batches, where `part` says which record of its line a row is. A row is a line of the file, one record of a JSON document, or one span, log record or metric data point of an OTLP batch line. The text of a line is never kept; it is read from the file again by `offset` and `length`.
- **Mapping.** Which JSON field plays which role, the unit of the duration, and whether the time is when work started or finished.
- **Selection.** The row numbers left by the filters and the search, or nothing when every row is selected.
- **Trace and Span.** Built on request from the lines of one trace id, for the waterfall. Not stored.
- **View.** The search, filters, extra columns, field choices and order, as written into a view link, with the size and line count of the file. Which of several files is picked is not in it.

Where state is kept:

| State | Where | How long |
| --- | --- | --- |
| Index, selection, field choices | Worker memory | Until another file is opened or the tab closes |
| Search text, filters, extra columns | Page memory | The same |
| Decompressed text of a gzipped file | The browser's private storage for this site (OPFS), or memory up to 512 MB where that is not available | Deleted when another file is opened, or the next time a gzip file is opened |
| Light or dark theme | `localStorage`, key `tracesift-theme` | Until cleared |
| A view | The address, after `#view=`, only when you copy or open a view link | As long as the link exists |

Formats read and written:

| Format | Direction | Notes |
| --- | --- | --- |
| JSON Lines (`.jsonl`, `.ndjson`), UTF-8 | read | One JSON object per line; either line ending |
| One JSON array, or indented objects one after another | read | Recognised from the start of the file |
| Gzip of these | read | Recognised by content, not by name |
| OTLP JSON span, log and metric batches | read | One batch per line, unpacked into rows |
| JSON Lines | written | Export of the selected lines; a record from a batch or an indented file is written as its own line |
| CSV | written | The columns of the table, whole values |
| View link | read and written | JSON with version, search, filters, columns, order, field choices, and the file's size and number of lines, percent-encoded after `#view=` |

### Design decisions

- **No server.** Logs often may not leave the machine, so the page reads them locally and its content security policy blocks every connection.
- **A background worker does the reading.** The page stays responsive, and Cancel works while loading, searching, counting and exporting.
- **An index of numbers, not text.** 34 bytes a row lets a 1 GB file fit in memory; the cost is that showing or searching text means reading the file again.
- **Lines are split by byte.** In UTF-8 the line feed byte never sits inside a longer character, so pieces can be cut anywhere without damaging text.
- **Exact percentiles.** Every duration is in the index, so sorting the selection is affordable and no estimate is needed.
- **Gzip goes through a temporary copy.** A gzip file cannot be read from the middle, and lines must be read again later, so the decompressed text is kept in the browser's private storage while the file is open.
- **Bad lines are kept and counted.** A log viewer that drops lines quietly hides the very problem someone may be looking for.
- **OTLP batches are unpacked while indexing.** One row per span or record lets search, charts and the waterfall treat them like ordinary log lines.
- **Views travel after the `#`.** That part of an address is not sent to a server, and the link is made only on request, so searches do not pile up in browser history.
- **No dependencies and no build.** The browser loads the source files as they are, which keeps the project easy to read, audit and run.

## Requirements

To use it: a current Chromium-based browser such as Chrome or Edge. Firefox and Safari have the features it relies on, but it has not been tried in them.

To run your own copy or work on it: Node 20 or later. Nothing else.

## Quick start

1. Open the page and drop in a `.jsonl` or `.ndjson` file, or a gzipped one.
2. Check the **Fields** line at the top. It shows which fields were taken as time, level, trace id and so on. Open it to change them.
3. Search, click a level, or click or drag on a chart to narrow the lines. The charts and percentiles follow the filters.
4. Click a line, then **Show whole trace**. Or open the **Traces** tab to list the traces with the most errors or the longest duration.
5. **Export lines** saves what the filters left as a new `.jsonl` file.

To run your own copy, see [Run it locally](#run-it-locally). The [documentation](https://ragnar-lothbrok.github.io/tracesift/docs/) goes further into [log formats](https://ragnar-lothbrok.github.io/tracesift/docs/formats.html), [searching](https://ragnar-lothbrok.github.io/tracesift/docs/search.html) and [how it works](https://ragnar-lothbrok.github.io/tracesift/docs/how-it-works.html).

## Run it locally

You do not have to: the page linked above works as it is, and your files stay on your computer either way. Run your own copy if you want to work offline, pin a version, or change the code.

You need Git, Node 20 or later and a Chromium-based browser such as Chrome. There are no dependencies, so there is no install step and nothing to build.

1. Check your Node version. It should print `v20` or higher.

   ```bash
   node --version
   ```

2. Get the code.

   ```bash
   git clone https://github.com/ragnar-lothbrok/tracesift
   cd tracesift
   ```

3. Start the local server. It prints `tracesift is at http://localhost:4725/` and keeps running.

   ```bash
   npm start
   ```

4. Open `http://localhost:4725/` in the browser and press **Try the sample**. You should see the river, two charts and a table of 11,105 lines. There is no sign-in. The documentation pages are at `http://localhost:4725/docs/`.

If port 4725 is taken, pick another one. The server prints the address it is using.

```bash
npm start -- 4780
```

To run the tests, open a second terminal in the same folder. The summary at the end should say `fail 0`.

```bash
npm test
```

To stop the server, press Ctrl+C in the terminal where it is running. Nothing else is left running, and deleting the folder removes everything.

## Searching

| You type | You get lines where |
| --- | --- |
| `timeout` | the raw line contains "timeout", in any case |
| `"health check"` | the raw line contains that phrase |
| `status>=500` | the field `status` is 500 or more |
| `service=payment` | the field equals the value, in any case |
| `service==payment` | the field is exactly this text, capitals included |
| `path~/api` | the field contains the text |
| `user.id=42` | a nested field, or a key that has a dot in its name |
| `re:"after \d+s"` | the raw line matches the regular expression, in any case |
| `path=~^/api/v\d` | the field matches the regular expression, in any case |
| `-debug`, `-status=200` | the term does not match |
| `timeout OR status>=500` | either side holds |

Terms are combined with "and", and `OR` in capitals separates alternatives: `a b OR c` means both a and b, or c. To look for the word itself, write `"OR"`. The operators are `=`, `==`, `!=`, `~`, `=~`, `>`, `>=`, `<` and `<=`. Words are matched against the line as it is written in the file, so a character stored as `\u00e9` is not found by typing `é`; a field test finds it.

## Columns, top values and view links

Under the charts there is a box for a field name, which offers the fields seen at the start of the file and accepts any other name.

- **Add column** puts that field in the table. Up to 8 extra columns fit. Click a column's name for its top values, or the ✕ beside it to remove it.
- **Top values** reads the lines the filters left and counts the values of that field. It shows the 50 most common, how many lines lack the field, and how many bad lines were skipped. **Only** and **Hide** add an exact test such as `status=="502"` to the search box. Counting stops at 50,000 different values and the panel says so when that happens.
- **Copy link to this view** copies a link that holds the search, the level, time, duration and trace filters, the columns, the order and the field choices. Of the file it holds only the size and the number of lines, so the page can say when another file was opened with the link. A search you typed is part of it. Which of several files you picked is not. Someone who opens the link and then opens the same file sees the same view. The view travels after the `#` of the address, which browsers do not send to a server.

## Several files at once

Choose or drop several files together and they are read as one set of lines: one table, one pair of charts, and traces that follow a request from file to file. Plain and gzipped files can be mixed. The files are read in the order of their names, with numbers compared as numbers, so `app.log.2` comes before `app.log.10`. The Line column shows the file's place in that order and the line number inside the file, and hovering over the file summary at the top lists the order. To see lines from all files in the order things happened, click **Time** above the table. The **all files** list beside the levels keeps the lines of one file.

## Sorting, time and following a file

- Click **Time** or **Duration** above the table to sort by it, and again to turn it round. **Line** goes back to the order of the file. Lines without the value come last. An export keeps the order of the table.
- **Type a time range**, under the error chart, takes exact times. **Show local time** switches every time on the page to the clock of this computer; exports stay in UTC.
- **Follow file** looks at the file once a second and adds new lines, with the search and filters still in force. A last line that was only half written is read again. If the file gets shorter, as when a log is rotated, following stops and the page says so. The button appears for a single plain file with one object per line, in browsers that let a page read a file again: Chrome, Edge and others built on Chromium, not Firefox or Safari.

## Supported formats

One JSON object per line, in UTF-8, with either kind of line ending. A file that is one JSON array, or indented objects one after another, works too: each object becomes a row, its line number counts records instead of lines, and an item that is not an object counts as bad. Fields are guessed from the first 500 valid lines, looking no further than the first few megabytes.

If a field first appears later in the file, it is not guessed and is not in the lists under **Fields**. Type its name in the "Field not listed?" box there, press Enter, choose it for the right role, and press **Read again with these fields**. Searching does not depend on this: `name=value` works for any field in any line.

| Logger | Notes |
| --- | --- |
| pino, bunyan | numeric levels, `msg`, `responseTime`, `req.id` when there is no trace id |
| winston | `timestamp` with or without a zone, `level`, `message` |
| structlog and Python JSON logs | `event`, `levelname`, `levelno` |
| OpenTelemetry-style records | `traceId`, `spanId`, `parentSpanId`, `severityNumber`, nanosecond times, start and end times |
| anything else | pick the fields by hand |

Things worth knowing:

- Times are shown in UTC unless you press **Show local time**. A time written without a zone is read as UTC.
- If the name of the duration field does not say its unit, milliseconds are assumed and the Fields line says "assumed". Values such as `"1.5s"` carry their own unit.
- A line with a duration is taken to be written when the work finished, unless the time field is called something like `startTime`. This decides where bars sit in the waterfall, and you can change it under Fields.
- A nanosecond time written as text of 18 or more digits is read exactly, to the microsecond.
- When two fields could fill a role, the better name wins unless the other is present in more than twice as many lines.

### OTLP JSON files

A line that holds a `resourceSpans`, `resourceLogs` or `resourceMetrics` batch, as the OpenTelemetry Collector's file exporter writes it, is unpacked: every span, log record or metric data point becomes a row of its own. The row gets plain fields (`name`, `service`, `traceId`, `spanId`, `parentSpanId`, `status`, `kind`, `attributes`, `resource` and the times), so search, columns, top values and the waterfall work on them: `service=payment`, `attributes.http.status_code>=500`. A span has no level, so a span whose status is an error is shown as `error` and every other span as `info`. All rows from one batch share its line number, and the line panel says which record of the batch it shows. An export writes each selected record as a line of its own, in the unpacked form. A metric row has `name`, `metric` (its kind), `unit` and `value`, or `count`, `sum` and `buckets` for a histogram, so `name=queue.size value>100` works. The binary protobuf form of OTLP is not read.

## Bad lines

Lines that are not valid JSON, or are not an object, are counted and never dropped quietly. The "bad lines" button lists them with their line numbers, and clicking one shows the reason. Blank lines are skipped, and the number skipped is shown. Lines whose time could not be read stay in the table and are counted above the error chart.

## How it works

The diagrams are under [Architecture and design](#architecture-and-design). This part gives the detail.

A Web Worker reads the file in 4 MB pieces and splits them into lines by byte, so a character cut in half between two pieces is not damaged. For each line it keeps 34 bytes: position, length, time, duration, level, trace number and a flag (38 bytes in a file with OTLP batches, where a row also records which record of its line it is). It also keeps one copy of each distinct trace id. The text is not kept. When a line has to be shown, searched or exported, it is read from the file again.

**Percentiles are exact.** Every duration is in the index, so p50, p95 and p99 come from sorting all the values in the selection, with no sampling or sketching. The method is nearest rank: p95 is the smallest logged value that at least 95% of the values do not exceed. The histogram bars have equal width on a log scale.

**Gzip** cannot be read from the middle. The decompressed text is written to the browser's private storage for this site (OPFS) while it is indexed, and read back from there. It is deleted when you open another file. If you close the tab first, it is deleted the next time you open a gzip file here.

## Measured performance

Median of three runs with made-up logs of about 210 bytes a line, on 26 December 2026. The machine is a MacBook with an Apple M4 Max and 48 GB of memory, running macOS 15.7.9 and Chrome 159 (headless, new profile). Other programs were running, and the files were probably already in the system's disk cache, so a first read from a slow disk will take longer.

| | 100 MB, 475,267 lines | 1 GB, 4,753,594 lines | 100 MB as gzip (11.7 MB) |
| --- | --- | --- | --- |
| Open the file until the charts are drawn | 0.57 s | 5.68 s | 0.68 s |
| Search the text | 0.34 s | 3.08 s | 0.31 s |
| Search a field (`status>=500`) | 0.40 s | 4.05 s | 0.38 s |
| Hide one level | 0.01 s | 0.06 s | 0.01 s |
| Page memory, highest while loading | 210 MB | 552 MB | 258 MB |
| Page memory, highest in the whole run | 269 MB | 959 MB | 340 MB |

Page memory is the resident size of the Chrome process that runs the page, which is 104 MB before a file is opened (the page did not open its sample by itself then). The whole run is loading, two searches, an export, and opening the file a second time. The index itself is 162 MB for the 1 GB file, plus 864,170 trace ids.

These times are from before columns, several files and OTLP were added. On 2 January 2027 the code from before and after those additions was run in turns on the same 100 MB file: averaged over five runs each, indexing took 0.94 s of processor time before and 0.96 s after, a field search 0.70 s and 0.71 s. The 1 GB file was opened again that day with the same percentiles as before, on a machine too busy for its times to mean anything.

To repeat this you need Node 22 or later and Google Chrome:

```bash
npm run generate -- 1GB big.jsonl
npm run bench -- big.jsonl
```

The script looks for Chrome in its usual place on macOS. Anywhere else, give the path: `CHROME=/path/to/chrome npm run bench -- big.jsonl`.

## Limits

- 1 GB is the largest file tested. The index grows with the number of lines, not the size of the file, so many short lines cost more memory than a few long ones.
- A text or field search reads the file again, which takes seconds on a big file. Level, time, duration and trace filters use the index and are much quicker. For files over 50 MB, a search starts when you press Enter.
- Searching lines with a lot of non-ASCII text uses more memory in Chrome, because its text decoder releases short strings slowly.
- Gzip needs free disk space for the decompressed text. Without private storage, for example in some private windows, decompressed text over 512 MB is refused.
- An export over 256 MB is written straight to the file you choose in Chrome and Edge. Other browsers put it together first, which needs room for a second copy.
- A single line over 32 MB counts as a bad line. The trace view uses the first 50,000 lines of a trace and draws 1,000 spans at a time.
- Following works on one plain file, in browsers built on Chromium.
- Sorting by time holds every row number once more in memory, and scrolling a sorted table reads from all over the file.
- In an indented file the Line column counts records, not lines of the file.
- Extra columns and top values read the lines again, like a text search, so top values takes as long as a search on a big file.
- A view link compares only the size and number of lines of the file, not its content.
- The automated browser tests use Chrome. The main features were also checked by script in Firefox 162 and in WebKit 27.2, the engine of Safari, but not in Safari itself. An older browser needs module workers and `DecompressionStream`.

## Development

Start with [Run it locally](#run-it-locally). The project has no dependencies, neither to run nor to develop, so there is no `npm install` step, no lockfile and no build. The browser loads the files in `src` as they are, so after editing a file you only reload the page. Only the benchmark needs a newer Node, version 22.

### Tests

`npm test` runs the unit tests, which finish in a few seconds. They cover extra columns, top values and the filters they produce, view links (including damaged ones), several files with every kind of line ending, OTLP batches, gzip files in one or several parts, line splitting (pieces cut at every possible place, characters of several bytes, both line endings, a missing final newline), bad lines, field detection for each supported logger, percentiles against known answers, search, the waterfall, and reading lines back from a file. Two more groups guard the project itself: one fails if code that could send data anywhere is added, and one fails if the documentation pages disagree with the code.

`npm run test:browser` opens the page in a real Chrome and uses it: both samples, search, levels, chart filters, columns, top values, traces, several files with gzip among them, a damaged gzip file, a JSON array, sorting, following a growing file, view links, cancel, export, the keyboard and phone width. It also checks that the page asks for nothing but its own files and logs no errors. It needs Node 22 or later and Chrome, and takes under a minute.

GitHub Actions runs the unit tests on Node 20, 22 and 24 and the browser tests in Chrome for every push, then publishes the app and the documentation. `npm run bench` measures time and memory and is run by hand.

### Configuration

There is no configuration file and there are no settings to keep. The only knobs are:

| What | How |
| --- | --- |
| Port of the local server | `npm start -- 4780` |
| Chrome used by the browser tests, benchmark and screenshots | `CHROME=/path/to/chrome npm run test:browser` |
| Light or dark theme | the Theme button; the choice is remembered in the browser |

### Project layout

```
index.html, style.css   the page
theme.css               colours, type, spacing and motion, shared with the docs
robots.txt, sitemap.xml   for search engines
src/main.js             the page's behaviour; talks to the worker
src/worker.js           runs in the background: indexing, search, export
src/lines.js            splits bytes into lines
src/records.js          tells line files from JSON documents and cuts those into records
src/export.js, csv.js   what is saved
src/fields.js           field guessing; reading times, levels and durations
src/store.js            the per-line index
src/otlp.js             unpacks OTLP batches into plain records
src/rows.js             turns a line, or one record of a batch, into a table row
src/values.js           counts the values of a field
src/view.js             writes and reads view links
src/query.js            the search language and index filters
src/stats.js            percentiles, histogram, chart buckets and the river's heaps
src/trace.js            builds spans for the waterfall
src/source.js           reading plain and gzipped files
src/river.js, charts.js, virtual.js, format.js   drawing, the scrolling table, number formats
src/synthetic.js        made-up logs for the sample, the tests and the benchmark
test/                   unit tests
test/browser/           tests that drive the page in Chrome
tools/                  local server, log generator, benchmark, docs tables, diagrams, screenshots
docs/                   documentation pages, diagrams and screenshots
```

### What is real and what is made up

Everything in the app is the real thing: there are no stand-ins, mock services or placeholder features. The only invented part is the data. The samples behind "Try the sample" and "Try the OTLP sample", the test inputs and the benchmark files all come from `src/synthetic.js`, which makes up logs for an imaginary shop.

## Decisions made for the owner to confirm

These were choices with more than one reasonable answer. The cautious one was built; each can be changed.

1. **Order of several files: by name, not by time.** Files are read in name order with numbers compared as numbers, and lines keep their order inside each file. Nothing is sorted by time across files. For logs rotated as `app.log.1`, `app.log.2`, where a higher number is older, this puts newer lines first. The charts and time filters are unaffected, because they go by each line's time. Sorting all lines by time was left out because it would break the match between table order and file order that line numbers and exports rely on.
2. **OTLP shapes: spans and logs in JSON only.** `resourceSpans` and `resourceLogs` batches are unpacked, with the camelCase names of the OTLP JSON encoding, the snake_case names some tools write, and the older `instrumentationLibrarySpans` grouping. Since January 2027 `resourceMetrics` batches are too. Protobuf files are not. A batch with no spans or records stays one ordinary line.
3. **Failed spans count as errors.** Spans have no level, so a span with an error status is given the level `error`, and all others `info`, to make the error chart useful for span files.
4. **View links are made on request.** The address bar is not rewritten as you type, so searches do not pile up in the browser's history. A link exists only when you press the button.
5. **Top values counts at most 50,000 different values** of a field, to bound memory on fields such as request ids. The panel says when the limit was reached.
6. **A new operator, `==`,** matches text exactly. The top values buttons need it; `=` still ignores case as before.
7. **Field guessing prefers the more common field.** A better-named field no longer wins if another candidate appears in more than twice as many sampled lines. This was needed for files that mix batches and ordinary lines, and can change the guess for other mixed files.
8. **The page opens with its sample already searched.** A first visit shows the tool working on made-up data instead of an empty form. Opening a real file replaces it, and a link with a saved view does not load it.

## Contributing

Changes are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up, test and propose one.

## Similar tools

- [jsonlviz](https://github.com/hancengiz/jsonlviz) is a good JSONL viewer with facets, a time histogram, and live tail through its command line tool. When checked in December 2026 it kept every parsed line in memory, and had no trace view or percentiles.
- [log2trace-ui](https://github.com/rukpet/log2trace) is a web component with several trace views, from waterfall to flame graph and sequence diagram. It also has trace statistics with latency percentiles. You put it in your own page and give it the data as JSON, and its trace views go well beyond this one.

tracesift is for the case in between: a file too big to load whole, where you want to go from an error spike or a slow percentile to the trace behind it.

## Licence

[MIT](LICENSE)
