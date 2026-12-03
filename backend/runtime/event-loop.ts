import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";

import { logWarning } from "./crash-log.ts";

/**
 * Logs one line when the event loop stalls, naming the work active meanwhile: requests, MCP tools
 * and background ticks that ran during the stall or are still running. Synchronous work finishes
 * within the stall it causes, so work that ended since the previous check counts too.
 */
type Label = string | (() => string);
type Active = { label: Label; at: number; end: number };
const active = new Set<Active>();
let windowStart = performance.now();

/** Marks work as active until the returned function is called; `label` may be a function. */
export function track(label: Label) {
  const entry = { label, at: performance.now(), end: 0 };
  active.add(entry);
  return () => {
    entry.end = performance.now();
  };
}

/** Tracks a promise-returning call for as long as it runs. */
export function tracked<T>(label: Label, run: () => T) {
  const done = track(label);
  try {
    return Promise.resolve(run()).finally(done);
  } catch (error) {
    done();
    throw error;
  }
}

/** A request's method and path with ids and file names left out, so logs name only the route. */
export const routeLabel = (method: string, url: string) =>
  `${method} ${url
    .split("?")[0]
    .split("/")
    .slice(0, 5)
    .map((part) => (/[\d.]/.test(part) ? ":id" : part))
    .join("/")}`;

const name = (entry: Active) => (typeof entry.label === "function" ? entry.label() : entry.label);

export function watchEventLoop({ intervalMs = 100, thresholdMs = 200 } = {}) {
  setInterval(() => {
    const now = performance.now();
    const stall = now - windowStart - intervalMs;
    if (stall > thresholdMs) {
      // Work of one kind is counted on one line, from its earliest start, so a burst of it (a
      // gallery's thumbnails) can't push the work that stalled off the list.
      const kinds = new Map<string, { key: string; at: number; count: number }>();
      for (const entry of active) {
        const key = `${name(entry)} (${entry.end ? "ended" : "running"}`;
        const kind = kinds.get(key);
        if (!kind) kinds.set(key, { key, at: entry.at, count: 1 });
        else {
          kind.count += 1;
          kind.at = Math.min(kind.at, entry.at);
        }
      }
      const work = [...kinds.values()]
        .sort((a, b) => b.at - a.at)
        .slice(0, 12)
        .map(
          ({ key, at, count }) =>
            `${key}${count > 1 ? `, ${count} of them` : ""}, started ${Math.round(now - at)} ms ago)`,
        );
      logWarning("Event loop stalled", { ms: Math.round(stall), work });
    }
    for (const entry of active) if (entry.end) active.delete(entry);
    windowStart = now;
  }, intervalMs).unref();
}

const steps = new AsyncLocalStorage<Record<string, number>>();

/** Runs `run`, collecting the time each `step` within it takes into `record` (ms by label). */
export const timeSteps = <T>(record: Record<string, number>, run: () => T) =>
  steps.run(record, run);

/** Adds the time `run` takes to the enclosing timeSteps record under `label`. */
export async function step<T>(label: string, run: () => T | Promise<T>): Promise<T> {
  const record = steps.getStore();
  if (!record) return run();
  const started = performance.now();
  try {
    return await run();
  } finally {
    record[label] = (record[label] || 0) + Math.round(performance.now() - started);
  }
}
