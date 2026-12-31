import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, dbId, isDbReady, openDb } from "../db.js";
import { createTestDb, dropTestDb } from "./testDb.js";

beforeEach(createTestDb);
afterEach(dropTestDb);

describe("openDb", () => {
  it("applies the schema once and keeps the data on the next start", async () => {
    const db = await openDb();
    await db.run("INSERT INTO projects (name, key) VALUES ('Kept', 'KPT')");
    await closeDb();

    const again = await openDb();
    expect(await again.all("SELECT name, key FROM projects")).toEqual([
      { name: "Kept", key: "KPT" },
    ]);
    expect(await again.all("SELECT name FROM schema_migrations ORDER BY name")).toEqual([
      { name: "001_init.sql" },
      { name: "002_case_tags.sql" },
    ]);
  });

  it("brings a database that has only 001_init.sql up to date", async () => {
    const db = await openDb();
    // A database created before migration 002 existed.
    await db.run("ALTER TABLE automation_runs DROP COLUMN unknown_tag_count");
    await db.run("DELETE FROM schema_migrations WHERE name = '002_case_tags.sql'");
    await closeDb();

    const again = await openDb();
    expect(
      await again.all(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'automation_runs' AND column_name = 'unknown_tag_count'`,
      ),
    ).toEqual([{ column_name: "unknown_tag_count" }]);
  });

  it("fails with an address and a next step, without the password", async () => {
    const url = process.env.CASERRA_DATABASE_URL;
    process.env.CASERRA_DATABASE_URL = "postgres://user:hunter2@127.0.0.1:1/nowhere";
    try {
      const err = await openDb({ waitMs: 50 }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      const { message } = err as Error;
      expect(message).toContain("127.0.0.1:1/nowhere");
      expect(message).toContain("docker compose up -d db");
      expect(message).not.toContain("hunter2");
      expect(await isDbReady()).toBe(false);
    } finally {
      process.env.CASERRA_DATABASE_URL = url;
    }
  });

  it("does not wait when the database does not exist", async () => {
    const url = process.env.CASERRA_DATABASE_URL;
    process.env.CASERRA_DATABASE_URL = `${url}_missing`;
    try {
      await expect(openDb({ waitMs: 60_000 })).rejects.toThrow(/Check CASERRA_DATABASE_URL/);
    } finally {
      process.env.CASERRA_DATABASE_URL = url;
    }
  });
});

describe("queries", () => {
  it("returns times as UTC text and counts as numbers", async () => {
    const db = await openDb();
    expect(
      await db.get(
        "SELECT TIMESTAMPTZ '2026-12-22 17:00:00.9+07' AS at, COUNT(*) AS n FROM projects",
      ),
    ).toEqual({ at: "2026-12-22 10:00:00", n: 0 });
  });

  it("rolls a transaction back when it throws", async () => {
    const db = await openDb();
    await expect(
      db.tx(async (tx) => {
        await tx.run("INSERT INTO projects (name, key) VALUES ('Gone', 'GON')");
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await db.all("SELECT * FROM projects")).toEqual([]);
  });

  it("drops NUL characters, which PostgreSQL text cannot hold", async () => {
    const db = await openDb();
    expect(await db.get("SELECT $1::text AS t", ["a\0b"])).toEqual({ t: "ab" });
  });

  it("turns anything that cannot be an ID into 0", () => {
    expect(dbId("12")).toBe(12);
    for (const bad of ["abc", "1.5", "-1", "99999999999", "", undefined]) expect(dbId(bad)).toBe(0);
  });
});
