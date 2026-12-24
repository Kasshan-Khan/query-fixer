import { useState } from "react";
import { chooseBest } from "../engine/choose";
import type { Outcome } from "../engine/run";
import { bytes, count, time, times } from "./format";

export function Verdict({ outcomes, clockStepMs }: { outcomes: Outcome[]; clockStepMs: number }) {
  const winner = chooseBest(outcomes);
  if (!winner) {
    return (
      <section className="verdict">
        <h2>{outcomes.length === 0 ? "No new index to try" : "No index helps this query"}</h2>
        <p>
          {outcomes.length === 0 && "It has no filter, join or sort that a new index could speed up, and it needs too much of each table to read an index instead."}
          {outcomes.length === 1 && "One index looked worth trying, but it did not make the query clearly faster on this data."}
          {outcomes.length > 1 && `None of the ${outcomes.length} indexes tried made it clearly faster on this data.`}
        </p>
      </section>
    );
  }
  const { suggestion, trial: { comparison: { before, after }, bytes: size } } = winner;
  return (
    <section className="verdict good">
      <h2>{times(before.medianMs, after.medianMs, clockStepMs)} faster with one index</h2>
      <Sql text={suggestion.sql} />
      <p>
        {time(before.medianMs, clockStepMs)} without it, {time(after.medianMs, clockStepMs)} with it (median of {after.ms.length} runs
        each). It reads {count(after.pages)} pages instead of {count(before.pages)} and takes up {bytes(size)}.
      </p>
      {suggestion.where && (
        <p className="soft">
          It only contains rows where <code>{suggestion.where}</code>. That keeps it small, but queries that look for
          other rows cannot use it.
        </p>
      )}
    </section>
  );
}

function Sql({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return <div className="sql"><code>{text}</code> <button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button></div>;
}
