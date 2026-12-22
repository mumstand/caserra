import { createReadStream } from "node:fs";
import { statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getDb } from "./db.js";
import { summarizeResults, type ResultStatus } from "./summary.js";
import {
  attachmentPath,
  attachmentView,
  MAX_ATTACHMENT_BYTES,
  removeAttachmentFile,
  storeAttachment,
  type AttachmentRow,
} from "./uploads.js";
import {
  getAutomationLogTail,
  isAutomationRunning,
  startAutomationRun,
  type AutomationRunRow,
} from "./runner.js";
import {
  createRunWithSnapshot,
  listRunCases,
  parseRunCaseSteps,
  runHasCase,
} from "./runCases.js";
import {
  attachmentDisposition,
  EXPORT_FORMATS,
  exportRunResults,
  exportSuiteCases,
  isExportFormat,
  type ExportFile,
} from "./export.js";
import {
  allocateCaseKey,
  isValidProjectKey,
  normalizeCaseKey,
  normalizeProjectKey,
  PROJECT_KEY_RULE,
  projectKeyTaken,
  suggestProjectKey,
} from "./caseKeys.js";

const PRIORITIES = ["low", "medium", "high"] as const;
const RESULT_STATUSES: ResultStatus[] = ["passed", "failed", "blocked", "skipped"];

type Priority = (typeof PRIORITIES)[number];

interface TestCaseRow {
  id: number;
  /** Readable ID such as "CHK-12"; never changes (migration 007). */
  case_key: string;
  suite_id: number;
  title: string;
  description: string;
  priority: Priority;
  preconditions: string;
  steps: string;
  expected_result: string;
  requirement_link: string;
  automation_spec: string;
  automation_title: string;
  sort_order: number;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

// Archived (soft-deleted) cases stay in the database so past runs keep
// their results and evidence, but the API treats them as gone.
const ACTIVE_CASE_BY_ID = "SELECT * FROM test_cases WHERE id = ? AND archived_at IS NULL";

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

function conflict(reply: FastifyReply, message: string) {
  return reply.code(409).send({ error: message });
}

/**
 * Validate an automation link (QA review FIND-02/FIND-03): spec and title
 * are both set or both empty, the spec is a relative path under
 * apps/automation/specs, and no other active case in the suite already
 * links the same (spec, title) pair — mapping must never depend on order.
 */
function validateAutomationLink(
  db: ReturnType<typeof getDb>,
  suiteId: number,
  specRaw: unknown,
  titleRaw: unknown,
  excludeCaseId: number | null,
): { spec: string; title: string } | { error: string; code: number } {
  const spec = typeof specRaw === "string" ? specRaw.trim().replace(/\\/g, "/").replace(/^\.\//, "") : "";
  const title = typeof titleRaw === "string" ? titleRaw.trim() : "";
  if ((spec === "") !== (title === "")) {
    return {
      error:
        "Automation link needs both 'automation_spec' and 'automation_title', or neither",
      code: 400,
    };
  }
  if (spec === "") return { spec, title };
  if (
    spec.startsWith("/") ||
    spec.split("/").some((seg) => seg === ".." || seg === "") ||
    !/\.spec\.(ts|js|mts|mjs)$/.test(spec)
  ) {
    return {
      error:
        "Field 'automation_spec' must be a relative spec path like 'login.spec.ts' or 'auth/login.spec.ts'",
      code: 400,
    };
  }
  const dup = db
    .prepare(
      `SELECT id, case_key, title FROM test_cases
        WHERE suite_id = ? AND archived_at IS NULL
          AND automation_spec = ? AND automation_title = ?
          AND (? IS NULL OR id != ?) LIMIT 1`,
    )
    .get(suiteId, spec, title, excludeCaseId, excludeCaseId) as
    | { id: number; case_key: string; title: string }
    | undefined;
  if (dup) {
    return {
      error: `Case ${dup.case_key} ("${dup.title}") in this suite already links ${spec} — "${title}". One Playwright test maps to one case per suite.`,
      code: 409,
    };
  }
  return { spec, title };
}

/**
 * Why manual writes to a run are refused, or null when they are allowed
 * (QA review FIND-01): a completed run is a record and never changes;
 * while an automation job owns the run, manual edits would be overwritten.
 */
function runWriteBlock(db: ReturnType<typeof getDb>, runId: number): string | null {
  const run = db.prepare("SELECT status FROM runs WHERE id = ?").get(runId) as
    | { status: string }
    | undefined;
  if (!run) return null;
  if (run.status === "completed") {
    return "This run is completed and read-only. Start a new run to record a retest.";
  }
  const job = db
    .prepare("SELECT 1 FROM automation_runs WHERE run_id = ? AND status = 'in_progress' LIMIT 1")
    .get(runId);
  if (job) return "An automation run is in progress for this run; wait for it to finish.";
  return null;
}

/** Read ?format= (default csv); answers 400 and returns null when unknown. */
function exportFormat(
  reply: FastifyReply,
  query: { format?: unknown },
): "csv" | "json" | null {
  const format = query.format ?? "csv";
  if (!isExportFormat(format)) {
    badRequest(
      reply,
      `Query 'format' must be ${EXPORT_FORMATS.join(" or ")} (for example ?format=csv)`,
    );
    return null;
  }
  return format;
}

function sendExport(reply: FastifyReply, file: ExportFile) {
  reply.header("Content-Type", file.contentType);
  reply.header("Content-Disposition", attachmentDisposition(file.filename));
  reply.header("Cache-Control", "no-store");
  return reply.send(file.body);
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
    // The project key prefixes every case ID in the project (CHK-1, CHK-2,
    // ...). It is optional here (derived from the name when left out) and
    // fixed once the project exists.
    let key: string;
    if (body.key === undefined || body.key === null || body.key === "") {
      key = suggestProjectKey(db, body.name as string);
    } else {
      if (typeof body.key !== "string" || !isValidProjectKey(normalizeProjectKey(body.key))) {
        return badRequest(reply, `Field 'key' must be ${PROJECT_KEY_RULE}`);
      }
      key = normalizeProjectKey(body.key);
      if (projectKeyTaken(db, key)) {
        return conflict(reply, `Project key ${key} is already used by another project`);
      }
    }
    const { lastInsertRowid } = db
      .prepare("INSERT INTO projects (name, description, key) VALUES (?, ?, ?)")
      .run(body.name as string, (body.description as string | undefined) ?? "", key);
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
        .prepare(
          "SELECT * FROM test_cases WHERE suite_id = ? AND archived_at IS NULL ORDER BY sort_order, id",
        )
        .all(Number(req.params.id)) as unknown as TestCaseRow[];
      return rows.map(parseSteps);
    },
  );

