// The queue's reading of its jobs: order, run groups, pace-based time left and the summary line.
import type { StoreJob, StoreQueueState } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { originName } from "../gallery/origins";
import {
  marks,
  setWantedJob,
  stale,
  summary,
  timeLeft,
  UNHEALTHY,
  useNow,
  wantedJob,
} from "./status";

export { setWantedJob, stale, summary, timeLeft, UNHEALTHY, useNow, wantedJob };

/** Activity's sections, in order: running work, waiting work, and failed. */
export const SECTIONS = ["Running", "Waiting", "Failed"] as const;
export type Section = (typeof SECTIONS)[number];
export const sectionOf = (job: StoreJob): Section =>
  job.status === "failed" ? "Failed" : job.status === "queued" ? "Waiting" : "Running";
const isDream = (job: StoreJob) => job.origin === "dream";
// A job just sent has no place from the server yet, which puts it after the rest.
const place = (job: StoreJob) => job.line || Infinity;
const rank = (job: StoreJob) => (job.status === "failed" ? 2 : job.status === "queued" ? 1 : 0);

/** Running first, oldest first; then waiting in the server's line; then failed, newest first. */
const byQueueOrder = (a: StoreJob, b: StoreJob) =>
  rank(a) - rank(b) ||
  (a.status === "failed"
    ? b.updatedAt - a.updatedAt
    : a.status === "queued"
      ? place(a) - place(b) || a.id - b.id
      : a.id - b.id);

/** Jobs by run within each section, in queue order: each run where its first job falls. */
export function runs(jobs: StoreJob[]): StoreJob[][] {
  const byRun = new Map<string, StoreJob[]>();
  for (const job of [...jobs].sort(byQueueOrder)) {
    const key = `${sectionOf(job)} ${job.groupId}`;
    byRun.set(key, [...(byRun.get(key) ?? []), job]);
  }
  return [...byRun.values()];
}

// Every job each run has shown, as last seen, so a run keeps "N of M Done", its numbering and
// whether it compares models after its finished jobs leave the list. A failure that leaves was
// cleared or retried, not finished, so it stops counting. Jobs that finished before this tab
// loaded count from the queue state's `done`, as do those that finish between two readings; one
// that leaves while waiting was stopped.
const seen = new Map<number, Map<number, StoreJob>>();
export type Bucket = "image" | "video" | "audio" | "upscale" | "dream";
export const BUCKET_LABELS: Record<Bucket, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  upscale: "Upscales",
  dream: "Dream",
};
export const bucketOf = (job: StoreJob): Bucket => {
  if (isDream(job)) return "dream";
  if (job.action === "upscale") return "upscale";
  if (job.kind === "video") return "video";
  if (job.kind === "audio") return "audio";
  return "image";
};

