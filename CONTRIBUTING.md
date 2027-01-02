# Contributing to tracesift

Thanks for wanting to help. tracesift is open source under the [MIT licence](LICENSE), and changes from anyone are welcome. By sending a change you agree that it is offered under the same licence.

## What you need

- Node 20 or later. Node 22 or later for the browser tests and the benchmark.
- A Chromium-based browser such as Chrome.
- Git.

There are no dependencies, so there is nothing to install after cloning and no build step.

## Set up

```bash
git clone https://github.com/ragnar-lothbrok/tracesift
cd tracesift
npm start
```

Open http://localhost:4725/ and press "Try the sample". The browser loads the files in `src` directly, so after editing a file you only need to reload the page. The documentation pages are at http://localhost:4725/docs/.

## Tests

Start with the unit tests:

```bash
npm test
```

It runs the unit tests in `test/` with Node's own test runner and takes a few seconds. It includes two checks on the project itself: that no code able to send data has been added, and that the documentation pages agree with the code.

If you changed the page or the worker, run the browser tests too. They need Node 22 or later and Chrome (set `CHROME=/path/to/chrome` if it is not found):

```bash
npm run test:browser
```

They cannot judge how things look, so check your change by hand as well:

- Load the sample and use the part you changed.
- Look at it in light and dark (the Theme button) and at phone width.
- Keep the browser console open. It should stay empty.

If your change could affect speed or memory, measure before and after:

```bash
npm run generate -- 100MB big.jsonl
npm run bench -- big.jsonl
```

The benchmark starts its own headless Chrome with an empty profile. Generated files are ignored by Git; delete them when you are done.

## Where things are

- `index.html`, `style.css`: the page.
- `theme.css`: every colour, font, space and duration, for the app and the docs. Change them here only; a test checks the contrast of both themes.
- `src/main.js`, `charts.js`, `virtual.js`, `format.js`: what runs in the page.
- `src/worker.js`, `source.js`: what runs in the background worker, and reading files.
- `src/lines.js`, `records.js`, `csv.js`, `fields.js`, `store.js`, `query.js`, `stats.js`, `trace.js`, `synthetic.js`: plain logic with no browser features, which is why the tests can run it in Node. Keep it that way.
- `test/`: one test file per area.
- `tools/`: the local server, the log generator, the benchmark and the docs table script.
- `docs/`: the documentation site, plain HTML and CSS.

## Conventions

Code:

- Plain JavaScript modules. No dependencies, no build step, no framework. Please do not add a package; if you think one is needed, open an issue first.
- Two spaces, single quotes, semicolons. Match the code around you.
- Comments say why, not what.
- Build page elements with the `el()` helper and set text as text. Never use `innerHTML`: log files contain whatever their writer put in them.
- The app must not make network requests. A test enforces this.
- Wording on the page is plain and short. Say what happened and what the reader can do.
- Never drop data quietly. If something cannot be read or shown, count it and say so.

Tests:

- New logic comes with tests. A bug fix comes with a test that fails without the fix.
- Do not loosen or remove a test to make a change pass. If a test is wrong, say why in the pull request.

Documentation:

- If behaviour changes, update `README.md` and the page under `docs/` that describes it.
- The field and level tables in `docs/formats.html` are generated. After changing the recognised names in `src/fields.js`, run `node tools/docs-tables.mjs`.
- Search examples in `docs/search.html` are run by the tests. Add a row for a new operator.
- Publish only numbers you measured, and say on what machine and browser.

Commits:

- One line that says what changed, in plain English, starting with a capital letter and without a full stop. For example: "Make Cancel work for gzip files".
- No prefixes or tags. One logical change per commit.

## Proposing a change

1. For anything larger than a small fix, open an issue first and describe what you want to do. It saves you work if the idea does not fit.
2. Fork the repository and make a branch from `main`.
3. Make the change, with tests and documentation.
4. Run `npm test` and check the page by hand as described above.
5. Open a pull request. Say what the change does, why, and how you checked it. Add a screenshot if the page looks different.

A reviewer will look at these things:

- The tests pass on Node 20, 22 and 24. GitHub Actions runs them on every pull request.
- The change does what it says, and the edge cases are covered: empty files, bad lines, very long lines, missing fields.
- Memory still does not grow with the size of the file. Nothing keeps line text for every line.
- No dependency, no network request and no `innerHTML` was added.
- The page still works in light and dark and at phone width.
- The documentation matches the behaviour.

## Sample data

Use invented data only, in tests, examples, issues, screenshots and pull requests.

- Never commit or attach a real log file, even a short one. Logs carry names, addresses, tokens and internal host names more often than people expect.
- To show a problem with your own logs, write a few made-up lines that have the same shape, or change `src/synthetic.js` to produce them.
- Never commit passwords, keys, tokens or `.env` files.
- Screenshots must show the built-in sample or other made-up data.

## Reporting a bug

Open an issue with what you did, what you expected, what happened, and your browser and its version. A few made-up lines that reproduce the problem help most. If the bug could expose someone's data, please report it privately through the repository's "Report a vulnerability" option if it is available, rather than in a public issue.
