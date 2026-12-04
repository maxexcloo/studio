// A simulated generation queue that concepts share. Sample data only: up to three runs work at
// once; each waits for its model, streams partial previews, then finishes or fails on its own.
import { useSyncExternalStore } from "react";

import { catalogue, type MediaItem } from "./catalogue";

export type Aspect = "landscape" | "portrait" | "square" | "wide";
export type JobAction = "animate" | "create" | "edit" | "extend" | "remix" | "vary";
export type JobStatus = "done" | "failed" | "queued" | "running" | "waiting";
export type JobSettings = { aspect: Aspect; count: number; kind: MediaItem["kind"]; model: string };

export type JobRequest = Partial<JobSettings> & {
  action?: JobAction;
  /** Preview quality: jumps the line, runs faster and never fails. */
  draft?: boolean;
  /** Results lean towards this item's colours; defaults to the first reference. */
  near?: MediaItem;
  /** What the job iterates on, such as a result's key. */
  parent?: string;
  refs?: MediaItem[];
};

export type Job = JobSettings & {
  action: JobAction;
  /** Submission time, for ordering jobs among other timelines. */
  created: number;
  draft: boolean;
  /** Explains a failure and what happens next. */
  error?: string;
  id: string;
  /** Partial previews while running; the results once done. */
  media: MediaItem[];
  near?: MediaItem;
  parent?: string;
  /** 0 to 1 while running. */
  progress: number;
  prompt: string;
  refs: MediaItem[];
  status: JobStatus;
};

type Queue = {
  jobs: Job[];
  /** Queued job ids in the order they start. */
  line: string[];
  /** Nothing new starts while paused; running jobs finish. */
  paused: boolean;
};

export const ASPECT_RATIOS: Record<Aspect, number> = {
  landscape: 3 / 2,
  portrait: 2 / 3,
  square: 1,
  wide: 16 / 9,
};
export const JOB_DEFAULTS: JobSettings = {
  aspect: "portrait",
  count: 4,
  kind: "image",
  model: "Flux Dev",
};

const WAIT_MS = 900;
const STEP_MS = 450;
const DRAFT_STEP_MS = 180;
const STEPS = 6;
/** Runs that work at once, as on a hosted service; the rest wait in line. */
const WORKERS = 3;
/** Every fourth new job fails part-way, so failure states are always on screen. */
const FAIL_EVERY = 4;
const ERROR = "The worker stopped responding. Nothing was lost; retry when ready.";

const listeners = new Set<() => void>();
const results = new Map<string, MediaItem[]>();
const failing = new Set<string>();
let queue: Queue = { jobs: [], line: [], paused: false };
let serial = 0;
/** Timers of the runs in progress, by job id. */
const active = new Map<string, number>();

function set(change: Partial<Queue>) {
  queue = { ...queue, ...change };
  for (const listener of listeners) listener();
}

const update = (id: string, change: Partial<Job>) =>
  set({ jobs: queue.jobs.map((job) => (job.id === id ? { ...job, ...change } : job)) });

const hash = (text: string) =>
  [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);

const fits = (aspect: Aspect, item: MediaItem) =>
  Math.abs(item.width / item.height - ASPECT_RATIOS[aspect]) < 0.01;

/** Results of the job's kind and aspect, near its source's colours if it has one. */
function pick({ aspect, count, id, kind, near, prompt }: Job) {
  const ofKind = catalogue.filter((item) => item.kind === kind);
  const sized = ofKind.filter((item) => fits(aspect, item));
  let pool = kind === "image" && sized.length > 0 ? sized : ofKind;
  if (near) {
    const distance = (item: MediaItem) => {
      const delta = Math.abs(item.hues[0] - near.hues[0]) % 360;
      return Math.min(delta, 360 - delta);
    };
    pool = pool.filter((item) => item.id !== near.id).toSorted((a, b) => distance(a) - distance(b));
    pool = pool.slice(0, Math.max(count + 2, 6));
  }
  const start = hash(`${prompt}-${id}`);
  return Array.from({ length: count }, (_, index) => pool[(start + index) % pool.length]!);
}

