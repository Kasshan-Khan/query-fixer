import { PGlite } from "@electric-sql/pglite";
import { InputError, run, type Event, type Input } from "./run";

export type Message = Event | { type: "error"; part?: InputError["part"]; message: string };

const send = (message: Message) => postMessage(message);

onmessage = async ({ data }: MessageEvent<Input>) => {
  try {
    send({ type: "stage", text: "Starting PostgreSQL" });
    const db = new PGlite();
    await db.waitReady;
    await run(db, data, send);
  } catch (error) {
    send({ type: "error", part: error instanceof InputError ? error.part : undefined, message: (error as Error).message });
  }
};
