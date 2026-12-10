import { type Profile, readsNegative } from "studio-web";
// The job a submit sends (`POST /api/jobs`): the draft's prompt and changed settings for one model.
// Studio applies the model's Library defaults to anything left unset.
import type { StudioRequest } from "studio-web/types";

import type { Draft, Lora } from "./draft";
import { placeReferences, referenceSlots } from "./slots";

export type JobBody = StudioRequest<"POST /api/jobs">;
type Fields = Record<string, NonNullable<JobBody["request"]>>;

/** The LoRAs a run uses: enabled ones, as Radiance's "name:strength". */
export const activeLoras = (loras: Lora[]) => loras.filter((lora) => lora.enabled);

/** The trigger words a LoRA adds: all of its words, none, or those chosen. */
export function loraTriggers(lora: Lora, words: string[] = []) {
  return lora.triggers === true ? words : lora.triggers === false ? [] : lora.triggers;
}

/** The cloud plugin's request: the prompt, size, a quality the model offers and a clip's duration. */
function cloudBody(draft: Draft, profile: Profile): JobBody {
  const { quality, seconds, size } = draft.settings;
  return {
    kind: profile.kind,
    provider: "cloud",
    model: profile.id,
    request: {
      prompt: draft.prompt,
      ...(size && { size }),
      ...(quality && profile.qualities?.includes(quality) && { quality }),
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

/**
 * One model's job for the draft. Studio adds the LoRAs' trigger words as the job runs: all of
 * them, unless `loraTriggers` names the ones chosen.
 */
export function jobBody(draft: Draft, profile: Profile): JobBody {
  if (profile.cloud) return cloudBody(draft, profile);
  const { background, n, negative_prompt, quality, sampler, seconds, ...rest } = draft.settings;
  const { num_inference_steps, ...others } = rest;
  const request: Fields = { ...others };
  if (num_inference_steps && !profile.fixedSteps) request.num_inference_steps = num_inference_steps;
  if (negative_prompt?.trim() && readsNegative(profile, draft.settings))
    request.negative_prompt = negative_prompt;
  if (sampler && profile.samplers.includes(sampler)) request.sampler = sampler;
  if (profile.kind === "video") {
    // Radiance makes one clip a request and reads its length as text.
    if (seconds) request.seconds = String(seconds);
  } else {
    if (n) request.n = n;
    if (quality && !profile.fixedSteps) request.quality = quality;
    if (background && profile.transparent) request.background = background;
  }
  const loras = activeLoras(draft.loras);
  if (loras.length) request.loras = loras.map((lora) => `${lora.name}:${lora.strength}`);
  const chosen = loras.filter((lora) => lora.triggers !== true);
  if (chosen.length)
    request.loraTriggers = Object.fromEntries(
      chosen.map((lora) => [lora.name, lora.triggers === false ? [] : lora.triggers]),
    );
  const { placed } = placeReferences(draft.references, referenceSlots(profile, draft.videoMode));
  if (placed.length)
    request.referenceIds =
      profile.kind === "image"
        ? placed.map((reference) => reference.id)
        : placed.map(({ id, role }) => ({ id, role }));
  const mask = maskFor(draft, profile);
  if (mask) request.mask = mask;
  request.prompt = draft.prompt;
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
