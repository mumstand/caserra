const API_BASE: string =
  (import.meta as unknown as { env: Record<string, string | undefined> }).env
    .VITE_API_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface Project {
  id: number;
  /** Prefix of every case ID in the project, e.g. "CHK" for CHK-12. */
  key: string;
  name: string;
  description: string;
  created_at: string;
}

export interface Suite {
  id: number;
  project_id: number;
  name: string;
  description: string;
  created_at: string;
}

export type Priority = "low" | "medium" | "high";

export interface TestCase {
  id: number;
  /** Readable ID such as "CHK-12". Assigned once, never changes. */
  case_key: string;
  suite_id: number;
  title: string;
  description: string;
  priority: Priority;
  preconditions: string;
  steps: string[];
  expected_result: string;
  requirement_link: string;
  automation_spec: string;
  automation_title: string;
  sort_order: number;
  created_at: string;
}

export type CaseInput = Omit<
  TestCase,
  "id" | "case_key" | "suite_id" | "created_at" | "sort_order"
>;

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  untested: number;
}

export type ExportFormat = "csv" | "json";

export type ResultStatus = "passed" | "failed" | "blocked" | "skipped";

export interface RunResult {
  id: number;
  run_id: number;
  test_case_id: number;
  status: ResultStatus;
  note: string;
  attachment_count?: number;
}

export interface Attachment {
  id: number;
  result_id: number;
  filename: string;
  mime_type: string;
  size: number;
  created_at: string;
}

export interface Run {
  id: number;
  suite_id: number;
  name: string;
  status: "in_progress" | "completed";
  created_at: string;
  completed_at: string | null;
}

export interface AutomationRun {
  id: number;
  suite_id: number;
  run_id: number;
  status: "in_progress" | "completed" | "failed";
  error: string;
  mapped_count: number;
  missing_count: number;
  unmatched_count: number;
  ambiguous_count: number;
  /** Tagged case IDs of the run's project that are not in the run. */
  unknown_tag_count: number;
  evidence_error: string;
  created_at: string;
  finished_at: string | null;
}

export interface AutomationRunDetail extends AutomationRun {
  log_tail: string;
}

/** What "Run automation" executes for a suite: linked cases and the spec
 *  files that tag the suite's case IDs (for example @CAS-12). */
export interface AutomationScope {
  linked: {
    test_case_id: number;
    case_key: string;
    automation_spec: string;
    automation_title: string;
  }[];
  tagged: { file: string; case_keys: string[] }[];
  tagged_case_keys: string[];
}

/** A run's own copy of a test case, taken when the run started. Editing
 *  or deleting the case later does not change it. */
export interface RunCase {
  id: number;
  run_id: number;
  test_case_id: number;
  case_key: string;
  case_version: number;
  title: string;
  description: string;
  priority: Priority;
  preconditions: string;
  steps: string[];
  expected_result: string;
  requirement_link: string;
  automation_spec: string;
  automation_title: string;
  sort_order: number;
}

export interface RunDetail extends Run {
  summary: RunSummary;
  cases: RunCase[];
  results: RunResult[];
  automation: AutomationRun | null;
}

async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE}${path}`, { method: "POST", body: form });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return (await res.json()) as T;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const api = {
  listProjects: () => request<Project[]>("/api/projects"),
  /** `key` is optional; the API derives one from the name when it is empty. */
  createProject: (name: string, description: string, key = "") =>
    request<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify(key ? { name, description, key } : { name, description }),
    }),
  getProject: (id: number) => request<Project>(`/api/projects/${id}`),
  listSuites: (projectId: number) => request<Suite[]>(`/api/projects/${projectId}/suites`),
  createSuite: (projectId: number, name: string, description: string) =>
    request<Suite>(`/api/projects/${projectId}/suites`, {
      method: "POST",
      body: JSON.stringify({ name, description }),
    }),
  listCases: (suiteId: number) => request<TestCase[]>(`/api/suites/${suiteId}/cases`),
  createCase: (suiteId: number, input: CaseInput) =>
    request<TestCase>(`/api/suites/${suiteId}/cases`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateCase: (id: number, input: Partial<CaseInput>) =>
    request<TestCase>(`/api/cases/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteCase: (id: number) =>
    request<void>(`/api/cases/${id}`, { method: "DELETE" }),
  moveCase: (id: number, suiteId: number) =>
    request<TestCase>(`/api/cases/${id}/move`, {
      method: "POST",
      body: JSON.stringify({ suite_id: suiteId }),
    }),
  reorderCase: (id: number, direction: "up" | "down") =>
    request<TestCase>(`/api/cases/${id}/reorder`, {
      method: "POST",
      body: JSON.stringify({ direction }),
    }),
  listRuns: (suiteId: number) => request<Run[]>(`/api/suites/${suiteId}/runs`),
  startRun: (suiteId: number, name: string) =>
    request<Run>(`/api/suites/${suiteId}/runs`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  getRun: (runId: number) => request<RunDetail>(`/api/runs/${runId}`),
  /** Record a status. Leave `note` out to keep the note already saved on
   *  the result; send a string (even "") to replace it. */
  recordResult: (runId: number, test_case_id: number, status: ResultStatus, note?: string) =>
    request<RunResult>(`/api/runs/${runId}/results`, {
      method: "POST",
      body: JSON.stringify(note === undefined ? { test_case_id, status } : { test_case_id, status, note }),
    }),
  completeRun: (runId: number) =>
    request<Run>(`/api/runs/${runId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "completed" }),
    }),
  listAttachments: (resultId: number) =>
    request<Attachment[]>(`/api/results/${resultId}/attachments`),
  listRunAttachments: (runId: number) =>
    request<Attachment[]>(`/api/runs/${runId}/attachments`),
  startAutomationRun: (suiteId: number) =>
    request<{ automation_run_id: number; run_id: number; status: "in_progress" }>(
      `/api/suites/${suiteId}/automation-run`,
      { method: "POST" },
    ),
  getAutomationScope: (suiteId: number) =>
    request<AutomationScope>(`/api/suites/${suiteId}/automation-scope`),
  listAutomationRuns: (suiteId: number) =>
    request<AutomationRun[]>(`/api/suites/${suiteId}/automation-runs`),
  getAutomationRun: (id: number) =>
    request<AutomationRunDetail>(`/api/automation-runs/${id}`),
  uploadAttachment: (resultId: number, file: File) =>
    upload<Attachment>(`/api/results/${resultId}/attachments`, file),
  deleteAttachment: (id: number) =>
    request<void>(`/api/attachments/${id}`, { method: "DELETE" }),
  attachmentDownloadUrl: (id: number) =>
    `${API_BASE}/api/attachments/${id}/download`,
  /** Download links for a suite's cases and a run's results. */
  suiteCasesExportUrl: (suiteId: number, format: ExportFormat) =>
    `${API_BASE}/api/suites/${suiteId}/cases/export?format=${format}`,
  runResultsExportUrl: (runId: number, format: ExportFormat) =>
    `${API_BASE}/api/runs/${runId}/export?format=${format}`,
};