/** A run's jobs in one section; `done` and `total` count every job its run has shown, `ids` in the order they came. */
export type Entry = {
  id: string;
  section: Section;
  bucket: Bucket;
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
  const byGroup = new Map<number, StoreJob[]>();
  for (const j of jobs) byGroup.set(j.groupId, [...(byGroup.get(j.groupId) ?? []), j]);
  for (const [group, run] of byGroup) {
    const shown = seen.get(group) ?? new Map<number, StoreJob>();
    const here = new Set(run.map((j) => j.id));
    for (const [id, j] of shown) if (!here.has(id) && j.status !== "running") shown.delete(id);
    for (const j of run) shown.set(j.id, j);
    seen.set(group, shown);
  }
  for (const group of seen.keys()) if (!byGroup.has(group)) seen.delete(group);
  const ids = new Set(jobs.map((j) => j.id));
  for (const id of marks.keys()) if (!ids.has(id)) marks.delete(id);
  return runs(jobs).map((run) => {
    const group = run[0].groupId,
      section = sectionOf(run[0]),
      shown = seen.get(group)!,
      listed = byGroup.get(group)!.length,
      total = Math.max(shown.size, listed + (done?.[group] ?? 0));
    return {
      id: `${section} ${group}`,
      section,
      bucket: bucketOf(run[0]),
      group,
      dream: isDream(run[0]),
      jobs: run,
      done: total - listed,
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

/** Every waiting row moves, anywhere that keeps a person's own work ahead of Dream's, as the server does. */
export const movable = (e: Entry) =>
  e.section === "Waiting" && e.jobs.every((j) => j.status === "queued");
export const ownFirst = (order: Entry[]) =>
  order.every((e, i) => !i || !order[i - 1].dream || e.dream);

/**
 * Where a dropped run lands in the waiting line: right before the first waiting job of the next
 * shown row that has one, or else right after the last waiting job of the row above.
 */
export function placedRun(shown: Entry[], waiting: Map<number, number>, id: string) {
  const entry = shown.find((e) => e.id === id)!,
    moving = entry.jobs.map((j) => j.id),
    rest = [...waiting.keys()].filter((job) => !moving.includes(job)),
    at = shown.indexOf(entry);
  const below = shown.slice(at + 1).find((e) => e.jobs.some((j) => waiting.has(j.id)));
  if (below)
    return {
      ids: moving,
      position: Math.min(
        ...below.jobs.filter((j) => waiting.has(j.id)).map((j) => rest.indexOf(j.id)),
      ),
    };
  const above = shown.slice(0, at).findLast((e) => e.jobs.some((j) => waiting.has(j.id)));
  return {
    ids: moving,
    position: above
      ? Math.max(...above.jobs.filter((j) => waiting.has(j.id)).map((j) => rest.indexOf(j.id))) + 1
      : 0,
  };
}

/**
 * Computes `{ ids, position }` for `POST /api/queue/position` to place `moving` waiting jobs
 * immediately before `before` or immediately after `after` in the server's waiting line.
 */
export function placedBlock(
  waiting: Map<number, number>,
  moving: number[],
  target: { before?: number[]; after?: number[] },
) {
  const picked = moving.filter((id) => waiting.has(id));
  const movingSet = new Set(picked);
  const rest = [...waiting.keys()].filter((id) => !movingSet.has(id));
  if (target.before?.length) {
    const spots = target.before.map((id) => rest.indexOf(id)).filter((i) => i >= 0);
    if (spots.length) return { ids: picked, position: Math.min(...spots) };
  }
  if (target.after?.length) {
    const spots = target.after.map((id) => rest.indexOf(id)).filter((i) => i >= 0);
    if (spots.length) return { ids: picked, position: Math.max(...spots) + 1 };
  }
  return { ids: picked, position: 0 };
}

export type BucketGroup = {
  bucket: Bucket;
  label: string;
  dream: boolean;
  jobs: number;
  blocks: { entry: Entry; rows: number }[];
  waitingIds: number[];
};

export type SectionGroup = {
  section: Section;
  jobs: number;
  buckets: BucketGroup[];
};

/**
 * Groups entries into Status sections (Running, Waiting, Failed), and inside each section
 * separates generation types (Images, Videos, Audio, Upscales) and Dream (always last).
 * Non-Dream buckets follow the queue order of their earliest job so whatever runs next shows first.
 */
export function groupSections(rows: Entry[], limit: number): SectionGroup[] {
  const out: SectionGroup[] = [];
  let left = limit;
  for (const e of rows) {
    if (left <= 0) break;
    let sec = out.find((s) => s.section === e.section);
    if (!sec) out.push((sec = { section: e.section, jobs: 0, buckets: [] }));
    let bucket = sec.buckets.find((b) => b.bucket === e.bucket);
    if (!bucket) {
      bucket = {
        bucket: e.bucket,
        label: BUCKET_LABELS[e.bucket],
        dream: e.dream,
        jobs: 0,
        blocks: [],
        waitingIds: [],
      };
      // Keep Dream clearly separated at the end of each section.
      const dreamAt = sec.buckets.findIndex((b) => b.dream);
      if (!e.dream && dreamAt >= 0) sec.buckets.splice(dreamAt, 0, bucket);
      else sec.buckets.push(bucket);
    }
    bucket.blocks.push({ entry: e, rows: left });
    bucket.jobs += e.jobs.length;
    for (const j of e.jobs) if (j.status === "queued") bucket.waitingIds.push(j.id);
    sec.jobs += e.jobs.length;
    left -= e.jobs.length;
  }
  return out;
}

/** Whether a running job has taken over twice its model's usual time here. */
export const slow = (job: StoreJob, at: number, typical?: number) =>
  !!typical && !!job.startedAt && at - job.startedAt > 2 * typical;

/** How long a job has run, as "0:42", once its provider took it. */
export const runTime = (job: StoreJob, at: number) =>
  job.startedAt ? duration(Math.max(0, at - job.startedAt) / 1000) : undefined;

const DEFAULT_MS: Record<string, number> = { audio: 30_000, image: 20_000, video: 90_000 };
const typicalMs = (job: StoreJob, times?: Record<string, number>) =>
  times?.[job.model] || DEFAULT_MS[job.kind] || 20_000;

/** Estimated milliseconds remaining for a running job, using pace marks when available else typical run time. */
function remainingMs(job: StoreJob, at: number, times?: Record<string, number>) {
  const seen = marks.get(job.id);
  if (job.progress > 0 && seen && seen.length >= 4) {
    const paces = seen
      .slice(1)
      .map((m, i) => (m.at - seen[i].at) / (m.progress - seen[i].progress))
      .sort((a, b) => a - b);
    const end = seen.at(-1)!;
    const pace = paces[Math.floor(paces.length / 2)];
    return Math.max(0, (100 - end.progress) * pace - (at - end.at));
  }
  const usual = typicalMs(job, times);
  return job.startedAt ? Math.max(0, usual - (at - job.startedAt)) : usual;
}

/**
 * Estimated wait in seconds until each queued job starts, counting down with `at` by provider
 * queue order (local Radiance jobs vs cloud jobs). Paused groups are skipped when estimating
 * wait for jobs behind them.
 */
export function waitSeconds(
  jobs: StoreJob[],
  times: Record<string, number> | undefined,
  at: number,
  heldGroups: readonly number[] = [],
) {
  const held = new Set(heldGroups);
  const active = new Map<string, number>();
  for (const j of jobs) {
    if (j.status !== "running" && j.status !== "cancelling") continue;
    const lane = j.provider === "cloud" ? "cloud" : "local";
    const left = remainingMs(j, at, times);
    // Track the soonest slot freeing up on a lane (or the lone running job's remaining time).
    active.set(lane, active.has(lane) ? Math.min(active.get(lane)!, left) : left);
  }
  const queued = jobs.filter((j) => j.status === "queued").sort(byQueueOrder);
  const ahead = new Map(active);
  const out = new Map<number, number>();
  for (const j of queued) {
    const lane = j.provider === "cloud" ? "cloud" : "local";
    const ms = ahead.get(lane) ?? 0;
    out.set(j.id, Math.max(0, Math.round(ms / 1000)));
    if (!held.has(j.groupId)) ahead.set(lane, ms + typicalMs(j, times));
  }
  return out;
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
 * count, or its count ("Chat · Harbours · 2 Images", "Harbour at Dusk · 2 Images"); a run its maker
 * titled names that too ("MCP · Gum Trees · 4 Images").
 */
export function runTitle(e: Entry) {
  const job = e.jobs[0],
    action = ACTIONS[job.action ?? ""];
  const what = e.comparison
    ? "Comparison"
    : action
      ? `${action} ×${e.total}`
      : `${e.total} ${job.kind === "video" ? "Videos" : "Images"}`;
  return [
    origin(job),
    job.setTitle || (!origin(job) && !e.varied && job.title && jobTitle(job)),
    what,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What tells a run's job from the others: its model in a comparison, what it makes where the heading doesn't say, else its place ("Video 2"). */
export const runJobTitle = (e: Entry, job: StoreJob, model: string) =>
  (e.comparison && model) ||
  ((e.varied || origin(job)) && job.title && jobTitle(job)) ||
  `${job.kind === "video" ? "Video" : "Image"} ${e.total - e.ids.length + e.ids.indexOf(job.id) + 1}`;

const PHASES: Record<string, string> = { decoding: "Decoding", encoding: "Encoding" };

/** One state for a running job: loading its model, starting, or its step or a video's phase, how long it has run and any time left. */
export function runState(
  progress: number,
  steps: number,
  left?: string,
  loading = false,
  ran?: string,
  phase?: string,
) {
  // Every step done, Radiance decodes then encodes a video, saying which; an image just finishes.
  const after = PHASES[phase ?? ""] ?? (progress >= 100 && "Finishing");
  if (after) return [after, ran].filter(Boolean).join(" · ");
  if (progress <= 0) return loading ? "Loading Model" : "Starting…";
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
  // Radiance names what it refuses first ("loras: …", "num_inference_steps: …", "size: …").
  if (/no local adapter named/.test(err)) return "A LoRA in this request isn't installed.";
  if (/adapters' modules|\blora\b.*\b(fit|match|compatib|rank|shape)/.test(err))
    return "A LoRA in this request is made for another model.";
  if (/not supported on this machine/.test(err))
    return "This model can't run on this machine. Try another model.";
  if (/not a size this model makes/.test(err))
    return `This model doesn't make that size. Try another size.`;
  const setting = /\b(num_inference_steps|guidance_scale|scheduler|num_images)\s*:/.exec(err)?.[1];
  if (setting)
    return `This model doesn't take that ${{ num_inference_steps: "step count", guidance_scale: "guidance", scheduler: "scheduler", num_images: "count" }[setting]}.`;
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
