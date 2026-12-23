import { useState } from "react";
import { readable } from "../engine/conditions";
import { allNodes, estimateError, type Plan, type PlanNode } from "../engine/plan";
import type { Outcome } from "./experiment";
import { count, time } from "./format";

interface Props {
  plan: Plan;
  resultRows: number;
  outcomes: Outcome[];
  clockStepMs: number;
}

export function PlanSection({ plan, resultRows, outcomes, clockStepMs }: Props) {
  const [chosen, setChosen] = useState("");
  const tried = outcomes.filter(({ trial }) => trial?.used);
  const shown = tried.find(({ suggestion }) => suggestion.name === chosen)?.trial?.plan ?? plan;
  const slowest = Math.max(...allNodes(shown.root).map(({ ownMs }) => ownMs ?? 0));

  return (
    <section aria-labelledby="plan">
      <header>
        <h2 id="plan">Query plan</h2>
        {tried.length > 0 && (
          <label>
            Show{" "}
            <select value={chosen} onChange={(event) => setChosen(event.target.value)}>
              <option value="">the plan without a new index</option>
              {tried.map(({ suggestion: { name } }) => <option key={name} value={name}>with {name}</option>)}
            </select>
          </label>
        )}
      </header>
      <p className="soft">
        PostgreSQL starts at the innermost steps and passes rows up. The query returns {count(resultRows)} {resultRows === 1 ? "row" : "rows"}.
        Timing every step slows the query down (this run took {time(shown.executionMs, clockStepMs)}), so use these times only to
        compare steps. A page is 8 kB of a table or an index.
      </p>
      <div className="scroll">
        <table className="plan">
          <thead>
            <tr><th>Step</th><th>Time in this step</th><th>Rows expected</th><th>Rows found</th><th>Pages read</th></tr>
          </thead>
          <tbody>
            <Steps node={shown.root} lines={[]} slowest={slowest} clockStepMs={clockStepMs} />
          </tbody>
        </table>
      </div>
    </section>
  );
}

type Line = "none" | "through" | "corner" | "branch";

/** One row for this step, then the steps below it. `lines` draws the branches to its left. */
function Steps({ node, lines, slowest, clockStepMs }: { node: PlanNode; lines: Line[]; slowest: number; clockStepMs: number }) {
  const wrong = estimateError(node);
  const own = node.ownMs ?? 0;
  const inherited = lines.map((line): Line => (line === "branch" || line === "through" ? "through" : "none"));
  return (
    <>
      <tr>
        <td>
          <div className="step">
            {lines.map((line, i) => <i key={i} className={line} aria-hidden="true" />)}
            <div>
              <strong>{node.type}</strong>
              {node.table && <> on {node.table}{node.alias !== node.table && ` ${node.alias}`}</>}
              {node.index && <> using <span className="index">{node.index}</span></>}
              {node.sortKey && <small>by {node.sortKey.join(", ")}</small>}
              {node.conditions.map(({ label, text }) => <small key={label}>{label}: {readable(text)}</small>)}
              {node.loops > 1 && <small>ran {count(node.loops)} times</small>}
              {node.loops === 0 && <small>never needed</small>}
            </div>
          </div>
        </td>
        <td>
          <div className="spent">
            <span className="bar"><i style={{ width: `${slowest > 0 ? (own / slowest) * 100 : 0}%` }} /></span>
            {time(own, clockStepMs)}
          </div>
        </td>
        <td>{count(node.estimatedRows)}</td>
        <td>
          {count(node.actualRows)}
          {wrong !== undefined && <small className="problem">estimate {count(wrong)}× off</small>}
          {node.stoppedEarly && node.actualRows < node.estimatedRows && <small>stopped early by LIMIT</small>}
          {node.removedRows ? <small>{count(node.removedRows)} thrown away</small> : null}
        </td>
        <td>{count(node.ownPages)}</td>
      </tr>
      {node.children.map((child, i) => (
        <Steps
          key={child.id}
          node={child}
          lines={[...inherited, i === node.children.length - 1 ? "corner" : "branch"]}
          slowest={slowest}
          clockStepMs={clockStepMs}
        />
      ))}
    </>
  );
}
