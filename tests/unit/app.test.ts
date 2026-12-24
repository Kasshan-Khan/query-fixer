import { describe, expect, it } from "vitest";
import { IDLE, reduce } from "../../src/app/experiment";
import { bytes, percent, time, times } from "../../src/app/format";
import { chooseBest } from "../../src/engine/choose";
import type { Outcome, Trial } from "../../src/engine/run";

const outcome = (name: string, before: number, after: number, change: Partial<Trial> = {}): Outcome => ({
  suggestion: { name, table: "t", alias: "t", columns: [], sql: "", reasons: [], expression: false },
  trial: {
    used: true, results: "identical", bytes: 1, buildMs: 1, plan: {} as never,
    comparison: {
      before: { ms: [], medianMs: before, pages: 1 }, after: { ms: [], medianMs: after, pages: 1 },
      wins: 15, verdict: after < before ? "faster" : "same",
    },
    ...change,
  },
});

describe("chooseBest", () => {
  it("picks the largest improvement over its own baseline", () => {
    expect(chooseBest([outcome("a", 10, 5), outcome("b", 30, 6), outcome("c", 10, 10)])?.suggestion.name).toBe("b");
  });

  it("does not trade a small index for a much larger one to save a fraction of a millisecond", () => {
    const covering = outcome("covering", 19.7, 1.23, { bytes: 10_600_000 });
    expect(chooseBest([covering, outcome("partial", 19.7, 1.7, { bytes: 408_000 })])?.suggestion.name).toBe("partial");
  });

  it("prefers the smaller of two that are about as fast", () => {
    const fast = outcome("fast", 10, 1, { bytes: 9000 });
    expect(chooseBest([fast, outcome("small", 10, 1.1, { bytes: 500 })])?.suggestion.name).toBe("small");
    expect(chooseBest([fast, outcome("small", 10, 1.5, { bytes: 500 })])?.suggestion.name).toBe("fast");
  });

  it("never picks an index that changed the results or was not used", () => {
    expect(chooseBest([outcome("a", 10, 1, { results: "different" }), outcome("b", 10, 1, { used: false })])).toBeUndefined();
  });
});

it("keeps what was measured when the run is stopped", () => {
  const running = reduce(reduce(IDLE, { type: "start" }), { type: "data", tables: [], clockStepMs: 0.1 });
  expect(reduce(running, { type: "stop" })).toMatchObject({ status: "stopped", tables: [], clockStepMs: 0.1 });
});

describe("numbers", () => {
  it("never shows more digits than the clock can measure", () => {
    expect(time(1.2345, 0.005)).toBe("1.23 ms");
    expect(time(1.2345, 0.1)).toBe("1.2 ms");
    expect(time(0.05, 0.1)).toBe("under 0.1 ms");
    expect(time(1234, 0.1)).toBe("1.23 s");
  });

  it("gives a lower limit when the faster time is too short to measure", () => {
    expect(times(15, 0.75, 0.1)).toBe("20×");
    expect(times(15, 0, 0.1)).toBe("over 150×");
    // One step of the clock could be anything up to two.
    expect(times(122, 0.1, 0.1)).toBe("over 610×");
  });

  it("prints sizes and shares", () => {
    expect([bytes(163_840), bytes(7_454_720)]).toEqual(["160 kB", "7.1 MB"]);
    expect([percent(0), percent(0.0001), percent(0.046), percent(0.43)]).toEqual(["0%", "under 0.1%", "4.6%", "43%"]);
  });
});
