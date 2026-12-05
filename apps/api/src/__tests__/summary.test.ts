import { describe, expect, it } from "vitest";
import { summarizeResults } from "../summary.js";

describe("summarizeResults", () => {
  it("counts each status and the cases with no result yet", () => {
    const summary = summarizeResults(
      [
        { status: "passed" },
        { status: "passed" },
        { status: "failed" },
        { status: "skipped" },
      ],
      6,
    );
    expect(summary).toEqual({
      total: 6,
      passed: 2,
      failed: 1,
      blocked: 0,
      skipped: 1,
      untested: 2,
    });
  });

  it("reports everything untested for a fresh run", () => {
    expect(summarizeResults([], 4).untested).toBe(4);
  });
});
