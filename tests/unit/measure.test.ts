import { describe, expect, it } from "vitest";
import { chanceOfWins, compare, judge, median } from "../../src/engine/measure";
import { compareResults, roundsFor } from "../../src/engine/run";

const plan = (executionMs: number, pages = 1) => ({ executionMs, pages, root: {} as never });

it("takes the middle value, so one slow run does not matter", () => {
  expect(median([3, 900, 1])).toBe(3);
  expect(median([1, 2, 3, 900])).toBe(2.5);
});

describe("compare", () => {
  it("alternates which side goes first", async () => {
    const order: string[] = [];
    await compare(3, async (side) => (order.push(side), plan(1)));
    expect(order).toEqual(["before", "after", "after", "before", "before", "after"]);
  });

  it("reports medians, pages and rounds won", async () => {
    const times = { before: [10, 11, 50, 10, 12], after: [2, 3, 2, 60, 2] };
    const result = await compare(5, async (side) => plan(times[side].shift()!, side === "before" ? 100 : 7));
    expect(result).toMatchObject({ wins: 4, before: { medianMs: 11, pages: 100 }, after: { medianMs: 2, pages: 7 } });
  });
});

describe("judge", () => {
  it("knows how likely a lucky streak is", () => {
    expect(chanceOfWins(5, 5)).toBe(1 / 32);
    expect(chanceOfWins(0, 5)).toBe(1);
    expect(chanceOfWins(12, 15)).toBeCloseTo(0.0176, 4);
  });

  it("needs a clear and consistent difference", () => {
    expect(judge(10, 5, 15, 0, 15)).toBe("faster");
    expect(judge(10, 9.5, 15, 0, 15)).toBe("same");
    expect(judge(10, 5, 10, 5, 15)).toBe("same");
    expect(judge(10, 20, 1, 14, 15)).toBe("slower");
  });

  it("always runs enough rounds to be able to tell", () => {
    for (const ms of [0, 1, 40, 80, 500, 60_000]) {
      expect(roundsFor(ms) % 2).toBe(1);
      expect(chanceOfWins(roundsFor(ms), roundsFor(ms))).toBeLessThan(0.05);
    }
  });
});

it("tells a different order from different rows", () => {
  expect(compareResults("1\ta\n2\tb\n", "1\ta\n2\tb\n")).toBe("identical");
  expect(compareResults("1\ta\n2\tb\n", "2\tb\n1\ta\n")).toBe("reordered");
  expect(compareResults("1\ta\n2\tb\n", "1\ta\n3\tb\n")).toBe("different");
});
