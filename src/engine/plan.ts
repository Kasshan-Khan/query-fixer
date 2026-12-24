/** Turns EXPLAIN (FORMAT JSON) output into the tree the rest of the app uses. */

export interface PlanNode {
  id: number;
  type: string;
  schema?: string;
  table?: string;
  alias?: string;
  index?: string;
  /** Rows PostgreSQL expected and got, over all loops. */
  estimatedRows: number;
  actualRows: number;
  loops: number;
  /** Time in this step and the ones below it, over all loops. Undefined when run with TIMING OFF. */
  totalMs?: number;
  /** Time in this step alone. */
  ownMs?: number;
  /** 8 kB pages, from PostgreSQL's memory or from its files. */
  pages: number;
  ownPages: number;
  /** Rows thrown away by the filter, over all loops. */
  removedRows?: number;
  conditions: { label: string; text: string }[];
  sortKey?: string[];
  groupKey?: string[];
  /** The columns this step passes on. Steps that read a table often list all of its columns. */
  output: string[];
  /** A LIMIT above took what it needed, so fewer rows than expected is not a wrong estimate. */
  stoppedEarly: boolean;
  children: PlanNode[];
}

export interface Plan {
  root: PlanNode;
  executionMs: number;
  pages: number;
}

type Json = Record<string, unknown>;

export const CONDITIONS = ["Index Cond", "Recheck Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter"];

/** Steps that need all their input before they return a row. */
const READS_EVERYTHING = /^(Sort|Hash|Hash Aggregate|Aggregate|Materialize)$/;

export function readPlan(json: unknown): Plan {
  const top = (Array.isArray(json) ? json[0] : json) as Json | undefined;
  if (!top?.Plan) throw new Error("This is not the output of EXPLAIN (FORMAT JSON).");
  let id = 0;

  const read = (node: Json, stoppedEarly: boolean): PlanNode => {
    const number = (key: string) => Number(node[key] ?? 0);
    const text = (key: string) => node[key] as string | undefined;
    const own = id++;
    const type = typeName(node);
    const below = type === "Limit" || (stoppedEarly && !READS_EVERYTHING.test(type));
    const children = ((node.Plans as Json[] | undefined) ?? []).map((child) => read(child, below));
    // PostgreSQL reports rows and time per loop, but pages as a total.
    const loops = number("Actual Loops");
    const totalMs = node["Actual Total Time"] === undefined ? undefined : number("Actual Total Time") * loops;
    const pages = number("Shared Hit Blocks") + number("Shared Read Blocks");
    const sum = (pick: (child: PlanNode) => number) => children.reduce((total, child) => total + pick(child), 0);
    const removed = node["Rows Removed by Filter"] ?? node["Rows Removed by Join Filter"];
    return {
      id: own,
      type,
      schema: text("Schema"),
      table: text("Relation Name"),
      alias: text("Alias"),
      index: text("Index Name"),
      estimatedRows: number("Plan Rows") * Math.max(loops, 1),
      actualRows: Math.round(number("Actual Rows") * loops),
      loops,
      totalMs,
      // Rounding can make the children add up to slightly more than their parent.
      ownMs: totalMs === undefined ? undefined : Math.max(0, totalMs - sum((child) => child.totalMs ?? 0)),
      pages,
      ownPages: Math.max(0, pages - sum((child) => child.pages)),
      removedRows: removed === undefined ? undefined : Math.round(Number(removed) * loops),
      conditions: CONDITIONS.filter((label) => node[label] !== undefined).map((label) => ({ label, text: text(label)! })),
      sortKey: node["Sort Key"] as string[] | undefined,
      groupKey: node["Group Key"] as string[] | undefined,
      output: (node.Output as string[] | undefined) ?? [],
      stoppedEarly,
      children,
    };
  };

  const root = read(top.Plan as Json, false);
  return { root, executionMs: Number(top["Execution Time"] ?? 0), pages: root.pages };
}

function typeName(node: Json): string {
  const type = String(node["Node Type"]);
  const join = node["Join Type"] as string | undefined;
  if (type === "Aggregate" && node.Strategy === "Hashed") return "Hash Aggregate";
  if (type === "Aggregate" && node.Strategy === "Sorted") return "Group Aggregate";
  if (!join || join === "Inner") return type;
  return type === "Nested Loop" ? `Nested Loop ${join} Join` : type.replace(/ Join$/, ` ${join} Join`);
}

export function allNodes(node: PlanNode): PlanNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

export function indexesUsed(node: PlanNode): string[] {
  return [...new Set(allNodes(node).flatMap((step) => step.index ?? []))];
}

/** How many times too low or too high the estimate was, if it was wrong enough to mislead the planner. */
export function estimateError({ estimatedRows, actualRows, stoppedEarly, loops }: PlanNode): number | undefined {
  if (loops === 0 || (stoppedEarly && actualRows < estimatedRows)) return undefined;
  const [low, high] = [Math.min(estimatedRows, actualRows), Math.max(estimatedRows, actualRows)];
  const times = high / Math.max(low, 1);
  return times >= 10 ? times : undefined;
}
