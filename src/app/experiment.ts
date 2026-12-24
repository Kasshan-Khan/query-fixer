import { useEffect, useReducer, useRef } from "react";
import type { Plan } from "../engine/plan";
import type { Input, Outcome, TableSummary } from "../engine/run";
import type { Message } from "../engine/worker";

export interface Experiment {
  status: "idle" | "running" | "done" | "failed" | "stopped";
  stage: string;
  problem?: { part?: "schema" | "query" | "data"; message: string };
  tables?: TableSummary[];
  clockStepMs: number;
  plan?: Plan;
  resultRows: number;
  outcomes?: Outcome[];
  /** Position of the first variation of the best index. */
  variationsFrom?: number;
}

type Action = Message | { type: "start" } | { type: "stop" };

export const IDLE: Experiment = { status: "idle", stage: "", clockStepMs: 0, resultRows: 0 };

export function reduce(state: Experiment, action: Action): Experiment {
  const update = (name: string, change: Partial<Outcome>) => ({
    ...state,
    outcomes: state.outcomes?.map((outcome) => (outcome.suggestion.name === name ? { ...outcome, ...change } : outcome)),
  });
  switch (action.type) {
    case "start": return { ...IDLE, status: "running", stage: "Starting" };
    case "stop": return { ...state, status: "stopped" };
    case "loading": return { ...state, stage: "Loading PostgreSQL (the first time takes longer)" };
    case "stage": return { ...state, stage: action.text };
    case "data": return { ...state, tables: action.tables, clockStepMs: action.clockStepMs };
    case "plan": return { ...state, plan: action.plan, resultRows: action.resultRows };
    case "suggestions": return {
      ...state,
      outcomes: [...(state.outcomes ?? []), ...action.suggestions.map((suggestion) => ({ suggestion }))],
      variationsFrom: state.outcomes?.length,
    };
    case "trial": return update(action.name, { trial: action.trial });
    case "refused": return update(action.name, { refused: action.message });
    case "inserts": return update(action.name, { inserts: action.cost });
    case "done": return { ...state, status: "done" };
    case "error": return { ...state, status: "failed", problem: { part: action.part, message: action.message } };
  }
}

/** No step should take this long, so the query is probably stuck. */
const SILENCE_MS = 60_000;
/** The first visit downloads PostgreSQL, which takes a while on a slow connection. */
const DOWNLOAD_MS = 600_000;

export function useExperiment() {
  const [state, dispatch] = useReducer(reduce, IDLE);
  const worker = useRef<Worker>(undefined);
  const timer = useRef<number>(undefined);

  // Ending the worker ends the database with it, even in the middle of a query.
  const end = () => {
    clearTimeout(timer.current);
    worker.current?.terminate();
    worker.current = undefined;
  };
  useEffect(() => end, []);

  const watch = (limit: number, message: string) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      end();
      dispatch({ type: "error", message });
    }, limit);
  };

  return {
    state,
    start(input: Input) {
      end();
      dispatch({ type: "start" });
      worker.current = new Worker(new URL("../engine/worker.ts", import.meta.url), { type: "module" });
      worker.current.onmessage = ({ data }: MessageEvent<Message>) => {
        dispatch(data);
        if (data.type === "done" || data.type === "error") end();
        else if (data.type !== "loading") watch(SILENCE_MS, `Stopped after ${SILENCE_MS / 1000} seconds without an answer. Try fewer rows.`);
      };
      worker.current.onerror = (event) => {
        end();
        dispatch({ type: "error", message: event.message || "The database could not be loaded." });
      };
      watch(DOWNLOAD_MS, "PostgreSQL could not be downloaded. Check your connection and try again.");
      worker.current.postMessage(input);
    },
    stop() {
      end();
      dispatch({ type: "stop" });
    },
  };
}
