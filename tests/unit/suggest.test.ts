import { describe, expect, it } from "vitest";
import type { Column, Index, Table } from "../../src/engine/catalog";
import type { PlanNode } from "../../src/engine/plan";
import { suggestIndexes } from "../../src/engine/suggest";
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
  id: id++, type, estimatedRows: 1, actualRows: 1, loops: 1, pages: 0, ownPages: 0, conditions: [], stoppedEarly: false, children: [], ...rest,
});
const scan = (name: string, alias: string, filter?: string, ownMs = 1) => node("Seq Scan", {
  schema: "public", table: name, alias, ownMs, conditions: filter ? [{ label: "Filter", text: filter }] : [],
});
const suggest = (root: PlanNode, tables = [orders(), customers]) =>
  suggestIndexes(readUses(root, tables)).map(({ table, columns }) => `${table}(${columns.join(", ")})`);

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
    expect(suggest(scan("orders", "o", filter))).toEqual([]);
  });

  it("sees through the harmless cast on varchar columns, and handles yes/no columns and prefixes", () => {
    expect(suggest(scan("orders", "o", "((o.code)::text = 'x'::text)"))).toEqual(["orders(code)"]);
    expect(suggest(scan("orders", "o", "(NOT o.paid)"))).toEqual(["orders(paid)"]);
    expect(suggest(scan("customers", "c", "(c.email ~~ 'ma%'::text)"))).toEqual(["customers(email text_pattern_ops)"]);
  });

  it("ignores a sort of grouped rows", () => {
    const grouped = node("Hash Aggregate", { children: [scan("orders", "o")] });
    expect(suggest(node("Sort", { sortKey: ["o.status"], children: [grouped] }))).toEqual([]);
  });

  it("explains each column", () => {
    const root = node("Sort", {
      sortKey: ["o.created_at"],
      children: [scan("orders", "o", "((o.status = 'a'::text) AND (o.created_at > '2025-01-01'::date))")],
    });
    const [first] = suggestIndexes(readUses(root, [orders()]));
    expect(first).toMatchObject({
      name: "orders_status_created_at_idx",
      sql: "CREATE INDEX orders_status_created_at_idx ON orders (status, created_at);",
      reasons: [{ why: "compared with a fixed value" }, { why: "range, and the sort order" }],
    });
  });
});

it("finds the values the query looks for", () => {
  const root = scan("orders", "o", "((o.status = ANY ('{a,b}'::text[])) AND (o.total > '100'::numeric))");
  expect(Object.fromEntries(hintsFrom(readUses(root, [orders()])))).toEqual({
    "orders.status": { equal: ["a", "b"], range: [] },
    "orders.total": { equal: [], range: ["100"] },
  });
});
