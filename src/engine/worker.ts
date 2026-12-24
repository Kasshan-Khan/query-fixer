import { openDatabase } from "./database";
import { InputError, run, type Event, type Input } from "./run";

export type Message =
  | Event
  | { type: "loading" }
  | { type: "error"; part?: InputError["part"]; message: string };

const send = (message: Message) => postMessage(message);

onmessage = async ({ data }: MessageEvent<Input>) => {
  try {
    send({ type: "loading" });
    await run(await openDatabase(data.schema), data, send);
  } catch (error) {
    send({ type: "error", part: error instanceof InputError ? error.part : undefined, message: (error as Error).message });
  }
};
