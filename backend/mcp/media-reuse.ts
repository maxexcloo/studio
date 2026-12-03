import sharp from "sharp";

import type { MediaItem } from "../../frontend/src/types.ts";
import {
  activeLora,
  isCloudProfile,
  loraName,
  slotMedia,
  withReferenceMode,
} from "../../shared/profiles.ts";
import { animateProfile, frameSize } from "../domain/animate-profile.ts";
import { profileAspectSize } from "../domain/generation-defaults.ts";
import { imageMimes } from "../domain/reference-names.ts";
import { compatibleLoras } from "../lora/policy.ts";
import type { ModelProfile } from "../model/models.ts";
import { mcpControls, savedVideoLength, videoLength } from "./controls.ts";
import type { GenerateInput } from "./generation-requests.ts";
import type { QueuePlan } from "./generation-results.ts";
import { outputIndex } from "./job-tracking.ts";
import { shortPattern } from "./link-claims.ts";
import type { McpMedia } from "./media.ts";
import { uploadResultPrefix } from "./reference-uploads.ts";
import type { mcpTiers } from "./tiers.ts";

type SavedReference = { assetId: string; slot: string; strength?: number };
type SavedLora = { name: string; strength?: number; enabled?: boolean; triggers?: boolean };
type ReuseSettings = Record<string, unknown> & {
  profileId: string;
  referenceAssets?: (SavedReference | null)[];
  referenceRole?: GenerateInput["reference_role"];
  loras?: SavedLora[];
  audioGuide?: { assetId: string; frame?: number };
  width?: number;
  height?: number;
  duration?: number;
  frames?: number;
  fps?: number;
  steps?: number;
  cfg?: number;
  denoise?: number;
  rebalance?: string;
  sampler?: string;
  scheduler?: string;
  resolution?: string;
  resolutionTier?: string;
};
type ReuseSource = MediaItem & { prompt: string; settings: ReuseSettings; assistant?: unknown };
type PlanArgs = QueuePlan & {
  profile_id: string;
  prompts: string[];
  count: number;
} & Pick<
    GenerateInput,
    | "cfg"
    | "denoise"
    | "guide_audio_asset_id"
    | "guide_frame"
    | "loras"
    | "negative_prompt"
    | "rebalance"
    | "reference_role"
    | "reference_strengths"
    | "sampler"
    | "scheduler"
    | "steps"
  >;
export type ReusePlan = {
  profile: ModelProfile;
  args: PlanArgs;
  tierNote?: string;
  droppedLoras?: string[];
};
type AnimateOptions = {
  tier?: (typeof mcpTiers)[number];
  prompt?: string;
  count?: number;
  where?: "auto" | "local" | "cloud";
  length?: number;
  savedLength?: number | null;
  profile?: ModelProfile | null;
  note?: string;
};

