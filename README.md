# Caserra

Open-source test case management for small QA teams.

Caserra ties together the three things a small QA team juggles every day:
test case authoring, execution runs with pass/fail tracking, and linking
results back to requirements and automation runs. It is built from real QA
work: test cases that live scattered across Jira tickets, Squash suites, and
Playwright repos, with no simple tool holding them together.

> Status: early. The repository is new and v0.1 is not released yet.
> See [docs/roadmap.md](docs/roadmap.md) for what comes first.

## What it will do

- **Author test cases** — steps, expected results, priority, and
  preconditions, organised by suite and linked to a requirement or story.
- **Run executions** — record pass, fail, blocked, and skipped per case,
  with notes and evidence attached to each result.
- **Track coverage** — see at a glance which cases exist, which ran, and
  what is still untested for a release.
- **Link automation** — connect execution results to Playwright runs so a
  manual case and its automated twin share one history.
- **Import and export** — bring in cases from CSV and spreadsheets instead
  of retyping them.

## Tech stack (planned)

- TypeScript throughout
- Web UI: React + Vite
- API: Node.js + Fastify
- Storage: SQLite for small self-hosted setups
- Tests: Playwright for end-to-end, Vitest for unit tests

The stack is a starting decision, not a promise. It changes if a milestone
proves it wrong.

## Quickstart

There is no runnable app yet. The first milestone is the project skeleton
and the data model for test cases and runs. Until then, this repo holds the
vision, the roadmap, and the contribution guide.

## Contributing

Small QA teams are the audience, so small contributions count: a typo fix,
a clearer error message, a missing test. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before your first pull request.

## License

MIT. See [LICENSE](LICENSE).
