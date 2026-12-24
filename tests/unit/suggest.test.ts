import { describe, expect, it } from "vitest";
import type { Column, Index, Table } from "../../src/engine/catalog";
import type { PlanNode } from "../../src/engine/plan";
import { suggestIndexes, variationsOf } from "../../src/engine/suggest";
import { hintsFrom, readUses } from "../../src/engine/uses";

const column = (name: string, type = "text"): Column => ({ name, type, notNull: true, hasDefault: false, generated: false });
const table = (name: string, columns: Column[], indexes: Index[] = []): Table => ({
  schema: "public", name, sql: name, columns, foreignKeys: [],
  indexes: [{ name: `${name}_pkey`, columns: ["id"], unique: true }, ...indexes],
});
const orders = (indexes: Index[] = []) => table("orders", [
  column("id", "int4"), column("customer_id", "int4"), column("status"), column("code", "varchar"),
  column("total", "numeric"), column("created_at", "timestamptz"), column("paid", "bool"),
], indexes);
const customers = table("customers", [column("id", "int4"), column("email"), column("country")]);

let id = 0;
const node = (type: string, rest: Partial<PlanNode> = {}): PlanNode => ({
  id: id++, type, estimatedRows: 1, actualRows: 1, loops: 1, pages: 0, ownPages: 0, conditions: [], stoppedEarly: false, output: [], children: [], ...rest,
});
const scan = (name: string, alias: string, filter?: string, ownMs = 1) => node("Seq Scan", {
  schema: "public", table: name, alias, ownMs, conditions: filter ? [{ label: "Filter", text: filter }] : [],
});
const suggest = (root: PlanNode, tables = [orders(), customers]) =>
  suggestIndexes(readUses(root, tables), tables).map(({ table, columns }) => `${table}(${columns.join(", ")})`);

describe("suggestIndexes", () => {
  it("puts columns compared with = before ranges", () => {
    const root = scan("orders", "o", "((o.total > '100'::numeric) AND (o.status = 'refunded'::text))");
    expect(suggest(root)).toEqual(["orders(status, total)", "orders(status)"]);
  });

  it("puts the sort order last, and offers the range separately", () => {
    const root = node("Sort", {
      sortKey: ["o.created_at DESC"],
      children: [scan("orders", "o", "((o.total > '100'::numeric) AND (o.status = 'refunded'::text))")],
    });
    expect(suggest(root)).toEqual(["orders(status, created_at)", "orders(status, total)", "orders(status)"]);
  });

  it("only mentions the direction when an index could not just be read backwards", () => {
    const sort = (sortKey: string[]) => suggest(node("Sort", { sortKey, children: [scan("orders", "o")] }));
    expect(sort(["o.status DESC", "o.total DESC"])).toEqual(["orders(status, total)"]);
    expect(sort(["o.status", "o.total DESC"])).toEqual(["orders(status, total DESC)"]);
    expect(sort(["o.total DESC NULLS LAST"])).toEqual(["orders(total DESC NULLS LAST)"]);
  });

  it("covers both sides of a join, and skips the primary key", () => {
    const root = node("Hash Join", {
      conditions: [{ label: "Hash Cond", text: "(o.customer_id = c.id)" }],
      children: [scan("orders", "o", "(o.status = 'refunded'::text)", 9), scan("customers", "c", "(c.country = 'BR'::text)")],
    });
    expect(suggest(root)).toEqual([
      "orders(status)", "orders(customer_id, status)", "orders(customer_id)", "customers(country)",
    ]);
  });

  it("starts with the slowest table", () => {
    const root = node("Append", {
      children: [scan("customers", "c", "(c.country = 'BR'::text)", 1), scan("orders", "o", "(o.status = 'x'::text)", 5)],
    });
    expect(suggest(root)).toEqual(["orders(status)", "customers(country)"]);
  });

  it("does not repeat an index that exists", () => {
    const existing = orders([{ name: "mine", columns: ["status", "created_at"], unique: false }]);
    expect(suggest(scan("orders", "o", "(o.status = 'x'::text)"), [existing])).toEqual([]);
  });

  it("indexes the calculation when the query filters on one", () => {
    expect(suggest(scan("customers", "c", "(lower(c.email) = 'a@b.c'::text)"))).toEqual(["customers((lower(email)))"]);
  });

  it("knows which conditions an index cannot answer", () => {
    const filter = "((o.status <> 'a'::text) AND (o.status ~~ '%a'::text) AND ((o.total)::integer = 5))";
    const suggestions = suggestIndexes(readUses(scan("orders", "o", filter), [orders()]), [orders()]);
    // All that is left is reading an index instead of the table.
    expect(suggestions.flatMap(({ reasons }) => reasons.map(({ why }) => why))).toEqual(Array(2).fill("needed by the query, so the table can be skipped"));
  });

  it("sees through the harmless cast on varchar columns, and handles yes/no columns and prefixes", () => {
    expect(suggest(scan("orders", "o", "((o.code)::text = 'x'::text)"))).toEqual(["orders(code)"]);
    expect(suggest(scan("orders", "o", "(NOT o.paid)"))).toEqual(["orders(paid)"]);
    expect(suggest(scan("customers", "c", "(c.email ~~ 'ma%'::text)"))).toEqual(["customers(email text_pattern_ops)"]);
  });

  it("tries an index with only the needed columns when every row is needed", () => {
    const grouped = (output: string[]) => node("Sort", {
      sortKey: ["(count(*))"], output,
      children: [node("Hash Aggregate", { groupKey: ["o.status"], output, children: [scan("orders", "o")] })],
    });
    expect(suggest(grouped(["avg(o.total)", "o.status", "count(*)"]))).toEqual(["orders(status, total)"]);
    // Not when that would be most of the table.
    expect(suggest(grouped(orders().columns.map(({ name }) => `max(o.${name})`)))).toEqual([]);
  });

  it("ignores a sort of grouped rows", () => {
    const grouped = node("Hash Aggregate", { groupKey: ["o.status"], children: [scan("orders", "o", "(o.paid)")] });
    expect(suggest(node("Sort", { sortKey: ["o.status"], children: [grouped] }))).toEqual(["orders(paid)"]);
  });

  it("explains each column", () => {
    const root = node("Sort", {
      sortKey: ["o.created_at"],
      children: [scan("orders", "o", "((o.status = 'a'::text) AND (o.created_at > '2025-01-01'::date))")],
    });
    const [first] = suggestIndexes(readUses(root, [orders()]), [orders()]);
    expect(first).toMatchObject({
      name: "orders_status_created_at_idx",
      sql: "CREATE INDEX orders_status_created_at_idx ON orders (status, created_at);",
      reasons: [{ why: "compared with a fixed value" }, { why: "range, and the sort order" }],
    });
  });
});

