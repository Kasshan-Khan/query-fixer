import type { Column, ForeignKey, Table } from "./catalog";
import { between, scatter, seeded, seedFrom, unevenIndex, type Random } from "./random";
import { canGenerate, PLANTED_OF_MANY, valueMaker, type Hint, type ValueMaker } from "./values";

/** NULL is null; everything else is the text PostgreSQL would print. */
export type Row = (string | null)[];

export interface GeneratedTable {
  table: Table;
  /** The columns that get values. PostgreSQL fills in the others. */
  columns: string[];
  rows: Row[];
  /** More valid rows, kept aside to measure what inserting costs. */
  extra: Row[];
}

export interface GenerateOptions {
  seed: number;
  /** Rows in the largest tables. Each level of parent tables gets a tenth of that. */
  rows: number;
  /** Extra rows for `extraFor`. */
  extra: number;
  /** The newest date, in milliseconds. */
  end: number;
  /** By table and column: `orders.status`. */
  hints: Map<string, Hint>;
  /** Tables the query does not read stay small. Everything is large when this is left out. */
  used?: Set<string>;
}

const MIN_ROWS = 50;
const UNUSED_ROWS = 1000;
const NULL_SHARE = 0.1;
/** Columns like deleted_at are empty in most rows. */
const RARELY_SET = /delet|archiv|cancel|remov|banned|block|refund|expire/;
const ATTEMPTS = 20;

/** Parents first, so that a foreign key always has rows to point at. */
export function inOrder(tables: Table[]): Table[] {
  const done = new Set<string>();
  const result: Table[] = [];
  const waiting = [...tables];
  while (waiting.length > 0) {
    const blocked = (table: Table, ignoreNullable: boolean) =>
      table.foreignKeys.some((key) =>
        key.table !== table.sql && !done.has(key.table) && !(ignoreNullable && isNullable(table, key)));
    let next = waiting.findIndex((table) => !blocked(table, false));
    // Tables that point at each other: start with one whose reference may be empty.
    if (next < 0) next = waiting.findIndex((table) => !blocked(table, true));
    if (next < 0) throw new Error(`These tables need each other's rows first: ${waiting.map(({ sql }) => sql).join(", ")}.`);
    const [table] = waiting.splice(next, 1);
    result.push(table!);
    done.add(table!.sql);
  }
  return result;
}

const isNullable = (table: Table, key: ForeignKey) =>
  key.columns.some((name) => !table.columns.find((column) => column.name === name)!.notNull);

/**
 * A table that others point at is a tenth of their size: 200,000 orders, 20,000 customers.
 * Only tables the query reads count, so the largest of those always gets the full number.
 */
export function rowCounts(tables: Table[], { rows, used }: Pick<GenerateOptions, "rows" | "used">): Map<string, number> {
  const isUsed = (table: Table) => used?.has(table.sql) !== false;
  const levels = (table: Table, seen: string[]): number =>
    Math.max(0, ...tables
      .filter((child) => !seen.includes(child.sql) && child.foreignKeys.some((key) => key.table === table.sql))
      .map((child) => {
        const below = levels(child, [...seen, child.sql]);
        return below > 0 || isUsed(child) ? below + 1 : 0;
      }));
  return new Map(tables.map((table) => {
    const count = Math.max(MIN_ROWS, Math.round(rows / 10 ** levels(table, [table.sql])));
    return [table.sql, isUsed(table) ? count : Math.min(count, UNUSED_ROWS)];
  }));
}

export function* generate(tables: Table[], options: GenerateOptions): Generator<GeneratedTable> {
  const counts = rowCounts(tables, options);
  const parents = new Map<string, GeneratedTable>();
  for (const table of inOrder(tables)) {
    const generated = generateTable(table, counts.get(table.sql)!, parents, options);
    parents.set(table.sql, generated);
    yield generated;
  }
}

