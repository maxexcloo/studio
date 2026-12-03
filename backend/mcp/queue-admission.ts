import crypto from "node:crypto";

import sharp from "sharp";

import type { MediaItem } from "../../frontend/src/types.ts";
import {
  isCloudVideoProfile,
  pictureSlots,
  profileBackendLabels,
  slotMedia,
  withReferenceMode,
} from "../../shared/profiles.ts";
import {
  decodesTiled,
  maxImageCount,
  profileStartingSize,
  selectedResolution,
  withResolution,
} from "../../shared/resolution.ts";
import { maxMaskBytes } from "../comfy/inpaint.ts";
import { customImageBatchSize } from "../custom-workflows.ts";
import { profileAspectSize } from "../domain/generation-defaults.ts";
import { families } from "../family-catalogue.ts";
import type { ModelProfile } from "../model/models.ts";
import {
  assertAdjustable,
  fitSize,
  maxGenerationImages,
  maxJobsPerCall,
  mcpGenerationCount,
  prepareLoras,
  savedVideoLength,
  varyLoras,
} from "./controls.js";
import type { GenerateInput } from "./generation-requests.ts";
import type { CheckSubmission, QueuePlan, QueuedSubmission } from "./generation-results.ts";
import type { McpMedia } from "./media.js";

type QueueRecord = Record<string, unknown> & {
  assistant?: unknown;
  conversation?: string;
  turn?: string;
  excluded?: Record<string, string[]>;
  parentItemId?: string;
  recreateLabels?: string[];
  request?: string;
};
type QueueRequest = Omit<GenerateInput, "resolution" | "titles" | "captions"> &
  QueuePlan & {
    comparison?: boolean;
    resolution?: string;
    reference_slots?: string[];
    result_set?: QueuePlan["result_set"] & { first?: number };
    write?: { animate?: Record<string, unknown> };
  };
type QueueMedia = Pick<
  McpMedia,
  | "call"
  | "checkCloudJobs"
  | "cloudPause"
  | "enqueuePhase"
  | "handle"
  | "loraInfos"
  | "noteCloudRefusal"
  | "noteNumbers"
  | "own"
  | "profiles"
  | "recordPrompt"
  | "referenceFrame"
  | "request"
  | "rows"
  | "runEstimate"
  | "runProfile"
>;
type Admission = { jobId?: string; items?: MediaItem[]; comparisonId?: string };

export const cloudQuotaMessage = "Cloud video unavailable (quota).";

/** Refuses prompts × count over `max` (the schemas cap each alone), saying how to split. */
export function assertJobCount(prompts = 1, count = 1, max = maxJobsPerCall) {
  if (prompts * count > max) {
    const fix =
      count > 1
        ? `For ${prompts} different images, pass the ${prompts} prompts without count, or split them into calls whose prompts × count is at most ${max}.`
        : `Pass count ${max} or less.`;
    throw new Error(
      `count is images per prompt, so ${prompts} prompts × count ${count} would queue ${prompts * count} images; one call queues at most ${max}. ${fix}`,
    );
  }
}
/**
 * Queues one job per prompt and count. `record` keeps the user's request and exact source result.
 */
