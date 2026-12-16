// The queue's reading of its jobs: order, run groups, pace-based time left and the summary line.
import { createSignal, onCleanup } from "solid-js";

import type { StoreJob, StoreQueueState } from "../../api/types.gen";

/** A clock for countdowns and time left, ticking each second while the calling row is shown. */
export function useNow() {
  const [now, setNow] = createSignal(Date.now());
  let timer = 0;
  const tick = () => {
    setNow(Date.now());
    timer = window.setTimeout(tick, 1000 - (Date.now() % 1000));
  };
  tick();
  onCleanup(() => clearTimeout(timer));
  return now;
}

const RANK: Record<string, number> = {
  running: 0,
  cancelling: 0,
  queued: 1,
  failed: 3,
};
const isDream = (job: StoreJob) => job.origin === "dream";
const rank = (job: StoreJob) =>
  RANK[job.status] + (isDream(job) && job.status === "queued" ? 1 : 0);
/** A failure older than a day stops showing in the gallery and on the queue button; the queue's list keeps it. */
export const stale = (j: StoreJob) =>
  j.status === "failed" && Date.now() - j.updatedAt > 86_400_000;

/** Running first, then waiting in line order with Dream's after your own, then failed newest first. */
const byQueueOrder = (a: StoreJob, b: StoreJob) =>
  rank(a) - rank(b) ||
  (a.status === "failed" ? b.updatedAt - a.updatedAt : a.queuePosition - b.queuePosition);

/**
 * Jobs by run, in queue order: each run where its first job falls, so a run keeps its failures
 * while it has work, and runs with only failures follow, newest first.
 */
export function runs(jobs: StoreJob[]): StoreJob[][] {
  const byRun = new Map<number, StoreJob[]>();
  for (const job of [...jobs].sort(byQueueOrder))
    byRun.set(job.groupId, [...(byRun.get(job.groupId) ?? []), job]);
  return [...byRun.values()];
}

// Every job each run has shown, so a run keeps "N of M Done" after its finished jobs leave the list.
const seen = new Map<number, Set<number>>();
// The first progress seen for each running job; the pace since then gives the time left.
const starts = new Map<number, { at: number; progress: number }>();
/** A run's jobs; `done` and `total` count every job it has shown. */
export type Entry = {
  id: string;
  group: number;
  dream: boolean;
  jobs: StoreJob[];
  done: number;
  total: number;
};
/** Jobs as rows: one per run, a run of several jobs becoming a group row. */
export function entries(jobs: StoreJob[]): Entry[] {
  const list = runs(jobs);
  for (const run of list)
    seen.set(
      run[0].groupId,
      new Set([...(seen.get(run[0].groupId) ?? []), ...run.map((j) => j.id)]),
    );
  const live = new Set(list.map((run) => run[0].groupId));
  for (const group of seen.keys()) if (!live.has(group)) seen.delete(group);
  const ids = new Set(jobs.map((j) => j.id));
  for (const id of starts.keys()) if (!ids.has(id)) starts.delete(id);
  return list.map((run) => {
    const group = run[0].groupId,
      total = seen.get(group)!.size;
    return {
      id: String(group),
      group,
      dream: isDream(run[0]),
      jobs: run,
      done: total - run.length,
      total,
    };
  });
}

/** Each waiting job's place in line, counting from 1. */
export const linePositions = (jobs: StoreJob[]) =>
  new Map(
    jobs
      .filter((j) => j.status === "queued")
      .sort(byQueueOrder)
      .map((j, i) => [j.id, i + 1]),
  );

/** A row can be dragged when it is your own, something in it waits and nothing in it runs. */
export const movable = (e: Entry) =>
  !e.dream &&
  e.jobs.some((j) => j.status === "queued") &&
  e.jobs.every((j) => j.status === "queued" || j.status === "failed");

/** New line positions once your waiting jobs take `order`; only changed jobs, ahead of later work. */
export const newPositions = (order: StoreJob[]) =>
  order
    .map((job, i) => ({ id: job.id, position: i - order.length, current: job.queuePosition }))
    .filter((j) => j.position !== j.current)
    .map(({ id, position }) => ({ id, position }));

/** The positions that move one waiting job a place earlier (-1) or later (1) in your line. */
export function shifted(jobs: StoreJob[], id: number, by: -1 | 1) {
  const line = jobs.filter((j) => j.status === "queued" && !isDream(j)).sort(byQueueOrder);
  const i = line.findIndex((j) => j.id === id);
  if (i < 0 || !line[i + by]) return [];
  [line[i], line[i + by]] = [line[i + by], line[i]];
  return newPositions(line);
}

export function timeLeft(job: StoreJob, at: number) {
  const start = starts.get(job.id);
  if (!start || job.progress < start.progress) {
    starts.set(job.id, { at, progress: job.progress });
    return;
  }
  const elapsed = (at - start.at) / 1000,
    done = job.progress - start.progress;
  if (elapsed < 2 || done <= 0) return;
  const left = Math.max(1, Math.round(((100 - job.progress) * elapsed) / done));
  return left < 60
    ? `About ${Math.ceil(left / 5) * 5} s Left`
    : `About ${Math.round(left / 60)} min Left`;
}

/** "Paused · Generating · 2 Waiting · 1 Failed". */
export function summary(state: StoreQueueState | undefined, jobs: StoreJob[]) {
  const waiting = jobs.filter((j) => j.status === "queued").length,
    failed = jobs.filter((j) => j.status === "failed").length;
  return (
    [
      state?.paused && "Paused",
      jobs.some((j) => j.status === "running") && "Generating",
      waiting && `${waiting} Waiting`,
      failed && `${failed} Failed`,
    ]
      .filter(Boolean)
      .join(" · ") || "Queue Empty"
  );
}

/** A job's short title: the prompt's first clause. */
export const jobTitle = (job: StoreJob) =>
  job.prompt?.split(/[,.]/)[0].trim() ||
  (job.kind === "video" ? "Untitled Video" : "Untitled Image");

/** Service states that mean a service is not serving. */
export const UNHEALTHY = ["failed", "offline"];
