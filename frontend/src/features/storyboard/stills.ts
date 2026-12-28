import type { StoryboardShot } from "../../api/types.gen";

/** Whether a shot's next still is being made. */
export const making = (s: StoryboardShot) =>
  !!s.job && ["queued", "running", "cancelling"].includes(s.job.status);
/** Whether it has no still that matches it, nor one being made. */
export const lacking = (s: StoryboardShot) => !making(s) && (!s.still || s.stale);
/** Whether its still waits to be looked at. */
export const unseen = (s: StoryboardShot) => !!s.still && !s.approved && !s.stale && !making(s);

/** The one thing a storyboard with shots needs next; nothing once every still is approved. */
export function nextStep(shots: StoryboardShot[]): "make" | "review" | "wait" | undefined {
  if (shots.some(lacking)) return "make";
  if (shots.some(unseen)) return "review";
  return shots.some(making) ? "wait" : undefined;
}

/** How many shots' stills are approved, such as "2 of 6 Approved". */
export const approvedOf = (shots: StoryboardShot[]) =>
  `${shots.filter((s) => s.approved).length} of ${shots.length} Approved`;
