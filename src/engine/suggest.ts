import type { Table } from "./catalog";
import type { Part, TableUse } from "./uses";

export interface Suggestion {
  /** The index's name, which also identifies the suggestion. */
  name: string;
  table: string;
  columns: string[];
  sql: string;
  reasons: { column: string; why: string }[];
  /** On a calculation, so PostgreSQL has to collect statistics for it. */
  expression: boolean;
}

const MAX_SUGGESTIONS = 6;

/**
 * An index is sorted by its first column, then its second, and so on. Columns compared with `=` go
 * first, because every match is then in one place. A range or sort column goes last: once a range has
 * been read, the columns after it are no longer in order.
 */
export function suggestIndexes(uses: TableUse[]): Suggestion[] {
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
  }
  return suggestions.slice(0, MAX_SUGGESTIONS);

  function add(use: TableUse, parts: Part[]): void {
    const columns = parts.map(({ sql }) => sql);
    if (columns.length === 0 || exists(use.table, columns)) return;
    const list = columns.join(", ");
    if (suggestions.some((other) => other.table === use.table.sql && other.columns.join(", ") === list)) return;
    const name = indexName(use.table, parts);
    suggestions.push({
      name,
      table: use.table.sql,
      columns,
      sql: `CREATE INDEX ${name} ON ${use.table.sql} (${list});`,
      reasons: parts.map((part) => ({ column: part.sql, why: whyOf(use, part) })),
      expression: columns.some((column) => column.startsWith("(")),
    });
  }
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

function whyOf(use: TableUse, { sql }: Part): string {
  const has = (list: Part[]) => list.some((part) => part.sql === sql);
  if (has(use.join)) return "joins to another table";
  if (has(use.equal)) return "compared with a fixed value";
  if (has(use.range) && has(use.sort)) return "range, and the sort order";
  return has(use.range) ? "range" : "sort order";
}

/** The same style PostgreSQL uses: orders_status_created_at_idx. */
function indexName(table: Table, parts: Part[]): string {
  const base = [table.name, ...parts.map(({ column }) => column)].join("_").toLowerCase().replace(/[^a-z0-9_]/g, "_");
  let name = `${base.slice(0, 55)}_idx`;
  for (let i = 1; table.indexes.some((index) => index.name === name); i++) name = `${base.slice(0, 55)}_idx${i}`;
  return /^[a-z_]/.test(name) ? name : `i${name}`;
}
