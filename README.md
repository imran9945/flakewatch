# Flakewatch

Finds flaky tests by reading the test reports your CI already makes, and tells them apart from tests that are really broken.

[![CI](https://github.com/imran9945/flakewatch/actions/workflows/ci.yml/badge.svg)](https://github.com/imran9945/flakewatch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1c3a33)](LICENSE)

**[See a sample report](https://imran9945.github.io/flakewatch/)** made from an invented test suite

![Each test drawn like a seismograph: flat while it passes, a dip for a failure, a full swing when it passed and failed on one commit](docs/screenshots/report.png)

It works with pytest, Jest, Vitest, Playwright, Maven, Go and anything else that writes JUnit XML. There is no server and no account, and nothing leaves your CI.

## The problem

A flaky test fails for no reason in the code. People learn to press "re-run", and one day they re-run a real bug.

The usual fix, automatic retries, hides the evidence. Flakewatch keeps it: every attempt at every test, one line per run, in a file you own.

## How it decides

| Verdict        | Rule                                                                      | What to do                                           |
| -------------- | ------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Flaky**      | Passed and failed on the same commit                                      | Fix it or quarantine it. The code can't be the cause |
| **Broken**     | Failed on every recent commit, three or more in a row, or never recovered | Look at the commit it names                          |
| **Suspicious** | Keeps switching, but never on one commit                                  | Turn on retries to get proof                         |
| **Steady**     | None of these                                                             | Nothing                                              |

"Same commit, two answers" is the only rule that calls a test flaky. A high failure rate on its own is not proof, so it is never reported as one.

The headline, "3 flaky tests trip 36% of runs", combines the tests. Three that fail 19%, 14% and 8% of the time don't sound bad alone.

## Use it in GitHub Actions

```yaml
- run: npx playwright test # with retries on, and the JUnit or JSON reporter
- uses: imran9945/flakewatch@main
  if: always()
  with:
    reports: results/*.xml
```

The report appears in the job summary. History is kept in the Actions cache, so there is nothing to set up. GitHub drops a cache that nobody has used for a week, so commit the history file instead if you need it for longer.

This repository [watches its own tests](https://github.com/imran9945/flakewatch/actions/workflows/ci.yml) this way.

## Use it anywhere else

You need Node 22 or newer. The built file runs on its own, with nothing to install.

```
git clone https://github.com/imran9945/flakewatch.git
node flakewatch/dist/flakewatch.js add results/*.xml --commit "$(git rev-parse HEAD)"
node flakewatch/dist/flakewatch.js report --html flaky.html
```

### Stop flaky tests from blocking a merge

`check` reads the newest reports and exits with 1 only if a test failed that isn't already known to be flaky.

```
$ flakewatch check results/*.xml
FAILED   cart.spec.ts > adds an item
EXCUSED  checkout.spec.ts > pays with a saved card (known to be flaky)
```

A flaky test that then fails on three commits in a row counts as broken and is no longer excused.

| Option                          | Meaning                                           |
| ------------------------------- | ------------------------------------------------- |
| `--history <file>`              | Where runs are kept (`.flakewatch/history.jsonl`) |
| `--commit`, `--run`, `--branch` | Read from GitHub's variables when they exist      |
| `--keep <n>`                    | Runs to keep (300)                                |
| `--only <branch>`               | Report on one branch                              |
| `--html`, `--json`, `--summary` | Where the report goes                             |

## How it fits together

```mermaid
flowchart LR
  A["JUnit XML"] --> P["parse"]
  B["Playwright JSON"] --> P
  P --> H["history.jsonl<br>one line per run"]
  H --> N["analyse"]
  N --> R["text, HTML, JSON,<br>job summary"]
  N --> C["check<br>exit code"]
```

| Path             | What it holds                                   |
| ---------------- | ----------------------------------------------- |
| `src/parse.ts`   | Turns each report format into attempts          |
| `src/history.ts` | Reads and writes the history file               |
| `src/analyse.ts` | Verdicts, rates, and grouping of similar errors |
| `src/report.ts`  | Every kind of output                            |
| `action.yml`     | The GitHub Action                               |

Errors that differ only in a number, path, id or time are grouped, so "Timeout 5012ms" and "Timeout 4998ms" are one problem.

A cancelled job can't damage the history: a new file is written beside the old one, then swapped in. If a line is damaged some other way, only that run is lost.

## Tests

```
npm ci
npm run build
npm test
```

The pytest and Playwright fixtures in `test/fixtures` were made by the real tools, not typed by hand. The Maven one follows Surefire's documented format. A property-based test checks that the order runs arrive in never changes a verdict.

## Limits

- Without retries or re-runs there is never proof, so tests can only reach "suspicious".
- A renamed test starts a new history.
- Two jobs that finish at the same moment each save their own cache, and the next run sees only one of them.

## Contributing and licence

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems [privately](SECURITY.md). [MIT licence](LICENSE).

A personal project by [Muhammad Imran](https://github.com/imran9945).
