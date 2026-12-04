import { z } from "zod";

import { maxContextNotes } from "../../shared/characters.ts";
import { compareVariants } from "../../shared/compare.ts";
import { activeLora, maxLoras } from "../../shared/profiles.ts";
import { resolutions, videoResolutions } from "../../shared/resolution.ts";
import { upscaleEngines, upscaleQualities, upscaleTargets } from "../../shared/upscale.ts";
import { maxResultCaption } from "../gallery/records.ts";
import { promptStyleStore } from "../prompting/prompt-styles.ts";
import { logWarning } from "../runtime/crash-log.ts";
import { maxGenerationImages, maxJobsPerCall, mcpGenerationCount } from "./controls.ts";
import { type SetEntry, type createGenerationResults, outputCount } from "./generation-results.ts";
import type { McpMedia } from "./media.ts";
import { tier } from "./models.ts";
import { output } from "./results.ts";

// The animation themes reuse takes (Library › Templates' enabled Animate records), checked at
// call time like tier.
const themeIds = () =>
  promptStyleStore()
    .usable("animate")
    .map((style) => style.id);
const theme = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((value, context) => {
    if (!themeIds().includes(value))
      context.addIssue({ code: "custom", message: `Use one of ${themeIds().join(", ")}` });
  })
  .describe("Animate template ID from models.");
const jobCount = z.number().int().min(1).max(maxJobsPerCall);
const setTitle = z.string().trim().min(1).max(80);
// Kept short in the schema: gallery/records.ts storedResultSet trims what it stores.
const cardContext = z.object({ name: z.string(), description: z.string().optional() });
// Stored on the results, where Studio's prompt writers keep the story's names in follow-ups.
const chatContext = z
  .object({
    character: cardContext.optional(),
    outfit: cardContext.optional(),
    scene: cardContext.optional(),
    series: z.string().optional().describe("Shared theme."),
    notes: z.string().max(maxContextNotes).optional().describe("Series context."),
  })
  .describe("Dream context.");
const promptList = z.array(z.string().trim().min(1)).min(1).max(maxGenerationImages);
export const freshComparisonOptions = z
  .array(
    z.strictObject({
      label: z.string().trim().min(1),
      seed: z.number().int().nonnegative().optional(),
      resolution: z.enum(resolutions).optional(),
      loras: z.record(z.string(), z.number().finite()).optional(),
    }),
  )
  .min(compareVariants.min)
  .max(compareVariants.max);
