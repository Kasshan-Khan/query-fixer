import type { Comparison } from "../engine/measure";
import type { Trial } from "../engine/run";
import type { Outcome } from "./experiment";
import { bytes, count, percent, time, times } from "./format";

export function IndexCard({ outcome, longest, clockStepMs }: { outcome: Outcome; longest: number; clockStepMs: number }) {
  const { suggestion, trial, refused, inserts } = outcome;
  return (
    <article className="card" aria-label={suggestion.name}>
      <header>
        <h3><code>{suggestion.table} ({suggestion.columns.join(", ")})</code></h3>
        {trial && <Tag trial={trial} clockStepMs={clockStepMs} />}
        {refused && <span className="tag bad">Refused</span>}
        {!trial && !refused && <span className="tag">Waiting</span>}
      </header>
      <ul className="reasons">
        {suggestion.reasons.map(({ column, why }) => <li key={column}><code>{column}</code> {why}</li>)}
      </ul>
      {refused && <p className="problem">PostgreSQL could not create this index: {refused}</p>}
      {trial && (
        <>
          <Runs comparison={trial.comparison} longest={longest} clockStepMs={clockStepMs} />
          <dl>
            <Fact name="Pages read">{count(trial.comparison.before.pages)} → {count(trial.comparison.after.pages)}</Fact>
            <Fact name="Results">{RESULTS[trial.results]}</Fact>
            <Fact name="Index size">{bytes(trial.bytes)}, built in {time(trial.buildMs, clockStepMs)}</Fact>
            {inserts && <Fact name={`Inserting ${count(inserts.rows)} rows`}><InsertCost {...inserts} clockStepMs={clockStepMs} /></Fact>}
          </dl>
          <details>
            <summary>All runs</summary>
            <table>
              <thead><tr><th>Round</th><th>Without</th><th>With</th></tr></thead>
              <tbody>
                {trial.comparison.before.ms.map((ms, i) => (
                  <tr key={i}><td>{i + 1}</td><td>{time(ms, clockStepMs)}</td><td>{time(trial.comparison.after.ms[i]!, clockStepMs)}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </article>
  );
}

const RESULTS: Record<Trial["results"], string> = {
  identical: "identical",
  reordered: "same rows, but tied rows changed places",
  different: "different rows: the query allows more than one answer, for example a LIMIT with ties",
};

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return <div><dt>{name}</dt><dd>{children}</dd></div>;
}

function Tag({ trial: { used, comparison: { verdict, before, after } }, clockStepMs }: { trial: Trial; clockStepMs: number }) {
  if (!used) return <span className="tag">Not used by PostgreSQL</span>;
  if (verdict === "faster") return <span className="tag good">{times(before.medianMs, after.medianMs, clockStepMs)} faster</span>;
  if (verdict === "slower") return <span className="tag bad">{times(after.medianMs, before.medianMs, clockStepMs)} slower</span>;
  return <span className="tag">No clear difference</span>;
}

function InsertCost({ comparison: { before, after, verdict }, clockStepMs }: { comparison: Comparison; clockStepMs: number }) {
  const change = after.medianMs / before.medianMs - 1;
  const unsure = Math.abs(change) >= 0.1 ? ", but the runs varied too much to be sure" : ", no clear difference";
  return (
    <>
      {time(before.medianMs, clockStepMs)} → {time(after.medianMs, clockStepMs)}
      {verdict === "same" ? unsure : ` (${percent(Math.abs(change))} ${change > 0 ? "slower" : "faster"})`}
    </>
  );
}

/** Every run as a dot on one line per side, with a mark at the median. */
function Runs({ comparison, longest, clockStepMs }: { comparison: Comparison; longest: number; clockStepMs: number }) {
  const x = (ms: number) => `${longest > 0 ? (ms / longest) * 100 : 0}%`;
  return (
    <div className="runs">
      {(["before", "after"] as const).map((side) => {
        const { ms, medianMs } = comparison[side];
        const name = side === "before" ? "Without" : "With";
        return (
          <div key={side} className={side}>
            <span>{name}</span>
            <svg role="img" aria-label={`${name} the index: ${ms.length} runs, median ${time(medianMs, clockStepMs)}`}>
              <line x1="0" x2="100%" y1="10" y2="10" />
              {ms.map((value, i) => (
                <circle key={i} cx={x(value)} cy="10" r="4.5"><title>{`Round ${i + 1}: ${time(value, clockStepMs)}`}</title></circle>
              ))}
              <rect x={x(medianMs)} transform="translate(-1.5)" y="0" width="3" height="20" rx="1.5" />
            </svg>
            <strong>{time(medianMs, clockStepMs)}</strong>
          </div>
        );
      })}
    </div>
  );
}
