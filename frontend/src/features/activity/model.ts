import type { StoreJob, StoreQueueState } from "../../api/types.gen";
import { marks, paceLeft, timeLeft, useNow } from "../../app/items/job-time";
// The queue's reading of its jobs: order, run groups, pace-based time left and the summary line.
import { onAccountReset } from "../../lib/saved/account-reset";
import { count, duration } from "../../lib/values/format";
import { originName, originOf } from "../items/facts/origins";
import { setWantedJob, stale, summary, UNHEALTHY, wantedJob } from "./status";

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

/** A run's key: its running and waiting jobs are one row, its failures another. */
const runKey = (job: StoreJob) => `${job.status === "failed" ? "Failed" : "Active"} ${job.groupId}`;

/** Jobs by run, its failures apart, in queue order: each run where its first job falls. */
export function runs(jobs: StoreJob[]): StoreJob[][] {
  const byRun = new Map<string, StoreJob[]>();
  for (const job of [...jobs].sort(byQueueOrder)) {
    const key = runKey(job);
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
onAccountReset(() => seen.clear());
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

/** A run's jobs in one section, its waiting ones in Running with those that run; `done` and `total` count every job its run has shown, `ids` in the order they came. */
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
  /** Whether its jobs were asked of different models; one that switched after a failure compares nothing. */
  comparison: boolean;
  /** The model its heading names. */
  model: string;
  /** Whether its jobs were asked for different things, so its heading can't name what it makes. */
  varied: boolean;
  /** Its jobs' titles without the opening words most of them share, for those that open so. */
  told: Map<number, string>;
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
      total = Math.max(shown.size, listed + (done?.[group] ?? 0)),
      asked = [...shown.values()].filter((j) => !j.fallback).map((j) => j.model);
    return {
      id: runKey(run[0]),
      section,
      bucket: bucketOf(run[0]),
      group,
      dream: isDream(run[0]),
      jobs: run,
      done: total - listed,
      total,
      ids: [...shown.keys()].sort((a, b) => a - b),
      comparison: new Set(asked).size > 1,
      model: asked[0] ?? run[0].model,
      varied: new Set([...shown.values()].map(jobTitle)).size > 1,
      told: toldApart([...shown.values()]),
    };
  });
}

/** The models a run's row names: its own or, comparing several, those its listed jobs use, counted past two. */
export function runModels(e: Entry, named: (model: string) => string) {
  if (!e.comparison) return named(e.model);
  const models = [...new Set(e.jobs.map((j) => named(j.model)))];
  return models.length > 2 ? count(models.length, "Model") : models.join(", ");
}

/** Each waiting job's place in line, counting from 1. */
export const linePositions = (jobs: StoreJob[]) =>
  new Map(
    jobs
      .filter((j) => j.status === "queued")
      .sort(byQueueOrder)
      .map((j, i) => [j.id, i + 1]),
  );

/** A run's waiting jobs, in line. */
export const queuedIds = (e: Entry) => e.jobs.filter((j) => j.status === "queued").map((j) => j.id);

/** Every waiting row moves, within its own bucket. */
export const movable = (e: Entry) =>
  e.section === "Waiting" && e.jobs.every((j) => j.status === "queued");
/**
 * The waiting rows' ids as the panel lays them out, bucket by bucket, so a row's neighbours here are
 * those it shows beside.
 */
export function movableIds(rows: Entry[]) {
  const buckets = new Map<Bucket, string[]>();
  for (const e of rows)
    if (movable(e)) buckets.set(e.bucket, [...(buckets.get(e.bucket) ?? []), e.id]);
  return [...buckets.values()].flat();
}

/**
 * Computes `{ ids, position }` for `PATCH /api/queue/position` to place `moving` waiting jobs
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
 * Counts cover every row, by what each job is doing: a run in Running may hold waiting jobs too,
 * which count and move with Waiting's heading of their kind. Only the first `listed` rows, and `limit` jobs, are laid out.
 */
export function groupSections(rows: Entry[], limit: number, listed = rows.length): SectionGroup[] {
  const out: SectionGroup[] = [];
  let left = limit;
  const underRunning = new Map<Bucket, number[]>();
  for (const [i, e] of rows.entries()) {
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
    if (left > 0 && i < listed) bucket.blocks.push({ entry: e, rows: left });
    const own = e.jobs.filter((j) => sectionOf(j) === e.section).length;
    bucket.jobs += own;
    sec.jobs += own;
    left -= e.jobs.length;
    const waiting = queuedIds(e);
    if (e.section === "Waiting") bucket.waitingIds.push(...waiting);
    else if (waiting.length)
      underRunning.set(e.bucket, [...(underRunning.get(e.bucket) ?? []), ...waiting]);
  }
  const waitingBox = out.find((s) => s.section === "Waiting");
  if (waitingBox) waitingBox.jobs += [...underRunning.values()].flat().length;
  for (const b of waitingBox?.buckets ?? []) {
    const ids = underRunning.get(b.bucket) ?? [];
    b.jobs += ids.length;
    b.waitingIds.unshift(...ids);
  }
  return out;
}

/** Whether a job is Dream's while an administrator pauses Dream for every account. */
export const isDreamHeld = (job: StoreJob, held?: boolean) => !!held && job.origin === "dream";