export function uploadHandle(this: McpMedia, owner: string, value: string) {
  const ref = value.trim();
  if (ref.startsWith(uploadResultPrefix)) return ref;
  const prefix = `${this.publicUrl}/mcp/results/`;
  const token = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
  const match = shortPattern.exec(token);
  if (!match || match[2]) return;
  const link = this.rows.link(match[1]);
  if (!link?.item || link.audience !== this.publicUrl) return;
  if (link.owner !== owner)
    throw new Error(
      "This upload belongs to a different Studio account. Connect the account that owns the upload.",
    );
  return `${uploadResultPrefix}${link.item}`;
}
export async function galleryUpload(
  this: McpMedia,
  owner: string,
  ref: string,
  signal?: AbortSignal,
): Promise<MediaItem> {
  const id = ref.slice(uploadResultPrefix.length);
  const { item }: { item?: MediaItem } = await this.request(
    "GET",
    `/api/gallery/items/${encodeURIComponent(id)}`,
    undefined,
    owner,
    { signal },
  );
  if (!item?.uploaded || !item.url || item.status !== "done")
    throw new Error(`No available upload for "${ref}".`);
  return item;
}
/** The gallery record of an owned job's finished output `index`, if there is one. */
export async function finishedOutput(
  this: McpMedia,
  owner: string,
  jobId: string,
  index: number,
  { settings = false, signal }: { settings?: boolean; signal?: AbortSignal } = {},
): Promise<MediaItem | undefined> {
  this.own(owner, jobId);
  const { items = [] }: { items?: MediaItem[] } = await this.request(
    "GET",
    `/api/gallery/jobs/${encodeURIComponent(jobId)}${settings ? "?settings=1" : ""}`,
    undefined,
    owner,
    { signal },
  );
  return items.find((item) => outputIndex(item) === index && item.status === "done");
}
/** A finished, visible output's gallery record with its prompt and settings, for Reuse to run it again or animate it. */
export async function source(
  this: McpMedia,
  owner: string,
  jobId: string,
  index: number,
): Promise<ReuseSource> {
  this.available(await this.job(owner, jobId), index);
  const item = await this.finishedOutput(owner, jobId, index, { settings: true });
  if (!item?.settings?.profileId || !item.prompt)
    throw new Error(
      "This result has no recorded profile or prompt to reuse. Call generate instead.",
    );
  return item as ReuseSource;
}
/** Generate arguments that run a finished output again with its profile and settings; the seed is new. */
export async function rerun(
  this: McpMedia,
  owner: string,
  item: ReuseSource,
  {
    prompt,
    count = 1,
    keepAudioGuide = false,
  }: { prompt?: string; count?: number; keepAudioGuide?: boolean } = {},
): Promise<ReusePlan> {
  const settings = item.settings;
  const base = (await this.profiles(item.type === "video" ? "video" : "image", owner)).find(
    (profile) => profile.id === settings.profileId,
  );
  if (!base)
    throw new Error(
      "The profile behind this result is no longer available to this account. Call generate instead.",
    );
  const recordedReferences = (settings.referenceAssets || []).filter(
    (asset): asset is SavedReference => Boolean(asset?.assetId),
  );
  // The run again takes the controls and limits of the backend Studio routes it to now.
  const selected = this.runProfile(base, {
    references: recordedReferences.length > 0,
    loras: Array.isArray(settings.loras) && settings.loras.some(activeLora),
  });
  // Video and audio slots' Gallery videos go back in their own arguments, in slot order.
  const kindOf = (asset: SavedReference) =>
    slotMedia(selected.mediaInputs?.find((slot) => slot.id === asset.slot));
  const clipIds = (kind: ReturnType<typeof slotMedia>) =>
    recordedReferences.filter((asset) => kindOf(asset) === kind).map(({ assetId }) => assetId);
  const savedReferences = recordedReferences.filter((asset) => kindOf(asset) === "image");
  const references = savedReferences.map(({ assetId }) => assetId);
  const profile = references.length ? withReferenceMode(selected) : selected;
  const controls: ReturnType<typeof mcpControls> & Record<string, unknown> = mcpControls(profile);
  const args: PlanArgs = {
    profile_id: base.id,
    prompts: [prompt || item.prompt],
    count,
    ...(references.length
      ? {
          reference_asset_ids: references,
          reference_slots: savedReferences.map(({ slot }) => slot),
        }
      : {}),
    ...(clipIds("video").length ? { video_reference_ids: clipIds("video") } : {}),
    ...(clipIds("audio").length ? { audio_reference_ids: clipIds("audio") } : {}),
  };
  if (settings.referenceRole && controls.reference_role)
    args.reference_role = settings.referenceRole;
  const strengths = savedReferences.map(({ strength }) =>
    strength !== undefined && Number.isFinite(strength) ? strength : null,
  );
  if (controls.reference_strengths && strengths.some((value) => value !== null))
    args.reference_strengths = strengths;
  if (controls.aspect && (item.width ?? 0) > 0 && (item.height ?? 0) > 0) {
    args.width = item.width;
    args.height = item.height;
  }
  if (item.type === "video") {
    if (keepAudioGuide && settings.audioGuide?.assetId) {
      args.guide_audio_asset_id = settings.audioGuide.assetId;
      args.guide_frame = settings.audioGuide.frame;
    }
    if (settings.duration !== undefined && settings.duration > 0) args.duration = settings.duration;
    if (settings.frames !== undefined && settings.frames > 0) args.frames = settings.frames;
    if (settings.fps !== undefined && settings.fps > 0) args.fps = settings.fps;
  }
  for (const key of ["steps", "cfg", "denoise", "rebalance", "sampler", "scheduler"] as const) {
    const value = settings[key];
    if (
      controls[key] &&
      value !== undefined &&
      value !== "" &&
      (key !== "steps" || Number(value) > 0) &&
      value !== profile.defaults?.[key]
    )
      Object.assign(args, { [key]: value });
  }
  // Provider-native sizes are separate from the output's recorded dimensions.
  const resolutions = controls.resolution?.options;
  if (
    settings.resolution !== undefined &&
    profile.options?.resolutions?.includes(settings.resolution)
  )
    args.resolution = settings.resolution;
  else if (
    settings.resolutionTier !== undefined &&
    Array.isArray(resolutions) &&
    resolutions.includes(settings.resolutionTier)
  )
    args.resolution = settings.resolutionTier;
  if (typeof item.negative === "string" && controls.negative_prompt)
    args.negative_prompt = item.negative;
  const saved = controls.loras
    ? (settings.loras || [])
        .filter((lora) => activeLora(lora) && profile.options?.loras?.includes(lora.name))
        .map(({ name, strength, triggers }) => ({
          name,
          strength,
          ...(triggers === false ? { triggers } : {}),
        }))
    : [];
  // A LoRA for another model family would be refused on submit, so a rerun leaves it out and says so.
  const infos = saved.length ? await this.loraInfos(owner) : {};
  const { loras, droppedNames } = saved.length
    ? compatibleLoras(saved, infos, profile)
    : { loras: [], droppedNames: [] };
  if (loras.length) args.loras = loras;
  return {
    profile: selected,
    args,
    ...(droppedNames.length
      ? { droppedLoras: droppedNames.map((name) => loraName(name, infos[name])) }
      : {}),
  };
}
/** Generate arguments that run a finished output on another profile of its kind, at its proportions and with its references. */
export function retarget(item: ReuseSource, profile: ModelProfile, { count = 1 } = {}): ReusePlan {
  const references = (item.settings?.referenceAssets || [])
    .map((asset) => asset?.assetId)
    .filter(Boolean);
  const args: PlanArgs = {
    profile_id: profile.id,
    prompts: [item.prompt],
    count,
    ...(references.length ? { reference_asset_ids: references } : {}),
  };
  const controls = mcpControls(references.length ? withReferenceMode(profile) : profile);
  if (controls.aspect && (item.width ?? 0) > 0 && (item.height ?? 0) > 0)
    Object.assign(args, profileAspectSize(profile, { aspect: `${item.width}:${item.height}` }));
  return { profile, args };
}
/**
 * Generate arguments that animate a finished image from its first frame, or extend a video from
 * its last (saved joined onto it), with the chosen video profile and `length` in seconds (else a remembered `savedLength` that fits).
 */
