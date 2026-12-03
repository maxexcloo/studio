// MCP's tools that choose a model and queue work: models, generate and reuse.
import crypto from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";

import {
  characterMentions,
  characterProfiles,
  keepsIdentity,
  startImageSlot,
} from "../../shared/characters.ts";
import { compareVariants } from "../../shared/compare.ts";
import { activeLora, loraStrengthSweep, withReferenceMode } from "../../shared/profiles.ts";
import type { Project } from "../../shared/projects.ts";
import { promptWords, shortTitle } from "../../shared/titles.ts";
import type { shownCharacter } from "../cards.ts";
import { profileAspectSize } from "../domain/generation-defaults.ts";
import { recommendedNegative } from "../lora/prompts.ts";
import type { ModelProfile } from "../model/models.ts";
import type { createChatAssistantMemory } from "./assistant.ts";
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
import { selectGenerationModels } from "./generation-models.ts";
import {
  type AcceptedGeneration,
  type GenerateInput,
  createGenerateRequest,
  freshComparisonOptions,
  generateRequest,
  stableJson,
} from "./generation-requests.ts";
import {
  type QueuePlan,
  type QueuedSubmission,
  createGenerationResults,
  type createGuideLog,
  setNote,
  withSet,
} from "./generation-results.ts";
import { findCard } from "./manage.js";
import { assertJobCount } from "./media.js";
import { namedInTier, referenceCount, registerModelTool } from "./models.ts";
import {
  accountExclusions,
  assertAvoided,
  type createChatChoices,
  descriptiveResultTitle,
  descriptiveSetTitle,
  keptChoices,
  projectArgs,
  projectFit,
  withoutTasteExclusions,
} from "./project.ts";
import {
  exactPromptInstructions,
  fullBodyPerson,
  promptListProblem,
  requestedCount,
} from "./prompt-checks.ts";
import { shortPrompt } from "./results.ts";
import { registerReuseTool } from "./reuse.ts";
import { localUnlessAsked } from "./tiers.ts";

// A preview's prompts wait this long for the user's go-ahead.
const previewMs = 30 * 60 * 1000;
/** A run's size: the shape the chat named, else the profile's starting canvas. */
const runSize = (profile: ModelProfile, aspect?: string) =>
  profileAspectSize(profile, aspect ? { aspect } : {});
