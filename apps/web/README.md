# Caserra Web

React + TypeScript + Vite front end for Caserra. Pages for projects,
suites, test cases, and runs, talking to the API over HTTP.

## Run it

```sh
npm install          # from the repo root
npm run dev -w apps/api   # API on http://127.0.0.1:3001 (one terminal)
npm run dev -w apps/web   # web on http://localhost:5173 (another terminal)
```

Or from this folder: `npm install && npm run dev`. The Vite dev server
proxies `/api` to the API on port 3001, so no extra config is needed.

To point the web app at an API on another host, build with
`VITE_API_URL=http://host:3001 npm run build -w apps/web`.

## Build

```sh
npm run build -w apps/web
```

The static output lands in `apps/web/dist/` and can be served by any
static file server.
