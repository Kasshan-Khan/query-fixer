import { useState } from "react";
import { EXAMPLE } from "../engine/example";
import { DataSummary } from "./DataSummary";
import { useExperiment } from "./experiment";
import { IndexCard } from "./IndexCard";
import { PlanSection } from "./PlanSection";
import { Verdict } from "./Verdict";

const ROWS = [20_000, 200_000, 500_000];

export function App() {
  const [input, setInput] = useState(EXAMPLE);
  const { state, start, stop } = useExperiment();
  const running = state.status === "running";
  const { problem, outcomes } = state;
  const changed = input.schema !== EXAMPLE.schema || input.query !== EXAMPLE.query;

  const editor = (part: "schema" | "query", label: string) => (
    <label className="editor">
      <span>{label}</span>
      <textarea
        value={input[part]}
        onChange={(event) => setInput({ ...input, [part]: event.target.value })}
        spellCheck={false}
        disabled={running}
        aria-invalid={problem?.part === part}
      />
      {problem?.part === part && <span className="problem" role="alert">{problem.message}</span>}
    </label>
  );

  return (
    <>
      <header className="top">
        <h1>Query Fixer</h1>
        <p>Finds the index that makes a slow PostgreSQL query faster, by trying it.</p>
      </header>
      <main>
        <form onSubmit={(event) => { event.preventDefault(); start(input); }}>
          {editor("schema", "Schema")}
          {editor("query", "Slow query")}
          <div className="controls">
            {/* The keys keep these two apart. Otherwise the click on Stop would also submit the form. */}
            {running
              ? <button key="stop" type="button" onClick={stop}>Stop</button>
              : <button key="start" className="primary">Find an index</button>}
            <label>
              Rows in the largest table{" "}
              <select value={input.rows} disabled={running} onChange={(event) => setInput({ ...input, rows: Number(event.target.value) })}>
                {ROWS.map((rows) => <option key={rows} value={rows}>{rows.toLocaleString("en")}</option>)}
              </select>
            </label>
            {changed && !running && (
              <button type="button" onClick={() => setInput({ ...EXAMPLE, rows: input.rows })}>Back to the example</button>
            )}
            <small>PostgreSQL runs inside this page. What you paste is not sent anywhere.</small>
          </div>
        </form>

        <p className="stage" role="status">
          {running && <><i aria-hidden="true" /> {state.stage}…</>}
          {state.status === "stopped" && "Stopped."}
        </p>
        {problem && problem.part !== "schema" && problem.part !== "query" && (
          <p className="problem" role="alert">
            {problem.part === "data" && "The generated rows were not accepted: "}{problem.message}
          </p>
        )}

        {state.status === "done" && outcomes && <Verdict outcomes={outcomes} clockStepMs={state.clockStepMs} />}
        {state.plan && <PlanSection key={outcomes?.length} plan={state.plan} resultRows={state.resultRows} outcomes={outcomes ?? []} clockStepMs={state.clockStepMs} />}
        {outcomes && outcomes.length > 0 && (
          <section aria-labelledby="indexes">
            <h2 id="indexes">Indexes tried</h2>
            <p className="soft">
              Each index was created for real. The query then ran with and without it in turn, so a busy moment on your
              computer affects both sides. Each dot is one run.
            </p>
            <Legend />
            {outcomes.map((outcome) => (
              <IndexCard key={outcome.suggestion.name} outcome={outcome} longest={longestRun(outcomes)} clockStepMs={state.clockStepMs} />
            ))}
          </section>
        )}
        {state.tables && <DataSummary tables={state.tables} />}
      </main>
    </>
  );
}

function Legend() {
  return (
    <p className="legend"><i className="before" /> without the index <i className="after" /> with the index</p>
  );
}

/** All cards share one scale, so their dots can be compared. */
function longestRun(outcomes: { trial?: { comparison: { before: { ms: number[] }; after: { ms: number[] } } } }[]): number {
  return Math.max(0, ...outcomes.flatMap(({ trial }) => (trial ? [...trial.comparison.before.ms, ...trial.comparison.after.ms] : [])));
}