/** Name a varied set from two of its subjects when the chat did not give it an overall name. */
function setTitleForPrompts(prompts: string[], titles?: (string | undefined)[]) {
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

/**
 * The prompt naming each person as `@Name`, which the run expands (cards.ts withPeople): its own
 * mention, else its name's first use, else at its start.
 */
function mentioning(prompt: string, people: { name: string }[]) {
  return people.reduceRight((text, { name }) => {
    if (characterMentions(text, [{ name }]).length) return text;
    const word = new RegExp(`(?<![\\p{L}\\p{N}_@])${RegExp.escape(name)}(?![\\p{L}\\p{N}_])`, "iu");
    return word.test(text) ? text.replace(word, `@${name}`) : `@${name} ${text}`;
  }, prompt);
}

type Plan = Omit<GenerateInput, "prompts" | "resolution" | "titles" | "captions"> &
  QueuePlan & { prompts: string[]; resolution?: string };
type ModelPlan = {
  profile: ModelProfile;
  plan: Plan;
  label?: string;
  note?: string;
  chosen?: "request" | "chat" | "studio" | "project";
  source: string;
  excluded?: Record<string, string[]>;
  exclusionNote?: string;
};
type SubmittedPlan = { profile: ModelProfile; plan: QueuePlan; queued: QueuedSubmission };
type Preview = { at: number; plans: ModelPlan[]; comparisonSeed?: number };
type ComparisonOption = Pick<Plan, "loras" | "negative_prompt" | "resolution" | "seed"> & {
  label: string;
};
type ReuseOptions = Parameters<typeof registerReuseTool>[0];

export function registerGenerateTools({
  tool,
  server,
  media,
  actor,
  resolveOutput,
  referenceAsset,
  generateDedupeMs,
  reviewedGuides,
  recentGenerates,
  previews,
  chatAssistant,
  chatChoices,
  preferences = () => ({}),
}: Pick<ReuseOptions, "server" | "media" | "resolveOutput"> & {
  tool: Parameters<typeof registerModelTool>[0]["tool"] &
    (<S extends z.ZodType>(
      server: McpServer,
      name: string,
      title: string,
      description: string,
      schema: S,
      run: (input: z.output<S>, signal: AbortSignal) => Promise<{ content: unknown[] }>,
    ) => unknown);
  actor: ReuseOptions["actor"] & { conversation: string; turn?: string; assistant?: boolean };
  referenceAsset(id: string, signal?: AbortSignal): Promise<string>;
  generateDedupeMs: number;
  reviewedGuides: ReturnType<typeof createGuideLog>;
  recentGenerates: Parameters<typeof createGenerateRequest>[0]["recentGenerates"];
  previews: Map<string, Preview>;
  chatAssistant: ReturnType<typeof createChatAssistantMemory>;
  chatChoices: ReturnType<typeof createChatChoices>;
  preferences?: ReuseOptions["preferences"];
}) {
  const { owner, refs, conversation, turn } = actor;
  const { comparisonOf, interrupted, recordSet, respond, respondSets, review, submit } =
    createGenerationResults({
      media,
      owner,
      refs,
      conversation,
      turn,
      reviewedGuides,
    });
  const generation = createGenerateRequest({
    media,
    owner,
    refs,
    conversation,
    turn,
    generateDedupeMs,
    recentGenerates,
    generateOnce: (input, signal, accepted) => generateOnce(input, signal, accepted),
    recordSet,
    interrupted,
  });
  registerModelTool({ tool, server, media, owner, review });
  tool(
    server,
    "generate",
    "generate",
    `Queue at most ${maxGenerationImages} images per call. Preview. Leave generation controls at the model's defaults unless the user requests a change. upscale_quality only when the user asks to upscale or enlarge. Cloud profiles only if asked. Name saved people as @Name in prompts, or in character.`,
    generateRequest,
    generation.run,
  );
  /** The account's character by id or name, with the images it still has, owned for this call. */
  const characterFor = async (value: string, signal?: AbortSignal) => {
    const { characters = [] } = await media.request("GET", "/api/characters", undefined, owner, {
      signal,
    });
    const card: ReturnType<typeof shownCharacter> | undefined = findCard(characters, value);
    if (!card)
      throw new Error(`No person "${value}". Call models with include_cards: true to list them.`);
    const referenceIds = card.references.map((asset) => asset.id);
    if (!referenceIds.length)
      throw new Error(`${card.name} has no images left. Ask the user to add some in Studio.`);
    media.adopt(owner, refs, { assets: referenceIds });
    return { ...card, referenceIds };
  };
  /** The chat's project, noting the request; none without a chat or where Dream is unavailable. */
  const attachedProject = (signal?: AbortSignal): Promise<Project | null> | null =>
    conversation
      ? media
          .request("POST", "/api/dream/projects/activity", { chat: conversation }, owner, {
            signal,
          })
          .then(
            ({ project }: { project?: Project | null }) => project || null,
            () => null,
          )
      : null;
  const generateOnce = async (
    input: GenerateInput,
    signal: AbortSignal | undefined,
    accepted: AcceptedGeneration,
  ) => {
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
          !input.kind && { kind: "video" as const }),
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
      length,
      ...args
    } = constrained.args;
    const variantChoices = rawOptions && freshComparisonOptions.parse(rawOptions);
    const title = input.title === undefined ? setName : descriptiveSetTitle(setName, request);
    if (args.titles)
      args.titles = args.titles.map((name) => descriptiveResultTitle(name, request)!);
    const characterNames = args.character ?? [];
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
        chatChoices.rememberReferences(owner, conversation, args.reference_asset_ids!);
    };
    const cards = (
      await Promise.all(characterNames.map((name) => characterFor(name, signal)))
    ).filter((item, index, all) => all.findIndex(({ id }) => id === item.id) === index);
    // The lead character, whose set and warnings a one-character call names.
    const [card] = cards;
    const owners = cards.map(({ name }) => `${name}'s`).join(" and ");
    const pair = cards.length > 1;
    const plural = pair ? "s" : "";
    const anyModel = args.any_model === true;
    delete args.character;
    delete args.any_model;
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
      args.prompts = args.prompts.map((delta) =>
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
    if (!axis && (profile_ids?.length ?? 0) > maxJobsPerCall)
      throw new Error(`Pass up to ${maxJobsPerCall} profile_ids for a generation without an axis.`);
    if (!strengthChoice && args.loras) args.loras = args.loras.filter(activeLora);
    if (axis) {
      const values = [
        strengthChoice,
        variantChoices,
        profile_ids,
        !profile_ids && args.prompts.length > 1,
      ].filter(Boolean).length;
      if (values !== 1 || each_profile)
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
    let { targets, modelNamed, projectNote, references } = await selectGenerationModels(
      media,
      owner,
      {
        args,
        axis,
        characters: cards.length,
        choices,
        compareLoras,
        constraintNote: constrained.note,
        each_profile,
        exclusions,
        kind,
        profile_ids,
        project,
        remembered,
        request,
        requestedTier: input.tier,
        review,
        waitingNote,
        wanted,
      },
    );
    // The account's finished Gallery video, by ID or #result: a song guide or a video or audio reference.
    const ownedVideo = async (value: string | undefined, required: string): Promise<string> => {
      let id = value;
      if (id && media.namesResult(id)) {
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
        const active = references ? withReferenceMode(profile) : profile;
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
    for (const field of ["video_reference_ids", "audio_reference_ids"] as const)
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
    const unable =
      card && !anyModel ? targets.filter(({ profile }) => !keepsIdentity(profile)) : [];
    if (unable.length)
      throw new Error(
        `${unable.map(({ profile }) => profile.label || profile.id).join(", ")} can't hold ${owners} face${plural}: it takes no reference to edit with, so each image would show someone else. Leave the model out (Studio picks ${keeper ? keeper.label || keeper.id : "one that edits with references"}), or pass any_model: true only if the user insists on it.`,
      );
    const queued = generation.queuedInTurn();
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
    if (
      args.seed !== undefined &&
      Number.isInteger(args.seed) &&
      args.seed > Number.MAX_SAFE_INTEGER - (jobs - 1)
    )
      throw new Error("Choose a lower seed to leave room for the whole batch.");
    // A preview's prompts run as shown when the same call follows without preview.
    // Keyed by what the call runs, so references a preview named carry into the call that confirms it.
    const previewKey = `${refs || owner}\n${stableJson({ ...remembered.args, preview: undefined })}`;
    const savedPreview = previews.get(previewKey);
    const previewed =
      savedPreview && Date.now() - savedPreview.at < previewMs ? savedPreview : undefined;
    if (!preview) previews.delete(previewKey);
    const plans: ModelPlan[] =
      !preview && previewed
        ? previewed.plans
        : await Promise.all(
            targets.map(async ({ profile, note, chosen }) => {
              const active =
                named.length || (card && keepsIdentity(profile))
                  ? withReferenceMode(profile)
                  : profile;
              const sized = runSize(active, aspect);
              // The run sends each person's image (its others too for one person, where there is
              // room) to a model that edits with it, and numbers a pair (cards.ts withPeople); as
              // an img2img start image its pose and layout would carry over.
              const room = keepsIdentity(profile)
                ? Math.max(0, referenceCount(profile).max - named.length)
                : 0;
              if (room && room < cards.length)
                throw new Error("Choose a model with room for both people's images.");
              const plan: Plan = {
                ...args,
                prompts: args.prompts!,
                ...sized,
                ...(card
                  ? { prompts: args.prompts!.map((prompt) => mentioning(prompt, cards)) }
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
              return {
                profile,
                note: `${note || ""}${start}${img2img}`,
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
      if (!plan.reference_asset_ids?.length) {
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
    let comparisonOptions: ComparisonOption[] | undefined;
    let comparisonSeed: number | undefined;
    if (strengthChoice) {
      const [{ profile, plan }] = plans;
      const active = plan.reference_asset_ids?.length ? withReferenceMode(profile) : profile;
      const infos = await media.loraInfos(owner);
      const [primary, ...others] = plan.loras!;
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
          cfg: Number(plan.cfg ?? active.defaults?.cfg),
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
      const active = plan.reference_asset_ids?.length ? withReferenceMode(profile) : profile;
      const controls = mcpControls(active);
      if (!controls.seed) throw new Error("This backend cannot set a comparison seed.");
      const infos = compareLoras || plan.loras?.length ? await media.loraInfos(owner) : {};
      const baseLoras = plan.loras ?? [];
      const negative =
        controls.negative_prompt && variantChoices.some(({ loras }) => loras !== undefined)
          ? (plan.negative_prompt ??
            recommendedNegative(active.prompting, {
              cfg: Number(plan.cfg ?? active.defaults?.cfg),
              takesNegative: true,
              stack: baseLoras.length ? prepareLoras(active, infos, baseLoras) : [],
              infos,
            }) ??
            "")
          : plan.negative_prompt;
      const defaultSeed = args.seed ?? previewed?.comparisonSeed ?? crypto.randomInt(2 ** 31);
      comparisonSeed = defaultSeed;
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
        const chosenSeed = option.seed ?? defaultSeed;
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
          const active = plan.reference_asset_ids?.length ? withReferenceMode(profile) : profile;
          return assertAdjustable(active, plan).ignored;
        }),
      );
      const ignoredNote = [...leftOut]
        .filter(Boolean)
        .map((note) => `${note} `)
        .join("");
      rememberReferences();
      if (previews.size >= 256) previews.delete(previews.keys().next().value!);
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
            text: `${ignoredNote}${projectNote}Preview only; nothing is queued. Show the user these prompts and wait. To queue exactly these prompts, call generate again with the same arguments without preview; for changes, call it with revised prompts.${args.reference_asset_ids?.length ? ` References: ${args.reference_asset_ids.join(", ")}.` : ""}\n\n${mask ? `Mask: ${mask}.\n\n` : ""}${lines.join("\n")}`,
          },
        ],
        ...(variantChoices ? { structuredContent: { options: comparisonOptions } } : {}),
      };
    }
    const recordAccepted = (entry: SubmittedPlan) => {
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
    const recordOf = ({ plan }: { plan: Plan }) => {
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
      const sets: (SubmittedPlan & { label?: string; note?: string })[] = [];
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
  registerReuseTool({
    tool,
    server,
    media,
    actor,
    resolveOutput,
    preferences,
    attachedProject,
    recordSet,
    interrupted,
    respond,
    respondSets,
    submit,
  });
  return { namedInTier };
}
