import type { MediaKind } from "./media.ts";
import type { VideoPreference } from "./resolution.ts";
import { titleCase } from "./titles.ts";

/** The most LoRAs a stack runs: a loader holds up to this many (rgthree stacks and Radiance take 4). */
export const maxLoras = 8;
/** What a LoRA does to a picture, as the catalogue classifies it. */
export const loraTypes = ["slider", "style", "character", "concept"] as const;
/** How a LoRA runs: an optional effect, or part of a recipe (an acceleration adapter, a supporting file). */
export const loraRoles = ["effect", "acceleration", "supporting"] as const;

export function activeLora(item: { enabled?: unknown; strength?: unknown } | null | undefined) {
  return (
    Boolean(item) &&
    item?.enabled !== false &&
    item?.strength !== 0 &&
    !(typeof item?.strength === "string" && item.strength.trim() && Number(item.strength) === 0)
  );
}

export function loraTriggerWords(
  item: { name: string; enabled?: boolean; strength?: number; triggers?: boolean | string[] },
  info?: { title?: string; type?: string; triggers?: string[] },
): string[] {
  if (!activeLora(item) || item.triggers === false) return [];
  const words = info?.triggers || [];
  const chosen = Array.isArray(item.triggers)
    ? new Set(item.triggers.map((word) => word.toLowerCase()))
    : null;
  if (chosen) return words.filter((word) => chosen.has(word.toLowerCase()));
  const slider = info?.type
    ? info.type === "slider"
    : /slider/i.test(`${item.name} ${info?.title || ""}`);
  return slider && words.length === 2 ? [words[Number(item.strength) < 0 ? 1 : 0]] : words;
}
/**
 * A LoRA's coarse job, so two that do the same one are never stacked: a speed adapter, an
 * enhancer (realism, detail, skin) or a style. Characters, concepts and anything else have none.
 * Read from its catalogue type and role, else keywords in its file name, title and tags.
 */
export function loraJob(
  name: string,
  info?: { role?: string; tags?: string[]; title?: string; type?: string },
) {
  if (info?.type === "character" || info?.type === "concept") return undefined;
  const words = [name, info?.title, ...(info?.tags ?? [])].join(" ").toLowerCase();
  if (
    info?.role === "acceleration" ||
    /lightning|turbo|hyper(?!real)|lcm|distill|\d+-?steps?\b/.test(words)
  )
    return "speed";
  if (/realis|detail|skin|enhanc|quality/.test(words)) return "enhancer";
  if (info?.type === "style" || /\bstyle/.test(words)) return "style";
  return undefined;
}
/** MCP's speed tiers (backend/mcp/tiers.ts `tierOf`) as people read them. */
export const tierNames: Readonly<Record<string, string>> = Object.freeze({
  turbo: "Super Fast",
  fast: "Fast",
  standard: "Standard",
  quality: "Quality",
});
/** The backends one profile can run on, by name; a combined profile keeps each one's graph and settings in `studio.backends`. */
export const profileBackendLabels: Readonly<Record<string, string>> = Object.freeze({
  comfyui: "ComfyUI",
  radiance: "Radiance",
});

/**
 * The backend a combined profile's run uses, which Studio picks rather than the person: its default,
 * unless the run has references the default takes none of; then the first backend that does. A run
 * with LoRAs leaves Radiance for ComfyUI unless its Radiance backend has a model for LoRA runs
 * (`loras`): Radiance 2's IQ8R models take no adapters.
 */
export function runBackend(
  backends: readonly { id: string; references?: number; loras?: boolean }[],
  fallback: string,
  references: boolean,
  loras = false,
): string {
  if (
    loras &&
    fallback === "radiance" &&
    !backends.find((option) => option.id === "radiance")?.loras &&
    backends.some((option) => option.id === "comfyui")
  )
    return "comfyui";
  if (!references || backends.find((option) => option.id === fallback)?.references !== 0)
    return fallback;
  return backends.find((option) => option.references)?.id || fallback;
}

interface CombinedProfile<P> {
  backend?: string;
  backendOptions?: readonly { id: string; ready?: boolean; reason?: string; profile?: P }[];
  availability?: unknown;
  failing?: unknown;
  readiness?: unknown;
  videoPreference?: unknown;
  workerIds?: unknown;
}

/**
 * A combined profile as it runs on `backend`, such as the one a result recorded: that backend's own
 * settings, controls and reference slots, with the listing's backends, workers and readiness.
 */
