# tracesift

A web page for exploring large JSON log files. Open a file, filter it, see when errors happened and how slow things were, and follow one trace id through a waterfall.

**Use it: https://ragnar-lothbrok.github.io/tracesift/** (press "Try the sample" to look around)

The file is read on your own computer. Nothing is uploaded, and there is no server behind the page.

![The sample file open in tracesift, with an error chart, a latency histogram and the table of lines](docs/screenshot.png)

## Quick start

1. Open the page and drop in a `.jsonl` or `.ndjson` file, or a gzipped one.
2. Check the **Fields** line at the top. It shows which fields were taken as time, level, trace id and so on. Open it to change them.
3. Search, click a level, or click or drag on a chart to narrow the lines. The charts and percentiles follow the filters.
4. Click a line, then **Show whole trace**. Or open the **Traces** tab to list the traces with the most errors or the longest duration.
5. **Export lines** saves what the filters left as a new `.jsonl` file.

To run your own copy, see [Development](#development).

## Searching

| You type | You get lines where |
| --- | --- |
| `timeout` | the raw line contains "timeout", in any case |
| `"health check"` | the raw line contains that phrase |
| `status>=500` | the field `status` is 500 or more |
| `service=payment` | the field equals the value, in any case |
| `path~/api` | the field contains the text |
| `user.id=42` | a nested field, or a key that has a dot in its name |
| `-debug`, `-status=200` | the term does not match |

Terms are combined with "and". The operators are `=`, `!=`, `~`, `>`, `>=`, `<` and `<=`. Words are matched against the line as it is written in the file, so a character stored as `\u00e9` is not found by typing `é`; a field test finds it.

## Supported formats

One JSON object per line, in UTF-8, with either kind of line ending. Fields are guessed from the first 500 valid lines, looking no further than the first few megabytes.

If a field first appears later in the file, it is not guessed and is not in the lists under **Fields**. Type its name in the "Field not listed?" box there, press Enter, choose it for the right role, and press **Read again with these fields**. Searching does not depend on this: `name=value` works for any field in any line.

| Logger | Notes |
| --- | --- |
| pino, bunyan | numeric levels, `msg`, `responseTime`, `req.id` when there is no trace id |
| winston | `timestamp` with or without a zone, `level`, `message` |
| structlog and Python JSON logs | `event`, `levelname`, `levelno` |
| OpenTelemetry-style records | `traceId`, `spanId`, `parentSpanId`, `severityNumber`, nanosecond times, start and end times |
| anything else | pick the fields by hand |

Things worth knowing:

- Times are shown in UTC. A time written without a zone is read as UTC.
- If the name of the duration field does not say its unit, milliseconds are assumed and the Fields line says "assumed". Values such as `"1.5s"` carry their own unit.
- A line with a duration is taken to be written when the work finished, unless the time field is called something like `startTime`. This decides where bars sit in the waterfall, and you can change it under Fields.
- OTLP export files, where one line holds a `resourceSpans` or `resourceLogs` batch, are not unpacked.

## Bad lines

Lines that are not valid JSON, or are not an object, are counted and never dropped quietly. The "bad lines" button lists them with their line numbers, and clicking one shows the reason. Blank lines are skipped, and the number skipped is shown. Lines whose time could not be read stay in the table and are counted above the error chart.

## How it works

A Web Worker reads the file in 4 MB pieces and splits them into lines by byte, so a character cut in half between two pieces is not damaged. For each line it keeps 34 bytes: position, length, time, duration, level, trace number and a flag. It also keeps one copy of each distinct trace id. The text is not kept. When a line has to be shown, searched or exported, it is read from the file again.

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

Page memory is the resident size of the Chrome process that runs the page, which is 104 MB before a file is opened. The whole run is loading, two searches, an export, and opening the file a second time. The index itself is 162 MB for the 1 GB file, plus 864,170 trace ids.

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
- Gzip files made of several parts joined together, such as `cat a.gz b.gz`, are only partly read, and the page says so. Decompress those first.
- An export is put together as a browser blob before it is saved, so a very large one needs room for a second copy.
- A single line over 32 MB counts as a bad line. The trace view uses the first 5,000 lines of a trace and draws up to 1,000 spans.
- The file is not followed as it grows, and only one file can be open at a time.
- Tested in Chrome only. It needs module workers, `DecompressionStream` and OPFS, which current Firefox and Safari also have, but it has not been tried there.

## Development

You need Node 20 or later. The project has no dependencies, neither to run nor to develop, so there is no `npm install` step, no lockfile and no build. The browser loads the files in `src` as they are.

```bash
git clone https://github.com/ragnar-lothbrok/tracesift
cd tracesift
npm start        # then open http://localhost:4725/
npm test
```

`npm start` keeps running until you press Ctrl+C. For another port, use `npm start -- 8000`. Only the benchmark needs a newer Node, version 22.

The unit tests cover line splitting, field detection, percentiles, search and the waterfall. GitHub Actions runs them on Node 20, 22 and 24 for every push, then publishes the page. The page itself has no automated browser tests; it is checked by hand.

## Similar tools

- [jsonlviz](https://github.com/hancengiz/jsonlviz) is a good JSONL viewer with facets, a time histogram, and live tail through its command line tool. When checked in December 2026 it kept every parsed line in memory, and had no trace view or percentiles.
- [log2trace-ui](https://github.com/rukpet/log2trace) is a web component with several trace views, from waterfall to flame graph and sequence diagram. It also has trace statistics with latency percentiles. You put it in your own page and give it the data as JSON, and its trace views go well beyond this one.

tracesift is for the case in between: a file too big to load whole, where you want to go from an error spike or a slow percentile to the trace behind it.

## Licence

MIT
