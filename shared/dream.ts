export const dreamVideoTotals = [0, 20, 30] as const;
export const dreamMixChoices = {
  comparisonSize: ["auto", "two", "preferThree"],
  exploration: ["adaptive", "familiar", "adventurous"],
  imageSeries: ["off", "occasional", "moreOften"],
  videoRemasters: ["never", "whenEligible"],
} as const;
type DreamMixChoice<K extends keyof typeof dreamMixChoices> = (typeof dreamMixChoices)[K][number];

/** Each account's Dream settings until it saves its own choice. */
export const dreamDefaults = {
  comparisonSize: "auto" as DreamMixChoice<"comparisonSize">,
  clipContinuationChance: 35,
  enabled: true,
  exploration: "adaptive" as DreamMixChoice<"exploration">,
  imageSeries: "occasional" as DreamMixChoice<"imageSeries">,
  paused: true,
  dailyImages: 200,
  dailyVideos: 100,
  images: true,
  videos: true,
  /** Seconds per video clip, or 0 for Auto (5 to 8). */
  videoSeconds: 0,
  videoTotalSeconds: 0 as (typeof dreamVideoTotals)[number],
  useLoadedProfile: true,
  imageBackend: "local" as "local" | "cloud",
  videoBackend: "local" as "local" | "cloud",
  videoRemasters: "whenEligible" as DreamMixChoice<"videoRemasters">,
  /** The image deck's mix: relative shares of new ideas, comparisons and existing work. */
  mixNew: 40,
  mixComparisons: 30,
  mixExisting: 30,
  /** Dream waits while this many results are unseen; 0 never waits, where an administrator allows. */
  pauseAfterUnseen: 60,
};
export type DreamSettings = typeof dreamDefaults;
export const dreamMixKeys = ["mixComparisons", "mixExisting", "mixNew"] as const;
export type DreamMixKey = (typeof dreamMixKeys)[number];
export const dreamMixBudget = 100;

export function dreamMixTotal(settings: Pick<DreamSettings, DreamMixKey>) {
  return dreamMixKeys.reduce((total, key) => total + settings[key], 0);
}

/** Older mixes were unbounded weights. Keep their proportions when bringing them under the cap. */
function normaliseDreamMix(settings: DreamSettings): DreamSettings {
  const total = dreamMixTotal(settings);
  if (total <= dreamMixBudget) return settings;
  const mix = { ...settings };
  let largest: DreamMixKey = dreamMixKeys[0];
  for (const key of dreamMixKeys) {
    const weight = settings[key];
    mix[key] = Math.max(weight > 0 ? 1 : 0, Math.round((weight / total) * dreamMixBudget));
    if (weight > settings[largest]) largest = key;
  }
  mix[largest] += dreamMixBudget - dreamMixTotal(mix);
  return mix;
}
/** The clip lengths Dream offers; 0 is Auto. Each model clamps to its own frame limits. */
export const dreamVideoSeconds = [0, 5, 8, 10, 15] as const;
export const maxDreamIdleMinutes = 120;
export const dreamTimingSettings = {
  imageIdleMinutes: { key: "STUDIO_DREAM_IMAGE_IDLE_MINUTES", defaultValue: 0 },
  imageSwitchMinutes: { key: "STUDIO_DREAM_IMAGE_SWITCH_MINUTES", defaultValue: 5 },
  videoIdleMinutes: { key: "STUDIO_DREAM_VIDEO_IDLE_MINUTES", defaultValue: 5 },
};
export type DreamTiming = keyof typeof dreamTimingSettings;
export type DreamCounts = { images: number; videos: number };

export function dreamLimitReached(
  settings: DreamSettings,
  usage: DreamCounts,
  kind: "image" | "video",
) {
  const [enabled, limit, used] =
    kind === "image"
      ? [settings.images, settings.dailyImages, usage.images]
      : [settings.videos, settings.dailyVideos, usage.videos];
  return settings.enabled && enabled && limit > 0 && used >= limit;
}

/** How many of the latest judged Dream images a profile, LoRA or caption tag was in, and kept. */
export type KeepCount = { kept: number; total: number };
/** `GET /api/dream/keep-rates`: the account's keeps by profile id, LoRA file and caption tag. */
export type KeepRates = {
  profiles: Record<string, KeepCount>;
  loras: Record<string, KeepCount>;
  tags: Record<string, KeepCount>;
};
/** A keep rate shows once this many judged images back it. */
export const keepRateMinimum = 10;
/** "Kept 63%", or nothing below `keepRateMinimum` judged images. */
export const keptLabel = (count?: KeepCount) =>
  count && count.total >= keepRateMinimum
    ? `Kept ${Math.round((count.kept / count.total) * 100)}%`
    : undefined;

