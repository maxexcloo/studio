import type { MediaItem, MediaKind } from "../../frontend/src/types.ts";
import type { QueueProgress } from "../../shared/queue.ts";
import type { QueuedSubmission } from "./generation-results.ts";
import { finished, mcpOutputPath } from "./media-output.ts";
import type { McpMedia } from "./media.ts";
import { cloudQuotaMessage } from "./queue-admission.ts";

export const terminal = new Set([...finished, "failed", "cancelled", "missing"]);

export type JobOptions = {
  signal?: AbortSignal;
  credential?: { token?: string; internal?: boolean };
  interval?: number;
};
type JobOutput = { url?: string; rating?: string; galleryItemId?: string; caption?: string };
type Job = Record<string, unknown> & {
  status: string;
  kind?: MediaKind;
  profileId?: string;
  prompt?: string;
  updatedAt?: string;
  error?: string;
  failure?: { summary?: string };
  progress?: QueueProgress;
  ahead?: number;
  outputs?: JobOutput[];
};
type Estimate = NonNullable<QueuedSubmission["estimate"]>;
type EstimateInput = Record<string, unknown> & {
  count: number;
  referenceAssets: readonly unknown[];
  autoUpscale?: { quality?: string; faceDetail?: boolean } | null;
};
type TimedSet = Pick<QueuedSubmission, "estimate" | "jobs">;

export const aborted = () =>
  Object.assign(
    new Error(
      "The wait ended because the request was cancelled. The generation continues; collect it later with result.",
    ),
    { aborted: true },
  );
const pause = (milliseconds: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, milliseconds);
    const stop = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    signal?.addEventListener("abort", stop, { once: true });
  });

/**
 * A gallery item's output number. Records from before 0.4x carry it only in their id
 * (`<jobId>-<n>`), and single-output ones may carry neither, which means the first output.
 */
export function outputIndex(item: { id?: string; index?: number; jobId?: string }) {
  if (item.index !== undefined && Number.isInteger(item.index)) return item.index;
  const suffix = /-(\d+)$/.exec(String(item.id || "").slice(String(item.jobId || "").length));
  return suffix ? Number(suffix[1]) : 0;
}

/** Images the account's unfinished MCP jobs are expected to make. */
export async function pendingOutputs(this: McpMedia, owner: string, signal?: AbortSignal) {
  const {
    jobs = [],
  }: { jobs?: { id: string; status: string; input?: { kind?: string; count?: number } }[] } =
    await this.request("GET", "/api/queue?outputCounts=1", undefined, owner, {
      signal,
    });
  return jobs
    .filter(
      (job) =>
        job.input?.kind === "image" &&
        !terminal.has(job.status) &&
        this.rows.jobOwner(job.id) === owner,
    )
    .reduce((sum, job) => sum + (Number(job.input?.count) || 1), 0);
}

/**
 * What `runs` jobs of `body` should take, from Studio's estimate (domain/generation-timing.ts): the first as
 * things stand (`firstMs`) and each later one with the model loaded (`nextMs`); null until trusted.
 */
export async function runEstimate(
  this: McpMedia,
  owner: string,
  body: EstimateInput,
  runs: number,
): Promise<Estimate | null> {
  const query = (count: number) =>
    new URLSearchParams({
      kind: String(body.kind),
      model: String(body.model || ""),
      profileId: String(body.profileId),
      ...(body.profileBackend ? { profileBackend: String(body.profileBackend) } : {}),
      family: String(body.family || ""),
      width: String(body.width || 0),
      height: String(body.height || 0),
      count: String(body.count),
      steps: String(body.steps || 0),
      frames: String(body.frames || 0),
      refs: String(body.referenceAssets.length),
      tiled: body.tiledDecode ? "1" : "",
      upscale: body.autoUpscale?.quality || "",
      faceDetail: body.autoUpscale?.faceDetail ? "1" : "",
      runs: String(count),
    });
  try {
    const [one, two]: ({ ms?: number } | null)[] = await Promise.all(
      (runs > 1 ? [1, 2] : [1]).map((count) =>
        this.request("GET", `/api/estimate?${query(count)}`, undefined, owner),
      ),
    );
    if (!one?.ms) return null;
    const nextMs = runs > 1 ? Number(two?.ms) - one.ms : 0;
    return runs > 1 && !(nextMs > 0) ? null : { firstMs: one.ms, nextMs };
  } catch {
    return null;
  }
}
/**
 * When each submitted set should be done (epoch ms, in the order given; `ends`), or null where
 * Studio cannot say, and how many jobs run before the first (`ahead`). The first job's end time
 * anchors the chain where Studio knows it (the job has started, or its turn is known), else its
 * place in the queue at this profile's own pace; later jobs add the sets' estimates. Sets queue
 * in order and a started set stays together, so each follows the last.
 */