export function profileOnBackend<P extends CombinedProfile<P>>(
  profile: P | undefined,
  backend?: string,
): P | undefined {
  const option = profile?.backendOptions?.find((option) => option.id === backend);
  if (!profile || !option?.profile) return profile;
  const { availability, backendOptions, failing, readiness, videoPreference, workerIds } = profile;
  return {
    ...option.profile,
    availability,
    backendOptions,
    failing,
    readiness,
    videoPreference,
    workerIds,
    ready: option.ready,
    readyReason: option.reason,
  };
}

/** The profile a run with or without `references` and `loras` uses: its backend's (runBackend). */
export function profileForRun<P extends CombinedProfile<P>>(
  profile: P | undefined,
  references = false,
  loras = false,
): P | undefined {
  return profile?.backend
    ? profileOnBackend(
        profile,
        runBackend(profile.backendOptions || [], profile.backend, references, loras),
      )
    : profile;
}

/** A profile as a run with references uses it: its reference image mode over its own settings. */
export const withReferenceMode = <P extends { imageModes?: { reference?: object } }>(
  profile: P,
) => ({
  ...profile,
  ...profile.imageModes?.reference,
});

/**
 * A profile's reference slots as roles: a slot that `follows` another of its role joins that one's
 * linked stack, which takes as many images as its slots' `max` (1 each) add up to.
 */
export function slotGroups<S extends { id: string; role?: string; follows?: string }>(slots: S[]) {
  const groups: S[][] = [];
  for (const slot of slots) {
    const group = slot.follows
      ? groups.find(
          (items) => items[0].role === slot.role && items.some((item) => item.id === slot.follows),
        )
      : undefined;
    if (group) group.push(slot);
    else groups.push([slot]);
  }
  return groups;
}

/**
 * What a reference slot (`studio.mediaInputs[].kind`) takes: a picture, or on Radiance's H3 a
 * finished Gallery video, sent as a clip with its soundtrack (`video`) or as its sound alone
 * (`audio`).
 */
export type SlotMedia = "image" | "video" | "audio";
export const slotMedia = (slot?: { kind?: string } | null): SlotMedia =>
  slot?.kind === "video" || slot?.kind === "audio" ? slot.kind : "image";
/** The slots every picture path (characters, Animate, frames, uploads) fills. */
export const pictureSlots = <S extends { kind?: string }>(slots: S[] = []) =>
  slots.filter((slot) => slotMedia(slot) === "image");

export const slotCapacity = (group: { max?: number }[]) =>
  group.reduce((total, input) => total + (input.max || 1), 0);

/** What a combined profile shares across its backends; any other field in `studio.backends.<id>` replaces the shared one. */
export const sharedProfileFields: readonly string[] = Object.freeze([
  "id",
  "name",
  "kind",
  "family",
  "uncensored",
  "prompting",
]);

/** A profile name's "·" segments without its backend's, so "Krea 2 · ComfyUI · Fast" keeps "Krea 2" and "Fast". */
export const profileNameParts = (name: string) =>
  String(name)
    .split("·")
    .map((part) => part.trim())
    .filter((part) => part && !Object.hasOwn(profileBackendLabels, part.toLowerCase()));

/**
 * A profile family as LoRAs list it: an imported profile may say "minimax-h3" for "minimax_h3",
 * and FLUX.3 Klein's "flux3_klein" is the "flux3" its adapters name.
 */
/** Liked LoRAs first, then unrated, then disliked: the picker and MCP rank the same way. */
export const loraRatingOrder = (rating?: string | null) =>
  rating === "liked" ? 0 : rating === "disliked" ? 2 : 1;

export const loraFamilyId = (family: unknown) => {
  const id = String(family || "").replaceAll("-", "_");
  return id === "flux3_klein" ? "flux3" : id;
};

const constraintKeys = ["baseModels", "conditionings", "profileIds"] as const;
/** A LoRA publisher's targets within its family; `unlisted: "other"` refuses the rest. */
export type LoraConstraints = Partial<Record<(typeof constraintKeys)[number], string[]>> & {
  unlisted?: string;
};
/** The model that actually runs optional LoRAs when it differs from the profile's base. */
export type LoraBase = { model: string; family: string; accepts: boolean; maxRank?: number };
const basename = (value: unknown) =>
  String(value || "")
    .split(/[\\/]/)
    .pop();

type LoraCompatibilityInfo = { families?: string[]; compatibility?: LoraConstraints };
type LoraCompatibilityProfile = {
  id?: string;
  family?: unknown;
  loraAdapter?: string | null;
  loraBase?: LoraBase | null;
  baseModel?: string;
  model?: string;
  defaults?: { model?: unknown } | Record<string, unknown>;
  recipe?: { conditioning?: string };
};

