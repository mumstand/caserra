export type ResultStatus = "passed" | "failed" | "blocked" | "skipped";

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  untested: number;
}

export function summarizeResults(
  results: { status: ResultStatus }[],
  totalCases: number,
): RunSummary {
  const summary: RunSummary = {
    total: totalCases,
    passed: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
    untested: 0,
  };
  for (const r of results) summary[r.status] += 1;
  summary.untested = totalCases - results.length;
  return summary;
}
