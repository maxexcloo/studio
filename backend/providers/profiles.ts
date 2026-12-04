import sharp from "sharp";

import { activeLora } from "../../shared/profiles.ts";
import type { GenerationInput } from "../../shared/queue.ts";
import {
  grokPinnedResolutions,
  grokVideoAspects,
  grokVideoDefaultResolution,
} from "../../shared/resolution.ts";
import type { RouteAccount } from "../domain/direct-route.ts";
import { modelOf } from "../domain/queue.ts";
import type { OwnedJob } from "../domain/store.ts";
import type { ModelProfile, buildProfile } from "../model/models.ts";
import { CliProxyMedia, type CloudRequest } from "./cliproxy.ts";

type Value = Record<string, any>;
// Discovery publishes no resolution schemas; an unlisted model takes the provider's default.
const resolutions: Record<string, string[]> = {
  "grok-imagine-image": [],
  "grok-imagine-image-2.0": ["1k", "2k"],
  "grok-imagine-image-quality": [],
  "grok-imagine-video": grokPinnedResolutions,
  "grok-imagine-video-1.5": [...grokPinnedResolutions, "1080p"],
  "grok-imagine-video-1.5-lite": [...grokPinnedResolutions, "1080p"],
};
// Grok Imagine Image 2.0's quality; Auto is low for generation and medium for edits.
const qualities: Record<string, string[]> = { "grok-imagine-image-2.0": ["auto", "low", "medium"] };
// Video 1.5 and its Lite tier make sound unless asked not to; only 1.5 pins a last frame.
const takesSound = (model: string) => model.startsWith("grok-imagine-video-1.5");
const takesLastFrame = (model: string) => model === "grok-imagine-video-1.5";
// The size a model draws for each ratio at each of its resolutions, where known. xAI publishes
// none; Grok Imagine Image 2.0's are Runware's model schema, matching sizes returned by xAI.
const nativeSizes: Record<string, Record<string, Record<string, [number, number]>>> = {
  "grok-imagine-image-2.0": {
    "1:1": { "1k": [1024, 1024], "2k": [2048, 2048] },
    "16:9": { "1k": [1280, 720], "2k": [2816, 1584] },
    "9:16": { "1k": [720, 1280], "2k": [1584, 2816] },
    "4:3": { "1k": [1152, 864], "2k": [2368, 1776] },
    "3:4": { "1k": [864, 1152], "2k": [1776, 2368] },
    "3:2": { "1k": [1248, 832], "2k": [2496, 1664] },
    "2:3": { "1k": [832, 1248], "2k": [1664, 2496] },
  },
};
/**
 * Presets of the exact ratios as the size chip lists them: the model's own 1K size, with its size
 * per resolution, where known; else about a megapixel.
 */
export function aspectPresets(model: string) {
  const aspects = model.startsWith("grok-imagine-video")
    ? grokVideoAspects
    : Object.keys(nativeSizes[model] || {});
  return aspects.map((label) => {
    const known = nativeSizes[model]?.[label];
    const [x, y] = label.split(":").map(Number);
    const scale = Math.round(Math.sqrt((1024 * 1024) / (x * y)));
    const [w, h] = known?.["1k"] || [x * scale, y * scale];
    const sizes =
      known && Object.fromEntries(Object.entries(known).map(([tier, [w, h]]) => [tier, { w, h }]));
    return { label, value: `${w}x${h}`, w, h, ...(sizes ? { sizes } : {}) };
  });
}
// Longest reference edge sent to the provider, which works at 1080p or 2k at most.
const referenceEdge = 2048;
interface ProfileOptions {
  provider: CliProxyMedia;
  workflows(): Value[];
  buildProfile: typeof buildProfile;
  accountForOwner(id: string): RouteAccount;
  mayUseProfile(account: RouteAccount, profile: ModelProfile): boolean | undefined;
  reference(account: RouteAccount, id: string): Promise<Uint8Array>;
  composePrompt(workflow: Value, prompt: string): string;
  environment?: NodeJS.ProcessEnv;
}

