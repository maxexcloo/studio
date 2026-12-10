import { type Profile, readsNegative } from "studio-web";
// The job a submit sends (`POST /api/jobs`): the draft's prompt and changed settings for one model.
// Studio applies the model's Library defaults to anything left unset.
import type { StudioRequest } from "studio-web/types";

import type { Draft, Lora } from "./draft";
import { placeReferences, referenceSlots } from "./slots";

export type JobBody = StudioRequest<"POST /api/jobs">;

/** The LoRAs a run uses: enabled ones. */
export const activeLoras = (loras: Lora[]) => loras.filter((lora) => lora.enabled);

/** A LoRA as a job takes it, with the trigger words chosen unless it adds all of them. */
export const loraInput = ({ name, strength, triggers }: Lora) => ({
  name,
  strength,
  ...(triggers !== true && { triggers: triggers === false ? [] : triggers }),
});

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
      ...(profile.kind === "video" && seconds && { seconds }),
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
 * them, unless a LoRA names the ones chosen.
 */
export function jobBody(draft: Draft, profile: Profile): JobBody {
  if (profile.cloud) return cloudBody(draft, profile);
  const s = draft.settings;
  const request: JobBody["request"] = {
    ...(s.guidance_scale !== undefined && { guidance: s.guidance_scale }),
    ...(s.seed !== undefined && { seed: s.seed }),
    ...(s.size && { size: s.size }),
  };
  if (s.upscaleAfter) request.upscaleAfter = true;
  if (s.num_inference_steps && !profile.fixedSteps) request.steps = s.num_inference_steps;
  if (s.negative_prompt?.trim() && readsNegative(profile, s)) request.negative = s.negative_prompt;
  if (s.sampler && profile.samplers.includes(s.sampler)) request.sampler = s.sampler;
  if (profile.kind === "video") {
    if (s.seconds) request.seconds = s.seconds;
  } else {
    if (s.n) request.count = s.n;
    if (s.quality && !profile.fixedSteps) request.quality = s.quality;
    if (s.background && profile.transparent) request.background = s.background;
  }
  const loras = activeLoras(draft.loras);
  if (loras.length) request.loras = loras.map(loraInput);
  const { placed } = placeReferences(draft.references, referenceSlots(profile, draft.videoMode));
  if (placed.length) request.references = placed.map(({ id, role }) => ({ id, role }));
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
