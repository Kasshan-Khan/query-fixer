import { describe, expect, it } from "vitest";
import { withoutDumpExtras, withoutEnding } from "../../src/engine/run";
import { events, only } from "./support";

describe("pasted schemas and queries", () => {
  it("refuses a query that changes data", async () => {
    await expect(events({ query: "DELETE FROM orders" })).rejects.toMatchObject({ part: "query", message: expect.stringContaining("read-only") });
  });

  it("says which part a mistake is in", async () => {
    await expect(events({ schema: "CREATE TABLE (" })).rejects.toMatchObject({ part: "schema" });
    await expect(events({ schema: "SELECT 1" })).rejects.toMatchObject({ part: "schema", message: expect.stringContaining("any tables") });
    await expect(events({ query: "SELECT nope FROM orders" })).rejects.toMatchObject({ part: "query", message: expect.stringContaining("nope") });
    await expect(events({ query: "SELECT * FROM orders WHERE id = $1" })).rejects.toMatchObject({ message: expect.stringContaining("real values") });
  });

  it("accepts the output of pg_dump", async () => {
    const schema = `\\restrict abc
SELECT pg_catalog.set_config('search_path', '', false);
CREATE TABLE public.users (
    id integer NOT NULL,
    email character varying(80) NOT NULL
);
ALTER TABLE public.users OWNER TO app;
ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
GRANT SELECT ON TABLE public.users TO reader;`;
    expect(withoutDumpExtras(schema)).not.toMatch(/OWNER|GRANT|restrict/);
    const list = await events({ schema, query: "SELECT id FROM users WHERE lower(email) = 'maya@example.org'" });
    expect(only(list, "plan")[0]!.resultRows).toBeGreaterThan(0);
    const [index] = only(list, "suggestions")[0]!.suggestions;
    expect(index!.sql).toBe("CREATE INDEX users_email_idx ON users ((lower((email)::text)));");
    expect(only(list, "trial")[0]!.trial).toMatchObject({ used: true, results: "identical" });
  });

  it("loads the extensions a schema asks for, and skips columns it cannot fill", async () => {
    const list = await events({
      schema: `CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;
        CREATE EXTENSION citext;
        CREATE TABLE users (id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), email citext NOT NULL UNIQUE, home point);`,
      query: "SELECT id FROM users WHERE home IS NULL AND email = 'Maya@Example.com'",
    });
    expect(only(list, "data")[0]!.tables[0]!.rows).toBe(20_000);
    expect(only(list, "plan")[0]!.resultRows).toBe(1);
  });
});

it("removes a semicolon and the comment after it", () => {
  expect(withoutEnding("SELECT 1; -- done\n")).toBe("SELECT 1");
  expect(withoutEnding("SELECT 1 ;;\n")).toBe("SELECT 1 ");
  expect(withoutEnding("SELECT '; --' AS a")).toBe("SELECT '; --' AS a");
  expect(withoutEnding("SELECT 1; SELECT 2")).toBe("SELECT 1; SELECT 2");
});
