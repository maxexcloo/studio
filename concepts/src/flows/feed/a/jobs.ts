// A synthetic job stream shared by the feed concepts: queued → running (partial previews) →
// done or failed, timed with one-shot timers. Stands in for Radiance's SSE job events.
import { useSyncExternalStore } from "react";

import { catalogue, type MediaItem } from "@/media/catalogue";

export type Aspect = "landscape" | "portrait" | "square" | "wide";
export type Settings = { aspect: Aspect; count: number; kind: "image" | "video"; model: string };
export type Action = "animate" | "create" | "edit" | "extend" | "remix" | "vary";
export type Job = {
  error?: string;
  id: string;
  item: MediaItem;
  liked?: boolean;
  progress: number;
  retried?: boolean;
  runId: string;
  status: "done" | "failed" | "running" | "waiting";
  upscale?: boolean;
};
export type Run = {
  action: Action;
  draft?: boolean;
  id: string;
  jobs: string[];
  /** The job this run iterates on. */
  parent?: string;
  prompt: string;
  refs: MediaItem[];
  settings: Settings;
  type: "run";
};
export type Message = { id: string; role: "model" | "user"; text: string; type: "message" };
export type Entry = Message | Run;
type Snapshot = { entries: Entry[]; jobs: Record<string, Job>; paused: boolean; queue: string[] };

const CONCURRENCY = 2;
const TICK = 240;
const ASPECTS: Record<Aspect, (ratio: number) => boolean> = {
  landscape: (ratio) => Math.abs(ratio - 3 / 2) < 0.01,
  portrait: (ratio) => Math.abs(ratio - 2 / 3) < 0.01,
  square: (ratio) => ratio === 1,
  wide: (ratio) => Math.abs(ratio - 16 / 9) < 0.01,
};
export const DEFAULTS: Settings = {
  aspect: "portrait",
  count: 4,
  kind: "image",
  model: "Flux Dev",
};

let serial = 0;
const nextId = (prefix: string) => `${prefix}-${++serial}`;
const hash = (text: string) =>
  [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);

/** Distinct results for a run: matching kind and aspect, near the source's colours if any. */
function pick(settings: Settings, seed: string, count: number, near?: MediaItem) {
  const kind = catalogue.filter((item) => item.kind === settings.kind);
  const sized = kind.filter((item) => ASPECTS[settings.aspect](item.width / item.height));
  let pool = settings.kind === "image" && sized.length > 0 ? sized : kind;
  if (near) {
    const distance = (item: MediaItem) => {
      const delta = Math.abs(item.hues[0] - near.hues[0]) % 360;
      return Math.min(delta, 360 - delta);
    };
    pool = pool.filter((item) => item.id !== near.id).toSorted((a, b) => distance(a) - distance(b));
    pool = pool.slice(0, Math.max(count + 2, 6));
  }
  const start = hash(seed);
  return Array.from({ length: count }, (_, index) => pool[(start + index) % pool.length]!);
}

let state: Snapshot = { entries: [], jobs: {}, paused: false, queue: [] };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function set(next: Partial<Snapshot>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
  schedule();
}
const patch = (id: string, change: Partial<Job>) =>
  set({ jobs: { ...state.jobs, [id]: { ...state.jobs[id]!, ...change } } });

function schedule() {
  if (state.paused || timer) return;
  const running = Object.values(state.jobs).filter((job) => job.status === "running");
  const free = CONCURRENCY - running.length;
  if (free > 0 && state.queue.length > 0) {
    const start = state.queue.slice(0, free);
    const jobs = { ...state.jobs };
    for (const id of start) jobs[id] = { ...jobs[id]!, status: "running" };
    state = { ...state, jobs, queue: state.queue.slice(free) };
    listeners.forEach((listener) => listener());
  }
  if (Object.values(state.jobs).some((job) => job.status === "running")) {
    timer = setTimeout(tick, TICK);
  }
}