export async function enqueueGeneration(
  this: QueueMedia,
  owner: string,
  request: QueueRequest,
  scope = "",
  record: QueueRecord = {},
  queueSet: string = crypto.randomUUID(),
  validate?: CheckSubmission | null,
): Promise<QueuedSubmission> {
  const chosen = (await this.profiles("all", owner)).find((item) => item.id === request.profile_id);
  if (!chosen) throw new Error("Choose a ready profile from models.");
  let profile: ModelProfile = this.runProfile(chosen, {
    references: Boolean(
      request.reference_asset_ids?.length ||
      request.video_reference_ids?.length ||
      request.audio_reference_ids?.length,
    ),
    loras: Boolean(request.loras?.length),
  });
  const cloud = isCloudVideoProfile(profile);
  if (cloud) await this.checkCloudJobs();
  if (cloud && this.cloudPause())
    throw new Error(
      `${cloudQuotaMessage} The cloud provider refused recent jobs, so Studio queues no cloud video for about ${this.cloudPause()} more minute${this.cloudPause() > 1 ? "s" : ""}. Tell the user video needs the local video worker until the quota returns.`,
    );
  if (request.reference_asset_ids?.length) profile = withReferenceMode(profile);
  const {
    controls: adjustable,
    args: adjusted,
    ignored: skipped,
  } = assertAdjustable(profile, request);
  const args = adjusted as QueueRequest & { profile_id: string; prompts: string[] };
  const {
    profile_id,
    prompts,
    // One generate call's result set ({ id, title, source }) and each prompt's own title, in order.
    result_set,
    titles = [],
    captions = [],
    // With `write` ({ animate }), every job writes its motion prompt as its first stage (prompt-animate.ts).
    write,
    loras = [],
    reference_asset_ids = [],
    video_reference_ids = [],
    audio_reference_ids = [],
    reference_role,
    reference_strengths = [],
    mask_asset_id,
    mask_selection,
    guide_audio_asset_id,
    guide_frame,
    // Set by generate only, never by a caller: the slot each reference fills, by place.
    reference_slots = [],
    count = mcpGenerationCount,
    seed,
    negative_prompt,
    cfg,
    denoise,
    rebalance,
    sampler,
    scheduler,
    upscale_quality,
    face_detail = false,
    resolution,
  } = args;
  const controls: Record<string, unknown> = {};
  if (negative_prompt !== undefined && adjustable.negative_prompt)
    controls.negative = negative_prompt;
  for (const [key, value] of Object.entries({ cfg, denoise, rebalance, sampler, scheduler }))
    if (value !== undefined) controls[key] = value;
  // Names resolve to the profile's files and take their recommended strength unless one is given.
  const infos = loras.length ? await this.loraInfos(owner) : {};
  const loraNotes: string[] = [];
  const stack = loras.length ? prepareLoras(profile, infos, loras, loraNotes) : [];
  // What the submission changed or left out, said before anything else in the reply.
  const changes: (string | void)[] = [skipped, ...loraNotes];
  const allSlots = profile.mediaInputs || [];
  const slots = pictureSlots(allSlots);
  // Each reference fills the slot at its place, unless generate placed it (a character's image
  // goes to an Identity slot).
  const placed = reference_asset_ids.map((id, index) => ({
    slot: reference_slots[index] || slots[index]?.id,
    assetId: id,
    ...(Number.isFinite(reference_strengths[index])
      ? { strength: reference_strengths[index] }
      : {}),
  }));
  if (reference_asset_ids.length > slots.length)
    throw new Error(
      `${profile.label || profile.id}${profile.backend ? ` on ${profileBackendLabels[profile.backend] || profile.backend}` : ""} takes ${slots.length ? `at most ${slots.length}` : "no"} reference${slots.length === 1 ? "" : "s"}; pass ${slots.length ? `${slots.length} or fewer` : "none"}.`,
    );
  // Video and audio slots take Gallery videos (generate checked them), in slot order.
  for (const [kind, ids] of [
    ["video", video_reference_ids],
    ["audio", audio_reference_ids],
  ] as const) {
    const open = allSlots.filter((slot) => slotMedia(slot) === kind);
    if (ids.length > open.length)
      throw new Error(
        `${profile.label || profile.id} takes ${open.length ? `at most ${open.length}` : "no"} ${kind} reference${open.length === 1 ? "" : "s"}.`,
      );
    placed.push(...ids.map((id, index) => ({ slot: open[index].id, assetId: id })));
  }
  if (allSlots.some((slot) => slot.required && !placed.some((item) => item.slot === slot.id)))
    throw new Error("Supply the references required by this profile.");
  for (const id of reference_asset_ids) this.own(owner, id, "assets");
  if (reference_role !== undefined) {
    if (!reference_asset_ids.length || profile.aspectPolicy !== "reference")
      throw new Error(
        "Edit or Reference requires references on a profile framed by its reference.",
      );
    controls.referenceRole = reference_role;
  }
  if (upscale_quality) {
    if (profile.kind !== "image") throw new Error("Smart upscale requires an image profile.");
    controls.autoUpscale = { quality: upscale_quality, faceDetail: face_detail };
  } else if (face_detail) throw new Error("Choose upscale_quality to enable face_detail.");
  const runs = count;
  assertJobCount(
    prompts.length,
    runs,
    profile.kind === "image" ? maxGenerationImages : maxJobsPerCall,
  );
  // Track each provider-sized run here, since admission reports only the first of a split Count.
  const batch =
    (profile.capabilities?.batch ?? profile.capabilities?.variations ?? profile.kind === "image")
      ? Math.min(
          (profile.kind === "image" &&
            customImageBatchSize({
              profileId: profile_id,
              profileBackend: profile.backend,
              referenceAssets: placed,
            })) ||
            maxImageCount,
          profile.constraints?.count?.max ?? maxImageCount,
          maxImageCount,
        )
      : 1;
  const { resolution: startingResolution } = profileStartingSize(profile);
  const body: Parameters<CheckSubmission>[1] = {
    ...profile.defaults,
    ...profileAspectSize(profile),
    ...(startingResolution && { resolution: startingResolution }),
    ...savedVideoLength(profile, profile.videoPreference?.videoSeconds),
    // Smart upscale only when the call asked for it, never from a profile default.
    autoUpscale: null,
    ...controls,
    ...(record.assistant ? { assistant: record.assistant } : {}),
    ...(record.conversation
      ? {
          chat: {
            conversationId: record.conversation,
            ...(record.turn ? { turnId: record.turn } : {}),
          },
        }
      : {}),
    kind: profile.kind,
    profileId: profile_id,
    ...(profile.backend ? { profileBackend: profile.backend } : {}),
    model: profile.model,
    workflow: profile.workflow,
    loras: stack.map(({ fixed: _fixed, ...adapter }) => ({ ...adapter, enabled: true })),
    referenceAssets: placed,
    ...(guide_audio_asset_id !== undefined
      ? {
          audioGuide: {
            assetId: guide_audio_asset_id,
            ...(guide_frame === undefined ? {} : { frame: guide_frame }),
          },
        }
      : {}),
  };
  // Explicit sizes and lengths take precedence over the starting defaults.
  for (const key of [
    "width",
    "height",
    "steps",
    "duration",
    "frames",
    "fps",
    "sound",
    "transparent",
  ] as const)
    if (args[key] !== undefined) Object.assign(body, { [key]: args[key] });
  // A profile framed by its reference draws at the primary reference's proportions, as the
  // composer does, unless that reference only guides (reference_role "reference").
  if (
    reference_asset_ids.length &&
    profile.aspectPolicy === "reference" &&
    reference_role !== "reference"
  ) {
    const primary = slots.find((slot) => slot.role === "start") || slots[0];
    const id = placed.find((item) => item.slot === primary?.id)?.assetId;
    if (id) Object.assign(body, await this.referenceFrame(owner, profile, id));
  }
  if (profile.options?.resolutions?.length && resolution) body.resolution = resolution;
  else body.resolutionTier = resolution || selectedResolution(body, profile);
  Object.assign(body, withResolution(body, profile));
  const fitted = profile.kind === "image" && fitSize(profile, body.width, body.height);
  if (fitted) {
    changes.push(
      `${body.width}×${body.height} is past ${profile.label || profile.id}'s limit, so it ran ${fitted.width}×${fitted.height}.`,
    );
    Object.assign(body, fitted);
  }
  // Plain img2img samples at its staged reference's size (generation-routes.ts), which the gallery records.
  const family = families[profile.family];
  if (reference_asset_ids.length && family?.img2img && !family.references)
    changes.push(`Its reference sets the size, so it won't draw ${body.width}×${body.height}.`);
  // A project's check may refuse, or keep the body to its constraints and say what changed.
  changes.push(validate?.(profile, body));
  if (mask_asset_id) {
    this.own(owner, mask_asset_id, "assets");
    const { content, mime } = await this.call(
      "GET",
      `/api/reference-assets/${encodeURIComponent(mask_asset_id)}/media`,
      undefined,
      owner,
    );
    if (mime !== "image/png") throw new Error("Upload the mask as a PNG.");
    if (content.length > maxMaskBytes) throw new Error("The painted mask is too large.");
    body.inpaint = { mask: `data:image/png;base64,${content.toString("base64")}` };
  } else if (mask_selection) {
    const { content } = await this.call(
      "POST",
      `/api/reference-assets/${encodeURIComponent(placed[0].assetId)}/subject-mask`,
      undefined,
      owner,
    );
    const mask =
      mask_selection === "background"
        ? await sharp(content).negate({ alpha: false }).png().toBuffer()
        : content;
    body.inpaint = { mask: `data:image/png;base64,${mask.toString("base64")}` };
  }
  const ignored = changes.filter(Boolean).join(" ");
  if (decodesTiled(profile.kind, body.width, body.height)) body.tiledDecode = true;
  const writing = write?.animate ? { kind: "animate", ...write.animate } : null;
  const vary = result_set && !request.comparison && stack.some((lora) => !lora.fixed);
  // How long the set should take, asked alongside submission; it never holds up or fails the set.
  const estimate = this.runEstimate(
    owner,
    { ...body, count: Math.min(batch, runs), family: profile.family },
    prompts.length * Math.ceil(runs / batch),
  );
  // A call owns the enqueue phase until its whole set is acknowledged, even across MCP clients.
  // Preparation and result waiting remain independent; a refused or uncertain set releases the next.
  const previous = this.enqueuePhase;
  let release!: () => void;
  this.enqueuePhase = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    const queued: QueuedSubmission["jobs"] = [];
    const batches = prompts.map(() => crypto.randomUUID());
    let images = 0;
    let comparison: string | undefined;
    for (const [position, prompt] of prompts.entries())
      for (let done = 0; done < runs; done += batch) {
        const size = Math.min(batch, runs - done);
        const id = done ? crypto.randomUUID() : batches[position];
        // A prompt written in the queue is not known yet; its outputs carry it.
        const ran = writing ? undefined : prompt;
        const resultSet = result_set && {
          ...result_set,
          // A later batch of the set (generate) continues its numbering.
          index: (result_set.first ?? 0) + position,
          ...(titles[position] ? { variation: titles[position] } : {}),
          ...(captions[position] ? { caption: captions[position] } : {}),
        };
        try {
          // Persist the client id before dispatch, so a failed call cannot lose job ownership.
          this.rows.setJobOwner(id, owner);
          const input = {
            ...body,
            clientJobId: id,
            ...(resultSet ? { resultSet } : {}),
            prompt: ran ?? "",
            ...(vary
              ? {
                  loras: varyLoras(stack, infos, (result_set.first ?? 0) + position).map(
                    (lora: (typeof stack)[number]) => ({
                      ...lora,
                      enabled: true,
                    }),
                  ),
                }
              : {}),
            ...(writing ? { writing } : {}),
            // What Studio removed from this prompt for the account's Taste exclusions.
            ...(record.excluded?.[prompt] ? { excluded: record.excluded[prompt] } : {}),
            count: size,
            seed: seed === undefined ? "" : String(seed + images),
          };
          const result: Admission = record.recreateLabels
            ? await this.request(
                "POST",
                "/api/comparisons/recreate",
                { itemId: record.parentItemId, input, labels: record.recreateLabels },
                owner,
              ).then(
                ({
                  id: comparisonId,
                  variants: [, variant],
                }: {
                  id: string;
                  variants: { jobId: string; item: MediaItem }[];
                }) => ({
                  jobId: variant.jobId,
                  items: [variant.item],
                  comparisonId,
                }),
              )
            : await this.request(
                "POST",
                "/api/generate",
                {
                  ...input,
                  queueSet,
                  ...(runs > batch ? { queueBatch: batches[position] } : {}),
                  ...(record.parentItemId ? { parentItemId: record.parentItemId } : {}),
                },
                owner,
              );
          if (result.comparisonId) comparison = result.comparisonId;
          if (!result.jobId) throw new Error("Studio did not return a job ID.");
          if (![undefined, owner].includes(this.rows.jobOwner(result.jobId)))
            throw new Error("Studio returned a job owned by another account.");
          this.rows.setJobOwner(result.jobId, owner);
          this.noteNumbers(result.items || []);
          // The chat's part in the prompt (RewritePrompt's preset, chosen SuggestLoras picks) stays with the job on disk.
          this.recordPrompt(result.jobId, {
            ...(ran ? { prompt: ran } : {}),
            set: queueSet,
            ...(resultSet ? { resultSet } : {}),
            ...(record.request ? { request: record.request } : {}),
            ...(record.assistant ? { assistant: record.assistant } : {}),
            ...(record.conversation ? { chat: record.conversation } : {}),
            ...(record.turn ? { turn: record.turn } : {}),
            kind: profile.kind,
          });
          queued.push({
            job_id: result.jobId,
            prompt_index: position,
            ...this.handle(owner, scope, result.jobId),
            ...(ran ? { prompt: ran } : {}),
            ...(size > 1 ? { images: size } : {}),
          });
          images += size;
        } catch (error) {
          if (cloud && error instanceof Error && this.noteCloudRefusal(error.message))
            error.message = `${cloudQuotaMessage} ${error.message}`;
          // The studio's reason tells the agent why the rest did not queue.
          if (queued.length)
            return {
              status: "partially_queued",
              jobs: queued,
              error: `Further submission failed; retain returned jobs before retrying. ${error instanceof Error ? error.message : String(error)}`,
              ...(ignored ? { ignored } : {}),
            };
          throw error;
        }
      }
    return {
      status: "queued",
      jobs: queued,
      ...(comparison ? { comparison } : {}),
      estimate: await estimate,
      ...(ignored ? { ignored } : {}),
    };
  } finally {
    release();
  }
}
