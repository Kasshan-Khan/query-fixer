import type { PGlite } from "@electric-sql/pglite";
import { readPlan, type Plan } from "./plan";

export interface Runs {
  ms: number[];
  medianMs: number;
  /** 8 kB pages used by the middle run. */
  pages: number;
}

export interface Comparison {
  before: Runs;
  after: Runs;
  /** Rounds in which the run with the index was faster. */
  wins: number;
  verdict: "faster" | "slower" | "same";
}

export type Side = "before" | "after";

export async function explain(db: PGlite, sql: string, options: string): Promise<Plan> {
  const { rows } = await db.query<{ "QUERY PLAN": unknown }>(`EXPLAIN (${options}, FORMAT JSON) ${sql}`);
  return readPlan(rows[0]!["QUERY PLAN"]);
}

/** A clock on every step slows a query down a lot, so comparisons are made without. */
export const FAIR = "ANALYZE, BUFFERS, TIMING OFF";
export const DETAILED = "ANALYZE, BUFFERS, VERBOSE";

/**
 * Runs something with the index and without it. Dropping the index in a transaction that is rolled
 * back takes milliseconds and leaves the index as it was, so it does not have to be rebuilt.
 */
export async function onSide<T>(db: PGlite, side: Side, index: string, run: () => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  try {
    if (side === "before") await db.exec(`DROP INDEX ${index}`);
    return await run();
  } finally {
    await db.exec("ROLLBACK");
  }
}

/** Alternates between the two sides, so that a computer that slows down halfway affects both equally. */
export async function compare(
  rounds: number, run: (side: Side) => Promise<Plan>, onRound?: (round: number) => void,
): Promise<Comparison> {
  const plans: Record<Side, Plan[]> = { before: [], after: [] };
  for (let round = 0; round < rounds; round++) {
    onRound?.(round + 1);
    const order: Side[] = round % 2 === 0 ? ["before", "after"] : ["after", "before"];
    for (const side of order) plans[side].push(await run(side));
  }
  const [before, after] = [summary(plans.before), summary(plans.after)];
  const wins = after.ms.filter((ms, round) => ms < before.ms[round]!).length;
  const losses = after.ms.filter((ms, round) => ms > before.ms[round]!).length;
  return { before, after, wins, verdict: judge(before.medianMs, after.medianMs, wins, losses, rounds) };
}

function summary(plans: Plan[]): Runs {
  return {
    ms: plans.map(({ executionMs }) => executionMs),
    medianMs: median(plans.map(({ executionMs }) => executionMs)),
    pages: median(plans.map(({ pages }) => pages)),
  };
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** A difference counts if it is at least 10% and too consistent to be luck. */
export function judge(before: number, after: number, wins: number, losses: number, rounds: number): Comparison["verdict"] {
  if (after <= before * 0.9 && chanceOfWins(wins, rounds) < 0.05) return "faster";
  if (after >= before * 1.1 && chanceOfWins(losses, rounds) < 0.05) return "slower";
  return "same";
}

/** How likely it is to win at least this many rounds if the index made no difference: a coin toss each. */
export function chanceOfWins(wins: number, rounds: number): number {
  let ways = 1;
  let total = 0;
  for (let k = 0; k <= rounds; k++) {
    if (k >= wins) total += ways;
    ways = (ways * (rounds - k)) / (k + 1);
  }
  return total / 2 ** rounds;
}

/** The smallest step of the browser's clock. PostgreSQL uses the same clock here. */
export function clockStep(): number {
  let smallest = Infinity;
  const end = performance.now() + 5;
  for (let last = performance.now(); last < end; ) {
    const now = performance.now();
    if (now > last) smallest = Math.min(smallest, now - last);
    last = now;
  }
  return Math.round(smallest * 1000) / 1000;
}
