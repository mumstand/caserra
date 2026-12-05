import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getDb } from "./db.js";
import { summarizeResults, type ResultStatus } from "./summary.js";

const PRIORITIES = ["low", "medium", "high"] as const;
const RESULT_STATUSES: ResultStatus[] = ["passed", "failed", "blocked", "skipped"];

type Priority = (typeof PRIORITIES)[number];

interface TestCaseRow {
  id: number;
  suite_id: number;
  title: string;
  description: string;
  priority: Priority;
  preconditions: string;
  steps: string;
  expected_result: string;
  requirement_link: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

function parseSteps(row: TestCaseRow) {
  let steps: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.steps);
    if (Array.isArray(parsed)) steps = parsed.filter((s): s is string => typeof s === "string");
  } catch {
    steps = [];
  }
  const { steps: _raw, ...rest } = row;
  return { ...rest, steps };
}

function notFound(reply: FastifyReply, what: string) {
  return reply.code(404).send({ error: `${what} not found` });
}

function badRequest(reply: FastifyReply, message: string) {
  return reply.code(400).send({ error: message });
}

function requireFields(
  reply: FastifyReply,
  body: Record<string, unknown>,
  fields: string[],
): boolean {
  for (const f of fields) {
    const v = body[f];
    if (typeof v !== "string" || v.trim() === "") {
      badRequest(reply, `Field '${f}' is required`);
      return false;
    }
  }
  return true;
}