function create(prompt: string, { draft = false, refs = [], ...request }: JobRequest): Job {
  serial += 1;
  return {
    ...JOB_DEFAULTS,
    action: "create",
    near: refs[0],
    ...request,
    created: Date.now(),
    draft,
    id: `job-${serial}`,
    media: [],
    progress: 0,
    prompt,
    refs,
    status: "queued",
  };
}

/** Starts queued runs until every worker is busy. */
function start() {
  while (!queue.paused && active.size < WORKERS && queue.line.length > 0) run();
}

function run() {
  const id = queue.line[0];
  const job = queue.jobs.find((candidate) => candidate.id === id);
  if (!id || !job) return;
  const media = results.get(id) ?? [];
  const fails = failing.has(id);
  set({ line: queue.line.slice(1) });
  update(id, { error: undefined, media: [], progress: 0, status: "waiting" });
  const finish = (change: Partial<Job>) => {
    update(id, change);
    active.delete(id);
    start();
  };
  const step = (index: number) => {
    if (fails && index === STEPS / 2) return finish({ error: ERROR, status: "failed" });
    if (index > STEPS) return finish({ media, progress: 1, status: "done" });
    const shown = Math.ceil((media.length * index) / STEPS);
    update(id, { media: media.slice(0, shown), progress: index / STEPS, status: "running" });
    active.set(
      id,
      window.setTimeout(() => step(index + 1), job.draft ? DRAFT_STEP_MS : STEP_MS),
    );
  };
  active.set(
    id,
    window.setTimeout(() => step(1), job.draft ? 0 : WAIT_MS),
  );
}

/** Queues a prompt; returns the job id. */
export function submitJob(prompt: string, request: JobRequest = {}) {
  const job = create(prompt, request);
  results.set(job.id, pick(job));
  if (!job.draft && serial % FAIL_EVERY === 0) failing.add(job.id);
  set({
    jobs: [job, ...queue.jobs],
    line: job.draft ? [job.id, ...queue.line] : [...queue.line, job.id],
  });
  start();
  return job.id;
}

/** Re-queues a failed job; a retry always succeeds. */
export function retryJob(id: string) {
  failing.delete(id);
  update(id, { error: undefined, status: "queued" });
  set({ line: [...queue.line, id] });
  start();
}

/** Removes a job, stopping it if it is running. */
export function cancelJob(id: string) {
  window.clearTimeout(active.get(id));
  active.delete(id);
  results.delete(id);
  failing.delete(id);
  set({
    jobs: queue.jobs.filter((job) => job.id !== id),
    line: queue.line.filter((queued) => queued !== id),
  });
  start();
}

/** Keeps a draft as ordinary work. */
export const keepDraft = (id: string) => update(id, { draft: false });

export const moveJobToFront = (id: string) =>
  set({ line: [id, ...queue.line.filter((queued) => queued !== id)] });

export function pauseJobs(paused: boolean) {
  set({ paused });
  start();
}

/** Adds an existing item, such as one from Gallery, as a finished job to iterate on. */
export function adoptJob(item: MediaItem) {
  const aspect = (Object.keys(ASPECT_RATIOS) as Aspect[]).find((key) => fits(key, item));
  const job = create(item.title, { aspect: aspect ?? "square", count: 1, kind: item.kind });
  set({ jobs: [{ ...job, media: [item], progress: 1, status: "done" }, ...queue.jobs] });
  return job.id;
}

// History, newest first, so the queue opens with finished and failed work in it.
function seed(prompt: string, aspect: Aspect, status: "done" | "failed"): Job {
  const job = create(prompt, { aspect });
  const media = pick(job);
  results.set(job.id, media);
  return status === "done"
    ? { ...job, media, progress: 1, status }
    : { ...job, error: ERROR, progress: 0.5, status };
}
queue.jobs = [
  seed("Neon tide under a lunar sky", "portrait", "failed"),
  seed("Amber harbour at dawn, film grain", "portrait", "done"),
  seed("Lunar garden under a violet sky, long exposure", "landscape", "done"),
];

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The queue now, for event handlers. */
export const readQueue = () => queue;

/** All jobs, newest first. */
export const useJobs = () => useSyncExternalStore(subscribe, () => queue.jobs);

/** All jobs with the line of queued ids and whether the queue is paused. */
export const useQueue = () => useSyncExternalStore(subscribe, readQueue);