  // Download a suite's active cases: ?format=csv (default) or json.
  app.get(
    "/api/suites/:id/cases/export",
    async (
      req: FastifyRequest<{ Params: { id: string }; Querystring: { format?: string } }>,
      reply,
    ) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id)) as
        | { id: number; project_id: number; name: string }
        | undefined;
      if (!suite) return notFound(reply, "Suite");
      const format = exportFormat(reply, req.query ?? {});
      if (!format) return;
      return sendExport(reply, exportSuiteCases(db, suite, format));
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
      const link = validateAutomationLink(
        db,
        Number(req.params.id),
        body.automation_spec,
        body.automation_title,
        null,
      );
      if ("error" in link) return reply.code(link.code).send({ error: link.error });
      const maxOrder = (
        db
          .prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM test_cases WHERE suite_id = ?")
          .get(Number(req.params.id)) as { m: number }
      ).m;
      // The case ID and the insert share a transaction, so a failed insert
      // never uses up a number.
      let newId: number;
      db.exec("BEGIN");
      try {
        const caseKey = allocateCaseKey(db, Number(req.params.id));
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO test_cases
               (suite_id, case_key, title, description, priority, preconditions, steps,
                expected_result, requirement_link, automation_spec, automation_title, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            Number(req.params.id),
            caseKey,
            body.title as string,
            (body.description as string | undefined) ?? "",
            priority,
            (body.preconditions as string | undefined) ?? "",
            JSON.stringify(steps),
            (body.expected_result as string | undefined) ?? "",
            (body.requirement_link as string | undefined) ?? "",
            link.spec,
            link.title,
            maxOrder + 1,
          );
        newId = Number(lastInsertRowid);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      const row = db
        .prepare("SELECT * FROM test_cases WHERE id = ?")
        .get(newId) as unknown as TestCaseRow;
      return reply.code(201).send(parseSteps(row));
    },
  );

  // Look a case up by its readable ID, for example /api/cases/by-key/CHK-12
  // (case does not matter). Archived cases answer 404, like /api/cases/:id.
  app.get(
    "/api/cases/by-key/:key",
    async (req: FastifyRequest<{ Params: { key: string } }>, reply) => {
      const row = db
        .prepare("SELECT * FROM test_cases WHERE case_key = ? AND archived_at IS NULL")
        .get(normalizeCaseKey(req.params.key)) as TestCaseRow | undefined;
      if (!row) return notFound(reply, "Test case");
      return parseSteps(row);
    },
  );

  app.get("/api/cases/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = db
      .prepare(ACTIVE_CASE_BY_ID)
      .get(Number(req.params.id)) as TestCaseRow | undefined;
    if (!row) return notFound(reply, "Test case");
    return parseSteps(row);
  });

  app.patch(
    "/api/cases/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const existing = db
        .prepare(ACTIVE_CASE_BY_ID)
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
        automation_spec:
          typeof body.automation_spec === "string"
            ? body.automation_spec
            : existing.automation_spec,
        automation_title:
          typeof body.automation_title === "string"
            ? body.automation_title
            : existing.automation_title,
      };
      const link = validateAutomationLink(
        db,
        existing.suite_id,
        next.automation_spec,
        next.automation_title,
        existing.id,
      );
      if ("error" in link) return reply.code(link.code).send({ error: link.error });
      next.automation_spec = link.spec;
      next.automation_title = link.title;
      db.prepare(
        `UPDATE test_cases SET title = ?, description = ?, priority = ?,
           preconditions = ?, steps = ?, expected_result = ?, requirement_link = ?,
           automation_spec = ?, automation_title = ?,
           version = version + 1, updated_at = datetime('now') WHERE id = ?`,
      ).run(
        next.title,
        next.description,
        next.priority,
        next.preconditions,
        next.steps,
        next.expected_result,
        next.requirement_link,
        next.automation_spec,
        next.automation_title,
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
      const existing = db.prepare(ACTIVE_CASE_BY_ID).get(Number(req.params.id));
      if (!existing) return notFound(reply, "Test case");
      // Archive instead of deleting: the case disappears from its suite and
      // from new runs, while past runs keep their copy of it, its results
      // and its evidence files.
      db.prepare(
        "UPDATE test_cases SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
      ).run(Number(req.params.id));
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/cases/:id/move",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const existing = db
        .prepare(ACTIVE_CASE_BY_ID)
        .get(Number(req.params.id)) as TestCaseRow | undefined;
      if (!existing) return notFound(reply, "Test case");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.suite_id !== "number") {
        return badRequest(reply, "Field 'suite_id' (number) is required");
      }
      const targetSuite = db.prepare("SELECT * FROM suites WHERE id = ?").get(body.suite_id);
      if (!targetSuite) return notFound(reply, "Suite");
      if (body.suite_id === existing.suite_id) return parseSteps(existing);
      const link = validateAutomationLink(
        db,
        body.suite_id,
        existing.automation_spec,
        existing.automation_title,
        existing.id,
      );
      if ("error" in link) return reply.code(link.code).send({ error: link.error });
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
        .prepare(ACTIVE_CASE_BY_ID)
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
                `SELECT * FROM test_cases WHERE suite_id = ? AND sort_order < ? AND archived_at IS NULL
                 ORDER BY sort_order DESC, id DESC LIMIT 1`,
              )
              .get(existing.suite_id, existing.sort_order) as TestCaseRow | undefined)
          : (db
              .prepare(
                `SELECT * FROM test_cases WHERE suite_id = ? AND sort_order > ? AND archived_at IS NULL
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
      const active = (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM test_cases WHERE suite_id = ? AND archived_at IS NULL",
          )
          .get(Number(req.params.id)) as { n: number }
      ).n;
      if (active === 0) {
        return badRequest(
          reply,
          "This suite has no active test cases. Add a case before starting a run.",
        );
      }
      const name =
        typeof body.name === "string" && body.name.trim() !== ""
          ? body.name
          : `Run ${new Date().toISOString().slice(0, 10)}`;
      const runId = createRunWithSnapshot(db, Number(req.params.id), name);
      return reply.code(201).send(db.prepare("SELECT * FROM runs WHERE id = ?").get(runId));
    },
  );

  app.get("/api/runs/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id)) as
      | { id: number; suite_id: number; name: string; status: string; created_at: string; completed_at: string | null }
      | undefined;
    if (!run) return notFound(reply, "Run");
    const results = db
      .prepare("SELECT * FROM results WHERE run_id = ? ORDER BY id")
      .all(Number(req.params.id)) as { id: number; status: ResultStatus }[];
    // Attachment counts scoped to this run only (ARCH-07).
    const counts = db
      .prepare(
        `SELECT a.result_id, COUNT(*) AS n FROM attachments a
           JOIN results r ON r.id = a.result_id
          WHERE r.run_id = ? GROUP BY a.result_id`,
      )
      .all(Number(req.params.id)) as { result_id: number; n: number }[];
    const countByResult = new Map(counts.map((c) => [c.result_id, c.n]));
    const resultsWithCounts = results.map((r) => ({
      ...r,
      attachment_count: countByResult.get(r.id) ?? 0,
    }));
    // The run's own copy of its cases, as they were when it started.
    const cases = listRunCases(db, run.id).map(parseRunCaseSteps);
    // The automation job that owns this run, if any: process status,
    // mapping counts, and evidence completeness stay visible next to
    // the summary (ARCH-04/05).
    const automation =
      db.prepare("SELECT * FROM automation_runs WHERE run_id = ?").get(run.id) ?? null;
    return {
      ...run,
      summary: summarizeResults(results, cases.length),
      cases,
      results: resultsWithCounts,
      automation,
    };
  });

  // All evidence metadata for a run in one request (ARCH-07): the UI
  // must not fetch attachments result by result.
  app.get(
    "/api/runs/:id/attachments",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const run = db.prepare("SELECT id FROM runs WHERE id = ?").get(Number(req.params.id));
      if (!run) return notFound(reply, "Run");
      return db
        .prepare(
          `SELECT a.id, a.result_id, a.filename, a.mime_type, a.size, a.created_at
             FROM attachments a JOIN results r ON r.id = a.result_id
            WHERE r.run_id = ? ORDER BY a.id`,
        )
        .all(Number(req.params.id));
    },
  );

  // Download a run's results against its own copy of the cases:
  // ?format=csv (default) or json.
  app.get(
    "/api/runs/:id/export",
    async (
      req: FastifyRequest<{ Params: { id: string }; Querystring: { format?: string } }>,
      reply,
    ) => {
      const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id)) as
        | { id: number; suite_id: number; name: string; status: string; created_at: string; completed_at: string | null }
        | undefined;
      if (!run) return notFound(reply, "Run");
      const format = exportFormat(reply, req.query ?? {});
      if (!format) return;
      const suite = db.prepare("SELECT name FROM suites WHERE id = ?").get(run.suite_id) as
        | { name: string }
        | undefined;
      return sendExport(reply, exportRunResults(db, run, suite?.name ?? "", format));
    },
  );

  app.patch(
    "/api/runs/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(Number(req.params.id)) as
        | { status: string }
        | undefined;
      if (!run) return notFound(reply, "Run");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.status !== "completed") {
        return badRequest(reply, "Only status 'completed' is supported here");
      }
      // Completing twice keeps the first completed_at (FIND-01).
      if (run.status === "completed") return run;
      const block = runWriteBlock(db, Number(req.params.id));
      if (block) return conflict(reply, block);
      db.prepare(
        `UPDATE runs SET status = 'completed', completed_at = datetime('now')
          WHERE id = ? AND status = 'in_progress'`,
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
      const block = runWriteBlock(db, run.id);
      if (block) return conflict(reply, block);
      const body = (req.body ?? {}) as Record<string, unknown>;
      // A case is named by its internal id (test_case_id) or by its
      // readable ID (case_key, for example "CHK-12"), looked up in the
      // run's own copy of its cases.
      if (typeof body.case_key === "string" && body.case_key.trim() !== "") {
        const found = db
          .prepare("SELECT test_case_id FROM run_cases WHERE run_id = ? AND case_key = ?")
          .get(run.id, normalizeCaseKey(body.case_key)) as { test_case_id: number } | undefined;
        if (!found) {
          return badRequest(
            reply,
            `Case ${normalizeCaseKey(body.case_key)} is not part of this run (only cases in the suite when the run started are)`,
          );
        }
        if (body.test_case_id !== undefined && body.test_case_id !== found.test_case_id) {
          return badRequest(reply, "Fields 'test_case_id' and 'case_key' name different cases");
        }
        body.test_case_id = found.test_case_id;
      }
      if (typeof body.test_case_id !== "number" || !RESULT_STATUSES.includes(body.status as ResultStatus)) {
        return badRequest(
          reply,
          "Fields 'test_case_id' (number) or 'case_key' (for example \"CHK-12\"), and 'status' (passed, failed, blocked, skipped) are required",
        );
      }
      if (!runHasCase(db, run.id, body.test_case_id)) {
        return badRequest(
          reply,
          "Test case is not part of this run (only cases in the suite when the run started are)",
        );
      }
      if (body.note !== undefined && typeof body.note !== "string") {
        return badRequest(reply, "Field 'note' must be a string when it is sent");
      }
      // A note is only written when the request sends one: changing the
      // status alone keeps the note already on the result (for example the
      // error message an automation run recorded).
      if (typeof body.note === "string") {
        db.prepare(
          `INSERT INTO results (run_id, test_case_id, status, note)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (run_id, test_case_id)
           DO UPDATE SET status = excluded.status, note = excluded.note`,
        ).run(Number(req.params.id), body.test_case_id, body.status as string, body.note);
      } else {
        db.prepare(
          `INSERT INTO results (run_id, test_case_id, status)
           VALUES (?, ?, ?)
           ON CONFLICT (run_id, test_case_id)
           DO UPDATE SET status = excluded.status`,
        ).run(Number(req.params.id), body.test_case_id, body.status as string);
      }
      return reply
        .code(201)
        .send(
          db
            .prepare("SELECT * FROM results WHERE run_id = ? AND test_case_id = ?")
            .get(Number(req.params.id), body.test_case_id),
        );
    },
  );

  // ---- Automation runs ----------------------------------------------------
  // Local Playwright runner (milestone M4). POST starts a run and returns
  // 202 immediately; the runner works in the background and the UI polls
  // GET /api/automation-runs/:id until it is completed or failed. Only
  // one automation run at a time; specs live in apps/automation and are
  // never chosen by the client.

  app.post(
    "/api/suites/:id/automation-run",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
      if (!suite) return notFound(reply, "Suite");
      if (isAutomationRunning(db)) {
        return reply.code(409).send({ error: "An automation run is already in progress" });
      }
      const linked = db
        .prepare(
          `SELECT automation_spec, automation_title, COUNT(*) AS n FROM test_cases
            WHERE suite_id = ? AND archived_at IS NULL
              AND automation_spec != '' AND automation_title != ''
            GROUP BY automation_spec, automation_title`,
        )
        .all(Number(req.params.id)) as { automation_spec: string; automation_title: string; n: number }[];
      if (linked.length === 0) {
        return badRequest(
          reply,
          "No cases in this suite are linked to automation. Link a case to a Playwright spec and title first.",
        );
      }
      const dup = linked.find((l) => l.n > 1);
      if (dup) {
        return conflict(
          reply,
          `${dup.n} cases link ${dup.automation_spec} — "${dup.automation_title}". Fix the duplicate link before running automation.`,
        );
      }
      const { automationRunId, runId } = startAutomationRun(db, Number(req.params.id));
      return reply
        .code(202)
        .send({ automation_run_id: automationRunId, run_id: runId, status: "in_progress" });
    },
  );

  app.get(
    "/api/suites/:id/automation-runs",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = db.prepare("SELECT * FROM suites WHERE id = ?").get(Number(req.params.id));
      if (!suite) return notFound(reply, "Suite");
      return db
        .prepare("SELECT * FROM automation_runs WHERE suite_id = ? ORDER BY id DESC")
        .all(Number(req.params.id));
    },
  );

  app.get(
    "/api/automation-runs/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const row = db
        .prepare("SELECT * FROM automation_runs WHERE id = ?")
        .get(Number(req.params.id)) as AutomationRunRow | undefined;
      if (!row) return notFound(reply, "Automation run");
      return { ...row, log_tail: getAutomationLogTail(row.id, 50) };
    },
  );

  // ---- Evidence attachments ------------------------------------------------
  // Files (screenshots, logs, text) attached to one result. Metadata lives
  // in the attachments table; bytes live under the uploads directory and
  // are never stored in the repo. One file per request, at most 10 MB.

  app.get(
    "/api/results/:resultId/attachments",
    async (req: FastifyRequest<{ Params: { resultId: string } }>, reply) => {
      const result = db.prepare("SELECT * FROM results WHERE id = ?").get(Number(req.params.resultId));
      if (!result) return notFound(reply, "Result");
      const rows = db
        .prepare(
          `SELECT id, result_id, filename, mime_type, size, created_at
             FROM attachments WHERE result_id = ? ORDER BY id`,
        )
        .all(Number(req.params.resultId)) as unknown as AttachmentRow[];
      return rows;
    },
  );

  app.post(
    "/api/results/:resultId/attachments",
    async (req: FastifyRequest<{ Params: { resultId: string } }>, reply) => {
      const result = db.prepare("SELECT * FROM results WHERE id = ?").get(Number(req.params.resultId)) as
        | { run_id: number }
        | undefined;
      if (!result) return notFound(reply, "Result");
      const block = runWriteBlock(db, result.run_id);
      if (block) return conflict(reply, block);
      if (!req.isMultipart()) {
        return badRequest(reply, "Expected a multipart upload with one file field");
      }
      const files: { filename: string; mimeType: string; data: Buffer }[] = [];
      try {
        for await (const part of req.parts()) {
          if (part.type !== "file") continue;
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(chunk as Buffer);
          if ((part.file as unknown as { truncated?: boolean }).truncated) {
            return reply.code(413).send({
              error: `File is larger than the ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB limit`,
            });
          }
          files.push({
            filename: part.filename,
            mimeType: part.mimetype || "application/octet-stream",
            data: Buffer.concat(chunks),
          });
        }
      } catch {
        return reply.code(413).send({ error: "Upload too large or unreadable" });
      }
      if (files.length === 0) return badRequest(reply, "No file was uploaded");
      if (files.length > 1) return badRequest(reply, "Upload one file at a time");
      const file = files[0];
      if (!file.filename || file.filename.trim() === "") {
        return badRequest(reply, "Uploaded file needs a name");
      }
      if (file.data.length === 0) return badRequest(reply, "Uploaded file is empty");
      if (file.data.length > MAX_ATTACHMENT_BYTES) {
        return reply.code(413).send({
          error: `File is larger than the ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB limit`,
        });
      }
      const row = storeAttachment(
        db,
        Number(req.params.resultId),
        file.filename,
        file.mimeType,
        file.data,
      );
      return reply.code(201).send(attachmentView(row));
    },
  );

  app.get(
    "/api/attachments/:id/download",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(Number(req.params.id)) as
        | AttachmentRow
        | undefined;
      if (!row) return notFound(reply, "Attachment");
      const path = attachmentPath(row.stored_name);
      try {
        if (!statSync(path).isFile()) return notFound(reply, "Attachment file");
      } catch {
        return notFound(reply, "Attachment file");
      }
      reply.header("Content-Type", row.mime_type);
      reply.header(
        "Content-Disposition",
        `attachment; filename="${encodeURIComponent(row.filename)}"`,
      );
      reply.header("Content-Length", row.size);
      return reply.send(createReadStream(path));
    },
  );

  app.delete(
    "/api/attachments/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(Number(req.params.id)) as
        | AttachmentRow
        | undefined;
      if (!row) return notFound(reply, "Attachment");
      const result = db.prepare("SELECT run_id FROM results WHERE id = ?").get(row.result_id) as
        | { run_id: number }
        | undefined;
      const block = result ? runWriteBlock(db, result.run_id) : null;
      if (block) return conflict(reply, block);
      db.prepare("DELETE FROM attachments WHERE id = ?").run(Number(req.params.id));
      removeAttachmentFile(row.stored_name);
      return reply.code(204).send();
    },
  );
}
