import type { ComposerInput } from "../../shared/generation-input.ts";
import { pausedReason } from "../../shared/queue.ts";
import { upscaleQualities } from "../../shared/upscale.ts";
import { jobs, queueClearsAt } from "../comfy/jobs.ts";
import { listWorkers } from "../runtime/workers.ts";
import { upscalePlan } from "../upscale/graph.ts";
import { listSchedule } from "./eta.ts";
import { type GenerationQueue, mediaRank } from "./queue.ts";
import type { OwnedJob } from "./store.ts";
import { generationEstimate, upscaleEstimate } from "./timings.ts";
import { upscaleWork } from "./upscale-timing.ts";

/**
 * What one run of `input` should take here, its Smart upscale (`autoUpscale`) included, or null
 * until the estimates are trusted. `warm` says whether its model is already loaded.
 */
export function runEstimate(
  input: Partial<ComposerInput>,
  { now = Date.now(), warm }: { now?: number; warm?: boolean } = {},
) {
  const estimate = generationEstimate(input, { now, warm });
  if (!estimate?.trusted) return null;
  const smart = input.autoUpscale as {
    quality?: unknown;
    target?: unknown;
    faceDetail?: unknown;
  } | null;
  const quality = upscaleQualities.find((option) => option === smart?.quality);
  if (input.kind === "video" || !smart || !quality) return estimate.totalMs;
  const plan = upscalePlan({
    width: input.width,
    height: input.height,
    quality,
    target: Number(smart.target) || 0,
  });
  const upscale = upscaleEstimate({
    quality,
    faceDetail: Boolean(smart.faceDetail),
    work: upscaleWork({
      width: plan.estimatedWidth,
      height: plan.estimatedHeight,
      count: Math.max(1, Number(input.count) || 1),
    }),
  });
  return upscale?.trusted ? estimate.totalMs + upscale.totalMs : null;
}

const waitingStatuses = new Set(["starting", "queued", "waiting", "writing"]);

/**
 * When the local work waiting in Studio's queue should be done, list-scheduled (eta.ts) onto
 * whichever worker frees first after what it already runs: work being handed to its worker first,
 * then the rest in queue order, each on its own worker or, for Automatic work, any worker that could
 * take it. `ahead(job)` limits it to the jobs that would go before new work. Returns each job's end
 * and when each `worker:<id>` resource is free after them, null where that is unknown.
 */
export function queueSchedule(
  queue: GenerationQueue,
  {
    now = Date.now(),
    ahead = () => true,
  }: { now?: number; ahead?: (job: OwnedJob) => boolean } = {},
) {
  const freeAt = new Map<string, number | null>();
  for (const { id } of listWorkers()) freeAt.set(`worker:${id}`, queueClearsAt(now, id));
  const tier = (job: OwnedJob) => (job.status === "starting" ? -1 : mediaRank(job));
  const waiting = queue.store
    .openJobs()
    .filter(
      (job) =>
        job.resource.startsWith("worker:") &&
        waitingStatuses.has(job.status) &&
        job.reason !== pausedReason &&
        // Work its worker already has is in queueClearsAt.
        !jobs.has(job.id) &&
        ahead(job),
    )
    .map((job, index) => ({ job, index }))
    .sort((a, b) => tier(a.job) - tier(b.job) || a.index - b.index)
    .map(({ job }) => ({
      id: job.id,
      resources:
        job.status === "starting"
          ? [job.resource]
          : [...new Set([job.resource, ...(queue.adapter.alternatives?.(job) ?? [])])],
      ms: runEstimate(job.input, { now }),
    }));
  return listSchedule(freeAt, waiting);
}

/**
 * Each worker's work for its status (runtime/services.ts), by worker id: the queue's load and when
 * it should be free of its running and waiting work, null when unknown.
 */
export function workerLoads(queue: GenerationQueue, now = Date.now()) {
  const loads = queue.loads();
  const { freeAt } = queueSchedule(queue, { now });
  const workers: { id: string }[] = listWorkers();
  return new Map(
    workers.map(({ id }) => {
      const resource = `worker:${id}`;
      return [
        id,
        {
          ...(loads.get(resource) ?? { busy: false, queued: 0, model: "" }),
          freeAt: freeAt.get(resource) ?? null,
        },
      ] as const;
    }),
  );
}
