// The job a submit sends (`POST /api/jobs`): the draft's prompt and changed settings for one model.
// Studio applies the model's Library defaults to anything left unset.
import type { StudioRequest } from "studio-web/types";

import type { Draft, Lora } from "./draft";
import type { Profile } from "./models";
import { placeReferences, referenceSlots } from "./slots";

export type JobBody = StudioRequest<"POST /api/jobs">;
type Fields = Record<string, NonNullable<JobBody["request"]>>;

/** The LoRAs a run uses: enabled ones, as Radiance's "name:strength". */
export const activeLoras = (loras: Lora[]) => loras.filter((lora) => lora.enabled);

/** The trigger words a LoRA adds: all of its words, none, or those chosen. */
export function loraTriggers(lora: Lora, words: string[] = []) {
  return lora.triggers === true ? words : lora.triggers === false ? [] : lora.triggers;
}

/**
 * The prompt as sent: the typed prompt and, after it, the active LoRAs' trigger words it doesn't
 * already say. The draft's prompt is never changed.
 */
export function promptWithTriggers(prompt: string, loras: Lora[], words: Map<string, string[]>) {
  const said = prompt.toLowerCase();
  const missing = [
    ...new Set(activeLoras(loras).flatMap((lora) => loraTriggers(lora, words.get(lora.name)))),
  ].filter((word) => word.trim() && !said.includes(word.toLowerCase()));
  return missing.length ? [prompt.trim(), ...missing].join(", ") : prompt;
}

/** The cloud plugin's request: the prompt, size and quality, and a clip's duration. */
function cloudBody(draft: Draft, profile: Profile): JobBody {
  const { quality, seconds, size } = draft.settings;
  return {
    kind: `cloud.${profile.kind}`,
    model: profile.id,
    request: {
      prompt: draft.prompt,
      ...(size && { size }),
      ...(quality && { quality }),
      ...(profile.kind === "video" && seconds && { duration: seconds }),
    },
  };
}

/** The draft's mask, while the model inpaints and the masked picture is the first reference. */
export function maskFor(
  draft: Pick<Draft, "mask" | "references" | "videoMode">,
  profile: Profile | undefined,
) {
  const first = placeReferences(draft.references, referenceSlots(profile, draft.videoMode))
    .placed[0];
  return profile?.inpaint && draft.mask && first?.id === draft.mask.id
    ? draft.mask.data
    : undefined;
}

/** One model's job for the draft; `words` holds each LoRA's trigger words from its catalogue. */
export function jobBody(draft: Draft, profile: Profile, words: Map<string, string[]>): JobBody {
  if (profile.cloud) return cloudBody(draft, profile);
  const { background, n, negative_prompt, quality, sampler, seconds, ...rest } = draft.settings;
  const request: Fields = { ...rest };
  if (negative_prompt?.trim()) request.negative_prompt = negative_prompt;
  if (sampler && profile.samplers.includes(sampler)) request.sampler = sampler;
  if (profile.kind === "video") {
    // Radiance makes one clip a request and reads its length as text.
    if (seconds) request.seconds = String(seconds);
  } else {
    if (n) request.n = n;
    if (quality) request.quality = quality;
    if (background) request.background = background;
  }
  const loras = activeLoras(draft.loras);
  if (loras.length) request.loras = loras.map((lora) => `${lora.name}:${lora.strength}`);
  const { placed } = placeReferences(draft.references, referenceSlots(profile, draft.videoMode));
  if (placed.length)
    request.referenceIds =
      profile.kind === "image"
        ? placed.map((reference) => reference.id)
        : placed.map(({ id, role }) => ({ id, role }));
  const mask = maskFor(draft, profile);
  if (mask) request.mask = mask;
  request.prompt = promptWithTriggers(draft.prompt, draft.loras, words);
  return {
    kind: profile.kind,
    model: profile.id,
    request,
    ...(draft.parentId && {
      parentId: draft.parentId,
      ...(draft.action && { action: draft.action }),
    }),
  };
}
