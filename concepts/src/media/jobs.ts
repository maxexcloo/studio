// A simulated generation queue that concepts share. Sample data only: one fake worker takes the
// oldest queued job, waits for its model, streams partial previews, then finishes or fails.
import { useSyncExternalStore } from "react";

import { catalogue, type MediaItem } from "./catalogue";

export type JobStatus = "done" | "failed" | "queued" | "running" | "waiting";

export type Job = {
  count: number;
  /** Explains a failure and what happens next. */
  error?: string;
  id: string;
  /** Partial previews while running; the results once done. */
  media: MediaItem[];
  /** 0 to 1 while running. */
  progress: number;
  prompt: string;
  status: JobStatus;
};

const WAIT_MS = 900;
const STEP_MS = 450;
const STEPS = 6;
/** Every fourth new job fails part-way, so failure states are always on screen. */
const FAIL_EVERY = 4;

const images = catalogue.filter((item) => item.kind === "image");
const listeners = new Set<() => void>();
let jobs: Job[] = [
  {
    count: 4,
    id: "job-2",
    media: [],
    progress: 0.5,
    prompt: "Neon tide under a lunar sky",
    status: "failed",
    error: "The worker stopped responding. Nothing was lost; retry when ready.",
  },
  {
    count: 4,
    id: "job-1",
    media: images.slice(0, 4),
    progress: 1,
    prompt: "A quiet harbour at dawn",
    status: "done",
  },
];
let created = jobs.length;
let busy = false;
const failing = new Set<string>();

function update(id: string, change: Partial<Job>) {
  jobs = jobs.map((job) => (job.id === id ? { ...job, ...change } : job));
  for (const listener of listeners) listener();
}

function pick(seed: number, count: number) {
  return Array.from(
    { length: count },
    (_, index) => images[(seed * 7 + index * 3) % images.length],
  ).filter((item): item is MediaItem => item !== undefined);
}

function run(job: Job, fails: boolean) {
  busy = true;
  update(job.id, { error: undefined, media: [], progress: 0, status: "waiting" });
  const results = pick(Number(job.id.slice(4)), job.count);
  const step = (index: number) => {
    if (fails && index === STEPS / 2) {
      update(job.id, {
        error: "The worker stopped responding. Nothing was lost; retry when ready.",
        status: "failed",
      });
      return next();
    }
    if (index > STEPS) {
      update(job.id, { media: results, progress: 1, status: "done" });
      return next();
    }
    const shown = Math.ceil((results.length * index) / STEPS);
    update(job.id, { media: results.slice(0, shown), progress: index / STEPS, status: "running" });
    window.setTimeout(() => step(index + 1), STEP_MS);
  };
  window.setTimeout(() => step(1), WAIT_MS);
}

function next() {
  busy = false;
  const queued = jobs.findLast((job) => job.status === "queued");
  if (queued) run(queued, failing.has(queued.id));
}

/** Queues a prompt; returns the job id. */
export function submitJob(prompt: string, count = 4) {
  created += 1;
  const id = `job-${created}`;
  if (created % FAIL_EVERY === 0) failing.add(id);
  jobs = [{ count, id, media: [], progress: 0, prompt, status: "queued" }, ...jobs];
  for (const listener of listeners) listener();
  if (!busy) next();
  return id;
}

/** Re-queues a failed job; a retry always succeeds. */
export function retryJob(id: string) {
  failing.delete(id);
  update(id, { error: undefined, status: "queued" });
  if (!busy) next();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** All jobs, newest first. */
export function useJobs() {
  return useSyncExternalStore(subscribe, () => jobs);
}