describe("index names", () => {
  const names = (root: PlanNode, table: Table) => suggestIndexes(readUses(root, [table]), [table]).map(({ name }) => name);

  it("avoids names that exist", () => {
    const table = orders([{ name: "orders_status_idx", unique: false }]);
    expect(names(scan("orders", "o", "(o.status = 'x'::text)"), table)).toEqual(["orders_status_idx1"]);
  });

  it("gives two indexes on the same columns different names", () => {
    const root = node("Sort", { sortKey: ["o.total DESC NULLS LAST"], children: [scan("orders", "o", "(o.total > '5'::numeric)")] });
    expect(names(root, orders())).toEqual(["orders_total_idx", "orders_total_idx1"]);
  });
});

describe("variationsOf", () => {
  const variations = (root: PlanNode, fewValues = ["status"]) => {
    const tables = [orders(), customers];
    const uses = readUses(root, tables);
    const winner = suggestIndexes(uses, tables)[0]!;
    return variationsOf(winner, uses.find(({ alias }) => alias === winner.alias)!, fewValues, tables, [winner]).map(({ sql }) => sql);
  };
  const latest = (filter: string, output = ["o.id", "o.created_at"]) =>
    node("Limit", { output, children: [node("Sort", { sortKey: ["o.created_at DESC"], output, children: [scan("orders", "o", filter)] })] });

  it("tries one without the rows the query never needs, and one with every column it needs", () => {
    expect(variations(latest("(o.status = 'refunded'::text)"))).toEqual([
      "CREATE INDEX orders_created_at_where_status_idx ON orders (created_at) WHERE status = 'refunded';",
      "CREATE INDEX orders_status_created_at_covering_idx ON orders (status, created_at) INCLUDE (id);",
    ]);
  });

  it("names them after their columns, in order", () => {
    const table = { ...orders(), columns: [...orders().columns, column("Rank", "int4")] };
    const sort = node("Sort", { sortKey: ['o."Rank" DESC', "o.id"], children: [scan("orders", "o", "(o.status = 'a'::text)")] });
    const uses = readUses(sort, [table]);
    const winner = suggestIndexes(uses, [table])[0]!;
    expect(variationsOf(winner, uses[0]!, ["status"], [table], []).map(({ sql }) => sql)).toEqual([
      `CREATE INDEX orders_rank_id_where_status_idx ON orders ("Rank" DESC, id) WHERE status = 'a';`,
    ]);
  });

  it("does not make an index for one customer", () => {
    expect(variations(latest("(o.customer_id = 42)", ["o.created_at"]))).toEqual([]);
  });

  it("handles empty values and yes/no columns", () => {
    expect(variations(latest("(NOT o.paid)", ["o.created_at"]), [])).toEqual([
      "CREATE INDEX orders_created_at_where_paid_idx ON orders (created_at) WHERE NOT paid;",
    ]);
  });

  it("leaves out the covering index when the query needs too many columns", () => {
    const all = orders().columns.map(({ name }) => `o.${name}`);
    expect(variations(latest("(o.status = 'refunded'::text)", all))).toHaveLength(1);
  });
});

it("finds the values the query looks for", () => {
  const root = scan("orders", "o", "((o.status = ANY ('{a,b}'::text[])) AND (o.total > '100'::numeric))");
  expect(Object.fromEntries(hintsFrom(readUses(root, [orders()])))).toEqual({
    "orders.status": { equal: ["a", "b"], range: [] },
    "orders.total": { equal: [], range: ["100"] },
  });
});
