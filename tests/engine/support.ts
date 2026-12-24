import { openDatabase } from "../../src/engine/database";
import { EXAMPLES } from "../../src/engine/example";
import { run, type Event, type Input } from "../../src/engine/run";

/** Runs the example, with changes, on a new database. */
export async function events(change: Partial<Input>): Promise<Event[]> {
  const list: Event[] = [];
  const input = { ...EXAMPLES[0], rows: 20_000, seed: 42, ...change };
  const db = await openDatabase(input.schema);
  try {
    await run(db, input, (event) => list.push(event));
  } finally {
    await db.close();
  }
  return list;
}
export const only = <T extends Event["type"]>(list: Event[], type: T) =>
  list.filter((event): event is Extract<Event, { type: T }> => event.type === type);
