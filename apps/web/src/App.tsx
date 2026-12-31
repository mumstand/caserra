import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  api,
  formatFileSize,
  type Attachment,
  type AutomationRunDetail,
  type AutomationScope,
  type Priority,
  type Project,
  type ResultStatus,
  type Run,
  type RunCase,
  type RunDetail,
  type Suite,
  type TestCase,
} from "./api";

type View =
  | { name: "projects" }
  | { name: "project"; projectId: number }
  | { name: "suite"; projectId: number; suiteId: number }
  | { name: "run"; projectId: number; suiteId: number; runId: number };

const RESULT_STATUSES: ResultStatus[] = ["passed", "failed", "blocked", "skipped"];

function useError() {
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, []);
  return { error, setError, run };
}

export default function App() {
  const [view, setView] = useState<View>({ name: "projects" });
  const [projectName, setProjectName] = useState("");

  return (
    <>
      <header>
        <h1>
          <a href="#" onClick={(e) => { e.preventDefault(); setView({ name: "projects" }); }}>
            Caserra
          </a>
        </h1>
        <span>test case management for small QA teams</span>
      </header>
      <main>
        {view.name === "projects" && (
          <ProjectsView onOpen={(projectId) => setView({ name: "project", projectId })} />
        )}
        {view.name === "project" && (
          <ProjectView
            projectId={view.projectId}
            onBack={() => setView({ name: "projects" })}
            onOpenSuite={(suiteId) =>
              setView({ name: "suite", projectId: view.projectId, suiteId })
            }
            onProjectName={setProjectName}
          />
        )}
        {view.name === "suite" && (
          <SuiteView
            projectId={view.projectId}
            suiteId={view.suiteId}
            projectName={projectName}
            onBack={() => setView({ name: "project", projectId: view.projectId })}
            onOpenRun={(runId) =>
              setView({ name: "run", projectId: view.projectId, suiteId: view.suiteId, runId })
            }
          />
        )}
        {view.name === "run" && (
          <RunView
            runId={view.runId}
            onBack={() =>
              setView({ name: "suite", projectId: view.projectId, suiteId: view.suiteId })
            }
          />
        )}
      </main>
    </>
  );
}

function ProjectsView({ onOpen }: { onOpen: (id: number) => void }) {
  const { error, run } = useError();
  const [projects, setProjects] = useState<Project[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [key, setKey] = useState("");

  const load = useCallback(() => run(async () => setProjects(await api.listProjects())), [run]);
  useEffect(() => {
    void load();
  }, [load]);

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api.createProject(name.trim(), description.trim(), key.trim());
      setName("");
      setDescription("");
      setKey("");
      await load();
    });
  }

  return (
    <>
      <h2>Projects</h2>
      {error && <div className="error">{error}</div>}
      {projects.length === 0 && (
        <p className="muted">
          No projects yet. Create one below, or run the seed script to load the demo project.
        </p>
      )}
      {projects.map((p) => (
        <div className="card" key={p.id}>
          <h3>
            <a href="#" onClick={(e) => { e.preventDefault(); onOpen(p.id); }}>
              {p.name}
            </a>
            <span className="badge" title="Case IDs in this project start with this key">
              {p.key}
            </span>
          </h3>
          {p.description && <p>{p.description}</p>}
        </div>
      ))}
      <h3>New project</h3>
      <form onSubmit={submit}>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Key (optional)
          <input
            value={key}
            onChange={(e) => setKey(e.target.value.toUpperCase())}
            placeholder="e.g. CHK"
            maxLength={10}
            pattern="[A-Za-z][A-Za-z0-9]{1,9}"
            title="2 to 10 letters or digits, starting with a letter"
            aria-describedby="project-key-hint"
          />
        </label>
        <p className="muted" id="project-key-hint">
          Case IDs in this project start with the key, like CHK-1, CHK-2. Leave it empty to
          make one from the name. The key cannot be changed later.
        </p>
        <button type="submit">Create project</button>
      </form>
    </>
  );
}

