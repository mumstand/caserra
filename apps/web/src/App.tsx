import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  api,
  type Priority,
  type Project,
  type ResultStatus,
  type Run,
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

  const load = useCallback(() => run(async () => setProjects(await api.listProjects())), [run]);
  useEffect(() => {
    void load();
  }, [load]);

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api.createProject(name.trim(), description.trim());
      setName("");
      setDescription("");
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
      <h2>{project ? project.name : "Project"}</h2>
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
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [stepsText, setStepsText] = useState("");
  const [expected, setExpected] = useState("");
  const [runName, setRunName] = useState("");

  const load = useCallback(
    () =>
      run(async () => {
        setCases(await api.listCases(suiteId));
        setRuns(await api.listRuns(suiteId));
      }),
    [run, suiteId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  function submitCase(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api.createCase(suiteId, {
        title: title.trim(),
        description: "",
        priority,
        preconditions: "",
        steps: stepsText.split("\n").map((s) => s.trim()).filter(Boolean),
        expected_result: expected.trim(),
      });
      setTitle("");
      setStepsText("");
      setExpected("");
      await load();
    });
  }

  function startRun(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const created = await api.startRun(suiteId, runName.trim());
      onOpenRun(created.id);
    });
  }

  return (
    <>
      <p><a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>← Back to project</a></p>
      <h2>Test cases</h2>
      {error && <div className="error">{error}</div>}
      {cases.length === 0 && <p className="muted">No test cases in this suite yet.</p>}
      {cases.map((c) => (
        <div className="card" key={c.id}>
          <h3>
            {c.title}
            <span className="badge">{c.priority}</span>
          </h3>
          {c.preconditions && <p>Preconditions: {c.preconditions}</p>}
          {c.steps.length > 0 && (
            <ol className="steps">
              {c.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          )}
          {c.expected_result && <p>Expected: {c.expected_result}</p>}
        </div>
      ))}
      <h3>New test case</h3>
      <form onSubmit={submitCase}>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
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
          Steps (one per line)
          <textarea rows={4} value={stepsText} onChange={(e) => setStepsText(e.target.value)} />
        </label>
        <label>
          Expected result
          <input value={expected} onChange={(e) => setExpected(e.target.value)} />
        </label>
        <button type="submit">Add test case</button>
      </form>

      <h3>Runs</h3>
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
  const [cases, setCases] = useState<TestCase[]>([]);
  const [notes, setNotes] = useState<Record<number, string>>({});

  const load = useCallback(
    () =>
      run(async () => {
        const d = await api.getRun(runId);
        setDetail(d);
        setCases(await api.listCases(d.suite_id));
      }),
    [run, runId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  function resultFor(caseId: number) {
    return detail?.results.find((r) => r.test_case_id === caseId);
  }

  function record(caseId: number, status: ResultStatus) {
    void run(async () => {
      await api.recordResult(runId, caseId, status, notes[caseId] ?? "");
      await load();
    });
  }

  function complete() {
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
      <div className="summary">
        <span>Total: {summary.total}</span>
        <span>Passed: {summary.passed}</span>
        <span>Failed: {summary.failed}</span>
        <span>Blocked: {summary.blocked}</span>
        <span>Skipped: {summary.skipped}</span>
        <span>Untested: {summary.untested}</span>
      </div>
      {cases.map((c) => {
        const result = resultFor(c.id);
        return (
          <div className="card" key={c.id}>
            <h3>
              {c.title}
              {result && <span className={`badge ${result.status}`}>{result.status}</span>}
            </h3>
            {c.expected_result && <p>Expected: {c.expected_result}</p>}
            {result?.note && <p>Note: {result.note}</p>}
            {detail.status !== "completed" && (
              <div className="row">
                <select
                  value={result?.status ?? ""}
                  onChange={(e) => {
                    if (e.target.value) record(c.id, e.target.value as ResultStatus);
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
                  value={notes[c.id] ?? ""}
                  onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })}
                />
              </div>
            )}
          </div>
        );
      })}
      {detail.status !== "completed" && (
        <button onClick={complete}>Complete run</button>
      )}
    </>
  );
}
