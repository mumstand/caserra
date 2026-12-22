import type { DatabaseSync } from "node:sqlite";

/**
 * Readable test case IDs (migration 007).
 *
 * Every project has a short key such as "CHK", and every test case gets
 * an ID made of that key and a number counted per project: CHK-1, CHK-2,
 * ... The ID is assigned once, when the case is created, and never
 * changes afterwards: editing, reordering, moving the case (even to a
 * suite of another project) or archiving it keeps the same ID, and a
 * number is never reused. Runs copy the ID into their snapshot, so run
 * pages and exports show the same ID the suite shows.
 *
 * A project key is 2 to 10 characters, letters A-Z and digits, starting
 * with a letter. It is chosen when the project is created (or derived
 * from the project name) and cannot be changed later, so IDs that people
 * have already copied into tickets, sheets or test titles stay valid.
 */

export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

export const PROJECT_KEY_RULE =
  "2 to 10 letters or digits, starting with a letter (for example CHK)";

/** Trim and upper-case a key the user typed; does not validate. */
export function normalizeProjectKey(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidProjectKey(key: string): boolean {
  return PROJECT_KEY_PATTERN.test(key);
}

/** A test case ID such as "chk-12" or " CHK-12 " in canonical form. */
export function normalizeCaseKey(raw: string): string {
  return raw.trim().toUpperCase();
}

/**
 * A key suggested from a project name: the initials of a name with
 * several words ("Mobile Checkout" -> "MC"), or the first three letters
 * of a one-word name ("Checkout" -> "CHE"). Accents are dropped and
 * leading digits skipped; falls back to "PRJ".
 */
export function deriveProjectKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((w) => w !== "");
  const initials = words.map((w) => w[0]).join("").replace(/^[0-9]+/, "").slice(0, 4);
  const firstWord = (words.join("").replace(/^[0-9]+/, "")).slice(0, 3);
  const candidate = words.length >= 2 && initials.length >= 2 ? initials : firstWord;
  return isValidProjectKey(candidate) ? candidate : "PRJ";
}

/** `base`, or `base2`, `base3`, ... when the base is already taken. */
export function uniqueProjectKey(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = String(n);
    const candidate = base.slice(0, 10 - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

function takenProjectKeys(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT key FROM projects WHERE key IS NOT NULL")
    .all() as unknown as { key: string }[];
  return new Set(rows.map((r) => r.key));
}

export function projectKeyTaken(db: DatabaseSync, key: string): boolean {
  return db.prepare("SELECT 1 FROM projects WHERE key = ?").get(key) !== undefined;
}

/** A free key derived from the project name. */
export function suggestProjectKey(db: DatabaseSync, name: string): string {
  return uniqueProjectKey(deriveProjectKey(name), takenProjectKeys(db));
}

/**
 * Reserve the next test case ID of the project that owns `suiteId` and
 * return it. Call inside the same transaction as the INSERT of the case,
 * so a failed insert does not use up a number.
 */
export function allocateCaseKey(db: DatabaseSync, suiteId: number): string {
  const row = db
    .prepare(
      `UPDATE projects SET next_case_number = next_case_number + 1
        WHERE id = (SELECT project_id FROM suites WHERE id = ?)
        RETURNING key, next_case_number - 1 AS number`,
    )
    .get(suiteId) as { key: string | null; number: number } | undefined;
  if (!row || !row.key) {
    throw new Error(`Suite ${suiteId} has no project with a key; cannot assign a case ID`);
  }
  return `${row.key}-${row.number}`;
}

/**
 * Migration 007 step that SQL alone cannot do: give every existing
 * project a key derived from its name, then number its cases (archived
 * ones too, so their IDs are never handed out again) in the order they
 * were created, and copy the IDs into existing run snapshots.
 */
export function backfillCaseKeys(db: DatabaseSync): void {
  const projects = db
    .prepare("SELECT id, name, key FROM projects ORDER BY id")
    .all() as unknown as { id: number; name: string; key: string | null }[];
  const taken = new Set(projects.flatMap((p) => (p.key ? [p.key] : [])));
  for (const p of projects) {
    if (p.key) continue;
    const key = uniqueProjectKey(deriveProjectKey(p.name), taken);
    taken.add(key);
    db.prepare("UPDATE projects SET key = ? WHERE id = ?").run(key, p.id);
    p.key = key;
  }
  for (const p of projects) {
    const cases = db
      .prepare(
        `SELECT c.id FROM test_cases c JOIN suites s ON s.id = c.suite_id
          WHERE s.project_id = ? AND c.case_key IS NULL
          ORDER BY c.id`,
      )
      .all(p.id) as unknown as { id: number }[];
    const start = (
      db.prepare("SELECT next_case_number AS n FROM projects WHERE id = ?").get(p.id) as {
        n: number;
      }
    ).n;
    let n = start;
    for (const c of cases) {
      db.prepare("UPDATE test_cases SET case_key = ? WHERE id = ?").run(`${p.key}-${n}`, c.id);
      n++;
    }
    db.prepare("UPDATE projects SET next_case_number = ? WHERE id = ?").run(n, p.id);
  }
  db.exec(
    `UPDATE run_cases
        SET case_key = COALESCE((SELECT case_key FROM test_cases WHERE id = run_cases.test_case_id), '')
      WHERE case_key = ''`,
  );
  const missing = (
    db.prepare("SELECT COUNT(*) AS n FROM test_cases WHERE case_key IS NULL").get() as { n: number }
  ).n;
  if (missing > 0) {
    throw new Error(`${missing} test case(s) could not be given an ID; nothing was changed.`);
  }
}
