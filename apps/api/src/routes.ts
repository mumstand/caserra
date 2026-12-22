import { createReadStream } from "node:fs";
import { statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { dbId, getDb, isDbReady, lockAuthoring, uniqueViolation, type Queries } from "./db.js";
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
  automationScope,
  getAutomationLogTail,
  isAutomationRunning,
  startAutomationRun,
  taggedCaseIds,
  type AutomationRunRow,
  type LinkedCase,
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
  suggestProjectKey,
} from "./caseKeys.js";

const PRIORITIES = ["low", "medium", "high"] as const;
const RESULT_STATUSES: ResultStatus[] = ["passed", "failed", "blocked", "skipped"];

type Priority = (typeof PRIORITIES)[number];

interface TestCaseRow {
  id: number;
  /** Readable ID such as "CHK-12"; never changes. */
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

interface RunRow {
  id: number;
  suite_id: number;
  name: string;
  status: string;
  created_at: string;
  completed_at: string | null;
}

// Archived (soft-deleted) cases stay in the database so past runs keep
// their results and evidence, but the API treats them as gone.
const ACTIVE_CASE_BY_ID = "SELECT * FROM test_cases WHERE id = $1 AND archived_at IS NULL";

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

/** Why a write was refused; returned out of a transaction, then sent. */
interface Refusal {
  code: number;
  error: string;
}

function refuse(reply: FastifyReply, refusal: Refusal) {
  return reply.code(refusal.code).send({ error: refusal.error });
}

const CASE_NOT_FOUND: Refusal = { code: 404, error: "Test case not found" };

/**
 * Validate an automation link (QA review FIND-02/FIND-03): spec and title
 * are both set or both empty, the spec is a relative path under
 * apps/automation/specs, and no other active case in the suite already
 * links the same (spec, title) pair — mapping must never depend on order.
 * Call in the transaction that writes the link, after lockAuthoring().
 */
async function validateAutomationLink(
  db: Queries,
  suiteId: number,
  specRaw: unknown,
  titleRaw: unknown,
  excludeCaseId: number | null,
): Promise<{ spec: string; title: string } | Refusal> {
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
  const dup = await db.get<{ id: number; case_key: string; title: string }>(
    `SELECT id, case_key, title FROM test_cases
      WHERE suite_id = $1 AND archived_at IS NULL
        AND automation_spec = $2 AND automation_title = $3
        AND id != $4 LIMIT 1`,
    [suiteId, spec, title, excludeCaseId ?? 0],
  );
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
 *
 * Call in the transaction that does the write: the run row stays locked
 * until it ends, so the run cannot be completed between this check and
 * the write.
 */
async function runWriteBlock(tx: Queries, runId: number): Promise<string | null> {
  const run = await tx.get<{ status: string }>(
    "SELECT status FROM runs WHERE id = $1 FOR UPDATE",
    [runId],
  );
  if (!run) return null;
  if (run.status === "completed") {
    return "This run is completed and read-only. Start a new run to record a retest.";
  }
  const job = await tx.get(
    "SELECT 1 FROM automation_runs WHERE run_id = $1 AND status = 'in_progress' LIMIT 1",
    [runId],
  );
  if (job) return "An automation run is in progress for this run; wait for it to finish.";
  return null;
}

/** The sort order that puts a case at the end of a suite. */
async function nextSortOrder(tx: Queries, suiteId: number): Promise<number> {
  const row = await tx.get<{ next: number }>(
    "SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM test_cases WHERE suite_id = $1",
    [suiteId],
  );
  return row!.next;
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

/** Validate and upsert one result; the caller has checked and locked the run. */
async function recordResult(
  tx: Queries,
  runId: number,
  body: Record<string, unknown>,
): Promise<Record<string, unknown> | Refusal> {
  const invalid = (error: string): Refusal => ({ code: 400, error });
  let caseId = body.test_case_id;
  // A case is named by its internal id (test_case_id) or by its readable
  // ID (case_key, for example "CHK-12"), looked up in the run's own copy
  // of its cases.
  if (typeof body.case_key === "string" && body.case_key.trim() !== "") {
    const key = normalizeCaseKey(body.case_key);
    const found = await tx.get<{ test_case_id: number }>(
      "SELECT test_case_id FROM run_cases WHERE run_id = $1 AND case_key = $2",
      [runId, key],
    );
    if (!found) {
      return invalid(
        `Case ${key} is not part of this run (only cases in the suite when the run started are)`,
      );
    }
    if (caseId !== undefined && caseId !== found.test_case_id) {
      return invalid("Fields 'test_case_id' and 'case_key' name different cases");
    }
    caseId = found.test_case_id;
  }
  if (typeof caseId !== "number" || !RESULT_STATUSES.includes(body.status as ResultStatus)) {
    return invalid(
      "Fields 'test_case_id' (number) or 'case_key' (for example \"CHK-12\"), and 'status' (passed, failed, blocked, skipped) are required",
    );
  }
  if (!(await runHasCase(tx, runId, dbId(caseId)))) {
    return invalid(
      "Test case is not part of this run (only cases in the suite when the run started are)",
    );
  }
  if (body.note !== undefined && typeof body.note !== "string") {
    return invalid("Field 'note' must be a string when it is sent");
  }
  // A note is only written when the request sends one: changing the status
  // alone keeps the note already on the result (for example the error
  // message an automation run recorded).
  const row =
    typeof body.note === "string"
      ? await tx.get(
          `INSERT INTO results (run_id, test_case_id, status, note)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (run_id, test_case_id)
           DO UPDATE SET status = excluded.status, note = excluded.note
           RETURNING *`,
          [runId, caseId, body.status, body.note],
        )
      : await tx.get(
          `INSERT INTO results (run_id, test_case_id, status)
           VALUES ($1, $2, $3)
           ON CONFLICT (run_id, test_case_id)
           DO UPDATE SET status = excluded.status
           RETURNING *`,
          [runId, caseId, body.status],
        );
  return row!;
}

export function registerRoutes(app: FastifyInstance): void {
  const db = getDb();

  // Fails while the database is unreachable, so container and uptime
  // checks see that Caserra cannot work, not only that it is running.
  app.get("/health", async (_req, reply) => {
    if (await isDbReady()) return { ok: true };
    return reply.code(503).send({ ok: false, error: "The database is not reachable" });
  });

  // ---- Projects -----------------------------------------------------------
  app.get("/api/projects", async () => {
    return await db.all("SELECT * FROM projects ORDER BY id");
  });

  app.post("/api/projects", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!requireFields(reply, body, ["name"])) return;
    // The project key prefixes every case ID in the project (CHK-1, CHK-2,
    // ...). It is optional here (derived from the name when left out) and
    // fixed once the project exists.
    let chosenKey: string | null = null;
    if (body.key !== undefined && body.key !== null && body.key !== "") {
      if (typeof body.key !== "string" || !isValidProjectKey(normalizeProjectKey(body.key))) {
        return badRequest(reply, `Field 'key' must be ${PROJECT_KEY_RULE}`);
      }
      chosenKey = normalizeProjectKey(body.key);
    }
    try {
      const project = await db.tx(async (tx) => {
        await lockAuthoring(tx);
        const key = chosenKey ?? (await suggestProjectKey(tx, body.name as string));
        return tx.get(
          "INSERT INTO projects (name, description, key) VALUES ($1, $2, $3) RETURNING *",
          [body.name as string, (body.description as string | undefined) ?? "", key],
        );
      });
      return reply.code(201).send(project);
    } catch (err) {
      if (uniqueViolation(err) !== "projects_key_unique") throw err;
      return conflict(reply, `Project key ${chosenKey} is already used by another project`);
    }
  });

  app.get("/api/projects/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = await db.get("SELECT * FROM projects WHERE id = $1", [dbId(req.params.id)]);
    if (!row) return notFound(reply, "Project");
    return row;
  });

