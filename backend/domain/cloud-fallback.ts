import {
  isCloudProfile,
  pictureSlots,
  profileForRun,
  withReferenceMode,
} from "../../shared/profiles.ts";
import type { FallbackFrom, GenerationInput } from "../../shared/queue.ts";
import { savedVideoLength } from "../mcp/controls.js";
import { chooseProfile } from "../mcp/tiers.js";
import { referenceImageSize } from "./generation-defaults.ts";

type Reference = { assetId?: string; slot?: string };
type LocalProfile = NonNullable<Parameters<typeof referenceImageSize>[0]> & {
  id: string;
  model?: string;
  workflow?: string;
  provider?: string;
  family?: string;
  availability?: string;
  ready?: boolean;
  backend?: string;
  backendOptions?: { id: string; profile?: LocalProfile; ready?: boolean }[];
  imageModes?: { reference?: object };
  mediaInputs?: { id: string; role?: string; kind?: string }[];
  capabilities?: { sound?: boolean };
};

const referencesOf = (input: GenerationInput) =>
  (Array.isArray(input.referenceAssets)
    ? (input.referenceAssets as (Reference | null)[])
    : []
  ).filter((item): item is Reference => Boolean(item?.assetId));

/**
 * The local profile a cloud job the provider refused continues on, from the account's `profiles`:
 * Where Work Runs' default for its kind (the edit model for an image with references) where it
 * runs locally, else the usual pick (mcp/tiers.js) among local profiles that can run now and take
 * its references. None when no local profile can.
 */
export function localFallbackProfile<P extends LocalProfile>(
  input: GenerationInput,
  profiles: P[],
  defaults: { editModel?: string; imageModel?: string; videoModel?: string } = {},
): P | undefined {
  const kind = input.kind === "video" ? "video" : "image";
  const references = referencesOf(input).length;
  const local = profiles.filter(
    (profile) =>
      profile.kind === kind &&
      !isCloudProfile(profile) &&
      profile.ready !== false &&
      profile.availability !== "offline" &&
      profile.availability !== "parked",
  );
  if (!local.length) return;
  const edit = references && kind === "image" ? defaults.editModel : "";
  const defaultId = local.some((profile) => profile.id === edit) ? edit : defaults[`${kind}Model`];
  try {
    return chooseProfile(local, { kind, references, defaultId });
  } catch {
    return undefined;
  }
}

/**
 * The refused cloud input as `profile` runs it: the same prompt (the one typed, where the
 * assistant softened it for the provider), seed, count and references, its shape at the local
 * profile's size and its length within the profile's limits. `fallbackFrom` records the cloud
 * model and why it refused.
 */
export function localFallbackInput(
  input: GenerationInput,
  profile: LocalProfile,
  fallbackFrom: FallbackFrom,
): GenerationInput {
  const {
    duration,
    height,
    model: _model,
    modelName: _modelName,
    profileBackend: _profileBackend,
    profileName: _profileName,
    quality: _quality,
    refusedPrompt,
    resolution: _resolution,
    resolutionTier: _resolutionTier,
    sound,
    tiledDecode: _tiledDecode,
    width,
    workflow: _workflow,
    ...kept
  } = input;
  const references = referencesOf(input);
  const backend = profileForRun(profile, references.length > 0, false)!;
  const run = references.length ? withReferenceMode(backend) : backend;
  // A last frame keeps its end slot where the profile has one; the rest fill its slots in order.
  const slots = pictureSlots(run.mediaInputs || []);
  const end = slots.find((slot) => slot.role === "end");
  const open = slots.filter((slot) => slot !== end);
  const ordered = [
    ...references.filter((item) => item.slot !== "end"),
    ...references.filter((item) => item.slot === "end"),
  ];
  const referenceAssets = ordered.map((item) => ({
    ...item,
    slot: (item.slot === "end" && end ? end : open.shift() || end)?.id,
  }));
  return {
    ...run.defaults,
    ...kept,
    kind: run.kind,
    prompt: refusedPrompt || input.prompt,
    profileId: profile.id,
    model: profile.model,
    workflow: profile.workflow,
    referenceAssets,
    ...referenceImageSize(run, { width, height }),
    ...(run.kind === "video" ? savedVideoLength(run, Number(duration)) : {}),
    ...(sound === false && run.capabilities?.sound ? { sound } : {}),
    fallbackFrom,
  };
}