function tick() {
  timer = undefined;
  if (state.paused) return;
  const jobs = { ...state.jobs };
  for (const job of Object.values(jobs)) {
    if (job.status !== "running") continue;
    const draft = runOf(job)?.draft;
    const rate = (job.item.kind === "video" ? 0.035 : 0.08) * (draft ? 2.4 : 1);
    const progress = Math.min(
      1,
      job.progress + rate * (0.6 + (hash(job.id + job.progress) % 80) / 100),
    );
    const fails = !job.retried && !draft && hash(job.id) % 11 === 0 && progress > 0.55;
    jobs[job.id] = fails
      ? {
          ...job,
          error: "Radiance ran out of memory at this size. Retry, or pick a smaller size.",
          status: "failed",
        }
      : { ...job, progress, status: progress >= 1 ? "done" : "running" };
  }
  set({ jobs });
}

const runOf = (job: Job) =>
  state.entries.find((entry): entry is Run => entry.type === "run" && entry.id === job.runId);

type Request = {
  action?: Action;
  draft?: boolean;
  parent?: string;
  prompt: string;
  refs?: MediaItem[];
  settings: Settings;
};

/** Queues a run and returns its id. Drafts jump the queue and run faster, at preview quality. */
export function generate({
  action = "create",
  draft,
  parent,
  prompt,
  refs = [],
  settings,
}: Request) {
  const id = nextId("run");
  const source = parent ? state.jobs[parent]?.item : refs[0];
  const kind = action === "animate" || action === "extend" ? "video" : settings.kind;
  const count = kind === "video" ? Math.min(settings.count, 2) : settings.count;
  const items = pick({ ...settings, kind }, `${prompt}-${id}`, count, source);
  const jobs = { ...state.jobs };
  const ids = items.map((item) => {
    const job: Job = { id: nextId("job"), item, progress: 0, runId: id, status: "waiting" };
    jobs[job.id] = job;
    return job.id;
  });
  const run: Run = {
    action,
    draft,
    id,
    jobs: ids,
    parent,
    prompt,
    refs,
    settings: { ...settings, kind },
    type: "run",
  };
  set({
    entries: [run, ...state.entries],
    jobs,
    queue: draft ? [...ids, ...state.queue] : [...state.queue, ...ids],
  });
  return id;
}

/** Appends more jobs to an existing run, for endless variation scrolling. */
export function extendRun(runId: string, count: number) {
  const run = state.entries.find(
    (entry): entry is Run => entry.id === runId && entry.type === "run",
  );
  if (!run) return;
  const source = run.parent ? state.jobs[run.parent]?.item : undefined;
  const items = pick(run.settings, `${run.id}-${run.jobs.length}`, count, source);
  const jobs = { ...state.jobs };
  const ids = items.map((item) => {
    const id = nextId("job");
    jobs[id] = { id, item, progress: 0, runId, status: "waiting" };
    return id;
  });
  const entries = state.entries.map((entry) =>
    entry === run ? { ...run, jobs: [...run.jobs, ...ids] } : entry,
  );
  set({ entries, jobs, queue: [...state.queue, ...ids] });
}

/** Removes a run (a replaced live draft) and its unfinished work. */
export function discard(runId: string) {
  const queue = state.queue.filter((id) => state.jobs[id]?.runId !== runId);
  const jobs = Object.fromEntries(
    Object.entries(state.jobs).filter(([, job]) => job.runId !== runId),
  );
  set({ entries: state.entries.filter((entry) => entry.id !== runId), jobs, queue });
}

export const commit = (runId: string, prompt: string) =>
  set({
    entries: state.entries.map((entry) =>
      entry.id === runId && entry.type === "run" ? { ...entry, draft: false, prompt } : entry,
    ),
  });

