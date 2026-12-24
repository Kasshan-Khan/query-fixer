import type { PGlite } from "@electric-sql/pglite";
import { readCatalog, type Table } from "./catalog";
import { readable } from "./conditions";
import { generate, toCopyText, type GeneratedTable } from "./generate";
import { chooseBest } from "./choose";
import { clockStep, compare, DETAILED, explain, FAIR, onSide, type Comparison } from "./measure";
import { indexesUsed, type Plan } from "./plan";
import { suggestIndexes, variationsOf, type Suggestion } from "./suggest";
import { hintsFrom, readUses, type TableUse } from "./uses";

export interface Input {
  schema: string;
  query: string;
  seed: number;
  /** Rows in the largest tables. */
  rows: number;
}

export interface TableSummary {
  name: string;
  rows: number;
  bytes: number;
  /** How many rows each of the query's conditions matches. */
  filters: { text: string; rows: number }[];
}

export interface Trial {
  buildMs: number;
  bytes: number;
  /** Whether PostgreSQL chose to use the index. */
  used: boolean;
  comparison: Comparison;
  results: "identical" | "reordered" | "different";
  plan: Plan;
}

/** What happened to one suggested index so far. */
export interface Outcome {
  suggestion: Suggestion;
  trial?: Trial;
  refused?: string;
  inserts?: InsertCost;
}

export interface InsertCost {
  rows: number;
  comparison: Comparison;
}

export type Event =
  | { type: "stage"; text: string }
  | { type: "data"; tables: TableSummary[]; clockStepMs: number }
  | { type: "plan"; plan: Plan; resultRows: number }
  /** Sent a second time with variations of the best index. */
  | { type: "suggestions"; suggestions: Suggestion[] }
  | { type: "trial"; name: string; trial: Trial }
  | { type: "refused"; name: string; message: string }
  | { type: "inserts"; name: string; cost: InsertCost }
  | { type: "done" };

/** A problem with what was typed, as opposed to a bug. */
export class InputError extends Error {
  constructor(readonly part: "schema" | "query" | "data", cause: unknown) {
    const { message, detail, hint } = cause as { message: string; detail?: string; hint?: string };
    const placeholder = /there is no parameter|bind message supplies|data type of parameter/.test(message);
    super(placeholder ? "Replace placeholders such as $1 with real values." : [message, detail, hint].filter(Boolean).join(". "));
  }
}

const EXTRA_ROWS = 2000;
const INSERT_ROUNDS = 15;
/** Fixed, so that the same seed always gives the same rows. */
const LAST_DATE = Date.UTC(2026, 0, 1);