  // ---- Suites ------------------------------------------------------------
  app.get(
    "/api/projects/:id/suites",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const project = await db.get("SELECT * FROM projects WHERE id = $1", [dbId(req.params.id)]);
      if (!project) return notFound(reply, "Project");
      return await db.all(
        "SELECT * FROM suites WHERE project_id = $1 ORDER BY id",
        [dbId(req.params.id)],
      );
    },
  );

  app.post(
    "/api/projects/:id/suites",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const project = await db.get("SELECT * FROM projects WHERE id = $1", [dbId(req.params.id)]);
      if (!project) return notFound(reply, "Project");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!requireFields(reply, body, ["name"])) return;
      const suite = await db.get(
        "INSERT INTO suites (project_id, name, description) VALUES ($1, $2, $3) RETURNING *",
        [dbId(req.params.id), body.name as string, (body.description as string | undefined) ?? ""],
      );
      return reply.code(201).send(suite);
    },
  );

  app.get("/api/suites/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
    if (!row) return notFound(reply, "Suite");
    return row;
  });

  app.get(
    "/api/suites/:id/runs",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
      if (!suite) return notFound(reply, "Suite");
      return await db.all(
        "SELECT * FROM runs WHERE suite_id = $1 ORDER BY id DESC",
        [dbId(req.params.id)],
      );
    },
  );

  // ---- Test cases ----------------------------------------------------------
  app.get(
    "/api/suites/:id/cases",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
      if (!suite) return notFound(reply, "Suite");
      const rows = await db.all<TestCaseRow>(
        "SELECT * FROM test_cases WHERE suite_id = $1 AND archived_at IS NULL ORDER BY sort_order, id",
        [dbId(req.params.id)],
      );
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
      const suite = await db.get<{ id: number; project_id: number; name: string }>(
        "SELECT * FROM suites WHERE id = $1",
        [dbId(req.params.id)],
      );
      if (!suite) return notFound(reply, "Suite");
      const format = exportFormat(reply, req.query ?? {});
      if (!format) return;
      return sendExport(reply, await exportSuiteCases(db, suite, format));
    },
  );

  app.post(
    "/api/suites/:id/cases",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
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
      const suiteId = dbId(req.params.id);
      const created = await db.tx(async (tx): Promise<TestCaseRow | Refusal> => {
        await lockAuthoring(tx);
        const link = await validateAutomationLink(
          tx,
          suiteId,
          body.automation_spec,
          body.automation_title,
          null,
        );
        if ("error" in link) return link;
        const row = await tx.get<TestCaseRow>(
          `INSERT INTO test_cases
             (suite_id, case_key, title, description, priority, preconditions, steps,
              expected_result, requirement_link, automation_spec, automation_title, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
          [
            suiteId,
            // Same transaction, so a failed insert never uses up a number.
            await allocateCaseKey(tx, suiteId),
            body.title as string,
            (body.description as string | undefined) ?? "",
            priority,
            (body.preconditions as string | undefined) ?? "",
            JSON.stringify(steps),
            (body.expected_result as string | undefined) ?? "",
            (body.requirement_link as string | undefined) ?? "",
            link.spec,
            link.title,
            await nextSortOrder(tx, suiteId),
          ],
        );
        return row!;
      });
      if ("error" in created) return refuse(reply, created);
      return reply.code(201).send(parseSteps(created));
    },
  );

  // Look a case up by its readable ID, for example /api/cases/by-key/CHK-12
  // (case does not matter). Archived cases answer 404, like /api/cases/:id.
  app.get(
    "/api/cases/by-key/:key",
    async (req: FastifyRequest<{ Params: { key: string } }>, reply) => {
      const row = await db.get<TestCaseRow>(
        "SELECT * FROM test_cases WHERE case_key = $1 AND archived_at IS NULL",
        [normalizeCaseKey(req.params.key)],
      );
      if (!row) return notFound(reply, "Test case");
      return parseSteps(row);
    },
  );

  app.get("/api/cases/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const row = await db.get<TestCaseRow>(ACTIVE_CASE_BY_ID, [dbId(req.params.id)]);
    if (!row) return notFound(reply, "Test case");
    return parseSteps(row);
  });

  app.patch(
    "/api/cases/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = await db.tx(async (tx): Promise<TestCaseRow | Refusal> => {
        await lockAuthoring(tx);
        const existing = await tx.get<TestCaseRow>(ACTIVE_CASE_BY_ID, [dbId(req.params.id)]);
        if (!existing) return CASE_NOT_FOUND;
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
        const link = await validateAutomationLink(
          tx,
          existing.suite_id,
          next.automation_spec,
          next.automation_title,
          existing.id,
        );
        if ("error" in link) return link;
        const row = await tx.get<TestCaseRow>(
          `UPDATE test_cases SET title = $1, description = $2, priority = $3,
             preconditions = $4, steps = $5, expected_result = $6, requirement_link = $7,
             automation_spec = $8, automation_title = $9,
             version = version + 1, updated_at = now() WHERE id = $10 RETURNING *`,
          [
            next.title,
            next.description,
            next.priority,
            next.preconditions,
            next.steps,
            next.expected_result,
            next.requirement_link,
            link.spec,
            link.title,
            existing.id,
          ],
        );
        return row!;
      });
      if ("error" in updated) return refuse(reply, updated);
      return parseSteps(updated);
    },
  );

  app.delete(
    "/api/cases/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      // Archive instead of deleting: the case disappears from its suite and
      // from new runs, while past runs keep their copy of it, its results
      // and its evidence files.
      const archived = await db.tx(async (tx) => {
        await lockAuthoring(tx);
        return tx.run(
          `UPDATE test_cases SET archived_at = now(), updated_at = now()
            WHERE id = $1 AND archived_at IS NULL`,
          [dbId(req.params.id)],
        );
      });
      if (archived === 0) return notFound(reply, "Test case");
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/cases/:id/move",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const moved = await db.tx(async (tx): Promise<TestCaseRow | Refusal> => {
        await lockAuthoring(tx);
        const existing = await tx.get<TestCaseRow>(ACTIVE_CASE_BY_ID, [dbId(req.params.id)]);
        if (!existing) return CASE_NOT_FOUND;
        if (typeof body.suite_id !== "number") {
          return { code: 400, error: "Field 'suite_id' (number) is required" };
        }
        const targetId = dbId(body.suite_id);
        const targetSuite = await tx.get("SELECT 1 FROM suites WHERE id = $1", [targetId]);
        if (!targetSuite) return { code: 404, error: "Suite not found" };
        if (targetId === existing.suite_id) return existing;
        const link = await validateAutomationLink(
          tx,
          targetId,
          existing.automation_spec,
          existing.automation_title,
          existing.id,
        );
        if ("error" in link) return link;
        const row = await tx.get<TestCaseRow>(
          `UPDATE test_cases SET suite_id = $1, sort_order = $2, updated_at = now()
            WHERE id = $3 RETURNING *`,
          [targetId, await nextSortOrder(tx, targetId), existing.id],
        );
        return row!;
      });
      if ("error" in moved) return refuse(reply, moved);
      return parseSteps(moved);
    },
  );

  app.post(
    "/api/cases/:id/reorder",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const reordered = await db.tx(async (tx): Promise<TestCaseRow | Refusal> => {
        await lockAuthoring(tx);
        const existing = await tx.get<TestCaseRow>(ACTIVE_CASE_BY_ID, [dbId(req.params.id)]);
        if (!existing) return CASE_NOT_FOUND;
        if (body.direction !== "up" && body.direction !== "down") {
          return { code: 400, error: "Field 'direction' must be 'up' or 'down'" };
        }
        const neighbour = await tx.get<TestCaseRow>(
          body.direction === "up"
            ? `SELECT * FROM test_cases WHERE suite_id = $1 AND sort_order < $2 AND archived_at IS NULL
                ORDER BY sort_order DESC, id DESC LIMIT 1`
            : `SELECT * FROM test_cases WHERE suite_id = $1 AND sort_order > $2 AND archived_at IS NULL
                ORDER BY sort_order ASC, id ASC LIMIT 1`,
          [existing.suite_id, existing.sort_order],
        );
        if (!neighbour) return existing;
        await tx.run("UPDATE test_cases SET sort_order = $1 WHERE id = $2", [
          existing.sort_order,
          neighbour.id,
        ]);
        const row = await tx.get<TestCaseRow>(
          "UPDATE test_cases SET sort_order = $1 WHERE id = $2 RETURNING *",
          [neighbour.sort_order, existing.id],
        );
        return row!;
      });
      if ("error" in reordered) return refuse(reply, reordered);
      return parseSteps(reordered);
    },
  );

  // ---- Runs ---------------------------------------------------------------
  app.post(
    "/api/suites/:id/runs",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
      if (!suite) return notFound(reply, "Suite");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const active = (
        (await db.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM test_cases WHERE suite_id = $1 AND archived_at IS NULL",
          [dbId(req.params.id)],
        ))!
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
      const runId = await createRunWithSnapshot(db, dbId(req.params.id), name);
      return reply.code(201).send(await db.get("SELECT * FROM runs WHERE id = $1", [runId]));
    },
  );

  app.get("/api/runs/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const run = await db.get<RunRow>(
      "SELECT * FROM runs WHERE id = $1",
      [dbId(req.params.id)],
    );
    if (!run) return notFound(reply, "Run");
    const results = await db.all<{ id: number; status: ResultStatus }>(
      "SELECT * FROM results WHERE run_id = $1 ORDER BY id",
      [dbId(req.params.id)],
    );
    // Attachment counts scoped to this run only (ARCH-07).
    const counts = await db.all<{ result_id: number; n: number }>(
      `SELECT a.result_id, COUNT(*) AS n FROM attachments a
         JOIN results r ON r.id = a.result_id
        WHERE r.run_id = $1 GROUP BY a.result_id`,
      [dbId(req.params.id)],
    );
    const countByResult = new Map(counts.map((c) => [c.result_id, c.n]));
    const resultsWithCounts = results.map((r) => ({
      ...r,
      attachment_count: countByResult.get(r.id) ?? 0,
    }));
    // The run's own copy of its cases, as they were when it started.
    const cases = (await listRunCases(db, run.id)).map(parseRunCaseSteps);
    // The automation job that owns this run, if any: process status,
    // mapping counts, and evidence completeness stay visible next to
    // the summary (ARCH-04/05).
    const automation =
      await db.get("SELECT * FROM automation_runs WHERE run_id = $1", [run.id]) ?? null;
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
      const run = await db.get("SELECT id FROM runs WHERE id = $1", [dbId(req.params.id)]);
      if (!run) return notFound(reply, "Run");
      return await db.all(
        `SELECT a.id, a.result_id, a.filename, a.mime_type, a.size, a.created_at
           FROM attachments a JOIN results r ON r.id = a.result_id
          WHERE r.run_id = $1 ORDER BY a.id`,
        [dbId(req.params.id)],
      );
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
      const run = await db.get<RunRow>(
        "SELECT * FROM runs WHERE id = $1",
        [dbId(req.params.id)],
      );
      if (!run) return notFound(reply, "Run");
      const format = exportFormat(reply, req.query ?? {});
      if (!format) return;
      const suite = await db.get<{ name: string }>(
        "SELECT name FROM suites WHERE id = $1",
        [run.suite_id],
      );
      return sendExport(reply, await exportRunResults(db, run, suite?.name ?? "", format));
    },
  );

  app.patch(
    "/api/runs/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const run = await db.get<RunRow>("SELECT * FROM runs WHERE id = $1", [
        dbId(req.params.id),
      ]);
      if (!run) return notFound(reply, "Run");
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.status !== "completed") {
        return badRequest(reply, "Only status 'completed' is supported here");
      }
      // Completing twice keeps the first completed_at (FIND-01).
      if (run.status === "completed") return run;
      const completed = await db.tx(
        async (tx): Promise<Record<string, unknown> | Refusal | undefined> => {
          const block = await runWriteBlock(tx, dbId(req.params.id));
          // Still in progress here means an automation job owns the run;
          // otherwise a request at the same moment completed it, which is
          // the outcome this one asked for.
          const current = await tx.get("SELECT * FROM runs WHERE id = $1", [dbId(req.params.id)]);
          if (block) {
            return current?.status === "completed" ? current : { code: 409, error: block };
          }
          return tx.get(
            "UPDATE runs SET status = 'completed', completed_at = now() WHERE id = $1 RETURNING *",
            [dbId(req.params.id)],
          );
        },
      );
      if (completed && "error" in completed) return refuse(reply, completed as Refusal);
      return completed;
    },
  );

  app.post(
    "/api/runs/:id/results",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const runId = dbId(req.params.id);
      const run = await db.get("SELECT 1 FROM runs WHERE id = $1", [runId]);
      if (!run) return notFound(reply, "Run");
      const body = (req.body ?? {}) as Record<string, unknown>;
      // The completed-run check and the write share one transaction, so a
      // result can never land in a run that was completed in between.
      const saved = await db.tx(
        async (tx): Promise<Record<string, unknown> | Refusal> => {
          const block = await runWriteBlock(tx, runId);
          if (block) return { code: 409, error: block };
          return recordResult(tx, runId, body);
        },
      );
      if ("error" in saved) return refuse(reply, saved as Refusal);
      return reply.code(201).send(saved);
    },
  );

  // ---- Automation runs ----------------------------------------------------

  /** What an automation run of the suite would execute right now: its
   *  active cases linked by spec + title, and the spec files that tag
   *  their case IDs (`@CAS-12`). */
  const suiteAutomationScope = async (suiteId: number) =>
    automationScope(
      await db.all<LinkedCase>(
        `SELECT id, case_key, automation_spec, automation_title FROM test_cases
          WHERE suite_id = $1 AND archived_at IS NULL
          ORDER BY sort_order, id`,
        [suiteId],
      ),
    );

  // GET /api/suites/:id/automation-scope — linked cases and tagged spec
  // files, so the UI can show what "Run automation" will execute.
  app.get(
    "/api/suites/:id/automation-scope",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
      if (!suite) return notFound(reply, "Suite");
      const { linked, tagged } = await suiteAutomationScope(dbId(req.params.id));
      return {
        linked: linked.map((c) => ({
          test_case_id: c.id,
          case_key: c.case_key ?? "",
          automation_spec: c.automation_spec,
          automation_title: c.automation_title,
        })),
        tagged: [...tagged.entries()].map(([file, caseKeys]) => ({
          file,
          case_keys: caseKeys,
        })),
        tagged_case_keys: taggedCaseIds(tagged),
      };
    },
  );
  // Local Playwright runner (milestone M4). POST starts a run and returns
  // 202 immediately; the runner works in the background and the UI polls
  // GET /api/automation-runs/:id until it is completed or failed. Only
  // one automation run at a time; specs live in apps/automation and are
  // never chosen by the client.

  app.post(
    "/api/suites/:id/automation-run",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
      if (!suite) return notFound(reply, "Suite");
      const busy = "An automation run is already in progress";
      if (await isAutomationRunning(db)) return conflict(reply, busy);
      const linked = await db.all<{ automation_spec: string; automation_title: string; n: number }>(
        `SELECT automation_spec, automation_title, COUNT(*) AS n FROM test_cases
          WHERE suite_id = $1 AND archived_at IS NULL
            AND automation_spec != '' AND automation_title != ''
          GROUP BY automation_spec, automation_title`,
        [dbId(req.params.id)],
      );
      if (linked.length === 0 && (await suiteAutomationScope(dbId(req.params.id))).tagged.size === 0) {
        return badRequest(
          reply,
          "No cases in this suite are linked to automation or tagged in a Playwright spec. Link a case to a Playwright spec and title, or tag a Playwright test with the case ID (for example @CAS-12).",
        );
      }
      const dup = linked.find((l) => l.n > 1);
      if (dup) {
        return conflict(
          reply,
          `${dup.n} cases link ${dup.automation_spec} — "${dup.automation_title}". Fix the duplicate link before running automation.`,
        );
      }
      const started = await startAutomationRun(db, dbId(req.params.id));
      if (!started) return conflict(reply, busy); // another start got in first
      const { automationRunId, runId } = started;
      return reply
        .code(202)
        .send({ automation_run_id: automationRunId, run_id: runId, status: "in_progress" });
    },
  );

  app.get(
    "/api/suites/:id/automation-runs",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const suite = await db.get("SELECT * FROM suites WHERE id = $1", [dbId(req.params.id)]);
      if (!suite) return notFound(reply, "Suite");
      return await db.all(
        "SELECT * FROM automation_runs WHERE suite_id = $1 ORDER BY id DESC",
        [dbId(req.params.id)],
      );
    },
  );

  app.get(
    "/api/automation-runs/:id",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const row = await db.get<AutomationRunRow>(
        "SELECT * FROM automation_runs WHERE id = $1",
        [dbId(req.params.id)],
      );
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
      const result = await db.get(
        "SELECT * FROM results WHERE id = $1",
        [dbId(req.params.resultId)],
      );
      if (!result) return notFound(reply, "Result");
      const rows = await db.all<AttachmentRow>(
        `SELECT id, result_id, filename, mime_type, size, created_at
          FROM attachments WHERE result_id = $1 ORDER BY id`,
        [dbId(req.params.resultId)],
      );
      return rows;
    },
  );

  app.post(
    "/api/results/:resultId/attachments",
    async (req: FastifyRequest<{ Params: { resultId: string } }>, reply) => {
      const result = await db.get<{ run_id: number }>(
        "SELECT * FROM results WHERE id = $1",
        [dbId(req.params.resultId)],
      );
      if (!result) return notFound(reply, "Result");
      // Refuse before reading the upload; checked again when it is stored.
      const block = await db.tx((tx) => runWriteBlock(tx, result.run_id));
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
      const stored = await db.tx(async (tx): Promise<AttachmentRow | Refusal> => {
        const lateBlock = await runWriteBlock(tx, result.run_id);
        if (lateBlock) return { code: 409, error: lateBlock };
        return storeAttachment(
          tx,
          dbId(req.params.resultId),
          file.filename,
          file.mimeType,
          file.data,
        );
      });
      if ("error" in stored) return refuse(reply, stored);
      return reply.code(201).send(attachmentView(stored));
    },
  );

  app.get(
    "/api/attachments/:id/download",
    async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const row = await db.get<AttachmentRow>(
        "SELECT * FROM attachments WHERE id = $1",
        [dbId(req.params.id)],
      );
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
      const row = await db.get<AttachmentRow>(
        "SELECT * FROM attachments WHERE id = $1",
        [dbId(req.params.id)],
      );
      if (!row) return notFound(reply, "Attachment");
      const block = await db.tx(async (tx) => {
        const result = await tx.get<{ run_id: number }>(
          "SELECT run_id FROM results WHERE id = $1",
          [row.result_id],
        );
        const refused = result ? await runWriteBlock(tx, result.run_id) : null;
        if (!refused) await tx.run("DELETE FROM attachments WHERE id = $1", [row.id]);
        return refused;
      });
      if (block) return conflict(reply, block);
      removeAttachmentFile(row.stored_name);
      return reply.code(204).send();
    },
  );
}
