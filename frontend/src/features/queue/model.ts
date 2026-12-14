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

/** The queue's sections, in order. */
export const SECTIONS = { running: "Running", pending: "Pending", failed: "Failed" } as const;
export type Section = keyof typeof SECTIONS;
const sectionOf = (job: StoreJob): Section =>
  job.status === "queued" ? "pending" : job.status === "failed" ? "failed" : "running";

// A job openQueue asked to show, whose section the list opens.
export const [focused, setFocused] = createSignal<number>();

// Every job each run has shown, so a run keeps "N of M Done" after its finished jobs leave the list.
const seen = new Map<number, Set<number>>();
// The first progress seen for each running job; the pace since then gives the time left.
const starts = new Map<number, { at: number; progress: number }>();
/** A run's jobs within one section; `done` and `total` count the whole run. */
export type Entry = {
  id: string;
  section: Section;
  group: number;
  dream: boolean;
  jobs: StoreJob[];
  done: number;
  total: number;
};
/** Jobs as rows: a run of several jobs becomes one group row in each section it reaches. */
export function entries(jobs: StoreJob[]): Entry[] {
  const rows = new Map<string, StoreJob[]>(),
    live = new Map<number, number>();
  for (const job of [...jobs].sort(byQueueOrder)) {
    seen.set(job.groupId, (seen.get(job.groupId) ?? new Set()).add(job.id));
    live.set(job.groupId, (live.get(job.groupId) ?? 0) + 1);
    const id = `${sectionOf(job)}:${job.groupId}`;
    rows.set(id, [...(rows.get(id) ?? []), job]);
  }
  for (const group of seen.keys()) if (!live.has(group)) seen.delete(group);
  const ids = new Set(jobs.map((j) => j.id));
  for (const id of starts.keys()) if (!ids.has(id)) starts.delete(id);
  return [...rows].map(([id, list]) => {
    const group = list[0].groupId,
      total = seen.get(group)!.size;
    return {
      id,
      section: sectionOf(list[0]),
      group,
      dream: isDream(list[0]),
      jobs: list,
      done: total - live.get(group)!,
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

/** A row can be dragged when it is your own and every job in it waits. */
export const movable = (e: Entry) => !e.dream && e.jobs.every((j) => j.status === "queued");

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

/** "Queue Paused · Generating · 2 Pending · 1 Failed". */
export function summary(state: StoreQueueState | undefined, jobs: StoreJob[]) {
  const pending = jobs.filter((j) => j.status === "queued").length,
    failed = jobs.filter((j) => j.status === "failed").length;
  return (
    [
      state?.paused && "Paused",
      jobs.some((j) => j.status === "running") && "Generating",
      pending && `${pending} Pending`,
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
