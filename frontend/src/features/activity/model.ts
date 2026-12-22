// The queue's reading of its jobs: order, run groups, pace-based time left and the summary line.
import { createSignal, onCleanup } from "solid-js";

import type { StoreJob, StoreQueueState } from "../../api/types.gen";
import { about, duration } from "../../lib/format";
import { originName } from "../gallery/origins";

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

/** The job `openActivity` brings into view, listed however far down it is. */
export const [wantedJob, setWantedJob] = createSignal<number>();

const RANK: Record<string, number> = {
  running: 0,
  cancelling: 0,
  queued: 1,
  failed: 3,
};
const isDream = (job: StoreJob) => job.origin === "dream";
/** Where a waiting job's origin puts it in line, as the server dispatches: direct runs, Iterate's, Chat's, then Dream's. */
const tier = (job: StoreJob) =>
  job.origin === "composer" && job.originRef
    ? 1
    : job.origin === "chat" || job.origin === "mcp"
      ? 2
      : isDream(job)
        ? 3
        : 0;
/** Where the server places a waiting job whatever its line position: your own before Dream's, images before videos, then by origin. */
const lane = (job: StoreJob) =>
  Number(isDream(job)) * 8 + Number(job.kind === "video") * 4 + tier(job);
/** Whether waiting jobs in this order stay in the server's lanes, so a move within them holds. */
export const inLanes = (order: StoreJob[]) =>
  order.every((j, i) => !i || lane(order[i - 1]) <= lane(j));
const inLine = (a: StoreJob, b: StoreJob) => a.queuePosition - b.queuePosition || a.id - b.id;
/** A failure older than a day stops showing in the gallery and on the queue button; the queue's list keeps it. */
export const stale = (j: StoreJob) =>
  j.status === "failed" && Date.now() - j.updatedAt > 86_400_000;

/**
 * Running first, then waiting as the server dispatches (images before videos, then by origin
 * and line order), then failed newest first. Jobs at one position run oldest first.
 */
const byQueueOrder = (a: StoreJob, b: StoreJob) =>
  RANK[a.status] - RANK[b.status] ||
  (a.status === "failed"
    ? b.updatedAt - a.updatedAt
    : a.status === "queued"
      ? lane(a) - lane(b) || inLine(a, b)
      : inLine(a, b));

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

