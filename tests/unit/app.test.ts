import { describe, expect, it } from "vitest";
import { best, IDLE, reduce, type Outcome } from "../../src/app/experiment";
import { bytes, percent, time, times } from "../../src/app/format";
import type { Trial } from "../../src/engine/run";

const outcome = (name: string, before: number, after: number, change: Partial<Trial> = {}): Outcome => ({
  suggestion: { name, table: "t", columns: [], sql: "", reasons: [], expression: false },
  trial: {
    used: true, results: "identical", bytes: 1, buildMs: 1, plan: {} as never,
    comparison: {
      before: { ms: [], medianMs: before, pages: 1 }, after: { ms: [], medianMs: after, pages: 1 },
      wins: 15, verdict: after < before ? "faster" : "same",
    },
    ...change,
  },
});

describe("best", () => {
  it("picks the largest improvement over its own baseline", () => {
    expect(best([outcome("a", 10, 5), outcome("b", 30, 6), outcome("c", 10, 10)])?.suggestion.name).toBe("b");
  });

  it("never picks an index that changed the results or was not used", () => {
    expect(best([outcome("a", 10, 1, { results: "different" }), outcome("b", 10, 1, { used: false })])).toBeUndefined();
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
  });

  it("prints sizes and shares", () => {
    expect([bytes(163_840), bytes(7_454_720)]).toEqual(["160 kB", "7.1 MB"]);
    expect([percent(0), percent(0.0001), percent(0.046), percent(0.43)]).toEqual(["0%", "under 0.1%", "4.6%", "43%"]);
  });
});