function generateTable(
  table: Table, count: number, parents: Map<string, GeneratedTable>, options: GenerateOptions,
): GeneratedTable {
  // A column with a type we cannot make up is left to its default, or empty, if that is allowed.
  const columns = table.columns.filter((column) =>
    !column.generated && (canGenerate(column) || (column.notNull && !column.hasDefault)));
  const position = new Map(columns.map((column, i) => [column.name, i]));
  const uniques = table.indexes.flatMap((index) => (index.unique && index.columns ? [index.columns] : []));
  const isUnique = (names: string[]) => uniques.some((unique) => unique.every((name) => names.includes(name)));
  const total = count + options.extra;
  const rows: Row[] = [];

  const byKey = new Set(table.foreignKeys.flatMap((key) => key.columns));
  const plain = columns
    .filter((column) => !byKey.has(column.name))
    .map((column) => {
      const hint = options.hints.get(`${table.sql}.${column.name}`);
      const unique = isUnique([column.name]);
      return {
        at: position.get(column.name)!,
        nullShare: column.notNull || unique ? 0 : RARELY_SET.test(column.name) ? 1 - NULL_SHARE : NULL_SHARE,
        make: makerFor(table, column, { unique, rows: count, end: options.end, hint }),
        random: seeded(seedFrom(`${table.sql}.${column.name}`, options.seed)),
      };
    });
  const keys = table.foreignKeys.map((key) => ({
    at: key.columns.map((name) => position.get(name)!),
    pick: parentPicker(table, key, isUnique(key.columns), rows, position, parents.get(key.table), options),
    random: seeded(seedFrom(`${table.sql}->${key.columns}`, options.seed)),
  }));

  const seen = uniques.map((names) => ({ at: names.map((name) => position.get(name)!), values: new Set<string>() }));
  let misses = 0;
  for (let row = 0; rows.length < total && misses < 1000; row++) {
    const values: Row = new Array(columns.length).fill(null);
    let ids: (string | undefined)[] = [];
    let fits = false;
    for (let attempt = 0; attempt < ATTEMPTS && !fits; attempt++) {
      for (const { at, make, nullShare, random } of plain) {
        values[at] = nullShare > 0 && random() < nullShare ? null : make(row, random);
      }
      for (const { at, pick, random } of keys) {
        const parent = pick(row, random);
        at.forEach((column, i) => (values[column] = parent[i] ?? null));
      }
      // Rows with a NULL in a unique column never clash.
      ids = seen.map(({ at }) => (at.some((i) => values[i] === null) ? undefined : at.map((i) => values[i]).join("\u0000")));
      fits = ids.every((id, i) => id === undefined || !seen[i]!.values.has(id));
    }
    // No free combination left, for example a yes/no column that must be unique.
    if (!fits) {
      misses++;
      continue;
    }
    ids.forEach((id, i) => id !== undefined && seen[i]!.values.add(id));
    rows.push(values);
  }
  const extra = rows.length > count ? rows.splice(count) : [];
  return { table, columns: columns.map(({ name }) => name), rows, extra };
}

function makerFor(table: Table, column: Column, context: Parameters<typeof valueMaker>[1]): ValueMaker {
  try {
    return valueMaker(column, context);
  } catch (error) {
    throw new Error(`${table.sql}: ${(error as Error).message}`);
  }
}

/** Chooses the parent row: a few parents get many children, most get few. */
function parentPicker(
  table: Table, key: ForeignKey, unique: boolean, ownRows: Row[], position: Map<string, number>,
  parent: GeneratedTable | undefined, options: GenerateOptions,
): (row: number, random: Random) => Row {
  const nullable = isNullable(table, key);
  if (key.table === table.sql) {
    const at = key.targetColumns.map((name) => position.get(name)!);
    return (_row, random) => {
      const earlier = ownRows[between(random, 0, ownRows.length - 1)];
      return earlier && !(nullable && random() < NULL_SHARE) ? at.map((i) => earlier[i]!) : [];
    };
  }
  if (!parent) return () => [];
  const at = key.targetColumns.map((name) => parent.columns.indexOf(name));
  const size = parent.rows.length;
  const keyOf = (index: number) => at.map((i) => parent.rows[index]![i]!);
  if (unique) return (row) => (row < size ? keyOf(scatter(row, size)) : []);

  const wanted = key.columns.length === 1 ? options.hints.get(`${table.sql}.${key.columns[0]}`)?.equal ?? [] : [];
  const planted = wanted.length > 0 ? parent.rows.filter((row) => wanted.includes(row[at[0]!]!)) : [];
  return (_row, random) => {
    if (planted.length > 0 && random() < PLANTED_OF_MANY) return at.map((i) => planted[between(random, 0, planted.length - 1)]![i]!);
    return keyOf(scatter(unevenIndex(random, size), size));
  };
}

/** The text format of PostgreSQL's COPY: tabs between values, \N for NULL. */
export function toCopyText(rows: Row[]): string {
  let text = "";
  for (const row of rows) {
    text += row.map((value) => (value === null ? "\\N" : value.replace(/[\\\t\n\r]/g, (c) => ESCAPES[c]!))).join("\t") + "\n";
  }
  return text;
}
const ESCAPES: Record<string, string> = { "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" };
