import {
  activeLora,
  guidingRoles,
  isCloudVideoProfile,
  loraCompatibility,
  loraDefaultStrength,
  loraRatingOrder,
  loraRejection,
  loraStrengthIssue,
  loraStrengthRange,
  maxLoras,
  pictureSlots,
  slotMedia,
} from "../../shared/profiles.ts";
import {
  availableResolutions,
  orderedAspects,
  profileStartingSize,
  resolutionSize,
  resolutions as resolutionTiers,
  selectedResolution,
  videoResolutions,
} from "../../shared/resolution.ts";
import { upscaleQualities } from "../../shared/upscale.ts";
// Which generate arguments a profile lets MCP adjust; fixed controls are never advertised.
import { strengthRange } from "../lora/policy.ts";
import { keptTriggers } from "../lora/prompts.ts";

/** Results per prompt a chat gets unless the user asks for a number. */
export const mcpGenerationCount = 1;
/** Images one batch of a generate call queues: its prompts times count. */
export const maxJobsPerCall = 10;
/** Standard tool and comparison limits, in batches of maxJobsPerCall. */
export const maxSplitJobs = 3 * maxJobsPerCall;
/** Images a generate call can submit across provider-sized runs. */
export const maxGenerationImages = 500;

const fixedRange = (range) =>
  Boolean(range) && Number.isFinite(range.min) && range.min === range.max;
const rangeOf = (range, fallback, fallbackDefault) => {
  const value = {
    ...fallback,
    ...(range && typeof range === "object"
      ? Object.fromEntries(
          ["min", "max", "step"]
            .filter((key) => Number.isFinite(range[key]))
            .map((key) => [key, range[key]]),
        )
      : {}),
  };
  return Number.isFinite(fallbackDefault) ? { ...value, default: fallbackDefault } : value;
};
/** ComfyUI skips the unconditional pass at exactly CFG 1, so a negative prompt has no effect there. */
export const cfgIgnoresNegative = (cfg) =>
  Number.isFinite(Number(cfg)) && Math.abs(Number(cfg) - 1) < 1e-6;

export const providerVideoResolution = (profile) =>
  profile.kind === "video" && Boolean(profile.options?.resolutions?.length);

