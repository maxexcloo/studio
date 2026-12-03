import crypto from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";

import type { MediaItem } from "../../frontend/src/types.ts";
import type { Preferences } from "../../shared/account-preferences.ts";
import { isCloudProfile } from "../../shared/profiles.ts";
import { type Project, projectRangeInputs } from "../../shared/projects.ts";
import { promptWords } from "../../shared/titles.ts";
import { profileAspectSize } from "../domain/generation-defaults.ts";
import type { ModelProfile } from "../model/models.ts";
import type { ChatSet } from "../persistence/mcp-ownership.ts";
import { maxJobsPerCall } from "./controls.js";
import { reuseRequest, stableJson } from "./generation-requests.ts";
import {
  type QueuePlan,
  type createGenerationResults,
  setNote,
  withSet,
} from "./generation-results.ts";
import { type McpMedia, mcpJson, setItems } from "./media.js";
import { namedInTier } from "./models.ts";
import {
  accountExclusions,
  assertAvoided,
  assertProjectReuse,
  descriptiveSetTitle,
  projectArgs,
  projectTargets,
  withoutTasteExclusions,
} from "./project.ts";
import { uploadResultPrefix } from "./reference-uploads.js";
import { asksForCloud } from "./tiers.ts";

type ReuseInput = z.output<z.ZodObject<typeof reuseRequest>>;
type SetJob = ChatSet["plans"][number]["jobs"][number];
type SavedArgs = QueuePlan & {
  reference_asset_ids?: string[];
  result_set?: { title?: string };
};
type SetRun = {
  profile: ModelProfile;
  plan: QueuePlan;
};
type ReusePlan = {
  profile: ModelProfile;
  args: QueuePlan & { prompts: string[] };
  tierNote?: string;
  droppedLoras?: string[];
};

export function registerReuseTool({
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
}: Pick<
  ReturnType<typeof createGenerationResults>,
  "recordSet" | "interrupted" | "respond" | "respondSets" | "submit"
> & {
  tool<S extends z.ZodRawShape>(
    server: McpServer,
    name: string,
    title: string,
    description: string,
    input: S,
    action: (
      input: z.output<z.ZodObject<S>>,
      signal: AbortSignal,
    ) => Promise<{ content: unknown[] }>,
  ): unknown;
  server: McpServer;
  media: McpMedia;
  actor: { owner: string; refs: string; client?: string };
  resolveOutput(value: string, signal?: AbortSignal): Promise<{ jobId: string; index?: number }>;
  preferences(): Pick<Preferences, "actionSettings" | "animateModifiers">;
  attachedProject(signal: AbortSignal): Promise<Project | null> | null;
}) {
  const { owner, refs } = actor;
  /**
   * Runs a conversation's set again as a new set, with a new seed: every image, or only its failed
   * or disliked ones, each prompt changed by `swap` (case-insensitive) and then `add`.
   */
  const rerunSet = async (
    { number, set }: { number: number; set: ChatSet },
    {
      only,
      add,
      swap = [],
      request,
      title,
    }: Pick<ReuseInput, "only" | "add" | "swap" | "request" | "title">,
    signal: AbortSignal,
  ) => {
    const items = setItems(set);
    const jobIds = [...new Set(items.flatMap((item) => item.jobs.map((job) => job.id)))];
    // How many images of each item run again.
    let again: (job: SetJob) => number;
    if (only === "failed") {
      const failed = new Set<string>();
      for (const jobId of jobIds) {
        const job = await media.job(owner, jobId, 0, { signal });
        if (["failed", "cancelled", "missing"].includes(job.status)) failed.add(jobId);
      }
      again = (job) => (failed.has(job.id) ? job.images : 0);
    } else if (only === "disliked") {
      const disliked = new Map<string, number>();
      for (const jobId of jobIds) {
        const { items: outputs = [] }: { items?: { rating?: string }[] } = await media.request(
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
    const pattern = (from: string) => new RegExp(RegExp.escape(from), "gi");
    const prompts = set.plans.map((plan) => plan.prompts);
    if (swap.some(({ from }) => !from.trim())) throw new Error("Give each swap a from.");
    for (const { from } of swap)
      if (!prompts.flat().some((prompt) => pattern(from).test(prompt)))
        throw new Error(`No prompt in set ${number} has "${from}".`);
    const changed = (prompt: string) => {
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
    const runs: SetRun[] = [];
    for (const [index, plan] of set.plans.entries()) {
      const saved = plan.args as SavedArgs;
      const listed = all.find((profile) => profile.id === saved.profile_id);
      const chosen = items
        .map((item, place) => ({ ...item, count: counts[place] }))
        .filter((item) => item.plan === index && item.count);
      if (!chosen.length) continue;
      if (!listed)
        throw new Error(
          `${saved.profile_id}, which set ${number} ran on, isn't ready now. Call generate instead.`,
        );
      const profile = listed;
      if (project) {
        const { args: required } = projectArgs(project, saved);
        const { targets } = projectTargets(project, [{ profile }], all, {
          references: saved.reference_asset_ids?.length || 0,
        });
        // A set keeps its size, not the aspect it was asked for.
        const sizes = project.constraints.aspects.map((aspect) =>
          profileAspectSize(profile, { aspect }),
        );
        if (
          targets[0].profile.id !== profile.id ||
          (sizes.length &&
            !sizes.some(({ width, height }) => width === saved.width && height === saved.height)) ||
          ["resolution", ...projectRangeInputs].some((key) => required[key] !== saved[key]) ||
          stableJson(required.loras || []) !== stableJson(saved.loras || [])
        )
          throw new Error(
            `set ${number} conflicts with ${project.name}'s current constraints. Call generate to follow them, or change the project before rerunning the set as it ran.`,
          );
      }
      for (const count of [...new Set(chosen.map((item) => item.count))]) {
        const group = chosen.filter((item) => item.count === count);
        const { captions, titles, result_set, guide_audio_asset_id, guide_frame, ...args } = saved;
        const prompts = group.map((item) => cleanedOf.get(changed(plan.prompts[item.prompt]))!);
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
    const sent = [];
    for (const run of runs) {
      try {
        const { queued } = await submit(run.profile, run.plan, record, { guide: false });
        sent.push({ ...run, queued });
        if (queued.error) break;
      } catch (error) {
        const accepted = sent.filter(({ queued }) => queued.jobs.length);
        if (!accepted.length) throw error;
        return interrupted(accepted, recordSet(accepted), error);
      }
    }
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
    reuseRequest,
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
      const chosenUpscale = Object.entries(upscaleChoices)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key);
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
        const item: MediaItem | undefined = upload
          ? await media.galleryUpload(owner, job_id, signal)
          : await media.finishedOutput(owner, id, output_index, { signal });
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
          link: upload ? media.itemUrl(owner, item.id) : media.pageUrl(owner, id, output_index),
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
      let plan: ReusePlan;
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
                !["offline", "parked"].includes(profile.availability ?? ""),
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
        plan = await media.animate(owner, id!, output_index, item, {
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
          (asset: { assetId?: string } | null) => asset?.assetId,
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
        // The viewer's Animate themes: the queue item writes the motion prompt (prompt-animate.ts).
        // The modifiers the account ticked in Animate's menu, among those Studio offers it.
        const ticked = preferences().animateModifiers || [];
        const offered: { id: string }[] = ticked.length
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
        ? (profile: ModelProfile, input: Parameters<typeof assertProjectReuse>[2]) =>
            assertProjectReuse(project, profile, input, known || [])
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
            ? { request: request || recorded?.request }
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
}
