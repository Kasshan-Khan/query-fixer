import { describe, expect, it } from "vitest";
import { allNodes, estimateError, indexesUsed, readPlan } from "../../src/engine/plan";

/** Shortened output of PostgreSQL for a join that looks up 3 customers one by one. */
const json = [{
  Plan: {
    "Node Type": "Nested Loop", "Join Type": "Left", "Plan Rows": 10, "Actual Rows": 3, "Actual Loops": 1,
    "Actual Total Time": 5, "Shared Hit Blocks": 30, "Shared Read Blocks": 5,
    Plans: [
      {
        "Node Type": "Seq Scan", "Relation Name": "orders", Schema: "public", Alias: "o", "Plan Rows": 100, "Actual Rows": 3,
        "Actual Loops": 1, "Actual Total Time": 2, "Shared Hit Blocks": 20, "Shared Read Blocks": 5,
        Filter: "(o.status = 'refunded'::text)", "Rows Removed by Filter": 997,
      },
      {
        "Node Type": "Index Scan", "Relation Name": "customers", Schema: "public", Alias: "c", "Index Name": "customers_pkey",
        "Plan Rows": 1, "Actual Rows": 0.67, "Actual Loops": 3, "Actual Total Time": 0.5, "Shared Hit Blocks": 10,
        "Index Cond": "(c.id = o.customer_id)",
      },
    ],
  },
  "Execution Time": 5.25,
}];

describe("readPlan", () => {
  const { root, executionMs, pages } = readPlan(json);
  const [scan, lookup] = root.children;

  it("reads the totals", () => {
    expect(executionMs).toBe(5.25);
    expect(pages).toBe(35);
    expect(root.type).toBe("Nested Loop Left Join");
    expect(indexesUsed(root)).toEqual(["customers_pkey"]);
  });

  it("multiplies rows and time by the number of loops, but not pages", () => {
    expect(lookup).toMatchObject({ estimatedRows: 3, actualRows: 2, loops: 3, totalMs: 1.5, pages: 10 });
  });

  it("works out what each step did itself", () => {
    expect(root).toMatchObject({ ownMs: 1.5, ownPages: 0 });
    expect(scan).toMatchObject({ ownMs: 2, ownPages: 25, removedRows: 997 });
  });

  it("numbers the steps from the top", () => {
    expect(allNodes(root).map(({ id }) => id)).toEqual([0, 1, 2]);
  });

  it("has no times when they were not measured", () => {
    const untimed = structuredClone(json);
    delete (untimed[0]!.Plan as Record<string, unknown>)["Actual Total Time"];
    expect(readPlan(untimed).root).toMatchObject({ totalMs: undefined, ownMs: undefined });
  });

  it("refuses anything else", () => {
    expect(() => readPlan([{}])).toThrow("not the output of EXPLAIN");
  });
});

describe("estimateError", () => {
  const limited = (rows: number, step: string) => readPlan({
    Plan: {
      "Node Type": "Limit", "Plan Rows": 20, "Actual Rows": 20, "Actual Loops": 1,
      Plans: [{
        "Node Type": step, "Plan Rows": 100, "Actual Rows": 20, "Actual Loops": 1,
        Plans: [{ "Node Type": "Seq Scan", "Plan Rows": 5000, "Actual Rows": rows, "Actual Loops": 1 }],
      }],
    },
  }).root.children[0]!.children[0]!;

  it("reports estimates that are at least ten times off", () => {
    expect(estimateError(limited(4000, "Sort"))).toBeUndefined();
    expect(estimateError(limited(100, "Sort"))).toBe(50);
    expect(estimateError(limited(100_000, "Sort"))).toBe(20);
  });

  it("does not blame the estimate when LIMIT stopped the step early", () => {
    expect(estimateError(limited(100, "Nested Loop"))).toBeUndefined();
    expect(estimateError(limited(100_000, "Nested Loop"))).toBe(20);
  });
});