// Every job each run has shown, as last seen, so a run keeps "N of M Done", its numbering and
// whether it compares models after its finished jobs leave the list. A failure that leaves was
// cleared or retried, not finished, so it stops counting. Jobs that finished before this tab
// loaded count from the queue state's `done`.
const seen = new Map<number, Map<number, StoreJob>>();
// Each running job's latest progress marks while in view, from which its pace comes.
const marks = new Map<number, { at: number; progress: number }[]>();
/** A run's jobs; `done` and `total` count every job it has shown, `ids` in the order they came. */
export type Entry = {
  id: string;
  group: number;
  dream: boolean;
  jobs: StoreJob[];
  done: number;
  total: number;
  ids: number[];
  /** Whether its jobs run one request on different models. */
  comparison: boolean;
  /** Whether its jobs were asked for different things, so its heading can't name what it makes. */
  varied: boolean;
};
/** Jobs as rows: one per run, a run of several jobs becoming a group row. */
export function entries(jobs: StoreJob[], done?: StoreQueueState["done"]): Entry[] {
  const list = runs(jobs);
  for (const run of list) {
    const shown = seen.get(run[0].groupId) ?? new Map<number, StoreJob>();
    const here = new Set(run.map((j) => j.id));
    for (const [id, j] of shown)
      if (!here.has(id) && (j.status === "failed" || j.status === "cancelling")) shown.delete(id);
    for (const j of run) shown.set(j.id, j);
    seen.set(run[0].groupId, shown);
  }
  const live = new Set(list.map((run) => run[0].groupId));
  for (const group of seen.keys()) if (!live.has(group)) seen.delete(group);
  const ids = new Set(jobs.map((j) => j.id));
  for (const id of marks.keys()) if (!ids.has(id)) marks.delete(id);
  return list.map((run) => {
    const group = run[0].groupId,
      shown = seen.get(group)!,
      total = Math.max(shown.size, run.length + (done?.[group] ?? 0));
    return {
      id: String(group),
      group,
      dream: isDream(run[0]),
      jobs: run,
      done: total - run.length,
      total,
      ids: [...shown.keys()].sort((a, b) => a - b),
      comparison: new Set([...shown.values()].map((j) => j.model)).size > 1,
      varied: new Set([...shown.values()].map(jobTitle)).size > 1,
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

/** The positions that move one waiting job a place earlier (-1) or later (1) among those the server runs beside it. */
export function shifted(jobs: StoreJob[], id: number, by: -1 | 1) {
  const line = jobs.filter((j) => j.status === "queued" && !isDream(j)).sort(byQueueOrder);
  const i = line.findIndex((j) => j.id === id);
  if (i < 0 || !line[i + by] || lane(line[i]) !== lane(line[i + by])) return [];
  [line[i], line[i + by]] = [line[i + by], line[i]];
  return newPositions(line);
}

/**
 * A running job's time left at the median pace of its last few moves seen, once it has made three,
 * so a model's load or a slow first step doesn't stretch it. Until then, and for a job without
 * steps, what is left of `typical`, its model's usual run time here in milliseconds.
 */
export function timeLeft(job: StoreJob, at: number, typical?: number) {
  const usual = () => {
    const left = typical && job.startedAt ? typical - (at - job.startedAt) : 0;
    return left > 0 ? `${about(left / 1000)} Left` : undefined;
  };
  const seen = marks.get(job.id),
    last = seen?.at(-1);
  if (job.progress <= 0 || !seen || !last || job.progress < last.progress) {
    marks.set(job.id, [{ at, progress: job.progress }]);
    return usual();
  }
  if (job.progress > last.progress) seen.push({ at, progress: job.progress });
  if (seen.length > 5) seen.shift();
  if (seen.length < 4) return usual();
  const paces = seen
    .slice(1)
    .map((m, i) => (m.at - seen[i].at) / (m.progress - seen[i].progress))
    .sort((a, b) => a - b);
  const end = seen.at(-1)!,
    pace = paces[Math.floor(paces.length / 2)];
  return `${about(((100 - end.progress) * pace - (at - end.at)) / 1000)} Left`;
}

/** Whether a running job has taken over twice its model's usual time here. */
export const slow = (job: StoreJob, at: number, typical?: number) =>
  !!typical && !!job.startedAt && at - job.startedAt > 2 * typical;

/** How long a job has run, as "0:42", once its provider took it. */
export const runTime = (job: StoreJob, at: number) =>
  job.startedAt ? duration(Math.max(0, at - job.startedAt) / 1000) : undefined;

/** "Paused · Generating · 2 Waiting · 1 Failed", a pause being the account's or an administrator's. */
export function summary(state: StoreQueueState | undefined, jobs: StoreJob[], unwell = false) {
  const waiting = jobs.filter((j) => j.status === "queued").length,
    failed = jobs.filter((j) => j.status === "failed").length;
  return (
    [
      (state?.paused || state?.held) && "Paused",
      jobs.some((j) => j.status === "running") && "Generating",
      waiting && `${waiting} Waiting`,
      failed && `${failed} Failed`,
    ]
      .filter(Boolean)
      .join(" · ") || (unwell ? "Unavailable" : "No Activity")
  );
}

const ACTIONS: Record<string, string> = {
  animate: "Animate",
  edit: "Edit",
  extend: "Extend",
  frame: "Frame",
  recreate: "Recreate",
  upscale: "Upscale",
  "video-edit": "Video Edit",
};

/** Who asked for a job, when it wasn't the composer: "Dream", or "Chat". */
export const origin = (job: StoreJob) =>
  job.origin === "composer"
    ? ""
    : [originName(job.origin), job.originDetail].filter(Boolean).join(" · ");

/** The heading a job of its own sits under: who asked for it. Neighbours share one, so it comes again wherever the list's order returns to them. */
export const heading = (job: StoreJob) =>
  job.origin === "composer" && job.originRef ? "Iterate" : originName(job.origin);

/**
 * What a run is: who asked, or for the composer's what it makes, then a comparison, its action and
 * count, or its count ("Chat · Harbours · 2 Images", "Harbour at Dusk · 2 Images").
 */
export function runTitle(e: Entry) {
  const job = e.jobs[0],
    action = ACTIONS[job.action ?? ""];
  const what = e.comparison
    ? "Comparison"
    : action
      ? `${action} ×${e.total}`
      : `${e.total} ${job.kind === "video" ? "Videos" : "Images"}`;
  return [origin(job) || (!e.varied && job.title && jobTitle(job)), what]
    .filter(Boolean)
    .join(" · ");
}

/** What tells a run's job from the others: its model in a comparison, what it makes where the heading doesn't say, else its place ("Video 2"). */
export const runJobTitle = (e: Entry, job: StoreJob, model: string) =>
  (e.comparison && model) ||
  ((e.varied || origin(job)) && job.title && jobTitle(job)) ||
  `${job.kind === "video" ? "Video" : "Image"} ${e.total - e.ids.length + e.ids.indexOf(job.id) + 1}`;

/** One state for a running job: loading its model, starting, or its step, how long it has run and any time left. */
export function runState(
  progress: number,
  steps: number,
  left?: string,
  loading = false,
  ran?: string,
) {
  if (progress <= 0) return loading ? "Loading Model" : "Starting…";
  // Every step done, Radiance decodes or encodes the result and Studio saves it.
  if (progress >= 100) return ["Finishing", ran].filter(Boolean).join(" · ");
  return [`Step ${Math.max(1, Math.round((progress / 100) * steps))} of ${steps}`, ran, left]
    .filter(Boolean)
    .join(" · ");
}

/** Whether a job failed for want of memory, which a smaller size may fit. */
export const outOfMemory = (job: { error?: string }) =>
  /out of memory|not enough memory|memory is in use|waiting for memory|vram|\boom\b/i.test(
    job.error ?? "",
  );

/** A failure in one plain sentence explaining why, without exposing raw provider errors. */
export function failure(job: { kind: string; error?: string }) {
  const what = { audio: "clip", video: "video" }[job.kind] ?? "image";
  const err = (job.error ?? "").toLowerCase();
  if (!err) return `Couldn't make this ${what}.`;
  if (
    /moderat|policy|safety|nsfw|inappropriate|violat|content.*(block|filter|reject)|blocked by/.test(
      err,
    )
  )
    return "Blocked by content moderation.";
  if (/quota|billing|credit|rate limit|too many requests|daily limit|usage limit|429|402/.test(err))
    return "Usage limit reached. Try again later.";
  if (/no model\b.*served|unknown model|model\b.*not found|model\b.*not available/.test(err))
    return "That model isn't available right now. Try another model.";
  if (outOfMemory(job)) return "Not enough memory right now. Try again shortly, or a smaller size.";
  if (/too long to load|timed out|timeout|deadline|expired|reported nothing/.test(err))
    return `Timed out before this ${what} finished. Try again or switch models.`;
  if (/restarting|shutting down|stopping the model/.test(err))
    return "The model is restarting. Try again shortly.";
  if (/is busy|overloaded/.test(err)) return "The generator is busy right now. Try again shortly.";
  if (/stopped waiting/.test(err)) return `Stopped waiting to start this ${what}. Try again.`;
  if (/status cancell?ed|cloud video cancell?ed|was cancelled|was stopped|canceled/.test(err))
    return `Stopped before this ${what} finished.`;
  if (
    /502|503|504|gateway|unavailable|offline|unreachable|could not reach|connection|not serving|failed to load|could not be loaded/.test(
      err,
    )
  )
    return "Generator is temporarily unavailable. Try again shortly.";
  if (/access the media file|process the media file/.test(err))
    return `Couldn't read or process the source file for this ${what}.`;
  if (/\blora\b/.test(err) && /fit|match|compatib|rank|shape|unsupported|invalid/.test(err))
    return "A LoRA doesn't fit this model.";
  if (
    /invalid|unsupported|check its settings|too long|too large|too small|aspect|duration|dimensions|resolution|reference|prompt.*empty|missing.*prompt|bad request/.test(
      err,
    )
  )
    return `Prompt, size, reference or length isn't supported for this ${what}.`;
  if (
    /status failed|status error|cloud video (failed|error)|internal error|\b500\b|returned an error|could not complete/.test(
      err,
    )
  )
    return `The service failed to finish this ${what}. Try again or switch models.`;
  return `Couldn't make this ${what}.`;
}

/**
 * A job's short title: the first clause of what its prompt describes, past one-word leads that
 * name only a style ("Live-action, cinematic, a medium shot of …").
 */
export const jobTitle = (job: StoreJob) =>
  clauses(job.title).find((c) => c.includes(" ")) ||
  clauses(job.title)[0] ||
  ({ audio: "Untitled Clip", video: "Untitled Video" }[job.kind] ?? "Untitled Image");

const clauses = (title = "") =>
  title
    .split(/[,.]/)
    .map((c) => c.trim())
    .filter(Boolean);

/** Service states that mean a service is not serving. */
export const UNHEALTHY = ["failed", "offline"];
