import type { ComposerInput } from "../../../../shared/generation-input";
import type { MediaItem } from "../../../../shared/media";
import {
  type Profile,
  activeLora,
  isCloudProfile,
  profileForRun,
} from "../../../../shared/profiles.ts";
import { isProfile, takesReferences } from "../generation/payload.ts";

/** The LoRAs a result was made with, as its settings recorded them. */
export const enabledLoras = (settings: MediaItem["settings"]) =>
  Array.isArray(settings?.loras)
    ? (settings.loras as ComposerInput["loras"]).filter((lora) => lora?.name && activeLora(lora))
    : undefined;

export function referenceProfilePriority(profile: Profile) {
  const run = profileForRun(profile, true)!;
  if (profile.availability || run.ready === false) return 3;
  if (isCloudProfile(profile)) return 2;
  return run.backend === "radiance" ? 0 : 1;
}

// Distilled and few-step editors barely change an image, so a full model edits first.
const fast =
  /\b(turbo|lightning|hyper|lcm|flash|fast|schnell|distill(ed)?|dmd2?)\b|\b([1-9]|1[0-6])[- ]?steps?\b/i;
const distilled = (profile: Profile) =>
  fast.test(`${profile.displayName || profile.label} ${profile.variantLabel || ""}`);

/**
 * The ready editor for an item: Studio's default edit model when it can, else any local editor before Cloud, then the source's family where its
 * LoRAs can carry over, a full model before a distilled one, the source's family, Radiance before
 * ComfyUI, and the source's own profile.
 */
export function automaticEditProfile(profiles: Profile[], item: MediaItem, defaultId?: string) {
  const priorId = item.settings?.profileId;
  const made = (profile: Profile) =>
    priorId ? isProfile(profile, priorId) : profile.model === item.model;
  const family = profiles.find(made)?.family;
  const loras = Boolean(enabledLoras(item.settings)?.length);
  const rank = (profile: Profile) => {
    const other = Number(!family || profile.family !== family);
    return [
      Number(isCloudProfile(profile)),
      loras ? other : 0,
      Number(distilled(profile)),
      other,
      referenceProfilePriority(profile),
      Number(!made(profile)),
    ];
  };
  const ranked = profiles
    .filter(
      (profile) =>
        profile.kind === item.type &&
        takesReferences(profile) &&
        referenceProfilePriority(profile) < 3,
    )
    .map((profile) => ({ profile, rank: rank(profile) }));
  ranked.sort((left, right) => {
    const index = left.rank.findIndex((value, at) => value !== right.rank[at]);
    return index < 0 ? 0 : left.rank[index] - right.rank[index];
  });
  return (ranked.find(({ profile }) => profile.id === defaultId) ?? ranked[0])?.profile;
}