/** A JSON array sent as one string, or a single prompt. */
const promptListText = z.string().transform((text) => {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [text];
  } catch {
    return [text];
  }
});
export const generateRequest = z.strictObject({
  request: z.string().trim().min(1).max(4000).optional().describe("Latest user wording and total."),
  // Models sometimes send the list as one string; clients reject what the published schema doesn't allow.
  prompts: z
    .union([promptList, promptListText.pipe(promptList)])
    .optional()
    .describe('"N sets of K" uses N prompts and count K.'),
  base: z.string().trim().min(1).optional().describe("Fill {} or append prompts."),
  axis: z.string().trim().min(1).max(40).optional().describe("Compare models at shared seeds."),
  strengths: z
    .union([
      z.literal("sweep"),
      z.array(z.number().finite()).min(compareVariants.min).max(compareVariants.max),
    ])
    .optional()
    .describe("First LoRA strengths. sweep uses Library defaults."),
  options: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("label, seed?, resolution?, loras? (name: strength)."),
  title: setTitle.optional().describe("Shared subject + detail, Title Case. Keep the user's name."),
  titles: z
    .array(setTitle)
    .max(maxGenerationImages)
    .optional()
    .describe("Subject + detail. Keep requested names."),
  captions: z
    .array(z.string().trim().max(maxResultCaption))
    .max(maxGenerationImages)
    .optional()
    .describe("Per prompt or variant."),
  context: chatContext.optional(),
  preview: z.boolean().optional(),
  count: z
    .number()
    .int()
    .min(1)
    .max(maxGenerationImages)
    .optional()
    .describe(
      `Seeds per prompt, default ${mcpGenerationCount}, or the account's default for one prompt.`,
    ),
  kind: z.enum(["image", "video"]).optional(),
  tier: tier.optional(),
  profile_id: z.string().min(1).optional(),
  profile_ids: z
    .array(z.string().min(1))
    .min(1)
    .max(compareVariants.max)
    .optional()
    .describe(`Up to ${maxJobsPerCall}, or ${compareVariants.max} with axis.`),
  each_profile: z.boolean().optional(),
  loras: z
    .array(z.object({ name: z.string().min(1), strength: z.number().finite().optional() }))
    .refine((loras) => loras.filter(activeLora).length <= maxLoras, {
      message: `Pass at most ${maxLoras} enabled LoRAs.`,
    })
    .optional()
    .describe(`Only when asked or clearly wanted. Up to ${maxLoras} enabled. Zero disables.`),
  reference_asset_ids: z
    .array(z.string().min(1))
    .max(16)
    .optional()
    .describe("Asset ID, upload share link, #number or letter."),
  guide_audio_asset_id: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .optional()
    .describe("Song Guide: owned video ID or #ref with audio."),
  guide_frame: z.number().int().optional().describe("Song Guide frame, negative from end."),
  // Owned video IDs or #refs, as clips with their sound or as the sound alone (models notes).
  video_reference_ids: z.array(z.string()).optional(),
  audio_reference_ids: z.array(z.string()).optional(),
  reference_role: z.enum(["edit", "reference"]).optional(),
  mask_asset_id: z.string().trim().min(1).optional().describe("Owned white-on-black PNG."),
  mask_selection: z.enum(["subject", "background"]).optional(),
  // In reference_asset_ids order, where models lists the profile's reference_strengths.
  reference_strengths: z.array(z.number().finite().nullable()).max(16).optional(),
  // One or two saved people by name or id, named as @Name in each prompt (models with include_cards lists them).
  character: z.array(z.string()).max(2).optional(),
  // The user insists on a model that can't hold the character's face (the refusal says so).
  any_model: z.boolean().optional(),
  aspect: z.string().optional(),
  resolution: z
    .enum([...resolutions, ...videoResolutions])
    .optional()
    .describe("Override the model's default size only when requested."),
  length: z.number().positive().optional().describe("Override Studio's usual video length."),
  sound: z.boolean().optional(),
  transparent: z.boolean().optional(),
  steps: z.number().int().positive().max(10000).optional(),
  seed: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER - 4)
    .optional(),
  negative_prompt: z.string().optional(),
  cfg: z.number().finite().optional(),
  denoise: z.number().finite().optional(),
  rebalance: z.string().optional(),
  sampler: z.string().optional(),
  scheduler: z.string().optional(),
  upscale_quality: z.enum(upscaleQualities).optional(),
  face_detail: z.boolean().optional(),
});

export const reuseRequest = {
  ...output,
  job_id: z
    .string()
    .min(1)
    .max(200)
    .describe("Number (#12), option (B), job ID or upload: for upscale. Never all."),
  mode: z.enum(["again", "animate", "compare", "extend", "reference", "upscale"]).default("again"),
  frame_ms: z.number().int().nonnegative().optional().describe("Frame in ms. Default last."),
  request: z.string().trim().min(1).max(2000).optional(),
  prompt: z.string().trim().min(1).optional(),
  tier: tier.optional(),
  profile_id: z.string().min(1).optional(),
  preserve_seed: z.boolean().default(false),
  count: jobCount.optional(),
  theme: theme.optional(),
  length: z.number().optional(),
  runs_on: z.enum(["local", "cloud"]).optional(),
  upscale_engine: z.enum(Object.keys(upscaleEngines)).optional(),
  upscale_quality: z.enum(upscaleQualities).optional(),
  upscale_target: z.literal([0, ...upscaleTargets]).optional(),
  face_detail: z.boolean().optional(),
  title: setTitle.optional(),
  only: z.enum(["failed", "disliked"]).optional(),
  add: z.string().trim().optional(),
  swap: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
};

/** JSON with sorted keys and undefined left out, so equal arguments give equal text. */
export const stableJson = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .filter((name) => item[name] !== undefined)
            .map((name) => [name, item[name]]),
        )
      : item,
  );

