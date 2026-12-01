// MCP's tools that choose a model and queue work: models, generate and reuse.
import crypto from "node:crypto";

import { z } from "zod";

import {
  cardImageNote,
  cardImageSlots,
  characterImages,
  characterProfiles,
  characterTraits,
  composePrompt,
  editsReferences,
  identitySlot,
  keepsCharacterFaces,
  keepsIdentity,
  maxCardDescription,
  maxCardName,
  maxCharacterAge,
  maxCharacterTrait,
  maxContextNotes,
  maxNewCharacters,
  minCharacterAge,
  sceneShot,
  startImageSlot,
  withCharacter,
} from "../../shared/characters.ts";
import { compareVariants, letter } from "../../shared/compare.ts";
import {
  activeLora,
  isCloudProfile,
  loraStrengthSweep,
  maxLoras,
  pictureSlots,
  profileBackendLabels,
  slotMedia,
} from "../../shared/profiles.ts";
import { projectRangeInputs } from "../../shared/projects.ts";
import { resolutions, videoResolutions } from "../../shared/resolution.ts";
import { promptWords, shortTitle } from "../../shared/titles.ts";
import { upscaleEngines, upscaleQualities, upscaleTargets } from "../../shared/upscale.ts";
import { logWarning } from "../crash-log.js";
import { maxResultCaption } from "../gallery/records.js";
import { profileAspectSize } from "../generation-defaults.js";
import { recommendedNegative } from "../lora/prompts.js";
import { savedDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { promptStyleStore } from "../prompt-styles.js";
import {
  assertAdjustable,
  maxGenerationImages,
  maxJobsPerCall,
  maxSplitJobs,
  mcpControls,
  mcpGenerationCount,
  prepareLoras,
  videoLength,
} from "./controls.js";
import { findCard } from "./manage.js";
import { aboutTime, assertJobCount, mcpJson, readyIn, scopeMarkdown, setItems } from "./media.js";
import { namedInTier, referenceCount, registerModelTool, tier } from "./models.js";
import {
  accountExclusions,
  assertAvoided,
  assertProjectReuse,
  briefLine,
  descriptiveResultTitle,
  descriptiveSetTitle,
  keptChoices,
  projectArgs,
  projectFit,
  projectTargets,
  withoutTasteExclusions,
} from "./project.js";
import {
  exactPromptInstructions,
  fullBodyPerson,
  promptListProblem,
  requestedCount,
} from "./prompt-checks.js";
import { compactGuide } from "./prompting.js";
import { uploadResultPrefix } from "./reference-uploads.js";
import { output, shortPrompt } from "./results.js";
import {
  asksForCloud,
  chooseProfile,
  localUnlessAsked,
  profileFromRequest,
  profilesForTier,
  tierOf,
  waitingNote,
  workerState,
} from "./tiers.js";

// A preview's prompts wait this long for the user's go-ahead.
const previewMs = 30 * 60 * 1000;
/** JSON with sorted keys and undefined left out, so equal arguments give equal text. */
const stableJson = (value) =>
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
/** A run's size: the shape the chat named, else the profile's starting canvas. */
const runSize = (profile, aspect) => profileAspectSize(profile, aspect ? { aspect } : {});
/** Name a varied set from two of its subjects when the chat did not give it an overall name. */
function setTitleForPrompts(prompts, titles) {
  const subjects = [
    ...new Set(
      prompts
        .map((prompt, index) => descriptiveSetTitle(titles?.[index]) || promptWords(prompt))
        .filter(Boolean),
    ),
  ];
  if (subjects.length < 2) return subjects[0];
  const combined = subjects
    .slice(0, 2)
    .map((subject) => shortTitle(subject, 4))
    .join(" & ");
  return combined.length <= 80 ? combined : subjects[0];
}

const jobCount = z.number().int().min(1).max(maxJobsPerCall);
/** How many images each chat turn has queued towards the user's requested count. */
const turnImages = new Map();
const turnGenerates = new Map();
const outputCount = (jobs) => jobs.reduce((total, job) => total + (job.images || 1), 0);
const setTitle = z.string().trim().min(1).max(80);
// Kept short in the schema: gallery/records.js storedResultSet trims what it stores.
const cardContext = z.object({ name: z.string(), description: z.string().optional() });
// Stored on the results, where Studio offers to save the character, outfit and scene as cards.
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
const freshComparisonOptions = z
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
// LibreChat summarises long chats, dropping a guide sent early, so generate sends it again after this many
// generates or minutes on the same model; a compact guide costs about as much context as one reply.
const guideResendGenerates = 8;
const guideResendMs = 30 * 60_000;
const maxGuideKeys = 4096;

/**
 * Which guides each conversation has been sent, in the runtime store so a rollout or another
 * replica doesn't resend them. `due` counts a use and reports whether the guide is due; it reads
 * and writes synchronously, so concurrent calls attach a guide once.
 */
export function createGuideLog({ dataDir }) {
  const all = () => savedDocument(dataDir, "mcp-guides") ?? {};
  const save = (saved) => {
    const keys = Object.keys(saved);
    for (const old of keys.slice(0, Math.max(0, keys.length - maxGuideKeys))) delete saved[old];
    writeRuntimeDocument(dataDir, "mcp-guides", saved);
  };
  return {
    due(key) {
      const saved = all();
      const sent = saved[key];
      if (sent && sent.uses < guideResendGenerates && Date.now() - sent.at < guideResendMs) {
        sent.uses++;
        save(saved);
        return false;
      }
      delete saved[key];
      saved[key] = { at: Date.now(), uses: 1 };
      save(saved);
      return true;
    },
    forget(key) {
      const saved = all();
      delete saved[key];
      save(saved);
    },
  };
}
/** Registers models, generate and reuse; returns namedInTier for the assistant tools' profile lookup. */
export function registerGenerateTools({
  tool,
  server,
  media,
  actor,
  resolveOutput,
  referenceAsset,
  publicUrl,
  generateDedupeMs,
  reviewedGuides,
  recentGenerates,
  previews,
  chatAssistant,
  chatChoices,
  preferences = () => ({}),
}) {
  const { owner, refs, conversation, turn } = actor;
  const turnKey = JSON.stringify([owner, conversation, turn]);
  // A guide goes to each conversation (each MCP session without a conversation header, else the account).
  const guideKey = (profileId) => JSON.stringify([refs, profileId]);
  const review = (profileId) => reviewedGuides.due(guideKey(profileId));
  /** What to say about a queued profile whose worker isn't running; Cloud only as a suggestion the account can take. */
  const waiting = async (profile) =>
    workerState[profile.availability]
      ? waitingNote(profile, (await media.profiles(profile.kind, owner)).some(isCloudProfile))
      : "";
  /** A submission's reply: finished markdown when every job ends within the wait, otherwise result links for the queued jobs, which end the agent's turn. */
  // What a submission left out (media.queue), said before anything else so the chat can tell the user.
  const ignoredNote = (submission) => (submission.ignored ? `${submission.ignored} ` : "");
  // `chosen`: what picked the model, "request" (this call), "chat" (kept from an earlier call),
  // "project" (the chat's project allows only it) or "studio" (its automatic pick).
  const respond = async (
    submission,
    profile,
    signal,
    guide = "",
    promptSource = "exact",
    note = "",
    chosen = "",
  ) => {
    const label = profile.label || profile.id;
    // Iterations that rebuild a whole generate call drift from the result; reuse keeps its settings.
    const followUp = `To change or animate one later, call reuse with its ref (such as "${submission.jobs[0]?.ref || "result 1"}") and its full prompt revised (status shows it).`;
    const {
      ends: [endsAt],
      ahead,
    } = await media.finishTimes(owner, [submission], { signal });
    const left = endsAt === null ? 0 : Math.max(0, endsAt - Date.now());
    const accepted = outputCount(submission.jobs);
    const resultCount = `${accepted} ${profile.kind || "image"}${accepted === 1 ? "" : "s"}`;
    const structured = {
      status: submission.status,
      accepted,
      profile: {
        id: profile.id,
        label,
        tier: tierOf(profile),
        ...(isCloudProfile(profile) ? { remote: true } : {}),
        ...(chosen ? { chosen } : {}),
      },
      prompt_source: promptSource,
      ...(left ? { eta_seconds: Math.round(left / 1000) } : {}),
      ...(ahead === undefined ? {} : { jobs_ahead: ahead }),
      jobs: submission.jobs.map(({ job_id, ref, link, status, images }) => ({
        job_id,
        ref,
        link,
        ...(status ? { status } : {}),
        ...(images ? { images } : {}),
      })),
    };
    // The profile's guide follows its first use in a conversation, so the agent applies it to later prompts.
    const extra = guide
      ? [
          {
            type: "text",
            text: `Prompting guide for ${label} (its essentials; models with full_guide has pitfalls and examples); apply it to later prompts: ${guide}`,
          },
        ]
      : [];
    const links = media.scopeLinks(
      owner,
      profile.kind,
      submission.jobs.map(({ job_id }) => job_id),
      conversation,
    );
    const compare = submission.comparison
      ? `${publicUrl}/compare/${encodeURIComponent(submission.comparison)}`
      : "";
    const shown =
      submission.jobs.length > maxSplitJobs && links.set
        ? submission.jobs.slice(0, maxJobsPerCall)
        : submission.jobs;
    const pending = [
      ...(compare ? [`[Compare Side by Side](${compare})`] : []),
      ...shown.map(
        ({ ref, link, images }) =>
          `[${ref[0].toUpperCase()}${ref.slice(1)}](${link})${images ? ` (${images} images)` : ""}`,
      ),
      ...(shown.length < submission.jobs.length ? ["Open This Set for all results"] : []),
      scopeMarkdown(links, profile.kind),
    ].join(" · ");
    const message =
      submission.status === "queued"
        ? `Queued on ${label}${readyIn(left, ahead)}. ${ignoredNote(submission)}${note}${await waiting(profile)}Studio accepted ${resultCount} in this batch. Queue any further requested batches, then share the links. Call result only if asked. Never poll or resubmit. ${followUp}`
        : `${submission.error} ${ignoredNote(submission)}${note}Studio accepted ${resultCount} in this batch. Share the links; never resubmit.`;
    return {
      content: [{ type: "text", text: `${message}\n\n${pending}` }, ...extra],
      structuredContent: {
        ...structured,
        links,
        ...(compare ? { compare } : {}),
        ...(submission.error ? { error: submission.error } : {}),
      },
    };
  };
  /**
   * `compareVariants` single-image sets become one labelled side-by-side page (/compare/:id), or "" when the run
   * doesn't fit one (videos, several images per model, a refused set) or the comparison can't be saved.
   * A one-thing comparison (`axis`) letters its options, which the chat's "B" then picks (variants).
   */
  const comparisonOf = async (sets, { axis, project, title, offer = true } = {}) => {
    const jobs = sets.map(({ queued }) => queued.jobs || []);
    if (
      sets.length < compareVariants.min ||
      sets.length > compareVariants.max ||
      sets.some(({ profile, queued }) => profile.kind === "video" || queued.error) ||
      jobs.some((list) => list.length !== 1)
    )
      return "";
    try {
      const labels = sets.map(({ profile, label }, index) =>
        `${axis ? `${letter(index)} · ` : ""}${label || profile.label || profile.id}`.slice(0, 80),
      );
      const { id = "" } = await media.request(
        "POST",
        "/api/comparisons",
        {
          jobIds: jobs.map(([job]) => job.job_id),
          labels,
          ...(axis ? { axis } : {}),
          ...(title ? { title } : {}),
          ...(axis && project ? { projectId: project.id } : {}),
        },
        owner,
      );
      if (id && axis && offer)
        media.offer(
          owner,
          refs,
          id,
          jobs.map(([job]) => job.job_id),
        );
      return id && `${publicUrl}/compare/${id}`;
    } catch {
      return "";
    }
  };
  /** Several models' sets as one reply: a line of result links per model with its expected wait, without waiting for any. */
  const respondSets = async (sets, note = "", signal, compare = "", axis = "", comparisons) => {
    const link = ({ ref, link: url }) => `[${ref[0].toUpperCase()}${ref.slice(1)}](${url})`;
    const now = Date.now();
    const left = (
      await media.finishTimes(
        owner,
        sets.map(({ queued }) => queued),
        { signal },
      )
    ).ends.map((endsAt) => (endsAt === null ? 0 : Math.max(0, endsAt - now)));
    const lines = sets.map(
      ({ profile, label, queued }, index) =>
        `${axis ? `${letter(index)} · ` : ""}${label || profile.label || profile.id}: ${queued.error || queued.jobs.map(link).join(" · ")}${left[index] ? ` (${aboutTime(left[index])})` : ""}${queued.ignored ? ` ${queued.ignored}` : ""}`,
    );
    const kind = sets[0].profile.kind;
    const links = media.scopeLinks(
      owner,
      kind,
      sets.flatMap(({ queued }) => queued.jobs.map(({ job_id }) => job_id)),
      conversation,
    );
    const first = sets.find(({ queued }) => queued.jobs?.length)?.queued.jobs[0].ref || "result 1";
    const waits = [...new Set(await Promise.all(sets.map(({ profile }) => waiting(profile))))].join(
      "",
    );
    const saved = comparisons?.filter(({ link }) => link);
    const comparisonLinks = saved?.map(({ title, link }) => `[${title}](${link})`).join("\n");
    const intro = comparisons
      ? `Saved ${saved.length} of ${comparisons.length} requested side-by-side comparisons. ${saved.length < comparisons.length ? "Some queued images do not have a comparison. Share that separately and do not resubmit them. " : ""}Share the comparison links below.`
      : axis && compare
        ? `Queued options A–${letter(sets.length - 1)} varying ${axis} at one seed; the user picks a letter (variants pick).`
        : axis
          ? "Images were queued, but the side-by-side comparison could not be saved. Do not claim a comparison exists or resubmit the jobs."
          : `Queued ${sets.length} sets, one per model.`;
    return {
      content: [
        {
          type: "text",
          text: `${intro} ${note}${waits}Queue any further requested batches, then share the links below. Call result only if asked. Never poll or resubmit. To change or animate one later, call reuse with its ref (such as "${first}") and its full prompt revised (status shows it).${compare ? " Share the side-by-side comparison link first." : ""}\n\n${comparisonLinks ? `${comparisonLinks}\n\n` : ""}${compare ? `[Compare Side by Side](${compare})\n` : ""}${comparisons && saved.length === comparisons.length ? "" : `${lines.join("\n")}\n`}${scopeMarkdown(links, kind)}`,
        },
      ],
      structuredContent: {
        status: "queued",
        ...(compare ? { compare } : {}),
        ...(comparisons ? { comparisons } : {}),
        links,
        sets: sets.map(({ profile, label, queued }, index) => ({
          profile: { id: profile.id, label: profile.label || profile.id },
          ...(label ? { label } : {}),
          ...(left[index] ? { eta_seconds: Math.round(left[index] / 1000) } : {}),
          jobs: (queued.jobs || []).map(({ job_id, ref, link: url }) => ({
            job_id,
            ref,
            link: url,
          })),
          ...(queued.error ? { error: queued.error } : {}),
        })),
      },
    };
  };
  /** Studio's usual pick; with several to choose from, the note says which, and where it gave way to the other side. */
  const picked = ({ pool, profile, note }) => ({
    profile,
    note: `${pool.length < 2 ? "" : `Chose ${profile.label || profile.id}, the default. `}${note || ""}`,
  });
  /**
   * Queues a submission with the request behind it. The profile's guide goes to a conversation that has
   * not had it, marked before any wait, so the chat writes its later prompts itself.
   */
  const submit = async (profile, args, record = {}, { guide = true, validate } = {}) => {
    const fresh = guide && review(profile.id);
    // Transport chunks share one set; each prompt keeps its own execution batch.
    const count = args.count ?? mcpGenerationCount;
    const size = Math.max(1, Math.floor(maxJobsPerCall / count));
    const prompts = args.prompts || [""];
    const queueSet = crypto.randomUUID();
    let queued;
    try {
      for (let at = 0; at < prompts.length; at += size) {
        const part = await media
          .queue(
            owner,
            prompts.length > size
              ? {
                  ...args,
                  prompts: prompts.slice(at, at + size),
                  ...(args.prompt_references
                    ? { prompt_references: args.prompt_references.slice(at, at + size) }
                    : {}),
                  ...(args.titles ? { titles: args.titles.slice(at, at + size) } : {}),
                  ...(args.captions ? { captions: args.captions.slice(at, at + size) } : {}),
                  ...(args.result_set ? { result_set: { ...args.result_set, first: at } } : {}),
                  ...(Number.isInteger(args.seed) && !args.same_seed
                    ? { seed: args.seed + at * count }
                    : {}),
                }
              : args,
            refs,
            { ...record, ...(conversation ? { conversation, turn } : {}) },
            queueSet,
            validate,
          )
          .catch((error) => {
            if (!queued) throw error;
            return {
              status: "partially_queued",
              jobs: [],
              error: `Further submission failed; retain returned jobs before retrying. ${error.message}`,
            };
          });
        part.jobs = part.jobs.map((job) => ({ ...job, prompt_index: at + job.prompt_index }));
        queued = queued
          ? {
              ...queued,
              ...(part.error ? { status: part.status, error: part.error } : {}),
              jobs: [...queued.jobs, ...part.jobs],
            }
          : part;
        if (queued.error) break;
      }
      if (prompts.length > size && count <= maxJobsPerCall && !queued.error)
        queued.ignored = `${queued.ignored ? `${queued.ignored} ` : ""}Queued ${outputCount(queued.jobs)} images in batches of up to ${size * count}.`;
      return {
        queued,
        guide: fresh ? compactGuide(profile.prompting, Infinity, { essentials: true }) : "",
      };
    } catch (error) {
      // A refused submission delivered no guide, so the next attempt carries it.
      if (fresh) reviewedGuides.forget(guideKey(profile.id));
      throw error;
    }
  };
  registerModelTool({ tool, server, media, owner, review });
  tool(
    server,
    "generate",
    "generate",
    `Queue at most ${maxGenerationImages} images per call. Preview. upscale_quality only when the user asks to upscale or enlarge. Cloud profiles only if asked.`,
    z.strictObject({
      request: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .optional()
        .describe("Latest user wording and total."),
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
      title: setTitle
        .optional()
        .describe("Shared subject + detail, Title Case. Keep the user's name."),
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
        .describe("Asset ID, #number or letter."),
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
      // A character's name or id, or two for a pair (models with include_cards lists them).
      character: z.union([z.string(), z.array(z.string()).max(2)]).optional(),
      character_reference: z.string().trim().min(1).optional().describe("Card image ID."),
      // Make Sheet: the character's design sheet, whose views generate then sends (character-sheets.js).
      character_sheet: z.boolean().optional(),
      // The user insists on a model that can't hold the character's face (the refusal says so).
      any_model: z.boolean().optional(),
      // Shots Studio writes itself (shared/characters.ts composePrompt); outfit and scene may name a
      // card, and camera a scene card's approved angle.
      shots: z
        .array(
          z.object({
            outfit: z.string().optional(),
            scene: z.string().optional(),
            action: z.string().optional(),
            camera: z.string().optional(),
          }),
        )
        .min(1)
        .max(maxJobsPerCall)
        .optional(),
      aspect: z.string().optional(),
      resolution: z.enum([...resolutions, ...videoResolutions]).optional(),
      length: z.number().positive().optional(),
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
    }),
    (input, signal) => {
      if (turn && !input.request) throw new Error("Pass the user's latest message as request.");
      // Identical calls share pending work and its reply for two minutes after it settles.
      // A transport retry cannot queue another set; later or different requests queue anew.
      const now = Date.now();
      for (const [key, entry] of recentGenerates)
        if (entry.at !== null && now - entry.at > generateDedupeMs) recentGenerates.delete(key);
      const key = `${refs || owner}\n${turn || ""}\n${stableJson(input)}`;
      const earlier = generateDedupeMs > 0 ? recentGenerates.get(key) : null;
      if (earlier) return earlier.reply;
      const accepted = { entries: [], set: 0 };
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
      const entry = { at: null, reply };
      recentGenerates.set(key, entry);
      const settled = reply.then(
        () => {
          entry.at = Date.now();
          const images = outputCount(accepted.entries.flatMap(({ queued }) => queued.jobs));
          if (turn && images) {
            const total = (turnImages.get(turnKey) || 0) + images;
            turnImages.delete(turnKey);
            if (turnImages.size >= 1000) turnImages.delete(turnImages.keys().next().value);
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
    },
  );
  /** The account's character by id or name, with the images it still has, owned for this call. */
  const characterFor = async (value, selected, signal) => {
    const { characters = [] } = await media.request("GET", "/api/characters", undefined, owner, {
      signal,
    });
    const card = findCard(characters, value);
    if (!card)
      throw new Error(
        `No character "${value}". Call models with include_cards: true to list them.`,
      );
    const available = card.references.map((asset) => asset.id);
    if (selected && !available.includes(selected))
      throw new Error("Choose an image ID listed for this character.");
    const referenceIds = selected ? [selected] : available;
    if (!referenceIds.length)
      throw new Error(
        card.portrait?.status === "making"
          ? `${card.name}'s portrait isn't finished yet. Try again once it is.`
          : `${card.name} has no images left. Ask the user to add some in Studio.`,
      );
    media.adopt(owner, refs, { assets: referenceIds });
    return { ...card, referenceIds };
  };
  /** The chat's project, noting the request; none without a chat or where Dream is unavailable. */
  const attachedProject = (signal) =>
    conversation
      ? media
          .request("POST", "/api/dream/projects/activity", { chat: conversation }, owner, {
            signal,
          })
          .then(
            ({ project }) => project || null,
            () => null,
          )
      : null;
  /**
   * Records a call's queued submissions (each `{ plan, queued }`) as the conversation's next set
   * and answers its number, or 0 when nothing queued.
   */
  const recordSet = (entries) =>
    entries.some(({ queued }) => queued.jobs?.length)
      ? media.addSet(owner, refs, {
          plans: entries.map(({ plan, queued }) => {
            // A rerun draws a new seed.
            const { prompts = [], seed: _seed, ...args } = plan;
            return {
              args,
              prompts,
              jobs: (queued.jobs || []).map((job) => ({
                id: job.job_id,
                prompt: job.prompt_index,
                images: job.images || 1,
              })),
            };
          }),
        })
      : 0;
  /** The set's number, with ways to name its images that the set actually has. */
  const setNote = (number, entries) => {
    if (!number) return "";
    const items = entries.flatMap(({ plan, queued }) =>
      (plan.prompts || []).map((_, index) =>
        (queued.jobs || [])
          .filter((job) => job.prompt_index === index)
          .reduce((sum, job) => sum + (job.images || 1), 0),
      ),
    );
    const last = String.fromCharCode(96 + Math.max(1, items.at(-1) || 1));
    const examples = [
      ...(items.reduce((sum, count) => sum + count, 0) > 1
        ? [`"set ${number} B": second image`]
        : []),
      ...(items.length > 1
        ? [`"set ${number} ${items.length}${last}": item ${items.length}, image ${last}`]
        : []),
    ];
    return `Set ${number}${examples.length ? ` (${examples.join("; ")})` : ""}. `;
  };
  /** A reply naming its set in structuredContent too. */
  const withSet = (reply, number) =>
    number
      ? { ...reply, structuredContent: { ...reply.structuredContent, set: `set ${number}` } }
      : reply;
  const interrupted = (entries, number, error) => {
    const jobs = entries.flatMap(({ queued }) => queued.jobs);
    return withSet(
      {
        content: [
          {
            type: "text",
            text: `${setNote(number, entries)}These jobs were accepted before the reply was interrupted: ${error.message} Share their links and end your turn; never resubmit.\n\n${jobs.map(({ ref, link }) => `[${ref[0].toUpperCase()}${ref.slice(1)}](${link})`).join(" · ")}`,
          },
        ],
        structuredContent: { status: "queued", jobs },
      },
      number,
    );
  };
  const generateOnce = async (input, signal, accepted) => {
    const [project, exclusions] = await Promise.all([
      attachedProject(signal),
      accountExclusions(media, owner, signal),
    ]);
    const choices = chatChoices.read(owner, conversation);
    const requested = requestedCount(input.request);
    const remembered = keptChoices(
      requested ? { ...choices, count: undefined } : choices,
      structuredClone({
        ...input,
        ...((input.guide_audio_asset_id ||
          input.video_reference_ids?.length ||
          input.audio_reference_ids?.length) &&
          !input.kind && { kind: "video" }),
      }),
    );
    const constrained = project
      ? projectArgs(project, remembered.args)
      : { args: remembered.args, note: "" };
    const {
      kind,
      tier: wanted,
      aspect,
      request,
      preview,
      profile_ids,
      each_profile,
      title: setName,
      context,
      base,
      axis: namedAxis,
      strengths: strengthChoice,
      options: rawOptions,
      character_reference: characterReference,
      length,
      ...args
    } = constrained.args;
    const variantChoices = rawOptions && freshComparisonOptions.parse(rawOptions);
    const title = input.title === undefined ? setName : descriptiveSetTitle(setName, request);
    if (args.titles) args.titles = args.titles.map((name) => descriptiveResultTitle(name, request));
    const sheet = args.character_sheet === true;
    delete args.character_sheet;
    const characterNames = [args.character ?? []].flat();
    if (characterReference && (characterNames.length !== 1 || sheet))
      throw new Error(
        "Pass one character with character_reference. Omit character_reference for character_sheet.",
      );
    if (sheet && (args.guide_audio_asset_id !== undefined || args.guide_frame !== undefined))
      throw new Error("Song Guide is only available for videos.");
    if (sheet && preview)
      throw new Error(
        "Character sheets can't be previewed. Confirm with the user before queueing.",
      );
    const unfinished = preview ? 0 : await media.pendingOutputs(owner, signal);
    const waitingNote =
      unfinished === 1
        ? "1 other chat image is still unfinished in Studio. "
        : unfinished
          ? `${unfinished} other chat images are still unfinished in Studio. `
          : "";
    if (args.reference_asset_ids)
      args.reference_asset_ids = await Promise.all(
        args.reference_asset_ids.map((id) => referenceAsset(id, signal)),
      );
    if (args.mask_asset_id) media.own(owner, args.mask_asset_id, "assets");
    const rememberReferences = () => {
      if (Array.isArray(input.reference_asset_ids))
        chatChoices.rememberReferences(owner, conversation, args.reference_asset_ids);
    };
    if (sheet && characterNames.length !== 1)
      throw new Error("character_sheet needs character: the name or id of one card.");
    if (characterNames.length > 1 && args.shots)
      throw new Error("shots take one character; write prompts for two.");
    const cards = (
      await Promise.all(
        characterNames.map((name) => characterFor(name, characterReference, signal)),
      )
    ).filter((item, index, all) => all.findIndex(({ id }) => id === item.id) === index);
    // The lead character, whose sheet, set and warnings a one-character call names.
    const [card] = cards;
    const owners = cards.map(({ name }) => `${name}'s`).join(" and ");
    const pair = cards.length > 1;
    const plural = pair ? "s" : "";
    // An Identity slot keeps one face; a pair needs a model that edits with both images.
    const holdsFaces = pair ? editsReferences : keepsIdentity;
    if (sheet) {
      if (args.prompts || args.shots)
        throw new Error("character_sheet queues the sheet alone: leave out prompts and shots.");
      const made = await media.request(
        "POST",
        `/api/characters/${encodeURIComponent(card.id)}/sheet`,
        conversation
          ? { chat: { conversationId: conversation, ...(turn ? { turnId: turn } : {}) } }
          : {},
        owner,
        { signal },
      );
      media.adopt(owner, refs, { jobs: [made.jobId] });
      media.recordPrompt(made.jobId, {
        kind: "image",
        ...(conversation ? { chat: conversation, ...(turn ? { turn } : {}) } : {}),
      });
      const { ref, link } = media.handle(owner, refs, made.jobId);
      return {
        content: [
          {
            type: "text",
            text: `Queued ${card.name}'s character sheet on ${made.profile}: Studio writes its prompt, then keeps its face, front, side and back views on the card, and generate sends the view a prompt names. ${waitingNote}Share the link and end your turn.\n\n[${ref[0].toUpperCase()}${ref.slice(1)}](${link})`,
          },
        ],
        structuredContent: { status: "queued", jobs: [{ job_id: made.jobId, ref, link }] },
      };
    }
    const anyModel = args.any_model === true;
    delete args.character;
    delete args.any_model;
    // Shots: Studio writes each prompt from its parts, an outfit or scene card's own description
    // where one is named, so the assistant never rewords the character, outfit or place.
    const shots = args.shots;
    delete args.shots;
    // Outfit and scene card images as references: off until a live proof run shows they help.
    const cardImages = process.env.STUDIO_CARD_IMAGES === "1";
    if (shots && args.prompts) throw new Error("Pass shots or prompts, not both.");
    const lists = {};
    const cardNamed = async (kind, value) => {
      if (!value?.trim()) return undefined;
      lists[kind] ??=
        (
          await media.request("GET", `/api/${kind}`, undefined, owner, { signal }).catch(() => ({}))
        )[kind] ?? [];
      return findCard(lists[kind], value);
    };
    const parts = shots
      ? await Promise.all(
          shots.map(async (shot) => {
            const [outfit, scene] = await Promise.all([
              cardNamed("outfits", shot.outfit),
              cardNamed("scenes", shot.scene),
            ]);
            // A scene's approved angle lends its camera and image; a new viewpoint keeps its layout.
            const place =
              scene &&
              sceneShot(
                { ...scene, referenceIds: scene.references.map((asset) => asset.id) },
                shot.camera,
              );
            return {
              ...shot,
              outfit: outfit ? outfit.description : shot.outfit,
              ...(place
                ? { scene: place.scene, layout: place.layout, camera: place.camera }
                : { scene: shot.scene }),
              // Each card's image, which joins the character's only behind STUDIO_CARD_IMAGES.
              images: { outfit: outfit?.references?.[0]?.id, scene: place?.image },
            };
          }),
        )
      : null;
    const shotPrompts = (fromImage) =>
      parts.map(({ images: _images, ...shot }) =>
        composePrompt({ character: card?.description, ...shot, fromImage }),
      );
    if (parts) args.prompts = shotPrompts(true);
    if (!args.prompts)
      throw new Error(
        `Missing prompts. Write finished prompts to the model's guide and send prompts: ["..."], an array of strings, with the user's words as request in one generate call; count is images per prompt${
          Object.keys(input).length
            ? ""
            : ' (this call had no arguments; an earlier call shown as "input shortened to save context" is the chat\'s shortened copy, not arguments to send, and a call cut short needs fewer or shorter prompts)'
        }. Do not repeat this unchanged invalid call.`,
      );
    // A set template: each prompt is a delta of the one base prompt, which the chat writes once.
    const deltas = base ? args.prompts : null;
    if (base) {
      if (parts) throw new Error("Pass shots or base, not both.");
      args.prompts = deltas.map((delta) =>
        base.includes("{}")
          ? base.replaceAll("{}", delta)
          : `${base.replace(/[\s,.;]+$/, "")}, ${delta}`,
      );
    }
    if ([args.profile_id, profile_ids, each_profile].filter(Boolean).length > 1)
      throw new Error(
        "Pass one of profile_id (one model), profile_ids (several) or each_profile (every model of kind and tier), then call generate again.",
      );
    const several = Boolean(profile_ids || each_profile);
    const axis = namedAxis || (strengthChoice ? "LoRA Strength" : variantChoices ? "Variants" : "");
    const matrix = Boolean(axis && profile_ids && args.prompts.length > 1);
    if (!axis && profile_ids?.length > maxJobsPerCall)
      throw new Error(`Pass up to ${maxJobsPerCall} profile_ids for a generation without an axis.`);
    if (!strengthChoice && args.loras) args.loras = args.loras.filter(activeLora);
    if (axis) {
      const values = [
        strengthChoice,
        variantChoices,
        profile_ids,
        !profile_ids && args.prompts.length > 1,
      ].filter(Boolean).length;
      if (values !== 1 || each_profile || shots)
        throw new Error(
          `Pass ${compareVariants.min}–${compareVariants.max} prompts, profile_ids, or one prompt with options or strengths.`,
        );
      if ((kind || "image") !== "image") throw new Error("axis compares images; leave kind out.");
      if (strengthChoice && !args.loras?.length)
        throw new Error("strengths vary the first LoRA: pass it in loras.");
      if (!profile_ids && args.prompts.length > compareVariants.max)
        throw new Error(`axis compares at most ${compareVariants.max} values.`);
      args.count = 1;
    }
    if (
      args.captions &&
      strengthChoice !== "sweep" &&
      args.captions.length !==
        (variantChoices?.length ?? strengthChoice?.length ?? args.prompts.length)
    )
      throw new Error("Pass one caption per prompt or variant, with an empty string to skip one.");
    if (several && args.loras?.length)
      throw new Error(
        "LoRAs belong to one model: pass them with profile_id, or leave loras out for several models.",
      );
    // Instructions sent as an exact prompt would run literally, and their number of images would be lost.
    for (const prompt of args.prompts) {
      const instructed = exactPromptInstructions(prompt);
      if (instructed) throw new Error(instructed);
    }
    const listProblem = promptListProblem(args.prompts);
    if (listProblem) throw new Error(listProblem);
    // Checked before any prompt is written, so an oversized call costs nothing and says how to split.
    assertJobCount(args.prompts?.length || 1, args.count ?? 1, maxGenerationImages);
    const named = args.reference_asset_ids || [];
    const compareLoras = variantChoices?.some(
      ({ loras }) => loras && Object.values(loras).some(Boolean),
    );
    // A character needs a model that takes references; its images then fill what room each has.
    const references = named.length + cards.length;
    const masks =
      args.mask_selection || args.mask_asset_id
        ? (candidate) => {
            const active = media.runProfile(candidate, {
              references: true,
              loras: Boolean(args.loras?.length || compareLoras),
            });
            return Boolean(
              mcpControls({ ...active, ...active.imageModes?.reference }).mask_selection,
            );
          }
        : undefined;
    // Video and audio references need a model with that many video and audio slots.
    const clips = { video: args.video_reference_ids || [], audio: args.audio_reference_ids || [] };
    const holdsClips = (candidate) =>
      Object.entries(clips).every(
        ([kind, ids]) =>
          (candidate.mediaInputs || []).filter((slot) => slotMedia(slot) === kind).length >=
          ids.length,
      );
    const eligible =
      masks || clips.video.length || clips.audio.length
        ? (candidate) => masks?.(candidate) !== false && holdsClips(candidate)
        : undefined;
    // Cloud (Grok) profiles only when the user asks for Grok or the cloud.
    const cloud = asksForCloud(request);
    // A model named by profile_id or in the request is used even for a character.
    let modelNamed = args.profile_id !== undefined;
    let targets;
    if (profile_ids) {
      const profiles = await media.profiles(kind || "all", owner);
      targets = profile_ids.map((value) => namedInTier(profiles, value, wanted));
    } else if (each_profile) {
      const local = localUnlessAsked(await media.profiles(kind || "image", owner), { request });
      targets = (wanted ? profilesForTier(local, wanted) : local)
        .filter(
          (profile) =>
            pictureSlots(profile.mediaInputs).length >= references &&
            pictureSlots(profile.mediaInputs).filter((slot) => slot.required).length <=
              references &&
            eligible?.(profile) !== false,
        )
        .map((profile) => ({ profile, note: "" }));
      if (!targets.length)
        throw new Error(
          `No ready ${kind || "image"} profile${wanted ? ` in tier ${wanted}` : ""}. Call models to see what is ready.`,
        );
    } else {
      // A model the request names ("fast moss") counts as its profile_id when the chat left it out.
      const fromRequest =
        args.profile_id === undefined && request && !args.loras?.length
          ? profileFromRequest(
              localUnlessAsked(await media.profiles(kind || "image", owner), { request }),
              request,
              input.tier,
            )
          : null;
      const fits =
        fromRequest && pictureSlots(fromRequest.profile.mediaInputs).length >= references;
      if (fits) {
        modelNamed = true;
        if (!input.tier && wanted)
          remembered.kept = remembered.kept.filter((choice) => choice !== wanted);
      }
      // The model this chat chose earlier, unless this call names another, a tier or a character.
      const keptId = choices[kind || "image"]?.profile_id;
      let keptModel = null;
      if (args.profile_id === undefined && !fits && keptId && !input.tier && !card)
        try {
          const candidate = namedInTier(
            localUnlessAsked(await media.profiles(kind || "all", owner), { request }),
            keptId,
          );
          const profile = media.runProfile(candidate.profile, {
            references: references > 0,
            loras: Boolean(args.loras?.length),
          });
          const active = references ? { ...profile, ...profile.imageModes?.reference } : profile;
          const { max, required } = referenceCount(active);
          if (
            references >= required &&
            references <= max &&
            eligible?.(candidate.profile) !== false
          ) {
            keptModel = candidate;
            remembered.kept.push(candidate.profile.label || keptId);
          }
        } catch {
          // Gone or no longer granted: Studio picks as usual.
        }
      targets = [
        args.profile_id === undefined
          ? fits
            ? { ...fromRequest, chosen: "request" }
            : keptModel
              ? { ...keptModel, chosen: "chat" }
              : {
                  ...picked(
                    await media.choices(owner, {
                      kind,
                      tier: wanted,
                      references,
                      loras: args.loras || [],
                      cloud,
                      eligible,
                    }),
                  ),
                  chosen: "studio",
                }
          : {
              ...namedInTier(await media.profiles(kind || "all", owner), args.profile_id, wanted),
              chosen: "request",
            },
      ];
    }
    // A character keeps its identity only on a model that edits with references (an img2img start
    // image carries its pose and layout over), best on a family that keeps characters: without a
    // named model, Studio picks from those first (characterProfiles), in the wanted tier.
    if (card && !modelNamed && !several && (kind || "image") === "image") {
      const defaultId = (await media.catalogue(owner)).defaults?.imageModel;
      const ranked = characterProfiles(
        localUnlessAsked(await media.profiles("image", owner), { request }).filter(
          (profile) => eligible?.(profile) !== false && (!pair || editsReferences(profile)),
        ),
        [defaultId],
      );
      for (const pool of [ranked.filter(keepsCharacterFaces), ranked]) {
        try {
          const editor = chooseProfile(pool, {
            kind: "image",
            tier: wanted,
            references: characterReference ? references : cards.length,
            defaultId,
          });
          targets = [{ profile: editor, note: "", chosen: "studio" }];
          break;
        } catch {
          // None in reach (or in the tier): the next pool, else the usual pick, whose reply says img2img.
        }
      }
    }
    let projectNote = waitingNote;
    if (project) {
      const kept = projectTargets(project, targets, await media.profiles("all", owner), {
        references,
        eligible,
      });
      targets = kept.targets.map((target) =>
        target.chosen ? target : { ...target, chosen: "project" },
      );
      projectNote = `${waitingNote}${constrained.note}${kept.note}${briefLine(project)}`;
    }
    if (remembered.kept.length)
      projectNote = `Kept from earlier: ${remembered.kept.join(", ")}. ${projectNote}`;
    if (exclusions.length && review(`exclusions:${JSON.stringify(exclusions)}`))
      projectNote = `The user excludes these subjects, props or settings: ${exclusions.join(", ")}. Leave them and anything equivalent out of positive prompts; Studio removes any a prompt names and says what it removed. Keep the user's own wording and vary only details they left open. ${projectNote}`;
    if (axis && targets.some(({ profile }) => !mcpControls(profile).seed))
      throw new Error("These models cannot hold a seed for a controlled comparison.");
    if (axis && several && targets.length < compareVariants.min)
      throw new Error(`Compare at least ${compareVariants.min} models.`);
    // Each target as the backend its run uses, whose sizes and slots then apply; a combined
    // profile's reply names it for a run with LoRAs or one that leaves the default backend.
    targets = targets.map((target) => {
      const profile = media.runProfile(target.profile, {
        references: references > 0,
        loras: Boolean(args.loras?.length || compareLoras),
      });
      const moved = profile.backend !== target.profile.backend;
      const backend =
        target.profile.backend && (args.loras?.length || moved)
          ? `${profile.label || profile.id} runs on ${profileBackendLabels[profile.backend] || profile.backend}${args.loras?.length ? " with LoRAs" : references ? " with references" : ""}${profile.ready === false ? `, which isn't ready${profile.readyReason ? ` (${profile.readyReason})` : ""}` : ""}. `
          : "";
      return { ...target, profile, note: `${target.note || ""}${backend}` };
    });
    // The account's finished Gallery video, by ID or #result: a song guide or a video or audio reference.
    const ownedVideo = async (value, required) => {
      let id = value;
      if (media.namesResult(id)) {
        const { jobId, index = 0 } = await resolveOutput(id, signal);
        const job = await media.job(owner, jobId, 0, { signal });
        id = media.available(job, index).galleryItemId;
      }
      if (!id) throw new Error(required);
      const { item } = await media
        .request("GET", `/api/gallery/items/${encodeURIComponent(id)}`, undefined, owner, {
          signal,
        })
        .catch((error) => {
          if (error.status === 404) throw new Error(required);
          throw error;
        });
      if (item?.type !== "video" || item.status !== "done") throw new Error(required);
      return item.id;
    };
    if (args.guide_audio_asset_id !== undefined || args.guide_frame !== undefined) {
      for (const { profile } of targets) {
        const active = references ? { ...profile, ...profile.imageModes?.reference } : profile;
        assertAdjustable(active, {
          guide_audio_asset_id: args.guide_audio_asset_id,
          guide_frame: args.guide_frame,
        });
      }
      args.guide_audio_asset_id = await ownedVideo(
        args.guide_audio_asset_id,
        "Choose a finished video from your Studio Gallery for the song guide.",
      );
    }
    for (const field of ["video_reference_ids", "audio_reference_ids"])
      if (args[field]?.length)
        args[field] = await Promise.all(
          args[field].map((id) =>
            ownedVideo(
              id,
              "Choose finished videos from your Studio Gallery for video and audio references.",
            ),
          ),
        );
    // The model a warning names when the chosen one can't hold a character's (or reference's) face.
    const keeper =
      card || named.length
        ? characterProfiles(localUnlessAsked(await media.profiles("image", owner), { request }))[0]
        : undefined;
    targets = targets.filter(
      (target, index) =>
        targets.findIndex((other) => other.profile.id === target.profile.id) === index,
    );
    // Identity lock: a character runs only where its image is edited with, never as text alone or
    // an img2img start image, unless the user insists on the model.
    const unable = card && !anyModel ? targets.filter(({ profile }) => !holdsFaces(profile)) : [];
    if (unable.length)
      throw new Error(
        `${unable.map(({ profile }) => profile.label || profile.id).join(", ")} can't hold ${owners} face${plural}: it takes no reference to edit with, so each image would show someone else. Leave the model out (Studio picks ${keeper ? keeper.label || keeper.id : "one that edits with references"}), or pass any_model: true only if the user insists on it.`,
      );
    const queued = turnImages.get(turnKey) || 0;
    const remaining = requested - queued;
    const outputsPerCount = variantChoices?.length ?? targets.length * args.prompts.length;
    const singleImage = outputsPerCount === 1 && targets[0].profile.kind === "image";
    if (singleImage && args.count === undefined && remaining > maxJobsPerCall)
      throw new Error(
        `The user asked for ${remaining} more images. For repeats of this prompt, pass count explicitly, up to ${maxGenerationImages}. For variety, supply distinct prompts.`,
      );
    const inferredCount = singleImage && remaining > 0 ? remaining : undefined;
    const count = (args.count ??= inferredCount ?? mcpGenerationCount);
    const jobs = outputsPerCount * count;
    const limited = (axis && !matrix) || targets.some(({ profile }) => profile.kind === "video");
    if (limited) assertJobCount(1, count);
    const max = limited ? maxSplitJobs : maxGenerationImages;
    if (jobs > max)
      throw new Error(
        `${targets.length} models × ${jobs / targets.length} outputs each would queue ${jobs}; one call queues at most ${max}. Lower count, pass fewer profile_ids, or split the request.`,
      );
    if (Number.isInteger(args.seed) && args.seed > Number.MAX_SAFE_INTEGER - (jobs - 1))
      throw new Error("Choose a lower seed to leave room for the whole batch.");
    // A preview's prompts run as shown when the same call follows without preview.
    // Keyed by what the call runs, so references a preview named carry into the call that confirms it.
    const previewKey = `${refs || owner}\n${stableJson({ ...remembered.args, preview: undefined })}`;
    const savedPreview = previews.get(previewKey);
    const previewed =
      savedPreview && Date.now() - savedPreview.at < previewMs ? savedPreview : undefined;
    if (!preview) previews.delete(previewKey);
    const plans =
      !preview && previewed
        ? previewed.plans
        : await Promise.all(
            targets.map(async ({ profile, note, chosen }) => {
              const sized = runSize(profile, aspect);
              // A character sends its first image (characterImages; the run adds its others where
              // there is room) only to a model that keeps its face: into its Identity slot, the
              // named references filling the others in order, or after them on a model that edits
              // with references, where a pair goes in order (the run numbers them,
              // character-sheets.js). As an img2img start image its pose and layout would carry over.
              const identity = identitySlot(profile);
              const room = holdsFaces(profile)
                ? Math.min(
                    Math.max(0, referenceCount(profile).max - named.length),
                    characterImages * cards.length,
                  )
                : 0;
              if (room < cards.length && (characterReference || (pair && room)))
                throw new Error(
                  `Choose a model with room for ${pair ? "both characters' images" : `${card.name}'s selected reference`}.`,
                );
              const others = (profile.mediaInputs || [])
                .map((slot) => slot.id)
                .filter((id) => id !== identity);
              const plan = {
                ...args,
                ...sized,
                ...(card
                  ? {
                      reference_asset_ids: [
                        ...named,
                        ...cards
                          .flatMap((item) => item.referenceIds.slice(0, characterImages))
                          .slice(0, room),
                      ],
                      ...(identity && room && !pair
                        ? { reference_slots: [...others.slice(0, named.length), identity] }
                        : {}),
                    }
                  : {}),
                // With its image, each character's lead starts each prompt verbatim, in order, as in
                // the composer; without, the chat's prompts run as written, so its own edits to
                // looks hold. Shots are written whole.
                ...(parts
                  ? { prompts: shotPrompts(room > 0) }
                  : card && room
                    ? {
                        prompts: args.prompts.map((prompt) =>
                          cards.reduceRight(
                            (text, item) => withCharacter(text, item.description),
                            prompt,
                          ),
                        ),
                      }
                    : {}),
                ...(length !== undefined && videoLength(profile, length)),
                profile_id: profile.id,
              };
              const start =
                card && !room
                  ? `${profile.label || profile.id} can't take ${owners} image${plural} as a reference, so only your prompts carry the character${plural} (write their looks in) and the face${plural} will change from image to image. Tell the user; ${keeper ? `${keeper.label || keeper.id}` : "a model that edits with references"} keeps the same face in new outfits and scenes. `
                  : "";
              // A reference on an img2img model is its start image, and the reply says what follows.
              const img2img =
                named.length && startImageSlot(profile)
                  ? `${profile.label || profile.id} starts from the reference image (img2img): its pose and layout carry over and a face drifts in new scenes. Tell the user; ${keeper ? `${keeper.label || keeper.id}` : "a model that edits with references"} keeps the same person in new outfits and scenes. `
                  : "";
              // A shot's outfit and scene card images follow the character's where the profile has
              // slots that take them (cardImageSlots); a card without one stays words, and says so.
              let cardNotes = "";
              if (cardImages && parts && room) {
                const slots = profile.mediaInputs || [];
                const taken = plan.reference_asset_ids.map(
                  (_id, index) => plan.reference_slots?.[index] || slots[index]?.id,
                );
                const words = new Set();
                const extra = parts.map(({ images }) => {
                  const placed = cardImageSlots(profile, taken, {
                    outfit: Boolean(images.outfit),
                    scene: Boolean(images.scene),
                  });
                  return [
                    ["outfit", "Outfit"],
                    ["scene", "Scene"],
                  ].flatMap(([key, label]) => {
                    if (!images[key]) return [];
                    if (!placed[key]) {
                      words.add(label);
                      return [];
                    }
                    return [{ assetId: images[key], slot: placed[key] }];
                  });
                });
                if (extra.some((items) => items.length)) {
                  media.adopt(owner, refs, {
                    assets: extra.flat().map((item) => item.assetId),
                  });
                  plan.prompt_references = extra;
                }
                cardNotes = [...words]
                  .map((label) => `${cardImageNote(label, slots.length)} `)
                  .join("");
              }
              return {
                profile,
                note: `${note || ""}${start}${img2img}${cardNotes}`,
                plan,
                source: "exact",
                chosen,
              };
            }),
          );
    for (const entry of plans) {
      const { plan } = entry;
      // A confirmed preview's prompts were cleaned when it was shown.
      if (!entry.excluded) {
        const cleaned = withoutTasteExclusions(exclusions, plan.prompts);
        plan.prompts = cleaned.prompts;
        Object.assign(entry, { excluded: cleaned.excluded, exclusionNote: cleaned.note });
      }
      if (project) assertAvoided(project, plan.prompts);
      if (
        !plan.reference_asset_ids?.length &&
        !plan.prompt_references?.some((refs) => refs.length)
      ) {
        const relative = plan.prompts.findIndex((prompt) =>
          /^(?:the )?same as (?:above|before|the previous (?:prompt|image))\b/i.test(prompt),
        );
        if (relative >= 0)
          throw new Error(
            `Prompt ${relative + 1} depends on an earlier prompt or image. Describe the complete scene, or attach the image if the user wants to edit it.`,
          );
      }
    }
    const excluded = Object.assign({}, ...plans.map((entry) => entry.excluded));
    projectNote = `${[...new Set(plans.map((entry) => entry.exclusionNote))].join("")}${projectNote}`;
    let comparisonOptions;
    let comparisonSeed;
    if (strengthChoice) {
      const [{ profile, plan }] = plans;
      const active = plan.reference_asset_ids?.length
        ? { ...profile, ...profile.imageModes?.reference }
        : profile;
      const infos = await media.loraInfos(owner);
      const [primary, ...others] = plan.loras;
      const [target] = prepareLoras(active, infos, [primary]);
      if (!target) throw new Error("The first LoRA cannot run on the chosen profile.");
      const remaining = prepareLoras(active, infos, others);
      if (remaining.some(({ name }) => name === target.name))
        throw new Error("List the LoRA being tested only once.");
      const values =
        strengthChoice === "sweep" ? loraStrengthSweep(infos[target.name]) : strengthChoice;
      if (values.length < compareVariants.min || new Set(values).size !== values.length)
        throw new Error("Compare at least two distinct LoRA strengths.");
      if (plan.captions && plan.captions.length !== values.length)
        throw new Error("Pass one caption per LoRA strength, with an empty string to skip one.");
      const takesNegative = Boolean(mcpControls(active).negative_prompt);
      const negative =
        plan.negative_prompt ??
        recommendedNegative(active.prompting, {
          cfg: plan.cfg ?? active.defaults?.cfg,
          takesNegative,
          stack: remaining,
          infos,
        });
      comparisonOptions = values.map((strength) => {
        const loras = strength === 0 ? others : [{ ...primary, strength }, ...others];
        if (strength !== 0) prepareLoras(active, infos, loras);
        return {
          label: strength === 0 ? "Without LoRA" : String(strength),
          loras,
          ...(takesNegative ? { negative_prompt: negative } : {}),
        };
      });
    }
    if (variantChoices) {
      const [{ profile, plan }] = plans;
      const active = plan.reference_asset_ids?.length
        ? { ...profile, ...profile.imageModes?.reference }
        : profile;
      const controls = mcpControls(active);
      if (!controls.seed) throw new Error("This backend cannot set a comparison seed.");
      const infos = compareLoras || plan.loras?.length ? await media.loraInfos(owner) : {};
      const baseLoras = plan.loras ?? [];
      const negative =
        controls.negative_prompt && variantChoices.some(({ loras }) => loras !== undefined)
          ? (plan.negative_prompt ??
            recommendedNegative(active.prompting, {
              cfg: plan.cfg ?? active.defaults?.cfg,
              takesNegative: true,
              stack: baseLoras.length ? prepareLoras(active, infos, baseLoras) : [],
              infos,
            }) ??
            "")
          : plan.negative_prompt;
      comparisonSeed = args.seed ?? previewed?.comparisonSeed ?? crypto.randomInt(2 ** 31);
      const names = new Set();
      const inputs = new Set();
      comparisonOptions = variantChoices.map((option) => {
        const { label } = option;
        if (names.has(label)) throw new Error("Give each comparison option a distinct label.");
        names.add(label);
        const resolution = option.resolution ?? plan.resolution;
        if (option.resolution && !controls.resolution?.options.includes(option.resolution))
          throw new Error(`Choose a resolution offered by ${profile.label || profile.id}.`);
        const loras =
          option.loras === undefined
            ? baseLoras
            : Object.entries(option.loras)
                .filter(([, strength]) => strength !== 0)
                .map(([name, strength]) => ({ name, strength }));
        const checked = loras.length ? prepareLoras(active, infos, loras) : [];
        if (checked.length !== loras.length)
          throw new Error(`Some LoRAs in ${label} cannot run on this model.`);
        const chosenSeed = option.seed ?? comparisonSeed;
        const key = stableJson([
          chosenSeed,
          resolution ?? controls.resolution?.default,
          [...checked].sort((a, b) => a.name.localeCompare(b.name)),
        ]);
        if (inputs.has(key)) throw new Error("Choose distinct comparison settings.");
        inputs.add(key);
        return {
          label,
          seed: chosenSeed,
          resolution,
          loras,
          negative_prompt: negative,
        };
      });
    }
    if (preview) {
      // A preview refuses, and notes leaving out, the controls its run would (media.queue).
      const leftOut = new Set(
        plans.map(({ profile, plan }) => {
          const active = plan.reference_asset_ids?.length
            ? { ...profile, ...profile.imageModes?.reference }
            : profile;
          return assertAdjustable(active, plan).ignored;
        }),
      );
      const ignoredNote = [...leftOut]
        .filter(Boolean)
        .map((note) => `${note} `)
        .join("");
      rememberReferences();
      if (previews.size >= 256) previews.delete(previews.keys().next().value);
      previews.set(previewKey, { at: Date.now(), plans, comparisonSeed });
      const mask = args.mask_asset_id
        ? `asset ${args.mask_asset_id}`
        : args.mask_selection && `${args.mask_selection} of the first reference`;
      const lines = plans.map(
        ({ profile, plan }) =>
          `${profile.label || profile.id}: ${[...new Set(plan.prompts)].map((prompt) => shortPrompt(prompt)).join(" | ")}${comparisonOptions ? ` (${strengthChoice ? "LoRA: " : ""}${comparisonOptions.map(({ label }) => label).join(", ")})` : ""}`,
      );
      return {
        content: [
          {
            type: "text",
            text: `${ignoredNote}${projectNote}Preview only; nothing is queued. Show the user these prompts and wait. To queue exactly these prompts, call generate again with the same arguments without preview; for changes, call it with revised prompts.${characterReference ? ` Character reference: ${characterReference}.` : ""}${args.reference_asset_ids?.length ? ` References: ${args.reference_asset_ids.join(", ")}.` : ""}\n\n${mask ? `Mask: ${mask}.\n\n` : ""}${lines.join("\n")}`,
          },
        ],
        ...(variantChoices ? { structuredContent: { options: comparisonOptions } } : {}),
      };
    }
    const recordAccepted = (entry) => {
      if (!entry.queued.jobs.length) return;
      accepted.entries.push(entry);
      if (accepted.entries.length === 1) {
        rememberReferences();
        chatChoices.remember(
          owner,
          conversation,
          { ...input, kind: entry.profile.kind },
          modelNamed && targets.length === 1 ? entry.profile.id : undefined,
        );
      }
    };
    // A call of several results, or one the chat titled or described, is one titled set, with the
    // lone character it was made with and the chat's context; the gallery titles each prompt's
    // results by titles, by a one-prompt call's title, or by its prompt where they are missing.
    const resultSet = (axis || jobs > 1 || setName || args.titles || args.captions || context) && {
      id: crypto.randomUUID(),
      title:
        title ||
        (args.prompts.length === 1 && descriptiveSetTitle(args.titles?.[0], request)) ||
        ((!card || args.titles?.some(Boolean)) && setTitleForPrompts(args.prompts, args.titles)) ||
        cards.map(({ name }) => name).join(" & ") ||
        "Untitled Generation",
      source: actor.client || "MCP",
      ...(cards.length === 1 ? { character: { id: card.id, name: card.name } } : {}),
      ...(context ? { context } : {}),
    };
    for (const item of plans)
      if (resultSet) {
        item.plan.result_set = resultSet;
        if (input.title && title && !item.plan.titles && item.plan.prompts.length === 1)
          item.plan.titles = [title];
      }
    // Request and prompts together: the prompts run, and the request stays on the record.
    const recordOf = ({ plan }) => {
      const assistant = actor.assistant
        ? chatAssistant.record(owner, plan.prompts || [], plan.loras || [])
        : null;
      return {
        ...(request ? { request } : {}),
        ...(assistant ? { assistant } : {}),
        excluded,
      };
    };
    if (several || axis) {
      // One set per model or value, queued in order so each model loads once; links come back at
      // once. Every set shares one seed, so image N of each is a like-for-like comparison.
      const seed = args.seed ?? crypto.randomInt(2 ** 31);
      const [{ profile, note, plan }] = plans;
      const runs = several
        ? plans
        : comparisonOptions
          ? comparisonOptions.map(({ label, ...settings }, index) => ({
              profile,
              note,
              label,
              plan: {
                ...plan,
                ...settings,
                captions: plan.captions && [plan.captions[index]],
                ...(plan.result_set ? { result_set: { ...plan.result_set, first: index } } : {}),
              },
            }))
          : plan.prompts.map((prompt, index) => ({
              profile,
              note,
              label: deltas?.[index] || plan.titles?.[index] || promptWords(prompt),
              plan: {
                ...plan,
                prompts: [prompt],
                titles: plan.titles && [plan.titles[index]],
                captions: plan.captions && [plan.captions[index]],
                ...(plan.result_set ? { result_set: { ...plan.result_set, first: index } } : {}),
              },
            }));
      const sets = [];
      for (const item of runs) {
        const run = {
          ...item.plan,
          seed: item.plan.seed ?? seed,
          ...(axis ? { comparison: true } : {}),
        };
        const set = {
          profile: item.profile,
          note: item.note,
          label: item.label,
          plan: run,
          queued: (
            await submit(item.profile, run, recordOf(item), {
              guide: false,
              validate: project && projectFit(project),
            })
          ).queued,
        };
        sets.push(set);
        recordAccepted(set);
      }
      const number = recordSet(sets);
      accepted.set = number;
      const comparisons = matrix
        ? await Promise.all(
            args.prompts.map(async (prompt, index) => {
              const sides = sets.map((set) => ({
                ...set,
                queued: {
                  jobs: set.queued.jobs.filter(({ prompt_index }) => prompt_index === index),
                },
              }));
              return {
                title: args.titles?.[index] || promptWords(prompt) || `Comparison ${index + 1}`,
                link: await comparisonOf(sides, {
                  axis,
                  project,
                  title: args.titles?.[index],
                  offer: false,
                }),
              };
            }),
          )
        : undefined;
      return withSet(
        await respondSets(
          sets,
          `${setNote(number, sets)}${projectNote}`,
          signal,
          matrix
            ? ""
            : await comparisonOf(sets, {
                axis,
                project,
                title: (args.prompts.length === 1 ? args.titles?.[0] : undefined) || title,
              }),
          axis,
          comparisons,
        ),
        number,
      );
    }
    const [{ profile, note: tierNote, plan, source, chosen }] = plans;
    // A face is small in a full-body or wide shot of a person, so the final prompt turns face detail on unless the caller chose.
    // Face detail runs within smart upscale, so it joins only an upscale the caller asked for and never adds one.
    let faceNote = "";
    if (
      plan.face_detail === undefined &&
      plan.upscale_quality &&
      !references &&
      mcpControls(profile).face_detail &&
      plan.prompts.some(fullBodyPerson)
    ) {
      faceNote = "Face detail on for the full-body person. ";
      plan.face_detail = true;
    }
    const submission = await submit(profile, plan, recordOf({ plan }), {
      validate: project && projectFit(project),
    });
    recordAccepted({ profile, plan, queued: submission.queued });
    const number = recordSet([{ plan, queued: submission.queued }]);
    accepted.set = number;
    return withSet(
      await respond(
        submission.queued,
        profile,
        signal,
        submission.guide,
        source,
        `${setNote(number, [{ plan, queued: submission.queued }])}${projectNote}${tierNote || ""}${faceNote}`,
        chosen,
      ),
      number,
    );
  };
  /**
   * Runs a conversation's set again as a new set, with a new seed: every image, or only its failed
   * or disliked ones, each prompt changed by `swap` (case-insensitive) and then `add`.
   */
  const rerunSet = async ({ number, set }, { only, add, swap = [], request, title }, signal) => {
    const items = setItems(set);
    const jobIds = [...new Set(items.flatMap((item) => item.jobs.map((job) => job.id)))];
    // How many images of each item run again.
    let again;
    if (only === "failed") {
      const failed = new Set();
      for (const jobId of jobIds) {
        const job = await media.job(owner, jobId, 0, { signal });
        if (["failed", "cancelled", "missing"].includes(job.status)) failed.add(jobId);
      }
      again = (job) => (failed.has(job.id) ? job.images : 0);
    } else if (only === "disliked") {
      const disliked = new Map();
      for (const jobId of jobIds) {
        const { items: outputs = [] } = await media.request(
          "GET",
          `/api/gallery/jobs/${encodeURIComponent(jobId)}`,
          undefined,
          owner,
          { signal },
        );
        disliked.set(jobId, outputs.filter((output) => output.rating === "disliked").length);
      }
      again = (job) => disliked.get(job.id) || 0;
    } else again = (job) => job.images;
    const counts = items.map((item) => item.jobs.reduce((sum, job) => sum + again(job), 0));
    if (!counts.some(Boolean)) throw new Error(`set ${number} has no ${only} images to rerun.`);
    const pattern = (from) => new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    const prompts = set.plans.map((plan) => plan.prompts);
    if (swap.some(({ from }) => !from.trim())) throw new Error("Give each swap a from.");
    for (const { from } of swap)
      if (!prompts.flat().some((prompt) => pattern(from).test(prompt)))
        throw new Error(`No prompt in set ${number} has "${from}".`);
    const changed = (prompt) => {
      let next = prompt;
      for (const { from, to } of swap) next = next.replace(pattern(from), () => to);
      return add ? `${next.replace(/[\s,.;]+$/, "")}, ${add}` : next;
    };
    const checked = prompts.flat().map(changed);
    const [project, exclusions] = await Promise.all([
      attachedProject(signal),
      accountExclusions(media, owner, signal),
    ]);
    const cleaned = withoutTasteExclusions(exclusions, checked);
    const cleanedOf = new Map(checked.map((prompt, index) => [prompt, cleaned.prompts[index]]));
    if (project) assertAvoided(project, cleaned.prompts);
    // Each plan's chosen prompts, grouped by how many images each runs, become a submission.
    const all = await media.profiles("all", owner);
    const seed = crypto.randomInt(2 ** 31);
    const setId = crypto.randomUUID();
    const runs = [];
    for (const [index, plan] of set.plans.entries()) {
      const listed = all.find((profile) => profile.id === plan.args.profile_id);
      const chosen = items
        .map((item, place) => ({ ...item, count: counts[place] }))
        .filter((item) => item.plan === index && item.count);
      if (!chosen.length) continue;
      if (!listed)
        throw new Error(
          `${plan.args.profile_id}, which set ${number} ran on, isn't ready now. Call generate instead.`,
        );
      const profile = listed;
      if (project) {
        const { args: required } = projectArgs(project, plan.args);
        const { targets } = projectTargets(project, [{ profile }], all, {
          references: plan.args.reference_asset_ids?.length || 0,
        });
        // A set keeps its size, not the aspect it was asked for.
        const sizes = project.constraints.aspects.map((aspect) =>
          profileAspectSize(profile, { aspect }),
        );
        if (
          targets[0].profile.id !== profile.id ||
          (sizes.length &&
            !sizes.some(
              ({ width, height }) => width === plan.args.width && height === plan.args.height,
            )) ||
          ["resolution", ...projectRangeInputs].some((key) => required[key] !== plan.args[key]) ||
          stableJson(required.loras || []) !== stableJson(plan.args.loras || [])
        )
          throw new Error(
            `set ${number} conflicts with ${project.name}'s current constraints. Call generate to follow them, or change the project before rerunning the set as it ran.`,
          );
      }
      for (const count of [...new Set(chosen.map((item) => item.count))]) {
        const group = chosen.filter((item) => item.count === count);
        const { captions, titles, result_set, guide_audio_asset_id, guide_frame, ...args } =
          plan.args;
        const prompts = group.map((item) => cleanedOf.get(changed(plan.prompts[item.prompt])));
        runs.push({
          profile,
          plan: {
            ...args,
            ...(guide_audio_asset_id &&
            prompts.every((prompt, index) => prompt === plan.prompts[group[index].prompt])
              ? { guide_audio_asset_id, guide_frame }
              : {}),
            prompts,
            count,
            ...(titles ? { titles: group.map((item) => titles[item.prompt]) } : {}),
            ...(captions ? { captions: group.map((item) => captions[item.prompt]) } : {}),
            ...(plan.args.prompt_references
              ? { prompt_references: group.map((item) => plan.args.prompt_references[item.prompt]) }
              : {}),
            ...(result_set || title
              ? {
                  result_set: {
                    ...result_set,
                    id: setId,
                    title: title || result_set?.title || `Set ${number}`,
                    source: actor.client || "MCP",
                  },
                }
              : {}),
            ...(set.plans.length > 1 ? { seed } : {}),
          },
        });
      }
    }
    const record = { ...(request ? { request } : {}), excluded: cleaned.excluded };
    for (const run of runs) {
      try {
        run.queued = (await submit(run.profile, run.plan, record, { guide: false })).queued;
      } catch (error) {
        const sent = runs.filter((run) => run.queued?.jobs.length);
        if (!sent.length) throw error;
        return interrupted(sent, recordSet(sent), error);
      }
      if (run.queued.error) break;
    }
    const sent = runs.filter((run) => run.queued);
    const fresh = recordSet(sent);
    const note = `${setNote(fresh, sent)}${cleaned.note}It reruns set ${number}${only ? `'s ${only} images` : ""}${add || swap.length ? ", changed" : ""}. `;
    try {
      return withSet(
        sent.length === 1
          ? await respond(sent[0].queued, sent[0].profile, signal, "", "exact", note)
          : await respondSets(sent, note, signal),
        fresh,
      );
    } catch (error) {
      return interrupted(sent, fresh, error);
    }
  };
  tool(
    server,
    "reuse",
    "reuse result",
    "Follow up on one finished result by ref. again changes seed unless preserve_seed. compare keeps it. animate/extend: prompt or theme. Sets: only, add, swap. runs_on only if asked.",
    {
      ...output,
      job_id: z
        .string()
        .min(1)
        .max(200)
        .describe("Number (#12), option (B), job ID or upload: for upscale. Never all."),
      mode: z
        .enum(["again", "animate", "compare", "extend", "reference", "upscale"])
        .default("again"),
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
    },
    async (
      {
        job_id,
        only,
        add,
        swap,
        title,
        output_index: chosenIndex,
        mode,
        frame_ms,
        upscale_engine,
        upscale_quality,
        upscale_target,
        face_detail,
        tier: wanted,
        profile_id,
        preserve_seed,
        request,
        prompt,
        count: chosenCount,
        theme,
        length,
        runs_on,
      },
      signal,
    ) => {
      let count = chosenCount ?? 1;
      const upscaleChoices = { upscale_engine, upscale_quality, upscale_target, face_detail };
      const chosenUpscale = Object.keys(upscaleChoices).filter(
        (key) => upscaleChoices[key] !== undefined,
      );
      if (frame_ms !== undefined && mode !== "reference")
        throw new Error("frame_ms is for mode reference.");
      const whole = media.chatSet(owner, refs, job_id);
      if (whole && !whole.item) {
        const others = Object.entries({
          prompt,
          theme,
          length,
          runs_on,
          profile_id,
          tier: wanted,
          preserve_seed,
          count: count > 1,
          mode: mode !== "again",
        })
          .filter(([, value]) => value)
          .map(([name]) => name);
        others.push(...chosenUpscale);
        if (others.length)
          throw new Error(
            `A set reruns as it ran, taking only only, add, swap, request and title; leave out ${others.join(", ")}.`,
          );
        return rerunSet(whole, { only, add, swap, request, title }, signal);
      }
      if (only || add || swap)
        throw new Error('only, add and swap are for a set ref ("set 3"). Call reuse again.');
      const upload = job_id.startsWith(uploadResultPrefix);
      if (upload && (mode !== "upscale" || chosenIndex > 0))
        throw new Error("Use an upload handle for mode upscale with no output_index.");
      const found = upload ? null : await resolveOutput(job_id, signal);
      const id = found?.jobId;
      if (found?.index !== undefined && chosenIndex > 0 && found.index !== chosenIndex)
        throw new Error(
          `${job_id} already names one image; leave output_index out, or name the result's job with the image you want.`,
        );
      const output_index = found?.index ?? chosenIndex ?? 0;
      // Other generation arguments don't affect the reference. Name them back and carry on to Generate.
      if (mode === "reference") {
        const ignored = Object.entries({
          tier: wanted,
          profile_id,
          request,
          prompt,
          preserve_seed,
          count: count > 1,
          theme,
          length,
          runs_on,
          title,
        })
          .filter(([, value]) => value)
          .map(([name]) => name);
        ignored.push(...chosenUpscale);
        const reference = await media.resultReference(
          owner,
          id,
          output_index,
          signal,
          frame_ms ?? "last",
        );
        return mcpJson(
          ignored.length
            ? {
                ...reference,
                note: `Ignored ${ignored.join(", ")}: mode reference takes only job_id and output_index, plus frame_ms for video. Pass the asset's id to generate as reference_asset_ids, with your prompts there.`,
              }
            : reference,
        );
      }
      const animating = mode === "animate" || mode === "extend";
      if (theme && (!animating || prompt))
        throw new Error("theme is for mode animate or extend without prompt. Call reuse again.");
      if (length && !animating)
        throw new Error("length is for mode animate or extend. Call reuse again.");
      if (runs_on && !animating)
        throw new Error("runs_on is for mode animate or extend. Call reuse again.");
      if (theme === "custom" && !request)
        throw new Error("theme custom needs request: what should happen. Call reuse again.");
      if (chosenUpscale.length && mode !== "upscale")
        throw new Error(`${chosenUpscale.join(", ")} requires mode upscale. Call reuse again.`);
      if (mode === "upscale") {
        if (
          wanted ||
          prompt ||
          request ||
          profile_id ||
          preserve_seed ||
          theme ||
          count > 1 ||
          title
        )
          throw new Error(
            "mode upscale takes a result and its upscale options only. Call reuse again.",
          );
        let item;
        if (upload) {
          item = await media.galleryUpload(owner, job_id, signal);
        } else {
          media.own(owner, id);
          const { items = [] } = await media.request(
            "GET",
            `/api/gallery/jobs/${encodeURIComponent(id)}`,
            undefined,
            owner,
            { signal },
          );
          item = items.find(
            (entry) => (entry.index ?? 0) === output_index && entry.status === "done",
          );
        }
        if (!item?.id) throw new Error("This result has no finished output to upscale.");
        if (face_detail && item.type === "video") throw new Error("Face Detail is for images.");
        // The account's own Upscale menu choices fill what the call leaves out, as in the app.
        const saved = preferences().actionSettings || {};
        const quality = upscale_quality || saved["upscale-quality"] || "balanced";
        const { jobId, plan } = await media.request(
          "POST",
          "/api/upscale",
          {
            galleryItemId: item.id,
            quality,
            engine: upscale_engine ?? saved[`upscale-engine-${item.type}`],
            target: upscale_target ?? saved["upscale-size"],
            faceDetail:
              face_detail ?? (item.type === "image" ? saved["upscale-face-detail"] : undefined),
          },
          owner,
          { signal },
        );
        media.adopt(owner, refs, { jobs: [jobId] });
        return mcpJson({
          upscaling: true,
          job_id: jobId,
          quality,
          ...(plan?.estimatedWidth
            ? { size: `${plan.estimatedWidth}×${plan.estimatedHeight}` }
            : {}),
          link: upload
            ? `${media.publicUrl}/${item.type === "video" ? "videos" : "images"}/${encodeURIComponent(item.id)}`
            : media.pageUrl(owner, id, output_index),
          note: "Queued. The upscale shows on this result in the gallery when it finishes; share the link and end your turn.",
        });
      }
      // Studio never rewrites a prompt: the chat writes the change into it; request is the user's words.
      if (request && !prompt && !theme)
        throw new Error(
          "Studio runs prompts exactly as given. Revise the result's full prompt yourself (status shows it) and pass it as prompt (for animate, the motion), with the user's words as request, or leave request out to run the prompt unchanged. Call reuse again.",
        );
      const item = await media.source(owner, id, output_index);
      const comparing = mode === "compare";
      if (comparing && (item.type !== "image" || count !== 1))
        throw new Error("Compare recreates one finished image at a time.");
      if (mode === "extend" && item.type !== "video")
        throw new Error(
          "mode extend continues a video; to make an image a video, use mode animate.",
        );
      const own = item.type === "video" ? "video" : "image";
      const kind = animating ? "video" : own;
      if (preserve_seed && !comparing && (animating || wanted || profile_id))
        throw new Error(
          "preserve_seed is for a same-model revision, not animation or a model/tier change. Call reuse again without preserve_seed.",
        );
      let plan;
      // The account's Recreate count and Animate model and length fill what the call leaves out,
      // as in the app, only where they fit: a length within the model's limits, a ready local model
      // that takes the image.
      const saved = preferences().actionSettings || {};
      if (chosenCount === undefined && mode === "again" && !preserve_seed && own === "image")
        count = Math.min(saved["recreate-count"] || 1, maxJobsPerCall);
      const remembered =
        mode === "animate" && own === "image" && !profile_id && !wanted && !runs_on
          ? (await media.profiles("video", owner)).find(
              (profile) =>
                profile.id === saved["animate-profile"] &&
                profile.mediaInputs?.length &&
                !isCloudProfile(profile) &&
                !["offline", "parked"].includes(profile.availability),
            )
          : undefined;
      // Animating may name the video model ("grok imagine") in profile_id; naming a cloud profile asks for the cloud.
      const named =
        animating && profile_id
          ? namedInTier(await media.profiles("video", owner), profile_id, wanted)
          : null;
      const cloud =
        asksForCloud(request) ||
        asksForCloud(prompt) ||
        Boolean(named && isCloudProfile(named.profile));
      if (named && runs_on && isCloudProfile(named.profile) !== (runs_on === "cloud"))
        throw new Error(
          `${named.profile.label || named.profile.id} doesn't run on ${runs_on}. Call reuse again without runs_on or profile_id.`,
        );
      if (animating)
        plan = await media.animate(owner, id, output_index, item, {
          tier: wanted,
          count,
          where: runs_on || (cloud ? "cloud" : "auto"),
          length,
          savedLength: saved["animate-length"],
          profile: named?.profile ?? (cloud ? undefined : remembered),
          note: named?.note,
        });
      else if (wanted || profile_id) {
        const references = (item.settings?.referenceAssets || []).filter(
          (asset) => asset?.assetId,
        ).length;
        const target = profile_id
          ? namedInTier(await media.profiles(kind, owner), profile_id, wanted)
          : await media.choose(owner, { kind, tier: wanted, references, cloud });
        plan = { ...media.retarget(item, target.profile, { count }), tierNote: target.note };
      } else
        plan = await media.rerun(owner, item, {
          count,
          keepAudioGuide: mode === "again" && !prompt,
        });
      if (comparing) plan.args.comparison = true;
      const recorded = media.promptRecord(id);
      const moved = animating || Boolean(wanted || profile_id);
      let seedNote = "";
      if (preserve_seed || comparing) {
        const seed = String(item.settings?.seed ?? "");
        const numeric = /^\d+$/.test(seed) ? Number(seed) : NaN;
        if (preserve_seed && Number.isNaN(numeric))
          throw new Error("This result has no recorded numeric seed to preserve.");
        if (Number.isSafeInteger(numeric) && Number.isSafeInteger(numeric + count - 1))
          plan.args.seed = numeric;
        else if (preserve_seed)
          throw new Error(
            "The recorded seed is outside the exact numeric range for a controlled revision.",
          );
        else seedNote = "The original has no usable recorded seed, so this run uses a new one. ";
      }
      let source = "exact";
      if (prompt) plan.args.prompts = [prompt];
      else if (theme) {
        // The viewer's Animate themes: the queue item writes the motion prompt (prompt-animate.js).
        // The modifiers the account ticked in Animate's menu, among those Studio offers it.
        const ticked = preferences().animateModifiers || [];
        const offered = ticked.length
          ? ((await media.request("GET", "/api/assistant", undefined, owner, { signal }))
              .modifiers ?? [])
          : [];
        const modifiers = ticked.filter((id) => offered.some((modifier) => modifier.id === id));
        const write = {
          animate: {
            theme,
            instruction: request || "",
            source: item.prompt,
            ...(modifiers.length ? { modifiers } : {}),
            ...(item.type === "video" ? { extend: true } : {}),
          },
        };
        Object.assign(plan.args, { prompts: [""], write });
        source = "studio";
      }
      // A follow-up keeps its source's character and chat context, as a set of one titled by the call.
      const set = item.resultSet;
      const kept = set?.context;
      const setName = descriptiveSetTitle(title, request);
      if (setName || kept) {
        plan.args.result_set = {
          id: crypto.randomUUID(),
          title:
            setName ||
            (prompt && promptWords(prompt)) ||
            set?.title ||
            promptWords(plan.args.prompts?.[0] || item.prompt),
          source: actor.client || "MCP",
          ...(set?.character ? { character: set.character } : {}),
          ...(kept ? { context: kept } : {}),
        };
        if (setName) plan.args.titles = [setName];
      }
      // A plain run again keeps the result's prompt, so it keeps how that prompt was written (Recreate does the same).
      const carried = !prompt && !moved ? item.assistant || recorded?.assistant : null;
      const [project, exclusions] = await Promise.all([
        attachedProject(signal),
        accountExclusions(media, owner, signal),
      ]);
      const cleaned = withoutTasteExclusions(exclusions, plan.args.prompts);
      if (cleaned.prompts[0] !== plan.args.prompts[0]) {
        delete plan.args.guide_audio_asset_id;
        delete plan.args.guide_frame;
      }
      plan.args.prompts = cleaned.prompts;
      if (project) assertAvoided(project, plan.args.prompts);
      const known = project?.constraints.profiles.length
        ? (await media.catalogue(owner)).profiles
        : [];
      const validate = project
        ? (profile, input) => assertProjectReuse(project, profile, input, known || [])
        : undefined;
      const submission = await submit(
        plan.profile,
        plan.args,
        {
          parentItemId: item.id,
          ...(comparing && {
            recreateLabels: ["Original", (plan.profile.label || plan.profile.id).slice(0, 80)],
          }),
          ...((request || !prompt) && (request || recorded?.request)
            ? { request: request || recorded.request }
            : {}),
          ...(carried ? { assistant: carried } : {}),
          excluded: cleaned.excluded,
        },
        { validate },
      );
      const dropped = plan.droppedLoras?.length
        ? `Left out ${plan.droppedLoras.length === 1 ? "a LoRA" : `${plan.droppedLoras.length} LoRAs`} made for another model (${plan.droppedLoras.join(", ")}); tell the user. `
        : "";
      return respond(
        submission.queued,
        plan.profile,
        signal,
        submission.guide,
        source,
        `${plan.tierNote || ""}${dropped}${seedNote}${cleaned.note}`,
      );
    },
  );
  tool(
    server,
    "create_characters",
    "create characters",
    `Create up to ${maxNewCharacters} cards. sheets queues sheets.`,
    {
      characters: z
        .array(
          z.object({
            // Lengths and the age's ceiling are checked where the card is saved (cards.js).
            name: z.string(),
            description: z.string(),
            portrait: z.string(),
            age: z.number().int().min(minCharacterAge).optional(),
            ...Object.fromEntries(characterTraits.map((key) => [key, z.string().optional()])),
          }),
        )
        .min(1)
        .max(maxNewCharacters),
      sheets: z.boolean().optional(),
      profile_id: z.string().min(1).optional(),
    },
    async ({ characters, sheets, profile_id }, signal) => {
      const { characters: existing = [] } = await media.request(
        "GET",
        "/api/characters",
        undefined,
        owner,
        { signal },
      );
      const comparable = (text) => text.trim().normalize("NFKC").toLowerCase();
      const words = (name) =>
        comparable(name)
          .split(/[^\p{L}\p{N}]+/u)
          .filter(Boolean);
      // One name's words within another's ("Ben", "Him Ben"), or the same looks, is the same character.
      const within = (a, b) => a.words.length && a.words.every((word) => b.words.includes(word));
      const sameAs = (a, b) => within(a, b) || within(b, a) || a.description === b.description;
      const known = existing.map(({ name, description }) => ({
        name,
        words: words(name),
        description: comparable(description),
      }));
      for (const { portrait, ...card } of characters) {
        const { name, description, age } = card;
        if (!name.trim() || name.trim().length > maxCardName)
          throw new Error(`Give each character a name of at most ${maxCardName} characters.`);
        if (!description.trim() || description.trim().length > maxCardDescription)
          throw new Error(
            `Describe ${name}'s lasting looks in at most ${maxCardDescription} characters.`,
          );
        if (!portrait.trim()) throw new Error(`Write a portrait prompt for ${name}.`);
        if (age > maxCharacterAge)
          throw new Error(`Give ${name} an age from ${minCharacterAge} to ${maxCharacterAge}.`);
        const trait = characterTraits.find((key) => card[key]?.trim().length > maxCharacterTrait);
        if (trait)
          throw new Error(`Keep ${name}'s ${trait} within ${maxCharacterTrait} characters.`);
        const entry = { name, words: words(name), description: comparable(description) };
        const same = known.find((other) => sameAs(entry, other));
        if (same)
          throw new Error(
            `${name} looks like ${same.name}, already in this request or Library (${same.description}). Use or update ${same.name}, or give a clearly different name and looks.`,
          );
        known.push(entry);
      }
      const names = characters.map(({ name }) => name);
      const reply = await generateOnce(
        {
          prompts: characters.map(({ portrait }) => portrait),
          titles: names,
          title: names.join(", ").slice(0, 80),
          count: 1,
          ...(profile_id ? { profile_id } : {}),
        },
        signal,
        { entries: [], set: 0 },
      );
      const jobs = reply.structuredContent?.jobs || [];
      const saved = [];
      for (const [index, { portrait: _prompt, ...card }] of characters.entries()) {
        if (!jobs[index]) break;
        const made = await media.request(
          "POST",
          "/api/characters",
          {
            ...card,
            referenceIds: [],
            portrait: { jobId: jobs[index].job_id, ...(sheets ? { sheet: true } : {}) },
          },
          owner,
          { signal },
        );
        saved.push(made.character.name);
      }
      const [text, ...rest] = reply.content;
      return {
        ...reply,
        content: [
          {
            type: "text",
            text: `Saved ${saved.join(", ")} in Library › Characters; each portrait becomes its card's first image when it finishes${sheets ? ", then Studio makes its sheet" : ""}. ${text.text}`,
          },
          ...rest,
        ],
        structuredContent: { ...reply.structuredContent, characters: saved },
      };
    },
  );
  return { namedInTier };
}
