import { columnsIn, quoteName, readable, withoutAlias } from "./conditions";
import type { Table } from "./catalog";
import type { Part, TableUse } from "./uses";

export interface Suggestion {
  /** The index's name, which also identifies the suggestion. */
  name: string;
  table: string;
  /** Which use of the table it is for, when a table appears twice. */
  alias: string;
  columns: string[];
  /** The condition of a partial index, which leaves out all other rows. */
  where?: string;
  sql: string;
  reasons: { column: string; why: string }[];
  /** On a calculation, so PostgreSQL has to collect statistics for it. */
  expression: boolean;
}

const MAX_SUGGESTIONS = 6;
const MAX_INCLUDED = 4;
const MAX_NEEDED = 4;

/**
 * An index is sorted by its first column, then its second, and so on. Columns compared with `=` go
 * first, because every match is then in one place. A range or sort column goes last: once a range has
 * been read, the columns after it are no longer in order.
 */
export function suggestIndexes(uses: TableUse[], tables: Table[]): Suggestion[] {
  const suggestions: Suggestion[] = [];
  for (const use of [...uses].sort((a, b) => b.ms - a.ms)) {
    const range = use.range.slice(0, 1);
    const last = use.sort.length > 0 ? use.sort : range;
    const options = [
      use.sort.length > 0 ? [...use.equal, ...use.sort] : [],
      [...use.equal, ...range],
      ...use.join.map((join) => [join, ...use.equal, ...last]),
      // Smaller ones, in case the extra columns are not worth their space.
      use.equal,
      ...use.join.map((join) => [join]),
    ];
    for (const parts of options) add(use, distinct(parts));
    // Every row is needed, but an index with only the needed columns can be smaller than the table.
    if (options.every((parts) => parts.length === 0)) add(use, neededParts(use));
  }
  return suggestions.slice(0, MAX_SUGGESTIONS);

  function add(use: TableUse, parts: Part[]): void {
    const columns = parts.map(({ sql }) => sql);
    if (columns.length === 0 || exists(use.table, columns)) return;
    const list = columns.join(", ");
    if (suggestions.some((other) => other.table === use.table.sql && other.columns.join(", ") === list)) return;
    const name = indexName([use.table.name, ...parts.map(({ column }) => column)], tables, suggestions);
    suggestions.push({
      name,
      table: use.table.sql,
      alias: use.alias,
      columns,
      sql: `CREATE INDEX ${name} ON ${use.table.sql} (${list});`,
      reasons: parts.map((part) => ({ column: part.sql, why: whyOf(use, part) })),
      expression: columns.some((column) => column.startsWith("(")),
    });
  }
}

/**
 * Two versions of the index that worked best: a smaller one that leaves out rows this query never
 * needs, and a larger one that holds every column it needs, so the table is not read at all.
 * `fewValues` lists the columns with only a handful of different values.
 */
export function variationsOf(
  winner: Suggestion, use: TableUse, fewValues: string[], tables: Table[], others: Suggestion[],
): Suggestion[] {
  const { table, columns, reasons } = winner;
  const result: Suggestion[] = [];
  const add = (suffix: string[], change: Pick<Suggestion, "columns" | "where" | "reasons">, extra: string) => {
    const name = indexName([use.table.name, ...suffix], tables, [...others, ...result]);
    result.push({ ...winner, ...change, name, sql: `CREATE INDEX ${name} ON ${table} (${change.columns.join(", ")}) ${extra};` });
  };

  // Not for `customer_id = 42`: nobody wants an index for a single customer.
  const fixed = use.equal.filter(({ sql, column, condition }) =>
    columns.includes(sql) && !sql.startsWith("(") && condition !== undefined &&
    (condition.op.startsWith("IS ") ||
      (condition.op === "=" && fewValues.includes(column) && condition.right.kind === "constant" && condition.right.values.length === 1)));
  const rest = columns.filter((column) => !fixed.some(({ sql }) => sql === column));
  if (fixed.length > 0 && rest.length > 0) {
    const where = fixed.map(({ condition }) => readable(withoutAlias(condition!.text))).join(" AND ");
    add([...rest.map(nameOf), "where", ...fixed.map(({ column }) => column)], {
      columns: rest,
      where,
      reasons: [
        ...reasons.filter(({ column }) => rest.includes(column)),
        { column: `WHERE ${where}`, why: "leaves out rows this query never needs" },
      ],
    }, `WHERE ${where}`);
  }

  const included = [...use.needed].filter((name) => !columns.some((column) => nameOf(column) === name));
  if (!winner.expression && included.length > 0 && included.length <= MAX_INCLUDED) {
    const list = use.table.columns.filter(({ name }) => included.includes(name)).map(({ name }) => quoteName(name)).join(", ");
    add([...columns.map(nameOf), "covering"], {
      columns,
      where: undefined,
      reasons: [...reasons, { column: `INCLUDE (${list})`, why: "holds every column the query needs, so the table can be skipped" }],
    }, `INCLUDE (${list})`);
  }
  return result;
}

/** The column's name, without quotes, a calculation around it or a direction. */
const nameOf = (column: string) => columnsIn(column)[0]!.column;

/** The columns the query groups by, then the others it needs. */
function neededParts({ needed, group, table }: TableUse): Part[] {
  if (needed.size > MAX_NEEDED || needed.size === table.columns.length) return [];
  return [...new Set([...group, ...needed])].map((column) => ({ sql: quoteName(column), column }));
}

/** Keeps the first of each column: `created_at` can be both a range and the sort order. */
function distinct(parts: Part[]): Part[] {
  return parts.filter((part, i) => parts.findIndex(({ column }) => column === part.column) === i);
}

function exists(table: Table, columns: string[]): boolean {
  const startsWith = (list: string[], start: string[]) => start.every((name, i) => list[i] === name);
  return table.indexes.some((index) =>
    index.columns !== undefined &&
    // Either the same columns are indexed already, or a unique index finds the single row anyway.
    (startsWith(index.columns, columns) || (index.unique && startsWith(columns, index.columns))));
}

function whyOf(use: TableUse, { sql, column }: Part): string {
  const has = (list: Part[]) => list.some((part) => part.sql === sql);
  if (has(use.join)) return "joins to another table";
  if (has(use.equal)) return "compared with a fixed value";
  if (has(use.range) && has(use.sort)) return "range, and the sort order";
  if (has(use.range)) return "range";
  if (has(use.sort)) return "sort order";
  return use.group.has(column) ? "groups the rows" : "needed by the query, so the table can be skipped";
}

/** The same style PostgreSQL uses: orders_status_created_at_idx. Never one that is taken. */
function indexName(words: string[], tables: Table[], suggestions: Suggestion[]): string {
  const base = words.join("_").toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^(?![a-z_])/, "i").slice(0, 55);
  const taken = new Set([
    ...tables.flatMap(({ name, indexes }) => [name, ...indexes.map((index) => index.name)]),
    ...suggestions.map(({ name }) => name),
  ]);
  let name = `${base}_idx`;
  for (let i = 1; taken.has(name); i++) name = `${base}_idx${i}`;
  return name;
}
