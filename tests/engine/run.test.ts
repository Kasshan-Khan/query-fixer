import { describe, expect, it } from "vitest";
import { events, only } from "./support";

describe("run", () => {
  it("measures the example and finds an index that is used and changes no results", async () => {
    const list = await events({});
    const tables = only(list, "data")[0]!.tables;
    expect(tables.map(({ name, rows }) => [name, rows])).toEqual([["customers", 2000], ["orders", 20_000]]);
    expect(tables[1]!.filters.every(({ rows }) => rows > 0 && rows < 20_000)).toBe(true);

    const trials = only(list, "trial");
    expect(trials).toHaveLength(only(list, "suggestions")[0]!.suggestions.length);
    expect(only(list, "inserts")).toHaveLength(trials.length);
    const { trial } = trials.find(({ name }) => name === "orders_status_created_at_idx")!;
    expect(trial).toMatchObject({ used: true, results: "identical" });
    expect(trial.bytes).toBeGreaterThan(0);
    expect(trial.comparison.after.pages).toBeLessThan(trial.comparison.before.pages);
    // Silence for too long makes the page think the query is stuck.
    const rounds = trial.comparison.after.ms.length;
    expect(only(list, "stage")).toContainEqual({ type: "stage", text: `Trying orders_status_created_at_idx, round ${rounds} of ${rounds}` });
    expect(list.at(-1)).toEqual({ type: "done" });
  });

  it("suggests nothing when the whole table is needed", async () => {
    const list = await events({ query: "SELECT status, count(*) FROM orders GROUP BY status" });
    expect(only(list, "suggestions")[0]!.suggestions).toEqual([]);
    expect(only(list, "trial")).toEqual([]);
  });
});