/** Adjustable generate controls in the order agents should consider them, with ranges, options and defaults. */
export function mcpControls(profile) {
  const caps = profile.capabilities || {};
  const constraints = profile.constraints || {};
  const defaults = profile.defaults || {};
  const options = profile.options || {};
  const canvas = profileStartingSize(profile);
  const controls = {};
  // Sizes are the profile's own presets, as the composer offers them, never a free width and height.
  if (!fixedRange(constraints.width) || !fixedRange(constraints.height)) {
    const presets = orderedAspects(profile.aspectPresets || []);
    const fallback = presets.find(({ w, h }) => w === canvas.width && h === canvas.height)?.label;
    // A model with its own resolutions gives the size it draws at each.
    const size = (item) =>
      item.sizes
        ? Object.entries(item.sizes)
            .map(([tier, { w, h }]) => `${w}×${h} at ${tier.toUpperCase()}`)
            .join(", ")
        : providerVideoResolution(profile)
          ? item.label
          : `${item.w}×${item.h}`;
    controls.aspect = {
      options: Object.fromEntries(presets.map((item) => [item.label, size(item)])),
      ...(fallback ? { default: fallback } : {}),
    };
  }
  const resolutions = options.resolutions?.length
    ? (profile.kind === "video" ? videoResolutions : resolutionTiers).filter((tier) =>
        options.resolutions.some((value) => value.toUpperCase() === tier.toUpperCase()),
      )
    : availableResolutions(profile);
  if (resolutions.length) {
    const choice = canvas.resolution || defaults.resolution;
    const fallback = options.resolutions?.length
      ? resolutions.find((tier) => tier.toUpperCase() === choice?.toUpperCase())
      : (selectedResolution({ ...canvas, resolutionTier: defaults.resolutionTier }, profile) ??
        resolutions.find((tier) => {
          const size = resolutionSize(canvas, tier, profile);
          return size.width === canvas.width && size.height === canvas.height;
        }));
    controls.resolution = {
      options: resolutions,
      ...(fallback ? { default: fallback } : {}),
    };
  }
  controls.count = {
    min: 1,
    max: profile.kind === "video" ? maxJobsPerCall : maxGenerationImages,
    default: mcpGenerationCount,
    note: `prompts × count is at most ${profile.kind === "video" ? maxSplitJobs : maxGenerationImages} per call.`,
  };
  if (caps.seed !== false) controls.seed = { min: 0 };
  if (caps.steps !== false && !fixedRange(constraints.steps))
    controls.steps = rangeOf(constraints.steps, { min: 1 }, defaults.steps);
  const cfgAdjustable = Boolean(caps.cfg) && !fixedRange(constraints.cfg);
  if (cfgAdjustable) controls.cfg = rangeOf(constraints.cfg, { min: 0, max: 100 }, defaults.cfg);
  if (caps.negativePrompt && (cfgAdjustable || !cfgIgnoresNegative(defaults.cfg))) {
    controls.negative_prompt = cfgIgnoresNegative(defaults.cfg)
      ? { note: "Has no effect at cfg 1; set cfg above 1 with it." }
      : {};
  }
  if (caps.denoise)
    controls.denoise = rangeOf(constraints.denoise, { min: 0, max: 1 }, defaults.denoise);
  for (const key of ["rebalance", "sampler", "scheduler"]) {
    const list = options[`${key}s`];
    if (caps[key] && Array.isArray(list) && list.length > 1)
      controls[key] = { options: list, ...(defaults[key] ? { default: defaults[key] } : {}) };
  }
  if (caps.lora !== false && Array.isArray(options.loras) && options.loras.length)
    controls.loras = { max: profile.maxLoras || maxLoras };
  const slots = pictureSlots(profile.mediaInputs);
  for (const kind of ["video", "audio"]) {
    const clips = (profile.mediaInputs || []).filter((slot) => slotMedia(slot) === kind);
    if (clips.length)
      controls[`${kind}_reference_ids`] = {
        max: clips.length,
        note:
          kind === "video"
            ? "Owned finished Gallery video IDs or #results, sent as clips with their sound. Not with a start or end frame."
            : "Owned finished Gallery video IDs or #results whose sound is sent alone. Not with a start or end frame.",
      };
  }
  if (slots.length)
    controls.reference_asset_ids = {
      max: slots.length,
      slots: slots.map((slot) => slot.id),
      // What each slot guides, where the profile names it.
      ...(slots.some((slot) => Object.hasOwn(guidingRoles, slot.role || ""))
        ? { roles: slots.map((slot) => guidingRoles[slot.role] ?? null) }
        : {}),
    };
  if (profile.kind === "image" && caps.inpaint && slots.length) {
    controls.mask_asset_id = { note: "Owned white-on-black PNG mask for the first reference." };
    controls.mask_selection = {
      options: ["subject", "background"],
      note: "Paints the first reference.",
    };
  }
  const strengths = slots.filter((slot) => slot.strength);
  if (strengths.length)
    controls.reference_strengths = {
      slots: Object.fromEntries(
        strengths.map(({ id, strength: { min, max, step, default: fallback } }) => [
          id,
          { min, max, step, default: fallback },
        ]),
      ),
      note: "One per reference_asset_ids entry, in order; only these slots take one.",
    };
  if (slots.length && profile.aspectPolicy === "reference" && !isCloudVideoProfile(profile))
    controls.reference_role = {
      options: ["edit", "reference"],
      note: "Requires reference_asset_ids. edit (the default) draws at the reference's proportions, whatever size is asked; reference only guides, and the asked size applies.",
    };
  const length = profile.kind === "video" && lengthLimits(profile);
  if (length) {
    const value =
      savedVideoLength(profile, profile.videoPreference?.videoSeconds)[length.key] ??
      defaults[length.key];
    controls.length = {
      min: inSeconds(length.min, length.fps),
      ...(Number.isFinite(length.max) && { max: inSeconds(length.max, length.fps) }),
      ...(value > 0 && { default: inSeconds(value, length.fps) }),
      note: "Seconds.",
    };
  }
  if (profile.kind === "video" && caps.sound === true) controls.sound = { default: true };
  if (profile.kind === "image" && caps.transparent === true)
    controls.transparent = { default: false };
  if (profile.kind === "video" && caps.audioGuide === true) {
    controls.guide_audio_asset_id = { note: "An owned Gallery video ID or #result with audio." };
    controls.guide_frame = { default: 0, note: "Negative frames count from the end." };
  }
  if (profile.kind === "image") {
    controls.upscale_quality = {
      options: upscaleQualities,
      note: "Only when the user asks to upscale or enlarge.",
    };
    if (profile.backend !== "radiance")
      controls.face_detail = {
        note: "Requires upscale_quality. With upscale_quality set, it turns on by itself for a full-body person.",
      };
  }
  return controls;
}

