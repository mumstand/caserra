# Contributing to Caserra

Caserra is for small QA teams, so small contributions count.

## How to help

- Fix a typo or a confusing sentence in the docs.
- Open an issue for a bug, with steps to reproduce it.
- Pick an open issue, discuss the approach first if it changes behaviour,
  then open a pull request.

## Pull requests

- Keep the change small and focused on one thing.
- Describe what changed and why, and how you tested it.
- Add or update tests for behaviour changes.
- Do not commit secrets, credentials, or `.env` files.

## Development

Requires Node.js 22 or later and PostgreSQL (the first command starts it
in Docker). From the repository root:

```sh
docker compose up -d db
npm install
npm run seed     # demo data (skips if the database already has a project)
npm run dev:api  # API on http://127.0.0.1:3001
npm run dev:web  # web UI on http://localhost:5173 (another terminal)
npm run test     # API tests (Vitest, against PostgreSQL)
npm run build    # build the API and the web app
```

Docs live in `docs/`; if you change behaviour, update the worked
examples there in the same pull request and re-run the commands you
touched.

## Code style

- Database: plain SQL through `apps/api/src/db.ts`. A check and the write
  that depends on it belong in one `db.tx()`. Change the schema with a new
  numbered file in `apps/api/migrations/`, listed in `db.ts`; never edit a
  released one.
- TypeScript throughout; keep functions short and named for what they do.
- Write error messages a tired tester can act on: what failed, where,
  and what to do next.

## Questions

Open an issue. There are no silly questions while the project is young.
