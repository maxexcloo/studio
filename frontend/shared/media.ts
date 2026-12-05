import type { ResultContext } from "./characters.ts";
import type { DreamInputs, DreamPair } from "./dream.ts";
import type { Review } from "./projects.ts";
import type { ResultMetadata } from "./result-metadata.ts";
import type { UpscaleEngine, UpscaleQuality } from "./upscale.ts";

export const imageMimes = ["image/png", "image/jpeg", "image/webp"];
export const mediaMimes = [...imageMimes, "video/mp4", "video/webm"];

/**
 * The longest edge of the viewer's display copy (backend/gallery/thumbnails.ts): a WebP that holds every
 * pixel of a picture no larger, at a fraction of the original's bytes.
 */
export const displayEdge = 2560;

/** Old video records can name only the original; the same address serves a still under /thumb. */
export function videoPosterUrl(url?: string) {
  return url?.startsWith("/comfy/view?") ? url.replace("/comfy/view?", "/comfy/thumb?") : undefined;
}

/** Saved text a result can be recreated from without asking the assistant to describe it. */
export function recreationPrompt(item: {
  prompt?: string;
  suggestedPrompt?: string;
  caption?: { text?: string };
}) {
  return item.prompt?.trim() || item.suggestedPrompt?.trim() || item.caption?.text?.trim() || "";
}

export type MediaKind = "image" | "video";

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
  /** A prompt that would recreate an item made without one (an upload); Recreate uses it. */
  suggestedPrompt?: string;
  /** Self-review against its project's brief (backend/domain/review.ts). */
  review?: Review;
  createdAt?: string;
  galleryAt?: string;
  /** Liked, or disliked and so hidden from the gallery but its Disliked view. */
  rating?: Rating;
  /** A gallery tile that belongs to a saved comparison. */
  compared?: true;
  viewed?: true;
  /** An uploaded image or video (references.ts), listed under the gallery's Uploads filter. */
  uploaded?: boolean;
  /** Where an imported upload came from: its Reddit post's link and title. */
  source?: { url: string; title: string };
  settings?: Record<string, unknown>;
  model?: string;
  filename?: string;
  /** Why a run failed: a headline, what to do and the worker's own words. */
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
    at: string;
    state: "unseen" | "kept" | "discarded" | "draft";
    decidedAt?: string;
    /** How Dream made it; a clip animates a still or extends a video. */
    arm?: string;
    uncensored?: true;
    /** One side of a comparison: alike but for what `question` asks about. */
    pair?: DreamPair;
    projectId?: string;
    /** What fed it, where Dream recorded that. */
    inputs?: DreamInputs;
  };
  /** The result this one was made from, kept from its run (backend/gallery/version-sources.ts `resultSource`). */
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

export type Rating = "liked" | "disliked";