/**
 * Whether a LoRA suits a profile: "other" (trained for another family, or a variant its publisher
 * excludes) is refused on submit; "unknown" is unverified. Explicit publisher targets refine family
 * compatibility.
 */
export function loraCompatibility(
  info: LoraCompatibilityInfo | null | undefined,
  profile: LoraCompatibilityProfile | null | undefined,
): "fits" | "other" | "unknown" {
  const base = profile?.loraBase;
  if (base?.accepts === false) return "other";
  const family = loraFamilyId(base?.family || profile?.family);
  const knownFamily = Boolean(info?.families?.length && family && family !== "custom");
  if (knownFamily && !info?.families?.some((value) => loraFamilyId(value) === family))
    return "other";
  const constraints = info?.compatibility;
  if (!constraints) return knownFamily ? "fits" : "unknown";
  const model = base?.model || profile?.baseModel || profile?.defaults?.model || profile?.model;
  const context = {
    baseModels: String(model || "").startsWith("custom:") ? "" : basename(model),
    conditionings: profile?.recipe?.conditioning,
    profileIds: profile?.id,
  };
  let unknown = false;
  let matchedTarget = knownFamily;
  for (const key of constraintKeys) {
    if (!Object.hasOwn(constraints, key)) continue;
    if (!context[key]) {
      unknown = true;
      continue;
    }
    const allowed = constraints[key] || [];
    if (
      !allowed.some((value) => (key === "baseModels" ? basename(value) : value) === context[key])
    ) {
      if (constraints.unlisted === "other") return "other";
      unknown = true;
    } else if (key !== "conditionings") matchedTarget = true;
  }
  return unknown || !matchedTarget ? "unknown" : "fits";
}

/**
 * Why submitting refuses a LoRA, or "". Radiance maps a LoRA onto the model's own layout and skips
 * modules it lacks, so a LoRA of the profile's family runs on an unlisted base, but one whose family
 * is unknown could load as a silent no-op.
 */
export function loraRejection(
  info: LoraCompatibilityInfo | null | undefined,
  profile: LoraCompatibilityProfile | null | undefined,
) {
  const fit = loraCompatibility(info, profile);
  if (fit !== "unknown" || profile?.loraAdapter !== "radiance-tags-v1")
    return fit === "other" ? fit : "";
  return loraCompatibility({ families: info?.families }, profile) === "fits" ? "" : fit;
}

/**
 * A LoRA's readable name: its catalogue title, else its file name cleaned up (no folder or
 * extension, spaces for underscores and hyphens, Title Case), so people never read
 * "pawg_krea2.safetensors".
 */
