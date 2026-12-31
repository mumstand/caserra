import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Playwright tags that name a Caserra test case, such as `@CAS-12`.
 *
 * A Playwright test can carry case IDs in two ways, and both count:
 *
 *   test("guest checkout @CAS-12", async ({ page }) => { ... });
 *   test("guest checkout", { tag: ["@CAS-12", "@smoke"] }, async ({ page }) => { ... });
 *
 * Tags on a `test.describe` apply to every test inside it. Only tags
 * shaped like a case ID (project key, dash, number) are read; other tags
 * such as `@smoke` are ignored. Matching ignores letter case, so
 * `@cas-12` names the same case as `@CAS-12`.
 */

/** A case ID on its own: project key (2-10 chars, starts with a letter), dash, number. */
const CASE_ID = /^[A-Z][A-Z0-9]{1,9}-[0-9]+$/;

/** An `@CAS-12` token inside a title or a spec file. A letter, digit, `_`
 *  or `-` right after the number means it is part of a longer word. */
const CASE_ID_TOKEN = /@([A-Za-z][A-Za-z0-9]{1,9}-[0-9]+)(?![A-Za-z0-9_-])/g;

/** Canonical case ID for a tag ("@cas-12", "CAS-12" -> "CAS-12"), or null
 *  when the tag is not shaped like a case ID. */
export function caseIdFromTag(tag: string): string | null {
  const id = tag.trim().replace(/^@/, "").toUpperCase();
  return CASE_ID.test(id) ? id : null;
}

/** Every `@CAS-12` style case ID written in a piece of text, upper-cased,
 *  in order of appearance, without duplicates. */
export function caseIdsInText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CASE_ID_TOKEN)) {
    const id = m[1].toUpperCase();
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** The project key part of a case ID ("CAS-12" -> "CAS"). */
export function projectKeyOf(caseId: string): string {
  return caseId.slice(0, caseId.lastIndexOf("-"));
}

/**
 * A regex source for Playwright's `--grep` that matches the tag of one
 * case ID in any letter case, and not a longer ID that starts with it
 * (`@CAS-1` must not select `@CAS-12`). Playwright tests `--grep`
 * against the project, file, describe and test titles plus the tags, so
 * this finds both title tags and `{ tag }` annotations.
 */
export function caseIdGrep(caseId: string): string {
  const anyCase = [...caseId]
    .map((ch) => (/[A-Z]/.test(ch) ? `[${ch}${ch.toLowerCase()}]` : ch))
    .join("");
  return `@${anyCase}(?![A-Za-z0-9_-])`;
}

/** File names Playwright treats as tests by default. */
const SPEC_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;

/** Spec files bigger than this are not scanned for tags. */
const MAX_SCANNED_BYTES = 2 * 1024 * 1024;

/**
 * Which spec files under `specsDir` mention which of `caseIds` as an
 * `@CAS-12` token. This is a plain text scan, used only to decide which
 * files a suite's automation run loads; the Playwright report decides
 * what is recorded. Tags built at run time (for example from a template
 * string) are not found by the scan. Returns paths relative to
 * `specsDir`, with forward slashes, sorted.
 */
export function findTaggedSpecFiles(
  specsDir: string,
  caseIds: Iterable<string>,
): Map<string, string[]> {
  const wanted = new Set([...caseIds].map((id) => id.toUpperCase()));
  const found = new Map<string, string[]>();
  if (wanted.size === 0) return found;
  const walk = (dir: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const path = join(dir, entry);
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(path);
        continue;
      }
      if (!SPEC_FILE.test(entry) || st.size > MAX_SCANNED_BYTES) continue;
      let text = "";
      try {
        text = readFileSync(path, "utf-8");
      } catch {
        continue;
      }
      const ids = caseIdsInText(text).filter((id) => wanted.has(id));
      if (ids.length > 0) {
        found.set(relative(specsDir, path).replace(/\\/g, "/"), ids);
      }
    }
  };
  walk(specsDir);
  return new Map([...found.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