export const dreamSeriesLength = 4;
export const dreamPassReasons = ["taste", "similar", "glitch", "skip"] as const;
export type DreamPassReason = (typeof dreamPassReasons)[number];
export const dreamPairSides = ["a", "b", "c"] as const;
/**
 * One variant of a Dream comparison: results with the same seed, varying one setting.
 */
export interface DreamPair {
  id: string;
  side: 0 | 1 | 2;
  /** Stored for three-way comparisons. Without it, the comparison has two sides. */
  size?: 3;
  question: string;
  /** What varies: profile, lora, strength, steps, cfg or wording. */
  axis: PairAxis;
  /** What this side has of the thing that varies, such as "30 Steps". */
  label: string;
  /** That as a value: a profile id, LoRA name ("none" without), strength, steps, guidance or wording. */
  value: string | number;
}
export type PairAxis = "profile" | "lora" | "strength" | "steps" | "cfg" | "wording";
export type DreamPairSide = (typeof dreamPairSides)[number];
export type PairAnswer = DreamPairSide | "both" | "neither";
export const dreamPairVerdicts = [
  ...dreamPairSides,
  "both",
  "neither",
  "ab",
  "ac",
  "bc",
  "abc",
] as const;
export type PairVerdict = (typeof dreamPairVerdicts)[number];

export type DreamResultSet = { id: string; source?: string; title: string; index: number };

type DreamResult = {
  id?: string;
  type?: string;
  dream?: { pair?: { id: string } };
  resultSet?: DreamResultSet;
};

export const dreamSet = (item: DreamResult) =>
  item.dream && !item.dream.pair && item.resultSet?.source === "dream" ? item.resultSet : undefined;

/** Each comparison and set counts once in its media kind. */
export function dreamCardCounts(
  items: readonly DreamResult[],
  { enabled, paused }: Pick<DreamSettings, "enabled" | "paused">,
) {
  const count = (type: "image" | "video") =>
    enabled
      ? new Set(
          items.flatMap((item) => {
            if (item.type !== type) return [];
            const set = dreamSet(item);
            return [set ? `set:${set.id}` : (item.dream?.pair?.id ?? item.id)];
          }),
        ).size
      : 0;
  const images = count("image");
  const videos = count("video");
  return { unseen: images + videos, images, videos, active: enabled && !paused };
}

/**
 * The settings an administrator may force on every account (Administration › Dream), overriding each
 * account's own choice; unset leaves the account's choice.
 */
export const dreamOverrideKeys = {
  enabled: "STUDIO_DREAM_OVERRIDE_ENABLED",
};
export type DreamOverride = keyof typeof dreamOverrideKeys;
/**
 * The most an account may choose for each Dream amount, which an administrator sets for everyone
 * (Settings › Administration › Dream › Limits), up to `bound`.
 */
export const dreamLimitSettings = {
  dailyImages: { key: "STUDIO_DREAM_MAX_DAILY_IMAGES", defaultValue: 500, bound: 10_000 },
  dailyVideos: { key: "STUDIO_DREAM_MAX_DAILY_VIDEOS", defaultValue: 100, bound: 2_000 },
  pauseAfterUnseen: { key: "STUDIO_DREAM_MAX_UNSEEN", defaultValue: 60, bound: 2_000 },
};
export const dreamHardCeilingKey = "STUDIO_DREAM_HARD_DAILY_CEILING";
export type DreamLimit = keyof typeof dreamLimitSettings;
export type DreamLimits = Record<DreamLimit, number> & { hardCeiling: boolean };
export type DreamStatus = "off" | "paused" | "waiting" | "generating" | "capped" | "unavailable";

export interface DreamResponse<Item> {
  settings: DreamSettings;
  /** The most this account may choose for each amount, which an administrator sets. */
  limits: DreamLimits;
  /** Finished results waiting for a verdict, oldest first. */
  unseen: Item[];
  /** When the visit before this one ended; null on the first. */
  since: string | null;
  /** What Dream has made today. */
  today: DreamCounts;
  /** Jobs counted towards the limits, when different from the day's totals. */
  usage?: DreamCounts;
  /** Today's admissions counted against an enforced administrator ceiling. */
  admitted?: DreamCounts;
  /** The settings an administrator forces on every account, which this one can't change. */
  locked: (keyof DreamSettings)[];
  status: DreamStatus;
  /** Why Dream is waiting or can't run, where the backend says. */
  reason?: string;
}