export async function run(db: PGlite, input: Input, emit: (event: Event) => void): Promise<void> {
  const query = withoutEnding(input.query);
  const attempt = async <T>(part: InputError["part"], work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw new InputError(part, error);
    }
  };

  emit({ type: "stage", text: "Creating the tables" });
  const tables = await attempt("schema", async () => {
    await db.exec("SET timezone = 'UTC'");
    await db.exec(withoutDumpExtras(input.schema));
    await db.exec("RESET search_path");
    return readCatalog(db);
  });
  if (tables.length === 0) throw new InputError("schema", new Error("The schema does not create any tables."));

  // Planned on empty tables, only to learn which values the query looks for.
  const empty = await attempt("query", () => explain(db, query, "VERBOSE"));
  const wanted = readUses(empty.root, tables);

  emit({ type: "stage", text: "Generating rows" });
  const generated = await attempt("data", () => load(db, tables, wanted, input));
  await db.exec("VACUUM ANALYZE");
  emit({ type: "data", tables: await describe(db, tables, wanted), clockStepMs: clockStep() });

  emit({ type: "stage", text: "Running the query" });
  const { plan, resultRows, rounds } = await attempt("query", async () => {
    // PostgreSQL itself refuses anything that would change data.
    await db.exec("BEGIN READ ONLY");
    try {
      const resultRows = (await explain(db, query, FAIR)).root.actualRows;
      const { executionMs } = await explain(db, query, FAIR);
      return { plan: await explain(db, query, DETAILED), resultRows, rounds: roundsFor(executionMs) };
    } finally {
      await db.exec("ROLLBACK");
    }
  });
  emit({ type: "plan", plan, resultRows });

  const outcomes: Outcome[] = [];
  const tryAll = async (suggestions: Suggestion[]) => {
    emit({ type: "suggestions", suggestions });
    for (const suggestion of suggestions) {
      const { name } = suggestion;
      emit({ type: "stage", text: `Creating ${name}` });
      const started = performance.now();
      try {
        await db.exec(suggestion.sql);
      } catch (error) {
        emit({ type: "refused", name, message: (error as Error).message });
        continue;
      }
      const buildMs = performance.now() - started;
      // Also tells the page that a slow query is still making progress.
      const onRound = (round: number) => emit({ type: "stage", text: `Trying ${name}, round ${round} of ${rounds}` });
      const trial = await attempt("query", () => tryIndex(db, suggestion, buildMs, query, rounds, onRound));
      emit({ type: "trial", name, trial });
      outcomes.push({ suggestion, trial });
    }
  };

  const uses = readUses(plan.root, tables);
  await tryAll(suggestIndexes(uses, tables));
  const winner = chooseBest(outcomes)?.suggestion;
  const use = uses.find(({ alias }) => alias === winner?.alias);
  if (winner && use) {
    await tryAll(variationsOf(winner, use, await fewValues(db, use.table), tables, outcomes.map(({ suggestion }) => suggestion)));
  }

  // Last, because inserting leaves gaps in the table that would change the timings above.
  for (const { suggestion } of outcomes) {
    emit({ type: "stage", text: `Measuring inserts with ${suggestion.name}` });
    const cost = await insertCost(db, suggestion, generated.get(suggestion.table)!);
    if (cost) emit({ type: "inserts", name: suggestion.name, cost });
  }
  emit({ type: "done" });
}

