import { createHash, randomInt, randomUUID } from "node:crypto";

import { type Character, type ResultContext, keepsIdentity } from "../../shared/characters.ts";
import {
  type ChatNote,
  type DreamCounts,
  type DreamInputs,
  type DreamLimits,
  type DreamPair,
  type DreamPairSide,
  type DreamPassReason,
  type DreamResultSet,
  type DreamSettings,
  type DreamStatus,
  type KeepCount,
  type KeepRates,
  type PairAxis,
  type PairVerdict,
  defaultDreamLimits,
  dreamCardCounts,
  dreamDefaults,
  dreamLimitReached,
  dreamMixBudget,
  dreamMixKeys,
  dreamMixTotal,
  dreamPairSides,
  dreamSeriesLength,
  dreamSet,
  withinDreamLimits,
} from "../../shared/dream.ts";
import {
  activeLora,
  isCloudProfile,
  maxLoras,
  modelKeyName,
  profileOnBackend,
  runBackend,
} from "../../shared/profiles.ts";
import {
  type Project,
  type ProjectConstraints,
  type ProjectContent,
  type ProjectStats,
  type Review,
  fitProjectInput,
  loraAllowed,
} from "../../shared/projects.ts";
import {
  type GenerationInput,
  type QueueMedia,
  finishedItemStatuses,
  maxPromptCharacters,
} from "../../shared/queue.ts";
import {
  type Resolution,
  availableResolutions,
  isResolution,
  resolutionSize,
  resolutions,
  snapDimension,
} from "../../shared/resolution.ts";
import { resultDisplayTitle } from "../../shared/result-metadata.ts";
import type { DreamActivity } from "../../shared/taste.ts";
import { validateReferenceSlots } from "../generation/validation.ts";
import { keptTriggers } from "../lora/prompts.ts";
import { tierOf } from "../mcp/tiers.ts";
import {
  readRuntimeDocument,
  runtimeDatabase,
  runtimeTransaction,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";
import { animateTheme } from "../prompting/prompt-animate.ts";
import { promptInstruction } from "../prompting/prompt-instructions.ts";
import { promptStyleStore } from "../prompting/prompt-styles.ts";
import { radianceImageFits } from "../providers/radiance.ts";
import { logger } from "../runtime/crash-log.ts";
import { tracked } from "../runtime/event-loop.ts";
import type { DomainResponse, GenerationAccount, GenerationScope } from "./admission.ts";
import { dreamVideoSlot, frameSize, uncensoredDreamProfile } from "./animate-profile.ts";
import { captionCharacters } from "./captions.ts";
import { failure } from "./direct-route.ts";
import {
  clean,
  cooledMotifs,
  diversity,
  explicitExclusions,
  forbiddenMotifs,
  mentionsMotif,
  motifWindow,
  namedMotif,
  normalised,
  recentPromptCharacters,
  repeatedMotif,
  similarPrompt,
  subjectOf,
} from "./dream-concepts.ts";
import {
  type DreamWriter,
  type DreamWriting,
  continueAxes,
  likedExampleCharacters,
  naturalFaces,
  writeDreamPrompt,
} from "./dream-prompt.ts";
import { profileAspectSize } from "./generation-defaults.ts";
import { agePools, likeLedger } from "./like-spread.ts";
import { logFailure } from "./log-failure.ts";
import type { Chats } from "./projects.ts";
import type { PromptWriter, WrittenPrompt } from "./queue.ts";
import { type OwnedJob, type QueueOrigin, type Store, queuePriority } from "./store.ts";
import {
  type Taste,
  type TasteChoice,
  type TasteRecord,
  type PromptWriter as TextWriter,
  itemValues,
  pairSignal,
  tasteSignal,
} from "./taste.ts";
import { resolveImageMode } from "./workflow-modes.ts";
export type { DreamSettings } from "../../shared/dream.ts";
/** What a Dream job carries from admission to its gallery items. */
export interface DreamOrigin {
  prompt: string;
  why: string;
  brief?: string;
  at: string;
  uncensored?: true;
  /** A new idea's optional motifs, paused for later ideas once it is passed as too similar. */
  motifs?: string[];
  pair?: DreamPair;
  /**
   * How the idea came about: "exploit", "explore:<axis>" for the first thing it tried,
   * "continue:<axis>" for the one thing it varied of a liked or kept image or of its project's
   * chat work, "series" for a
   * series' result, "recreate" for a larger re-render, or "animate", "extend" and "remaster" (a
   * kept or liked clip re-rendered at a larger size or on a stronger model) for videos.
   */
  arm?: string;
  /** Maximum joined playback length of a verdict-driven video continuation. */
  videoTotalSeconds?: number;
  /** A clip's variety slot, where Dream's own motion instruction wrote it. */
  motion?: MotionSlot;
  /** Why a video started from its source (`videoSources`), such as "liked-new". */
  source?: string;
  /** The project whose brief the idea follows. */
  projectId?: string;
  /** What fed it, merged with what its writing stage drew (`WrittenPrompt`). */
  inputs?: DreamInputs;
  /**
   * A proposed project's sample (domain/inbox.ts), by the proposal's id: a draft, out of the deck,
   * gallery and taste until the proposal is accepted.
   */
  draft?: string;
  state?: "draft";
}
/**
 * A series: Dream follows a liked or kept image's character through one night or day, a later time
 * and a new place each result, on its profile with its LoRAs, size and references, grouped as one
 * result set.
 */
interface DreamSeries {
  id: string;
  /** The liked or kept image it follows. */
  itemId: string;
  title: string;
  /** Each result's place and time of night or day (`night`), in order. */
  stops: { title: string; place: string; night: string }[];
  /** The next result's position in the set. */
  index: number;
  length: number;
}
interface ProjectSeries {
  id: string;
  projectId: string;
  title: string;
  index: number;
  length: number;
}
type DreamState = "unseen" | "kept" | "discarded" | "draft";
/** Every Dream result's state: the whole pool. */
const poolStates: DreamState[] = ["unseen", "kept", "discarded"];
/** A Dream video's source, and why it was chosen (recorded on the card as `dream.source`). */
type DreamVideoSource = { item: DreamItem; extend: boolean; project?: Project; reason: string };
/** A source's set, job and prompt, which its near copies share. */
const lineage = (item: DreamItem) =>
  [
    item.resultSet?.id && `set:${item.resultSet.id}`,
    item.jobId && `job:${item.jobId}`,
    item.prompt && `prompt:${item.prompt}`,
  ].filter((key): key is string => Boolean(key));
/**
 * A gallery read narrowed in SQL (gallery/store.ts): Dream states, arms (by prefix) and comparison
 * sides, liked or disliked items (`rating`), liked items with kept results (`liked`), kind, status,
 * the chats that asked for them, ids or the first `limit` in gallery order.
 */
type DreamQuery = {
  dreamState?: DreamState | DreamState[];
  dreamArm?: string | string[];
  dreamProject?: string;
  notDreamArm?: string;
  /** Leaves out every Dream result. */
  notDream?: true;
  /** Keeps (or leaves out) items something finished was made from. */
  downstream?: boolean;
  dreamPair?: boolean;
  dreamPassReason?: DreamPassReason;
  dreamDecidedSince?: string;
  liked?: boolean;
  rating?: "liked" | "disliked";
  type?: string;
  status?: string;
  conversationIds?: string[];
  ids?: string[];
  jobIds?: string[];
  ownGeneration?: boolean;
  promptedProfiles?: string[];
  dreamDraft?: string;
  uploaded?: boolean;
  unlisted?: boolean;
  limit?: number;
  /** Made by then (ms). */
  before?: number;
  /** This many matches at random. */
  sample?: number;
};
type Rating = "liked" | "disliked" | null;
/** A gallery item's Dream record; only a kept item shows in the gallery. */
interface DreamMark extends Omit<DreamOrigin, "state"> {
  state: DreamState;
  decidedAt?: string;
  passReason?: DreamPassReason;
  singlePass?: true;
  superLiked?: true;
  /** The former project kept feedback local when it was removed. */
  localTaste?: true;
  /** Undo must preserve older Taste signals when this verdict was local. */
  localVerdict?: true;
  comparison?: { delta: number; previousRating: Rating; liked?: true };
}
export type DreamItem = QueueMedia & {
  number?: number;
  id?: string;
  title?: string;
  jobId?: string;
  parentItemId?: string;
  playbackDurationMs?: number;
  type?: string;
  status?: string;
  prompt?: string;
  rating?: NonNullable<Rating>;
  createdAt?: string;
  settings?: Record<string, unknown>;
  caption?: { text?: string; tags?: unknown };
  resultSet?: DreamResultSet & { context?: ResultContext };
  /** The chat that asked for it. */
  chat?: { conversationId: string };
  dream?: DreamMark;
  /** How it fits its project's brief (domain/review.ts). */
  review?: Review;
};
type DreamReadiness = Pick<DreamItem, "id" | "type" | "status" | "dream" | "resultSet">;
/** A ready generation profile the account may use. */
export interface DreamProfile extends NonNullable<Parameters<typeof availableResolutions>[0]> {
  id: string;
  provider?: string;
  uncensored?: boolean;
  kind?: string;
  label?: string;
  model?: string;
  workflow?: string;
  defaults?: GenerationInput;
  capabilities?: {
    startImage?: boolean;
    cfg?: boolean;
    negativePrompt?: boolean;
    steps?: boolean;
    defaultLoras?: boolean;
    sound?: boolean;
    transparent?: boolean;
  };
  mediaInputs?: { id: string; required?: boolean; role?: string }[];
  /** Whether it edits with its references, keeping a character's identity in new scenes. */
  editReferences?: boolean;
  maxLoras?: number;
  /** The LoRA files this profile can load. */
  options?: { loras?: string[]; resolutions?: string[] };
  backend?: string;
  backendOptions?: {
    id: string;
    profile?: DreamProfile;
    ready?: boolean;
    references?: number;
    loras?: boolean;
  }[];
  aspectPresets?: {
    label: string;
    w: number;
    h: number;
    sizes?: Record<string, { w: number; h: number }>;
  }[];
}
/** The account's LoRA library: liked or disliked per LoRA. */
export interface DreamLoraLibrary {
  ratings: Record<string, "liked" | "disliked">;
}
interface DreamLora {
  name: string;
  strength: number;
  enabled: true;
  triggers?: boolean | string[];
}
/** A LoRA to load, without a strength where Dream has learnt none. */
type DreamLoraPick = Omit<DreamLora, "strength"> & { strength?: number };
/** A Library import or Inspiration image to seed an idea from, with its profile and LoRAs where known. */
export interface DreamInspiration {
  prompt: string;
  profileId?: string;
  loras: { name: string; strength: number }[];
}
/** What an account may do, or null once it is gone; `account` is undefined in single-user mode. */
export interface DreamAccess {
  account?: GenerationAccount;
  uncensored: boolean;
}
const text = (value: unknown, limit = maxPromptCharacters) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";
/** A Dream job's writing request as admission keeps it (prompt-stage.ts): only its own fields. */
export function dreamRequest(value: Record<string, unknown>): DreamWriting {
  const series = value.series as Record<string, unknown> | undefined;
  const pinned = text((value.pins as Record<string, unknown> | undefined)?.characters, 100);
  const strings = Object.fromEntries(
    (
      [
        ["reword", maxPromptCharacters],
        ["like", maxPromptCharacters],
        ["inspiration", 1000],
        ["note", 200],
        ["feature", 200],
        ["project", 100],
        ["draft", 100],
        ["seed", maxPromptCharacters],
        ["vary", 20],
      ] as const
    ).flatMap(([key, limit]) => (text(value[key], limit) ? [[key, text(value[key], limit)]] : [])),
  );
  return {
    kind: "dream",
    ...(value.uncensored === true ? { uncensored: true } : {}),
    ...(value.explore === true ? { explore: true as const } : {}),
    ...strings,
    ...(pinned ? { pins: { characters: pinned } } : {}),
    ...(series && typeof series === "object" && text(series.id, 64)
      ? {
          series: {
            id: text(series.id, 64),
            place: text(series.place, 300),
            night: text(series.night, 100),
            index: Math.max(0, Number(series.index) || 0),
            length: Math.max(1, Number(series.length) || 1),
          },
        }
      : {}),
    loras: (Array.isArray(value.loras) ? value.loras : [])
      .map((name) => text(name, 300))
      .filter(Boolean)
      .slice(0, 8),
  };
}
type Reach = "online" | "offline" | "parked";
const unreachable = (what: string, reach: Reach) =>
  reach === "parked"
    ? `${what} is stopped: an administrator can start it in Settings › Workers.`
    : `${what} is offline.`;
type DreamAttempt = {
  status: DreamStatus;
  reason?: string;
  imagesDone?: boolean;
  retryAt?: number;
};
type LimitReset = { day: string; createdAt: string; ids: string[] };
interface DreamRecord {
  settings: DreamSettings;
  /** The last already-admitted job boundary per kind at a reset of the daily limit. */
  limitReset?: Partial<Record<Kind, LimitReset>>;
  /** Dream's hidden session for its jobs. */
  session?: string;
  /** The latest Dream prompts outside projects, newest first and shortened, so new ones don't repeat them. */
  recent: string[];
  /** Those ideas' titles (or opening words), newest first, for the writer to avoid. */
  subjects?: string[];
  /** Optional motifs from recent fresh concepts, one entry per concept. */
  motifs?: string[][];
  /** Gallery images comparisons started from, newest first, so each is varied once. */
  compared?: string[];
  /** More Like This: the next few ideas stay close to this result. */
  steer?: { itemId?: string; prompt: string; profileId?: string; remaining: number };
  /** The latest view of the Dream page, and when the visit before this one ended (`since`). */
  visit?: { at: string; since?: string };
  /** The series under way. */
  series?: DreamSeries;
  projectSeries?: ProjectSeries;
  /** The liked or kept images Dream continued or started a series from, newest first. */
  seeds?: string[];
  /** Inspiration prompts used most recently, so saved ideas take turns. */
  inspirations?: string[];
  /** Each compared image's rating (`elo`), by item id. */
  ratings?: Record<string, number>;
  /** Images Dream animated and videos it extended or remastered, newest first, so each is used once. */
  animated?: string[];
  extended?: string[];
  remastered?: string[];
  /** Kept or liked videos awaiting their next segment, in verdict order. */
  continuations?: string[];
}
type Kind = "image" | "video";

/**
 * Dream's image deck mix follows the account's shares (`mixNew`, `mixComparisons`, `mixExisting`,
 * relative to their sum) over its latest `deckWindow` cards (a comparison or set is one card): new
 * ideas (exploring or exploiting by `exploreShare`), comparisons of a liked or kept image's prompt,
 * and existing work (recreations, variations and series of liked results). The kind furthest below
 * its share goes next (`deckOrder`), falling back to the next enabled kind where it can't.
 */
const deckWindow = 50;
type DeckKind = "new" | "comparison" | "existing";
/** The deck's kinds, furthest below their share first, given its latest cards. */
export function deckOrder(
  counts: Record<DeckKind, number>,
  { mixNew, mixComparisons, mixExisting }: DreamSettings = dreamDefaults,
): DeckKind[] {
  const mix = { new: mixNew, comparison: mixComparisons, existing: mixExisting };
  const sum = mix.new + mix.comparison + mix.existing;
  const total = counts.new + counts.comparison + counts.existing;
  const deficit = (kind: DeckKind) => mix[kind] / sum - (total ? counts[kind] / total : 0);
  return (["new", "comparison", "existing"] as const)
    .filter((kind) => mix[kind] > 0)
    .sort((a, b) => deficit(b) - deficit(a) || mix[b] - mix[a]);
}

/**
 * The video profiles that would remaster a clip made at its size on `source`, a profile or its
 * recorded defaults (tierOf): none weaker or framing it smaller, each framing it at
 * `remasterScale` times its pixels or of a stronger tier.
 */
export function remasterTargets(
  { width, height }: { width: number; height: number },
  source: Pick<DreamProfile, "defaults">,
  profiles: DreamProfile[],
) {
  if (!(width > 0 && height > 0)) return [];
  const sourceRank = tierRanks[tierOf(source)];
  return profiles.filter((profile) => {
    const rank = tierRanks[tierOf(profile)];
    const frame = frameSize(profile, width, height);
    const scale = frame ? (frame.width * frame.height) / (width * height) : 0;
    return rank >= sourceRank && scale >= 1 && (rank > sourceRank || scale >= remasterScale);
  });
}

/**
 * Shares of Dream's ideas, in percent. The deck mix (`deckOrder`), uncensored share
 * (`uncensoredPercent`) and More Like This are separate.
 * - inspiration: of fresh image concepts, those seeded from a Library import or Inspiration image,
 *   adapted, never copied; prompt-only exploration uses its ready profile and LoRAs, while
 *   equipment experiments retain their chosen profile and LoRAs
 * - lora: of exploited ideas, those that load one LoRA
 */
const shares = {
  inspiration: 75,
  lora: 40,
};
/**
 * A profile whose results with a LoRA keep at least `rate` of `least` judged ones loads one for
 * `share` percent of its exploited ideas instead.
 */
const keptLoras = { least: 10, rate: 0.75, share: 70 };
/**
 * Explored profiles weigh by their keep rate; one kept less than `rate` of at least `least`
 * judged results is left alone until those verdicts age out.
 */
const exploredProfiles = { least: 20, rate: 0.3 };
/** Fewest steps Dream runs a family's models at: Krea 2 keeps far more at 8 steps than at 4. */
const leastSteps: Record<string, number> = { "family:krea2": 8 };
/** Learnt shapes weigh this much less where they keep poorly: 2:3 keeps about half as often. */
const shapeWeights: Record<string, number> = { "0.67": 0.5 };
/**
 * A plain Pass (`skip`) and Not My Taste dislike a result, which stays in Discards for reference;
 * Too Similar and Glitch say nothing about taste.
 */
const disliking = (reason: DreamPassReason) => reason === "taste" || reason === "skip";
/** Fresh ideas Dream draws for one job before setting it aside when each is unusable. */
const ideaDraws = 3;
/** Percent of Dream's images that start a series, where the account has a liked or kept image. */
const seriesShare = { off: 0, occasional: 2, moreOften: 8 };
/** A Dream video's source keeps its set, job and prompt resting this long (`busyLineages`). */
const sourceRestMs = 86_400_000;
/** Percent of standalone still animations that try a checked modifier when one is available. */
const animateModifierShare = 25;
/** Percent of compatible video runs that try one more LoRA when the source supports it. */
const videoLoraShare = 25;
/** Percent of videos that remaster a kept or liked clip, drawn only while one qualifies (`remaster`). */
const remasterShare = 10;
/** A remaster's frame has at least this many times its source's pixels, unless its model is a stronger tier. */
const remasterScale = 1.25;
const tierRanks: Record<string, number> = { turbo: 0, fast: 1, standard: 2, quality: 3 };
/** The weight left to the video model Dream used last, so consecutive videos change model. */
const lastVideoModelWeight = 0.25;
/**
 * Most ideas create new concepts, even when they try another profile or LoRA. A smaller share
 * continues liked work; explicit More Like This, comparisons and series keep their own rules.
 * Verdicts adapt the share of new ground without letting familiar concepts dominate again.
 */
const exploreShare = { start: 0.95, low: 0.45, high: 0.98, window: 100 };
/** A chat keeps its project this long after its latest request, then hands it to Dream. */
const handOffMs = 3_600_000;
/** A handed-off project continues from its latest few chat images and its newest few picks. */
const seedLatest = 6;
const seedPicks = 6;
/** Where a series is set. */
const seriesPlaces: [string, string][] = [
  ["Rooftop Bar", "a rooftop bar above the city"],
  ["Back Street", "a neon-lit back street in the rain"],
  ["Diner", "an all-night diner"],
  ["Hotel Room", "a hotel room high above the city"],
  ["Beach", "a quiet beach with the city lights across the water"],
  ["Jazz Club", "a jazz club"],
  ["Night Market", "a night market"],
  ["Subway", "an empty subway platform"],
  ["Terrace", "a penthouse terrace"],
  ["Backstage", "a backstage dressing room"],
];
const seriesNights: [string, string][] = [
  ["Dusk", "dusk, the last light fading"],
  ["Evening", "early evening"],
  ["Late Evening", "late evening"],
  ["Midnight", "midnight"],
  ["Small Hours", "the small hours"],
  ["Before Dawn", "just before dawn"],
];
const seriesDayPlaces: [string, string][] = [
  ["Farmers Market", "a busy farmers market"],
  ["Hiking Trail", "a hiking trail above a lake"],
  ["Park", "a sunny city park"],
  ["Boardwalk", "a seaside boardwalk"],
  ["Botanical Garden", "a botanical garden glasshouse"],
  ["Cafe Terrace", "a sidewalk cafe terrace"],
  ["Sailboat", "a small sailboat on open water"],
  ["Flower Field", "a field of wildflowers"],
  ["Old Town Square", "an old town square"],
  ["Beach", "a bright beach at midday"],
];
const seriesDays: [string, string][] = [
  ["Early Morning", "early morning, soft low sun"],
  ["Morning", "mid-morning"],
  ["Midday", "midday"],
  ["Afternoon", "early afternoon"],
  ["Late Afternoon", "late afternoon"],
  ["Golden Hour", "golden hour"],
];
/** A series spends one night out or one day out, each through its own places and times. */
const seriesOutings = [
  { title: "Night Out", places: seriesPlaces, times: seriesNights },
  { title: "Day Out", places: seriesDayPlaces, times: seriesDays },
];
/**
 * Projects share Dream's turns by how their results fare (`turnShares`). Stats read the newest
 * `read` Dream results and last `keptMs`; a project card shows its newest `results`.
 */
const turns = { floor: 0.5, favoured: 2, read: 1000, keptMs: 5 * 60_000, results: 8 };
/** A proposed project runs this many samples before it is accepted. */
const draftSamples = 3;
/** A project's idea sees this many of the project's latest ones. */
const projectIdeasShown = 6;
/** Dream remembers this many of the images it animated and videos it extended or remastered. */
const usedLimit = 500;
/** Dream remembers this many of its latest ideas to avoid repeating them. */
const recentIdeas = 100;
/** The writer avoids this many of the latest disliked subjects. */
const avoidDislikes = 8;
/**
 * Each new idea sees a few of the taste profile's likes and one of its styles, drawn afresh, so
 * no idea works through the whole profile as a checklist; and a few of the account's own liked
 * examples from outside Dream. A fresh concept (`explore`) sees fewer of both,
 * so familiar motifs don't lead it.
 */
const tasteDraw = {
  likes: [2, 3],
  exploreLikes: [1, 2],
  styles: 1,
  prompts: [4, 6],
  explorePrompts: [0, 2],
};
/** Profiles and LoRAs weigh by their keep rate over this many of the latest judged Dream images. */
const judgedRates = 200;
/** Dream revisits a concept only once it is liked more than twice. */
const featuredLikes = 3;
/**
 * Calibration seeds and the writer's liked prompts draw from the account's likes. Calibration
 * sometimes includes Dream's own results and keeps.
 */
const seedSample = 9;
const recreationAxes = ["size", "profile", "lora"] as const;
const ownSeedEvery = 4;
/** Recent automatic variants block their source concepts from being picked again. */
const recentSeeds = 30;
const compareSeeds = 10;
const similarPassDays = 14;
const similarPassLimit = 12;
/**
 * A comparison's answer rates its images by Elo: each starts at `start` and a winner takes
 * up to `k` from the other sides, Both and Neither drawing them together.
 * Calibration considers up to `winners` images rated above the start.
 */
const elo = { start: 1500, k: 32, winners: 3 };
const tickMs = 45_000;
const imagesBeforeVideoTurn = 5;
/**
 * A Dream video that found no model to run on waits until the account's video profiles change, or
 * this long, before trying again.
 */
const videoRecheckMs = 3_600_000;
/** Failed writes back off from one tick, doubling up to this. */
const maxBackoffMs = 600_000;
/** Dream explores the profile an account ran fewest jobs on over this many days. */
const recentDays = 30;
/** Dream sets a profile aside once its last three Dream jobs within six hours all failed. */
const failStreak = 3;
/** Percent of an account's ideas written uncensored, where it has Uncensored. */
const uncensoredPercent = 40;
const failWindowMs = 6 * 3_600_000;
const judgedLimit = 2000;
/** One comparison in this many compares three variants, where the base and quota allow. */
const tripleEvery = 4;
/** How often each kind of comparison is drawn, where the base offers it, in percent. */
const pairWeights: Record<PairAxis, number> = {
  cfg: 2,
  lora: 30,
  profile: 35,
  steps: 3,
  strength: 25,
  wording: 5,
};
/** More Like This steers this many of the next ideas. */
const steerCount = 2;
/** Dream page views this close together are one visit. */
const visitGapMs = 30 * 60_000;
const roundTo = (value: number, step: number) => Math.round(value / step) * step;
/** Added to a recommended negative prompt, where the profile uses one. */
const faceNegative = () => promptInstruction("dream-negative");
/**
 * A Dream clip's variety slot, recorded on its card as `dream.motion`: its energy, number of shots,
 * camera, event and tone.
 */
export interface MotionSlot {
  energy: string;
  shots: number;
  camera: string;
  event: string;
  tone: string;
}
/** Each part's choices as [value, target share, what the writer is told]. */
type MotionChoices<T> = [T, number, string][];
const motionEnergies: MotionChoices<string> = [
  ["calm", 25, "calm: unhurried real-time movement around one small but visible event"],
  ["moderate", 40, "moderate: purposeful real-time movement, a clear event and a reaction"],
  [
    "high",
    35,
    "high action: fast, physical, full-body movement with visible momentum, such as running, jumping, dancing, throwing, catching, a collision or a chase",
  ],
];
const motionShots: MotionChoices<number> = [
  [1, 50, "one continuous take"],
  [2, 35, "two shots: cut on the action at about the middle to a new angle or shot size"],
  [3, 15, "three shots: cut on the action at about each third to a new angle or shot size"],
];
/** A clip this long or longer may cut once; one at least `threeShotSeconds` long, twice. */
const twoShotSeconds = 6;
const threeShotSeconds = 8;
const motionCameras: MotionChoices<string> = [
  ["handheld", 1, "handheld, close to the action, with a slight shake"],
  ["orbit", 1, "an arc around the subject as they move"],
  ["pull-back", 1, "a pull-back that reveals more of the place as the event lands"],
  ["push-in", 1, "a push-in at medium speed, timed to the event"],
  ["static", 1, "a locked-off frame that the action crosses or fills"],
  ["tracking", 1, "a tracking shot that moves alongside the subject"],
];
const motionEvents: MotionChoices<string> = [
  ["exchange", 1, "an exchange with someone in frame, or someone stepping in from out of frame"],
  ["mishap", 1, "a surprise or mishap in the scene and how they deal with it"],
  ["move", 1, "a full-body move: they get up, walk, run, turn or change position"],
  ["place", 1, "something in the place changes and they respond"],
  ["prop", 1, "they use a prop that is in the frame, and it does something"],
  ["reveal", 1, "a reveal: they show, open or uncover something in the scene"],
];
const motionTones: MotionChoices<string> = [
  "confident",
  "playful",
  "tender",
  "tense",
  "wistful",
].map((tone) => [tone, 1, tone]);
/** The clips a new clip's slot balances against. */
const motionSlotHistory = 20;
/**
 * The next clip's slot: in each part, the choice furthest below its target share among the `recent`
 * slots (oldest first), ties drawn by `random`, cutting only where the clip's `seconds` allow it.
 */
export function motionSlot(
  recent: Partial<MotionSlot>[],
  seconds: number,
  random: (size: number) => number,
): MotionSlot {
  const window = recent.slice(-motionSlotHistory);
  const choose = <T>(choices: MotionChoices<T>, part: keyof MotionSlot) => {
    const total = choices.reduce((sum, [, share]) => sum + share, 0);
    const behind = ([value, share]: MotionChoices<T>[number]) =>
      (share / total) * (window.length + 1) - window.filter((slot) => slot[part] === value).length;
    const most = Math.max(...choices.map(behind));
    const tied = choices.filter((choice) => behind(choice) > most - 1e-9);
    return tied[random(tied.length)][0];
  };
  const shots = motionShots.filter(
    ([count]) => count === 1 || seconds >= (count === 2 ? twoShotSeconds : threeShotSeconds),
  );
  return {
    energy: choose(motionEnergies, "energy"),
    shots: choose(shots, "shots"),
    camera: choose(motionCameras, "camera"),
    event: choose(motionEvents, "event"),
    tone: choose(motionTones, "tone"),
  };
}
/** What the writer is told of a clip's `slot`. */
export function motionBeat(slot: MotionSlot) {
  const told = <T>(choices: MotionChoices<T>, value: T) =>
    choices.find(([choice]) => choice === value)![2];
  return [
    `Energy: ${told(motionEnergies, slot.energy)}.`,
    `Shots: ${told(motionShots, slot.shots)}.`,
    `Camera: ${told(motionCameras, slot.camera)}.`,
    `Event: ${told(motionEvents, slot.event)}.`,
    `Tone: ${slot.tone}.`,
  ].join(" ");
}
/** Dream's recent clip prompts shown to the writer, so a new clip doesn't repeat them. */
const recentMotionPrompts = 5;
/** Stock beats Dream's clips drift into; one in at least a fifth of recent clips is left out. */
const stockBeats: [string, RegExp][] = [
  ["laughing, giggling or chuckling", /\b(laugh|giggl|chuckl)/i],
  ["grinning or smiling", /\b(grin|smil)/i],
  [
    "looking or turning to the camera",
    /\b(look|glanc|gaz|turn)\w*\b[^.]{0,40}\b(camera|lens|viewer)\b/i,
  ],
  [
    "touching, tucking or flipping hair",
    /\b(tuck|flip|brush|push|toss|sweep)\w*\b[^.]{0,30}\bhair\b/i,
  ],
  ["rocking back on the heels", /\bback on(to)? (her|his|their) heels\b/i],
  ["a sigh, exhale or long breath", /\b(sigh|exhal|breath)/i],
];
/** The clips a new clip is compared with for stock beats and spoken lines. */
const motionHistory = 10;
/** What the recent clip `prompts` (oldest first) repeated, for the writer to leave out of the next. */
export function motionRepeats(prompts: string[]) {
  const recent = prompts.slice(-motionHistory);
  const beats = stockBeats
    .filter(
      ([, pattern]) => recent.filter((prompt) => pattern.test(prompt)).length * 5 >= recent.length,
    )
    .map(([label]) => label);
  const lines = new Set(
    recent.flatMap((prompt) =>
      [...prompt.matchAll(/["“]([^"”]{3,80})["”]/g)].map((match) => match[1]),
    ),
  );
  return [
    beats.length &&
      `Recent clips kept repeating these beats; leave them out this time: ${beats.join("; ")}.`,
    lines.size &&
      `Lines recent clips already spoke; write a different line or none: ${[...lines].map((line) => `"${line}"`).join(" ")}`,
  ].filter(Boolean);
}
/**
 * Animate's Custom instruction for Dream's clips (prompt-animate.ts): a clip in which something
 * happens, following its variety `slot`, knowing what the still was made for and the clips Dream
 * made lately.
 */
const motionInstruction = (uncensored: boolean, slot: MotionSlot, context: string) =>
  promptInstruction("dream-motion", {
    beat: motionBeat(slot),
    expressions: naturalFaces(),
    extendedThemes: uncensored ? promptInstruction("extended-themes-motion") : "",
    context,
  });

const kindOf = (value: { kind?: unknown; type?: unknown }): Kind =>
  value.kind === "video" || value.type === "video" ? "video" : "image";
function matchingImageCanvas(profile: DreamProfile, width: number, height: number) {
  if (!(width > 0 && height > 0)) return;
  if (isCloudProfile(profile)) {
    const resolution = profile.options?.resolutions?.find((tier) =>
      profile.aspectPresets?.some(
        ({ sizes }) => sizes?.[tier]?.w === width && sizes[tier].h === height,
      ),
    );
    return resolution ? { width, height, resolution } : undefined;
  }
  if (
    snapDimension(width, profile.constraints?.width) === width &&
    snapDimension(height, profile.constraints?.height) === height
  )
    return { width, height };
}

function largerImageSize(
  profile: DreamProfile,
  input: GenerationInput,
  size: { width: number; height: number },
) {
  const { width, height } = size;
  const larger = (w: number, h: number) => w >= width && h >= height && (w > width || h > height);
  if (input.inpaint) return;
  if (isCloudProfile(profile)) {
    const choices = profile.options?.resolutions || [];
    const aspect = profile.aspectPresets?.find(({ sizes }) =>
      Object.values(sizes || {}).some(({ w, h }) => w === width && h === height),
    );
    const previous = choices.indexOf(String(input.resolution || ""));
    for (const resolution of choices.slice(previous + 1)) {
      const next = aspect?.sizes?.[resolution];
      if (next && larger(next.w, next.h))
        return { label: resolution.toUpperCase(), resolution, width: next.w, height: next.h };
    }
    return;
  }
  const prior = input.resolutionTier;
  const previous = isResolution(prior) ? resolutions.indexOf(prior) : -1;
  for (const tier of availableResolutions(profile, { ...input, ...size })) {
    if (resolutions.indexOf(tier) <= previous) continue;
    const next = resolutionSize(size, tier, profile);
    if (larger(next.width, next.height)) return { label: tier, resolutionTier: tier, ...next };
  }
}

/**
 * Each project's share of Dream's project turns: kept and liked results over judged ones and the
 * average review, both starting even, so a new project begins at an equal share. Every active
 * project keeps at least `turns.floor` of an equal share; one the person favours weighs
 * `turns.favoured` times; a paused one takes none.
 */
export function turnShares(
  projects: Pick<Project, "id" | "paused" | "favoured">[],
  stats: Map<string, Pick<ProjectStats<unknown>, "kept" | "liked" | "discarded" | "review">>,
) {
  const active = projects.filter((project) => !project.paused);
  const weight = (project: (typeof projects)[number]) => {
    const { kept = 0, liked = 0, discarded = 0, review = null } = stats.get(project.id) || {};
    const keep = (kept + liked + 1) / (kept + discarded + liked + 2);
    const score = ((review ?? 5.5) - 1) / 9;
    return ((keep + score) / 2) * (project.favoured ? turns.favoured : 1);
  };
  const total = active.reduce((sum, project) => sum + weight(project), 0);
  return new Map(
    projects.map((project) => [
      project.id,
      project.paused
        ? 0
        : (turns.floor + ((1 - turns.floor) * active.length * weight(project)) / total) /
          active.length,
    ]),
  );
}

/**
 * Dream: while nothing else runs, Studio makes images (and, if asked, videos of its best stills
 * and more of its best videos) for each account that turned it on, from its taste profile and
 * liked prompts, exploring new models, LoRAs and imports and carrying a character through a
 * series by `shares`, and samples the projects its Inbox proposes. Each account has at most
 * one Dream job per worker, queued below every account's own work, where it waits until that work
 * is done.
 * Results stay in Dream's pool, out of every gallery listing, until the person keeps them.
 * Personal settings live in the runtime document store as `dream:<ownerId>`.
 */
export function createDream(options: {
  dataDir: string;
  /** The shared delay measured from each account's most recent generation request. */
  idleMinutes(kind: Kind): number;
  /** The settings an administrator forces on every account, over its own choice. */
  overrides?(): Partial<DreamSettings>;
  /** The most each account may choose for each amount; read settings stay within them. */
  limits?(): DreamLimits;
  store: Store;
  taste: Taste;
  owners(): string[];
  access(ownerId: string): DreamAccess | null;
  /**
   * The account's ready, granted profiles, the deployment's default model per kind and that
   * default by the side it runs on (generation-defaults.ts `defaultSides`).
   */
  catalogue(
    ownerId: string,
    account?: GenerationAccount,
    readyOnly?: boolean,
  ): Promise<{
    profiles: DreamProfile[];
    defaults?: { imageModel?: string; videoModel?: string };
    preferred?: Partial<Record<Kind, { cloud?: string; local?: string }>>;
  }>;
  /** The account's projects, in order; each new idea follows the next one's brief. */
  projects(ownerId: string): Project[];
  /** Each attached chat's project and latest request (domain/projects.ts). */
  chats(ownerId: string): Chats;
  /** The context the account's chats gave, newest first (domain/chat-notes.ts). */
  notes?(ownerId: string): ChatNote[];
  /** Whether the text model and the worker for a kind are reachable, or parked (stopped on purpose). */
  online(kind: Kind, backend: "local" | "cloud"): Promise<{ text: Reach; media: Reach }>;
  keepsWaitingWork?(resource: string): boolean;
  /** Whether cloud work holds back near its usage limit, so Dream's Cloud runs locally. */
  cloudHeld?(): Promise<boolean>;
  /** How many Dream jobs an account may have at once: one per media worker, so every idle GPU dreams. */
  slots(): number;
  writer: DreamWriter | null;
  /** The owner's text writer (account-policy.ts `promptWriter`), Dream's writing included. */
  text(ownerId: string): TextWriter;
  guide(profile: DreamProfile): unknown;
  /** The negative prompt the profile's guide recommends for the input, "" where it takes none. */
  negative(profile: DreamProfile, input: GenerationInput): string;
  /** The owner's gallery records the query matches, Dream's pool included, newest first. */
  gallery(ownerId: string, query: DreamQuery): DreamItem[];
  /** Only the fields needed to decide which of the owner's unseen results are ready. */
  unseenReadiness(ownerId: string): DreamReadiness[];
  /** How many of the owner's gallery records the query matches. */
  count(ownerId: string, query: DreamQuery): number;
  /** The owner's gallery records with these ids, Dream's pool included. */
  items(ownerId: string, ids: string[]): DreamItem[];
  /** The records the normal gallery shows. */
  visible(items: DreamItem[]): DreamItem[];
  visibleGenerations(ownerId: string, query: DreamQuery): Promise<DreamItem[]>;
  /** How alike two items' images are (Image Search), undefined where either is not read. */
  likeness(a: DreamItem, b: DreamItem): number | undefined;
  /** Saves an item's Dream record and its rating (none where undefined). */
  mark(
    ownerId: string,
    itemId: string,
    dream: DreamMark,
    rating: NonNullable<Rating> | undefined,
  ): void;
  /** Applies a deck rating through the gallery's usual rating and taste updates. */
  rate(ownerId: string, itemId: string, rating: Rating, teach?: boolean): void;
  /** Deletes the owner's items and their files, as the gallery's own delete does. */
  remove(ownerId: string, itemIds: string[]): void;
  /** The account's LoRA library, or null where it may not use LoRAs. */
  loraLibrary(ownerId: string): DreamLoraLibrary | null;
  /** The LoRAs the catalogue marks uncensored; Dream loads them only with Uncensored. */
  uncensoredLoras(): ReadonlySet<string>;
  /**
   * The LoRAs that can run on the profile (its model family), strengths within published ranges;
   * one without a strength starts at its recommended one.
   */
  fitLoras(profile: DreamProfile, loras: DreamLoraPick[]): DreamLora[];
  /** Strengths to compare a LoRA at, spread across its range around `current` (loraStrengthSpread). */
  loraStrengths(name: string, current: number): number[];
  /** A LoRA's readable name, as the Library shows it. */
  loraName(name: string): string;
  /** A LoRA's coarse job (shared/profiles.ts loraJob); a stack holds one LoRA per job. */
  loraJob(name: string): string | undefined;
  matchVideoLoras(profile: DreamProfile, prompt: string, avoid: string, names: string[]): string[];
  /** What a LoRA does, from its catalogue description. */
  loraDescription(name: string): string | undefined;
  /** Whether a LoRA is a slider or concept, whose one target must be visible to show. */
  loraTargeted(name: string): boolean;
  /** Of `names`, those whose target the shot `text` describes visibly (the assistant's LoRA check). */
  visibleLoras(
    ownerId: string,
    profile: DreamProfile,
    text: string,
    negative: GenerationInput["negative"],
    names: string[],
  ): Promise<string[]>;
  /** The Library's imports and Inspiration images the account may see, none where it may not. */
  inspiration(account?: GenerationAccount): DreamInspiration[];
  /**
   * A gallery image as a reference asset, or with `frame` "last" a video's last frame, or a throw
   * when it can't be one.
   */
  reference(
    account: GenerationAccount | undefined,
    itemId: string,
    frame?: "last",
  ): { id: string; source?: string };
  /** The owner's checked Animate modifiers. */
  animateModifiers?(ownerId: string): readonly string[];
  /** Measures the original video for older gallery records. */
  videoDuration(item: DreamItem): Promise<number | undefined>;
  /**
   * A ready, granted video profile on the selected backend, with its frame size. Extensions
   * retain their exact source profile; a throw where that cannot run.
   */
  videoProfile(
    ownerId: string,
    account: GenerationAccount | undefined,
    frame: {
      width: number;
      height: number;
      extend?: string;
      extendBackend?: string;
      backend: "local" | "cloud";
      /** Seconds per clip; 0 is Auto. */
      seconds: number;
      preferLength?: boolean;
      allowUncensored: boolean;
      cooldowns: ReadonlyMap<string, number>;
      choose?: (profiles: DreamProfile[]) => DreamProfile | undefined;
    },
  ): Promise<{
    profile: DreamProfile;
    size?: ReturnType<typeof frameSize>;
    length: { frames?: number; duration?: number };
  }>;
  /** The account's characters, or null where it may not use People. */
  characters(ownerId: string): Character[] | null;
  /**
   * The Inbox (domain/inbox.ts): it proposes while Studio is idle (answering whether it asked the
   * text model), and lists the new projects it proposes, which Dream samples.
   */
  inbox?: {
    propose(ownerId: string): Promise<boolean>;
    drafts(ownerId: string): { id: string; project: ProjectContent }[];
  };
  admit(
    input: GenerationInput,
    account?: GenerationAccount,
    scope?: GenerationScope,
    origin?: QueueOrigin,
  ): Promise<DomainResponse>;
  cancel(ownerId: string, jobId: string): Promise<unknown>;
  now?: () => number;
  random?: (size: number) => number;
  log?: { info(message: string): void };
}) {
  const { store, now = Date.now, random = randomInt, log = logger } = options;
  const likeUses = likeLedger(options.dataDir, now);
  /** True for about `percent` in every hundred draws. */
  const chance = (percent: number) => random(100) < percent;
  const pick = <T>(items: T[]) => items[random(items.length)];
  const name = (ownerId: string) => `dream:${ownerId}`;
  const loadedProfile = new Map<string, boolean>();
  const limits = () => options.limits?.() ?? defaultDreamLimits;
  function tasteFilter(ownerId: string, projectId?: string) {
    let local: Set<string> | undefined;
    const optedOut = (id?: string) =>
      Boolean(
        id &&
        (local ??= new Set(
          options
            .projects(ownerId)
            .filter((project) => project.localTaste)
            .map((project) => project.id),
        )).has(id),
      );
    return (item: Pick<DreamItem, "dream">) =>
      !item.dream?.localTaste && !optedOut(projectId) && !optedOut(item.dream?.projectId);
  }
  const tasteVerdicts = (ownerId: string) => {
    const contributes = tasteFilter(ownerId);
    return (item: DreamItem) => !item.dream?.localVerdict && contributes(item);
  };
  function read(ownerId: string): DreamRecord {
    const saved = readRuntimeDocument(options.dataDir, name(ownerId)) as
      | Partial<DreamRecord>
      | undefined;
    const overrides = options.overrides?.() ?? {};
    return {
      recent: [],
      ...saved,
      settings: withinDreamLimits(
        Object.fromEntries(
          (Object.keys(dreamDefaults) as (keyof DreamSettings)[]).map((key) => [
            key,
            overrides[key] ?? saved?.settings?.[key] ?? dreamDefaults[key],
          ]),
        ) as DreamSettings,
        limits(),
      ),
    };
  }
  const write = (ownerId: string, record: DreamRecord, patch?: Partial<DreamSettings>) => {
    const saved = readRuntimeDocument(options.dataDir, name(ownerId)) as
      | Partial<DreamRecord>
      | undefined;
    writeRuntimeDocument(options.dataDir, name(ownerId), {
      ...record,
      settings: { ...saved?.settings, ...patch },
    });
    if (patch?.useLoadedProfile !== undefined) loadedProfile.delete(ownerId);
  };
  const stamp = () => new Date(now()).toISOString();
  // The server's local day.
  const day = (time: number) => new Date(time).toDateString();

  const busy = () => store.hasOpenOwnWork();
  // Already queued Dream photos retain their rank. New background work must leave room for
  // waiting foreground jobs to start and for the GPUs to switch back if they are parked.
  const pressed = () => store.hasOpenOwnWork(true);
  /** The account's Dream jobs not yet finished. */
  const held = (ownerId: string) => store.openDreamJobs(ownerId).length;
  function recentDailyJobs(ownerId: string, time: number) {
    // A Dream job's mark is stamped just before it queues, so today's were created since the
    // day's start; a day's slack covers a clock running ahead of the store's.
    const start = new Date(time);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 1);
    return store.dreamJobsSince(ownerId, start.toISOString());
  }
  type DailyJob = ReturnType<typeof recentDailyJobs>[number];
  const dreamDay = (job: DailyJob) => day(Date.parse(job.dreamAt || job.createdAt));
  const countsTowardsLimit = (job: DailyJob) =>
    job.status !== "cancelled" && !(job.status === "failed" && job.awaitsWriting);
  const dailyKey = (kind: Kind) => (kind === "image" ? "dailyImages" : "dailyVideos");
  const countKey = (kind: Kind) => (kind === "image" ? "images" : "videos");
  function ceilingUsage(jobs: DailyJob[], current: string) {
    const admitted: DreamCounts = { images: 0, videos: 0 };
    for (const job of jobs)
      if (countsTowardsLimit(job) && day(Date.parse(job.createdAt)) === current)
        admitted[countKey(kindOf(job))]++;
    return admitted;
  }
  const ceilingMessage = "Dream has reached the administrator's daily ceiling.";
  function daily(
    ownerId: string,
    record = read(ownerId),
    time = now(),
    jobs = recentDailyJobs(ownerId, time),
  ) {
    const today: DreamCounts = { images: 0, videos: 0 };
    const usage: DreamCounts = { images: 0, videos: 0 };
    const current = day(time);
    for (const job of jobs) {
      // An idea the text model never finished writing made nothing.
      if (dreamDay(job) !== current || !countsTowardsLimit(job)) continue;
      const kind = kindOf(job);
      const key = countKey(kind);
      today[key]++;
      const reset = record.limitReset?.[kind];
      if (
        reset?.day !== current ||
        job.createdAt > reset.createdAt ||
        (job.createdAt === reset.createdAt && !reset.ids.includes(job.id))
      )
        usage[key]++;
    }
    const policy = limits();
    const admitted = policy.hardCeiling ? ceilingUsage(jobs, current) : undefined;
    return { today, usage, admitted };
  }
  function remaining(kind: Kind, settings: DreamSettings, counts: ReturnType<typeof daily>) {
    const key = countKey(kind);
    const limit = dailyKey(kind);
    const personal = settings[limit] - counts.usage[key];
    return counts.admitted ? Math.min(personal, limits()[limit] - counts.admitted[key]) : personal;
  }
  /**
   * The owner's Studio generations: visible gallery records of a job this Studio queued for the
   * account (composer, MCP or Dream). Uploads, imports and records rebuilt without a job
   * never reach Dream, so it shows and learns only from what the account made here.
   */
  const generationQuery = (query: DreamQuery): DreamQuery => ({
    ...query,
    ownGeneration: true,
    unlisted: false,
  });
  const generations = (ownerId: string, query: DreamQuery) =>
    options.visible(options.gallery(ownerId, generationQuery(query)));
  const readyGenerations = (ownerId: string, query: DreamQuery) =>
    options.visibleGenerations(ownerId, generationQuery(query));
  const pool = (ownerId: string, state: DreamState) =>
    options.gallery(ownerId, { dreamState: state });
  const admittingComparisons = new Set<string>();
  const orderedSides = <T extends DreamReadiness>(items: T[]) =>
    items.sort((a, b) => a.dream!.pair!.side - b.dream!.pair!.side);
  function completeComparison(items: DreamReadiness[]) {
    const pair = items[0]?.dream?.pair;
    return (
      pair &&
      items.length === (pair.size ?? 2) &&
      items.every(
        (item, side) => item.dream?.pair?.side === side && item.dream.pair.size === pair.size,
      )
    );
  }
  function passedTogether(ownerId: string, mark: DreamMark) {
    const sides = options
      .gallery(ownerId, {
        dreamPair: true,
        dreamPassReason: mark.passReason,
        dreamDecidedSince: mark.decidedAt,
      })
      .filter(
        (item) =>
          item.dream?.pair?.id === mark.pair?.id && item.dream?.decidedAt === mark.decidedAt,
      );
    return completeComparison(orderedSides(sides));
  }
  /** Comparisons and sets are ready when the rest of their work has finished. */
  function readyUnseen<T extends DreamReadiness>(ownerId: string, all: T[], openSeries?: string) {
    const pendingSets = new Set(openSeries ? [openSeries] : []);
    const finished = new Map<string, T[]>();
    for (const item of all) {
      const pair = item.dream?.pair;
      if (pair && item.status === "done") {
        const members = finished.get(pair.id) ?? [];
        members.push(item);
        finished.set(pair.id, members);
      }
      if (finishedItemStatuses.has(item.status || "")) continue;
      const set = dreamSet(item);
      if (set) pendingSets.add(set.id);
    }
    const incomplete = new Set(
      [...finished]
        .filter(([, items]) => !completeComparison(orderedSides(items)))
        .map(([id]) => id),
    );
    const running = new Set(
      incomplete.size ? store.openDreamJobs(ownerId).map((job) => job.pairId) : [],
    );
    return all.flatMap((item) => {
      if (item.status !== "done") return [];
      const pair = item.dream?.pair;
      if (pair) {
        if (admittingComparisons.has(pair.id)) return [];
        // A failed or interrupted comparison leaves its finished results for individual review.
        if (incomplete.has(pair.id))
          return running.has(pair.id)
            ? []
            : [{ ...item, dream: { ...item.dream!, pair: undefined } }];
        return [item];
      }
      const set = dreamSet(item);
      return !set || !pendingSets.has(set.id) ? [item] : [];
    });
  }
  /**
   * The kinds of Dream's latest image cards (`deckOrder`), and how many of the existing ones were
   * recreations.
   */
  function deckCounts(ownerId: string) {
    const cards = new Map<string, DeckKind>();
    let recreated = 0;
    for (const item of options.gallery(ownerId, {
      dreamState: poolStates,
      type: "image",
      limit: deckWindow * 3,
    })) {
      const key = item.dream?.pair?.id ?? dreamSet(item)?.id ?? String(item.id);
      if (cards.has(key)) continue;
      if (cards.size === deckWindow) break;
      const arm = item.dream?.arm ?? "";
      cards.set(
        key,
        item.dream?.pair
          ? "comparison"
          : arm === "recreate" || arm === "series" || arm.startsWith("continue:")
            ? "existing"
            : "new",
      );
      if (arm === "recreate") recreated++;
    }
    const counts = { new: 0, comparison: 0, existing: 0, recreated };
    for (const kind of cards.values()) counts[kind]++;
    return counts;
  }
  /** The series Dream is still adding to. Finished images in a set appear together. */
  function openSeries(ownerId: string, { series, projectSeries, settings }: DreamRecord) {
    if (!settings.enabled || !settings.images || !settings.dailyImages) return;
    if (series) return series.id;
    if (
      projectSeries &&
      turnProjects(ownerId).projects.some(({ id }) => id === projectSeries.projectId)
    )
      return projectSeries.id;
  }
  function unseenCards(ownerId: string, record: DreamRecord) {
    const items = record.settings.enabled
      ? readyUnseen(ownerId, options.unseenReadiness(ownerId), openSeries(ownerId, record))
      : [];
    return dreamCardCounts(items, record.settings);
  }

  function unseen(ownerId: string) {
    const all = pool(ownerId, "unseen");
    return readyUnseen(
      ownerId,
      all,
      all.some(dreamSet) ? openSeries(ownerId, read(ownerId)) : undefined,
    ).reverse();
  }
  let considering: { ownerId: string; latest?: DreamItem[] } | undefined;
  /** Dream's latest image results, leaving out comparisons and series, which are alike by design. */
  function dreamResults(ownerId: string) {
    const read = () =>
      options.gallery(ownerId, {
        dreamState: poolStates,
        type: "image",
        status: "done",
        dreamPair: false,
        notDreamArm: "series",
        limit: diversity.results,
      });
    if (considering?.ownerId !== ownerId) return read();
    return (considering.latest ??= read());
  }
  /**
   * How the latest judged Dream images kept, by profile (`profile:<id>`), LoRA (`lora:<name>`) and
   * a profile's results with any LoRA (`loras:<id>`): a pass for taste counts
   * against them, as a keep counts for them. Its keep rate follows Laplace's rule, so an untried
   * profile or LoRA starts at one half.
   */
  function judgement(ownerId: string) {
    const judged = new Map<string, KeepCount>();
    const contributes = tasteVerdicts(ownerId);
    for (const item of options.gallery(ownerId, {
      dreamState: ["kept", "discarded"],
      type: "image",
      limit: judgedRates,
    })) {
      if (
        !contributes(item) ||
        item.dream?.passReason === "similar" ||
        item.dream?.passReason === "glitch"
      )
        continue;
      const loras = requestedLoras(item.settings ?? {});
      const tags = Array.isArray(item.caption?.tags) ? item.caption.tags : [];
      for (const key of new Set([
        `profile:${item.settings?.profileId}`,
        ...(loras.length ? [`loras:${item.settings?.profileId}`] : []),
        ...loras.map(({ name }) => `lora:${name}`),
        ...tags.map((tag) => `tag:${String(tag).trim().toLowerCase()}`),
      ])) {
        const entry = judged.get(key) ?? { kept: 0, total: 0 };
        entry.total++;
        if (item.dream?.state === "kept") entry.kept++;
        judged.set(key, entry);
      }
    }
    const counts = (key: string) => judged.get(key) ?? { kept: 0, total: 0 };
    return {
      judged,
      counts,
      keepRate(key: string) {
        const { kept, total } = counts(key);
        return (kept + 1) / (total + 2);
      },
    };
  }
  type Judgement = ReturnType<typeof judgement>;
  /**
   * What a profile (`profile:<id>`) or LoRA (`lora:<name>`) weighs after its share of Dream's
   * latest images within a day (`diversity`), times its keep rate (`judgement`).
   */
  function spread(ownerId: string, { keepRate }: Judgement) {
    const jobs = store
      .dreamJobsSince(ownerId, new Date(now() - 86_400_000).toISOString())
      .filter((job) => kindOf(job) === "image")
      .slice(-diversity.results);
    const used = new Map<string, number>();
    for (const job of jobs) {
      const loras = job.loras ? JSON.parse(job.loras) : [];
      for (const key of [
        `profile:${job.profileId ?? undefined}`,
        ...(Array.isArray(loras) ? loras : []).map((lora) => `lora:${lora?.name}`),
      ])
        used.set(key, (used.get(key) || 0) + 1);
    }
    return (key: string) =>
      Math.max(diversity.floor, 1 - (used.get(key) || 0) / Math.max(jobs.length, 1)) *
      keepRate(key);
  }
  /**
   * Profiles whose last `streak` Dream jobs within `failWindowMs` all failed on their worker, so
   * Dream stops spending ideas on them until those failures age out.
   */
  function profileCooldowns(ownerId: string, streak = failStreak) {
    const at = now();
    const outcomes = new Map<string, (number | null)[]>();
    for (const job of store.dreamJobsSince(ownerId, new Date(at - failWindowMs).toISOString())) {
      if (!["completed", "failed"].includes(job.status)) continue;
      // An idea the text model never finished says nothing about the profile.
      if (job.status === "failed" && job.awaitsWriting) continue;
      const until = Date.parse(job.createdAt) + failWindowMs;
      if (until <= at) continue;
      const id = job.profileId || "";
      if (!outcomes.has(id)) outcomes.set(id, []);
      const recent = outcomes.get(id)!;
      recent.push(job.status === "failed" ? until : null);
      if (recent.length > streak) recent.shift();
    }
    return new Map(
      [...outcomes].flatMap(([id, recent]) =>
        recent.length === streak && recent.every((until) => until !== null)
          ? [[id, recent[0]] as const]
          : [],
      ),
    );
  }
  /** The kinds still due today and whether images reached their cap. */
  function kinds(
    { settings, series, projectSeries, steer, continuations }: DreamRecord,
    counts: ReturnType<typeof daily>,
  ) {
    const image = settings.images && remaining("image", settings, counts) > 0;
    const video = settings.videos && remaining("video", settings, counts) > 0;
    const newWork = dreamMixTotal(settings) > 0;
    const videoDue = video && (newWork || continuations?.length);
    const due: Kind[] = [];
    const videoFirst =
      counts.usage.images >= imagesBeforeVideoTurn &&
      counts.usage.videos * settings.dailyImages < counts.usage.images * settings.dailyVideos;
    if (videoDue && videoFirst) due.push("video");
    if (image && (newWork || series || projectSeries || steer?.remaining)) due.push("image");
    if (videoDue && !videoFirst) due.push("video");
    return {
      due,
      imagesDone: settings.dailyImages > 0 && settings.images && !image,
      exhausted: newWork ? capped : mixOff,
    };
  }
  /** A recently admitted request still holds off this kind of background work. */
  function idleWait(ownerId: string, kind: Kind) {
    const minutes = options.idleMinutes(kind);
    if (!minutes) return;
    const cutoff = new Date(now() - minutes * 60_000).toISOString();
    if (store.hasRecentGenerationRequest(ownerId, cutoff))
      return `Dream ${kind}s wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} after your most recent generation request.`;
  }

  /** What stands in the way before counting today's work. */
  function blockedBySettings(ownerId: string, { settings }: DreamRecord) {
    if (!settings.enabled) return { status: "off" as const };
    if (settings.paused) return { status: "paused" as const };
    const running = held(ownerId);
    if (running >= options.slots()) return { status: "generating" as const };
    return null;
  }
  const capped = { status: "capped" as const, reason: "Dream has made today's share." };
  const mixOff = { status: "waiting" as const, reason: "All Dream Mix sources are off." };
  const videoWaitingForWork = "Dream videos wait until other work finishes.";
  const capReason = (reason: string | undefined, imagesDone?: boolean) =>
    reason && imagesDone ? `Dream has made today's images. ${reason}` : reason;

  /** One of the entries drawn by its weight, among those weighing more than nothing. */
  function drawn<T>(entries: [T, number][]) {
    const weighted = entries.filter(([, weight]) => weight > 0).sort((a, b) => b[1] - a[1]);
    let roll =
      (random(1_000_000) / 1_000_000) * weighted.reduce((sum, [, weight]) => sum + weight, 0);
    return weighted.find(([, weight]) => (roll -= weight) < 0)?.[0];
  }
  /** A value drawn by its score among the account's scored attributes that start with `prefix`. */
  const drawnValue = (taste: TasteRecord, prefix: string) =>
    drawn(
      [...taste.scores]
        .filter(([attribute]) => attribute.startsWith(prefix))
        .map(([attribute, { score }]) => [attribute.slice(prefix.length), score]),
    );
  /** A shape drawn by its score (Favourites score high), less for shapes that keep poorly (`shapeWeights`). */
  const favouriteShape = (taste: TasteRecord) =>
    drawn(
      [...taste.scores]
        .filter(([attribute]) => attribute.startsWith("aspect:"))
        .map(([attribute, { score }]) => {
          const shape = attribute.slice("aspect:".length);
          return [shape, score * (shapeWeights[shape] ?? 1)];
        }),
    );
  /**
   * A tag to feature, drawn by its score among the person's favourites and those liked at least
   * `featuredLikes` times; never one excluded or cooling down (`motifs`).
   */
  const featuredTag = (taste: TasteRecord, motifs: string[]) => {
    const own = taste.preferences.favourites?.tags ?? [];
    return drawn(
      [...taste.scores]
        .filter(
          ([attribute, { liked }]) =>
            attribute.startsWith("tag:") &&
            (liked >= featuredLikes || own.includes(attribute.slice(4))),
        )
        .map(([attribute, { score }]): [string, number] => [attribute.slice(4), score])
        .filter(([tag]) => !motifs.some((motif) => mentionsMotif(tag, motif))),
    );
  };
  /**
   * A ready profile of the kind on Dream's side (`profiles`), drawn by its taste score (Favourites
   * score high; `offSide` says when none of them runs there) less its recent share (`spread`), else
   * the kind's default there: the account's own for that side, the catalogue's, or the first.
   */
  function exploitProfile(
    kind: Kind,
    catalogue: Awaited<ReturnType<typeof options.catalogue>>,
    taste: TasteRecord,
    weigh: (key: string) => number,
  ) {
    const profiles = catalogue.profiles.filter((profile) => kindOf(profile) === kind);
    const favourites = taste.preferences.favourites?.models ?? [];
    const scores = new Map(
      [...taste.profiles.image, ...taste.profiles.video].map((entry) => [entry.id, entry.score]),
    );
    const side = profiles.some(isCloudProfile) ? "cloud" : "local";
    const defaultIds = [
      catalogue.preferred?.[kind]?.[side],
      catalogue.defaults?.[kind === "video" ? "videoModel" : "imageModel"],
    ];
    const profile =
      drawn(
        profiles.map((profile) => [
          profile,
          (scores.get(profile.id) ?? 0) * weigh(`profile:${profile.id}`),
        ]),
      ) ||
      defaultIds.flatMap((id) => profiles.filter((profile) => profile.id === id))[0] ||
      profiles[0];
    return {
      profile,
      offSide: Boolean(
        favourites.length && !favourites.some((id) => profiles.some((entry) => entry.id === id)),
      ),
    };
  }
  /**
   * Another ready profile of the kind drawn by its keep rate, those the account ran fewest jobs on
   * lately (unused ones first) weighing double so new and imported models get tried, and none
   * that keeps poorly (`exploredProfiles`); its note says which. Null where there is none.
   */
  function exploreProfile(
    ownerId: string,
    kind: Kind,
    profiles: DreamProfile[],
    chosen: DreamProfile,
    judged: Judgement = judgement(ownerId),
  ) {
    const others = profiles.filter((profile) => {
      const { kept, total } = judged.counts(`profile:${profile.id}`);
      return (
        kindOf(profile) === kind &&
        profile !== chosen &&
        (total < exploredProfiles.least || kept / total >= exploredProfiles.rate)
      );
    });
    if (!others.length) return null;
    const runs = store.profileRuns(
      ownerId,
      new Date(now() - recentDays * 86_400_000).toISOString(),
      others.map((profile) => profile.id),
    );
    const fewest = Math.min(...others.map((profile) => runs.get(profile.id) || 0));
    const profile = drawn(
      others.map((entry): [DreamProfile, number] => [
        entry,
        judged.keepRate(`profile:${entry.id}`) * ((runs.get(entry.id) || 0) === fewest ? 2 : 1),
      ]),
    )!;
    const label = profile.label || modelKeyName(profile.id);
    return {
      profile,
      note: runs.has(profile.id) ? `Exploring ${label}` : `Trying ${label} for the first time`,
    };
  }
  /**
   * The lineage of each source a Dream video started from that is still unseen or was made within
   * `sourceRestMs`, as `lineage` keys: another source sharing one waits behind the rest.
   */
  function busyLineages(ownerId: string) {
    const recent = store
      .jobsSince(ownerId, new Date(now() - sourceRestMs).toISOString())
      .filter((job) => job.dream && kindOf(job.input) === "video");
    const unseen = pool(ownerId, "unseen").filter((item) => item.type === "video");
    const ids = [...recent, ...unseen].map((entry) => entry.parentItemId).filter(Boolean);
    return new Set(options.items(ownerId, ids.map(String)).flatMap(lineage));
  }
  /**
   * What a Dream video starts from, each used once: for a share of videos one of the account's
   * videos to extend, otherwise a still to animate. Liked project stills come first, then liked
   * results nothing has been made from yet (spread by use and age, like-spread.ts), then Dream's
   * kept ones that are just as new (best reviewed first), then liked and kept results that already
   * led somewhere. A source from the same set, job or prompt as a recent or unseen video waits
   * behind all of these. Each carries why it was chosen (`reason`), recorded on the card.
   */
  async function videoSources(ownerId: string, record: DreamRecord): Promise<DreamVideoSource[]> {
    const animated = new Set(record.animated);
    const extended = new Set(record.extended);
    const done = (item: DreamItem, type: string) => item.type === type && item.status === "done";
    const score = (item: DreamItem) => item.review?.score ?? 0;
    const best = (a: DreamItem, b: DreamItem) => score(b) - score(a);
    const liked = await readyGenerations(ownerId, { liked: true, status: "done" });
    const worked = new Set(
      options
        .gallery(ownerId, { liked: true, status: "done", downstream: true })
        .map((item) => String(item.id)),
    );
    const busy = busyLineages(ownerId);
    const held = (item: DreamItem) => lineage(item).some((key) => busy.has(key));
    /** Liked then kept, each new before worked, with held sources after the rest. */
    const ranked = (items: DreamItem[], likes: (items: DreamItem[]) => DreamItem[]) => {
      const tiers = (["liked", "kept"] as const).flatMap((pool) =>
        [false, true].map((used) => {
          const tier = items.filter(
            (item) =>
              (item.rating === "liked") === (pool === "liked") &&
              worked.has(String(item.id)) === used,
          );
          return {
            items: pool === "liked" ? likes(tier) : tier.sort(best),
            reason: `${pool}${used ? "-worked" : "-new"}`,
          };
        }),
      );
      const all = tiers.flatMap(({ items, reason }) => items.map((item) => ({ item, reason })));
      return [
        ...all.filter(({ item }) => !held(item)),
        ...all
          .filter(({ item }) => held(item))
          .map(({ item, reason }) => ({ item, reason: `${reason}-held` })),
      ];
    };
    const videos = record.settings.videoTotalSeconds
      ? []
      : liked.filter(
          (item) =>
            done(item, "video") && item.dream?.arm !== "extend" && !extended.has(String(item.id)),
        );
    const [video] = ranked(videos, (items) => likeUses.order(ownerId, "extend", items, random));
    const { all, projects } = turnProjects(ownerId);
    const active = new Map(projects.map((project) => [project.id, project]));
    const projectIds = new Set(all.map(({ id }) => id));
    const stills = liked.filter((item) => done(item, "image") && !animated.has(String(item.id)));
    const used = active.size ? likeUses.read(ownerId).items : {};
    const projectStills = stills.filter(
      (item) =>
        item.rating === "liked" &&
        active.has(item.dream?.projectId ?? "") &&
        !used[String(item.id)]?.animate &&
        (!record.projectSeries || dreamSet(item)?.id !== record.projectSeries.id),
    );
    const sources = ranked(
      stills.filter(
        (item) =>
          !projectIds.has(item.dream?.projectId ?? "") &&
          (item.rating === "liked" || !item.review?.miss),
      ),
      (items) => likeUses.order(ownerId, "animate", items, random),
    ).map((source) => ({ ...source, extend: false }));
    const remaining =
      video && chance(record.settings.clipContinuationChance)
        ? [{ ...video, extend: true, reason: `extend-${video.reason}` }, ...sources]
        : sources;
    return [
      ...ranked(projectStills, (items) => likeUses.order(ownerId, "animate", items, random)).map(
        ({ item, reason }) => ({
          item,
          extend: false,
          project: active.get(item.dream!.projectId!),
          reason: `project-${reason}`,
        }),
      ),
      ...remaining,
    ];
  }
  /**
   * The series to continue, or for a share of images a new one following a drawn liked or kept
   * image (`seedPick`) through a night or a day (`seriesOutings`): from a drawn time on, through
   * drawn places. Null otherwise; a series whose image is no longer liked or kept,
   * or whose profile is gone, ends.
   */
  async function seriesNext(ownerId: string, record: DreamRecord, profiles: DreamProfile[]) {
    const current = record.series;
    if (current) {
      const [item] = options
        .items(ownerId, [current.itemId])
        .filter((entry) => entry.rating === "liked" || entry.dream?.state === "kept");
      const seed = item && seedOf(ownerId, item, profiles);
      if (seed) return { series: current, seed };
      const latest = read(ownerId);
      delete latest.series;
      write(ownerId, latest);
    }
    const share = seriesShare[record.settings.imageSeries];
    if (!record.settings.mixExisting || !share) return null;
    const seed = await seedPick(ownerId, record, profiles);
    if (!seed || !chance(share)) return null;
    const outing = pick(seriesOutings);
    const places = [...outing.places];
    const first = random(outing.times.length - dreamSeriesLength + 1);
    const stops = outing.times.slice(first, first + dreamSeriesLength).map(([timeTitle, night]) => {
      const [placeTitle, place] = places.splice(random(places.length), 1)[0];
      return { title: `${placeTitle}, ${timeTitle}`, place, night };
    });
    const series: DreamSeries = {
      id: randomUUID(),
      itemId: String(seed.item.id),
      title: seed.item.title ? `${seed.item.title} · ${outing.title}`.slice(0, 80) : outing.title,
      stops,
      index: 0,
      length: dreamSeriesLength,
    };
    return { series, seed };
  }

  /**
   * The projects Dream may take turns on: a chat that asked for something within `handOffMs` keeps
   * its project, and a quiet chat hands its project over, to continue from (`handedOff`).
   */
  function turnProjects(ownerId: string) {
    const latest = new Map<string, number>();
    for (const { projectId, at } of Object.values(options.chats(ownerId)))
      latest.set(projectId, Math.max(latest.get(projectId) ?? -Infinity, Date.parse(at)));
    const all = options.projects(ownerId);
    return {
      all,
      projects: all.filter(
        (project) =>
          !project.paused && !(now() - (latest.get(project.id) ?? -Infinity) < handOffMs),
      ),
      handedOff: (project: Project) => latest.has(project.id),
    };
  }
  /** A project's pinned character: undefined without a pin, null once it is gone or has no image. */
  function pinnedCharacter(ownerId: string, pins: ProjectContent["cards"]) {
    if (!pins?.characters) return undefined;
    const character = options.characters(ownerId)?.find((entry) => entry.id === pins.characters);
    return character?.referenceIds.length ? character : null;
  }
  /**
   * Up to two notes the account's chats gave (MCP) as soft hints for an idea: a project's own, or
   * else standing notes and those that came with a liked result or the pinned character.
   */
  /** Up to two chat notes that fit the idea, shortened. */
  function chatNotes(
    ownerId: string,
    projectId: string | undefined,
    project: ProjectContent | undefined,
    pinned: Character | undefined,
  ) {
    const notes = options.notes?.(ownerId) ?? [];
    if (!notes.length || (project && !projectId)) return [];
    const jobIds = notes.flatMap((note) => note.results ?? []);
    const liked = new Set(
      jobIds.length
        ? options.gallery(ownerId, { jobIds, rating: "liked" }).map((item) => item.jobId)
        : [],
    );
    const relevant = notes.filter((note) =>
      projectId
        ? note.project === projectId
        : !note.project &&
          ((!note.results && !note.card) ||
            (note.card && note.card === pinned?.id) ||
            note.results?.some((id) => liked.has(id))),
    );
    return shuffled(relevant)
      .slice(0, 2)
      .map((note) => clean(note.text, 400));
  }
  const characterSlot = (profile: DreamProfile) =>
    keepsIdentity(profile)
      ? profile.mediaInputs?.find((slot) => !slot.role || slot.role === "reference")?.id
      : undefined;
  /**
   * The sizes a profile can draw within the project's aspects and resolutions: each allowed
   * aspect's size (the profile's starting size without any) with each allowed resolution it reaches.
   */
  function projectSizes(profile: DreamProfile, { aspects, resolutions }: ProjectConstraints) {
    type Size = { size?: { width: number; height: number }; resolution?: Resolution };
    const sizes = aspects.length
      ? aspects.map((aspect) => profileAspectSize(profile, { aspect }))
      : [undefined];
    return sizes.flatMap((size): Size[] =>
      resolutions.length
        ? resolutions
            .filter(
              (resolution) =>
                profile.options?.resolutions?.includes(resolution) ||
                availableResolutions(profile, {
                  kind: "image",
                  ...(size ?? profileAspectSize(profile)),
                }).includes(resolution),
            )
            .map((resolution) => ({ size, resolution }))
        : [{ size }],
    );
  }
  function projectProfiles(ownerId: string, project: ProjectContent, profiles: DreamProfile[]) {
    const character = pinnedCharacter(ownerId, project.cards);
    if (character === null) return [];
    const allowed = project.constraints.profiles;
    return profiles.filter(
      (profile) =>
        kindOf(profile) === "image" &&
        (!allowed.length || allowed.includes(profile.id)) &&
        (!character || characterSlot(profile)) &&
        projectSizes(profile, project.constraints).length > 0,
    );
  }
  const statsRead = new Map<string, { at: number; stats: Map<string, ProjectStats<DreamItem>> }>();
  /**
   * How each project's newest Dream results fare, without shares, kept for `turns.keptMs` unless
   * `fresh`.
   */
  function projectStats(ownerId: string, fresh = false) {
    const kept = statsRead.get(ownerId);
    if (kept && !fresh && now() - kept.at < turns.keptMs) return kept.stats;
    const stats = new Map<string, ProjectStats<DreamItem>>();
    for (const { id } of options.projects(ownerId)) {
      const items = options.gallery(ownerId, {
        dreamProject: id,
        dreamState: poolStates,
        status: "done",
        limit: turns.read,
      });
      const entry: ProjectStats<DreamItem> = {
        kept: 0,
        liked: 0,
        missed: 0,
        discarded: 0,
        review: null,
        share: 0,
        results: [],
      };
      let reviewed = 0;
      let scores = 0;
      for (const item of items) {
        if (item.dream!.state === "kept") entry.kept++;
        if (item.dream!.state === "discarded") entry.discarded++;
        else if (entry.results.length < turns.results) entry.results.push(item);
        if (item.rating === "liked") entry.liked++;
        if (item.review?.miss) entry.missed++;
        if (item.review) {
          reviewed++;
          scores += item.review.score;
        }
      }
      if (reviewed) entry.review = Math.round((scores / reviewed) * 10) / 10;
      stats.set(id, entry);
    }
    statsRead.set(ownerId, { at: now(), stats });
    return stats;
  }
  /** Each project's share of turns, by its stats. */
  function shareOf(ownerId: string) {
    const shares = turnShares(options.projects(ownerId), projectStats(ownerId));
    return (project: Project) => shares.get(project.id) || 0;
  }
  /** The account's draft samples: results of proposed projects, waiting or made. */
  const draftItems = (ownerId: string) => options.gallery(ownerId, { dreamState: "draft" });
  /** A proposed project still short of its samples, or null. */
  function draftWanted(ownerId: string, profiles: DreamProfile[]) {
    const proposals = options.inbox?.drafts(ownerId) || [];
    if (!proposals.length) return null;
    return (
      proposals.find(
        (proposal) =>
          options.count(ownerId, { dreamState: "draft", dreamDraft: proposal.id }) < draftSamples &&
          projectProfiles(ownerId, proposal.project, profiles).length,
      ) || null
    );
  }
  /**
   * A prompt to continue a handed-off project from, with the input it ran with: one of the newest
   * images its chats made or of its picks (liked ones and the project's kept Dream results), so
   * a liked image among the newest counts twice. Null without one.
   */
  async function seedFor(ownerId: string, project: Project, record: DreamRecord) {
    const chats = options.chats(ownerId);
    const conversationIds = Object.keys(chats).filter((id) => chats[id].projectId === project.id);
    const images = { type: "image", status: "done" };
    const made = [
      ...(conversationIds.length
        ? await readyGenerations(ownerId, { ...images, conversationIds })
        : []),
      ...(await readyGenerations(ownerId, {
        ...images,
        dreamState: "kept",
        dreamProject: project.id,
      })),
    ].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    const recent = cooled(ownerId, record);
    const seeds = [
      ...made.filter((item) => !item.dream).slice(0, seedLatest),
      ...made.filter((item) => item.rating === "liked" || item.dream).slice(0, seedPicks),
    ].flatMap((item) => {
      const input = store.jobInput(ownerId, String(item.jobId));
      const prompt = clean(input?.prompt, maxPromptCharacters);
      return input && prompt && !repeats(item, recent) ? [{ item, input, prompt }] : [];
    });
    return seeds.length ? pick(seeds) : null;
  }
  /**
   * A random sample of the account's liked images (`seedSample` of each age), spread by use and age
   * (like-spread.ts), with a few that won comparisons (`elo`) and, for one draw in `ownSeedEvery`, its keeps, a third as many; otherwise likes Dream
   * made are left out too, unless they are all it liked. Only images the account made with a prompt on a ready image profile
   * are sampled, so a draw finds a seed whenever one exists.
   */
  async function picks(ownerId: string, record: DreamRecord, profiles: DreamProfile[]) {
    const ready = profiles.filter((entry) => kindOf(entry) === "image").map((entry) => entry.id);
    const query = {
      type: "image",
      status: "done",
      uploaded: false,
      promptedProfiles: ready,
    };
    const ratings = Object.entries(record.ratings || {});
    const won = shuffled(ratings.filter(([, rating]) => rating > elo.start).map(([id]) => id));
    const sampled = await agePools(now(), (range) =>
      readyGenerations(ownerId, { ...query, ...range, rating: "liked", sample: seedSample }),
    );
    const contributes = tasteVerdicts(ownerId);
    const liked = [
      ...likeUses.order(ownerId, "compare", sampled, random),
      ...(won.length
        ? (await readyGenerations(ownerId, { ...query, ids: won.slice(0, elo.winners) })).filter(
            (item) => item.rating !== "liked",
          )
        : []),
    ].filter(contributes);
    const others = liked.filter((item) => !item.dream);
    if (others.length && random(ownSeedEvery)) return others;
    const keeps = (
      await readyGenerations(ownerId, {
        ...query,
        dreamState: "kept",
        sample: Math.ceil(seedSample / 3),
      })
    ).filter((item) => item.rating !== "liked" && contributes(item));
    return [...liked, ...keeps];
  }
  /** A liked or kept image with the input it ran with and its profile where that is still ready. */
  function seedOf(ownerId: string, item: DreamItem, profiles: DreamProfile[]) {
    const input = store.jobInput(ownerId, String(item.jobId));
    const profile = profiles.find(
      (entry) => kindOf(entry) === "image" && entry.id === input?.profileId,
    );
    const prompt = clean(input?.prompt, maxPromptCharacters);
    return input && profile && prompt ? { item, input, profile, prompt } : null;
  }
  const drawSeeds = async (ownerId: string, record: DreamRecord, profiles: DreamProfile[]) =>
    (await picks(ownerId, record, profiles)).flatMap(
      (item) => seedOf(ownerId, item, profiles) ?? [],
    );
  const originKeys = (item: DreamItem) =>
    [
      item.id && `item:${item.id}`,
      item.parentItemId && `item:${item.parentItemId}`,
      item.jobId && `job:${item.jobId}`,
      item.resultSet?.id && `set:${item.resultSet.id}`,
      item.dream?.pair?.id && `pair:${item.dream.pair.id}`,
    ].filter(Boolean);
  const related = (a: DreamItem, b: DreamItem) => {
    const other = originKeys(b);
    return originKeys(a).some((key) => other.includes(key));
  };
  const sameConcept = (a: DreamItem, b: DreamItem) =>
    similarPrompt(a.prompt || a.dream?.prompt, b.prompt || b.dream?.prompt) ||
    (options.likeness(a, b) ?? 0) >= diversity.alike;
  const similarPasses = (ownerId: string) =>
    options.gallery(ownerId, {
      dreamState: "discarded",
      dreamPassReason: "similar",
      dreamDecidedSince: new Date(now() - similarPassDays * 86_400_000).toISOString(),
      type: "image",
      status: "done",
      limit: similarPassLimit,
    });
  const cooled = (ownerId: string, record: DreamRecord) => [
    ...similarPasses(ownerId),
    ...options.items(ownerId, [
      ...(record.seeds ?? []),
      ...(record.compared ?? []).slice(0, compareSeeds),
    ]),
  ];
  const repeats = (item: DreamItem, recent: DreamItem[]) =>
    recent.some((prior) => related(item, prior) || sameConcept(item, prior));

  /** The optional motifs of ideas passed as too similar lately, paused for new ideas. */
  const pausedMotifs = (similar: DreamItem[]) =>
    similar.flatMap((item) => item.dream?.motifs ?? []);
  const seedMotifs = (ownerId: string, record: DreamRecord) => {
    const { prefer, guidance, exclusions } = options.taste.area(ownerId, "dream");
    const forbidden = explicitExclusions(exclusions);
    const paused = pausedMotifs(similarPasses(ownerId));
    return [
      ...forbidden,
      ...cooledMotifs(record, [prefer, guidance].join("\n"), forbidden, paused),
    ];
  };

  /**
   * Three independent likes (in the gallery or Super Likes) on the same concept can seed an
   * automatic variant: from the newest likes and a sample of each age, spread by use and age
   * (like-spread.ts). A recreation-heavy deck can also vary a single liked image directly.
   */
  async function seedPick(
    ownerId: string,
    record: DreamRecord,
    profiles: DreamProfile[],
    allowOneOff = false,
  ) {
    const query = { type: "image", status: "done", rating: "liked" as const };
    const strong = [
      ...(await readyGenerations(ownerId, { ...query, limit: recentSeeds })),
      ...(await agePools(now(), (range) =>
        readyGenerations(ownerId, { ...query, ...range, sample: seedSample }),
      )),
    ].filter(tasteVerdicts(ownerId));
    if (!allowOneOff && strong.length < 3) return null;
    const recent = cooled(ownerId, record);
    const motifs = seedMotifs(ownerId, record);
    let oneOff: ReturnType<typeof seedOf> = null;
    for (const item of likeUses.order(ownerId, "seed", strong, random)) {
      if (repeats(item, recent)) continue;
      const group = [item];
      for (const other of strong) {
        if (group.some((used) => related(used, other)) || !sameConcept(item, other)) continue;
        group.push(other);
        if (group.length === 3) break;
      }
      if (group.length < 3 && (!allowOneOff || oneOff)) continue;
      const seed = seedOf(ownerId, item, profiles);
      if (!seed || repeatedMotif(seed.prompt, motifs)) continue;
      if (group.length === 3) return { ...seed, oneOff: false };
      oneOff = seed;
    }
    return oneOff && { ...oneOff, oneOff: true };
  }
  /** Notes a seed as Dream's latest, and its use. */
  const seeded = (ownerId: string, record: DreamRecord, itemId: string) => {
    likeUses.used(ownerId, "seed", [itemId]);
    record.seeds = [itemId, ...(record.seeds || []).filter((id) => id !== itemId)].slice(
      0,
      recentSeeds,
    );
  };
  /** The settings Dream keeps from a seed. Zero steps means the result did not record them. */
  const settingsOf = (input: GenerationInput): GenerationInput =>
    Object.fromEntries(
      ["steps", "cfg", "width", "height", "sampler", "scheduler", "negative"]
        .filter(
          (key) =>
            input[key] !== undefined &&
            input[key] !== "" &&
            (key !== "steps" || Number(input.steps) > 0),
        )
        .map((key) => [key, input[key]]),
    );
  const requestedLoras = (input: GenerationInput, keepTriggers = false): DreamLora[] =>
    (Array.isArray(input.loras) ? input.loras : [])
      .filter((lora) => lora?.name && activeLora(lora))
      .map((lora) => ({
        name: String(lora.name),
        strength: Number(lora.strength ?? 1),
        enabled: true,
        ...(keepTriggers && keptTriggers(lora.triggers)),
      }));
  /** A stack without any LoRA whose job an earlier one already does, such as a second realism LoRA. */
  const oneEachJob = <T extends { name: string }>(stack: T[]) =>
    stack.filter((lora, index) => {
      const job = options.loraJob(lora.name);
      return !job || stack.findIndex(({ name }) => options.loraJob(name) === job) === index;
    });
  /** The enabled LoRAs of a seed's input that the profile can still load. */
  const lorasOf = (profile: DreamProfile, input: GenerationInput) =>
    oneEachJob(fit(profile, requestedLoras(input)));
  /** One verdict has the same Elo weight with two or three variants. */
  function rate(record: DreamRecord, ids: string[], kept: boolean[]) {
    const ratings = (record.ratings ||= {});
    const previous = ids.map((id) => ratings[id] ?? elo.start);
    const tied = kept.every((keep) => keep === kept[0]);
    for (const [index, rating] of previous.entries()) {
      let delta = 0;
      for (const [other, opponent] of previous.entries()) {
        if (other === index || (!tied && kept[index] === kept[other])) continue;
        const score = tied ? 0.5 : Number(kept[index]);
        delta += score - 1 / (1 + 10 ** ((opponent - rating) / 400));
      }
      ratings[ids[index]] = Math.round(rating + (elo.k * delta) / (ids.length - 1));
    }
    return previous;
  }
  /**
   * The account's explore share (`exploreShare`): each side's keep rate counts from one kept of two,
   * so a side with few verdicts stays near the start.
   */
  function exploring(ownerId: string, bias = read(ownerId).settings.exploration) {
    const { start, low, high, window } = exploreShare;
    const decided = options
      .gallery(ownerId, {
        dreamState: ["kept", "discarded"],
        dreamArm: ["exploit", "explore:", "continue:"],
        dreamPair: false,
        limit: window,
      })
      .filter(tasteVerdicts(ownerId));
    const rate = (explored: boolean) => {
      const side = decided.filter(
        ({ dream }) =>
          (!dream!.passReason || disliking(dream!.passReason)) &&
          dream!.arm!.startsWith("explore:") === explored,
      );
      return (side.filter((item) => item.dream!.state === "kept").length + 1) / (side.length + 2);
    };
    const adaptive = Math.min(high, Math.max(low, (start * rate(true)) / rate(false)));
    if (bias === "familiar") return (adaptive + low) / 2;
    if (bias === "adventurous") return (adaptive + high) / 2;
    return adaptive;
  }

  /**
   * The LoRAs the profile can load (its list already follows the account's LoRA and Uncensored
   * Models access) that suit its model family. A LoRA for another family is left out rather than
   * failing the run. None on a profile that does best without LoRAs.
   */
  const fit = (profile: DreamProfile, loras: DreamLoraPick[], automatic = true) => {
    if (automatic && profile.capabilities?.defaultLoras === false) return [];
    const available = new Set(profile.options?.loras || []);
    return options.fitLoras(
      profile,
      loras.filter((lora) => available.has(lora.name)),
    );
  };
  /**
   * The account's liked LoRAs for the profile, or with `unrated` those it has not rated yet
   * (never disliked ones), in random order at their recommended strength; none without LoRA access.
   */
  function libraryLoras(ownerId: string, profile: DreamProfile, unrated = false) {
    const library = options.loraLibrary(ownerId);
    if (!library) return [];
    const names = (profile.options?.loras || []).filter(
      (name) => library.ratings[name] === (unrated ? undefined : "liked"),
    );
    return fit(
      profile,
      shuffled(names).map((name) => ({ name, enabled: true as const })),
    );
  }
  /**
   * For a share of exploited ideas, one LoRA the profile can load drawn by its taste score (a
   * a like adds one) less its recent share (`spread`), at the strength that scored best, else
   * its recommended strength; never a disliked one, and none without LoRA access. Where the person
   * set their favourite LoRAs, it is one of those, drawn evenly. A profile whose LoRA results keep
   * well loads one more often (`keptLoras`), and one whose comparisons looked alike less often.
   */
  function exploitLoras(
    ownerId: string,
    profile: DreamProfile,
    taste: TasteRecord,
    weigh: (key: string) => number,
    judged: Judgement,
    target?: ProjectContent,
  ) {
    const library = options.loraLibrary(ownerId);
    const { kept, total } = judged.counts(`loras:${profile.id}`);
    const share =
      total >= keptLoras.least && kept / total >= keptLoras.rate ? keptLoras.share : shares.lora;
    if (!library || target?.constraints.loras === "none" || !chance(share)) return [];
    const learnt = new Map(taste.loraScores.map((lora) => [lora.name, lora]));
    const candidates = fit(
      profile,
      (profile.options?.loras || [])
        .filter((name) => library.ratings[name] !== "disliked" && loraAllowed(target, name))
        .map((name) => ({ name, strength: learnt.get(name)?.strength, enabled: true as const })),
    );
    const verdicts = effectVerdicts(ownerId, comparedHistory(ownerId));
    const lora = drawn(
      candidates.map((lora): [DreamLora, number] => [
        lora,
        ((learnt.get(lora.name)?.score ?? 0) + (library.ratings[lora.name] === "liked" ? 1 : 0)) *
          weigh(`lora:${lora.name}`) *
          tieShare(verdicts, lora.name),
      ]),
    );
    return lora ? [lora] : [];
  }
  /**
   * The steps (where the profile has a steps control, at least its family's `leastSteps`) and
   * guidance drawn by their taste scores on the profile, and for an image a size of the profile's
   * default area in the drawn aspect ratio, made smaller where one card of the model's worker can't
   * draw it (`radianceImageFits`), so the run never moves to a lossier two-GPU twin.
   */
  function exploitSettings(kind: Kind, profile: DreamProfile, taste: TasteRecord): GenerationInput {
    const least = leastSteps[profile.workflow ?? ""] ?? 0;
    const prefix = `steps:${profile.id}:`;
    const steps = profile.capabilities?.steps
      ? (drawn(
          [...taste.scores]
            .filter(([attribute]) => attribute.startsWith(prefix))
            .map(([attribute, { score }]): [string, number] => [
              attribute.slice(prefix.length),
              score,
            ])
            .filter(([value]) => Number(value) >= least),
        ) ?? (Number(profile.defaults?.steps) < least ? least : undefined))
      : undefined;
    const cfg = drawnValue(taste, `cfg:${profile.id}:`);
    const aspect = Number(kind === "image" && favouriteShape(taste));
    const area = Number(profile.defaults?.width) * Number(profile.defaults?.height);
    // Sizes keep to multiples of 64, as the models' trained buckets do.
    const side = (length: number) => Math.max(64, Math.round(length / 64) * 64);
    let width = side(Math.sqrt(area * aspect));
    let height = side(Math.sqrt(area / aspect));
    const model = String(profile.defaults?.model ?? "");
    while (
      aspect &&
      area &&
      model &&
      !radianceImageFits(model, width, height, 0) &&
      Math.min(width, height) > 64
    ) {
      const scale = (Math.max(width, height) - 64) / Math.max(width, height);
      width = side(width * scale);
      height = side(height * scale);
    }
    return {
      ...(steps ? { steps: Number(steps) } : {}),
      ...(cfg ? { cfg: Number(cfg) } : {}),
      ...(aspect && area ? { width, height } : {}),
    };
  }
  /** What the recent independent results that came out alike actually show. */
  function lookalikes(results: DreamItem[]) {
    const alike = results.filter((item, index) =>
      results.some(
        (other, at) =>
          at !== index &&
          !related(item, other) &&
          (options.likeness(item, other) ?? 0) >= diversity.alike,
      ),
    );
    return [
      ...new Set(
        alike.map(
          (item) =>
            clean(item.caption?.text, captionCharacters) ||
            subjectOf(item.title, item.dream?.prompt || item.prompt),
        ),
      ),
    ]
      .filter(Boolean)
      .slice(0, 6);
  }
  const likedPrompt = (item: DreamItem) => {
    const prompt = item.prompt || item.dream?.prompt;
    return {
      link: {
        id: String(item.id),
        ...(item.number ? { number: item.number } : {}),
        type: item.type || "image",
        title: subjectOf(item.title, prompt),
      },
      prompt: clean(prompt, likedExampleCharacters),
      caption: clean(item.caption?.text, likedExampleCharacters / 2),
    };
  };
  /**
   * Prompts the account liked outside Dream, from its whole history, spread by use and age
   * (like-spread.ts) so each idea sees different ones: Dream's own results would only echo its
   * past ideas.
   */
  async function tastePrompts(ownerId: string) {
    const pool = await agePools(now(), (range) =>
      readyGenerations(ownerId, { ...range, rating: "liked", notDream: true, sample: seedSample }),
    );
    return likeUses
      .order(ownerId, "prompt", pool, random)
      .filter((item) => item.prompt)
      .map(likedPrompt);
  }
  /** A project's results liked in it, in random order, as `tastePrompts` gives the account's. */
  const projectLikes = (items: DreamItem[]) =>
    shuffled(items.filter((item) => item.rating === "liked")).map(likedPrompt);
  /** `count` entries drawn at random, or all where there are no more. */
  const sampled = <T>(entries: T[], count: number) => shuffled(entries).slice(0, count);
  /** Consecutive failed writes per account, and when Dream may try that account again. */
  const failures = new Map<string, { count: number; until: number }>();
  /**
   * Dream's writing stage (queue.ts): one new idea for the job's profile from the person's taste,
   * streamed into the queue item. A repeated idea is rewritten once; one still unusable is set aside
   * for a freshly drawn idea, up to `ideaDraws`, after which the job is discarded rather than failed
   * (only generation failures fail Dream's jobs). Each failure in a row holds the account's next
   * idea back longer.
   */
  async function writeJob(
    job: OwnedJob,
    progress: Parameters<PromptWriter>[1],
  ): Promise<WrittenPrompt> {
    try {
      for (let draw = 1; ; draw++) {
        try {
          const written = await writeIdea(job, progress);
          failures.delete(job.ownerId);
          return written;
        } catch (error) {
          if (!(error as { unusable?: true }).unusable || progress.signal.aborted) throw error;
          if (draw >= ideaDraws) throw Object.assign(error as Error, { discard: true });
          progress.onThinking("\n");
          progress.onDelta("\n");
        }
      }
    } catch (error) {
      if (!progress.signal.aborted) {
        const count = (failures.get(job.ownerId)?.count || 0) + 1;
        failures.set(job.ownerId, {
          count,
          until: now() + Math.min(maxBackoffMs, tickMs * 2 ** (count - 1)),
        });
      }
      throw error;
    }
  }
  async function writeIdea(
    job: OwnedJob,
    progress: Parameters<PromptWriter>[1],
  ): Promise<WrittenPrompt> {
    const { ownerId } = job;
    const writer = options.writer;
    if (!writer) throw new Error("The prompt assistant is not configured.");
    const access = options.access(ownerId);
    if (!access) throw new Error("This account is unavailable.");
    const record = read(ownerId);
    const profile = (await options.catalogue(ownerId, access.account)).profiles.find(
      (item) => item.id === job.input.profileId,
    );
    if (!profile) throw new Error("The model is no longer ready.");
    const refusal = dreamProfileIssue(job, profile, access.uncensored);
    if (refusal) throw new Error(refusal);
    const request = job.input.writing as DreamWriting;
    const { reword, like, project: projectId, pins, draft, series, explore } = request;
    const project = projectId
      ? options.projects(ownerId).find((entry) => entry.id === projectId)
      : draft
        ? options.inbox?.drafts(ownerId).find((entry) => entry.id === draft)?.project
        : undefined;
    const character = pinnedCharacter(ownerId, pins);
    if (character === null)
      throw new Error("The pinned person is no longer available in the Library.");
    if (
      character &&
      (!Array.isArray(job.input.referenceAssets) ||
        !job.input.referenceAssets.some(({ assetId }) => character.referenceIds.includes(assetId)))
    )
      throw new Error(
        "The pinned person's reference changed. Dream will use the new one next time.",
      );
    const brief = project
      ? (
          [
            ["Brief", project.brief.description],
            ["Styles", project.brief.styles],
            [
              "Favourite LoRAs",
              project.brief.loras?.filter((name) => loraAllowed(project, name)).join(", "),
            ],
            ["Avoid", project.brief.avoid],
            ["Pinned Person", character && `${character.name}: ${character.description}`],
          ] as const
        ).filter(([, value]) => value)
      : [];
    const uncensored = request.uncensored && access.uncensored;
    // A project's idea moves on from the project's own latest ideas and draws on the results liked
    // in it; the account's lists serve ideas outside projects.
    const projectItems = project
      ? options
          .gallery(ownerId, {
            ...(projectId
              ? { dreamProject: projectId, dreamState: poolStates }
              : { dreamDraft: draft, dreamState: "draft" as const }),
            limit: recentIdeas,
          })
          .filter((item) => item.prompt || item.dream?.prompt)
      : undefined;
    const recent =
      projectItems?.map((item) =>
        clean(item.prompt || item.dream?.prompt, recentPromptCharacters),
      ) ?? record.recent;
    const subjects =
      projectItems?.map((item) => subjectOf(item.title, item.prompt || item.dream?.prompt)) ??
      record.subjects ??
      [];
    const learntTaste = options.taste.read(ownerId);
    const taste = options.taste.area(ownerId, "dream", learntTaste);
    const { exclusions } = taste;
    // What Studio learnt steers the idea only while Dream uses their taste; the brief's bans are enforced.
    const { likes, styles, avoid } = taste.on
      ? learntTaste.learnt
      : { likes: [], styles: [], avoid: [] };
    const forbidden = [
      ...explicitExclusions(exclusions),
      ...forbiddenMotifs([project?.brief.avoid ?? ""], [project?.brief.description ?? ""], true),
    ];
    const [fewest, most] = explore ? tasteDraw.exploreLikes : tasteDraw.likes;
    const drawnLikes = sampled(likes, fewest + random(most - fewest + 1));
    const drawnStyles = sampled(styles, tasteDraw.styles);
    const style = job.dream?.arm === "explore:prompt" && drawnStyles[0];
    const media = kindOf(profile);
    const { written, idea, conceptMotifs } = await writeDreamPrompt({
      writer,
      textWriter: text(ownerId),
      // The writer reads what each LoRA does, so it can keep that in the shot.
      request: {
        ...request,
        ...(style && {
          note: [request.note, `Trying ${style}`].filter(Boolean).join(" · "),
        }),
        loras: request.loras?.map((name) => {
          const about = options.loraDescription(name);
          return `${options.loraName(name)}${about ? ` (${about})` : ""}`;
        }),
      },
      progress,
      context: () => {
        const guide = options.guide(profile);
        const notes = chatNotes(ownerId, projectId, project, character);
        // A series' earlier prompts give each shot continuity and a distinct moment.
        const set = job.input.resultSet as DreamResultSet | undefined;
        const shots = series
          ? store
              .jobs(ownerId, job.sessionId)
              .filter(
                (other) =>
                  other.id !== job.id &&
                  (other.input.resultSet as { id?: string } | undefined)?.id === series.id &&
                  other.input.prompt,
              )
              .map((other) => clean(other.input.prompt, maxPromptCharacters))
          : set?.source === "dream" && projectItems
            ? projectItems
                .filter((item) => item.resultSet?.id === set.id && item.resultSet.index < set.index)
                .sort((a, b) => a.resultSet!.index - b.resultSet!.index)
                .map((item) => clean(item.prompt || item.dream?.prompt, maxPromptCharacters))
            : [];
        const fixed = [
          ...brief.filter(([label]) => label !== "Avoid").map(([, value]) => value),
          taste.prefer,
          taste.guidance,
        ].join("\n");
        const similar = like ? [] : similarPasses(ownerId);
        const paused = pausedMotifs(similar);
        return {
          media,
          modelLabel: profile.label || profile.id,
          guide,
          uncensored: Boolean(uncensored),
          visualDraw: createHash("sha256").update(job.id).digest().readUInt32BE(),
          ...(character ? { pinnedCharacter: character.description } : {}),
          projectName: project?.name,
          brief,
          projectIdeas:
            projectItems
              ?.slice(0, projectIdeasShown)
              .map((item) => item.prompt || item.dream?.prompt || "") ?? [],
          notes,
          shots,
          taste,
          exclusions,
          avoid,
          drawnLikes,
          drawnStyles,
          recent,
          subjects,
          similar: similar.map((item) => ({
            title: item.title,
            prompt: item.prompt || item.dream?.prompt,
          })),
          fixed,
          forbidden,
          paused,
          initialMotifs: record.motifs,
          currentMotifs: () => read(ownerId).motifs,
          concept: async ({ newConcept, cooling }) => {
            // Liked examples can reintroduce motifs through either their prompt or their caption.
            const [least, most] = explore ? tasteDraw.explorePrompts : tasteDraw.prompts;
            const likedPrompts = (
              !taste.on
                ? []
                : projectItems
                  ? projectLikes(projectItems)
                  : await tastePrompts(ownerId)
            )
              .filter(
                ({ prompt, caption }) =>
                  !namedMotif(prompt, forbidden) &&
                  !namedMotif(caption, forbidden) &&
                  !repeatedMotif(prompt, cooling) &&
                  !repeatedMotif(caption, cooling) &&
                  !similar.some((item) => similarPrompt(prompt, item.prompt || item.dream?.prompt)),
              )
              .slice(0, least + random(most - least + 1));
            // A fresh idea varies renders from its own project or from outside projects.
            const rendered = (newConcept ? (projectItems ?? dreamResults(ownerId)) : [])
              .filter(
                (item) =>
                  item.type === "image" &&
                  item.status === "done" &&
                  !item.dream?.pair &&
                  !dreamSet(item) &&
                  (projectItems || (!item.dream?.projectId && !item.dream?.draft)),
              )
              .slice(0, diversity.results);
            const repeats = lookalikes(rendered);
            const observations = rendered
              .map((item) => clean(item.caption?.text, captionCharacters))
              .filter((caption) => caption && !repeats.includes(caption))
              .slice(0, 3);
            const passed = options
              .gallery(ownerId, { rating: "disliked", limit: avoidDislikes })
              .map((item) => subjectOf(item.title, item.prompt || item.dream?.prompt))
              .filter(Boolean);
            return { likedPrompts, repeats, observations, passed };
          },
        };
      },
    });
    likeUses.used(
      ownerId,
      "prompt",
      (written.inputs?.prompts ?? []).map(({ id }) => id),
    );
    if (!reword && !series) {
      const latest = read(ownerId);
      if (conceptMotifs)
        latest.motifs = [conceptMotifs, ...(latest.motifs || [])].slice(0, motifWindow);
      if (!project) {
        latest.recent = [clean(idea, recentPromptCharacters), ...latest.recent].slice(
          0,
          recentIdeas,
        );
        latest.subjects = [
          subjectOf(written.title, written.prompt),
          ...(latest.subjects || []),
        ].slice(0, recentIdeas);
      }
      write(ownerId, latest);
    }
    // A comparison's sides keep the stack its caption was checked against (comparison).
    const loaded = job.dream?.pair ? [] : requestedLoras(job.input).map(({ name }) => name);
    const shown = await shownLoras(ownerId, profile, written.prompt, job.input.negative, loaded);
    const hidden = loaded.filter((name) => !shown.includes(name));
    if (!hidden.length) return written;
    const omittedTrial = job.dream?.arm === "explore:lora" && request.loras?.[0];
    return {
      ...written,
      ...(omittedTrial &&
        hidden.includes(omittedTrial) &&
        request.note &&
        written.why?.startsWith(request.note) && {
          why: `Skipped the ${options.loraName(omittedTrial)} LoRA${written.why.slice(request.note.length)}`,
        }),
      loras: (job.input.loras as { name: string }[]).filter(({ name }) => !hidden.includes(name)),
      inputs: {
        ...written.inputs,
        choice: `${job.dream?.inputs?.choice ?? "Runs"} · Left out ${hidden.map(options.loraName).join(", ")}, which wouldn't show in this shot`,
      },
    };
  }

  /**
   * Of `names`, those whose effect can show in the shot `text` describes: a slider or concept
   * needs its target visible, and counts as hidden without text or when the check fails; others
   * always show.
   */
  async function shownLoras(
    ownerId: string,
    profile: DreamProfile,
    text: string,
    negative: GenerationInput["negative"],
    names: string[],
  ) {
    const targeted = names.filter(options.loraTargeted);
    if (!targeted.length) return names;
    const visible = text.trim()
      ? await options.visibleLoras(ownerId, profile, text, negative, targeted).catch(() => [])
      : [];
    return names.filter((name) => !targeted.includes(name) || visible.includes(name));
  }

  function session(ownerId: string, record: DreamRecord) {
    if (record.session && store.session(ownerId, record.session)) return record.session;
    record.session = store.createSession(ownerId, "Dream").id;
    write(ownerId, { ...read(ownerId), session: record.session });
    return record.session;
  }

  /** Tries to queue one Dream job for the owner; says what happened. */
  async function consider(ownerId: string): Promise<DreamAttempt> {
    const record = read(ownerId);
    const blocked = blockedBySettings(ownerId, record);
    if (blocked) return blocked;
    const unseenLimit = record.settings.pauseAfterUnseen;
    if (unseenLimit && unseenCards(ownerId, record).unseen >= unseenLimit)
      return {
        status: "waiting",
        reason: `Dream waits while ${unseenLimit} cards are unseen; judge some to continue.`,
      };
    const counts = daily(ownerId, record);
    const { due, imagesDone, exhausted } = kinds(record, counts);
    if (!due.length) return exhausted;
    if (now() < (failures.get(ownerId)?.until ?? 0))
      return {
        status: "waiting",
        reason: "Dream couldn't write ideas; it tries again soon.",
      };
    const access = options.access(ownerId);
    if (!access) return { status: "unavailable", reason: "This account is unavailable." };
    const writer = options.writer;
    if (!writer)
      return { status: "unavailable", reason: "The prompt assistant is not configured." };
    const allowUncensored = access.uncensored;
    let checkText = !allowUncensored;
    let reason = "";
    let idle = "";
    let videoWait: { reason: string; retryAt: number } | undefined;
    const { imageBackend, videoBackend } = record.settings;
    // Only for this attempt: the account's own choice stays saved.
    if ([imageBackend, videoBackend].includes("cloud") && (await options.cloudHeld?.()))
      record.settings = { ...record.settings, imageBackend: "local", videoBackend: "local" };
    for (const kind of due) {
      const backend = record.settings[kind === "image" ? "imageBackend" : "videoBackend"];
      const delay = idleWait(ownerId, kind);
      if (delay) {
        idle = delay;
        if (!record.settings.useLoadedProfile || backend !== "local") continue;
      }
      const online = await options.online(kind, backend);
      if (online.text !== "online")
        return { status: "unavailable", reason: unreachable("The text model", online.text) };
      if (online.media !== "online") {
        reason = unreachable(
          backend === "local" ? `The ${kind} worker` : `The cloud ${kind} service`,
          online.media,
        );
        continue;
      }
      if (checkText) {
        try {
          await writer.model("dream", false, text(ownerId));
        } catch (error) {
          return { status: "unavailable", reason: (error as Error).message };
        }
        checkText = false;
      }
      if (kind === "video") {
        // One Dream video runs at a time.
        if (store.openDreamJobs().some((job) => kindOf(job) === "video")) {
          idle = "Dream makes one video at a time.";
          continue;
        }
        if (busy()) {
          idle = videoWaitingForWork;
          continue;
        }
        const key = [
          backend,
          record.settings.clipContinuationChance,
          record.settings.videoRemasters,
          ...(await options.catalogue(ownerId, access.account)).profiles
            .filter(
              (profile) =>
                kindOf(profile) === "video" &&
                (allowUncensored || !uncensoredDreamProfile(profile)),
            )
            .map((profile) => `${profile.id}:${profile.mediaInputs?.length}`),
        ].join();
        const missed = videoMisses.get(ownerId);
        if (missed?.key === key && now() < missed.until) {
          reason = missed.reason;
        } else {
          videoMisses.delete(ownerId);
          const refused = await video(ownerId, record, access, key);
          if (!refused) return { status: "generating" };
          reason = refused;
        }
        const retryAt = videoMisses.get(ownerId)?.retryAt;
        if (retryAt !== undefined) videoWait = { reason, retryAt };
        continue;
      }
      const available = await options.catalogue(ownerId, access.account);
      const cooldowns = profileCooldowns(ownerId);
      const hidden = allowUncensored ? new Set<string>() : options.uncensoredLoras();
      const catalogue = {
        ...available,
        profiles: available.profiles
          .filter(
            (profile) =>
              isCloudProfile(profile) === (backend === "cloud") &&
              (allowUncensored || !uncensoredDreamProfile(profile)) &&
              !cooldowns.has(profile.id),
          )
          .map((profile) =>
            hidden.size && profile.options?.loras
              ? {
                  ...profile,
                  options: {
                    ...profile.options,
                    loras: profile.options.loras.filter((name) => !hidden.has(name)),
                  },
                }
              : profile,
          ),
      };
      const steer = kind === "image" && record.steer?.remaining ? record.steer : undefined;
      const restrictedSource =
        !allowUncensored &&
        available.profiles.some(
          (profile) => profile.id === steer?.profileId && uncensoredDreamProfile(profile),
        );
      if (
        steer?.profileId &&
        !restrictedSource &&
        !catalogue.profiles.some((profile) => profile.id === steer.profileId)
      ) {
        reason = "The source image's model isn't ready.";
        continue;
      }
      const { projects, handedOff } = turnProjects(ownerId);
      const continuing = projects.find(
        (project) =>
          project.id === record.projectSeries?.projectId &&
          projectProfiles(ownerId, project, catalogue.profiles).length,
      );
      if (record.projectSeries && !continuing) {
        const latest = read(ownerId);
        delete latest.projectSeries;
        write(ownerId, latest);
      }
      const series = !steer && continuing ? record.projectSeries : undefined;
      if (
        series &&
        store
          .openDreamJobs(ownerId)
          .some((job) => job.projectId === series.projectId && kindOf(job) === "image")
      ) {
        idle = "Dream is waiting for the next image in the project series.";
        continue;
      }
      const openingSet =
        series &&
        (store.job(ownerId, `${series.id}-0`)?.input.resultSet as DreamResultSet | undefined);
      const next = steer || series ? null : await seriesNext(ownerId, record, catalogue.profiles);
      if (next) {
        const refused = await seriesJob(ownerId, record, access, next);
        if (!refused) return { status: "generating" };
        reason = refused;
        continue;
      }
      // The deck mix decides the card; existing work recreates or varies a liked result, taking
      // turns, and a liked concept or handed-off project to vary is written below.
      const deck = steer || series ? null : deckCounts(ownerId);
      let existing: Awaited<ReturnType<typeof seedPick>> = null;
      let chatProject: Project | undefined;
      let chatSeed: Awaited<ReturnType<typeof seedFor>> = null;
      let newIdea = false;
      const turnShare = shareOf(ownerId);
      for (const card of deck ? deckOrder(deck, record.settings) : []) {
        if (card === "new") {
          newIdea = true;
          break;
        }
        if (card === "comparison") {
          const room = remaining("image", record.settings, counts);
          if (delay || room < 2) continue;
          const pair = await comparison(ownerId, record, access, catalogue.profiles, room >= 3);
          if (pair) return pair;
          continue;
        }
        const recreateFirst = deck!.recreated * 2 <= deck!.existing;
        const recreated = () =>
          recreate(ownerId, record, access, catalogue.profiles, deck!.recreated);
        if (recreateFirst && (await recreated())) return { status: "generating" };
        existing = await seedPick(ownerId, record, catalogue.profiles, !recreateFirst);
        if (existing) break;
        const handoffs = projects.filter(
          (project) =>
            !project.cards &&
            handedOff(project) &&
            projectProfiles(ownerId, project, catalogue.profiles).length,
        );
        chatProject = handoffs.length
          ? drawn(handoffs.map((project) => [project, turnShare(project)]))
          : undefined;
        chatSeed = chatProject ? await seedFor(ownerId, chatProject, record) : null;
        if (chatSeed) break;
        chatProject = undefined;
        if (!recreateFirst && (await recreated())) return { status: "generating" };
      }
      if (deck && !newIdea && !existing && !chatSeed) {
        idle = dreamMixTotal(record.settings)
          ? "Dream is waiting for an enabled Mix source."
          : mixOff.reason;
        continue;
      }
      const taste = options.taste.read(ownerId);
      const judged = judgement(ownerId);
      const weigh = spread(ownerId, judged);
      // More Like This keeps its result's profile where it is still ready.
      const exploited = exploitProfile(kind, catalogue, taste, weigh);
      let profile =
        catalogue.profiles.find(
          (item) => kindOf(item) === "image" && steer && item.id === steer.profileId,
        ) || exploited.profile;
      if (!profile) {
        reason = `No ready ${backend} ${kind} model available to this account.`;
        continue;
      }
      // Equipment exploration accompanies concept exploration; More Like This keeps its source.
      const learnt = new Set(taste.loraScores.map((lora) => lora.name));
      const [fresh] = libraryLoras(ownerId, profile, true).filter((lora) => !learnt.has(lora.name));
      const otherProfile = exploreProfile(ownerId, kind, catalogue.profiles, profile, judged);
      const open = [...(otherProfile ? ["profile"] : []), ...(fresh ? ["lora"] : []), "prompt"];
      const made = (arm: string) =>
        options.count(ownerId, { dreamState: poolStates, dreamArm: arm, dreamPair: false });
      const share = Math.round(exploring(ownerId, record.settings.exploration) * 100);
      let axis =
        !steer && !existing && !chatSeed && !chance(100 - share)
          ? open[made("explore:") % open.length]
          : "";
      // A proposed project's sample comes before the projects' turns.
      const draft =
        steer || series || !record.settings.mixNew
          ? null
          : draftWanted(ownerId, catalogue.profiles);
      const project =
        draft || steer || existing
          ? undefined
          : (chatProject ??
            continuing ??
            drawn(
              projects
                .filter((entry) => projectProfiles(ownerId, entry, catalogue.profiles).length)
                .map((entry): [Project, number] => [entry, turnShare(entry)]),
            ));
      const target = project ?? draft?.project;
      const possible = target
        ? projectProfiles(ownerId, target, catalogue.profiles)
        : catalogue.profiles;
      const character = target && pinnedCharacter(ownerId, target.cards);
      // Familiar images continue a handed-off project's chat work, else a drawn liked or kept
      // image, changing one thing in turn.
      const likedSeed = !draft && !project ? existing : null;
      const seed = draft ? null : (chatSeed ?? likedSeed);
      let vary = "";
      if (seed) {
        const axes = Object.keys(continueAxes);
        const turn = made("continue:") % axes.length;
        const pending = new Set(store.openDreamJobs(ownerId).map(({ arm }) => arm));
        vary =
          [...axes.slice(turn), ...axes.slice(0, turn)].find(
            (axis) => !pending.has(`continue:${axis}`),
          ) ?? axes[turn];
      }
      let note = "";
      // Why the idea runs on its model and LoRAs, for its Details.
      let modelWhy = steer?.profileId
        ? "the model of the result it follows"
        : exploited.offSide
          ? "the default model here"
          : "a model drawn by your taste and keep rates";
      // Unset where the model's reason covers its LoRAs.
      let loraWhy: string | undefined;
      let loras: DreamLora[] | undefined;
      let inspiration: DreamInspiration | undefined;
      let references: GenerationInput["referenceAssets"] = [];
      if (seed) {
        // On the seed's profile where it is ready here, with its settings, LoRAs and references.
        const ready = possible.find(
          (item) => kindOf(item) === "image" && item.id === seed.input.profileId,
        );
        if (ready) {
          profile = ready;
          loras = lorasOf(ready, seed.input);
          modelWhy = "the model and LoRAs of the image it varies";
          references = Array.isArray(seed.input.referenceAssets) ? seed.input.referenceAssets : [];
        }
        note = likedSeed
          ? `Varying a liked ${likedSeed.oneOff ? "image" : "concept"}: new ${vary}`
          : `Continuing ${project!.name}: new ${vary}`;
      } else if (axis === "profile") {
        ({ profile, note } = otherProfile!);
        modelWhy = "a model it is exploring";
      } else if (axis === "lora") {
        loras = [fresh];
        loraWhy = "a LoRA you haven't rated yet";
        note = `Trying the ${options.loraName(fresh.name)} LoRA at ${fresh.strength}`;
      }
      if (
        Boolean(axis) &&
        // A project's brief sets its subject, so an import's would pull it elsewhere.
        !target &&
        kind === "image" &&
        // Imports carry no content rating, so only an account with Uncensored Models draws on them.
        access.uncensored &&
        chance(shares.inspiration)
      ) {
        const inspirations = options.inspiration(access.account);
        const used = record.inspirations || [];
        const fresh = inspirations.filter(
          (item) => !used.includes(normalised(clean(item.prompt, 1000))),
        );
        const oldest = [...used]
          .reverse()
          .find((key) => inspirations.some((item) => normalised(clean(item.prompt, 1000)) === key));
        inspiration = fresh.length
          ? pick(fresh)
          : inspirations.find((item) => normalised(clean(item.prompt, 1000)) === oldest);
      }
      if (inspiration && axis === "prompt") {
        // An inspired idea runs on its import's profile where ready, with its LoRAs where they
        // fit, unless the account disliked them.
        profile =
          catalogue.profiles.find(
            (item) => kindOf(item) === "image" && item.id === inspiration.profileId,
          ) || profile;
        const ratings = options.loraLibrary(ownerId)?.ratings;
        loras = ratings
          ? oneEachJob(
              fit(
                profile,
                inspiration.loras
                  .filter((lora) => ratings[lora.name] !== "disliked")
                  .map((lora) => ({ ...lora, enabled: true as const })),
              ),
            )
          : [];
        modelWhy = "the model and LoRAs of the import it adapts";
        note = "Inspired by an import";
      } else if (inspiration) note = `${note} · Inspired by an import`;
      else if (axis === "prompt") note = "Exploring new ground";
      if (!possible.includes(profile)) {
        profile = exploitProfile(kind, { ...catalogue, profiles: possible }, taste, weigh).profile!;
        loras = undefined;
        loraWhy = undefined;
        modelWhy = "a model the project allows, drawn by your taste";
        references = [];
        // The profile or LoRA selected for general exploration may be outside this project.
        if (axis === "profile" || axis === "lora") {
          axis = "prompt";
          note = "Exploring new ground";
        }
      }
      if (exploited.offSide && !steer) {
        const offSide = `Your favourite models don't run on ${backend === "cloud" ? "Cloud" : "Local"}`;
        note = note ? `${note} · ${offSide}` : offSide;
      }
      // A seed's, import's or explored LoRA the project doesn't allow gives way to one it does.
      if (loras?.some((lora) => !loraAllowed(target, lora.name))) {
        loras = undefined;
        loraWhy = undefined;
        if (axis === "lora") {
          axis = "prompt";
          note = "Exploring new ground";
        }
      }
      if (!loras) {
        loras = exploitLoras(ownerId, profile, taste, weigh, judged, target);
        loraWhy =
          target?.constraints.loras === "none"
            ? "no LoRAs, as the project asks"
            : loras.length
              ? "a LoRA drawn by your taste and keep rates"
              : "no LoRAs";
      }
      // One of the sizes the project allows, at random.
      const allowedSize = target && shuffled(projectSizes(profile, target.constraints))[0];
      if (character)
        references = [
          {
            assetId: character.referenceIds[0],
            slot: characterSlot(profile),
            source: "character",
          },
        ];
      // Uncensored goes to a share of ideas, so the rest stay plain.
      const uncensored = uncensoredShare(access);
      const explore = Boolean(axis);
      // A fresh concept leaves the featured tag out, so familiar motifs don't lead it.
      const feature =
        steer || seed || target || explore || !options.taste.area(ownerId, "dream", taste).on
          ? undefined
          : featuredTag(taste, seedMotifs(ownerId, record));
      const room = remaining("image", record.settings, counts);
      const { min = 1, max = Infinity } = project?.constraints.ranges.count ?? {};
      const length = Math.max(1, Math.floor(Math.min(room, max, Math.max(min, dreamSeriesLength))));
      const set =
        series ??
        (project && length > 1
          ? {
              id: randomUUID(),
              projectId: project.id,
              title: project.name,
              index: 0,
              length,
            }
          : undefined);
      // The prompt is written as the job's first stage (writeJob), streamed into its queue item.
      const writing: DreamWriting = {
        kind: "dream",
        ...(uncensored ? { uncensored } : {}),
        ...(steer ? { like: steer.prompt } : {}),
        ...(inspiration ? { inspiration: clean(inspiration.prompt, 1000) } : {}),
        ...(note ? { note } : {}),
        ...(explore ? { explore } : {}),
        ...(feature ? { feature } : {}),
        ...(project ? { project: project.id } : {}),
        ...(draft ? { draft: draft.id } : {}),
        ...(target?.cards ? { pins: target.cards } : {}),
        ...(seed ? { seed: seed.prompt, vary } : {}),
        loras: loras.map((lora) => lora.name),
      };
      const input: GenerationInput = {
        ...profile.defaults,
        ...(!seed && profileAspectSize(profile)),
        ...(seed && profile.id === seed.input.profileId
          ? settingsOf(seed.input)
          : exploitSettings(kind, profile, taste)),
        autoUpscale: null,
        kind,
        profileId: profile.id,
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.workflow ? { workflow: profile.workflow } : {}),
        count: 1,
        prompt: "",
        writing,
        ...(set && project
          ? {
              clientJobId: `${set.id}-${set.index}`,
              resultSet: {
                id: set.id,
                title: openingSet?.id === set.id ? openingSet.title : set.title,
                index: set.index,
                source: "dream",
              },
            }
          : {}),
        loras,
        referenceAssets: references,
        ...(character ? { referenceRole: "reference" } : {}),
        ...allowedSize?.size,
        ...(allowedSize?.resolution
          ? profile.options?.resolutions?.includes(allowedSize.resolution)
            ? { resolution: allowedSize.resolution }
            : { resolutionTier: allowedSize.resolution }
          : {}),
      };
      if (
        input.resolutionTier &&
        allowedSize?.resolution &&
        !availableResolutions(profile, input).includes(allowedSize.resolution)
      ) {
        reason = "The project resolution isn't available for this image size.";
        continue;
      }
      if (target) fitProjectInput(target.constraints, profile.capabilities, input);
      // A project applies its Count limit to the series, writing each shot as a separate job.
      if (project) input.count = 1;
      // Where the profile uses a negative and the seed set none, it also steers away from overdone faces.
      const negative = !input.negative && options.negative(profile, input);
      if (negative) input.negative = `${negative}, ${faceNegative()}`;
      if (steer?.itemId && read(ownerId).steer?.itemId !== steer.itemId) continue;
      const parentItemId = steer?.itemId || (seed && String(seed.item.id));
      const result = await options.admit(
        input,
        access.account,
        {
          sessionId: session(ownerId, record),
          operation: "image",
          ...(parentItemId && { parentItemId }),
        },
        {
          priority: queuePriority.dream,
          dream: {
            prompt: "",
            why: note,
            at: stamp(),
            ...(uncensored ? { uncensored: true as const } : {}),
            arm: axis ? `explore:${axis}` : seed ? `continue:${vary}` : "exploit",
            ...(project ? { projectId: project.id } : {}),
            inputs: {
              choice: `Runs on ${modelWhy}${loraWhy ? ` with ${loraWhy}` : ""}`,
              ...(feature ? { feature } : {}),
            },
            ...(draft ? { draft: draft.id, state: "draft" as const } : {}),
          },
        },
      );
      if (result.status >= 400) {
        reason = String(result.payload.error || `Studio refused the ${kind}.`);
        continue;
      }
      if (set || steer || seed || inspiration) {
        const latest = read(ownerId);
        if (set) {
          if (set.index + 1 < set.length && room > 1)
            latest.projectSeries = { ...set, index: set.index + 1 };
          else delete latest.projectSeries;
        }
        if (steer && latest.steer && latest.steer.itemId === steer.itemId) {
          if (latest.steer.remaining > 1) latest.steer.remaining--;
          else delete latest.steer;
        }
        if (seed) seeded(ownerId, latest, String(seed.item.id));
        if (inspiration) {
          const key = normalised(clean(inspiration.prompt, 1000));
          latest.inspirations = [
            key,
            ...(latest.inspirations || []).filter((entry) => entry !== key),
          ].slice(0, usedLimit);
        }
        write(ownerId, latest);
      }
      return { status: "generating" };
    }
    if (idle) return { status: "waiting", reason: idle };
    if (videoWait) return { status: "waiting", ...videoWait, imagesDone };
    return { status: "unavailable", reason, imagesDone };
  }

  const fittingStack = (profile: DreamProfile, stack: DreamLora[]) => {
    const fitted = fit(profile, stack);
    return (
      fitted.length === stack.length &&
      oneEachJob(stack).length === stack.length &&
      stack.every(
        (lora, index) =>
          fitted[index].name === lora.name && fitted[index].strength === lora.strength,
      )
    );
  };

  /** The backend Studio routes a run of `input` on a combined profile to (runBackend). */
  const routedBackend = (profile: DreamProfile, input: GenerationInput) =>
    profile.backend
      ? runBackend(
          profile.backendOptions ?? [],
          profile.backend,
          Array.isArray(input.referenceAssets) && input.referenceAssets.length > 0,
          Array.isArray(input.loras) && input.loras.some(activeLora),
        )
      : undefined;

  function recreatedModel(
    source: DreamProfile,
    profiles: DreamProfile[],
    input: GenerationInput,
    stack: DreamLora[],
    { width, height }: { width: number; height: number },
  ) {
    if (input.inpaint) return;
    const refs = Array.isArray(input.referenceAssets) ? input.referenceAssets : [];
    for (const listed of shuffled(profiles)) {
      if (listed.id === source.id) continue;
      const backend = routedBackend(listed, input);
      const pinned = listed.backendOptions?.find(
        (entry) => entry.id === backend && entry.profile && entry.ready !== false,
      );
      if (listed.backendOptions?.length && !pinned) continue;
      const profile: DreamProfile = pinned?.profile ?? listed;
      try {
        validateReferenceSlots(refs, profile);
      } catch {
        continue;
      }
      if (
        refs.some(
          ({ slot }) =>
            profile.mediaInputs?.find((entry) => entry.id === slot)?.role !==
            source.mediaInputs?.find((entry) => entry.id === slot)?.role,
        )
      )
        continue;
      if (
        refs.length &&
        profile.aspectPolicy === "reference" &&
        input.referenceRole !== "reference"
      )
        continue;
      if (!fittingStack(profile, stack)) continue;
      const canvas = matchingImageCanvas(profile, width, height);
      if (!canvas) continue;
      const defaults = resolveImageMode(profile, input).defaults ?? profile.defaults;
      return {
        input: {
          ...defaults,
          profileId: profile.id,
          model: profile.model,
          workflow: profile.workflow,
          ...canvas,
          referenceAssets: input.referenceAssets,
          referenceRole: input.referenceRole,
          loras: input.loras,
          ...(typeof input.negative === "string" && { negative: input.negative }),
        },
        why: `Recreated a liked image with ${profile.label || modelKeyName(profile.id)}`,
      };
    }
  }

  /** A liked image's stack with one more LoRA that shows in its `shot`, else one strength changed. */
  async function recreatedLora(
    ownerId: string,
    profile: DreamProfile,
    stack: DreamLora[],
    input: GenerationInput,
    shot: string,
  ) {
    const library = options.loraLibrary(ownerId);
    if (!library || input.inpaint) return;
    if (!fittingStack(profile, stack)) return;
    const available = [
      ...libraryLoras(ownerId, profile),
      ...libraryLoras(ownerId, profile, true),
    ].filter(
      (lora) =>
        !stack.some((existing) => existing.name === lora.name) &&
        fittingStack(profile, [...stack, lora]),
    );
    const shown = await shownLoras(
      ownerId,
      profile,
      shot,
      input.negative,
      available.map(({ name }) => name),
    );
    const added = available.find(({ name }) => shown.includes(name));
    if (added)
      return {
        input: { ...input, loras: [...(Array.isArray(input.loras) ? input.loras : []), added] },
        why: `Recreated a liked image with ${options.loraName(added.name)} at ${added.strength}`,
      };
    for (const [index, lora] of stack.entries()) {
      if (library.ratings[lora.name] === "disliked") continue;
      const strength = roundTo(
        lora.strength >= 0.8 ? lora.strength - 0.2 : lora.strength + 0.2,
        0.05,
      );
      const changed = stack.map((entry, at) => (at === index ? { ...entry, strength } : entry));
      if (strength !== lora.strength && fittingStack(profile, changed)) {
        const original = Array.isArray(input.loras) ? input.loras : [];
        const target = original.findIndex(
          (entry) => entry?.name === lora.name && entry.enabled !== false,
        );
        return {
          input: {
            ...input,
            loras: original.map((entry, at) => (at === target ? { ...entry, strength } : entry)),
          },
          why: `Recreated a liked image with ${options.loraName(lora.name)} at ${strength}`,
        };
      }
    }
  }

  async function recreate(
    ownerId: string,
    record: DreamRecord,
    access: DreamAccess,
    profiles: DreamProfile[],
    turn: number,
  ) {
    const axisStart = turn % recreationAxes.length;
    const axes = [...recreationAxes.slice(axisStart), ...recreationAxes.slice(0, axisStart)];
    const ready = profiles.filter((profile) => kindOf(profile) === "image");
    if (!ready.length) return false;
    const pool = await agePools(now(), (range) =>
      readyGenerations(ownerId, {
        ...range,
        type: "image",
        status: "done",
        rating: "liked",
        uploaded: false,
        promptedProfiles: ready.map(({ id }) => id),
        sample: seedSample,
      }),
    );
    const liked = likeUses.order(ownerId, "recreate", pool.filter(tasteVerdicts(ownerId)), random);
    const candidates = [];
    // As comparisons do (pairBase), skip what is cooling, excluded or passed as too similar.
    const recent = cooled(ownerId, record);
    const motifs = seedMotifs(ownerId, record);
    const hidden = allowsUncensored(ownerId) ? new Set<string>() : options.uncensoredLoras();
    for (const item of liked) {
      if (!item.id || item.dream?.arm === "recreate" || repeats(item, recent)) continue;
      const idBase = `dream-recreate-${createHash("sha256")
        .update(JSON.stringify([ownerId, item.id]))
        .digest("hex")}`;
      const source = seedOf(ownerId, item, ready);
      const saved = item.settings || {};
      const seed = saved.seed;
      const hasSeed = /^\d+$/.test(String(seed ?? ""));
      const width = Number(item.width);
      const height = Number(item.height);
      if (!source || !(width > 0 && height > 0)) continue;
      const cloud = isCloudProfile(source.profile);
      if (!cloud && !hasSeed) continue;
      const referenceAssets = saved.referenceAssets ?? source.input.referenceAssets;
      const referenceRole = saved.referenceRole ?? source.input.referenceRole;
      const sizing: GenerationInput = { ...source.input, referenceAssets, referenceRole };
      // The same seed matches only on the backend it ran on, so one routed elsewhere now is skipped.
      const profileBackend = routedBackend(source.profile, {
        ...sizing,
        loras: saved.loras ?? source.input.loras,
      });
      const recorded = saved.profileBackend ?? source.input.profileBackend;
      if (
        (recorded && profileBackend && recorded !== profileBackend) ||
        (source.profile.backendOptions?.length &&
          !source.profile.backendOptions.some(
            (option) => option.id === profileBackend && option.profile && option.ready !== false,
          ))
      )
        continue;
      const profile: DreamProfile = profileOnBackend(source.profile, profileBackend)!;
      const savedModel = saved.modelName;
      const currentModel =
        resolveImageMode(profile, sizing).defaults?.model ?? profile.defaults?.model;
      if (savedModel && currentModel && savedModel !== currentModel) continue;
      const {
        chat: _chat,
        resultSet: _set,
        resolutionTier: sourceTier,
        variationCount: _variations,
        writing: _writing,
        galleryAt: _galleryAt,
        ...input
      } = sizing;
      const prompt =
        typeof saved.typedPrompt === "string" ? saved.typedPrompt : String(source.input.prompt);
      if (repeatedMotif(prompt, motifs)) continue;
      const base = {
        ...input,
        ...settingsOf(saved),
        profileBackend,
        width,
        height,
        ...(Array.isArray(saved.loras) ? { loras: saved.loras } : {}),
        ...(typeof item.negative === "string" ? { negative: item.negative } : {}),
      };
      const size = { width, height };
      const target = largerImageSize(
        profile,
        { ...sizing, ...saved, referenceAssets, referenceRole },
        size,
      );
      const stack = requestedLoras(base);
      if (stack.some((lora) => hidden.has(lora.name))) continue;
      candidates.push({
        idBase,
        itemId: item.id,
        base,
        profile,
        prompt,
        shot: item.caption?.text || prompt,
        seed: hasSeed ? seed : undefined,
        size,
        target,
        stack,
        resolutionTier: saved.resolutionTier ?? sourceTier,
      });
    }
    for (const axis of axes) {
      for (const {
        idBase,
        itemId,
        base,
        profile,
        prompt,
        shot,
        seed,
        size,
        target,
        stack,
        resolutionTier,
      } of candidates) {
        const id = axis === "size" ? idBase : `${idBase}-${axis}`;
        if (store.job(ownerId, id)) continue;
        let variant;
        if (axis === "profile") variant = recreatedModel(profile, ready, base, stack, size);
        else if (axis === "lora")
          variant = await recreatedLora(ownerId, profile, stack, { ...base, resolutionTier }, shot);
        else if (target) {
          const { label, ...resolution } = target;
          variant = {
            input: { ...base, ...resolution },
            why: `Recreated a liked image at ${label}`,
          };
        }
        if (!variant) continue;
        const result = await options.admit(
          {
            ...variant.input,
            autoUpscale: null,
            clientJobId: id,
            count: 1,
            kind: "image",
            prompt,
            seed,
          },
          access.account,
          { sessionId: session(ownerId, record), operation: "image", parentItemId: itemId },
          {
            priority: queuePriority.dream,
            dream: {
              arm: "recreate",
              at: stamp(),
              prompt,
              why: variant.why,
              ...(seed
                ? { inputs: { seed: "The same seed as the liked image it recreates" } }
                : {}),
            },
          },
        );
        if (result.status < 400) {
          likeUses.used(ownerId, "recreate", [itemId]);
          return true;
        }
      }
    }
    return false;
  }

  /** Whether a job is Uncensored: a fixed share of them, where the account has Uncensored. */
  function uncensoredShare(access: DreamAccess) {
    return access.uncensored && chance(uncensoredPercent);
  }
  function allowsUncensored(ownerId: string) {
    return options.access(ownerId)?.uncensored === true;
  }
  function text(ownerId: string): TextWriter {
    const writer = options.text(ownerId);
    return allowsUncensored(ownerId)
      ? writer
      : { ...writer, uncensored: false, censoredOnly: true };
  }
  function dreamProfileIssue(job: OwnedJob, profile: DreamProfile, allowUncensored: boolean) {
    const pinned = profile.backendOptions?.find((option) => option.id === job.input.profileBackend);
    if (
      !allowUncensored &&
      (pinned?.profile ? pinned.profile.uncensored : uncensoredDreamProfile(profile))
    )
      return "Dream's content setting does not allow the selected model.";
  }
  async function queuedProfileIssue(job: OwnedJob) {
    if (
      job.dream?.videoTotalSeconds &&
      (!job.parentItemId || !continuationSource(job.ownerId, job.parentItemId))
    )
      return "The source video is no longer kept or liked.";
    const allowUncensored = allowsUncensored(job.ownerId);
    const loras = kindOf(job.input) === "video" ? requestedLoras(job.input) : [];
    if (loras.length) {
      const project = job.dream?.projectId
        ? options.projects(job.ownerId).find(({ id }) => id === job.dream?.projectId)
        : undefined;
      if (loras.some(({ name }) => !loraAllowed(project, name)))
        return "The project no longer allows the selected LoRAs.";
      const hidden = allowUncensored ? undefined : options.uncensoredLoras();
      if (loras.some(({ name }) => hidden?.has(name)))
        return "Dream's content setting does not allow the selected LoRAs.";
    }
    if (allowUncensored) return;
    const access = options.access(job.ownerId);
    if (!access) return "This account is unavailable.";
    const pinnedExtension = job.dream?.arm === "extend" && Boolean(job.input.profileBackend);
    const { profiles } = await options.catalogue(job.ownerId, access.account, !pinnedExtension);
    const profile = profiles.find((item) => item.id === job.input.profileId);
    if (!profile) return "The model is no longer ready.";
    return dreamProfileIssue(job, profile, allowUncensored);
  }
  function continuationSource(ownerId: string, id: string) {
    const [item] = options.gallery(ownerId, {
      ids: [id],
      type: "video",
      status: "done",
      liked: true,
      ownGeneration: true,
      unlisted: false,
    });
    return item;
  }

  const continuationId = (ownerId: string, id: string, attempt = 0) =>
    `dream-extend-${createHash("sha256")
      .update(JSON.stringify(attempt ? [ownerId, id, attempt] : [ownerId, id]))
      .digest("hex")}`;

  /**
   * The attempt at a source's next segment to queue, "waiting" while the latest is queued, running
   * or unjudged, or "done" once it is kept or has missed twice. A failed or passed segment is
   * retried once; the segments before it stay as they were kept.
   */
  function segmentState(ownerId: string, id: string, extended?: string[]) {
    for (const attempt of [1, 0]) {
      let job = store.job(ownerId, continuationId(ownerId, id, attempt));
      if (!job) continue;
      // A Retry of a failed segment stands for it.
      while (job.status === "failed" && job.replacementJobId)
        job = store.job(ownerId, job.replacementJobId)!;
      if (job.status === "cancelled") return "done";
      if (job.status === "failed" && job.memoryRecovery) return "waiting";
      const results =
        job.status === "completed" ? options.gallery(ownerId, { jobIds: [job.id] }) : [];
      if (job.status === "failed" || results.some((item) => item.dream?.state === "discarded"))
        return attempt ? "done" : 1;
      if (job.status !== "completed" || results.some((item) => item.dream?.state === "unseen"))
        return "waiting";
      return "done";
    }
    // Extended by Dream's Extend arm before a target length was set.
    return extended?.includes(id) ? "done" : 0;
  }

  function planContinuations(ownerId: string, items: DreamItem[]) {
    const videos = items.filter((item) => item.type === "video" && item.rating !== "disliked");
    if (!videos.length) return;
    const record = read(ownerId);
    if (!record.settings.videoTotalSeconds) return;
    const pending = new Set(record.continuations);
    for (const { id } of videos) {
      if (!id || pending.has(id) || segmentState(ownerId, id, record.extended) === "done") continue;
      if (continuationSource(ownerId, id)) pending.add(id);
    }
    if (pending.size === (record.continuations?.length ?? 0)) return;
    write(ownerId, { ...record, continuations: [...pending] });
    videoMisses.delete(ownerId);
    queueMicrotask(wake);
  }

  async function continueVideo(
    ownerId: string,
    record: DreamRecord,
    access: DreamAccess,
    key: string,
  ) {
    const target = record.settings.videoTotalSeconds;
    if (!target) return;
    const forget = (id: string) => {
      const latest = read(ownerId);
      latest.continuations = latest.continuations?.filter((pending) => pending !== id);
      write(ownerId, latest);
    };
    for (const id of record.continuations ?? []) {
      const item = continuationSource(ownerId, id);
      const attempt = segmentState(ownerId, id, record.extended);
      if (attempt === "waiting") continue;
      if (!item || attempt === "done") {
        forget(id);
        continue;
      }
      const clientJobId = continuationId(ownerId, id, attempt);
      const duration = item.playbackDurationMs || (await options.videoDuration(item));
      const seconds = duration ? target - duration / 1000 : 0;
      // Ignore a remainder shorter than one LTX frame-grid step at 24 fps.
      if (seconds < 8 / 24) {
        forget(id);
        continue;
      }
      let reference;
      try {
        reference = options.reference(access.account, id, "last");
      } catch {
        forget(id);
        continue;
      }
      const project = options.projects(ownerId).find(({ id }) => id === item.dream?.projectId);
      const source = { item, extend: true, project, reason: "continue" };
      const refused = await animate(ownerId, record, access, source, reference, key, {
        seconds,
        target,
        clientJobId,
      });
      if (refused) continue;
      markUsed(ownerId, source);
      return true;
    }
  }
  /**
   * Queues a video that remasters a kept or liked clip (`remaster`), animates the account's best
   * still or extends one of its videos (videoSources), on its selected backend; answers why it
   * couldn't, or "".
   */
  async function video(ownerId: string, record: DreamRecord, access: DreamAccess, key: string) {
    const referenceOf = ({ item, extend }: DreamVideoSource) => {
      try {
        return options.reference(access.account, String(item.id), extend ? "last" : undefined);
      } catch {
        return null;
      }
    };
    const newWork = dreamMixTotal(record.settings) > 0;
    if (
      (await continueVideo(ownerId, record, access, key)) ||
      (newWork &&
        record.settings.videoRemasters === "whenEligible" &&
        (await remaster(ownerId, record, access)))
    ) {
      videoMisses.delete(ownerId);
      return "";
    }
    if (!newWork) return mixOff.reason;
    let extensionRefusal = "";
    // A source deleted or hidden since it was chosen counts as used, so the next one is tried.
    for (const source of await videoSources(ownerId, record)) {
      const reference = referenceOf(source);
      if (!reference) {
        markUsed(ownerId, source);
        continue;
      }
      const refused = await animate(ownerId, record, access, source, reference, key);
      if (refused && referenceOf(source)) {
        if (!source.extend) return refused;
        extensionRefusal = refused;
        continue;
      }
      markUsed(ownerId, source);
      if (!refused) {
        videoMisses.delete(ownerId);
        return "";
      }
    }
    return (
      extensionRefusal || "Dream videos animate a kept or liked image. Keep or like one first."
    );
  }
  /**
   * How much each video profile weighs for the account's next Dream video: its keep rate among
   * Dream's latest judged videos (Laplace's rule, so an untried one starts at one half), with
   * `lastVideoModelWeight` left to the one its last video used.
   */
  function videoWeights(ownerId: string) {
    const judged = new Map<string, { kept: number; total: number }>();
    const contributes = tasteVerdicts(ownerId);
    for (const item of options.gallery(ownerId, {
      dreamState: ["kept", "discarded"],
      type: "video",
      limit: judgedRates,
    })) {
      if (!contributes(item)) continue;
      const id = String(item.settings?.profileId || "");
      const entry = judged.get(id) ?? { kept: 0, total: 0 };
      entry.total++;
      if (item.dream?.state === "kept") entry.kept++;
      judged.set(id, entry);
    }
    const last = store
      .dreamJobsSince(ownerId, new Date(now() - 7 * 86_400_000).toISOString())
      .filter((job) => kindOf(job) === "video")
      .at(-1)?.profileId;
    return (profile: DreamProfile) => {
      const { kept, total } = judged.get(profile.id) ?? { kept: 0, total: 0 };
      return ((kept + 1) / (total + 2)) * (profile.id === last ? lastVideoModelWeight : 1);
    };
  }
  /** Each account's last Dream video that found no model, and the video profiles it saw then. */
  const videoMisses = new Map<
    string,
    { reason: string; key: string; until: number; retryAt?: number }
  >();
  /** Marks a video source used, so Dream animates or extends it only once. */
  function markUsed(ownerId: string, { item, extend }: DreamVideoSource) {
    const latest = read(ownerId);
    const used = extend ? "extended" : "animated";
    latest[used] = [String(item.id), ...(latest[used] || [])].slice(0, usedLimit);
    write(ownerId, latest);
    likeUses.used(ownerId, extend ? "extend" : "animate", [item.id]);
  }
  function videoSourceProject(ownerId: string, item: DreamItem) {
    const projectId =
      item.dream?.projectId ||
      (item.chat && options.chats(ownerId)[item.chat.conversationId]?.projectId);
    return projectId ? options.projects(ownerId).find(({ id }) => id === projectId) : undefined;
  }

  /** Keep eligible source adapters and occasionally draw one that matches the shot. */
  function videoLoras(
    ownerId: string,
    profile: DreamProfile,
    { item, extend, project }: Pick<DreamVideoSource, "item" | "extend" | "project">,
    input: GenerationInput,
    uncensored: boolean,
  ): { stack: DreamLora[]; tried?: string } | null {
    const prior = requestedLoras(input, true);
    const limit = Math.min(profile.maxLoras ?? maxLoras, maxLoras);
    if (extend && !prior.length) return { stack: [] };
    const library = options.loraLibrary(ownerId);
    const hidden = uncensored ? new Set<string>() : options.uncensoredLoras();
    const permitted = (name: string) => !hidden.has(name) && loraAllowed(project, name);
    if (extend) {
      const stack = fit(profile, prior, false);
      // Changing an adapter or its strength would change the subject or motion across the join.
      return library &&
        prior.length <= limit &&
        stack.length === prior.length &&
        prior.every(
          ({ name, strength }, index) =>
            permitted(name) && stack[index].name === name && stack[index].strength === strength,
        )
        ? { stack }
        : null;
    }
    if (
      !library ||
      !limit ||
      !profile.options?.loras?.length ||
      project?.constraints.loras === "none"
    )
      return { stack: [] };
    const allowed = (name: string) => permitted(name) && library.ratings[name] !== "disliked";
    const stack = oneEachJob(
      fit(
        profile,
        prior.filter(
          ({ name }) => allowed(name) && (item.type === "video" || !options.loraTargeted(name)),
        ),
      ).filter(activeLora),
    ).slice(0, limit);
    if (stack.length >= limit) return { stack };
    const candidates = fit(
      profile,
      profile.options.loras
        .filter(
          (name) =>
            allowed(name) &&
            !stack.some((lora) => lora.name === name) &&
            oneEachJob([...stack, { name }]).length > stack.length,
        )
        .map((name) => ({ name, enabled: true as const })),
    ).filter(activeLora);
    if (!candidates.length) return { stack };
    const context = [
      item.caption?.text,
      item.title,
      input.prompt || item.prompt || item.dream?.prompt,
      project?.brief.description,
      project?.brief.styles,
      project?.brief.loras?.join(", "),
    ]
      .filter(Boolean)
      .join("\n");
    const avoid = [
      input.negative,
      project?.brief.avoid,
      ...options.taste.area(ownerId, "dream").exclusions,
    ]
      .filter(Boolean)
      .join("\n");
    const matches = options.matchVideoLoras(
      profile,
      context,
      avoid,
      candidates.map(({ name }) => name),
    );
    if (!matches.length || !chance(videoLoraShare)) return { stack };
    const fitted = new Map(candidates.map((lora) => [lora.name, lora]));
    const extra = drawn(
      matches.flatMap((name, index): [DreamLora, number][] => {
        const lora = fitted.get(name);
        return lora ? [[lora, (library.ratings[name] === "liked" ? 2 : 1) / (index + 1)]] : [];
      }),
    );
    return extra
      ? {
          stack: [...stack, extra],
          tried: `Trying the ${options.loraName(extra.name)} LoRA at ${extra.strength}`,
        }
      : { stack };
  }

  async function animate(
    ownerId: string,
    record: DreamRecord,
    access: DreamAccess,
    { item, extend, project, reason }: DreamVideoSource,
    reference: { id: string; source?: string },
    key: string,
    continuation?: { seconds: number; target: number; clientJobId: string },
  ) {
    const miss = (reason: string, retryAt?: number) => {
      if (!extend) {
        const until = Math.min(now() + videoRecheckMs, retryAt ?? Infinity);
        videoMisses.set(ownerId, { reason, key, until, retryAt });
      }
      return reason;
    };
    let choice: Awaited<ReturnType<typeof options.videoProfile>>;
    const recordedBackend = item.settings?.profileBackend;
    const extendBackend = extend && typeof recordedBackend === "string" ? recordedBackend : "";
    try {
      choice = await options.videoProfile(ownerId, access.account, {
        backend: record.settings.videoBackend,
        seconds: continuation?.seconds ?? record.settings.videoSeconds,
        allowUncensored: access.uncensored,
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        ...(extend ? { extend: String(item.settings?.profileId || "") } : {}),
        ...(extendBackend ? { extendBackend } : {}),
        cooldowns: profileCooldowns(ownerId, 1),
        choose: (profiles) => {
          const weigh = videoWeights(ownerId);
          return drawn(profiles.map((profile) => [profile, weigh(profile)]));
        },
      });
    } catch (error) {
      const { message, cooldownUntil } = error as Error & { cooldownUntil?: number };
      return miss(message, cooldownUntil);
    }
    const { profile } = choice;
    if (extend && profile.id !== item.settings?.profileId)
      return miss("The source video's model isn't ready.");
    if (isCloudProfile(profile) !== (record.settings.videoBackend === "cloud"))
      return miss("No video model is ready.");
    const slot = dreamVideoSlot(profile, extend);
    if (!slot) return miss("No video model is ready for this source frame.");
    const selectedTheme =
      project?.animationTheme && animateTheme(project.animationTheme, options.dataDir);
    const theme =
      selectedTheme && !selectedTheme.custom && (!selectedTheme.uncensored || access.uncensored)
        ? selectedTheme
        : undefined;
    const allowUncensored = access.uncensored;
    const uncensored = !extend && (theme?.uncensored || uncensoredShare(access));
    const sourceInput = {
      ...(item.jobId ? store.jobInput(ownerId, item.jobId) : undefined),
      ...item.settings,
    };
    const adapters = videoLoras(
      ownerId,
      profile,
      { item, extend, project },
      sourceInput,
      extend ? allowUncensored : Boolean(uncensored),
    );
    if (!adapters) return "The source video's LoRAs aren't available for an exact continuation.";
    const { stack: loras, tried } = adapters;
    const restrictedLoras =
      extend && allowUncensored && loras.length ? options.uncensoredLoras() : undefined;
    const uncensoredContinuation =
      extend &&
      allowUncensored &&
      (item.dream?.uncensored || loras.some(({ name }) => restrictedLoras?.has(name)));
    const checked = !extend && !project?.animationTheme && options.animateModifiers?.(ownerId);
    const modifiers =
      checked && checked.length
        ? promptStyleStore({ dataDir: options.dataDir })
            .modifiers()
            .filter(
              (modifier: { id: string; uncensored?: boolean }) =>
                checked.includes(modifier.id) && (uncensored || !modifier.uncensored),
            )
        : [];
    const modifier =
      modifiers.length && chance(animateModifierShare)
        ? modifiers[random(modifiers.length)]
        : undefined;
    const recentClips = store
      .jobsSince(ownerId, new Date(now() - 7 * 86_400_000).toISOString())
      .filter((job) => job.dream && kindOf(job.input) === "video");
    // Written as the viewer's Animate writes it (prompt-animate.ts): seeing the frame and knowing
    // the clip's length, sound and the profile's prompt format.
    const title = clean(item.title, 120);
    const why = clean(item.dream?.why, 240);
    const brief = clean(project?.brief.description, 450);
    const avoid = clean(project?.brief.avoid, 250);
    const recent = recentClips
      .slice(-recentMotionPrompts)
      .map((job) => clean(job.input.prompt, 240))
      .filter(Boolean);
    const context = [
      title && `The source is titled "${title}".`,
      why && `Dream made it for: ${why}`,
      brief && `Keep the action consistent with this project brief: ${brief}`,
      avoid && `The project asks to avoid: ${avoid}`,
      ...motionRepeats(recentClips.map((job) => String(job.input.prompt || "")).filter(Boolean)),
      !extend &&
        recent.length &&
        `Recent clips. Choose a different action, camera path or spoken line when the frame allows:
${recent.map((prompt) => `- ${prompt}`).join("\n")}`,
    ]
      .filter(Boolean)
      .join("\n");
    const { frames, duration } = choice.length;
    const motion =
      extend || theme
        ? undefined
        : motionSlot(
            recentClips.map((job) => job.dream?.motion ?? {}),
            duration ?? Number(frames) / Number(profile.defaults?.fps),
            random,
          );
    const writing = {
      kind: "animate",
      theme: (!extend && theme?.id) || "custom",
      instruction: extend
        ? [
            "Continue one beat from the last frame. Keep recognizable faces, body proportions, clothing, subject scale and framing. Continue the existing camera movement.",
            context,
          ]
            .filter(Boolean)
            .join("\n")
        : motion
          ? motionInstruction(Boolean(uncensored), motion, context)
          : context,
      source: clean(item.prompt || item.dream?.prompt, maxPromptCharacters),
      ...(modifier ? { modifiers: [modifier.id] } : {}),
      ...(extend ? { extend: true } : {}),
    };
    if (continuation) {
      const latest = read(ownerId);
      if (
        blockedBySettings(ownerId, latest) ||
        !latest.settings.videos ||
        latest.settings.videoTotalSeconds !== continuation.target ||
        remaining("video", latest.settings, daily(ownerId, latest)) <= 0 ||
        !continuationSource(ownerId, String(item.id))
      )
        return "Dream is waiting to continue this video.";
    }
    const result = await options.admit(
      {
        ...profile.defaults,
        ...choice.size,
        ...choice.length,
        autoUpscale: null,
        kind: "video",
        profileId: profile.id,
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.workflow ? { workflow: profile.workflow } : {}),
        count: 1,
        prompt: "",
        writing,
        ...(continuation
          ? { clientJobId: continuation.clientJobId }
          : project && {
              clientJobId: `project-animation-${createHash("sha256")
                .update(JSON.stringify([ownerId, item.id]))
                .digest("hex")}`,
            }),
        loras,
        referenceAssets: [
          {
            assetId: reference.id,
            ...(reference.source ? { source: reference.source } : {}),
            slot: slot.id,
          },
        ],
      },
      access.account,
      { sessionId: session(ownerId, record), operation: "animate", parentItemId: String(item.id) },
      {
        priority: queuePriority.dream,
        dream: {
          prompt: "",
          why: [
            !extend && theme && `Using the ${theme.label} theme`,
            modifier && `With the ${modifier.label} modifier`,
            tried,
          ]
            .filter(Boolean)
            .join(" · "),
          at: stamp(),
          ...(uncensored || uncensoredContinuation ? { uncensored: true as const } : {}),
          arm: extend ? "extend" : "animate",
          ...(continuation && { videoTotalSeconds: continuation.target }),
          ...(project?.id || item.dream?.projectId
            ? { projectId: project?.id || item.dream?.projectId }
            : {}),
          ...(motion && { motion }),
          source: reason,
        },
      },
    );
    if (result.status >= 400) return String(result.payload.error || "Studio refused the video.");
    return "";
  }
  /**
   * Queues a remaster of one of the account's kept or liked clips (`remasterShare` of videos, while
   * one qualifies): its prompt, start frame and fitting LoRAs on a ready video profile that frames
   * it larger or is of a stronger tier (`remasterTargets`), drawn by keep rate, at the profile's
   * defaults and Dream's full clip length. Never a remaster, a clip remastered before, one without
   * a start frame or one whose prompt names an exclusion. Answers whether it queued one.
   */
  async function remaster(ownerId: string, record: DreamRecord, access: DreamAccess) {
    const allowUncensored = access.uncensored;
    const used = new Set(record.remastered);
    const forbidden = explicitExclusions(options.taste.area(ownerId, "dream").exclusions);
    const cooldowns = profileCooldowns(ownerId, 1);
    const { profiles } = await options.catalogue(ownerId, access.account);
    const ready = profiles.filter(
      (profile) =>
        kindOf(profile) === "video" &&
        isCloudProfile(profile) === (record.settings.videoBackend === "cloud") &&
        (allowUncensored || !uncensoredDreamProfile(profile)) &&
        !cooldowns.has(profile.id) &&
        dreamVideoSlot(profile),
    );
    if (!ready.length) return false;
    const candidates = new Map(
      (await readyGenerations(ownerId, { liked: true, type: "video", status: "done" }))
        .filter(
          (item) =>
            item.dream?.arm !== "remaster" &&
            !used.has(String(item.id)) &&
            (allowUncensored || !item.dream?.uncensored),
        )
        .flatMap((item) => {
          const input = store.jobInput(ownerId, String(item.jobId));
          const prompt = clean(input?.prompt, maxPromptCharacters);
          const [frame] = (input?.referenceAssets ?? []) as Record<string, unknown>[];
          if (!input || !prompt || !frame?.assetId || namedMotif(prompt, forbidden)) return [];
          const sourceId = String(item.settings?.profileId || input.profileId || "");
          const source = profiles.find((profile) => profile.id === sourceId);
          const sourceLabel = source?.label || String(item.settings?.profileName || "");
          const size = { width: Number(item.width), height: Number(item.height) };
          // A removed profile's clip ranks by the steps it ran with.
          const targets = remasterTargets(size, source ?? { defaults: input }, ready);
          return targets.length
            ? [[item, { input, prompt, frame, size, sourceLabel, targets }] as const]
            : [];
        }),
    );
    if (!candidates.size || !chance(remasterShare)) return false;
    const clips = [...candidates.keys()];
    const [item] = [
      ...likeUses.order(
        ownerId,
        "remaster",
        clips.filter((clip) => clip.rating === "liked"),
        random,
      ),
      ...clips.filter((clip) => clip.rating !== "liked"),
    ];
    const { input, prompt, frame, size, sourceLabel, targets } = candidates.get(item)!;
    const latest = read(ownerId);
    latest.remastered = [String(item.id), ...(latest.remastered || [])].slice(0, usedLimit);
    write(ownerId, latest);
    likeUses.used(ownerId, "remaster", [item.id]);
    let choice: Awaited<ReturnType<typeof options.videoProfile>>;
    try {
      choice = await options.videoProfile(ownerId, access.account, {
        backend: record.settings.videoBackend,
        seconds: record.settings.videoSeconds,
        preferLength: false,
        allowUncensored,
        ...size,
        cooldowns,
        choose: (pool) => {
          const weigh = videoWeights(ownerId);
          return drawn(
            pool.flatMap((profile): [DreamProfile, number][] =>
              targets.some((target) => target.id === profile.id) ? [[profile, weigh(profile)]] : [],
            ),
          );
        },
      });
    } catch {
      return false;
    }
    const { profile } = choice;
    const slot = dreamVideoSlot(profile);
    if (!slot || !targets.some((target) => target.id === profile.id)) return false;
    const project = videoSourceProject(ownerId, item);
    const adapters = videoLoras(
      ownerId,
      profile,
      { item, extend: false, project },
      input,
      Boolean(allowUncensored && item.dream?.uncensored),
    );
    if (!adapters) return false;
    const { stack: loras, tried } = adapters;
    const label = profile.label || modelKeyName(profile.id);
    const at = choice.size ? `${choice.size.width}×${choice.size.height}` : "";
    const { slot: _slot, ...reference } = frame;
    const writing = input.writing as Record<string, unknown> | undefined;
    const result = await options.admit(
      {
        ...profile.defaults,
        ...choice.size,
        ...choice.length,
        autoUpscale: null,
        kind: "video",
        profileId: profile.id,
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.workflow ? { workflow: profile.workflow } : {}),
        count: 1,
        prompt,
        // Already written: the source's record keeps its title and explains the prompt.
        ...(writing && typeof writing === "object" ? { writing: { ...writing, prompt } } : {}),
        loras,
        referenceAssets: [{ ...reference, slot: slot.id }],
      },
      access.account,
      { sessionId: session(ownerId, record), operation: "animate", parentItemId: String(item.id) },
      {
        priority: queuePriority.dream,
        dream: {
          prompt,
          why: ["Remaster", item.title, [label, at].filter(Boolean).join(" at "), tried]
            .filter(Boolean)
            .join(" · "),
          at: stamp(),
          ...(item.dream?.uncensored ? { uncensored: true as const } : {}),
          arm: "remaster",
          inputs: {
            choice: `${label}, remastering a clip made on ${sourceLabel || "another model"} at ${size.width}×${size.height}`,
          },
          ...(project?.id || item.dream?.projectId
            ? { projectId: project?.id || item.dream?.projectId }
            : {}),
        },
      },
    );
    return result.status < 400;
  }
  /**
   * Queues a series' next result on its image's profile with its settings, the LoRAs that still
   * fit and its references, in the series' result set; answers why it couldn't, or "".
   */
  async function seriesJob(
    ownerId: string,
    record: DreamRecord,
    access: DreamAccess,
    { series, seed }: NonNullable<Awaited<ReturnType<typeof seriesNext>>>,
  ) {
    const uncensored = uncensoredShare(access);
    const { id, title, index, length } = series;
    const { profile, input: source } = seed;
    const stop = series.stops[index];
    const loras = lorasOf(profile, source);
    const result = await options.admit(
      {
        ...profile.defaults,
        ...settingsOf(source),
        autoUpscale: null,
        kind: "image",
        profileId: profile.id,
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.workflow ? { workflow: profile.workflow } : {}),
        count: 1,
        prompt: "",
        writing: {
          kind: "dream",
          ...(uncensored ? { uncensored } : {}),
          note: `${title} (${index + 1} of ${length}): ${stop.title}`,
          seed: seed.prompt,
          series: { id, place: stop.place, night: stop.night, index, length },
          loras: loras.map((lora) => lora.name),
        } satisfies DreamWriting,
        loras,
        referenceAssets: Array.isArray(source.referenceAssets) ? source.referenceAssets : [],
        resultSet: { id, title, index, source: "dream" },
      },
      access.account,
      { sessionId: session(ownerId, record), operation: "image", parentItemId: series.itemId },
      {
        priority: queuePriority.dream,
        dream: {
          prompt: "",
          why: "",
          at: stamp(),
          ...(uncensored ? { uncensored: true as const } : {}),
          arm: "series",
        },
      },
    );
    if (result.status >= 400) return String(result.payload.error || "Studio refused the image.");
    const latest = read(ownerId);
    if (index + 1 < length) latest.series = { ...series, index: index + 1 };
    else delete latest.series;
    if (!index) seeded(ownerId, latest, series.itemId);
    write(ownerId, latest);
    return "";
  }

  /**
   * A comparison's starting point: a drawn liked or kept image (`drawSeeds`) the account generated
   * with a ready selected profile, without references, not compared before.
   */
  async function pairBase(ownerId: string, record: DreamRecord, profiles: DreamProfile[]) {
    const used = new Set(record.compared);
    const recent = cooled(ownerId, record);
    const motifs = seedMotifs(ownerId, record);
    const [base] = (await drawSeeds(ownerId, record, profiles)).filter(
      ({ item, input, prompt }) =>
        !used.has(String(item.id)) &&
        !repeats(item, recent) &&
        !repeatedMotif(prompt, motifs) &&
        !(Array.isArray(input.referenceAssets) && input.referenceAssets.length),
    );
    return base ?? null;
  }

  type Side = {
    label: string;
    value: string | number;
    profile: DreamProfile;
    loras: DreamLora[];
    settings?: GenerationInput;
    reword?: boolean;
  };
  /** The latest judged comparisons. */
  const comparedHistory = (ownerId: string) =>
    options.gallery(ownerId, {
      dreamState: poolStates,
      dreamPair: true,
      type: "image",
      limit: diversity.results,
    });
  /** A LoRA's share of its draw weight after its verdicts: a single tie means little, and it keeps
   * at least a quarter, so exploration never settles on a few LoRAs. */
  const tieShare = (verdicts: Map<string, number>, name: string) =>
    1 / Math.max(1, Math.min(4, verdicts.get(name) || 0));
  /**
   * Complete, settled trials show whether adding one adapter or changing its strength affected the
   * choice: positive where the sides looked alike (Too Similar, or all kept together), negative
   * where one was chosen.
   */
  function effectVerdicts(ownerId: string, history: DreamItem[]) {
    const pairs = new Map<string, DreamItem[]>();
    for (const item of history) {
      const pair = item.dream?.pair;
      if ((pair?.axis !== "strength" && pair?.axis !== "lora") || item.status !== "done") continue;
      const sides = pairs.get(pair.id) ?? [];
      sides.push(item);
      pairs.set(pair.id, sides);
    }
    const contributes = tasteVerdicts(ownerId);
    const verdicts = new Map<string, number>();
    for (const sides of pairs.values()) {
      if (!completeComparison(orderedSides(sides)) || !sides.every(contributes)) continue;
      const decidedAt = sides[0].dream?.decidedAt;
      if (!decidedAt || sides.some(({ dream }) => dream?.decidedAt !== decidedAt)) continue;
      const together = sides.every(({ dream }) => dream?.comparison);
      const kept = sides.filter(({ dream }) => dream?.state === "kept").length;
      const similar = sides.every(
        ({ dream }) =>
          dream?.state === "discarded" && dream.passReason === "similar" && !dream.singlePass,
      );
      const evidence =
        similar || (together && kept === sides.length) ? 1 : together && kept ? -1 : 0;
      if (!evidence) continue;

      const [baseline, ...others] = sides.map(
        ({ settings }) =>
          new Map(requestedLoras(settings || {}).map(({ name, strength }) => [name, strength])),
      );
      const names = new Set([baseline, ...others].flatMap((stack) => [...stack.keys()]));
      const changed = [...names].filter((name) =>
        others.some((stack) => (stack.get(name) ?? 0) !== (baseline.get(name) ?? 0)),
      );
      if (changed.length !== 1) continue;
      const [adapter] = changed;
      verdicts.set(adapter, (verdicts.get(adapter) || 0) + evidence);
    }
    return verdicts;
  }

  /** The ways a base can vary in one thing, with a third option where it is distinct. */
  function pairOptions(
    ownerId: string,
    base: NonNullable<Awaited<ReturnType<typeof pairBase>>>,
    profiles: DreamProfile[],
  ) {
    const { input, profile } = base;
    const ratings = options.loraLibrary(ownerId)?.ratings;
    const loras = lorasOf(profile, input).filter(
      (lora) => activeLora(lora) && ratings?.[lora.name] !== "disliked",
    );
    const settings = settingsOf(input);
    const same = (label: string, value: string | number, extra: Partial<Side> = {}): Side => ({
      label,
      value,
      profile,
      loras,
      settings,
      ...extra,
    });
    // `wide` comparisons take their third side whenever the day has room for three.
    const choices: {
      question: string;
      axis: PairAxis;
      sides: [Side, Side];
      third?: Side;
      wide?: boolean;
      trials?: string[];
      weight?: number;
    }[] = [];
    const width = Number(base.item.width || input.width || profile.defaults?.width);
    const height = Number(base.item.height || input.height || profile.defaults?.height);
    const canvas = matchingImageCanvas(profile, width, height);
    const others = profiles.flatMap((candidate): Side[] => {
      if (candidate.id === profile.id || kindOf(candidate) !== "image") return [];
      const settings = matchingImageCanvas(candidate, width, height);
      return settings
        ? [
            {
              label: candidate.label || modelKeyName(candidate.id),
              value: candidate.id,
              profile: candidate,
              loras: fit(candidate, loras),
              settings,
            },
          ]
        : [];
    });
    if (canvas && others.length) {
      const picked = others[random(others.length)];
      // Only the model differs: where the other can't load the stack, neither side loads one.
      const stack = fittingStack(picked.profile, loras) ? loras : [];
      const other = { ...picked, loras: stack };
      const baseline = same(profile.label || modelKeyName(profile.id), profile.id, {
        loras: stack,
        settings: { ...settings, ...canvas },
      });
      const third = others.find(
        (entry) =>
          entry !== picked &&
          entry.label !== baseline.label &&
          entry.label !== other.label &&
          fittingStack(entry.profile, stack),
      );
      choices.push({
        question: "Which Model?",
        axis: "profile",
        sides: [baseline, other],
        third: baseline.label !== other.label && third ? { ...third, loras: stack } : undefined,
      });
    }
    const active = new Set(loras.map(({ name }) => name));
    const added = [...libraryLoras(ownerId, profile), ...libraryLoras(ownerId, profile, true)]
      .filter(({ name }) => !active.has(name))
      .flatMap((lora) => {
        if (activeLora(lora)) return [lora];
        // A slider can recommend zero. A comparison needs a strength that does something.
        const alternatives = fit(
          profile,
          options.loraStrengths(lora.name, 0).map((strength) => ({ ...lora, strength })),
        ).filter(activeLora);
        return alternatives.length ? [pick(alternatives)] : [];
      });
    if (loras.length || added.length) {
      const history = comparedHistory(ownerId);
      const verdicts = effectVerdicts(ownerId, history);
      const tested = new Map<string, number>();
      for (const item of history)
        for (const { name } of requestedLoras(item.settings || {}))
          tested.set(name, (tested.get(name) || 0) + 1);
      const trialOrder = (candidates: DreamLora[]) =>
        shuffled(candidates).sort((a, b) => (tested.get(a.name) || 0) - (tested.get(b.name) || 0));
      const fits = (stack: DreamLora[]) =>
        stack.length <= (profile.maxLoras ?? maxLoras) && fittingStack(profile, stack);
      const trials = trialOrder([...loras, ...added]);
      const withLora = (lora: DreamLora) =>
        active.has(lora.name)
          ? loras.map((entry) => (entry.name === lora.name ? lora : entry))
          : [...loras, lora];
      const first = trials.find((lora) => fits(withLora(lora)));
      if (first) {
        const firstName = options.loraName(first.name);
        const firstTrial = `${firstName} at ${first.strength}`;
        const stack = withLora(first);
        const blend = (lora: DreamLora) => (active.has(lora.name) ? stack : [...stack, lora]);
        const second = trials.find(
          (lora) =>
            lora.name !== first.name &&
            options.loraName(lora.name) !== firstName &&
            fits(blend(lora)),
        );
        if (second && random(3) !== 2) {
          const secondName = options.loraName(second.name);
          const secondTrial = `${secondName} at ${second.strength}`;
          const mix = blend(second);
          choices.push({
            question: "Which LoRA Mix?",
            axis: "lora",
            trials: [first.name, second.name],
            sides: [
              same(`With ${firstTrial}`, first.name, {
                loras: mix.filter(({ name }) => name !== second.name),
              }),
              same(`${firstTrial} + ${secondTrial}`, `${first.name} + ${second.name}`, {
                loras: mix,
              }),
            ],
            third: same(`With ${secondTrial}`, second.name, {
              loras: mix.filter(({ name }) => name !== first.name),
            }),
            wide: true,
          });
        } else {
          const single = same(`With ${firstTrial}`, first.name, { loras: stack });
          const baseline = same(`Without ${firstName}`, "none", {
            loras: loras.filter(({ name }) => name !== first.name),
          });
          choices.push({
            question: "Which LoRA?",
            axis: "lora",
            trials: [first.name],
            sides: active.has(first.name) ? [single, baseline] : [baseline, single],
          });
        }
      }
      for (const lora of trials) {
        // An enhancer is compared on against off, never one strength against another.
        if (options.loraJob(lora.name) === "enhancer") continue;
        const strengths = new Set([lora.strength]);
        const [changed, third] = options
          .loraStrengths(lora.name, lora.strength)
          .sort((a, b) => Math.abs(b - lora.strength) - Math.abs(a - lora.strength))
          .flatMap((strength) => {
            const [candidate] = fit(profile, [{ ...lora, strength }]);
            if (!candidate || !activeLora(candidate) || strengths.has(candidate.strength))
              return [];
            const stack = withLora(candidate);
            if (!fits(stack)) return [];
            strengths.add(candidate.strength);
            return [
              same(
                `${options.loraName(candidate.name)} ${candidate.strength}`,
                candidate.strength,
                {
                  loras: stack,
                },
              ),
            ];
          });
        const stack = withLora(lora);
        if (!changed || !fits(stack)) continue;
        choices.push({
          question: "Which LoRA Strength?",
          axis: "strength",
          trials: [lora.name],
          weight: pairWeights.strength * tieShare(verdicts, lora.name),
          sides: [
            same(`${options.loraName(lora.name)} ${lora.strength}`, lora.strength, {
              loras: stack,
            }),
            changed,
          ],
          third,
          wide: true,
        });
        break;
      }
    }
    // A fixed-step profile has no steps control, so both sides would render alike.
    const steps = Number(input.steps);
    if (steps > 0 && profile.capabilities?.steps) {
      const stepsSide = (value: number) =>
        same(`${value} Steps`, value, { settings: { ...settings, steps: value } });
      const next = steps <= 12 ? steps * 2 : Math.round(steps / 2);
      // The other way too, where it stays a sensible count.
      const other = steps <= 12 ? Math.round(steps / 2) : steps * 2;
      choices.push({
        question: "Which Steps?",
        axis: "steps",
        sides: [same(`${steps} Steps`, steps), stepsSide(next)],
        ...(other >= 2 && other <= 60 && other !== steps && { third: stepsSide(other) }),
      });
    }
    const cfg = Number(input.cfg);
    if (cfg > 1) {
      const cfgSide = (value: number) =>
        same(`Guidance ${value}`, value, { settings: { ...settings, cfg: value } });
      const next = roundTo(cfg >= 4 ? cfg - 2 : cfg + 2, 0.5);
      const other = roundTo(cfg >= 4 ? cfg + 2 : cfg - 2, 0.5);
      choices.push({
        question: "Which Guidance?",
        axis: "cfg",
        sides: [same(`Guidance ${cfg}`, cfg), cfgSide(next)],
        ...(other > 1 && other !== cfg && { third: cfgSide(other) }),
      });
    }
    choices.push({
      question: "Which Wording?",
      axis: "wording",
      sides: [same("Original Wording", "original"), same("New Wording", "new", { reword: true })],
    });
    return choices;
  }

  /**
   * Queues a comparison from a kept or liked image's prompt with one seed, alike
   * but for one thing, in random order. Null when no image can start one.
   */
  async function comparison(
    ownerId: string,
    record: DreamRecord,
    access: DreamAccess,
    profiles: DreamProfile[],
    roomForThree: boolean,
  ): Promise<{ status: DreamStatus; reason?: string } | null> {
    const base = await pairBase(ownerId, record, profiles);
    if (!base) return null;
    const choices = pairOptions(ownerId, base, profiles);
    const { comparisonSize } = record.settings;
    const preferThree = roomForThree && comparisonSize === "preferThree";
    const draw = (offered: typeof choices) => {
      const triples = preferThree ? offered.filter(({ third }) => third) : [];
      return drawn(
        (triples.length ? triples : offered).map((choice) => [
          choice,
          choice.weight ?? pairWeights[choice.axis],
        ]),
      )!;
    };
    let picked = draw(choices);
    const trials = picked.trials ?? [];
    if (trials.some(options.loraTargeted)) {
      const caption = base.item.caption?.text ?? "";
      const shown = await shownLoras(ownerId, base.profile, caption, base.input.negative, trials);
      if (trials.some((name) => !shown.includes(name)))
        picked = draw(
          choices.filter(
            (choice) =>
              !choice.trials?.some((name) => options.loraTargeted(name) && !shown.includes(name)),
          ),
        );
    }
    const { question, axis, sides, third, wide } = picked;
    const ordered =
      third &&
      roomForThree &&
      comparisonSize !== "two" &&
      (preferThree || wide || random(tripleEvery) === tripleEvery - 1)
        ? shuffled([...sides, third])
        : random(2)
          ? [sides[1], sides[0]]
          : sides;
    const id = randomUUID();
    const seed = String(random(2 ** 32));
    const at = stamp();
    const jobs: string[] = [];
    admittingComparisons.add(id);
    try {
      for (const [index, side] of ordered.entries()) {
        const { profile } = side;
        const input: GenerationInput = {
          ...profile.defaults,
          ...side.settings,
          autoUpscale: null,
          kind: "image",
          profileId: profile.id,
          ...(profile.model ? { model: profile.model } : {}),
          ...(profile.workflow ? { workflow: profile.workflow } : {}),
          count: 1,
          seed,
          prompt: side.reword ? "" : base.prompt,
          ...(side.reword
            ? { originalPrompt: base.prompt, writing: { kind: "dream", reword: base.prompt } }
            : {}),
          loras: side.loras,
          referenceAssets: [],
        };
        const pair: DreamPair = {
          id,
          side: index as DreamPair["side"],
          ...(ordered.length === 3 && { size: 3 }),
          question,
          axis,
          label: side.label,
          value: side.value,
        };
        const result = await options.admit(
          input,
          access.account,
          {
            sessionId: session(ownerId, record),
            operation: "image",
            parentItemId: String(base.item.id),
          },
          {
            priority: queuePriority.dream,
            dream: {
              prompt: side.reword ? "" : base.prompt,
              why: "",
              at,
              pair,
              arm: `explore:${axis}`,
              inputs: {
                seed: "One new seed shared by every side, so only the compared setting differs",
              },
            },
          },
        );
        if (result.status >= 400) return null;
        jobs.push(String(result.payload.jobId));
      }
    } finally {
      if (jobs.length < ordered.length)
        await Promise.all(jobs.map((jobId) => options.cancel(ownerId, jobId).catch(() => {})));
      admittingComparisons.delete(id);
    }
    const latest = read(ownerId);
    latest.compared = [String(base.item.id), ...(latest.compared || [])].slice(0, judgedLimit);
    write(ownerId, latest);
    likeUses.used(ownerId, "compare", [base.item.id]);
    return { status: "generating" };
  }

  const states = new Map<string, DreamAttempt>();
  const noted = new Map<string, string>();
  /**
   * Each account's reason Dream doesn't run (paused, capped, unavailable or failing) is logged once,
   * until another reason replaces it; work generated in between keeps it.
   */
  function note(ownerId: string, state: DreamAttempt) {
    if (state.status === "generating") return;
    const text =
      capReason(state.reason, state.imagesDone) || (state.status === "paused" ? "Paused." : "");
    if (text && noted.get(ownerId) !== text)
      log.info(`Dream skips ${ownerId ? `account ${ownerId}` : "Studio"}: ${text}`);
    noted.set(ownerId, text);
  }
  /** Cancels Dream jobs that have not started, for these owners or all. */
  async function stopWaiting(owner?: string) {
    await Promise.all(
      store
        .openDreamJobs(owner, true)
        .map((job) => options.cancel(job.ownerId, job.id).catch(() => undefined)),
    );
  }
  let ticking = false;
  let next = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tickFailed = logFailure("Dream");
  /** Ticks now rather than at the next interval, once Dream is started. */
  const wake = () => {
    if (timer) void tick().catch(tickFailed);
  };
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      // Stranded work steps aside. Workers that can resume automatically keep their queue.
      const reach = new Map<string, Promise<Reach>>();
      const stranded = await tracked("Dream: stranded jobs", () =>
        Promise.all(
          store.openDreamJobs(undefined, true).map(async (job) => {
            const kind = kindOf(job);
            const backend = job.resource.startsWith("provider:") ? "cloud" : "local";
            const key = `${kind}:${backend}`;
            if (!reach.has(key))
              reach.set(
                key,
                options.online(kind, backend).then((online) => online.media),
              );
            return (await reach.get(key)) === "online" || options.keepsWaitingWork?.(job.resource)
              ? null
              : job;
          }),
        ),
      );
      for (const job of stranded)
        if (job) await options.cancel(job.ownerId, job.id).catch(() => undefined);
      // Dream image admission waits for foreground images.
      const owners = options.owners();
      // Accounts take turns, one job each, until every account fills its slots or can't: the search
      // starts after the one served last.
      for (let queued = true; queued && !pressed();) {
        queued = false;
        const start = next;
        for (let step = 0; step < owners.length && !pressed(); step++) {
          const index = (start + step) % owners.length;
          const ownerId = owners[index];
          if (held(ownerId) >= options.slots()) continue;
          let state: DreamAttempt;
          try {
            considering = { ownerId };
            state = await tracked(`Dream: consider ${index}`, () => consider(ownerId));
          } catch (error) {
            state = { status: "waiting", reason: (error as Error).message };
          } finally {
            considering = undefined;
          }
          states.set(ownerId, state);
          note(ownerId, state);
          if (state.status === "generating") {
            next = index + 1;
            queued = true;
          }
        }
      }
      // Proposals wait while a Dream idea is being written, so the text model has one call at a time.
      const inbox = options.inbox;
      if (inbox && !busy() && !store.hasWritingJobs())
        for (const ownerId of owners)
          try {
            const { enabled, paused } = read(ownerId).settings;
            const access = options.access(ownerId);
            if (!enabled || paused || !access) continue;
            if (await tracked("Dream: proposals", () => inbox.propose(ownerId))) break;
          } catch (error) {
            tickFailed(error);
          }
    } finally {
      ticking = false;
    }
  }

  function find(ownerId: string, itemId: string) {
    const item = options.items(ownerId, [itemId]).find((entry) => entry.dream);
    if (!item) throw failure("That Dream result is unavailable.", 404);
    return item;
  }
  function requireSingleVerdict(ownerId: string, item: DreamItem) {
    if (item.dream?.state !== "unseen" || !item.dream.pair) return;
    const ready = unseen(ownerId).find(({ id }) => id === item.id);
    if (!ready) throw failure("That Dream comparison is still waiting for its results.", 409);
    if (ready.dream?.pair) throw failure("Choose a verdict for the whole Dream comparison.", 409);
  }
  const pairSide = (item: DreamItem) => ({
    jobId: item.jobId,
    values: itemValues(item),
    label: item.dream!.pair!.label,
  });
  /** Discarded results, most recently discarded first. */
  const discarded = (ownerId: string) =>
    pool(ownerId, "discarded").sort((a, b) =>
      String(b.dream?.decidedAt || "").localeCompare(String(a.dream?.decidedAt || "")),
    );
  /** Deletes the owner's discards; answers how many. */
  function deleteDiscards(ownerId: string) {
    const ids = pool(ownerId, "discarded").map((item) => String(item.id));
    if (ids.length) options.remove(ownerId, ids);
    return ids.length;
  }
  function shuffled<T>(items: T[]) {
    const list = [...items];
    for (let index = list.length - 1; index > 0; index--) {
      const other = random(index + 1);
      [list[index], list[other]] = [list[other], list[index]];
    }
    return list;
  }
  /**
   * Keeps or discards a result: a discard is disliked, kept and hidden, and keeping it again takes
   * the dislike back.
   */
  function decide(ownerId: string, itemId: string, state: "kept" | "discarded") {
    const item = find(ownerId, itemId);
    if (item.status !== "done") throw failure("That Dream result is not finished yet.", 409);
    requireSingleVerdict(ownerId, item);
    const rating =
      state === "discarded" ? "disliked" : item.rating === "disliked" ? undefined : item.rating;
    if (item.dream!.state === state && item.rating === rating) return item;
    if (item.dream!.state === "kept" && state === "discarded")
      throw failure("That result is in the gallery now; dislike it there instead.", 409);
    const teach = tasteFilter(ownerId)(item);
    const dream: DreamMark =
      item.dream!.state === state
        ? item.dream!
        : { ...item.dream!, state, decidedAt: stamp(), localVerdict: teach ? undefined : true };
    options.mark(ownerId, itemId, dream, rating);
    if (teach)
      options.taste.record(ownerId, [
        tasteSignal(state === "kept" ? "keep" : "discard", item.jobId, itemValues(item)),
      ]);
    const saved: DreamItem = { ...item, dream, rating };
    if (state === "kept") planContinuations(ownerId, [saved]);
    return saved;
  }

  return {
    read,
    tasteFilter,
    /** The settings an administrator forces, which accounts can't change. */
    locked: () => Object.keys(options.overrides?.() ?? {}) as (keyof DreamSettings)[],
    /** The most each account may choose for each amount. */
    limits,
    exploring,
    history(ownerId: string): DreamActivity[] {
      const labels = {
        "calibrate-like": "Liked in Library",
        "calibrate-pass": "Passed in Library",
        compare: "Compared",
        delete: "Deleted",
        discard: "Passed",
        dislike: "Disliked",
        iterate: "Iterated",
        keep: "Accepted",
        like: "Liked",
        "pair-both": "Chose Both",
        "pair-neither": "Chose Neither",
        preferred: "Chose",
        report: "Reported",
        undislike: "Restored",
        unlike: "Unliked",
      };
      const choice = (signal: TasteChoice): DreamActivity["item"] => {
        const item = signal.itemId && options.items(ownerId, [signal.itemId])[0];
        return {
          ...(item && item.dream?.state !== "discarded"
            ? { id: signal.itemId, number: item.number }
            : {}),
          title: signal.title || signal.prompt || resultDisplayTitle(item || {}),
          media: signal.media,
        };
      };
      return options.taste
        .read(ownerId)
        .signals.filter(
          (signal) =>
            signal.arm ||
            signal.question ||
            [
              "calibrate-like",
              "calibrate-pass",
              "discard",
              "keep",
              "pair-both",
              "pair-neither",
            ].includes(signal.kind),
        )
        .map((signal) => ({
          at: signal.at,
          action: labels[signal.kind],
          question: signal.question,
          answer: signal.answer,
          item: choice(signal),
          ...((signal.over || signal.also) && { other: choice((signal.over || signal.also)!) }),
        }))
        .sort((a, b) => b.at.localeCompare(a.at));
    },
    tick,
    write: writeJob,
    text,
    allowsUncensored,
    queuedProfileIssue,
    start() {
      timer ||= setInterval(() => void tracked("Dream", tick).catch(tickFailed), tickMs);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    get started() {
      return Boolean(timer);
    },
    /** Ticks now: a Dream job finished, freeing its worker, or the deck runs low (dream-routes.ts). */
    wake,
    idleWaitForJob: (job: OwnedJob) => idleWait(job.ownerId, kindOf(job.input)),
    idleWait,
    useLoadedProfile(ownerId: string) {
      const override = options.overrides?.().useLoadedProfile;
      if (override !== undefined) return override;
      const cached = loadedProfile.get(ownerId);
      if (cached !== undefined) return cached;
      const db = runtimeDatabase(options.dataDir);
      const row = db
        .prepare(
          "SELECT json_extract(value, '$.settings.useLoadedProfile') AS enabled FROM studio_documents WHERE name = ?",
        )
        .get(name(ownerId));
      const enabled = row?.enabled == null ? dreamDefaults.useLoadedProfile : Boolean(row.enabled);
      if (!db.isTransaction) loadedProfile.set(ownerId, enabled);
      return enabled;
    },
    access: (ownerId: string) => options.access(ownerId),
    status(
      ownerId: string,
      counts?: ReturnType<typeof daily>,
    ): { status: DreamStatus; reason?: string } {
      const record = read(ownerId);
      const blocked = blockedBySettings(ownerId, record);
      if (blocked) return blocked;
      const { due, imagesDone, exhausted } = kinds(record, counts ?? daily(ownerId, record));
      if (!due.length) return exhausted;
      const onlyVideo = !due.includes("image");
      if (onlyVideo ? busy() : pressed())
        return {
          status: "waiting",
          reason: capReason(
            onlyVideo ? videoWaitingForWork : "Dream is waiting for other work to finish.",
            imagesDone,
          ),
        };
      const last = states.get(ownerId);
      if (
        last &&
        ["unavailable", "waiting"].includes(last.status) &&
        (last.retryAt === undefined || now() < last.retryAt)
      )
        return {
          status: last.status,
          reason: capReason(last.reason, imagesDone && last.imagesDone),
        };
      return { status: "waiting" };
    },
    daily,
    ceilingError(job: OwnedJob) {
      const policy = limits();
      if (!policy.hardCeiling) return;
      const kind = kindOf(job.input);
      const time = Date.parse(job.createdAt);
      if (
        ceilingUsage(recentDailyJobs(job.ownerId, time), day(time))[countKey(kind)] >=
        policy[dailyKey(kind)]
      )
        return ceilingMessage;
    },
    today: (ownerId: string) => daily(ownerId).today,
    resetLimit(ownerId: string, kind: Kind) {
      runtimeTransaction(options.dataDir, () => {
        const record = read(ownerId);
        const time = now();
        const jobs = recentDailyJobs(ownerId, time);
        const { usage, admitted } = daily(ownerId, record, time, jobs);
        if (admitted && admitted[countKey(kind)] >= limits()[dailyKey(kind)])
          throw failure(ceilingMessage, 409);
        if (!dreamLimitReached(record.settings, usage, kind))
          throw failure("The daily limit has not been reached.", 409);
        const prior = jobs.filter((job) => dreamDay(job) === day(time) && kindOf(job) === kind);
        const createdAt = prior.at(-1)!.createdAt;
        write(ownerId, {
          ...record,
          limitReset: {
            ...record.limitReset,
            [kind]: {
              day: day(time),
              createdAt,
              ids: prior.filter((job) => job.createdAt === createdAt).map((job) => job.id),
            },
          },
        });
      });
      wake();
    },
    /**
     * Notes a view of the Dream page and answers when the visit before this one ended: views within
     * `visitGapMs` of the last are the same visit.
     */
    visit(ownerId: string) {
      const record = read(ownerId);
      const at = stamp();
      const last = record.visit;
      record.visit =
        last && now() - Date.parse(last.at) < visitGapMs
          ? { ...last, at }
          : { at, ...(last ? { since: last.at } : {}) };
      write(ownerId, record);
      return record.visit.since || null;
    },
    unseen,
    /** The account's keeps by profile, LoRA and caption tag, as Dream weighs them. */
    keepRates(ownerId: string): KeepRates {
      const rates: KeepRates = { profiles: {}, loras: {}, tags: {} };
      const families = { profile: rates.profiles, lora: rates.loras, tag: rates.tags };
      for (const [key, count] of judgement(ownerId).judged) {
        const at = key.indexOf(":");
        const name = key.slice(at + 1);
        const family = families[key.slice(0, at) as keyof typeof families];
        if (family && name && name !== "undefined") family[name] = count;
      }
      return rates;
    },
    unseenCount(ownerId: string) {
      return unseenCards(ownerId, read(ownerId));
    },
    /** An explicit Dream Super Like qualifies the result for automatic continuation. */
    superLike(ownerId: string, itemId: string) {
      return runtimeTransaction(options.dataDir, () => {
        const items = unseen(ownerId);
        const item = items.find((entry) => entry.id === itemId);
        if (!item) {
          const previous = find(ownerId, itemId);
          if (previous.dream?.superLiked && previous.rating === "liked") return previous;
          throw failure("That Dream result is unavailable.", 409);
        }
        const set = dreamSet(item);
        if (
          item.dream?.pair ||
          (set && items.some((other) => other !== item && dreamSet(other)?.id === set.id))
        )
          throw failure("Choose a verdict for the whole card.", 409);
        // As saved: an unfinished comparison's side shows without its pair, which it keeps.
        const teach = tasteFilter(ownerId)(item);
        const mark: DreamMark = {
          ...find(ownerId, itemId).dream!,
          state: "kept",
          decidedAt: stamp(),
          superLiked: true,
          localVerdict: teach ? undefined : true,
        };
        options.mark(ownerId, itemId, mark, item.rating);
        options.rate(ownerId, itemId, "liked", teach);
        const saved: DreamItem = { ...item, dream: mark, rating: "liked" };
        planContinuations(ownerId, [saved]);
        return saved;
      });
    },
    /** Pass over a result, a shown comparison image or a whole comparison. */
    pass(ownerId: string, ids: string[], reason: DreamPassReason, shownPairId?: string) {
      return runtimeTransaction(options.dataDir, () => {
        const available = unseen(ownerId);
        const first = available.find((item) => String(item.id) === ids[0]);
        if (!first) throw failure("That Dream result is unavailable.", 409);
        const set = dreamSet(first);
        if (set && available.some((item) => item !== first && dreamSet(item)?.id === set.id))
          throw failure("Choose a verdict for the set.", 409);
        const pairId = first.dream?.pair?.id;
        if (shownPairId && (shownPairId !== pairId || first.type !== "image"))
          throw failure("That Dream comparison has changed.", 409);
        const items =
          pairId && !shownPairId
            ? orderedSides(available.filter((item) => item.dream?.pair?.id === pairId))
            : [first];
        if (items.length !== ids.length || items.some((item) => !ids.includes(String(item.id))))
          throw failure("That Dream comparison has changed.", 409);
        const decidedAt = stamp();
        const rating = disliking(reason) ? "disliked" : undefined;
        const teach = items.every(tasteFilter(ownerId));
        for (const item of items) {
          const saved = find(ownerId, String(item.id)).dream!;
          options.mark(
            ownerId,
            String(item.id),
            {
              ...saved,
              state: "discarded",
              decidedAt,
              passReason: reason,
              ...(saved.pair && items.length === 1 && { singlePass: true as const }),
              localVerdict: teach ? undefined : true,
            },
            rating,
          );
        }
        if (rating && teach)
          options.taste.record(ownerId, [
            items.length > 1
              ? pairSignal(
                  first.dream!.pair!,
                  "neither",
                  pairSide(items[0]),
                  pairSide(items[1]),
                  items[2] && pairSide(items[2]),
                )
              : tasteSignal("discard", first.jobId, itemValues(first)),
          ]);
      });
    },
    /** Judge a set together, with explicit choices taking precedence over the set verdict. */
    answerSet(
      ownerId: string,
      setId: string,
      ids: string[],
      verdict: "keep" | "discard" | "like",
      likedId?: string,
      overrides: Record<string, "like" | "discard"> = {},
    ) {
      return runtimeTransaction(options.dataDir, () => {
        const items = unseen(ownerId)
          .filter((item) => dreamSet(item)?.id === setId)
          .sort((a, b) => dreamSet(a)!.index - dreamSet(b)!.index);
        if (items.length !== ids.length || items.some((item) => !ids.includes(String(item.id))))
          throw failure("That Dream set has changed.", 409);
        const rated =
          likedId === undefined ? items[0] : items.find((item) => String(item.id) === likedId);
        const marked = new Map(Object.entries(overrides));
        if (!rated || [...marked.keys()].some((id) => !ids.includes(id)))
          throw failure("That Dream result isn't in the set.", 409);
        const decidedAt = stamp();
        const contributes = tasteFilter(ownerId);
        const signals = [];
        for (const item of items) {
          const id = String(item.id);
          const override = marked.get(id);
          const choice = override ?? (verdict === "like" && item !== rated ? "keep" : verdict);
          const superLiked = verdict === "like" && item === rated && !override;
          const teach = contributes(item);
          options.mark(
            ownerId,
            id,
            {
              ...item.dream!,
              state: choice === "discard" ? "discarded" : "kept",
              decidedAt,
              localVerdict: teach ? undefined : true,
              ...(superLiked && { superLiked: true as const }),
            },
            choice === "discard" ? "disliked" : choice === "like" ? "liked" : undefined,
          );
          if (override && teach) signals.push(tasteSignal(override, item.jobId, itemValues(item)));
        }
        // One implicit signal per set, plus each image singled out by the user.
        const representative = marked.has(String(rated.id))
          ? items.find((item) => !marked.has(String(item.id)))
          : rated;
        if (representative && contributes(representative)) {
          const choice = verdict === "like" && representative !== rated ? "keep" : verdict;
          signals.push(tasteSignal(choice, representative.jobId, itemValues(representative)));
        }
        options.taste.record(ownerId, signals);
        if (items.some((item) => item.type === "video"))
          planContinuations(ownerId, options.items(ownerId, ids));
      });
    },
    /** Keeps the chosen sides and passes the rest, liking every kept side with `like`, or those in `liked`. */
    answer(
      ownerId: string,
      pairId: string,
      answer: PairVerdict,
      like = false,
      likedSides: DreamPairSide[] = [],
    ) {
      const sides = orderedSides(unseen(ownerId).filter((item) => item.dream?.pair?.id === pairId));
      if (!completeComparison(sides)) throw failure("That comparison is unavailable.", 404);
      const selected = dreamPairSides.slice(0, sides.length);
      const marked =
        answer === "both"
          ? selected
          : answer === "neither"
            ? []
            : dreamPairSides.filter((side) => answer.includes(side));
      if ([...marked, ...likedSides].some((side) => !selected.includes(side)))
        throw failure("That side is unavailable.", 400);
      if (likedSides.some((side) => !marked.includes(side)))
        throw failure("Keep the sides you like.", 400);
      const kept = selected.map((side) => marked.includes(side));
      return runtimeTransaction(options.dataDir, () => {
        const record = read(ownerId);
        const teach = sides.every(tasteFilter(ownerId));
        const ids = sides.map((item) => String(item.id));
        const previous = rate(record, ids, kept);
        const decidedAt = stamp();
        const items = sides.map((item, index): DreamItem => {
          const keep = kept[index];
          const liked = keep && (like || likedSides.includes(selected[index]));
          const rating = keep && item.rating !== "disliked" ? item.rating : undefined;
          const dream: DreamMark = {
            ...item.dream!,
            state: keep ? "kept" : "discarded",
            decidedAt,
            localVerdict: teach ? undefined : true,
            ...(liked && { superLiked: true as const }),
            comparison: {
              delta: record.ratings![ids[index]] - previous[index],
              previousRating:
                item.rating === "liked" || item.rating === "disliked" ? item.rating : null,
              ...(liked && { liked: true }),
            },
          };
          const settled = keep ? rating : "disliked";
          options.mark(ownerId, ids[index], dream, settled);
          if (liked) options.rate(ownerId, ids[index], "liked", teach);
          return { ...item, dream, rating: liked ? "liked" : settled };
        });
        if (teach)
          options.taste.record(
            ownerId,
            [
              pairSignal(
                sides[0].dream!.pair!,
                answer === "neither" ? answer : marked,
                pairSide(sides[0]),
                pairSide(sides[1]),
                sides[2] && pairSide(sides[2]),
              ),
            ],
            true,
          );
        write(ownerId, record);
        planContinuations(ownerId, items);
        return items;
      });
    },
    /** Keeps a result and steers the next few ideas toward it. */
    more(ownerId: string, itemId: string) {
      return runtimeTransaction(options.dataDir, () => {
        const item = decide(ownerId, itemId, "kept");
        const record = read(ownerId);
        record.steer = {
          itemId,
          // A result without a prompt follows what it shows.
          prompt: clean(
            item.prompt || item.dream?.prompt || item.caption?.text,
            maxPromptCharacters,
          ),
          ...(item.settings?.profileId ? { profileId: String(item.settings.profileId) } : {}),
          remaining: steerCount,
        };
        write(ownerId, record);
        return item;
      });
    },
    discarded,
    /** Each project's stats with its share of turns, read now. */
    projectStats(ownerId: string) {
      const stats = projectStats(ownerId, true);
      const shares = turnShares(options.projects(ownerId), stats);
      return Object.fromEntries(
        options.projects(ownerId).map((project) => [
          project.id,
          {
            ...(stats.get(project.id) || {
              kept: 0,
              liked: 0,
              missed: 0,
              discarded: 0,
              review: null,
              results: [],
            }),
            share: shares.get(project.id) || 0,
          },
        ]),
      );
    },
    /** A project's newest finished results, with its discards where asked. */
    projectResults: (ownerId: string, projectId: string, limit: number, discarded = false) =>
      options.gallery(ownerId, {
        dreamProject: projectId,
        dreamState: discarded ? poolStates : ["unseen", "kept"],
        status: "done",
        limit,
      }),
    /** Stops a removed project's open work and leaves its results in the deck or gallery without it. */
    async detachProject(ownerId: string, projectId: string) {
      await Promise.all(
        store
          .openDreamJobs(ownerId)
          .filter((job) => job.projectId === projectId)
          .map((job) => options.cancel(ownerId, job.id).catch(() => undefined)),
      );
      const contributes = tasteFilter(ownerId, projectId);
      for (const item of options.gallery(ownerId, { dreamProject: projectId })) {
        const { projectId: _projectId, ...mark } = item.dream!;
        options.mark(
          ownerId,
          String(item.id),
          { ...mark, ...(!contributes(item) && { localTaste: true as const }) },
          item.rating,
        );
      }
    },
    /** The newest images the account liked or kept, with their prompts. */
    liked: (ownerId: string, limit: number) =>
      generations(ownerId, { liked: true, type: "image", status: "done" })
        .filter((item) => clean(item.prompt, 1))
        .slice(0, limit),
    /**
     * Liked images with prompts, `limit` drawn across their ages and spread by use (like-spread.ts),
     * so each batch of project ideas reads a different part of what the account likes.
     */
    async likedSpread(ownerId: string, limit: number) {
      const pool = await agePools(now(), (range) =>
        readyGenerations(ownerId, {
          liked: true,
          type: "image",
          status: "done",
          ...range,
          sample: limit,
        }),
      );
      const drawn = likeUses
        .order(
          ownerId,
          "project",
          pool.filter((item) => clean(item.prompt, 1)),
          random,
        )
        .slice(0, limit);
      likeUses.used(
        ownerId,
        "project",
        drawn.map((item) => item.id),
      );
      return drawn;
    },
    /** A proposed project's samples. */
    drafts: (ownerId: string, proposalId: string) =>
      draftItems(ownerId).filter((item) => item.dream?.draft === proposalId),
    /** An accepted project's finished samples join its results in the deck; unfinished ones are dropped (dropDrafts). */
    promote(ownerId: string, proposalId: string, projectId: string) {
      for (const item of draftItems(ownerId))
        if (item.dream?.draft === proposalId && item.status === "done") {
          const { draft: _draft, ...mark } = item.dream;
          options.mark(
            ownerId,
            String(item.id),
            { ...mark, state: "unseen", projectId },
            undefined,
          );
        }
    },
    /** Deletes the samples, and cancels waiting ones, of proposals no longer in `keep`. */
    async dropDrafts(ownerId: string, keep: Set<string>) {
      const gone = (id?: string) => Boolean(id) && !keep.has(id!);
      const ids = draftItems(ownerId)
        .filter((item) => gone(item.dream?.draft))
        .map((item) => String(item.id));
      await Promise.all(
        store
          .openDreamJobs(ownerId)
          .filter((job) => gone(job.draft ?? undefined))
          .map((job) => options.cancel(ownerId, job.id).catch(() => undefined)),
      );
      if (ids.length) options.remove(ownerId, ids);
    },
    /** Delete All in Discards. */
    deleteDiscards: (ownerId: string) => deleteDiscards(ownerId),
    async save(ownerId: string, patch: Partial<DreamSettings>) {
      const overrides = options.overrides?.() ?? {};
      const forced = (Object.keys(patch) as (keyof DreamSettings)[]).find(
        (key) => key in overrides && patch[key] !== overrides[key],
      );
      if (forced)
        throw failure(
          `An administrator set ${forced} for every account in Settings › Administration › Dream Policy.`,
          409,
        );
      const record = read(ownerId);
      // Turning Dream on resumes it too.
      const saved = { ...(patch.enabled && { paused: false }), ...patch };
      record.settings = { ...record.settings, ...saved };
      if (saved.videoTotalSeconds === 0) delete record.continuations;
      if (dreamMixKeys.some((key) => key in patch)) {
        if (dreamMixTotal(record.settings) > dreamMixBudget)
          throw failure(`Dream Mix cannot exceed ${dreamMixBudget}% in total.`, 400);
        for (const key of dreamMixKeys) saved[key] = record.settings[key];
      }
      write(ownerId, record, saved);
      if (!record.settings.enabled || record.settings.paused) {
        states.delete(ownerId);
        await stopWaiting(ownerId);
      }
      wake();
      return record.settings;
    },
    /**
     * The Deck's Undo: Dream results go back to unseen and unrated, and the taste profile forgets
     * what the judgement taught. Any gallery rating given with the judgement is restored in the
     * same write.
     */
    undo(
      ownerId: string,
      ids: string[],
      { rating, setId }: { rating?: Rating; setId?: string } = {},
    ) {
      const items = options.items(ownerId, ids);
      if (items.length !== ids.length) throw failure("That result is unavailable.", 404);
      if (setId && items.some((item) => dreamSet(item)?.id !== setId || !item.dream))
        throw failure("That Dream set has changed.", 409);
      const singlePass = ids.length === 1 && items[0].dream?.singlePass;
      if (
        !setId &&
        !singlePass &&
        (ids.length === 3 ||
          items.some(({ dream }) => {
            if (dream?.pair?.size !== 3) return false;
            return (
              dream.comparison ||
              (dream.passReason && (ids.length > 1 || passedTogether(ownerId, dream)))
            );
          }))
      ) {
        const pairId = items[0]?.dream?.pair?.id;
        if (
          ids.length !== 3 ||
          !pairId ||
          !items.every(
            (item) =>
              item.dream?.pair?.id === pairId &&
              !item.dream.singlePass &&
              (item.dream.comparison || item.dream.passReason),
          ) ||
          !completeComparison(orderedSides(items))
        )
          throw failure("Undo all three sides of the comparison together.", 409);
      }
      if (rating !== undefined && items[0].status !== "done")
        throw failure("That result is no longer finished.", 409);
      runtimeTransaction(options.dataDir, () => {
        const record = read(ownerId);
        if (record.steer?.itemId && ids.includes(record.steer.itemId)) delete record.steer;
        if (record.continuations)
          record.continuations = record.continuations.filter((id) => !ids.includes(id));
        const taught = items.filter((item) => !item.dream?.localVerdict);
        const jobIds = taught.flatMap((item) => (item.jobId ? [String(item.jobId)] : []));
        const starts = taught.flatMap((item) => item.dream?.decidedAt || []);
        if (rating !== undefined)
          options.rate(ownerId, ids[0], rating, !items[0].dream?.localVerdict);
        for (const item of items)
          if (item.dream && item.dream.state !== "unseen") {
            const {
              decidedAt: _,
              comparison,
              passReason: _passReason,
              singlePass: _singlePass,
              superLiked: _superLiked,
              localVerdict: _localVerdict,
              ...mark
            } = item.dream;
            const id = String(item.id);
            if (comparison && record.ratings) {
              const restored = (record.ratings[id] ?? elo.start) - comparison.delta;
              if (restored === elo.start) delete record.ratings[id];
              else record.ratings[id] = restored;
            }
            if (comparison?.liked && item.rating === "liked")
              options.rate(ownerId, id, comparison.previousRating, !item.dream.localVerdict);
            options.mark(
              ownerId,
              id,
              { ...mark, state: "unseen" },
              comparison?.previousRating ?? undefined,
            );
          }
        if (starts.length) options.taste.takeBack(ownerId, jobIds, starts.sort()[0]);
        write(ownerId, record);
      });
    },
    keep: (ownerId: string, itemId: string) =>
      runtimeTransaction(options.dataDir, () => decide(ownerId, itemId, "kept")),
    discard: (ownerId: string, itemId: string) =>
      runtimeTransaction(options.dataDir, () => decide(ownerId, itemId, "discarded")),
    /**
     * Hears ratings given wherever they happen (the gallery teaches the taste profile): a liked
     * unseen result is kept, a disliked unseen one discarded, and a discard no longer disliked
     * (Restore) is kept, so it shows in the gallery.
     */
    rated(ownerId: string, items: DreamItem[]) {
      const contributes = tasteFilter(ownerId);
      for (const item of items) {
        if (!item.dream) continue;
        const { state, superLiked, ...mark } = item.dream;
        const next =
          item.rating === "disliked"
            ? state === "unseen" && "discarded"
            : (state === "unseen" && item.rating === "liked") || state === "discarded"
              ? "kept"
              : null;
        const remainsStrong = item.rating === "liked" && superLiked;
        const local = !contributes(item);
        if (next || (superLiked && !remainsStrong) || (local && !mark.localVerdict))
          options.mark(
            ownerId,
            String(item.id),
            {
              ...mark,
              ...(remainsStrong && { superLiked: true as const }),
              state: next || state,
              ...(next && { decidedAt: stamp(), localVerdict: undefined }),
              ...(local && { localVerdict: true as const }),
            },
            item.rating,
          );
      }
      planContinuations(
        ownerId,
        items.filter((item) => item.rating === "liked"),
      );
    },
    /** Keeps an image and queues `count` new seeds of it as the person's own job. */
    async variations(
      ownerId: string,
      account: GenerationAccount | undefined,
      itemId: string,
      count: number,
    ) {
      const item = find(ownerId, itemId);
      if (item.type !== "image") throw failure("Variations are for images.", 400);
      if (item.status !== "done") throw failure("That Dream result is not finished yet.", 409);
      requireSingleVerdict(ownerId, item);
      const job = item.jobId ? store.job(ownerId, item.jobId) : undefined;
      if (!job) throw failure("That Dream result can no longer be varied.", 409);
      const {
        clientJobId: _clientJobId,
        seed: _seed,
        seedRandom: _seedRandom,
        ...input
      } = job.input;
      const result = await options.admit({ ...input, count }, account);
      return { item: result.status < 400 ? decide(ownerId, itemId, "kept") : item, result };
    },
  };
}
export type Dream = ReturnType<typeof createDream>;
