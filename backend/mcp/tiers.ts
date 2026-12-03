// Speed tiers for MCP, from each profile's default step count (tierOf).

import { isCloudProfile, pictureSlots, tierNames } from "../../shared/profiles.ts";

export const mcpTiers = ["quality", "standard", "fast", "turbo"] as const;
type Tier = (typeof mcpTiers)[number];
type StepDefaults = { defaults?: { steps?: unknown } | Record<string, unknown> };
type ModelProfile = StepDefaults & {
  id: string;
  displayName?: string;
  failing?: boolean;
  family?: string;
  kind?: string;
  label?: string;
  mediaInputs?: { kind?: string; label?: string; required?: boolean; role?: string }[];
  uncensored?: boolean;
};
type ProfileChoice = {
  kind: string;
  tier?: Tier;
  references?: number;
  firstFrame?: boolean;
  defaultId?: string;
};

// "grok" anywhere; "cloud" only as a request for it ("in the cloud", "a cloud model"), so "a cloud over the hills" stays local.
const cloudWords =
  /\bgrok\b|\b(?:in|on|via|use|using|with|through|to)\s+(?:the\s+)?cloud\b|\bcloud\s+(?:models?|profiles?|videos?|images?|generation|version)\b/i;
/** Whether the user's request asks for the cloud: "grok", or "cloud" as a request for it. */
export const asksForCloud = (request: unknown) =>
  cloudWords.test(String(request || "").replace(/[-_]/g, " "));
/** Whether a model name or profile_id names the cloud: "grok", "cloud" or a grok-* id. */
const namesCloud = (name: unknown) =>
  /\b(?:grok|cloud)\b/i.test(String(name || "").replace(/[-_]/g, " "));
/** The profiles MCP may pick from a request or name: cloud ones only when it asks for the cloud. */
export const localUnlessAsked = <P extends NonNullable<Parameters<typeof isCloudProfile>[0]>>(
  profiles: P[],
  { request, name }: { request?: unknown; name?: unknown } = {},
) =>
  asksForCloud(request) || namesCloud(name)
    ? profiles
    : profiles.filter((profile) => !isCloudProfile(profile));
// The services as Settings › Workers names them, and their states as it shows them.
const serviceLabels: Readonly<Record<string, string>> = { image: "Images", video: "Videos" };
/** A service's live state from the catalogue's `backends`, in the UI's words: Running, Stopped, Offline or Not Configured. */
export const serviceState = (
  backend: { configured?: boolean; available?: boolean; parked?: boolean } | null | undefined,
) =>
  !backend?.configured
    ? "Not Configured"
    : backend.available
      ? "Running"
      : backend.parked
        ? "Stopped"
        : "Offline";
const serviceNames = (kinds: string | string[]) =>
  [kinds]
    .flat()
    .map((kind) => serviceLabels[kind] || kind)
    .join(" and ");
/** What MCP says about local services that aren't running: generate still queues on them, and the jobs wait. */
export const waitingServices = (kinds: string | string[], state: string) =>
  `${serviceNames(kinds)} are ${state}${state === "Stopped" ? " (an administrator can start them in Settings › Workers)" : " (the worker isn't answering, often a brief restart)"}; generate still queues on them and the jobs start when a worker is back.`;
// A profile whose worker isn't running, as Settings › Workers names that state.
export const workerState: Readonly<Record<string, string | undefined>> = {
  parked: "Stopped",
  offline: "Offline",
};
/** A queued job's note while its profile's worker isn't running: it waits, and Cloud is only a suggestion. */
export const waitingNote = (
  profile: { availability?: string; label?: string; id: string },
  cloudOffered = false,
) => {
  const state = workerState[profile.availability ?? ""];
  if (!state) return "";
  return `${profile.label || profile.id} is ${state}${state === "Stopped" ? " (an administrator can start it in Settings › Workers)" : ""}, so this waits in the queue and starts when its worker is back. Tell the user it's queued and waiting${cloudOffered ? "; if it stays down, offer Cloud, and run it there only if they ask" : ""}. `;
};
/** Without a tier, chat picks the quickest everyday tier: Fast, then Super Fast, Standard and Quality. */
const preferredTiers: readonly Tier[] = ["fast", "turbo", "standard", "quality"];

/**
 * A profile's tier from its default step count: up to 4 is Super Fast (turbo), up to 16 Fast and
 * more Quality. A profile without steps, such as a cloud model, is Standard.
 */
export function tierOf(profile: StepDefaults | null | undefined): Tier {
  const steps = Number(profile?.defaults?.steps);
  if (!(steps > 0)) return "standard";
  return steps <= 4 ? "turbo" : steps <= 16 ? "fast" : "quality";
}