function ProjectView({
  projectId,
  onBack,
  onOpenSuite,
  onProjectName,
}: {
  projectId: number;
  onBack: () => void;
  onOpenSuite: (id: number) => void;
  onProjectName: (name: string) => void;
}) {
  const { error, run } = useError();
  const [project, setProject] = useState<Project | null>(null);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const load = useCallback(
    () =>
      run(async () => {
        const p = await api.getProject(projectId);
        setProject(p);
        onProjectName(p.name);
        setSuites(await api.listSuites(projectId));
      }),
    [run, projectId, onProjectName],
  );
  useEffect(() => {
    void load();
  }, [load]);

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api.createSuite(projectId, name.trim(), description.trim());
      setName("");
      setDescription("");
      await load();
    });
  }

  return (
    <>
      <p><a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>← All projects</a></p>
      <h2>
        {project ? project.name : "Project"}
        {project && (
          <span className="badge" title="Case IDs in this project start with this key">
            {project.key}
          </span>
        )}
      </h2>
      {project?.description && <p className="muted">{project.description}</p>}
      {error && <div className="error">{error}</div>}
      <h3>Suites</h3>
      {suites.length === 0 && <p className="muted">No suites yet.</p>}
      {suites.map((s) => (
        <div className="card" key={s.id}>
          <h3>
            <a href="#" onClick={(e) => { e.preventDefault(); onOpenSuite(s.id); }}>
              {s.name}
            </a>
          </h3>
          {s.description && <p>{s.description}</p>}
        </div>
      ))}
      <h3>New suite</h3>
      <form onSubmit={submit}>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <button type="submit">Create suite</button>
      </form>
    </>
  );
}

