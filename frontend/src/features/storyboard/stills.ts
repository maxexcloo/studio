import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";

const underWay = (job?: { status: string }) =>
  !!job && ["queued", "running", "cancelling"].includes(job.status);
/** Whether a shot's next still is being made. */
export const making = (s: StoryboardShot) => underWay(s.job);
/** Whether its next clip is. */
export const filming = (s: StoryboardShot) => underWay(s.clipJob);
/** Whether it has no still that matches it, nor one being made. */
const lacking = (s: StoryboardShot) => !making(s) && (!s.still || s.stale);
/** Whether its still waits to be looked at. */
export const unseen = (s: StoryboardShot) => !!s.still && !s.approved && !s.stale && !making(s);

/** The one thing a storyboard with shots needs next; `drawing` and `filming` are Studio's to finish. */
export function nextStep(b: StoryboardStoryboard) {
  const shots = b.shots ?? [];
  if (!shots.length) return undefined;
  if (shots.some(lacking)) return "stills";
  if (shots.some(unseen)) return "review";
  if (shots.some(making)) return "drawing";
  if (shots.some((s) => !filming(s) && (!s.clip || s.clipStale))) return "video";
  if (shots.some(filming) || b.joining) return "filming";
  return b.video && !b.videoStale ? "watch" : "video";
}

/** How many shots' stills are approved, such as "2 of 6 Approved". */
export const approvedOf = (shots: StoryboardShot[]) =>
  `${shots.filter((s) => s.approved).length} of ${shots.length} Approved`;

/** Whether a shot has gone on from its approved still to a clip, made or on its way. */
export const filmed = (s: StoryboardShot) => s.approved && !!(s.clip || s.clipJob);
