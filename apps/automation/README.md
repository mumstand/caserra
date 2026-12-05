# Caserra automation specs

Playwright specs that Caserra's local runner executes. Only specs in this
folder are ever run by Caserra — the API takes a suite id only and never
accepts a spec path from the client.

## Run the specs by hand

```sh
npx playwright test        # from this folder
```

## Install the browser

```sh
npx playwright install chromium
```

The runner degrades gracefully if the browser is missing: the automation
run is marked `failed` with a clear error instead of crashing the API.

## Layout

- `specs/demo.spec.ts` — two deterministic tests against a local fixture
  page (`specs/fixtures/example.html`), linked from the first two demo
  cases in the seed data. The fixture keeps the demo suite network-free:
  this VM's egress proxy refuses Chromium CONNECT tunnels (curl works,
  Chromium does not), so an external page could never be deterministic
  here.
- `specs/caserra-ui.spec.ts` — one smoke test against the Caserra web UI
  itself. It skips when the web UI is not reachable, so it never fails a
  run just because the UI is down.
- `playwright.config.ts` — JSON reporter (`test-results/report.json`),
  screenshots only on failure, one worker.
