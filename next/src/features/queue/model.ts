// The queue's reading of its jobs: order, run groups, pace-based time left and the summary line.
import { createSignal, onCleanup } from "solid-js";
import type { StoreJob, StoreQueueState } from "studio-web/types";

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

const RANK: Record<string, number> = { running: 0, cancelling: 0, queued: 1, failed: 2 };
/** Running first, then waiting in line order, then failed newest first. */
export const byQueueOrder = (a: StoreJob, b: StoreJob) =>
  RANK[a.status] - RANK[b.status] ||
  (a.status === "failed" ? b.updatedAt - a.updatedAt : a.queuePosition - b.queuePosition);

// Every job each run has shown, so a run keeps "N of M Done" after its finished jobs leave the list.
const seen = new Map<number, Set<number>>();
// The first progress seen for each running job; the pace since then gives the time left.
const starts = new Map<number, { at: number; progress: number }>();
export type Entry = { group: number; jobs: StoreJob[]; total: number };
/** Jobs as rows: a run of several jobs becomes one group row. */
export function entries(jobs: StoreJob[]): Entry[] {
  const groups = new Map<number, StoreJob[]>();
  for (const job of [...jobs].sort(byQueueOrder)) {
    seen.set(job.groupId, (seen.get(job.groupId) ?? new Set()).add(job.id));
    groups.set(job.groupId, [...(groups.get(job.groupId) ?? []), job]);
  }
  for (const group of seen.keys()) if (!groups.has(group)) seen.delete(group);
  const ids = new Set(jobs.map((j) => j.id));
  for (const id of starts.keys()) if (!ids.has(id)) starts.delete(id);
  return [...groups].map(([group, list]) => ({ group, jobs: list, total: seen.get(group)!.size }));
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
      state?.paused && "Queue Paused",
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