/**
 * The generate fields for a video `seconds` long: the profile's duration, or frames at its FPS on
 * the frame grid the worker accepts (counted from the minimum, as backend/validation.ts does, and as
 * the composer's Length chip offers). A length outside the profile's limits is refused with them.
 */
export function videoLength(profile, seconds) {
  const limits = lengthLimits(profile);
  const name = profile.label || profile.id;
  if (profile.kind !== "video") throw new Error("length is for video models.");
  if (!limits) throw new Error(`${name} has a fixed length; leave length out.`);
  const { key, fps, min, max, step, offset } = limits;
  const value = offset + step * Math.round((seconds * fps - offset) / step);
  const time = (count) => `${inSeconds(count, fps)} s`;
  if (value < min || value > max)
    throw new Error(
      `${name} makes ${time(min)}${Number.isFinite(max) ? ` to ${time(max)}` : " or more"}; pick a length in that range.`,
    );
  return { [key]: value };
}
/** A remembered length in seconds, brought within the profile's limits; none where it can't apply. */
export function savedVideoLength(profile, seconds) {
  const limits = profile.kind === "video" && seconds > 0 && lengthLimits(profile);
  if (!limits) return {};
  const { key, fps, min, max, step, offset } = limits;
  // The nearest value on the profile's grid, kept between its lowest and highest grid values.
  const grid = (value, round) => offset + step * round((value - offset) / step);
  const low = grid(min, Math.ceil);
  const high = grid(max, Math.floor);
  if (high < low) return {};
  return { [key]: Math.min(high, Math.max(low, grid(seconds * fps, Math.round))) };
}
/** A video profile's adjustable length: the field it takes, its FPS and limits, or null when fixed. */
function lengthLimits(profile) {
  const key = profile.capabilities?.duration === true ? "duration" : "frames";
  const fps = key === "duration" ? 1 : profile.defaults?.fps;
  const range = profile.constraints?.[key] || {};
  const { min = 1, max = Infinity, step = 1 } = range;
  if (profile.capabilities?.[key] === false || min === max || !(fps > 0)) return null;
  return { key, fps, min, max, step, offset: range.offset ?? min };
}
const inSeconds = (count, fps) => Math.round((count / fps) * 10) / 10;

/** The value a fixed control always uses, when the profile states one. */
function fixedValue(profile, field) {
  const key = { negative_prompt: "negative" }[field] || field;
  const range = profile.constraints?.[key];
  if (fixedRange(range)) return range.min;
  if (
    ["rebalance", "sampler", "scheduler"].includes(field) &&
    profile.options?.[`${field}s`]?.length === 1
  )
    return profile.options[`${field}s`][0];
  return undefined;
}

/**
 * The controls models lists: a guide that says the profile takes no negative (effect "none") keeps
 * negative_prompt out of the listing, so the chat never suggests one; a negative the user gives still runs.
 */
export function listedControls(profile) {
  const controls = mcpControls(profile);
  if (profile.prompting?.negative?.effect === "none") delete controls.negative_prompt;
  return controls;
}

