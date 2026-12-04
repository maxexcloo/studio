import type { ComposerInput } from "../../../../shared/generation-input";
import type { MediaItem } from "../../../../shared/media";
import { type Profile, profileForRun } from "../../../../shared/profiles.ts";
import { withLength } from "../generation/length.ts";
import { isProfile, takesReferences } from "../generation/payload.ts";

/** Where videos run: the side of Studio's default video model. */
export type VideoSide = "cloud" | "local";

/** A video continues on its own profile unless videos run on Cloud or its profile cannot run. */
export function retainedAnimationProfile(
  profiles: Profile[],
  item: Pick<MediaItem, "type" | "settings" | "model">,
  videos?: VideoSide,
) {
  if (item.type !== "video" || videos === "cloud") return undefined;
  const priorId = String(item.settings?.profileId || "");
  return profiles.find((listed) => {
    const profile = profileForRun(listed, true)!;
    return (
      profile.kind === "video" &&
      profile.ready !== false &&
      !listed.availability &&
      takesReferences(listed) &&
      (priorId ? isProfile(listed, priorId) : listed.model === item.model)
    );
  });
}

/**
 * The reference mode's timing, shared by menu choices, writing and submission: the length the
 * person last chose in Animate, else Studio's configured video length.
 */
export function animationInput(input: ComposerInput, listed: Profile, seconds?: number | null) {
  const profile = profileForRun(listed, true)!;
  const mode = profile.imageModes?.reference;
  const run = { ...profile, capabilities: { ...profile.capabilities, ...mode?.capabilities } };
  const next = { ...input, ...profile.defaults, ...mode?.defaults };
  return withLength(next, run, seconds ?? listed.videoPreference?.videoSeconds);
}
