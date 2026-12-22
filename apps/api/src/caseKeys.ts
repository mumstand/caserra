import type { Queries } from "./db.js";

/**
 * Readable test case IDs.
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

async function takenProjectKeys(db: Queries): Promise<Set<string>> {
  const rows = await db.all<{ key: string }>("SELECT key FROM projects");
  return new Set(rows.map((r) => r.key));
}

/**
 * A free key derived from the project name. Call in the transaction that
 * inserts the project, after lockAuthoring(), so it is still free then.
 */
export async function suggestProjectKey(tx: Queries, name: string): Promise<string> {
  return uniqueProjectKey(deriveProjectKey(name), await takenProjectKeys(tx));
}

/**
 * Reserve the next test case ID of the project that owns `suiteId` and
 * return it. Call inside the same transaction as the INSERT of the case,
 * so a failed insert does not use up a number.
 */
export async function allocateCaseKey(tx: Queries, suiteId: number): Promise<string> {
  const row = await tx.get<{ key: string; number: number }>(
    `UPDATE projects SET next_case_number = next_case_number + 1
      WHERE id = (SELECT project_id FROM suites WHERE id = $1)
      RETURNING key, next_case_number - 1 AS number`,
    [suiteId],
  );
  if (!row) throw new Error(`Suite ${suiteId} has no project; cannot assign a case ID`);
  return `${row.key}-${row.number}`;
}