export type GenerateInput = z.output<typeof generateRequest>;

export type AcceptedGeneration = { entries: SetEntry[]; set: number };
type Reply = { content: unknown[] };
type RecentGeneration = { at: number | null; reply: Promise<Reply> };

const turnImages = new Map<string, number>();
const turnGenerates = new Map<string, Promise<void>>();

export function createGenerateRequest({
  media,
  owner,
  refs,
  conversation,
  turn,
  generateDedupeMs,
  recentGenerates,
  generateOnce,
  recordSet,
  interrupted,
}: Pick<ReturnType<typeof createGenerationResults>, "recordSet" | "interrupted"> & {
  media: McpMedia;
  owner: string;
  refs: string;
  conversation: string;
  turn?: string;
  generateDedupeMs: number;
  recentGenerates: Map<string, RecentGeneration>;
  generateOnce(
    input: GenerateInput,
    signal: AbortSignal | undefined,
    accepted: AcceptedGeneration,
  ): Promise<Reply>;
}) {
  const turnKey = JSON.stringify([owner, conversation, turn]);
  const queuedInTurn = () => turnImages.get(turnKey) || 0;
  const run = (input: GenerateInput, signal?: AbortSignal) => {
    if (turn && !input.request) throw new Error("Pass the user's latest message as request.");
    // Identical calls share pending work and its reply for two minutes after it settles.
    // A transport retry cannot queue another set; later or different requests queue anew.
    const now = Date.now();
    for (const [key, entry] of recentGenerates)
      if (entry.at !== null && now - entry.at > generateDedupeMs) recentGenerates.delete(key);
    const key = `${refs || owner}\n${turn || ""}\n${stableJson(input)}`;
    const earlier = generateDedupeMs > 0 ? recentGenerates.get(key) : null;
    if (earlier) return earlier.reply;
    const accepted: AcceptedGeneration = { entries: [], set: 0 };
    const prior = turn ? turnGenerates.get(turnKey) : undefined;
    const reply = Promise.resolve(prior)
      .then(() => {
        signal?.throwIfAborted();
        return generateOnce(input, signal, accepted);
      })
      .catch((error) => {
        if (!accepted.entries.length) throw error;
        // Delivery can fail after admission (an aborted ETA probe, or a later model's refusal).
        // Keep the accepted jobs as the deduplicated reply so a retry cannot queue them again.
        const number = accepted.set || recordSet(accepted.entries);
        return interrupted(accepted.entries, number, error);
      });
    const entry: RecentGeneration = { at: null, reply };
    recentGenerates.set(key, entry);
    const settled = reply.then(
      () => {
        entry.at = Date.now();
        const images = outputCount(accepted.entries.flatMap(({ queued }) => queued.jobs));
        if (turn && images) {
          const total = queuedInTurn() + images;
          turnImages.delete(turnKey);
          if (turnImages.size >= 1000) turnImages.delete(turnImages.keys().next().value!);
          turnImages.set(turnKey, total);
        }
        // The chat's context, kept for Dream (Settings › Taste › Chat Notes) with the results it came with.
        const text = [input.context?.series, input.context?.notes]
          .filter(Boolean)
          .join(": ")
          .slice(0, maxContextNotes);
        const results = accepted.entries.flatMap(({ queued }) =>
          (queued.jobs || []).map((job) => job.job_id),
        );
        if (text && results.length)
          media
            .request(
              "POST",
              "/api/dream/notes",
              {
                text,
                chat: conversation,
                results,
                card: accepted.entries[0].plan.result_set?.character?.id,
              },
              owner,
            )
            .catch((error) =>
              logWarning("MCP could not save Dream chat context", {
                status: Number.isInteger(error?.status) ? error.status : undefined,
                results: results.length,
              }),
            );
      },
      () => {
        if (recentGenerates.get(key) === entry) recentGenerates.delete(key);
      },
    );
    if (turn) {
      turnGenerates.set(turnKey, settled);
      const release = () => {
        if (turnGenerates.get(turnKey) === settled) turnGenerates.delete(turnKey);
      };
      void settled.then(release, release);
    }
    return reply;
  };
  return { run, queuedInTurn };
}