// Controls the profile sets itself: one given anyway is left out, as the request still runs as asked.
const ignorable = new Set([
  "seed",
  "steps",
  "cfg",
  "negative_prompt",
  "rebalance",
  "sampler",
  "scheduler",
]);

/**
 * The profile's adjustable `controls`, and `args` without the ignorable ones it sets itself, with an
 * `ignored` note saying why each was left out ("" when none was). Any other control it does not let
 * MCP adjust is refused, naming it and the adjustable alternatives.
 */
export function assertAdjustable(profile, request) {
  const controls = mcpControls(profile);
  const args = { ...request };
  const notes = [];
  if (args.resolution) {
    const nativeResolutions = profile.options?.resolutions;
    if (nativeResolutions?.length) {
      const native = nativeResolutions.find(
        (value) => value.toUpperCase() === args.resolution.toUpperCase(),
      );
      if (!native)
        throw new Error(
          `Choose a native resolution for this model: ${nativeResolutions.join(", ")}.`,
        );
      args.resolution = native;
    } else {
      const offered = availableResolutions(profile);
      if (!offered.includes(args.resolution))
        throw new Error(
          offered.length
            ? `Choose a native resolution for this model: ${offered.join(", ")}.`
            : `${profile.label || profile.id} has no resolution choice; leave resolution out.`,
        );
    }
  }
  if (args.guide_frame !== undefined && args.guide_audio_asset_id === undefined)
    throw new Error("guide_frame requires guide_audio_asset_id.");
  if (args.guide_audio_asset_id !== undefined && !controls.guide_audio_asset_id)
    throw new Error(
      `${profile.label || profile.id} does not support Song Guide. Choose a model that lists guide_audio_asset_id.`,
    );
  if (args.mask_asset_id && args.mask_selection)
    throw new Error("Choose mask_asset_id or mask_selection.");
  if (
    (args.mask_selection || args.mask_asset_id) &&
    (!args.reference_asset_ids?.length || args.reference_role === "reference")
  )
    throw new Error("Mask selection needs a reference image to edit.");
  const leaveOut = (field, reason) => {
    delete args[field];
    notes.push(`${field} was left out:${reason}`);
  };
  if (args.face_detail && !controls.face_detail)
    leaveOut("face_detail", " Face Detail requires a ComfyUI image model.");
  const adjustable = Object.keys(controls).join(", ");
  for (const field of [
    "seed",
    "steps",
    "cfg",
    "negative_prompt",
    "denoise",
    "rebalance",
    "sampler",
    "scheduler",
    "loras",
    "reference_asset_ids",
    "video_reference_ids",
    "audio_reference_ids",
    "reference_role",
    "reference_strengths",
    "mask_asset_id",
    "mask_selection",
    "upscale_quality",
    "sound",
    "transparent",
  ]) {
    const value = args[field];
    if (value === undefined || (Array.isArray(value) && !value.length) || controls[field]) continue;
    if (field === "negative_prompt" && value === "") continue;
    const fixed = fixedValue(profile, field);
    if (fixed !== undefined && fixed === value) continue;
    let reason = fixed !== undefined ? ` It is fixed at ${fixed}.` : "";
    if (field === "cfg" && profile.capabilities?.cfg === false)
      reason = " This profile is guidance-distilled and runs at its own CFG; leave cfg out.";
    if (field === "negative_prompt")
      reason = profile.capabilities?.negativePrompt
        ? " This profile runs at cfg 1 (guidance-distilled), where a negative prompt has no effect. Describe what you want positively in the prompt instead."
        : " This profile has no negative prompt input (guidance-distilled). Describe what you want positively in the prompt instead.";
    if (ignorable.has(field)) {
      leaveOut(field, reason || " the profile sets it itself.");
      continue;
    }
    throw new Error(
      `${field} cannot be adjusted for ${profile.label || profile.id}.${reason} Adjustable controls: ${adjustable}.`,
    );
  }
  for (const field of ["steps", "cfg", "denoise"]) {
    const value = args[field];
    const range = controls[field];
    if (value === undefined || !range) continue;
    if (
      !Number.isFinite(value) ||
      (Number.isFinite(range.min) && value < range.min) ||
      (Number.isFinite(range.max) && value > range.max)
    )
      throw new Error(
        `Choose ${field} from ${range.min ?? 0} to ${range.max ?? "the profile maximum"} for this profile.`,
      );
  }
  for (const field of ["rebalance", "sampler", "scheduler"])
    if (
      args[field] !== undefined &&
      controls[field] &&
      !controls[field].options.includes(args[field])
    )
      throw new Error(`Choose ${field} from: ${controls[field].options.join(", ")}.`);
  if (
    args.negative_prompt &&
    controls.negative_prompt &&
    cfgIgnoresNegative(args.cfg ?? profile.defaults?.cfg)
  )
    leaveOut(
      "negative_prompt",
      ` it has no effect at cfg 1. Next time set cfg above 1 (up to ${controls.cfg?.max ?? "its maximum"}) with it, or describe what you want positively in the prompt.`,
    );
  return { controls, args, ignored: notes.join(" ") };
}

