# Contributing to Bellmark

Use Node 24.22.3 or later in the 24 series, npm and Python 3.11 or newer. Tests use temporary stores and synthetic accounts. You can run the whole suite without Discord or Twilio credentials.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build
```

## Choose a starting point

| Change | Code | Focused test |
| --- | --- | --- |
| Discord controls and command handling | [src/discord](src/discord) | `node --test tests/discord/*.test.js` |
| Date parsing, repeats, delivery or cleanup | [src/reminders](src/reminders) | `node --test tests/reminders/*.test.js` |
| Phone enrollment and cost limits | [src/phone](src/phone) | `node --test tests/phone/*.test.js` |
| Sign-in, API or calendar | [src/web](src/web) and [static](static) | `node --test tests/web/*.test.js` |
| Public verification | [tools](tools) | `node --test tests/release/*.test.js` |

The [walkthrough](docs/architecture.md) follows a message from selection to delivery. Use fake clocks and carrier responses in new tests. For changes to Discord payloads, add a test proving which fields remain inaccessible. For paid delivery, cover retries, duplicate submissions, expired consent and work cancelled while a request is in flight.

## Browser files

Run `npm run build:web` to assemble the pages in `dist/static`. A local preview of the signed-out home page can be served with `python3 -m http.server --bind 127.0.0.1 --directory dist/static 8080`. Authenticated routes and live delivery need the host services described in [operations](OPERATIONS.md).

The [calendar](static/calendar) is split by task. The build joins its scripts in the order declared in [tools/assets.py](tools/assets.py). The offline tests load this same output. Keep visible text in HTML or assign it using text nodes. Keep reminder contents out of URLs, diagnostics, examples and test snapshots.

## Before opening a change

- Add new runtime files to the explicit list in [tools/build.py](tools/build.py). Keep credentials, private deployment configuration and databases out of the release.
- Use `npm run format` and `npm run format:check` for the JS, JSON, CSS and HTML. These commands use a pinned Prettier version through npm. Keep changes to unrelated files out of the patch.
- Run the full tests and build again. Check the compiled pages at narrow and wide widths. Ensure keyboard navigation and reduced motion still work.
- Report security or privacy concerns through [SECURITY.md](SECURITY.md). Please use synthetic examples in public discussions.