// A tier with no profile falls back to its neighbour: Standard to Quality, Super Fast to Fast.
const fallbackTiers: Partial<Record<Tier, Tier>> = { standard: "quality", turbo: "fast" };
/** Profiles for a tier. Standard falls back to Quality and turbo (Super Fast) to Fast when the tier has none. */
export function profilesForTier<P extends StepDefaults>(profiles: readonly P[], tier: Tier) {
  const matching = profiles.filter((profile) => tierOf(profile) === tier);
  return matching.length || !fallbackTiers[tier]
    ? matching
    : profiles.filter((profile) => tierOf(profile) === fallbackTiers[tier]);
}

// "Turbo" in chat means quick, and a distilled Fast profile is what most people mean by it, so the two speed tiers list together.
const nearTiers: Record<Tier, Tier[]> = {
  turbo: ["turbo", "fast"],
  fast: ["fast", "turbo"],
  standard: ["standard"],
  quality: ["quality"],
};
/** Profiles for a tier as the models tool lists them: the tier itself first, then the neighbouring speed tier, each in catalogue order. */
export function profilesNearTier<P extends StepDefaults>(profiles: readonly P[], tier: Tier) {
  const tiers = nearTiers[tier] || [tier];
  const listed = tiers.flatMap((item) => profiles.filter((profile) => tierOf(profile) === item));
  if (!listed.length && fallbackTiers[tier]) return profilesForTier(profiles, tier);
  return [...new Set(listed)];
}

/** Profiles in preferred tier order (Fast first), keeping catalogue order within a tier. */
export function fastestFirst<P extends StepDefaults>(profiles: readonly P[]) {
  const rank = (profile: P) => preferredTiers.indexOf(tierOf(profile));
  return [...profiles].sort((left, right) => rank(left) - rank(right));
}

/** The profiles of the first preferred tier that has any. */
function fastestTier<P extends StepDefaults>(profiles: readonly P[]) {
  for (const tier of preferredTiers) {
    const matching = profiles.filter((profile) => tierOf(profile) === tier);
    if (matching.length) return matching;
  }
  return profiles;
}

const squash = (value: unknown) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
/**
 * Words of a name or query, lowercased, with a bare number joined to the word before it,
 * so "flux 3", "flux3" and "FLUX.3" all read as flux3.
 */
export function nameWords(value: unknown) {
  const words: string[] = [];
  for (const part of String(value || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)) {
    if (/^\d+$/.test(part) && /[a-z]$/.test(words.at(-1) || "")) words[words.length - 1] += part;
    else words.push(part);
  }
  return words;
}
// Speed words in a query say which tier is wanted rather than naming a model.
const speedWords: Readonly<Record<string, Tier | undefined>> = {
  turbo: "turbo",
  super: "turbo",
  draft: "turbo",
  fast: "fast",
  quick: "fast",
  quality: "quality",
  best: "quality",
  hq: "quality",
  standard: "standard",
};
/** Words that ask for a speed rather than name a model. */
export const speedWordList = new Set(Object.keys(speedWords));
const profileNames = (profile: ModelProfile) =>
  [profile.id, profile.label, profile.displayName, profile.family].filter(Boolean);
/**
 * How well a profile answers a free-text query: null when a model word ("flux 3", "moss") is missing
 * from its id, label or family. Speed words never name a model ("Turbo" in a label does not count);
 * they only rank by tier, so "moss turbo" means MOSS's fastest profile.
 */
function queryScore(profile: ModelProfile, words: string[]) {
  const own = new Set(profileNames(profile).flatMap(nameWords));
  const joined = profileNames(profile).map(squash).join(" ");
  // Longer words also match inside a name, so "klein" finds flux3klein and "tessera" finds Tesserafine.
  const has = (word: string) => own.has(word) || (word.length > 2 && joined.includes(word));
  let score = 0;
  for (const word of words) {
    const speed = speedWords[word];
    if (!speed) {
      if (!has(word)) return null;
      continue;
    }
    if ((nearTiers[speed] || [speed]).includes(tierOf(profile)))
      score += tierOf(profile) === speed ? 2 : 1;
  }
  return score;
}
/**
 * Profiles a free-text query names, best first: every model word must match (fuzzily, so "flux 3",
 * "flux3", "FLUX.3" and "klein" all find FLUX.3 [klein]); speed words such as "turbo" or "fast" rank.
 * A query without a model word names nothing.
 */