export const clip = (value, length) => {
  const textValue = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  return textValue.length > length ? `${textValue.slice(0, length - 1)}…` : textValue;
};
// CamelCase file names split into their words too.
const words = (value) =>
  String(value || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const squash = (value) => words(value).join("");
// Words a title shares with most LoRA names, so they never justify a hint on their own.
const filler = new Set([
  "lora",
  "loras",
  "style",
  "model",
  "by",
  "the",
  "and",
  "for",
  "with",
  "of",
  "a",
  "an",
  "in",
  "v1",
  "v2",
  "v3",
  "v4",
  "v5",
]);
/** A LoRA file name without its folder or extension. */
const stem = (name) =>
  String(name)
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:safetensors|ckpt|pt|pth|bin)$/i, "");
const maxDetails = 5;

/**
 * Profile-compatible optional LoRAs, liked first, then verified fits, then by name; the studio
 * picker ranks the same way.
 */
function loraCandidates(profile, infos, ratings = {}) {
  if (profile.capabilities?.lora === false) return [];
  const entries = [];
  for (const name of profile.options?.loras || []) {
    const info = infos[name];
    // Infrastructure weights cannot enter the optional stack, and other architectures never fit.
    if (["acceleration", "supporting"].includes(info?.role) || info?.hidden) continue;
    if (profile.loraAdapter === "radiance-tags-v1" && info?.unavailableReason) continue;
    if (!loraRejection(info, profile))
      entries.push({ name, info, fit: loraCompatibility(info, profile) });
  }
  return entries.sort(
    (left, right) =>
      loraRatingOrder(ratings[left.name]) - loraRatingOrder(ratings[right.name]) ||
      Number(left.fit === "unknown") - Number(right.fit === "unknown") ||
      left.name.localeCompare(right.name),
  );
}

/** Each LoRA's shortest name that generate still resolves: its stem when no other file shares it. */
function shortNames(profile) {
  const counts = new Map();
  for (const name of profile.options?.loras || [])
    counts.set(squash(stem(name)), (counts.get(squash(stem(name))) || 0) + 1);
  return (name) =>
    counts.get(squash(stem(name))) === 1
      ? stem(name)
      : name.replace(/\.(?:safetensors|ckpt|pt|pth|bin)$/i, "");
}

/**
 * One index line: the name, then only what it does not already say: for a name that does not
 * describe the LoRA, the title's other words as a hint, and its first trigger word to prompt with.
 */
function indexLine({ info, fit }, short) {
  const known = new Set(words(short));
  const novel = (value) =>
    words(value).some((word) => !known.has(word) && !filler.has(word) && !/^\d+$/.test(word));
  // A name of two or more descriptive words already says what the LoRA does.
  const descriptive = [...known].filter(
    (word) => word.length > 2 && /^[a-z]+$/.test(word) && !filler.has(word),
  ).length;
  const hint =
    descriptive < 2
      ? clip(
          String(info?.title || "")
            .split(/\s+/)
            .filter(novel)
            .join(" "),
          40,
        )
      : "";
  const trigger = clip((info?.triggers || []).find(novel), 24);
  return `${short}${hint ? ` — ${hint}` : ""}${trigger ? ` [${trigger}]` : ""}${fit === "unknown" ? " (unverified)" : ""}`;
}

