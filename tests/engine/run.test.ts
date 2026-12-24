import { describe, expect, it } from "vitest";
import { allNodes } from "../../src/engine/plan";
import { events, only } from "./support";

describe("run", () => {
  it("measures the example and finds an index that is used and changes no results", async () => {
    const list = await events({});
    const tables = only(list, "data")[0]!.tables;
    expect(tables.map(({ name, rows }) => [name, rows])).toEqual([["customers", 2000], ["orders", 20_000]]);
    expect(tables[1]!.filters.every(({ rows }) => rows > 0 && rows < 20_000)).toBe(true);

    const trials = only(list, "trial");
    expect(trials).toHaveLength(only(list, "suggestions").flatMap(({ suggestions }) => suggestions).length);
    expect(only(list, "suggestions")).toHaveLength(2);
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

  it("tries a partial and a covering version of the best index", async () => {
    const list = await events({
      schema: `CREATE TABLE tasks (id int PRIMARY KEY, status text NOT NULL CHECK (status IN ('done', 'open', 'late')), due date NOT NULL, title text);`,
      query: "SELECT id, due FROM tasks WHERE status = 'late' ORDER BY due LIMIT 10; -- the most urgent",
    });
    const [first, second] = only(list, "suggestions").map(({ suggestions }) => suggestions);
    expect(second!.map(({ sql }) => sql)).toEqual([
      "CREATE INDEX tasks_due_where_status_idx ON tasks (due) WHERE status = 'late';",
      "CREATE INDEX tasks_status_due_covering_idx ON tasks (status, due) INCLUDE (id);",
    ]);
    const trialOf = (name: string) => only(list, "trial").find((event) => event.name === name)!.trial;
    const [plain, partial, covering] = [first![0]!, ...second!].map(({ name }) => trialOf(name));
    expect(partial).toMatchObject({ used: true, results: "identical" });
    expect(partial!.bytes).toBeLessThan(plain!.bytes);
    expect(covering!.used).toBe(true);
    expect(allNodes(covering!.plan.root).map(({ type }) => type)).toContain("Index Only Scan");
  });

  it("suggests nothing when the whole table is needed", async () => {
    const list = await events({ query: "SELECT * FROM orders" });
    expect(only(list, "suggestions")[0]!.suggestions).toEqual([]);
    expect(only(list, "trial")).toEqual([]);
  });

  it("finds that an index can replace a table with long rows", async () => {
    const list = await events({
      schema: "CREATE TABLE posts (id int PRIMARY KEY, state text NOT NULL, views int NOT NULL, body text NOT NULL, notes text NOT NULL, comment text NOT NULL);",
      query: "SELECT state, avg(views) FROM posts GROUP BY state ORDER BY state",
    });
    const [event] = only(list, "trial");
    expect(event).toMatchObject({ name: "posts_state_views_idx", trial: { used: true, results: "identical" } });
    expect(event!.trial.comparison.after.pages).toBeLessThan(event!.trial.comparison.before.pages / 2);
  });
});