/** Removes the last semicolon and a comment after it, because the query is also used inside other statements. */
export function withoutEnding(query: string): string {
  return query.trim().replace(/;[\s;]*(--[^\n']*)?$/, "");
}

/** pg_dump adds owners, permissions and psql commands, which mean nothing in a new database. */
export function withoutDumpExtras(schema: string): string {
  return schema
    .replace(/^\\\w+.*$/gm, "")
    .replace(/^(ALTER [^;]* OWNER TO|GRANT|REVOKE|COMMENT ON EXTENSION) [^;]*;/gm, "");
}

async function load(db: PGlite, tables: Table[], uses: TableUse[], input: Input): Promise<Map<string, GeneratedTable>> {
  // Queries about "the last 30 days" need rows from the last 30 days.
  const relative = uses.some(({ filters }) => filters.some(({ text }) => /now\(\)|CURRENT_|LOCALTIME/.test(text)));
  const options = {
    seed: input.seed,
    rows: input.rows,
    extra: EXTRA_ROWS,
    end: relative ? Math.floor(Date.now() / 86_400_000) * 86_400_000 : LAST_DATE,
    hints: hintsFrom(uses),
    used: new Set(uses.map(({ table }) => table.sql)),
  };
  const result = new Map<string, GeneratedTable>();
  for (const generated of generate(tables, options)) {
    await copyIn(db, generated.table.sql, generated.columns, generated.rows);
    result.set(generated.table.sql, generated);
  }
  return result;
}

const columnList = (columns: string[]) => columns.map((name) => `"${name.replaceAll('"', '""')}"`).join(", ");

async function copyIn(db: PGlite, table: string, columns: string[], rows: GeneratedTable["rows"]): Promise<void> {
  await db.query(`COPY ${table} (${columnList(columns)}) FROM '/dev/blob'`, [], { blob: new Blob([toCopyText(rows)]) });
}

async function describe(db: PGlite, tables: Table[], uses: TableUse[]): Promise<TableSummary[]> {
  const result: TableSummary[] = [];
  for (const table of tables) {
    const { rows } = await db.query<{ rows: number; bytes: number }>(
      `SELECT count(*)::int AS rows, pg_relation_size('${table.sql.replaceAll("'", "''")}')::int AS bytes FROM ${table.sql}`);
    const filters: TableSummary["filters"] = [];
    for (const { alias, filters: conditions } of uses.filter((use) => use.table === table)) {
      for (const { text } of conditions) {
        // The result of a subquery has no meaning outside the query.
        if (/InitPlan|SubPlan|\$\d/.test(text)) continue;
        const { rows } = await db.query<{ rows: number }>(
          `SELECT count(*)::int AS rows FROM ${table.sql} AS ${columnList([alias])} WHERE ${text}`);
        filters.push({ text: readable(text), rows: rows[0]!.rows });
      }
    }
    result.push({ name: table.sql, rows: rows[0]!.rows, bytes: rows[0]!.bytes, filters });
  }
  return result;
}

/** Many rounds for fast queries, fewer for slow ones. Five is the least that can rule out luck. */
export function roundsFor(ms: number): number {
  const rounds = Math.floor(3000 / (4 * Math.max(ms, 1)));
  return Math.min(15, Math.max(5, rounds | 1));
}

/** Columns with at most 20 different values, such as a status. */
async function fewValues(db: PGlite, table: Table): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    "SELECT attname::text AS name FROM pg_stats WHERE schemaname = $1 AND tablename = $2 AND n_distinct BETWEEN 1 AND 20",
    [table.schema, table.name]);
  return rows.map(({ name }) => name);
}

async function tryIndex(
  db: PGlite, suggestion: Suggestion, buildMs: number, query: string, rounds: number, onRound: (round: number) => void,
): Promise<Trial> {
  if (suggestion.expression) await db.exec(`ANALYZE ${suggestion.table}`);
  try {
    const { rows } = await db.query<{ bytes: number }>(`SELECT pg_relation_size($1::text::regclass)::int AS bytes`, [qualified(suggestion)]);
    const comparison = await compare(rounds, (side) =>
      onSide(db, side, qualified(suggestion), async () => {
        // The first run after a change also reloads PostgreSQL's notes about the table.
        await explain(db, query, FAIR);
        return explain(db, query, FAIR);
      }), onRound);
    const plan = await explain(db, query, DETAILED);
    const results = compareResults(
      await onSide(db, "before", qualified(suggestion), () => resultText(db, query)),
      await resultText(db, query),
    );
    return { buildMs, bytes: rows[0]!.bytes, used: indexesUsed(plan.root).includes(suggestion.name), comparison, results, plan };
  } finally {
    await db.exec(`DROP INDEX ${qualified(suggestion)}`);
  }
}

/** An index lives in the schema of its table. */
function qualified({ table, name }: Suggestion): string {
  const schema = /^((?:"(?:[^"]|"")*"|[^".])+)\./.exec(table)?.[1];
  return schema ? `${schema}.${name}` : name;
}

/** The exact text of every value, one line per row. */
async function resultText(db: PGlite, query: string): Promise<string> {
  const { blob } = await db.query(`COPY (${query}\n) TO '/dev/blob'`);
  return (await blob?.text()) ?? "";
}

export function compareResults(before: string, after: string): Trial["results"] {
  if (before === after) return "identical";
  const sorted = (text: string) => text.split("\n").sort().join("\n");
  return sorted(before) === sorted(after) ? "reordered" : "different";
}

/** Inserts the same new rows with and without the index, and undoes it each time. */
async function insertCost(db: PGlite, suggestion: Suggestion, generated: GeneratedTable): Promise<InsertCost | undefined> {
  const { table, columns, extra } = generated;
  if (extra.length === 0) return undefined;
  const list = columnList(columns);
  await db.exec(`DROP TABLE IF EXISTS pg_temp.extra_rows; CREATE TEMP TABLE extra_rows (LIKE ${table.sql})`);
  await copyIn(db, "pg_temp.extra_rows", columns, extra);
  await db.exec(suggestion.sql);
  try {
    const insert = `INSERT INTO ${table.sql} (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM pg_temp.extra_rows`;
    const once = (side: "before" | "after") => onSide(db, side, qualified(suggestion), () => explain(db, insert, FAIR));
    await once("before");
    await once("after");
    return { rows: extra.length, comparison: await compare(INSERT_ROUNDS, once) };
  } finally {
    await db.exec(`DROP INDEX ${qualified(suggestion)}`);
    await db.exec(`VACUUM ${table.sql}`);
  }
}
