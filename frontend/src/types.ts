import type { CardKind, ResultContext } from "../../shared/characters";
import type { DreamInputs } from "../../shared/dream";
import type { LoraBase, SlotMedia } from "../../shared/profiles";
import type { Review } from "../../shared/projects";
import type { QueueJob as SharedQueueJob } from "../../shared/queue";
import type { Resolution, VideoPreference } from "../../shared/resolution";
import type { ResultMetadata } from "../../shared/result-metadata";
import type { UpscaleEngine, UpscaleQuality } from "../../shared/upscale";
export type MediaKind = "image" | "video";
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
export interface ReferenceAsset {
  id: string;
  slot?: string;
  source?: "upload" | "generation";
  /** The gallery item a generated reference came from. */
  galleryItemId?: string;
  name: string;
  thumbnailUrl: string;
  url?: string;
  width: number;
  height: number;
  /** How strongly it guides, where its slot maps a strength; unset keeps the profile's default. */
  strength?: number;
}
export interface GenerationInput extends Record<string, unknown> {
  kind: MediaKind;
  profileId: string;
  prompt: string;
  /** Exact card contributions, so reapplying an edited card can replace what was inserted. */
  cardParts?: Record<
    string,
    {
      kind: CardKind;
      text: string;
      ownsText: boolean;
      cardReferenceIds?: string[];
      selectedReferenceId?: string;
      references?: Pick<ReferenceAsset, "id" | "slot">[];
    }
  >;
  negative: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: string | number;
  count: number;
  denoise?: number;
  fps: number;
  frames: number;
  /** `triggers`: all the LoRA's trigger words (true or unset), none (false) or the ones listed. */
  loras: { name: string; strength: number; enabled: boolean; triggers?: boolean | string[] }[];
  referenceAssets: { slot: string; assetId: string; strength?: number }[];
  referenceDetails?: ReferenceAsset[];
  textEncoder?: string;
  textEncoders?: string[];
  weightDtype?: string;
  /** The size tier; width and height give only the shape where it applies (shared/resolution.ts). */
  resolutionTier?: Resolution;
  /** False makes a silent video where the profile makes sound (`capabilities.sound`). */
  sound?: boolean;
  audioGuide?: { assetId: string; frame?: number };
  /** True draws a transparent background where the profile can (`capabilities.transparent`). */
  transparent?: boolean;
}
export interface MediaItem {
  id: string;
  jobId?: string;
  /** Its place among the job's outputs; a saved result keeps its pending tile's place. */
  index?: number;
  /** The account's number for it, which chats use too (backend/domain/result-numbers.ts). */
  number?: number;
  url: string;
  thumbnailUrl?: string;
  preview?: string;
  type: MediaKind;
  width?: number;
  height?: number;
  status: string;
  prompt?: string;
  negative?: string;
  /** What was typed before the prompt assistant rewrote it as `prompt`. */
  originalPrompt?: string;
  /** The prompt a provider's moderation refused; `prompt` is the assistant's softened retry. */
  refusedPrompt?: string;
  /** What MCP removed from the prompt for the account's Taste exclusions. */
  excluded?: string[];
  /** How the prompt assistant wrote the prompt in the queue: its text model and thinking. */
  writing?: { kind: string; model?: string; thinking?: string };
  /** A few words the text model summarised from the prompt; show it with mediaTitle. */
  title?: string;
  resultMetadata?: ResultMetadata;
  /** What the image shows, from Gallery Captions; older captions have no tags. */
  caption?: { text: string; tags?: string[]; model?: string; at?: string };
  /** The character recorded on a previously checked result. */
  identity?: { characterId: string };
  /** A prompt that would recreate an item made without one (an upload); Recreate uses it. */
  suggestedPrompt?: string;
  /** Self-review against its project's brief (backend/domain/review.ts). */
  review?: Review;
  createdAt?: string;
  galleryAt?: string;
  /** Liked, or disliked and so hidden from the gallery but its Disliked view. */
  rating?: Rating;
  viewed?: true;
  /** An uploaded image or video (references.js), listed under the gallery's Uploads filter. */
  uploaded?: boolean;
  /** Where an imported upload came from: its Reddit post's link and title. */
  source?: { url: string; title: string };
  settings?: Record<string, unknown>;
  model?: string;
  filename?: string;
  /** Why a run failed (backend/failures.js): a headline, what to do and the worker's own words. */
  failure?: { title: string; hint: string; summary: string };
  /** The originating chat and turn recorded when a chat requested this run. */
  chat?: { conversationId: string; turnId?: string };
  /** The saved file's name, for downloads. */
  outputName?: string;
  /**
   * The MCP result set it belongs to: one generate call's id, title and asking client (`source`),
   * the character card it was made with, what the chat said it shows (`context`), and this
   * result's prompt position and own title (`variation`), when the chat gave one.
   */
  resultSet?: {
    id: string;
    title: string;
    index: number;
    variation?: string;
    caption?: string;
    source?: string;
    character?: { id: string; name: string };
    context?: ResultContext;
  };
  dream?: {
    prompt: string;
    why: string;
    brief?: string;
    cardContext?: ResultContext;
    at: string;
    state: "unseen" | "kept" | "discarded";
    decidedAt?: string;
    /** How Dream made it; a clip animates a still or extends a video. */
    arm?: string;
    uncensored?: true;
    /** One side of a comparison: alike but for what `question` asks about. */
    pair?: { id: string; side: 0 | 1 | 2; size?: 3; question: string; label: string };
    projectId?: string;
    /** What fed it, where Dream recorded that. */
    inputs?: DreamInputs;
  };
  /** The result this one was made from, kept from its run (backend/version-sources.js `resultSource`). */
  parentItemId?: string;
  parentJobId?: string;
  /** Made from `parentItemId` but changed too much to be one of its versions (`isVersion`). */
  derived?: true;
  durationMs?: number;
  playbackDurationMs?: number;
  timing?: {
    runMs?: number;
    queueMs?: number;
    setupMs?: number;
    loadMs?: number;
    samplingMs?: number;
    downloadMs?: number;
    finishMs?: number;
    saveMs?: number;
  };
  upscaleActive?: boolean;
  upscale?: {
    engine?: UpscaleEngine;
    withRun?: boolean;
    url?: string;
    thumbnailUrl?: string;
    width?: number;
    height?: number;
    status?: string;
    outputName?: string;
    quality?: UpscaleQuality;
    faceDetail?: boolean;
    scale?: number;
    jobId?: string;
  };
}
export type QueueJob = Omit<SharedQueueJob, "input" | "items" | "outputs"> & {
  input: GenerationInput;
  items: MediaItem[];
  outputs: MediaItem[];
  queuePosition?: number;
  queueWorker?: string;
};
export interface Account {
  id: string;
  username: string;
  role: "administrator" | "user";
  features?: Record<string, boolean>;
  accessProfileId?: string;
  accessProfile?: { name: string } | null;
  disabled?: boolean;
  signInLinked?: boolean;
  /** An administrator may set a new password: the account signs in with one. */
  passwordSignIn?: boolean;
  provider?: string;
  canChangeEmail?: boolean;
  canChangePassword?: boolean;
}
export interface Models {
  /** Each family's display name, from the catalogue. */
  familyLabels?: Record<string, string>;
  profiles: Profile[];
  /** The account's defaults, on the side its Images and Videos preferences choose. */
  defaults?: { imageModel?: string; videoModel?: string };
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

export type Rating = "liked" | "disliked";