/** Retains configured profile IDs while executing single Grok nodes directly. */
export function studioCloudProfiles(options: ProfileOptions) {
  const environment = options.environment || process.env;
  const supported = (workflow: Value) =>
    [workflow, ...(Object.values(workflow.imageModes || {}) as Value[])].every((mode) => {
      const nodes = Object.values(mode.graph || {}) as Value[];
      return nodes.length === 1 && nodes[0].class_type === "GrokMedia";
    });
  const workflowFor = (id: string) =>
    options.workflows().find((workflow) => workflow.profileId === id && supported(workflow));
  async function profiles(checkedWorkflowsForCatalogue?: Value[]): Promise<ModelProfile[]> {
    const advertised = await options.provider.models();
    return (checkedWorkflowsForCatalogue ?? options.workflows())
      .filter(supported)
      .flatMap((workflow) => {
        const node = Object.values(workflow.graph)[0] as Value;
        const kind = workflow.kind;
        const prefix = kind === "video" ? "grok-imagine-video" : "grok-imagine-image";
        const model =
          workflow.defaults.model ||
          node.inputs.model ||
          environment[`STUDIO_CLIPROXYAPI_${kind.toUpperCase()}_MODEL`] ||
          advertised.find((id) => id === prefix || id.startsWith(prefix + "-"));
        if (!advertised.includes(model)) return [];
        const configuredDefaults = Object.fromEntries(
          Object.entries(workflow.defaults).filter(([, value]) => value !== undefined),
        );
        // The graph's seed is only a placeholder: a draft starts on a random seed, as elsewhere.
        const { seed: _seed, ...inputs } = node.inputs;
        const defaults = {
          width: 1024,
          height: 1024,
          count: 1,
          duration: 6,
          ...(kind === "video" ? { resolution: grokVideoDefaultResolution } : {}),
          ...inputs,
          ...configuredDefaults,
          model,
        };
        return [
          {
            ...options.buildProfile({
              ...workflow,
              kind,
              family: workflow.family,
              id: workflow.profileId,
              label: workflow.name,
              model: workflow.profileId,
              baseModel: model,
              workflow: workflow.profileId,
              defaults,
              aspectPolicy: kind === "video" ? "reference" : workflow.aspectPolicy,
              aspects: resolutions[model]?.length ? aspectPresets(model) : [],
              capabilities: {
                ...workflow.capabilities,
                inpaint: false,
                lora: false,
                sound: takesSound(model),
              },
              // The model's own resolutions, which the size chip offers beside its aspects.
              options: {
                ...workflow.options,
                ...(resolutions[model]?.length ? { resolutions: resolutions[model] } : {}),
                ...(qualities[model] ? { qualities: qualities[model] } : {}),
              },
              imageModes: workflow.imageModes,
            }),
            provider: "cliproxyapi",
            workerIds: [],
            familyName: "Grok",
          },
        ];
      });
  }
  async function resolve(job: Pick<OwnedJob, "input" | "ownerId">): Promise<CloudRequest> {
    const input = job.input as Value;
    const profile = (await profiles()).find((item) => item.id === modelOf(input));
    if (!profile) throw new Error("This cloud model is unavailable from its configured provider.");
    const account = job.ownerId ? options.accountForOwner(job.ownerId) : null;
    if (job.ownerId && (!account || !options.mayUseProfile(account, profile)))
      throw Object.assign(new Error("This account cannot use the selected cloud model."), {
        status: 403,
      });
    const references = (input.referenceAssets || []).filter((item: Value) => item.assetId);
    // A video's "end" slot is its last frame; any other reference is the first frame or the edit.
    const lastFrameId = references.find((item: Value) => item.slot === "end")?.assetId;
    const referenceId = references.find((item: Value) => item.slot !== "end")?.assetId;
    const workflow = workflowFor(profile.id)!;
    const selectedMode =
      workflow.imageModes?.[references.length ? "reference" : "generate"] || workflow;
    const defaults = {
      ...profile.defaults,
      ...Object.fromEntries(
        Object.entries(selectedMode.defaults || {}).filter(([, value]) => value !== undefined),
      ),
    };
    const model = await options.provider.select(
      profile.kind,
      selectedMode.defaults?.model || profile.baseModel,
    );
    if (references.length > (lastFrameId ? 2 : 1))
      throw new Error("This cloud provider accepts one reference image.");
    if (lastFrameId && !takesLastFrame(model))
      throw new Error("Only Grok Imagine Video 1.5 pins a last frame.");
    if (input.inpaint) throw new Error("This cloud model does not support masking.");
    if (input.loras?.some(activeLora)) throw new Error("This cloud model does not support LoRAs.");
    if (input.autoUpscale) throw new Error("Run Upscale after this cloud generation finishes.");
    const prompt = String(input.prompt || "").trim();
    if (!prompt) throw new Error("Enter a prompt.");
    const count = Number(input.count ?? defaults.count);
    if (!Number.isInteger(count) || count < 1 || count > 8)
      throw new Error("Choose between one and eight image outputs.");
    const duration = Number(input.duration ?? defaults.duration);
    if (profile.kind === "video" && (!Number.isInteger(duration) || duration < 1 || duration > 15))
      throw new Error("Video duration must be between 1 and 15 seconds.");
    const prepared = async (id: string) =>
      sharp(await options.reference(account, id))
        .rotate()
        .resize(referenceEdge, referenceEdge, { fit: "inside", withoutEnlargement: true })
        // JPEG keeps the inline request under Grok's body limit, which a 2048 px PNG exceeds.
        .jpeg({ quality: 90 })
        .toBuffer({ resolveWithObject: true });
    let width = Number(input.width ?? defaults.width);
    let height = Number(input.height ?? defaults.height);
    let reference: Uint8Array | undefined;
    let lastFrame: Uint8Array | undefined;
    if (lastFrameId) {
      const { data, info } = await prepared(lastFrameId);
      lastFrame = data;
      ({ width, height } = info);
    }
    if (referenceId) {
      const { data, info } = await prepared(referenceId);
      reference = data;
      // A first frame gives the video its shape.
      if (profile.kind === "video") ({ width, height } = info);
    }
    const allowed = lastFrame ? grokPinnedResolutions : resolutions[model];
    const configuredResolution = String(defaults.resolution ?? "");
    let resolution = String(
      input.resolution ??
        (lastFrame && !allowed.includes(configuredResolution)
          ? grokVideoDefaultResolution
          : configuredResolution),
    );
    if (allowed?.length) {
      resolution ||=
        profile.kind === "video"
          ? grokVideoDefaultResolution
          : Math.max(width, height) > 1280
            ? "2k"
            : "1k";
      if (!allowed.includes(resolution))
        throw new Error(`${model} supports ${allowed.join(", ")} resolution, not ${resolution}.`);
    } else if (allowed && resolution) throw new Error(`${model} has no resolution setting.`);
    // A model without a quality setting ignores one kept from another profile or mode.
    const quality = qualities[model] ? String(input.quality ?? defaults.quality ?? "") : "";
    if (quality && !qualities[model].includes(quality))
      throw new Error(`${model} supports ${qualities[model].join(", ")} quality, not ${quality}.`);
    return {
      kind: profile.kind,
      model,
      prompt: options.composePrompt(selectedMode, prompt),
      width,
      height,
      duration,
      resolution,
      ...(quality ? { quality } : {}),
      count,
      ...(reference ? { reference } : {}),
      ...(lastFrame ? { lastFrame } : {}),
      ...(takesSound(model) && input.sound === false ? { sound: false } : {}),
    };
  }
  return {
    profiles,
    resolve,
    isProfile: (input: GenerationInput) => Boolean(workflowFor(modelOf(input))),
  };
}