/** Everything the studio picker knows about one LoRA, for an explicit lookup. */
function loraDetail({ info, fit }, short) {
  const { min, max } = loraStrengthRange(info);
  return {
    name: short,
    ...(info?.title ? { title: clip(info.title, 120) } : {}),
    ...(info?.description ? { description: clip(info.description, 280) } : {}),
    ...(info?.triggers?.length ? { trigger_words: info.triggers.slice(0, 12) } : {}),
    strength: {
      recommended: loraDefaultStrength(info),
      min,
      max,
    },
    ...(info?.base ? { trained_for: info.base } : {}),
    ...(info?.sourceUrl ? { source_url: info.sourceUrl } : {}),
    ...(info?.note ? { note: clip(info.note, 200) } : {}),
    ...(fit === "unknown" ? { compatibility: "unverified" } : {}),
  };
}

/** Word overlap between a request and a candidate's names, for ranking near misses. */
const closeness = (value, ...names) => {
  const wanted = words(value);
  const have = names.flatMap(words);
  return (
    wanted.filter((word) => have.some((item) => item === word)).length * 2 +
    wanted.filter((word) =>
      have.some((item) => item !== word && (item.includes(word) || word.includes(item))),
    ).length
  );
};
/** The few candidates closest to a name that matched none, best first. */
export function closest(candidates, value, label, count = 3) {
  return candidates
    .map((candidate) => ({ candidate, score: closeness(value, ...label(candidate)) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, count)
    .map((item) => item.candidate);
}

/** The profile LoRA a name means: exact, then case-insensitive, then a unique stem or folder-less match. */
export function resolveLoraName(profile, value) {
  const names = profile.options?.loras || [];
  if (names.includes(value)) return value;
  const key = squash(value);
  for (const pick of [
    (name) => squash(name) === key,
    (name) => squash(stem(name)) === key || squash(stem(name)) === squash(stem(value)),
    // A name cut short, as chats write a long file name, when only one file starts with it.
    (name) => key.length >= 8 && squash(stem(name)).startsWith(squash(stem(value))),
  ]) {
    const found = names.filter(pick);
    if (found.length === 1) return found[0];
  }
  return null;
}

// Words that ask for LoRAs in general ("lora", "all loras"), so a lookup made only of them lists every one.
const generalLoraWords = new Set([
  "a",
  "all",
  "any",
  "every",
  "list",
  "lora",
  "loras",
  "my",
  "show",
  "the",
]);
/** A LoRA lookup's words that name something, without the ones that only ask for LoRAs. */
export const loraQueryWords = (query) =>
  String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => {
      const bare = word.replace(/[^a-z0-9]/g, "");
      return bare && !generalLoraWords.has(bare);
    });

/** Every compatible LoRA as its file name and models' index line. */
export const loraIndex = (profile, infos = {}, ratings = {}) => {
  const short = shortNames(profile);
  return loraCandidates(profile, infos, ratings).map((entry) => ({
    name: entry.name,
    line: indexLine(entry, short(entry.name)),
  }));
};

/**
 * Compatible LoRAs for models. Without a lookup, a compact index of every compatible LoRA;
 * with lora_query or lora_names, full details for the first few matches.
 */
export function mcpLoras(
  profile,
  infos = {},
  { query = "", names = /** @type {readonly string[]} */ ([]), ratings = {} } = {},
) {
  const candidates = loraCandidates(profile, infos, ratings);
  const short = shortNames(profile);
  const wanted = loraQueryWords(query);
  if (!wanted.length && !names.length)
    return {
      loras: candidates.map((entry) => indexLine(entry, short(entry.name))),
      total: candidates.length,
    };
  let matches;
  const missing = [];
  if (names.length) {
    matches = [];
    for (const value of names) {
      const name = resolveLoraName(profile, value);
      const entry = candidates.find((item) => item.name === name);
      if (entry && !matches.includes(entry)) matches.push(entry);
      else if (!entry) missing.push(value);
    }
  } else {
    // Name matches lead, then titles, then trigger words and descriptions; every word must appear somewhere.
    const rank = ({ name, info }) => {
      const fields = [
        stem(name),
        info?.title,
        [...(info?.triggers || []), info?.description].join(" "),
      ].map((value) => String(value || "").toLowerCase());
      const found = fields.findIndex((field) => wanted.every((word) => field.includes(word)));
      if (found >= 0) return found;
      return wanted.every((word) => fields.some((field) => field.includes(word)))
        ? fields.length
        : -1;
    };
    matches = candidates
      .map((entry) => ({ entry, rank: rank(entry) }))
      .filter((item) => item.rank >= 0)
      .sort((left, right) => left.rank - right.rank)
      .map((item) => item.entry);
  }
  return {
    loras: matches.slice(0, maxDetails).map((entry) => loraDetail(entry, short(entry.name))),
    total: candidates.length,
    ...(matches.length > maxDetails
      ? {
          more: matches
            .slice(maxDetails, maxDetails * 5)
            .map((entry) => indexLine(entry, short(entry.name))),
        }
      : {}),
    ...(missing.length
      ? {
          missing: missing.map((value) => ({
            name: value,
            closest: closest(candidates, value, (item) => [stem(item.name), item.info?.title]).map(
              (item) => short(item.name),
            ),
          })),
        }
      : {}),
  };
}

// Words naming a model family or version in LoRA file names, which an equivalent for another family changes.
const familyWords = new Set([
  "chroma",
  "dev",
  "flux",
  "flux1",
  "flux2",
  "hidream",
  "il",
  "illustrious",
  "klein",
  "krea",
  "noct",
  "pony",
  "qwen",
  "schnell",
  "sd",
  "sd15",
  "sdxl",
  "wan",
  "xl",
  "zimage",
]);
/** What a LoRA name says it does, without its family, version and filler words. */
const loraCore = (name, extra = []) => {
  const skip = new Set(extra.flatMap(words));
  return words(stem(name))
    .filter(
      (word) =>
        !filler.has(word) && !familyWords.has(word) && !skip.has(word) && !/^v?\d+$/.test(word),
    )
    .join("");
};
/** This profile's LoRA that does what `value` (a name for another family) does, by its name. */
const equivalentLora = (candidates, value, profile, info) => {
  const core = loraCore(value, [profile.family, profile.label, info?.base]);
  if (core.length < 4) return undefined;
  const cores = candidates.map((entry) => [
    entry,
    loraCore(entry.name, [profile.family, profile.label, entry.info?.base]),
  ]);
  return (
    cores.find(([, other]) => other === core) ||
    cores.find(
      ([, other]) => other.length >= 4 && (other.startsWith(core) || core.startsWith(other)),
    )
  )?.[0];
};

/**
 * The generate tool's LoRA stack for a profile: each name resolved to its file, and given its
 * recommended strength when none is supplied; a strength outside its range is refused, naming the
 * range. A LoRA for another family becomes this profile's
 * equivalent by name, or is left out, each with a line in `notes`; an unknown name is refused with
 * the closest matches.
 */
export function prepareLoras(profile, infos = {}, loras = [], notes = []) {
  const label = profile.label || profile.id;
  if (profile.capabilities?.lora === false)
    throw new Error(`${label} takes no LoRAs; leave loras out or choose another model.`);
  const candidates = loraCandidates(profile, infos);
  const short = shortNames(profile);
  const max = Math.max(1, Math.min(maxLoras, Number(profile.maxLoras) || maxLoras));
  if (loras.filter(activeLora).length > max)
    throw new Error(`${label} takes at most ${max} enabled LoRAs; pass ${max} or fewer.`);
  const stack = [];
  for (const { name: value, strength, triggers } of loras) {
    const name = resolveLoraName(profile, value);
    let entry = candidates.find((item) => item.name === name);
    if (!entry) {
      if (name && ["acceleration", "supporting"].includes(infos[name]?.role))
        throw new Error(`${value} is applied by Studio itself; leave it out of loras.`);
      if (name && infos[name]?.hidden)
        throw new Error(`${value} is hidden in Studio's Library; choose another LoRA.`);
      if (name && profile.loraAdapter === "radiance-tags-v1" && infos[name]?.unavailableReason) {
        notes.push(`Left out ${value}: ${infos[name].unavailableReason}`);
        continue;
      }
      const equivalent = equivalentLora(candidates, value, profile, name && infos[name]);
      if (equivalent) {
        notes.push(`Used ${short(equivalent.name)} for ${value}, its ${label} equivalent.`);
        entry = equivalent;
      } else if (name) {
        const info = infos[name];
        const otherFamily = loraCompatibility({ families: info?.families }, profile) === "other";
        notes.push(
          loraRejection(info, profile) === "unknown"
            ? `Left out ${value}: its model family is unknown; an administrator can set it in Library › LoRAs.`
            : otherFamily
              ? `Left out ${value}: it is for ${info?.base || "another model family"} and ${label} has no equivalent.`
              : `Left out ${value}: it does not support ${label}'s base model or conditioning.`,
        );
        continue;
      }
    }
    if (!entry) {
      const near = closest(candidates, value, (item) => [stem(item.name), item.info?.title]).map(
        (item) => short(item.name),
      );
      throw new Error(
        `No LoRA named ${value} for ${label}.${near.length ? ` Closest: ${near.join(", ")}.` : ""} Call models with lora_query to look one up.`,
      );
    }
    if (stack.some((item) => item.name === entry.name)) continue;
    const issue = Number.isFinite(strength)
      ? loraStrengthIssue(entry.info, strength, short(entry.name))
      : "";
    if (issue) throw new Error(issue);
    stack.push({
      name: entry.name,
      strength: Number.isFinite(strength) ? strength : loraDefaultStrength(entry.info),
      // The caller's own strength, which a batch never varies (varyLoras).
      ...(Number.isFinite(strength) ? { fixed: true } : {}),
      // A reused run keeps its Trigger Words choice; MCP callers never set it themselves.
      ...keptTriggers(triggers),
    });
  }
  return stack;
}

/**
 * A batch's LoRA stack for its prompt at `position`. A LoRA whose strength was left to Studio steps
 * through its default strength, then lower and higher within its range, and every fourth prompt
 * leaves the last of two or more such LoRAs out.
 */
export function varyLoras(stack, infos = {}, position = 0) {
  const free = stack.filter((lora) => !lora.fixed);
  const dropped = free.length > 1 && position % 4 === 3 ? free.at(-1).name : null;
  return stack
    .filter((lora) => lora.name !== dropped)
    .map(({ fixed, ...lora }) => {
      if (fixed) return lora;
      const bounds = loraStrengthRange(infos[lora.name]);
      const range = strengthRange(infos[lora.name]) || {
        min: Math.max(bounds.min, lora.strength - 0.3),
        max: Math.min(bounds.max, lora.strength + 0.3),
      };
      const centre = Math.min(range.max, Math.max(range.min, lora.strength));
      const target = [centre, (range.min + centre) / 2, (centre + range.max) / 2][position % 3];
      const rounded = Math.round(target * 20) / 20;
      return { ...lora, strength: rounded >= range.min && rounded <= range.max ? rounded : target };
    });
}

/**
 * A size past the profile's width or height limit shrunk to fit on its step grid, keeping its
 * shape, as Radiance does itself; null when it fits.
 */
export function fitSize(profile, width, height) {
  const { width: across = {}, height: down = {} } = profile.constraints || {};
  const scale = Math.min(1, (across.max || Infinity) / width, (down.max || Infinity) / height);
  if (!(scale < 1)) return null;
  const snap = (side, { min, step = 16 }) =>
    Math.max(min || step, Math.floor((side * scale) / step) * step);
  return { width: snap(width, across), height: snap(height, down) };
}
