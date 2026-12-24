import type { Column, Table } from "./catalog";
import { columnsIn, parseConditions, parseOperand, quoteName, type Condition, type Operand } from "./conditions";
import { allNodes, type PlanNode } from "./plan";
import type { Hint } from "./values";

/** A column, or a calculation on one, that an index could contain. */
export interface Part {
  /** As written in CREATE INDEX. */
  sql: string;
  column: string;
  condition?: Condition;
}

/** How the query uses one table. A table that is joined twice appears twice. */
export interface TableUse {
  table: Table;
  alias: string;
  /** Time spent reading this table, to look at the slowest one first. */
  ms: number;
  equal: Part[];
  join: Part[];
  range: Part[];
  sort: Part[];
  /** Conditions on this table alone. */
  filters: Condition[];
  /** Every column the query needs from this table. */
  needed: Set<string>;
  /** The columns it groups by. */
  group: Set<string>;
}

const RANGE = new Set(["<", "<=", ">", ">="]);
const FLIPPED: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };

export function readUses(root: PlanNode, tables: Table[]): TableUse[] {
  const nodes = allNodes(root);
  const uses = new Map<string, TableUse>();
  for (const node of nodes) {
    const table = tables.find(({ name, schema }) => name === node.table && schema === node.schema);
    if (!table || !node.alias) continue;
    uses.set(node.alias, {
      table, alias: node.alias, ms: node.ownMs ?? 0, equal: [], join: [], range: [], sort: [], filters: [], needed: new Set(), group: new Set(),
    });
  }

  const partOf = (operand: Operand, condition?: Condition): { use: TableUse; part: Part } | undefined => {
    if (operand.kind !== "column" && operand.kind !== "expression") return;
    const use = uses.get(operand.alias ?? "");
    const column = use?.table.columns.find(({ name }) => name === operand.column);
    if (!use || !column) return;
    if (operand.kind === "expression") return { use, part: { sql: `(${operand.text})`, column: column.name, condition } };
    // An index on a column does not help when the query compares a converted value.
    if (operand.cast && !(operand.cast === "text" && column.type === "varchar")) return;
    return { use, part: { sql: quoteName(column.name), column: column.name, condition } };
  };

  const add = (list: Part[], part: Part) => {
    if (!list.some(({ sql }) => sql === part.sql)) list.push(part);
  };

  for (const node of nodes) {
    for (const { text } of node.conditions) {
      for (const condition of parseConditions(text)) addCondition(condition);
    }
    const reads = node.table !== undefined && node !== root;
    const texts = [...node.conditions.map(({ text }) => text), ...(node.sortKey ?? []), ...(node.groupKey ?? []), ...(reads ? [] : node.output)];
    for (const { alias, column } of texts.flatMap(columnsIn)) {
      // PostgreSQL leaves out the prefix when there is only one table.
      const use = alias === undefined && uses.size === 1 ? [...uses.values()][0] : uses.get(alias ?? "");
      if (use?.table.columns.some(({ name }) => name === column)) use.needed.add(column);
    }
    for (const key of node.groupKey ?? []) {
      const found = partOf(parseOperand(key));
      if (found && !found.part.sql.startsWith("(")) found.use.group.add(found.part.column);
    }
    // A sort above a GROUP BY works on the groups, so an index cannot replace it.
    if (node.sortKey && !allNodes(node).some(({ type }) => type.includes("Aggregate"))) addSort(node.sortKey);
  }
  return [...uses.values()];

  function addCondition(condition: Condition): void {
    let { left, op, right } = condition;
    if (left.kind === "constant") [left, op, right] = [right, FLIPPED[op] ?? op, left];
    const found = partOf(left, { ...condition, left, op, right });
    if (!found) return;
    const { use, part } = found;

    if (right.kind === "constant" || op.startsWith("IS ")) {
      if (!use.filters.some(({ text }) => text === condition.text)) use.filters.push(part.condition!);
    }
    if (op === "IS NULL" || op === "IS TRUE" || op === "IS FALSE") add(use.equal, part);
    else if (right.kind === "constant") {
      if (op === "=" || op === "= ANY") add(use.equal, part);
      else if (RANGE.has(op)) add(use.range, part);
      // `LIKE 'abc%'` is a range too, but only with this option in most languages.
      else if (op === "~~" && /^[^%_\\]+%/.test(right.values[0] ?? "")) add(use.range, { ...part, sql: `${part.sql} text_pattern_ops` });
    } else if (op === "=") {
      const other = partOf(right, condition);
      if (!other || other.use === use) return;
      add(use.join, part);
      add(other.use.join, other.part);
    }
  }

  function addSort(keys: string[]): void {
    const parts = keys.map((key) => {
      const [, body, order] = /^(.*?)((?: DESC)?(?: NULLS (?:FIRST|LAST))?)$/.exec(key)!;
      return { found: partOf(parseOperand(body!)), order: order! };
    });
    const use = parts[0]?.found?.use;
    if (!use || use.sort.length > 0 || parts.some(({ found }) => found?.use !== use)) return;
    // An index can be read backwards, so the direction only matters when the columns differ.
    const sameOrder = parts.every(({ order }) => order === parts[0]!.order) && !parts[0]!.order.includes("NULLS");
    for (const { found, order } of parts) {
      add(use.sort, sameOrder ? found!.part : { ...found!.part, sql: found!.part.sql + order });
    }
  }
}

/** The values the query looks for, so that the generated data contains some. */
export function hintsFrom(uses: TableUse[]): Map<string, Hint> {
  const hints = new Map<string, Hint>();
  for (const { table, filters } of uses) {
    for (const { left, op, right } of filters) {
      if (left.kind !== "column" && left.kind !== "expression") continue;
      if (right.kind !== "constant") continue;
      const key = `${table.sql}.${left.column}`;
      const hint = hints.get(key) ?? { equal: [], range: [] };
      if (op === "=" || op === "= ANY") hint.equal.push(...right.values.filter((value) => fits(table, left.column, value)));
      else if (op.startsWith("~~")) hint.equal.push(...right.values.map((value) => value.replace(/[%_]/g, "")));
      else if (RANGE.has(op)) hint.range.push(...right.values);
      hints.set(key, hint);
    }
  }
  return hints;
}

/** Skips values the column cannot hold, such as 'jan' in `to_char(created_at, 'mon') = 'jan'`. */
function fits(table: Table, name: string, value: string): boolean {
  const column: Column = table.columns.find((column) => column.name === name)!;
  if (/^(int|float|numeric)/.test(column.type)) return Number.isFinite(Number(value));
  return !/^(date|time|bool|uuid|json|interval)/.test(column.type) || value.length >= 8;
}