/** Whether a waiting job is held: Dream's by its pause for everyone, or any by its run's pause or its model's there after refusing its first jobs. */
export const isHeld = (job: StoreJob, state?: StoreQueueState) =>
  isDreamHeld(job, state?.dreamHeld) ||
  !!state?.heldGroups?.includes(job.groupId) ||
  !!state?.heldModels?.some((h) => h.group === job.groupId && h.model === job.model);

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
  if (job.progress > 0 && seen && seen.length >= 4) return Math.max(0, paceLeft(seen, at));
  const usual = typicalMs(job, times);
  return job.startedAt ? Math.max(0, usual - (at - job.startedAt)) : usual;
}

/** Whether a job waits for something no estimate covers. */
const stuckFor = (job: StoreJob) =>
  job.waitCode === "card" || job.waitCode === "memory" || job.waitCode === "storage";

/**
 * Estimated wait in seconds until each queued job starts, counting down with `at` by provider
 * queue order (local Radiance jobs vs cloud jobs). Held jobs are skipped when estimating the
 * wait for jobs behind them. Behind work stuck for a card, memory or storage there is no telling,
 * so those jobs have none.
 */
export function waitSeconds(
  jobs: StoreJob[],
  times: Record<string, number> | undefined,
  at: number,
  held: (job: StoreJob) => boolean = () => false,
) {
  const active = new Map<string, number>(),
    blocked = new Set<string>();
  for (const j of jobs) {
    if (j.status !== "running" && j.status !== "cancelling") continue;
    const lane = j.provider === "cloud" ? "cloud" : "local";
    if (stuckFor(j)) {
      blocked.add(lane);
      continue;
    }
    const left = remainingMs(j, at, times);
    // Track the soonest slot freeing up on a lane (or the lone running job's remaining time).
    active.set(lane, active.has(lane) ? Math.min(active.get(lane)!, left) : left);
  }
  const queued = jobs.filter((j) => j.status === "queued").sort(byQueueOrder);
  const ahead = new Map(active);
  const out = new Map<number, number>();
  // Another job running beside a stuck one still frees its place.
  for (const lane of active.keys()) blocked.delete(lane);
  for (const j of queued) {
    const lane = j.provider === "cloud" ? "cloud" : "local";
    if (stuckFor(j) && !held(j)) blocked.add(lane);
    if (blocked.has(lane)) continue;
    const ms = ahead.get(lane) ?? 0;
    out.set(j.id, Math.max(0, Math.round(ms / 1000)));
    if (!held(j)) ahead.set(lane, ms + typicalMs(j, times));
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

/** Who asked for a job, when it wasn't the composer: "Dream", "Chat", or "Fix This · Six fingers". */
export const origin = (job: StoreJob) =>
  job.origin === "composer"
    ? (job.originDetail ?? "")
    : [originName(job.origin), job.originDetail].filter(Boolean).join(" · ");

/** The heading a job of its own sits under: who asked for it. Neighbours share one, so it comes again wherever the list's order returns to them. */
export const heading = (job: StoreJob) => originOf(job);

/** What a run counts, one of it. */
const made = (job: StoreJob) => ({ audio: "Audio Clip", video: "Video" })[job.kind] ?? "Image";

/**
 * What a run is: who asked, what every one of its jobs makes, then a comparison, its action and
 * count, or its count ("Chat · Harbours · 2 Images", "Harbour at Dusk · 2 Images"); a run its maker
 * titled names that instead ("MCP · Gum Trees · 4 Images").
 */
export function runTitle(e: Entry) {
  const job = e.jobs[0],
    action = ACTIONS[job.action ?? ""];
  const what = e.comparison
    ? "Comparison"
    : action
      ? `${action} ×${e.total}`
      : count(e.total, made(job));
  const who =
    e.dream || (e.comparison && job.origin === "compare") ? job.originDetail : origin(job);
  return [who, job.setTitle || (!e.varied && job.title && jobTitle(job)), what]
    .filter(Boolean)
    .join(" · ");
}

/** What tells a run's job from the others: its model in a comparison, what it makes where the heading doesn't say, else its place ("Video 2"). */
export const runJobTitle = (e: Entry, job: StoreJob, model: string) =>
  (e.comparison && model) ||
  (e.varied && job.title && (e.told.get(job.id) ?? jobTitle(job))) ||
  `${made(job)} ${e.total - e.ids.length + e.ids.indexOf(job.id) + 1}`;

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

const OPENING = 12;
/**
 * What tells a run's titles apart: each without its leading words that at least half the others
 * open with too, in any order ("A 35mm film photograph of a baker" beside "A film photograph on
 * 35mm of a tailor" reads "Baker"). Three words or more go, and something must be left.
 */
function toldApart(jobs: StoreJob[]) {
  const words = (job: StoreJob) => (job.title ?? "").split(/\s+/).filter(Boolean);
  const plain = (word: string) => word.toLowerCase().replace(/[,.:;]+$/, "");
  const opens = new Map<string, number>();
  for (const job of jobs)
    for (const word of new Set(words(job).slice(0, OPENING).map(plain)))
      opens.set(word, (opens.get(word) ?? 0) + 1);
  const told = new Map<number, string>();
  for (const job of jobs) {
    const all = words(job);
    const shared = (word: string) => ((opens.get(plain(word)) ?? 0) - 1) * 2 >= jobs.length - 1;
    let lead = 0;
    while (jobs.length > 1 && lead < Math.min(OPENING, all.length) && shared(all[lead]!)) lead++;
    const rest = clauses(all.slice(lead).join(" "))[0];
    if (lead >= 3 && rest) told.set(job.id, rest[0]!.toUpperCase() + rest.slice(1));
  }
  return told;
}
