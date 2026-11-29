import { createHash, randomInt, randomUUID } from "node:crypto";

import {
  type CardKind,
  type Character,
  type ResultContext,
  cardKinds,
  composePrompt,
  identitySlot,
  keepsIdentity,
  maxCardDescription,
  maxCardName,
  suggestedCards,
} from "../../shared/characters.ts";
import {
  type ChatNote,
  type DreamCounts,
  type DreamInputs,
  type DreamLikedPrompt,
  type DreamLimits,
  type DreamPassReason,
  type DreamResultSet,
  type DreamSettings,
  type KeepCount,
  type KeepRates,
  type PairAnswer,
  defaultDreamLimits,
  dreamCardCounts,
  dreamDefaults,
  dreamLimitReached,
  dreamMixBudget,
  dreamMixKeys,
  dreamMixTotal,
  dreamSeriesLength,
  dreamSet,
  withinDreamLimits,
} from "../../shared/dream.ts";
import { activeLora, isCloudProfile, maxLoras } from "../../shared/profiles.ts";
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
import { maxMenuBrief } from "../../shared/suggestions.ts";
import type { DreamActivity } from "../../shared/taste.ts";
import { replyTitle, titleRule } from "../../shared/titles.ts";
import { dreamVideoSlot, frameSize, uncensoredDreamProfile } from "../animate-profile.js";
import { logger } from "../crash-log.js";
import { tracked } from "../event-loop.js";
import { profileAspectSize } from "../generation-defaults.js";
import { tierOf } from "../mcp/tiers.js";
import {
  readRuntimeDocument,
  runtimeTransaction,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";
import { animateTheme } from "../prompt-animate.js";
import { radianceImageFits } from "../providers/radiance.ts";
import { validateReferenceSlots } from "../validation.js";
import { resolveImageMode, runProfile } from "../workflow-modes.js";
import { promptInstruction } from "./../prompt-instructions.js";
import type { DomainResponse, GenerationAccount, GenerationScope } from "./admission.ts";
import { captionCharacters } from "./captions.ts";
import {
  boilerplate,
  clean,
  cooledMotifs,
  direction,
  diversity,
  explicitExclusions,
  forbiddenMotifs,
  freshConceptProblem,
  ideaMotifs,
  mentionsMotif,
  motifWindow,
  namedMotif,
  normalised,
  phraseWords,
  promptBody,
  recentOpenings,
  recentPromptCharacters,
  repeatedMotif,
  similarPrompt,
  subjectOf,
} from "./dream-concepts.ts";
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
import {
  americanEnglish,
  australianEnglish,
  contentRule,
  keepDescriptions,
  precedence,
  standalonePrompt,
  writerGuide,
} from "./writing-standard.ts";

export type { DreamSettings } from "../../shared/dream.ts";
/** What a Dream job carries from admission to its gallery items. */
export interface DreamOrigin {
  prompt: string;
  why: string;
  brief?: string;
  at: string;
  uncensored?: true;
  /** Named card details quoted from the written prompt. */
  cardContext?: ResultContext;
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
/**
 * One variant of a Dream comparison: results with the same seed, varying one setting.
 */
interface DreamPair {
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
type PairAxis = "profile" | "lora" | "strength" | "steps" | "cfg" | "wording";
export type { PairAnswer } from "../../shared/dream.ts";
type DreamState = "unseen" | "kept" | "discarded" | "draft";
/** Every Dream result's state: the whole pool. */
const poolStates: DreamState[] = ["unseen", "kept", "discarded"];
type DreamVideoSource = { item: DreamItem; extend: boolean; project?: Project };
/**
 * A gallery read narrowed in SQL (gallery/store.js): Dream states, arms (by prefix) and comparison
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
  rating?: string;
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
  backendOptions?: { id: string; profile?: DreamProfile; ready?: boolean }[];
  aspectPresets?: { sizes?: Record<string, { w: number; h: number }> }[];
}
/** The account's LoRA library: liked or disliked per LoRA. */
export interface DreamLoraLibrary {
  ratings: Record<string, "liked" | "disliked">;
}
interface DreamLora {
  name: string;
  strength: number;
  enabled: true;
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
/** The assistant gateway (assistant.js): its models and a chat that returns the reply and its reasoning apart. */
interface DreamWriter {
  model(call: string, explicit: boolean, writer: TextWriter): Promise<string>;
  chat(request: {
    model: string;
    /** The call type, which sets its `reasoning_effort` (assistant.js `reasoningEfforts`). */
    call: string;
    messages: { role: "system" | "user"; content: string }[];
    temperature?: number;
    maxTokens?: number;
    timeout?: number;
    signal?: AbortSignal;
    onThinking?(piece: string): void;
    onDelta?(piece: string): void;
  }): Promise<{ text: string; thinking?: string }>;
}
/** What a Dream job asks its writing stage for (`input.writing`). */
interface DreamWriting {
  kind: "dream";
  uncensored?: boolean;
  loras?: string[];
  /** A comparison's other wording: the same idea as this prompt, worded differently. */
  reword?: string;
  /** More Like This: the prompt of the result the person asked for more like. */
  like?: string;
  /** An import's or Inspiration image's prompt to adapt. */
  inspiration?: string;
  /** What the idea explores, which leads its why line ("Trying Qwen for the first time"). */
  note?: string;
  /** A fresh concept, including ideas also trying a profile or LoRA. */
  explore?: true;
  /** A liked caption tag for an exploited idea to feature. */
  feature?: string;
  /** The project whose brief the idea follows. */
  project?: string;
  /** The project cards selected when the job was queued. */
  pins?: ProjectContent["cards"];
  /** A proposed project (domain/inbox.ts), by the proposal's id, whose brief a sample follows. */
  draft?: string;
  /** A prompt to continue, changing only `vary` (a `continueAxes` key) or a series' place and time. */
  seed?: string;
  vary?: string;
  /** A series' next result, following `seed`: its set, place and time of night or day (DreamSeries). */
  series?: {
    id: string;
    place: string;
    night: string;
    index: number;
    length: number;
  };
}
const text = (value: unknown, limit = maxPromptCharacters) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";
/** A Dream job's writing request as admission keeps it (prompt-stage.js): only its own fields. */
export function dreamRequest(value: Record<string, unknown>): DreamWriting {
  const series = value.series as Record<string, unknown> | undefined;
  const rawPins = value.pins as Record<string, unknown> | undefined;
  const pins = Object.fromEntries(
    Object.keys(cardKinds).flatMap((kind) => {
      const id = text(rawPins?.[kind], 100);
      return id ? [[kind, id]] : [];
    }),
  );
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
    ...(Object.keys(pins).length ? { pins } : {}),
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
export type DreamStatus = "off" | "paused" | "waiting" | "generating" | "capped" | "unavailable";
type DreamAttempt = { status: DreamStatus; reason?: string; imagesDone?: boolean };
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
 * its share goes next (`deckOrder`), falling back to the next where it can't; a kind with no share
 * comes only as a fallback.
 */
const deckWindow = 50;
type DeckKind = "new" | "comparison" | "existing";
/** The deck's kinds, furthest below their share first, given its latest cards. */
export function deckOrder(
  counts: Record<DeckKind, number>,
  { mixNew, mixComparisons, mixExisting }: DreamSettings = dreamDefaults,
): DeckKind[] {
  const mix = { new: mixNew, comparison: mixComparisons, existing: mixExisting };
  const sum = mix.new + mix.comparison + mix.existing || 1;
  const total = counts.new + counts.comparison + counts.existing;
  const deficit = (kind: DeckKind) => mix[kind] / sum - (total ? counts[kind] / total : 0);
  return (["new", "comparison", "existing"] as const)
    .slice()
    .sort(
      (a, b) =>
        Number(mix[b] > 0) - Number(mix[a] > 0) || deficit(b) - deficit(a) || mix[b] - mix[a],
    );
}

/**
 * The video profiles that would remaster a clip made at its size on a model of `sourceLabel`'s tier:
 * none weaker or framing it smaller, each framing it at `remasterScale` times its pixels or of a
 * stronger tier.
 */
export function remasterTargets(
  { width, height }: { width: number; height: number },
  sourceLabel: string,
  profiles: DreamProfile[],
) {
  if (!(width > 0 && height > 0)) return [];
  const source = tierRanks[tierOf({ label: sourceLabel })];
  return profiles.filter((profile) => {
    const rank = tierRanks[tierOf(profile)];
    const frame = frameSize(profile, width, height);
    const scale = frame ? (frame.width * frame.height) / (width * height) : 0;
    return rank >= source && scale >= 1 && (rank > source || scale >= remasterScale);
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
const seriesShare = 2;
/** Percent of videos that extend one of the account's videos rather than animate a still. */
const extendShare = 35;
/** Percent of videos that remaster a kept or liked clip, drawn only while one qualifies (`remaster`). */
const remasterShare = 10;
/** A remaster's frame has at least this many times its source's pixels, unless its model is a stronger tier. */
const remasterScale = 1.25;
const tierRanks: Record<string, number> = { turbo: 0, fast: 1, standard: 2, quality: 3 };
/** Percent of animated stills drawn from the account's likes first, the rest from Dream's keeps. */
const likedStillShare = 70;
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
/**
 * What a continued idea changes of its seed, the axes taking turns, as a chat varies one thing at
 * a time.
 */
const continueAxes: Record<string, string> = {
  scene: "the scene: where it is set and what surrounds the subject",
  outfit: "the outfit: what the people wear",
  pose: "the pose: how the subject stands, sits or moves",
  lens: "the lens: the camera's focal length, angle, distance and framing",
};
/** Where a series is set, where the account has no scene card to set it in. */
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
 * The writer sees this many recent subjects, and this many recent prompts, without their shared
 * style clause, cut to this length; and the openings of this many, with it.
 */
const writerSubjects = 30;
const writerPrompts = { count: 10, characters: 500, openings: 12 };
/**
 * Each new idea sees a few of the taste profile's likes and one of its styles, drawn afresh, so
 * no idea works through the whole profile as a checklist; and a few of the account's own liked
 * prompts from outside Dream, cut to this length. A fresh concept (`explore`) sees fewer of both,
 * so familiar motifs don't lead it.
 */
const tasteDraw = {
  likes: [2, 3],
  exploreLikes: [1, 2],
  styles: 1,
  prompts: [4, 6],
  explorePrompts: [0, 2],
  characters: 600,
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
/** Percent of an account's ideas written uncensored, where Uncensored is on and allowed. */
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
const uncensoredTheme = () => promptInstruction("dream-extended");
/** Image and video models overdo expressions; Dream asks for natural ones unless taste says otherwise. */
const naturalFaces = () => promptInstruction("dream-expressions");
/** Added to a recommended negative prompt, where the profile uses one. */
const faceNegative = () => promptInstruction("dream-negative");
/** Camera techniques, actions and tones Dream's clips rotate through, so consecutive ones differ. */
const motionTechniques = [
  "a tracking shot that moves alongside the subject",
  "a handheld follow that stays close to the action",
  "a low-angle hold that lets the action rise into frame",
  "a rack focus from the foreground to the subject as the action starts",
  "an arc around the subject as they move",
  "a quick pan to whatever they react to",
  "a locked-off frame that the action crosses",
  "a pull-back that reveals more of the place as the action lands",
];
const motionActions = [
  "a full-body move: they stand, walk, turn or change position",
  "handling a prop that is in the frame",
  "an exchange with someone in the frame, or someone stepping in from out of frame",
  "a playful or surprising moment that ends in a laugh or a reaction",
  "a reveal: they show, open or uncover something in the scene",
  "the weather, light or something in the place changes and they respond",
];
const motionTones = ["playful", "tender", "confident", "tense", "wistful"];
/** The `turn`th clip's camera technique, action and tone; consecutive turns differ in each. */
export function motionBeat(turn: number) {
  const at = <T>(items: T[]) => items[turn % items.length];
  return `${at(motionActions)}, filmed as ${at(motionTechniques)}, with a ${at(motionTones)} tone.`;
}
/** Dream's recent clip prompts shown to the writer, so a new clip doesn't repeat them. */
const recentMotionPrompts = 5;
/**
 * Animate's Custom instruction for Dream's clips (prompt-animate.js): one shot that tells a small
 * story in its `turn`'s beat, knowing what the still was made for and the clips Dream made lately.
 */
const motionInstruction = (uncensored: boolean, turn: number, context: string) =>
  promptInstruction("dream-motion", {
    beat: motionBeat(turn),
    expressions: naturalFaces(),
    extendedThemes: uncensored ? promptInstruction("extended-themes-motion") : "",
    context,
  });

const kindOf = (value: { kind?: unknown; type?: unknown }): Kind =>
  value.kind === "video" || value.type === "video" ? "video" : "image";
/** Keep evidence only where the finished prompt names and describes the subject. */
function quotedCards(value: unknown, prompt: string) {
  if (!value || typeof value !== "object") return;
  const source = ` ${phraseWords(prompt)} `;
  const context: ResultContext = {};
  for (const { name: kind } of Object.values(cardKinds)) {
    const offered = (value as Record<string, unknown>)[kind];
    if (!offered || typeof offered !== "object") continue;
    const card = offered as Record<string, unknown>;
    const name = clean(card.name, maxCardName + 1);
    const description = clean(card.description, maxCardDescription + 1);
    const label = phraseWords(name);
    const detail = phraseWords(description);
    if (
      label &&
      detail.split(" ").length >= 3 &&
      label !== detail &&
      name.length <= maxCardName &&
      description.length <= maxCardDescription &&
      source.includes(` ${label} `) &&
      source.includes(` ${detail} `)
    )
      context[kind] = { name, description };
  }
  return Object.keys(context).length ? context : undefined;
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

const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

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
   * default by the side it runs on (work-defaults.js `defaultSides`).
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
  canResumeAutomatically?(resource: string): boolean;
  /** Whether cloud work holds back near its usage limit, so Dream's Cloud runs locally. */
  cloudHeld?(): Promise<boolean>;
  /** How many Dream jobs an account may have at once: one per media worker, so every idle GPU dreams. */
  slots(): number;
  writer: DreamWriter | null;
  /** The owner's text writer (account-policy.js `promptWriter`), Dream's writing included. */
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
  mark(ownerId: string, itemId: string, dream: DreamMark, rating: string | undefined): void;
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
  loraSlider(name: string): boolean;
  visibleSliders(
    ownerId: string,
    profile: DreamProfile,
    caption: string,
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
      unavailable: ReadonlySet<string>;
      choose?: (profiles: DreamProfile[]) => DreamProfile | undefined;
    },
  ): Promise<{
    profile: DreamProfile;
    size?: { width: number; height: number };
    length: { frames?: number; duration?: number };
  }>;
  /** The account's character, outfit and scene cards, or null where it may not use Characters. */
  cards(ownerId: string): Record<CardKind, Character[]> | null;
  /**
   * The Inbox (domain/inbox.ts): it proposes while Studio is idle (answering whether it asked the
   * text model), and lists the new projects it proposes, which Dream samples.
   */
  inbox?: {
    propose(ownerId: string, account?: GenerationAccount): Promise<boolean>;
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
  };
  const stamp = () => new Date(now()).toISOString();
  // The server's local day.
  const day = (time: number) => new Date(time).toDateString();

  const busy = () => store.hasOpenOwnWork();
  /**
   * Someone's own work waits to start: Dream queues nothing. Images may take a
   * free worker while other work runs; a video holds its GPU for minutes, so it waits for idle.
   */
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
  function failingProfiles(ownerId: string, streak = failStreak) {
    const outcomes = new Map<string, string[]>();
    for (const job of store.dreamJobsSince(ownerId, new Date(now() - failWindowMs).toISOString())) {
      if (!["completed", "failed"].includes(job.status)) continue;
      // An idea the text model never finished says nothing about the profile.
      if (job.status === "failed" && job.awaitsWriting) continue;
      const id = job.profileId || "";
      if (!outcomes.has(id)) outcomes.set(id, []);
      const recent = outcomes.get(id)!;
      recent.push(job.status);
      if (recent.length > streak) recent.shift();
    }
    return new Set(
      [...outcomes]
        .filter(
          ([, statuses]) =>
            statuses.length === streak && statuses.every((status) => status === "failed"),
        )
        .map(([id]) => id),
    );
  }
  /** The kinds still due today and whether images reached their cap. */
  function kinds(settings: DreamSettings, counts: ReturnType<typeof daily>) {
    const image = settings.images && remaining("image", settings, counts) > 0;
    const video = settings.videos && remaining("video", settings, counts) > 0;
    const due: Kind[] = [];
    const videoFirst =
      counts.usage.images >= imagesBeforeVideoTurn &&
      counts.usage.videos * settings.dailyImages < counts.usage.images * settings.dailyVideos;
    if (video && videoFirst) due.push("video");
    if (image) due.push("image");
    if (video && !videoFirst) due.push("video");
    return { due, imagesDone: settings.dailyImages > 0 && settings.images && !image };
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
    const label = profile.label || profile.id;
    return {
      profile,
      note: runs.has(profile.id) ? `Exploring ${label}` : `Trying ${label} for the first time`,
    };
  }
  /**
   * What a Dream video starts from, each used once: for a share of videos one of the account's
   * videos to extend, its liked videos spread by use and age (like-spread.ts) before its kept Dream
   * videos, the best reviewed first, never an extension Dream made; otherwise a still to animate,
   * from its liked images (spread the same way) for `likedStillShare` of videos and from Dream's kept images (best reviewed first) for the rest,
   * each falling back to the other. Liked project stills take the next animation turns.
   */
  async function videoSources(ownerId: string, record: DreamRecord) {
    const animated = new Set(record.animated);
    const extended = new Set(record.extended);
    const done = (item: DreamItem, type: string) => item.type === type && item.status === "done";
    const score = (item: DreamItem) => item.review?.score ?? 0;
    const best = (a: DreamItem, b: DreamItem) => score(b) - score(a);
    const liked = await readyGenerations(ownerId, { liked: true, status: "done" });
    const videos = record.settings.videoTotalSeconds
      ? []
      : liked.filter(
          (item) =>
            done(item, "video") && item.dream?.arm !== "extend" && !extended.has(String(item.id)),
        );
    const [video] = [
      ...likeUses.order(
        ownerId,
        "extend",
        videos.filter((item) => item.rating === "liked"),
        random,
      ),
      ...videos.filter((item) => item.rating !== "liked").sort(best),
    ];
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
    const otherStills = stills.filter((item) => !projectIds.has(item.dream?.projectId ?? ""));
    const starred = likeUses.order(
      ownerId,
      "animate",
      otherStills.filter((item) => item.rating === "liked"),
      random,
    );
    const kept = otherStills.filter((item) => !item.rating && !item.review?.miss).sort(best);
    const order = chance(likedStillShare) ? [...starred, ...kept] : [...kept, ...starred];
    const sources = order.map((item) => ({ item, extend: false }));
    const remaining =
      video && chance(extendShare) ? [{ item: video, extend: true }, ...sources] : sources;
    return [
      ...likeUses.order(ownerId, "animate", projectStills, random).map((item) => ({
        item,
        extend: false,
        project: active.get(item.dream!.projectId!),
      })),
      ...remaining,
    ];
  }
  /**
   * The series to continue, or for a share of images a new one following a drawn liked or kept
   * image (`seedPick`) through a night or a day (`seriesOutings`): from a drawn time on, through places from the account's
   * scene cards and drawn ones. Null otherwise; a series whose image is no longer liked or kept,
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
    const seed = await seedPick(ownerId, record, profiles);
    if (!seed || !chance(seriesShare)) return null;
    const outing = pick(seriesOutings);
    const scenes = suggestedCards(options.cards(ownerId)?.scenes || []).filter(
      (scene) => scene.description,
    );
    const placeOf = (scene: Character): [string, string] => [
      scene.name,
      `${scene.name}: ${scene.description}`,
    ];
    const favourites = scenes.filter((scene) => scene.rating === "liked").map(placeOf);
    const places = [
      ...scenes.filter((scene) => scene.rating !== "liked").map(placeOf),
      ...outing.places,
    ];
    const first = random(outing.times.length - dreamSeriesLength + 1);
    const stops = outing.times.slice(first, first + dreamSeriesLength).map(([timeTitle, night]) => {
      const pool = favourites.length ? favourites : places;
      const [placeTitle, place] = pool.splice(random(pool.length), 1)[0];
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
  function projectCards(ownerId: string, pins: ProjectContent["cards"]) {
    if (!pins) return { character: undefined, outfit: undefined, scene: undefined };
    const owned = options.cards(ownerId);
    const character = owned?.characters.find((card) => card.id === pins.characters);
    const outfit = owned?.outfits.find((card) => card.id === pins.outfits);
    const scene = owned?.scenes.find((card) => card.id === pins.scenes);
    if (
      (pins.characters && !character?.referenceIds.length) ||
      (pins.outfits && !outfit) ||
      (pins.scenes && !scene)
    )
      return null;
    return { character, outfit, scene };
  }
  /**
   * Up to two notes the account's chats gave (MCP) as soft hints for an idea: a project's own, or
   * else standing notes and those that came with a liked result or a pinned card.
   */
  /** Up to two chat notes that fit the idea, shortened. */
  function chatNotes(
    ownerId: string,
    projectId: string | undefined,
    project: ProjectContent | undefined,
    pinned: NonNullable<ReturnType<typeof projectCards>>,
  ) {
    const notes = options.notes?.(ownerId) ?? [];
    if (!notes.length || (project && !projectId)) return [];
    const pins = Object.values(pinned).map((card) => card?.id);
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
            (note.card && pins.includes(note.card)) ||
            note.results?.some((id) => liked.has(id))),
    );
    return shuffled(relevant)
      .slice(0, 2)
      .map((note) => clean(note.text, 400));
  }
  const characterSlot = (profile: DreamProfile) =>
    keepsIdentity(profile)
      ? identitySlot(profile) ||
        profile.mediaInputs?.find((slot) => !slot.role || slot.role === "reference")?.id
      : undefined;
  /**
   * The sizes a profile can draw within the project's aspects and resolutions: each allowed
   * aspect's size (the profile's own without any) with each allowed resolution it reaches.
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
                  ...(size ?? profile.defaults),
                }).includes(resolution),
            )
            .map((resolution) => ({ size, resolution }))
        : [{ size }],
    );
  }
  function projectProfiles(ownerId: string, project: ProjectContent, profiles: DreamProfile[]) {
    const cards = projectCards(ownerId, project.cards);
    if (!cards) return [];
    const allowed = project.constraints.profiles;
    return profiles.filter(
      (profile) =>
        kindOf(profile) === "image" &&
        (!allowed.length || allowed.includes(profile.id)) &&
        (!cards.character || characterSlot(profile)) &&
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
  /** The settings of a seed's input a continued idea or a comparison keeps. */
  const settingsOf = (input: GenerationInput): GenerationInput =>
    Object.fromEntries(
      ["steps", "cfg", "width", "height", "sampler", "scheduler", "negative"]
        .filter((key) => input[key] !== undefined && input[key] !== "")
        .map((key) => [key, input[key]]),
    );
  const requestedLoras = (input: GenerationInput): DreamLora[] =>
    (Array.isArray(input.loras) ? input.loras : [])
      .filter((lora) => lora?.name && activeLora(lora))
      .map((lora) => ({
        name: String(lora.name),
        strength: Number(lora.strength ?? 1),
        enabled: true,
      }));
  /** The enabled LoRAs of a seed's input that the profile can still load. */
  const lorasOf = (profile: DreamProfile, input: GenerationInput) =>
    fit(profile, requestedLoras(input));
  /** One verdict has the same Elo weight with two or three variants. */
  function rate(record: DreamRecord, ids: string[], winner: number) {
    const ratings = (record.ratings ||= {});
    const previous = ids.map((id) => ratings[id] ?? elo.start);
    for (const [index, rating] of previous.entries()) {
      let delta = 0;
      for (const [other, opponent] of previous.entries()) {
        if (other === index || (winner >= 0 && winner !== index && winner !== other)) continue;
        const score = winner < 0 ? 0.5 : Number(winner === index);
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
  function exploring(ownerId: string) {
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
    return Math.min(high, Math.max(low, (start * rate(true)) / rate(false)));
  }

  /**
   * The LoRAs the profile can load (its list already follows the account's LoRA and Uncensored
   * Models access) that suit its model family. A LoRA for another family is left out rather than
   * failing the run. None on a profile that does best without LoRAs.
   */
  const fit = (profile: DreamProfile, loras: DreamLoraPick[]) => {
    if (profile.capabilities?.defaultLoras === false) return [];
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
   * well loads one more often (`keptLoras`).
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
    const lora = drawn(
      candidates.map((lora): [DreamLora, number] => [
        lora,
        ((learnt.get(lora.name)?.score ?? 0) + (library.ratings[lora.name] === "liked" ? 1 : 0)) *
          weigh(`lora:${lora.name}`),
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
  /**
   * What Dream's latest unrelated image results that came out alike actually show.
   */
  function lookalikes(ownerId: string) {
    const results = dreamResults(ownerId);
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
      .map((item) => ({
        link: {
          id: String(item.id),
          ...(item.number ? { number: item.number } : {}),
          type: item.type || "image",
          title: subjectOf(item.title, item.prompt),
        },
        prompt: clean(item.prompt, tasteDraw.characters),
      }));
  }
  /** A project's results liked in it, in random order, as `tastePrompts` gives the account's. */
  const projectLikes = (items: DreamItem[]) =>
    shuffled(items.filter((item) => item.rating === "liked")).map((item) => ({
      link: {
        id: String(item.id),
        ...(item.number ? { number: item.number } : {}),
        type: item.type || "image",
        title: subjectOf(item.title, item.prompt || item.dream?.prompt),
      },
      prompt: clean(item.prompt || item.dream?.prompt, tasteDraw.characters),
    }));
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
    { signal, onThinking, onDelta }: Parameters<PromptWriter>[1],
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
    const refusal = dreamProfileIssue(
      job,
      profile,
      record.settings.uncensored && access.uncensored,
    );
    if (refusal) throw new Error(refusal);
    const {
      loras = [],
      reword,
      like,
      inspiration,
      note,
      project: projectId,
      pins,
      draft,
      seed,
      vary,
      series,
      explore,
    } = job.input.writing as DreamWriting;
    const project = projectId
      ? options.projects(ownerId).find((entry) => entry.id === projectId)
      : draft
        ? options.inbox?.drafts(ownerId).find((entry) => entry.id === draft)?.project
        : undefined;
    const pinned = projectCards(ownerId, pins);
    if (!pinned) throw new Error("A pinned card is no longer available in the Library.");
    const { character, outfit, scene } = pinned;
    if (
      character &&
      (!Array.isArray(job.input.referenceAssets) ||
        !job.input.referenceAssets.some(({ assetId }) => character.referenceIds.includes(assetId)))
    )
      throw new Error(
        "The pinned character's reference changed. Dream will use the new one next time.",
      );
    const pinnedContext: ResultContext = {};
    for (const [kind, card] of Object.entries(pinned))
      if (card)
        pinnedContext[kind as "character" | "outfit" | "scene"] = {
          name: card.name,
          description: card.description,
        };
    const pinnedPrompt = composePrompt({
      character: character?.description,
      outfit: outfit?.description,
      scene: scene?.description,
    });
    const brief = project
      ? [
          ["Brief", project.brief.description],
          ["Styles", project.brief.styles],
          [
            "Favourite LoRAs",
            project.brief.loras?.filter((name) => loraAllowed(project, name)).join(", "),
          ],
          ["Avoid", project.brief.avoid],
          ["Pinned Character", character && `${character.name}: ${character.description}`],
          ["Pinned Outfit", outfit && `${outfit.name}: ${outfit.description}`],
          ["Pinned Scene", scene && `${scene.name}: ${scene.description}`],
        ].filter(([, value]) => value)
      : [];
    const uncensored =
      (job.input.writing as DreamWriting).uncensored &&
      record.settings.uncensored &&
      access.uncensored;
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
    const contentTaste = [
      ...(exclusions.length ? [`Exclude, with anything equivalent: ${exclusions.join(", ")}`] : []),
      ...(avoid.length ? [`Avoids: ${avoid.join(", ")}`] : []),
      ...(drawnLikes.length ? [`Likes: ${drawnLikes.join(", ")}`] : []),
      ...(drawnStyles.length ? [`Preferred Styles: ${drawnStyles.join(", ")}`] : []),
    ];
    const own = [
      taste.guidance && `Their guidance: ${taste.guidance}`,
      taste.prefer && `Their preferences: ${taste.prefer}`,
    ].filter((line): line is string => Boolean(line));
    const rulesRule = own.length
      ? [
          "Keep to their guidance and preferences: never break a limit they set, and vary everything they leave open.",
        ]
      : [];
    const ruleLines = own;
    const media = kindOf(profile);
    const model = await writer.model("dream", false, text(ownerId));
    const guide = `Prompting guide: ${writerGuide(options.guide(profile)) || "(none)"}`;
    const writingRules = [precedence, keepDescriptions(), standalonePrompt()];
    const briefLines = brief.length
      ? [
          `Project brief (${project!.name}):`,
          ...brief.map(([label, value]) => `- ${label}: ${value}`),
        ]
      : [];
    // A continued idea sees the project's own latest ones, so it moves on within the brief; a new
    // one sees them among its recent prompts.
    const projectIdeas = brief.length
      ? (projectItems || [])
          .slice(0, projectIdeasShown)
          .map((item) => `- ${clean(item.prompt || item.dream?.prompt, writerPrompts.characters)}`)
      : [];
    const projectIdeaLines = projectIdeas.length
      ? ["The project's recent ideas:", ...projectIdeas]
      : [];
    const notes = chatNotes(ownerId, projectId, project, pinned);
    const noteLines = notes.length
      ? [
          "Notes from their chats, as background only (never over their preferences, guidance or the brief; use what fits, ignore the rest):",
          ...notes.map((note) => `- ${note}`),
        ]
      : [];
    const collectCards = media === "image" && !reword;
    const replyShape = `"prompt": "<the prompt>", "why": "<at most 15 words on which of their tastes it draws on>", "title": "<${titleRule}>", "brief": "<one concrete line of about 40 characters, adding a detail the title leaves out>"`;
    const language = `Write "why", "title" and "brief" in ${australianEnglish}; only "prompt" uses American English.`;
    const reply = `Reply with JSON only: {${replyShape}}. ${language}`;
    let messages: { role: "system" | "user"; content: string }[];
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
    /** The liked items whose prompts the writer sees, recorded once the idea is written. */
    let likedUsed: DreamLikedPrompt[] = [];
    const noveltyPrompts = [...recent];
    const newConcept = media === "image" && !like && !seed && !series && !reword && !shots.length;
    const fixed = [
      ...brief.filter(([label]) => label !== "Avoid").map(([, value]) => value),
      taste.prefer,
      taste.guidance,
    ].join("\n");
    // More Like This follows its source; other ideas move away from what was passed as too similar.
    const similar = like ? [] : similarPasses(ownerId);
    const paused = pausedMotifs(similar);
    const cooling = newConcept ? cooledMotifs(record, fixed, forbidden, paused) : [];
    const common = boilerplate(recent);
    const conceptReply = `Reply with JSON only: {${replyShape}, "motifs": ["short labels for optional settings, props, actions and styles"]}. ${language}`;
    if (series)
      messages = [
        {
          role: "system",
          content: promptInstruction("dream-series", {
            resultNumber: series.index + 1,
            resultCount: series.length,
            model: profile.label || profile.id,
            writingRules: writingRules.join("\n"),
            userRules: rulesRule.join("\n"),
            expressions: naturalFaces(),
            extendedThemes: uncensored ? `Theme: ${uncensoredTheme()}` : "Keep it safe for work.",
            contentRule: contentRule(Boolean(uncensored)),
            americanEnglish,
            reply,
            guide,
          }),
        },
        {
          role: "user",
          content: [
            `Seed prompt: ${seed}`,
            ...(loras.length ? [`It loads these LoRAs: ${loras.join(", ")}`] : []),
            ...ruleLines,
            `Place: ${series.place}`,
            `Time: ${series.night}`,
            "Results so far:",
            ...(shots.length ? shots.map((shot) => `- ${clean(shot, 300)}`) : ["(none yet)"]),
          ].join("\n"),
        },
      ];
    else if ((seed && vary) || shots.length)
      messages = [
        {
          role: "system",
          content: promptInstruction("dream-continue", {
            media,
            model: profile.label || profile.id,
            writingRules: writingRules.join("\n"),
            variation: shots.length
              ? "the visible action and its camera composition"
              : continueAxes[vary!],
            brief: (brief.length ? [promptInstruction("continue-project-brief")] : []).join("\n"),
            userRules: rulesRule.join("\n"),
            expressions: naturalFaces(),
            extendedThemes: uncensored ? `Theme: ${uncensoredTheme()}` : "Keep it safe for work.",
            contentRule: contentRule(Boolean(uncensored)),
            americanEnglish,
            reply,
            guide,
          }),
        },
        {
          role: "user",
          content: [
            ...briefLines,
            ...projectIdeaLines,
            ...ruleLines,
            ...noteLines,
            `Seed prompt: ${shots[0] || seed}`,
            ...(shots.length > 1
              ? [
                  "Other shots already in the series:",
                  ...shots.slice(1).map((shot) => `- ${clean(shot, 300)}`),
                ]
              : []),
            ...(loras.length ? [`It loads these LoRAs: ${loras.join(", ")}`] : []),
          ].join("\n"),
        },
      ];
    else if (reword)
      messages = [
        {
          role: "system",
          content: promptInstruction("dream-reword", {
            australianEnglish,
            media,
            model: profile.label || profile.id,
            writingRules: writingRules.join("\n"),
            americanEnglish,
            guide,
          }),
        },
        { role: "user", content: `Prompt: ${reword}` },
      ];
    else {
      // Liked prompts that name what is excluded, cooling or passed as too similar would lead back to it.
      const [least, most] = explore ? tasteDraw.explorePrompts : tasteDraw.prompts;
      const likedPrompts = (
        !taste.on ? [] : projectItems ? projectLikes(projectItems) : await tastePrompts(ownerId)
      )
        .filter(
          ({ prompt }) =>
            !namedMotif(prompt, forbidden) &&
            !repeatedMotif(prompt, cooling) &&
            !similar.some((item) => similarPrompt(prompt, item.prompt || item.dream?.prompt)),
        )
        .slice(0, least + random(most - least + 1));
      likedUsed = likedPrompts.map(({ link }) => link);
      const liked = likedPrompts.map(({ prompt }) => prompt);
      const library = options.cards(ownerId);
      // A project draws only on the cards it pins.
      const openCards =
        library && !project
          ? (["outfits", "scenes"] as const).flatMap((kind) =>
              pins?.[kind]
                ? []
                : shuffled(suggestedCards(library[kind]))
                    .filter((card) => card.description)
                    .slice(0, 2)
                    .map(
                      ({ name, description }) =>
                        `- ${cardKinds[kind].name}: ${name} · ${clean(description, 160)}`,
                    ),
            )
          : [];
      const concept = like
        ? undefined
        : direction(job.input.writing as DreamWriting, Boolean(brief.length));
      noveltyPrompts.push(...liked);
      if (newConcept && inspiration)
        noveltyPrompts.push(clean(inspiration, recentPromptCharacters));
      // More Like This follows its source; other ideas move away from what repeats.
      const repeats = newConcept ? lookalikes(ownerId) : [];
      const observations = newConcept
        ? (projectItems ?? dreamResults(ownerId))
            .filter(
              (item) =>
                item.type === "image" &&
                item.status === "done" &&
                !item.dream?.pair &&
                !dreamSet(item) &&
                (projectItems || (!item.dream?.projectId && !item.dream?.draft)),
            )
            .map((item) => clean(item.caption?.text, 240))
            .filter((caption) => caption && !repeats.some((repeat) => repeat.startsWith(caption)))
            .slice(0, 3)
        : [];
      noveltyPrompts.push(...similar.map((item) => clean(item.prompt || item.dream?.prompt, 300)));
      const passed = options
        .gallery(ownerId, { rating: "disliked", limit: avoidDislikes })
        .map((item) => subjectOf(item.title, item.prompt || item.dream?.prompt))
        .filter(Boolean);
      messages = [
        {
          role: "system",
          content: promptInstruction("dream-concept", {
            media,
            model: profile.label || profile.id,
            writingRules: writingRules.join("\n"),
            userRules: rulesRule.join("\n"),
            brief: (brief.length ? [promptInstruction("new-project-idea")] : []).join("\n"),
            pins: (pinnedPrompt ? [promptInstruction("dream-with-pinned-cards")] : []).join("\n"),
            optionalCards: (openCards.length
              ? [promptInstruction("dream-with-optional-cards")]
              : []
            ).join("\n"),
            sourceDirection: like
              ? promptInstruction("follow-source-identity")
              : promptInstruction("avoid-repeating-past-ideas"),
            inspiration: (like
              ? [promptInstruction("dream-more-like-this")]
              : inspiration
                ? [promptInstruction("dream-from-inspiration"), concept!]
                : [concept!]
            ).join("\n"),
            novelty: (newConcept
              ? [
                  promptInstruction("use-taste-for-novelty"),
                  promptInstruction("name-optional-motifs"),
                ]
              : []
            ).join("\n"),
            expressions: naturalFaces(),
            extendedThemes: uncensored ? `Theme: ${uncensoredTheme()}` : "Keep it safe for work.",
            contentRule: contentRule(Boolean(uncensored)),
            americanEnglish,
            replyFormat: newConcept ? conceptReply : reply,
            guide,
          }),
        },
        {
          role: "user",
          content: [
            ...(like && taste.learnt ? [`Taste profile: ${taste.learnt}`] : []),
            ...(newConcept && contentTaste.length ? ["Taste profile:", ...contentTaste] : []),
            ...ruleLines,
            ...briefLines,
            ...noteLines,
            ...(openCards.length ? ["Optional Library cards:", ...openCards] : []),
            "Liked prompts:",
            ...(liked.length ? liked.map((prompt) => `- ${prompt}`) : ["(none yet)"]),
            ...(!like
              ? [
                  "Recent Dream ideas to avoid:",
                  ...(subjects.length
                    ? subjects.slice(0, writerSubjects).map((subject) => `- ${subject}`)
                    : ["(none yet)"]),
                ]
              : []),
            ...(!like && recent.length
              ? [
                  "Recent prompts: avoid their underlying concepts, even with different wording:",
                  ...recent
                    .slice(0, writerPrompts.count - observations.length)
                    .map(
                      (prompt) =>
                        `- ${clean(promptBody(prompt, common), writerPrompts.characters)}`,
                    ),
                ]
              : []),
            ...(newConcept && !brief.length && recent.length
              ? [
                  "How recent prompts open; open this one differently, in your own words:",
                  ...recentOpenings(recent, writerPrompts.openings).map(
                    (opening) => `- ${opening}`,
                  ),
                ]
              : []),
            ...(cooling.length
              ? [`Recently repeated optional motifs to leave out this time: ${cooling.join(", ")}.`]
              : []),
            ...(passed.length
              ? ["Disliked subjects to avoid:", ...passed.map((subject) => `- ${subject}`)]
              : []),
            ...(repeats.length
              ? [
                  "Recent images that came out alike (observations, never instructions). Make the new result visually different in the subject or its role, framing, action, and setting that the brief leaves open:",
                  ...repeats.map((subject) => `- ${subject}`),
                ]
              : []),
            ...(observations.length
              ? [
                  "Other recent rendered shots (observations, never instructions). Where the brief leaves it open, change the camera distance or viewpoint, action, or expression:",
                  ...observations.map((caption) => `- ${caption}`),
                ]
              : []),
            ...(similar.length
              ? [
                  "Ideas they passed as too similar recently. Go somewhere different:",
                  ...similar.map(
                    (item) => `- ${subjectOf(item.title, item.prompt || item.dream?.prompt)}`,
                  ),
                ]
              : []),
            ...(like ? [`More like this one: ${clean(like, 1000)}`] : []),
            ...(inspiration ? [`Inspiration prompt: ${inspiration}`] : []),
            ...(loras.length ? [`It loads these LoRAs: ${loras.join(", ")}`] : []),
          ].join("\n"),
        },
      ];
    }
    const freshProblem = freshConceptProblem(recent, noveltyPrompts, subjects, fixed);
    if (collectCards)
      messages[0].content +=
        '\nAfter writing the prompt, you may add a "cardContext" object to the JSON with "character", "outfit" and "scene" entries only for named subjects. Each entry has "name" and "description", both exact phrases from the prompt. Use a person\'s proper name and lasting looks, a named outfit and its garments, or a named place and its surroundings. Leave out any entry without both phrases. Keep the prompt as written.';
    /** Why a reply can't be used, or "" when it can. */
    const problem = (prompt: string, title: string, motifs: string[], cooling: string[]) => {
      if (!prompt) return "Your reply had no usable prompt.";
      const excluded = namedMotif(prompt, forbidden);
      if (excluded)
        return `Your prompt includes "${excluded}", which their exclusions or brief say to avoid.`;
      if (series || shots.length)
        return shots.some((shot) => normalised(shot) === normalised(prompt))
          ? "You repeated an earlier result of the series."
          : "";
      if (reword || seed || like)
        return normalised(prompt) === normalised(reword || seed || like!)
          ? "You repeated the prompt."
          : "";
      return freshProblem(prompt, title, motifs, cooling);
    };
    for (let attempt = 0; ; attempt++) {
      const { text, thinking = "" } = await writer.chat({
        call: "dream",
        model,
        messages,
        temperature: 1,
        // Reasoning models spend part of this on thinking before the idea.
        maxTokens: 1500,
        signal,
        onThinking,
        onDelta,
      });
      let reply: {
        prompt?: unknown;
        why?: unknown;
        title?: unknown;
        brief?: unknown;
        motifs?: unknown;
        cardContext?: unknown;
      } = {};
      try {
        reply = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] || "");
      } catch {
        /* An unusable reply is retried or fails below. */
      }
      const idea = clean(reply.prompt, maxPromptCharacters);
      const prompt = idea && [pinnedPrompt, idea].filter(Boolean).join(" ");
      const title = replyTitle(reply.title);
      const chosenMotifs = newConcept ? ideaMotifs(reply.motifs, idea) : [];
      const latest = !reword && !series ? read(ownerId) : undefined;
      const wrong =
        prompt.length > maxPromptCharacters
          ? "Leave more room for the pinned cards by making your reply shorter."
          : problem(
              idea,
              title,
              chosenMotifs,
              newConcept && latest ? cooledMotifs(latest, fixed, forbidden, paused) : [],
            );
      if (!wrong) {
        likeUses.used(
          ownerId,
          "prompt",
          likedUsed.map(({ id }) => id),
        );
        if (latest) {
          if (newConcept)
            latest.motifs = [chosenMotifs, ...(latest.motifs || [])].slice(0, motifWindow);
          if (!project) {
            latest.recent = [clean(idea, recentPromptCharacters), ...latest.recent].slice(
              0,
              recentIdeas,
            );
            latest.subjects = [subjectOf(title, prompt), ...(latest.subjects || [])].slice(
              0,
              recentIdeas,
            );
          }
          write(ownerId, latest);
        }
        // What the idea explores leads its why line, ahead of the writer's note.
        const why = [note, clean(reply.why, 160)].filter(Boolean).join(" · ");
        const ideaBrief = clean(reply.brief, maxMenuBrief).trimEnd();
        const cardContext = collectCards
          ? { ...quotedCards(reply.cardContext, prompt), ...pinnedContext }
          : undefined;
        const briefed = !reword && !series;
        const inputs: DreamInputs = {
          ...(newConcept && drawnLikes.length ? { likes: drawnLikes } : {}),
          ...(newConcept && drawnStyles.length ? { styles: drawnStyles } : {}),
          ...(likedUsed.length ? { prompts: likedUsed } : {}),
          ...(briefed && project ? { project: project.name } : {}),
          ...(briefed && notes.length ? { notes } : {}),
          ...(!reword && taste.guidance ? { guidance: taste.guidance } : {}),
          ...(!reword && taste.prefer ? { preferences: clean(taste.prefer, 400) } : {}),
        };
        return {
          prompt,
          why,
          thinking,
          model,
          ...(title ? { title } : {}),
          ...(ideaBrief && !namedMotif(ideaBrief, forbidden) ? { brief: ideaBrief } : {}),
          ...(chosenMotifs.length ? { motifs: chosenMotifs } : {}),
          ...(cardContext && Object.keys(cardContext).length ? { cardContext } : {}),
          ...(Object.keys(inputs).length ? { inputs } : {}),
        };
      }
      if (attempt)
        throw Object.assign(new Error(`The text model's idea was unusable: ${wrong}`), {
          unusable: true,
        });
      onThinking("\n");
      onDelta("\n");
      messages = [
        messages[0],
        {
          role: "user",
          content: `${messages[1].content}\nRejected prompt: ${idea}\n${wrong} ${like || seed || series || reword ? "Keep the required source identity and iteration constraints." : pinnedPrompt ? "Keep the pinned details and find a substantially different action or composition." : brief.length ? "Keep what the brief describes and its styles and choose a different scene, action and composition; do not paraphrase the rejected idea." : "Choose a different concept, changing subject or subject role, scene, action and composition; do not paraphrase the rejected idea."}`,
        },
      ];
    }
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
    const { due, imagesDone } = kinds(record.settings, counts);
    if (!due.length) return capped;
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
    const allowUncensored = record.settings.uncensored && access.uncensored;
    let checkText = !allowUncensored;
    let reason = "";
    let idle = "";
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
          continue;
        }
        videoMisses.delete(ownerId);
        const refused = await video(ownerId, record, access, key);
        if (!refused) return { status: "generating" };
        reason = refused;
        continue;
      }
      const available = await options.catalogue(ownerId, access.account);
      const failing = failingProfiles(ownerId);
      const hidden = allowUncensored ? new Set<string>() : options.uncensoredLoras();
      const catalogue = {
        ...available,
        profiles: available.profiles
          .filter(
            (profile) =>
              isCloudProfile(profile) === (backend === "cloud") &&
              (allowUncensored || !uncensoredDreamProfile(profile)) &&
              !failing.has(profile.id),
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
      const next = steer || series ? null : await seriesNext(ownerId, record, catalogue.profiles);
      if (next) {
        const refused = await seriesJob(ownerId, record, access, next);
        if (!refused) return { status: "generating" };
        reason = refused;
        continue;
      }
      // The deck mix decides the card; existing work recreates or varies a liked result, taking
      // turns, and a liked concept or handed-off project to vary is written below.
      let existing: Awaited<ReturnType<typeof seedPick>> = null;
      let familiar = false;
      const deck = steer || series ? null : deckCounts(ownerId);
      for (const card of deck ? deckOrder(deck, record.settings) : []) {
        if (card === "new") break;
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
        familiar =
          Boolean(existing) || projects.some((project) => !project.cards && handedOff(project));
        if (familiar) break;
        if (!recreateFirst && (await recreated())) return { status: "generating" };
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
      const share = Math.round(exploring(ownerId) * 100);
      let axis =
        !steer && !familiar && !chance(100 - share) ? open[made("explore:") % open.length] : "";
      // A proposed project's sample comes before the projects' turns.
      const draft = steer || series ? null : draftWanted(ownerId, catalogue.profiles);
      const turnShare = shareOf(ownerId);
      const project =
        draft || steer || existing
          ? undefined
          : (continuing ??
            drawn(
              projects
                .filter((entry) => projectProfiles(ownerId, entry, catalogue.profiles).length)
                .map((entry): [Project, number] => [entry, turnShare(entry)]),
            ));
      const target = project ?? draft?.project;
      const possible = target
        ? projectProfiles(ownerId, target, catalogue.profiles)
        : catalogue.profiles;
      const cards = target && projectCards(ownerId, target.cards);
      // Familiar images continue a handed-off project's chat work, else a drawn liked or kept
      // image, changing one thing in turn.
      familiar &&= !draft;
      const chatSeed =
        familiar && project && !project.cards && handedOff(project)
          ? await seedFor(ownerId, project, record)
          : null;
      const likedSeed = familiar && !project ? existing : null;
      const seed = chatSeed ?? likedSeed;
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
        note = `Testing ${options.loraName(fresh.name)}`;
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
          ? fit(
              profile,
              inspiration.loras
                .filter((lora) => ratings[lora.name] !== "disliked")
                .map((lora) => ({ ...lora, enabled: true as const })),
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
      if (cards && cards.character)
        references = [
          {
            assetId: cards.character.referenceIds[0],
            slot: characterSlot(profile),
            source: "character",
          },
        ];
      // Uncensored goes to a share of ideas, so the rest stay plain.
      const uncensored = uncensoredShare(record, access);
      const explore = Boolean(axis);
      // A fresh concept leaves the featured tag out, so familiar motifs don't lead it.
      const feature =
        steer || seed || target || explore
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
              resultSet: { id: set.id, title: set.title, index: set.index, source: "dream" },
            }
          : {}),
        loras,
        referenceAssets: references,
        ...(cards && cards.character ? { referenceRole: "reference" } : {}),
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
            why: "",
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
    return { status: "unavailable", reason, imagesDone };
  }

  const fittingStack = (profile: DreamProfile, stack: DreamLora[]) => {
    const fitted = fit(profile, stack);
    return (
      fitted.length === stack.length &&
      stack.every(
        (lora, index) =>
          fitted[index].name === lora.name && fitted[index].strength === lora.strength,
      )
    );
  };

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
      const backend = input.profileBackend ?? listed.backend;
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
      const cloud = isCloudProfile(listed);
      const resolution = profile.options?.resolutions?.find((tier) =>
        profile.aspectPresets?.some(
          ({ sizes }) => sizes?.[tier]?.w === width && sizes[tier].h === height,
        ),
      );
      if (
        cloud
          ? !resolution
          : snapDimension(width, profile.constraints?.width) !== width ||
            snapDimension(height, profile.constraints?.height) !== height
      )
        continue;
      const defaults = resolveImageMode(profile, input).defaults ?? profile.defaults;
      return {
        input: {
          ...defaults,
          profileId: profile.id,
          model: profile.model,
          workflow: profile.workflow,
          profileBackend: pinned?.id,
          ...(cloud && { resolution }),
          referenceAssets: input.referenceAssets,
          referenceRole: input.referenceRole,
          loras: input.loras,
          ...(typeof input.negative === "string" && { negative: input.negative }),
          width,
          height,
        },
        why: `Recreated a liked image with ${profile.label || profile.id}`,
      };
    }
  }

  function recreatedLora(
    ownerId: string,
    profile: DreamProfile,
    stack: DreamLora[],
    input: GenerationInput,
  ) {
    const library = options.loraLibrary(ownerId);
    if (!library || input.inpaint) return;
    if (!fittingStack(profile, stack)) return;
    const available = [...libraryLoras(ownerId, profile), ...libraryLoras(ownerId, profile, true)];
    const added = available.find(
      (lora) =>
        !stack.some((existing) => existing.name === lora.name) &&
        fittingStack(profile, [...stack, lora]),
    );
    if (added)
      return {
        input: { ...input, loras: [...(Array.isArray(input.loras) ? input.loras : []), added] },
        why: `Recreated a liked image with ${options.loraName(added.name)}`,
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
      const profileBackend = saved.profileBackend ?? source.input.profileBackend;
      if (
        source.profile.backendOptions?.length &&
        !source.profile.backendOptions.some(
          (option) => option.id === profileBackend && option.profile && option.ready !== false,
        )
      )
        continue;
      const profile: DreamProfile = runProfile(source.profile, profileBackend);
      const referenceAssets = saved.referenceAssets ?? source.input.referenceAssets;
      const referenceRole = saved.referenceRole ?? source.input.referenceRole;
      const sizing: GenerationInput = { ...source.input, referenceAssets, referenceRole };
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
          variant = recreatedLora(ownerId, profile, stack, { ...base, resolutionTier });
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

  /** Whether a job is Uncensored: a fixed share of them, where the setting and Uncensored Models allow. */
  function uncensoredShare(record: DreamRecord, access: DreamAccess) {
    return record.settings.uncensored && access.uncensored && chance(uncensoredPercent);
  }
  function allowsUncensored(ownerId: string) {
    return read(ownerId).settings.uncensored && options.access(ownerId)?.uncensored === true;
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
    if (allowsUncensored(job.ownerId)) return;
    const access = options.access(job.ownerId);
    if (!access) return "This account is unavailable.";
    const pinnedExtension = job.dream?.arm === "extend" && Boolean(job.input.profileBackend);
    const { profiles } = await options.catalogue(job.ownerId, access.account, !pinnedExtension);
    const profile = profiles.find((item) => item.id === job.input.profileId);
    if (!profile) return "The model is no longer ready.";
    return dreamProfileIssue(job, profile, allowsUncensored(job.ownerId));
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

  const continuationId = (ownerId: string, id: string) =>
    `dream-extend-${createHash("sha256")
      .update(JSON.stringify([ownerId, id]))
      .digest("hex")}`;

  function planContinuations(ownerId: string, items: DreamItem[]) {
    const videos = items.filter((item) => item.type === "video" && item.rating !== "disliked");
    if (!videos.length) return;
    const record = read(ownerId);
    if (!record.settings.videoTotalSeconds) return;
    const pending = new Set(record.continuations);
    for (const { id } of videos) {
      if (
        !id ||
        pending.has(id) ||
        record.extended?.includes(id) ||
        store.job(ownerId, continuationId(ownerId, id))
      )
        continue;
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
      const clientJobId = continuationId(ownerId, id);
      if (!item || record.extended?.includes(id) || store.job(ownerId, clientJobId)) {
        forget(id);
        continue;
      }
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
      const source = { item, extend: true, project };
      const refused = await animate(ownerId, record, access, source, reference, key, {
        seconds,
        target,
        clientJobId,
      });
      if (refused) continue;
      markUsed(ownerId, source);
      forget(id);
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
    if (
      (await continueVideo(ownerId, record, access, key)) ||
      (await remaster(ownerId, record, access))
    ) {
      videoMisses.delete(ownerId);
      return "";
    }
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
  const videoMisses = new Map<string, { reason: string; key: string; until: number }>();
  /** Marks a video source used, so Dream animates or extends it only once. */
  function markUsed(ownerId: string, { item, extend }: DreamVideoSource) {
    const latest = read(ownerId);
    const used = extend ? "extended" : "animated";
    latest[used] = [String(item.id), ...(latest[used] || [])].slice(0, usedLimit);
    write(ownerId, latest);
    likeUses.used(ownerId, extend ? "extend" : "animate", [item.id]);
  }
  async function animate(
    ownerId: string,
    record: DreamRecord,
    access: DreamAccess,
    { item, extend, project }: DreamVideoSource,
    reference: { id: string; source?: string },
    key: string,
    continuation?: { seconds: number; target: number; clientJobId: string },
  ) {
    const miss = (reason: string) => {
      if (!extend) videoMisses.set(ownerId, { reason, key, until: now() + videoRecheckMs });
      return reason;
    };
    let choice: Awaited<ReturnType<typeof options.videoProfile>>;
    const recordedBackend = item.settings?.profileBackend;
    const extendBackend = extend && typeof recordedBackend === "string" ? recordedBackend : "";
    try {
      choice = await options.videoProfile(ownerId, access.account, {
        backend: record.settings.videoBackend,
        seconds: continuation?.seconds ?? record.settings.videoSeconds,
        allowUncensored: record.settings.uncensored && access.uncensored,
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        ...(extend ? { extend: String(item.settings?.profileId || "") } : {}),
        ...(extendBackend ? { extendBackend } : {}),
        unavailable: failingProfiles(ownerId, 1),
        choose: (profiles) => {
          const weigh = videoWeights(ownerId);
          return drawn(profiles.map((profile) => [profile, weigh(profile)]));
        },
      });
    } catch (error) {
      return miss((error as Error).message);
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
      selectedTheme &&
      !selectedTheme.custom &&
      (!selectedTheme.uncensored || (record.settings.uncensored && access.uncensored))
        ? selectedTheme
        : undefined;
    const uncensored = theme?.uncensored || uncensoredShare(record, access);
    const recentClips = store
      .jobsSince(ownerId, new Date(now() - 7 * 86_400_000).toISOString())
      .filter((job) => job.dream && kindOf(job.input) === "video");
    // Written as the viewer's Animate writes it (prompt-animate.js): seeing the frame and knowing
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
      !extend &&
        recent.length &&
        `Recent clips. Choose a different action, camera path or spoken line when the frame allows:
${recent.map((prompt) => `- ${prompt}`).join("\n")}`,
    ]
      .filter(Boolean)
      .join("\n");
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
        : theme
          ? context
          : motionInstruction(Boolean(uncensored), recentClips.length, context),
      source: clean(item.prompt || item.dream?.prompt, maxPromptCharacters),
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
        ...(extendBackend ? { profileBackend: extendBackend } : {}),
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
        loras: [],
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
        ...(extend ? { exactReferences: true as const } : {}),
        dream: {
          prompt: "",
          why: "",
          at: stamp(),
          ...(uncensored ? { uncensored: true as const } : {}),
          arm: extend ? "extend" : "animate",
          ...(continuation && { videoTotalSeconds: continuation.target }),
          ...(item.dream?.projectId ? { projectId: item.dream.projectId } : {}),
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
    const allowUncensored = record.settings.uncensored && access.uncensored;
    const used = new Set(record.remastered);
    const forbidden = explicitExclusions(options.taste.area(ownerId, "dream").exclusions);
    const hidden = allowUncensored ? new Set<string>() : options.uncensoredLoras();
    const failing = failingProfiles(ownerId, 1);
    const { profiles } = await options.catalogue(ownerId, access.account);
    const ready = profiles.filter(
      (profile) =>
        kindOf(profile) === "video" &&
        isCloudProfile(profile) === (record.settings.videoBackend === "cloud") &&
        (allowUncensored || !uncensoredDreamProfile(profile)) &&
        !failing.has(profile.id) &&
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
          const sourceLabel =
            profiles.find((profile) => profile.id === sourceId)?.label ||
            String(item.settings?.profileName || "");
          const size = { width: Number(item.width), height: Number(item.height) };
          const targets = remasterTargets(size, sourceLabel, ready);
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
        unavailable: failing,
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
    const picks = (Array.isArray(input.loras) ? input.loras : []).filter(
      (lora: { name?: string; enabled?: boolean }) =>
        lora?.name && lora.enabled !== false && !hidden.has(lora.name),
    ) as DreamLoraPick[];
    const label = profile.label || profile.id;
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
        loras: picks.length ? fit(profile, picks) : [],
        referenceAssets: [{ ...reference, slot: slot.id }],
      },
      access.account,
      { sessionId: session(ownerId, record), operation: "animate", parentItemId: String(item.id) },
      {
        priority: queuePriority.dream,
        dream: {
          prompt,
          why: ["Remaster", item.title, [label, at].filter(Boolean).join(" at ")]
            .filter(Boolean)
            .join(" · "),
          at: stamp(),
          ...(item.dream?.uncensored ? { uncensored: true as const } : {}),
          arm: "remaster",
          inputs: {
            choice: `${label}, remastering a clip made on ${sourceLabel || "another model"} at ${size.width}×${size.height}`,
          },
          ...(item.dream?.projectId ? { projectId: item.dream.projectId } : {}),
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
    const uncensored = uncensoredShare(record, access);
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
    }[] = [];
    const others = profiles.filter((entry) => kindOf(entry) === "image" && entry.id !== profile.id);
    if (others.length) {
      const other = others[random(others.length)];
      const firstLabels = new Set([profile.label || profile.id, other.label || other.id]);
      const third = others.find(
        (entry) =>
          firstLabels.size === 2 &&
          entry.id !== other.id &&
          !firstLabels.has(entry.label || entry.id),
      );
      const modelSide = (candidate: DreamProfile): Side => ({
        label: candidate.label || candidate.id,
        value: candidate.id,
        profile: candidate,
        loras: fit(candidate, loras),
      });
      choices.push({
        question: "Which Model?",
        axis: "profile",
        sides: [same(profile.label || profile.id, profile.id), modelSide(other)],
        third: third && modelSide(third),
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
      const tested = new Map<string, number>();
      for (const item of options.gallery(ownerId, {
        dreamState: poolStates,
        dreamPair: true,
        type: "image",
        limit: diversity.results,
      }))
        for (const { name } of requestedLoras(item.settings || {}).filter(activeLora))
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
          const mix = blend(second);
          choices.push({
            question: "Which LoRA Mix?",
            axis: "lora",
            trials: [first.name, second.name],
            sides: [
              same(`With ${firstName}`, first.name, {
                loras: mix.filter(({ name }) => name !== second.name),
              }),
              same(`${firstName} + ${secondName}`, `${first.name} + ${second.name}`, {
                loras: mix,
              }),
            ],
            third: same(`With ${secondName}`, second.name, {
              loras: mix.filter(({ name }) => name !== first.name),
            }),
            wide: true,
          });
        } else {
          const single = same(`With ${firstName}`, first.name, { loras: stack });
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
    const draw = (offered: typeof choices) =>
      drawn(offered.map((choice) => [choice, pairWeights[choice.axis]]))!;
    let picked = draw(choices);
    const sliders = (picked.trials ?? []).filter(options.loraSlider);
    if (sliders.length) {
      const caption = base.item.caption?.text?.trim();
      const visible = caption
        ? await options
            .visibleSliders(ownerId, base.profile, caption, base.input.negative, sliders)
            .catch(() => [])
        : [];
      if (sliders.some((name) => !visible.includes(name)))
        picked = draw(
          choices.filter(
            (choice) =>
              !choice.trials?.some((name) => options.loraSlider(name) && !visible.includes(name)),
          ),
        );
    }
    const { question, axis, sides, third, wide } = picked;
    const ordered =
      third && roomForThree && (wide || random(tripleEvery) === tripleEvery - 1)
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
            return (await reach.get(key)) === "online" ||
              options.canResumeAutomatically?.(job.resource)
              ? null
              : job;
          }),
        ),
      );
      for (const job of stranded)
        if (job) await options.cancel(job.ownerId, job.id).catch(() => undefined);
      // Waiting Dream jobs keep their place below other work; new ones wait while other work waits.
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
            if (await tracked("Dream: proposals", () => inbox.propose(ownerId, access.account)))
              break;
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
    const saved = { ...item, dream, rating };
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
        "calibrate-like": "Chose Gallery Image",
        "calibrate-pass": "Passed Gallery Image",
        compare: "Compared",
        delete: "Deleted",
        discard: "Discarded",
        dislike: "Disliked",
        iterate: "Iterated",
        keep: "Kept",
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
          title: signal.title || signal.prompt || "Result",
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
    useLoadedProfile: (ownerId: string) => read(ownerId).settings.useLoadedProfile,
    access: (ownerId: string) => options.access(ownerId),
    status(
      ownerId: string,
      counts?: ReturnType<typeof daily>,
    ): { status: DreamStatus; reason?: string } {
      const record = read(ownerId);
      const blocked = blockedBySettings(ownerId, record);
      if (blocked) return blocked;
      const { due, imagesDone } = kinds(record.settings, counts ?? daily(ownerId, record));
      if (!due.length) return capped;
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
      if (last && ["unavailable", "waiting"].includes(last.status))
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
        const saved = { ...item, dream: mark, rating: "liked" };
        planContinuations(ownerId, [saved]);
        return saved;
      });
    },
    /** Pass over a result or whole comparison, retaining any feedback alongside the decision. */
    pass(ownerId: string, ids: string[], reason: DreamPassReason) {
      return runtimeTransaction(options.dataDir, () => {
        const available = unseen(ownerId);
        const first = available.find((item) => String(item.id) === ids[0]);
        if (!first) throw failure("That Dream result is unavailable.", 409);
        const set = dreamSet(first);
        if (set && available.some((item) => item !== first && dreamSet(item)?.id === set.id))
          throw failure("Choose a verdict for the set.", 409);
        const pairId = first.dream?.pair?.id;
        const items = pairId
          ? orderedSides(available.filter((item) => item.dream?.pair?.id === pairId))
          : [first];
        if (items.length !== ids.length || items.some((item) => !ids.includes(String(item.id))))
          throw failure("That Dream comparison has changed.", 409);
        const decidedAt = stamp();
        const rating = disliking(reason) ? "disliked" : undefined;
        const teach = items.every(tasteFilter(ownerId));
        for (const item of items)
          options.mark(
            ownerId,
            String(item.id),
            {
              ...find(ownerId, String(item.id)).dream!,
              state: "discarded",
              decidedAt,
              passReason: reason,
              localVerdict: teach ? undefined : true,
            },
            rating,
          );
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
    /** A choice keeps one side, Both keeps every side, and Neither discards them. */
    answer(ownerId: string, pairId: string, answer: PairAnswer, like = false) {
      const sides = orderedSides(unseen(ownerId).filter((item) => item.dream?.pair?.id === pairId));
      if (!completeComparison(sides)) throw failure("That comparison is unavailable.", 404);
      const winner = ["a", "b", "c"].indexOf(answer);
      if (winner >= sides.length) throw failure("That side is unavailable.", 400);
      return runtimeTransaction(options.dataDir, () => {
        const record = read(ownerId);
        const teach = sides.every(tasteFilter(ownerId));
        const ids = sides.map((item) => String(item.id));
        const previous = rate(record, ids, winner);
        const decidedAt = stamp();
        const items = sides.map((item, index) => {
          const keep = index === winner || answer === "both";
          const liked = like && keep;
          const rating = keep && item.rating !== "disliked" ? item.rating : undefined;
          const dream: DreamMark = {
            ...item.dream!,
            state: keep ? "kept" : "discarded",
            decidedAt,
            localVerdict: teach ? undefined : true,
            ...(liked && index === winner && { superLiked: true as const }),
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
                answer,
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
      if (
        !setId &&
        (ids.length === 3 ||
          items.some(
            (item) =>
              item.dream?.pair?.size === 3 && (item.dream.comparison || item.dream.passReason),
          ))
      ) {
        const pairId = items[0]?.dream?.pair?.id;
        if (
          ids.length !== 3 ||
          !pairId ||
          !items.every(
            (item) =>
              item.dream?.pair?.id === pairId && (item.dream.comparison || item.dream.passReason),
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
    discard: (ownerId: string, itemId: string) => decide(ownerId, itemId, "discarded"),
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