export function cancel(jobId: string) {
  const job = state.jobs[jobId];
  if (!job) return;
  const entries = state.entries.map((entry) =>
    entry.type === "run" && entry.id === job.runId
      ? { ...entry, jobs: entry.jobs.filter((id) => id !== jobId) }
      : entry,
  );
  const jobs = { ...state.jobs };
  delete jobs[jobId];
  set({
    entries: entries.filter((entry) => entry.type !== "run" || entry.jobs.length > 0),
    jobs,
    queue: state.queue.filter((id) => id !== jobId),
  });
}

export const retry = (jobId: string) => {
  patch(jobId, { error: undefined, progress: 0, retried: true, status: "waiting" });
  set({ queue: [...state.queue, jobId] });
};
export const moveToFront = (jobId: string) =>
  set({ queue: [jobId, ...state.queue.filter((id) => id !== jobId)] });
export const setPaused = (paused: boolean) => set({ paused });
export const cancelWaiting = () => state.queue.forEach(cancel);
export const clearFailed = () =>
  Object.values(state.jobs)
    .filter((job) => job.status === "failed")
    .forEach((job) => cancel(job.id));
export const like = (jobId: string) => patch(jobId, { liked: !state.jobs[jobId]?.liked });
export const upscale = (jobId: string) => patch(jobId, { upscale: true });

const WANTS_MEDIA =
  /\b(make|draw|show|create|generate|imagine|render|paint|picture|image|video)\b/i;

/** The bar's chat mode: a model that answers and, when asked, generates. */
export function say(text: string, settings: Settings) {
  set({
    entries: [{ id: nextId("message"), role: "user", text, type: "message" }, ...state.entries],
  });
  setTimeout(() => {
    const subject =
      text.replace(WANTS_MEDIA, "").replace(/^\W+/, "").trim() || "a quiet harbour at dawn";
    const generates = WANTS_MEDIA.test(text);
    const reply = generates
      ? `Here are two takes on “${subject}”, one literal and one looser. Tap either to keep going.`
      : `I would try “${subject}, soft rim light, 35 mm film grain”. Ask me to make it and I will.`;
    set({
      entries: [
        { id: nextId("message"), role: "model", text: reply, type: "message" },
        ...state.entries,
      ],
    });
    if (generates)
      generate({
        prompt: `${subject}, soft rim light, 35 mm film grain`,
        settings: { ...settings, count: 2 },
      });
  }, 700);
}

/** Brings an existing item (from Gallery) in as a finished job to iterate on. */
export function adopt(item: MediaItem) {
  const runId = nextId("run");
  const job: Job = { id: nextId("job"), item, progress: 1, runId, status: "done" };
  const ratio = item.width / item.height;
  const aspect = (Object.keys(ASPECTS) as Aspect[]).find((key) => ASPECTS[key](ratio)) ?? "square";
  const run: Run = {
    action: "create",
    id: runId,
    jobs: [job.id],
    prompt: item.title,
    refs: [],
    settings: { ...DEFAULTS, aspect, count: 1, kind: item.kind },
    type: "run",
  };
  set({ entries: [run, ...state.entries], jobs: { ...state.jobs, [job.id]: job } });
  return job.id;
}

// History so the feed opens with work in it.
for (const [prompt, aspect] of [
  ["Lunar garden under a violet sky, long exposure", "landscape"],
  ["Amber harbour at dawn, film grain", "portrait"],
] as const) {
  const runId = nextId("run");
  const settings = { ...DEFAULTS, aspect };
  const ids = pick(settings, prompt, 4).map((item) => {
    const id = nextId("job");
    state.jobs[id] = { id, item, progress: 1, runId, status: "done" };
    return id;
  });
  state.entries.unshift({
    action: "create",
    id: runId,
    jobs: ids,
    prompt,
    refs: [],
    settings,
    type: "run",
  });
}

export const snapshot = () => state;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useJobs = () => useSyncExternalStore(subscribe, snapshot);
export const runs = (entries: Entry[]) =>
  entries.filter((entry): entry is Run => entry.type === "run");
