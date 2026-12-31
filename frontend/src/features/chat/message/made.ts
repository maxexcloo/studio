import type { StoreGallerySet, StoreJob } from "../../../api/types.gen";
import { runTitle } from "../../../queries/jobs/runs";

/** A run a reply made, and the gallery link that shows it. */
export type MadeRun = {
  title: string;
  count: number;
  href: string;
  /** Whether Review deals what it made, as it does all but audio. */
  reviewed: boolean;
};

/**
 * The runs a turn made, in the order they began, of all its chat's: the turn's own, which holds what
 * nobody named, and each its jobs joined under a name the model gave. `audio` says whether the turn
 * asked for audio, for a run whose kind neither its jobs nor its cover, by `kindOf`, shows yet.
 */
export function madeRuns(
  chat: { id: string; title: string },
  turn: string,
  runs: StoreGallerySet[],
  jobs: (StoreJob | undefined)[],
  audio: boolean,
  kindOf: (media: number) => string | undefined,
): MadeRun[] {
  const kinds = new Map<number, string[]>();
  for (const job of jobs)
    if (job?.setId && job.results?.length)
      kinds.set(job.setId, [
        ...(kinds.get(job.setId) ?? []),
        ...job.results.map((result) => result.kind),
      ]);
  return runs
    .filter((run) => run.run === `${chat.id}:${turn}` || kinds.has(run.id))
    .toSorted((a, b) => a.id - b.id)
    .map((run) => {
      const kind = kinds.get(run.id)?.[0] ?? (run.cover && kindOf(run.cover));
      const heard = kind ? kind === "audio" : audio;
      const page = run.hasVideo || heard ? "videos" : "images";
      return {
        title: runTitle(run),
        count: run.members,
        // Audio has no Review.
        reviewed: !heard,
        href: `/${page}?origin=chat&origin-ref=${chat.id}&title=${encodeURIComponent(chat.title)}&set=${run.id}`,
      };
    });
}
