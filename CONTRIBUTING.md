# Contributing

Bug reports and small, focused pull requests are welcome. For anything larger, open an issue first so we can agree on the approach.

## Set up

```
npm ci
```

## Before you open a pull request

```
npm run lint
npm run typecheck
npm run build
npm test
```

CI runs the same commands. A bug fix should come with a test that fails without it.

Commit the rebuilt `dist/flakewatch.js` with your change. The GitHub Action runs that file directly, and CI checks that it matches the source.

Support for another report format needs a fixture made by the real tool, in `test/fixtures`.
