import { PGlite } from "@electric-sql/pglite";
import { EXAMPLE } from "../../src/engine/example";
import { run, type Event, type Input } from "../../src/engine/run";

/** Runs the example, with changes, on a new database. */
export async function events(change: Partial<Input>): Promise<Event[]> {
  const list: Event[] = [];
  const db = new PGlite();
  try {
    await run(db, { ...EXAMPLE, rows: 20_000, ...change }, (event) => list.push(event));
  } finally {
    await db.close();
  }
  return list;
}
export const only = <T extends Event["type"]>(list: Event[], type: T) =>
  list.filter((event): event is Extract<Event, { type: T }> => event.type === type);