export async function animate(
  this: McpMedia,
  owner: string,
  jobId: string,
  index: number,
  item: ReuseSource,
  {
    tier,
    prompt,
    count = 1,
    where = "auto",
    length,
    savedLength,
    profile: named = null,
    note: namedNote = "",
  }: AnimateOptions = {},
): Promise<ReusePlan> {
  let width: number | undefined, height: number | undefined, frame: { id: string };
  if (item.type === "video") {
    // Extend: the video's last frame, as the viewer's Extend takes it.
    ({ width, height } = item);
    ({ asset: frame } = await this.request(
      "POST",
      "/api/reference-assets/from-gallery",
      { galleryItemId: item.id, frame: "last" },
      owner,
    ));
    if (!frame?.id || !((width ?? 0) > 0 && (height ?? 0) > 0))
      throw new Error("Studio could not take this video's last frame.");
    this.adopt(owner, "", { assets: [frame.id] });
  } else {
    const output = await this.download(owner, jobId, index);
    if (!imageMimes.includes(output.mime)) throw new Error("Only image results can be animated.");
    ({ width, height } = await sharp(output.content, {
      limitInputPixels: 80000000,
    }).metadata());
    ({ asset: frame } = await this.uploads.fromBase64(
      owner,
      output.content.toString("base64"),
      `first-frame.${output.mime.split("/")[1]}`,
    ));
  }
  // A named profile picks the video model outright. As in the app, an extension otherwise continues
  // on its video's own model while that runs and is in the pool asked (`where`: auto, local or
  // cloud, which always takes Animate's pick), and anything else takes Animate's own pick.
  const videos = await this.profiles("video", owner);
  const own =
    item.type === "video" &&
    !tier &&
    where !== "cloud" &&
    videos.find(
      (profile) =>
        profile.id === item.settings.profileId &&
        profile.mediaInputs?.length &&
        !(where === "local" && isCloudProfile(profile)) &&
        !["offline", "parked"].includes(profile.availability ?? ""),
    );
  let base = named || own;
  let note = namedNote;
  if (!base) {
    const models = await this.catalogue(owner);
    const choice = animateProfile(videos, {
      defaultId: models.defaults?.videoModel,
      localRunning: models.backends?.video?.available !== false,
      localParked: models.backends?.video?.parked === true,
      tier,
      where,
      prefer: "local",
    });
    base = choice.profile;
    note = "note" in choice && choice.note ? `${choice.note} Tell the user. ` : "";
  }
  if (!(base.mediaInputs || []).some((slot) => slot.kind === "image"))
    throw new Error(
      `${base.label || base.id} takes no starting image, so it cannot animate this result. Pass tier instead, or a profile_id that takes one.`,
    );
  const profile = withReferenceMode(base);
  const args: PlanArgs = {
    profile_id: base.id,
    prompts: [prompt || item.prompt],
    count,
    reference_asset_ids: [frame.id],
    ...(length ? videoLength(profile, length) : savedVideoLength(profile, savedLength)),
  };
  const controls = mcpControls(profile);
  const size = controls.aspect ? frameSize(base, width ?? 0, height ?? 0) : null;
  if (size && (size.width !== profile.defaults?.width || size.height !== profile.defaults?.height))
    Object.assign(args, size);
  return { profile: base, args, tierNote: note };
}