export function loraName(file: string, info?: { title?: unknown } | null) {
  const title = typeof info?.title === "string" ? info.title.trim() : "";
  if (title) return title;
  return String(file || "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(^|\s)([a-z])/g, (_, space, letter) => space + letter.toUpperCase());
}

/**
 * A recorded model no profile names (a file or a removed profile's ID), read as words without its
 * folder, extension, kind, backend or quantisation: "flux1-dev-fp8_e4m3fn.safetensors" reads
 * "Flux1 Dev" and "custom:image-z-image-turbo-fast" "Z Image Turbo Fast".
 */
export function modelKeyName(key: string) {
  const words = (
    key
      .replace(/^custom:/, "")
      .split(/[\\/]/)
      .pop() || key
  )
    .replace(/\.(safetensors|gguf|ckpt|pth?|bin|sft|rad)$/i, "")
    .split(/[-_\s]+/)
    .filter(
      (word) =>
        word &&
        !/^(comfyui|radiance|bf16(dit)?|fp(4|8|16|32)|iq\d+r|i8|nvfp4|mxfp4|e4m3fn|e5m2|scaled|convrot|gguf|nf4|int[48]|w\d+a\d+|q\d(_k)?(_[a-z0-9]+)?)$/i.test(
          word,
        ),
    );
  // A profile ID leads with its namespace and kind (bento-image-…).
  if (key.startsWith("custom:"))
    while (words.length > 1 && /^(bento|image|video)$/i.test(words[0])) words.shift();
  return titleCase(words.join(" ")) || key;
}

type LoraStrengthInfo =
  | {
      title?: string;
      recommendedStrength?: number;
      strengthRange?: { default?: number; min?: number; max?: number; step?: number };
    }
  | undefined;

/**
 * The strengths a LoRA accepts, for every control and check: its published range (lora/policy.ts
 * strengthRange), else 0 to 2 widened to take in its recommendation.
 */
export function loraStrengthRange(info: LoraStrengthInfo) {
  const range = info?.strengthRange;
  if (Number.isFinite(range?.min) && Number.isFinite(range?.max))
    return { min: range!.min!, max: range!.max!, step: range!.step ?? 0.05 };
  const recommended = info?.recommendedStrength ?? range?.default ?? 1;
  return { min: Math.min(0, recommended), max: Math.max(2, recommended), step: 0.05 };
}

/** A LoRA's starting strength: its recommendation, else 1, within its range. */
export function loraDefaultStrength(info: LoraStrengthInfo) {
  const { min, max } = loraStrengthRange(info);
  const wanted = info?.recommendedStrength ?? info?.strengthRange?.default ?? 1;
  return Math.min(max, Math.max(min, wanted));
}

/** Why `strength` can't run for this LoRA, naming its range, or "". */
export function loraStrengthIssue(
  info: LoraStrengthInfo,
  strength: unknown,
  name: unknown = "This LoRA",
) {
  const { min, max } = loraStrengthRange(info);
  return typeof strength === "number" &&
    Number.isFinite(strength) &&
    strength >= min &&
    strength <= max
    ? ""
    : `${info?.title || name} supports strength ${min} to ${max}.`;
}

/**
 * Strengths to compare a LoRA at: its range's ends, its default and up to eight round steps between,
 * never 0 (leaving the LoRA out is its own choice).
 */
export function loraStrengthChoices(info: LoraStrengthInfo) {
  const { min, max } = loraStrengthRange(info);
  const step =
    [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10].find((each) => (max - min) / each <= 8) ?? 10;
  const round = (value: number) => Math.round(value * 100) / 100;
  const values = new Set([min, max, loraDefaultStrength(info)]);
  for (let index = Math.ceil(min / step - 1e-9); index * step <= max + 1e-9; index++) {
    const value = round(index * step);
    if (value >= min && value <= max) values.add(value);
  }
  values.delete(0);
  return [...values].sort((a, b) => a - b);
}

/**
 * Three strengths to compare a LoRA at, spread across its range and including `current`: a quarter
 * of the way in from each end, with `current` in the middle, or replacing the nearer end where it
 * lies beyond it. Fewer where the range offers fewer distinct values.
 */
export function loraStrengthSpread(info: LoraStrengthInfo, current: number) {
  const choices = loraStrengthChoices(info);
  const last = choices.length - 1;
  const low = choices[Math.floor(last / 4)];
  const high = choices[Math.ceil((3 * last) / 4)];
  const spread =
    current <= low
      ? [current, choices[Math.round(last / 2)], high]
      : current >= high
        ? [low, choices[Math.round(last / 2)], current]
        : [low, current, high];
  return [...new Set(spread)];
}

/** A strength sweep's starting picks: without the LoRA, then its default and the choices beside it. */
export function loraStrengthSweep(info: LoraStrengthInfo) {
  const choices = loraStrengthChoices(info);
  const recommended = loraDefaultStrength(info);
  if (recommended === 0) {
    const negative = choices.filter((strength) => strength < 0);
    const positive = choices.filter((strength) => strength > 0);
    if (negative.length && positive.length) return [0, negative.at(-1)!, positive[0]];
    return [0, ...(negative.length ? negative.slice(-3) : positive.slice(0, 3))];
  }
  const at = choices.indexOf(recommended);
  const start = Math.max(0, Math.min(at - 1, choices.length - 3));
  return [0, ...choices.slice(start, start + 3)];
}

/**
 * A provider-backed cloud profile (Grok): it runs at the provider, not on a worker. Access
 * profiles grant these through their Cloud Models feature rather than one by one. Studio picks one
 * by itself only as an account's default: its Images or Videos preference is Cloud, or no local
 * profile can run (model/catalogue.ts withPreferredDefaults).
 */
export const isCloudProfile = (
  profile?: { id?: unknown; family?: string; provider?: string } | null,
) =>
  profile?.provider === "cliproxyapi" ||
  profile?.family === "grok" ||
  /^grok/i.test(String(profile?.id || ""));

export const isCloudVideoProfile = (
  profile?: Parameters<typeof isCloudProfile>[0] & { kind?: string },
) => profile?.kind === "video" && isCloudProfile(profile);

/**
 * What a reference slot (`studio.mediaInputs[].role`) can guide, by name. A slot with one of these
 * roles steers the result rather than being where it starts (`start`, `end` or a plain `reference`),
 * and only these slots may map a `strength` input.
 */
export const guidingRoles: Readonly<Record<string, string>> = Object.freeze({
  style: "Style",
});

export interface Profile {
  id: string;
  label: string;
  displayName?: string;
  kind: MediaKind;
  model: string;
  workflow: string;
  family: string;
  familyName?: string;
  baseModel?: string;
  /** Registered alternate GPU placements of this profile's model. */
  modelAliases?: string[];
  variantLabel?: string;
  recipe?: { modelLabel?: string; label?: string; conditioning?: string };
  workerIds?: string[];
  maxLoras?: number;
  /** How the profile applies optional LoRAs, such as "radiance-tags-v1". */
  loraAdapter?: string | null;
  loraBase?: LoraBase | null;
  provider?: string;
  ready?: boolean;
  availability?: "offline" | "parked";
  uncensored?: boolean;
  /** Drafted by the assistant and not yet approved; only administrators see it. */
  aiDrafted?: boolean;
  /** The provider reported a failed load or the model's recent failure rate is high. */
  failing?: boolean;
  /** A combined profile: the backend it runs on now, and every backend it has. */
  backend?: string;
  backendOptions?: {
    id: string;
    label: string;
    ready?: boolean;
    reason?: string;
    /** How many reference images it takes. */
    references: number;
    /** A Radiance backend with a model for runs with LoRAs, so they stay on it. */
    loras?: boolean;
    profile?: Omit<Profile, "backendOptions">;
  }[];
  /** Why it isn't ready, such as its backend's missing nodes. */
  readyReason?: string;
  defaults: Record<string, string | number>;
  videoPreference?: VideoPreference;
  capabilities: Record<string, boolean>;
  /** What a workflow's text-to-image and with-reference modes change (`defaults` is `generate`'s). */
  imageModes?: Partial<
    Record<
      "generate" | "reference",
      {
        defaults?: Record<string, string | number>;
        capabilities?: Record<string, boolean>;
        loraAdapter?: string | null;
        loraBase?: LoraBase | null;
      }
    >
  >;
  mediaInputs?: {
    id: string;
    /** A picture, or a Gallery video as a clip or its sound (shared/profiles.ts SlotMedia). */
    kind?: SlotMedia;
    label?: string;
    required?: boolean;
    max?: number;
    /** Where it goes (start, end, reference) or what it guides (shared/profiles.ts guidingRoles). */
    role?: string;
    follows?: string;
    /** A guiding slot's strength input, with its range; the default is the graph's saved value. */
    strength?: { min: number; max: number; step: number; default: number };
  }[];
  options?: Record<string, string[]>;
  encoderSlots?: { slot: string; label: string; options: string[]; default: string }[];
  encoderBuiltIn?: boolean;
  aspectPolicy?: "fixed" | "manual" | "reference";
  aspectDefault?: string;
  constraints?: Record<string, { min?: number; max?: number; step?: number; offset?: number }>;
  /** `sizes`: what a model with its own resolutions draws at each (`options.resolutions`). */
  aspectPresets?: {
    label: string;
    w: number;
    h: number;
    sizes?: Record<string, { w: number; h: number }>;
  }[];
  /** Output sizes the model draws itself: "yes" or "maybe" per 2K/4K. */
  native?: Partial<Record<"2k" | "4k", "yes" | "maybe">>;
  /** The family edits with its references; otherwise a reference is an img2img start image. */
  editReferences?: boolean;
  /** The family keeps a character's face across new scenes, so characters go to it first. */
  keepsCharacters?: boolean;
}

export interface Models {
  /** Each family's display name, from the catalogue. */
  familyLabels?: Record<string, string>;
  profiles: Profile[];
  /** The account's defaults, on the side its Images and Videos preferences choose. */
  defaults?: { editModel?: string; imageModel?: string; videoModel?: string };
  /** Why a default runs on the other side from the account's preference. */
  defaultNotes?: Partial<Record<MediaKind, string>>;
  backends?: Record<
    MediaKind | "upscale",
    { configured: boolean; available: boolean; parked?: boolean }
  >;
  workers?: {
    id: string;
    name: string;
    available: boolean;
    /** Not answering because its workloads were stopped on purpose. */
    parked?: boolean;
    /** The Studio workloads serving it, which an administrator can start. */
    workloads?: string[];
    capabilities: string[];
  }[];
}
