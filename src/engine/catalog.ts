import type { PGlite } from "@electric-sql/pglite";
import { parseConditions } from "./conditions";

export interface Column {
  name: string;
  /** PostgreSQL's internal name: int4, timestamptz, varchar... */
  type: string;
  notNull: boolean;
  hasDefault: boolean;
  /** `GENERATED ALWAYS AS (...)`: PostgreSQL fills it in. */
  generated: boolean;
  maxLength?: number;
  precision?: number;
  scale?: number;
  /** The only values an enum type or a CHECK constraint allows. */
  allowed?: string[];
  min?: number;
  max?: number;
}

export interface ForeignKey {
  columns: string[];
  table: string;
  targetColumns: string[];
}

export interface Index {
  name: string;
  /** Undefined when the index is on an expression or covers only some rows. */
  columns?: string[];
  unique: boolean;
}

export interface Table {
  schema: string;
  name: string;
  /** The name as it must be written in SQL. Also identifies the table. */
  sql: string;
  columns: Column[];
  indexes: Index[];
  foreignKeys: ForeignKey[];
}

interface ColumnRow {
  table: number;
  name: string;
  type: string;
  modifier: number;
  notNull: boolean;
  hasDefault: boolean;
  generated: boolean;
  labels: string[] | null;
}

const USER_TABLES = `
  select c.oid, n.nspname, c.relname, c.relkind
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'`;

/** Reads the tables from PostgreSQL itself, so no SQL has to be parsed here. */
export async function readCatalog(db: PGlite): Promise<Table[]> {
  const tables = await db.query<{ oid: number; schema: string; name: string; sql: string; partitioned: boolean }>(`
    select oid::int, nspname::text as schema, relname::text as name, oid::regclass::text as sql,
           relkind = 'p' as partitioned
    from (${USER_TABLES}) t order by oid`);
  const columns = await db.query<ColumnRow>(`
    select a.attrelid::int as table, a.attname::text as name,
           coalesce(base.typname, t.typname)::text as type,
           case when t.typtype = 'd' then t.typtypmod else a.atttypmod end as modifier,
           a.attnotnull or t.typnotnull as "notNull",
           a.atthasdef or a.attidentity <> '' as "hasDefault", a.attgenerated <> '' as generated,
           (select array_agg(e.enumlabel::text order by e.enumsortorder)
            from pg_enum e where e.enumtypid = coalesce(base.oid, t.oid)) as labels
    from (${USER_TABLES}) c
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    join pg_type t on t.oid = a.atttypid
    left join pg_type base on t.typtype = 'd' and base.oid = t.typbasetype
    order by a.attrelid, a.attnum`);
  const indexes = await db.query<{ table: number; name: string; unique: boolean; columns: string[] | null }>(`
    select i.indrelid::int as table, x.relname::text as name, i.indisunique as unique,
           case when i.indexprs is null and i.indpred is null then
             (select array_agg(a.attname::text order by k.position)
              from unnest(i.indkey::int2[]) with ordinality k(number, position)
              join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.number
              where k.position <= i.indnkeyatts) end as columns
    from pg_index i join pg_class x on x.oid = i.indexrelid
    where i.indrelid in (select oid from (${USER_TABLES}) t)
    order by i.indexrelid`);
  const constraints = await db.query<{
    table: number; type: string; columns: string[] | null; target: string; targetColumns: string[] | null; text: string;
  }>(`
    select c.conrelid::int as table, c.contype::text as type, c.confrelid::regclass::text as target,
           (select array_agg(a.attname::text order by k.position)
            from unnest(c.conkey) with ordinality k(number, position)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.number) as columns,
           (select array_agg(a.attname::text order by k.position)
            from unnest(c.confkey) with ordinality k(number, position)
            join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.number) as "targetColumns",
           pg_get_constraintdef(c.oid) as text
    from pg_constraint c
    where c.contype in ('f', 'c') and c.conrelid in (select oid from (${USER_TABLES}) t)
    order by c.oid`);

  return tables.rows.map(({ oid, schema, name, sql, partitioned }) => {
    if (partitioned) throw new Error(`${sql} is partitioned. Partitioned tables are not supported yet.`);
    const mine = <T extends { table: number }>(rows: T[]) => rows.filter((row) => row.table === oid);
    const table: Table = {
      schema, name, sql,
      columns: mine(columns.rows).map(toColumn),
      indexes: mine(indexes.rows).map((row) => ({ name: row.name, unique: row.unique, columns: row.columns ?? undefined })),
      foreignKeys: mine(constraints.rows)
        .filter((row) => row.type === "f")
        .map((row) => ({ columns: row.columns!, table: row.target, targetColumns: row.targetColumns! })),
    };
    for (const row of mine(constraints.rows)) if (row.type === "c") applyCheck(table, row.text);
    return table;
  });
}

function toColumn(row: ColumnRow): Column {
  const { name, type, notNull, hasDefault, generated, modifier } = row;
  const column: Column = { name, type, notNull, hasDefault, generated, allowed: row.labels ?? undefined };
  // PostgreSQL stores varchar(20) and numeric(10,2) as one number, offset by 4.
  if (modifier >= 4 && (type === "varchar" || type === "bpchar")) column.maxLength = modifier - 4;
  if (modifier >= 4 && type === "numeric") {
    column.precision = (modifier - 4) >> 16;
    column.scale = (modifier - 4) & 0x7ff;
  }
  return column;
}

/** Understands lists of values and simple limits. PostgreSQL rejects the generated rows if a rule was missed. */
function applyCheck(table: Table, text: string): void {
  for (const { left, op, right } of parseConditions(text.replace(/^CHECK /, ""))) {
    if (left.kind !== "column" || right.kind !== "constant" || right.values.length === 0) continue;
    const column = table.columns.find(({ name }) => name === left.column);
    if (!column) continue;
    const limit = Number(right.values[0]);
    const step = /^int/.test(column.type) ? 1 : 10 ** -(column.scale ?? 2);
    if (op === "= ANY" || op === "=") column.allowed = right.values;
    else if (Number.isNaN(limit)) continue;
    else if (op === ">=" || op === ">") column.min = op === ">" ? limit + step : limit;
    else if (op === "<=" || op === "<") column.max = op === "<" ? limit - step : limit;
  }
}
