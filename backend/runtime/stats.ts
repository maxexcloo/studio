// Numbers for the About page, Settings › Users and per-profile health, from the queue and gallery.
import { isCloudProfile } from "../../shared/profiles.ts";
import type { Store } from "../domain/store.ts";
import { galleryProfileOutputs } from "../gallery/store.js";

type GalleryStatsItem = {
  status?: string;
  type?: string;
  settings?: { profileId?: unknown };
  model?: unknown;
  jobId?: string;
  id?: string;
  timing?: { runMs?: unknown };
  durationMs?: unknown;
  elapsedMs?: unknown;
};
type OutcomeStore = Pick<Store, "profileOutcomes">;
type ProfileOutput = {
  profileId: string;
  rating: string | null;
  queueMs: number | null;
  runMs: number;
};

/**
 * What these gallery items made: finished outputs, images and videos, the cloud jobs among them
 * and the GPU time of the rest (a run's own time where it is known; older items kept only the time
 * since they were asked for).
 */
export function galleryStats(items: (GalleryStatsItem | null | undefined)[] = []) {
  const done = items.filter((item): item is GalleryStatsItem => item?.status === "done");
  const cloudJobs = new Set<string | undefined>();
  let gpuMs = 0;
  for (const item of done) {
    if (isCloudProfile({ id: item.settings?.profileId || item.model })) {
      cloudJobs.add(item.jobId || item.id);
      continue;
    }
    gpuMs += Number(item.timing?.runMs || item.durationMs || item.elapsedMs) || 0;
  }
  return {
    outputs: done.length,
    images: done.filter((item) => item.type !== "video").length,
    videos: done.filter((item) => item.type === "video").length,
    cloudJobs: cloudJobs.size,
    gpuMs,
  };
}

const dayMs = 86_400_000;
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Completed and failed attempts over 30 days, flagged when at least half of five or more failed in the last week. */
export function recentProfileRuns(store: OutcomeStore, now = Date.now()) {
  return new Map(
    store
      .profileOutcomes(
        new Date(now - 30 * dayMs).toISOString(),
        new Date(now - 7 * dayMs).toISOString(),
      )
      .map(({ profileId, week, weekFailed, ...entry }) => [
        profileId,
        { ...entry, failing: week >= 5 && weekFailed / week >= 0.5 },
      ]),
  );
}

/** Add the saved outputs' ratings and timings. */
export function profileStats(store: OutcomeStore, now = Date.now()) {
  const stats = recentProfileRuns(store, now);
  const feedback = new Map<
    string,
    { liked: number; rated: number; queued: number[]; ran: number[] }
  >();
  const outputs = galleryProfileOutputs(now - 30 * dayMs) as ProfileOutput[];
  for (const { profileId, rating, queueMs, runMs } of outputs) {
    const entry = feedback.get(profileId) || { liked: 0, rated: 0, queued: [], ran: [] };
    if (rating === "liked") entry.liked += 1;
    if (rating === "liked" || rating === "disliked") entry.rated += 1;
    if (queueMs !== null && Number.isFinite(queueMs) && queueMs >= 0) entry.queued.push(queueMs);
    if (runMs > 0) entry.ran.push(runMs);
    feedback.set(profileId, entry);
  }
  const profiles = new Set([...stats.keys(), ...feedback.keys()]);
  return Object.fromEntries(
    [...profiles].map((profileId) => {
      const runs = stats.get(profileId) || { runs: 0, failed: 0, lastAt: "", failing: false };
      const { liked = 0, rated = 0, queued, ran } = feedback.get(profileId) || {};
      return [
        profileId,
        {
          ...runs,
          liked,
          rated,
          ...(queued?.length ? { medianQueueMs: median(queued) } : {}),
          ...(ran?.length ? { medianRunMs: median(ran) } : {}),
        },
      ];
    }),
  );
}