export function registerRoutes(app: FastifyInstance): void {
  const db = getDb();

  app.get("/health", async () => ({ ok: true }));

  // ---- Projects -----------------------------------------------------------
  app.get("/api/projects", async () => {
    return db.prepare("SELECT * FROM projects ORDER BY id").all();
  });

  app.post("/api/projects", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!requireFields(reply, body, ["name"])) return;
    const { lastInsertRowid } = db
      .prepare("INSERT INTO projects (name, description) VALUES (?, ?)")
      .run(body.name as string, (body.description as string | undefined) ?? "");
    return reply
      .code(201)
      .send(db.prepare("SELECT * FROM projects WHERE id = ?").get(lastInsertRowid));
  });

  app.get("/api/projects/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(Number(req.params.id));
    if (!row) return notFound(reply, "Project");
    return row;
  });

  // ---- Suites ------------------------------------------------------------
  app.get(
    "/api/projects/:id/suites",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const project = db
        .prepare("SELECT * FROM projects WHERE id = ?")
        .get(Number(req.params.id));
      if (!project) return notFound(reply, "Project");
      return db
        .prepare("SELECT * FROM suites WHERE project_id = ? ORDER BY id")
        .all(Number(req.params.id));
    },
  );

  app.post(
    "/api/projects/:id/suites",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const project = db
        .prepare("SELECT * FROM projects WHERE id = ?")
        .get(Number(req.params.id));
      if (!project) return notFound(reply, "Project");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!requireFields(reply, body, ["name"])) return;
      const { lastInsertRowid } = db
        .prepare("INSERT INTO suites (project_id, name, description) VALUES (?, ?, ?)")
        .run(Number(req.params.id), body.name as string, (body.description as string | undefined) ?? "");
      return reply
        .code(201)
        .send(db.prepare("SELECT * FROM suites WHERE id = ?").get(lastInsertRowid));
    },
  );

  app.get("/api/suites/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
    if (!row) return notFound(reply, "Suite");
    return row;
  });

  app.get(
    "/api/suites/:id/runs",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
      if (!suite) return notFound(reply, "Suite");
      return db
        .prepare("SELECT * FROM runs WHERE suite_id = ? ORDER BY id DESC")
        .all(Number(req.params.id));
    },
  );

  // ---- Test cases ----------------------------------------------------------
  app.get(
    "/api/suites/:id/cases",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
      if (!suite) return notFound(reply, "Suite");
      const rows = db
        .prepare("SELECT * FROM test_cases WHERE suite_id = ? ORDER BY sort_order, id")
        .all(Number(req.params.id)) as unknown as TestCaseRow[];
      return rows.map(parseSteps);
    },
  );

  app.post(
    "/api/suites/:id/cases",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
      if (!suite) return notFound(reply, "Suite");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!requireFields(reply, body, ["title"])) return;
      const priority = (body.priority as string | undefined) ?? "medium";
      if (!PRIORITIES.includes(priority as Priority)) {
        return badRequest(reply, "Field 'priority' must be low, medium, or high");
      }
      const steps = Array.isArray(body.steps)
        ? (body.steps as unknown[]).filter((s): s is string => typeof s === "string")
        : [];
      const maxOrder = (
        db
          .prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM test_cases WHERE suite_id = ?")
          .get(Number(req.params.id)) as { m: number }
      ).m;
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO test_cases
             (suite_id, title, description, priority, preconditions, steps, expected_result,
              requirement_link, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          Number(req.params.id),
          body.title as string,
          (body.description as string | undefined) ?? "",
          priority,
          (body.preconditions as string | undefined) ?? "",
          JSON.stringify(steps),
          (body.expected_result as string | undefined) ?? "",
          (body.requirement_link as string | undefined) ?? "",
          maxOrder + 1,
        );
      const row = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(lastInsertRowid) as unknown as TestCaseRow;
      return reply.code(201).send(parseSteps(row));
    },
  );

  app.get("/api/cases/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = db
      .prepare("SELECT * FROM test_cases WHERE id = ?")
      .get(Number(req.params.id)) as TestCaseRow | undefined;
    if (!row) return notFound(reply, "Test case");
    return parseSteps(row);
  });

  app.patch(
    "/api/cases/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const existing = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(Number(req.params.id)) as TestCaseRow | undefined;
      if (!existing) return notFound(reply, "Test case");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const next = {
        title: typeof body.title === "string" ? body.title : existing.title,
        description: typeof body.description === "string" ? body.description : existing.description,
        priority:
          typeof body.priority === "string" && PRIORITIES.includes(body.priority as Priority)
            ? (body.priority as Priority)
            : existing.priority,
        preconditions:
          typeof body.preconditions === "string" ? body.preconditions : existing.preconditions,
        steps: Array.isArray(body.steps)
          ? JSON.stringify(
              (body.steps as unknown[]).filter((s): s is string => typeof s === "string"),
            )
          : existing.steps,
        expected_result:
          typeof body.expected_result === "string"
            ? body.expected_result
            : existing.expected_result,
        requirement_link:
          typeof body.requirement_link === "string"
            ? body.requirement_link
            : existing.requirement_link,
      };
      db.prepare(
        `UPDATE test_cases SET title = ?, description = ?, priority = ?,
           preconditions = ?, steps = ?, expected_result = ?, requirement_link = ?,
           updated_at = datetime('now') WHERE id = ?`,
      ).run(
        next.title,
        next.description,
        next.priority,
        next.preconditions,
        next.steps,
        next.expected_result,
        next.requirement_link,
        Number(req.params.id),
      );
      const row = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(Number(req.params.id)) as unknown as TestCaseRow;
      return parseSteps(row);
    },
  );

  app.delete(
    "/api/cases/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const existing = db.prepare("SELECT * FROM test_cases WHERE id = ?").get(Number(req.params.id));
      if (!existing) return notFound(reply, "Test case");
      db.prepare("DELETE FROM test_cases WHERE id = ?").run(Number(req.params.id));
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/cases/:id/move",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const existing = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(Number(req.params.id)) as TestCaseRow | undefined;
      if (!existing) return notFound(reply, "Test case");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.suite_id !== "number") {
        return badRequest(reply, "Field 'suite_id' (number) is required");
      }
      const targetSuite = db.prepare("SELECT * FROM suites WHERE id = ?").get(body.suite_id);
      if (!targetSuite) return notFound(reply, "Suite");
      if (body.suite_id === existing.suite_id) return parseSteps(existing);
      const maxOrder = (
        db
          .prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM test_cases WHERE suite_id = ?")
          .get(body.suite_id) as { m: number }
      ).m;
      db.prepare(
        "UPDATE test_cases SET suite_id = ?, sort_order = ?, updated_at = datetime('now') WHERE id = ?",
      ).run(body.suite_id, maxOrder + 1, Number(req.params.id));
      const row = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(Number(req.params.id)) as unknown as TestCaseRow;
      return parseSteps(row);
    },
  );

  app.post(
    "/api/cases/:id/reorder",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const existing = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(Number(req.params.id)) as TestCaseRow | undefined;
      if (!existing) return notFound(reply, "Test case");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.direction !== "up" && body.direction !== "down") {
        return badRequest(reply, "Field 'direction' must be 'up' or 'down'");
      }
      const neighbour =
        body.direction === "up"
          ? (db
              .prepare(
                `SELECT * FROM test_cases WHERE suite_id = ? AND sort_order < ?
                 ORDER BY sort_order DESC, id DESC LIMIT 1`,
              )
              .get(existing.suite_id, existing.sort_order) as TestCaseRow | undefined)
          : (db
              .prepare(
                `SELECT * FROM test_cases WHERE suite_id = ? AND sort_order > ?
                 ORDER BY sort_order ASC, id ASC LIMIT 1`,
              )
              .get(existing.suite_id, existing.sort_order) as TestCaseRow | undefined);
      if (!neighbour) return parseSteps(existing);
      try {
        db.exec("BEGIN");
        db.prepare("UPDATE test_cases SET sort_order = ? WHERE id = ?").run(
          neighbour.sort_order,
          existing.id,
        );
        db.prepare("UPDATE test_cases SET sort_order = ? WHERE id = ?").run(
          existing.sort_order,
          neighbour.id,
        );
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      const row = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(Number(req.params.id)) as unknown as TestCaseRow;
      return parseSteps(row);
    },
  );

  // ---- Runs ---------------------------------------------------------------
  app.post(
    "/api/suites/:id/runs",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
      if (!suite) return notFound(reply, "Suite");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name =
        typeof body.name === "string" && body.name.trim() !== ""
          ? body.name
          : `Run ${new Date().toISOString().slice(0, 10)}`;
      const { lastInsertRowid } = db
        .prepare("INSERT INTO runs (suite_id, name) VALUES (?, ?)")
        .run(Number(req.params.id), name);
      return reply
        .code(201)
        .send(db.prepare("SELECT * FROM runs WHERE id = ?").get(lastInsertRowid));
    },
  );

  app.get("/api/runs/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id)) as
      | { id: number; suite_id: number; name: string; status: string; created_at: string; completed_at: string | null }
      | undefined;
    if (!run) return notFound(reply, "Run");
    const results = db
      .prepare("SELECT * FROM results WHERE run_id = ? ORDER BY id")
      .all(Number(req.params.id)) as { status: ResultStatus }[];
    const totalCases = (
      db.prepare("SELECT COUNT(*) AS n FROM test_cases WHERE suite_id = ?").get(run.suite_id) as { n: number }
    ).n;
    return { ...run, summary: summarizeResults(results, totalCases), results };
  });

  app.patch(
    "/api/runs/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id));
      if (!run) return notFound(reply, "Run");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.status !== "completed") {
        return badRequest(reply, "Only status 'completed' is supported here");
      }
      db.prepare(
        "UPDATE runs SET status = 'completed', completed_at = datetime('now') WHERE id = ?",
      ).run(Number(req.params.id));
      return db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id));
    },
  );

  app.post(
    "/api/runs/:id/results",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id)) as
        | { id: number; suite_id: number }
        | undefined;
      if (!run) return notFound(reply, "Run");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.test_case_id !== "number" || !RESULT_STATUSES.includes(body.status as ResultStatus)) {
        return badRequest(
          reply,
          "Fields 'test_case_id' (number) and 'status' (passed, failed, blocked, skipped) are required",
        );
      }
      const testCase = db
        .prepare("SELECT * FROM test_cases WHERE id = ? AND suite_id = ?")
        .get(body.test_case_id, run.suite_id);
      if (!testCase) return badRequest(reply, "Test case does not belong to this run's suite");
      db.prepare(
        `INSERT INTO results (run_id, test_case_id, status, note)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (run_id, test_case_id)
         DO UPDATE SET status = excluded.status, note = excluded.note`,
      ).run(
        Number(req.params.id),
        body.test_case_id,
        body.status as string,
        (body.note as string | undefined) ?? "",
      );
      return reply
        .code(201)
        .send(
          db
            .prepare("SELECT * FROM results WHERE run_id = ? AND test_case_id = ?")
            .get(Number(req.params.id), body.test_case_id),
        );
    },
  );
}
