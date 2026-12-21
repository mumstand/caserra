# Caserra documentation

Caserra is a local test case management tool for a small QA team: author
test cases by suite, run them manually with evidence, and run linked
Playwright tests from the same suite.

- [Getting started](getting-started.md) — install, seed the demo, and a
  worked example from project to completed run.
- [Automation](automation.md) — link a case to a Playwright test, run it
  from Caserra, and read the results and evidence.
- [API](api.md) — the HTTP API with copy-paste `curl` examples.
- [Roadmap](roadmap.md) — milestones toward v0.1 and what is out of scope.
- [Product requirements (PRD)](prd.md) — problem, users, numbered
  requirements with shipped / v0.1 / proposed status, and the v0.1
  exit criteria.
- [System architecture](architecture.md) — components, deployment,
  data model, key flows, security model, and trade-offs, with diagrams.

Component notes live next to the code: [`apps/api`](../apps/api/README.md),
[`apps/web`](../apps/web/README.md), and
[`apps/automation`](../apps/automation/README.md).

> Caserra has no authentication or multi-user permissions yet and the API
> binds to `127.0.0.1` by default. Treat it as a local, single-team tool:
> do not expose it to a network you do not trust.