function SuiteView({
  projectId,
  suiteId,
  onBack,
  onOpenRun,
}: {
  projectId: number;
  suiteId: number;
  projectName: string;
  onBack: () => void;
  onOpenRun: (id: number) => void;
}) {
  const { error, run } = useError();
  const [cases, setCases] = useState<TestCase[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [preconditions, setPreconditions] = useState("");
  const [requirementLink, setRequirementLink] = useState("");
  const [automationSpec, setAutomationSpec] = useState("");
  const [automationTitle, setAutomationTitle] = useState("");
  const [stepsText, setStepsText] = useState("");
  const [expected, setExpected] = useState("");
  const [runName, setRunName] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingKey, setEditingKey] = useState("");
  const [caseFilter, setCaseFilter] = useState("");
  const [automation, setAutomation] = useState<AutomationRunDetail | null>(null);
  const [automationBusy, setAutomationBusy] = useState(false);

  const [scope, setScope] = useState<AutomationScope | null>(null);

  const linkedCases = cases.filter((c) => c.automation_spec && c.automation_title);
  const taggedKeys = scope?.tagged_case_keys ?? [];
  const canRunAutomation = linkedCases.length > 0 || taggedKeys.length > 0;

  const load = useCallback(
    () =>
      run(async () => {
        setCases(await api.listCases(suiteId));
        setRuns(await api.listRuns(suiteId));
        setSuites(await api.listSuites(projectId));
        setScope(await api.getAutomationScope(suiteId));
      }),
    [run, suiteId, projectId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  // Poll the running automation run until it finishes, then open its run.
  useEffect(() => {
    if (!automation || automation.status !== "in_progress") return;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const next = await api.getAutomationRun(automation.id);
          setAutomation(next);
          if (next.status !== "in_progress") {
            setAutomationBusy(false);
            await load();
            if (next.status === "completed" && next.run_id) onOpenRun(next.run_id);
          }
        } catch {
          setAutomationBusy(false);
        }
      })();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [automation, load, onOpenRun]);

  function resetForm() {
    setTitle("");
    setDescription("");
    setPriority("medium");
    setPreconditions("");
    setRequirementLink("");
    setAutomationSpec("");
    setAutomationTitle("");
    setStepsText("");
    setExpected("");
    setEditingId(null);
  }

  function submitCase(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const input = {
        title: title.trim(),
        description: description.trim(),
        priority,
        preconditions: preconditions.trim(),
        requirement_link: requirementLink.trim(),
        automation_spec: automationSpec.trim(),
        automation_title: automationTitle.trim(),
        steps: stepsText.split("\n").map((s) => s.trim()).filter(Boolean),
        expected_result: expected.trim(),
      };
      if (editingId !== null) {
        await api.updateCase(editingId, input);
      } else {
        await api.createCase(suiteId, input);
      }
      resetForm();
      await load();
    });
  }

  function startEdit(c: TestCase) {
    setEditingId(c.id);
    setEditingKey(c.case_key);
    setTitle(c.title);
    setDescription(c.description);
    setPriority(c.priority);
    setPreconditions(c.preconditions);
    setRequirementLink(c.requirement_link);
    setAutomationSpec(c.automation_spec);
    setAutomationTitle(c.automation_title);
    setStepsText(c.steps.join("\n"));
    setExpected(c.expected_result);
  }

  function removeCase(c: TestCase) {
    if (!window.confirm(`Delete test case ${c.case_key} "${c.title}"?`)) return;
    void run(async () => {
      await api.deleteCase(c.id);
      await load();
    });
  }

  function moveCase(c: TestCase, targetSuiteId: number) {
    void run(async () => {
      await api.moveCase(c.id, targetSuiteId);
      await load();
    });
  }

  function reorderCase(c: TestCase, direction: "up" | "down") {
    void run(async () => {
      await api.reorderCase(c.id, direction);
      await load();
    });
  }

  const otherSuites = suites.filter((s) => s.id !== suiteId);

  // Filter by case ID or title; `i` stays the case's place in the full
  // list so the reorder buttons keep working while a filter is on.
  const filterText = caseFilter.trim().toLowerCase();
  const visibleCases = cases
    .map((c, i) => ({ c, i }))
    .filter(
      ({ c }) =>
        filterText === "" ||
        c.case_key.toLowerCase().includes(filterText) ||
        c.title.toLowerCase().includes(filterText),
    );

  function startRun(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const created = await api.startRun(suiteId, runName.trim());
      onOpenRun(created.id);
    });
  }

  function runAutomation() {
    void run(async () => {
      setAutomationBusy(true);
      setAutomation(null);
      const created = await api.startAutomationRun(suiteId);
      setAutomation({
        id: created.automation_run_id,
        suite_id: suiteId,
        run_id: created.run_id,
        status: "in_progress",
        error: "",
        mapped_count: 0,
        missing_count: 0,
        unmatched_count: 0,
        ambiguous_count: 0,
        unknown_tag_count: 0,
        evidence_error: "",
        created_at: new Date().toISOString(),
        finished_at: null,
        log_tail: "",
      });
    });
  }

  return (
    <>
      <p><a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>← Back to project</a></p>
      <h2>Test cases</h2>
      {error && <div className="error">{error}</div>}
      {cases.length === 0 && <p className="muted">No test cases in this suite yet.</p>}
      {cases.length > 0 && (
        <p className="row export-links">
          Export cases:
          <a className="button-link" href={api.suiteCasesExportUrl(suiteId, "csv")} download>
            CSV (Excel, Google Sheets)
          </a>
          <a className="button-link" href={api.suiteCasesExportUrl(suiteId, "json")} download>
            JSON
          </a>
        </p>
      )}
      {cases.length > 0 && (
        <label className="case-filter">
          Find a case
          <input
            type="search"
            value={caseFilter}
            onChange={(e) => setCaseFilter(e.target.value)}
            placeholder="ID or title, e.g. CHK-12"
          />
        </label>
      )}
      {cases.length > 0 && visibleCases.length === 0 && (
        <p className="muted">No case in this suite matches "{caseFilter.trim()}".</p>
      )}
      {visibleCases.map(({ c, i }) => (
        <div className="card" key={c.id}>
          <h3>
            <span className="case-key">{c.case_key}</span>
            {c.title}
            <span className="badge">{c.priority}</span>
          </h3>
          {c.description && <p>{c.description}</p>}
          {c.requirement_link && (
            <p>
              Requirement:{" "}
              {/^https?:\/\//.test(c.requirement_link) ? (
                <a href={c.requirement_link} target="_blank" rel="noreferrer">
                  {c.requirement_link}
                </a>
              ) : (
                c.requirement_link
              )}
            </p>
          )}
          {c.automation_spec && c.automation_title && (
            <p>
              Automation: {c.automation_spec} — {c.automation_title}
            </p>
          )}
          {c.preconditions && <p>Preconditions: {c.preconditions}</p>}
          {c.steps.length > 0 && (
            <ol className="steps">
              {c.steps.map((s, j) => (
                <li key={j}>{s}</li>
              ))}
            </ol>
          )}
          {c.expected_result && <p>Expected: {c.expected_result}</p>}
          <div className="row">
            <button className="secondary" onClick={() => startEdit(c)}>
              Edit
            </button>
            <button className="secondary" onClick={() => removeCase(c)}>
              Delete
            </button>
            <button
              className="secondary"
              onClick={() => reorderCase(c, "up")}
              disabled={i === 0}
            >
              ↑
            </button>
            <button
              className="secondary"
              onClick={() => reorderCase(c, "down")}
              disabled={i === cases.length - 1}
            >
              ↓
            </button>
            {otherSuites.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const target = Number(e.target.value);
                  if (target) moveCase(c, target);
                }}
              >
                <option value="">Move to…</option>
                {otherSuites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      ))}
      <h3>{editingId !== null ? `Edit test case ${editingKey}` : "New test case"}</h3>
      <form onSubmit={submitCase}>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label>
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Priority
          <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </label>
        <label>
          Preconditions
          <input value={preconditions} onChange={(e) => setPreconditions(e.target.value)} />
        </label>
        <label>
          Requirement link
          <input
            value={requirementLink}
            onChange={(e) => setRequirementLink(e.target.value)}
            placeholder="DEMO-101 or https://…"
          />
        </label>
        <label>
          Automation spec
          <input
            value={automationSpec}
            onChange={(e) => setAutomationSpec(e.target.value)}
            placeholder="demo.spec.ts"
          />
        </label>
        <label>
          Automation test title
          <input
            value={automationTitle}
            onChange={(e) => setAutomationTitle(e.target.value)}
            placeholder="demo page has the expected title"
          />
        </label>
        <label>
          Steps (one per line)
          <textarea rows={4} value={stepsText} onChange={(e) => setStepsText(e.target.value)} />
        </label>
        <label>
          Expected result
          <input value={expected} onChange={(e) => setExpected(e.target.value)} />
        </label>
        <button type="submit">{editingId !== null ? "Save changes" : "Add test case"}</button>
        {editingId !== null && (
          <button type="button" className="secondary" onClick={resetForm}>
            Cancel
          </button>
        )}
      </form>

      <h3>Runs</h3>
      {automation && (
        <p>
          Automation {automation.status === "in_progress" ? "running…" : automation.status}
          {automation.status === "failed" && automation.error
            ? `: ${automation.error}`
            : ""}
        </p>
      )}
      <div className="row">
        <button
          type="button"
          onClick={runAutomation}
          disabled={!canRunAutomation || automationBusy}
        >
          {automationBusy ? "Automation running…" : "Run automation"}
        </button>
      </div>
      {!canRunAutomation ? (
        <p className="muted">
          Link a test case to a Playwright spec and title, or tag a Playwright test with
          the case ID (for example @{cases[0]?.case_key || "CAS-12"}), to enable
          automation runs.
        </p>
      ) : (
        <>
          {linkedCases.length > 0 && (
            <p className="muted">
              Runs the {linkedCases.length} linked test(s) in this suite:{" "}
              {linkedCases.map((c) => `${c.automation_spec} — ${c.automation_title}`).join("; ")}
            </p>
          )}
          {taggedKeys.length > 0 && (
            <p className="muted">
              Runs the tests tagged with {taggedKeys.length} case ID(s) of this suite:{" "}
              {scope?.tagged
                .map((t) => `${t.file} (${t.case_keys.map((k) => `@${k}`).join(", ")})`)
                .join("; ")}
            </p>
          )}
        </>
      )}
      {runs.length === 0 && <p className="muted">No runs yet.</p>}
      {runs.map((r) => (
        <div className="card" key={r.id}>
          <h3>
            <a href="#" onClick={(e) => { e.preventDefault(); onOpenRun(r.id); }}>
              {r.name}
            </a>
            <span className="badge">{r.status === "completed" ? "completed" : "in progress"}</span>
          </h3>
          <p className="muted">{new Date(r.created_at).toLocaleString()}</p>
        </div>
      ))}
      <h3>Start a run</h3>
      <form onSubmit={startRun}>
        <label>
          Run name
          <input
            value={runName}
            onChange={(e) => setRunName(e.target.value)}
            placeholder="Smoke run #2"
          />
        </label>
        <button type="submit" disabled={cases.length === 0}>
          Start run
        </button>
      </form>
    </>
  );
}

