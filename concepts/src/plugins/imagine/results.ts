// A result is one slot of a shared job: its key names it for focus, likes and iterations.
import type { MediaItem } from "@/media/catalogue";
import { type Job, type JobAction, type JobRequest, submitJob } from "@/media/jobs";

export type Result = {
  index: number;
  /** Set once a partial preview or the result arrives. */
  item?: MediaItem;
  job: Job;
  key: string;
};

export const resultsOf = (job: Job): Result[] =>
  Array.from({ length: job.count }, (_, index) => ({
    index,
    item: job.media[index],
    job,
    key: `${job.id}/${index}`,
  }));

export function findResult(jobs: Job[], key?: string) {
  const [jobId, index] = key?.split("/") ?? [];
  const job = jobs.find((candidate) => candidate.id === jobId);
  return job && resultsOf(job)[Number(index)];
}

/** A finished result, ready to show and iterate on. */
export type Finished = Result & { item: MediaItem };

export const finished = (result?: Result): result is Finished =>
  result?.job.status === "done" && result.item !== undefined;

const motion = (action?: JobAction) => action === "animate" || action === "extend";

/** Queues work; motion makes video, at most two at once. */
export function generate(prompt: string, request: JobRequest) {
  const kind = motion(request.action) ? "video" : request.kind;
  const count = kind === "video" ? Math.min(request.count ?? 2, 2) : request.count;
  return submitJob(prompt, { ...request, count, kind });
}

/** Starts an iteration on a finished result and returns the new job's id. */
export function iterate(
  { item, job, key }: Result,
  action: "animate" | "extend" | "remix" | "vary",
) {
  return generate(motion(action) ? `${job.prompt}, slow push in` : job.prompt, {
    action,
    aspect: job.aspect,
    count: motion(action) ? 1 : 4,
    kind: job.kind,
    model: motion(action) ? "Wan 2.2" : job.model,
    near: item,
    parent: key,
    refs: action === "remix" && item ? [item] : [],
  });
}

const VERBS: Record<JobAction, string> = {
  animate: "Animated",
  create: "",
  edit: "Edit of",
  extend: "Extended",
  remix: "Remix of",
  vary: "Variations of",
};

/** One line naming what a job is and how it was made. */
export function caption(job: Job, jobs: Job[]) {
  const parent = findResult(jobs, job.parent)?.item?.title;
  const origin = parent && job.action !== "create" ? `${VERBS[job.action]} ${parent} · ` : "";
  const refs = job.refs.length > 0 ? ` · ${job.refs.length} ref` : "";
  return `${origin}${job.model} · ${job.aspect}${refs}`;
}