export const defaultDreamLimits: DreamLimits = {
  dailyImages: dreamLimitSettings.dailyImages.defaultValue,
  dailyVideos: dreamLimitSettings.dailyVideos.defaultValue,
  pauseAfterUnseen: dreamLimitSettings.pauseAfterUnseen.defaultValue,
  hardCeiling: false,
};
/** An account's settings within the limits: a lowered limit applies at once to every account. */
export function withinDreamLimits(settings: DreamSettings, limits: DreamLimits): DreamSettings {
  const unseen = settings.pauseAfterUnseen;
  return {
    ...normaliseDreamMix(settings),
    dailyImages: Math.min(settings.dailyImages, limits.dailyImages),
    dailyVideos: Math.min(settings.dailyVideos, limits.dailyVideos),
    pauseAfterUnseen: Math.min(unseen || limits.pauseAfterUnseen, limits.pauseAfterUnseen),
  };
}
export function dreamSettingError(
  key: keyof DreamSettings,
  value: unknown,
  limits: DreamLimits = defaultDreamLimits,
): string {
  if (Object.hasOwn(dreamMixChoices, key)) {
    const choices = dreamMixChoices[key as keyof typeof dreamMixChoices];
    return choices.some((choice) => choice === value)
      ? ""
      : `Choose ${choices.join(", ")} for ${key}.`;
  }
  if (key === "clipContinuationChance") {
    return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 100
      ? ""
      : "Set Clip Continuations to a whole percentage from 0 to 100.";
  }
  if (key === "imageBackend" || key === "videoBackend")
    return value === "local" || value === "cloud" ? "" : `Choose Local or Cloud for ${key}.`;
  if (key === "videoTotalSeconds")
    return dreamVideoTotals.some((seconds) => seconds === value)
      ? ""
      : "Choose Default, 20 Seconds or 30 Seconds.";
  if (key === "videoSeconds")
    return (dreamVideoSeconds as readonly unknown[]).includes(value)
      ? ""
      : `Choose Auto or one of these lengths in seconds: ${dreamVideoSeconds.slice(1).join(", ")}.`;
  if (key in dreamLimitSettings) {
    const max = limits[key as DreamLimit];
    const min = key === "pauseAfterUnseen" && max > 0 ? 1 : 0;
    return Number.isInteger(value) && Number(value) >= min && Number(value) <= max
      ? ""
      : `Set ${key} to a whole number from ${min} to ${max}.`;
  }
  if (dreamMixKeys.some((mixKey) => mixKey === key)) {
    return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= dreamMixBudget
      ? ""
      : `Set ${key} to a whole number from 0 to ${dreamMixBudget}.`;
  }
  return typeof value === "boolean" ? "" : `Set ${key} to true or false.`;
}

/** A model, LoRA or theme (caption tag) in the weekly digest, with its kept and passed results. */
export interface DreamDigestRow {
  name: string;
  kept: number;
  passed: number;
}
/** Dream › This Week: the account's last seven days of Dream verdicts, read from its records. */
export interface DreamDigest<Item> {
  kept: number;
  passed: number;
  /** The best kept results: liked in Dream, then liked elsewhere, then the best reviewed and newest. */
  top: Item[];
  /** The best keep rates, from at least two verdicts each. */
  best: Record<"models" | "loras" | "themes", DreamDigestRow[]>;
  /** The themes passed most, and why results were passed, a pass without a reason as "skip". */
  passedThemes: DreamDigestRow[];
  reasons: { reason: DreamPassReason; count: number }[];
  /** What Dream leans on next: its taste's favourites, its active projects, and how often it explores. */
  next: {
    models: string[];
    loras: string[];
    themes: string[];
    projects: string[];
    explore: number;
  };
}

/** Context a chat gave Studio (MCP), which Dream may draw on as a soft hint. */
export interface ChatNote {
  id: string;
  text: string;
  at: string;
  /** The project the chat was attached to. */
  project?: string;
  /** The jobs of the results it came with. */
  results?: string[];
  /** The character card it came with. */
  card?: string;
}

/** A liked result whose prompt a Dream idea saw, which its Details link to. */
export interface DreamLikedPrompt {
  id: string;
  number?: number;
  type: string;
  title: string;
}
/** What fed a Dream result, kept on it as it was made and listed in its Details. */
export interface DreamInputs {
  /** The account's Dream Taste switch was off when this idea was written. */
  tasteOff?: true;
  /** The taste's likes and styles drawn for the idea, and the caption tag it featured. */
  likes?: string[];
  styles?: string[];
  feature?: string;
  /** Liked results whose prompts the writer saw. */
  prompts?: DreamLikedPrompt[];
  /** The project whose brief it followed. */
  project?: string;
  /** Chat notes, Dream's guidance and My Preferences it was given. */
  notes?: string[];
  guidance?: string;
  preferences?: string;
  /** The rules older results were given, before My Preferences replaced them. */
  rules?: string[];
  /** Why it runs on its model and LoRAs. */
  choice?: string;
  /** How its seed relates to other results, such as a comparison's shared seed. */
  seed?: string;
}