export async function finishTimes(
  this: McpMedia,
  owner: string,
  sets: readonly TimedSet[],
  { signal }: Pick<JobOptions, "signal"> = {},
) {
  const first = sets[0]?.jobs?.[0];
  let cursor: number | null = null;
  let ahead: number | undefined;
  if (first)
    try {
      const job = await this.job(owner, first.job_id, 0, { signal });
      const pace = sets[0].estimate?.firstMs;
      if (terminal.has(job.status)) cursor = Date.now();
      else if (job.progress?.endsAt !== undefined && Number.isFinite(job.progress.endsAt))
        cursor = job.progress.endsAt;
      else if (job.ahead !== undefined && Number.isInteger(job.ahead)) {
        ahead = job.ahead;
        if (pace) cursor = Date.now() + (ahead + 1) * pace;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  const ends = sets.map(({ jobs = [], estimate }, position) => {
    if (cursor === null || !jobs.length) return null;
    // The anchor already covers the first set's first job.
    if (!position && jobs.length === 1) return cursor;
    if (!estimate) return (cursor = null);
    cursor += (position ? estimate.firstMs : 0) + (jobs.length - 1) * estimate.nextMs;
    return cursor;
  });
  return { ends, ahead };
}

export async function galleryJob(
  this: McpMedia,
  jobId: string,
  owner = "",
  options: JobOptions = {},
): Promise<Job> {
  // Settings name the profile for the result's header.
  const { items = [] }: { items?: MediaItem[] } = await this.request(
    "GET",
    `/api/gallery/jobs/${encodeURIComponent(jobId)}?settings=1`,
    undefined,
    owner,
    options,
  );
  this.noteNumbers(items);
  const outputs = new Map<number, JobOutput>();
  let kind: MediaKind | undefined, profileId: string | undefined, prompt: string | undefined;
  for (const item of items) {
    const index = outputIndex(item);
    if (
      item.jobId === jobId &&
      item.status === "done" &&
      index >= 0 &&
      index < 1000 &&
      mcpOutputPath(item.url)
    ) {
      outputs.set(index, {
        url: item.url,
        rating: item.rating || "unrated",
        galleryItemId: item.id,
        caption: item.resultSet?.caption,
      });
      kind = item.type;
      profileId ||= item.settings?.profileId as string | undefined;
      prompt ||= item.prompt;
    }
  }
  return outputs.size
    ? {
        status: "done",
        kind,
        profileId,
        ...(prompt ? { prompt } : {}),
        outputs: Array.from(
          { length: Math.max(...outputs.keys()) + 1 },
          (_, index) => outputs.get(index) || {},
        ),
      }
    : { status: "missing", outputs: [] };
}

export async function job(
  this: McpMedia,
  owner: string,
  jobId: string,
  seconds = 0,
  { signal, credential, interval = 2000 }: JobOptions = {},
): Promise<Job> {
  this.own(owner, jobId);
  const deadline = Date.now() + seconds * 1000;
  while (true) {
    if (signal?.aborted) throw aborted();
    let job: Job = await this.request(
      "GET",
      `/api/jobs/${encodeURIComponent(jobId)}`,
      undefined,
      owner,
      {
        signal,
        credential,
      },
    );
    if (job.status === "missing" || finished.has(job.status)) {
      // A subsequently deleted output is revoked even while its terminal job remains cached.
      const visible = await this.galleryJob(jobId, owner, { signal, credential });
      job =
        job.status === "missing"
          ? visible
          : {
              ...job,
              outputs: visible.outputs,
              kind: visible.kind || job.kind,
              profileId: visible.profileId,
              ...(visible.prompt ? { prompt: visible.prompt } : {}),
            };
    }
    // A cloud video job refused for authorisation or quota reads as such, and pauses further cloud video.
    if (
      job.provider === "cliproxyapi" &&
      job.kind === "video" &&
      job.status === "failed" &&
      this.noteCloudRefusal(
        `${job.error || ""} ${JSON.stringify(job.failure || "")}`,
        Date.parse(job.updatedAt ?? ""),
      )
    )
      job = { ...job, error: cloudQuotaMessage, cloudQuota: true };
    if (terminal.has(job.status) || Date.now() >= deadline || this.stopping.signal.aborted)
      return job;
    // A client Stop or disconnect ends only this wait; the generation itself keeps running.
    // Shutting down ends it too, with the job as last read: the server no longer takes the next read.
    await pause(
      Math.min(interval, deadline - Date.now()),
      signal ? AbortSignal.any([signal, this.stopping.signal]) : this.stopping.signal,
    ).catch((error) => {
      if (signal?.aborted || !this.stopping.signal.aborted) throw error;
    });
    if (this.stopping.signal.aborted) return job;
  }
}

/**
 * These jobs as last read, each waited for together until `seconds` from now unless Studio
 * expects it later or other work runs first, and whether each has ended (`done`).
 */
export async function settle(
  this: McpMedia,
  owner: string,
  jobIds: readonly string[],
  seconds: number,
  { signal }: Pick<JobOptions, "signal"> = {},
) {
  const deadline = Date.now() + seconds * 1000;
  return new Map(
    await Promise.all(
      jobIds.map(async (id) => {
        let job = await this.job(owner, id, 0, { signal });
        const left = deadline - Date.now();
        if (
          !terminal.has(job.status) &&
          left > 0 &&
          !((job.ahead ?? 0) > 0) &&
          !(Number(job.progress?.endsAt) - Date.now() > left)
        )
          job = await this.job(owner, id, left / 1000, { signal });
        return [id, { ...job, done: terminal.has(job.status) }] as const;
      }),
    ),
  );
}
