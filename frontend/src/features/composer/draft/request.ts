// The request Studio takes for a composer draft.
import type { StoreJobInputInput } from "../../../api/types.gen";
import { seedOf } from "../../../lib/values/seed";
import type { MediaModel } from "../../../queries/models/models";
import {
  aspectOf,
  aspectsFor,
  clipReferences,
  resolutions,
  roleOf,
  slots,
  voiceReferences,
} from "../../models/profile";
import type { Draft } from "./draft";

/** Drops undefined fields, as the JSON request body would. */
const plain = (v: StoreJobInputInput) => JSON.parse(JSON.stringify(v)) as StoreJobInputInput;

/** Studio's request for a draft, with only what the model takes and the draft changed. */
export function request(d: Draft, p: MediaModel, count: number, seconds: number) {
  const video = p.caps.kind === "video";
  const roles = slots(p.caps, d.videoMode).map(roleOf);
  const refs = [
    ...d.references
      .slice(0, roles.length)
      .map((id, i) => ({ id, role: roles[i]! }))
      .filter((r) => r.id),
    ...clipReferences(d, p.caps),
  ];
  if (p.caps.kind === "audio") {
    const voices = voiceReferences(d, p.caps);
    return plain({
      prompt: d.prompt.trim(),
      history: d.history,
      instructions: p.caps.instructions ? d.instructions?.trim() || undefined : undefined,
      voice: p.caps.voice || p.caps.voiceLibrary ? d.voice || undefined : undefined,
      seconds: d.seconds || undefined,
      seed: d.seed ? seedOf(d.seed) : undefined,
      references: voices.length ? voices : undefined,
    });
  }
  if (p.cloud) {
    const [w = 0, h = 0] = d.size.split("x").map(Number);
    return plain({
      prompt: d.prompt.trim(),
      history: d.history,
      enhance: d.enhance,
      enhanceAddOns: d.enhanceAddOns,
      count: !video && count > 1 ? count : undefined,
      // The shape by name, as a size is rounded to the pixels local models take.
      aspect:
        p.aspects && w && h ? aspectOf(w, h, aspectsFor(video ? "video" : "image", p)) : undefined,
      size: d.size || undefined,
      quality: d.quality && p.qualities?.includes(d.quality) ? d.quality : undefined,
      resolution:
        d.resolution && resolutions(p, d).includes(d.resolution) ? d.resolution : undefined,
      sound: video && p.caps.audio && d.sound === false ? false : undefined,
      seconds: video ? seconds || undefined : undefined,
      references: refs.length ? refs : undefined,
    });
  }
  const loras = p.caps.loras ? d.loras.filter((l) => l.enabled) : [];
  return plain({
    prompt: d.prompt.trim(),
    history: d.history,
    negative: p.caps.negative ? d.negative.trim() || undefined : undefined,
    count: video ? undefined : count,
    size: d.size || undefined,
    steps: p.caps.fixedSteps ? undefined : d.steps,
    guidance: d.guidance,
    seed: d.seed ? seedOf(d.seed) : undefined,
    sampler: d.sampler && p.caps.samplers?.includes(d.sampler) ? d.sampler : undefined,
    scheduler: d.scheduler && p.caps.schedulers?.includes(d.scheduler) ? d.scheduler : undefined,
    rebalance:
      d.rebalance !== undefined && p.caps.rebalance?.includes(d.rebalance)
        ? d.rebalance
        : undefined,
    strength: p.caps.strength && refs.length ? d.strength : undefined,
    feather: p.caps.feather && d.mask ? d.feather : undefined,
    background: p.caps.transparent && d.transparent ? "transparent" : undefined,
    speed: p.twoWays && !video ? d.speed || undefined : undefined,
    seconds: video && seconds ? seconds : undefined,
    // A song starts within the video, whose last frame is its length at the card's frame rate.
    guideFrame:
      d.guideFrame && refs.some((r) => r.role === "song")
        ? Math.min(d.guideFrame, Math.round(seconds * (p.caps.length?.fps ?? 0)) || d.guideFrame)
        : undefined,
    loras: loras.length
      ? loras.map(({ name, strength, triggers }) => ({
          name,
          strength,
          triggers,
        }))
      : undefined,
    references: refs.length ? refs : undefined,
    mask: p.caps.inpaint && d.mask ? d.mask : undefined,
    upscaleAfter: !video && d.upscale ? true : undefined,
    upscaleModel: !video && d.upscale ? d.upscaleModel : undefined,
    upscaleSize: !video && d.upscale ? d.upscaleSize : undefined,
    upscaleStrength: !video && d.upscale ? d.upscaleStrength : undefined,
    enhance: d.enhance,
    enhanceAddOns: d.enhanceAddOns,
  });
}