export function searchProfiles<P extends ModelProfile>(profiles: readonly P[], query: unknown) {
  return scoredSearch(profiles, query).map((item) => item.profile);
}
function scoredSearch<P extends ModelProfile>(profiles: readonly P[], query: unknown) {
  const words = nameWords(query);
  if (!words.some((word) => !speedWords[word])) return [];
  const scored = fastestFirst(profiles).flatMap((profile) => {
    const score = queryScore(profile, words);
    return score === null ? [] : [{ profile, score }];
  });
  return scored.sort((left, right) => right.score - left.score);
}
/**
 * The profile a name means: its id, then an id, label or family match ignoring case and punctuation,
 * then a partial match, then every model word of a query such as "turbo flux 3". Several matches from
 * one family ("flux 3" for every FLUX.3 profile) resolve to its fastest profile, or the one a speed
 * word picks within it; matches across families find nothing.
 */
export function findProfile<P extends ModelProfile>(profiles: readonly P[], value: unknown) {
  const exact = profiles.find((profile) => profile.id === value);
  if (exact) return exact;
  const key = squash(value);
  if (!key) return null;
  const names = (profile: ModelProfile) =>
    [
      profile.id,
      profile.label,
      profile.displayName,
      String(profile.label || "").split("·")[0],
      profile.family,
    ]
      .map(squash)
      .filter(Boolean);
  const oneFamily = (found: P[]) =>
    found.length > 1 &&
    found[0].family &&
    found.every((profile) => profile.family === found[0].family);
  for (const pick of [
    (profile: P) => names(profile).includes(key),
    (profile: P) => names(profile).some((name) => name.includes(key)),
  ]) {
    const found = profiles.filter(pick);
    if (found.length === 1) return found[0];
    if (oneFamily(found)) return fastestFirst(found)[0];
  }
  // The model words decide the family; speed words only choose within it, never across families.
  const found = searchProfiles(profiles, value);
  return found.length === 1 || oneFamily(found) ? found[0] : null;
}

/** A profile whose first image slot starts the video, so an image can be animated from its first frame. */
export function takesFirstFrame(profile: Pick<ModelProfile, "mediaInputs"> | null | undefined) {
  const slot = pictureSlots(profile?.mediaInputs)[0];
  return (
    Boolean(slot) &&
    (slot.role === "start" || /\b(?:first frame|start image)\b/i.test(String(slot.label || "")))
  );
}

/** Whether a profile's image slots take this many references. */
const fits = (profile: Pick<ModelProfile, "mediaInputs">, references: number) => {
  const slots = pictureSlots(profile.mediaInputs);
  return references <= slots.length && slots.filter((slot) => slot.required).length <= references;
};

/**
 * The profiles Studio may use without a profile_id: a compatible default, or the first tier
 * (Fast, Super Fast, Standard, Quality) that fits when no tier was requested. `firstFrame`
 * (animating an image) prefers first-frame profiles. `profiles` is already limited to this account's
 * ready profiles of the kind.
 */
export function choicePool<P extends ModelProfile>(
  profiles: readonly P[],
  { kind, tier, references = 0, firstFrame = false, defaultId }: ProfileChoice,
) {
  if (!profiles.length) throw new Error(`No ready ${kind} profile is available to this account.`);
  const usable = (tier ? profilesForTier(profiles, tier) : profiles).filter((profile) =>
    fits(profile, references),
  );
  if (!usable.length) {
    const available = mcpTiers.filter((item) => profilesForTier(profiles, item).length);
    throw new Error(
      `No ready ${kind} profile${tier ? ` in the ${tier} tier` : ""} is available to this account${references ? ` for ${references} reference${references > 1 ? "s" : ""}` : ""}. Available ${kind} tiers: ${available.join(", ")}.`,
    );
  }
  const frames = firstFrame ? usable.filter(takesFirstFrame) : [];
  const pool = frames.length ? frames : usable;
  return tier || pool.some((profile) => profile.id === defaultId && !profile.failing)
    ? pool
    : fastestTier(pool);
}

/**
 * The pool's usual pick: one not failing, then the deployment default, then its family, then
 * censored before uncensored, then catalogue order.
 */
export function chooseProfile<P extends ModelProfile>(
  profiles: readonly P[],
  { defaultId, ...options }: ProfileChoice,
) {
  const fallback = profiles.find((profile) => profile.id === defaultId);
  const score = (profile: P) =>
    [
      !profile.failing,
      profile.id === defaultId,
      Boolean(fallback?.family) && profile.family === fallback?.family,
      !profile.uncensored,
    ].reduce((total, value) => total * 2 + Number(value), 0);
  return choicePool(profiles, { ...options, defaultId }).reduce((best, profile) =>
    score(profile) > score(best) ? profile : best,
  );
}

/** From a wanted tier, the order of the nearest others. */
export const tierDistance: Record<Tier, Tier[]> = {
  turbo: ["turbo", "fast", "standard", "quality"],
  fast: ["fast", "turbo", "standard", "quality"],
  standard: ["standard", "quality", "fast", "turbo"],
  quality: ["quality", "standard", "fast", "turbo"],
};
/**
 * A named profile moved to the wanted tier within its own family: the family's profile in that tier,
 * otherwise its nearest tier with a note to pass on. Never another family; without a family the
 * profile stays as named.
 */
