import { describe, expect, it } from "vitest";
import { parseConditions, readable } from "../../src/engine/conditions";

/** Short form: the operator and both sides. */
const parse = (text: string) =>
  parseConditions(text).map(({ left, op, right }) => {
    const show = (side: typeof left) =>
      side.kind === "column" ? [side.alias, side.column].filter(Boolean).join(".") + (side.cast ? `::${side.cast}` : "")
      : side.kind === "expression" ? `expression ${side.text}`
      : side.kind === "constant" ? side.values
      : "?";
    return [show(left), op, show(right)];
  });

describe("parseConditions", () => {
  it("splits conditions joined by AND", () => {
    expect(parse("((o.status = 'refunded'::text) AND (o.created_at >= '2025-07-01 00:00:00+00'::timestamp with time zone))")).toEqual([
      ["o.status", "=", ["refunded"]],
      ["o.created_at", ">=", ["2025-07-01 00:00:00+00"]],
    ]);
  });

  it("reads joins, lists, patterns and empty values", () => {
    expect(parse("(o.customer_id = c.id)")).toEqual([["o.customer_id", "=", "c.id"]]);
    expect(parse("(o.status = ANY ('{shipped,\"on hold\"}'::text[]))")).toEqual([["o.status", "= ANY", ["shipped", "on hold"]]]);
    expect(parse("(c.name ~~ 'Ma%'::text)")).toEqual([["c.name", "~~", ["Ma%"]]]);
    expect(parse("(o.note IS NULL)")).toEqual([["o.note", "IS NULL", "?"]]);
    expect(parse("(c.active AND (NOT c.banned))")).toEqual([["c.active", "IS TRUE", "?"], ["c.banned", "IS FALSE", "?"]]);
  });

  it("reads lists the way CHECK constraints print them", () => {
    expect(parse("((status)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[]))")).toEqual([
      ["status::text", "= ANY", ["a", "b"]],
    ]);
  });

  it("is not confused by quotes, brackets and words inside values", () => {
    expect(parse("((o.note = 'it''s (a) AND b'::text) AND (\"Order\".\"Total Sum\" > '5'::numeric))")).toEqual([
      ["o.note", "=", ["it's (a) AND b"]],
      ["Order.Total Sum", ">", ["5"]],
    ]);
  });

  it("recognises a calculation on one column, and drops the table prefix", () => {
    expect(parse("(lower(c.email) = 'a@b.c'::text)")).toEqual([["expression lower(email)", "=", ["a@b.c"]]]);
  });

  it("treats values only known while running as fixed values", () => {
    expect(parse("(o.created_at >= (now() - '30 days'::interval))")).toEqual([["o.created_at", ">=", []]]);
    expect(parse("(o.total > (InitPlan 1).col1)")).toEqual([["o.total", ">", []]]);
  });

  it("does not guess about OR", () => {
    expect(parse("((o.status = 'a'::text) OR (o.total > '5'::numeric))")).toEqual([["?", "other", "?"]]);
  });
});

it("removes type casts for display", () => {
  expect(readable("((o.status)::text = 'refunded'::text)")).toBe("o.status = 'refunded'");
  expect(readable("(o.created_at >= '2025-07-01 00:00:00+00'::timestamp with time zone)")).toBe("o.created_at >= '2025-07-01 00:00:00+00'");
});
