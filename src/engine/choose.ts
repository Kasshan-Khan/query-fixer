import type { Outcome, Trial } from "./run";

/** An index that saves this much of the most time saved is as good, so the smallest of those is the better choice. */
const AS_GOOD = 0.95;

/** The index that helped most, compared with the runs it alternated with. */
export function chooseBest(outcomes: Outcome[]): (Outcome & { trial: Trial }) | undefined {
  const saved = ({ trial: { comparison } }: { trial: Trial }) => 1 - comparison.after.medianMs / comparison.before.medianMs;
  const helpful = outcomes.filter((outcome): outcome is Outcome & { trial: Trial } =>
    outcome.trial?.used === true && outcome.trial.comparison.verdict === "faster" && outcome.trial.results !== "different");
  const most = Math.max(...helpful.map(saved));
  return helpful.filter((outcome) => saved(outcome) >= most * AS_GOOD).sort((a, b) => a.trial.bytes - b.trial.bytes)[0];
}