export function withinFamily<P extends ModelProfile>(
  profiles: readonly P[],
  profile: P,
  tier?: Tier,
) {
  if (!tier || !profile || tierOf(profile) === tier) return { profile, note: "" };
  const family = profile.family
    ? profiles.filter((item) => item.family === profile.family && item.kind === profile.kind)
    : [profile];
  for (const item of tierDistance[tier] || [tier]) {
    const match =
      item === tierOf(profile) ? profile : family.find((candidate) => tierOf(candidate) === item);
    if (!match) continue;
    if (item === tier) return { profile: match, note: "" };
    const name = String(match.label || match.id)
      .split("·")[0]
      .trim();
    return {
      profile: match,
      note: `${name} has no ${tierNames[tier]} profile; used ${match.label || match.id}. Tell the user. `,
    };
  }
  return { profile, note: "" };
}

// Words most profile names share, which say nothing about the model.
const genericWords = new Set([
  "image",
  "images",
  "video",
  "videos",
  "model",
  "models",
  "profile",
  "custom",
  "bento",
  "steps",
  "step",
  "the",
  "a",
  "an",
]);
/**
 * Profiles that share a model word with a name that matched nothing, so a miss lists the family the
 * user meant ("moss xl" lists MOSS) instead of unrelated models. Empty when no model word matches.
 */
export function familyMatches<P extends ModelProfile>(profiles: readonly P[], value: unknown) {
  const words = nameWords(value).filter((word) => !speedWords[word] && !genericWords.has(word));
  return fastestFirst(profiles).filter((profile) => {
    const own = new Set(profileNames(profile).flatMap(nameWords));
    const joined = profileNames(profile).map(squash).join(" ");
    return words.some((word) => own.has(word) || (word.length > 3 && joined.includes(word)));
  });
}

// Label and family words too common to name a model on their own.
const notAliases = new Set([
  ...genericWords,
  ...Object.keys(speedWords),
  "base",
  "edit",
  "raw",
  "max",
  "ref",
  "sft",
  "distilled",
  "lite",
  "cloud",
  "text",
  "only",
  "optional",
  "reference",
  "single",
  "uncensored",
]);
/** Words that name a profile's model: its family id's words and its label's first word, with and without a version digit ("krea2", "krea"). */
function aliases(profile: ModelProfile) {
  const words = [
    ...nameWords(String(profile.family || "").replace(/_/g, " ")),
    nameWords(String(profile.label || "").split("·")[0])[0],
  ].filter(Boolean);
  return new Set(
    words
      .flatMap((word) => [word, word.replace(/\d+$/, "")])
      .filter((word) => word.length > 2 && !/^\d/.test(word) && !notAliases.has(word)),
  );
}
/**
 * The profile a request names when generate has no profile_id ("six baby ducks, fast moss"): a model
 * or family alias of exactly one family, resolved within it by the request's model and speed words,
 * then moved to `tier` within the family. Null when no family, or several, are named.
 */
export function profileFromRequest<P extends ModelProfile>(
  profiles: readonly P[],
  request: unknown,
  tier?: Tier,
) {
  const words = nameWords(request);
  // Adjacent words joined too, so "Z-Image" finds zimage.
  const terms = new Set([
    ...words,
    ...words.slice(1).map((word, index) => `${words[index]}${word}`),
  ]);
  const named = new Map<string, { profile: P; hits: string[] }[]>();
  for (const profile of profiles) {
    const hits = [...aliases(profile)].filter((alias) => terms.has(alias));
    if (hits.length)
      named.set(profile.family || profile.id, [
        ...(named.get(profile.family || profile.id) || []),
        { profile, hits },
      ]);
  }
  if (named.size !== 1) return null;
  const [entries] = named.values();
  const family = entries.map((entry) => entry.profile);
  // The request's words that also name something in the family ("radiance", "tesserafine"), plus its speed words.
  const familyWords = new Set(
    family.flatMap((profile) => profileNames(profile).flatMap(nameWords)),
  );
  const query = [
    ...new Set([
      ...entries.flatMap((entry) => entry.hits),
      ...[...terms].filter((word) => familyWords.has(word) && !notAliases.has(word)),
    ]),
    ...words.filter((word) => speedWords[word]),
  ].join(" ");
  // Within the family, a profile's own name ("tesserafine") narrows further; otherwise its speed words choose.
  const found =
    findProfile(family, query) || searchProfiles(family, query)[0] || fastestFirst(family)[0];
  const moved = withinFamily(profiles, found, tier);
  return {
    ...moved,
    note: `Used ${moved.profile.label || moved.profile.id}, the model the request names. ${moved.note}`,
  };
}