function RunView({ runId, onBack }: { runId: number; onBack: () => void }) {
  const { error, run } = useError();
  const [detail, setDetail] = useState<RunDetail | null>(null);
  // The note box per case. `dirty` marks boxes the tester has typed in
  // since the last save, so a reload never overwrites unsaved typing and
  // a status change never wipes a saved note.
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [dirty, setDirty] = useState<Record<number, boolean>>({});
  // Read by load() without re-creating it on every keystroke.
  const dirtyRef = useRef<Record<number, boolean>>({});
  const [attachments, setAttachments] = useState<Record<number, Attachment[]>>({});

  const load = useCallback(
    () =>
      run(async () => {
        const d = await api.getRun(runId);
        setDetail(d);
        setNotes((prev) => {
          const next: Record<number, string> = { ...prev };
          for (const r of d.results) {
            if (!dirtyRef.current[r.test_case_id]) next[r.test_case_id] = r.note;
          }
          return next;
        });
        // One batch request for all evidence metadata (ARCH-07).
        const all = await api.listRunAttachments(runId);
        const byResult: Record<number, Attachment[]> = {};
        for (const a of all) {
          (byResult[a.result_id] ??= []).push(a);
        }
        setAttachments(byResult);
      }),
    [run, runId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const noteFor = (caseId: number) => notes[caseId] ?? "";

  function resultFor(caseId: number) {
    return detail?.results.find((r) => r.test_case_id === caseId);
  }

  function setDirtyFlags(next: Record<number, boolean>) {
    dirtyRef.current = next;
    setDirty(next);
  }

  function editNote(caseId: number, value: string) {
    setNotes((prev) => ({ ...prev, [caseId]: value }));
    setDirtyFlags({ ...dirtyRef.current, [caseId]: true });
  }

  function clearDirty(caseId: number) {
    const next = { ...dirtyRef.current };
    delete next[caseId];
    setDirtyFlags(next);
  }

  function record(caseId: number, status: ResultStatus) {
    void run(async () => {
      // Send the note only when the tester typed one; otherwise the saved
      // note (for example an automation error message) stays as it is.
      await api.recordResult(
        runId,
        caseId,
        status,
        dirtyRef.current[caseId] ? noteFor(caseId) : undefined,
      );
      clearDirty(caseId);
      await load();
    });
  }

  function saveNote(c: RunCase) {
    const result = resultFor(c.test_case_id);
    if (!result) return;
    void run(async () => {
      await api.recordResult(runId, c.test_case_id, result.status, noteFor(c.test_case_id));
      clearDirty(c.test_case_id);
      await load();
    });
  }

  function uploadEvidence(resultId: number, file: File | undefined) {
    if (!file) return;
    void run(async () => {
      await api.uploadAttachment(resultId, file);
      await load();
    });
  }

  function removeAttachment(a: Attachment) {
    if (!window.confirm(`Delete attachment "${a.filename}"?`)) return;
    void run(async () => {
      await api.deleteAttachment(a.id);
      await load();
    });
  }

  function complete() {
    const untested = detail?.summary.untested ?? 0;
    if (
      untested > 0 &&
      !window.confirm(
        `${untested} case(s) are still untested. Completing locks this run ` +
          `as a read-only record; a retest needs a new run. Complete anyway?`,
      )
    ) {
      return;
    }
    void run(async () => {
      await api.completeRun(runId);
      await load();
    });
  }

  if (!detail) return <p className="muted">Loading run…</p>;
  const { summary } = detail;

  return (
    <>
      <p><a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>← Back to suite</a></p>
      <h2>
        {detail.name}
        <span className="badge">{detail.status === "completed" ? "completed" : "in progress"}</span>
      </h2>
      {error && <div className="error">{error}</div>}
      {detail.automation && detail.automation.status === "failed" && (
        <div className="error">
          Automation job failed: {detail.automation.error || "see the run log"}
        </div>
      )}
      {detail.automation && detail.automation.evidence_error && (
        <div className="error">
          Evidence incomplete: {detail.automation.evidence_error}
        </div>
      )}
      {detail.automation &&
        detail.automation.status === "completed" &&
        detail.automation.mapped_count === 0 && (
          <div className="error">
            No case matched a Playwright test by link or tag ({detail.automation.unmatched_count}{" "}
            unmatched, {detail.automation.missing_count} missing). Cases stay untested.
          </div>
        )}
      {detail.automation && detail.automation.unknown_tag_count > 0 && (
        <div className="error">
          {detail.automation.unknown_tag_count} tagged case ID(s) are not cases in this run,
          so their tests were not recorded. The run log names them.
        </div>
      )}
      <div className="summary">
        <span>Total: {summary.total}</span>
        <span>Passed: {summary.passed}</span>
        <span>Failed: {summary.failed}</span>
        <span>Blocked: {summary.blocked}</span>
        <span>Skipped: {summary.skipped}</span>
        <span>Untested: {summary.untested}</span>
      </div>
      <p className="row export-links">
        Export results:
        <a className="button-link" href={api.runResultsExportUrl(detail.id, "csv")} download>
          CSV (Excel, Google Sheets)
        </a>
        <a className="button-link" href={api.runResultsExportUrl(detail.id, "json")} download>
          JSON
        </a>
      </p>
      {detail.cases.map((c) => {
        const result = resultFor(c.test_case_id);
        const caseId = c.test_case_id;
        return (
          <div className="card" key={c.id}>
            <h3>
              {c.case_key && <span className="case-key">{c.case_key}</span>}
              {c.title}
              {result && <span className={`badge ${result.status}`}>{result.status}</span>}
            </h3>
            {c.expected_result && <p>Expected: {c.expected_result}</p>}
            {result?.note && <p>Note: {result.note}</p>}
            {result && (
              <div>
                <p>
                  Evidence
                  {result.attachment_count ? ` (${result.attachment_count})` : ""}
                </p>
                {(attachments[result.id] ?? []).length === 0 && (
                  <p className="muted">No attachments yet.</p>
                )}
                {(attachments[result.id] ?? []).map((a) => (
                  <p key={a.id}>
                    <a href={api.attachmentDownloadUrl(a.id)}>{a.filename}</a>{" "}
                    <span className="muted">
                      {formatFileSize(a.size)} · {a.mime_type}
                    </span>{" "}
                    {detail.status !== "completed" && (
                      <button
                        className="secondary"
                        onClick={() => removeAttachment(a)}
                      >
                        Delete
                      </button>
                    )}
                  </p>
                ))}
                {detail.status !== "completed" && (
                  <label>
                    Attach a file (max 10 MiB)
                    <input
                      type="file"
                      onChange={(e) => {
                        uploadEvidence(result.id, e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </div>
            )}
            {detail.status !== "completed" && (
              <div className="row">
                <select
                  value={result?.status ?? ""}
                  onChange={(e) => {
                    if (e.target.value) record(caseId, e.target.value as ResultStatus);
                  }}
                >
                  <option value="">Record result…</option>
                  {RESULT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <input
                  placeholder="Note (optional)"
                  aria-label={`Note for ${c.title}`}
                  value={noteFor(caseId)}
                  onChange={(e) => editNote(caseId, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && result && dirty[caseId]) saveNote(c);
                  }}
                />
                {result ? (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => saveNote(c)}
                    disabled={!dirty[caseId]}
                  >
                    Save note
                  </button>
                ) : (
                  dirty[caseId] && (
                    <span className="muted">Saved with the status you pick</span>
                  )
                )}
              </div>
            )}
          </div>
        );
      })}
      {detail.status !== "completed" ? (
        <button onClick={complete}>Complete run</button>
      ) : (
        <p className="muted">
          This run is completed and read-only. Start a new run to record a retest.
        </p>
      )}
    </>
  );
}
