import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCatalog, type Table } from "../../src/engine/catalog";
import { generate, inOrder, rowCounts, toCopyText, type GeneratedTable } from "../../src/engine/generate";

const SCHEMA = `
  CREATE TYPE mood AS ENUM ('happy', 'fine', 'sad');
  CREATE DOMAIN amount AS numeric(8, 2);
  CREATE TABLE teams (id serial PRIMARY KEY, name varchar(12) NOT NULL UNIQUE, slug char(8));
  CREATE TABLE people (
    team_id int NOT NULL REFERENCES teams, number int NOT NULL, email text UNIQUE,
    boss_team int, boss_number int, mood mood NOT NULL, born date, active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (team_id, number), FOREIGN KEY (boss_team, boss_number) REFERENCES people (team_id, number)
  );
  CREATE TABLE "Order Items" (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "Key" uuid NOT NULL UNIQUE,
    team_id int NOT NULL, number int NOT NULL, status text NOT NULL, rating int NOT NULL CHECK (rating >= 1 AND rating <= 5),
    price amount NOT NULL CHECK (price > 0), double_price numeric GENERATED ALWAYS AS (price * 2) STORED,
    extra jsonb, tags text[], at timestamptz NOT NULL,
    FOREIGN KEY (team_id, number) REFERENCES people
  );
  CREATE TABLE passports (person_team int, person_number int, code text NOT NULL,
    UNIQUE (person_team, person_number), FOREIGN KEY (person_team, person_number) REFERENCES people);
  CREATE TABLE likes (team_id int REFERENCES teams, item bigint REFERENCES "Order Items", PRIMARY KEY (team_id, item));`;

let db: PGlite;
let tables: Table[];
const options = { seed: 7, rows: 3000, extra: 20, end: Date.UTC(2026, 0, 1), hints: new Map() };
const make = (change = {}) => [...generate(tables, { ...options, ...change })];
const find = (list: GeneratedTable[], name: string) => list.find(({ table }) => table.sql === name)!;
const values = ({ columns, rows }: GeneratedTable, name: string) => rows.map((row) => row[columns.indexOf(name)]!);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  tables = await readCatalog(db);
});
afterAll(() => db.close());

describe("readCatalog", () => {
  it("reads types, limits and keys", () => {
    const items = tables.find(({ name }) => name === "Order Items")!;
    expect(items.sql).toBe('"Order Items"');
    expect(items.columns.find(({ name }) => name === "rating")).toMatchObject({ type: "int4", min: 1, max: 5 });
    expect(items.columns.find(({ name }) => name === "price")).toMatchObject({ type: "numeric", precision: 8, scale: 2 });
    expect(items.columns.find(({ name }) => name === "double_price")!.generated).toBe(true);
    expect(items.foreignKeys).toEqual([{ columns: ["team_id", "number"], table: "people", targetColumns: ["team_id", "number"] }]);
    expect(tables.find(({ name }) => name === "people")!.columns.find(({ name }) => name === "mood")!.allowed).toEqual(["happy", "fine", "sad"]);
  });
});

describe("generate", () => {
  it("makes rows PostgreSQL accepts, with every constraint switched on", async () => {
    for (const { table, columns, rows, extra } of make()) {
      const list = columns.map((name) => `"${name}"`).join(", ");
      for (const batch of [rows, extra]) {
        await db.query(`COPY ${table.sql} (${list}) FROM '/dev/blob'`, [], { blob: new Blob([toCopyText(batch)]) });
      }
      const { rows: count } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table.sql}`);
      expect(count[0]!.n).toBe(rows.length + extra.length);
    }
  });

  it("gives the same rows for the same seed only", () => {
    expect(make()).toEqual(make());
    expect(find(make({ seed: 8 }), "people").rows).not.toEqual(find(make(), "people").rows);
  });

  it("gives parent tables a tenth of the rows of their children", () => {
    const counts = rowCounts(tables, options);
    expect(counts.get("likes")).toBe(3000);
    expect(counts.get('"Order Items"')).toBe(300);
  });

  it("gives the full number of rows to the largest table the query reads", () => {
    const counts = rowCounts(tables, { rows: 200_000, used: new Set(["teams", "people"]) });
    expect(Object.fromEntries(counts)).toEqual({ teams: 20_000, people: 200_000, '"Order Items"': 1000, passports: 1000, likes: 1000 });
  });

  it("stops when a unique column has no values left", () => {
    // At most one passport for each person.
    expect(find(make(), "passports").rows.length).toBeLessThanOrEqual(3000);
    const pairs = find(make(), "passports").rows.filter(([team]) => team !== null).map(([team, number]) => `${team}-${number}`);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("spreads values unevenly", () => {
    const count = (list: string[], value: string) => list.filter((item) => item === value).length;
    const moods = values(find(make({ rows: 100_000 }), "people"), "mood");
    expect(count(moods, "happy") / moods.length).toBeCloseTo(6 / 11, 1);
    expect(count(moods, "sad") / moods.length).toBeCloseTo(2 / 11, 1);
  });

  it("includes the values the query looks for", () => {
    const hints = new Map([['"Order Items".status', { equal: ["on hold"], range: [] }], ['"Order Items".at', { equal: [], range: ["2019-05-01 00:00:00+00"] }]]);
    const items = find(make({ hints, rows: 100_000 }), '"Order Items"');
    const share = values(items, "status").filter((status) => status === "on hold").length / items.rows.length;
    expect(share).toBeGreaterThan(0.02);
    expect(share).toBeLessThan(0.04);
    const times = values(items, "at");
    expect(times.some((time) => time < "2019-05-01")).toBe(true);
    expect(times.some((time) => time > "2019-05-01")).toBe(true);
  });

  it("rarely repeats a time, so sorting by it is unambiguous", () => {
    const times = values(find(make({ rows: 100_000 }), '"Order Items"'), "at");
    expect(new Set(times).size).toBe(times.length);
  });

  it("orders tables so that parents come first, even when two point at each other", () => {
    expect(inOrder(tables).map(({ name }) => name).slice(0, 2)).toEqual(["teams", "people"]);
    const table = (sql: string, target: string, notNull: boolean) => ({
      ...tables[0]!, sql, columns: [{ ...tables[0]!.columns[0]!, name: "other", notNull }],
      foreignKeys: [{ columns: ["other"], table: target, targetColumns: ["id"] }],
    });
    expect(inOrder([table("a", "b", true), table("b", "a", false)]).map(({ sql }) => sql)).toEqual(["b", "a"]);
    expect(() => inOrder([table("a", "b", true), table("b", "a", true)])).toThrow("need each other's rows");
  });
});

it("escapes what COPY treats specially", () => {
  expect(toCopyText([["a\tb\\c\nd", null]])).toBe("a\\tb\\\\c\\nd\t\\N\n");
});
